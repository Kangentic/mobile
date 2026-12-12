import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { BoardTaskWire } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { SESSION_SWAP_QUIET_MS, SessionScreen } from '@/screens/task/SessionScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useResumeStore } from '@/state/resumeStore';
import { useSettingsStore } from '@/state/settingsStore';
import { boardColumnFixture, boardTaskFixture, streamSnapshotFixture } from '@/devsupport/desktopFixtures';
import { closeSessionScreen, openSessionScreen, resumeTaskOnOpen, resumeTaskSession } from '@/connection/actions';
import { useChannelStore } from '@/state/channelStore';
import { noteTaskOpened, resetTaskOpenIntentForTests } from '@/navigation/taskOpenIntent';
import {
  getOpenNotificationSurfaces,
  subscribeToOpenedNotificationSurfaces,
  type NotificationSurface,
} from '@/notifications/notificationSignals';
import { workflowWireFixture } from '../helpers/workflows';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn(), canGoBack: jest.fn(() => true) };
// Whether the screen is the focused route. Focused by default (the beforeEach
// blocks reset it), so a test that never touches it sees the screen as it always
// was: focused for its whole life. `mockSetFocused` is the test's stand-in for a
// route being pushed over the session (false) and popped off again (true).
let mockIsFocused = true;
const mockFocusListeners = new Set<() => void>();
function mockSetFocused(nextFocused: boolean): void {
  mockIsFocused = nextFocused;
  mockFocusListeners.forEach((listener) => listener());
}
jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  return {
    useLocalSearchParams: () => ({ taskId: 'task-1', sessionId: 'sess-1', projectId: 'project-1', mode: 'terminal' }),
    useRouter: () => mockRouter,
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

jest.mock('@/connection/actions', () => ({
  openSessionScreen: jest.fn(),
  closeSessionScreen: jest.fn(),
  moveTaskOptimistic: jest.fn().mockResolvedValue(undefined),
  loadArchivedTasks: jest.fn().mockResolvedValue(undefined),
  setDiffWatch: jest.fn(),
  resumeTaskSession: jest.fn().mockResolvedValue({ phase: 'resuming', startedAt: 0, origin: 'button' }),
  resumeTaskOnOpen: jest.fn().mockResolvedValue(undefined),
}));

// The panes are heavy and beside the point: this suite is about what the
// terminal lens and the footer show for a paused session. The label is what the
// screen hands Chat: the session it reads, and its no-session line (`default`
// when the screen leaves ConversationTab's own).
jest.mock('@/screens/task/ChatPane', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    ChatPane: (props: { sessionId: string | null; emptyMessage?: string }) => (
      <View testID="stub-chat-pane" accessibilityLabel={`session=${props.sessionId ?? 'none'} empty=${props.emptyMessage ?? 'default'}`} />
    ),
  };
});
jest.mock('@/screens/task/ChangesTab', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return { __esModule: true, ChangesTab: () => <View testID="stub-changes-tab" /> };
});
jest.mock('@/screens/task/TerminalTab', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    // Records `fitLayoutIsReference` (always passed as a boolean by the screen) so the
    // terminal lens's half of the paused layout is visible here.
    TerminalTab: (props: { fitLayoutIsReference?: boolean }) => (
      <View testID="stub-terminal-tab" accessibilityValue={{ text: `fit-layout-is-reference-${String(props.fitLayoutIsReference)}` }} />
    ),
  };
});
// Records whether the quick keys show, so the footer's half of the paused layout is visible here:
// hidden by `quickKeysHidden` (the Resume panel) or by `switcherOnly` (a wait with no live PTY).
// Also records the footer's `notice` (as the hint), and carries Chat and Terminal buttons standing
// in for the switcher, since the route pins the terminal lens. The label is the footer's whole
// binding in one string (lens, the session it is bound to, the held session its composer sends to,
// and the two flags that hold it inert or down to the switcher), kept off `accessibilityValue` so
// the keys-hidden reads above are untouched. `session=` and `composer=` are separate on purpose:
// that the held id never becomes the binding can only be asserted with the two apart.
jest.mock('@/screens/task/SessionInputBar', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { Pressable, View } = require('react-native');
  return {
    __esModule: true,
    SessionInputBar: (props: {
      sessionId: string | null;
      composerSessionId?: string | null;
      mode: 'terminal' | 'chat' | 'changes';
      suspended?: boolean;
      quickKeysHidden?: boolean;
      switcherOnly?: boolean;
      notice?: string | null;
      onModeChange: (mode: 'terminal' | 'chat' | 'changes') => void;
    }) => (
      <View
        testID="stub-session-input-bar"
        accessibilityLabel={`mode=${props.mode} session=${props.sessionId ?? 'none'} composer=${props.composerSessionId ?? 'none'} suspended=${String(props.suspended === true)} switcherOnly=${String(props.switcherOnly === true)}`}
        accessibilityValue={{ text: props.quickKeysHidden === true || props.switcherOnly === true ? 'keys-hidden' : 'keys-shown' }}
        accessibilityHint={props.notice ?? undefined}
      >
        <Pressable testID="stub-mode-chat" onPress={() => props.onModeChange('chat')} />
        <Pressable testID="stub-mode-terminal" onPress={() => props.onModeChange('terminal')} />
      </View>
    ),
  };
});

const resumeTaskSessionMock = resumeTaskSession as jest.Mock;
const resumeTaskOnOpenMock = resumeTaskOnOpen as jest.Mock;
const openSessionScreenMock = openSessionScreen as jest.Mock;
const closeSessionScreenMock = closeSessionScreen as jest.Mock;

/**
 * `sessionId: null` is the board's report once the desktop has paused the
 * task: it clears the task's `session_id`. `resumable` is the board row's
 * Resume gate (protocol 0.16.0), `paused` its own word for a paused task
 * (protocol 0.17.0), `pausedSessionId` the session it names for held chat
 * (protocol 0.27.0, null on an older desktop), `spawnProgress` its preparing
 * label, and `workflow` the workflow the task belongs to (protocol 0.21.0).
 */
function seedBoard({
  sessionId = 'sess-1',
  resumable = false,
  paused = false,
  pausedSessionId = null,
  spawnProgress = null,
  workflow = null,
  snapshotAt = 0,
  resumeOnOpenOffered = false,
  queuePlace = null,
  startBlockedReason = null,
  pausedBy = null,
}: {
  sessionId?: string | null;
  resumable?: boolean;
  paused?: boolean;
  pausedSessionId?: string | null;
  spawnProgress?: string | null;
  workflow?: BoardTaskWire['workflow'];
  snapshotAt?: number;
  resumeOnOpenOffered?: boolean;
  queuePlace?: BoardTaskWire['queue_place'];
  startBlockedReason?: BoardTaskWire['start_blocked_reason'];
  pausedBy?: BoardTaskWire['paused_by'];
} = {}): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [boardColumnFixture(), boardColumnFixture({ id: 'lane-review', name: 'Code Review', role: null, position: 1 })],
        tasksById: {
          'task-1': boardTaskFixture({
            id: 'task-1',
            session_id: sessionId,
            swimlane_id: 'lane-review',
            resumable,
            paused,
            paused_session_id: pausedSessionId,
            spawn_progress: spawnProgress,
            workflow,
            queue_place: queuePlace,
            start_blocked_reason: startBlockedReason,
            paused_by: pausedBy,
          }),
        },
        snapshotAt,
        showTicketNumbers: true,
        showTaskPriority: true,
        showTaskLabels: true,
        showTaskPullRequests: true,
        showTaskArtifacts: true,
        showTaskIssues: true,
        view: 'full',
        taskCountsByColumnId: {},
        commandTerminals: [],
        commandTerminalsOffered: false,
        earlierConversationsOffered: false,
        resumeOnOpenOffered,
        pullRequestChecksOffered: false,
        attachmentsOffered: false,
        priorities: null,
      },
    },
    pendingMoves: [],
  });
}

/**
 * A paused session the screen holds a stream on, as a 0.16.0 desktop reports
 * it: the board row still names it and carries the authoritative `resumable`
 * (the idle-timeout suspend's shape), and the subscribe snapshot carries the
 * stream's copy.
 */
function seedPausedSession({ resumable, workflow = null }: { resumable: boolean; workflow?: BoardTaskWire['workflow'] }): void {
  seedBoard({ resumable, workflow });
  useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
  useActivityStore
    .getState()
    .applySnapshot(
      'sess-1',
      'task-1',
      'project-1',
      streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'suspended', resumable }),
    );
}

async function renderSessionScreen(): Promise<void> {
  await render(
    <ThemeProvider>
      <SessionScreen />
    </ThemeProvider>,
  );
}

describe('SessionScreen Resume (a paused session)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsFocused = true;
    mockFocusListeners.clear();
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useResumeStore.setState({ byTaskId: {} });
    // A lens switch is remembered per task; without this, one test's switch
    // would mount every later test on that lens.
    useSettingsStore.setState({ preferredSessionLensByTaskId: {} });
    seedBoard();
  });

  it('shows the desktop\'s Resume session button in place of the terminal, and drops the quick keys', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();

    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    expect(screen.getByText('Resume session')).toBeTruthy();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'keys-hidden' });

    await act(async () => {
      await fireEvent.press(screen.getByTestId('session-resume-button'));
    });
    expect(resumeTaskSessionMock).toHaveBeenCalledWith('task-1', 'project-1');
  });

  /**
   * The gate. A desktop that does not mark the session resumable answers
   * `start-session` by re-running the column's automations, so there the
   * phone offers no Resume at all, on any surface, rather than a different one.
   */
  it('offers no Resume for a paused session the desktop does not mark resumable', async () => {
    seedPausedSession({ resumable: false });
    await renderSessionScreen();

    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(screen.queryByTestId('task-header-resume')).toBeNull();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'keys-shown' });
  });

  /**
   * Protocol 0.21.0. The desktop refuses to resume ONE task of a paused
   * workflow, so the panel the screen draws for such a task holds View workflow
   * in place of Resume (design screen 5). The hook and the panel are pinned on
   * their own (useResumeOffer, ResumePanel); this is the screen's wiring of the
   * two: that the panel is shown at all when the hook offers no Resume, and that
   * the hook's `pausedWorkflow` reaches it. The workflow's home project is
   * deliberately not the screen's, so a push that carried the route's own
   * project would not pass.
   *
   * Mutations seen failing: `resumePanelShown = resumeOffer.offered &&
   * projectId !== null` (the gate without `|| resumeOffer.pausedWorkflow !==
   * null`): the panel itself vanished ("Unable to find an element with testID:
   * session-resume-panel", keys-shown in the dump). And `<ResumePanel>` without
   * its `pausedWorkflow` prop: the Resume button drew in the panel ("expect(
   * received).toBeNull()" on `session-resume-button`).
   */
  it('shows View workflow in the panel, not Resume, for a task of a paused workflow, and opens it on its home project', async () => {
    seedPausedSession({
      resumable: true,
      workflow: workflowWireFixture({ id: 'workflow-9', project_id: 'project-home', state: 'paused' }),
    });
    await renderSessionScreen();

    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    expect(screen.queryByTestId('session-resume-button')).toBeNull();
    expect(screen.getByTestId('session-view-workflow')).toBeTruthy();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'keys-hidden' });

    await fireEvent.press(screen.getByTestId('session-view-workflow'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/workflow',
      params: { workflowId: 'workflow-9', projectId: 'project-home' },
    });
    expect(resumeTaskSessionMock).not.toHaveBeenCalled();
  });

  /**
   * Protocol 0.25.0 (kangentic #923). A HELD task (its own automations paused)
   * is left alone by the workflow's Pause and Resume, so the panel keeps its own
   * Resume session instead of sending the person to a workflow whose Resume
   * would not bring it back. Both surfaces read the one hook: the panel and the
   * header's Resume.
   *
   * Mutation seen failing: dropping `&& !held` from `pausedWorkflow` in
   * useResumeOffer: the panel drew View workflow and no Resume session.
   */
  it('keeps Resume session, with no View workflow, for a held task of a paused workflow', async () => {
    seedPausedSession({
      resumable: true,
      workflow: workflowWireFixture({ id: 'workflow-9', project_id: 'project-home', state: 'paused' }),
    });
    const board = useBoardStore.getState().boardsByProjectId['project-1'];
    useBoardStore.setState({
      boardsByProjectId: {
        'project-1': { ...board, tasksById: { 'task-1': { ...board.tasksById['task-1'], automations_disabled: true } } },
      },
    });
    await renderSessionScreen();

    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    expect(screen.queryByTestId('session-view-workflow')).toBeNull();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('session-resume-button'));
    });
    expect(resumeTaskSessionMock).toHaveBeenCalledWith('task-1', 'project-1');
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('reads "Resuming agent..." with a spinner, and takes no second tap, while the resume runs', async () => {
    seedPausedSession({ resumable: true });
    useResumeStore.getState().markResuming('task-1', Date.now(), 'button');
    await renderSessionScreen();

    expect(screen.getByText('Resuming agent...')).toBeTruthy();
    expect(screen.getByTestId('session-resume-spinner')).toBeTruthy();
    expect(screen.getByTestId('session-resume-button').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  });

  it.each([
    ['the desktop\'s failure line when no reason came back', null, 'Session could not be resumed.'],
    ['the desktop\'s own refusal text when it sent one', 'Cannot resume a task in To Do', 'Cannot resume a task in To Do'],
  ])('shows %s under a live button after a failed resume', async (_case, message, expected) => {
    seedPausedSession({ resumable: true });
    useResumeStore.getState().markFailed('task-1', message);
    await renderSessionScreen();

    expect(screen.getByTestId('session-resume-error').props.children).toBe(expected);
    expect(screen.getByText('Resume session')).toBeTruthy();
    expect(screen.getByTestId('session-resume-button').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
  });

  /**
   * A desktop resume never revives the paused session: it ends it, with the
   * desktop's resume label, and binds a successor. The label reads as
   * preparing, never as paused, so the panel gives way - but the attempt runs
   * ON through the label. The desktop reports a failed spawn only by clearing
   * that label with nothing bound, and an attempt dropped at the label could
   * not be failed then: it handed back a fresh Resume button and no error.
   */
  it('gives way, and keeps the attempt running, when the paused session ends into its resume', async () => {
    seedPausedSession({ resumable: true });
    useResumeStore.getState().markResuming('task-1', Date.now(), 'button');
    await renderSessionScreen();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();

    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'session-ended', intentional: true, spawnProgressLabel: 'Resuming session...' },
      });
    });

    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(useResumeStore.getState().byTaskId['task-1']?.phase).toBe('resuming');
  });

  /** Once a session holds the task the attempt is over, whichever lens is showing. */
  it('ends a running attempt once the task reads as running', async () => {
    seedPausedSession({ resumable: true });
    useResumeStore.getState().markResuming('task-1', Date.now(), 'button');
    await renderSessionScreen();

    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'status', status: 'running', resuming: true, resumable: false },
      });
    });

    expect(useResumeStore.getState().byTaskId['task-1']).toBeUndefined();
  });

  /**
   * The terminal lens shows a failed Resume's line in its panel; the other
   * lenses carry it in the footer. A Resume pressed from the header while on
   * Chat used to fail with nothing on screen but the play button coming back.
   */
  it('carries a failed Resume\'s line in the footer off the terminal lens, and only there', async () => {
    seedPausedSession({ resumable: true });
    useResumeStore.getState().markFailed('task-1', null);
    await renderSessionScreen();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityHint).toBeUndefined();

    await fireEvent.press(screen.getByTestId('stub-mode-chat'));

    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityHint).toBe('Session could not be resumed.');
  });

  /**
   * A FAILED attempt clears the same way as a resuming one, so its error line
   * cannot resurface under a fresh Resume button the next time the task
   * pauses (resumed from the desktop meanwhile, say). The attempt is read back
   * from the store: the panel is gone either way, so only the store shows
   * whether it was cleared or merely hidden.
   */
  it.each([
    [
      'the paused session ends into its resume',
      (): void => {
        useActivityStore.getState().applyActivityEvent({
          kind: 'activity',
          sessionId: 'sess-1',
          taskId: 'task-1',
          payload: { type: 'session-ended', intentional: true, spawnProgressLabel: 'Resuming session...' },
        });
      },
    ],
    [
      'the session reports running again',
      (): void => {
        useActivityStore
          .getState()
          .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'running' }));
      },
    ],
  ])('clears a FAILED attempt once %s, so its error cannot resurface under a later pause', async (_case, leavePaused) => {
    seedPausedSession({ resumable: true });
    useResumeStore.getState().markFailed('task-1', 'Cannot resume a task in To Do');
    await renderSessionScreen();
    // Held, and drawn, for as long as the session stays paused.
    expect(screen.getByTestId('session-resume-error')).toBeTruthy();
    expect(useResumeStore.getState().byTaskId['task-1']).toEqual({ phase: 'failed', message: 'Cannot resume a task in To Do' });

    await act(() => {
      leavePaused();
    });

    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(useResumeStore.getState().byTaskId['task-1']).toBeUndefined();
  });

  /**
   * The Resume panel takes the terminal lens's place for a paused session, so
   * the swap veil yields to it: a veil over the panel would swallow the Resume
   * tap. The desktop's pause clears the task's session_id (keeping the task
   * on the board with `resumable: true`), which this screen reads as the
   * session going away and opens its quiet window; the board row still offers
   * Resume, so the panel stays. The window opens on the board's word alone here.
   */
  it('yields the swap veil to the Resume panel while the quiet window is open on a paused session', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();

    await act(() => {
      seedBoard({ sessionId: null, resumable: true });
    });

    // The veil first: a veil that covers the panel also hides it from the
    // accessibility tree, so asserting the panel first would fail with "not
    // found" rather than naming the veil.
    expect(screen.queryByTestId('session-swap-veil')).toBeNull();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();

    // Control: the quiet window really is open. Once the board no longer
    // offers Resume (the task moved to Done, say), the same open window shows
    // its veil - and the stream's stale copy of the flag does not outvote it.
    await act(() => {
      seedBoard({ sessionId: null, resumable: false });
    });
    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(screen.getByTestId('session-swap-veil')).toBeTruthy();
  });

  /**
   * A desktop pause leaves the phone NO stream on the paused session, so a
   * screen opened onto the task afterwards (from the feed's Paused card, say)
   * has no session at all: the board row alone draws the panel.
   */
  it('shows the Resume panel for a desktop-paused task the screen holds no session for', async () => {
    seedBoard({ sessionId: null, resumable: true });
    await renderSessionScreen();

    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    await act(async () => {
      await fireEvent.press(screen.getByTestId('session-resume-button'));
    });
    expect(resumeTaskSessionMock).toHaveBeenCalledWith('task-1', 'project-1');
  });

  /**
   * The desktop task view's launch overlay. Tapped from a screen that never
   * bound a session, Resume's panel goes the moment the desktop labels the
   * task "Resuming session..." - and with no ended session to key on, the
   * quiet window cannot cover the pane. The waiting veil does, until the
   * resumed session binds.
   */
  it('covers the pane with the waiting veil from the resume\'s label until a session binds', async () => {
    seedBoard({ sessionId: null, resumable: true });
    await renderSessionScreen();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    expect(screen.queryByTestId('session-swap-veil')).toBeNull();

    await act(() => {
      seedBoard({ sessionId: null, resumable: true, spawnProgress: 'Resuming session...' });
    });
    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(screen.getByTestId('session-swap-veil')).toBeTruthy();

    await act(() => {
      seedBoard({ sessionId: 'sess-2' });
    });
    expect(screen.queryByTestId('session-swap-veil')).toBeNull();
  });

  /**
   * The launch face is the TERMINAL lens's waiting face: the veil stands in for
   * a pane that has nothing to show yet. Chat has its own empty state and Changes
   * its own list, so neither is covered, though all three share the footer, which
   * drops to the switcher alone because there is no live PTY to send keys or
   * messages to.
   */
  it('leaves the Chat lens uncovered while the resume is labelled, with the footer down to the switcher', async () => {
    seedBoard({ sessionId: null, resumable: true });
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));

    await act(() => {
      seedBoard({ sessionId: null, resumable: true, spawnProgress: 'Resuming session...' });
    });

    // The veil first: a veil over the pane also hides the pane from the
    // accessibility tree, so asserting the pane first would fail with "not found"
    // rather than naming the veil.
    expect(screen.queryByTestId('session-swap-veil')).toBeNull();
    expect(screen.queryByTestId('session-swap-veil-empty')).toBeNull();
    expect(screen.getByTestId('stub-chat-pane')).toBeTruthy();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'keys-hidden' });
  });

  /**
   * The same launch face for a screen BOUND to the paused session: the
   * idle-timeout suspend keeps `session_id` on the paused row, so the phone
   * holds a stream on it. When the resume's label lands the panel goes, and
   * nothing has ended yet for the quiet window to open on, so without this the
   * user watched the raw paused frame, quick keys live against a session with
   * no PTY, for the whole of the desktop's git phase.
   */
  it('covers a bound paused session with the cleared waiting veil while its resume is labelled', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();

    await act(() => {
      seedBoard({ sessionId: 'sess-1', resumable: true, spawnProgress: 'Resuming session...' });
    });

    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'keys-hidden' });
  });

  /**
   * The hand-over: the paused row's feed ends (naming its successor) under a
   * pane the launch face has already cleared. The quiet window that opens on
   * that end must open cleared too, never putting the dead frame back between
   * the label and the successor's paint.
   */
  it('keeps the pane cleared when the labelled paused session ends into its successor', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();
    await act(() => {
      seedBoard({ sessionId: 'sess-1', resumable: true, spawnProgress: 'Resuming session...' });
    });

    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'session-ended', intentional: true, spawnProgressLabel: 'Resuming session...', successorSessionId: 'sess-2' },
      });
    });
    expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();

    await act(() => {
      seedBoard({ sessionId: 'sess-2' });
    });
    expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();
  });

  it('gives the paused frame and its Resume back when the label goes with no resume', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();
    await act(() => {
      seedBoard({ sessionId: 'sess-1', resumable: true, spawnProgress: 'Resuming session...' });
    });

    await act(() => {
      seedBoard({ sessionId: 'sess-1', resumable: true });
    });

    expect(screen.queryByTestId('session-swap-veil')).toBeNull();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
  });

  /**
   * The launch face remembers which bound session it cleared the pane over, so
   * that session's end opens the quiet window already cleared (the hand-over
   * above). That memory has to go when the resume FAILS: the label clears, the
   * row still names the parked session and it still reads suspended, so its
   * frame is back on screen. A LATER end of that same session (a Stop, say) is
   * an ordinary end, and its window opens on the dimmed last frame like any
   * other, never on the cleared waiting face a flag left over from the failed
   * resume would give it.
   */
  it('opens a later end of the session on the dimmed frame, not cleared, once a resume of it has failed', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();
    await act(() => {
      seedBoard({ sessionId: 'sess-1', resumable: true, spawnProgress: 'Resuming session...' });
    });
    // The control: the launch face really did clear the pane over this session.
    expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();

    await act(() => {
      seedBoard({ sessionId: 'sess-1', resumable: true });
    });
    expect(screen.queryByTestId('session-swap-veil')).toBeNull();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();

    // A Stop: an unlabelled end, and the desktop clears the session and offers no Resume.
    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'session-ended', intentional: true },
      });
      seedBoard({ sessionId: null, resumable: false });
    });

    // The veil first: the quiet window really is open.
    expect(screen.getByTestId('session-swap-veil')).toBeTruthy();
    expect(screen.queryByTestId('session-swap-veil-empty')).toBeNull();
  });

  /**
   * The other order of the hand-over. The board binds the successor (and clears
   * the label in the same write) BEFORE the paused session's own end arrives.
   * The screen follows the board to the successor at once, so the old session is
   * no longer the one it is bound to: its late end opens no quiet window here at
   * all, cleared or otherwise, and the old frame is never drawn again.
   * What this pins is that nothing veils or offers Resume over the successor's
   * pane; the window that keeps the old frame off screen is the one the
   * hand-over test above covers.
   */
  it('draws no veil and no Resume when the board binds the successor before the old session\'s end arrives', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();
    await act(() => {
      seedBoard({ sessionId: 'sess-1', resumable: true, spawnProgress: 'Resuming session...' });
    });
    expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();

    await act(() => {
      seedBoard({ sessionId: 'sess-2' });
    });
    expect(screen.queryByTestId('session-swap-veil')).toBeNull();

    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'session-ended', intentional: true, spawnProgressLabel: 'Resuming session...', successorSessionId: 'sess-2' },
      });
    });

    expect(screen.queryByTestId('session-swap-veil')).toBeNull();
    expect(screen.queryByTestId('session-swap-veil-empty')).toBeNull();
    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
  });

  /**
   * The ordering the launch face's memory is kept for. The label goes because
   * the board has moved PAST the paused session without naming a successor the
   * screen can bind (here the task drops out of the `'sessions'` projection),
   * and the session's own end arrives a moment later. The screen is still bound
   * to it, so that end opens the window, and it must open cleared: the label's
   * going is not a resume failing, and the old frame must not come back between
   * the label and the successor's paint. The memory is therefore dropped only
   * while the row still names the session and it still reads suspended (the
   * failed-resume test above), never merely because the launch face went away.
   */
  it('keeps the window cleared when the board moves past the session before its end arrives', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();
    await act(() => {
      seedBoard({ sessionId: 'sess-1', resumable: true, spawnProgress: 'Resuming session...' });
    });
    expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();

    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          ...state.boardsByProjectId,
          'project-1': { ...state.boardsByProjectId['project-1'], tasksById: {} },
        },
      }));
    });
    // Between the label going and the end arriving the pane is the paused frame again.
    expect(screen.queryByTestId('session-swap-veil')).toBeNull();

    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'session-ended', intentional: true, spawnProgressLabel: 'Resuming session...', successorSessionId: 'sess-2' },
      });
    });

    expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();
  });

  /**
   * The terminal mirror's fit-to-height button and its reference cell read the
   * pane's height as "the height the lens is read at". The Resume panel drops
   * the quick-key row, so the pane is TALLER than that: a fit taken there would
   * pin a cell no ordinary session ever uses. The pane says so by not being a
   * fit reference while the panel shows, and is one again as soon as it goes.
   */
  it('tells the terminal its pane is not a fit reference while the Resume panel shows, and again once it is gone', async () => {
    seedPausedSession({ resumable: true });
    await renderSessionScreen();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();

    expect(screen.getByTestId('stub-terminal-tab').props.accessibilityValue).toEqual({ text: 'fit-layout-is-reference-false' });

    await act(() => {
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'running' }));
    });

    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(screen.getByTestId('stub-terminal-tab').props.accessibilityValue).toEqual({ text: 'fit-layout-is-reference-true' });
  });

  it('keeps the terminal pane a fit reference when no Resume panel shows (a paused session the desktop does not mark resumable)', async () => {
    seedPausedSession({ resumable: false });
    await renderSessionScreen();

    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(screen.getByTestId('stub-terminal-tab').props.accessibilityValue).toEqual({ text: 'fit-layout-is-reference-true' });
  });

  it('shows no Resume for a running session', async () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'running' }));
    useActivityStore.setState((state) => ({
      bySessionId: { ...state.bySessionId, 'sess-1': { ...state.bySessionId['sess-1'], resumable: true } },
    }));
    await renderSessionScreen();

    expect(screen.queryByTestId('session-resume-panel')).toBeNull();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'keys-shown' });
  });
});

/**
 * Chat on a paused task (protocol 0.26.0, named by 0.27.0). The desktop HOLDS a
 * message sent to a session with no running agent for the task's next agent,
 * and the board row names that session in `paused_session_id`, so a paused
 * task's Chat composer stays LIVE on it, where it used to go inert for the
 * quiet window and then down to the switcher alone. The footer is read off the
 * SessionInputBar stub's label (the lens, the bound session, the composer's
 * held session, and the `suspended` and `switcherOnly` flags).
 *
 * The control for "live" is the same pause with nothing offered to hold it:
 * the terminal lens (the Resume panel owns it, and keys have nowhere to go), a
 * Stop (no Resume), and an older desktop's row (no session named), each of
 * which still goes inert and then switcher-only. The paused row offers Resume,
 * so the Resume panel hides the swap veil here and the footer is the only place
 * the window shows.
 */
describe('SessionScreen Chat composer on a paused task', () => {
  const LIVE_ON_SESS_1 = 'mode=chat session=sess-1 composer=sess-1 suspended=false switcherOnly=false';
  const INERT_ON_SESS_1 = 'mode=chat session=sess-1 composer=none suspended=true switcherOnly=false';
  const SWITCHER_ONLY_ON_SESS_1 = 'mode=chat session=sess-1 composer=none suspended=false switcherOnly=true';
  const PAUSED_LINE = 'Paused. Messages wait for the next agent.';

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsFocused = true;
    mockFocusListeners.clear();
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useResumeStore.setState({ byTaskId: {} });
    useSettingsStore.setState({ preferredSessionLensByTaskId: {} });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function footerLabel(): string {
    return String(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel);
  }

  /** What the screen hands the Chat pane: `includeHiddenElements`, since the terminal lens hides it. */
  function chatPaneLabel(): string {
    return String(screen.getByTestId('stub-chat-pane', { includeHiddenElements: true }).props.accessibilityLabel);
  }

  /** A task with a live agent, the way a screen opened on a running session holds it. */
  function seedLiveSession(): void {
    seedBoard({ sessionId: 'sess-1' });
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'running' }));
  }

  /**
   * The desktop ends the bound session with no step, and the board stops
   * naming it. `resumable: true` is a PAUSE (the row also reads `paused`,
   * protocol 0.17.0, and names the session in `paused_session_id`, 0.27.0, in
   * the same update, since the desktop reads all three off one registry scan);
   * `false` is a Stop, which offers no Resume. `pausedSessionId: null` is that
   * pause on an older desktop.
   */
  function endBoundSession({
    resumable,
    pausedSessionId = resumable ? 'sess-1' : null,
  }: {
    resumable: boolean;
    pausedSessionId?: string | null;
  }): void {
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: 'sess-1',
      taskId: 'task-1',
      payload: { type: 'session-ended', intentional: true },
    });
    seedBoard({ sessionId: null, resumable, paused: resumable, pausedSessionId });
  }

  async function passQuietDeadline(): Promise<void> {
    await act(() => {
      jest.advanceTimersByTime(SESSION_SWAP_QUIET_MS + 1);
    });
  }

  /**
   * Mutations seen failing: forcing `pausedComposerLive` to `false` in
   * SessionScreen (the quiet window's footer was `suspended=true`, where live
   * was expected), and, separately, passing `switcherOnly={footerSwitcherOnly}`
   * without the override (live in the window, then `switcherOnly=true` past the
   * deadline), so each half of the window is pinned on its own. And never
   * reading the id off the row, the trap in narrowing it through toCardTaskRow:
   * `composer=none suspended=true` where live was expected, with a green
   * typecheck, so this is what stands guard over that selector.
   */
  it('stays live on the session the desktop paused, through the quiet window and past its deadline', async () => {
    jest.useFakeTimers();
    seedLiveSession();
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));
    expect(footerLabel()).toBe('mode=chat session=sess-1 composer=none suspended=false switcherOnly=false');

    await act(() => {
      endBoundSession({ resumable: true });
    });
    expect(footerLabel()).toBe(LIVE_ON_SESS_1);

    await passQuietDeadline();
    expect(footerLabel()).toBe(LIVE_ON_SESS_1);
  });

  /**
   * Desktop v0.51.0 (protocol 0.25.0) refuses a send to a paused session and
   * sends no `paused_session_id`, and this phone ships ahead of the desktop that
   * does. So the same pause on that desktop must read as it did in v1.3.0: the
   * screen still remembers `sess-1`, and offering it is what read "Session
   * ended".
   *
   * Mutation seen failing: `pausedSessionId: rowPausedSessionId ??
   * lastBoundSessionId` in SessionScreen, the fallback this replaced
   * (`composer=sess-1 suspended=false` where the inert footer was expected).
   */
  it('keeps the inert, then switcher-only, footer for a pause on a desktop that names no session', async () => {
    jest.useFakeTimers();
    seedLiveSession();
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));

    await act(() => {
      endBoundSession({ resumable: true, pausedSessionId: null });
    });
    expect(footerLabel()).toBe(INERT_ON_SESS_1);

    await passQuietDeadline();
    expect(footerLabel()).toBe(SWITCHER_ONLY_ON_SESS_1);
  });

  /**
   * Terminal keeps today's footer: the Resume panel owns the pane and keys
   * have no live PTY. Also the control that the quiet window really opened on
   * the pause, which the Chat case above cannot show on its own (the Resume
   * panel hides the veil).
   *
   * Mutation seen failing: dropping `mode === 'chat' &&` from
   * `heldSessionId`: the terminal footer stayed live (`mode=terminal
   * session=sess-1 composer=sess-1 suspended=false switcherOnly=false` where the
   * inert one was expected).
   */
  it('keeps the terminal lens inert, then switcher-only, for the same pause', async () => {
    jest.useFakeTimers();
    seedLiveSession();
    await renderSessionScreen();
    expect(footerLabel()).toBe('mode=terminal session=sess-1 composer=none suspended=false switcherOnly=false');

    await act(() => {
      endBoundSession({ resumable: true });
    });
    expect(footerLabel()).toBe('mode=terminal session=sess-1 composer=none suspended=true switcherOnly=false');

    await passQuietDeadline();
    expect(footerLabel()).toBe('mode=terminal session=sess-1 composer=none suspended=false switcherOnly=true');
  });

  /** The composer's liveness is read off the lens each render, never latched by an earlier one. */
  it('goes live on the Chat lens and inert again on the way back to the terminal lens', async () => {
    jest.useFakeTimers();
    seedLiveSession();
    await renderSessionScreen();
    await act(() => {
      endBoundSession({ resumable: true });
    });
    expect(footerLabel()).toBe('mode=terminal session=sess-1 composer=none suspended=true switcherOnly=false');

    await fireEvent.press(screen.getByTestId('stub-mode-chat'));
    expect(footerLabel()).toBe(LIVE_ON_SESS_1);

    await fireEvent.press(screen.getByTestId('stub-mode-terminal'));
    expect(footerLabel()).toBe('mode=terminal session=sess-1 composer=none suspended=true switcherOnly=false');
  });

  /**
   * The case #133 could not reach: a screen opened on an already-paused task
   * never bound a session, so only the board row can name one. The composer
   * sends to it, and Chat says where a message goes rather than "No active
   * session", which contradicts the composer under it.
   *
   * The id is the composer's and nothing else's: the footer's `session=`, the
   * Chat pane and the stream all stay on no session at all, and Resume is still
   * on offer. Also pins that the row reads Paused, not the launch face, which
   * would take the footer down to the switcher: the terminal lens shows the
   * Resume panel with no veil.
   *
   * Mutations seen failing: handing the composer `displaySessionId` while live,
   * which is null here (`composer=none` where `composer=held-1` was expected);
   * feeding the row's id into `displaySessionId` (`session=held-1` where
   * `session=none` was expected); and passing no `emptyMessage` to the pane
   * (`empty=default`).
   */
  it('composes to the session the row names on a screen opened fresh on a paused task, and binds nothing to it', async () => {
    seedBoard({ sessionId: null, resumable: true, paused: true, pausedSessionId: 'held-1' });
    await renderSessionScreen();
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    expect(screen.queryByTestId('session-swap-veil-empty')).toBeNull();
    expect(footerLabel()).toBe('mode=terminal session=none composer=none suspended=false switcherOnly=false');

    await fireEvent.press(screen.getByTestId('stub-mode-chat'));

    expect(footerLabel()).toBe('mode=chat session=none composer=held-1 suspended=false switcherOnly=false');
    expect(chatPaneLabel()).toBe(`session=none empty=${PAUSED_LINE}`);
    expect(screen.getByTestId('task-header-resume')).toBeTruthy();
    expect(openSessionScreenMock).not.toHaveBeenCalled();
    expect(useActivityStore.getState().bySessionId['held-1']).toBeUndefined();
  });

  /**
   * The same screen on a desktop that names no session: nothing to compose to,
   * so the footer stays the switcher alone and Chat keeps its own line. The
   * route's `sess-1` is a stale param here and must not stand in for the id.
   *
   * Mutations seen failing: `displaySessionId = sessionId ?? lastBoundSessionId
   * ?? paramSessionId` in SessionScreen, which binds that stale `sess-1`
   * (`mode=chat session=sess-1 ...` where `session=none` was expected), and
   * `pausedSessionId: rowPausedSessionId ?? paramSessionId`, which aims the
   * composer at it (`composer=sess-1` where `composer=none` was expected).
   */
  it('gives a screen opened fresh on a paused task no composer when the row names no session', async () => {
    seedBoard({ sessionId: null, resumable: true, paused: true });
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));

    expect(footerLabel()).toBe('mode=chat session=none composer=none suspended=false switcherOnly=false');
    expect(chatPaneLabel()).toBe('session=none empty=default');
  });

  /**
   * A desktop restart re-registers the paused session under a new id, which
   * reaches the phone as an ordinary board update. The composer follows the
   * row; the screen stays bound to the session it last read, because the new id
   * is never a binding and that pane is the conversation the user is reading. A
   * send to the old id is refused and reads "Session ended", so it is the id
   * the composer holds that this pins, not the pane's.
   *
   * Mutation seen failing: handing the composer `displaySessionId` while live
   * (`composer=sess-1` where `composer=sess-reissued` was expected), which is the
   * stale id this task exists to stop sending to.
   */
  it('moves the composer to the id a desktop restart gives the paused session, leaving the binding where it was', async () => {
    jest.useFakeTimers();
    seedLiveSession();
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));
    await act(() => {
      endBoundSession({ resumable: true });
    });
    expect(footerLabel()).toBe(LIVE_ON_SESS_1);
    openSessionScreenMock.mockClear();

    await act(() => {
      seedBoard({ sessionId: null, resumable: true, paused: true, pausedSessionId: 'sess-reissued' });
    });

    expect(footerLabel()).toBe('mode=chat session=sess-1 composer=sess-reissued suspended=false switcherOnly=false');
    expect(chatPaneLabel()).toBe(`session=sess-1 empty=${PAUSED_LINE}`);
    expect(openSessionScreenMock).not.toHaveBeenCalled();
  });

  /**
   * The Resume's label on a screen opened fresh: the launch face owns the
   * footer, down to the switcher, and the line goes with the composer, since
   * nothing can be held for an agent already being started by this path. The
   * bound case is the labelled test below.
   */
  it('takes the composer and its line away once a fresh-opened task\'s resume is labelled', async () => {
    seedBoard({ sessionId: null, resumable: true, paused: true, pausedSessionId: 'held-1' });
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));
    expect(footerLabel()).toBe('mode=chat session=none composer=held-1 suspended=false switcherOnly=false');

    await act(() => {
      seedBoard({ sessionId: null, resumable: true, paused: true, pausedSessionId: 'held-1', spawnProgress: 'Resuming session...' });
    });

    expect(footerLabel()).toBe('mode=chat session=none composer=none suspended=false switcherOnly=true');
    expect(chatPaneLabel()).toBe('session=none empty=default');
  });

  /**
   * The launch face's OTHER source. The test above labels the ROW, which
   * `pausedComposerSessionId` already refuses (`hasSpawnLabel`), so the screen's
   * own `!launchFace` gate never decides it. Here the row carries no label at
   * all: the face comes from a labelled respawn in the activity store, which
   * `cardSessionDisplay` turns into `preparing` by itself. On a screen opened
   * fresh `displaySessionId` is null, so that respawn is the launch respawn and
   * `!launchFace` is the only thing standing between the row's `held-1` and the
   * composer.
   *
   * Mutation seen failing: dropping `&& !launchFace` from `heldSessionId` in
   * SessionScreen (`mode === 'chat' ? ...`): the footer read `composer=held-1`
   * with `switcherOnly=false` where the launch face's switcher alone was
   * expected.
   */
  it('takes the composer and its line away when a labelled respawn, not the row, is the launch face', async () => {
    seedBoard({ sessionId: null, resumable: true, paused: true, pausedSessionId: 'held-1' });
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));
    // The control: the same screen holds a composer until the respawn lands, so
    // the assertions below cannot pass by never having had one.
    expect(footerLabel()).toBe('mode=chat session=none composer=held-1 suspended=false switcherOnly=false');
    expect(chatPaneLabel()).toBe(`session=none empty=${PAUSED_LINE}`);

    await act(() => {
      useActivityStore.setState({
        respawnByTaskId: {
          'task-1': { label: 'Resuming session...', reportedAt: Date.now(), endedSessionId: 'held-1' },
        },
      });
    });

    expect(footerLabel()).toBe('mode=chat session=none composer=none suspended=false switcherOnly=true');
    expect(chatPaneLabel()).toBe('session=none empty=default');
  });

  /**
   * A Stop is an end the desktop offers no Resume for, so it holds no message,
   * and its row names no session (To Do is the same). Today's footer: inert in
   * the quiet window, the switcher alone past it.
   */
  it('keeps the inert, then switcher-only, footer for an end that is not a resumable pause', async () => {
    jest.useFakeTimers();
    seedLiveSession();
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));

    await act(() => {
      endBoundSession({ resumable: false });
    });
    expect(footerLabel()).toBe(INERT_ON_SESS_1);

    await passQuietDeadline();
    expect(footerLabel()).toBe(SWITCHER_ONLY_ON_SESS_1);
  });

  /**
   * A paused task sitting in Done: its row reads paused and names its session,
   * since the desktop derives one from the other whatever the column, but the
   * desktop refuses a hold there and offers no Resume. So naming a session is
   * not enough: `resumable` is what decides.
   *
   * Mutation seen failing: dropping the `resumable !== true` check in
   * pausedComposerSessionId: the composer went live on it (`composer=held-1`
   * where `composer=none` was expected), and a send would read as a refusal.
   */
  it('offers no composer on a paused row the desktop offers no Resume for, though it names the session', async () => {
    seedBoard({ sessionId: null, resumable: false, paused: true, pausedSessionId: 'held-1' });
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));

    expect(footerLabel()).toBe('mode=chat session=none composer=none suspended=false switcherOnly=false');
    expect(chatPaneLabel()).toBe('session=none empty=default');
  });

  /**
   * A Resume in flight carries the desktop's label on the row, and then the
   * swap window and the launch face own the footer: nothing is held for an
   * agent that is already being spawned.
   *
   * Mutation seen failing: dropping the `hasSpawnLabel(input.row)` check from
   * pausedComposerSessionId: the labelled footer stayed live (`suspended=false`
   * where the inert one was expected), after the unlabelled pause had passed.
   */
  it('drops back to the window\'s footer once the paused task\'s resume is labelled', async () => {
    jest.useFakeTimers();
    seedLiveSession();
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('stub-mode-chat'));
    await act(() => {
      endBoundSession({ resumable: true });
    });
    expect(footerLabel()).toBe(LIVE_ON_SESS_1);

    await act(() => {
      seedBoard({ sessionId: null, resumable: true, paused: true, pausedSessionId: 'sess-1', spawnProgress: 'Resuming session...' });
    });
    expect(footerLabel()).toBe(INERT_ON_SESS_1);

    await passQuietDeadline();
    expect(footerLabel()).toBe(SWITCHER_ONLY_ON_SESS_1);
  });
});

/**
 * The task on screen is what clears its own alerts (the reconciler's clear on
 * open). Keyed on the TASK, so a respawn's rebind to a new session keeps the
 * claim; released when the screen goes. Lives beside the Resume suite only for
 * its harness: the claim is independent of what the lens shows.
 */
describe('SessionScreen notification surface', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsFocused = true;
    mockFocusListeners.clear();
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    seedBoard();
  });

  it('claims its task as an open notification surface while shown, and releases it when gone', async () => {
    await renderSessionScreen();
    expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'task', taskId: 'task-1' }]);

    await screen.unmount();
    expect(getOpenNotificationSurfaces()).toEqual([]);
  });

  /**
   * The claim follows FOCUS, not mount: a route pushed over the session (the
   * file diff, the move sheet) leaves it mounted but no longer on screen, so its
   * alerts are no longer redundant. Unmounting releases the claim under a plain
   * `useEffect` too, which is why the test above cannot tell the two apart. Both
   * halves are asserted in one test: the release while the screen is still
   * mounted, and the claim again when focus returns (a release that never
   * re-claimed would pass the first half alone).
   *
   * Mutation seen failing: swapping the surface effect's `useFocusEffect(` for
   * a plain `useEffect(` in SessionScreen (the claim survived the blur: expected
   * `[]`, received `[{ kind: 'task', taskId: 'task-1' }]`). The unmount test
   * above stayed green under it.
   */
  it('releases its task while a route is pushed over it, and claims it again when focus returns', async () => {
    await renderSessionScreen();
    expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'task', taskId: 'task-1' }]);

    await act(() => {
      mockSetFocused(false);
    });
    // Blurred, not unmounted: the release is the blur's, not the teardown's.
    expect(screen.getByTestId('stub-session-input-bar')).toBeTruthy();
    expect(getOpenNotificationSurfaces()).toEqual([]);

    await act(() => {
      mockSetFocused(true);
    });
    expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'task', taskId: 'task-1' }]);
  });

  /**
   * Keyed on the TASK, so a respawn's rebind keeps the claim. The registry
   * cannot show this on its own: it is ref-counted and answers one entry per
   * surface, and React runs a changed effect's cleanup and its re-run inside one
   * commit, so a claim keyed on the session ends every rebind reading exactly
   * one task surface too. What differs is the OPEN: a claim keyed on the task is
   * opened once and never again, a claim keyed on the session is released and
   * opened anew at each rebind. So the test listens for opens, and asserts the
   * one held across the whole respawn (sess-1, then the gap with no session,
   * then sess-2), a registry that never reads empty or doubled at a step, and a
   * release by the unmount that leaves nothing behind (a leaked holder would
   * keep the surface open).
   *
   * The rebind assertions are the control: without them a screen that never
   * rebound would pass for "kept the claim through it".
   *
   * Mutation seen failing: keying the effect on the session as well, `[taskId]`
   * becoming `[taskId, sessionId]` on the surface effect in SessionScreen (the
   * claim was released and reopened at each rebind: three opens of `{ kind:
   * 'task', taskId: 'task-1' }` received where one was expected). Every
   * registry assertion before that one stayed green under it, as predicted
   * above, and so did the unmount and blur tests.
   */
  it('keeps one task claim open, opened once, while the screen rebinds to another session of the same task', async () => {
    const openedSurfaces: NotificationSurface[] = [];
    const stopListening = subscribeToOpenedNotificationSurfaces((surface) => {
      openedSurfaces.push(surface);
    });
    try {
      await renderSessionScreen();
      expect(openSessionScreenMock).toHaveBeenCalledWith('sess-1');
      expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'task', taskId: 'task-1' }]);
      expect(openedSurfaces).toEqual([{ kind: 'task', taskId: 'task-1' }]);

      // The respawn's gap: the desktop has cleared the task's session and not yet bound the successor.
      await act(() => {
        seedBoard({ sessionId: null });
      });
      expect(closeSessionScreenMock).toHaveBeenCalledWith('sess-1');
      expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'task', taskId: 'task-1' }]);

      // The successor binds.
      await act(() => {
        seedBoard({ sessionId: 'sess-2' });
      });
      expect(openSessionScreenMock).toHaveBeenCalledWith('sess-2');
      expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'task', taskId: 'task-1' }]);

      // Held across the whole respawn, not dropped and taken again.
      expect(openedSurfaces).toEqual([{ kind: 'task', taskId: 'task-1' }]);

      await screen.unmount();
      expect(getOpenNotificationSurfaces()).toEqual([]);
    } finally {
      stopListening();
    }
  });
});

/**
 * The resume on open (protocol 0.28.0). Opening an idle-paused task's session
 * screen (a push tap, an Agents card, a Board or workflow card) asks the desktop
 * to resume it, ONCE per open gesture. The open is a note made where the
 * navigation is performed (taskOpenIntent), so a plain mount (a restored route)
 * is not an open. `resumeTaskOnOpen` is mocked: what is pinned here is WHEN the
 * screen sends it, not what the action does.
 *
 * Mutations seen failing, each with the named assertion going red:
 * - dropping the mount-time `claim()` in useResumeOnOpen: (a), (h).
 * - dropping `&& resumeOnOpenOffered`: (b).
 * - dropping `boardCurrent` from `decidable`: (d), it sent on the stale board.
 * - dropping `offered &&`: (e), it sent for a running task.
 * - dropping the `claimed.current = false` that spends the claim: (e), the pause
 *   that landed afterwards sent.
 * - dropping `subscribeTaskOpens(claim)`: (f), the push tap onto the open screen.
 * - claimTaskOpen ignoring the task id: (g).
 */
describe('SessionScreen resume on open', () => {
  const ESTABLISHED_AT = 1000;
  const CURRENT_SNAPSHOT_AT = 2000;

  /** An idle-paused, resumable task whose desktop advertises the resume on open. */
  function seedPausedTask({
    resumeOnOpenOffered = true,
    snapshotAt = CURRENT_SNAPSHOT_AT,
    pausedBy = 'idle',
  }: { resumeOnOpenOffered?: boolean; snapshotAt?: number; pausedBy?: BoardTaskWire['paused_by'] } = {}): void {
    seedBoard({ sessionId: null, resumable: true, paused: true, resumeOnOpenOffered, snapshotAt, pausedBy });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsFocused = true;
    mockFocusListeners.clear();
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useResumeStore.setState({ byTaskId: {} });
    useSettingsStore.setState({ preferredSessionLensByTaskId: {} });
    useChannelStore.setState({ establishedAt: ESTABLISHED_AT });
    resetTaskOpenIntentForTests();
  });

  afterEach(() => {
    resetTaskOpenIntentForTests();
  });

  it('sends the resume once for an open of an idle-paused task the desktop offers it for', async () => {
    seedPausedTask();
    noteTaskOpened('task-1');
    await renderSessionScreen();

    expect(resumeTaskOnOpenMock).toHaveBeenCalledTimes(1);
    expect(resumeTaskOnOpenMock).toHaveBeenCalledWith('task-1', 'project-1');
    expect(resumeTaskSessionMock).not.toHaveBeenCalled();
  });

  it('sends nothing, and keeps the Resume button, on a desktop that does not offer the resume on open', async () => {
    seedPausedTask({ resumeOnOpenOffered: false });
    noteTaskOpened('task-1');
    await renderSessionScreen();

    expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('session-resume-button')).toBeTruthy();
    expect(screen.getByText('Resume session')).toBeTruthy();
  });

  it('sends nothing for a mount that is not an open (no note, as on a restored route)', async () => {
    seedPausedTask();
    await renderSessionScreen();

    expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('session-resume-button')).toBeTruthy();
  });

  it('waits for a board read on this connection, then sends once when a fresh snapshot lands', async () => {
    // Cached from before the connection was established: the row may predate the pause.
    seedPausedTask({ snapshotAt: ESTABLISHED_AT - 500 });
    noteTaskOpened('task-1');
    await renderSessionScreen();
    expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();

    await act(() => {
      seedPausedTask({ snapshotAt: CURRENT_SNAPSHOT_AT });
    });
    expect(resumeTaskOnOpenMock).toHaveBeenCalledTimes(1);
    expect(resumeTaskOnOpenMock).toHaveBeenCalledWith('task-1', 'project-1');

    await act(() => {
      seedPausedTask({ snapshotAt: CURRENT_SNAPSHOT_AT + 1 });
    });
    expect(resumeTaskOnOpenMock).toHaveBeenCalledTimes(1);
  });

  it('waits while the connection has not been established at all', async () => {
    useChannelStore.setState({ establishedAt: null });
    seedPausedTask();
    noteTaskOpened('task-1');
    await renderSessionScreen();
    expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();

    await act(() => {
      useChannelStore.setState({ establishedAt: ESTABLISHED_AT });
    });
    expect(resumeTaskOnOpenMock).toHaveBeenCalledTimes(1);
  });

  it('spends the open on a running task, so a pause that lands afterwards on the open screen sends nothing', async () => {
    seedBoard({ sessionId: 'sess-1', resumeOnOpenOffered: true, snapshotAt: CURRENT_SNAPSHOT_AT });
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'running' }));
    noteTaskOpened('task-1');
    await renderSessionScreen();
    expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('session-resume-panel')).toBeNull();

    // The idle timeout pauses it while the person is looking at it.
    await act(() => {
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'session-ended', intentional: true },
      });
      seedPausedTask({ snapshotAt: CURRENT_SNAPSHOT_AT + 1 });
    });

    // Control: the pause really did offer Resume, so the silence is the spent claim.
    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();
  });

  it('sends once for a push tap onto the screen that is already mounted, and never again without a new note', async () => {
    seedPausedTask();
    await renderSessionScreen();
    expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();

    await act(() => {
      noteTaskOpened('task-1');
    });
    expect(resumeTaskOnOpenMock).toHaveBeenCalledTimes(1);
    expect(resumeTaskOnOpenMock).toHaveBeenCalledWith('task-1', 'project-1');

    // A re-subscribe, a refresh and a re-render are not opens.
    await act(() => {
      seedPausedTask({ snapshotAt: CURRENT_SNAPSHOT_AT + 1 });
    });
    await screen.rerender(
      <ThemeProvider>
        <SessionScreen />
      </ThemeProvider>,
    );
    expect(resumeTaskOnOpenMock).toHaveBeenCalledTimes(1);
  });

  it('ignores an open of another task', async () => {
    seedPausedTask();
    noteTaskOpened('task-2');
    await renderSessionScreen();
    await act(() => {
      noteTaskOpened('task-3');
    });

    expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();
  });

  it('reads "Resuming agent..." with the button disabled while the open attempt runs, and a plain Resume after it clears', async () => {
    resumeTaskOnOpenMock.mockImplementationOnce(async (taskId: string) => {
      useResumeStore.getState().markResuming(taskId, Date.now(), 'open');
    });
    seedPausedTask();
    noteTaskOpened('task-1');
    await renderSessionScreen();

    expect(useResumeStore.getState().byTaskId['task-1']).toEqual(expect.objectContaining({ phase: 'resuming', origin: 'open' }));
    expect(screen.getByText('Resuming agent...')).toBeTruthy();
    expect(screen.getByTestId('session-resume-button').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));

    // The desktop answered not-eligible (or the send failed): cleared silently.
    await act(() => {
      useResumeStore.getState().clear('task-1');
    });
    expect(screen.getByText('Resume session')).toBeTruthy();
    expect(screen.queryByTestId('session-resume-error')).toBeNull();
    expect(screen.getByTestId('session-resume-button').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
  });

  /**
   * Protocol 0.29.0: who paused it reaches the line under Resume through the
   * row's `paused_by` (SessionScreen's selector and prop pass), and the line
   * is held back while an open of the task waits to be decided, because that
   * open is about to resume it. Mutations seen failing: the prop pass dropped
   * (the at-rest cases found no node), and `openPending` ignored by
   * SessionScreen (the waiting case found the node while the open waited).
   */
  describe('the pause line under Resume', () => {
    it.each([
      ['idle', 'Paused while idle.'],
      ['held', 'Stays paused until resumed.'],
    ] as const)('draws the %s line for a paused task opened with no open to decide', async (pausedBy, line) => {
      seedPausedTask({ pausedBy });
      await renderSessionScreen();

      expect(screen.getByTestId('session-resume-pause-note')).toHaveTextContent(line);
    });

    it('draws no line for the desktop\'s own pause', async () => {
      seedPausedTask({ pausedBy: 'system' });
      await renderSessionScreen();

      expect(screen.getByTestId('session-resume-button')).toBeTruthy();
      expect(screen.queryByTestId('session-resume-pause-note')).toBeNull();
    });

    it('holds the line back while an open waits for a current board, and shows it once the desktop declines the resume', async () => {
      resumeTaskOnOpenMock.mockImplementationOnce(async (taskId: string) => {
        useResumeStore.getState().markResuming(taskId, Date.now(), 'open');
      });
      // A push tap into a warm app: the cached row predates this connection.
      seedPausedTask({ pausedBy: 'idle', snapshotAt: ESTABLISHED_AT - 500 });
      noteTaskOpened('task-1');
      await renderSessionScreen();

      expect(resumeTaskOnOpenMock).not.toHaveBeenCalled();
      expect(screen.getByTestId('session-resume-button')).toBeTruthy();
      expect(screen.queryByTestId('session-resume-pause-note')).toBeNull();

      // The fresh board lands: the open is sent, and reads as resuming.
      await act(() => {
        seedPausedTask({ pausedBy: 'idle', snapshotAt: CURRENT_SNAPSHOT_AT });
      });
      expect(resumeTaskOnOpenMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Resuming agent...')).toBeTruthy();
      expect(screen.queryByTestId('session-resume-pause-note')).toBeNull();

      // The desktop skipped the resume (not-eligible): the line says what happened.
      await act(() => {
        useResumeStore.getState().clear('task-1');
      });
      expect(screen.getByTestId('session-resume-pause-note')).toHaveTextContent('Paused while idle.');
    });
  });
});

/**
 * The blocked-start tip (protocol 0.28.0): the board row's `start_blocked_reason`
 * reaches the Resume panel through SessionScreen's selector and prop pass.
 */
describe('SessionScreen Resume blocked-start tip', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsFocused = true;
    mockFocusListeners.clear();
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useResumeStore.setState({ byTaskId: {} });
    useSettingsStore.setState({ preferredSessionLensByTaskId: {} });
  });

  /**
   * Mutation seen failing: `startBlockedTip={null}` on the ResumePanel in
   * SessionScreen.tsx leaves `session-resume-start-blocked` absent.
   */
  it('shows the worktree tip under Resume for a worktree-missing start block', async () => {
    seedBoard({ sessionId: null, resumable: true, paused: true, startBlockedReason: 'worktree-missing' });
    await renderSessionScreen();

    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    expect(screen.getByTestId('session-resume-start-blocked')).toBeTruthy();
    expect(screen.getByText('Its worktree folder is gone. Resume makes it again from the branch.')).toBeTruthy();
  });

  it('shows no tip for a reason this build does not know', async () => {
    seedBoard({ sessionId: null, resumable: true, paused: true, startBlockedReason: 'something-new' as never });
    await renderSessionScreen();

    expect(screen.getByTestId('session-resume-panel')).toBeTruthy();
    expect(screen.queryByTestId('session-resume-start-blocked')).toBeNull();
  });
});

/**
 * The queued panel (protocol 0.28.0): the terminal lens for a QUEUED session
 * shows the desktop's queued window, read from the board row's `queue_place`.
 */
describe('SessionScreen queued panel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsFocused = true;
    mockFocusListeners.clear();
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useResumeStore.setState({ byTaskId: {} });
    useSettingsStore.setState({ preferredSessionLensByTaskId: {} });
  });

  function seedSession({
    sessionStatus,
    queuePlace,
  }: {
    sessionStatus: 'queued' | 'running';
    queuePlace: BoardTaskWire['queue_place'];
  }): void {
    seedBoard({ sessionId: 'sess-1', queuePlace });
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus }));
  }

  it('names the next place in a column queue, with its count and column reason, and drops the quick keys', async () => {
    seedSession({
      sessionStatus: 'queued',
      queuePlace: { kind: 'column', position: 1, total: 2, column_name: 'Merge', max_agents: 1 },
    });
    await renderSessionScreen();

    expect(screen.getByTestId('session-queued-panel')).toBeTruthy();
    expect(screen.getByTestId('session-queued-heading').props.children).toBe('Next in line');
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(screen.getByText('Merge runs one agent at a time')).toBeTruthy();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'keys-hidden' });
  });

  it('gives the global reason for a global place', async () => {
    seedSession({
      sessionStatus: 'queued',
      queuePlace: { kind: 'global', position: 3, total: 4, column_name: null, max_agents: 4 },
    });
    await renderSessionScreen();

    expect(screen.getByTestId('session-queued-heading').props.children).toBe('2 tasks ahead');
    expect(screen.getByText('3 of 4')).toBeTruthy();
    expect(screen.getByText('Up to 4 agents run at a time')).toBeTruthy();
  });

  it('reads plain "Queued" with no count or reason when the desktop gave no place', async () => {
    seedSession({ sessionStatus: 'queued', queuePlace: null });
    await renderSessionScreen();

    expect(screen.getByTestId('session-queued-heading').props.children).toBe('Queued');
    expect(screen.queryByTestId('session-queued-count')).toBeNull();
    expect(screen.queryByTestId('session-queued-reason')).toBeNull();
  });

  it('draws no panel for a running session, whatever place the row still carries', async () => {
    seedSession({
      sessionStatus: 'running',
      queuePlace: { kind: 'column', position: 1, total: 2, column_name: 'Merge', max_agents: 1 },
    });
    await renderSessionScreen();

    expect(screen.queryByTestId('session-queued-panel')).toBeNull();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'keys-shown' });
  });
});
