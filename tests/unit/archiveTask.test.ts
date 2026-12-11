/**
 * archiveTask: matches the board's done-role column by role ALONE, exactly
 * as the desktop's own lookup does. A `!is_archived` guard here looks
 * defensive but is fatal: the done lane ships with `is_archived: true`
 * precisely BECAUSE it is the lane that archives what lands in it, so the
 * guard matched nothing and every archive threw (see the doc comment above
 * archiveTask in src/connection/actions.ts). Mocked wholesale in every
 * component test, so this is the only place the real lookup runs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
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
