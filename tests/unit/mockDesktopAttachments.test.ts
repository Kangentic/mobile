/**
 * The mock desktop's attachments (protocol 0.32.0, task #172), driven through a
 * REAL ChannelController over the loopback, the stack `dev:mock` and the
 * shipped demo run. The expectations are the desktop's contract
 * (upload-store.ts and the upload-attachment handler), not the mock read back:
 *
 *  - the snapshot offers attachments;
 *  - an upload is begun, sent in pieces that start at the bytes held, asked
 *    about and finished; a repeat of the last piece is a no-op; a piece out of
 *    order, an oversized begin and an id it does not hold are refused with
 *    their codes;
 *  - finished uploads paste into a live session and ride a message, and an
 *    unfinished one is refused;
 *  - create_task and update_task store them on the task (the count rises) and
 *    consume them; discard drops one.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { base64UrlEncode, UPLOAD_ATTACHMENT_MAX_BYTES, type BoardTaskWire } from '@kangentic/protocol';
import { CapabilityError, ChannelController } from '@/channel';
import { createMockDesktop, type MockDesktop } from '@/connection/mockDesktop';
import { waitUntil } from '../helpers/async';

const MOCK_PROJECT_ID = 'mock-project';
const LIVE_SESSION_ID = 'mock-session-1';

let mockDesktop: MockDesktop;
let controller: ChannelController;

beforeEach(async () => {
  mockDesktop = createMockDesktop();
  controller = new ChannelController({
    identity: mockDesktop.identity,
    desktopStaticPublicKey: mockDesktop.desktopStaticPublicKey,
    relayUrl: 'loopback://attachments-test',
    transport: mockDesktop.phoneTransport,
  });
  await controller.connect();
  await mockDesktop.start();
  await waitUntil(() => controller.session.isEstablished, { label: 'loopback session establishes' });
});

afterEach(() => {
  controller.dispose();
  mockDesktop.dispose();
});

async function refusalOf(request: Promise<unknown>): Promise<CapabilityError> {
  try {
    await request;
  } catch (error) {
    if (error instanceof CapabilityError) return error;
    throw error;
  }
  throw new Error('expected the desktop to refuse');
}

/** Begins, sends and finishes a small upload, and returns its id. */
async function finishedUpload(name = 'screenshot.png', bytes = new Uint8Array([1, 2, 3, 4, 5])): Promise<string> {
  const begun = await controller.verbs.uploadAttachmentBegin({
    projectId: MOCK_PROJECT_ID,
    filename: name,
    mediaType: 'image/png',
    sizeBytes: bytes.length,
  });
  await controller.verbs.uploadAttachmentPiece({ uploadId: begun.uploadId, offset: 0, data: base64UrlEncode(bytes) });
  await controller.verbs.uploadAttachmentFinish(begun.uploadId);
  return begun.uploadId;
}

async function boardRows(): Promise<BoardTaskWire[]> {
  const snapshot = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });
  if (!('tasks' in snapshot)) throw new Error('expected a board snapshot');
  return snapshot.tasks;
}

describe('mock desktop attachments', () => {
  it('offers attachments on the snapshot', async () => {
    const snapshot = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });
    if (!('tasks' in snapshot)) throw new Error('expected a board snapshot');
    expect(snapshot.attachmentsOffered).toBe(true);
  });

  it('takes pieces from the bytes it holds, says where an upload stands, and finishes it', async () => {
    const begun = await controller.verbs.uploadAttachmentBegin({ projectId: MOCK_PROJECT_ID, filename: 'notes.pdf', mediaType: '', sizeBytes: 6 });
    expect(begun.pieceBytes).toBeGreaterThan(0);

    await expect(controller.verbs.uploadAttachmentPiece({ uploadId: begun.uploadId, offset: 0, data: base64UrlEncode(new Uint8Array([1, 2, 3])) })).resolves.toEqual({ receivedBytes: 3 });
    // The last piece again is a no-op, so a piece whose answer was lost can go again.
    await expect(controller.verbs.uploadAttachmentPiece({ uploadId: begun.uploadId, offset: 0, data: base64UrlEncode(new Uint8Array([1, 2, 3])) })).resolves.toEqual({ receivedBytes: 3 });
    await expect(controller.verbs.uploadAttachmentStatus(begun.uploadId)).resolves.toEqual({ receivedBytes: 3, finished: false });
    expect((await refusalOf(controller.verbs.uploadAttachmentFinish(begun.uploadId))).code).toBe('upload-incomplete');

    await controller.verbs.uploadAttachmentPiece({ uploadId: begun.uploadId, offset: 3, data: base64UrlEncode(new Uint8Array([4, 5, 6])) });
    await expect(controller.verbs.uploadAttachmentFinish(begun.uploadId)).resolves.toEqual({ uploadId: begun.uploadId, sizeBytes: 6, mediaType: 'application/pdf' });
    await expect(controller.verbs.uploadAttachmentStatus(begun.uploadId)).resolves.toEqual({ receivedBytes: 6, finished: true });
  });

  it('refuses a piece out of order, an oversized begin, an unknown project and an id it does not hold, with their codes', async () => {
    const begun = await controller.verbs.uploadAttachmentBegin({ projectId: MOCK_PROJECT_ID, filename: 'a.png', mediaType: 'image/png', sizeBytes: 6 });

    expect((await refusalOf(controller.verbs.uploadAttachmentPiece({ uploadId: begun.uploadId, offset: 2, data: base64UrlEncode(new Uint8Array([1])) }))).code).toBe(
      'upload-out-of-order',
    );
    expect(
      (await refusalOf(controller.verbs.uploadAttachmentBegin({ projectId: MOCK_PROJECT_ID, filename: 'big.zip', mediaType: '', sizeBytes: UPLOAD_ATTACHMENT_MAX_BYTES + 1 }))).code,
    ).toBe('attachment-too-large');
    expect((await refusalOf(controller.verbs.uploadAttachmentBegin({ projectId: 'no-such-project', filename: 'a.png', mediaType: '', sizeBytes: 1 }))).code).toBe(
      'unknown-project',
    );
    expect((await refusalOf(controller.verbs.uploadAttachmentStatus('upload-nobody-began'))).code).toBe('unknown-upload');
  });

  it('pastes finished uploads into a live session, and refuses one still arriving', async () => {
    const uploadId = await finishedUpload();
    await expect(controller.verbs.uploadAttachmentPaste(LIVE_SESSION_ID, [uploadId])).resolves.toEqual({ pasted: true });

    const unfinished = await controller.verbs.uploadAttachmentBegin({ projectId: MOCK_PROJECT_ID, filename: 'b.png', mediaType: 'image/png', sizeBytes: 4 });
    expect((await refusalOf(controller.verbs.uploadAttachmentPaste(LIVE_SESSION_ID, [unfinished.uploadId]))).code).toBe('upload-incomplete');
    expect((await refusalOf(controller.verbs.uploadAttachmentPaste('no-such-session', [uploadId]))).code).toBe('unknown-session');
  });

  it('delivers a message carrying uploads, text or none, and refuses an id it does not hold', async () => {
    const uploadId = await finishedUpload();
    await expect(controller.verbs.sendUserMessage(LIVE_SESSION_ID, 'Why is this cut off?', [uploadId])).resolves.toEqual({ delivered: true });
    await expect(controller.verbs.sendUserMessage(LIVE_SESSION_ID, '', [uploadId])).resolves.toEqual({ delivered: true });
    expect((await refusalOf(controller.verbs.sendUserMessage(LIVE_SESSION_ID, 'hi', ['upload-nobody-began']))).code).toBe('unknown-upload');
  });

  it('stores uploads on a new task and an edited one, and consumes them', async () => {
    const first = await finishedUpload('one.png');
    const second = await finishedUpload('two.png');
    const createResult = await controller.verbs.boardToolWrite('create_task', {
      project: MOCK_PROJECT_ID,
      title: 'Board cuts off the last column',
      description: '',
      column: 'To Do',
      uploadIds: [first, second],
    });
    const createdId = (createResult as { created: string }).created;
    expect((await boardRows()).find((row) => row.id === createdId)?.attachment_count).toBe(2);
    expect((await refusalOf(controller.verbs.uploadAttachmentStatus(first))).code).toBe('unknown-upload');

    const third = await finishedUpload('three.png');
    await controller.verbs.boardToolWrite('update_task', { project: MOCK_PROJECT_ID, taskId: createdId, uploadIds: [third] });
    expect((await boardRows()).find((row) => row.id === createdId)?.attachment_count).toBe(3);
  });

  it('leaves a finished upload held when update_task names a task that does not exist', async () => {
    const uploadId = await finishedUpload();

    await expect(
      controller.verbs.boardToolWrite('update_task', { project: MOCK_PROJECT_ID, taskId: 'no-such-task', uploadIds: [uploadId] }),
    ).rejects.toThrow();

    // Nothing was stored, so nothing was consumed: the upload still answers.
    await expect(controller.verbs.uploadAttachmentStatus(uploadId)).resolves.toEqual({ receivedBytes: 5, finished: true });
  });

  it('consumes a stored upload on create_task and counts it on the new task', async () => {
    const uploadId = await finishedUpload();
    const createResult = await controller.verbs.boardToolWrite('create_task', {
      project: MOCK_PROJECT_ID,
      title: 'One screenshot',
      description: '',
      column: 'To Do',
      uploadIds: [uploadId],
    });
    const createdId = (createResult as { created: string }).created;

    expect((await boardRows()).find((row) => row.id === createdId)?.attachment_count).toBe(1);
    expect((await refusalOf(controller.verbs.uploadAttachmentStatus(uploadId))).code).toBe('unknown-upload');
  });

  it('refuses a begin past the uploads the device may hold, with upload-limit', async () => {
    // MOCK_UPLOADS_HELD_MAX in mockDesktop.ts: the desktop's cap on held uploads.
    const heldMax = 8;
    for (let held = 0; held < heldMax; held += 1) {
      await controller.verbs.uploadAttachmentBegin({ projectId: MOCK_PROJECT_ID, filename: `held-${held}.png`, mediaType: 'image/png', sizeBytes: 1 });
    }

    expect(
      (await refusalOf(controller.verbs.uploadAttachmentBegin({ projectId: MOCK_PROJECT_ID, filename: 'one-too-many.png', mediaType: 'image/png', sizeBytes: 1 }))).code,
    ).toBe('upload-limit');
  });

  it('refuses a message or a new task naming an upload still arriving, with upload-incomplete', async () => {
    const unfinished = await controller.verbs.uploadAttachmentBegin({ projectId: MOCK_PROJECT_ID, filename: 'partial.png', mediaType: 'image/png', sizeBytes: 4 });

    expect((await refusalOf(controller.verbs.sendUserMessage(LIVE_SESSION_ID, 'look', [unfinished.uploadId]))).code).toBe('upload-incomplete');
    expect(
      (
        await refusalOf(
          controller.verbs.boardToolWrite('create_task', { project: MOCK_PROJECT_ID, title: 'Partial', description: '', column: 'To Do', uploadIds: [unfinished.uploadId] }),
        )
      ).code,
    ).toBe('upload-incomplete');
  });

  it('refuses a message carrying files to a paused session, with upload-needs-live-session, and keeps the upload', async () => {
    const uploadId = await finishedUpload();
    await controller.verbs.pauseSession({ taskId: 'mock-task-1', projectId: MOCK_PROJECT_ID });

    expect((await refusalOf(controller.verbs.sendUserMessage(LIVE_SESSION_ID, 'hi', [uploadId]))).code).toBe('upload-needs-live-session');
    await expect(controller.verbs.uploadAttachmentStatus(uploadId)).resolves.toEqual({ receivedBytes: 5, finished: true });
  });

  it('discards an upload once, and answers false for one already gone', async () => {
    const uploadId = await finishedUpload();
    await expect(controller.verbs.uploadAttachmentDiscard(uploadId)).resolves.toEqual({ discarded: true });
    await expect(controller.verbs.uploadAttachmentDiscard(uploadId)).resolves.toEqual({ discarded: false });
  });
});
