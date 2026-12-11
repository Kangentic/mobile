/**
 * The uploader (task #172, protocol 0.32.0's upload-attachment), driven with a
 * fake desktop behind the upload verbs:
 *
 * - begin, pieces in order, finish; a held file ends ready, a pasted one is
 *   pasted and leaves the draft;
 * - a dropped channel or a timeout pauses the file (still sending) and resumes
 *   from `status` once the channel is back, never failed;
 * - `unknown-upload` restarts once from begin; `upload-out-of-order` carries
 *   on from status; refusals a retry cannot fix end with their copy;
 * - a paste is never repeated blindly, and the paperclip's retry re-pastes the
 *   held upload without sending it again;
 * - a cancel stops the file and discards its upload.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  UploadAttachmentBeginResponsePayload,
  UploadAttachmentFinishResponsePayload,
  UploadAttachmentPieceResponsePayload,
  UploadAttachmentStatusResponsePayload,
} from '@kangentic/protocol';
import { base64UrlDecode } from '@kangentic/protocol';
import { CapabilityError } from '@/channel/verbClient';
import { CapabilityTimeoutError, ChannelDisconnectedError } from '@/channel/capabilityClient';
import { UPLOAD_FAILED, UPLOAD_TOO_LARGE, UPLOAD_TOO_MANY_FILES, UPLOAD_UPDATE_DESKTOP } from '@/attachments/attachmentRules';
import { CommandTerminalInputHeldError, NotConnectedError } from '@/connection/connectionErrors';
import { createAttachmentUploader, type AttachmentUploaderDependencies, type UploadVerbs } from '@/connection/attachmentUpload';
import { useAttachmentStore, type AttachmentItem } from '@/state/attachmentStore';
import { waitUntil } from '../helpers/async';

const PIECE_BYTES = 4;

interface FakeUpload {
  projectId: string;
  filename: string;
  sizeBytes: number;
  received: number[];
  finished: boolean;
}

type FakeCall =
  | { action: 'begin'; filename: string; sizeBytes: number }
  | { action: 'piece'; uploadId: string; offset: number }
  | { action: 'status'; uploadId: string }
  | { action: 'finish'; uploadId: string }
  | { action: 'discard'; uploadId: string };

/**
 * A desktop that keeps uploads the way upload-store.ts does: a piece must
 * start at the bytes held, `status` says where an upload stands, and an id it
 * does not hold is `unknown-upload`. `failNext` throws an error in place of the
 * next call to one action, once.
 */
class FakeDesktop implements UploadVerbs {
  readonly uploads = new Map<string, FakeUpload>();
  readonly calls: FakeCall[] = [];
  private nextUploadNumber = 1;
  private readonly pendingFailures = new Map<FakeCall['action'], unknown[]>();

  failNext(action: FakeCall['action'], error: unknown): void {
    this.pendingFailures.set(action, [...(this.pendingFailures.get(action) ?? []), error]);
  }

  forget(uploadId: string): void {
    this.uploads.delete(uploadId);
  }

  private maybeFail(action: FakeCall['action']): void {
    const queued = this.pendingFailures.get(action);
    if (queued === undefined || queued.length === 0) return;
    const [error, ...rest] = queued;
    this.pendingFailures.set(action, rest);
    throw error;
  }

  private held(uploadId: string): FakeUpload {
    const upload = this.uploads.get(uploadId);
    if (upload === undefined) throw new CapabilityError('upload-attachment', 'The upload is gone', 'unknown-upload');
    return upload;
  }

  async uploadAttachmentBegin(input: { projectId: string; filename: string; mediaType: string; sizeBytes: number }): Promise<UploadAttachmentBeginResponsePayload> {
    this.calls.push({ action: 'begin', filename: input.filename, sizeBytes: input.sizeBytes });
    this.maybeFail('begin');
    const uploadId = `upload-${this.nextUploadNumber}`;
    this.nextUploadNumber += 1;
    this.uploads.set(uploadId, { projectId: input.projectId, filename: input.filename, sizeBytes: input.sizeBytes, received: [], finished: input.sizeBytes === 0 });
    return { uploadId, pieceBytes: PIECE_BYTES };
  }

  async uploadAttachmentPiece(input: { uploadId: string; offset: number; data: string }): Promise<UploadAttachmentPieceResponsePayload> {
    this.calls.push({ action: 'piece', uploadId: input.uploadId, offset: input.offset });
    this.maybeFail('piece');
    const upload = this.held(input.uploadId);
    if (input.offset !== upload.received.length) throw new CapabilityError('upload-attachment', 'Out of order', 'upload-out-of-order');
    upload.received.push(...base64UrlDecode(input.data));
    return { receivedBytes: upload.received.length };
  }

  async uploadAttachmentStatus(uploadId: string): Promise<UploadAttachmentStatusResponsePayload> {
    this.calls.push({ action: 'status', uploadId });
    this.maybeFail('status');
    const upload = this.held(uploadId);
    return { receivedBytes: upload.received.length, finished: upload.finished };
  }

  async uploadAttachmentFinish(uploadId: string): Promise<UploadAttachmentFinishResponsePayload> {
    this.calls.push({ action: 'finish', uploadId });
    this.maybeFail('finish');
    const upload = this.held(uploadId);
    if (upload.received.length !== upload.sizeBytes) throw new CapabilityError('upload-attachment', 'Incomplete', 'upload-incomplete');
    upload.finished = true;
    return { uploadId, sizeBytes: upload.sizeBytes, mediaType: 'image/jpeg' };
  }

  async uploadAttachmentDiscard(uploadId: string): Promise<{ discarded: boolean }> {
    this.calls.push({ action: 'discard', uploadId });
    return { discarded: this.uploads.delete(uploadId) };
  }

  actions(): FakeCall['action'][] {
    return this.calls.map((call) => call.action);
  }
}

const FILE_BYTES = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

interface Harness {
  desktop: FakeDesktop;
  dependencies: AttachmentUploaderDependencies;
  paste: ReturnType<typeof vi.fn>;
  reportUnexpected: ReturnType<typeof vi.fn>;
  onDelivered: ReturnType<typeof vi.fn>;
  /** Resolves the uploader's current wait for the channel. */
  reconnect: () => void;
  waits: () => number;
}

function harness(overrides: Partial<AttachmentUploaderDependencies> = {}): Harness {
  const desktop = new FakeDesktop();
  const paste = vi.fn(async (_sessionId: string, _uploadIds: readonly string[]) => undefined);
  const reportUnexpected = vi.fn();
  const onDelivered = vi.fn((_item: AttachmentItem) => undefined);
  let pendingReconnect: (() => void) | null = null;
  let waitCount = 0;
  const dependencies: AttachmentUploaderDependencies = {
    verbs: () => desktop,
    waitUntilEstablished: () => {
      waitCount += 1;
      return new Promise<void>((resolve) => {
        pendingReconnect = resolve;
      });
    },
    prepare: async (item: AttachmentItem) => ({ localUri: item.sourceUri, name: item.name, mediaType: item.mediaType, sizeBytes: FILE_BYTES.length }),
    readPiece: async (_uri: string, offset: number, length: number) => FILE_BYTES.slice(offset, offset + length),
    paste,
    reportUnexpected,
    onDelivered,
    ...overrides,
  };
  return {
    desktop,
    dependencies,
    paste,
    reportUnexpected,
    onDelivered,
    reconnect: () => {
      const resolve = pendingReconnect;
      pendingReconnect = null;
      resolve?.();
    },
    waits: () => waitCount,
  };
}

function addFile(draftKey: string, delivery: 'paste' | 'hold' = 'hold', name = 'photo.jpg'): string {
  const [localId] = useAttachmentStore
    .getState()
    .addPicked(draftKey, 'project-1', delivery, [{ uri: `file:///cache/${name}`, name, mediaType: 'image/jpeg', sizeBytes: null, origin: 'photo', source: 'photos', thumbUri: null }]);
  return localId;
}

function itemOf(localId: string): AttachmentItem | undefined {
  return useAttachmentStore.getState().itemsById[localId];
}

/** Lets every queued promise callback run, so an uploader blocked on a wait has reached it. */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
}

describe('the attachment uploader', () => {
  beforeEach(() => {
    useAttachmentStore.getState().reset();
  });

  it('sends a held file as begin, pieces in order from the bytes held, then finish, and leaves it ready', async () => {
    const { desktop, dependencies, reportUnexpected } = harness();
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.calls).toEqual([
      { action: 'begin', filename: 'photo.jpg', sizeBytes: 10 },
      { action: 'piece', uploadId: 'upload-1', offset: 0 },
      { action: 'piece', uploadId: 'upload-1', offset: 4 },
      { action: 'piece', uploadId: 'upload-1', offset: 8 },
      { action: 'finish', uploadId: 'upload-1' },
    ]);
    expect(desktop.uploads.get('upload-1')?.received).toEqual([...FILE_BYTES]);
    expect(itemOf(localId)).toMatchObject({ status: 'ready', progress: 100, uploadId: 'upload-1', finished: true, failure: null });
    expect(reportUnexpected).not.toHaveBeenCalled();
  });

  it('sends files one at a time, first picked first', async () => {
    const { desktop, dependencies } = harness();
    const uploader = createAttachmentUploader(dependencies);
    addFile('session-1', 'hold', 'first.jpg');
    addFile('create:project-1', 'hold', 'second.jpg');

    uploader.kick();
    await uploader.whenIdle();

    const begins = desktop.calls.filter((call) => call.action === 'begin').map((call) => (call.action === 'begin' ? call.filename : ''));
    expect(begins).toEqual(['first.jpg', 'second.jpg']);
    expect(desktop.actions().indexOf('finish')).toBeLessThan(desktop.actions().lastIndexOf('begin'));
  });

  it('pauses on a dropped channel, still sending, and resumes from status once it is back', async () => {
    const { desktop, dependencies, reportUnexpected, reconnect, waits } = harness();
    // The SECOND piece's answer is lost to the drop: the first is let through.
    const realPiece = desktop.uploadAttachmentPiece.bind(desktop);
    let pieceCount = 0;
    desktop.uploadAttachmentPiece = async (input) => {
      pieceCount += 1;
      if (pieceCount === 2) {
        desktop.calls.push({ action: 'piece', uploadId: input.uploadId, offset: input.offset });
        throw new ChannelDisconnectedError('Channel disconnected');
      }
      return realPiece(input);
    };
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await settle();
    expect(waits()).toBe(1);
    expect(itemOf(localId)).toMatchObject({ status: 'sending', failure: null });

    reconnect();
    await uploader.whenIdle();

    const afterDrop = desktop.calls.slice(desktop.calls.findIndex((call) => call.action === 'status'));
    expect(afterDrop[0]).toEqual({ action: 'status', uploadId: 'upload-1' });
    expect(afterDrop[1]).toEqual({ action: 'piece', uploadId: 'upload-1', offset: 4 });
    expect(desktop.uploads.get('upload-1')?.received).toEqual([...FILE_BYTES]);
    expect(itemOf(localId)?.status).toBe('ready');
    expect(reportUnexpected).not.toHaveBeenCalled();
  });

  it('rides out a request timeout the same way, from status', async () => {
    const { desktop, dependencies, reconnect } = harness();
    desktop.failNext('finish', new CapabilityTimeoutError('upload-attachment'));
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await settle();
    reconnect();
    await uploader.whenIdle();

    expect(desktop.actions().slice(-3)).toEqual(['finish', 'status', 'finish']);
    expect(itemOf(localId)?.status).toBe('ready');
  });

  it('ends failed after three timeouts in a row with no answer between them, and reports nothing', async () => {
    const { desktop, dependencies, reconnect, reportUnexpected } = harness();
    for (let attempt = 0; attempt < 3; attempt += 1) desktop.failNext('begin', new CapabilityTimeoutError('upload-attachment'));
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await settle();
      reconnect();
    }
    await uploader.whenIdle();

    expect(desktop.actions()).toEqual(['begin', 'begin', 'begin']);
    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_FAILED });
    expect(reportUnexpected).not.toHaveBeenCalled();
  });

  it('restarts once from begin when the desktop forgot the upload, and gives up the second time', async () => {
    const { desktop, dependencies } = harness();
    const realPiece = desktop.uploadAttachmentPiece.bind(desktop);
    let forgotten = 0;
    desktop.uploadAttachmentPiece = async (input) => {
      if (input.offset === 4 && forgotten < 2) {
        forgotten += 1;
        desktop.forget(input.uploadId);
      }
      return realPiece(input);
    };
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.actions().filter((action) => action === 'begin')).toHaveLength(2);
    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_FAILED });
  });

  it('carries on from status after upload-out-of-order', async () => {
    const { desktop, dependencies } = harness();
    desktop.failNext('piece', new CapabilityError('upload-attachment', 'Out of order', 'upload-out-of-order'));
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.actions().slice(0, 3)).toEqual(['begin', 'piece', 'status']);
    expect(itemOf(localId)?.status).toBe('ready');
    expect(desktop.uploads.get('upload-1')?.received).toEqual([...FILE_BYTES]);
  });

  it.each([
    ['attachment-too-large', UPLOAD_TOO_LARGE],
    ['unsupported-verb', UPLOAD_UPDATE_DESKTOP],
    ['upload-limit', UPLOAD_TOO_MANY_FILES],
    ['unknown-project', UPLOAD_FAILED],
  ] as const)('ends %s with its copy, unreported', async (code, failure) => {
    const { desktop, dependencies, reportUnexpected } = harness();
    desktop.failNext('begin', new CapabilityError('upload-attachment', 'Refused', code));
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure });
    expect(reportUnexpected).not.toHaveBeenCalled();
  });

  it('refuses a file over the cap before asking the desktop anything', async () => {
    const { desktop, dependencies } = harness({
      prepare: async (item) => ({ localUri: item.sourceUri, name: item.name, mediaType: item.mediaType, sizeBytes: 10 * 1024 * 1024 + 1 }),
    });
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.calls).toEqual([]);
    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_TOO_LARGE });
  });

  it('reports a failure nothing anticipated, through the attachment-upload door, and ends failed', async () => {
    const readFailure = new Error('read failed');
    const { dependencies, reportUnexpected } = harness({
      readPiece: async () => {
        throw readFailure;
      },
    });
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(reportUnexpected).toHaveBeenCalledWith(readFailure);
    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_FAILED });
  });

  it('pastes a Terminal lens file once it arrives, then drops it from the draft', async () => {
    const { desktop, dependencies, paste, onDelivered } = harness();
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1', 'paste');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.actions().at(-1)).toBe('finish');
    expect(paste).toHaveBeenCalledTimes(1);
    expect(paste).toHaveBeenCalledWith('session-1', ['upload-1']);
    expect(itemOf(localId)).toBeUndefined();
    // Delivered once, with the item as it stood (usage analytics reads its source and draft).
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(onDelivered).toHaveBeenCalledWith(expect.objectContaining({ localId, draftKey: 'session-1', source: 'photos' }));
  });

  it('counts no delivery for a held file, which a send, Create or Save delivers instead', async () => {
    const { dependencies, onDelivered } = harness();
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(itemOf(localId)?.status).toBe('ready');
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it('counts a delivery once for a file cancelled while its paste was in flight: the paste still reached the agent', async () => {
    let finishPaste: () => void = () => undefined;
    const { dependencies, paste, onDelivered } = harness();
    paste.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finishPaste = () => resolve(undefined);
        }),
    );
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1', 'paste');

    uploader.kick();
    await waitUntil(() => paste.mock.calls.length === 1);
    uploader.cancel(localId);
    finishPaste();
    await uploader.whenIdle();

    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(onDelivered).toHaveBeenCalledWith(expect.objectContaining({ localId, draftKey: 'session-1', source: 'photos' }));
    expect(itemOf(localId)).toBeUndefined();
  });

  it('never repeats a paste whose answer was lost; the retry pastes the held upload without sending it again', async () => {
    const { desktop, dependencies, paste, onDelivered } = harness();
    paste.mockRejectedValueOnce(new ChannelDisconnectedError('Channel disconnected'));
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1', 'paste');

    uploader.kick();
    await uploader.whenIdle();

    expect(paste).toHaveBeenCalledTimes(1);
    expect(itemOf(localId)).toMatchObject({ status: 'failed', uploadId: 'upload-1', finished: true });
    expect(onDelivered).not.toHaveBeenCalled();

    const callsBeforeRetry = desktop.calls.length;
    useAttachmentStore.getState().retry(localId);
    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.calls.length).toBe(callsBeforeRetry);
    expect(paste).toHaveBeenCalledTimes(2);
    expect(paste).toHaveBeenLastCalledWith('session-1', ['upload-1']);
    expect(itemOf(localId)).toBeUndefined();
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it('leaves a paste refused while the agent has a prompt open for the paperclip, unreported', async () => {
    const { dependencies, paste, reportUnexpected } = harness();
    paste.mockRejectedValueOnce(new CapabilityError('upload-attachment', 'The agent has a prompt or dialog open; send the files once it closes'));
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1', 'paste');

    uploader.kick();
    await uploader.whenIdle();

    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_FAILED, finished: true });
    expect(reportUnexpected).not.toHaveBeenCalled();
  });

  it('sends a file again before pasting when the desktop forgot it', async () => {
    const { desktop, dependencies, paste } = harness();
    paste.mockRejectedValueOnce(new CapabilityError('upload-attachment', 'Gone', 'unknown-upload'));
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1', 'paste');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.actions().filter((action) => action === 'begin')).toHaveLength(2);
    expect(paste).toHaveBeenCalledTimes(2);
    expect(paste).toHaveBeenLastCalledWith('session-1', ['upload-2']);
    expect(itemOf(localId)).toBeUndefined();
  });

  it('stops a cancelled file and discards its upload', async () => {
    const { desktop, dependencies, reconnect } = harness();
    desktop.failNext('piece', new ChannelDisconnectedError('Channel disconnected'));
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await settle();
    uploader.cancel(localId);
    reconnect();
    await uploader.whenIdle();

    expect(itemOf(localId)).toBeUndefined();
    expect(desktop.calls.at(-1)).toEqual({ action: 'discard', uploadId: 'upload-1' });
    expect(desktop.calls.filter((call) => call.action === 'piece')).toHaveLength(1);
  });

  // X on a chip is pressed from a render handler, and a chip spins for as long
  // as the phone is offline, so that is exactly when a person presses it.
  it('takes a file back while disconnected without throwing, though there is no channel to discard it over', () => {
    const { dependencies } = harness({
      verbs: () => {
        throw new NotConnectedError();
      },
    });
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');
    useAttachmentStore.getState().update(localId, { uploadId: 'upload-held' });

    expect(() => uploader.cancel(localId)).not.toThrow();
    expect(itemOf(localId)).toBeUndefined();
  });

  it('sends a file again only once when the desktop keeps forgetting it at the paste', async () => {
    const { desktop, dependencies, paste } = harness();
    let pasteCalls = 0;
    paste.mockImplementation(async () => {
      pasteCalls += 1;
      // A bound, so an unbounded re-upload fails this test instead of hanging it.
      if (pasteCalls > 5) return undefined;
      throw new CapabilityError('upload-attachment', 'Gone', 'unknown-upload');
    });
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1', 'paste');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.actions().filter((action) => action === 'begin')).toHaveLength(2);
    expect(paste).toHaveBeenCalledTimes(2);
    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_FAILED });
  });

  /** Waits that resolve at once, for tests that ride through several pauses. */
  const immediateWait = { waitUntilEstablished: async () => undefined };

  it('ends failed when status answers but every piece times out, instead of retrying forever', async () => {
    const { desktop, dependencies, reportUnexpected } = harness(immediateWait);
    let pieceCalls = 0;
    desktop.uploadAttachmentPiece = async (input) => {
      pieceCalls += 1;
      desktop.calls.push({ action: 'piece', uploadId: input.uploadId, offset: input.offset });
      // A bound, so the old unbounded retry fails this test instead of hanging it.
      if (pieceCalls > 20) throw new Error('the uploader kept retrying a piece that never lands');
      throw new CapabilityTimeoutError('upload-attachment');
    };
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.actions()).toEqual(['begin', 'piece', 'status', 'piece', 'status', 'piece']);
    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_FAILED });
    expect(reportUnexpected).not.toHaveBeenCalled();
  });

  it('refills the timeout budget after every acknowledged piece, so each piece may time out once', async () => {
    const { desktop, dependencies } = harness(immediateWait);
    const realPiece = desktop.uploadAttachmentPiece.bind(desktop);
    const timedOutOffsets = new Set<number>();
    desktop.uploadAttachmentPiece = async (input) => {
      if (!timedOutOffsets.has(input.offset)) {
        timedOutOffsets.add(input.offset);
        desktop.calls.push({ action: 'piece', uploadId: input.uploadId, offset: input.offset });
        throw new CapabilityTimeoutError('upload-attachment');
      }
      return realPiece(input);
    };
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(timedOutOffsets.size).toBe(3);
    expect(desktop.uploads.get('upload-1')?.received).toEqual([...FILE_BYTES]);
    expect(itemOf(localId)).toMatchObject({ status: 'ready', finished: true });
  });

  it('marks an upload finished on resume when status says so, with no piece and no finish', async () => {
    const { desktop, dependencies } = harness();
    desktop.uploads.set('upload-held', { projectId: 'project-1', filename: 'photo.jpg', sizeBytes: 10, received: [...FILE_BYTES], finished: true });
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');
    useAttachmentStore.getState().update(localId, { uploadId: 'upload-held', localUri: 'file:///cache/photo.jpg', sizeBytes: 10, pieceBytes: PIECE_BYTES });

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.calls).toEqual([{ action: 'status', uploadId: 'upload-held' }]);
    expect(itemOf(localId)).toMatchObject({ status: 'ready', finished: true, progress: 100 });
  });

  it('reports a read that comes back short of the piece and ends failed', async () => {
    const { desktop, dependencies, reportUnexpected } = harness({
      readPiece: async (_uri: string, offset: number, length: number) => FILE_BYTES.slice(offset, offset + length - 1),
    });
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.actions()).toEqual(['begin']);
    expect(reportUnexpected).toHaveBeenCalledTimes(1);
    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_FAILED });
  });

  it('recovers from upload-out-of-order three times, then ends the file failed', async () => {
    const { desktop, dependencies } = harness();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      desktop.failNext('piece', new CapabilityError('upload-attachment', 'Out of order', 'upload-out-of-order'));
    }
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await uploader.whenIdle();

    expect(desktop.actions()).toEqual(['begin', 'piece', 'status', 'piece', 'status', 'piece', 'status', 'piece']);
    expect(itemOf(localId)?.status).toBe('failed');
  });

  it('discards the upload a begin returns after the file was cancelled, and the item stays gone', async () => {
    const { desktop, dependencies } = harness();
    const realBegin = desktop.uploadAttachmentBegin.bind(desktop);
    let releaseBegin: () => void = () => undefined;
    const beginGate = new Promise<void>((resolve) => {
      releaseBegin = resolve;
    });
    desktop.uploadAttachmentBegin = async (input) => {
      const answer = await realBegin(input);
      await beginGate;
      return answer;
    };
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await settle();
    uploader.cancel(localId);
    releaseBegin();
    await uploader.whenIdle();
    await settle();

    expect(itemOf(localId)).toBeUndefined();
    expect(desktop.calls.at(-1)).toEqual({ action: 'discard', uploadId: 'upload-1' });
    expect(desktop.actions()).not.toContain('piece');
  });

  it('resumes a retried failed hold item from status, with no new begin and no second prepare', async () => {
    const prepare = vi.fn(async (item: AttachmentItem) => ({ localUri: item.sourceUri, name: item.name, mediaType: item.mediaType, sizeBytes: 10 }));
    const { desktop, dependencies } = harness({ prepare });
    desktop.uploads.set('upload-held', { projectId: 'project-1', filename: 'photo.jpg', sizeBytes: 10, received: [...FILE_BYTES.slice(0, 4)], finished: false });
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1', 'hold');
    useAttachmentStore.getState().update(localId, {
      uploadId: 'upload-held',
      localUri: 'file:///cache/photo.jpg',
      sizeBytes: 10,
      pieceBytes: PIECE_BYTES,
      status: 'failed',
      failure: UPLOAD_FAILED,
    });

    useAttachmentStore.getState().retry(localId);
    uploader.kick();
    await uploader.whenIdle();

    expect(prepare).not.toHaveBeenCalled();
    expect(desktop.actions()).toEqual(['status', 'piece', 'piece', 'finish']);
    expect(desktop.calls[1]).toEqual({ action: 'piece', uploadId: 'upload-held', offset: 4 });
    expect(desktop.uploads.get('upload-held')?.received).toEqual([...FILE_BYTES]);
    expect(itemOf(localId)).toMatchObject({ status: 'ready', finished: true });
  });

  it('waits for the channel on a NotConnectedError, neither failing the file nor reporting it', async () => {
    const { desktop, dependencies, reconnect, reportUnexpected, waits } = harness();
    let attempts = 0;
    dependencies.verbs = () => {
      attempts += 1;
      if (attempts === 1) throw new NotConnectedError();
      return desktop;
    };
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1');

    uploader.kick();
    await settle();
    expect(waits()).toBe(1);
    expect(itemOf(localId)).toMatchObject({ status: 'sending', failure: null });

    reconnect();
    await uploader.whenIdle();

    expect(itemOf(localId)?.status).toBe('ready');
    expect(reportUnexpected).not.toHaveBeenCalled();
  });

  it('does not report a paste held back by a Command Terminal that is still starting', async () => {
    const { dependencies, paste, reportUnexpected } = harness();
    paste.mockRejectedValueOnce(new CommandTerminalInputHeldError());
    const uploader = createAttachmentUploader(dependencies);
    const localId = addFile('session-1', 'paste');

    uploader.kick();
    await uploader.whenIdle();

    expect(itemOf(localId)).toMatchObject({ status: 'failed', failure: UPLOAD_FAILED, finished: true });
    expect(reportUnexpected).not.toHaveBeenCalled();
  });
});
