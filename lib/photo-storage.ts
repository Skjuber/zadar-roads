import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';

import { storage } from '@/lib/firebase';

/**
 * Upload a locally-captured, already-compressed photo to Firebase Storage and return its public
 * download URL. This is the ONLY Storage code — deliberately separate from road-events.ts.
 *
 * Path: `reports/{reportId}/photo.jpg`, matching the published create-only rules
 * (`reports/{reportId}/{fileName}`: read public, create if image/* and < 5MB, no update/delete).
 * `reportId` is minted client-side (see `newReportId` in road-events.ts) BEFORE the Firestore
 * document is written, so the photo and its document share an id and the document is only ever
 * created after its file exists.
 *
 * React Native note: Firebase Storage needs a Blob; we build it with `fetch(localUri).blob()`,
 * the standard approach on current RN. If that fails on device it throws here (surfaced to the
 * caller) rather than being silently worked around — the fallback would be a base64 upload.
 */
export async function uploadReportPhoto(localUri: string, reportId: string): Promise<string> {
  const blob = await (await fetch(localUri)).blob();
  const objectRef = ref(storage, `reports/${reportId}/photo.jpg`);
  // contentType must be image/* to satisfy the create rule; the bucket is create-only so this
  // object can never be overwritten or deleted from the client.
  await uploadBytes(objectRef, blob, { contentType: 'image/jpeg' });
  return getDownloadURL(objectRef);
}
