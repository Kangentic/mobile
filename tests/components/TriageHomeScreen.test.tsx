import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ActivityReasonWire, BoardTaskWire, CapabilityVerb } from '@kangentic/protocol';
import { activityMarks, type ActivityMarkName } from '@/brand/activityMarks.generated';
import { NOW_TICK_MS, ThemeProvider, darkTerminalTheme } from '@/components';
import { SNIPPET_WARM_CONCURRENCY, TriageHomeScreen } from '@/screens/TriageHomeScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useSettingsStore } from '@/state/settingsStore';
import { boardColumnFixture, boardSnapshotFixture, boardTaskFixture, streamSnapshotFixture } from '@/devsupport/desktopFixtures';
import { peekLastAssistantMessage, peekLastTerminalLine } from '@/connection/actions';
import { claimTaskOpen, resetTaskOpenIntentForTests } from '@/navigation/taskOpenIntent';
import { workflowWireFixture } from '../helpers/workflows';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), push: mockPush }),
}));

// The AppHeader reads the status-bar inset.
jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('react-native-safe-area-context/jest/mock').default,
);

const mockFlashListScrollToOffset = jest.fn();
// Wraps the REAL FlashList (every other test in this file keeps exercising
// its actual virtualization and layout behavior) and only intercepts
// scrollToOffset on the ref, so the top-anchor test below can assert on it
// without reaching into native scroll-command dispatch.
jest.mock('@shopify/flash-list', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  const ActualFlashListModule = jest.requireActual('@shopify/flash-list');
  const RealFlashList = ActualFlashListModule.FlashList;
  const SpyingFlashList = ReactModule.forwardRef(function SpyingFlashList(
    props: object,
    forwardedRef: React.Ref<{ scrollToOffset: (params: { offset: number; animated?: boolean }) => void }>,
  ) {
    const innerRef = ReactModule.useRef(null);
    ReactModule.useImperativeHandle(forwardedRef, () => ({
      scrollToOffset: (params: { offset: number; animated?: boolean }) => {
        mockFlashListScrollToOffset(params);
        innerRef.current?.scrollToOffset(params);
      },
    }));
    return ReactModule.createElement(RealFlashList, { ...props, ref: innerRef });
  });
  return { ...ActualFlashListModule, FlashList: SpyingFlashList };
});

const mockPeekAwaitedPrompt = jest.fn();
// Only what this screen still calls. The task-mutation actions (archive,
// delete, move, edit) left with the long-press sheets: the feed navigates to
// the actions-hub ROUTE now and performs none of them itself.
jest.mock('@/connection/actions', () => ({
  refreshSnapshots: jest.fn().mockResolvedValue(undefined),
  peekAwaitedPrompt: (sessionId: string, promptId: string) => mockPeekAwaitedPrompt(sessionId, promptId),
  peekLastAssistantMessage: jest.fn().mockResolvedValue(null),
  peekLastTerminalLine: jest.fn().mockResolvedValue(null),
  answerPermissionPrompt: jest.fn().mockResolvedValue(undefined),
}));

// Captures what the screen subscribes, so a test can fire OS memory pressure
// without an AppState round trip. Named `mock*` because a jest.mock factory is
// hoisted above the imports and may not close over anything else.
const mockMemoryPressureListeners = new Set<() => void>();
jest.mock('@/observability/memoryPressure', () => ({
  subscribeToMemoryPressure: (listener: () => void) => {
    mockMemoryPressureListeners.add(listener);
    return () => mockMemoryPressureListeners.delete(listener);
  },
}));

function seedStores(): void {
  useSettingsStore.setState({ collapsedTriageSections: [] });
  useChannelStore.setState({ pairedState: 'paired', transportState: 'connected', established: true });
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    hasHydratedSnapshot: true,
    boardsByProjectId: {
      'project-1': {
        columns: [],
        tasksById: {
          'task-1': {
            id: 'task-1',
            display_id: 1,
            title: 'Fix the login bug',
            description: '',
            swimlane_id: 'lane-1',
            position: 0,
            agent: 'claude',
            session_id: 'sess-1',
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
          },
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
  useActivityStore.getState().reset();
  useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
  useActivityStore.getState().applyActivityEvent({
    kind: 'activity',
    sessionId: 'sess-1',
    taskId: 'task-1',
    payload: { type: 'permission', promptId: 'sess-1:tool-1', pending: true },
  });
}

async function renderHome(): Promise<void> {
  await render(
    <ThemeProvider>
      <TriageHomeScreen />
    </ThemeProvider>,
  );
}

/**
 * Two paired projects, each with its own board - unlike BoardScreen (one
 * screen-level projectId), the Triage feed spans every paired project at
 * once, so every long-press target carries its OWN projectId. Sess-2/task-2
 * lives in project-2, never project-1, so any test that long-presses it and
 * then asserts the action call's `projectId` catches a crossed-project bug
 * (e.g. a screen-level default sneaking back in).
 */
/**
 * A second section on screen, for tests that need Active to STAY collapsed:
 * the only section on screen is always open, whatever its stored collapse.
 * Paused, because a paused card shows the task's description, so it neither
 * peeks a snippet nor is pre-warmed, and adds no call to count.
 */
function registerPausedCompanion(): void {
  useActivityStore.getState().registerSession('paused-companion', 'task-paused-companion', 'project-1');
  useActivityStore
    .getState()
    .applySnapshot('paused-companion', 'task-paused-companion', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'suspended' }));
}

/** Gives project-1 a five-level priority scale and task-1 the top level (index 4). */
function seedTaskOnePriority(): void {
  useBoardStore.setState((state) => {
    const board = state.boardsByProjectId['project-1'];
    return {
      boardsByProjectId: {
        ...state.boardsByProjectId,
        'project-1': {
          ...board,
          priorities: [
            { label: 'None', color: '#6b7280' },
            { label: 'Low', color: '#3b82f6' },
            { label: 'Medium', color: '#eab308' },
            { label: 'High', color: '#f97316' },
            { label: 'Urgent', color: '#ef4444' },
          ],
          tasksById: { ...board.tasksById, 'task-1': { ...board.tasksById['task-1'], priority: 4 } },
        },
      },
    };
  });
}

function seedTwoProjectBoards(): void {
  useSettingsStore.setState({ collapsedTriageSections: [] });
  useChannelStore.setState({ pairedState: 'paired', transportState: 'connected', established: true });
  useBoardStore.setState({
    projects: [
      { id: 'project-1', name: 'Alpha' },
      { id: 'project-2', name: 'Beta' },
    ],
    hasHydratedSnapshot: true,
    boardsByProjectId: {
      'project-1': {
        columns: [
          boardColumnFixture({ id: 'p1-todo', name: 'To Do', role: 'todo', position: 0 }),
          boardColumnFixture({ id: 'p1-done', name: 'Done', role: 'done', position: 1 }),
        ],
        tasksById: {
          'task-1': boardTaskFixture({ id: 'task-1', title: 'Fix the login bug', swimlane_id: 'p1-todo', session_id: 'sess-1' }),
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
        columns: [
          boardColumnFixture({ id: 'p2-todo', name: 'Backlog', role: 'todo', position: 0 }),
          // Two tasks already parked here so the "append to bottom" position
          // this suite pins is non-zero - a target column count of 0 cannot
          // distinguish a correct `.length` computation from a regressed
          // hardcoded 0.
          boardColumnFixture({ id: 'p2-doing', name: 'In Progress', role: null, position: 1 }),
          boardColumnFixture({ id: 'p2-done', name: 'Shipped', role: 'done', position: 2 }),
        ],
        tasksById: {
          'task-2': boardTaskFixture({ id: 'task-2', title: 'Ship the beta banner', swimlane_id: 'p2-todo', session_id: 'sess-2' }),
          'task-2b': boardTaskFixture({ id: 'task-2b', title: 'Existing card A', swimlane_id: 'p2-doing', position: 0, session_id: null }),
          'task-2c': boardTaskFixture({ id: 'task-2c', title: 'Existing card B', swimlane_id: 'p2-doing', position: 1, session_id: null }),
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
  useActivityStore.getState().reset();
  useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
  useActivityStore.getState().registerSession('sess-2', 'task-2', 'project-2');
}

describe('TriageHomeScreen', () => {
  beforeEach(() => {
    mockPush.mockClear();
    resetTaskOpenIntentForTests();
    mockPeekAwaitedPrompt.mockReset();
    mockPeekAwaitedPrompt.mockResolvedValue(null);
    // Reset here, not just at the end of the tests that override it: a test
    // that throws before its own cleanup line would otherwise leak a stale
    // resolved value into whichever test runs next.
    jest.mocked(peekLastAssistantMessage).mockReset();
    jest.mocked(peekLastAssistantMessage).mockResolvedValue(null);
    jest.mocked(peekLastTerminalLine).mockReset();
    jest.mocked(peekLastTerminalLine).mockResolvedValue(null);
    mockFlashListScrollToOffset.mockClear();
    // Before the render rather than at the end of a body, for the same reason
    // as the mocks above, and because a reset there lands while the screen is
    // still mounted, outside act().
    useSettingsStore.setState({ hiddenTriageSections: [] });
    seedStores();
  });

  /**
   * Every row fires a snippet peek on mount, and its `.then` lands a setState
   * AFTER the synchronous test body has finished - outside act(), which React
   * reports as a console.error per row per test. The assertions are unaffected
   * (the peek is mocked to null and nothing waits on it), but the noise runs to
   * ~190KB a run and buries the output of a test that genuinely fails.
   *
   * Flushing the microtask queue inside act() here lets the LATER updates land
   * where React expects them, but not all of them. Measured over four tests:
   * 11 warnings without this flush, 4 with it. The one left per test is the
   * first peek to settle, which needs only a few microtask turns and lands in
   * the gap between the test body returning and this hook starting, so no
   * afterEach can reach it. Since RNTL 14 renderHome is async and its awaited
   * render() already flushes those microtasks, which resolves every snippet
   * before the first assertion; the tests that observe the PRE-resolution state
   * (the prompt-pending rows and the description fallback) hold their prompt
   * peek unresolved instead. Left as is: it still covers updates that land
   * after the test body.
   */
  afterEach(async () => {
    await act(async () => {
      await Promise.resolve();
    });
  });

  it('files prompt-pending rows under Idle (the user\'s move) and hides empty sections', async () => {
    await renderHome();
    // The lone session is prompt-pending: desktop semantics count it in the
    // idle bucket, so its row sits under one Idle header - styled exactly
    // like every other idle row - and the empty Active section renders
    // nothing.
    expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
    expect(screen.getAllByText('Idle')).toHaveLength(1);
    expect(screen.queryByText('Active')).toBeNull();
    expect(screen.queryByText('Needs you')).toBeNull();
  });

  it('prompt-pending rows carry no inline controls or status filler and route to chat on tap', async () => {
    // The prompt peek RESOLVES here (to null: nothing specific to summarize).
    // That used to render the generic "Waiting for your approval" as the
    // card's body, a filler line restating the Idle section and its icon. It
    // now falls through to the agent's last message.
    jest.mocked(peekLastAssistantMessage).mockResolvedValue('Running the auth tests before I touch the redirect.');
    await renderHome();
    await act(async () => {});
    expect(screen.getByText('Fix the login bug')).toBeTruthy();
    // No filler status lines and no inline answering: the section + icon
    // say the state, the snippet teases the decision, and answering lives
    // in the session's own prompt card.
    expect(screen.queryByText('Waiting for your approval')).toBeNull();
    expect(screen.getByText('Running the auth tests before I touch the redirect.')).toBeTruthy();
    expect(screen.queryByTestId('permission-approve')).toBeNull();
    expect(screen.queryByText('Review and approve')).toBeNull();

    await fireEvent.press(screen.getByTestId('activity-row-sess-1'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/task/[taskId]',
      params: { taskId: 'task-1', sessionId: 'sess-1', projectId: 'project-1', mode: 'chat' },
    });
  });

  /**
   * A running session that needs the user wears the mark that says why
   * (protocol 0.26.0, as the desktop card does): the bubble for a question or
   * a wait of no reported kind, the quartered shield for an approval, and the
   * envelope once the turn is done. All three are the same amber at the same
   * size, so the SHAPE is the assertion: the path data under the row's status
   * icon (react-native-svg is unmocked here and its path host carries `d`).
   * The settled turn is the control that the feed still draws the envelope.
   * The snapshot is `running` so the icon draws at all, and carries no awaited
   * prompt so the row peeks no prompt card.
   */
  it.each<{ label: string; state: 'permission' | 'idle'; reason: ActivityReasonWire | null; mark: ActivityMarkName }>([
    { label: 'an approval wait', state: 'permission', reason: { kind: 'permission', waitKind: 'approval' }, mark: 'agent-approval' },
    { label: 'a question wait', state: 'permission', reason: { kind: 'permission', waitKind: 'question' }, mark: 'agent-question' },
    { label: 'a wait of no reported kind', state: 'permission', reason: { kind: 'permission' }, mark: 'agent-question' },
    { label: 'a settled turn', state: 'idle', reason: { kind: 'idle' }, mark: 'agent-idle' },
  ])('draws the $mark mark on a running row for $label', async ({ state, reason, mark }) => {
    useActivityStore
      .getState()
      .applySnapshot(
        'sess-1',
        'task-1',
        'project-1',
        streamSnapshotFixture({ activity: { state, reason }, awaitedPromptId: null, sessionStatus: 'running' }),
      );

    await renderHome();
    await act(async () => {});

    const statusIcon = screen.getByTestId('activity-row-sess-1-status');
    expect(statusIcon.props.color).toBe(darkTerminalTheme.colors.statusNeedsYou);
    const drawnPaths = statusIcon.queryAll((node) => typeof node.props.d === 'string').map((node) => String(node.props.d));
    expect(drawnPaths).toEqual(activityMarks[mark].shapes.flatMap((shape) => (shape.kind === 'path' ? [shape.d] : [])));
  });

  /**
   * An Agents card tap is an OPEN of the task (protocol 0.28.0's resume on
   * open), noted where the navigation is performed.
   *
   * Mutation: dropping `noteTaskOpened(entry.taskId)` from ActivityRow's openTask.
   */
  it('records an open for the task when an Agents row is tapped', async () => {
    await renderHome();
    expect(claimTaskOpen('task-1')).toBe(false);

    await fireEvent.press(screen.getByTestId('activity-row-sess-1'));

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(claimTaskOpen('task-1')).toBe(true);
  });

  it('renders board-card parity (project in the band, ticket number in the title row) and the context-usage bar', async () => {
    await renderHome();
    // The project names the band across the top of the card, not the title row.
    expect(screen.getByTestId('activity-row-sess-1-column-project')).toHaveTextContent('Alpha');
    expect(screen.queryByTestId('activity-row-sess-1-project')).toBeNull();
    // The ticket number shows as the desktop card and the Board tab show it,
    // because this task's board has Ticket Numbers on.
    expect(screen.getByTestId('activity-row-sess-1-display-id')).toHaveTextContent('#1');
    // No usage yet: the bar stays hidden rather than showing an untrusted 0%.
    expect(screen.queryByTestId('activity-row-sess-1-usage')).toBeNull();

    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: {
          type: 'usage',
          usage: {
            contextWindow: { usedPercentage: 47, usedTokens: 94000, cacheTokens: 0, totalInputTokens: 94000, totalOutputTokens: 4000, contextWindowSize: 200000 },
            cost: { totalCostUsd: 2.5, totalDurationMs: 120000 },
            model: { id: 'claude-sonnet-5', displayName: 'Sonnet 5' },
          },
        },
      });
    });
    expect(screen.getByTestId('activity-row-sess-1-usage')).toBeTruthy();
    expect(screen.getByText('Sonnet 5')).toBeTruthy();
    expect(screen.getByText('47%')).toBeTruthy();
  });

  /**
   * Mutation seen failing: dropping `priorityLevel=` from ActivityRow's TaskCard
   * in TriageHomeScreen.tsx leaves no `-priority` meter on the session card.
   */
  it('draws the task priority meter on an Agents session card (protocol 0.28.0, kangentic #1160)', async () => {
    seedTaskOnePriority();
    await renderHome();

    const meter = screen.getByTestId('activity-row-sess-1-priority');
    expect(meter.props.accessibilityLabel).toBe('Priority: Urgent');
  });

  /**
   * The desktop's card Priority and Labels switches (protocol 0.29.0) reach an
   * Agents session card from the task's own board. Mutation seen failing:
   * dropping `showPriority=` / `showLabels=` from ActivityRow's TaskCard left
   * the meter and the labels on the card.
   */
  it('hides the meter and the labels on an Agents session card when the task\'s board turns them off', async () => {
    seedTaskOnePriority();
    useBoardStore.setState((state) => {
      const board = state.boardsByProjectId['project-1'];
      return {
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': {
            ...board,
            showTaskPriority: false,
            showTaskLabels: false,
            tasksById: { ...board.tasksById, 'task-1': { ...board.tasksById['task-1'], labels: ['backend'] } },
          },
        },
      };
    });
    await renderHome();

    expect(screen.getByTestId('activity-row-sess-1-title')).toBeTruthy();
    expect(screen.queryByTestId('activity-row-sess-1-priority')).toBeNull();
    expect(screen.queryByTestId('activity-row-sess-1-labels')).toBeNull();
    expect(screen.queryByText('backend')).toBeNull();
  });

  /**
   * An Agents card links what the desktop's board card links: the artifacts,
   * then the pull request (task #184, which reversed #180 item 13's "pull
   * request only"). The artifacts pill wears its tool's logo. Mutation seen
   * failing: `useCardLinks` leaving the artifacts out, as #180's
   * `artifacts: false` did for the feed ("Unable to find an element with
   * testID: activity-row-sess-1-artifacts", and the same for the task row).
   */
  describe('the link row', () => {
    const LINKED_TASK_FIELDS: Partial<BoardTaskWire> = {
      pr_number: 42,
      pr_url: 'https://github.com/example/repo/pull/42',
      pr_state: 'open',
      artifacts: [{ url: 'https://www.figma.com/design/AbC123xyz/Sign-in', name: 'Sign-in flow' }],
    };

    function linkTaskOne(fields: Partial<BoardTaskWire>): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        const task = { ...board.tasksById['task-1'], ...fields };
        return { boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...board, tasksById: { ...board.tasksById, 'task-1': task } } } };
      });
    }

    it('links a session card\'s artifacts and its pull request, the artifact in its tool\'s logo', async () => {
      linkTaskOne(LINKED_TASK_FIELDS);
      await renderHome();

      expect(screen.getByTestId('activity-row-sess-1-artifacts')).toHaveTextContent('Sign-in flow');
      expect(screen.getByTestId('activity-row-sess-1-artifacts-logo-mark')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1-pr')).toHaveTextContent('#42Open');
    });

    it('links a sessionless card\'s artifacts and its pull request too', async () => {
      useActivityStore.getState().reset();
      linkTaskOne({ ...LINKED_TASK_FIELDS, session_id: null, resumable: true });
      await renderHome();

      expect(screen.getByTestId('task-row-task-1-artifacts')).toHaveTextContent('Sign-in flow');
      expect(screen.getByTestId('task-row-task-1-pr')).toHaveTextContent('#42Open');
    });

    /**
     * Task #185: the issue pill leads the row on an Agents card as on the
     * Board, in its tracker's logo, and the pull request takes a second row.
     * Mutation seen failing: `useCardLinks` building no issues ("Unable to
     * find an element with testID: activity-row-sess-1-issues").
     */
    const ISSUE_LINKS: BoardTaskWire['issue_links'] = [
      { url: 'https://github.com/example/repo/issues/212', tracker: 'github', display_id: '#212', title: 'Sign-in drops the return path' },
      { url: 'https://linear.app/example/issue/ENG-48/x', tracker: 'linear', display_id: 'ENG-48', title: null },
    ];

    it('leads a session card\'s links with its issues, the pull request on a row of its own', async () => {
      linkTaskOne({ ...LINKED_TASK_FIELDS, issue_links: ISSUE_LINKS });
      await renderHome();

      expect(screen.getByTestId('activity-row-sess-1-issues')).toHaveTextContent('Sign-in drops the return path');
      expect(screen.getByTestId('activity-row-sess-1-issues-logo-mark')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1-links-pr-row')).toBeTruthy();
    });

    it('links a sessionless card\'s issues too', async () => {
      useActivityStore.getState().reset();
      linkTaskOne({ ...LINKED_TASK_FIELDS, issue_links: ISSUE_LINKS, session_id: null, resumable: true });
      await renderHome();

      expect(screen.getByTestId('task-row-task-1-issues')).toHaveTextContent('Sign-in drops the return path');
    });

    /** Mutation seen failing: the Issues switch left out of `useCardLinks`' gate. */
    it('hides the issue pill when the task\'s board turns the Issues switch off', async () => {
      linkTaskOne({ ...LINKED_TASK_FIELDS, issue_links: ISSUE_LINKS });
      useBoardStore.setState((state) => ({
        boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...state.boardsByProjectId['project-1'], showTaskIssues: false } },
      }));
      await renderHome();

      expect(screen.queryByTestId('activity-row-sess-1-issues')).toBeNull();
      expect(screen.queryByTestId('activity-row-sess-1-links-pr-row')).toBeNull();
      expect(screen.getByTestId('activity-row-sess-1-artifacts')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1-pr')).toBeTruthy();
    });
  });

  it('falls back to a minimal card when a session outlives its board task entry', async () => {
    useBoardStore.setState((state) => ({
      boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...state.boardsByProjectId['project-1'], tasksById: {} } },
    }));
    await renderHome();
    expect(screen.getByText('Untitled task')).toBeTruthy();
    // Its board has Ticket Numbers on, but the stand-in's display_id is a placeholder 0.
    expect(screen.queryByTestId('activity-row-sess-1-display-id')).toBeNull();
  });

  /** The feed spans every project, so each row follows its OWN board's setting, as the Board tab does. */
  it('hides the ticket number on a row whose board has Ticket Numbers off', async () => {
    useBoardStore.setState((state) => {
      const board = state.boardsByProjectId['project-1'];
      if (board === undefined) throw new Error('seedStores did not seed project-1');
      return { boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...board, showTicketNumbers: false } } };
    });
    await renderHome();
    expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
    expect(screen.queryByTestId('activity-row-sess-1-display-id')).toBeNull();
  });

  describe('the column strip', () => {
    function moveTask2To(swimlaneId: string): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-2'];
        const task = board?.tasksById['task-2'];
        if (board === undefined || task === undefined) throw new Error('seedTwoProjectBoards did not seed task-2');
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-2': { ...board, tasksById: { ...board.tasksById, 'task-2': { ...task, swimlane_id: swimlaneId } } },
          },
        };
      });
    }

    /** The band never draws the column name; a screen reader hears it from the band's label. */
    function stripLabel(sessionId: string): unknown {
      return screen.getByTestId(`activity-row-${sessionId}-column`).props.accessibilityLabel;
    }

    /** The desktop's approved track (2026-10-07) draws the whole journey: To Do first, Done last, in every state. */
    it('names the project and marks a To Do column at the start of the whole journey', async () => {
      seedTwoProjectBoards();
      await renderHome();
      await act(async () => {});
      expect(screen.getByTestId('activity-row-sess-2-column-project')).toHaveTextContent('Beta');
      expect(stripLabel('sess-2')).toBe('Beta, Backlog, step 1 of 3');
      expect(screen.getByTestId('activity-row-sess-2-column-marker')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-2-column-track').children).toHaveLength(3);
      expect(screen.getByTestId('activity-row-sess-2-column-step-p2-doing-ahead')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-2-column-step-p2-done-ahead')).toBeTruthy();
    });

    it('marks a working column between the two ends', async () => {
      seedTwoProjectBoards();
      moveTask2To('p2-doing');
      await renderHome();
      await act(async () => {});
      expect(stripLabel('sess-2')).toBe('Beta, In Progress, step 2 of 3');
      expect(screen.getByTestId('activity-row-sess-2-column-step-p2-todo-done')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-2-column-marker')).toBeTruthy();
    });

    /**
     * A column move is a session swap, and the swap is exactly when the new
     * column should show - the strip keys on where the task IS, never on the
     * swap's transitional state.
     */
    it('relabels in place when the task moves column', async () => {
      seedTwoProjectBoards();
      await renderHome();
      await act(async () => {});
      expect(stripLabel('sess-2')).toBe('Beta, Backlog, step 1 of 3');
      await act(async () => moveTask2To('p2-doing'));
      expect(stripLabel('sess-2')).toBe('Beta, In Progress, step 2 of 3');
    });

    /**
     * A workflow task's band is two strips (task #184, decision C3): the
     * project, then the workflow with its track, which is the task's own
     * route, so a column the route skips is not drawn.
     *
     * Mutations seen failing: `workflow: null` in ActivityRow's strip (the
     * workflow name was not found), `buildJourneyTrack` without the route
     * (four steps drawn, not three), and `splitWorkflow: false` in
     * ActivityRow's strip (one strip again: Received "Beta, Workflow Ship the
     * checkout, In Progress, step 2 of 3").
     */
    it('puts the workflow and only its route on a strip under the project', async () => {
      seedTwoProjectBoards();
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-2'];
        const task = board?.tasksById['task-2'];
        if (board === undefined || task === undefined) throw new Error('seedTwoProjectBoards did not seed task-2');
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-2': {
              ...board,
              columns: [
                boardColumnFixture({ id: 'p2-todo', name: 'Backlog', role: 'todo', position: 0 }),
                boardColumnFixture({ id: 'p2-doing', name: 'In Progress', role: null, position: 1 }),
                boardColumnFixture({ id: 'p2-review', name: 'Review', role: null, position: 2 }),
                boardColumnFixture({ id: 'p2-done', name: 'Shipped', role: 'done', position: 3 }),
              ],
              tasksById: {
                ...board.tasksById,
                'task-2': {
                  ...task,
                  swimlane_id: 'p2-doing',
                  workflow: workflowWireFixture({ project_id: 'project-2', route: ['p2-doing'] }),
                },
              },
            },
          },
        };
      });
      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-2-column-workflow-name')).toHaveTextContent('Ship the checkout');
      expect(screen.getByTestId('activity-row-sess-2-column-project')).toHaveTextContent('Beta');
      expect(stripLabel('sess-2')).toBe('Beta');
      expect(screen.getByTestId('activity-row-sess-2-column-workflow-strip').props.accessibilityLabel).toBe(
        'Workflow Ship the checkout, In Progress, step 2 of 3',
      );
      expect(screen.getByTestId('activity-row-sess-2-column-track').children).toHaveLength(3);
      expect(screen.queryByTestId('activity-row-sess-2-column-step-p2-review-ahead')).toBeNull();
    });

    it('keeps the band and the project on the fallback card, with no marker rather than a guessed column', async () => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...state.boardsByProjectId['project-1'], tasksById: {} } },
      }));
      await renderHome();
      await act(async () => {});
      expect(screen.getByText('Untitled task')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1-column-project')).toHaveTextContent('Alpha');
      expect(screen.queryByTestId('activity-row-sess-1-column-marker')).toBeNull();
    });
  });

  /**
   * A held task (column automations paused, protocol 0.22.0) wears the
   * Board's "Automations paused" strip on the feed too, stacked above the
   * card's band, as the desktop's Agent Monitor card stacks it (kangentic
   * #877). Only `true` draws it: null is a desktop older than the field.
   *
   * Seen failing against rows that did not pass the switch to the card: each
   * `true` case read "Expected: true, Received: false" (the band drew, the
   * strip did not), on both the session row and the sessionless one.
   */
  describe('the automations strip', () => {
    function setTaskOne(fields: Partial<BoardTaskWire>): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        if (board === undefined) throw new Error('seedStores did not seed project-1');
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-1': { ...board, tasksById: { 'task-1': { ...board.tasksById['task-1'], ...fields } } },
          },
        };
      });
    }

    it.each([
      { automationsDisabled: true, drawn: true },
      { automationsDisabled: false, drawn: false },
      { automationsDisabled: null, drawn: false },
    ])("stacks the strip above a session card's band when the switch reads $automationsDisabled: $drawn", async ({ automationsDisabled, drawn }) => {
      setTaskOne({ automations_disabled: automationsDisabled });
      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-1-column-project')).toHaveTextContent('Alpha');
      expect(screen.queryByTestId('activity-row-sess-1-automations-disabled') !== null).toBe(drawn);
    });

    /**
     * A session whose task is not on the board yet gets a stand-in task that
     * cannot tell whether column automations are held, so its card draws no
     * strip: only a located task's switch is ever read.
     *
     * Seen failing with the row's prop mutated to
     * `locatedTask === null || locatedTask.automations_disabled === true`:
     * "expect(received).toBeNull()" on the strip, which drew. Only this case
     * failed; the it.each cases above and below still passed, since each
     * seeds a located task.
     */
    it('draws no strip on the fallback card, whose stand-in task cannot tell', async () => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...state.boardsByProjectId['project-1'], tasksById: {} } },
      }));
      await renderHome();
      await act(async () => {});

      // The card rendered (its band is drawn) and it is the stand-in's.
      expect(screen.getByText('Untitled task')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1-column-project')).toHaveTextContent('Alpha');
      expect(screen.queryByTestId('activity-row-sess-1-automations-disabled')).toBeNull();
    });

    it.each([
      { automationsDisabled: true, drawn: true },
      { automationsDisabled: false, drawn: false },
    ])("stacks it on a paused card with no session when the switch reads $automationsDisabled: $drawn", async ({ automationsDisabled, drawn }) => {
      useActivityStore.getState().reset();
      setTaskOne({ session_id: null, resumable: true, automations_disabled: automationsDisabled });
      await renderHome();

      expect(screen.getByTestId('task-row-task-1-column-project')).toHaveTextContent('Alpha');
      expect(screen.queryByTestId('task-row-task-1-automations-disabled') !== null).toBe(drawn);
    });
  });

  /**
   * The desktop Agent Monitor's groups, with Queued as its own section: Idle
   * (waiting on you), Active, Queued, then Paused for suspended sessions only.
   * The queued and paused entries are seeded idle-and-live, so nothing about
   * their activity STATE keeps them out of Idle: only `sessionStatus` does.
   */
  it('files queued and paused sessions in their own sections, after Idle and Active', async () => {
    useActivityStore.getState().registerSession('sess-working', 'task-working', 'project-1');
    useActivityStore.getState().applySnapshot('sess-working', 'task-working', 'project-1', streamSnapshotFixture({ activity: { state: 'thinking', reason: { kind: 'turn-active' } } }));
    useActivityStore.getState().registerSession('sess-queued', 'task-queued', 'project-1');
    useActivityStore.getState().applySnapshot('sess-queued', 'task-queued', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'queued' }));
    useActivityStore.getState().registerSession('sess-paused', 'task-paused', 'project-1');
    useActivityStore.getState().applySnapshot('sess-paused', 'task-paused', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'suspended' }));

    await renderHome();
    await act(async () => {});

    const renderOrder = screen.container.queryAll(() => true);
    const position = (testID: string): number => renderOrder.indexOf(screen.getByTestId(testID));
    expect(position('section-header-idle')).toBeLessThan(position('section-header-active'));
    expect(position('section-header-active')).toBeLessThan(position('section-header-queued'));
    expect(position('section-header-queued')).toBeLessThan(position('activity-row-sess-queued'));
    expect(position('activity-row-sess-queued')).toBeLessThan(position('section-header-paused'));
    expect(position('section-header-paused')).toBeLessThan(position('activity-row-sess-paused'));
    // Idle counts only the card waiting on you, not the idle-state queued and paused ones.
    expect(within(screen.getByTestId('section-header-idle')).getByText('1')).toBeTruthy();
    expect(screen.queryByText('Thinking')).toBeNull();
  });

  /**
   * The section filter: a hidden section draws neither its header nor its
   * rows (unlike a collapsed one, which keeps its header), and the header's
   * filter button carries a dot while anything is hidden.
   */
  it('drops a section the filter hides, header and rows, and marks the filter button', async () => {
    useActivityStore.getState().registerSession('sess-paused', 'task-paused', 'project-1');
    useActivityStore.getState().applySnapshot('sess-paused', 'task-paused', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'suspended' }));
    useSettingsStore.setState({ hiddenTriageSections: ['Paused'] });

    await renderHome();
    await act(async () => {});

    expect(screen.getByTestId('section-header-idle')).toBeTruthy();
    expect(screen.queryByTestId('section-header-paused')).toBeNull();
    expect(screen.queryByTestId('activity-row-sess-paused')).toBeNull();
    expect(screen.getByTestId('header-section-filter-dot')).toBeTruthy();
    expect(screen.getByTestId('header-section-filter-button').props.accessibilityLabel).toBe('Show sections, 1 hidden');
  });

  /**
   * Sessions exist but the filter hides them all: that must not read as
   * "All quiet", which would be false.
   */
  it('says the filter is hiding everything, with Show all, rather than "All quiet"', async () => {
    useSettingsStore.setState({ hiddenTriageSections: ['Idle'] });

    await renderHome();
    await act(async () => {});

    expect(screen.getByTestId('filtered-empty-state')).toBeTruthy();
    expect(screen.queryByTestId('all-quiet-empty-state')).toBeNull();
    expect(screen.getByTestId('filtered-empty-show-all')).toBeTruthy();
    expect(screen.getByText('Nothing in the shown sections')).toBeTruthy();
    expect(screen.getByText('1 section is hidden.')).toBeTruthy();
  });

  /** With every section hidden the count would only repeat the title, so it is left off. */
  it('names every section hidden without repeating it as a count', async () => {
    useSettingsStore.setState({ hiddenTriageSections: ['Idle', 'Active', 'Queued', 'Paused'] });

    await renderHome();
    await act(async () => {});

    expect(screen.getByText('All sections hidden')).toBeTruthy();
    expect(screen.queryByText(/sections? (are|is) hidden\./)).toBeNull();
  });

  describe('the section filter', () => {
    // Reset in a hook rather than at the end of each body, so a red run cannot
    // leak a hidden section into whichever test runs next.
    // Inside act: the screen is still mounted when this runs, and the reset
    // re-renders it. Un-hiding a section mounts its rows, and a mounting row
    // fires its snippet peek at once, so the act is awaited: that peek's
    // setState then lands inside it rather than after a synchronous act has
    // already returned.
    afterEach(async () => {
      await act(async () => {
        useSettingsStore.setState({ hiddenTriageSections: [] });
      });
    });

    /**
     * The caption counts hidden sections only while some are still shown. The
     * seeded session is the lone Idle card, so hiding Idle and Active leaves
     * nothing to draw while Queued and Paused stay shown.
     */
    it('counts the hidden sections in the plural when several are hidden and sessions exist', async () => {
      useSettingsStore.setState({ hiddenTriageSections: ['Idle', 'Active'] });

      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('filtered-empty-state')).toBeTruthy();
      expect(screen.getByText('Nothing in the shown sections')).toBeTruthy();
      expect(screen.getByText('2 sections are hidden.')).toBeTruthy();
    });

    it('brings the rows back, and clears the filter, when Show all is pressed', async () => {
      useSettingsStore.setState({ hiddenTriageSections: ['Idle'] });

      await renderHome();
      await act(async () => {});
      expect(screen.getByTestId('filtered-empty-state')).toBeTruthy();
      expect(screen.queryByTestId('activity-row-sess-1')).toBeNull();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('filtered-empty-show-all'));
      });

      expect(useSettingsStore.getState().hiddenTriageSections).toEqual([]);
      expect(screen.queryByTestId('filtered-empty-state')).toBeNull();
      expect(screen.getByTestId('section-header-idle')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
    });

    /**
     * "The filter is hiding everything" is only true when there is something
     * to hide. With no sessions at all, a hidden list changes nothing on
     * screen, and the honest answer is still All quiet.
     */
    it('still says "All quiet", not the filtered state, when there are no sessions at all', async () => {
      useActivityStore.getState().reset();
      useSettingsStore.setState({ hiddenTriageSections: ['Idle'] });

      await renderHome();
      await act(async () => {});

      expect(screen.queryByTestId('filtered-empty-state')).toBeNull();
      expect(screen.getByTestId('all-quiet-empty-state')).toBeTruthy();
    });

    describe('the header button', () => {
      it('carries no dot and the plain label while nothing is hidden', async () => {
        await renderHome();
        await act(async () => {});

        expect(screen.getByTestId('header-section-filter-button').props.accessibilityLabel).toBe('Show sections');
        expect(screen.queryByTestId('header-section-filter-dot')).toBeNull();
      });

      it('opens the Show sections sheet', async () => {
        await renderHome();
        await act(async () => {});
        expect(mockPush).not.toHaveBeenCalled();

        await fireEvent.press(screen.getByTestId('header-section-filter-button'));

        expect(mockPush).toHaveBeenCalledTimes(1);
        expect(mockPush).toHaveBeenCalledWith('/section-filter');
      });
    });
  });

  it('reacts to store changes (a session moving sections re-renders)', async () => {
    await renderHome();
    expect(screen.getAllByText('Idle')).toHaveLength(1);

    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'activity', state: 'thinking', reason: { kind: 'tool', pendingCount: 1, currentTool: 'Bash' } },
      });
    });
    expect(screen.getAllByText('Active')).toHaveLength(1);
    expect(screen.queryByText('Idle')).toBeNull();
  });

  it('tapping the section header collapses its rows (but keeps the header and its count visible), and tapping again re-expands', async () => {
    // A second section, so Idle is not the only one on screen (a lone section
    // is always open; see the block below).
    useActivityStore.getState().registerSession('sess-working', 'task-working', 'project-1');
    useActivityStore.getState().applySnapshot('sess-working', 'task-working', 'project-1', streamSnapshotFixture({ activity: { state: 'thinking', reason: { kind: 'turn-active' } } }));
    await renderHome();
    await act(async () => {});
    // needs-you and idle share the "Idle" title; our permission-pending
    // session lands in needs-you, so that is the section kind whose header
    // actually gets emitted.
    expect(screen.getByTestId('section-header-idle').props.accessibilityState).toEqual({ expanded: true });
    expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
    expect(within(screen.getByTestId('section-header-idle')).getByText('1')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('section-header-idle'));

    expect(screen.getByTestId('section-header-idle').props.accessibilityState).toEqual({ expanded: false });
    expect(screen.queryByTestId('activity-row-sess-1')).toBeNull();
    // The count stays visible while collapsed - collapsing hides the rows, not the fact that there are some.
    expect(within(screen.getByTestId('section-header-idle')).getByText('1')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('section-header-idle'));

    expect(screen.getByTestId('section-header-idle').props.accessibilityState).toEqual({ expanded: true });
    expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
  });

  /**
   * Reported on device: with Idle collapsed, tapping Active collapsed Active
   * and RE-EXPANDED Idle above it (the collapse used to be one-at-a-time),
   * which pushed Active down the screen and read as a tap that did nothing.
   * Each section now keeps its own state.
   */
  it('collapses a second section without re-expanding the first', async () => {
    useActivityStore.getState().registerSession('sess-working', 'task-working', 'project-1');
    useActivityStore.getState().applySnapshot('sess-working', 'task-working', 'project-1', streamSnapshotFixture({ activity: { state: 'thinking', reason: { kind: 'turn-active' } } }));
    await renderHome();
    await act(async () => {});

    await fireEvent.press(screen.getByTestId('section-header-idle'));
    await fireEvent.press(screen.getByTestId('section-header-active'));

    expect(screen.getByTestId('section-header-idle').props.accessibilityState).toEqual({ expanded: false });
    expect(screen.getByTestId('section-header-active').props.accessibilityState).toEqual({ expanded: false });
    expect(screen.queryByTestId('activity-row-sess-1')).toBeNull();
    expect(screen.queryByTestId('activity-row-sess-working')).toBeNull();

    // Re-expanding one leaves the other collapsed.
    await fireEvent.press(screen.getByTestId('section-header-idle'));
    expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
    expect(screen.queryByTestId('activity-row-sess-working')).toBeNull();
  });

  /**
   * Reported on the Pixel (task #107): the filter showed Idle and Active, the
   * user had collapsed Active, and once no agent was idle the whole feed was
   * one collapsed "Active 4" header over an empty page. The only section on
   * screen is now always open, with no chevron to collapse it, and the stored
   * preference survives, so it applies again once a second section has rows.
   *
   * Mutation seen failing: dropping `!alwaysOpen &&` from the collapse skip in
   * TriageHomeScreen (the lone section's rows stay hidden).
   */
  describe('the only section on screen', () => {
    function seedOnlyWorkingSessions(): void {
      useActivityStore.getState().reset();
      for (const sessionId of ['sess-working-1', 'sess-working-2']) {
        useActivityStore.getState().registerSession(sessionId, `task-${sessionId}`, 'project-1');
        useActivityStore.getState().applySnapshot(sessionId, `task-${sessionId}`, 'project-1', streamSnapshotFixture({ activity: { state: 'thinking', reason: { kind: 'turn-active' } } }));
      }
    }

    afterEach(async () => {
      await act(async () => {
        useSettingsStore.setState({ hiddenTriageSections: [], collapsedTriageSections: [] });
      });
    });

    it('draws open even when stored collapsed, with a header that cannot collapse it', async () => {
      seedOnlyWorkingSessions();
      useSettingsStore.setState({ collapsedTriageSections: ['Active'], hiddenTriageSections: ['Paused'] });

      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-working-1')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-working-2')).toBeTruthy();
      const header = screen.getByTestId('section-header-active');
      expect(header.props.accessibilityRole).toBe('header');
      expect(header.props.onPress).toBeUndefined();
      expect(within(header).getByText('2')).toBeTruthy();
      // A display rule only: the stored collapse is untouched.
      expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Active']);
    });

    it('applies the stored collapse again once a second section has rows', async () => {
      seedOnlyWorkingSessions();
      useSettingsStore.setState({ collapsedTriageSections: ['Active'] });
      await renderHome();
      await act(async () => {});
      expect(screen.getByTestId('activity-row-sess-working-1')).toBeTruthy();

      // An agent goes idle: Idle has a row, so Active is no longer alone.
      await act(() => {
        useActivityStore.getState().applyActivityEvent({
          kind: 'activity',
          sessionId: 'sess-working-2',
          taskId: 'task-sess-working-2',
          payload: { type: 'activity', state: 'idle', reason: { kind: 'idle' } },
        });
      });

      expect(screen.getByTestId('activity-row-sess-working-2')).toBeTruthy();
      expect(screen.queryByTestId('activity-row-sess-working-1')).toBeNull();
      expect(screen.getByTestId('section-header-active').props.accessibilityState).toEqual({ expanded: false });
    });

    it('counts a section the filter hides as not on screen', async () => {
      // Idle has a row but is hidden, so Active is the only section drawn.
      seedOnlyWorkingSessions();
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-working-2',
        taskId: 'task-sess-working-2',
        payload: { type: 'activity', state: 'idle', reason: { kind: 'idle' } },
      });
      useSettingsStore.setState({ collapsedTriageSections: ['Active'], hiddenTriageSections: ['Idle'] });

      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-working-1')).toBeTruthy();
      expect(screen.queryByTestId('section-header-idle')).toBeNull();
    });
  });

  it('shows the all-quiet state when connected with no sessions', async () => {
    useActivityStore.getState().reset();
    await renderHome();
    expect(screen.getByTestId('all-quiet-empty-state')).toBeTruthy();
  });

  it('shows the connecting state (Overseer, not a void) while paired but not established', async () => {
    useActivityStore.getState().reset();
    useChannelStore.setState({ established: false, transportState: 'connecting' });
    await renderHome();
    expect(screen.getByTestId('connecting-empty-state')).toBeTruthy();
    expect(screen.queryByTestId('all-quiet-empty-state')).toBeNull();
  });

  it('stays on Connecting (not a flash of All quiet) once established but before the first board snapshot lands', async () => {
    // The exact bootstrap-ordering window: channel-established flips true
    // before any board snapshot has arrived, so hasHydratedSnapshot is
    // still false even though established is already true.
    useActivityStore.getState().reset();
    useBoardStore.setState({ hasHydratedSnapshot: false });
    await renderHome();
    expect(screen.getByTestId('connecting-empty-state')).toBeTruthy();
    expect(screen.queryByTestId('all-quiet-empty-state')).toBeNull();

    await act(() => {
      useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', columns: [], tasks: [] }));
    });
    expect(screen.getByTestId('all-quiet-empty-state')).toBeTruthy();
    expect(screen.queryByTestId('connecting-empty-state')).toBeNull();
  });

  /**
   * The bootstrap declares EVERY project's board desired and each answers in
   * its own round-trip, so the feed used to paint after the first snapshot
   * and then grow once per remaining project - agents flickering in, the
   * list re-sorting and re-anchoring under the thumb. It now reveals once,
   * when the declared set is complete.
   */
  it('waits for every declared board before revealing the feed', async () => {
    useActivityStore.getState().reset();
    useBoardStore.setState({
      projects: [
        { id: 'project-1', name: 'Alpha' },
        { id: 'project-2', name: 'Beta' },
      ],
      boardsByProjectId: {},
      hasHydratedSnapshot: false,
    });
    await renderHome();
    expect(screen.getByTestId('connecting-empty-state')).toBeTruthy();

    // First of two boards answers: still incomplete, so nothing is revealed
    // (and in particular no premature "All quiet").
    await act(() => {
      useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', columns: [], tasks: [] }));
    });
    expect(screen.getByTestId('connecting-empty-state')).toBeTruthy();
    expect(screen.queryByTestId('all-quiet-empty-state')).toBeNull();

    await act(() => {
      useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-2', columns: [], tasks: [] }));
    });
    expect(screen.getByTestId('all-quiet-empty-state')).toBeTruthy();
    expect(screen.queryByTestId('connecting-empty-state')).toBeNull();
  });

  /**
   * FEED_REVEAL_DEADLINE_MS is only a FLOOR under a project whose board is
   * slow or never answers - allBoardsAnswered is the normal completion
   * signal. If the deadline fallback regressed (feedReady tied to
   * allBoardsAnswered alone), a board that never answers would strand the
   * feed on "Connecting" forever instead of revealing what it does have.
   */
  it('reveals the feed past the deadline even when a declared board never answers', async () => {
    jest.useFakeTimers();
    try {
      useActivityStore.getState().reset();
      useBoardStore.setState({
        projects: [
          { id: 'project-1', name: 'Alpha' },
          { id: 'project-2', name: 'Beta' },
        ],
        boardsByProjectId: {},
        hasHydratedSnapshot: false,
      });
      await renderHome();
      expect(screen.getByTestId('connecting-empty-state')).toBeTruthy();

      // project-1 answers; project-2 never does - allBoardsAnswered stays
      // false for the rest of the test.
      await act(() => {
        useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', columns: [], tasks: [] }));
      });
      expect(screen.getByTestId('connecting-empty-state')).toBeTruthy();

      // FEED_REVEAL_DEADLINE_MS (2500ms): the only other path to feedReady.
      await act(() => {
        jest.advanceTimersByTime(2500);
      });

      expect(screen.getByTestId('all-quiet-empty-state')).toBeTruthy();
      expect(screen.queryByTestId('connecting-empty-state')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * SNIPPET_SETTLE_MS (350ms): a burst of unreadCount bumps (an actively
   * working session's engine events land back-to-back) must settle to ONE
   * refetch of the LAST state, not one paint per bump - each bump restarts
   * the settle timer. If the debounce regressed to fetching on every bump,
   * the mid-burst assertion below (no fetch yet) is what catches it; a test
   * that only checked "a fetch eventually happens" would not.
   */
  it('debounces a burst of unreadCount bumps into one refetch after the burst settles', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(peekLastAssistantMessage).mockClear();
      jest.mocked(peekLastAssistantMessage).mockResolvedValue('Latest.');
      // seedStores leaves sess-1 awaiting a prompt (the prompt-peek path);
      // resolve it so the row peeks the message path this test is pinning.
      await act(() => {
        useActivityStore.getState().applyActivityEvent({
          kind: 'activity',
          sessionId: 'sess-1',
          taskId: 'task-1',
          payload: { type: 'permission', promptId: 'sess-1:tool-1', pending: false },
        });
      });

      await renderHome();
      // The first peek (this row's pre-warm plus its own mount) has no
      // burst to settle and fires immediately - capture that count as the
      // baseline rather than assuming it is exactly one call.
      await act(async () => {});
      const callsAfterMount = jest.mocked(peekLastAssistantMessage).mock.calls.length;
      expect(callsAfterMount).toBeGreaterThan(0);

      for (let bumpIndex = 0; bumpIndex < 4; bumpIndex += 1) {
        await act(async () => {
          useActivityStore.getState().applyActivityEvent({
            kind: 'activity',
            sessionId: 'sess-1',
            taskId: 'task-1',
            payload: { type: 'event', event: { ts: bumpIndex, type: 'tool_start', tool: 'Bash' } },
          });
          jest.advanceTimersByTime(200);
        });
      }
      // Still inside the 350ms settle window of the last bump: nothing has
      // refetched yet, which is the debounce itself, not just its outcome.
      expect(jest.mocked(peekLastAssistantMessage).mock.calls.length).toBe(callsAfterMount);

      await act(async () => {
        jest.advanceTimersByTime(350);
      });

      // The burst settled to exactly ONE additional fetch, not one per bump.
      expect(jest.mocked(peekLastAssistantMessage).mock.calls.length).toBe(callsAfterMount + 1);
    } finally {
      jest.useRealTimers();
      jest.mocked(peekLastAssistantMessage).mockResolvedValue(null);
    }
  });

  /**
   * The agent snippet is a per-session transcript fetch that can take seconds
   * on a long-running session, so the card falls back to the task description
   * that already rode in on the board snapshot. Before this, the feed revealed
   * with every description slot empty and filled them a beat later, which read
   * as a second load.
   */
  it('shows the task description until the agent snippet resolves', async () => {
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        ...state.boardsByProjectId,
        'project-1': {
          ...state.boardsByProjectId['project-1'],
          tasksById: {
            ...state.boardsByProjectId['project-1'].tasksById,
            'task-1': {
              ...state.boardsByProjectId['project-1'].tasksById['task-1'],
              description: '## Heading\n\nRepro the auth redirect loop.',
            },
          },
        },
      },
    }));

    // The row is prompt-pending, so its snippet comes from the prompt peek.
    // Hold that peek unresolved: this test is about the state BEFORE it lands,
    // which RNTL 14's awaited render() would otherwise flush past.
    mockPeekAwaitedPrompt.mockReturnValue(new Promise(() => {}));
    await renderHome();

    // Markdown decoration is collapsed the same way a live snippet is.
    expect(screen.getByText('Heading Repro the auth redirect loop.')).toBeTruthy();
  });

  /**
   * The wait for a prompt-pending row's peek is when the pushed preview earns its
   * place. The row's own peek comes first once it lands, but until then the body
   * is the agent's own last words (the preview), not the task description: the
   * description is the last resort for a row with nothing at all to say. Held
   * unresolved, like the test above, because the resolved case is covered below
   * and RNTL 14's awaited render() would otherwise flush past this state.
   */
  it('shows the pushed preview, not the task description, while a prompt-pending row\'s peek is unresolved', async () => {
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        ...state.boardsByProjectId,
        'project-1': {
          ...state.boardsByProjectId['project-1'],
          tasksById: {
            ...state.boardsByProjectId['project-1'].tasksById,
            'task-1': {
              ...state.boardsByProjectId['project-1'].tasksById['task-1'],
              description: 'Repro the auth redirect loop.',
            },
          },
        },
      },
    }));
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'message-preview', text: 'About to run the auth tests.' },
    });
    mockPeekAwaitedPrompt.mockReturnValue(new Promise(() => {}));

    await renderHome();

    expect(screen.getByText('About to run the auth tests.')).toBeTruthy();
    expect(screen.queryByText('Repro the auth redirect loop.')).toBeNull();
  });

  it('replaces the description with the agent snippet once it lands', async () => {
    // Not `Once`: the screen pre-warms every known session's snippet before
    // the rows mount, so a single-use mock is consumed before render.
    jest.mocked(peekLastAssistantMessage).mockResolvedValue('Fixed the redirect, running tests.');
    // seedStores leaves sess-1 awaiting a prompt, which takes the prompt-peek
    // path instead; clear it so the row peeks the agent's last message.
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'permission', promptId: 'sess-1:tool-1', pending: false },
    });
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        ...state.boardsByProjectId,
        'project-1': {
          ...state.boardsByProjectId['project-1'],
          tasksById: {
            ...state.boardsByProjectId['project-1'].tasksById,
            'task-1': {
              ...state.boardsByProjectId['project-1'].tasksById['task-1'],
              description: 'Repro the auth redirect loop.',
            },
          },
        },
      },
    }));

    await renderHome();

    expect((await screen.findAllByText('Fixed the redirect, running tests.')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Repro the auth redirect loop.')).toBeNull();
    jest.mocked(peekLastAssistantMessage).mockResolvedValue(null);
  });

  /**
   * A 0.8.0+ desktop pushes the preview on the activity feed the app already
   * receives. The row must then render it AND stop fetching its own, which is
   * where the per-session transcript requests (2.3-34.6 KB each) go away.
   */
  it('renders the desktop-pushed preview and fetches no snippet of its own', async () => {
    jest.mocked(peekLastAssistantMessage).mockClear();
    // seedStores leaves sess-1 in the permission state, whose body is the
    // pending decision rather than the preview; move it back to idle.
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'activity', state: 'idle', reason: { kind: 'idle' } },
    });
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'message-preview', text: 'Pushed straight from the desktop.' },
    });

    await renderHome();

    expect(screen.getByText('Pushed straight from the desktop.')).toBeTruthy();
    await act(async () => {});
    expect(peekLastAssistantMessage).not.toHaveBeenCalled();
  });

  /**
   * A prompt-pending row's body is the pending DECISION, which the preview
   * does not describe, so that row keeps peeking even when a preview exists,
   * and a decision it can summarize wins over the preview.
   */
  it('still peeks for a prompt-pending row despite a pushed preview, and shows the decision', async () => {
    jest.mocked(peekLastAssistantMessage).mockClear();
    mockPeekAwaitedPrompt.mockResolvedValue({ name: 'Bash', input: { command: 'npm run test:auth' } });
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'message-preview', text: 'Not what this row should show.' },
    });

    await renderHome();
    await act(async () => {});

    expect(mockPeekAwaitedPrompt).toHaveBeenCalled();
    expect(screen.getByText('Approve: npm run test:auth')).toBeTruthy();
    expect(screen.queryByText('Not what this row should show.')).toBeNull();
  });

  /**
   * When the pending prompt has nothing specific to say (its tool_use cannot be
   * found), the row shows the agent's own last words rather than a line that
   * restates the Idle section: the pushed preview, here.
   */
  it('falls back to the pushed preview when the pending prompt cannot be summarized', async () => {
    mockPeekAwaitedPrompt.mockResolvedValue(null);
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'message-preview', text: 'About to run the auth tests.' },
    });

    await renderHome();
    await act(async () => {});

    expect(screen.getByText('About to run the auth tests.')).toBeTruthy();
    expect(screen.queryByText('Waiting for your approval')).toBeNull();
  });

  /**
   * The warm-on-register effect (TriageHomeScreen's own pre-warm, separate
   * from each row's own peek effect) must not re-fetch, over the wire, the
   * exact line a 0.8.0+ desktop already pushed on the activity feed. A
   * session with no preview still needs warming, or its card would arrive
   * blank until its row mounts and peeks for itself.
   */
  it('skips the warm-on-register peek for an idle session with a pushed preview, but still warms one with none', async () => {
    jest.mocked(peekLastAssistantMessage).mockClear();
    useActivityStore.getState().registerSession('sess-idle-no-preview', 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-idle-no-preview',
      taskId: 'task-1',
      payload: { type: 'activity', state: 'idle', reason: { kind: 'idle' } },
    });
    useActivityStore.getState().registerSession('sess-idle-with-preview', 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-idle-with-preview',
      taskId: 'task-1',
      payload: { type: 'activity', state: 'idle', reason: { kind: 'idle' } },
    });
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-idle-with-preview',
      taskId: 'task-1',
      payload: { type: 'message-preview', text: 'Already pushed by the desktop.' },
    });

    await renderHome();
    await act(async () => {});

    expect(peekLastAssistantMessage).toHaveBeenCalledWith('sess-idle-no-preview', 0);
    expect(peekLastAssistantMessage).not.toHaveBeenCalledWith('sess-idle-with-preview', 0);
  });

  /**
   * Body preference: the desktop's pushed preview outranks this row's own
   * transcript peek (cheapest first - the preview already rode in on a feed
   * the app receives). Constructed so BOTH exist and differ: the row peeks
   * its own snippet before any preview exists, the desktop preview then
   * arrives, and the earlier peeked snippet is still held (never cleared on
   * a refetch) - so only the PREFERENCE, not merely which one is present,
   * decides which text renders.
   */
  it('prefers the desktop-pushed preview over an already-resolved fetched snippet', async () => {
    jest.mocked(peekLastAssistantMessage).mockClear();
    jest.mocked(peekLastAssistantMessage).mockResolvedValue('Older fetched snippet.');
    // seedStores leaves sess-1 awaiting a prompt (the prompt-peek path);
    // move it to idle with no preview yet so it peeks its own message first.
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'activity', state: 'idle', reason: { kind: 'idle' } },
    });

    await renderHome();
    expect(await screen.findByText('Older fetched snippet.')).toBeTruthy();

    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'message-preview', text: 'Newer pushed preview.' },
      });
    });

    expect(screen.getByText('Newer pushed preview.')).toBeTruthy();
    expect(screen.queryByText('Older fetched snippet.')).toBeNull();
    jest.mocked(peekLastAssistantMessage).mockResolvedValue(null);
  });

  it('shows the pairing CTA when unpaired', async () => {
    useChannelStore.setState({ pairedState: 'unpaired' });
    await renderHome();
    expect(screen.getByTestId('triage-pair-cta')).toBeTruthy();
  });

  /**
   * With 8+ agents, FlashList v2's maintainVisibleContentPosition held
   * whatever row it first anchored while higher-priority rows inserted
   * ABOVE it, so the feed opened parked at the bottom - showing the working
   * sessions and hiding the ones waiting on you. The fix re-anchors to the
   * top on every insertion while the user is resting there, and the anchor
   * is derived from the live scroll offset on each onScroll (not a one-way
   * latch that, once tripped, could never resume pinning).
   */
  it('re-anchors the feed to the top on every insertion while resting there, and resumes after scrolling back (not a one-way latch)', async () => {
    await renderHome();
    const list = screen.getByTestId('triage-home-list');

    async function scrollTo(offsetFromTop: number): Promise<void> {
      await fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: offsetFromTop } } });
    }

    // Fresh mount: resting at the top, so a row insertion re-anchors.
    await fireEvent(list, 'contentSizeChange', 400, 800);
    expect(mockFlashListScrollToOffset).toHaveBeenCalledTimes(1);
    expect(mockFlashListScrollToOffset).toHaveBeenLastCalledWith({ offset: 0, animated: false });

    // Still within the 8px tolerance: another insertion re-anchors again -
    // this is NOT a one-shot "anchor once on mount" behavior.
    await scrollTo(8);
    await fireEvent(list, 'contentSizeChange', 400, 900);
    expect(mockFlashListScrollToOffset).toHaveBeenCalledTimes(2);

    // Scrolled past the tolerance: a later insertion must not yank the list
    // back out from under the user.
    await scrollTo(400);
    await fireEvent(list, 'contentSizeChange', 400, 1000);
    expect(mockFlashListScrollToOffset).toHaveBeenCalledTimes(2);

    // Scrolling back to the top resumes anchoring - proves this reads the
    // live offset each time rather than latching "the user scrolled away"
    // permanently.
    await scrollTo(0);
    await fireEvent(list, 'contentSizeChange', 400, 1100);
    expect(mockFlashListScrollToOffset).toHaveBeenCalledTimes(3);

    // The lone row is prompt-pending, which kicks off an async snippet peek;
    // let it settle so it does not bleed into the next test.
    await act(async () => {});
  });

  /**
   * The Sentry MOBILE-8 regression: the feed used to pre-warm one snippet per
   * KNOWN session with a bare unawaited `for` loop, so a user with many live
   * agents issued a transcript-window fetch per session simultaneously. Those
   * entries carry full tool inputs and results and are bounded only by the
   * protocol's PER-FRAME decoded cap - no aggregate bound exists - and nothing
   * on this screen retains the result, so it never looked like a leak. It was
   * peak simultaneous TRANSIENT allocation scaling with fleet size, which is
   * what a foreground out-of-memory kill actually looks like.
   *
   * Isolation matters here: the Active section is collapsed so no rows
   * render, which removes the per-row peek and leaves the pre-warm as the only
   * caller. Without that, a row's own fetch would be indistinguishable from a
   * pre-warm in the call count.
   */
  describe('snippet pre-warm is bounded', () => {
    const workingSessionIds = Array.from({ length: 12 }, (_, index) => `warm-sess-${index}`);

    function seedManyWorkingSessions(): void {
      useSettingsStore.setState({ collapsedTriageSections: ['Active'] });
      useActivityStore.getState().reset();
      registerPausedCompanion();
      for (const sessionId of workingSessionIds) {
        useActivityStore.getState().registerSession(sessionId, `task-${sessionId}`, 'project-1');
        useActivityStore.getState().applyActivityEvent({
          kind: 'activity',
          sessionId,
          taskId: `task-${sessionId}`,
          payload: { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } },
        });
      }
    }

    it('runs at most a fixed number of warms at once, not one per session', async () => {
      seedManyWorkingSessions();
      // Never settles, so every started warm stays in flight and the call
      // count IS the concurrency.
      jest.mocked(peekLastAssistantMessage).mockReturnValue(new Promise<string | null>(() => undefined));

      await renderHome();
      await act(async () => {});

      // Exactly the queue depth, not merely "fewer than twelve": all twelve
      // sessions are registered before the render, so the effect runs once and
      // nothing ever resolves to free a slot. Asserting the exact value is
      // what makes a later drift from 3 to 10 fail here.
      expect(jest.mocked(peekLastAssistantMessage)).toHaveBeenCalledTimes(SNIPPET_WARM_CONCURRENCY);
      expect(SNIPPET_WARM_CONCURRENCY).toBeLessThan(workingSessionIds.length);
    });

    it('does not escalate a warm to a full PTY scrollback', async () => {
      seedManyWorkingSessions();
      // No assistant text in the window: the old pre-warm took the terminal
      // fallback here, which subscribes with `terminal: true` for a FULL
      // scrollback and then makes a second round trip to undo it - per
      // session, concurrently, at cold start.
      jest.mocked(peekLastAssistantMessage).mockResolvedValue(null);

      await renderHome();
      await act(async () => {});

      expect(jest.mocked(peekLastTerminalLine)).not.toHaveBeenCalled();
    });

    /**
     * The other half of the test above, and the one that keeps the bound from
     * quietly costing a feature. Dropping the fallback from the PRE-WARM defers
     * a transcript-less agent's snippet; it must not lose it. Since the pre-warm
     * cannot reach `peekLastTerminalLine` at all now (previous test), any call
     * here is the mounted row's own peek - so this asserts the mechanism rather
     * than the rendered text, which would be identical either way once it
     * arrives.
     */
    it('still takes the fallback for a mounted row, so a transcript-less agent keeps its snippet', async () => {
      // The seeded session is prompt-pending, which peeks the prompt instead.
      // A working session is the one that reaches the message/terminal path.
      useActivityStore.getState().reset();
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } },
      });
      jest.mocked(peekLastAssistantMessage).mockResolvedValue(null);

      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
      expect(jest.mocked(peekLastTerminalLine)).toHaveBeenCalledWith('sess-1', expect.any(Number));
    });

    /**
     * The screen drops its queued warms when the OS reports memory pressure.
     * Nothing renders differently either way, so this asserts the mechanism:
     * let the in-flight warms finish AFTER the pressure signal and check the
     * queue did not refill from its backlog. Without the subscription the three
     * finishing warms pull three more in, so the count moves - which is what
     * makes deleting that one line fail here rather than silently.
     */
    it('drops queued warms when the OS reports memory pressure', async () => {
      seedManyWorkingSessions();
      const pendingWarmResolvers: ((value: string | null) => void)[] = [];
      jest.mocked(peekLastAssistantMessage).mockImplementation(
        () =>
          new Promise<string | null>((resolve) => {
            pendingWarmResolvers.push(resolve);
          }),
      );

      await renderHome();
      await act(async () => {});
      expect(jest.mocked(peekLastAssistantMessage)).toHaveBeenCalledTimes(SNIPPET_WARM_CONCURRENCY);
      expect(mockMemoryPressureListeners.size).toBeGreaterThan(0);

      await act(() => {
        for (const listener of [...mockMemoryPressureListeners]) listener();
      });
      await act(async () => {
        for (const resolve of pendingWarmResolvers) resolve(null);
      });

      // Still the original three: the backlog was discarded, not merely paused.
      expect(jest.mocked(peekLastAssistantMessage)).toHaveBeenCalledTimes(SNIPPET_WARM_CONCURRENCY);
    });
  });

  /**
   * The pre-warm fetches a line for a session only when something will draw
   * it. Three cases draw nothing: a section the filter hides mounts no rows
   * (unhiding mounts them, and they peek for themselves), and a queued or
   * paused card shows the task's description, never the agent's message.
   *
   * Isolation, as in the bounded block above: the control is a working session
   * in the COLLAPSED Active section, so no row mounts for it and the pre-warm
   * is the only caller that can peek it. The skipped sessions can only ever be
   * peeked by the pre-warm either way (no row is mounted for a hidden section,
   * and a queued or paused row does not peek). The exact list of peeked
   * sessions is asserted, so a skipped session that slipped through names
   * itself in the failure.
   */
  describe('snippet pre-warm skips what nothing draws', () => {
    function registerWorkingControl(): void {
      useSettingsStore.setState({ collapsedTriageSections: ['Active'] });
      registerPausedCompanion();
      useActivityStore.getState().registerSession('warm-control', 'task-warm-control', 'project-1');
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'warm-control',
        taskId: 'task-warm-control',
        payload: { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } },
      });
    }

    function peekedSessionIds(): string[] {
      return jest.mocked(peekLastAssistantMessage).mock.calls.map(([sessionId]) => sessionId);
    }

    beforeEach(() => {
      // The seeded prompt-pending session would be one more warm candidate.
      useActivityStore.getState().reset();
    });

    // Inside act: the screen is still mounted when this runs, and the reset
    // re-renders it. The reset also EXPANDS the collapsed Active section, which
    // mounts the control's row, and a mounting row fires its snippet peek at
    // once. Awaited, so that peek's setState lands inside this act rather than
    // after it (a synchronous act returns before the mocked peek resolves).
    afterEach(async () => {
      await act(async () => {
        useSettingsStore.setState({ hiddenTriageSections: [], collapsedTriageSections: [] });
      });
    });

    it('does not warm a running session in a section the filter hides, but warms one in a shown section', async () => {
      registerWorkingControl();
      useActivityStore.getState().registerSession('warm-hidden', 'task-warm-hidden', 'project-1');
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'warm-hidden',
        taskId: 'task-warm-hidden',
        payload: { type: 'activity', state: 'idle', reason: { kind: 'idle' } },
      });
      useSettingsStore.setState({ hiddenTriageSections: ['Idle'] });

      await renderHome();
      await act(async () => {});

      expect(peekedSessionIds()).toEqual(['warm-control']);
      expect(peekLastAssistantMessage).toHaveBeenCalledWith('warm-control', 0);
    });

    it.each([['queued' as const], ['suspended' as const]])(
      'does not warm a %s session, whose card shows the description, but warms a running one',
      async (sessionStatus) => {
        registerWorkingControl();
        useActivityStore.getState().registerSession('warm-not-running', 'task-warm-not-running', 'project-1');
        useActivityStore
          .getState()
          .applySnapshot('warm-not-running', 'task-warm-not-running', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus }));

        await renderHome();
        await act(async () => {});

        expect(peekedSessionIds()).toEqual(['warm-control']);
        expect(peekLastAssistantMessage).toHaveBeenCalledWith('warm-control', 0);
      },
    );
  });

  /**
   * Protocol 0.33.0: a phone the desktop narrowed. Boards off is one line
   * (design G1), and without read-stream the feed stops asking for what the
   * desktop would only refuse, again, every few seconds per running row.
   */
  describe('a phone narrowed by the desktop', () => {
    async function grant(granted: { grantedCapabilities: CapabilityVerb[] }): Promise<void> {
      await act(async () => {
        useBoardStore.setState(granted);
      });
    }

    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    it('says Boards are off instead of Connecting when read-board is missing', async () => {
      useActivityStore.getState().reset();
      useBoardStore.setState({ hasHydratedSnapshot: false, grantedCapabilities: ['read-stream'] });
      await renderHome();

      expect(screen.getByTestId('home-boards-off')).toHaveTextContent('Boards are off for this phone');
      expect(screen.queryByTestId('connecting-empty-state')).toBeNull();
      expect(screen.queryByTestId('all-quiet-empty-state')).toBeNull();
    });

    it('still Connects, and says nothing of Boards, while read-board is granted', async () => {
      useActivityStore.getState().reset();
      useBoardStore.setState({ hasHydratedSnapshot: false, grantedCapabilities: ['read-board'] });
      await renderHome();

      expect(screen.getByTestId('connecting-empty-state')).toBeTruthy();
      expect(screen.queryByTestId('home-boards-off')).toBeNull();
    });

    describe('without read-stream', () => {
      /** One running session whose task has a description, so the body's source is visible. */
      function seedRunningRow(): void {
        useBoardStore.setState((state) => {
          const board = state.boardsByProjectId['project-1'];
          return {
            boardsByProjectId: {
              'project-1': { ...board, tasksById: { 'task-1': { ...board.tasksById['task-1'], description: 'The task description' } } },
            },
          };
        });
        useActivityStore.getState().reset();
        useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
        useActivityStore.getState().applyActivityEvent({
          kind: 'activity',
          sessionId: 'sess-1',
          taskId: 'task-1',
          payload: { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } },
        });
      }

      function expectNoPeekRequests(): void {
        expect(peekLastAssistantMessage).not.toHaveBeenCalled();
        expect(peekLastTerminalLine).not.toHaveBeenCalled();
        expect(mockPeekAwaitedPrompt).not.toHaveBeenCalled();
      }

      it('sends no transcript or terminal peek for a running row, and its body is the task description', async () => {
        seedRunningRow();
        jest.mocked(peekLastAssistantMessage).mockResolvedValue('The agent last line');
        await grant({ grantedCapabilities: ['read-board'] });
        await renderHome();
        await act(async () => {});

        expectNoPeekRequests();
        expect(screen.getByText('The task description')).toBeTruthy();
        expect(screen.queryByText('The agent last line')).toBeNull();
      });

      it('control: the same running row peeks, and shows the agent line, once read-stream is granted', async () => {
        seedRunningRow();
        jest.mocked(peekLastAssistantMessage).mockResolvedValue('The agent last line');
        await grant({ grantedCapabilities: ['read-board', 'read-stream'] });
        await renderHome();
        await act(async () => {});

        expect(peekLastAssistantMessage).toHaveBeenCalledWith('sess-1', expect.any(Number));
        expect(screen.getByText('The agent last line')).toBeTruthy();
      });

      it('sends no pre-warm either, for sessions whose rows are not even mounted', async () => {
        // Active collapsed, so no row mounts and the pre-warm is the only caller.
        useSettingsStore.setState({ collapsedTriageSections: ['Active'] });
        useActivityStore.getState().reset();
        registerPausedCompanion();
        for (let index = 0; index < 4; index += 1) {
          const sessionId = `warm-sess-${index}`;
          useActivityStore.getState().registerSession(sessionId, `task-${sessionId}`, 'project-1');
          useActivityStore.getState().applyActivityEvent({
            kind: 'activity',
            sessionId,
            taskId: `task-${sessionId}`,
            payload: { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } },
          });
        }
        await grant({ grantedCapabilities: ['read-board'] });
        await renderHome();
        await act(async () => {});

        expectNoPeekRequests();
      });

      it('control: the same pre-warm runs once read-stream is granted', async () => {
        useSettingsStore.setState({ collapsedTriageSections: ['Active'] });
        useActivityStore.getState().reset();
        registerPausedCompanion();
        useActivityStore.getState().registerSession('warm-sess-0', 'task-warm-sess-0', 'project-1');
        useActivityStore.getState().applyActivityEvent({
          kind: 'activity',
          sessionId: 'warm-sess-0',
          taskId: 'task-warm-sess-0',
          payload: { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } },
        });
        await grant({ grantedCapabilities: ['read-board', 'read-stream'] });
        await renderHome();
        await act(async () => {});

        expect(peekLastAssistantMessage).toHaveBeenCalledWith('warm-sess-0', 0);
      });
    });
  });

  describe('long-press action hub', () => {
    beforeEach(() => {
      seedTwoProjectBoards();
    });

    /**
     * The hub is a native form sheet ROUTE now, so all this screen does is
     * navigate. What still matters HERE - and is the whole reason this feed
     * differs from the board - is that it hands over the ROW'S OWN project:
     * the feed spans every paired project at once, so a screen-level default
     * would open the hub against the wrong board (wrong columns to move into,
     * wrong answer for whether archive is even possible).
     *
     * The hub's own behaviour (replace-not-push, the archive gate, the
     * two-step delete, failure messages) is in
     * tests/components/TaskActionsScreen.test.tsx.
     */
    it("long-press navigates to the actions hub with the row's own project", async () => {
      await renderHome();

      // task-2/sess-2 lives in project-2, not project-1.
      await fireEvent(screen.getByTestId('activity-row-sess-2'), 'longPress');

      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/task-actions',
        params: { taskId: 'task-2', projectId: 'project-2' },
      });
      expect(screen.queryByTestId('task-actions-sheet')).toBeNull();
    });
  });

  /**
   * The elapsed-wait label, asserted through the WHOLE composition rather than
   * on WaitLabel alone.
   *
   * This is the assembly WaitLabel.test.tsx cannot reach: the clock lives in a
   * provider wrapping the list, the row between it and the label is
   * `React.memo` with props that do not change on a tick, and FlashList
   * recycles the row instances. The label updating here is what proves the
   * context reaches a memoized, recycled row at all - a prop-drilled
   * implementation would render once and then freeze, and every WaitLabel test
   * would still pass.
   */
  describe('elapsed wait time', () => {
    const MINUTE = 60_000;

    function seedWaitingSession(waitedMs: number): void {
      seedStores();
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({
          activity: { state: 'idle', reason: { kind: 'idle', since: Date.now() - waitedMs } },
        }));
    }

    afterEach(() => {
      jest.useRealTimers();
    });

    it('shows the wait on the row and advances it on the shared clock', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      seedWaitingSession(12 * MINUTE);
      await renderHome();

      expect(screen.getByTestId('activity-row-sess-1-wait')).toHaveTextContent('12m');

      await act(() => {
        jest.advanceTimersByTime(NOW_TICK_MS * 2);
      });

      expect(screen.getByTestId('activity-row-sess-1-wait')).toHaveTextContent('13m');
    });

    it('shows nothing on a working row', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      seedStores();
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({
          activity: { state: 'thinking', reason: { kind: 'turn-active' } },
        }));
      await renderHome();

      expect(screen.queryByTestId('activity-row-sess-1-wait')).toBeNull();
    });

    /**
     * `<NowTickProvider enabled={anySessionWaiting}>` is the one line that
     * decides whether the whole feed pays for a 30s timer. The test above
     * ('shows nothing on a working row') cannot catch a hardcoded
     * `enabled={true}`: a working row passes `waitingSinceMs={null}`, so
     * `WaitLabel` never mounts and never asks the provider for anything -
     * the provider could be running a timer nobody reads and that test would
     * still pass. This asserts the provider itself, through `setInterval`,
     * which fires regardless of whether any row happens to render a label.
     *
     * The `setInterval` spy must be installed AFTER `jest.useFakeTimers()`
     * (fake timers replace the global), and the positive arm right below is
     * not decoration - it is what proves the spy is actually wired to catch a
     * real NOW_TICK_MS interval, rather than merely never seeing one because
     * it never would.
     */
    it('starts no 30s clock when every session is working (enabled={anySessionWaiting} pinned false)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      seedStores();
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({
          activity: { state: 'thinking', reason: { kind: 'turn-active' } },
        }));
      const setIntervalSpy = jest.spyOn(global, 'setInterval');

      await renderHome();

      // Confirms the list (and so the NowTickProvider wrapping it) actually
      // rendered, rather than this passing because an empty/connecting state
      // short-circuited before the provider ever mounted.
      expect(screen.getByTestId('triage-home-list')).toBeTruthy();
      const nowTickIntervalCalls = setIntervalSpy.mock.calls.filter(
        (callArguments) => callArguments[1] === NOW_TICK_MS,
      );
      expect(nowTickIntervalCalls).toHaveLength(0);
      setIntervalSpy.mockRestore();
    });

    it('starts the 30s clock when at least one session is idle (enabled={anySessionWaiting} pinned true)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      seedWaitingSession(12 * MINUTE);
      const setIntervalSpy = jest.spyOn(global, 'setInterval');

      await renderHome();

      expect(screen.getByTestId('activity-row-sess-1-wait')).toBeTruthy();
      const nowTickIntervalCalls = setIntervalSpy.mock.calls.filter(
        (callArguments) => callArguments[1] === NOW_TICK_MS,
      );
      expect(nowTickIntervalCalls.length).toBeGreaterThan(0);
      setIntervalSpy.mockRestore();
    });
  });

  /**
   * The section-landing pulse, asserted on whether the overlay is MOUNTED rather
   * than on its opacity.
   *
   * The overlay used to be mounted on every row for good, cleared only by
   * Reanimated writes, and on 2026-10-05 an iOS card kept its first write (alpha
   * 0.16, measured from the screenshot) until the app was force-killed. Jest's
   * Reanimated mock never advances a tween either, so these tests run in exactly
   * that state: only the JS-timer unmount can take the tint down. The mechanism
   * (no mapper outside the window, the timer's own cleanup) is asserted on the
   * isolated component in SectionLandingPulse.test.tsx, since every card's
   * PressScale also calls useAnimatedStyle and a spy here could not tell them
   * apart.
   */
  describe('section-landing pulse', () => {
    const pulseTestId = 'activity-row-sess-1-pulse';
    const { windowMs: SECTION_PULSE_WINDOW_MS, durationMs, unmountMarginMs } = darkTerminalTheme.motion.sectionPulse;
    const SECTION_PULSE_MOUNT_MS = durationMs + unmountMarginMs;

    const pushThinking = (): void => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'activity', state: 'thinking', reason: { kind: 'tool', pendingCount: 1, currentTool: 'Bash' } },
      });
    };

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-05T10:29:00Z'));
      // Re-seeded under the fake clock: the outer beforeEach ran on the real
      // one, and the seed's permission event IS a section change, so it is
      // what stamps sectionChangedAt.
      seedStores();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('mounts no overlay on a row whose section change is older than the window', async () => {
      expect(useActivityStore.getState().bySessionId['sess-1'].sectionChangedAt).toBe(Date.now());
      jest.advanceTimersByTime(SECTION_PULSE_WINDOW_MS);
      await renderHome();

      expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
      expect(screen.queryByTestId(pulseTestId)).toBeNull();
    });

    it('mounts no overlay on a row that has never changed section', async () => {
      useActivityStore.getState().reset();
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      expect(useActivityStore.getState().bySessionId['sess-1'].sectionChangedAt).toBeNull();
      await renderHome();

      expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
      expect(screen.queryByTestId(pulseTestId)).toBeNull();
    });

    it('unmounts the pulse on a JS timer, with no fade frame ever arriving', async () => {
      await renderHome();
      expect(screen.getByTestId(pulseTestId)).toBeTruthy();

      await act(() => {
        jest.advanceTimersByTime(SECTION_PULSE_MOUNT_MS - 1);
      });
      expect(screen.getByTestId(pulseTestId)).toBeTruthy();

      await act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(screen.queryByTestId(pulseTestId)).toBeNull();
      expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
    });

    it('pulses again when the row changes section after the last pulse ended', async () => {
      await renderHome();
      await act(() => {
        jest.advanceTimersByTime(SECTION_PULSE_MOUNT_MS);
      });
      expect(screen.queryByTestId(pulseTestId)).toBeNull();

      await act(() => {
        pushThinking();
      });
      expect(screen.getByTestId(pulseTestId)).toBeTruthy();
    });

    /**
     * A second change mid-pulse must restart the bound, not inherit the first
     * one's deadline: the overlay is keyed by the change instant, so the new
     * change mounts a fresh gate with its own timer.
     */
    it('restarts the bound when a second change lands mid-pulse', async () => {
      await renderHome();
      const firstChangeDelayMs = Math.floor(SECTION_PULSE_MOUNT_MS / 2);
      await act(() => {
        jest.advanceTimersByTime(firstChangeDelayMs);
      });
      await act(() => {
        pushThinking();
      });

      // Past the FIRST pulse's deadline, inside the second one's.
      await act(() => {
        jest.advanceTimersByTime(SECTION_PULSE_MOUNT_MS - 1);
      });
      expect(screen.getByTestId(pulseTestId)).toBeTruthy();

      await act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(screen.queryByTestId(pulseTestId)).toBeNull();
    });

    /**
     * An event that leaves the section alone must not bring a finished pulse
     * back. The mount is shorter than the window, so for the stretch between the
     * two the row can still be "recent" by the clock, and a working row gets an
     * engine event every few hundred ms (each one replaces the entry object and
     * bumps lastEventAt and unreadCount). A key that tracked any of that would
     * remount the overlay at full strength on every event, the fresh gate would
     * read the clock inside the window, and the card would flash for the whole
     * window. The key is the session and the change instant and nothing else.
     */
    it('stays down when a same-section event lands after the pulse ended but inside the window', async () => {
      // The premise: a gap between the end of the mount and the end of the window.
      expect(SECTION_PULSE_MOUNT_MS).toBeLessThan(SECTION_PULSE_WINDOW_MS);
      await renderHome();
      await act(() => {
        jest.advanceTimersByTime(SECTION_PULSE_MOUNT_MS);
      });
      expect(screen.queryByTestId(pulseTestId)).toBeNull();
      const entryBeforeEvent = useActivityStore.getState().bySessionId['sess-1'];

      await act(() => {
        useActivityStore.getState().applyActivityEvent({
          kind: 'activity',
          sessionId: 'sess-1',
          taskId: 'task-1',
          payload: { type: 'event', event: { ts: 1, type: 'tool_start', tool: 'Bash' } },
        });
      });

      // Preconditions: it was a real, same-section event, still inside the window.
      const entryAfterEvent = useActivityStore.getState().bySessionId['sess-1'];
      expect(entryAfterEvent).not.toBe(entryBeforeEvent);
      expect(entryAfterEvent.unreadCount).toBe(entryBeforeEvent.unreadCount + 1);
      expect(entryAfterEvent.lastEventAt).toBeGreaterThan(entryBeforeEvent.lastEventAt);
      expect(entryAfterEvent.sectionChangedAt).toBe(entryBeforeEvent.sectionChangedAt);
      expect(Date.now() - (entryAfterEvent.sectionChangedAt ?? 0)).toBeLessThan(SECTION_PULSE_WINDOW_MS);

      expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
      expect(screen.queryByTestId(pulseTestId)).toBeNull();
    });

    /**
     * The SESSION half of the overlay key. FlashList hands a cell whose item
     * changed (same index, same item type) to the next item, so the row's
     * ActivityRow instance survives the rebind and only its props change. A key
     * of the stamp alone would then be unchanged when two sessions share a
     * stamp (one event burst stamps several in the same millisecond), the gate
     * would keep its state, and sess-2 would inherit sess-1's live tint.
     *
     * The swap is ONE store write so the list never empties (an empty list
     * unmounts the FlashList and remounts every row, which would pass against
     * the stamp-only key too), and it lands after the stamp is stale: the
     * rebind's fresh gate reads the clock past the window, while the survivor
     * is still inside its own mount.
     */
    it('remounts the pulse when a recycled cell rebinds to another session with the same stamp', async () => {
      const sharedStampMs = Date.now();
      const firstSessionEntry = useActivityStore.getState().bySessionId['sess-1'];
      expect(firstSessionEntry.sectionChangedAt).toBe(sharedStampMs);

      // First render 100 ms inside the window, rebind 100 ms past it. The
      // survivor's timer (armed at the first render) must still be running at
      // the rebind, or "no overlay" below would prove the timer, not the key.
      const firstRenderAgeMs = SECTION_PULSE_WINDOW_MS - 100;
      const rebindAgeMs = SECTION_PULSE_WINDOW_MS + 100;
      expect(rebindAgeMs).toBeLessThan(firstRenderAgeMs + SECTION_PULSE_MOUNT_MS);

      await act(() => {
        jest.advanceTimersByTime(firstRenderAgeMs);
      });
      await renderHome();
      expect(screen.getByTestId(pulseTestId)).toBeTruthy();

      await act(() => {
        jest.advanceTimersByTime(rebindAgeMs - firstRenderAgeMs);
      });
      expect(screen.getByTestId(pulseTestId)).toBeTruthy();

      await act(() => {
        useActivityStore.setState({
          bySessionId: { 'sess-2': { ...firstSessionEntry, sessionId: 'sess-2', taskId: 'task-2' } },
        });
      });

      // The swap landed: the same slot now shows sess-2, and sess-1 is gone.
      expect(screen.getByTestId('activity-row-sess-2')).toBeTruthy();
      expect(screen.queryByTestId('activity-row-sess-1')).toBeNull();
      expect(screen.queryByTestId('activity-row-sess-2-pulse')).toBeNull();
    });
  });

  /**
   * The in-between states, drawn as the desktop card draws them (kangentic
   * TaskCard.tsx's bottom-bar switch): no status icon, the task's description
   * as the body, and the state named in the footer. Only a running session
   * reads as an agent.
   *
   * Both are task-keyed facts that `sectionForEntry`, which reads only
   * `entry.state`, cannot express: a respawn's step rides the session-ended
   * push, and a queued session sits at `state: 'idle'`.
   */
  describe('in-between states (the desktop card\'s footer)', () => {
    const MINUTE = 60_000;
    const DESCRIPTION = 'Repro the auth redirect loop.';

    /**
     * The desktop's end push for the seeded task-1/sess-1 pair: labelled (a
     * model switch), or not (the column-move swap, or a park).
     */
    const pushRespawnEnded = (label: string | null = 'Switching model...'): void => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload:
          label === null
            ? { type: 'session-ended', intentional: true }
            : { type: 'session-ended', intentional: true, spawnProgressLabel: label },
      });
    };

    function setTaskOneDescription(description: string): void {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': {
            ...state.boardsByProjectId['project-1'],
            tasksById: {
              ...state.boardsByProjectId['project-1'].tasksById,
              'task-1': { ...state.boardsByProjectId['project-1'].tasksById['task-1'], description },
            },
          },
        },
      }));
    }

    /**
     * Seeded idle-and-waiting with a pushed preview, so the "before" row has a
     * status icon, the agent's message as its body, and a wait time: all three
     * must go when the session ends. The wait assertion is only non-vacuous
     * because the row showed one first.
     *
     * Whether the row SURVIVES the gap is decided by
     * reconcileSessionsFromBoards, which no board snapshot drives here; that
     * half lives in tests/unit/storeFeedRespawnRetention.test.ts.
     */
    it.each([
      ['a labelled end', 'Switching model...', 'Switching model...'],
      ['an over-cap labelled end', 'x'.repeat(200), 'x'.repeat(80)],
      ['an unlabelled end', null, null],
    ])('turns a row whose session ended into the desktop\'s card on %s', async (_kind, label, footerText) => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      setTaskOneDescription(DESCRIPTION);
      useActivityStore
        .getState()
        .applySnapshot(
          'sess-1',
          'task-1',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: { kind: 'idle', since: Date.now() - 12 * MINUTE } }, sessionStatus: 'running' }),
        );
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'message-preview', text: 'Summary written to the task notes.' },
      });
      await renderHome();
      await act(async () => {});
      expect(screen.getByText('Summary written to the task notes.')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1-status')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1-wait')).toBeTruthy();

      await act(() => {
        pushRespawnEnded(label);
      });

      expect(screen.queryByText('Summary written to the task notes.')).toBeNull();
      expect(screen.getByTestId('activity-row-sess-1-snippet')).toHaveTextContent(DESCRIPTION);
      expect(screen.queryByTestId('activity-row-sess-1-status')).toBeNull();
      expect(screen.queryByTestId('activity-row-sess-1-wait')).toBeNull();
      expect(screen.queryByTestId('activity-row-sess-1-usage')).toBeNull();
      if (footerText === null) {
        expect(screen.queryByTestId('activity-row-sess-1-status-bar')).toBeNull();
      } else {
        expect(screen.getByTestId('activity-row-sess-1-status-bar-label')).toHaveTextContent(footerText);
      }
      jest.useRealTimers();
    });

    /**
     * A retained ghost's session is gone desktop-side - the read-stream
     * subscription was torn down before the `session-ended` push - so a peek
     * for it can only fail, and on failure the row arms a retry. Left
     * unskipped, every respawn would spend the gap retry-looping against a
     * dead session id for a snippet the description has already replaced.
     *
     * Asserted as "no call at all" rather than through rendered output,
     * because a failed peek renders exactly like a skipped one: the body shows
     * the caption either way, so only the call count separates them.
     *
     * Two details make this non-vacuous, and both were found by watching an
     * earlier version PASS against the unguarded effect:
     *
     * 1. BOTH peeks are asserted. `peekSnippet` branches on `isPermission`,
     *    and this file's seed leaves sess-1 prompt-pending - a `session-ended`
     *    does not clear `state` - so the row takes the PROMPT branch and never
     *    reaches `peekLastAssistantMessage` at all.
     * 2. The respawn is pushed BEFORE the render. Re-running the effect on an
     *    already-mounted row takes the settle-timer path (the row has resolved
     *    a peek once, so a burst is debounced), which no microtask flush ever
     *    fires - so a post-mount push cannot tell a skipped peek from a
     *    merely-deferred one. At mount the first peek fires synchronously.
     */
    it.each([
      ['a labelled end', 'Switching model...'],
      ['an unlabelled end', null],
    ])('fetches no snippet for a row between sessions (%s), whose session is already gone', async (_kind, label) => {
      pushRespawnEnded(label);
      jest.mocked(peekLastAssistantMessage).mockClear();
      mockPeekAwaitedPrompt.mockClear();

      await renderHome();
      await act(async () => {});

      expect(mockPeekAwaitedPrompt).not.toHaveBeenCalled();
      expect(jest.mocked(peekLastAssistantMessage)).not.toHaveBeenCalled();
    });

    /**
     * The queued row. Its entry is idle and live, with a wait reason - nothing
     * about its STATE distinguishes it from an agent that finished its work,
     * so `sessionStatus` alone must turn off the envelope, the agent's message
     * and the wait time, and put "Queued..." in the footer.
     */
    it('draws a queued session as the desktop card does: no icon, "Queued...", the description, no wait time', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      setTaskOneDescription(DESCRIPTION);
      useActivityStore
        .getState()
        .applySnapshot(
          'sess-1',
          'task-1',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: { kind: 'idle', since: Date.now() - 12 * MINUTE } }, sessionStatus: 'queued' }),
        );

      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-1-status-bar-label')).toHaveTextContent('Queued...');
      expect(screen.getByTestId('activity-row-sess-1-snippet')).toHaveTextContent(DESCRIPTION);
      expect(screen.queryByTestId('activity-row-sess-1-status')).toBeNull();
      expect(screen.queryByTestId('activity-row-sess-1-wait')).toBeNull();
      expect(screen.queryByText('Waiting for a free slot')).toBeNull();
      jest.useRealTimers();
    });

    /**
     * The reported case (task #141): a running agent moved into a full column
     * queues a RESUME of its conversation (desktop d0aff06d4), and the
     * subscribe pushes that conversation's preview right behind the snapshot.
     * The row stays in Queued with the desktop's queued card, where it used to
     * land in Idle reading "Resuming agent..." with the envelope and the
     * agent's last message.
     *
     * Seen failing against the unfixed store rule (any payload retires
     * 'queued'): no `section-header-queued`, and the dump showed the reported
     * card exactly, in Idle with the envelope, the preview as its body and a
     * spinning "Resuming agent...".
     */
    it('keeps a queued resume in Queued after the subscribe pushes its preview', async () => {
      setTaskOneDescription(DESCRIPTION);
      useActivityStore.getState().applySnapshot(
        'sess-1',
        'task-1',
        'project-1',
        streamSnapshotFixture({
          activity: { state: 'idle', reason: { kind: 'idle' } },
          usage: null,
          sessionStatus: 'queued',
          resuming: true,
          resumable: false,
        }),
      );
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'message-preview', text: 'PR #782 is green and flake-free.' },
      });

      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('section-header-queued')).toBeTruthy();
      expect(screen.queryByTestId('section-header-idle')).toBeNull();
      expect(screen.getByTestId('activity-row-sess-1-status-bar-label')).toHaveTextContent('Queued...');
      expect(screen.getByTestId('activity-row-sess-1-status-bar-queued')).toBeTruthy();
      expect(screen.queryByTestId('activity-row-sess-1-status-bar-spinner')).toBeNull();
      expect(screen.getByTestId('activity-row-sess-1-snippet')).toHaveTextContent(DESCRIPTION);
      expect(screen.queryByTestId('activity-row-sess-1-status')).toBeNull();
    });

    /**
     * The control that keeps the test above honest: the SAME idle entry as
     * RUNNING keeps the envelope, the wait time and its usage, so none of what
     * the queued test removed can be coming from the idle state itself.
     */
    it('leaves the same idle entry, running, with its envelope, wait time and no status bar', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      useActivityStore
        .getState()
        .applySnapshot(
          'sess-1',
          'task-1',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: { kind: 'idle', since: Date.now() - 12 * MINUTE } }, sessionStatus: 'running' }),
        );

      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-1-status')).toBeTruthy();
      expect(screen.getByTestId('activity-row-sess-1-wait')).toHaveTextContent('12m');
      expect(screen.queryByTestId('activity-row-sess-1-status-bar')).toBeNull();
      jest.useRealTimers();
    });

    it('draws a paused session with "Paused" in the footer and no envelope or wait time', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      useActivityStore
        .getState()
        .applySnapshot(
          'sess-1',
          'task-1',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: { kind: 'idle', since: Date.now() - 12 * MINUTE } }, sessionStatus: 'suspended' }),
        );

      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-1-status-bar-label')).toHaveTextContent('Paused');
      expect(screen.queryByTestId('activity-row-sess-1-status')).toBeNull();
      expect(screen.queryByTestId('activity-row-sess-1-wait')).toBeNull();
      jest.useRealTimers();
    });

    /**
     * A queued session cancelled out of the queue keeps its stale 'queued'
     * status (the store's retirement excludes session-ended on purpose), so
     * reading `sessionStatus` before the end would keep saying "Queued..." for
     * a session that is over. The end wins, as the desktop's label does.
     */
    it('stops saying "Queued..." once a queued session ends', async () => {
      useActivityStore
        .getState()
        .applySnapshot(
          'sess-1',
          'task-1',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'queued' }),
        );
      await renderHome();
      await act(async () => {});
      expect(screen.getByTestId('activity-row-sess-1-status-bar-label')).toHaveTextContent('Queued...');

      await act(() => {
        pushRespawnEnded(null);
      });

      expect(screen.queryByTestId('activity-row-sess-1-status-bar')).toBeNull();
      expect(screen.queryByTestId('activity-row-sess-1-status')).toBeNull();
    });
  });

  /**
   * Protocol 0.16.0's sessionless rows. A desktop pause clears the task's
   * `session_id` and the phone keeps no stream on it, yet the desktop keeps the
   * task in the `'sessions'` board with `resumable: true` so the feed can draw a
   * lasting Paused card; a first start is kept the same way while its label is
   * in flight. With no activity entry to build a row from, the board row is it.
   */
  describe('sessionless task rows (protocol 0.16.0)', () => {
    function makeTaskOneSessionless(overrides: Partial<BoardTaskWire>): void {
      useActivityStore.getState().reset();
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-1': {
              ...board,
              tasksById: { 'task-1': { ...board.tasksById['task-1'], session_id: null, description: 'Rotate the signing keys.', ...overrides } },
            },
          },
        };
      });
    }

    it('draws a desktop-paused task as a Paused card that opens the session screen and the hub', async () => {
      makeTaskOneSessionless({ resumable: true });
      await renderHome();

      expect(screen.getByTestId('section-header-paused')).toBeTruthy();
      expect(screen.getByTestId('task-row-task-1-status-bar-label')).toHaveTextContent('Paused');
      expect(screen.getByTestId('task-row-task-1-snippet')).toHaveTextContent('Rotate the signing keys.');
      expect(screen.queryByTestId('task-row-task-1-status')).toBeNull();

      await fireEvent.press(screen.getByTestId('task-row-task-1'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/task/[taskId]', params: { taskId: 'task-1', projectId: 'project-1' } });

      await fireEvent(screen.getByTestId('task-row-task-1'), 'longPress');
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/task-actions', params: { taskId: 'task-1', projectId: 'project-1' } });
    });

    /**
     * The paused card is the commonest way into a task the resume on open
     * (protocol 0.28.0) applies to, so the tap records an open for it. The
     * long press opens the hub, which is not an open of the session screen.
     *
     * Mutation: dropping `noteTaskOpened(task.id)` from SessionlessTaskRow's
     * openTask.
     */
    /**
     * Mutation seen failing: dropping `priorityLevel=` from SessionlessTaskRow's
     * TaskCard in TriageHomeScreen.tsx leaves no `-priority` meter on the card.
     */
    it('draws the task priority meter on a Paused card with no session (protocol 0.28.0, kangentic #1160)', async () => {
      makeTaskOneSessionless({ resumable: true, priority: 4 });
      seedTaskOnePriority();
      await renderHome();

      const meter = screen.getByTestId('task-row-task-1-priority');
      expect(meter.props.accessibilityLabel).toBe('Priority: Urgent');
    });

    /**
     * Mutation seen failing: dropping `showPriority=` / `showLabels=` from
     * SessionlessTaskRow's TaskCard left the meter and the labels on the card.
     */
    it('hides the meter and the labels on a Paused card with no session when the board turns them off (protocol 0.29.0)', async () => {
      makeTaskOneSessionless({ resumable: true, priority: 4, labels: ['backend'] });
      seedTaskOnePriority();
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': { ...state.boardsByProjectId['project-1'], showTaskPriority: false, showTaskLabels: false },
        },
      }));
      await renderHome();

      expect(screen.getByTestId('task-row-task-1-title')).toBeTruthy();
      expect(screen.queryByTestId('task-row-task-1-priority')).toBeNull();
      expect(screen.queryByTestId('task-row-task-1-labels')).toBeNull();
    });

    it('reads "Paused while idle" on a Paused card the idle timeout paused (protocol 0.29.0)', async () => {
      makeTaskOneSessionless({ resumable: true, paused: true, paused_by: 'idle' });
      await renderHome();

      expect(screen.getByTestId('task-row-task-1-status-bar-label')).toHaveTextContent('Paused while idle', { exact: true });
    });

    it('records an open for the task when the Paused card is tapped, and none for its long press', async () => {
      makeTaskOneSessionless({ resumable: true });
      await renderHome();

      await fireEvent(screen.getByTestId('task-row-task-1'), 'longPress');
      expect(claimTaskOpen('task-1')).toBe(false);

      await fireEvent.press(screen.getByTestId('task-row-task-1'));
      expect(claimTaskOpen('task-1')).toBe(true);
    });

    /**
     * The card's strip draws the same whole journey a session's row does, from
     * the board row alone: To Do first, Done last, the task's own column between
     * them. seedStores gives project-1 no columns, so this seeds the board the
     * strip reads. An empty track would leave the label with no step and draw no
     * steps, and a working-columns-only one would read "step 1 of 1".
     */
    it('draws the whole journey in the strip, with the ends of the board around the task\'s column', async () => {
      makeTaskOneSessionless({ resumable: true, swimlane_id: 'p1-doing' });
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        if (board === undefined) throw new Error('seedStores did not seed project-1');
        const columns = [
          boardColumnFixture({ id: 'p1-todo', name: 'To Do', role: 'todo', position: 0 }),
          boardColumnFixture({ id: 'p1-doing', name: 'In Progress', role: null, position: 1 }),
          boardColumnFixture({ id: 'p1-done', name: 'Done', role: 'done', position: 2 }),
        ];
        return { boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...board, columns } } };
      });
      await renderHome();

      expect(screen.getByTestId('task-row-task-1')).toBeTruthy();
      expect(screen.getByTestId('task-row-task-1-column').props.accessibilityLabel).toBe('Alpha, In Progress, step 2 of 3');
      expect(screen.getByTestId('task-row-task-1-column-track').children).toHaveLength(3);
      expect(screen.getByTestId('task-row-task-1-column-step-p1-todo-done')).toBeTruthy();
      expect(screen.getByTestId('task-row-task-1-column-marker')).toBeTruthy();
      expect(screen.getByTestId('task-row-task-1-column-step-p1-done-ahead')).toBeTruthy();
    });

    /**
     * The sessionless card's band is two strips too (task #184, decision C3):
     * the project, then the workflow with only its route. A pause the phone did
     * not watch draws this card, and the workflow's tasks are the ones that
     * pause with it, so it must say so as the session's row does. The board has
     * a Review column the route skips: with the route dropped it would be drawn
     * and the track would read four steps, not three.
     *
     * Mutations seen failing, one at a time: `workflow: null` in
     * SessionlessTaskRow's strip memo ("Unable to find an element with testID:
     * task-row-task-1-column-workflow-name"), `buildJourneyTrack` without the
     * route there (the label read "step 2 of 4" where "step 2 of 3" was
     * expected), and `splitWorkflow: false` in that memo (one strip again:
     * Received "Alpha, Workflow Ship the checkout, In Progress, step 2 of 3").
     */
    it('names the project and, on its own strip, its workflow and only the route, as a session\'s row does', async () => {
      makeTaskOneSessionless({
        resumable: true,
        swimlane_id: 'p1-doing',
        workflow: workflowWireFixture({ project_id: 'project-1', route: ['p1-doing'] }),
      });
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        if (board === undefined) throw new Error('seedStores did not seed project-1');
        const columns = [
          boardColumnFixture({ id: 'p1-todo', name: 'To Do', role: 'todo', position: 0 }),
          boardColumnFixture({ id: 'p1-doing', name: 'In Progress', role: null, position: 1 }),
          boardColumnFixture({ id: 'p1-review', name: 'Review', role: null, position: 2 }),
          boardColumnFixture({ id: 'p1-done', name: 'Done', role: 'done', position: 3 }),
        ];
        return { boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...board, columns } } };
      });
      await renderHome();

      expect(screen.getByTestId('task-row-task-1-column-workflow-name')).toHaveTextContent('Ship the checkout');
      expect(screen.getByTestId('task-row-task-1-column-project')).toHaveTextContent('Alpha');
      expect(screen.getByTestId('task-row-task-1-column').props.accessibilityLabel).toBe('Alpha');
      expect(screen.getByTestId('task-row-task-1-column-workflow-strip').props.accessibilityLabel).toBe(
        'Workflow Ship the checkout, In Progress, step 2 of 3',
      );
      expect(screen.getByTestId('task-row-task-1-column-track').children).toHaveLength(3);
      expect(screen.queryByTestId('task-row-task-1-column-step-p1-review-ahead')).toBeNull();
    });

    it('draws a first start under Active with the desktop\'s own step', async () => {
      makeTaskOneSessionless({ spawn_progress: 'Creating worktree...' });
      await renderHome();

      expect(screen.getByTestId('section-header-active')).toBeTruthy();
      expect(screen.getByTestId('task-row-task-1-status-bar-label')).toHaveTextContent('Creating worktree...');
    });

    /**
     * "The filter is hiding everything" is true whenever the feed HAS rows, and
     * a sessionless task row is one with no activity entry behind it. Counting
     * sessions alone read this feed as empty and said "All quiet" over a paused
     * task the user had only hidden.
     */
    it('says the filter is hiding everything, not "All quiet", when the only rows are sessionless task rows in a hidden section', async () => {
      makeTaskOneSessionless({ resumable: true });
      useSettingsStore.setState({ hiddenTriageSections: ['Paused'] });

      await renderHome();
      await act(async () => {});

      expect(Object.keys(useActivityStore.getState().bySessionId)).toEqual([]);
      expect(screen.queryByTestId('all-quiet-empty-state')).toBeNull();
      expect(screen.getByTestId('filtered-empty-state')).toBeTruthy();
      expect(screen.queryByTestId('task-row-task-1')).toBeNull();
    });

    it('draws nothing for a sessionless task the desktop keeps no label or Resume for', async () => {
      makeTaskOneSessionless({ resumable: false, spawn_progress: null });
      await renderHome();

      expect(screen.queryByTestId('task-row-task-1')).toBeNull();
    });

    it('reads "Resuming agent..." on a resumed session that has not reported its model', async () => {
      useActivityStore
        .getState()
        .applySnapshot(
          'sess-1',
          'task-1',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'running', resuming: true, usage: null }),
        );
      await renderHome();
      await act(async () => {});

      expect(screen.getByTestId('activity-row-sess-1-status-bar-label')).toHaveTextContent('Resuming agent...');
    });
  });

  /**
   * Command Terminals on the feed (protocol 0.20.0, task #113): a terminal
   * sits beside the task agents in the same sections, as a card of its own.
   * The card's own contract (tones, body, wait) is in CommandTerminalRow.test.tsx;
   * what is asserted HERE is the assembly only the feed can break: that a
   * terminal's activity entry reaches the terminal card rather than a task
   * card, in the right section, and that its taps carry the terminal's own
   * ids.
   */
  describe('Command Terminal cards', () => {
    function seedIdleTerminal(overrides: { named?: boolean; name?: string } = {}): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        if (board === undefined) return state;
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-1': {
              ...board,
              commandTerminals: [
                {
                  sessionId: 'terminal-1',
                  projectId: 'project-1',
                  slot: 1,
                  name: overrides.name ?? 'Command Terminal 1',
                  named: overrides.named ?? false,
                  activity: { state: 'idle', reason: null },
                },
              ],
            },
          },
        };
      });
      useActivityStore.getState().registerCommandTerminal('terminal-1', 'project-1');
      // Idle since ten minutes ago: only an idle reason with a real `since` can
      // tell an activity line that prints a duration ("Idle for 10m") from one
      // that does not, and the band already shows the wait.
      useActivityStore
        .getState()
        .applySnapshot(
          'terminal-1',
          '',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: { kind: 'idle', since: Date.now() - 10 * 60_000 } } }),
        );
    }

    it('draws a listed terminal as its own card, pill and needs-you mark included, beside the task cards', async () => {
      seedIdleTerminal();
      await renderHome();

      expect(screen.getByTestId('terminal-row-terminal-1')).toBeTruthy();
      // A terminal is never drawn as a task card.
      expect(screen.queryByTestId('activity-row-terminal-1')).toBeNull();
      // The pill is on every terminal card, named or not.
      expect(screen.getByTestId('terminal-row-terminal-1-pill')).toBeTruthy();
      expect(screen.getByTestId('terminal-row-terminal-1-name')).toHaveTextContent('Command Terminal 1');
      expect(screen.getByTestId('terminal-row-terminal-1-mark-needs-you')).toBeTruthy();
      // Without a duration: the band shows the wait.
      expect(screen.getByTestId('terminal-row-terminal-1-snippet')).toHaveTextContent(/^Idle$/);
      // The task agent's card is still there.
      expect(screen.getByTestId('activity-row-sess-1')).toBeTruthy();
    });

    it('keeps the pill on a terminal the desktop has named', async () => {
      seedIdleTerminal({ named: true, name: 'Fix the flaky login test' });
      await renderHome();

      expect(screen.getByTestId('terminal-row-terminal-1-pill')).toBeTruthy();
      expect(screen.getByTestId('terminal-row-terminal-1-name')).toHaveTextContent('Fix the flaky login test');
    });

    it('opens the terminal on a tap and its actions on a long press, with the terminal\'s own ids', async () => {
      seedIdleTerminal();
      await renderHome();

      await fireEvent.press(screen.getByTestId('terminal-row-terminal-1'));
      expect(mockPush).toHaveBeenLastCalledWith({
        pathname: '/command-terminal',
        params: { sessionId: 'terminal-1', projectId: 'project-1' },
      });

      await fireEvent(screen.getByTestId('terminal-row-terminal-1'), 'longPress');
      expect(mockPush).toHaveBeenLastCalledWith({
        pathname: '/command-terminal-actions',
        params: { sessionId: 'terminal-1', projectId: 'project-1' },
      });
      expect(mockPush).toHaveBeenCalledTimes(2);
    });
  });
});
