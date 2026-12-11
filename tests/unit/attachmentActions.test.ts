/**
 * What screens call to attach files (src/connection/attachmentActions.ts, task
 * #172): the draft clamp, which files a send clears, which a closed task sheet
 * discards, the expired-upload refresh, the paperclip's retry, and the working
 * copy cleanup that runs whenever an item leaves the store.
 *
 * The module keeps a lazily created uploader singleton and installs a store
 * subscription with it, so every test loads a fresh module graph
 * (`vi.resetModules()`), and the real stores come from that same graph. The
 * picker's `prepareAttachment` never settles by default: a picked file then
 * parks the uploader at its first await and the item stays `sending`, so a test
 * that sets an item's status by hand is not raced by a real upload.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushMicrotasks, waitUntil } from '../helpers/async';

const mocks = vi.hoisted(() => ({
  prepareAttachment: vi.fn(),
  readAttachmentPiece: vi.fn(),
  deleteCachedCopy: vi.fn(),
  pasteUploads: vi.fn(),
  uploadAttachmentBegin: vi.fn(),
  uploadAttachmentPiece: vi.fn(),
  uploadAttachmentStatus: vi.fn(),
  uploadAttachmentFinish: vi.fn(),
  uploadAttachmentDiscard: vi.fn(),
  trackAnalyticsEvent: vi.fn(),
}));

vi.mock('@/attachments/attachmentPicker', () => ({
  prepareAttachment: mocks.prepareAttachment,
  readAttachmentPiece: mocks.readAttachmentPiece,
  deleteCachedCopy: mocks.deleteCachedCopy,
}));
vi.mock('@/connection/connectionManager', () => ({
  requireVerbClient: () => ({
    uploadAttachmentBegin: mocks.uploadAttachmentBegin,
    uploadAttachmentPiece: mocks.uploadAttachmentPiece,
    uploadAttachmentStatus: mocks.uploadAttachmentStatus,
    uploadAttachmentFinish: mocks.uploadAttachmentFinish,
    uploadAttachmentDiscard: mocks.uploadAttachmentDiscard,
  }),
}));
vi.mock('@/connection/actions', () => ({ pasteUploads: mocks.pasteUploads }));
vi.mock('@/observability/crashReporting', () => ({ reportHandledError: vi.fn() }));
vi.mock('@/analytics/analytics', () => ({ trackAnalyticsEvent: mocks.trackAnalyticsEvent }));

async function load() {
  vi.resetModules();
  const actions = await import('@/connection/attachmentActions');
  const { useAttachmentStore } = await import('@/state/attachmentStore');
  const { useChannelStore } = await import('@/state/channelStore');
  const { CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError } = await import('@/channel');
  const rules = await import('@/attachments/attachmentRules');
  return { actions, useAttachmentStore, useChannelStore, CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError, rules };
}

type Loaded = Awaited<ReturnType<typeof load>>;

function picked(name: string, uri = `file:///cache/${name}`) {
  return { uri, name, mediaType: 'image/png', sizeBytes: 10, origin: 'photo' as const, source: 'photos' as const, thumbUri: null };
}

/** Adds one item straight to the store (no uploader), in the given state. */
function seed(
  loaded: Loaded,
  draftKey: string,
  delivery: 'hold' | 'paste',
  name: string,
  patch: Record<string, unknown> = {},
): string {
  const [localId] = loaded.useAttachmentStore.getState().addPicked(draftKey, 'project-1', delivery, [picked(name)]);
  if (Object.keys(patch).length > 0) loaded.useAttachmentStore.getState().update(localId, patch);
  return localId;
}

function item(loaded: Loaded, localId: string) {
  return loaded.useAttachmentStore.getState().itemsById[localId];
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.prepareAttachment.mockReturnValue(new Promise(() => undefined));
  mocks.uploadAttachmentDiscard.mockResolvedValue({ discarded: true });
  mocks.uploadAttachmentStatus.mockResolvedValue({ receivedBytes: 10, finished: true });
});

describe('clearSentAttachments', () => {
  it('removes only the ready files the request named, leaving other ready, failed and sending ones', async () => {
    const loaded = await load();
    const sent = seed(loaded, 'edit:task-1', 'hold', 'sent.png', { status: 'ready', uploadId: 'upload-sent' });
    const pickedLater = seed(loaded, 'edit:task-1', 'hold', 'later.png', { status: 'ready', uploadId: 'upload-later' });
    const failed = seed(loaded, 'edit:task-1', 'hold', 'failed.png', { status: 'failed', uploadId: 'upload-failed' });
    const sending = seed(loaded, 'edit:task-1', 'hold', 'sending.png');

    loaded.actions.clearSentAttachments('edit:task-1', ['upload-sent']);

    expect(item(loaded, sent)).toBeUndefined();
    expect(item(loaded, pickedLater)).toBeDefined();
    expect(item(loaded, failed)).toBeDefined();
    expect(item(loaded, sending)).toBeDefined();
  });

  it('touches only the named delivery when one is given', async () => {
    const loaded = await load();
    const held = seed(loaded, 'session-1', 'hold', 'held.png', { status: 'ready', uploadId: 'upload-1' });
    const pasted = seed(loaded, 'session-1', 'paste', 'pasted.png', { status: 'ready', uploadId: 'upload-1' });

    loaded.actions.clearSentAttachments('session-1', ['upload-1'], 'hold');

    expect(item(loaded, held)).toBeUndefined();
    expect(item(loaded, pasted)).toBeDefined();
  });

  it('counts each file it clears once for usage analytics, by its source row and where it went, and nothing else', async () => {
    const loaded = await load();
    seed(loaded, 'edit:task-1', 'hold', 'sent.png', { status: 'ready', uploadId: 'upload-sent' });
    seed(loaded, 'edit:task-1', 'hold', 'kept.png', { status: 'ready', uploadId: 'upload-kept' });
    const [cameraShot] = loaded.useAttachmentStore
      .getState()
      .addPicked('session-1', 'project-1', 'hold', [{ ...picked('shot.jpg'), source: 'camera' }]);
    loaded.useAttachmentStore.getState().update(cameraShot, { status: 'ready', uploadId: 'upload-shot' });

    loaded.actions.clearSentAttachments('edit:task-1', ['upload-sent']);
    loaded.actions.clearSentAttachments('session-1', ['upload-shot'], 'hold');
    // A second clear naming the same upload finds nothing left to count.
    loaded.actions.clearSentAttachments('edit:task-1', ['upload-sent']);

    expect(mocks.trackAnalyticsEvent.mock.calls).toEqual([
      ['attachment_sent', { source: 'photos', to: 'task' }],
      ['attachment_sent', { source: 'camera', to: 'session' }],
    ]);
  });

  it('counts a New task sheet draft (create:<projectId>) as sent to a task', async () => {
    const loaded = await load();
    seed(loaded, 'create:project-1', 'hold', 'new.png', { status: 'ready', uploadId: 'upload-new' });

    loaded.actions.clearSentAttachments('create:project-1', ['upload-new']);

    expect(mocks.trackAnalyticsEvent.mock.calls).toEqual([['attachment_sent', { source: 'photos', to: 'task' }]]);
  });

  it('leaves another draft alone', async () => {
    const loaded = await load();
    const other = seed(loaded, 'edit:task-2', 'hold', 'other.png', { status: 'ready', uploadId: 'upload-1' });

    loaded.actions.clearSentAttachments('edit:task-1', ['upload-1']);

    expect(item(loaded, other)).toBeDefined();
    expect(mocks.trackAnalyticsEvent).not.toHaveBeenCalled();
  });
});

describe('discardDraftAttachments', () => {
  it('cancels every item, discarding the upload of the ones that hold an id', async () => {
    const loaded = await load();
    const withUpload = seed(loaded, 'create:project-1', 'hold', 'a.png', { status: 'ready', uploadId: 'upload-a' });
    const withoutUpload = seed(loaded, 'create:project-1', 'hold', 'b.png');
    const otherDraft = seed(loaded, 'create:project-2', 'hold', 'c.png', { status: 'ready', uploadId: 'upload-c' });

    loaded.actions.discardDraftAttachments('create:project-1');

    expect(item(loaded, withUpload)).toBeUndefined();
    expect(item(loaded, withoutUpload)).toBeUndefined();
    expect(item(loaded, otherDraft)).toBeDefined();
    expect(mocks.uploadAttachmentDiscard).toHaveBeenCalledTimes(1);
    expect(mocks.uploadAttachmentDiscard).toHaveBeenCalledWith('upload-a');
  });

  it('keeps the files riding a Create or Save in flight: still in the store, no discard', async () => {
    const loaded = await load();
    const riding = seed(loaded, 'create:project-1', 'hold', 'riding.png', { status: 'ready', uploadId: 'upload-riding' });
    const dropped = seed(loaded, 'create:project-1', 'hold', 'dropped.png', { status: 'ready', uploadId: 'upload-dropped' });

    loaded.actions.discardDraftAttachments('create:project-1', ['upload-riding']);

    expect(item(loaded, riding)).toBeDefined();
    expect(item(loaded, dropped)).toBeUndefined();
    expect(mocks.uploadAttachmentDiscard).toHaveBeenCalledTimes(1);
    expect(mocks.uploadAttachmentDiscard).toHaveBeenCalledWith('upload-dropped');
  });
});

describe('addAttachments', () => {
  it('is a no-op on an empty pick: nothing added, no uploader started', async () => {
    const loaded = await load();

    loaded.actions.addAttachments('session-1', 'project-1', 'hold', []);

    expect(loaded.useAttachmentStore.getState().order).toEqual([]);
    expect(mocks.prepareAttachment).not.toHaveBeenCalled();
  });

  it('adds the picks and starts sending them', async () => {
    const loaded = await load();

    loaded.actions.addAttachments('session-1', 'project-1', 'hold', [picked('a.png')]);

    expect(loaded.useAttachmentStore.getState().order).toHaveLength(1);
    expect(mocks.prepareAttachment).toHaveBeenCalledTimes(1);
  });

  it('clamps a draft to the per-draft cap, counting its items of any delivery', async () => {
    const loaded = await load();
    const cap = loaded.rules.ATTACHMENTS_PER_DRAFT_MAX;
    expect(cap).toBe(10);
    for (let index = 0; index < cap - 2; index += 1) seed(loaded, 'session-1', 'paste', `existing-${index}.png`);

    const forty = Array.from({ length: 40 }, (_unused, index) => picked(`new-${index}.png`));
    loaded.actions.addAttachments('session-1', 'project-1', 'hold', forty);

    const names = loaded.useAttachmentStore.getState().order.map((localId) => item(loaded, localId).name);
    expect(names).toHaveLength(cap);
    expect(names.slice(-2)).toEqual(['new-0.png', 'new-1.png']);
  });

  it('adds nothing to a full draft', async () => {
    const loaded = await load();
    for (let index = 0; index < loaded.rules.ATTACHMENTS_PER_DRAFT_MAX; index += 1) seed(loaded, 'session-1', 'hold', `f-${index}.png`);

    loaded.actions.addAttachments('session-1', 'project-1', 'hold', [picked('one-too-many.png')]);

    expect(loaded.useAttachmentStore.getState().order).toHaveLength(loaded.rules.ATTACHMENTS_PER_DRAFT_MAX);
    expect(mocks.prepareAttachment).not.toHaveBeenCalled();
  });

  it('counts only its own draft against the cap', async () => {
    const loaded = await load();
    for (let index = 0; index < loaded.rules.ATTACHMENTS_PER_DRAFT_MAX; index += 1) seed(loaded, 'session-1', 'hold', `f-${index}.png`);

    loaded.actions.addAttachments('session-2', 'project-1', 'hold', [picked('fits.png')]);

    expect(loaded.useAttachmentStore.getState().order).toHaveLength(loaded.rules.ATTACHMENTS_PER_DRAFT_MAX + 1);
  });
});

describe('refreshExpiredAttachments', () => {
  it('restarts only the ready item whose status says unknown-upload', async () => {
    const loaded = await load();
    const readyFields = { status: 'ready', uploadId: 'upload-gone', pieceBytes: 4, finished: true, progress: 100 };
    const gone = seed(loaded, 'edit:task-1', 'hold', 'gone.png', readyFields);
    const held = seed(loaded, 'edit:task-1', 'hold', 'held.png', { ...readyFields, uploadId: 'upload-held' });
    const flaky = seed(loaded, 'edit:task-1', 'hold', 'flaky.png', { ...readyFields, uploadId: 'upload-flaky' });
    mocks.uploadAttachmentStatus.mockImplementation(async (uploadId: string) => {
      if (uploadId === 'upload-gone') throw new loaded.CapabilityError('upload-attachment', 'gone', 'unknown-upload');
      if (uploadId === 'upload-flaky') throw new loaded.CapabilityError('upload-attachment', 'busy', 'upload-limit');
      return { receivedBytes: 10, finished: true };
    });

    await loaded.actions.refreshExpiredAttachments('edit:task-1');

    expect(item(loaded, gone)).toMatchObject({ status: 'sending', uploadId: null, pieceBytes: null, finished: false, progress: 0, failure: null });
    expect(item(loaded, held)).toMatchObject({ status: 'ready', uploadId: 'upload-held', finished: true, progress: 100 });
    expect(item(loaded, flaky)).toMatchObject({ status: 'ready', uploadId: 'upload-flaky', finished: true, progress: 100 });
  });

  it('leaves an item alone when the status call fails with a non-capability error', async () => {
    const loaded = await load();
    const only = seed(loaded, 'edit:task-1', 'hold', 'a.png', { status: 'ready', uploadId: 'upload-1' });
    mocks.uploadAttachmentStatus.mockRejectedValue(new Error('socket closed'));

    await loaded.actions.refreshExpiredAttachments('edit:task-1');

    expect(item(loaded, only)).toMatchObject({ status: 'ready', uploadId: 'upload-1' });
  });

  it('asks only about ready items that hold an upload id, and only of the named delivery', async () => {
    const loaded = await load();
    seed(loaded, 'session-1', 'hold', 'failed.png', { status: 'failed', uploadId: 'upload-failed' });
    seed(loaded, 'session-1', 'hold', 'sending.png', { status: 'sending', uploadId: 'upload-sending' });
    seed(loaded, 'session-1', 'paste', 'pasted.png', { status: 'ready', uploadId: 'upload-paste' });
    seed(loaded, 'session-1', 'hold', 'ready.png', { status: 'ready', uploadId: 'upload-ready' });

    await loaded.actions.refreshExpiredAttachments('session-1', 'hold');

    expect(mocks.uploadAttachmentStatus).toHaveBeenCalledTimes(1);
    expect(mocks.uploadAttachmentStatus).toHaveBeenCalledWith('upload-ready');
  });
});

describe('isExpiredUploadRefusal', () => {
  it('is true only for a CapabilityError with the unknown-upload code', async () => {
    const loaded = await load();
    const { isExpiredUploadRefusal } = loaded.actions;

    expect(isExpiredUploadRefusal(new loaded.CapabilityError('send-user-message', 'gone', 'unknown-upload'))).toBe(true);
    expect(isExpiredUploadRefusal(new loaded.CapabilityError('send-user-message', 'nope', 'upload-out-of-order'))).toBe(false);
    expect(isExpiredUploadRefusal(new loaded.CapabilityError('send-user-message', 'nope'))).toBe(false);
    expect(isExpiredUploadRefusal(new Error('unknown-upload'))).toBe(false);
    expect(isExpiredUploadRefusal({ code: 'unknown-upload' })).toBe(false);
    expect(isExpiredUploadRefusal(null)).toBe(false);
  });
});

describe('retryFailedPastes', () => {
  it('moves only the failed pasted files of that session back to sending', async () => {
    const loaded = await load();
    const failedPaste = seed(loaded, 'session-1', 'paste', 'a.png', { status: 'failed', failure: 'Upload failed' });
    const failedHold = seed(loaded, 'session-1', 'hold', 'b.png', { status: 'failed', failure: 'Upload failed' });
    const readyPaste = seed(loaded, 'session-1', 'paste', 'c.png', { status: 'ready' });
    const otherSession = seed(loaded, 'session-2', 'paste', 'd.png', { status: 'failed', failure: 'Upload failed' });

    loaded.actions.retryFailedPastes('session-1');

    expect(item(loaded, failedPaste)).toMatchObject({ status: 'sending', failure: null });
    expect(item(loaded, failedHold)).toMatchObject({ status: 'failed', failure: 'Upload failed' });
    expect(item(loaded, readyPaste).status).toBe('ready');
    expect(item(loaded, otherSession)).toMatchObject({ status: 'failed', failure: 'Upload failed' });
  });
});

/**
 * Moving an item back to `sending` is only half of a retry: nothing sends it
 * unless the uploader is started again, and its chip or paperclip would spin
 * forever. The items here are seeded straight into the store, so no uploader is
 * running until the call under test starts one (`prepare` is its first step).
 */
describe('starting the uploader again', () => {
  const failed = { status: 'failed', failure: 'Upload failed' };

  it('starts sending after Retry on a chip', async () => {
    const loaded = await load();
    const localId = seed(loaded, 'edit:task-1', 'hold', 'a.png', failed);
    expect(mocks.prepareAttachment).not.toHaveBeenCalled();

    loaded.actions.retryAttachment(localId);

    expect(mocks.prepareAttachment).toHaveBeenCalledTimes(1);
  });

  it('starts sending after the paperclip retries a failed paste', async () => {
    const loaded = await load();
    seed(loaded, 'session-1', 'paste', 'a.png', failed);
    expect(mocks.prepareAttachment).not.toHaveBeenCalled();

    loaded.actions.retryFailedPastes('session-1');

    expect(mocks.prepareAttachment).toHaveBeenCalledTimes(1);
  });

  it('starts sending the file the desktop no longer holds, after an expired-upload refusal', async () => {
    const loaded = await load();
    seed(loaded, 'edit:task-1', 'hold', 'gone.png', { status: 'ready', uploadId: 'upload-gone', finished: true });
    mocks.uploadAttachmentStatus.mockRejectedValue(new loaded.CapabilityError('upload-attachment', 'gone', 'unknown-upload'));
    expect(mocks.prepareAttachment).not.toHaveBeenCalled();

    await loaded.actions.refreshExpiredAttachments('edit:task-1');

    expect(mocks.prepareAttachment).toHaveBeenCalledTimes(1);
  });
});

describe('working copy cleanup', () => {
  const SOURCE = 'file:///cache/picked.png';
  const REENCODED = 'file:///cache/picked-2048.jpg';

  /** Starts the uploader through addAttachments, as every item really enters, and gives the item a re-encoded copy. */
  async function loadWithOneItem(localUri: string | null = REENCODED) {
    const loaded = await load();
    loaded.actions.addAttachments('session-1', 'project-1', 'hold', [picked('picked.png', SOURCE)]);
    const [localId] = loaded.useAttachmentStore.getState().order;
    if (localUri !== null) loaded.useAttachmentStore.getState().update(localId, { localUri });
    mocks.deleteCachedCopy.mockClear();
    return { loaded, localId };
  }

  it('deletes both copies when the item is removed', async () => {
    const { loaded, localId } = await loadWithOneItem();

    loaded.useAttachmentStore.getState().remove(localId);

    expect(mocks.deleteCachedCopy.mock.calls.map((call) => call[0]).sort()).toEqual([REENCODED, SOURCE].sort());
  });

  it('deletes the one copy once when the working copy is the picked file itself', async () => {
    const { loaded, localId } = await loadWithOneItem(SOURCE);

    loaded.useAttachmentStore.getState().remove(localId);

    expect(mocks.deleteCachedCopy).toHaveBeenCalledTimes(1);
    expect(mocks.deleteCachedCopy).toHaveBeenCalledWith(SOURCE);
  });

  it('deletes just the source before the item was prepared (no localUri)', async () => {
    const { loaded, localId } = await loadWithOneItem(null);

    loaded.useAttachmentStore.getState().remove(localId);

    expect(mocks.deleteCachedCopy.mock.calls).toEqual([[SOURCE]]);
  });

  it('deletes both copies when the draft is removed', async () => {
    const { loaded } = await loadWithOneItem();

    loaded.useAttachmentStore.getState().removeDraft('session-1');

    expect(mocks.deleteCachedCopy).toHaveBeenCalledTimes(2);
  });

  it('deletes both copies when the store is reset (the unpair wipe)', async () => {
    const { loaded } = await loadWithOneItem();

    loaded.useAttachmentStore.getState().reset();

    expect(mocks.deleteCachedCopy).toHaveBeenCalledTimes(2);
    expect(mocks.deleteCachedCopy).toHaveBeenCalledWith(SOURCE);
    expect(mocks.deleteCachedCopy).toHaveBeenCalledWith(REENCODED);
  });

  it('deletes both copies when a send clears the item', async () => {
    const { loaded, localId } = await loadWithOneItem();
    loaded.useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1' });

    loaded.actions.clearSentAttachments('session-1', ['upload-1']);

    expect(mocks.deleteCachedCopy).toHaveBeenCalledTimes(2);
  });

  it('deletes nothing for a progress write or a retry, which keep the item', async () => {
    const { loaded, localId } = await loadWithOneItem();

    loaded.useAttachmentStore.getState().update(localId, { progress: 50 });
    loaded.useAttachmentStore.getState().update(localId, { status: 'failed', failure: 'Upload failed' });
    loaded.useAttachmentStore.getState().retry(localId);

    expect(item(loaded, localId).status).toBe('sending');
    expect(mocks.deleteCachedCopy).not.toHaveBeenCalled();
  });

  it('deletes nothing for a file kept by a discard that names its upload', async () => {
    const { loaded, localId } = await loadWithOneItem();
    loaded.useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-riding' });

    loaded.actions.discardDraftAttachments('session-1', ['upload-riding']);

    expect(item(loaded, localId)).toBeDefined();
    expect(mocks.deleteCachedCopy).not.toHaveBeenCalled();
  });
});

describe('waiting for the channel (through the uploader)', () => {
  it('holds an upload that hit a dropped channel until the store reports established, then finishes it', async () => {
    const loaded = await load();
    loaded.useChannelStore.getState().reset();
    expect(loaded.useChannelStore.getState().established).toBe(false);
    mocks.prepareAttachment.mockResolvedValue({ localUri: 'file:///cache/p.png', name: 'p.png', mediaType: 'image/png', sizeBytes: 0 });
    mocks.uploadAttachmentBegin
      .mockRejectedValueOnce(new loaded.ChannelDisconnectedError('channel closed'))
      .mockResolvedValue({ uploadId: 'upload-1', pieceBytes: 4 });
    mocks.uploadAttachmentFinish.mockResolvedValue({ finished: true });

    loaded.actions.addAttachments('session-1', 'project-1', 'hold', [picked('p.png')]);
    const [localId] = loaded.useAttachmentStore.getState().order;
    await waitUntil(() => mocks.uploadAttachmentBegin.mock.calls.length === 1, { label: 'first begin' });
    await flushMicrotasks();

    // Still waiting: not retried while the channel is down, and not failed.
    expect(mocks.uploadAttachmentBegin).toHaveBeenCalledTimes(1);
    expect(item(loaded, localId).status).toBe('sending');

    loaded.useChannelStore.getState().markEstablished();

    await waitUntil(() => item(loaded, localId).status === 'ready', { label: 'ready after the channel came back' });
    expect(mocks.uploadAttachmentBegin).toHaveBeenCalledTimes(2);
    expect(item(loaded, localId).uploadId).toBe('upload-1');
  });

  // A request can time out while the channel stays up, and then no store change
  // is coming: the wait has to resolve at once or the file spins until
  // something unrelated touches the channel store.
  it('retries a timed-out request at once while the channel is still established', async () => {
    const loaded = await load();
    loaded.useChannelStore.getState().reset();
    loaded.useChannelStore.getState().markEstablished();
    mocks.prepareAttachment.mockResolvedValue({ localUri: 'file:///cache/p.png', name: 'p.png', mediaType: 'image/png', sizeBytes: 0 });
    mocks.uploadAttachmentBegin
      .mockRejectedValueOnce(new loaded.CapabilityTimeoutError('upload-attachment'))
      .mockResolvedValue({ uploadId: 'upload-1', pieceBytes: 4 });
    mocks.uploadAttachmentFinish.mockResolvedValue({ finished: true });

    loaded.actions.addAttachments('session-1', 'project-1', 'hold', [picked('p.png')]);
    const [localId] = loaded.useAttachmentStore.getState().order;

    await waitUntil(() => item(loaded, localId).status === 'ready', { label: 'ready with no channel store change' });
    expect(mocks.uploadAttachmentBegin).toHaveBeenCalledTimes(2);
  });
});
