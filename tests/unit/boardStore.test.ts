/**
 * boardStore: snapshot application, optimistic move + rollback, the
 * snapshot-during-pending-move re-application, and the live-session
 * selector the bootstrap keys on.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { CapabilityVerb, ReadBoardProjectSummary } from '@kangentic/protocol';
import {
  findTaskById,
  selectColumnsOrdered,
  selectAttachmentsOffered,
  selectBoardListsLiveSession,
  selectBoardsOff,
  selectColumnTaskCount,
  selectCommandTerminalsLive,
  selectCommandTerminalsOffered,
  selectEarlierConversationsLive,
  selectEarlierConversationsOffered,
  selectGrantKnown,
  selectIsGranted,
  selectResumeOnOpenOffered,
  selectLiveSessionIds,
  selectProjectAccentColor,
  selectTaskColumn,
  selectTasksForColumn,
  sessionlessTaskStatus,
  useBoardStore,
} from '@/state/boardStore';
import { boardColumnFixture, boardSnapshotFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';

const COLUMNS = [
  boardColumnFixture({ id: 'lane-todo', name: 'To Do', position: 0 }),
  boardColumnFixture({ id: 'lane-doing', name: 'Doing', position: 1 }),
  boardColumnFixture({ id: 'lane-ghost', name: 'Ghost', position: 2, is_ghost: true }),
  // Archived because it ARCHIVES what lands in it, not because it is hidden -
  // the done lane's deliberate exception to "archived means hidden".
  boardColumnFixture({ id: 'lane-done', name: 'Done', position: 3, role: 'done', is_archived: true }),
  // A genuinely hidden archived column (role stays 'todo') - proves the
  // carve-out is role-specific, not "any archived column is now visible".
  boardColumnFixture({ id: 'lane-old-sprint', name: 'Old Sprint', position: 4, is_archived: true }),
];

function snapshotWithTasks(): ReturnType<typeof boardSnapshotFixture> {
  return boardSnapshotFixture({
    projectId: 'project-1',
    columns: COLUMNS,
    tasks: [
      boardTaskFixture({ id: 'task-1', swimlane_id: 'lane-todo', position: 0, session_id: 'sess-1' }),
      boardTaskFixture({ id: 'task-2', swimlane_id: 'lane-todo', position: 1 }),
      boardTaskFixture({ id: 'task-3', swimlane_id: 'lane-doing', position: 0, session_id: 'sess-3', archived_at: '2026-07-01T00:00:00.000Z' }),
    ],
  });
}

describe('boardStore', () => {
  beforeEach(() => {
    useBoardStore.getState().reset();
  });

  it('applies snapshots and filters archived/ghost columns and archived tasks in selectors', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const board = useBoardStore.getState().boardsByProjectId['project-1'];

    expect(selectColumnsOrdered(board).map((column) => column.id)).toEqual(['lane-todo', 'lane-doing', 'lane-done']);
    expect(selectTasksForColumn(board, 'lane-todo').map((task) => task.id)).toEqual(['task-1', 'task-2']);
    expect(selectTasksForColumn(board, 'lane-doing')).toEqual([]);
  });

  /**
   * Regression: the done lane ships with `is_archived: true` because it is
   * the lane that ARCHIVES what lands in it, not because it is hidden - the
   * desktop's own column config builder marks a column hidden with
   * `is_archived && role !== 'done'`. Reading `is_archived` without that
   * carve-out shipped once and kept completed work off the phone entirely
   * (see selectColumnsOrdered's doc comment in src/state/boardStore.ts).
   */
  it('selectColumnsOrdered keeps the archived done column but still drops a genuinely hidden archived column and a ghost column', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const board = useBoardStore.getState().boardsByProjectId['project-1'];
    const columnIds = selectColumnsOrdered(board).map((column) => column.id);

    expect(columnIds).toContain('lane-done');
    expect(columnIds).not.toContain('lane-ghost');
    expect(columnIds).not.toContain('lane-old-sprint');
    expect(columnIds).toEqual(['lane-todo', 'lane-doing', 'lane-done']);
  });

  /**
   * A pre-0.9.0 desktop echoes no `view` and always sends every task, so an
   * absent field has to mean 'full'. Reading it as "filtered, unknown how"
   * would strand the Board tab on its loading state forever.
   */
  it('treats a snapshot with no view echo as a full board', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    expect(useBoardStore.getState().boardsByProjectId['project-1'].view).toBe('full');
  });

  it('selectColumnTaskCount uses the wire counts under a sessions board and the local list under a full one', () => {
    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({
        projectId: 'project-1',
        columns: COLUMNS,
        // What a 'sessions' snapshot looks like: one task on the wire, but
        // the column really holds five. Appending has to land at 5, not 1.
        tasks: [boardTaskFixture({ id: 'task-1', swimlane_id: 'lane-todo', position: 0, session_id: 'sess-1' })],
        view: 'sessions',
        taskCountsByColumnId: { 'lane-todo': 5 },
      }),
    );
    const sessionsBoard = useBoardStore.getState().boardsByProjectId['project-1'];
    expect(selectColumnTaskCount(sessionsBoard, 'lane-todo')).toBe(5);
    // A column with no live session is absent from the map entirely.
    expect(selectColumnTaskCount(sessionsBoard, 'lane-doing')).toBe(0);

    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const fullBoard = useBoardStore.getState().boardsByProjectId['project-1'];
    expect(selectColumnTaskCount(fullBoard, 'lane-todo')).toBe(2);
  });

  it('hasHydratedSnapshot latches true on the first snapshot and resets with the rest of the board', () => {
    expect(useBoardStore.getState().hasHydratedSnapshot).toBe(false);

    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    expect(useBoardStore.getState().hasHydratedSnapshot).toBe(true);

    useBoardStore.getState().reset();
    expect(useBoardStore.getState().hasHydratedSnapshot).toBe(false);
  });

  it('selectLiveSessionIds unions non-archived tasks with a session across boards', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    // task-3 has a session but is archived - excluded.
    expect([...selectLiveSessionIds(useBoardStore.getState())]).toEqual(['sess-1']);
  });

  /**
   * The session screen's gate on a refused subscribe: only a session the
   * board lists as THIS task's live one keeps the screen waiting, on the same
   * definition selectLiveSessionIds uses, so an archived row does not count.
   *
   * Mutation seen failing: dropping the archived check from the shared
   * predicate - "expected true to be false" on task-3, and the
   * selectLiveSessionIds test above reddens with it.
   */
  it('selectBoardListsLiveSession is true only for the task\'s own non-archived session', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const state = useBoardStore.getState();

    expect(selectBoardListsLiveSession(state, 'task-1', 'sess-1')).toBe(true);
    // Another session than the one the board names for the task.
    expect(selectBoardListsLiveSession(state, 'task-1', 'sess-other')).toBe(false);
    // Located, but sessionless.
    expect(selectBoardListsLiveSession(state, 'task-2', 'sess-1')).toBe(false);
    // The task's own session, on an archived row.
    expect(selectBoardListsLiveSession(state, 'task-3', 'sess-3')).toBe(false);
    // Not on any board.
    expect(selectBoardListsLiveSession(state, 'task-missing', 'sess-1')).toBe(false);
  });

  it('optimistic move reorders immediately, commit finalizes, and a racing snapshot re-applies the pending move', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const moveId = useBoardStore.getState().applyOptimisticMove({
      projectId: 'project-1',
      taskId: 'task-1',
      toSwimlaneId: 'lane-doing',
      toPosition: 0,
    });
    expect(moveId).not.toBeNull();

    let board = useBoardStore.getState().boardsByProjectId['project-1'];
    expect(selectTasksForColumn(board, 'lane-doing').map((task) => task.id)).toEqual(['task-1']);
    expect(selectTasksForColumn(board, 'lane-todo').map((task) => task.id)).toEqual(['task-2']);

    // A stale snapshot (sent before the desktop applied the move) races in:
    // the pending move stays applied on top.
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    board = useBoardStore.getState().boardsByProjectId['project-1'];
    expect(selectTasksForColumn(board, 'lane-doing').map((task) => task.id)).toEqual(['task-1']);

    useBoardStore.getState().commitMove(moveId ?? '');
    expect(useBoardStore.getState().pendingMoves).toEqual([]);
  });

  it('rollbackMove restores the original column and position', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const moveId = useBoardStore.getState().applyOptimisticMove({
      projectId: 'project-1',
      taskId: 'task-1',
      toSwimlaneId: 'lane-doing',
      toPosition: 0,
    });

    useBoardStore.getState().rollbackMove(moveId ?? '');
    const board = useBoardStore.getState().boardsByProjectId['project-1'];
    expect(selectTasksForColumn(board, 'lane-todo').map((task) => task.id)).toEqual(['task-1', 'task-2']);
    expect(selectTasksForColumn(board, 'lane-doing')).toEqual([]);
    expect(useBoardStore.getState().pendingMoves).toEqual([]);
  });

  it('applyOptimisticMove returns null for an unknown task (no phantom pending move)', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const moveId = useBoardStore.getState().applyOptimisticMove({
      projectId: 'project-1',
      taskId: 'task-ghost',
      toSwimlaneId: 'lane-doing',
      toPosition: 0,
    });
    expect(moveId).toBeNull();
    expect(useBoardStore.getState().pendingMoves).toEqual([]);
  });

  it('optimistic edit patches immediately, rollback restores, and a racing snapshot re-applies the pending edit', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const editId = useBoardStore.getState().applyOptimisticTaskEdit({
      projectId: 'project-1',
      taskId: 'task-1',
      title: 'Renamed task',
    });
    expect(editId).not.toBeNull();
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-1'].title).toBe('Renamed task');

    // A snapshot racing the in-flight edit keeps the optimistic title.
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-1'].title).toBe('Renamed task');

    if (editId) useBoardStore.getState().rollbackTaskEdit(editId);
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-1'].title).toBe('Fix the login bug');
  });

  it('optimistic automations flip applies at once, survives a racing snapshot, and rolls back to the previous boolean', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const editId = useBoardStore.getState().applyOptimisticTaskEdit({
      projectId: 'project-1',
      taskId: 'task-2',
      automationsDisabled: true,
    });
    expect(editId).not.toBeNull();
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-2'].automations_disabled).toBe(true);

    // A snapshot from before the write landed still reads false; the pending flip wins.
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-2'].automations_disabled).toBe(true);

    if (editId) useBoardStore.getState().rollbackTaskEdit(editId);
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-2'].automations_disabled).toBe(false);
    expect(useBoardStore.getState().pendingEdits).toEqual([]);
  });

  /**
   * A rollback restores only what the edit touched. It used to restore the
   * title and description whatever the edit was, so a refused automations
   * flip (or a refused title edit) put back a description, or here a title,
   * that a snapshot had changed while the write was in flight.
   */
  it('rollback leaves a field the edit never touched as the latest snapshot has it', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const editId = useBoardStore.getState().applyOptimisticTaskEdit({
      projectId: 'project-1',
      taskId: 'task-2',
      automationsDisabled: true,
    });

    const renamedSnapshot = snapshotWithTasks();
    renamedSnapshot.tasks = renamedSnapshot.tasks.map((task) => (task.id === 'task-2' ? { ...task, title: 'Renamed on the desktop' } : task));
    useBoardStore.getState().applyBoardSnapshot(renamedSnapshot);

    if (editId) useBoardStore.getState().rollbackTaskEdit(editId);
    const task = useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-2'];
    expect(task.title).toBe('Renamed on the desktop');
    expect(task.automations_disabled).toBe(false);
  });

  it('optimistic removal hides immediately, commit finalizes, rollback restores the card', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    const removalId = useBoardStore.getState().applyOptimisticRemoval({ projectId: 'project-1', taskId: 'task-2' });
    expect(removalId).not.toBeNull();
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-2']).toBeUndefined();

    // A snapshot racing the in-flight delete does not resurrect the card.
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-2']).toBeUndefined();

    if (removalId) useBoardStore.getState().rollbackRemoval(removalId);
    expect(useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-2']).toBeDefined();

    const secondRemovalId = useBoardStore.getState().applyOptimisticRemoval({ projectId: 'project-1', taskId: 'task-2' });
    if (secondRemovalId) useBoardStore.getState().commitRemoval(secondRemovalId);
    expect(useBoardStore.getState().pendingRemovals).toEqual([]);
  });

  it('findTaskById locates a task and its project across cached boards', () => {
    useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
    expect(findTaskById(useBoardStore.getState(), 'task-2')?.projectId).toBe('project-1');
    expect(findTaskById(useBoardStore.getState(), 'task-ghost')).toBeNull();
  });

  describe('selectTaskColumn', () => {
    it('resolves the located task\'s column by swimlane_id', () => {
      useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
      expect(selectTaskColumn(useBoardStore.getState(), 'task-1')?.id).toBe('lane-todo');
    });

    it('returns null for an unlocated task', () => {
      useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
      expect(selectTaskColumn(useBoardStore.getState(), 'task-ghost')).toBeNull();
    });

    it('returns null when the task\'s swimlane names no column in the holding board', () => {
      useBoardStore.getState().applyBoardSnapshot(
        boardSnapshotFixture({
          projectId: 'project-1',
          columns: COLUMNS,
          tasks: [boardTaskFixture({ id: 'task-orphan', swimlane_id: 'lane-missing', position: 0 })],
        }),
      );
      expect(selectTaskColumn(useBoardStore.getState(), 'task-orphan')).toBeNull();
    });

    /**
     * Raw board.columns, not selectColumnsOrdered: the chip is STATUS, so a
     * task parked in a hidden archived column must still show where it sits
     * rather than silently losing its move affordance.
     */
    it('resolves a column that selectColumnsOrdered would filter out', () => {
      useBoardStore.getState().applyBoardSnapshot(
        boardSnapshotFixture({
          projectId: 'project-1',
          columns: COLUMNS,
          tasks: [boardTaskFixture({ id: 'task-parked', swimlane_id: 'lane-old-sprint', position: 0 })],
        }),
      );
      const board = useBoardStore.getState().boardsByProjectId['project-1'];
      expect(selectColumnsOrdered(board).map((column) => column.id)).not.toContain('lane-old-sprint');
      expect(selectTaskColumn(useBoardStore.getState(), 'task-parked')?.id).toBe('lane-old-sprint');
    });

    /**
     * The useSyncExternalStore contract the selector exists to honor: for one
     * state it must return the SAME reference every call (the column element
     * inside the store's own array), or a Zustand-subscribed component loops.
     */
    it('returns a stable reference for an unchanged state', () => {
      useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
      const state = useBoardStore.getState();
      const firstResult = selectTaskColumn(state, 'task-1');
      const secondResult = selectTaskColumn(state, 'task-1');
      expect(firstResult).not.toBeNull();
      expect(secondResult).toBe(firstResult);
      expect(state.boardsByProjectId['project-1'].columns).toContain(firstResult);
    });

    /**
     * The other half of the selector's doc-comment contract: an optimistic
     * move swaps the task's swimlane_id under an UNCHANGED columns array, so
     * the header chip re-labels the instant the user confirms a move,
     * before the desktop's re-snapshot lands.
     */
    it('re-labels under an optimistic move without replacing the columns array', () => {
      useBoardStore.getState().applyBoardSnapshot(snapshotWithTasks());
      const columnsBeforeMove = useBoardStore.getState().boardsByProjectId['project-1'].columns;

      useBoardStore.getState().applyOptimisticMove({
        projectId: 'project-1',
        taskId: 'task-1',
        toSwimlaneId: 'lane-doing',
        toPosition: 0,
      });

      expect(selectTaskColumn(useBoardStore.getState(), 'task-1')?.id).toBe('lane-doing');
      expect(useBoardStore.getState().boardsByProjectId['project-1'].columns).toBe(columnsBeforeMove);
    });
  });

  describe('selectProjectAccentColor', () => {
    // protocol 0.5.0 ships `color?: string` on the summary; the selector
    // still narrows defensively (an older desktop, or hostile wire data,
    // must pass through as null rather than crash - hence the unsafe-cast
    // fixtures below modeling shapes the type forbids).
    const plainProject: ReadBoardProjectSummary = { id: 'project-plain', name: 'Plain' };
    const coloredProject: ReadBoardProjectSummary = {
      id: 'project-colored',
      name: 'Colored',
      color: '#5da9e0',
    };
    const alternateKeyProject: ReadBoardProjectSummary & { projectColor: string } = {
      id: 'project-alternate',
      name: 'Alternate',
      projectColor: '#c792ea',
    };
    const nonStringColorProject = {
      id: 'project-nonstring',
      name: 'NonString',
      color: 42,
    } as unknown as ReadBoardProjectSummary;
    const emptyColorProject: ReadBoardProjectSummary = {
      id: 'project-empty',
      name: 'Empty',
      color: '',
    };

    it('returns null for an unknown project or one without a color field', () => {
      const state = { projects: [plainProject] };
      expect(selectProjectAccentColor(state, 'project-missing')).toBeNull();
      expect(selectProjectAccentColor(state, 'project-plain')).toBeNull();
    });

    it('passes through a string color field when the wire ships one', () => {
      const state = { projects: [coloredProject] };
      expect(selectProjectAccentColor(state, 'project-colored')).toBe('#5da9e0');
    });

    it('accepts the alternate projectColor key', () => {
      const state = { projects: [alternateKeyProject] };
      expect(selectProjectAccentColor(state, 'project-alternate')).toBe('#c792ea');
    });

    it('ignores non-string and empty color values', () => {
      const state = { projects: [nonStringColorProject, emptyColorProject] };
      expect(selectProjectAccentColor(state, 'project-nonstring')).toBeNull();
      expect(selectProjectAccentColor(state, 'project-empty')).toBeNull();
    });
  });

  /**
   * What a SESSIONLESS board row says the task is waiting on (protocol 0.16.0).
   * This one function decides which tasks the phone draws with no session at all
   * (the feed's task rows, a retained ghost entry's hold, the board card's
   * routing), so it has to keep to exactly the tasks the desktop's own
   * `'sessions'` projection keeps for the same reason.
   */
  describe('sessionlessTaskStatus', () => {
    const ARCHIVED_AT = '2026-10-01T00:00:00.000Z';

    it.each([
      ['a session on the row, even with Resume offered', null, { session_id: 'sess-1', resumable: true }],
      ['a session on the row, even with a label in flight', null, { session_id: 'sess-1', spawn_progress: 'Creating worktree...' }],
      ['an archived task, even with Resume offered', null, { archived_at: ARCHIVED_AT, resumable: true }],
      ['an archived task, even with a label in flight', null, { archived_at: ARCHIVED_AT, spawn_progress: 'Creating worktree...' }],
      ['a whitespace-only label', null, { spawn_progress: '  \n\t ' }],
      ['an empty label', null, { spawn_progress: '' }],
      ['nothing in flight and nothing to resume', null, { spawn_progress: null, resumable: false }],
      ['a pre-0.16.0 row (both fields null)', null, { spawn_progress: null, resumable: null }],
      ['a pre-0.16.0 row (both fields absent)', null, { spawn_progress: undefined, resumable: undefined }],
      ['Resume offered and no label', 'paused', { resumable: true }],
      ['a label in flight and no Resume', 'preparing', { spawn_progress: 'Creating worktree...' }],
      ['a label in flight AND Resume offered (a paused task being resumed)', 'paused', { spawn_progress: 'Resuming session...', resumable: true }],
    ] as const)('reads %s as %s', (_description, expected, overrides) => {
      const task = boardTaskFixture({ session_id: null, ...overrides });

      expect(sessionlessTaskStatus(task)).toBe(expected);
    });
  });
});

/**
 * The grant (protocol 0.33.0): absent means an older desktop, which grants
 * every verb; an empty array means a desktop that granted nothing. Those two
 * must never read alike.
 */
describe('boardStore - the capability grant', () => {
  const state = () => useBoardStore.getState();

  beforeEach(() => {
    useBoardStore.getState().reset();
  });

  it('starts unknown: every verb reads as granted and boards are on', () => {
    expect(state().grantedCapabilities).toBeUndefined();
    expect(selectGrantKnown(state())).toBe(false);
    expect(selectIsGranted(state(), 'move-task')).toBe(true);
    expect(selectBoardsOff(state())).toBe(false);
  });

  it('reads a snapshot with no grant as unknown, and an empty grant as nothing granted', () => {
    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1' }));
    expect(selectGrantKnown(state())).toBe(false);
    expect(selectIsGranted(state(), 'read-board')).toBe(true);

    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: [] }));
    expect(state().grantedCapabilities).toEqual([]);
    expect(selectGrantKnown(state())).toBe(true);
    expect(selectIsGranted(state(), 'read-board')).toBe(false);
    expect(selectBoardsOff(state())).toBe(true);
  });

  it('reads only the verbs a snapshot names as granted', () => {
    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: ['read-board', 'read-stream'] }));

    expect(selectIsGranted(state(), 'read-stream')).toBe(true);
    expect(selectIsGranted(state(), 'move-task')).toBe(false);
    expect(selectBoardsOff(state())).toBe(false);
  });

  it('goes back to unknown when a later snapshot carries no grant', () => {
    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: ['read-board'] }));
    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1' }));

    expect(state().grantedCapabilities).toBeUndefined();
    expect(selectIsGranted(state(), 'move-task')).toBe(true);
  });

  it('keeps the stored array when a snapshot repeats the same verbs, in any order', () => {
    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: ['read-board', 'read-stream'] }));
    const stored = state().grantedCapabilities;

    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: ['read-stream', 'read-board'] }));

    expect(state().grantedCapabilities).toBe(stored);
  });

  it('replaces the stored array when the verbs change', () => {
    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: ['read-board'] }));
    const stored = state().grantedCapabilities;

    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: ['read-board', 'move-task'] }));

    expect(state().grantedCapabilities).not.toBe(stored);
    expect(selectIsGranted(state(), 'move-task')).toBe(true);
  });

  it('markNotGranted dims one verb at once, even with the grant unknown, and leaves the others', () => {
    state().markNotGranted('move-task');

    expect(selectIsGranted(state(), 'move-task')).toBe(false);
    expect(selectIsGranted(state(), 'read-board')).toBe(true);
    expect(selectGrantKnown(state())).toBe(false);
  });

  it('markNotGranted of an already refused verb keeps the same set (no wasted re-render)', () => {
    state().markNotGranted('move-task');
    const refused = state().refusedCapabilities;

    state().markNotGranted('move-task');

    expect(state().refusedCapabilities).toBe(refused);
  });

  it('a refusal outranks a snapshot grant that still names the verb, until the next snapshot clears it', () => {
    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: ['read-board', 'move-task'] }));
    state().markNotGranted('move-task');
    expect(selectIsGranted(state(), 'move-task')).toBe(false);

    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: ['read-board', 'move-task'] }));

    expect(state().refusedCapabilities.size).toBe(0);
    expect(selectIsGranted(state(), 'move-task')).toBe(true);
  });

  it('reads boards as off after a read-board refusal', () => {
    state().markNotGranted('read-board');

    expect(selectBoardsOff(state())).toBe(true);
  });

  it('reset clears both the grant and the refused set', () => {
    state().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: [] }));
    state().markNotGranted('move-task');

    state().reset();

    expect(state().grantedCapabilities).toBeUndefined();
    expect(state().refusedCapabilities.size).toBe(0);
    expect(selectIsGranted(state(), 'move-task')).toBe(true);
  });

  describe('the shown and live feature selectors', () => {
    const PROJECT = 'project-1';
    const flagsOff = {
      commandTerminalsOffered: false,
      earlierConversationsOffered: false,
      resumeOnOpenOffered: false,
      pullRequestChecksOffered: false,
      attachmentsOffered: false,
    };
    const flagsOn = {
      commandTerminalsOffered: true,
      earlierConversationsOffered: true,
      resumeOnOpenOffered: true,
      pullRequestChecksOffered: true,
      attachmentsOffered: true,
    };

    const seed = (flags: typeof flagsOn, grantedCapabilities?: CapabilityVerb[]): void => {
      state().applyBoardSnapshot(boardSnapshotFixture({ projectId: PROJECT, ...flags, grantedCapabilities }));
    };

    it('with the grant unknown, the snapshot flag decides both shown and live', () => {
      seed(flagsOff);
      expect(selectCommandTerminalsOffered(state(), PROJECT)).toBe(false);
      expect(selectCommandTerminalsLive(state(), PROJECT)).toBe(false);
      expect(selectEarlierConversationsOffered(state(), PROJECT)).toBe(false);
      expect(selectEarlierConversationsLive(state(), PROJECT)).toBe(false);
      expect(selectAttachmentsOffered(state(), PROJECT)).toBe(false);

      seed(flagsOn);
      expect(selectCommandTerminalsOffered(state(), PROJECT)).toBe(true);
      expect(selectCommandTerminalsLive(state(), PROJECT)).toBe(true);
      expect(selectEarlierConversationsOffered(state(), PROJECT)).toBe(true);
      expect(selectEarlierConversationsLive(state(), PROJECT)).toBe(true);
      expect(selectAttachmentsOffered(state(), PROJECT)).toBe(true);
    });

    it('with the grant known, a false flag still counts as shown, but is live only if granted', () => {
      seed(flagsOff, ['read-board', 'command-terminal', 'upload-attachment']);

      expect(selectCommandTerminalsOffered(state(), PROJECT)).toBe(true);
      expect(selectEarlierConversationsOffered(state(), PROJECT)).toBe(true);
      // A desktop that sends the grant serves every one of these, so the flag no
      // longer decides: live is shown AND granted.
      expect(selectCommandTerminalsLive(state(), PROJECT)).toBe(true);
      expect(selectEarlierConversationsLive(state(), PROJECT)).toBe(true);
      expect(selectAttachmentsOffered(state(), PROJECT)).toBe(true);
    });

    it('with the grant known and the verb not granted, the feature is shown and dimmed', () => {
      seed(flagsOn, ['read-board']);

      expect(selectCommandTerminalsOffered(state(), PROJECT)).toBe(true);
      expect(selectCommandTerminalsLive(state(), PROJECT)).toBe(false);
      expect(selectEarlierConversationsOffered(state(), PROJECT)).toBe(true);
      expect(selectEarlierConversationsLive(state(), PROJECT)).toBe(false);
      expect(selectAttachmentsOffered(state(), PROJECT)).toBe(false);
    });

    it('with the grant unknown, a refusal dims a feature the flag offers', () => {
      seed(flagsOn);
      state().markNotGranted('command-terminal');

      expect(selectCommandTerminalsOffered(state(), PROJECT)).toBe(true);
      expect(selectCommandTerminalsLive(state(), PROJECT)).toBe(false);
    });

    it('resume on open needs both the flag and start-session', () => {
      seed(flagsOn);
      expect(selectResumeOnOpenOffered(state(), PROJECT)).toBe(true);

      seed(flagsOn, ['read-board']);
      expect(selectResumeOnOpenOffered(state(), PROJECT)).toBe(false);

      seed(flagsOff, ['read-board', 'start-session']);
      expect(selectResumeOnOpenOffered(state(), PROJECT)).toBe(false);
    });

    it('reads nothing for an unknown project or a null one', () => {
      seed(flagsOn, ['command-terminal']);

      expect(selectCommandTerminalsOffered(state(), 'project-unknown')).toBe(false);
      expect(selectCommandTerminalsLive(state(), 'project-unknown')).toBe(false);
      expect(selectCommandTerminalsOffered(state(), null)).toBe(false);
      expect(selectResumeOnOpenOffered(state(), null)).toBe(false);
    });
  });
});
