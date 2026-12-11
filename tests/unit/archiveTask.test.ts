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
import { CapabilityError, unsavedWorkRefusal } from '@/channel';
import { archiveTask, deleteTaskFromBoard, moveTaskOptimistic } from '@/connection/actions';
import { selectArchived, useBoardStore } from '@/state/boardStore';
import { boardColumnFixture, boardSnapshotFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';

const { moveTask, boardToolWrite, refreshBoard } = vi.hoisted(() => ({
  moveTask: vi.fn(),
  boardToolWrite: vi.fn(),
  refreshBoard: vi.fn(),
}));

vi.mock('@/connection/connectionManager', () => ({
  getActiveConnection: vi.fn(() => ({ subscriptions: { refreshBoard } })),
  requireSubscriptions: vi.fn(),
  requireVerbClient: () => ({ moveTask, boardToolWrite }),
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
