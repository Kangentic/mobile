import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { ActivityReasonWire } from '@kangentic/protocol';
import { activityMarks, type ActivityMarkName } from '@/brand/activityMarks.generated';
import { ThemeProvider, darkTerminalTheme } from '@/components';
import { claimTaskOpen, resetTaskOpenIntentForTests } from '@/navigation/taskOpenIntent';
import { getOpenNotificationSurfaces } from '@/notifications/notificationSignals';
import { BoardScreen } from '@/screens/BoardScreen';
import { ENDED_ROW_GRACE_MS, useActivityStore } from '@/state/activityStore';
import { useBoardStore, type ProjectBoard } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useWorkflowStore } from '@/state/workflowStore';
import { boardColumnFixture, boardTaskFixture, streamSnapshotFixture } from '@/devsupport/desktopFixtures';
import { workflowWireFixture } from '../helpers/workflows';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockPush = jest.fn();
// Whether the screen is the focused route. Focused by default (beforeEach resets
// it), so a test that never touches it sees the screen as it always was: focused
// for its whole life. `mockSetFocused` is the test's stand-in for a route being
// pushed over the Board (false) and popped off again (true).
let mockIsFocused = true;
const mockFocusListeners = new Set<() => void>();
function mockSetFocused(nextFocused: boolean): void {
  mockIsFocused = nextFocused;
  mockFocusListeners.forEach((listener) => listener());
}
jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // One object for every render, as the real hook memoizes it. A fresh one each time
  // would change the callbacks built on it and hide whether the screen's memos hold.
  const router = { replace: jest.fn(), back: jest.fn(), push: (destination: unknown) => mockPush(destination) };
  return {
    useRouter: () => router,
    // The real one throws outside a navigator. It runs the effect while the
    // route is focused, runs its cleanup on blur, and runs it again when focus
    // returns, which is all the screen's focus effects depend on.
    useFocusEffect: (effect: () => void | (() => void)) => {
      const [focused, setFocused] = ReactModule.useState(mockIsFocused);
      ReactModule.useEffect(() => {
        const onFocusChange = (): void => setFocused(mockIsFocused);
        mockFocusListeners.add(onFocusChange);
        return () => {
          mockFocusListeners.delete(onFocusChange);
        };
      }, []);
      ReactModule.useEffect(() => {
        if (!focused) return undefined;
        return effect();
      }, [effect, focused]);
    },
  };
});

// The shared pager mock's spy (jest.setup.ts): whether the screen told the pager to move.
const { mockSetPage } = jest.requireMock<{ mockSetPage: jest.Mock }>('react-native-pager-view');

const mockOpenUrl = jest.fn().mockResolvedValue(undefined);
jest.mock('expo-linking', () => ({ openURL: (url: string) => mockOpenUrl(url) }));

const mockMoveTaskOptimistic = jest.fn().mockResolvedValue(undefined);
const mockCreateTask = jest.fn().mockResolvedValue(undefined);
const mockUpdateTaskFields = jest.fn().mockResolvedValue(undefined);
const mockDeleteTaskFromBoard = jest.fn().mockResolvedValue(undefined);
const mockArchiveTask = jest.fn().mockResolvedValue(undefined);
const mockOpenProjectBoard = jest.fn();
const mockLoadArchivedTasks = jest.fn().mockResolvedValue(undefined);
// The header's Terminals button starts a terminal when none is running, so the
// action mock below has to carry it or a press would throw "not a function".
const mockLaunchCommandTerminal = jest.fn().mockReturnValue('launch-from-header');
// It also reads the project's Earlier list on mounting wherever the desktop
// offers it (protocol 0.24.0), so a board seeded with that offer would
// otherwise throw "not a function" at render.
const mockFetchEarlierConversations = jest.fn().mockResolvedValue(undefined);
jest.mock('@/connection/actions', () => ({
  launchCommandTerminal: (projectId: string) => mockLaunchCommandTerminal(projectId),
  fetchEarlierConversations: (projectId: string) => mockFetchEarlierConversations(projectId),
  moveTaskOptimistic: (input: unknown) => mockMoveTaskOptimistic(input),
  openProjectBoard: (projectId: string) => mockOpenProjectBoard(projectId),
  // The Done column's own read: completed tasks are in neither board
  // projection, so focusing the board fetches them separately.
  loadArchivedTasks: (input: unknown) => mockLoadArchivedTasks(input),
  createTask: (input: unknown) => mockCreateTask(input),
  updateTaskFields: (input: unknown) => mockUpdateTaskFields(input),
  deleteTaskFromBoard: (input: unknown) => mockDeleteTaskFromBoard(input),
  archiveTask: (input: unknown) => mockArchiveTask(input),
  refreshSnapshots: jest.fn().mockResolvedValue(undefined),
}));

// The Board header's Workflows button reads the project's workflows on mount;
// the store is seeded directly where a test needs a list, so no real read runs.
const mockFetchProjectWorkflows = jest.fn().mockResolvedValue(undefined);
jest.mock('@/connection/workflowActions', () => ({
  fetchProjectWorkflows: (projectId: string) => mockFetchProjectWorkflows(projectId),
}));

// The handled-error door. The arrow forwards its arguments so the failure
// instance can be asserted, not merely that something was reported.
const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

function baseTask(id: string, title: string, swimlaneId: string, position: number, sessionId: string | null) {
  return {
    id,
    display_id: position + 1,
    title,
    description: '',
    swimlane_id: swimlaneId,
    position,
    agent: 'claude',
    session_id: sessionId,
    worktree_path: null,
    branch_name: null,
    pr_number: null,
    pr_url: null,
    pr_state: null,
    pr_merge_readiness: null,
    base_branch: null,
    labels: [],
    priority: 0,
    attachment_count: 0,
    archived_at: null,
    created_at: '2026-07-13T00:00:00.000Z',
    updated_at: '2026-07-13T00:00:00.000Z',
  };
}

function column(id: string, name: string, position: number) {
  return { id, name, description: null, role: null, position, color: '#3fb950', icon: null, is_archived: false, is_ghost: false };
}

function seedBoard(): void {
  useChannelStore.setState({ pairedState: 'paired', transportState: 'connected', established: true });
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [column('lane-todo', 'To Do', 0), column('lane-doing', 'Doing', 1)],
        tasksById: {
          'task-1': baseTask('task-1', 'Fix the login bug', 'lane-todo', 0, 'sess-1'),
        },
        snapshotAt: 0,
        showTicketNumbers: true,
        view: 'full',
        taskCountsByColumnId: {},
        commandTerminals: [],
        commandTerminalsOffered: false,
        earlierConversationsOffered: false,
        resumeOnOpenOffered: false,
        pullRequestChecksOffered: false,
        attachmentsOffered: false,
        showTaskPriority: true,
        showTaskLabels: true,
        showTaskPullRequests: true,
        showTaskArtifacts: true,
        showTaskIssues: true,
        priorities: null,
      },
    },
    pendingMoves: [],
  });
}

/** Adds a Done column to the seeded board, for the tests that need somewhere finished work lives. */
function seedDoneColumn(): void {
  useBoardStore.setState((state) => ({
    boardsByProjectId: {
      ...state.boardsByProjectId,
      'project-1': {
        ...state.boardsByProjectId['project-1'],
        columns: [...state.boardsByProjectId['project-1'].columns, { ...column('lane-done', 'Done', 2), role: 'done' }],
      },
    },
  }));
}

describe('BoardScreen', () => {
  beforeEach(() => {
    mockIsFocused = true;
    mockFocusListeners.clear();
    mockPush.mockClear();
    resetTaskOpenIntentForTests();
    mockMoveTaskOptimistic.mockClear();
    mockCreateTask.mockClear();
    mockLaunchCommandTerminal.mockClear();
    mockFetchProjectWorkflows.mockClear();
    mockReportHandledError.mockClear();
    mockSetPage.mockClear();
    useWorkflowStore.getState().reset();
    // Without this, a prior test's selectProject('project-2') (or an
    // archived-page cursor, or a pending move) survives into the next test's
    // freshly-seeded board, which only overwrites the fields seedBoard names.
    useBoardStore.getState().reset();
    // Same hazard, other store, and it was a real leak rather than a
    // precaution: the activity store's respawn and ended maps deliberately
    // OUTLIVE the entry pruning, so nothing in a test clears them on its own.
    // A card that showed no status glyph until its own test registered a
    // session hid this; the task-keyed respawn lookup does not, because it
    // needs no session at all.
    useActivityStore.getState().reset();
    seedBoard();
  });

  /**
   * The feed projection carries only the tasks with an agent on them. Painting
   * one here would show a board missing most of its cards, which then fill in
   * a beat later - the staggered cold start this release set out to remove.
   */
  it('asks for the full board on focus and shows placeholders until it lands', async () => {
    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': { ...state.boardsByProjectId['project-1'], view: 'sessions', taskCountsByColumnId: { 'lane-todo': 4 } },
        },
      }));
    });
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    expect(mockOpenProjectBoard).toHaveBeenCalledWith('project-1');
    expect(screen.getByTestId('board-loading')).toBeTruthy();
    expect(screen.queryByTestId('board-column-lane-todo')).toBeNull();
    expect(screen.queryByText('Fix the login bug')).toBeNull();
    // Not the "no board yet" empty state either - the board exists, it is
    // one round trip away from being complete.
    expect(screen.queryByTestId('board-empty-state')).toBeNull();

    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': { ...state.boardsByProjectId['project-1'], view: 'full' },
        },
      }));
    });
    expect(screen.queryByTestId('board-loading')).toBeNull();
    expect(screen.getByTestId('board-column-lane-todo')).toBeTruthy();
  });

  /**
   * The Board on screen is what clears its project's "Workflow complete"
   * alerts (the reconciler's clear on open): claimed on focus, released on
   * blur. Read back from the pure registry the reconciler reads.
   */
  it('claims its project as an open notification surface while focused, and releases it when unmounted', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'project-board', projectId: 'project-1' }]);

    await screen.unmount();
    expect(getOpenNotificationSurfaces()).toEqual([]);
  });

  /**
   * The claim follows FOCUS, not mount: a route pushed over the Board (the
   * create-task sheet, the project picker) leaves it mounted but no longer on
   * screen, so its alerts are no longer redundant. Unmounting releases the
   * claim under a plain `useEffect` too, which is why the test above cannot
   * tell the two apart. Both halves are asserted in one test: the release
   * while the Board is still mounted, and the claim again when focus returns
   * (a release that never re-claimed would pass the first half alone).
   *
   * Mutation seen failing: swapping the surface effect's `useFocusEffect(` for
   * a plain `useEffect(` in BoardScreen (the claim survived the blur: expected
   * `[]`, received `[{ kind: 'project-board', projectId: 'project-1' }]`). The
   * unmount test above stayed green under it.
   */
  it('releases its project while a route is pushed over it, and claims it again when focus returns', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'project-board', projectId: 'project-1' }]);

    await act(() => {
      mockSetFocused(false);
    });
    // Blurred, not unmounted: the release is the blur's, not the teardown's.
    expect(screen.getByTestId('board-screen')).toBeTruthy();
    expect(getOpenNotificationSurfaces()).toEqual([]);

    await act(() => {
      mockSetFocused(true);
    });
    expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'project-board', projectId: 'project-1' }]);
  });

  /**
   * The Board has no route param to read: its project is the store's selected
   * one, else the first listed. With none listed there is no project to claim,
   * and a claim made anyway would be a `project-board` surface for a null
   * project. The second half is the control: the same mounted, focused screen
   * claims the moment a project appears, so the empty registry before it is the
   * guard's doing and not a focus effect that never ran.
   *
   * Mutation seen failing: dropping the `if (!projectId) return;` from the
   * surface effect in BoardScreen (a surface was claimed for no project:
   * received `[{ kind: 'project-board', projectId: null }]`).
   */
  it('claims no surface while no project is listed, and claims the project once one is', async () => {
    useBoardStore.setState({ projects: [], boardsByProjectId: {}, pendingMoves: [] });
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(screen.getByText('Connect to your desktop to see the board.')).toBeTruthy();
    expect(getOpenNotificationSurfaces()).toEqual([]);

    await act(() => {
      useBoardStore.setState({ projects: [{ id: 'project-1', name: 'Alpha' }] });
    });
    expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'project-board', projectId: 'project-1' }]);
  });

  it('renders columns from the live store and navigates on card tap', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('board-column-lane-todo')).toBeTruthy();
    expect(screen.getByText('Fix the login bug')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('board-card-task-1'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/task/[taskId]',
      params: { taskId: 'task-1', sessionId: 'sess-1', projectId: 'project-1' },
    });
  });

  /**
   * A card that opens the session screen is an OPEN of the task (protocol
   * 0.28.0's resume on open). Mutation: dropping the `noteTaskOpened(task.id)`
   * before the session-bearing push in useOpenBoardTask.
   */
  it('records an open for the task when a card with a session is tapped', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(claimTaskOpen('task-1')).toBe(false);

    await fireEvent.press(screen.getByTestId('board-card-task-1'));

    expect(claimTaskOpen('task-1')).toBe(true);
  });

  it('shows the ticket number only when the board setting is on', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('board-card-task-1-display-id')).toBeTruthy();

    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': { ...state.boardsByProjectId['project-1'], showTicketNumbers: false },
        },
      }));
    });
    expect(screen.queryByTestId('board-card-task-1-display-id')).toBeNull();
  });

  it('renders the model + context-usage row for a session with trusted usage', async () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: {
        type: 'usage',
        usage: {
          contextWindow: { usedPercentage: 47, usedTokens: 94000, cacheTokens: 0, totalInputTokens: 94000, totalOutputTokens: 4000, contextWindowSize: 200000 },
          cost: { totalCostUsd: 2.5, totalDurationMs: 120000 },
          model: { id: 'claude-fable-5', displayName: 'Fable 5' },
        },
      },
    });
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('board-card-task-1-usage')).toBeTruthy();
    expect(screen.getByText('Fable 5')).toBeTruthy();
    expect(screen.getByText('47%')).toBeTruthy();
  });

  /**
   * The board card reads its session from `bySessionId[task.session_id]`, so
   * during a respawn - when the desktop has nulled session_id and not yet
   * assigned the successor - it resolved to null and the card showed nothing,
   * for the several seconds the work was being handed over.
   *
   * The respawn fact is therefore looked up by TASK, which is the only id the
   * card still has, and drawn as the desktop card draws it: the desktop's own
   * step in the footer, and no status icon. Seeded with `session_id: null`
   * because that is exactly the state the gap leaves the board in.
   */
  it('shows the desktop\'s step in the footer for a sessionless task the desktop is respawning', async () => {
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        ...state.boardsByProjectId,
        'project-1': {
          ...state.boardsByProjectId['project-1'],
          tasksById: { 'task-1': baseTask('task-1', 'Fix the login bug', 'lane-todo', 0, null) },
        },
      },
    }));
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'session-ended', intentional: true, spawnProgressLabel: 'Switching model...' },
    });

    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('board-card-task-1-status-bar-label')).toHaveTextContent('Switching model...');
    expect(screen.queryByTestId('board-card-task-1-status')).toBeNull();
  });

  /**
   * The control: the same sessionless card with NO respawn in flight has no
   * footer at all. Without this, a change that always drew a step would
   * satisfy the test above.
   */
  it('still shows no glyph and no footer for a sessionless task with no respawn in flight', async () => {
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        ...state.boardsByProjectId,
        'project-1': {
          ...state.boardsByProjectId['project-1'],
          tasksById: { 'task-1': baseTask('task-1', 'Fix the login bug', 'lane-todo', 0, null) },
        },
      },
    }));

    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    expect(screen.queryByTestId('board-card-task-1-status')).toBeNull();
    expect(screen.queryByTestId('board-card-task-1-status-bar')).toBeNull();
  });

  /**
   * An end with NO step to show is an ended session, which the desktop card
   * draws with no icon and no footer: the phone never guesses a step.
   */
  it('draws an ended card, no icon and no footer, for a sessionless task whose session ended without a label', async () => {
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        ...state.boardsByProjectId,
        'project-1': {
          ...state.boardsByProjectId['project-1'],
          tasksById: { 'task-1': baseTask('task-1', 'Fix the login bug', 'lane-todo', 0, null) },
        },
      },
    }));
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'session-ended', intentional: true },
    });

    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    expect(screen.queryByTestId('board-card-task-1-status')).toBeNull();
    expect(screen.queryByTestId('board-card-task-1-status-bar')).toBeNull();
  });

  it('shows no glyph once an unlabelled end has outlived its short grace', async () => {
    jest.useFakeTimers();
    try {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': {
            ...state.boardsByProjectId['project-1'],
            tasksById: { 'task-1': baseTask('task-1', 'Fix the login bug', 'lane-todo', 0, null) },
          },
        },
      }));
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'session-ended', intentional: true },
      });
      jest.advanceTimersByTime(ENDED_ROW_GRACE_MS);

      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      expect(screen.queryByTestId('board-card-task-1-status')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * Protocol 0.16.0. A desktop pause clears `session_id` while the desktop's
   * registry keeps the suspended row, and the desktop card opens that task's
   * detail (its Resume button), not the edit form. The board row's
   * `resumable` and `spawn_progress` are how the phone knows such a task is
   * not simply sessionless.
   */
  describe('a sessionless card the desktop keeps a session story for', () => {
    function seedSessionlessTask(overrides: Record<string, unknown>): void {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': {
            ...state.boardsByProjectId['project-1'],
            tasksById: { 'task-1': { ...baseTask('task-1', 'Fix the login bug', 'lane-doing', 0, null), ...overrides } },
          },
        },
      }));
    }

    async function renderBoard(): Promise<void> {
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );
    }

    it('draws a desktop-paused task as Paused and opens it on the session screen, not the edit form', async () => {
      seedSessionlessTask({ resumable: true, spawn_progress: null });
      await renderBoard();

      expect(screen.getByTestId('board-card-task-1-status-bar-label')).toHaveTextContent('Paused');
      await fireEvent.press(screen.getByTestId('board-card-task-1'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/task/[taskId]', params: { taskId: 'task-1', projectId: 'project-1' } });
      // The commonest resume on open (protocol 0.28.0). Mutation: dropping the
      // `noteTaskOpened(task.id)` in the sessionless branch of useOpenBoardTask.
      expect(claimTaskOpen('task-1')).toBe(true);
    });

    it('draws a first start\'s step and opens it on the session screen', async () => {
      seedSessionlessTask({ resumable: false, spawn_progress: 'Creating worktree...' });
      await renderBoard();

      expect(screen.getByTestId('board-card-task-1-status-bar-label')).toHaveTextContent('Creating worktree...');
      await fireEvent.press(screen.getByTestId('board-card-task-1'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/task/[taskId]', params: { taskId: 'task-1', projectId: 'project-1' } });
    });

    it('still opens a plainly sessionless task in the edit form', async () => {
      seedSessionlessTask({ resumable: false, spawn_progress: null });
      await renderBoard();

      await fireEvent.press(screen.getByTestId('board-card-task-1'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/edit-task', params: { taskId: 'task-1', projectId: 'project-1' } });
      // The edit form is not the session screen, so nothing could claim an open.
      // Mutation: a `noteTaskOpened(task.id)` before the edit-task push.
      expect(claimTaskOpen('task-1')).toBe(false);
    });

    /**
     * Protocol 0.17.0 sends the paused fact apart from the Resume gate. A task
     * paused in a Done column it was never archived from reads `paused: true,
     * resumable: false`, and the desktop draws its full card with "Paused".
     * A move into Done archives, so this is the rare Done task (one created
     * straight into the column). Routing is unchanged: the edit form, since
     * the session screen would have no Resume to offer.
     */
    it('draws a task paused in Done but not archived as Paused, and still opens it in the edit form', async () => {
      seedSessionlessTask({ swimlane_id: 'lane-done', resumable: false, paused: true, spawn_progress: null });
      seedDoneColumn();
      await renderBoard();

      expect(screen.getByTestId('board-card-task-1-status-bar-label')).toHaveTextContent('Paused');
      expect(screen.getByTestId('board-card-task-1-status-bar-paused')).toBeTruthy();
      await fireEvent.press(screen.getByTestId('board-card-task-1'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/edit-task', params: { taskId: 'task-1', projectId: 'project-1' } });
    });

    /**
     * The desktop draws an archived task as a compact card with no footer, and
     * a 0.17.0 desktop still sends it `paused: true` (its move into Done
     * suspended the agent). Every completed task that ran an agent looks like
     * this, so a footer here would put "Paused" on nearly the whole column.
     */
    it('draws no footer on an archived card whose row says paused', async () => {
      seedDoneColumn();
      useBoardStore.getState().applyArchivedPage(
        {
          projectId: 'project-1',
          archivedTasks: [
            {
              ...baseTask('task-archived', 'Cache the product grid', 'lane-done', 0, null),
              archived_at: '2026-10-07T12:00:00.000Z',
              spawn_progress: null,
              resumable: false,
              paused: true,
            },
          ],
          archivedTotalCount: 1,
          summariesByTaskId: {},
        },
        { append: false },
      );
      await renderBoard();

      expect(screen.getByTestId('board-card-task-archived')).toBeTruthy();
      expect(screen.queryByTestId('board-card-task-archived-status-bar')).toBeNull();
    });
  });

  /**
   * The OTHER transitional state, and the one the respawn tests above cannot
   * exercise: a queued session keeps its `session_id` (`seedBoard`'s task-1
   * already has `sess-1`), so `activityEntry` is non-null here, unlike the
   * sessionless respawn case. A queued placeholder has no PTY and so reports
   * `state: 'idle'` - indistinguishable from a session that finished its work
   * unless `sessionStatus` is read too. This is the exact shape
   * `MOCK_QUEUED_STATIC_SESSION` documents: "the Agents feed and the board
   * card both have to tell it apart from the idle row two cards up using
   * sessionStatus alone."
   *
   * Distinct regression risk from the respawn test above: with a null
   * `activityEntry` (the respawn case) no icon can be drawn either way. Only a
   * case where `activityEntry` is truthy, like this one, can tell a card that
   * reads `sessionStatus` apart from one that falls back to the idle envelope
   * for a queued session. The desktop card draws no icon and "Queued..." in
   * its footer.
   */
  it('draws a queued task that still has a live session entry with "Queued..." beside a still clock and no icon', async () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot(
        'sess-1',
        'task-1',
        'project-1',
        streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'queued' }),
      );

    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('board-card-task-1-status-bar-label')).toHaveTextContent('Queued...');
    expect(screen.getByTestId('board-card-task-1-status-bar-queued')).toBeTruthy();
    expect(screen.queryByTestId('board-card-task-1-status')).toBeNull();
  });

  /**
   * The body (task #180 item 14): what the agent said last while it runs, in a
   * slot of fixed height, and the task's description otherwise.
   *
   * Mutations seen failing, each in BoardTaskCard: the body reading the
   * description alone (the first case), `bodyMinHeight` left off (the height
   * case), and the grant dropped (the last case).
   */
  describe('the card\'s body', () => {
    function seedRunningCard(): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        const task = { ...board.tasksById['task-1'], description: 'Restore the return path.' };
        return { boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...board, tasksById: { 'task-1': task } } } };
      });
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'running' }));
    }

    function sayLast(text: string): void {
      useActivityStore.getState().applyActivityEvent({ kind: 'activity', sessionId: 'sess-1', taskId: 'task-1', payload: { type: 'message-preview', text } });
    }

    async function renderScreen(): Promise<void> {
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );
    }

    it('is the agent\'s last message while it runs, and the description until it has said one', async () => {
      seedRunningCard();
      await renderScreen();
      expect(screen.getByTestId('board-card-task-1-snippet')).toHaveTextContent('Restore the return path.');

      await act(() => sayLast('Two tests still fail.'));
      expect(screen.getByTestId('board-card-task-1-snippet')).toHaveTextContent('Two tests still fail.');
    });

    it('keeps one height while the agent runs, so a message arriving moves nothing under it', async () => {
      seedRunningCard();
      await renderScreen();
      const slotHeight = (): unknown =>
        StyleSheet.flatten(screen.getByTestId('board-card-task-1-snippet').parent?.props.style as StyleProp<ViewStyle>)?.height;
      expect(slotHeight()).toBe(darkTerminalTheme.typography.caption.lineHeight * 2);

      await act(() => sayLast('Done.'));
      expect(slotHeight()).toBe(darkTerminalTheme.typography.caption.lineHeight * 2);
    });

    it('is the description again once the agent stops running', async () => {
      seedRunningCard();
      sayLast('Two tests still fail.');
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'suspended' }));
      await renderScreen();
      expect(screen.getByTestId('board-card-task-1-snippet')).toHaveTextContent('Restore the return path.');
    });

    it('is the description on a phone without read-stream', async () => {
      seedRunningCard();
      sayLast('Two tests still fail.');
      useBoardStore.setState({ grantedCapabilities: ['read-board'] });
      await renderScreen();
      expect(screen.getByTestId('board-card-task-1-snippet')).toHaveTextContent('Restore the return path.');
    });
  });

  /**
   * A card's links (task #180 items 11 and 13, task #185), from its row and
   * the desktop's card switches to where each pill goes. Mutations seen
   * failing, all in `useCardLinks`: either switch left out of its gate, the
   * archived check dropped, and several artifacts opening the first one's
   * link. For issues: the Issues switch left out of its gate, several issues
   * opening the first one's link, and a refusal reported as an artifact's.
   */
  describe('the card\'s links', () => {
    const PR_FIELDS = { pr_number: 42, pr_url: 'https://github.com/example/repo/pull/42', pr_state: 'open', pr_merge_readiness: 'ready' };
    const ONE_ARTIFACT = [{ url: 'https://www.figma.com/design/one', name: 'Sign-in flow' }];
    const TWO_ARTIFACTS = [...ONE_ARTIFACT, { url: 'https://claude.ai/artifact/two', name: 'Redirect review' }];
    const ONE_ISSUE = [{ url: 'https://github.com/example/repo/issues/212', tracker: 'github', display_id: '#212', title: 'Sign-in drops the return path' }];
    const TWO_ISSUES = [...ONE_ISSUE, { url: 'https://linear.app/example/issue/ENG-48/x', tracker: 'linear', display_id: 'ENG-48', title: null }];

    function seedLinks(taskFields: Record<string, unknown>, boardFields: Partial<ProjectBoard> = {}): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        const task = { ...board.tasksById['task-1'], ...taskFields };
        return { boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...board, ...boardFields, tasksById: { 'task-1': task } } } };
      });
    }

    async function renderScreen(): Promise<void> {
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );
    }

    beforeEach(() => {
      mockOpenUrl.mockClear();
      mockOpenUrl.mockResolvedValue(undefined);
    });

    it('opens the pull request and the one artifact in the OS, and the card in neither', async () => {
      seedLinks({ ...PR_FIELDS, artifacts: ONE_ARTIFACT });
      await renderScreen();

      await fireEvent.press(screen.getByTestId('board-card-task-1-pr'));
      expect(mockOpenUrl).toHaveBeenLastCalledWith('https://github.com/example/repo/pull/42');
      await fireEvent.press(screen.getByTestId('board-card-task-1-artifacts'));
      expect(mockOpenUrl).toHaveBeenLastCalledWith('https://www.figma.com/design/one');
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('opens several artifacts as the Artifacts sheet', async () => {
      seedLinks({ artifacts: TWO_ARTIFACTS });
      await renderScreen();

      await fireEvent.press(screen.getByTestId('board-card-task-1-artifacts'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/task-artifacts', params: { taskId: 'task-1' } });
      expect(mockOpenUrl).not.toHaveBeenCalled();
    });

    it('reports an artifact the OS refuses, as the Artifacts sheet does', async () => {
      const refusal = new Error('no handler');
      mockOpenUrl.mockRejectedValue(refusal);
      seedLinks({ artifacts: ONE_ARTIFACT });
      await renderScreen();

      await fireEvent.press(screen.getByTestId('board-card-task-1-artifacts'));
      await waitFor(() => expect(mockReportHandledError).toHaveBeenCalledWith('task-artifact-open', refusal));
    });

    it('opens the card\'s own menu on a held pill', async () => {
      seedLinks(PR_FIELDS);
      await renderScreen();

      await fireEvent(screen.getByTestId('board-card-task-1-pr'), 'longPress');
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/task-actions', params: { taskId: 'task-1', projectId: 'project-1' } });
    });

    it('opens the one issue in the OS, and the card not at all', async () => {
      seedLinks({ issue_links: ONE_ISSUE });
      await renderScreen();

      await fireEvent.press(screen.getByTestId('board-card-task-1-issues'));
      expect(mockOpenUrl).toHaveBeenLastCalledWith('https://github.com/example/repo/issues/212');
      expect(mockPush).not.toHaveBeenCalled();
      expect(mockReportHandledError).not.toHaveBeenCalled();
    });

    it('opens several issues as the Issues sheet', async () => {
      seedLinks({ issue_links: TWO_ISSUES });
      await renderScreen();

      await fireEvent.press(screen.getByTestId('board-card-task-1-issues'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/task-issues', params: { taskId: 'task-1' } });
      expect(mockOpenUrl).not.toHaveBeenCalled();
    });

    it('reports an issue the OS refuses as an issue open', async () => {
      const refusal = new Error('no handler');
      mockOpenUrl.mockRejectedValue(refusal);
      seedLinks({ issue_links: ONE_ISSUE });
      await renderScreen();

      await fireEvent.press(screen.getByTestId('board-card-task-1-issues'));
      await waitFor(() => expect(mockReportHandledError).toHaveBeenCalledWith('task-issue-open', refusal));
    });

    it('opens the card\'s own menu on a held issue pill', async () => {
      seedLinks({ issue_links: ONE_ISSUE });
      await renderScreen();

      await fireEvent(screen.getByTestId('board-card-task-1-issues'), 'longPress');
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/task-actions', params: { taskId: 'task-1', projectId: 'project-1' } });
    });

    it('draws an issue that a later snapshot links to a card already on screen', async () => {
      seedLinks({ artifacts: ONE_ARTIFACT, issue_links: [] });
      await renderScreen();
      expect(screen.queryByTestId('board-card-task-1-issues')).toBeNull();

      await act(() => {
        seedLinks({ issue_links: ONE_ISSUE });
      });

      expect(screen.getByTestId('board-card-task-1-issues')).toHaveTextContent('Sign-in drops the return path');
    });

    it('draws all three pills, the pull request on its own row, from a desktop that sends issues', async () => {
      seedLinks({ ...PR_FIELDS, artifacts: ONE_ARTIFACT, issue_links: TWO_ISSUES });
      await renderScreen();

      expect(screen.getByTestId('board-card-task-1-issues')).toHaveTextContent('Sign-in drops the return path');
      expect(screen.getByTestId('board-card-task-1-issues-logo-mark')).toBeTruthy();
      expect(within(screen.getByTestId('board-card-task-1-links-pr-row')).getByTestId('board-card-task-1-pr')).toBeTruthy();
    });

    /**
     * A desktop older than protocol 0.35.0 sends no `issue_links`: no issue
     * pill, and the artifacts and the pull request share one row as before.
     */
    it.each([
      ['absent', {}, false],
      ['null', { issue_links: null }, true],
    ])('draws no issue pill and no second row when the issues are %s', async (_label, issueFields, keyPresent) => {
      seedLinks({ ...PR_FIELDS, artifacts: ONE_ARTIFACT, ...issueFields });
      // The seed is the shape claimed: this file's rows carry no `issue_links` of their own.
      const seeded = useBoardStore.getState().boardsByProjectId['project-1'].tasksById['task-1'];
      expect(Object.prototype.hasOwnProperty.call(seeded, 'issue_links')).toBe(keyPresent);
      await renderScreen();

      expect(screen.queryByTestId('board-card-task-1-issues')).toBeNull();
      expect(screen.queryByTestId('board-card-task-1-links-pr-row')).toBeNull();
      expect(screen.getByTestId('board-card-task-1-artifacts')).toBeTruthy();
      expect(screen.getByTestId('board-card-task-1-pr')).toBeTruthy();
    });

    it.each([
      ['Pull requests', { showTaskPullRequests: false }, 'board-card-task-1-pr', 'board-card-task-1-artifacts'],
      ['Artifacts', { showTaskArtifacts: false }, 'board-card-task-1-artifacts', 'board-card-task-1-pr'],
      ['Issues', { showTaskIssues: false }, 'board-card-task-1-issues', 'board-card-task-1-artifacts'],
    ])('hides only that pill with the desktop\'s %s switch off', async (_label, boardFields, hidden, kept) => {
      seedLinks({ ...PR_FIELDS, artifacts: ONE_ARTIFACT, issue_links: ONE_ISSUE }, boardFields);
      await renderScreen();

      expect(screen.queryByTestId(hidden)).toBeNull();
      expect(screen.getByTestId(kept)).toBeTruthy();
    });

    it('draws a pull request with no https link, and a tap on it opens the task as the rest of the card does', async () => {
      seedLinks({ ...PR_FIELDS, pr_url: 'http://example.test/pull/42' });
      await renderScreen();

      expect(screen.getByTestId('board-card-task-1-pr')).toHaveTextContent('#42Ready');
      expect(screen.getByTestId('board-card-task-1-pr').props.accessibilityRole).toBeUndefined();

      await fireEvent.press(screen.getByTestId('board-card-task-1-pr'));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/task/[taskId]',
        params: { taskId: 'task-1', projectId: 'project-1', sessionId: 'sess-1' },
      });
      expect(mockOpenUrl).not.toHaveBeenCalled();
    });

    it('draws no links on a completed card', async () => {
      seedDoneColumn();
      useBoardStore.getState().applyArchivedPage(
        {
          projectId: 'project-1',
          archivedTasks: [
            {
              ...baseTask('task-archived', 'Cache the product grid', 'lane-done', 0, null),
              ...PR_FIELDS,
              artifacts: ONE_ARTIFACT,
              issue_links: ONE_ISSUE,
              archived_at: '2026-10-07T12:00:00.000Z',
            },
          ],
          archivedTotalCount: 1,
          summariesByTaskId: {},
        },
        { append: false },
      );
      await renderScreen();

      expect(screen.getByTestId('board-card-task-archived')).toBeTruthy();
      expect(screen.queryByTestId('board-card-task-archived-links')).toBeNull();
    });
  });

  /**
   * Protocol 0.28.0: the card resolves its priority against the project's own
   * scale. Mutation seen failing: BoardTaskCard passing `null` for the scale
   * ("Unable to find an element with testID: board-card-task-1-priority").
   */
  describe('the priority meter', () => {
    const SCALE = [
      { label: 'None', color: '#6b7280' },
      { label: 'Low', color: '#3b82f6' },
      { label: 'Medium', color: '#eab308' },
      { label: 'High', color: '#f97316' },
      { label: 'Urgent', color: '#ef4444' },
    ];

    function seedPriority(priority: number): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        const task = board.tasksById['task-1'];
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-1': { ...board, priorities: SCALE, tasksById: { 'task-1': { ...task, priority } } },
          },
        };
      });
    }

    it('shows the Urgent meter, every bar lit, for priority 4 against a five-level scale', async () => {
      seedPriority(4);
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      expect(screen.getByTestId('board-card-task-1-priority').props.accessibilityLabel).toBe('Priority: Urgent');
      // The scale's length reaches the meter: four bars for five levels.
      expect(screen.getByTestId('board-card-task-1-priority-bar-3')).toBeTruthy();
      expect(screen.queryByTestId('board-card-task-1-priority-bar-4')).toBeNull();
    });

    it('shows no meter for priority 0, the bottom of the scale', async () => {
      seedPriority(0);
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      expect(screen.getByTestId('board-card-task-1')).toBeTruthy();
      expect(screen.queryByTestId('board-card-task-1-priority')).toBeNull();
    });

    /**
     * The desktop's card Priority and Labels switches (protocol 0.29.0) reach
     * the Board through BoardTaskCard, which the Done column and the workflow
     * canvas share. Mutation seen failing: dropping `showPriority=` /
     * `showLabels=` from BoardTaskCard's TaskCard left both on the card.
     */
    it('hides the meter and the labels when the board turns the desktop\'s switches off', async () => {
      seedPriority(4);
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-1': {
              ...board,
              showTaskPriority: false,
              showTaskLabels: false,
              tasksById: { 'task-1': { ...board.tasksById['task-1'], labels: ['backend'] } },
            },
          },
        };
      });
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      expect(screen.getByTestId('board-card-task-1')).toBeTruthy();
      expect(screen.queryByTestId('board-card-task-1-priority')).toBeNull();
      expect(screen.queryByTestId('board-card-task-1-labels')).toBeNull();
      expect(screen.queryByText('backend')).toBeNull();
    });
  });

  /**
   * The third state a kept session entry can be in: a PAUSED session (the
   * desktop suspended it; Resume is offered). Like a queued one it reports no
   * live PTY activity, so only `sessionStatus` tells it from a working or settled
   * card. The desktop draws a still pause circle and "Paused" in the footer, no
   * status icon, and NO usage bar. The snapshot deliberately carries the
   * fixture's trusted usage (a model and a percentage): a card that read a
   * suspended session as running would draw that bar and an icon instead.
   */
  it('draws a suspended task with "Paused", the pause glyph, no icon and no usage bar', async () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot(
        'sess-1',
        'task-1',
        'project-1',
        streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'suspended' }),
      );

    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    // What a running read would draw instead, asserted absent first so a card that
    // mistook the pause for running fails here, naming the bar or icon it drew.
    expect(screen.queryByTestId('board-card-task-1-usage')).toBeNull();
    expect(screen.queryByTestId('board-card-task-1-status')).toBeNull();
    expect(screen.getByTestId('board-card-task-1-status-bar')).toBeTruthy();
    expect(screen.getByTestId('board-card-task-1-status-bar-label')).toHaveTextContent('Paused');
    expect(screen.getByTestId('board-card-task-1-status-bar-paused')).toBeTruthy();
    // A still glyph: the spinner is for starting and a respawn's step, not for a pause or a queue.
    expect(screen.queryByTestId('board-card-task-1-status-bar-spinner')).toBeNull();
  });

  /**
   * The control: the SAME idle entry without the queued status must keep
   * drawing the ordinary idle envelope, so the test above cannot be passing
   * merely because idle-with-a-live-entry always draws the starting tint.
   */
  it('still shows the idle envelope for an ordinary settled task, not the starting tint', async () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot(
        'sess-1',
        'task-1',
        'project-1',
        streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'running' }),
      );

    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('board-card-task-1-status').props.color).toBe(darkTerminalTheme.colors.statusNeedsYou);
  });

  /**
   * A running session that needs the user wears the mark that says why
   * (protocol 0.26.0, as the desktop card does): the bubble for a question or
   * a wait of no reported kind, the quartered shield for an approval, and the
   * envelope once the turn is done. All three are the same amber at the same
   * size, so the SHAPE is the assertion: the path data under the status icon
   * (react-native-svg is unmocked here and its path host carries `d`). The
   * settled turn is the control that the board still draws the envelope.
   */
  it.each<{ label: string; state: 'permission' | 'idle'; reason: ActivityReasonWire | null; mark: ActivityMarkName }>([
    { label: 'an approval wait', state: 'permission', reason: { kind: 'permission', waitKind: 'approval' }, mark: 'agent-approval' },
    { label: 'a question wait', state: 'permission', reason: { kind: 'permission', waitKind: 'question' }, mark: 'agent-question' },
    { label: 'a wait of no reported kind', state: 'permission', reason: { kind: 'permission' }, mark: 'agent-question' },
    { label: 'a settled turn', state: 'idle', reason: { kind: 'idle' }, mark: 'agent-idle' },
  ])('draws the $mark mark on a running card for $label', async ({ state, reason, mark }) => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state, reason }, sessionStatus: 'running' }));

    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    const statusIcon = screen.getByTestId('board-card-task-1-status');
    expect(statusIcon.props.color).toBe(darkTerminalTheme.colors.statusNeedsYou);
    const drawnPaths = statusIcon.queryAll((node) => typeof node.props.d === 'string').map((node) => String(node.props.d));
    expect(drawnPaths).toEqual(activityMarks[mark].shapes.flatMap((shape) => (shape.kind === 'path' ? [shape.d] : [])));
  });

  /**
   * The actions hub is a native form sheet ROUTE now, so the board's only job
   * is to navigate to it with the card and the board's project. Everything the
   * hub then does - Move/Edit replacing it, the archive gate, the two-step
   * delete - is in tests/components/TaskActionsScreen.test.tsx.
   */
  /** Protocol 0.22.0: the board card reads the row's own switch, and only `true` draws the desktop's strip. */
  it.each([
    { automationsDisabled: true, drawn: true },
    { automationsDisabled: false, drawn: false },
    { automationsDisabled: null, drawn: false },
  ])('draws the automations strip for a row whose switch reads $automationsDisabled: $drawn', async ({ automationsDisabled, drawn }) => {
    await act(() => {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-1': {
              ...board,
              tasksById: { 'task-1': { ...board.tasksById['task-1'], automations_disabled: automationsDisabled } },
            },
          },
        };
      });
    });
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    if (drawn) {
      expect(screen.getByTestId('board-card-task-1-automations-disabled')).toHaveTextContent('Automations paused');
    } else {
      expect(screen.queryByTestId('board-card-task-1-automations-disabled')).toBeNull();
    }
  });

  it('long-press navigates to the actions hub for that card', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    await fireEvent(screen.getByTestId('board-card-task-1'), 'longPress');

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/task-actions',
      params: { taskId: 'task-1', projectId: 'project-1' },
    });
    expect(screen.queryByTestId('task-actions-sheet')).toBeNull();
  });

  /** Protocol 0.33.0: what a narrowed phone may not do dims in place, and Boards off is one quiet line (design A, G1). */
  describe('a phone narrowed by the desktop', () => {
    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    it('says Boards are off, ahead of the loading skeleton, without read-board', async () => {
      // The state that would otherwise draw the skeleton: a sessions-only board.
      await act(async () => {
        useBoardStore.setState((state) => ({
          grantedCapabilities: ['read-stream'],
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-1': { ...state.boardsByProjectId['project-1'], view: 'sessions', taskCountsByColumnId: { 'lane-todo': 4 } },
          },
        }));
      });
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      expect(screen.getByTestId('board-boards-off')).toHaveTextContent('Boards are off for this phone');
      expect(screen.queryByTestId('board-loading')).toBeNull();
      expect(screen.queryByTestId('board-column-lane-todo')).toBeNull();
    });

    it('draws no Boards-off line while read-board is granted', async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: ['read-board'] });
      });
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      expect(screen.queryByTestId('board-boards-off')).toBeNull();
      expect(screen.getByTestId('board-column-lane-todo')).toBeTruthy();
    });

    it('dims the New task FAB without board-tool-write, and a press opens nothing', async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream'] });
      });
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      const fab = screen.getByTestId('board-create-task');
      expect(fab.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      expect((StyleSheet.flatten(fab.props.style as StyleProp<ViewStyle>) as ViewStyle).opacity).toBe(0.4);
      await fireEvent.press(fab);
      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  /**
   * The create form is a NATIVE form sheet route now, not an inline Modal, so
   * the board's only job is to navigate to it carrying the project. The form's
   * own behaviour is covered by tests/components/CreateTaskScreen.test.tsx.
   */
  it('the FAB navigates to the create-task form sheet with the current project', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    await fireEvent.press(screen.getByTestId('board-create-task'));

    expect(mockPush).toHaveBeenCalledWith({ pathname: '/create-task', params: { projectId: 'project-1' } });
    // The board must not render the form itself any more - that was the
    // hand-rolled Modal whose Android window laid out one tab-bar-height off
    // the bottom on first open.
    expect(screen.queryByTestId('create-task-title')).toBeNull();
  });

  it('renders named column chips, highlights the tapped one, and states empty columns', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('board-column-chip-lane-todo').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: false });

    await fireEvent.press(screen.getByTestId('board-column-chip-lane-doing'));
    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: true });

    // The empty Doing column states itself instead of blank space.
    expect(screen.getByTestId('board-column-lane-doing-empty')).toBeTruthy();
  });

  /**
   * Regression cover for task #113 change 8. The + button is on this very
   * screen, so an empty column says to tap it; "add one from the desktop"
   * sent the user off the phone for something the phone can do.
   */
  it('tells an empty column to be filled with the + button, not from the desktop', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    const emptyColumn = screen.getByTestId('board-column-lane-doing-empty');
    expect(within(emptyColumn).getByText('Move a task here or tap + to add one.')).toBeTruthy();
    expect(within(emptyColumn).queryByText('Move a task here or add one from the desktop.')).toBeNull();
  });

  /**
   * The + button floats over the lists, so the last card must be able to scroll
   * clear of it: the lists' bottom padding has to cover the button's own bottom
   * offset plus its diameter (read off the rendered button, not restated here),
   * with a gap to spare. The old padding was the generic page gutter, which put
   * the last card's footer under the button.
   */
  it('pads each column list so its last card scrolls clear of the + button', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    const fabButton = screen.getByTestId('board-create-task');
    const fabDiameterPoints = StyleSheet.flatten(fabButton.props.style as StyleProp<ViewStyle>)?.height as number;
    const fabBottomOffset = StyleSheet.flatten(fabButton.parent?.props.style as StyleProp<ViewStyle>)?.bottom as number;
    const listPaddingBottom = StyleSheet.flatten(screen.getByTestId('board-column-lane-todo-list').props.contentContainerStyle as StyleProp<ViewStyle>)
      ?.paddingBottom as number;

    // Sanity: both reads reached real numbers, so the comparison below is not NaN-vacuous.
    expect(fabDiameterPoints).toBeGreaterThan(0);
    expect(fabBottomOffset).toBeGreaterThan(0);
    expect(listPaddingBottom).toBeGreaterThan(fabBottomOffset + fabDiameterPoints);
  });

  it('a pager swipe moves the active chip highlight (swipe -> chip sync)', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('board-column-chip-lane-todo').props.accessibilityState).toEqual({ selected: true });

    await fireEvent(screen.getByTestId('board-list'), 'pageSelected', { nativeEvent: { position: 1 } });

    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('board-column-chip-lane-todo').props.accessibilityState).toEqual({ selected: false });
  });

  /**
   * Since pager-view 10.0.4, Android reports the page a swipe is heading to when
   * the fling STARTS. A setPage sent back at that moment takes the pager over
   * from the finger's own fling, so a swipe must never cause one.
   */
  it('a pager swipe never tells the pager to move', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    mockSetPage.mockClear();

    await fireEvent(screen.getByTestId('board-list'), 'pageSelected', { nativeEvent: { position: 1 } });

    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: true });
    expect(mockSetPage).not.toHaveBeenCalled();
  });

  it('a chip tap moves the pager, whether a swipe or another tap came before it', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    await fireEvent(screen.getByTestId('board-list'), 'pageSelected', { nativeEvent: { position: 1 } });
    mockSetPage.mockClear();

    await fireEvent.press(screen.getByTestId('board-column-chip-lane-todo'));
    expect(mockSetPage.mock.calls).toEqual([[0]]);

    // Tapped again before the pager has reported the first tap's page.
    await fireEvent.press(screen.getByTestId('board-column-chip-lane-doing'));
    expect(mockSetPage.mock.calls).toEqual([[0], [1]]);
  });

  /**
   * The desktop can insert a column ahead of the one being viewed. iOS's pager
   * keeps its page INDEX, not the view, so without a setPage it would show the
   * neighbor under a chip that still names the column the user was on.
   */
  it('moves the pager to follow the viewed column when the desktop inserts one before it', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    await fireEvent(screen.getByTestId('board-list'), 'pageSelected', { nativeEvent: { position: 1 } });
    mockSetPage.mockClear();

    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': {
            ...state.boardsByProjectId['project-1'],
            columns: [column('lane-backlog', 'Backlog', 0), column('lane-todo', 'To Do', 1), column('lane-doing', 'Doing', 2)],
          },
        },
      }));
    });

    expect(mockSetPage.mock.calls).toEqual([[2]]);
    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: true });
  });

  it('a pager swipe names the column at that position now, not at the position it had at mount', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': {
            ...state.boardsByProjectId['project-1'],
            columns: [column('lane-backlog', 'Backlog', 0), column('lane-todo', 'To Do', 1), column('lane-doing', 'Doing', 2)],
          },
        },
      }));
    });

    // Position 1 held Doing at mount and holds To Do since the insert.
    await fireEvent(screen.getByTestId('board-list'), 'pageSelected', { nativeEvent: { position: 1 } });

    expect(screen.getByTestId('board-column-chip-lane-todo').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: false });
  });

  /**
   * A swipe lands while the page is still sliding, so it must not re-render the
   * column pages. The list's content style is a new object on every ColumnPage
   * render, so the same object afterwards means the page did not render again.
   */
  it('a pager swipe re-renders no column page', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    const listContentStyle = (): unknown => screen.getByTestId('board-column-lane-todo-list').props.contentContainerStyle;
    const styleBeforeSwipe = listContentStyle();
    expect(styleBeforeSwipe).toBeDefined();

    await fireEvent(screen.getByTestId('board-list'), 'pageSelected', { nativeEvent: { position: 1 } });

    // The swipe took effect, so an unchanged style is not just nothing happening.
    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: true });
    expect(listContentStyle()).toBe(styleBeforeSwipe);
  });

  /**
   * The pager unmounts while another project's board loads, and the next one
   * starts at the first column. A tap on the column the old pager was showing
   * still has to move the new one.
   */
  it('a chip tap moves the pager after a project switch that showed the skeleton', async () => {
    const fullBoard = useBoardStore.getState().boardsByProjectId['project-1'];
    const showSecondProject = (view: ProjectBoard['view']): void =>
      useBoardStore.setState({
        projects: [
          { id: 'project-1', name: 'Alpha' },
          { id: 'project-2', name: 'Beta' },
        ],
        boardsByProjectId: { 'project-1': fullBoard, 'project-2': { ...fullBoard, view } },
      });
    showSecondProject('sessions');
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    await fireEvent(screen.getByTestId('board-list'), 'pageSelected', { nativeEvent: { position: 1 } });

    await act(() => {
      useBoardStore.getState().selectProject('project-2');
    });
    expect(screen.getByTestId('board-loading')).toBeTruthy();
    await act(() => showSecondProject('full'));
    expect(screen.getByTestId('board-column-chip-lane-todo').props.accessibilityState).toEqual({ selected: true });
    mockSetPage.mockClear();

    await fireEvent.press(screen.getByTestId('board-column-chip-lane-doing'));
    expect(mockSetPage.mock.calls).toEqual([[1]]);
  });

  it('resets the active column id (not just the clamped display index) when it disappears, so a later re-add does not re-select it', async () => {
    // The chip highlight alone (activeIndex === columnIndex) cannot tell
    // this apart from a naive Math.max(0, ...) clamp with no id reset: both
    // show column 0 the instant the active column vanishes. The two
    // diverge only once the vanished column REAPPEARS - only the id-level
    // reset stays on the fallback column instead of snapping back.
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    await fireEvent.press(screen.getByTestId('board-column-chip-lane-doing'));
    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: true });

    // Doing disappears from the board entirely (e.g. the desktop deletes
    // the column while the phone is viewing it).
    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': { ...state.boardsByProjectId['project-1'], columns: [column('lane-todo', 'To Do', 0)] },
        },
      }));
    });
    expect(screen.getByTestId('board-column-chip-lane-todo').props.accessibilityState).toEqual({ selected: true });

    // Doing reappears at the same position. A stale activeColumnId would
    // now resolve back to it (its index is real again); the reconciled id
    // ('lane-todo') stays put instead.
    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': {
            ...state.boardsByProjectId['project-1'],
            columns: [column('lane-todo', 'To Do', 0), column('lane-doing', 'Doing', 1)],
          },
        },
      }));
    });
    expect(screen.getByTestId('board-column-chip-lane-todo').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('board-column-chip-lane-doing').props.accessibilityState).toEqual({ selected: false });
  });

  it('the header title switches the active project via the project sheet', async () => {
    useBoardStore.setState({
      projects: [
        { id: 'project-1', name: 'Alpha' },
        { id: 'project-2', name: 'Beta' },
      ],
      boardsByProjectId: {
        'project-1': {
          columns: [column('lane-todo', 'To Do', 0)],
          tasksById: {
            'task-1': baseTask('task-1', 'Fix the login bug', 'lane-todo', 0, 'sess-1'),
          },
          snapshotAt: 0,
          showTicketNumbers: true,
          view: 'full',
          taskCountsByColumnId: {},
          commandTerminals: [],
          commandTerminalsOffered: false,
          earlierConversationsOffered: false,
          resumeOnOpenOffered: false,
          pullRequestChecksOffered: false,
          attachmentsOffered: false,
          showTaskPriority: true,
          showTaskLabels: true,
          showTaskPullRequests: true,
          showTaskArtifacts: true,
          showTaskIssues: true,
          priorities: null,
        },
        'project-2': {
          columns: [column('lane-review', 'Review', 0)],
          tasksById: {
            'task-2': baseTask('task-2', 'Ship the beta banner', 'lane-review', 0, 'sess-2'),
          },
          snapshotAt: 0,
          showTicketNumbers: true,
          view: 'full',
          taskCountsByColumnId: {},
          commandTerminals: [],
          commandTerminalsOffered: false,
          earlierConversationsOffered: false,
          resumeOnOpenOffered: false,
          pullRequestChecksOffered: false,
          attachmentsOffered: false,
          showTaskPriority: true,
          showTaskLabels: true,
          showTaskPullRequests: true,
          showTaskArtifacts: true,
          showTaskIssues: true,
          priorities: null,
        },
      },
      pendingMoves: [],
    });

    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );

    expect(screen.getByText('Alpha')).toBeTruthy();

    // The picker is a form sheet ROUTE now; tapping the title navigates to it.
    await fireEvent.press(screen.getByTestId('board-header-title'));
    expect(mockPush).toHaveBeenCalledWith('/project-picker');
    expect(screen.queryByTestId('board-project-sheet')).toBeNull();

    // The picker writes the choice to the board store, which is what this
    // screen reacts to - the redraw is the part that still belongs here.
    await act(() => {
      useBoardStore.getState().selectProject('project-2');
    });

    expect(screen.getByTestId('board-column-lane-review')).toBeTruthy();
    expect(screen.getByText('Ship the beta banner')).toBeTruthy();
    expect(screen.queryByText('Fix the login bug')).toBeNull();
  });

  /**
   * Protocol 0.20.0. The header carries the Command Terminals button for the
   * ACTIVE project, and the button hides itself unless that project's board
   * says the desktop offers the verb. Every other board in this file is seeded
   * `commandTerminalsOffered: false`, so the button renders null whether or not
   * the header mounts it, and nothing else here would notice it going missing.
   * TerminalsButton.test.tsx owns the button's own states; this pins the wiring.
   */
  describe('the header Terminals button', () => {
    function boardOffering(commandTerminalsOffered: boolean): ProjectBoard {
      return {
        columns: [column('lane-todo', 'To Do', 0)],
        tasksById: {},
        snapshotAt: 0,
        showTicketNumbers: true,
        view: 'full',
        taskCountsByColumnId: {},
        commandTerminals: [],
        commandTerminalsOffered,
        earlierConversationsOffered: false,
        resumeOnOpenOffered: false,
        pullRequestChecksOffered: false,
        attachmentsOffered: false,
        showTaskPriority: true,
        showTaskLabels: true,
        showTaskPullRequests: true,
        showTaskArtifacts: true,
        showTaskIssues: true,
        priorities: null,
      };
    }

    function seedTwoProjects({ project1Offered, project2Offered }: { project1Offered: boolean; project2Offered: boolean }): void {
      useBoardStore.setState({
        projects: [
          { id: 'project-1', name: 'Alpha' },
          { id: 'project-2', name: 'Beta' },
        ],
        boardsByProjectId: {
          'project-1': boardOffering(project1Offered),
          'project-2': boardOffering(project2Offered),
        },
        pendingMoves: [],
      });
    }

    async function renderBoard(): Promise<void> {
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );
    }

    it('draws the button in the header when the desktop offers Command Terminals', async () => {
      seedTwoProjects({ project1Offered: true, project2Offered: false });
      await renderBoard();

      expect(within(screen.getByTestId('board-header')).getByTestId('header-terminals-button')).toBeTruthy();
    });

    it('draws no button when the desktop does not offer them', async () => {
      // The control: the default seed, and the same screen. Without it the test
      // above would pass on a header that always drew the button.
      await renderBoard();

      expect(screen.queryByTestId('header-terminals-button')).toBeNull();
    });

    it('asks about the ACTIVE project, not the first or any other', async () => {
      // Project 1 is offered and project 2 is not; the active project is 2.
      seedTwoProjects({ project1Offered: true, project2Offered: false });
      useBoardStore.getState().selectProject('project-2');
      await renderBoard();

      expect(screen.queryByTestId('header-terminals-button')).toBeNull();
    });

    it('starts a terminal in the active project when pressed with none running', async () => {
      // The reverse arrangement: only project 2 is offered, and it is active.
      seedTwoProjects({ project1Offered: false, project2Offered: true });
      useBoardStore.getState().selectProject('project-2');
      await renderBoard();

      await fireEvent.press(screen.getByTestId('header-terminals-button'));

      expect(mockLaunchCommandTerminal).toHaveBeenCalledTimes(1);
      expect(mockLaunchCommandTerminal).toHaveBeenCalledWith('project-2');
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/command-terminal',
        params: { launchId: 'launch-from-header', projectId: 'project-2' },
      });
    });
  });

  /**
   * Protocol 0.21.0. A workflow task's board card is the only card with a top
   * band on the Board (an ordinary task's page already says which project and
   * column it is), and a workflow task waiting in To Do wears the desktop's
   * waiting footer. The To Do column here carries `role: 'todo'`: the footer
   * keys on the ROLE, and this file's local `column()` helper gives every
   * column `role: null`, which would draw no footer whatever the task is.
   */
  describe('workflow tasks', () => {
    function seedWorkflowBoard(): void {
      useBoardStore.setState({
        projects: [{ id: 'project-1', name: 'Alpha' }],
        boardsByProjectId: {
          'project-1': {
            columns: [
              boardColumnFixture({ id: 'lane-todo', name: 'To Do', role: 'todo', position: 0 }),
              boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, position: 1 }),
            ],
            tasksById: {
              'task-blocked': boardTaskFixture({
                id: 'task-blocked',
                display_id: 15,
                title: 'Wire the payments',
                swimlane_id: 'lane-todo',
                workflow: workflowWireFixture({ waiting_for: ['#14'] }),
              }),
              'task-paused': boardTaskFixture({
                id: 'task-paused',
                display_id: 16,
                title: 'Draft the receipts',
                swimlane_id: 'lane-todo',
                position: 1,
                workflow: workflowWireFixture({ state: 'paused' }),
              }),
              'task-plain': boardTaskFixture({
                id: 'task-plain',
                display_id: 17,
                title: 'Fix the login bug',
                swimlane_id: 'lane-todo',
                position: 2,
              }),
              'task-working': boardTaskFixture({
                id: 'task-working',
                display_id: 18,
                title: 'Build the cart',
                swimlane_id: 'lane-doing',
                workflow: workflowWireFixture({ waiting_for: ['#14'] }),
              }),
              // Held by its own automations switch (protocol 0.25.0) while its
              // workflow runs, waiting on nothing: the engine would otherwise
              // start it next, so its footer reads Queued... without the hold.
              'task-held': boardTaskFixture({
                id: 'task-held',
                display_id: 19,
                title: 'Rotate the gateway keys',
                swimlane_id: 'lane-todo',
                position: 3,
                automations_disabled: true,
                workflow: workflowWireFixture({ automations_pausable: true }),
              }),
            },
            snapshotAt: 0,
            showTicketNumbers: true,
            view: 'full',
            taskCountsByColumnId: {},
            commandTerminals: [],
            commandTerminalsOffered: false,
            earlierConversationsOffered: false,
            resumeOnOpenOffered: false,
            pullRequestChecksOffered: false,
            attachmentsOffered: false,
            showTaskPriority: true,
            showTaskLabels: true,
            showTaskPullRequests: true,
            showTaskArtifacts: true,
            showTaskIssues: true,
            priorities: null,
          },
        },
        pendingMoves: [],
      });
    }

    async function renderBoard(): Promise<void> {
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );
    }

    /**
     * Mutation seen failing: handing the card's strip `workflow: null` in
     * BoardTaskCard (the band then drew nothing for the workflow): the
     * `-column-workflow-name` testID was not found.
     */
    it('names the workflow in the band of a workflow task\'s card', async () => {
      seedWorkflowBoard();
      await renderBoard();

      expect(screen.getByTestId('board-card-task-blocked-column-workflow-name')).toHaveTextContent('Ship the checkout');
      // The board is the page being viewed, so the project is not repeated in the band.
      expect(screen.queryByTestId('board-card-task-blocked-column-project')).toBeNull();
    });

    /**
     * Mutation seen failing: dropping the `variant === 'board' && workflow ===
     * null` early return in BoardTaskCard, which gave every ordinary card a
     * band: `board-card-task-plain-column` was found where null was expected.
     */
    it('gives an ordinary task\'s card no band at all', async () => {
      seedWorkflowBoard();
      await renderBoard();

      expect(screen.getByTestId('board-card-task-plain')).toBeTruthy();
      expect(screen.queryByTestId('board-card-task-plain-column')).toBeNull();
      expect(screen.queryByTestId('board-card-task-plain-status-bar')).toBeNull();
    });

    /**
     * Mutation seen failing: passing `waiting={null}` from BoardTaskCard (the
     * card drew no footer): `board-card-task-blocked-status-bar-label` was not
     * found.
     */
    it('shows "Blocked by #14..." in the footer of a workflow task waiting in To Do', async () => {
      seedWorkflowBoard();
      await renderBoard();

      expect(screen.getByTestId('board-card-task-blocked-status-bar-label')).toHaveTextContent('Blocked by #14...');
      expect(screen.getByTestId('board-card-task-blocked-status-bar-waiting')).toBeTruthy();
    });

    it('shows "Paused" with the pause circle for a paused workflow\'s task that waits on nothing', async () => {
      seedWorkflowBoard();
      await renderBoard();

      expect(screen.getByTestId('board-card-task-paused-status-bar-label')).toHaveTextContent('Paused');
      expect(screen.getByTestId('board-card-task-paused-status-bar-paused')).toBeTruthy();
    });

    /**
     * Kangentic #923 (design changes 3 and 4): a held card of a running
     * workflow stacks the "Automations paused" strip over its workflow strip,
     * and reads Paused, not Queued, in To Do. Mutation seen failing: passing
     * `held` as false from BoardTaskCard read "Queued..." in the footer.
     */
    it('stacks the paused strip over the workflow strip and reads "Paused" for a held task in To Do', async () => {
      seedWorkflowBoard();
      await renderBoard();

      expect(screen.getByTestId('board-card-task-held-automations-disabled')).toHaveTextContent('Automations paused');
      expect(screen.getByTestId('board-card-task-held-column-workflow-name')).toHaveTextContent('Ship the checkout');
      expect(screen.getByTestId('board-card-task-held-status-bar-label')).toHaveTextContent('Paused');
      expect(screen.getByTestId('board-card-task-held-status-bar-paused')).toBeTruthy();
    });

    /** The wait is a To Do thing: the same blocker list on a card in Doing draws the band but no footer. */
    it('draws the band but no waiting footer for a workflow task outside To Do', async () => {
      seedWorkflowBoard();
      await renderBoard();

      expect(screen.getByTestId('board-card-task-working-column-workflow-name')).toHaveTextContent('Ship the checkout');
      expect(screen.queryByTestId('board-card-task-working-status-bar')).toBeNull();
    });
  });

  /**
   * Protocol 0.21.0. The header carries the Workflows button for the ACTIVE
   * project, beside Terminals, and it hides itself until the project has
   * workflows listed. WorkflowsButton.test.tsx owns the button's own states;
   * this pins that the header mounts it.
   *
   * Mutation seen failing: removing `<WorkflowsButton />` from the header
   * actions: `header-workflows-button` was not found.
   */
  describe('the header Workflows button', () => {
    it('draws the button in the header when the project has workflows listed', async () => {
      useWorkflowStore.getState().setList('project-1', [{ id: 'workflow-1', title: 'Ship the checkout', state: 'running', shownState: 'running' }]);
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      expect(within(screen.getByTestId('board-header')).getByTestId('header-workflows-button')).toBeTruthy();
      expect(mockFetchProjectWorkflows).toHaveBeenCalledWith('project-1');
    });

    it('draws no button for a project with no workflows', async () => {
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      expect(screen.queryByTestId('header-workflows-button')).toBeNull();
    });
  });

  it('shows the disconnected empty state when no boards are cached', async () => {
    useBoardStore.setState({ projects: [], boardsByProjectId: {}, pendingMoves: [] });
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    expect(screen.getByText('Connect to your desktop to see the board.')).toBeTruthy();
  });

  /**
   * The archive is in neither board projection, so refreshSnapshots alone
   * does not touch it. Without this second read, pulling to refresh ON the
   * Done column refreshed every column except the one under the user's
   * thumb, and a task archived from the desktop stayed invisible until the
   * tab was left and re-entered.
   */
  it('pull-to-refresh reloads the archive alongside the board snapshots', async () => {
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    // The focus effect already fetched the archive once on mount; clear that
    // call so the assertion below reflects only the refresh gesture itself.
    mockLoadArchivedTasks.mockClear();

    const list = screen.getByTestId('board-column-lane-todo-list');
    const onRefresh = list.props.refreshControl.props.onRefresh as () => void;
    await act(async () => {
      onRefresh();
    });

    expect(mockLoadArchivedTasks).toHaveBeenCalledWith({ projectId: 'project-1' });
  });

  /**
   * The Done column's archived read failing used to reach a dev-only console
   * line and nothing else, so a shipped build's empty Done column was
   * indistinguishable from "no completed tasks". The handled-error door is
   * what now counts it (task #67); the board itself must still render.
   */
  it('reports an archived read failure through the door and keeps the board', async () => {
    const failure = Object.assign(new Error('The desktop rejected the read-board request'), { name: 'CapabilityError' });
    mockLoadArchivedTasks.mockRejectedValueOnce(failure);
    // jest-expo sets __DEV__, so the dev-only console line fires as well;
    // silenced so the run output stays readable, and restored either way.
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await render(
        <ThemeProvider>
          <BoardScreen />
        </ThemeProvider>,
      );

      await waitFor(() => expect(mockReportHandledError).toHaveBeenCalledWith('board-archived-read', failure));
      expect(screen.getByTestId('board-screen')).toBeTruthy();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('reports nothing through the door when the archived read succeeds', async () => {
    // The non-vacuity half: the call above must be conditional on the failure.
    await render(
      <ThemeProvider>
        <BoardScreen />
      </ThemeProvider>,
    );
    // Lets the resolved archive read settle before asserting the door stayed silent.
    await act(async () => undefined);

    expect(mockLoadArchivedTasks).toHaveBeenCalled();
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });
});
