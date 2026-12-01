import { UNKNOWN_UPLOAD_ERROR_CODE } from '@kangentic/protocol';
import { CapabilityError } from '@/channel';
import { prepareAttachment, readAttachmentPiece } from '@/attachments/attachmentPicker';
import type { AttachmentDelivery } from '@/attachments/attachmentTargets';
import { reportHandledError } from '@/observability/crashReporting';
import { selectDraftItems, useAttachmentStore, type PickedAttachment } from '@/state/attachmentStore';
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

let uploader: AttachmentUploader | null = null;

function attachmentUploader(): AttachmentUploader {
  uploader ??= createAttachmentUploader({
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
  });
  return uploader;
}

/** Puts picked files in a draft and starts sending them. */
export function addAttachments(draftKey: string, projectId: string, delivery: AttachmentDelivery, picked: readonly PickedAttachment[]): void {
  if (picked.length === 0) return;
  useAttachmentStore.getState().addPicked(draftKey, projectId, delivery, picked);
  attachmentUploader().kick();
}

/** Retry on a "Not sent" chip, or the Terminal lens's paperclip after "File not sent": a held upload is pasted again. */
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

/** A task sheet closed without Create or Save: nothing it picked stays on the desktop against the device's upload cap. */
export function discardDraftAttachments(draftKey: string): void {
  for (const item of selectDraftItems(useAttachmentStore.getState(), draftKey)) attachmentUploader().cancel(item.localId);
}

/**
 * A draft's files went out with a message, a new task or an edit: the desktop
 * holds them now (pasted, or stored on the task), so they leave the draft with
 * no discard.
 */
export function clearSentAttachments(draftKey: string, delivery?: AttachmentDelivery): void {
  const store = useAttachmentStore.getState();
  for (const item of selectDraftItems(store, draftKey, delivery)) {
    if (item.status === 'ready') store.remove(item.localId);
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
  const ready = selectDraftItems(useAttachmentStore.getState(), draftKey, delivery).filter(
    (item) => item.status === 'ready' && item.uploadId !== null,
  );
  for (const item of ready) {
    try {
      await requireVerbClient().uploadAttachmentStatus(item.uploadId as string);
    } catch (error) {
      if (!isExpiredUploadRefusal(error)) continue;
      useAttachmentStore.getState().update(item.localId, {
        status: 'sending',
        uploadId: null,
        pieceBytes: null,
        finished: false,
        progress: 0,
        failure: null,
      });
    }
  }
  attachmentUploader().kick();
}
