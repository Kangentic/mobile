import React from 'react';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ActivityEventPayload } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { ScreenMotionOverride } from '@/components/motion/ScreenMotion';
import { SESSION_SWAP_QUIET_MS, SessionScreen } from '@/screens/task/SessionScreen';
import {
  SESSION_SWAP_SETTLED_ANNOUNCEMENT,
  SESSION_SWAP_VEIL_ACCESSIBILITY_LABEL,
  SESSION_SWAP_WAITING_ACCESSIBILITY_LABEL,
} from '@/screens/task/SessionSwapVeil';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useSettingsStore } from '@/state/settingsStore';
import { useTerminalUiStore } from '@/state/terminalUiStore';
import { useTranscriptStore } from '@/state/transcriptStore';
import { boardColumnFixture, boardTaskFixture, streamSnapshotFixture, userEntryFixture } from '@/devsupport/desktopFixtures';
import type { RetentionProbeVariant } from '@/devsupport/retentionProbe';
import { closeSessionScreen, loadArchivedTasks, openSessionScreen } from '@/connection/actions';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

let mockParams: { taskId: string; sessionId?: string; projectId?: string; mode?: string } = { taskId: 'task-1' };
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
// A default one test overrides with mockReturnValueOnce: the screen falls
// back to Home when there is nothing behind it.
const mockCanGoBack = jest.fn(() => true);
// ONE object, as expo-router's own `router` is. The leave effect keys its
// callback on the router, and a fresh object per render would re-run it (and
// re-pop) on every render, which no real app does.
const mockRouter = { replace: mockReplace, back: mockBack, push: mockPush, canGoBack: mockCanGoBack };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => mockRouter,
  // The real one throws outside a navigator. Everything mounted here is
  // focused for its whole life, so a plain effect is the faithful stand-in.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));

// Controllable stand-in for the retention probe, read by both SessionScreen
// (the 'no-swap-veil' arm) and ScreenMotion (the 'no-motion' arm). Defaults to
// 'off', the same value the real module always returns in a test process
// (EXPO_PUBLIC_KANGENTIC_RETENTION_PROBE is unset here), so every test that
// does not touch this variable is unaffected.
let mockRetentionProbeVariant: RetentionProbeVariant = 'off';
jest.mock('@/devsupport/retentionProbe', () => ({
  getRetentionProbeVariant: () => mockRetentionProbeVariant,
}));

// The lens this screen reports to the crash reporter (task #152). Recorded
// rather than run: the real hook is a focus effect over the observability
// door, and what this file can pin is the wiring, which screen name and which
// lens the session screen hands it.
const mockUseReportedLens = jest.fn();
jest.mock('@/navigation/screenTracking', () => ({
  useReportedLens: (screenName: string, lens: string) => mockUseReportedLens(screenName, lens),
}));

jest.mock('@/connection/actions', () => ({
  openSessionScreen: jest.fn(),
  closeSessionScreen: jest.fn(),
  moveTaskOptimistic: jest.fn().mockResolvedValue(undefined),
  // Resolves without writing anything: these tests seed archivedByProjectId
  // directly, so the fetch is a no-op and the screen's routing is driven by
  // the store read, which is the coupling worth pinning.
  loadArchivedTasks: jest.fn().mockResolvedValue(undefined),
  // Only reached once the Changes pane goes ACTIVE, which no test did until
  // the View-changes escape hatch below.
  setDiffWatch: jest.fn(),
}));

// The panes and the input bar are heavy (FlashList transcript, xterm
// WebView, composer with dictation); this test is about SESSION BINDING and
// MODE state, so each becomes a light marker that records its props.
jest.mock('@/screens/task/ChatPane', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    ChatPane: (props: { sessionId: string | null }) =>
      ReactModule.createElement(View, { testID: 'stub-chat-pane', accessibilityLabel: props.sessionId ?? 'none' }),
  };
});

jest.mock('@/screens/task/TerminalTab', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    // accessibilityState.selected carries cleanFeedEnabled: selectChatLens is
    // the ONE answer both this screen and ChatPane read, so this mock exposes
    // exactly what SessionScreen forwards rather than ignoring it.
    // accessibilityValue.text carries readingViewShown the same way.
    TerminalTab: (props: { sessionId: string | null; cleanFeedEnabled?: boolean; readingViewShown?: boolean }) =>
      ReactModule.createElement(View, {
        testID: 'stub-terminal-tab',
        accessibilityLabel: props.sessionId ?? 'none',
        accessibilityState: { selected: props.cleanFeedEnabled === true },
        accessibilityValue: { text: props.readingViewShown === true ? 'reading-view-shown' : 'reading-view-hidden' },
      }),
  };
});

jest.mock('@/screens/task/SessionInputBar', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { Pressable, View } = require('react-native');
  return {
    __esModule: true,
    // The Pressable children are additive: the outer View keeps the same
    // testID and accessibilityLabel every other test in this suite reads
    // (plus `accessibilityState.disabled` carrying `suspended`, the footer's
    // inert-while-held flag, and `accessibilityValue.text` carrying
    // `switcherOnly`, the past-the-end shape), and this is the only stub in
    // the suite that needs a way between modes - the overlay round-trip tests
    // press these to prove showWaitingState / showQuietVeil are a pure
    // DERIVATION of mode, not a one-way latch.
    SessionInputBar: (props: {
      sessionId: string | null;
      mode: string;
      onModeChange: (mode: string) => void;
      suspended?: boolean;
      switcherOnly?: boolean;
    }) =>
      props.sessionId === null
        ? null
        : ReactModule.createElement(
            View,
            {
              testID: 'stub-session-input-bar',
              accessibilityLabel: props.mode,
              accessibilityState: { disabled: props.suspended === true },
              accessibilityValue: { text: props.switcherOnly === true ? 'switcher-only' : 'full' },
            },
            ReactModule.createElement(Pressable, {
              testID: 'session-mode-terminal',
              onPress: () => props.onModeChange('terminal'),
            }),
            ReactModule.createElement(Pressable, {
              testID: 'session-mode-chat',
              onPress: () => props.onModeChange('chat'),
            }),
            ReactModule.createElement(Pressable, {
              testID: 'session-mode-changes',
              onPress: () => props.onModeChange('changes'),
            }),
          ),
  };
});

const openSessionScreenMock = openSessionScreen as jest.Mock;
const closeSessionScreenMock = closeSessionScreen as jest.Mock;
const loadArchivedTasksMock = loadArchivedTasks as jest.Mock;

/**
 * A full-projection board with the task in a WORKING column (role null) by
 * default. boardColumnFixture defaults to the To Do role, and a To Do task
 * with a bound session leaves this screen at once (a move there is a reset),
 * so the old default would have popped every test here before it began. The
 * one test about a To Do task passes 'lane-todo' explicitly.
 */
function seedTaskWithSession(sessionId: string | null, swimlaneId = 'lane-doing'): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [boardColumnFixture(), boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, position: 1 })],
        tasksById: {
          'task-1': boardTaskFixture({ id: 'task-1', session_id: sessionId, swimlane_id: swimlaneId }),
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

/**
 * The board a `view: 'sessions'` projection returns once the task's session
 * ended: the task is not reported with a null session_id, it is absent.
 */
function seedBoardWithoutTask(): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [boardColumnFixture()],
        tasksById: {},
        snapshotAt: 0,
        showTicketNumbers: true,
        view: 'sessions',
        taskCountsByColumnId: { 'lane-todo': 0 },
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

/** Pushes a `session-ended`, optionally carrying `spawnProgressLabel` (protocol 0.14.0+, kangentic board #639). */
function pushSessionEnded(sessionId: string, options: { spawnProgressLabel?: string } = {}): void {
  const payload: ActivityEventPayload = {
    type: 'session-ended',
    intentional: true,
    ...options,
  };
  useActivityStore.getState().applyActivityEvent({
    kind: 'activity',
    sessionId,
    taskId: 'task-1',
    payload,
  });
}

function renderSessionScreen(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <SessionScreen />
    </ThemeProvider>,
  );
}

/**
 * The quiet phase: the veil over the last frame and NOTHING else. The veil
 * carries no Text (pinned in SessionSwapVeil.test.tsx) and has not cleared
 * the pane yet, so this is "nothing to read, nothing changed" in full.
 */
function expectQuietVeilOnly(): void {
  const veil = screen.getByTestId('session-swap-veil');
  expect(veil.props.accessibilityLabel).toBe(SESSION_SWAP_VEIL_ACCESSIBILITY_LABEL);
  expect(screen.queryByTestId('session-swap-veil-empty')).toBeNull();
  expect(screen.queryByTestId('session-swap-veil-cursor')).toBeNull();
}

/**
 * The waiting phase: the same veil, now carrying the waiting label with the
 * empty terminal painted under its scrim, and the footer still mounted
 * beneath it as the switcher alone (the stub records `switcherOnly`). No
 * text, no buttons: the old ended state hid the footer outright, and the
 * card that briefly replaced it put a title and two buttons here.
 */
function expectWaitingVeil(): void {
  const veil = screen.getByTestId('session-swap-veil');
  expect(veil.props.accessibilityLabel).toBe(SESSION_SWAP_WAITING_ACCESSIBILITY_LABEL);
  expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();
  expect(screen.getByTestId('session-swap-veil-cursor')).toBeTruthy();
  expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'switcher-only' });
  expect(screen.queryByText('Waiting for the desktop')).toBeNull();
}

/** No swap surface: the screen is live, or on its way out. */
function expectNoSwapSurface(): void {
  expect(screen.queryByTestId('session-swap-veil')).toBeNull();
}

/** Runs the clock past SESSION_SWAP_QUIET_MS under fake timers: the long-gap reveal. */
async function passQuietDeadline(): Promise<void> {
  await act(() => {
    jest.advanceTimersByTime(SESSION_SWAP_QUIET_MS + 1);
  });
}

/**
 * `clearAllMocks` leaves a queued `mockReturnValueOnce` in place, so a
 * failing Home-fallback test would hand its one-shot `false` to whichever
 * test next asks whether it can go back, and that test would misreport a
 * pop as a replace. Reset the queue and restore the default every time.
 */
function resetRouterMocks(): void {
  jest.clearAllMocks();
  mockCanGoBack.mockReset();
  mockCanGoBack.mockReturnValue(true);
  // The stub's Chat pill goes through onModeChange, which REMEMBERS the
  // task's lens in the settings store; without this a test that visited Chat
  // hands the next test a screen that mounts on Chat, where the waiting veil
  // deliberately does not show.
  useSettingsStore.setState({ preferredSessionLensByTaskId: {} });
}

describe('SessionScreen session binding', () => {
  beforeEach(() => {
    resetRouterMocks();
    mockParams = { taskId: 'task-1' };
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useTranscriptStore.getState().reset();
    // The stubbed TerminalTab never clears a session's painted flag on
    // unmount the way the real pane does, so a flag from an earlier test
    // would settle the next test's successor the instant it bound.
    useTerminalUiStore.setState({ paintedSessionIds: {} });
    useSettingsStore.setState({ hydrated: true });
  });

  it('binds to the param session before the board locates the task', async () => {
    mockParams = { taskId: 'task-1', sessionId: 'sess-param' };
    await renderSessionScreen();
    expect(openSessionScreenMock).toHaveBeenCalledWith('sess-param');
    expectNoSwapSurface();
  });

  it('re-binds to the successor session when the board swaps the task session', async () => {
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    seedTaskWithSession('sess-a');
    await renderSessionScreen();
    expect(openSessionScreenMock).toHaveBeenCalledWith('sess-a');

    await act(() => {
      seedTaskWithSession('sess-b');
    });

    expect(closeSessionScreenMock).toHaveBeenCalledWith('sess-a');
    expect(openSessionScreenMock).toHaveBeenCalledWith('sess-b');
    const closeOrder = closeSessionScreenMock.mock.invocationCallOrder[0];
    const reopenOrder = openSessionScreenMock.mock.invocationCallOrder[1];
    expect(closeOrder).toBeLessThan(reopenOrder);
    // A live successor means nothing transitional flashed.
    expectNoSwapSurface();
  });

  /**
   * The full-projection end: the located task reports no session after this
   * screen had one. Quiet first (the veil over the last frame, the footer
   * held and inert), then past the deadline the waiting phase: the same veil
   * over the empty terminal, with the footer still there as the switcher
   * alone. The old ended state hid the footer outright, which left Changes a
   * one-way trip out.
   */
  it('veils, then clears to the empty terminal with the switcher beneath, when the located task loses its session', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      await renderSessionScreen();
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'full' });

      await act(() => {
        seedTaskWithSession(null);
      });
      expectQuietVeilOnly();
      expect(closeSessionScreenMock).toHaveBeenCalledWith('sess-a');
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityState).toEqual({ disabled: true });

      await passQuietDeadline();
      expectWaitingVeil();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * A successor that arrives out of the waiting phase paints UNDER the
   * cleared pane: the veil stays up across its bind (with the footer live for
   * it) and lets go on its first paint, so the dead session's frame never
   * flashes between the two.
   */
  it('recovers from the waiting phase when a successor session appears and paints', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      await renderSessionScreen();
      await act(() => {
        seedTaskWithSession(null);
      });
      await passQuietDeadline();
      expectWaitingVeil();

      await act(() => {
        seedTaskWithSession('sess-c');
      });

      expect(screen.getByTestId('session-swap-veil')).toBeTruthy();
      expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();
      expect(openSessionScreenMock).toHaveBeenCalledWith('sess-c');
      const inputBar = screen.getByTestId('stub-session-input-bar');
      expect(inputBar.props.accessibilityValue).toEqual({ text: 'full' });
      expect(inputBar.props.accessibilityState).toEqual({ disabled: false });

      await act(() => {
        useTerminalUiStore.getState().markTerminalPainted('sess-c');
      });

      expectNoSwapSurface();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * A successor that binds inside the quiet window as QUEUED never paints (no
   * PTY until a slot frees), so the veil would otherwise hold for as long as
   * the queue does. The veil yields to the queued panel instead (protocol 0.28.0).
   *
   * Mutation seen failing: removing `!queuedPanelShown &&` from `showQuietVeil`
   * in SessionScreen.tsx leaves `session-swap-veil` mounted over the panel.
   */
  it('yields the quiet veil to the queued panel when the successor binds queued', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      await renderSessionScreen();
      await act(() => {
        seedTaskWithSession(null);
      });
      expectQuietVeilOnly();

      await act(() => {
        seedTaskWithSession('sess-q');
        useActivityStore.getState().registerSession('sess-q', 'task-1', 'project-1');
        useActivityStore
          .getState()
          .applySnapshot(
            'sess-q',
            'task-1',
            'project-1',
            streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'queued' }),
          );
      });

      expect(openSessionScreenMock).toHaveBeenCalledWith('sess-q');
      expectNoSwapSurface();
      expect(screen.getByTestId('session-queued-panel')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * Caught by the session-ended-state E2E flow, which went red the moment the
   * 0.9.0 board projection landed. Under `view: 'sessions'` the ended task is
   * filtered out of the board entirely, so `taskLocated` goes false and the
   * board-says-no-session signal above can never fire; reconcileSessionsFromBoards
   * then prunes the activity entry, taking `feedStatus: 'ended'` with it a few
   * hundred milliseconds later. Both signals the screen used to rely on are gone
   * within one round trip of the end, and the ended state appeared and vanished.
   * The end must stay handled through the drop and the prune: quiet until the
   * deadline, then the waiting phase, holding on a later render.
   */
  it('keeps the waiting phase after the sessions projection drops the task and the entry is pruned', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
      await renderSessionScreen();
      expect(screen.getByTestId('stub-session-input-bar')).toBeTruthy();

      await act(() => {
        pushSessionEnded('sess-a');
      });
      expectQuietVeilOnly();

      // What lands next: the board refetch drops the task, and the reconciler
      // prunes the activity entry behind it.
      await act(() => {
        seedBoardWithoutTask();
        useActivityStore.getState().removeSession('sess-a');
      });
      expectQuietVeilOnly();

      await passQuietDeadline();
      expectWaitingVeil();

      // A later render of the same shape: still waiting, nothing re-opened.
      await act(() => {
        seedBoardWithoutTask();
      });
      expectWaitingVeil();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The same collapse, entered from the board rather than a triage row, so
   * there is no sessionId param either. With the task gone nothing can name
   * the dead session but the binding the screen already made: the quiet
   * window opens off lastBoundSessionId and waits past the deadline.
   */
  it('keeps waiting with no sessionId param to fall back on', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1' };
      seedTaskWithSession('sess-a');
      useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
      await renderSessionScreen();
      expectNoSwapSurface();

      await act(() => {
        pushSessionEnded('sess-a');
        seedBoardWithoutTask();
        useActivityStore.getState().removeSession('sess-a');
      });
      expectQuietVeilOnly();

      await passQuietDeadline();
      expectWaitingVeil();
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows no swap surface for a task that never had a session', async () => {
    seedTaskWithSession(null);
    await renderSessionScreen();
    expectNoSwapSurface();
    expect(openSessionScreenMock).not.toHaveBeenCalled();
  });

  /**
   * The leave-on-role rule is gated on a BOUND session. The board routes a
   * sessionless task to the edit form, but a stale row can still open this
   * screen on one sitting in To Do, and that must not bounce straight back.
   */
  it('does not leave the screen for a To Do task that never had a session', async () => {
    seedTaskWithSession(null, 'lane-todo');
    await renderSessionScreen();
    expectNoSwapSurface();
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  /**
   * A refused subscribe is not proof of death: the desktop answers any
   * exception thrown inside a handler with a codeless refusal, so a transient
   * throw on a LIVE session reads exactly like "No such session". While the
   * board lists the session as the task's live one, the screen never shows
   * the session as over, however long the refusal stands.
   *
   * Mutation seen failing: neutralising `!boardListsBoundSession` in signal 3
   * - "expect(received).toBeNull()" on `session-swap-veil`, the quiet veil
   * appearing past the grace window, on both platforms.
   */
  it('never declares a refused session over while the board lists it as the task\'s live session', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
      await renderSessionScreen();

      await act(() => {
        useActivityStore.getState().markRejected('sess-a');
      });
      expectNoSwapSurface();

      await act(() => {
        jest.advanceTimersByTime(1600);
      });
      expectNoSwapSurface();

      await passQuietDeadline();
      expectNoSwapSurface();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The case signal 3 exists for: a session already dead when the phone
   * subscribed, on a desktop or projection that drops the task, so the board
   * does not list it and the refusal is all there is. The board is seeded
   * WITHOUT the task from the start and the session comes from the nav param.
   * Seeding the task and then removing it would not test this: once located,
   * a task that drops off resolves to no session at all (everLocated), and the
   * test would pass or fail for that reason instead.
   *
   * "Located with a different session" is not constructible here: the screen
   * rebinds to whatever session the board names, so its feed is that one's.
   */
  it('declares a refused session over when the board does not list it: the veil, then the wait', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedBoardWithoutTask();
      useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
      await renderSessionScreen();

      await act(() => {
        useActivityStore.getState().markRejected('sess-a');
      });
      // Inside the grace window: nothing.
      expectNoSwapSurface();

      await act(() => {
        jest.advanceTimersByTime(1600);
      });
      expectQuietVeilOnly();

      await passQuietDeadline();
      expectWaitingVeil();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * Protocol 0.33.0: a phone the desktop narrowed away from `read-stream` has
   * its subscribe refused as `not-granted`, which marks the feed rejected just
   * as a dead session does. That refusal says nothing about the session, so the
   * screen must never answer it with "Session ended". The test above is the
   * control: the same sequence, with the stream granted, DOES veil.
   */
  describe('a phone narrowed by the desktop', () => {
    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    it('never declares a refused session over without read-stream: no veil, no wait, however long the refusal stands', async () => {
      jest.useFakeTimers();
      try {
        mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
        seedBoardWithoutTask();
        useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-diff'] });
        useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
        await renderSessionScreen();

        await act(() => {
          useActivityStore.getState().markRejected('sess-a');
        });
        await act(() => {
          jest.advanceTimersByTime(1600);
        });
        expectNoSwapSurface();

        await passQuietDeadline();
        expectNoSwapSurface();
        // The mechanism: this phone shows Changes (the veil only draws over
        // Terminal), so an absent veil alone proves little. "Ended" also cuts
        // the footer to the switcher alone, and the screen never leaves.
        expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'full' });
        expect(mockReplace).not.toHaveBeenCalled();
        expect(mockBack).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('shows Changes, the derived mode, without read-stream', async () => {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-diff'] });
      await renderSessionScreen();

      // The default lens is Terminal, which reads the stream.
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('changes');
    });

    it('puts the person back on Terminal once read-stream is regranted', async () => {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-diff'] });
      await renderSessionScreen();
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('changes');

      await act(() => {
        useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-diff', 'read-stream'] });
      });

      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('terminal');
    });

    it('says the output is off, and shows no swap veil, with both read-stream and read-diff missing', async () => {
      jest.useFakeTimers();
      try {
        mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
        seedBoardWithoutTask();
        useBoardStore.setState({ grantedCapabilities: ['read-board'] });
        useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
        await renderSessionScreen();

        expect(screen.getByTestId('session-output-off')).toBeTruthy();
        expectNoSwapSurface();

        await act(() => {
          useActivityStore.getState().markRejected('sess-a');
        });
        await act(() => {
          jest.advanceTimersByTime(1600);
        });
        await passQuietDeadline();
        expect(screen.getByTestId('session-output-off')).toBeTruthy();
        expectNoSwapSurface();
      } finally {
        jest.useRealTimers();
      }
    });

    it('draws no output-off line while either surface is granted', async () => {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-diff'] });
      await renderSessionScreen();

      expect(screen.queryByTestId('session-output-off')).toBeNull();
    });
  });

  it('defaults to terminal mode and honors the mode=chat entry param', async () => {
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    seedTaskWithSession('sess-a');
    const first = await renderSessionScreen();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('terminal');
    await first.unmount();

    mockParams = { taskId: 'task-1', sessionId: 'sess-a', mode: 'chat' };
    await renderSessionScreen();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('chat');
  });

  /**
   * A crash report names the lens that was showing (task #152, from Sentry
   * MOBILE-H). The lens lives only in this screen's local state, so this
   * screen is the only thing that can report it, and it must report the lens
   * it is ACTUALLY on: the remembered one here, not the terminal default.
   * Mutation that reddens this: removing the `useReportedLens` call, or
   * passing it a constant instead of `mode`.
   */
  it('reports the lens it is on to the crash reporter, under the session route name', async () => {
    mockUseReportedLens.mockClear();
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    seedTaskWithSession('sess-a');
    const first = await renderSessionScreen();
    expect(mockUseReportedLens).toHaveBeenLastCalledWith('/task/[taskId]', 'terminal');
    await first.unmount();

    mockParams = { taskId: 'task-1', sessionId: 'sess-a', mode: 'chat' };
    await renderSessionScreen();
    expect(mockUseReportedLens).toHaveBeenLastCalledWith('/task/[taskId]', 'chat');
  });

  /**
   * A notification tap carries NO mode param, so it must land on the lens the
   * user last chose for that task. It used to carry a forced `mode: 'chat'`.
   * Mutation that reddens this: make the initializer's remembered-lens line
   * return 'terminal'.
   */
  it('lands on the remembered lens when no mode param is given', async () => {
    useSettingsStore.setState({ preferredSessionLensByTaskId: { 'task-1': 'chat' } });
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    seedTaskWithSession('sess-a');
    await renderSessionScreen();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('chat');
  });

  /**
   * The cold-launch tap: the screen mounts before settings hydrate (hydrate()
   * starts in the root layout's mount effect, after the runner has queued the
   * route), so the initializer read the store's EMPTY default map. Once
   * hydration lands, the remembered lens is adopted. Red on the unfixed code
   * with no mutation: it stayed on terminal.
   */
  it('adopts the remembered lens once settings hydrate after mount', async () => {
    useSettingsStore.setState({ hydrated: false, preferredSessionLensByTaskId: {} });
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    seedTaskWithSession('sess-a');
    await renderSessionScreen();
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('terminal');

    await act(() => {
      useSettingsStore.setState({ hydrated: true, preferredSessionLensByTaskId: { 'task-1': 'chat' } });
    });

    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('chat');
  });

  it('never lets hydration override an explicit mode param or a lens the user already picked', async () => {
    useSettingsStore.setState({ hydrated: false, preferredSessionLensByTaskId: {} });
    mockParams = { taskId: 'task-1', sessionId: 'sess-a', mode: 'changes' };
    seedTaskWithSession('sess-a');
    const withParam = await renderSessionScreen();
    await act(() => {
      useSettingsStore.setState({ hydrated: true, preferredSessionLensByTaskId: { 'task-1': 'chat' } });
    });
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('changes');
    await withParam.unmount();

    useSettingsStore.setState({ hydrated: false, preferredSessionLensByTaskId: {} });
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('session-mode-changes'));
    await act(() => {
      useSettingsStore.setState({ hydrated: true, preferredSessionLensByTaskId: { 'task-1': 'chat' } });
    });
    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('changes');
  });

  /**
   * A mode REQUEST raised through the terminal UI store is as deliberate as a
   * tap on the mode pill, so a request that lands before settings hydrate
   * stands: hydration adopts the remembered lens only for a screen nobody has
   * chosen a lens on yet. The requested and remembered lenses must differ, or
   * a hydration that did replace the request could not be told from one that
   * did not.
   *
   * Requests 'chat', not 'terminal', and that is deliberate rather than an
   * omission. A screen that mounts before hydration starts on 'terminal', so a
   * 'terminal' request is a same-value setMode. Observed with the mutation
   * below: that row stayed green (the hydrated render adopted 'chat', then a
   * further render landed back on 'terminal', which reads as React applying the
   * eagerly bailed-out same-value update late; the mechanism is inferred, the
   * outcome was logged), while a 'chat' request went red. Only a request that
   * CHANGES the lens can see the cancel.
   *
   * Mutation that reddens this: remove `setLensAwaitingHydration(false);` from
   * the requested-mode subscription in SessionScreen.
   */
  it('keeps a requested lens that arrived before settings hydrated, over the remembered one', async () => {
    useSettingsStore.setState({ hydrated: false, preferredSessionLensByTaskId: {} });
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    seedTaskWithSession('sess-a');
    await renderSessionScreen();
    try {
      await act(() => {
        useTerminalUiStore.getState().requestSessionMode('sess-a', 'chat');
      });
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('chat');
      // Consumed once, so the request cannot be replayed onto a later lens.
      expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-a']).toBeUndefined();

      await act(() => {
        useSettingsStore.setState({ hydrated: true, preferredSessionLensByTaskId: { 'task-1': 'terminal' } });
      });

      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('chat');
    } finally {
      // Nothing here resets the store between tests; an unconsumed request
      // (a failing run) must not leak into the next screen's mount.
      useTerminalUiStore.setState({ requestedModeBySessionId: {} });
    }
  });

  it('changes is an inline pane, not a header chip or pushed route', async () => {
    mockParams = { taskId: 'task-1', sessionId: 'sess-a', projectId: 'project-1' };
    seedTaskWithSession('sess-a');
    await renderSessionScreen();
    // No header chip anymore; the pane is mounted alongside the others (the
    // footer switcher, stubbed in this suite, switches to it in place). The
    // header's COLUMN chip is different in kind - a command, not a surface -
    // and only navigates on press, so nothing here has pushed.
    expect(screen.queryByTestId('task-header-changes')).toBeNull();
    // includeHiddenElements because an inactive pane is deliberately removed
    // from the accessibility tree (asserted below). The default query honours
    // that the way a screen reader would, so the structural check has to opt
    // in explicitly - it is asking "is it mounted", not "is it readable".
    expect(screen.getByTestId('session-pane-changes', { includeHiddenElements: true })).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('keeps every pane mounted but hides the inactive ones from accessibility', async () => {
    mockParams = { taskId: 'task-1', sessionId: 'sess-a', projectId: 'project-1' };
    seedTaskWithSession('sess-a');
    await renderSessionScreen();
    // All three surfaces stay mounted so the xterm WebView never reloads and
    // the conversation keeps its scroll position. That makes hiding the
    // inactive two from the accessibility tree load-bearing: without it a
    // screen reader walks all three and reads the terminal while the user is
    // looking at Chat. Terminal is the default lens here.
    const paneVisibility = (testID: string) => {
      const pane = screen.getByTestId(testID, { includeHiddenElements: true });
      return {
        hidden: pane.props.accessibilityElementsHidden,
        android: pane.props.importantForAccessibility,
        pointerEvents: pane.props.pointerEvents,
      };
    };
    expect(paneVisibility('session-pane-terminal')).toEqual({
      hidden: false,
      android: 'auto',
      pointerEvents: 'auto',
    });
    for (const hiddenPane of ['session-pane-chat', 'session-pane-changes']) {
      expect(paneVisibility(hiddenPane)).toEqual({
        hidden: true,
        android: 'no-hide-descendants',
        pointerEvents: 'none',
      });
    }
  });

  /**
   * Move is a native form sheet ROUTE, so the screen only navigates. The
   * sheet's own behaviour (current column disabled, append position, failure
   * message) lives in tests/components/MoveTaskScreen.test.tsx. No projectId
   * param on purpose: the chip resolves the project from the board that
   * actually holds the task.
   */
  it('tapping the header column chip navigates to the move-task form sheet with the task and project', async () => {
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    seedTaskWithSession('sess-a');
    await renderSessionScreen();

    await fireEvent.press(screen.getByTestId('task-header-column'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/move-task',
      params: { taskId: 'task-1', projectId: 'project-1' },
    });
    expect(screen.queryByTestId('move-task-sheet')).toBeNull();
  });

  /**
   * Without a located task there is no board to move within, and navigating
   * would open an empty dead sheet. The affordance is absent, not inert -
   * absence IS the guard.
   */
  it('renders no move affordance before the board has located the task', async () => {
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    await renderSessionScreen();

    expect(screen.queryByTestId('task-header-column')).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  /**
   * What the retired card's Move button did is the header's column chip,
   * which never left: it is outside the pane box the veil covers.
   */
  it('keeps the header column chip as the move affordance through the waiting phase', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      await renderSessionScreen();
      await act(() => {
        seedTaskWithSession(null);
      });
      await passQuietDeadline();
      expectWaitingVeil();

      await fireEvent.press(screen.getByTestId('task-header-column'));

      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/move-task',
        params: { taskId: 'task-1', projectId: 'project-1' },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The veil covers the WHOLE pane area, so switching the mode underneath is
   * not enough: an overlay that keeps rendering leaves the user looking at
   * the same panel they just tapped out of. Through the quiet phase the veil
   * yields to Changes only; once the pane has cleared it yields to Chat as
   * well, since the transcript outlives the session and the switcher is how
   * the user gets to it. The footer stays as the switcher alone there (no
   * composer for a dead session).
   *
   * No existing tier catches the covering itself. All three panes are always
   * mounted and only their ACCESSIBILITY visibility flips with the mode, so a
   * "chat is visible" assertion passes while the veil still covers it. It is
   * the exact mirror of the stacking bug the veil's own docblock records:
   * that one was caught because a TAP was swallowed, not because a visibility
   * assert failed.
   */
  it('yields to Chat in the waiting phase, with the switcher alone, and not before', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      await renderSessionScreen();
      await act(() => {
        seedTaskWithSession(null);
      });
      expectQuietVeilOnly();

      // Through the quiet phase Chat stays covered: the successor lands there.
      await fireEvent.press(screen.getByTestId('session-mode-chat'));
      expectQuietVeilOnly();
      await fireEvent.press(screen.getByTestId('session-mode-terminal'));

      await passQuietDeadline();
      expectWaitingVeil();

      await fireEvent.press(screen.getByTestId('session-mode-chat'));

      expectNoSwapSurface();
      // ...and the Chat pane is the one now live behind where it was.
      expect(screen.getByTestId('session-pane-chat').props.accessibilityElementsHidden).toBe(false);
      // The footer stays bound to the session this screen last had (the panes
      // and the footer never unbind while the board reports nothing), as the
      // switcher alone: the way back, and nothing to type into.
      const inputBar = screen.getByTestId('stub-session-input-bar');
      expect(inputBar.props.accessibilityLabel).toBe('chat');
      expect(inputBar.props.accessibilityValue).toEqual({ text: 'switcher-only' });
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The escape above only proves the veil CAN be left - a regression that
   * latched "left" into its own state (rather than deriving showQuietVeil
   * from `mode` alone) would pass it just as well. Round-tripping the mode
   * back to terminal is what actually exercises the derivation. Via the
   * desktop-ended push (session_id stays 'sess-a'), the route a real park
   * takes.
   */
  it('brings the waiting veil back once the mode returns to terminal', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      await renderSessionScreen();
      await act(() => {
        pushSessionEnded('sess-a');
      });
      await passQuietDeadline();
      expectWaitingVeil();

      await fireEvent.press(screen.getByTestId('session-mode-chat'));
      expectNoSwapSurface();

      await fireEvent.press(screen.getByTestId('session-mode-terminal'));

      expectWaitingVeil();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * Under the sessions projection an ended task is dropped from the board, so
   * MoveTaskScreen could not locate it either: the header chip hides while
   * Chat stays reachable (the transcript outlives the session).
   */
  it('has no move affordance once the sessions projection dropped the task, and still reaches Chat', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
      await renderSessionScreen();

      await act(() => {
        pushSessionEnded('sess-a');
        seedBoardWithoutTask();
        useActivityStore.getState().removeSession('sess-a');
      });
      await passQuietDeadline();

      expectWaitingVeil();
      expect(screen.queryByTestId('task-header-column')).toBeNull();

      await fireEvent.press(screen.getByTestId('session-mode-chat'));
      expectNoSwapSurface();
      expect(screen.getByTestId('session-pane-chat').props.accessibilityElementsHidden).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The regression the paired `session-ended-state` flow caught and every
   * required check missed.
   *
   * When the pager became absolutely-positioned siblings, the panes gained
   * `zIndex: 1` while the overlay had none - so the visible pane stacked
   * ABOVE it. On device, the title bled through the gaps between transcript
   * cards and BOTH overlay buttons were dead, because React Native hands a
   * tap to the topmost view rather than letting it fall through to an
   * occluded sibling.
   *
   * No `fireEvent.press` test can see this. `fireEvent` invokes the handler
   * directly and never consults hit testing, which is exactly why the press
   * tests above stayed green all the way through the bug. The closest a JS
   * tier can get is asserting the MECHANISM - that the overlay outranks the
   * visible pane - so that is what this does. The real proof stays the paired
   * Maestro flow.
   */
  it('stacks the waiting veil above the visible pane, so nothing under it can be tapped', async () => {
    jest.useFakeTimers();
    try {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
      seedTaskWithSession('sess-a');
      await renderSessionScreen();
      await act(() => {
        seedTaskWithSession(null);
      });
      await passQuietDeadline();
      expectWaitingVeil();

      const overlayZIndex = StyleSheet.flatten(screen.getByTestId('session-swap-veil').props.style)?.zIndex;
      // Terminal is the default mode, so that is the pane carrying paneVisible.
      //
      // `includeHiddenElements` because the assertion is about STACKING, and
      // the pane is deliberately hidden from the accessibility tree while an
      // overlay covers it (SessionScreen's overlayCoversPanes). It is still
      // mounted and still painting underneath, which is the whole reason the
      // zIndex contest it is in here matters.
      const visiblePaneZIndex = StyleSheet.flatten(
        screen.getByTestId('session-pane-terminal', { includeHiddenElements: true }).props.style,
      )?.zIndex;

      // Both must be real numbers: an undefined zIndex on either side is the
      // bug (an implicit auto lost the contest), not a passing comparison.
      expect(typeof overlayZIndex).toBe('number');
      expect(typeof visiblePaneZIndex).toBe('number');
      expect(overlayZIndex).toBeGreaterThan(visiblePaneZIndex);
    } finally {
      jest.useRealTimers();
    }
  });

});

/**
 * A column move that restarts the agent is a session SWAP: the desktop
 * suspends the old session - which pushes `session-ended` - and spawns the
 * successor only after the worktree work, a measured median 2.3s later and up
 * to 24.4s at the tail. Declaring the task dead in that gap is wrong, and the
 * REJECTED_FEED_GRACE_MS window does not cover it (that one guards a refused
 * SUBSCRIBE, not a delivered ended push).
 *
 * The ordering these pin is the PHONE-INITIATED one, deliberately:
 * applyOptimisticMove writes the new swimlane the instant the user confirms,
 * so by the time the ended push lands the column change is old news. A design
 * that compares the column against "what it was last render" never sees it.
 * The desktop-initiated ordering (snapshot, then ended) passes either way and
 * would prove nothing about that.
 */
describe('SessionScreen across a column move', () => {
  beforeEach(() => {
    resetRouterMocks();
    mockParams = { taskId: 'task-1', sessionId: 'sess-a', projectId: 'project-1' };
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useTranscriptStore.getState().reset();
    // See the session-binding block: the stubbed pane never clears this.
    useTerminalUiStore.setState({ paintedSessionIds: {} });
    useSettingsStore.setState({ hydrated: true });
  });

  /**
   * A board shaped like a real one: To Do and Done carry their system roles,
   * the working columns in between carry none. boardColumnFixture defaults to
   * role 'todo', so an id-only override would give every column the role that
   * means "no successor is coming" and quietly disable the whole window. The
   * task starts in a WORKING column: a To Do task with a bound session leaves
   * the screen at once (a move there is a reset), so the old To Do default
   * would have popped every test here before it began.
   */
  function seedRoledBoard(sessionId: string | null, swimlaneId = 'lane-doing'): void {
    useBoardStore.setState({
      projects: [{ id: 'project-1', name: 'Alpha' }],
      boardsByProjectId: {
        'project-1': {
          columns: [
            boardColumnFixture(),
            boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, position: 1 }),
            boardColumnFixture({ id: 'lane-review', name: 'Review', role: null, position: 2 }),
            boardColumnFixture({ id: 'lane-done', name: 'Done', role: 'done', position: 3 }),
          ],
          tasksById: {
            'task-1': boardTaskFixture({ id: 'task-1', session_id: sessionId, swimlane_id: swimlaneId }),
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

  function moveTaskToColumn(targetSwimlaneId: string): void {
    useBoardStore.getState().applyOptimisticMove({
      projectId: 'project-1',
      taskId: 'task-1',
      toSwimlaneId: targetSwimlaneId,
      toPosition: 0,
    });
  }

  it('enters the waiting phase, not a verdict, once a move outlives the quiet window', async () => {
    jest.useFakeTimers();
    try {
      seedRoledBoard('sess-a');
      await renderSessionScreen();

      // The user confirms the move: the card lands in the new column at once.
      await act(() => {
        moveTaskToColumn('lane-review');
      });
      // Seconds later the desktop's suspend reaches the phone. The successor
      // does not exist yet. For the quiet phase there is nothing to read, and
      // the footer stays exactly where it was.
      await act(() => {
        pushSessionEnded('sess-a');
      });
      expectQuietVeilOnly();
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('terminal');

      await passQuietDeadline();

      expectWaitingVeil();
      // The switcher is still there beneath the veil, on the same lens; only
      // the keys are gone.
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('terminal');
      // The pane under the cleared veil stays drawn: the veil's empty layer
      // is opaque over it, and a drawn dead pane costs nothing (measured, see
      // the terminalPaneShown comment in SessionScreen).
      expect(
        StyleSheet.flatten(screen.getByTestId('session-pane-terminal', { includeHiddenElements: true }).props.style)
          .opacity,
      ).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * A swap can hold the screen for a long time on a slow machine, and the
   * work so far is still readable in the diff - so the switcher beneath the
   * veil is the way to Changes, the veil yields to it, and the mode pill
   * brings it back.
   */
  it('lets the user out to Changes from under the waiting veil, and brings it back with the mode pill', async () => {
    jest.useFakeTimers();
    try {
      seedRoledBoard('sess-a');
      await renderSessionScreen();
      await act(() => {
        moveTaskToColumn('lane-review');
      });
      await act(() => {
        pushSessionEnded('sess-a');
      });
      await passQuietDeadline();
      expectWaitingVeil();

      await fireEvent.press(screen.getByTestId('session-mode-changes'));

      expectNoSwapSurface();
      expect(screen.getByTestId('session-pane-changes').props.accessibilityElementsHidden).toBe(false);
      // Still bound to the outgoing session, so the pill is the way back - and
      // going back to terminal must bring the veil with it.
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('changes');

      await fireEvent.press(screen.getByTestId('session-mode-terminal'));

      expectWaitingVeil();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * A successor that binds out of the waiting phase paints under the CLEARED
   * pane: the veil and its empty layer stay up across the bind (the footer
   * comes alive for the successor), and let go on the first paint. Letting
   * go at the bind is what would flash the dead session's frame.
   */
  it('keeps the cleared pane under the veil across a late bind, and lets go on the paint', async () => {
    jest.useFakeTimers();
    try {
      seedRoledBoard('sess-a');
      await renderSessionScreen();
      await act(() => {
        moveTaskToColumn('lane-review');
      });
      await act(() => {
        pushSessionEnded('sess-a');
      });
      await passQuietDeadline();
      expectWaitingVeil();

      // The desktop spawned the successor and the settled snapshot carries it.
      await act(() => {
        seedRoledBoard('sess-b', 'lane-review');
      });

      expect(screen.getByTestId('session-swap-veil')).toBeTruthy();
      expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();
      expect(openSessionScreenMock).toHaveBeenCalledWith('sess-b');
      const inputBar = screen.getByTestId('stub-session-input-bar');
      expect(inputBar.props.accessibilityValue).toEqual({ text: 'full' });
      expect(inputBar.props.accessibilityState).toEqual({ disabled: false });

      await act(() => {
        useTerminalUiStore.getState().markTerminalPainted('sess-b');
      });

      expectNoSwapSurface();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The bound-but-unpainted bound, restarted from the bind: a successor that
   * binds out of the waiting phase and then paints nothing (an agent that has
   * printed nothing) is uncovered SESSION_SWAP_QUIET_MS after its bind, as
   * one that bound inside the quiet phase would be. Never forever.
   */
  it('uncovers a late successor that never paints, one quiet window after its bind', async () => {
    jest.useFakeTimers();
    try {
      seedRoledBoard('sess-a');
      await renderSessionScreen();
      await act(() => {
        pushSessionEnded('sess-a');
      });
      await passQuietDeadline();
      expectWaitingVeil();

      await act(() => {
        jest.advanceTimersByTime(30_000);
        seedRoledBoard('sess-b', 'lane-doing');
      });
      expect(screen.getByTestId('session-swap-veil')).toBeTruthy();

      await act(() => {
        jest.advanceTimersByTime(SESSION_SWAP_QUIET_MS - 1);
      });
      expect(screen.getByTestId('session-swap-veil')).toBeTruthy();

      await act(() => {
        jest.advanceTimersByTime(2);
      });
      expectNoSwapSurface();
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityValue).toEqual({ text: 'full' });
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * There used to be a 20 s fallback here, from "Switching session" to
   * "Session ended": the phone changing its verdict on a clock, for a
   * question it cannot answer from here. The wait now has no clock at all:
   * nothing changes at 20 s, or ever, until the desktop reports a session.
   */
  it('keeps waiting past the old 20 s fallback, never changing its verdict on a clock', async () => {
    jest.useFakeTimers();
    try {
      seedRoledBoard('sess-a');
      await renderSessionScreen();
      await act(() => {
        moveTaskToColumn('lane-review');
      });
      await act(() => {
        pushSessionEnded('sess-a');
      });
      await passQuietDeadline();
      expectWaitingVeil();

      await act(() => {
        jest.advanceTimersByTime(20_001 - (SESSION_SWAP_QUIET_MS + 1));
      });
      expectWaitingVeil();

      await act(() => {
        jest.advanceTimersByTime(60_000);
      });
      expectWaitingVeil();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * A move to To Do is a full reset - the session is killed and the worktree
   * removed - so there is no successor to wait for and no card would be
   * honest. The screen goes back to where the task was opened from, the
   * instant the move is confirmed (the optimistic write), before any push.
   * `boardColumnFixture` defaults to the todo role.
   */
  it('leaves the screen for a move to the To Do column', async () => {
    seedRoledBoard('sess-a');
    await renderSessionScreen();
    expect(mockBack).not.toHaveBeenCalled();

    await act(() => {
      moveTaskToColumn('lane-todo');
    });

    expect(mockBack).toHaveBeenCalledTimes(1);
    expectNoSwapSurface();

    // The end that follows changes nothing: no veil over the exit, no card.
    await act(() => {
      pushSessionEnded('sess-a');
    });
    expectNoSwapSurface();
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  /**
   * The mirror case: a move to a Done-role column also promises no successor
   * (the task is archived and its worktree deleted). Never the completed-task
   * view: a move the user just confirmed is not a reason to push a screen at
   * them. A desktop-made move lands the same way (the archive tests below).
   */
  it('leaves the screen for a move to the Done column, never to the completed-task view', async () => {
    seedRoledBoard('sess-a');
    await renderSessionScreen();

    await act(() => {
      moveTaskToColumn('lane-done');
    });
    await act(() => {
      pushSessionEnded('sess-a');
    });

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    expectNoSwapSurface();
  });

  /**
   * A move that was already veiled (the move opener, on the live session)
   * followed by a move to Done before the end came: the veil must not stay
   * over a screen on its way out. The window is still open internally (it
   * closes unspent at its own deadline); the leave hides it.
   */
  it('drops the veil when a veiled move is followed by a move to Done', async () => {
    seedRoledBoard('sess-a');
    await renderSessionScreen();
    await act(() => {
      moveTaskToColumn('lane-review');
    });
    expectQuietVeilOnly();

    await act(() => {
      moveTaskToColumn('lane-done');
    });

    expectNoSwapSurface();
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  /** A cold start straight onto this route (a notification tap) has nothing behind it. */
  it('falls back to Home when there is nothing to go back to', async () => {
    mockCanGoBack.mockReturnValueOnce(false);
    seedRoledBoard('sess-a');
    await renderSessionScreen();

    await act(() => {
      moveTaskToColumn('lane-done');
    });

    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  /**
   * Done deletes the worktree and archives the task, so the session screen has
   * nowhere good to stand: a waiting card would wait for nothing, and Changes
   * would show a diff read-diff answers from the PROJECT checkout. A move
   * made on the DESKTOP under the sessions projection shows up here only as
   * the task leaving the snapshot and landing in the archive, so the archive
   * is what sends the screen back - to where the task was opened from, never
   * to the completed-task view.
   */
  it('leaves the screen once the archive claims the task', async () => {
    seedRoledBoard('sess-a');
    await renderSessionScreen();

    await act(() => {
      pushSessionEnded('sess-a');
      // The desktop archived the task: it leaves the board snapshot entirely
      // (every board query filters archived_at IS NULL) and arrives in the
      // archive page the screen asked for.
      seedBoardWithoutTask();
      useBoardStore.setState({
        archivedByProjectId: {
          'project-1': {
            tasks: [
              boardTaskFixture({
                id: 'task-1',
                session_id: null,
                archived_at: '2026-09-11T00:00:00.000Z',
              }),
            ],
            totalCount: 1,
            summariesByTaskId: {},
            nextOffset: 1,
            loading: false,
          },
        },
      });
    });

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    expectNoSwapSurface();
  });

  /**
   * The first look is legitimately too early. The end reaches the phone while
   * the task is still on the board, seconds before the desktop archives
   * anything (if it is going to at all), so that page comes back without it.
   * A plain "fetched once" guard would then never look again and the screen
   * would sit under the waiting card for a task that completed.
   */
  it('asks for the archive again once the task actually leaves the board', async () => {
    seedRoledBoard('sess-a');
    await renderSessionScreen();
    expect(loadArchivedTasksMock).not.toHaveBeenCalled();

    // The end lands while the task is still located: the first look.
    await act(() => {
      pushSessionEnded('sess-a');
    });
    expect(loadArchivedTasksMock).toHaveBeenCalledTimes(1);

    // Authoritative: the archive row exists, so the task is gone from the board.
    await act(() => {
      seedBoardWithoutTask();
    });
    expect(loadArchivedTasksMock).toHaveBeenCalledTimes(2);
    expect(loadArchivedTasksMock).toHaveBeenLastCalledWith({ projectId: 'project-1' });
  });

  /**
   * The swallowed-in-flight-fetch bug this branch fixed: loadArchivedTasks
   * (src/connection/actions.ts) silently early-returns - resolves, never
   * throws - when a page for the project is ALREADY in flight (BoardScreen
   * fetches the same list). The `:located` key's page can still be in flight
   * when the task leaves the board and the key flips to `:gone`; the fix is
   * an `archiveFetchInFlight` selector that holds the `:gone` look off until
   * the in-flight page LANDS, so it gets its own real fetch instead of firing
   * into the guard and being swallowed.
   *
   * The mock below mirrors loadArchivedTasks' own early-return contract
   * (checking `archivedByProjectId[projectId]?.loading` itself) rather than
   * merely resolving, because a fake that does not reproduce the guard cannot
   * tell the fixed and unfixed effect apart - both fire the same NUMBER of
   * calls at the mock either way. What differs is whether the second call
   * lands while the first is still loading (swallowed, no resolver) or after
   * it clears (a real fetch, with a resolver) - so the assertions here are on
   * live resolvers and the eventual leave, not the raw call count.
   */
  it('gives the :gone key its own look once the in-flight :located page lands, instead of losing it to the guard', async () => {
    interface PendingArchivePage {
      projectId: string;
      archivedTasks: ReturnType<typeof boardTaskFixture>[];
      archivedTotalCount: number;
      summariesByTaskId: Record<string, never>;
    }
    const archivedPageResolvers: ((page: PendingArchivePage) => void)[] = [];
    loadArchivedTasksMock.mockImplementation(({ projectId }: { projectId: string }) => {
      const alreadyHeld = useBoardStore.getState().archivedByProjectId[projectId];
      // The real contract: a page already in flight is a silent no-op.
      if (alreadyHeld?.loading) return Promise.resolve();
      useBoardStore.getState().setArchivedLoading(projectId, true);
      return new Promise<void>((resolve) => {
        archivedPageResolvers.push((page) => {
          useBoardStore.getState().applyArchivedPage(page, { append: false });
          resolve();
        });
      });
    });

    try {
      seedRoledBoard('sess-a');
      await renderSessionScreen();

      // The `:located` key's fetch: the end lands while the task is still on
      // the board.
      await act(() => {
        pushSessionEnded('sess-a');
      });
      expect(loadArchivedTasksMock).toHaveBeenCalledTimes(1);
      expect(archivedPageResolvers).toHaveLength(1);

      // The task leaves the board while that fetch is STILL in flight: the
      // key flips to `:gone`. The in-flight guard must hold this off - no
      // second live resolver yet, whether or not the mock's own contract
      // also counts a swallowed call.
      await act(() => {
        seedBoardWithoutTask();
      });
      expect(archivedPageResolvers).toHaveLength(1);

      // The in-flight `:located` page lands, without the task (it was fetched
      // before the archive row existed).
      await act(() => {
        archivedPageResolvers[0]({
          projectId: 'project-1',
          archivedTasks: [],
          archivedTotalCount: 0,
          summariesByTaskId: {},
        });
      });

      // The decisive second look: the `:gone` key gets its OWN real fetch now
      // that the guard has cleared, not a call swallowed by the contract.
      await waitFor(() => expect(archivedPageResolvers).toHaveLength(2));
      expect(mockBack).not.toHaveBeenCalled();

      // That second fetch lands WITH the archived task.
      await act(() => {
        archivedPageResolvers[1]({
          projectId: 'project-1',
          archivedTasks: [
            boardTaskFixture({ id: 'task-1', session_id: null, archived_at: '2026-09-11T00:00:00.000Z' }),
          ],
          archivedTotalCount: 1,
          summariesByTaskId: {},
        });
      });

      await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
      expect(mockReplace).not.toHaveBeenCalled();
    } finally {
      loadArchivedTasksMock.mockReset();
      loadArchivedTasksMock.mockResolvedValue(undefined);
    }
  });

  /**
   * A failure sets `loading` back to false on its way out (the real
   * loadArchivedTasks does this too), and `archiveFetchInFlight` is a
   * dependency of the fetch effect - so `loading` clearing re-runs it. The
   * key must stay consumed for a FAILED look, not just a successful one: an
   * implementation that frees the ref inside the `.catch` (the natural thing
   * to try, and the shape the fix briefly took) re-fires into the SAME key
   * every time the mock's own async failure clears `loading`, which is a
   * tight retry loop for as long as the desktop stays unreachable.
   */
  it('does not spin: a failed fetch does not re-issue for the same key once loading clears', async () => {
    loadArchivedTasksMock.mockImplementation(({ projectId }: { projectId: string }) => {
      const alreadyHeld = useBoardStore.getState().archivedByProjectId[projectId];
      if (alreadyHeld?.loading) return Promise.resolve();
      useBoardStore.getState().setArchivedLoading(projectId, true);
      // A genuine async gap (not a same-tick set-true-then-false) so `loading`
      // clearing is an OBSERVABLE transition the effect's dependency list can
      // react to - exactly like the real verb round trip failing.
      return new Promise<void>((_resolve, reject) => {
        setTimeout(() => {
          useBoardStore.getState().setArchivedLoading(projectId, false);
          reject(new Error('offline (probe)'));
        }, 5);
      });
    });

    try {
      seedRoledBoard('sess-a');
      await renderSessionScreen();

      await act(() => {
        pushSessionEnded('sess-a');
      });
      expect(loadArchivedTasksMock).toHaveBeenCalledTimes(1);

      // Long enough for several 5ms failure/retry windows to have run if the
      // effect were re-firing into the same key.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });

      expect(loadArchivedTasksMock).toHaveBeenCalledTimes(1);
    } finally {
      loadArchivedTasksMock.mockReset();
      loadArchivedTasksMock.mockResolvedValue(undefined);
    }
  });

  it('does not leave a task that is still on the board because of a stale archive page', async () => {
    seedRoledBoard('sess-a');
    await renderSessionScreen();

    await act(() => {
      pushSessionEnded('sess-a');
      // A stale archive page from an earlier visit, for a task that has since
      // been moved back out of Done and is live on the board again.
      useBoardStore.setState({
        archivedByProjectId: {
          'project-1': {
            tasks: [boardTaskFixture({ id: 'task-1', archived_at: '2026-09-01T00:00:00.000Z' })],
            totalCount: 1,
            summariesByTaskId: {},
            nextOffset: 1,
            loading: false,
          },
        },
      });
    });

    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    // The end is handled as any swap is: quietly, on the board.
    expectQuietVeilOnly();
  });

  /**
   * A SAME-COLUMN respawn (a model/agent/effort change, an isolated-session-
   * track switch) has no column move to key anything off: the desktop's
   * `session-ended` push carries an in-flight spawnProgressLabel (kangentic
   * board #639) naming the phase, and nothing else changes. The label used to
   * open a second, session-keyed latch that chose "Switching session" over
   * "Session ended" at the reveal. With one wait for every case the label
   * opens nothing and is rendered nowhere; what these pin is that a labelled
   * end behaves exactly like an unlabelled one on this screen.
   *
   * All tasks below stay in 'lane-doing' (role null, from seedRoledBoard) and
   * never call moveTaskToColumn.
   */
  describe('a same-column respawn (spawnProgressLabel, no column move)', () => {
    it('enters the waiting phase once a labelled swap outlives the quiet window', async () => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();

        await act(() => {
          pushSessionEnded('sess-a', { spawnProgressLabel: 'Switching model...' });
        });
        expectQuietVeilOnly();

        await passQuietDeadline();

        expectWaitingVeil();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * The label is untrusted display text that no surface renders any more,
     * well-formed or not. Before the deadline the veil carries no text at
     * all; after it there is still nothing to read, whatever the label was.
     */
    it.each([
      ['a well-formed label', 'Switching model...'],
      ['an over-cap label', 'A'.repeat(46)],
    ])('never renders %s, before or after the deadline', async (_shape, label) => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();

        await act(() => {
          pushSessionEnded('sess-a', { spawnProgressLabel: label });
        });
        expect(screen.queryByText(label)).toBeNull();

        await passQuietDeadline();

        expectWaitingVeil();
        expect(screen.queryByText(label)).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * A desktop that predates spawnProgressLabel (or a genuine park with no
     * successor coming) sends no label, and the screen cannot tell the two
     * apart from here: the same veil, then the same wait.
     */
    it('goes quiet, then waits the same way, when the desktop sends no label', async () => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();

        await act(() => {
          pushSessionEnded('sess-a');
        });
        expectQuietVeilOnly();

        await passQuietDeadline();

        expectWaitingVeil();
      } finally {
        jest.useRealTimers();
      }
    });

    it('keeps waiting past the old 20 s fallback for a labelled end', async () => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        await act(() => {
          pushSessionEnded('sess-a', { spawnProgressLabel: 'Switching agent...' });
        });
        await passQuietDeadline();
        expectWaitingVeil();

        await act(() => {
          jest.advanceTimersByTime(20_001 - (SESSION_SWAP_QUIET_MS + 1));
        });

        expectWaitingVeil();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * The waiting phase is a fact about the window, not something re-derived
     * per render: a board re-snapshot at the same shape well after the
     * deadline must neither drop it back to the quiet phase (the dead frame
     * returning under the scrim) nor announce it a second time.
     */
    it('holds the waiting phase across a render well after the deadline, announcing it once', async () => {
      const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        await act(() => {
          pushSessionEnded('sess-a', { spawnProgressLabel: 'Applying new settings...' });
        });
        await act(() => {
          jest.advanceTimersByTime(20_001);
        });
        expectWaitingVeil();
        expect(announceSpy.mock.calls.map((call) => call[0])).toEqual([
          SESSION_SWAP_VEIL_ACCESSIBILITY_LABEL,
          SESSION_SWAP_WAITING_ACCESSIBILITY_LABEL,
        ]);

        // Advance well past the deadline again and force a render (a board
        // re-snapshot at the same shape).
        await act(() => {
          jest.advanceTimersByTime(20_000);
          seedRoledBoard('sess-a', 'lane-doing');
        });

        expectWaitingVeil();
        expect(announceSpy).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
        announceSpy.mockRestore();
      }
    });

    it('keeps the cleared pane under the veil across a late bind, and lets go on the paint', async () => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        await act(() => {
          pushSessionEnded('sess-a', { spawnProgressLabel: 'Starting new session...' });
        });
        await passQuietDeadline();
        expectWaitingVeil();

        // The desktop spawned the successor and the settled snapshot carries
        // it, still in the same column - no move involved.
        await act(() => {
          seedRoledBoard('sess-b', 'lane-doing');
        });

        expect(screen.getByTestId('session-swap-veil')).toBeTruthy();
        expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();
        expect(openSessionScreenMock).toHaveBeenCalledWith('sess-b');

        await act(() => {
          useTerminalUiStore.getState().markTerminalPainted('sess-b');
        });

        expectNoSwapSurface();
      } finally {
        jest.useRealTimers();
      }
    });

    it('leaves the screen rather than veiling, for an archived task', async () => {
      seedRoledBoard('sess-a', 'lane-doing');
      await renderSessionScreen();

      await act(() => {
        pushSessionEnded('sess-a', { spawnProgressLabel: 'Switching model...' });
        seedBoardWithoutTask();
        useBoardStore.setState({
          archivedByProjectId: {
            'project-1': {
              tasks: [
                boardTaskFixture({
                  id: 'task-1',
                  session_id: null,
                  archived_at: '2026-09-11T00:00:00.000Z',
                }),
              ],
              totalCount: 1,
              summariesByTaskId: {},
              nextOffset: 1,
              loading: false,
            },
          },
        });
      });

      expectNoSwapSurface();
      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
    });

    /**
     * Entered from the board rather than a triage row (no sessionId param),
     * so the end has to be resolved off lastBoundSessionId - the same
     * fallback the ended signal itself relies on once the task is off the
     * board.
     */
    it('enters the waiting phase off lastBoundSessionId with no sessionId param', async () => {
      jest.useFakeTimers();
      try {
        mockParams = { taskId: 'task-1', projectId: 'project-1' };
        seedRoledBoard('sess-a', 'lane-doing');
        useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
        await renderSessionScreen();
        expectNoSwapSurface();

        await act(() => {
          pushSessionEnded('sess-a', { spawnProgressLabel: 'Switching model...' });
        });
        expectQuietVeilOnly();
        await passQuietDeadline();

        expectWaitingVeil();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  /**
   * A labelled end landing only AFTER the column latch has run out and been
   * marked spent. The label used to open a latch of its own here; now the
   * end alone opens the quiet window (nothing had spent it), and the wait
   * goes on past its deadline. The column latch's expiry is invisible.
   */
  it('veils and then waits for a labelled end that arrives after the column latch already expired', async () => {
    jest.useFakeTimers();
    try {
      seedRoledBoard('sess-a');
      await renderSessionScreen();

      // The move: the column latch arms and the veil opens on the live
      // session, then drops at its own deadline with the session still up.
      await act(() => {
        moveTaskToColumn('lane-review');
      });
      expectQuietVeilOnly();
      await act(() => {
        jest.advanceTimersByTime(20_001);
      });
      expectNoSwapSurface();

      // Only NOW does the labelled ended push arrive.
      await act(() => {
        pushSessionEnded('sess-a', { spawnProgressLabel: 'Switching model...' });
      });
      expectQuietVeilOnly();
      await passQuietDeadline();

      expectWaitingVeil();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * THE QUIET WINDOW. Every swap kind - a column move, a same-column respawn
   * with a label, an unlabelled end - opens ONE silent surface over the last
   * frame, holds it across the successor's bind, and lets go only once the
   * successor has painted. The card the blocks above pin is the long-gap
   * reveal, past SESSION_SWAP_QUIET_MS.
   */
  describe('the quiet swap window (the veil)', () => {
    /** The unlabelled column-move swap the desktop actually produces (kangentic #682's third row). */
    it('shows the veil and nothing else for an unlabelled end, with the footer held in place and inert', async () => {
      seedRoledBoard('sess-a', 'lane-doing');
      await renderSessionScreen();

      await act(() => {
        pushSessionEnded('sess-a');
      });

      expectQuietVeilOnly();
      const inputBar = screen.getByTestId('stub-session-input-bar');
      expect(inputBar.props.accessibilityLabel).toBe('terminal');
      expect(inputBar.props.accessibilityState).toEqual({ disabled: true });
    });

    /**
     * The bind is a board fact that lands a round trip before the successor's
     * first frame exists. Letting go at the bind is what showed the old frame,
     * an empty grid and the new frame in sequence; the window must outlive
     * it and close on the paint report alone.
     */
    it('survives the successor binding and releases only once the successor has painted', async () => {
      seedRoledBoard('sess-a', 'lane-doing');
      await renderSessionScreen();
      await act(() => {
        pushSessionEnded('sess-a');
      });
      expectQuietVeilOnly();

      await act(() => {
        seedRoledBoard('sess-b', 'lane-doing');
      });
      expectQuietVeilOnly();
      // The panes and footer are on the successor now, and the footer is live
      // again: keys reach a session that exists. (includeHiddenElements: the
      // veil hides the pane subtree from assistive technology, deliberately.)
      expect(
        screen.getByTestId('stub-terminal-tab', { includeHiddenElements: true }).props.accessibilityLabel,
      ).toBe('sess-b');
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityState).toEqual({ disabled: false });

      await act(() => {
        useTerminalUiStore.getState().markTerminalPainted('sess-b');
      });

      expectNoSwapSurface();

      // A later render of the same shape must not re-open it.
      await act(() => {
        seedRoledBoard('sess-b', 'lane-doing');
      });
      expect(screen.queryByTestId('session-swap-veil')).toBeNull();
    });

    it('closes silently at the deadline when a successor is bound but has not painted', async () => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        await act(() => {
          pushSessionEnded('sess-a');
        });
        await act(() => {
          seedRoledBoard('sess-b', 'lane-doing');
        });
        expectQuietVeilOnly();

        await passQuietDeadline();

        // No veil, and no card either: sessionEnded is false for the
        // successor, so nothing can claim the session is over.
        expectNoSwapSurface();
        const inputBar = screen.getByTestId('stub-session-input-bar');
        expect(inputBar.props.accessibilityLabel).toBe('terminal');
        expect(inputBar.props.accessibilityState).toEqual({ disabled: false });
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * A -> B -> C: the successor dies before it paints. The window re-keys to
     * B and its deadline restarts, so the reveal comes SESSION_SWAP_QUIET_MS
     * after B's end, not after A's.
     */
    it("re-keys to a successor that ends while awaiting paint, restarting the deadline from that end", async () => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        await act(() => {
          pushSessionEnded('sess-a');
        });
        await act(() => {
          jest.advanceTimersByTime(3_000);
          seedRoledBoard('sess-b', 'lane-doing');
        });
        await act(() => {
          jest.advanceTimersByTime(1_000);
          pushSessionEnded('sess-b', { spawnProgressLabel: 'Switching model...' });
        });
        expectQuietVeilOnly();

        // Past A's original deadline: still quiet, because the window is B's now.
        await act(() => {
          jest.advanceTimersByTime(SESSION_SWAP_QUIET_MS + 1 - 4_000);
        });
        expectQuietVeilOnly();

        // Past B's deadline: the wait.
        await act(() => {
          jest.advanceTimersByTime(4_000);
        });
        expectWaitingVeil();
      } finally {
        jest.useRealTimers();
      }
    });

    /** Diffs outlive the session: the veil yields to Changes the way the two text overlays do, and comes back. */
    it('yields to Changes and returns with the mode, keeping the window open underneath', async () => {
      seedRoledBoard('sess-a', 'lane-doing');
      await renderSessionScreen();
      await act(() => {
        pushSessionEnded('sess-a');
      });
      expectQuietVeilOnly();

      await fireEvent.press(screen.getByTestId('session-mode-changes'));

      expect(screen.queryByTestId('session-swap-veil')).toBeNull();
      expect(screen.getByTestId('session-pane-changes').props.accessibilityElementsHidden).toBe(false);

      await fireEvent.press(screen.getByTestId('session-mode-terminal'));

      expectQuietVeilOnly();
    });

    /**
     * In chat mode no paint can ever arrive: the terminal pane skips seeds
     * while it is not the visible page. "Settled" there is the successor's
     * transcript window landing.
     */
    it('settles in chat mode on the successor transcript window, not on a terminal paint', async () => {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a', projectId: 'project-1', mode: 'chat' };
      seedRoledBoard('sess-a', 'lane-doing');
      await renderSessionScreen();
      await act(() => {
        pushSessionEnded('sess-a');
      });
      await act(() => {
        seedRoledBoard('sess-b', 'lane-doing');
      });
      expectQuietVeilOnly();

      await act(() => {
        useTranscriptStore.getState().retainSession('sess-b');
        useTranscriptStore
          .getState()
          .applyWindow('sess-b', { revision: 1, totalEntries: 0, startIndex: 0, entries: [] });
      });

      expect(screen.queryByTestId('session-swap-veil')).toBeNull();
    });

    /**
     * The veil carries no text, so the announcement IS its accessibility
     * story: once per window, on the window opening - a Changes round-trip
     * remounts the veil and must not announce again. And while it is up the
     * panes leave the accessibility tree, as under the two text overlays.
     */
    it('announces once per window and hides the panes from assistive technology while up', async () => {
      const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        expect(screen.getByTestId('session-panes').props.accessibilityElementsHidden).toBe(false);

        await act(() => {
          pushSessionEnded('sess-a');
        });
        expect(announceSpy).toHaveBeenCalledTimes(1);
        expect(announceSpy).toHaveBeenCalledWith('Switching session, please wait');
        const panes = screen.getByTestId('session-panes', { includeHiddenElements: true });
        expect(panes.props.accessibilityElementsHidden).toBe(true);
        expect(panes.props.importantForAccessibility).toBe('no-hide-descendants');

        await fireEvent.press(screen.getByTestId('session-mode-changes'));
        await fireEvent.press(screen.getByTestId('session-mode-terminal'));
        expectQuietVeilOnly();
        expect(announceSpy).toHaveBeenCalledTimes(1);
      } finally {
        announceSpy.mockRestore();
      }
    });

    /**
     * THE MOVE OPENER. The board reports a column move seconds before the
     * session ends (the desktop interrupts the agent and waits for a running
     * tool first; measured at eight seconds once). The veil opens on the move
     * itself, on the live session, and the end keeps the same window open.
     * The deadline counts from the END: a move that took seven seconds to end
     * still gets its full quiet window after the end.
     */
    it('opens the veil on the column move itself and counts the deadline from the end that follows', async () => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        expect(screen.queryByTestId('session-swap-veil')).toBeNull();

        await act(() => {
          moveTaskToColumn('lane-review');
        });
        // Live session, veiled already, footer held and inert.
        expectQuietVeilOnly();
        expect(screen.getByTestId('stub-session-input-bar').props.accessibilityState).toEqual({ disabled: true });

        await act(() => {
          jest.advanceTimersByTime(SESSION_SWAP_QUIET_MS - 1000);
        });
        await act(() => {
          pushSessionEnded('sess-a');
        });
        expectQuietVeilOnly();

        // Seven seconds after the move but only one after the end: still quiet.
        await act(() => {
          jest.advanceTimersByTime(SESSION_SWAP_QUIET_MS - 1000);
        });
        expectQuietVeilOnly();

        await act(() => {
          jest.advanceTimersByTime(1001);
        });
        expectWaitingVeil();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * A move whose end never comes inside the window is still a live session
     * worth reading: the veil drops without the window being spent, the
     * footer comes back, and the end that eventually arrives opens a full
     * window of its own rather than finding its session already used up.
     */
    it('drops the veil when a move outlives the window with the session still alive, and re-veils on the end', async () => {
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        await act(() => {
          moveTaskToColumn('lane-review');
        });
        expectQuietVeilOnly();

        await passQuietDeadline();
        expectNoSwapSurface();
        expect(screen.getByTestId('stub-session-input-bar').props.accessibilityState).toEqual({ disabled: false });

        await act(() => {
          pushSessionEnded('sess-a');
        });
        expectQuietVeilOnly();

        await passQuietDeadline();
        expectWaitingVeil();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * The other half of the veil's accessibility story: a screen reader user
     * who heard the wait begin also hears it end on a settle, and hears the
     * wait change shape at the deadline (the pane cleared, still nothing to
     * read), which is the one thing the deadline says out loud.
     */
    it('announces the wait over when the successor settles, and the waiting phase at the deadline', async () => {
      const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();
        await act(() => {
          pushSessionEnded('sess-a');
        });
        await act(() => {
          seedRoledBoard('sess-b', 'lane-doing');
        });
        await act(() => {
          useTerminalUiStore.getState().markTerminalPainted('sess-b');
        });
        expect(announceSpy.mock.calls.map((call) => call[0])).toEqual(['Switching session, please wait', 'Session ready']);

        // A second swap that stalls: the deadline clears the pane and says so.
        await act(() => {
          pushSessionEnded('sess-b');
        });
        await passQuietDeadline();
        expectWaitingVeil();
        expect(announceSpy.mock.calls.map((call) => call[0])).toEqual([
          'Switching session, please wait',
          'Session ready',
          'Switching session, please wait',
          SESSION_SWAP_WAITING_ACCESSIBILITY_LABEL,
        ]);
      } finally {
        jest.useRealTimers();
        announceSpy.mockRestore();
      }
    });

    /**
     * Every announcement is gated on `swapContextRef.current.focused`, synced
     * from `useScreenFocusActive()` every render. The context defaults to
     * `true`, so a revert of the guard passes every OTHER test in this file
     * without comment - this pair is what actually pins it, driving a full
     * swap (end, past-deadline waiting, successor bind and paint) through
     * `ScreenMotionOverride` on both sides of the gate.
     */
    it('announces nothing across a full swap while the screen is unfocused', async () => {
      const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await render(
          <ThemeProvider>
            <ScreenMotionOverride active={false}>
              <SessionScreen />
            </ScreenMotionOverride>
          </ThemeProvider>,
        );

        await act(() => {
          pushSessionEnded('sess-a');
        });
        expectQuietVeilOnly();

        await passQuietDeadline();
        expectWaitingVeil();

        await act(() => {
          seedRoledBoard('sess-b', 'lane-doing');
        });
        await act(() => {
          useTerminalUiStore.getState().markTerminalPainted('sess-b');
        });
        expectNoSwapSurface();

        expect(announceSpy).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
        announceSpy.mockRestore();
      }
    });

    /** The same drive, focused through the override: proves the gate, not a broken spy. */
    it('makes every swap announcement across the same full swap while explicitly focused', async () => {
      const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
      jest.useFakeTimers();
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await render(
          <ThemeProvider>
            <ScreenMotionOverride active={true}>
              <SessionScreen />
            </ScreenMotionOverride>
          </ThemeProvider>,
        );

        await act(() => {
          pushSessionEnded('sess-a');
        });
        expectQuietVeilOnly();

        await passQuietDeadline();
        expectWaitingVeil();

        await act(() => {
          seedRoledBoard('sess-b', 'lane-doing');
        });
        await act(() => {
          useTerminalUiStore.getState().markTerminalPainted('sess-b');
        });
        expectNoSwapSurface();

        expect(announceSpy.mock.calls.map((call) => call[0])).toEqual([
          SESSION_SWAP_VEIL_ACCESSIBILITY_LABEL,
          SESSION_SWAP_WAITING_ACCESSIBILITY_LABEL,
          SESSION_SWAP_SETTLED_ANNOUNCEMENT,
        ]);
      } finally {
        jest.useRealTimers();
        announceSpy.mockRestore();
      }
    });

    /**
     * The retention probe's 'no-swap-veil' arm (src/devsupport/retentionProbe.ts):
     * a dead session's terminal pane stays bare, deliberately, so what the
     * WebView does after the PTY dies can be measured on its own. Paired with
     * the sibling below so the suppression is proven against a variant that
     * still shows the veil, not against a mock that always returns it.
     */
    it("bares the dead pane with no veil under the retention probe's no-swap-veil arm", async () => {
      mockRetentionProbeVariant = 'no-swap-veil';
      try {
        seedRoledBoard('sess-a', 'lane-doing');
        await renderSessionScreen();

        await act(() => {
          pushSessionEnded('sess-a');
        });

        expect(screen.queryByTestId('session-swap-veil')).toBeNull();
        expect(screen.getByTestId('session-panes')).toBeTruthy();
        expect(screen.getByTestId('session-pane-terminal')).toBeTruthy();
      } finally {
        mockRetentionProbeVariant = 'off';
      }
    });

    it('shows the swap veil for the same sequence under the default retention probe variant', async () => {
      seedRoledBoard('sess-a', 'lane-doing');
      await renderSessionScreen();

      await act(() => {
        pushSessionEnded('sess-a');
      });

      expectQuietVeilOnly();
      // Contrast with the probe arm above: under the shipped default the
      // panes ARE hidden from a plain query, because the veil covers them.
      expect(screen.queryByTestId('session-panes')).toBeNull();
    });

    /**
     * Under the sessions projection the task leaves the board for the whole
     * gap. The title used to fall back to the literal "Task" and the number
     * vanished: more text appearing and disappearing mid-swap.
     */
    it('holds the header title and number while the sessions projection has dropped the task', async () => {
      seedRoledBoard('sess-a', 'lane-doing');
      useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
      await renderSessionScreen();
      expect(screen.getByText('Fix the login bug')).toBeTruthy();
      expect(screen.getByTestId('task-header-display-id')).toBeTruthy();

      await act(() => {
        pushSessionEnded('sess-a');
        seedBoardWithoutTask();
        useActivityStore.getState().removeSession('sess-a');
      });

      expectQuietVeilOnly();
      expect(screen.getByText('Fix the login bug')).toBeTruthy();
      expect(screen.queryByText('Task')).toBeNull();
      expect(screen.getByTestId('task-header-display-id')).toBeTruthy();
    });

    /**
     * Under the Board tab's full projection the located task reports
     * session_id null for the gap. Resolving that to a null sessionId used to
     * swap the terminal pane for a placeholder (destroying the WebView) and
     * ChatPane for its empty state; the panes stay on the last bound session.
     */
    it('keeps the panes on the last bound session when the full projection reports the task sessionless', async () => {
      seedRoledBoard('sess-a', 'lane-doing');
      await renderSessionScreen();

      await act(() => {
        seedRoledBoard(null, 'lane-doing');
      });

      expectQuietVeilOnly();
      // includeHiddenElements: the veil hides the pane subtree from assistive
      // technology, deliberately; the question here is what is MOUNTED.
      expect(
        screen.getByTestId('stub-terminal-tab', { includeHiddenElements: true }).props.accessibilityLabel,
      ).toBe('sess-a');
      expect(screen.getByTestId('stub-chat-pane', { includeHiddenElements: true }).props.accessibilityLabel).toBe(
        'sess-a',
      );
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityState).toEqual({ disabled: true });
    });

    /**
     * Under the sessions projection with a nav param, "suspended" is the
     * footer pointing at the session whose end opened the window - never
     * derived from the resolved sessionId, which the param used to keep on the
     * dead id for the gap and which now resolves to null there (the next test).
     */
    it('suspends the footer while it points at the dead session, whatever the param resolves to', async () => {
      seedRoledBoard('sess-a', 'lane-doing');
      useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
      await renderSessionScreen();
      expect(screen.getByTestId('stub-session-input-bar').props.accessibilityState).toEqual({ disabled: false });

      await act(() => {
        pushSessionEnded('sess-a');
        seedBoardWithoutTask();
      });

      expectQuietVeilOnly();
      const inputBar = screen.getByTestId('stub-session-input-bar');
      expect(inputBar.props.accessibilityLabel).toBe('terminal');
      expect(inputBar.props.accessibilityState).toEqual({ disabled: true });
    });

    /**
     * The route param is a snapshot of the world when the user tapped, and it
     * bridges only the gap before the FIRST board snapshot. The sessions
     * projection drops the task for the whole of every later swap, and
     * re-trusting the param there rebinds the session the screen was opened
     * with - by the second swap a dead one. Seen on the release build
     * (2026-09-18): a Planning-to-Executing move re-subscribed the very first
     * session's stream and re-keyed the quiet window to it, a second `ended`
     * trace line 29 ms after the real one. Once located, the drop resolves to
     * null like the full projection's sessionless task; the panes keep the
     * last bound session either way.
     */
    it('never rebinds the param session once the board has located the task and the sessions projection drops it', async () => {
      mockParams = { taskId: 'task-1', sessionId: 'sess-a', projectId: 'project-1' };
      seedRoledBoard('sess-a', 'lane-doing');
      useActivityStore.getState().registerSession('sess-a', 'task-1', 'project-1');
      await renderSessionScreen();
      expect(openSessionScreenMock).toHaveBeenCalledTimes(1);
      expect(openSessionScreenMock).toHaveBeenCalledWith('sess-a');

      // First swap: sess-a dies, sess-b binds and paints.
      await act(() => {
        pushSessionEnded('sess-a');
        seedRoledBoard('sess-b', 'lane-doing');
        useActivityStore.getState().registerSession('sess-b', 'task-1', 'project-1');
      });
      await act(() => {
        useTerminalUiStore.getState().markTerminalPainted('sess-b');
      });
      expect(screen.queryByTestId('session-swap-veil')).toBeNull();
      expect(openSessionScreenMock).toHaveBeenCalledTimes(2);

      // Second swap under the sessions projection: sess-b dies and the task
      // leaves the snapshot. The param still names sess-a.
      await act(() => {
        pushSessionEnded('sess-b');
        seedBoardWithoutTask();
      });

      expectQuietVeilOnly();
      // The dead binding closes like the full projection's; the corpse in the
      // param is never reopened.
      expect(closeSessionScreenMock).toHaveBeenCalledWith('sess-b');
      expect(openSessionScreenMock).toHaveBeenCalledTimes(2);
      expect(
        screen.getByTestId('stub-terminal-tab', { includeHiddenElements: true }).props.accessibilityLabel,
      ).toBe('sess-b');
    });
  });

  /**
   * An end landing with the task ALREADY in Done or To Do (the column
   * branch's exclusions, now a leave): no veil over the exit, no card, and a
   * label on the push changes nothing. The task is seeded in a working column
   * and moved, so the leave fires the way it does on the phone.
   */
  describe('an end that lands with the task already in Done or To Do', () => {
    it.each([
      ['To Do', 'lane-todo'],
      ['Done', 'lane-done'],
    ])('leaves rather than veils when a labelled end lands with the task in %s', async (_column, swimlaneId) => {
      seedRoledBoard('sess-a');
      await renderSessionScreen();

      await act(() => {
        moveTaskToColumn(swimlaneId);
      });
      await act(() => {
        pushSessionEnded('sess-a', { spawnProgressLabel: 'Switching model...' });
      });

      expectNoSwapSurface();
      expect(screen.queryByText('Switching model...')).toBeNull();
      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
    });
  });
});

/**
 * selectChatLens (src/state/transcriptStore.ts) exists because this screen and
 * ChatPane used to compute the chat lens with two different inline rules and
 * diverged: the terminal was told to start its clean-feed parser while the
 * pane still showed "Loading conversation...", which re-keys TerminalPane's
 * init and re-initialises the WebView for nothing. tests/unit/transcriptStore
 * .test.ts pins the pure selector; these pin that SessionScreen actually
 * forwards its answer to TerminalTab as `cleanFeedEnabled`, so a reintroduced
 * second inline predicate here fails a test instead of nothing.
 */
describe('SessionScreen terminal clean-feed forwarding', () => {
  beforeEach(() => {
    resetRouterMocks();
    mockParams = { taskId: 'task-1', sessionId: 'sess-a' };
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useTranscriptStore.getState().reset();
    useSettingsStore.setState({ hydrated: true });
  });

  it('does not enable the clean feed before a transcript window has landed', async () => {
    seedTaskWithSession('sess-a');
    await renderSessionScreen();

    expect(screen.getByTestId('stub-terminal-tab').props.accessibilityState).toEqual({ selected: false });
  });

  it('enables the clean feed once the window lands empty (the reading-view lens)', async () => {
    seedTaskWithSession('sess-a');
    useTranscriptStore.getState().retainSession('sess-a');
    useTranscriptStore.getState().applyWindow('sess-a', { revision: 1, totalEntries: 0, startIndex: 0, entries: [] });
    await renderSessionScreen();

    expect(screen.getByTestId('stub-terminal-tab').props.accessibilityState).toEqual({ selected: true });
  });

  /** Mutation that reddens this: drop the `mode === 'chat'` half of readingViewShown. */
  it('says the reading view is shown only while Chat is the lens', async () => {
    seedTaskWithSession('sess-a');
    useTranscriptStore.getState().retainSession('sess-a');
    useTranscriptStore.getState().applyWindow('sess-a', { revision: 1, totalEntries: 0, startIndex: 0, entries: [] });
    await renderSessionScreen();
    const readingView = (): unknown => screen.getByTestId('stub-terminal-tab', { includeHiddenElements: true }).props.accessibilityValue;
    await fireEvent.press(screen.getByTestId('session-mode-terminal'));
    expect(readingView()).toEqual({ text: 'reading-view-hidden' });

    await fireEvent.press(screen.getByTestId('session-mode-chat'));
    expect(readingView()).toEqual({ text: 'reading-view-shown' });
  });

  /** Mutation that reddens this: drop the `chatFallbackActive` half of readingViewShown. */
  it('does not say the reading view is shown when Chat shows a structured transcript', async () => {
    seedTaskWithSession('sess-a');
    useTranscriptStore.getState().retainSession('sess-a');
    useTranscriptStore.getState().applyWindow('sess-a', {
      revision: 1,
      totalEntries: 1,
      startIndex: 0,
      entries: [userEntryFixture()],
    });
    await renderSessionScreen();
    await fireEvent.press(screen.getByTestId('session-mode-chat'));

    expect(screen.getByTestId('stub-session-input-bar').props.accessibilityLabel).toBe('chat');
    expect(screen.getByTestId('stub-terminal-tab', { includeHiddenElements: true }).props.accessibilityValue).toEqual({
      text: 'reading-view-hidden',
    });
  });

  it('disables the clean feed once the window carries real entries (a structured transcript)', async () => {
    seedTaskWithSession('sess-a');
    useTranscriptStore.getState().retainSession('sess-a');
    useTranscriptStore.getState().applyWindow('sess-a', {
      revision: 1,
      totalEntries: 1,
      startIndex: 0,
      entries: [userEntryFixture()],
    });
    await renderSessionScreen();

    expect(screen.getByTestId('stub-terminal-tab').props.accessibilityState).toEqual({ selected: false });
  });
});
