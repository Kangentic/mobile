/**
 * The wire shape of the attachment parameters on connection/actions.ts
 * (protocol 0.32.0, task #172): what a send, a paste, a create and an update
 * hand the verb client, and that the unpair wipe drops picked files.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CommandTerminalInputHeldError,
  createTask,
  pasteUploads,
  sendUserMessage,
  updateTaskFields,
  wipeDesktopContent,
} from '@/connection/actions';
import { useActivityStore } from '@/state/activityStore';
import { useAttachmentStore } from '@/state/attachmentStore';
import { useBoardStore } from '@/state/boardStore';
import { useReadingViewStore } from '@/state/readingViewStore';

const mocks = vi.hoisted(() => ({
  sendUserMessage: vi.fn(),
  uploadAttachmentPaste: vi.fn(),
  boardToolWrite: vi.fn(),
}));

vi.mock('@/connection/connectionManager', () => ({
  NotConnectedError: class NotConnectedError extends Error {},
  getActiveConnection: vi.fn(() => null),
  reconnectNow: vi.fn(),
  requireSubscriptions: vi.fn(),
  requireVerbClient: () => ({
    sendUserMessage: mocks.sendUserMessage,
    uploadAttachmentPaste: mocks.uploadAttachmentPaste,
    boardToolWrite: mocks.boardToolWrite,
  }),
}));
vi.mock('@/connection/bootstrap', () => ({ runBootstrap: vi.fn() }));
// actions.ts reaches the crash-reporting door, whose Sentry import reads native modules at load.
vi.mock('@/observability/crashReporting', () => ({ reportHandledError: vi.fn() }));
vi.mock('@/connection/storeFeed', () => ({ reconcileSessionsFromBoards: vi.fn() }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
}));

beforeEach(() => {
  mocks.sendUserMessage.mockReset().mockResolvedValue({ delivered: true });
  mocks.uploadAttachmentPaste.mockReset().mockResolvedValue({ pasted: true });
  mocks.boardToolWrite.mockReset().mockResolvedValue({ ok: true });
  useActivityStore.getState().reset();
  useBoardStore.getState().reset();
  useAttachmentStore.getState().reset();
  useReadingViewStore.getState().reset();
});

describe('sendUserMessage upload ids', () => {
  it('forwards the ready upload ids to the verb client', async () => {
    await sendUserMessage('session-1', 'look at this', ['upload-1', 'upload-2']);

    expect(mocks.sendUserMessage).toHaveBeenCalledWith('session-1', 'look at this', ['upload-1', 'upload-2']);
  });

  it('hands the verb client an empty list when there are none', async () => {
    await sendUserMessage('session-1', 'plain');

    expect(mocks.sendUserMessage).toHaveBeenCalledWith('session-1', 'plain', []);
  });

  /**
   * The reading view holds its text still under a selection, and follows the
   * output again when a message goes out: at once, since the desktop may answer
   * the request long after the reply has started.
   *
   * Mutation that reddens this: drop the `noteMessageSent` call.
   */
  it('tells the session\'s reading view a message is going out, before the desktop answers', () => {
    mocks.sendUserMessage.mockReturnValue(new Promise(() => undefined));
    const sentCount = (sessionId: string): number => useReadingViewStore.getState().sentMessageCountBySessionId[sessionId] ?? 0;

    void sendUserMessage('session-1', 'plain');

    expect(sentCount('session-1')).toBe(1);
    expect(sentCount('session-2')).toBe(0);
  });
});

describe('pasteUploads', () => {
  it('pastes the finished uploads into the session', async () => {
    await pasteUploads('session-1', ['upload-1']);

    expect(mocks.uploadAttachmentPaste).toHaveBeenCalledWith('session-1', ['upload-1']);
  });

  it('is held for a Command Terminal the desktop has not classified, and sends nothing', async () => {
    useActivityStore.getState().registerCommandTerminal('terminal-1', 'project-1');
    const entry = useActivityStore.getState().bySessionId['terminal-1'];
    expect(entry.kind).toBe('command-terminal');
    expect(entry.activityObserved).toBe(false);

    await expect(pasteUploads('terminal-1', ['upload-1'])).rejects.toBeInstanceOf(CommandTerminalInputHeldError);

    expect(mocks.uploadAttachmentPaste).not.toHaveBeenCalled();
  });
});

describe('createTask upload ids', () => {
  const base = { projectId: 'project-1', title: 'A task', description: 'Details', column: 'Backlog' };

  it('puts the upload ids in the create_task params when there are some', async () => {
    await createTask({ ...base, uploadIds: ['upload-1', 'upload-2'] });

    expect(mocks.boardToolWrite).toHaveBeenCalledWith('create_task', {
      project: 'project-1',
      title: 'A task',
      description: 'Details',
      column: 'Backlog',
      uploadIds: ['upload-1', 'upload-2'],
    });
  });

  it.each([['absent', undefined], ['empty', [] as string[]]])('carries no uploadIds key when the list is %s', async (_label, uploadIds) => {
    await createTask({ ...base, uploadIds });

    const params = mocks.boardToolWrite.mock.calls[0][1] as Record<string, unknown>;
    expect(mocks.boardToolWrite.mock.calls[0][0]).toBe('create_task');
    expect('uploadIds' in params).toBe(false);
  });
});

describe('createTask priority and labels', () => {
  const base = { projectId: 'project-1', title: 'A task', description: 'Details', column: 'To Do' };

  it('puts both in the create_task params', async () => {
    await createTask({ ...base, priority: 2, labels: ['api', 'ui'] });

    expect(mocks.boardToolWrite).toHaveBeenCalledWith('create_task', {
      project: 'project-1',
      title: 'A task',
      description: 'Details',
      column: 'To Do',
      priority: 2,
      labels: ['api', 'ui'],
    });
  });

  it('carries neither key when neither was picked', async () => {
    await createTask(base);

    const params = mocks.boardToolWrite.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(params).sort()).toEqual(['column', 'description', 'project', 'title']);
  });
});

describe('updateTaskFields upload ids', () => {
  const base = { projectId: 'project-1', taskId: 'task-1', title: 'Renamed' };

  it('puts the upload ids in the update_task params when there are some', async () => {
    await updateTaskFields({ ...base, uploadIds: ['upload-1'] });

    expect(mocks.boardToolWrite).toHaveBeenCalledWith('update_task', {
      project: 'project-1',
      taskId: 'task-1',
      title: 'Renamed',
      uploadIds: ['upload-1'],
    });
  });

  it.each([['absent', undefined], ['empty', [] as string[]]])('carries no uploadIds key when the list is %s', async (_label, uploadIds) => {
    await updateTaskFields({ ...base, uploadIds });

    const params = mocks.boardToolWrite.mock.calls[0][1] as Record<string, unknown>;
    expect(mocks.boardToolWrite.mock.calls[0][0]).toBe('update_task');
    expect('uploadIds' in params).toBe(false);
  });
});

describe('wipeDesktopContent and picked files', () => {
  it('empties the attachment store, drafts of every delivery', () => {
    useAttachmentStore.getState().addPicked('session-1', 'project-1', 'paste', [
      { uri: 'file:///cache/a.png', name: 'a.png', mediaType: 'image/png', sizeBytes: 10, origin: 'photo', source: 'photos', thumbUri: null },
    ]);
    useAttachmentStore.getState().addPicked('create:project-1', 'project-1', 'hold', [
      { uri: 'file:///cache/b.pdf', name: 'b.pdf', mediaType: 'application/pdf', sizeBytes: 20, origin: 'file', source: 'files', thumbUri: null },
    ]);
    expect(useAttachmentStore.getState().order).toHaveLength(2);

    wipeDesktopContent();

    expect(useAttachmentStore.getState().order).toEqual([]);
    expect(useAttachmentStore.getState().itemsById).toEqual({});
  });
});
