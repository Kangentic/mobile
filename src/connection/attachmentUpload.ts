import { UNKNOWN_UPLOAD_ERROR_CODE, UPLOAD_OUT_OF_ORDER_ERROR_CODE, UPLOAD_PIECE_MAX_BYTES } from '@kangentic/protocol';
import { CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError, type VerbClient } from '@/channel';
import type { PreparedAttachment } from '@/attachments/attachmentPicker';
import {
  ATTACHMENT_MAX_BYTES,
  UPLOAD_FAILED,
  UPLOAD_REQUEST_TIMEOUT_MS,
  UPLOAD_TOO_LARGE,
  failureCopyForCode,
} from '@/attachments/attachmentRules';
import { encodePiece, nextPiece, progressPercent } from '@/attachments/piecePlan';
import { RESTARTED_UPLOAD, useAttachmentStore, type AttachmentItem, type AttachmentItemPatch } from '@/state/attachmentStore';
import { CommandTerminalInputHeldError, NotConnectedError } from './connectionErrors';

/**
 * Sends picked files to the desktop over protocol 0.32.0's `upload-attachment`
 * (task #172): `begin`, the pieces in order, `finish`, and for the Terminal
 * lens a `paste` into the agent's input.
 *
 * One file at a time, first picked first sent, from `useAttachmentStore`.
 *
 * A dropped connection is NOT a failure (design 4): the file stays `sending`,
 * its spinner keeps turning, and once the channel is established again the
 * upload asks `status` and carries on from the bytes the desktop holds. A
 * request timeout is handled the same way, a few times over. The desktop
 * forgetting an upload (`unknown-upload`: it restarted, or the upload expired)
 * restarts it once from `begin`, which is why the picked file is kept until the
 * item is sent or removed. Only a refusal a retry cannot fix ends failed, with
 * the reason in a few words (`failureCopyForCode`).
 *
 * A paste is never repeated blindly: a paste whose answer was lost may already
 * be in the agent's input, so a failed paste waits for the person, who taps the
 * paperclip to paste the held upload again.
 *
 * The collaborators are injected so the vitest tier drives every branch with
 * no React Native runtime; `attachmentActions.ts` wires the real ones.
 */

/** The upload verbs the uploader calls, a fresh client per request so a reconnect's new client is used. */
export type UploadVerbs = Pick<
  VerbClient,
  'uploadAttachmentBegin' | 'uploadAttachmentPiece' | 'uploadAttachmentStatus' | 'uploadAttachmentFinish' | 'uploadAttachmentDiscard'
>;

export interface AttachmentUploaderDependencies {
  /** The connected verb client; throws NotConnectedError while the channel is down. */
  verbs: () => UploadVerbs;
  /** Resolves once the channel is established (at once if it already is). */
  waitUntilEstablished: () => Promise<void>;
  /** The re-encode and size read (`prepareAttachment`). */
  prepare: (item: AttachmentItem) => Promise<PreparedAttachment>;
  readPiece: (uri: string, offset: number, length: number) => Promise<Uint8Array>;
  /** The Terminal lens's paste, under the input hold (`pasteUploads`). */
  paste: (sessionId: string, uploadIds: readonly string[]) => Promise<void>;
  /** A failure nothing anticipated: the handled-error door's `attachment-upload` site. */
  reportUnexpected: (error: unknown) => void;
  /**
   * A file reached its destination: pasted into the agent's input. Called once
   * per resolved paste, as the item leaves the store (or after a cancel that
   * raced the paste already removed it). Injected, like `reportUnexpected`, so
   * this module imports no reporting of any kind (usage analytics counts it).
   */
  onDelivered: (item: AttachmentItem) => void;
}

export interface AttachmentUploader {
  /** Starts sending whatever waits, unless a send is already running. */
  kick: () => void;
  /** Takes an item back (X on a chip, a task sheet closed unsaved): stops it and discards its upload. */
  cancel: (localId: string) => void;
  /** Resolves when nothing is being sent. For tests. */
  whenIdle: () => Promise<void>;
}

/**
 * Timeouts in a row, with no progress between them, before a file has failed.
 * Progress is an upload begun or a piece taken: a `status` answer is NOT
 * progress, or a desktop that answers `status` but never takes a piece would
 * refill the budget after every timeout and keep the file sending forever.
 */
const MAX_CONSECUTIVE_TIMEOUTS = 3;

/** `upload-out-of-order` recoveries (ask `status`, send from there) before giving up. */
const MAX_OUT_OF_ORDER_RECOVERIES = 3;

const REQUEST_OPTIONS = { timeoutMs: UPLOAD_REQUEST_TIMEOUT_MS };

interface SendBudget {
  restartsLeft: number;
  outOfOrderLeft: number;
  timeoutsLeft: number;
}

/** A dropped channel, or none yet: wait for the next established session. */
function isChannelDown(error: unknown): boolean {
  return error instanceof ChannelDisconnectedError || error instanceof NotConnectedError;
}

/** Failures that are part of normal use and say nothing about a defect, so they are never reported. */
function isExpectedFailure(error: unknown): boolean {
  return (
    error instanceof CapabilityError ||
    error instanceof CapabilityTimeoutError ||
    isChannelDown(error) ||
    error instanceof CommandTerminalInputHeldError
  );
}

/** What a failed request leads to while the file's bytes are going up. */
type UploadRecovery = 'wait' | 'again' | 'give-up';

export function createAttachmentUploader(dependencies: AttachmentUploaderDependencies): AttachmentUploader {
  let pumping: Promise<void> | null = null;

  function current(localId: string): AttachmentItem | undefined {
    return useAttachmentStore.getState().itemsById[localId];
  }

  function update(localId: string, patch: AttachmentItemPatch): void {
    useAttachmentStore.getState().update(localId, patch);
  }

  function fail(localId: string, failure: string): void {
    update(localId, { status: 'failed', failure });
  }

  function nextSendingId(): string | null {
    const state = useAttachmentStore.getState();
    for (const localId of state.order) {
      if (state.itemsById[localId]?.status === 'sending') return localId;
    }
    return null;
  }

  function discardQuietly(uploadId: string): void {
    try {
      void dependencies
        .verbs()
        .uploadAttachmentDiscard(uploadId)
        .catch(() => undefined);
    } catch {
      // Not connected: the desktop drops an unused upload on its own after a day.
    }
  }

  function classifyUploadFailure(localId: string, error: unknown, budget: SendBudget): UploadRecovery {
    if (isChannelDown(error)) return 'wait';
    if (error instanceof CapabilityTimeoutError) {
      budget.timeoutsLeft -= 1;
      return budget.timeoutsLeft > 0 ? 'wait' : 'give-up';
    }
    if (error instanceof CapabilityError && error.code === UNKNOWN_UPLOAD_ERROR_CODE && budget.restartsLeft > 0) {
      budget.restartsLeft -= 1;
      update(localId, RESTARTED_UPLOAD);
      return 'again';
    }
    if (error instanceof CapabilityError && error.code === UPLOAD_OUT_OF_ORDER_ERROR_CODE && budget.outOfOrderLeft > 0) {
      budget.outOfOrderLeft -= 1;
      return 'again';
    }
    return 'give-up';
  }

  async function prepareIfNeeded(localId: string): Promise<void> {
    const item = current(localId);
    if (item === undefined || item.localUri !== null) return;
    const prepared = await dependencies.prepare(item);
    update(localId, {
      localUri: prepared.localUri,
      name: prepared.name,
      mediaType: prepared.mediaType,
      sizeBytes: prepared.sizeBytes,
    });
  }

  /** Begin (or ask where a begun upload stands), send every missing piece, then finish. */
  async function uploadBytes(localId: string, budget: SendBudget): Promise<void> {
    const item = current(localId);
    if (item === undefined || item.finished) return;
    const sizeBytes = item.sizeBytes ?? 0;
    const localUri = item.localUri ?? item.sourceUri;
    let uploadId = item.uploadId;
    let receivedBytes: number;
    let pieceBytes: number;
    if (uploadId === null) {
      const begun = await dependencies
        .verbs()
        .uploadAttachmentBegin({ projectId: item.projectId, filename: item.name, mediaType: item.mediaType, sizeBytes }, REQUEST_OPTIONS);
      if (current(localId) === undefined) {
        discardQuietly(begun.uploadId);
        return;
      }
      uploadId = begun.uploadId;
      receivedBytes = 0;
      pieceBytes = begun.pieceBytes;
      update(localId, { uploadId, pieceBytes, progress: 0 });
      // An upload begun is progress. A `status` answer below is not (see
      // MAX_CONSECUTIVE_TIMEOUTS), so the resume branch leaves the budget alone.
      budget.timeoutsLeft = MAX_CONSECUTIVE_TIMEOUTS;
    } else {
      const status = await dependencies.verbs().uploadAttachmentStatus(uploadId, REQUEST_OPTIONS);
      if (current(localId) === undefined) return;
      receivedBytes = status.receivedBytes;
      pieceBytes = item.pieceBytes ?? UPLOAD_PIECE_MAX_BYTES;
      update(localId, { progress: progressPercent(receivedBytes, sizeBytes) });
      if (status.finished) {
        update(localId, { finished: true, progress: 100 });
        return;
      }
    }
    for (let piece = nextPiece(receivedBytes, sizeBytes, pieceBytes); piece !== null; piece = nextPiece(receivedBytes, sizeBytes, pieceBytes)) {
      const bytes = await dependencies.readPiece(localUri, piece.offset, piece.length);
      if (bytes.length !== piece.length) throw new Error('A piece read short of its length');
      if (current(localId) === undefined) return;
      const answer = await dependencies
        .verbs()
        .uploadAttachmentPiece({ uploadId, offset: piece.offset, data: encodePiece(bytes) }, REQUEST_OPTIONS);
      if (current(localId) === undefined) return;
      receivedBytes = answer.receivedBytes;
      budget.timeoutsLeft = MAX_CONSECUTIVE_TIMEOUTS;
      update(localId, { progress: progressPercent(receivedBytes, sizeBytes) });
    }
    await dependencies.verbs().uploadAttachmentFinish(uploadId, REQUEST_OPTIONS);
    if (current(localId) === undefined) return;
    update(localId, { finished: true, progress: 100 });
  }

  /** Get every byte to the desktop, riding out drops, timeouts and one forgotten upload. */
  async function uploadWithRecovery(localId: string, budget: SendBudget): Promise<void> {
    for (;;) {
      try {
        await uploadBytes(localId, budget);
        return;
      } catch (error) {
        if (current(localId) === undefined) return;
        const recovery = classifyUploadFailure(localId, error, budget);
        if (recovery === 'give-up') throw error;
        if (recovery === 'wait') await dependencies.waitUntilEstablished();
        if (current(localId) === undefined) return;
      }
    }
  }

  /** Paste once. `restart` means the desktop forgot the upload and it goes up again first. */
  async function pasteOnce(localId: string, budget: SendBudget): Promise<'done' | 'restart'> {
    const item = current(localId);
    if (item === undefined || item.uploadId === null) return 'done';
    try {
      await dependencies.paste(item.draftKey, [item.uploadId]);
    } catch (error) {
      if (error instanceof CapabilityError && error.code === UNKNOWN_UPLOAD_ERROR_CODE && budget.restartsLeft > 0) {
        budget.restartsLeft -= 1;
        update(localId, RESTARTED_UPLOAD);
        return 'restart';
      }
      throw error;
    }
    // Pasted: the file is in the agent's input, nothing is left to show. It
    // counts as delivered even when a cancel raced the paste and already
    // removed the chip: the paste resolved, so the desktop has the file in the
    // agent's input whatever the phone shows. Only the remove reads the store
    // again, so it never removes an item twice.
    dependencies.onDelivered(item);
    if (current(localId) !== undefined) useAttachmentStore.getState().remove(localId);
    return 'done';
  }

  function settleFailure(localId: string, error: unknown): void {
    if (!isExpectedFailure(error)) dependencies.reportUnexpected(error);
    fail(localId, error instanceof CapabilityError ? failureCopyForCode(error.code) : UPLOAD_FAILED);
  }

  async function sendOne(localId: string): Promise<void> {
    const budget: SendBudget = { restartsLeft: 1, outOfOrderLeft: MAX_OUT_OF_ORDER_RECOVERIES, timeoutsLeft: MAX_CONSECUTIVE_TIMEOUTS };
    try {
      await prepareIfNeeded(localId);
      const prepared = current(localId);
      if (prepared === undefined) return;
      if (prepared.sizeBytes !== null && prepared.sizeBytes > ATTACHMENT_MAX_BYTES) {
        fail(localId, UPLOAD_TOO_LARGE);
        return;
      }
      for (;;) {
        await uploadWithRecovery(localId, budget);
        const uploaded = current(localId);
        if (uploaded === undefined) return;
        if (uploaded.delivery === 'hold') {
          update(localId, { status: 'ready', progress: 100, failure: null });
          return;
        }
        if ((await pasteOnce(localId, budget)) === 'done') return;
      }
    } catch (error) {
      if (current(localId) === undefined) return;
      settleFailure(localId, error);
    }
  }

  async function pump(): Promise<void> {
    for (let localId = nextSendingId(); localId !== null; localId = nextSendingId()) {
      await sendOne(localId);
      const settled = current(localId);
      // Every path above leaves the item ready, failed or gone. One still
      // sending would be picked again at once and spin the pump, so it is
      // ended here rather than trusted.
      if (settled !== undefined && settled.status === 'sending') fail(localId, UPLOAD_FAILED);
    }
  }

  function kick(): void {
    if (pumping !== null) return;
    pumping = pump().finally(() => {
      pumping = null;
      if (nextSendingId() !== null) kick();
    });
  }

  function cancel(localId: string): void {
    const item = current(localId);
    if (item === undefined) return;
    useAttachmentStore.getState().remove(localId);
    if (item.uploadId !== null) discardQuietly(item.uploadId);
  }

  async function whenIdle(): Promise<void> {
    while (pumping !== null) await pumping;
  }

  return { kick, cancel, whenIdle };
}
