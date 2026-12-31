import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as Reanimated from 'react-native-reanimated';
import type { ActivityEventPayload } from '@kangentic/protocol';
import { ThemeProvider, darkTerminalTheme } from '@/components';
import { ScreenMotionOverride } from '@/components/motion/ScreenMotion';
import {
  CommandTerminalScreen,
  type CommandTerminalRouteParams,
  RESUME_FAILED_TITLE,
  RESUMING_CONVERSATION_CAPTION,
  START_FAILURE_HOLD_MS,
  STARTING_COMMAND_TERMINAL_CAPTION,
  START_FAILED_TITLE,
  UNLISTED_TERMINAL_GRACE_MS,
} from '@/screens/terminals/CommandTerminalScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useCommandTerminalStore } from '@/state/commandTerminalStore';
import { useTerminalUiStore } from '@/state/terminalUiStore';
import { closeSessionScreen, openSessionScreen } from '@/connection/actions';
import { streamSnapshotFixture } from '@/devsupport/desktopFixtures';
import { getOpenNotificationSurfaces } from '@/notifications/notificationSignals';
import { commandTerminalWireFixture, seedCommandTerminalBoard, setBoardCommandTerminals } from '../helpers/commandTerminals';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

// The real SessionInputBar mounts the composer, which pulls in the dictation engine.
jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: jest.fn().mockReturnValue(true),
    requestPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
    start: jest.fn(),
    stop: jest.fn(),
  },
  useSpeechRecognitionEvent: jest.fn(),
}));

let mockParams: CommandTerminalRouteParams = {};
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockRouterSetParams = jest.fn();
const mockCanGoBack = jest.fn(() => true);
// ONE object, as expo-router's own `router` is: the leave effect keys its
// callback on the router, and a fresh object per render would re-run it (and
// re-pop) on every render, which no real app does.
const mockRouter = { back: mockBack, replace: mockReplace, setParams: mockRouterSetParams, canGoBack: mockCanGoBack, push: jest.fn() };
// The screen's own navigation object, the one it writes its session through.
// ONE object for the same reason: expo-router caches it per route, and the
// write effect keys on it.
const mockNavigationSetParams = jest.fn();
const mockNavigation = { setParams: mockNavigationSetParams };
/** expo-router 58's own words (global-state/router.js, `assertIsMounted`), Sentry MOBILE-K's title. */
const ROUTER_SET_PARAMS_ERROR =
  'Attempted to navigate before mounting the Root Layout component. Ensure the Root Layout component is rendering a Slot, or other navigator on the first render.';
// Whether the screen is the focused route. Focused by default (beforeEach resets
// it), so a test that never touches it sees the screen as it always was: focused
// for its whole life. `mockSetFocused` is the test's stand-in for a route being
// pushed over the screen (false) and popped off again (true).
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
    useLocalSearchParams: () => mockParams,
    useRouter: () => mockRouter,
    useNavigation: () => mockNavigation,
    // The real one throws outside a navigator. It runs the effect while the
    // route is focused, runs its cleanup on blur, and runs it again when focus
    // returns, which is all the screen's focus-gated leave depends on.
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

// The lens this screen reports to the crash reporter (task #152). Recorded
// rather than run: what this file can pin is the wiring, which screen name and
// which lens the Command Terminal screen hands the hook.
const mockUseReportedLens = jest.fn();
jest.mock('@/navigation/screenTracking', () => ({
  useReportedLens: (screenName: string, lens: string) => mockUseReportedLens(screenName, lens),
}));

const mockStopCommandTerminal = jest.fn();
const mockWriteTerminal = jest.fn();
jest.mock('@/connection/actions', () => ({
  openSessionScreen: jest.fn(),
  closeSessionScreen: jest.fn(),
  stopCommandTerminal: (sessionId: string) => mockStopCommandTerminal(sessionId),
  writeTerminal: (sessionId: string, data: string) => mockWriteTerminal(sessionId, data),
  sendUserMessage: jest.fn().mockResolvedValue(undefined),
  setDiffWatch: jest.fn(),
}));

// The panes are heavy (xterm WebView, FlashList transcript, diff list). This
// test is about the screen's binding, navigation and INPUT GATE, so each becomes
// a marker that records the props the screen hands it. The footer stays REAL:
// the gate's footer half is `session-input-row`'s pointerEvents, which a stub
// cannot show.
const mockTerminalTabProps: { current: { sessionId: string | null; inputEnabled?: boolean; active: boolean } | null } = { current: null };
jest.mock('@/screens/task/TerminalTab', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    TerminalTab: (props: { sessionId: string | null; inputEnabled?: boolean; active: boolean }) => {
      mockTerminalTabProps.current = props;
      return ReactModule.createElement(View, { testID: 'stub-terminal-tab' });
    },
  };
});

const mockChatPaneProps: { current: { taskId: string; sessionId: string | null; projectId: string | null } | null } = { current: null };
jest.mock('@/screens/task/ChatPane', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    ChatPane: (props: { taskId: string; sessionId: string | null; projectId: string | null }) => {
      mockChatPaneProps.current = props;
      return ReactModule.createElement(View, { testID: 'stub-chat-pane' });
    },
  };
});

const mockChangesTabProps: { current: { taskId: string | null; projectId: string | null; isActive: boolean } | null } = { current: null };
jest.mock('@/screens/task/ChangesTab', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    ChangesTab: (props: { taskId: string | null; projectId: string | null; isActive: boolean }) => {
      mockChangesTabProps.current = props;
      return ReactModule.createElement(View, { testID: 'stub-changes-tab' });
    },
  };
});

const openSessionScreenMock = openSessionScreen as jest.Mock;
const closeSessionScreenMock = closeSessionScreen as jest.Mock;

const PROJECT_ID = 'project-1';
const SESSION_ID = 'terminal-1';

function renderScreen(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <CommandTerminalScreen />
    </ThemeProvider>,
  );
}

function seedListedTerminal(overrides: { named?: boolean; name?: string } = {}): void {
  seedCommandTerminalBoard({
    terminals: [
      commandTerminalWireFixture({
        sessionId: SESSION_ID,
        projectId: PROJECT_ID,
        slot: 1,
        name: overrides.name ?? 'Command Terminal 1',
        named: overrides.named ?? false,
      }),
    ],
  });
}

function pushActivityEvent(payload: ActivityEventPayload, sessionId: string = SESSION_ID): void {
  useActivityStore.getState().applyActivityEvent({ kind: 'activity', sessionId, taskId: '', payload });
}

/** The desktop classifying the terminal's agent: its first activity push flips `activityObserved`. */
function classifyAgent(sessionId: string = SESSION_ID): void {
  pushActivityEvent({ type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }, sessionId);
}

function inputRow(): ReturnType<typeof screen.getByTestId> {
  return screen.getByTestId('session-input-row', { includeHiddenElements: true });
}

describe('CommandTerminalScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Reset, not only cleared: a throwing implementation outlives clearAllMocks.
    mockRouterSetParams.mockReset();
    mockCanGoBack.mockReturnValue(true);
    mockIsFocused = true;
    mockFocusListeners.clear();
    mockParams = {};
    mockTerminalTabProps.current = null;
    mockChatPaneProps.current = null;
    mockChangesTabProps.current = null;
    mockWriteTerminal.mockResolvedValue(undefined);
    mockStopCommandTerminal.mockResolvedValue(undefined);
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useCommandTerminalStore.getState().reset();
    useTerminalUiStore.setState({ paintedSessionIds: {} });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('opened from a launch that is still starting', () => {
    let launchId: string;

    beforeEach(() => {
      seedCommandTerminalBoard({ terminals: [] });
      launchId = useCommandTerminalStore.getState().beginLaunch(PROJECT_ID, 2);
      mockParams = { launchId, projectId: PROJECT_ID };
    });

    it('opens at once on the desktop\'s own words, under the predicted title', async () => {
      await renderScreen();

      const startingFace = screen.getByTestId('command-terminal-starting');
      expect(startingFace.props.accessibilityLabel).toBe(STARTING_COMMAND_TERMINAL_CAPTION);
      expect(screen.getByText('Starting Command Terminal...')).toBeTruthy();
      expect(screen.getByTestId('command-terminal-title')).toHaveTextContent('Command Terminal 2');
      expect(screen.queryByTestId('command-terminal-start-failed')).toBeNull();
    });

    it('binds no session yet, and holds input', async () => {
      await renderScreen();

      expect(openSessionScreenMock).not.toHaveBeenCalled();
      expect(mockNavigationSetParams).not.toHaveBeenCalled();
      expect(mockTerminalTabProps.current?.sessionId).toBeNull();
      expect(mockTerminalTabProps.current?.inputEnabled).toBe(false);
    });

    it('disables Stop, and a tap on it stops and leaves nothing', async () => {
      await renderScreen();

      const stopButton = screen.getByTestId('command-terminal-stop');
      expect(stopButton.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      await fireEvent.press(stopButton);

      expect(mockStopCommandTerminal).not.toHaveBeenCalled();
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('shows no "Command Terminal" pill, since the predicted title already says it', async () => {
      await renderScreen();

      expect(screen.queryByTestId('command-terminal-pill')).toBeNull();
    });

    it('binds the session, writes it into the route and enables Stop when the launch flips to started', async () => {
      await renderScreen();

      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 2, name: 'Command Terminal 2' });
      });

      expect(openSessionScreenMock).toHaveBeenCalledTimes(1);
      expect(openSessionScreenMock).toHaveBeenCalledWith('terminal-9');
      // Written into the route so a remount binds the same terminal rather than a launch that is gone.
      expect(mockNavigationSetParams).toHaveBeenCalledWith({ sessionId: 'terminal-9' });
      expect(mockTerminalTabProps.current?.sessionId).toBe('terminal-9');
      expect(screen.getByTestId('command-terminal-stop').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    });

    /**
     * Sentry MOBILE-K. The router's `setParams` is the one navigating method that
     * is not queued: it throws at the call site while expo-router's module-level
     * navigation ref is null, and that happened under this screen, mounted and
     * focused. The call sat in a passive effect, so the throw reached the root
     * error boundary and the app became the error screen.
     *
     * The mock throws what the library throws. Mutation seen failing: writing
     * through `router.setParams` again, which is how the screen shipped. The
     * `act` below rejects with that message and nothing after it runs.
     */
    it('binds the started terminal and throws nothing while the router refuses setParams', async () => {
      mockRouterSetParams.mockImplementation(() => {
        throw new Error(ROUTER_SET_PARAMS_ERROR);
      });
      await renderScreen();

      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 2, name: 'Command Terminal 2' });
      });

      expect(openSessionScreenMock).toHaveBeenCalledWith('terminal-9');
      expect(screen.getByTestId('stub-terminal-tab')).toBeTruthy();
      expect(mockTerminalTabProps.current?.sessionId).toBe('terminal-9');
      expect(mockNavigationSetParams).toHaveBeenCalledTimes(1);
      expect(mockNavigationSetParams).toHaveBeenCalledWith({ sessionId: 'terminal-9' });
      expect(mockRouterSetParams).not.toHaveBeenCalled();
    });

    /**
     * What the write is FOR. A remount (the OS restoring the screen) finds its
     * launch gone and has only the route to go on, so the params the first mount
     * wrote have to bind the same terminal, with nothing left to write back.
     *
     * Mutation seen failing: seeding `boundSessionId` with null instead of the
     * route's session (nothing is opened on the second mount).
     */
    it('binds the same terminal on a remount, from the session it wrote into the route, once its launch is gone', async () => {
      mockNavigationSetParams.mockImplementationOnce((written: CommandTerminalRouteParams) => {
        mockParams = { ...mockParams, ...written };
      });
      const { unmount } = await renderScreen();
      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 2, name: 'Command Terminal 2' });
      });
      expect(mockParams).toEqual({ launchId, projectId: PROJECT_ID, sessionId: 'terminal-9' });

      await unmount();
      await act(() => {
        useCommandTerminalStore.getState().clearLaunch(launchId);
      });
      openSessionScreenMock.mockClear();
      mockNavigationSetParams.mockClear();
      mockTerminalTabProps.current = null;
      await renderScreen();

      expect(openSessionScreenMock).toHaveBeenCalledWith('terminal-9');
      expect(mockTerminalTabProps.current).toEqual(expect.objectContaining({ sessionId: 'terminal-9' }));
      expect(mockNavigationSetParams).not.toHaveBeenCalled();
    });

    it('stops the BOUND session, once, and leaves, after the launch started', async () => {
      await renderScreen();
      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 2, name: 'Command Terminal 2' });
      });

      await fireEvent.press(screen.getByTestId('command-terminal-stop'));

      expect(mockStopCommandTerminal).toHaveBeenCalledTimes(1);
      expect(mockStopCommandTerminal).toHaveBeenCalledWith('terminal-9');
      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it('takes the started launch\'s name as the title until the board lists the terminal', async () => {
      await renderScreen();

      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 3, name: 'Command Terminal 3' });
      });

      expect(screen.getByTestId('command-terminal-title')).toHaveTextContent('Command Terminal 3');
    });

    it('does not treat a started terminal the board has not listed yet as over, however long that takes', async () => {
      jest.useFakeTimers();
      await renderScreen();
      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 2, name: 'Command Terminal 2' });
      });

      await act(() => {
        jest.advanceTimersByTime(UNLISTED_TERMINAL_GRACE_MS * 5);
      });

      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
    });

    /**
     * The terminal on screen is what clears its own alerts (the reconciler's
     * clear on open). Nothing is claimed before a session is bound; the claim
     * is the terminal's session, held while focused, released under a pushed
     * route, and back on the pop.
     */
    it('claims its bound terminal as an open notification surface only while focused', async () => {
      const { unmount } = await renderScreen();
      expect(getOpenNotificationSurfaces()).toEqual([]);

      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 2, name: 'Command Terminal 2' });
      });
      expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'command-terminal', sessionId: 'terminal-9' }]);

      await act(() => mockSetFocused(false));
      expect(getOpenNotificationSurfaces()).toEqual([]);
      await act(() => mockSetFocused(true));
      expect(getOpenNotificationSurfaces()).toEqual([{ kind: 'command-terminal', sessionId: 'terminal-9' }]);

      await unmount();
      expect(getOpenNotificationSurfaces()).toEqual([]);
    });

    it('releases the session screen it opened when it unmounts', async () => {
      const { unmount } = await renderScreen();
      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 2, name: 'Command Terminal 2' });
      });
      expect(closeSessionScreenMock).not.toHaveBeenCalled();

      await unmount();

      expect(closeSessionScreenMock).toHaveBeenCalledWith('terminal-9');
    });
  });

  describe('opened from a launch that fails', () => {
    let launchId: string;

    beforeEach(() => {
      seedCommandTerminalBoard({ terminals: [] });
      launchId = useCommandTerminalStore.getState().beginLaunch(PROJECT_ID, 1);
      mockParams = { launchId, projectId: PROJECT_ID };
    });

    it('shows the reason in place of the starting face, and holds input and Stop', async () => {
      await renderScreen();

      await act(() => {
        useCommandTerminalStore.getState().markLaunchFailed(launchId, 'Command Terminal limit reached');
      });

      expect(screen.getByTestId('command-terminal-start-failed')).toBeTruthy();
      expect(screen.getByText(START_FAILED_TITLE)).toBeTruthy();
      expect(screen.getByTestId('command-terminal-start-failed-reason')).toHaveTextContent('Command Terminal limit reached');
      expect(screen.queryByTestId('command-terminal-starting')).toBeNull();
      expect(mockTerminalTabProps.current?.inputEnabled).toBe(false);
      expect(screen.getByTestId('command-terminal-stop').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    });

    it('holds the line for START_FAILURE_HOLD_MS, then goes back', async () => {
      jest.useFakeTimers();
      await renderScreen();
      await act(() => {
        useCommandTerminalStore.getState().markLaunchFailed(launchId, 'Command Terminal limit reached');
      });

      await act(() => {
        jest.advanceTimersByTime(START_FAILURE_HOLD_MS - 1);
      });
      expect(mockBack).not.toHaveBeenCalled();
      expect(screen.getByTestId('command-terminal-start-failed')).toBeTruthy();

      await act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('goes home instead when there is nothing behind it', async () => {
      jest.useFakeTimers();
      mockCanGoBack.mockReturnValue(false);
      await renderScreen();
      await act(() => {
        useCommandTerminalStore.getState().markLaunchFailed(launchId, 'Command Terminal limit reached');
      });

      await act(() => {
        jest.advanceTimersByTime(START_FAILURE_HOLD_MS);
      });

      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReplace).toHaveBeenCalledWith('/');
    });

    it('clears the failed launch on the way out, so a later visit cannot find it', async () => {
      const { unmount } = await renderScreen();
      await act(() => {
        useCommandTerminalStore.getState().markLaunchFailed(launchId, 'Command Terminal limit reached');
      });
      expect(useCommandTerminalStore.getState().launchesById[launchId]).toBeDefined();

      await unmount();

      expect(useCommandTerminalStore.getState().launchesById[launchId]).toBeUndefined();
    });
  });

  /**
   * Protocol 0.24.0 (task #160, design changes 3 and 5): a resume opens the
   * terminal's screen the way a start does, titled by its conversation, in the
   * desktop's own words for a resume.
   */
  describe('opened from a resume of an Earlier conversation', () => {
    let launchId: string;

    beforeEach(() => {
      seedCommandTerminalBoard({ terminals: [], earlierOffered: true });
      launchId = useCommandTerminalStore.getState().beginLaunch(PROJECT_ID, 2, {
        agentSessionId: 'conversation-a',
        name: 'Why does the cart badge lag behind checkout?',
      });
      mockParams = { launchId, projectId: PROJECT_ID };
    });

    it('opens at once on "Resuming conversation...", titled by the conversation', async () => {
      await renderScreen();

      expect(screen.getByTestId('command-terminal-starting').props.accessibilityLabel).toBe(RESUMING_CONVERSATION_CAPTION);
      expect(screen.getByTestId('command-terminal-starting-caption')).toHaveTextContent('Resuming conversation...');
      expect(screen.getByTestId('command-terminal-title')).toHaveTextContent('Why does the cart badge lag behind checkout?');
    });

    /**
     * The launch is cleared once a board lists the terminal, and the starting
     * face can outlast that (the first frame has not painted). Mutation seen
     * failing: reading `launch.resumeAgentSessionId` at render time instead of
     * the latch - the caption falls back to the start's words.
     */
    it('keeps saying it is resuming after its launch is cleared, until the first frame paints', async () => {
      await renderScreen();
      await act(() => {
        useCommandTerminalStore.getState().markLaunchStarted(launchId, { sessionId: 'terminal-9', slot: 2, name: 'Why does the cart badge lag behind checkout?' });
      });

      await act(() => {
        useCommandTerminalStore.getState().clearLaunch(launchId);
      });

      expect(screen.getByTestId('command-terminal-starting-caption')).toHaveTextContent('Resuming conversation...');
    });

    it('shows the desktop\'s title for a refused resume over the desktop\'s own words', async () => {
      await renderScreen();

      await act(() => {
        useCommandTerminalStore.getState().markLaunchFailed(launchId, 'That conversation can no longer be resumed.');
      });

      expect(screen.getByTestId('command-terminal-start-failed-title')).toHaveTextContent(RESUME_FAILED_TITLE);
      expect(RESUME_FAILED_TITLE).toBe("Couldn't resume conversation");
      expect(screen.getByTestId('command-terminal-start-failed-reason')).toHaveTextContent('That conversation can no longer be resumed.');
    });

    it('leaves a New\'s words alone (the control)', async () => {
      const newLaunchId = useCommandTerminalStore.getState().beginLaunch(PROJECT_ID, 3);
      mockParams = { launchId: newLaunchId, projectId: PROJECT_ID };
      await renderScreen();

      expect(screen.getByTestId('command-terminal-starting-caption')).toHaveTextContent(STARTING_COMMAND_TERMINAL_CAPTION);
      await act(() => {
        useCommandTerminalStore.getState().markLaunchFailed(newLaunchId, 'x');
      });
      expect(screen.getByTestId('command-terminal-start-failed-title')).toHaveTextContent(START_FAILED_TITLE);
    });
  });

  describe('opened for a listed terminal (by session)', () => {
    beforeEach(() => {
      mockParams = { sessionId: SESSION_ID, projectId: PROJECT_ID };
    });

    it('titles itself with the terminal\'s name and binds the session', async () => {
      seedListedTerminal({ name: 'Fix the flaky login test', named: true });
      await renderScreen();

      expect(screen.getByTestId('command-terminal-title')).toHaveTextContent('Fix the flaky login test');
      expect(openSessionScreenMock).toHaveBeenCalledWith(SESSION_ID);
      // The route already carries the session: nothing to write back.
      expect(mockNavigationSetParams).not.toHaveBeenCalled();
      expect(mockTerminalTabProps.current?.sessionId).toBe(SESSION_ID);
    });

    it('shows the "Command Terminal" pill once the terminal has a name of its own', async () => {
      seedListedTerminal({ name: 'Fix the flaky login test', named: true });
      await renderScreen();

      expect(screen.getByTestId('command-terminal-pill')).toHaveTextContent('Command Terminal');
    });

    it('shows NO pill for an unnamed terminal, whose title already says it', async () => {
      seedListedTerminal({ name: 'Command Terminal 1', named: false });
      await renderScreen();

      expect(screen.getByTestId('command-terminal-title')).toHaveTextContent('Command Terminal 1');
      expect(screen.queryByTestId('command-terminal-pill')).toBeNull();
    });

    it('draws the pill as soon as the desktop names the terminal under an open screen', async () => {
      seedListedTerminal({ name: 'Command Terminal 1', named: false });
      await renderScreen();
      expect(screen.queryByTestId('command-terminal-pill')).toBeNull();

      await act(() => {
        setBoardCommandTerminals(PROJECT_ID, [
          commandTerminalWireFixture({ sessionId: SESSION_ID, projectId: PROJECT_ID, name: 'Fix the flaky login test', named: true }),
        ]);
      });

      expect(screen.getByTestId('command-terminal-pill')).toBeTruthy();
      expect(screen.getByTestId('command-terminal-title')).toHaveTextContent('Fix the flaky login test');
    });

    it('titles a terminal the board does not list (yet) with the generic title, and no pill', async () => {
      seedCommandTerminalBoard({ terminals: [] });
      await renderScreen();

      expect(screen.getByTestId('command-terminal-title')).toHaveTextContent('Command Terminal');
      expect(screen.queryByTestId('command-terminal-pill')).toBeNull();
    });

    it('mounts the three lenses on the terminal\'s own project, with no task', async () => {
      seedListedTerminal();
      await renderScreen();

      expect(mockTerminalTabProps.current?.active).toBe(true);
      // A terminal has no task: Chat reads the conversation by session alone
      // (CommandTerminalScreen.chat.test.tsx), and Changes is the PROJECT
      // folder's diff.
      expect(mockChatPaneProps.current).toEqual(expect.objectContaining({ taskId: '', sessionId: SESSION_ID, projectId: PROJECT_ID }));
      expect(mockChangesTabProps.current).toEqual(expect.objectContaining({ taskId: null, projectId: PROJECT_ID, isActive: false }));
    });

    /**
     * Protocol 0.32.0: the Terminal lens's paperclip is live only where the
     * terminal's PROJECT board offers attachments, so the screen has to hand
     * the footer its project. Mutation seen failing: dropping `projectId` from
     * the SessionInputBar props (the paperclip stayed disabled on an offering
     * board).
     */
    it.each([
      [true, false],
      [false, true],
    ])('makes the footer paperclip follow the project board\'s attachmentsOffered=%s (disabled=%s)', async (attachmentsOffered, disabled) => {
      seedCommandTerminalBoard({
        attachmentsOffered,
        terminals: [commandTerminalWireFixture({ sessionId: SESSION_ID, projectId: PROJECT_ID, slot: 1 })],
      });
      await renderScreen();

      const paperclip = screen.getByTestId('quick-key-attach', { includeHiddenElements: true });
      expect(paperclip.props.accessibilityState).toEqual(expect.objectContaining({ disabled }));
    });

    it('goes back from the header\'s back button', async () => {
      seedListedTerminal();
      await renderScreen();

      await fireEvent.press(screen.getByTestId('command-terminal-back'));

      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockStopCommandTerminal).not.toHaveBeenCalled();
    });

    it('holds "Starting Command Terminal..." over the terminal until its first frame paints', async () => {
      seedListedTerminal();
      await renderScreen();
      expect(screen.getByTestId('command-terminal-starting')).toBeTruthy();

      await act(() => {
        useTerminalUiStore.getState().markTerminalPainted(SESSION_ID);
      });

      expect(screen.queryByTestId('command-terminal-starting')).toBeNull();
    });

    /**
     * motion-conventions.md: a loop must stop even when what it waits for never
     * comes, and a terminal whose first frame never paints is exactly that. The
     * starting face's cursor blinks on the wait-cursor interval and holds still
     * (at the blink's mid opacity, on the plain View branch) once
     * `terminalWaitCursor.holdAfterMs` has passed. The cursor's opacity is the
     * mechanism: BlinkingBlock toggles it every interval, the still branch
     * never does, so "still at the resting opacity across a further interval"
     * is a blink that stopped, not a frame that happened to land.
     *
     * Mutation seen failing: dropping `&& !blinkExpired` from the `blinking`
     * prop in StartingFace (the cursor kept toggling past the bound: "Expected:
     * 0.575, Received: 1", the fiftieth toggle landing lit).
     */
    it('blinks the starting cursor on the wait-cursor interval and holds it still once holdAfterMs has passed', async () => {
      const { intervalMs, opacityMin, opacityMax } = darkTerminalTheme.motion.waitCursorBlink;
      const restingOpacity = (opacityMin + opacityMax) / 2;
      const { holdAfterMs } = darkTerminalTheme.motion.terminalWaitCursor;
      const cursorOpacity = (): number =>
        StyleSheet.flatten(screen.getByTestId('command-terminal-starting-cursor').props.style).opacity as number;
      jest.useFakeTimers();
      seedListedTerminal();
      await renderScreen();

      // Blinking: lit at mount, dim one interval later.
      expect(cursorOpacity()).toBe(opacityMax);
      await act(() => {
        jest.advanceTimersByTime(intervalMs);
      });
      expect(cursorOpacity()).toBe(opacityMin);

      // One millisecond short of the bound it is still a blinking cursor (lit
      // or dim, never the resting mid opacity)...
      await act(() => {
        jest.advanceTimersByTime(holdAfterMs - intervalMs - 1);
      });
      expect([opacityMin, opacityMax]).toContain(cursorOpacity());

      // ...and at the bound it holds still, and stays there across a further interval.
      await act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(cursorOpacity()).toBe(restingOpacity);
      await act(() => {
        jest.advanceTimersByTime(intervalMs);
      });
      expect(cursorOpacity()).toBe(restingOpacity);
      expect(screen.getByTestId('command-terminal-starting')).toBeTruthy();
    });

    /**
     * The bound above is the third gate on the same prop. The other two keep a
     * cursor from blinking at all: a route pushed over the terminal (the Changes
     * tab's file diff) and OS reduced motion. Both read as "no blink" only by
     * their effect, so the mechanism is the cursor's opacity again: the blink
     * mounts lit at `opacityMax` and toggles, the still branch sits at the
     * resting mid opacity and never moves.
     *
     * Mutation seen failing: dropping `&& screenMotionActive` from the
     * `blinking` prop in StartingFace (the cursor kept blinking under a pushed
     * route: "Expected: 0.575, Received: 1").
     */
    it('holds the starting cursor still while a route is pushed over the terminal', async () => {
      const { intervalMs, opacityMin, opacityMax } = darkTerminalTheme.motion.waitCursorBlink;
      const restingOpacity = (opacityMin + opacityMax) / 2;
      const cursorOpacity = (): number =>
        StyleSheet.flatten(screen.getByTestId('command-terminal-starting-cursor').props.style).opacity as number;
      jest.useFakeTimers();
      seedListedTerminal();
      await render(
        <ThemeProvider>
          <ScreenMotionOverride active={false}>
            <CommandTerminalScreen />
          </ScreenMotionOverride>
        </ThemeProvider>,
      );

      expect(cursorOpacity()).toBe(restingOpacity);
      await act(() => {
        jest.advanceTimersByTime(intervalMs * 3);
      });
      expect(cursorOpacity()).toBe(restingOpacity);
      expect(screen.getByTestId('command-terminal-starting')).toBeTruthy();
    });

    // Mutation seen failing: dropping `!reducedMotion &&` from the same prop
    // ("Expected: 0.575, Received: 1" at mount, the blink lit).
    it('holds the starting cursor still under OS reduced motion', async () => {
      const { intervalMs, opacityMin, opacityMax } = darkTerminalTheme.motion.waitCursorBlink;
      const restingOpacity = (opacityMin + opacityMax) / 2;
      const cursorOpacity = (): number =>
        StyleSheet.flatten(screen.getByTestId('command-terminal-starting-cursor').props.style).opacity as number;
      const reducedMotionSpy = jest.spyOn(Reanimated, 'useReducedMotion').mockReturnValue(true);
      try {
        jest.useFakeTimers();
        seedListedTerminal();
        await renderScreen();

        expect(cursorOpacity()).toBe(restingOpacity);
        await act(() => {
          jest.advanceTimersByTime(intervalMs * 3);
        });
        expect(cursorOpacity()).toBe(restingOpacity);
        expect(screen.getByTestId('command-terminal-starting')).toBeTruthy();
      } finally {
        reducedMotionSpy.mockRestore();
      }
    });

    it('releases the session screen when it unmounts', async () => {
      seedListedTerminal();
      const { unmount } = await renderScreen();

      await unmount();

      expect(closeSessionScreenMock).toHaveBeenCalledWith(SESSION_ID);
    });
  });

  describe('leaving when the terminal ends', () => {
    beforeEach(() => {
      mockParams = { sessionId: SESSION_ID, projectId: PROJECT_ID };
    });

    it('stays put while the terminal lives', async () => {
      seedListedTerminal();
      await renderScreen();
      await act(() => {
        classifyAgent();
      });

      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('goes back on a session-ended for the bound session', async () => {
      seedListedTerminal();
      await renderScreen();

      await act(() => {
        pushActivityEvent({ type: 'session-ended', intentional: true });
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it('ignores a session-ended for some other session', async () => {
      seedListedTerminal();
      await renderScreen();

      await act(() => {
        pushActivityEvent({ type: 'session-ended', intentional: true }, 'some-other-session');
      });

      expect(mockBack).not.toHaveBeenCalled();
    });

    it('goes home instead of back when there is nothing behind it', async () => {
      mockCanGoBack.mockReturnValue(false);
      seedListedTerminal();
      await renderScreen();

      await act(() => {
        pushActivityEvent({ type: 'session-ended', intentional: false });
      });

      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReplace).toHaveBeenCalledWith('/');
    });

    it('goes back when a terminal that was listed disappears from the board', async () => {
      seedListedTerminal();
      await renderScreen();
      expect(mockBack).not.toHaveBeenCalled();

      await act(() => {
        setBoardCommandTerminals(PROJECT_ID, []);
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    /**
     * The leave is focus-gated (`useFocusEffect`): a pop from underneath a route
     * pushed over this screen would pop THAT route instead. Both halves are
     * asserted in one test: the ended terminal does NOT navigate while
     * unfocused, and DOES, once, when focus returns (a leave that never ran
     * would pass the first half alone).
     *
     * Mutation seen failing: swapping `useFocusEffect(` for a plain
     * `useEffect(` in CommandTerminalScreen (the leave fired while a route sat
     * over the screen: "Expected number of calls: 0, Received number of calls: 1").
     */
    it('does not leave while a route is pushed over it, then leaves once when focus returns (session-ended)', async () => {
      seedListedTerminal();
      await renderScreen();
      await act(() => {
        mockSetFocused(false);
      });

      await act(() => {
        pushActivityEvent({ type: 'session-ended', intentional: false });
      });
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();

      await act(() => {
        mockSetFocused(true);
      });
      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
    });

    /** The same gate on the other way a terminal ends: it drops off the board's listing. Same mutation, same failure. */
    it('does not leave while a route is pushed over it, then leaves once when focus returns (listing dropped)', async () => {
      seedListedTerminal();
      await renderScreen();
      await act(() => {
        mockSetFocused(false);
      });

      await act(() => {
        setBoardCommandTerminals(PROJECT_ID, []);
      });
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();

      await act(() => {
        mockSetFocused(true);
      });
      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
    });

    describe('for a terminal no board lists', () => {
      beforeEach(() => {
        jest.useFakeTimers();
        // The board has loaded and does not list it: the notification-tapped-after-it-ended shape.
        seedCommandTerminalBoard({ terminals: [] });
        mockParams = { sessionId: 'ghost-terminal', projectId: PROJECT_ID };
      });

      it('waits out UNLISTED_TERMINAL_GRACE_MS, and not a moment less, before going back', async () => {
        await renderScreen();

        await act(() => {
          jest.advanceTimersByTime(UNLISTED_TERMINAL_GRACE_MS - 1);
        });
        expect(mockBack).not.toHaveBeenCalled();

        await act(() => {
          jest.advanceTimersByTime(1);
        });
        expect(mockBack).toHaveBeenCalledTimes(1);
      });

      it('stays when the board lists it inside the grace (a refresh that was still in flight)', async () => {
        await renderScreen();
        await act(() => {
          jest.advanceTimersByTime(UNLISTED_TERMINAL_GRACE_MS - 1_000);
        });

        await act(() => {
          setBoardCommandTerminals(PROJECT_ID, [commandTerminalWireFixture({ sessionId: 'ghost-terminal', projectId: PROJECT_ID })]);
        });
        await act(() => {
          jest.advanceTimersByTime(UNLISTED_TERMINAL_GRACE_MS * 5);
        });

        expect(mockBack).not.toHaveBeenCalled();
      });

      it('never goes back while its board has not loaded, since an absent listing then says nothing', async () => {
        useBoardStore.getState().reset();
        await renderScreen();

        await act(() => {
          jest.advanceTimersByTime(UNLISTED_TERMINAL_GRACE_MS * 5);
        });

        expect(mockBack).not.toHaveBeenCalled();
      });

      it('never goes back on the grace when the route carries no project to check a board for', async () => {
        mockParams = { sessionId: 'ghost-terminal' };
        await renderScreen();

        await act(() => {
          jest.advanceTimersByTime(UNLISTED_TERMINAL_GRACE_MS * 5);
        });

        expect(mockBack).not.toHaveBeenCalled();
      });
    });
  });

  describe('Stop', () => {
    beforeEach(() => {
      mockParams = { sessionId: SESSION_ID, projectId: PROJECT_ID };
      seedListedTerminal();
    });

    it('stops THIS terminal once, with no confirmation, and goes straight back', async () => {
      await renderScreen();

      await fireEvent.press(screen.getByTestId('command-terminal-stop'));

      expect(mockStopCommandTerminal).toHaveBeenCalledTimes(1);
      expect(mockStopCommandTerminal).toHaveBeenCalledWith(SESSION_ID);
      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/confirm|are you sure/i)).toBeNull();
    });

    it('goes home when there is nothing behind it', async () => {
      mockCanGoBack.mockReturnValue(false);
      await renderScreen();

      await fireEvent.press(screen.getByTestId('command-terminal-stop'));

      expect(mockStopCommandTerminal).toHaveBeenCalledWith(SESSION_ID);
      expect(mockReplace).toHaveBeenCalledWith('/');
    });
  });

  /**
   * Protocol 0.33.0: a phone the desktop narrowed keeps the whole screen. Stop
   * dims without `command-terminal`, the pane stops taking typing without
   * `interactive-terminal`, the lens follows what may be read, and with neither
   * surface granted one line stands in for the panes.
   */
  describe('a phone narrowed by the desktop', () => {
    beforeEach(() => {
      mockParams = { sessionId: SESSION_ID, projectId: PROJECT_ID };
      seedListedTerminal();
      useActivityStore.getState().registerCommandTerminal(SESSION_ID, PROJECT_ID);
      classifyAgent();
    });

    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    it('dims Stop without command-terminal, and a press stops nothing and leaves nothing', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream', 'interactive-terminal'] });
      await renderScreen();

      const stop = screen.getByTestId('command-terminal-stop');
      expect(stop.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      expect((StyleSheet.flatten(stop.props.style) as { opacity?: number }).opacity).toBe(0.4);
      await fireEvent.press(stop);
      expect(mockStopCommandTerminal).not.toHaveBeenCalled();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('keeps Stop live with command-terminal granted', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream', 'command-terminal'] });
      await renderScreen();

      expect(screen.getByTestId('command-terminal-stop').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    });

    it('holds the pane\'s input without interactive-terminal even once the agent is classified, and opens it with the verb', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream'] });
      await renderScreen();
      expect(mockTerminalTabProps.current?.inputEnabled).toBe(false);

      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream', 'interactive-terminal'] });
      });
      expect(mockTerminalTabProps.current?.inputEnabled).toBe(true);
    });

    it('shows Changes, the derived lens, without read-stream', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-diff'] });
      await renderScreen();

      expect(mockChangesTabProps.current?.isActive).toBe(true);
      expect(mockTerminalTabProps.current?.active).toBe(false);
      expect(screen.queryByTestId('command-terminal-output-off')).toBeNull();
    });

    it('says the output is off, over the panes, with neither read-stream nor read-diff', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board'] });
      await renderScreen();

      expect(screen.getByTestId('command-terminal-output-off')).toBeTruthy();
    });
  });

  describe('the header marks', () => {
    beforeEach(() => {
      mockParams = { sessionId: SESSION_ID, projectId: PROJECT_ID };
      seedListedTerminal();
      // The stream feed registers a listed terminal's entry; an activity event
      // for a session with no entry is dropped.
      useActivityStore.getState().registerCommandTerminal(SESSION_ID, PROJECT_ID);
    });

    it('rests muted while the terminal starts', async () => {
      await renderScreen();

      expect(screen.getByTestId('command-terminal-mark-rest')).toBeTruthy();
      expect(screen.getByTestId('command-terminal-stop-mark-rest')).toBeTruthy();
    });

    it('is green once it works, and amber once it needs you', async () => {
      await renderScreen();

      await act(() => {
        classifyAgent();
      });
      expect(screen.getByTestId('command-terminal-mark-working')).toBeTruthy();
      expect(screen.getByTestId('command-terminal-stop-mark-working')).toBeTruthy();

      await act(() => {
        pushActivityEvent({ type: 'activity', state: 'idle', reason: { kind: 'idle' } });
      });
      expect(screen.getByTestId('command-terminal-mark-needs-you')).toBeTruthy();
      expect(screen.getByTestId('command-terminal-stop-mark-needs-you')).toBeTruthy();
    });
  });

  /**
   * THE INPUT GATE. Before the desktop has classified the terminal's agent
   * (`activityObserved`), the PTY can be a bare shell at the project root, and
   * keeping it untyped is the phone's half of the promise that the
   * `command-terminal` verb adds no shell reach. The screen holds input in
   * TWO places that must agree: the terminal pane (`inputEnabled` on
   * TerminalTab, which is what the pane's own message handler and the
   * direct-key field honour) and the footer (the quick keys and the composer
   * go inert and leave the accessibility tree).
   *
   * Both states are asserted, in the same test, so a gate that was open all
   * along cannot pass as held and a gate that never opens cannot pass as open.
   */
  describe('the input gate', () => {
    beforeEach(() => {
      mockParams = { sessionId: SESSION_ID, projectId: PROJECT_ID };
      seedListedTerminal();
      useActivityStore.getState().registerCommandTerminal(SESSION_ID, PROJECT_ID);
    });

    it('holds input in the pane and the footer until the agent is classified, then opens both', async () => {
      await renderScreen();

      // Before: registered but never classified.
      expect(useActivityStore.getState().bySessionId[SESSION_ID]?.activityObserved).toBe(false);
      expect(mockTerminalTabProps.current?.inputEnabled).toBe(false);
      expect(inputRow().props.pointerEvents).toBe('none');
      expect(inputRow().props.accessibilityElementsHidden).toBe(true);
      expect(inputRow().props.importantForAccessibility).toBe('no-hide-descendants');

      await act(() => {
        classifyAgent();
      });

      // After: the desktop has spoken for the agent.
      expect(useActivityStore.getState().bySessionId[SESSION_ID]?.activityObserved).toBe(true);
      expect(mockTerminalTabProps.current?.inputEnabled).toBe(true);
      expect(inputRow().props.pointerEvents).toBe('auto');
      expect(inputRow().props.accessibilityElementsHidden).toBe(false);
      expect(inputRow().props.importantForAccessibility).toBe('auto');
    });

    it('starts open for a terminal whose agent was classified before the screen opened', async () => {
      classifyAgent();
      await renderScreen();

      expect(mockTerminalTabProps.current?.inputEnabled).toBe(true);
      expect(inputRow().props.pointerEvents).toBe('auto');
    });

    it('sends no quick key while held, and sends it once open', async () => {
      await renderScreen();

      await fireEvent.press(screen.getByTestId('quick-key-esc', { includeHiddenElements: true }));
      expect(mockWriteTerminal).not.toHaveBeenCalled();

      await act(() => {
        classifyAgent();
      });
      await fireEvent.press(screen.getByTestId('quick-key-esc'));

      expect(mockWriteTerminal).toHaveBeenCalledTimes(1);
      expect(mockWriteTerminal).toHaveBeenCalledWith(SESSION_ID, expect.any(String));
    });

    /**
     * A crash report names the lens that was showing (task #152). A Command
     * Terminal has its own route name, so its lens must not be reported under
     * the task session's. Mutation that reddens this: removing the
     * `useReportedLens` call, or handing it '/task/[taskId]'.
     */
    it('reports its lens to the crash reporter under its own route name, and again when the lens changes', async () => {
      mockUseReportedLens.mockClear();
      await renderScreen();
      expect(mockUseReportedLens).toHaveBeenLastCalledWith('/command-terminal', 'terminal');

      await fireEvent.press(screen.getByTestId('session-mode-chat'));

      expect(mockUseReportedLens).toHaveBeenLastCalledWith('/command-terminal', 'chat');
    });

    it('holds the composer too: the chat lens footer is inert while held', async () => {
      await renderScreen();

      await fireEvent.press(screen.getByTestId('session-mode-chat'));

      expect(inputRow().props.pointerEvents).toBe('none');
      expect(screen.queryByTestId('composer-input')).toBeNull();
      expect(screen.getByTestId('composer-input', { includeHiddenElements: true })).toBeTruthy();

      await act(() => {
        classifyAgent();
      });

      expect(inputRow().props.pointerEvents).toBe('auto');
      expect(screen.getByTestId('composer-input')).toBeTruthy();
    });

    it('opens on a permission prompt too, since an agent that is asking is an agent that is up', async () => {
      await renderScreen();
      expect(mockTerminalTabProps.current?.inputEnabled).toBe(false);

      await act(() => {
        pushActivityEvent({ type: 'permission', promptId: `${SESSION_ID}:tool-1`, pending: true });
      });

      expect(mockTerminalTabProps.current?.inputEnabled).toBe(true);
    });

    it('stays held on a snapshot that carries no activity state, which is the desktop saying it has not classified the agent', async () => {
      await renderScreen();

      await act(() => {
        useActivityStore
          .getState()
          .applySnapshot(SESSION_ID, '', PROJECT_ID, streamSnapshotFixture({ activity: { state: null, reason: null } }));
      });

      expect(mockTerminalTabProps.current?.inputEnabled).toBe(false);
      expect(inputRow().props.pointerEvents).toBe('none');
    });

    it('opens on a snapshot that carries an activity state', async () => {
      await renderScreen();

      await act(() => {
        useActivityStore
          .getState()
          .applySnapshot(SESSION_ID, '', PROJECT_ID, streamSnapshotFixture({ activity: { state: 'idle', reason: null } }));
      });

      expect(mockTerminalTabProps.current?.inputEnabled).toBe(true);
      expect(inputRow().props.pointerEvents).toBe('auto');
    });
  });
});
