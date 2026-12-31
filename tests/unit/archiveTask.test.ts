/**
 * archiveTask: matches the board's done-role column by role ALONE, exactly
 * as the desktop's own lookup does. A `!is_archived` guard here looks
 * defensive but is fatal: the done lane ships with `is_archived: true`
 * precisely BECAUSE it is the lane that archives what lands in it, so the
 * guard matched nothing and every archive threw (see the doc comment above
 * archiveTask in src/connection/actions.ts). Mocked wholesale in every
 * component test, so this is the only place the real lookup runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError, unsavedWorkRefusal } from '@/channel';
import { archiveTask, deleteTaskFromBoard, moveTaskOptimistic } from '@/connection/actions';
import { selectArchived, useBoardStore } from '@/state/boardStore';
import { boardColumnFixture, boardSnapshotFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import { flushMicrotasks } from '../helpers/async';

const { moveTask, boardToolWrite, refreshBoard, readBoardArchived } = vi.hoisted(() => ({
  moveTask: vi.fn(),
  readBoardArchived: vi.fn(),
  boardToolWrite: vi.fn(),
  refreshBoard: vi.fn(),
}));

vi.mock('@/connection/connectionManager', () => ({
  getActiveConnection: vi.fn(() => ({ subscriptions: { refreshBoard } })),
  requireSubscriptions: vi.fn(),
  requireVerbClient: () => ({ moveTask, boardToolWrite, readBoardArchived }),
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

// An archived, non-done column sits BEFORE the done column here on purpose:
// a wrong predicate that matches on `is_archived` (or matches the first
// archived column found) rather than `role === 'done'` would pick this one
// instead and silently archive into the wrong lane.
const COLUMNS = [
  boardColumnFixture({ id: 'lane-todo', name: 'To Do', position: 0 }),
  boardColumnFixture({ id: 'lane-old-sprint', name: 'Old Sprint', position: 1, is_archived: true }),
  boardColumnFixture({ id: 'lane-done', name: 'Done', position: 2, role: 'done', is_archived: true }),
];

function seedBoardWithDoneColumn(): void {
  useBoardStore.getState().applyBoardSnapshot(
    boardSnapshotFixture({
      projectId: 'project-1',
      columns: COLUMNS,
      tasks: [boardTaskFixture({ id: 'task-1', swimlane_id: 'lane-todo', position: 0 })],
    }),
  );
}

afterEach(() => {
  moveTask.mockReset();
  boardToolWrite.mockReset();
  refreshBoard.mockReset();
  readBoardArchived.mockReset();
  useBoardStore.getState().reset();
});

/**
 * A finished task (task #180, design item 3). Its row is in the archive, which
 * no board event and no optimistic board write touches, so the row has to be
 * taken out here once the desktop agrees, or it stays in the Done column.
 */
describe('a finished task leaving Done', () => {
  function seedArchive(): void {
    seedBoardWithDoneColumn();
    useBoardStore.getState().applyArchivedPage(
      {
        projectId: 'project-1',
        archivedTasks: [boardTaskFixture({ id: 'task-9', swimlane_id: 'lane-done', archived_at: '2026-12-01T10:00:00.000Z' })],
        archivedTotalCount: 1,
        summariesByTaskId: {},
      },
      { append: false },
    );
  }

  function archivedIds(): string[] {
    return selectArchived(useBoardStore.getState(), 'project-1').tasks.map((task) => task.id);
  }

  it('leaves the archive once a move out of Done lands, and the board is read again for it', async () => {
    seedArchive();
    moveTask.mockResolvedValue({ ok: true });

    await moveTaskOptimistic({ projectId: 'project-1', taskId: 'task-9', targetSwimlaneId: 'lane-todo', targetPosition: 1 });

    expect(archivedIds()).toEqual([]);
    expect(refreshBoard).toHaveBeenCalledWith('project-1');
  });

  it('stays in the archive when the desktop refuses the move', async () => {
    seedArchive();
    moveTask.mockRejectedValue(new Error('refused'));

    await expect(
      moveTaskOptimistic({ projectId: 'project-1', taskId: 'task-9', targetSwimlaneId: 'lane-todo', targetPosition: 1 }),
    ).rejects.toThrow('refused');

    expect(archivedIds()).toEqual(['task-9']);
  });

  /** The archive as the desktop answers a read of Done. */
  function archivePage(taskIds: readonly string[]) {
    return {
      projectId: 'project-1',
      archivedTasks: taskIds.map((id) => boardTaskFixture({ id, swimlane_id: 'lane-done', archived_at: '2026-12-01T10:00:00.000Z' })),
      archivedTotalCount: taskIds.length,
      summariesByTaskId: {},
    };
  }

  function moveOutOfDone(): Promise<void> {
    return moveTaskOptimistic({ projectId: 'project-1', taskId: 'task-9', targetSwimlaneId: 'lane-old-sprint', targetPosition: 0 });
  }

  /**
   * Task #197: unlike a delete, the row is not taken out on the timeout itself.
   * A board read does not carry the archive, so a row removed for a move that
   * never landed would be on neither until Done is read again.
   *
   * Mutations seen failing: the timeout calling `removeArchivedTask`, and the
   * read awaited with no `catch`.
   */
  it('stays in the archive when the move gets no answer and Done cannot be read, and the timeout is what rejects', async () => {
    seedArchive();
    const timeout = new CapabilityTimeoutError('move-task');
    moveTask.mockRejectedValueOnce(timeout);
    readBoardArchived.mockRejectedValueOnce(new ChannelDisconnectedError('Relay socket closed (1006)'));

    await expect(moveOutOfDone()).rejects.toBe(timeout);
    await flushMicrotasks();

    expect(readBoardArchived).toHaveBeenCalledTimes(1);
    expect(archivedIds()).toEqual(['task-9']);
    expect(refreshBoard).toHaveBeenCalledWith('project-1');
  });

  /** Mutation seen failing: the timeout branch without its `loadArchivedTasks` line. */
  it('reads Done again when the move gets no answer, and a page without the task takes the row off', async () => {
    seedArchive();
    const timeout = new CapabilityTimeoutError('move-task');
    moveTask.mockRejectedValueOnce(timeout);
    readBoardArchived.mockResolvedValueOnce(archivePage([]));

    await expect(moveOutOfDone()).rejects.toBe(timeout);
    await flushMicrotasks();

    expect(readBoardArchived).toHaveBeenCalledWith('project-1', { limit: 25, offset: 0 });
    expect(archivedIds()).toEqual([]);
    expect(selectArchived(useBoardStore.getState(), 'project-1').totalCount).toBe(0);
  });

  /** The move never landed. Mutation seen failing: the row removed once the read answers. */
  it('keeps the row when the page read after no answer still holds the task', async () => {
    seedArchive();
    moveTask.mockRejectedValueOnce(new CapabilityTimeoutError('move-task'));
    readBoardArchived.mockResolvedValueOnce(archivePage(['task-9', 'task-8']));

    await expect(moveOutOfDone()).rejects.toThrow(CapabilityTimeoutError);
    await flushMicrotasks();

    expect(archivedIds()).toEqual(['task-9', 'task-8']);
  });

  /** Mutation seen failing: the read made without the `leavesArchive()` check. */
  it('reads no archive when a live task\'s move gets no answer', async () => {
    seedArchive();
    moveTask.mockRejectedValueOnce(new CapabilityTimeoutError('move-task'));

    await expect(
      moveTaskOptimistic({ projectId: 'project-1', taskId: 'task-1', targetSwimlaneId: 'lane-old-sprint', targetPosition: 0 }),
    ).rejects.toThrow(CapabilityTimeoutError);
    await flushMicrotasks();

    expect(refreshBoard).toHaveBeenCalledWith('project-1');
    expect(readBoardArchived).not.toHaveBeenCalled();
  });

  /** An archive read can land mid-move and already hold the task just archived. */
  it('keeps a row the archive already holds for a move INTO Done', async () => {
    seedArchive();
    moveTask.mockResolvedValue({ ok: true });

    await archiveTask({ projectId: 'project-1', taskId: 'task-9' });

    expect(archivedIds()).toEqual(['task-9']);
  });

  it('leaves the archive once a delete lands, and not when it is refused', async () => {
    seedArchive();
    boardToolWrite.mockRejectedValueOnce(new Error('refused'));
    await expect(deleteTaskFromBoard({ projectId: 'project-1', taskId: 'task-9' })).rejects.toThrow('refused');
    expect(archivedIds()).toEqual(['task-9']);

    boardToolWrite.mockResolvedValueOnce({});
    await deleteTaskFromBoard({ projectId: 'project-1', taskId: 'task-9' });
    expect(archivedIds()).toEqual([]);
  });

  /**
   * Task #188: a delete with no answer is taken as done, a finished task's
   * too, so it leaves Done as a delete with its answer does. The next Done
   * read brings it back if the desktop kept it.
   *
   * Mutation seen failing: the timeout rolled back as any error is
   * ("expected [ 'task-9' ] to deeply equal []").
   */
  it('leaves the archive when the delete gets no answer', async () => {
    seedArchive();
    const timeout = new CapabilityTimeoutError('board-tool-write');
    boardToolWrite.mockRejectedValueOnce(timeout);

    await expect(deleteTaskFromBoard({ projectId: 'project-1', taskId: 'task-9' })).rejects.toBe(timeout);

    expect(archivedIds()).toEqual([]);
  });
});

/**
 * Task #188 (Sentry MOBILE-S, then MOBILE-R): the desktop deletes the row
 * before it answers, so a delete whose answer was lost most likely landed.
 * Rolling back brought the card back and invited a second Delete, which the
 * desktop refused as not found. The card stays off, the board is read again,
 * and that board decides.
 */
describe('a delete the desktop never answered', () => {
  function boardTaskIds(): string[] {
    return Object.keys(useBoardStore.getState().boardsByProjectId['project-1']?.tasksById ?? {});
  }

  /**
   * Mutations seen failing: the timeout rolled back as any error is ("expected
   * [ 'task-1' ] to deeply equal []"), and the re-read dropped ("Number of
   * calls: 0").
   */
  it('keeps the card off the board, re-reads the board and still throws the timeout', async () => {
    seedBoardWithDoneColumn();
    const timeout = new CapabilityTimeoutError('board-tool-write');
    boardToolWrite.mockRejectedValueOnce(timeout);

    await expect(deleteTaskFromBoard({ projectId: 'project-1', taskId: 'task-1' })).rejects.toBe(timeout);

    expect(boardTaskIds()).toEqual([]);
    expect(refreshBoard).toHaveBeenCalledWith('project-1');
  });

  /**
   * The next board decides, so nothing on the phone may keep hiding the card.
   * Mutation seen failing: the timeout leaving its removal pending, which every
   * snapshot re-applies ("expected [] to deeply equal [ 'task-1' ]").
   */
  it('shows the card again when the next board still carries the task, and not when it does not', async () => {
    seedBoardWithDoneColumn();
    boardToolWrite.mockRejectedValueOnce(new CapabilityTimeoutError('board-tool-write'));
    await expect(deleteTaskFromBoard({ projectId: 'project-1', taskId: 'task-1' })).rejects.toThrow(CapabilityTimeoutError);

    // The desktop deleted it: the re-read board has no row, and nothing waits on the phone.
    useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', columns: COLUMNS, tasks: [] }));
    expect(boardTaskIds()).toEqual([]);

    // The desktop kept it: the board brings it back, with no pending removal to hide it.
    seedBoardWithDoneColumn();
    expect(boardTaskIds()).toEqual(['task-1']);
  });

  it('rolls the card back on a refusal and does not re-read the board', async () => {
    seedBoardWithDoneColumn();
    boardToolWrite.mockRejectedValueOnce(new CapabilityError('board-tool-write', 'The desktop refused'));

    await expect(deleteTaskFromBoard({ projectId: 'project-1', taskId: 'task-1' })).rejects.toThrow('The desktop refused');

    expect(boardTaskIds()).toEqual(['task-1']);
    expect(refreshBoard).not.toHaveBeenCalled();
  });
});

/**
 * Task #180 item 2, protocol 0.34.0: the desktop refuses a move into To Do or
 * Done that would delete work, until the person has been asked.
 */
describe('a move the desktop may refuse over unsaved work', () => {
  const COLUMNS_WITH_DOING = [
    boardColumnFixture({ id: 'lane-todo', name: 'To Do', position: 0, role: 'todo' }),
    boardColumnFixture({ id: 'lane-doing', name: 'Doing', position: 1, role: null }),
    boardColumnFixture({ id: 'lane-review', name: 'Review', position: 2, role: null }),
    boardColumnFixture({ id: 'lane-done', name: 'Done', position: 3, role: 'done', is_archived: true }),
  ];

  beforeEach(() => {
    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({
        projectId: 'project-1',
        columns: COLUMNS_WITH_DOING,
        tasks: [boardTaskFixture({ id: 'task-1', swimlane_id: 'lane-doing', position: 0 })],
      }),
    );
  });

  function cardColumn(): string {
    return useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-1'].swimlane_id;
  }

  function refusal(uncommittedFileCount: number, unpushedCommitCount: number): CapabilityError {
    return new CapabilityError('move-task', 'This task has unsaved work.', 'unsaved-work', { uncommittedFileCount, unpushedCommitCount });
  }

  function move(targetSwimlaneId: string): Promise<void> {
    return moveTaskOptimistic({ projectId: 'project-1', taskId: 'task-1', targetSwimlaneId, targetPosition: 0 });
  }

  /** The card must not jump. Mutation seen failing: the card moved ahead of the desktop for these two as for the rest. */
  it.each(['lane-todo', 'lane-done'])('leaves the card where it is until the desktop takes a move into %s', async (columnId) => {
    let accept: (answer: { ok: boolean }) => void = () => undefined;
    moveTask.mockReturnValueOnce(new Promise((resolve) => { accept = resolve; }));
    const moved = move(columnId);
    expect(cardColumn()).toBe('lane-doing');

    accept({ ok: true });
    await moved;
    expect(cardColumn()).toBe(columnId);
  });

  it('still moves the card at once for any other column', async () => {
    moveTask.mockResolvedValueOnce({ ok: true });
    const moved = move('lane-review');
    expect(cardColumn()).toBe('lane-review');
    await moved;
  });

  it('never moves the card for a refusal, and hands it to the caller', async () => {
    const columns: string[] = [];
    const unsubscribe = useBoardStore.subscribe(() => columns.push(cardColumn()));
    moveTask.mockRejectedValueOnce(refusal(3, 2));

    const error = await move('lane-done').catch((caught: unknown) => caught);
    unsubscribe();

    expect(unsavedWorkRefusal(error)).toEqual({ uncommittedFileCount: 3, unpushedCommitCount: 2 });
    expect(moveTask).toHaveBeenCalledTimes(1);
    expect(cardColumn()).toBe('lane-doing');
    expect(columns.filter((column) => column !== 'lane-doing')).toEqual([]);
  });

  /**
   * Task #197: the desktop answers a move once the row is written, so one with
   * no answer most likely landed. The card stays in its new column, the board
   * is read again, and that board decides.
   */
  describe('and never answers', () => {
    /** The board the desktop sends if the move never landed, or was refused. */
    function readBoardWithCardIn(columnId: string): void {
      useBoardStore.getState().applyBoardSnapshot(
        boardSnapshotFixture({
          projectId: 'project-1',
          columns: COLUMNS_WITH_DOING,
          tasks: [boardTaskFixture({ id: 'task-1', swimlane_id: columnId, position: 0 })],
        }),
      );
    }

    /** Seen failing against the code before it: the card rolled back to 'lane-doing', with no read. */
    it('keeps the card in its new column, reads the board again and still throws the timeout', async () => {
      const timeout = new CapabilityTimeoutError('move-task');
      moveTask.mockRejectedValueOnce(timeout);

      await expect(move('lane-review')).rejects.toBe(timeout);

      expect(cardColumn()).toBe('lane-review');
      expect(refreshBoard).toHaveBeenCalledTimes(1);
      expect(refreshBoard).toHaveBeenCalledWith('project-1');
    });

    /** Mutation seen failing: the timeout leaving its move pending, which every snapshot re-applies. */
    it('puts the card back when the next board still has it in its old column', async () => {
      moveTask.mockRejectedValueOnce(new CapabilityTimeoutError('move-task'));
      await expect(move('lane-review')).rejects.toThrow(CapabilityTimeoutError);
      expect(useBoardStore.getState().pendingMoves).toEqual([]);

      readBoardWithCardIn('lane-doing');
      expect(cardColumn()).toBe('lane-doing');
    });

    /**
     * The lost answer may have been the unsaved-work refusal, with nothing
     * moved, so the card waits for the board. Mutation seen failing: the
     * timeout calling `moveCard()` for these two.
     */
    it.each(['lane-todo', 'lane-done'])('leaves the card where it is for a move into %s, and lets the board say', async (columnId) => {
      const columns: string[] = [];
      const unsubscribe = useBoardStore.subscribe(() => columns.push(cardColumn()));
      const timeout = new CapabilityTimeoutError('move-task');
      moveTask.mockRejectedValueOnce(timeout);

      await expect(move(columnId)).rejects.toBe(timeout);
      unsubscribe();

      expect(columns.filter((column) => column !== 'lane-doing')).toEqual([]);
      expect(cardColumn()).toBe('lane-doing');
      expect(refreshBoard).toHaveBeenCalledWith('project-1');

      readBoardWithCardIn(columnId);
      expect(cardColumn()).toBe(columnId);
    });

    /** A dropped channel is still a failure. Mutation seen failing: the branch taking every plain Error. */
    it('rolls the card back when the connection drops, and does not read the board again', async () => {
      moveTask.mockRejectedValueOnce(new ChannelDisconnectedError('Relay socket closed (1006)'));

      await expect(move('lane-review')).rejects.toThrow(ChannelDisconnectedError);

      expect(cardColumn()).toBe('lane-doing');
      expect(refreshBoard).not.toHaveBeenCalled();
    });
  });

  /** Done keeps the branch, so commits alone are nothing to ask about. */
  it('sends a Done move refused over commits alone again, agreed to, with no question', async () => {
    moveTask.mockRejectedValueOnce(refusal(0, 2)).mockResolvedValueOnce({ ok: true });
    await move('lane-done');

    expect(moveTask).toHaveBeenCalledTimes(2);
    expect(moveTask.mock.calls[0][0]).not.toHaveProperty('confirmUnsavedWork');
    expect(moveTask.mock.calls[1][0]).toMatchObject({ targetSwimlaneId: 'lane-done', confirmUnsavedWork: true });
    expect(cardColumn()).toBe('lane-done');
  });

  it.each([
    ['To Do over commits alone, since it deletes the branch', 'lane-todo', 0, 2],
    ['Done when the desktop could not check', 'lane-done', 0, 0],
    ['Done over files', 'lane-done', 1, 2],
  ])('never agrees by itself for %s', async (_label, columnId, files, commits) => {
    moveTask.mockRejectedValueOnce(refusal(files, commits));
    await expect(move(columnId)).rejects.toBeInstanceOf(CapabilityError);
    expect(moveTask).toHaveBeenCalledTimes(1);
  });

  it('carries the person\'s agreement on a move and on an archive, and never unasked', async () => {
    moveTask.mockResolvedValue({ ok: true });
    await moveTaskOptimistic({
      projectId: 'project-1',
      taskId: 'task-1',
      targetSwimlaneId: 'lane-todo',
      targetPosition: 0,
      confirmUnsavedWork: true,
    });
    expect(moveTask.mock.calls[0][0]).toMatchObject({ targetSwimlaneId: 'lane-todo', confirmUnsavedWork: true });

    await archiveTask({ projectId: 'project-1', taskId: 'task-1', confirmUnsavedWork: true });
    expect(moveTask.mock.calls[1][0]).toMatchObject({ targetSwimlaneId: 'lane-done', confirmUnsavedWork: true });

    await archiveTask({ projectId: 'project-1', taskId: 'task-1' });
    expect(moveTask.mock.calls[2][0]).not.toHaveProperty('confirmUnsavedWork');
  });
});

describe('archiveTask', () => {
  it('moves the task into the done column matched by role alone, even though the done column carries is_archived: true', async () => {
    seedBoardWithDoneColumn();
    moveTask.mockResolvedValue({ ok: true });

    await archiveTask({ projectId: 'project-1', taskId: 'task-1' });

    expect(moveTask).toHaveBeenCalledWith({
      taskId: 'task-1',
      targetSwimlaneId: 'lane-done',
      targetPosition: 0,
      projectId: 'project-1',
    });
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-1'].swimlane_id).toBe('lane-done');
  });

  it('throws when the board has no done column, and never calls moveTask', async () => {
    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({
        projectId: 'project-2',
        columns: [boardColumnFixture({ id: 'lane-todo', name: 'To Do', position: 0 })],
        tasks: [boardTaskFixture({ id: 'task-2', swimlane_id: 'lane-todo', position: 0 })],
      }),
    );

    await expect(archiveTask({ projectId: 'project-2', taskId: 'task-2' })).rejects.toThrow(
      'This board has no Done column to archive into',
    );
    expect(moveTask).not.toHaveBeenCalled();
  });
});
