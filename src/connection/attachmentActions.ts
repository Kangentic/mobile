import { UNKNOWN_UPLOAD_ERROR_CODE } from '@kangentic/protocol';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import { CapabilityError } from '@/channel';
import { deleteCachedCopy, prepareAttachment, readAttachmentPiece } from '@/attachments/attachmentPicker';
import { ATTACHMENTS_PER_DRAFT_MAX } from '@/attachments/attachmentRules';
import { isTaskSheetDraft, type AttachmentDelivery } from '@/attachments/attachmentTargets';
import { reportHandledError } from '@/observability/crashReporting';
import { RESTARTED_UPLOAD, selectDraftItems, useAttachmentStore, type AttachmentItem, type PickedAttachment } from '@/state/attachmentStore';
import { useChannelStore } from '@/state/channelStore';
import { pasteUploads } from './actions';
import { createAttachmentUploader, type AttachmentUploader } from './attachmentUpload';
import { requireVerbClient } from './connectionManager';

/**
 * What screens call to attach files (task #172). The source sheet adds picks,
 * a chip retries or removes one, and the composer and task sheets clear a draft
 * once its files went out. The uploads themselves run in `attachmentUpload.ts`.
 */

function waitUntilEstablished(): Promise<void> {
  if (useChannelStore.getState().established) return Promise.resolve();
  return new Promise((resolve) => {
    // A store subscription, not a session's onEstablished: a reconnect builds a
    // new session, and only the store outlives it.
    const unsubscribe = useChannelStore.subscribe((state) => {
      if (!state.established) return;
      unsubscribe();
      resolve();
    });
  });
}

/** Deletes the cache copies an item read from: the picker's copy and, for a re-encoded picture, the JPEG made from it. */
function releaseWorkingCopies(item: AttachmentItem): void {
  deleteCachedCopy(item.sourceUri);
  if (item.localUri !== null && item.localUri !== item.sourceUri) deleteCachedCopy(item.localUri);
}

/**
 * Once an item leaves the store, by any path (pasted, sent with a message or a
 * task, X on its chip, a task sheet closed, the unpair wipe), nothing reads its
 * working copies again, so they are deleted rather than left in the cache for
 * the system to clear. One subscription rather than a delete at each remove, so
 * a path added later cannot forget it. A retry or a refresh keeps the item and
 * so keeps its files: an expired upload goes again from them.
 */
function installWorkingCopyCleanup(): void {
  useAttachmentStore.subscribe((state, previousState) => {
    // Every removal builds a new `order`; a progress write keeps it.
    if (state.order === previousState.order) return;
    for (const localId of previousState.order) {
      if (state.itemsById[localId] !== undefined) continue;
      const removed = previousState.itemsById[localId];
      if (removed !== undefined) releaseWorkingCopies(removed);
    }
  });
}

/**
 * `attachment_sent` for usage analytics: which source sheet row picked the file
 * and where it went, never its name, type or size. Called once per item, at
 * delivery (a paste into the agent, or a send, Create or Save that carried it),
 * just before the item leaves the store, so it cannot be counted twice.
 */
function countDelivered(item: AttachmentItem): void {
  trackAnalyticsEvent('attachment_sent', { source: item.source, to: isTaskSheetDraft(item.draftKey) ? 'task' : 'session' });
}

let uploader: AttachmentUploader | null = null;

function attachmentUploader(): AttachmentUploader {
  if (uploader === null) {
    // Every item enters through addAttachments, which comes here first, so the
    // cleanup is in place before the store holds anything to clean.
    installWorkingCopyCleanup();
    uploader = createAttachmentUploader({
      verbs: requireVerbClient,
      waitUntilEstablished,
      prepare: (item) =>
        prepareAttachment({
          sourceUri: item.sourceUri,
          name: item.name,
          mediaType: item.mediaType,
          sizeBytes: item.sizeBytes,
          origin: item.origin,
        }),
      readPiece: readAttachmentPiece,
      paste: pasteUploads,
      reportUnexpected: (error) => reportHandledError('attachment-upload', error),
      onDelivered: countDelivered,
    });
  }
  return uploader;
}

/**
 * Puts picked files in a draft and starts sending them. A draft holds at most
 * ATTACHMENTS_PER_DRAFT_MAX files (the most ids one request may name, and what
 * keeps the chip row a short list); the source sheet already asks the pickers
 * for no more than the room left, and this holds the cap for any other caller.
 */
export function addAttachments(draftKey: string, projectId: string, delivery: AttachmentDelivery, picked: readonly PickedAttachment[]): void {
  const room = ATTACHMENTS_PER_DRAFT_MAX - selectDraftItems(useAttachmentStore.getState(), draftKey).length;
  const accepted = picked.slice(0, Math.max(0, room));
  if (accepted.length === 0) return;
  useAttachmentStore.getState().addPicked(draftKey, projectId, delivery, accepted);
  attachmentUploader().kick();
}

/** Retry on a "Not sent" chip: back to sending, and the uploader picks it up. */
export function retryAttachment(localId: string): void {
  useAttachmentStore.getState().retry(localId);
  attachmentUploader().kick();
}

/** The paperclip on a Terminal lens whose last file did not reach the agent: tries every failed one again. */
export function retryFailedPastes(sessionId: string): void {
  for (const item of selectDraftItems(useAttachmentStore.getState(), sessionId, 'paste')) {
    if (item.status === 'failed') useAttachmentStore.getState().retry(item.localId);
  }
  attachmentUploader().kick();
}

/** X on a chip: takes the file back and discards its upload. */
export function removeAttachment(localId: string): void {
  attachmentUploader().cancel(localId);
}

/**
 * A task sheet closed without Create or Save landing: nothing it picked stays
 * on the desktop against the device's upload cap. `keepUploadIds` are files
 * riding a Create or Save still in flight, which the desktop may be storing on
 * the task right now: they leave the draft with no discard, since nothing will
 * show them again, and the request's outcome decides the rest
 * (`clearSentAttachments` on success, a second discard on failure or on no
 * answer). A discard of a file the desktop did store, on a Create that landed
 * with its answer lost, finds the upload already consumed: the desktop refuses
 * it and the refusal is dropped.
 */
export function discardDraftAttachments(draftKey: string, keepUploadIds: readonly string[] = []): void {
  const keep = new Set(keepUploadIds);
  for (const item of selectDraftItems(useAttachmentStore.getState(), draftKey)) {
    if (item.uploadId !== null && keep.has(item.uploadId)) continue;
    attachmentUploader().cancel(item.localId);
  }
}

/**
 * A draft's files went out with a message, a new task or an edit: the desktop
 * holds them now (pasted, or stored on the task), so they leave the draft with
 * no discard. Only the files that request named: one picked while it was in
 * flight did not ride it, and stays in the draft for the next send.
 */
export function clearSentAttachments(draftKey: string, sentUploadIds: readonly string[], delivery?: AttachmentDelivery): void {
  const sent = new Set(sentUploadIds);
  const store = useAttachmentStore.getState();
  for (const item of selectDraftItems(store, draftKey, delivery)) {
    if (item.uploadId === null || !sent.has(item.uploadId)) continue;
    countDelivered(item);
    store.remove(item.localId);
  }
}

/** Whether a send failed because the desktop no longer holds one of the draft's uploads. */
export function isExpiredUploadRefusal(error: unknown): boolean {
  return error instanceof CapabilityError && error.code === UNKNOWN_UPLOAD_ERROR_CODE;
}

/**
 * After a send refused with `unknown-upload` (the desktop restarted, or a file
 * sat unused past its day): asks the desktop about each ready file and sends
 * again the ones it no longer holds. The person then taps Send again; nothing
 * is resent on their behalf.
 */
export async function refreshExpiredAttachments(draftKey: string, delivery?: AttachmentDelivery): Promise<void> {
  for (const item of selectDraftItems(useAttachmentStore.getState(), draftKey, delivery)) {
    const uploadId = item.uploadId;
    if (item.status !== 'ready' || uploadId === null) continue;
    try {
      await requireVerbClient().uploadAttachmentStatus(uploadId);
    } catch (error) {
      if (!isExpiredUploadRefusal(error)) continue;
      useAttachmentStore.getState().update(item.localId, { ...RESTARTED_UPLOAD, status: 'sending', failure: null });
    }
  }
  attachmentUploader().kick();
}
