import {
  addDoc,
  collection,
  onSnapshot,
  query,
  where,
  type FirestoreError,
  type Unsubscribe,
} from 'firebase/firestore';

import { db } from '@/lib/firebase';
import type { RoadEvent, RoadEventType } from '@/types/road-event';

const COLLECTION = 'roadEvents';

/**
 * Live subscription to active road events. Calls `onData` with the current set on the
 * first callback and again on every change; calls `onError` if the listener fails.
 * Returns Firestore's unsubscribe function — call it to stop listening.
 *
 * Filtered to `status == 'active'`: never surfaces `pending`/`rejected` docs, and keeps
 * the live listener off the unbounded collection.
 */
export function subscribeToActiveRoadEvents(
  onData: (events: RoadEvent[]) => void,
  onError: (error: FirestoreError) => void,
): Unsubscribe {
  const activeEvents = query(collection(db, COLLECTION), where('status', '==', 'active'));
  return onSnapshot(
    activeEvents,
    (snapshot) => {
      onData(
        snapshot.docs.map((docSnap) => ({
          ...(docSnap.data() as Omit<RoadEvent, 'id'>),
          id: docSnap.id, // doc id is the source of truth; overrides any stored `id`
        })),
      );
    },
    onError,
  );
}

/**
 * Write a user-submitted RoadEvent at the given point from the report form's values.
 * `title`/`type` come from the form; `severity`, `status: 'pending'`, and
 * `source.kind: 'user'` stay hardcoded here — they are moderation/provenance
 * guarantees, not user input. `end` is an optional second coordinate: when present the
 * event is a stretch (renders as a line), when absent it's a single point — same
 * `if (present)` optional-field pattern as `description`. Rejections (e.g.
 * permission-denied) propagate to the caller so the UI can surface them. `id` is
 * omitted — `doc.id` is authoritative.
 */
export async function submitDraftReport(
  coordinate: { latitude: number; longitude: number },
  input: { title: string; type: RoadEventType; description?: string },
  end?: { latitude: number; longitude: number },
): Promise<void> {
  const now = Date.now();
  const report: Omit<RoadEvent, 'id'> = {
    type: input.type,
    // Severity is assigned during moderation, not by the reporter — residents can't
    // judge it well and it inflates. Default 'medium'; same code-level guarantee as
    // status:'pending' / source.kind:'user'.
    severity: 'medium',
    title: input.title,
    latitude: coordinate.latitude,
    longitude: coordinate.longitude,
    startTime: now,
    status: 'pending',
    source: { kind: 'user', reporterId: 'anonymous' },
    createdAt: now,
    updatedAt: now,
  };
  // Optional field — only write it when present (RoadEvent.description is optional).
  if (input.description) report.description = input.description;
  // Optional end point — only write it when the reporter set one (single-point otherwise).
  if (end) report.endPoint = end;
  await addDoc(collection(db, COLLECTION), report);
}
