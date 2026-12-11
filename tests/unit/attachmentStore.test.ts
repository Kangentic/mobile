/**
 * attachmentStore (task #172): drafts per target, in pick order, and the
 * selectors the composer, the task sheets and the Terminal lens read.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  selectDraftBlocksSubmit,
  selectDraftItems,
  selectReadyUploadIds,
  selectTerminalAttachState,
  useAttachmentStore,
  type PickedAttachment,
} from '@/state/attachmentStore';

function picked(name: string): PickedAttachment {
  return { uri: `file:///cache/${name}`, name, mediaType: 'image/jpeg', sizeBytes: 100, origin: 'photo', source: 'photos', thumbUri: `file:///cache/${name}` };
}

describe('attachmentStore', () => {
  beforeEach(() => {
    useAttachmentStore.getState().reset();
  });

  it('adds picks to their draft as sending, in pick order, with distinct local ids', () => {
    const store = useAttachmentStore.getState();
    const first = store.addPicked('session-1', 'project-1', 'hold', [picked('a.jpg'), picked('b.jpg')]);
    const second = store.addPicked('create:project-1', 'project-1', 'hold', [picked('c.jpg')]);

    expect(new Set([...first, ...second]).size).toBe(3);
    const state = useAttachmentStore.getState();
    expect(selectDraftItems(state, 'session-1').map((item) => item.name)).toEqual(['a.jpg', 'b.jpg']);
    expect(selectDraftItems(state, 'create:project-1').map((item) => item.name)).toEqual(['c.jpg']);
    expect(selectDraftItems(state, 'session-1').every((item) => item.status === 'sending' && item.projectId === 'project-1')).toBe(true);
    expect(state.order).toEqual([...first, ...second]);
  });

  it('filters a draft by delivery, so Chat never shows the Terminal lens pastes', () => {
    const store = useAttachmentStore.getState();
    store.addPicked('session-1', 'project-1', 'paste', [picked('pasted.jpg')]);
    store.addPicked('session-1', 'project-1', 'hold', [picked('held.jpg')]);

    const state = useAttachmentStore.getState();
    expect(selectDraftItems(state, 'session-1', 'hold').map((item) => item.name)).toEqual(['held.jpg']);
    expect(selectDraftItems(state, 'session-1', 'paste').map((item) => item.name)).toEqual(['pasted.jpg']);
    expect(selectDraftItems(state, null)).toEqual([]);
  });

  it('blocks submit while a file sends or has failed, and lists only ready upload ids', () => {
    const store = useAttachmentStore.getState();
    const [first, second] = store.addPicked('edit:task-1', 'project-1', 'hold', [picked('a.jpg'), picked('b.jpg')]);
    expect(selectDraftBlocksSubmit(useAttachmentStore.getState(), 'edit:task-1')).toBe(true);

    store.update(first, { status: 'ready', uploadId: 'upload-a', finished: true });
    store.update(second, { status: 'failed', failure: 'Upload failed' });
    expect(selectDraftBlocksSubmit(useAttachmentStore.getState(), 'edit:task-1')).toBe(true);
    expect(selectReadyUploadIds(useAttachmentStore.getState(), 'edit:task-1')).toEqual(['upload-a']);

    store.remove(second);
    expect(selectDraftBlocksSubmit(useAttachmentStore.getState(), 'edit:task-1')).toBe(false);
    expect(selectDraftBlocksSubmit(useAttachmentStore.getState(), 'edit:task-2')).toBe(false);
  });

  it('retries only a failed file, back to sending with no failure', () => {
    const store = useAttachmentStore.getState();
    const [localId] = store.addPicked('session-1', 'project-1', 'hold', [picked('a.jpg')]);
    store.retry(localId);
    expect(useAttachmentStore.getState().itemsById[localId].status).toBe('sending');

    store.update(localId, { status: 'failed', failure: 'Upload failed' });
    store.retry(localId);
    expect(useAttachmentStore.getState().itemsById[localId]).toMatchObject({ status: 'sending', failure: null });
  });

  it("reads the Terminal lens's state: sending first, then failed, else idle", () => {
    const store = useAttachmentStore.getState();
    expect(selectTerminalAttachState(useAttachmentStore.getState(), 'session-1')).toBe('idle');
    const [first, second] = store.addPicked('session-1', 'project-1', 'paste', [picked('a.jpg'), picked('b.jpg')]);
    store.addPicked('session-1', 'project-1', 'hold', [picked('held.jpg')]);
    expect(selectTerminalAttachState(useAttachmentStore.getState(), 'session-1')).toBe('sending');

    store.update(first, { status: 'failed' });
    expect(selectTerminalAttachState(useAttachmentStore.getState(), 'session-1')).toBe('sending');
    store.remove(second);
    expect(selectTerminalAttachState(useAttachmentStore.getState(), 'session-1')).toBe('failed');
    store.remove(first);
    expect(selectTerminalAttachState(useAttachmentStore.getState(), 'session-1')).toBe('idle');
  });

  it('removes a whole draft and leaves the others', () => {
    const store = useAttachmentStore.getState();
    store.addPicked('create:project-1', 'project-1', 'hold', [picked('a.jpg'), picked('b.jpg')]);
    const [kept] = store.addPicked('session-1', 'project-1', 'hold', [picked('c.jpg')]);
    store.removeDraft('create:project-1');

    const state = useAttachmentStore.getState();
    expect(selectDraftItems(state, 'create:project-1')).toEqual([]);
    expect(state.order).toEqual([kept]);
  });
});
