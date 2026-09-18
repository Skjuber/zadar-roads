import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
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
 * Mint a RoadEvent document id WITHOUT writing anything. Lets the caller upload a photo to
 * `reports/{id}/…` first and then create the document at the SAME id, so the document and its
 * photo share an id and the document is only ever written after its file exists.
 */
export function newReportId(): string {
  return doc(collection(db, COLLECTION)).id;
}

/**
 * Write a user-submitted RoadEvent at the given point from the report form's values.
 * `title`/`type` come from the form; `severity`, `status: 'pending'`, and
 * `source.kind: 'user'` stay hardcoded here — they are moderation/provenance
 * guarantees, not user input. `photoUrl` and `path` are written only when present (same
 * `if (present)` pattern as `description`). `path` is the optional list of extra points after the
 * start — map-owned, not a form field, so it's a separate positional arg; an empty array is never
 * written (the field is omitted). When `reportId` is provided (the photo
 * path reserved the id up front), the doc is written at that id via `setDoc` so it matches the
 * photo folder; otherwise `addDoc` assigns one. Rejections (e.g. permission-denied) propagate to
 * the caller so the UI can surface them. The stored `id` field is omitted — `doc.id` is authoritative.
 */
export async function submitDraftReport(
  coordinate: { latitude: number; longitude: number },
  input: {
    title: string;
    type: RoadEventType;
    description?: string;
    photoUrl?: string;
    photoSource?: 'camera' | 'library';
    reportId?: string;
  },
  path?: { latitude: number; longitude: number }[],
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
  // Optional fields — only write when present (both optional on RoadEvent).
  if (input.description) report.description = input.description;
  if (input.photoUrl) report.photoUrl = input.photoUrl;
  if (input.photoSource) report.photoSource = input.photoSource; // travels with photoUrl
  if (path && path.length) report.path = path; // never write an empty array — omit instead

  if (input.reportId) {
    // Photo path: id was reserved before upload so the doc and its photo folder share it.
    await setDoc(doc(db, COLLECTION, input.reportId), report);
  } else {
    await addDoc(collection(db, COLLECTION), report);
  }
}
