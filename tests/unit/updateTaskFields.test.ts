/**
 * updateTaskFields carrying the column automations switch (protocol 0.22.0).
 * The switch has no verb of its own: it is `update_task`'s camelCase
 * `automationsDisabled` param, and the desktop ignores an unknown key, so the
 * snake_case spelling the board row uses would be a silent no-op the card's
 * optimistic flip would then hide until the next read. Mocked wholesale in
 * every component test, so this is the only place the real write runs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapabilityError, CapabilityTimeoutError } from '@/channel';
import { updateTaskFields } from '@/connection/actions';
import { useBoardStore } from '@/state/boardStore';
import { boardSnapshotFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';

const { boardToolWrite, refreshBoard } = vi.hoisted(() => ({
  boardToolWrite: vi.fn(),
  refreshBoard: vi.fn(),
}));

vi.mock('@/connection/connectionManager', () => ({
  getActiveConnection: vi.fn(() => ({ subscriptions: { refreshBoard } })),
  requireSubscriptions: vi.fn(),
  requireVerbClient: () => ({ boardToolWrite }),
}));
vi.mock('@/connection/bootstrap', () => ({ runBootstrap: vi.fn() }));
// actions.ts reaches the crash-reporting door, whose Sentry import reads native modules at load.
vi.mock('@/observability/crashReporting', () => ({ reportHandledError: vi.fn() }));
// @/connection/actions also imports settingsStore, which persists via
// expo-secure-store - fake it so the vitest (node) run has no native module.
vi.mock('expo-secure-store', () => ({
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
}));

function seedBoard(automationsDisabled = false): void {
  useBoardStore.getState().applyBoardSnapshot(
    boardSnapshotFixture({
      projectId: 'project-1',
      tasks: [boardTaskFixture({ id: 'task-1', title: 'Fix the login bug', automations_disabled: automationsDisabled })],
    }),
  );
}

function automationsDisabledOfTask(): boolean | null | undefined {
  return useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-1'].automations_disabled;
}

afterEach(() => {
  boardToolWrite.mockReset();
  refreshBoard.mockReset();
  useBoardStore.getState().reset();
});

describe('updateTaskFields: priority and labels', () => {
  function row(): { priority: number; labels: string[] } {
    const { priority, labels } = useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-1'];
    return { priority, labels };
  }

  function seedPicked(): void {
    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({ projectId: 'project-1', tasks: [boardTaskFixture({ id: 'task-1', priority: 2, labels: ['api'] })] }),
    );
  }

  // Both values here are the empty ones, which a truthy check would drop.
  it('sends the bottom of the scale and an emptied label list, and shows both before the desktop answers', async () => {
    seedPicked();
    let acceptWrite: (value: unknown) => void = () => undefined;
    boardToolWrite.mockReturnValue(
      new Promise((resolve) => {
        acceptWrite = resolve;
      }),
    );

    const write = updateTaskFields({ projectId: 'project-1', taskId: 'task-1', priority: 0, labels: [] });
    expect(boardToolWrite).toHaveBeenCalledWith('update_task', { project: 'project-1', taskId: 'task-1', priority: 0, labels: [] });
    expect(row()).toEqual({ priority: 0, labels: [] });

    acceptWrite({ updated: 'task-1' });
    await write;
    expect(row()).toEqual({ priority: 0, labels: [] });
  });

  it('puts both back when the desktop refuses', async () => {
    seedPicked();
    const refusal = new CapabilityError('board-tool-write', 'refused by the desktop');
    boardToolWrite.mockRejectedValue(refusal);

    await expect(updateTaskFields({ projectId: 'project-1', taskId: 'task-1', priority: 1, labels: ['ui'] })).rejects.toBe(refusal);
    expect(row()).toEqual({ priority: 2, labels: ['api'] });
  });

  /**
   * Task #197: Edit's form stays open on a timeout, so its card goes back to
   * what the desktop last said, and the board is read again in case it landed.
   * Mutation seen failing: every timeout committed, as the switch's is.
   */
  it('puts both back when the desktop never answers, and reads the board again', async () => {
    seedPicked();
    const timeout = new CapabilityTimeoutError('board-tool-write');
    boardToolWrite.mockRejectedValue(timeout);

    await expect(updateTaskFields({ projectId: 'project-1', taskId: 'task-1', priority: 1, labels: ['ui'] })).rejects.toBe(timeout);

    expect(row()).toEqual({ priority: 2, labels: ['api'] });
    expect(useBoardStore.getState().pendingEdits).toEqual([]);
    expect(refreshBoard).toHaveBeenCalledWith('project-1');
  });

  it('names neither when only the title changed', async () => {
    seedPicked();
    boardToolWrite.mockResolvedValue({ updated: 'task-1' });

    await updateTaskFields({ projectId: 'project-1', taskId: 'task-1', title: 'Renamed' });
    expect(boardToolWrite).toHaveBeenCalledWith('update_task', { project: 'project-1', taskId: 'task-1', title: 'Renamed' });
    expect(row()).toEqual({ priority: 2, labels: ['api'] });
  });
});

describe('updateTaskFields: the automations switch', () => {
  it('sends the camelCase automationsDisabled param through update_task, and nothing it was not given', async () => {
    seedBoard();
    boardToolWrite.mockResolvedValue({ updated: 'task-1' });

    await updateTaskFields({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: true });

    expect(boardToolWrite).toHaveBeenCalledWith('update_task', { project: 'project-1', taskId: 'task-1', automationsDisabled: true });
  });

  it('flips the card before the desktop answers, and keeps the flip once it accepts', async () => {
    seedBoard();
    let acceptWrite: (value: unknown) => void = () => undefined;
    boardToolWrite.mockReturnValue(
      new Promise((resolve) => {
        acceptWrite = resolve;
      }),
    );

    const write = updateTaskFields({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: true });
    expect(automationsDisabledOfTask()).toBe(true);

    acceptWrite({ updated: 'task-1' });
    await write;
    expect(automationsDisabledOfTask()).toBe(true);
    expect(useBoardStore.getState().pendingEdits).toEqual([]);
  });

  it('puts the card back and rethrows the desktop refusal', async () => {
    seedBoard();
    const refusal = new CapabilityError('board-tool-write', 'No such task: task-1');
    boardToolWrite.mockRejectedValue(refusal);

    await expect(updateTaskFields({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: true })).rejects.toBe(refusal);

    expect(automationsDisabledOfTask()).toBe(false);
    expect(useBoardStore.getState().pendingEdits).toEqual([]);
    expect(refreshBoard).not.toHaveBeenCalled();
  });

  /**
   * Task #197: the desktop writes the row before it answers, so a switch with
   * no answer most likely landed. Both directions, because resuming writes the
   * falsy value. Seen failing against the code before it: the flip was rolled
   * back, with no read. Mutation seen failing: the edit left pending, which hid
   * the board that said otherwise.
   */
  it.each([
    ['a pause', false],
    ['a resume', true],
  ])('keeps the flip when %s gets no answer, and lets the next board decide', async (_label, heldBefore) => {
    seedBoard(heldBefore);
    const timeout = new CapabilityTimeoutError('board-tool-write');
    boardToolWrite.mockRejectedValue(timeout);

    await expect(updateTaskFields({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: !heldBefore })).rejects.toBe(timeout);

    expect(automationsDisabledOfTask()).toBe(!heldBefore);
    expect(refreshBoard).toHaveBeenCalledTimes(1);
    expect(refreshBoard).toHaveBeenCalledWith('project-1');

    // The desktop never got it: its board puts the card back.
    seedBoard(heldBefore);
    expect(automationsDisabledOfTask()).toBe(heldBefore);
  });

  // Resume automations is `false`, the falsy value. A truthy check anywhere on
  // the path (the param spread, the optimistic row) would drop exactly this
  // write while every `true` test above stayed green.
  describe('enabling a held task (automationsDisabled: false)', () => {
    it('sends automationsDisabled: false through update_task rather than dropping it as falsy', async () => {
      seedBoard(true);
      boardToolWrite.mockResolvedValue({ updated: 'task-1' });

      await updateTaskFields({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: false });

      expect(boardToolWrite).toHaveBeenCalledWith('update_task', { project: 'project-1', taskId: 'task-1', automationsDisabled: false });
    });

    it('flips the held card to enabled before the desktop answers, and keeps the flip once it accepts', async () => {
      seedBoard(true);
      let acceptWrite: (value: unknown) => void = () => undefined;
      boardToolWrite.mockReturnValue(
        new Promise((resolve) => {
          acceptWrite = resolve;
        }),
      );
      expect(automationsDisabledOfTask()).toBe(true);

      const write = updateTaskFields({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: false });
      expect(automationsDisabledOfTask()).toBe(false);

      acceptWrite({ updated: 'task-1' });
      await write;
      expect(automationsDisabledOfTask()).toBe(false);
      expect(useBoardStore.getState().pendingEdits).toEqual([]);
    });

    it('puts the card back on held and rethrows when the desktop refuses the write', async () => {
      seedBoard(true);
      const refusal = new CapabilityError('board-tool-write', 'refused by the desktop');
      let refuseWrite: (reason: unknown) => void = () => undefined;
      boardToolWrite.mockReturnValue(
        new Promise((_resolve, reject) => {
          refuseWrite = reject;
        }),
      );

      const write = updateTaskFields({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: false });
      // The flip is in flight, so the rollback below has something to undo.
      expect(automationsDisabledOfTask()).toBe(false);

      refuseWrite(refusal);
      await expect(write).rejects.toBe(refusal);

      expect(automationsDisabledOfTask()).toBe(true);
      expect(useBoardStore.getState().pendingEdits).toEqual([]);
    });
  });
});
