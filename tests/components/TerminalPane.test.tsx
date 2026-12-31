import React from 'react';
import {
  AppState,
  DeviceEventEmitter,
  Linking,
  StyleSheet,
  type AppStateStatus,
  type NativeEventSubscription,
} from 'react-native';
import { act, fireEvent, render, screen, waitFor, type RenderResult } from '@testing-library/react-native';
import * as Reanimated from 'react-native-reanimated';
import { ThemeProvider, darkTerminalTheme } from '@/components';
import { ScreenMotionOverride } from '@/components/motion/ScreenMotion';
import { TerminalPane } from '@/components/terminal/TerminalPane';
import { TERMINAL_WAIT_CAPTION_AFTER_MS } from '@/components/terminal/TerminalWaitOverlay';
import { decodeHostMessage } from '@/terminal/terminalBridge';
import {
  appendChunk,
  releaseTerminal,
  resetTerminalFeed,
  retainTerminal,
  seedScrollback,
  setTerminalDimensions,
} from '@/state/terminalFeed';
import { selectTerminalPainted, useTerminalUiStore } from '@/state/terminalUiStore';
import { useActivityStore } from '@/state/activityStore';
import { selectQuestionRound, useQuestionRoundStore } from '@/state/questionRoundStore';
import { useChannelStore } from '@/state/channelStore';

jest.mock('@/connection/actions', () => ({
  writeTerminal: jest.fn().mockResolvedValue(undefined),
  refreshTerminalStream: jest.fn(),
}));

// The real module is a hard no-op without EXPO_PUBLIC_KANGENTIC_CONNECTION_TRACE=1
// (never set here), so mocked directly to observe the 'terminal-renderer' call's
// exact field shape - the whole point of the renderer report being routed through
// the trace rather than the bare console.log it replaced.
// A holder, like the probe's below: a test turns the trace build on to see the
// init ask for the link-stats report.
const mockConnectionTraceEnabled = { current: false };
jest.mock('@/devsupport/connectionTrace', () => ({
  traceConnection: jest.fn(),
  connectionTraceEnabled: () => mockConnectionTraceEnabled.current,
}));

// The retention probe is compiled out without its build flag; a holder lets a
// test select an arm (the measured fit) and the rest see the shipped 'off'.
const mockRetentionProbeVariant = { current: 'off' };
jest.mock('@/devsupport/retentionProbe', () => ({
  getRetentionProbeVariant: () => mockRetentionProbeVariant.current,
}));

// An in-memory stand-in keeps the component tier free of the native module and
// lets a test read back what was written: the pane used to persist a
// remembered fit size here, and nothing may be remembered across opens now.
jest.mock('expo-secure-store', () => {
  const stored = new Map<string, string>();
  return {
    getItemAsync: (key: string) => Promise.resolve(stored.get(key) ?? null),
    setItemAsync: (key: string, value: string) => {
      stored.set(key, value);
      return Promise.resolve();
    },
    __stored: stored,
  };
});

// Drives the foreground/background transitions the pane refits on.
// Spied on the real AppState (registered in beforeEach) rather than mocked as
// a module: react-native re-exports it lazily, so replacing the module leaves
// the component with an undefined AppState.
const appStateListeners = new Set<(nextStatus: AppStateStatus) => void>();

function emitAppState(nextStatus: AppStateStatus): void {
  for (const listener of appStateListeners) listener(nextStatus);
}

jest.mock('expo-asset', () => ({
  Asset: {
    fromModule: () => ({
      uri: 'file:///assets/xterm.html',
      localUri: 'file:///assets/xterm.html',
      downloadAsync: jest.fn().mockResolvedValue(undefined),
    }),
  },
}));

// The real multi-touch recognizer is device-only behavior. The chainable stub
// keeps the component renderable AND captures every callback the component
// registers by method name, so a test can fire that callback directly and
// assert what it posts - the pinch lifecycle (onTouchesDown/onStart/
// onTouchesUp/onTouchesCancelled/onFinalize) is plain JS wiring around a
// numberOfTouches threshold, testable without a real recognizer underneath it.
jest.mock('react-native-gesture-handler', () => {
  // A Proxy rather than a fixed method list: the builder is chainable by
  // design, so enumerating the methods in use means every new one added to the
  // component fails here as "onX is not a function" rather than as anything
  // resembling the change that caused it.
  const pinchCallbacksByMethodName: Record<string, (...callbackArguments: unknown[]) => unknown> = {};
  const mockChainablePinch = (): Record<string, (...callbackArguments: unknown[]) => unknown> => {
    const gestureStub = new Proxy(
      {},
      {
        get: (_target, propertyName) => {
          // A function for 'then' would make this object read as a thenable to
          // anything that ever awaits it; hand back undefined for that and for
          // any symbol property rather than capturing them as callbacks.
          if (typeof propertyName !== 'string' || propertyName === 'then') return undefined;
          return (callback: (...callbackArguments: unknown[]) => unknown) => {
            pinchCallbacksByMethodName[propertyName] = callback;
            return gestureStub;
          };
        },
      },
    ) as Record<string, (...callbackArguments: unknown[]) => unknown>;
    return gestureStub;
  };
  return {
    GestureDetector: ({ children }: { children: unknown }) => children,
    Gesture: { Pinch: mockChainablePinch },
    __pinchCallbacksByMethodName: pinchCallbacksByMethodName,
  };
});

// A View passthrough that records the latest props and exposes an imperative
// postMessage spy, so the test can drive onMessage and assert host posts.
jest.mock('react-native-webview', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const mockReact = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  const postMessageMock = jest.fn();
  const capturedProps: { current: Record<string, unknown> | null } = { current: null };
  const MockWebView = mockReact.forwardRef(function MockWebView(props: Record<string, unknown>, ref: unknown) {
    capturedProps.current = props;
    mockReact.useImperativeHandle(ref, () => ({ postMessage: postMessageMock }));
    return mockReact.createElement(View, { testID: props.testID });
  });
  return {
    __esModule: true,
    WebView: MockWebView,
    default: MockWebView,
    __postMessageMock: postMessageMock,
    __capturedProps: capturedProps,
  };
});

// Mocked so the keyboard-focus escape hatch (item 1) can be asserted as a
// call, not a real native focus event RNTL cannot observe.
jest.mock('@/components/terminal/DirectKeyInput', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const mockReact = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  const focusMock = jest.fn();
  const toggleMock = jest.fn();
  const blurMock = jest.fn();
  // The props the pane last handed the direct-key input, so the input gate's
  // forwarding (the pane's `inputEnabled` reaching the field) is observable.
  const lastProps: { current: { sessionId: string; inputEnabled?: boolean } | null } = { current: null };
  const MockDirectKeyInput = mockReact.forwardRef(function MockDirectKeyInput(
    props: { sessionId: string; inputEnabled?: boolean },
    ref: unknown,
  ) {
    lastProps.current = props;
    mockReact.useImperativeHandle(ref, () => ({ toggle: toggleMock, focus: focusMock, blur: blurMock }));
    return mockReact.createElement(View, { testID: 'terminal-direct-key-input' });
  });
  return {
    __esModule: true,
    DirectKeyInput: MockDirectKeyInput,
    __focusMock: focusMock,
    __toggleMock: toggleMock,
    __lastProps: lastProps,
  };
});

interface WebViewMockModule {
  __postMessageMock: jest.Mock;
  __capturedProps: {
    current: {
      onMessage?: (event: { nativeEvent: { data: string } }) => void;
      onLayout?: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void;
      onRenderProcessGone?: () => void;
      onContentProcessDidTerminate?: () => void;
    } | null;
  };
}

interface DirectKeyInputMockModule {
  __focusMock: jest.Mock;
  __toggleMock: jest.Mock;
  __lastProps: { current: { sessionId: string; inputEnabled?: boolean } | null };
}

interface GestureHandlerMockModule {
  __pinchCallbacksByMethodName: Record<string, (...callbackArguments: unknown[]) => unknown>;
}

const webViewMock = jest.requireMock<WebViewMockModule>('react-native-webview');
const actionsMock = jest.requireMock<{ writeTerminal: jest.Mock; refreshTerminalStream: jest.Mock }>(
  '@/connection/actions',
);
const directKeyInputMock = jest.requireMock<DirectKeyInputMockModule>('@/components/terminal/DirectKeyInput');
const gestureHandlerMock = jest.requireMock<GestureHandlerMockModule>('react-native-gesture-handler');
const connectionTraceMock = jest.requireMock<{ traceConnection: jest.Mock }>('@/devsupport/connectionTrace');

async function renderPaneAndReady(isActive = true): Promise<RenderResult> {
  const result = await render(
    <ThemeProvider>
      <TerminalPane sessionId="sess-1" isActive={isActive} />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
  await postFromWebView(JSON.stringify({ type: 'ready' }));
  return result;
}

async function rerenderPane(result: RenderResult, isActive: boolean): Promise<void> {
  await result.rerender(
    <ThemeProvider>
      <TerminalPane sessionId="sess-1" isActive={isActive} />
    </ThemeProvider>,
  );
}

async function postFromWebView(data: string): Promise<void> {
  await act(() => {
    webViewMock.__capturedProps.current?.onMessage?.({ nativeEvent: { data } });
  });
}

/** Fires the WebView's onLayout, as the native layout pass would. */
async function layoutWebView(width: number, height: number): Promise<void> {
  await act(() => {
    webViewMock.__capturedProps.current?.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height } } });
  });
}

/**
 * Fires a soft-keyboard event the way the native module does: React Native's
 * Keyboard listens through a NativeEventEmitter, which delivers through the
 * device event emitter.
 */
async function emitKeyboardEvent(eventName: 'keyboardWillShow' | 'keyboardDidShow' | 'keyboardWillHide' | 'keyboardDidHide'): Promise<void> {
  await act(() => {
    DeviceEventEmitter.emit(eventName, {
      duration: 0,
      easing: 'keyboard',
      endCoordinates: { screenX: 0, screenY: 380, width: 411, height: 300 },
    });
  });
}

function decodedPosts(): ReturnType<typeof decodeHostMessage>[] {
  return webViewMock.__postMessageMock.mock.calls.map((call) => decodeHostMessage(call[0] as string));
}

/**
 * The FIRST posted 'pinch' message, narrowed so `.active` is reachable. Every
 * test here fires only one pinch callback before reading this, so first and
 * latest agree - a test that fires two in sequence needs the last one instead.
 */
function findPinchMessage(): { type: 'pinch'; active: boolean } | undefined {
  const found = decodedPosts().find((message) => message?.type === 'pinch');
  return found?.type === 'pinch' ? found : undefined;
}

/** Fires the pinch-gesture callback the component registered under this method name. */
async function firePinchCallback(methodName: string, touchesEvent?: { numberOfTouches: number }): Promise<void> {
  await act(() => {
    gestureHandlerMock.__pinchCallbacksByMethodName[methodName]?.(touchesEvent);
  });
}

describe('TerminalPane (faithful mirror)', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    resetTerminalFeed();
    webViewMock.__capturedProps.current = null;
    useTerminalUiStore.setState({
      applicationCursorModeBySessionId: {},
      stickyModesBySessionId: {},
      requestedModeBySessionId: {},
      focusKeyboardRequestBySessionId: {},
      paintedSessionIds: {},
    });
    appStateListeners.clear();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener): NativeEventSubscription => {
      const appStateListener = listener as (nextStatus: AppStateStatus) => void;
      appStateListeners.add(appStateListener);
      return { remove: () => appStateListeners.delete(appStateListener) } as unknown as NativeEventSubscription;
    });
  });

  it('inits at the exact PTY grid when the desktop reported dimensions', async () => {
    retainTerminal('sess-1');
    setTerminalDimensions('sess-1', { cols: 120, rows: 30 });
    appendChunk('sess-1', 'hello world');
    await renderPaneAndReady();

    const initMessage = decodedPosts().find((message) => message?.type === 'init');
    expect(initMessage).toBeDefined();
    if (initMessage?.type === 'init') {
      expect(initMessage.scrollback).toBe('hello world');
      expect(initMessage.cols).toBe(120);
      expect(initMessage.rows).toBe(30);
    }
  });

  it('falls back to inferred cols and null rows when the desktop reports no dimensions', async () => {
    retainTerminal('sess-1');
    appendChunk('sess-1', 'hello world');
    await renderPaneAndReady();

    const initMessage = decodedPosts().find((message) => message?.type === 'init');
    expect(initMessage).toBeDefined();
    if (initMessage?.type === 'init') {
      // 'hello world' is 11 visible columns, clamped up to the 40-column floor.
      expect(initMessage.cols).toBe(40);
      expect(initMessage.rows).toBeNull();
    }
  });

  it('adopts an authoritative grid change by posting a resize to the WebView', async () => {
    retainTerminal('sess-1');
    setTerminalDimensions('sess-1', { cols: 120, rows: 30 });
    await renderPaneAndReady();
    webViewMock.__postMessageMock.mockClear();

    await act(() => setTerminalDimensions('sess-1', { cols: 48, rows: 26 }));

    const resizeMessage = decodedPosts().find((message) => message?.type === 'resize');
    expect(resizeMessage).toEqual({ type: 'resize', cols: 48, rows: 26 });
  });

  it('forwards input messages from the WebView to writeTerminal', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();

    await postFromWebView(JSON.stringify({ type: 'input', data: 'ls' }));

    expect(actionsMock.writeTerminal).toHaveBeenCalledWith('sess-1', 'ls');
  });

  it('records the DECCKM report on the terminal-ui store', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();

    await postFromWebView(JSON.stringify({ type: 'modes', applicationCursorKeys: true }));

    expect(useTerminalUiStore.getState().applicationCursorModeBySessionId['sess-1']).toBe(true);
  });

  /**
   * The renderer report used to be a bare `console.log` that put the session
   * id into every release build's logcat on every terminal open - exactly
   * what the connection trace's own convention (phases, states and
   * milliseconds, never an identifier) exists to avoid. Asserted with
   * `toHaveBeenCalledWith` rather than inspecting one field, so a regression
   * that widens the fields object to include `sessionId` (or anything else)
   * fails here even though the `renderer` value itself would still read
   * correctly.
   *
   * Mutation seen failing: adding `sessionId` back into the traceConnection
   * call's fields left the call `('terminal-renderer', { renderer: 'dom',
   * sessionId: 'sess-1' })` instead of `('terminal-renderer', { renderer:
   * 'dom' })` - "expected 'traceConnection' to have been called with
   * ...received call did not match".
   */
  it('traces a renderer report with only the renderer, never the session id', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();

    await postFromWebView(JSON.stringify({ type: 'renderer', renderer: 'dom' }));

    expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith('terminal-renderer', { renderer: 'dom' });
  });

  /**
   * The link scan's per-window cost (task #147) reaches the release-build
   * trace as the decoder's counts and nothing else: no session id, and no
   * field the page added.
   *
   * Mutation that reddens this: spread `message` into the fields, or add
   * `sessionId` to them.
   */
  it('traces a link-stats window as counts only', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();

    await postFromWebView(
      JSON.stringify({
        type: 'link-stats',
        windowMs: 10_001,
        renders: 312,
        scans: 312,
        scanMsTotal: 98.5,
        scanMsMax: 1.75,
        overlayWrites: 0,
        visible: 8,
        url: 'https://github.com/kangentic/kangentic-mobile/pull/146',
      }),
    );

    expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith('terminal-link-stats', {
      windowMs: 10_001,
      renders: 312,
      scans: 312,
      scanMsTotal: 98.5,
      scanMsMax: 1.75,
      overlayWrites: 0,
      visible: 8,
      active: true,
    });
  });

  /**
   * The traced `active` field follows the pane's live isActive prop, not a
   * constant: a window posted by a pane that is NOT the active lens must say
   * so, or the trace cannot tell a hidden pane's scan cost from the visible one.
   *
   * Mutation that reddens this: replace `active: isActiveRef.current` with
   * `active: true` in the link-stats branch of TerminalPane.tsx.
   */
  it('traces a link-stats window from an inactive pane with active false', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady(false);

    await postFromWebView(
      JSON.stringify({
        type: 'link-stats',
        windowMs: 10_001,
        renders: 4,
        scans: 4,
        scanMsTotal: 1.5,
        scanMsMax: 0.5,
        overlayWrites: 0,
        visible: 2,
      }),
    );

    expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith('terminal-link-stats', {
      windowMs: 10_001,
      renders: 4,
      scans: 4,
      scanMsTotal: 1.5,
      scanMsMax: 0.5,
      overlayWrites: 0,
      visible: 2,
      active: false,
    });
  });

  /**
   * An INITIAL modes report describes whatever the replayed seed established,
   * not a mode the desktop changed. Once something is already stored, letting
   * an initial report write would let a seed that lacked the DECSETs overwrite
   * the very modes being held to restore them - and since every later init
   * reports the same degraded baseline, the terminal could never climb back
   * out. A REAL transition (initial: false) must still overwrite.
   */
  it('protects the stored sticky-modes baseline from a later INITIAL report, but a real transition still overwrites it', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();

    await postFromWebView(
      JSON.stringify({
        type: 'modes',
        applicationCursorKeys: true,
        mouseTrackingMode: 'any',
        mouseEncoding: 'SGR',
        alternateBuffer: true,
        initial: false,
      }),
    );
    expect(useTerminalUiStore.getState().stickyModesBySessionId['sess-1']).toEqual({
      applicationCursorKeys: true,
      mouseTrackingMode: 'any',
      mouseEncoding: 'SGR',
      alternateBuffer: true,
    });

    // A degraded baseline (initial: true) for a re-init that lacked the
    // DECSETs must not overwrite what is already stored.
    await postFromWebView(
      JSON.stringify({
        type: 'modes',
        applicationCursorKeys: true,
        mouseTrackingMode: 'none',
        mouseEncoding: 'SGR',
        alternateBuffer: false,
        initial: true,
      }),
    );
    expect(useTerminalUiStore.getState().stickyModesBySessionId['sess-1']).toEqual({
      applicationCursorKeys: true,
      mouseTrackingMode: 'any',
      mouseEncoding: 'SGR',
      alternateBuffer: true,
    });

    // The same degraded fields, but as a REAL transition (initial: false):
    // this one is allowed to overwrite.
    await postFromWebView(
      JSON.stringify({
        type: 'modes',
        applicationCursorKeys: true,
        mouseTrackingMode: 'none',
        mouseEncoding: 'SGR',
        alternateBuffer: false,
        initial: false,
      }),
    );
    expect(useTerminalUiStore.getState().stickyModesBySessionId['sess-1']).toEqual({
      applicationCursorKeys: true,
      mouseTrackingMode: 'none',
      mouseEncoding: 'SGR',
      alternateBuffer: false,
    });
  });

  it('pauses WebView writes while inactive and re-seeds on becoming active', async () => {
    retainTerminal('sess-1');
    setTerminalDimensions('sess-1', { cols: 80, rows: 24 });
    // Seeded, the way a ring the screen opened always is: a re-init over a
    // painted frame waits for the snapshot (see the hold rule below).
    seedScrollback('sess-1', 'first');
    const result = await renderPaneAndReady(true);

    // Go inactive (user switched to another tab).
    await rerenderPane(result, false);
    webViewMock.__postMessageMock.mockClear();

    // A chunk arrives while paused: nothing is posted to the WebView, though
    // the ring still buffers it. Output goes out in batches, so the wait past
    // one is what makes "nothing" mean anything.
    jest.useFakeTimers();
    try {
      await act(() => {
        appendChunk('sess-1', 'while-hidden');
        jest.advanceTimersByTime(100);
      });
      expect(decodedPosts()).toEqual([]);
    } finally {
      jest.useRealTimers();
    }

    // Back to active: it re-seeds (init) so the WebView jumps to the latest
    // frame, including what streamed while it was hidden.
    await rerenderPane(result, true);
    const reseed = decodedPosts().find((message) => message?.type === 'init');
    expect(reseed).toBeDefined();
    if (reseed?.type === 'init') {
      expect(reseed.scrollback).toContain('while-hidden');
    }
  });

  /**
   * Chat's reading view is this page's text, read while the terminal is
   * hidden. The pause above used to stop that too, so a message sent from the
   * reading view never appeared in it: the text stood still until the reader
   * went to the Terminal lens and back (task #195, seen on an emulator).
   */
  describe('while Chat shows the reading view', () => {
    async function showLens(result: RenderResult, lens: 'terminal' | 'chat' | 'changes'): Promise<void> {
      await result.rerender(
        <ThemeProvider>
          <TerminalPane
            sessionId="sess-1"
            isActive={lens === 'terminal'}
            cleanFeedEnabled
            readingViewShown={lens === 'chat'}
          />
        </ThemeProvider>,
      );
    }

    async function renderOnTerminalLens(): Promise<RenderResult> {
      retainTerminal('sess-1');
      setTerminalDimensions('sess-1', { cols: 80, rows: 24 });
      seedScrollback('sess-1', 'first');
      const result = await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive cleanFeedEnabled />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      return result;
    }

    async function streamChunk(data: string): Promise<void> {
      await act(async () => {
        appendChunk('sess-1', data);
        await jest.advanceTimersByTimeAsync(1_000);
      });
    }

    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    /**
     * Mutation that reddens this: restore the listener's bare
     * `if (!isActiveRef.current) return;`, or post 'write' for both.
     */
    it('feeds live output to the text parser only, never to the hidden terminal', async () => {
      const result = await renderOnTerminalLens();
      await showLens(result, 'chat');
      webViewMock.__postMessageMock.mockClear();

      await streamChunk('while-reading');

      expect(decodedPosts()).toEqual([{ type: 'clean-write', data: 'while-reading' }]);
    });

    /**
     * The text is laid out on the desktop's grid, so a refit while Chat is
     * open has to reach the page too.
     *
     * Mutation that reddens this: in the listener, return early for every
     * event but a chunk while the terminal is not the lens.
     */
    it('still hands the page a new desktop grid', async () => {
      const result = await renderOnTerminalLens();
      await showLens(result, 'chat');
      webViewMock.__postMessageMock.mockClear();

      await act(() => {
        setTerminalDimensions('sess-1', { cols: 120, rows: 30 });
      });

      expect(decodedPosts()).toEqual([{ type: 'resize', cols: 120, rows: 30 }]);
    });

    /**
     * A re-subscribe replaces the buffer, and the text has to be read again
     * from it.
     *
     * Mutation that reddens this: the same early return as above.
     */
    it('still re-seeds the page when the scrollback is replaced', async () => {
      const result = await renderOnTerminalLens();
      await showLens(result, 'chat');
      webViewMock.__postMessageMock.mockClear();

      await act(() => {
        seedScrollback('sess-1', 'replaced-while-reading');
      });

      const posts = decodedPosts();
      expect(posts.map((message) => message?.type)).toEqual(['init']);
      const reseed = posts[0];
      expect(reseed?.type === 'init' ? reseed.scrollback : null).toContain('replaced-while-reading');
      expect(reseed?.type === 'init' ? reseed.cleanFeed : null).toBe(true);
    });

    /** Mutation that reddens this: drop the re-seed's `readingViewShown && !wasFed` half. */
    it('re-seeds when it opens on a page that missed output, and not from the Terminal lens', async () => {
      const result = await renderOnTerminalLens();
      webViewMock.__postMessageMock.mockClear();
      await showLens(result, 'chat');
      expect(decodedPosts()).toEqual([]);

      await showLens(result, 'changes');
      await streamChunk('while-on-changes');
      expect(decodedPosts()).toEqual([]);

      await showLens(result, 'chat');
      const reseed = decodedPosts().find((message) => message?.type === 'init');
      expect(reseed?.type === 'init' ? reseed.scrollback : null).toContain('while-on-changes');
    });

    it('re-seeds the terminal on the way back, since only the text was kept current', async () => {
      const result = await renderOnTerminalLens();
      await showLens(result, 'chat');
      await streamChunk('while-reading');
      webViewMock.__postMessageMock.mockClear();

      await showLens(result, 'terminal');

      const reseed = decodedPosts().find((message) => message?.type === 'init');
      expect(reseed?.type === 'init' ? reseed.scrollback : null).toContain('while-reading');
    });

    /**
     * The window lands empty while the reader waits on Chat: the parser's flag
     * and the reading view turn on together, and one init carries both.
     *
     * Mutation that reddens this: drop the re-seed's clean-feed-flip check.
     */
    it('posts one init when the reading view turns on together with its parser', async () => {
      retainTerminal('sess-1');
      setTerminalDimensions('sess-1', { cols: 80, rows: 24 });
      seedScrollback('sess-1', 'first');
      const result = await renderPaneAndReady(true);
      await rerenderPane(result, false);
      webViewMock.__postMessageMock.mockClear();

      await showLens(result, 'chat');

      expect(decodedPosts().filter((message) => message?.type === 'init')).toHaveLength(1);
    });
  });

  /**
   * Observed on a Pixel: after the app came back from the background the
   * mirror kept single characters missing mid-line ("110 +" drawn as "10")
   * and never recovered on its own, because the WebView survives and so
   * nothing re-inits. A refit used to repair it by relaying the frame out;
   * with the fit deterministic a refit changes nothing, so the pane asks for
   * the repaint directly. NOT a refit: a refit on every foreground is what
   * used to undo a pinch and re-run the fit from scratch.
   */
  it('asks for a repaint, not a refit, on returning to the foreground', async () => {
    retainTerminal('sess-1');
    setTerminalDimensions('sess-1', { cols: 120, rows: 30 });
    await renderPaneAndReady(true);
    webViewMock.__postMessageMock.mockClear();

    await act(() => emitAppState('background'));
    expect(decodedPosts().some((message) => message?.type === 'repaint')).toBe(false);

    await act(() => emitAppState('active'));
    expect(decodedPosts().some((message) => message?.type === 'repaint')).toBe(true);
    expect(decodedPosts().some((message) => message?.type === 'refit')).toBe(false);
  });

  it('does not repaint a pane the user is not looking at', async () => {
    retainTerminal('sess-1');
    const result = await renderPaneAndReady(true);
    await rerenderPane(result, false);
    webViewMock.__postMessageMock.mockClear();

    await act(() => emitAppState('active'));
    expect(decodedPosts().some((message) => message?.type === 'repaint')).toBe(false);
  });

  it('drops malformed WebView messages without posting or writing', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();
    webViewMock.__postMessageMock.mockClear();

    await postFromWebView('not json at all');

    expect(webViewMock.__postMessageMock).not.toHaveBeenCalled();
    expect(actionsMock.writeTerminal).not.toHaveBeenCalled();
  });

  it('focuses the direct-key input once ready when a keyboard-focus request is pending (the "Answer in terminal" escape hatch)', async () => {
    retainTerminal('sess-1');
    useTerminalUiStore.getState().requestSessionMode('sess-1', 'terminal', { focusKeyboard: true });

    await render(
      <ThemeProvider>
        <TerminalPane sessionId="sess-1" isActive />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
    // Not ready yet: the request must wait, never fire against a
    // not-yet-constructed WebView.
    expect(directKeyInputMock.__focusMock).not.toHaveBeenCalled();

    await postFromWebView(JSON.stringify({ type: 'ready' }));

    await waitFor(() => expect(directKeyInputMock.__focusMock).toHaveBeenCalledTimes(1));
    // Consumed once: the store no longer carries the request.
    expect(useTerminalUiStore.getState().focusKeyboardRequestBySessionId['sess-1']).toBeUndefined();
  });

  it('never focuses the keyboard on an ordinary render (no pending focus request, e.g. a manual lens toggle)', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();

    expect(directKeyInputMock.__focusMock).not.toHaveBeenCalled();
  });

  it('posts scroll-latest when the jump-to-latest button is pressed', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();
    webViewMock.__postMessageMock.mockClear();

    await fireEvent.press(screen.getByTestId('terminal-scroll-latest'));

    expect(decodedPosts().some((message) => message?.type === 'scroll-latest')).toBe(true);
  });

  /**
   * The fit button restores the fitted view at ONCE, from any state. It used
   * to wait on its stream refresh's re-seed (a one-shot any unrelated init
   * could consume) and fall back to a local refit 700 ms later, which with the
   * grid unknown could only stretch the line height. Now the refit goes out on
   * the press, carrying the ring's grid so a page that inited before the
   * desktop reported one fits the real grid; the fresh frame still follows.
   *
   * Mutation that reddens this: drop the dims from the posted refit, or defer it.
   */
  it('posts a refit carrying the ring grid on the press, and asks for a fresh frame', async () => {
    retainTerminal('sess-1');
    setTerminalDimensions('sess-1', { cols: 120, rows: 30 });
    await renderPaneAndReady();
    webViewMock.__postMessageMock.mockClear();

    await fireEvent.press(screen.getByTestId('terminal-refit'));

    expect(decodedPosts()).toEqual([{ type: 'refit', cols: 120, rows: 30 }]);
    expect(actionsMock.refreshTerminalStream).toHaveBeenCalledWith('sess-1');
  });

  it('posts a refit with an unknown grid as nulls rather than skipping the press', async () => {
    retainTerminal('sess-1');
    await renderPaneAndReady();
    webViewMock.__postMessageMock.mockClear();

    await fireEvent.press(screen.getByTestId('terminal-refit'));

    expect(decodedPosts()).toEqual([{ type: 'refit', cols: null, rows: null }]);
  });

  /**
   * INPUT_ECHO_WINDOW_MS: bytes arriving shortly after this pane SENT input
   * are that input's echo, and batching an echo is pure added lag. The
   * negative control (no preceding input) proves this is the ECHO fast path
   * and not batching having broken outright.
   */
  it('paints a chunk immediately after this pane sent input, skipping the batch timer', async () => {
    jest.useFakeTimers();
    try {
      retainTerminal('sess-1');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      // Negative control: with no preceding input, a chunk waits out the
      // CHUNK_BATCH_INTERVAL_MS (32ms) batch timer.
      await act(() => appendChunk('sess-1', 'unprompted-output'));
      expect(decodedPosts().some((message) => message?.type === 'write')).toBe(false);
      await act(() => {
        jest.advanceTimersByTime(32);
      });
      expect(decodedPosts().some((message) => message?.type === 'write')).toBe(true);
      webViewMock.__postMessageMock.mockClear();

      // The WebView reports it sent input (a typed key, or a scroll burst).
      await postFromWebView(JSON.stringify({ type: 'input', data: 'ls' }));

      // The echo arrives inside the input-echo window: it posts immediately,
      // with zero timer advance.
      await act(() => appendChunk('sess-1', 'echo-of-input'));
      const echoWrite = decodedPosts().find((message) => message?.type === 'write');
      expect(echoWrite).toBeDefined();
      if (echoWrite?.type === 'write') {
        expect(echoWrite.data).toBe('echo-of-input');
      }
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * postInit reads stickyModesBySessionId and is supposed to PREPEND the
   * restore sequence to the replayed ring - see src/terminal/modeRestore.ts
   * for why (a fullscreen TUI's startup DECSETs are long evicted from the
   * ring by the time a re-init happens). Driven end to end - a real 'modes'
   * report, then a real re-seed - rather than seeding the store directly, so
   * this exercises the WebView-report -> store -> next-init wiring, not just
   * the store or the pure sequence builder (both already covered on their
   * own in terminalUiStore.test.ts and modeRestore.test.ts).
   */
  it('replays the stored sticky-mode restore sequence ahead of the ring on the next re-seed', async () => {
    retainTerminal('sess-1');
    seedScrollback('sess-1', 'ring-bytes');
    const result = await renderPaneAndReady();

    // A REAL mode transition (not a baseline): the desktop's TUI entered the
    // alternate screen with 'any' mouse tracking, SGR-encoded.
    await postFromWebView(
      JSON.stringify({
        type: 'modes',
        applicationCursorKeys: false,
        mouseTrackingMode: 'any',
        mouseEncoding: 'SGR',
        alternateBuffer: true,
        initial: false,
      }),
    );

    // Take the re-seed path a tab switch exercises: away, then back.
    await rerenderPane(result, false);
    webViewMock.__postMessageMock.mockClear();
    await rerenderPane(result, true);

    const reseed = decodedPosts().find((message) => message?.type === 'init');
    expect(reseed).toBeDefined();
    if (reseed?.type === 'init') {
      // Hardcoded literal, not buildModeRestoreSequence: this test must stay
      // sensitive to postInit forgetting to prepend it, not to a change in
      // the sequence's own shape (modeRestore.test.ts owns that).
      expect(reseed.scrollback).toBe('\x1b[?1049h\x1b[?1003h\x1b[?1006hring-bytes');
    }
  });

  /**
   * Observed failure mode this guards: the OS kills the WebView's renderer
   * (Android render process under memory pressure, the iOS content process).
   * Without a handler, that is a permanently blank terminal - the WebView
   * instance survives in React but nothing inside it is alive to render
   * into, and nothing ever re-inits it. recoverWebView resets terminalReady
   * (tearing down the dead view's chunk subscription) and remounts a fresh
   * WebView, whose own 'ready' re-seeds normal service.
   */
  it.each(['onRenderProcessGone', 'onContentProcessDidTerminate'] as const)(
    'recovers after a killed WebView renderer (%s): stops writing into the dead view and re-seeds once a fresh page reports ready',
    async (crashPropName) => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        await renderPaneAndReady();
        webViewMock.__postMessageMock.mockClear();

        await act(() => {
          webViewMock.__capturedProps.current?.[crashPropName]?.();
        });

        // The dead view's chunk subscription is torn down: bytes arriving with
        // no live WebView to render them must not be written anywhere, even
        // once the batch timer that would otherwise flush them has fully
        // elapsed (CHUNK_BATCH_INTERVAL_MS is 32ms) - advancing past it is
        // what tells "torn down" apart from "just hasn't flushed yet".
        await act(() => appendChunk('sess-1', 'lost-in-the-crash'));
        await act(() => {
          jest.advanceTimersByTime(100);
        });
        expect(decodedPosts().some((message) => message?.type === 'write')).toBe(false);

        // The remounted page finishes loading and reports ready: normal
        // service resumes with a fresh re-seed, proving the pane actually
        // recovered rather than staying permanently blank.
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        expect(decodedPosts().some((message) => message?.type === 'init')).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  /**
   * THE HOLD RULE and the paint report. A session swap used to reach the
   * WebView as an empty init (a fresh PTY's seed is empty or escape-only) and
   * then a write of the successor's bytes into the predecessor's grid, so the
   * user saw the old frame, a blank grid, then the TUI's first paint. The pane
   * now never posts an init that would replace a painted frame with a blank
   * one, and the page reports back when a NON-BLANK frame is on screen,
   * attributed to the init it answers by seq.
   */
  describe('the hold rule and the paint report', () => {
    it('stamps every init with a monotonically increasing seq', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      const result = await renderPaneAndReady();
      await rerenderPane(result, false);
      await rerenderPane(result, true);

      const initSeqs = decodedPosts().flatMap((message) => (message?.type === 'init' ? [message.seq] : []));
      expect(initSeqs).toEqual([1, 2]);
    });

    /**
     * The seed half of the hold. The desktop pushes live output the moment a
     * subscription exists and answers the subscribe with the scrollback a beat
     * later, so a successor's first visible chunk can land BEFORE its seed. An
     * init built from that chunk painted, the veil let go, and the seed's own
     * init then reset the grid and replayed it: a black grid for about a
     * second, in the open, measured live on a column move. Chunks that beat
     * the seed must therefore never release the hold; the seed inits.
     */
    it('holds visible chunks that arrive before the seed, then inits once from the seed', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        seedScrollback('sess-1', 'painted frame');
        const result = await renderPaneAndReady();
        // Away and back with the ring released underneath: the pane comes back
        // to a fresh, unseeded ring with the old frame still on screen - the
        // same shape as a successor's ring right after a swap. Live output has
        // ALREADY landed in it by the time the pane looks (the re-init path's
        // own check), and more lands while the hold is up (the chunk path's).
        await rerenderPane(result, false);
        releaseTerminal('sess-1');
        retainTerminal('sess-1');
        appendChunk('sess-1', 'early live output');
        webViewMock.__postMessageMock.mockClear();
        await rerenderPane(result, true);
        expect(decodedPosts()).toEqual([]);

        await act(() => appendChunk('sess-1', 'more live output'));
        await act(() => {
          jest.advanceTimersByTime(100);
        });
        // Glyphs twice over, but no snapshot yet: nothing may reach the WebView.
        expect(decodedPosts()).toEqual([]);

        await act(() => seedScrollback('sess-1', 'the snapshot'));
        const posts = decodedPosts();
        expect(posts).toHaveLength(1);
        expect(posts[0]?.type).toBe('init');
        if (posts[0]?.type === 'init') expect(posts[0].scrollback).toBe('the snapshot');
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * A re-init over a painted frame HOLDS that frame until the new one paints
     * (the swap's no-black-flash), and a re-init of the same session keeps a
     * pinch. A fresh page has nothing to hold and no pinch to keep. The size
     * itself is no longer the host's to send: the page owns the cell.
     */
    it('holds the frame and keeps a pinch on a same-session re-init, never on a fresh page', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      const result = await renderPaneAndReady();
      await rerenderPane(result, false);
      await rerenderPane(result, true);

      const flagsByInit = decodedPosts().flatMap((message) =>
        message?.type === 'init' ? [{ holdFrame: message.holdFrame, preservePinch: message.preservePinch }] : [],
      );
      expect(flagsByInit).toEqual([
        { holdFrame: false, preservePinch: false },
        { holdFrame: true, preservePinch: true },
      ]);
    });

    /**
     * The first frame of every open is the final cell: the WebView's layout
     * is measured before the page reports ready, so the very first init
     * carries the Terminal lens's height and the page never fits to its own
     * provisional innerHeight and corrects a quarter second later.
     *
     * Mutation that reddens this: drop fitHeightPx from postInit's init.
     */
    it('carries the measured Terminal lens height on the very first init', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 635);
      await postFromWebView(JSON.stringify({ type: 'ready' }));

      const firstInit = decodedPosts().find((message) => message?.type === 'init');
      expect(firstInit?.type === 'init' ? firstInit.fitHeightPx : 'no init').toBe(635);
    });

    /**
     * A layout that lands in the same tick as the page's 'ready', before the
     * commit that 'ready' schedules has run its passive effects, is in the
     * page's very first init. That init is posted by the live-feed effect once
     * it has attached the listener (the ready gap, task #131), which runs after
     * this layout. When the 'ready' handler posted the init itself, this layout
     * came too late for it and reached the page only as a separate fit-height
     * post, so the first frame was fitted to the page's own provisional height
     * and corrected after.
     *
     * Both calls are inside ONE act(): React batches the state updates and runs
     * neither a render nor a passive effect until the callback returns, which
     * is what makes the gap between the two calls real.
     *
     * Mutation that reddens this: post `postInit('ready')` from the 'ready'
     * branch of onWebViewMessage instead of deferring it to the live-feed
     * effect.
     */
    it('fits the first init to a layout that lands in the same tick as ready', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());

      await act(() => {
        const liveProps = webViewMock.__capturedProps.current;
        liveProps?.onMessage?.({ nativeEvent: { data: JSON.stringify({ type: 'ready' }) } });
        liveProps?.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 411, height: 635 } } });
      });

      const inits = decodedPosts().filter((message) => message?.type === 'init');
      expect(inits).toHaveLength(1);
      expect(inits[0]?.type === 'init' ? inits[0].fitHeightPx : 'no init').toBe(635);
    });

    /**
     * THE CLIPPED STATUS LINE. A layout that is ever taller than the settled
     * pane must not become the fit height for good: the first version kept a
     * per-width maximum, and on a release build the first open of a 210x48
     * session fitted to 693 against a 670 pane, cutting off the last row.
     *
     * Mutation that reddens this: keep the maximum of the heights instead of
     * the latest.
     */
    it('fits the settled pane, not a taller layout that came before it', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 693);
      await layoutWebView(411, 670);
      await postFromWebView(JSON.stringify({ type: 'ready' }));

      const firstInit = decodedPosts().find((message) => message?.type === 'init');
      expect(firstInit?.type === 'init' ? firstInit.fitHeightPx : 'no init').toBe(670);

      // And after ready: a transient taller pane is followed back down.
      webViewMock.__postMessageMock.mockClear();
      await layoutWebView(411, 693);
      await layoutWebView(411, 670);
      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([
        { type: 'fit-height', fitHeightPx: 693 },
        { type: 'fit-height', fitHeightPx: 670 },
      ]);
    });

    /**
     * iOS pads the screen on keyboardWillShow, BEFORE keyboardDidShow, so a
     * gate on the Did events alone (Keyboard.isVisible()) would take the
     * padded pane as the fit height there.
     */
    it("ignores a layout padded on iOS's keyboardWillShow, before keyboardDidShow", async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 635);
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      webViewMock.__postMessageMock.mockClear();

      await emitKeyboardEvent('keyboardWillShow');
      await layoutWebView(411, 380);
      await emitKeyboardEvent('keyboardDidShow');
      await emitKeyboardEvent('keyboardWillHide');
      await layoutWebView(411, 635);
      await emitKeyboardEvent('keyboardDidHide');

      expect(decodedPosts().some((message) => message?.type === 'fit-height')).toBe(false);
    });

    /**
     * Only a layout the lens is actually read at becomes the fit height. The
     * soft keyboard (a KeyboardAvoidingView pads the screen) is gated on its
     * own events; a rotation is a new value; and a layout taken while another
     * lens shows, or while the swap veil has dropped the quick-key row, is a
     * different pane height entirely.
     */
    it('reports a rotation, and ignores the keyboard and layouts the lens is not read at', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      const result = await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive fitLayoutIsReference />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 635);
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      webViewMock.__postMessageMock.mockClear();

      // The keyboard opens (Android's order): same width, shorter. Not a fit
      // height, and the closed pane after it is the same one as before.
      await emitKeyboardEvent('keyboardDidShow');
      await layoutWebView(411, 380);
      await emitKeyboardEvent('keyboardDidHide');
      await layoutWebView(411, 635);
      // The veil's switcher-only phase: taller, but not a reference layout.
      await result.rerender(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive fitLayoutIsReference={false} />
        </ThemeProvider>,
      );
      await layoutWebView(411, 690);
      expect(decodedPosts().some((message) => message?.type === 'fit-height')).toBe(false);

      // Back to the reference footer, then a rotation: a new width's height.
      await result.rerender(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive fitLayoutIsReference />
        </ThemeProvider>,
      );
      await layoutWebView(845, 300);
      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([
        { type: 'fit-height', fitHeightPx: 300 },
      ]);
    });

    /**
     * A pane that mounts under another lens (a push tap onto a remembered Chat
     * lens) takes that lens's layout PROVISIONALLY. When Chat's footer matched
     * Terminal's, the switch to Terminal fired no layout event, and this used
     * to leave the page on its own running maximum (fitHeightPx=n/a on a
     * release build). Chat's footer is taller since task #172 (G2), but a page
     * that comes up under Chat still needs a height before its lens shows.
     *
     * Mutation that reddens this: restore the isActive gate on the layout.
     */
    it('takes a layout from another lens provisionally, until the Terminal lens measures one', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      const result = await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive={false} />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 669);
      await postFromWebView(JSON.stringify({ type: 'ready' }));

      const firstInit = decodedPosts().find((message) => message?.type === 'init');
      expect(firstInit?.type === 'init' ? firstInit.fitHeightPx : 'no init').toBe(669);

      // The taller Changes pane, still provisional: the latest layout wins...
      webViewMock.__postMessageMock.mockClear();
      await layoutWebView(411, 718);
      // ...and the Terminal lens's own layout overrides it.
      await result.rerender(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await layoutWebView(411, 669);
      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([
        { type: 'fit-height', fitHeightPx: 718 },
        { type: 'fit-height', fitHeightPx: 669 },
      ]);
    });

    /**
     * Once the Terminal lens has measured, another lens's layout at the same
     * width cannot move it (a composer grown with a multi-line draft shrinks
     * the shared box), while a new width is a rotation and does.
     *
     * Mutation that reddens this: drop the authoritative-value guard.
     */
    it('keeps a Terminal-lens height against other lenses at the same width, but follows a rotation', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      const result = await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 669);
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      await result.rerender(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive={false} />
        </ThemeProvider>,
      );
      webViewMock.__postMessageMock.mockClear();

      await layoutWebView(411, 600);
      expect(decodedPosts().some((message) => message?.type === 'fit-height')).toBe(false);

      await layoutWebView(845, 300);
      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([
        { type: 'fit-height', fitHeightPx: 300 },
      ]);
    });

    /**
     * Task #172 (G2): Chat's composer is two rows (and grows a chip row above
     * them), so its footer is TALLER than the Terminal lens's and the shared
     * box shrinks while Chat shows. A Chat-to-Terminal switch must leave the
     * terminal fitted to its own lens's box: Chat's shorter layout is not
     * posted, and the switch back re-inits at the Terminal height and posts
     * nothing new for the layout that restores it.
     *
     * Mutation that reddens this: drop the authoritative-value guard (the
     * `!isActive && hostFitHeightFromActiveRef.current && widthKey === ...`
     * return), and Chat's 615 is posted and carried into the re-init.
     */
    it("keeps the Terminal lens's fit through a visit to Chat's taller two-row footer", async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      const result = await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 669);
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      webViewMock.__postMessageMock.mockClear();

      // To Chat: the two-row composer takes 54 dp more, and a chip row more again.
      await rerenderPane(result, false);
      await layoutWebView(411, 615);
      await layoutWebView(411, 555);
      // Back to Terminal: its quick-key footer, its box.
      await rerenderPane(result, true);
      await layoutWebView(411, 669);

      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([]);
      const reinit = decodedPosts().find((message) => message?.type === 'init');
      expect(reinit?.type === 'init' ? reinit.fitHeightPx : 'no init').toBe(669);
    });

    /**
     * A layout event with no size in it (a collapsed or not-yet-laid-out box)
     * says nothing about the Terminal lens, and recording it would tell the page
     * to fit a pane of zero height. The last real height has to stand, both for
     * the live page and for the next init that carries it.
     *
     * Mutation that reddens this: delete the `if (!(width > 0) || !(height > 0))
     * return;` guard from onWebViewLayout (a fit-height of 0 is posted).
     */
    it('ignores a layout that carries no size, and keeps the last real fit height', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      const result = await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 635);
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      webViewMock.__postMessageMock.mockClear();

      await layoutWebView(0, 0);
      await layoutWebView(411, 0);
      await layoutWebView(0, 635);
      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([]);

      // The consumer of the stored height: the re-init on becoming active again.
      await rerenderPane(result, false);
      await rerenderPane(result, true);
      const reinit = decodedPosts().find((message) => message?.type === 'init');
      expect(reinit?.type === 'init' ? reinit.fitHeightPx : 'no init').toBe(635);
    });

    /**
     * The fit height is for a LIVE page. Before the page reports ready the
     * measurement is only recorded (the ready init carries it), so nothing is
     * posted at a page that has not loaded.
     *
     * Mutation that reddens this: post fit-height from onWebViewLayout
     * regardless of the ready flag.
     */
    it('records a layout that lands before the page is ready without posting it', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());

      await layoutWebView(411, 635);

      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([]);
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      const firstInit = decodedPosts().find((message) => message?.type === 'init');
      expect(firstInit?.type === 'init' ? firstInit.fitHeightPx : 'no init').toBe(635);
    });

    /**
     * The mirror image of the same-tick ready race above: a layout that lands in
     * the same tick as the OS killing the renderer finds a page that is gone,
     * and the passive effect that would clear the ready flag has not run yet,
     * so recoverWebView has to clear it itself. The height is still recorded,
     * and the remounted page's ready init carries it.
     *
     * Mutation that reddens this: delete `terminalReadyRef.current = false;`
     * from recoverWebView.
     */
    it('posts nothing at a page whose renderer was just lost, and hands the height to the remounted one', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      await layoutWebView(411, 635);
      webViewMock.__postMessageMock.mockClear();

      await act(() => {
        const liveProps = webViewMock.__capturedProps.current;
        liveProps?.onRenderProcessGone?.();
        liveProps?.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 411, height: 650 } } });
      });
      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([]);

      await postFromWebView(JSON.stringify({ type: 'ready' }));
      const remountedInit = decodedPosts().find((message) => message?.type === 'init');
      expect(remountedInit?.type === 'init' ? remountedInit.fitHeightPx : 'no init').toBe(650);
    });

    /**
     * Nothing about the size is remembered any more: a fit report only keeps
     * the pinch baseline on the size the page shows (so the next pinch starts
     * from it rather than jumping) and feeds the release-build trace.
     */
    it('keeps the pinch baseline on the reported fit and traces it', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      await postFromWebView(JSON.stringify({ type: 'font-size', fontSizePx: 10, source: 'settled', trigger: 'init' }));
      expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith(
        'terminal-fit',
        expect.objectContaining({ source: 'settled', trigger: 'init', fontSizePx: 10 }),
      );
      // Nothing is remembered across opens: the fit is a pure function of the
      // grid and the pane, so a fit report writes nothing anywhere.
      const secureStore = jest.requireMock<{ __stored: Map<string, string> }>('expo-secure-store');
      expect([...secureStore.__stored.keys()]).toEqual([]);

      await firePinchCallback('onUpdate', { numberOfTouches: 2, scale: 2 } as unknown as { numberOfTouches: number });
      expect(decodedPosts()).toContainEqual({ type: 'set-font-size', fontSizePx: 20 });
    });

    /**
     * The black-terminal fix ships as the computed fit, and the trace carries
     * each chain's cost so the fix is measurable on a release build. The
     * retention probe's 'measured-fit' arm sends the older chain instead, which
     * is what makes the A/B possible in one build.
     *
     * Mutation that reddens this: hardcode fitStrategy in postInit, or drop the
     * chain fields from the 'terminal-fit' trace.
     */
    it('inits with the computed fit, the measured one under the probe arm, and traces the chain cost', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      const shippedInit = decodedPosts().find((message) => message?.type === 'init');
      expect(shippedInit?.type === 'init' ? shippedInit.fitStrategy : 'no init').toBe('computed');

      await postFromWebView(
        JSON.stringify({
          type: 'font-size',
          fontSizePx: 10,
          source: 'settled',
          trigger: 'refit-msg',
          fitStrategy: 'computed',
          chainMs: 41,
          cellWrites: 1,
          cellWriteMs: 9,
          maxCellWriteMs: 8,
        }),
      );
      expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith(
        'terminal-fit',
        expect.objectContaining({ fitStrategy: 'computed', chainMs: 41, cellWrites: 1, cellWriteMs: 9, maxCellWriteMs: 8 }),
      );

      mockRetentionProbeVariant.current = 'measured-fit';
      try {
        webViewMock.__postMessageMock.mockClear();
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        const probedInit = decodedPosts().find((message) => message?.type === 'init');
        expect(probedInit?.type === 'init' ? probedInit.fitStrategy : 'no init').toBe('measured');
      } finally {
        mockRetentionProbeVariant.current = 'off';
      }
    });

    /**
     * The long-press guard (the "Autofill" pill over the terminal) ships on,
     * and only the probe's control arm sends it off, so the A/B compares the
     * one listener. Mutation that reddens this: send the guard as the probe
     * check without the negation, or drop the field.
     */
    it('inits with the long-press menu guard on, and off only under the probe arm', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      const shippedInit = decodedPosts().find((message) => message?.type === 'init');
      expect(shippedInit?.type === 'init' ? shippedInit.longPressMenuGuard : 'no init').toBe(true);

      mockRetentionProbeVariant.current = 'autofillable-terminal-input';
      try {
        webViewMock.__postMessageMock.mockClear();
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        const probedInit = decodedPosts().find((message) => message?.type === 'init');
        expect(probedInit?.type === 'init' ? probedInit.longPressMenuGuard : 'no init').toBe(false);
        // The arm moves nothing else.
        expect(probedInit?.type === 'init' ? probedInit.fitStrategy : 'no init').toBe('computed');
      } finally {
        mockRetentionProbeVariant.current = 'off';
      }
    });

    /**
     * Tappable links (task #144) ship on, and only the probe's control arm
     * turns the page's scan off, so the CPU A/B compares the scan alone.
     *
     * Mutation that reddens this: send the field as the probe check without
     * the negation, or drop it.
     */
    it('inits with terminal links on, and off only under the probe arm', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      const shippedInit = decodedPosts().find((message) => message?.type === 'init');
      expect(shippedInit?.type === 'init' ? shippedInit.terminalLinks : 'no init').toBe(true);

      mockRetentionProbeVariant.current = 'no-terminal-links';
      try {
        webViewMock.__postMessageMock.mockClear();
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        const probedInit = decodedPosts().find((message) => message?.type === 'init');
        expect(probedInit?.type === 'init' ? probedInit.terminalLinks : 'no init').toBe(false);
        // The arm moves nothing else.
        expect(probedInit?.type === 'init' ? probedInit.longPressMenuGuard : 'no init').toBe(true);
      } finally {
        mockRetentionProbeVariant.current = 'off';
      }
    });

    /**
     * The page reports the link scan's per-window cost only in a
     * connection-trace build, the one build whose trace can log it (task
     * #147). Every other build's page runs no report timer at all.
     *
     * Mutation that reddens this: send LINK_STATS_WINDOW_MS unconditionally.
     */
    it('asks for link-stats windows only in a connection-trace build', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      const shippedInit = decodedPosts().find((message) => message?.type === 'init');
      expect(shippedInit?.type === 'init' ? shippedInit.linkStatsWindowMs : 'no init').toBe(0);

      mockConnectionTraceEnabled.current = true;
      try {
        webViewMock.__postMessageMock.mockClear();
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        const tracedInit = decodedPosts().find((message) => message?.type === 'init');
        expect(tracedInit?.type === 'init' ? tracedInit.linkStatsWindowMs : 'no init').toBe(10_000);
        // The links themselves stay on: the report is not an arm.
        expect(tracedInit?.type === 'init' ? tracedInit.terminalLinks : 'no init').toBe(true);
      } finally {
        mockConnectionTraceEnabled.current = false;
      }
    });

    /**
     * The underline slots ship, and only the probe's `rebuilt-link-overlay`
     * arm brings back the overlay that rebuilt every element on each change,
     * so the A/B compares the two overlays with the scan on in both.
     *
     * Mutation that reddens this: send 'rebuild' unconditionally, or drop the field.
     */
    it('inits with the underline slots, and the rebuild only under the probe arm', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      const shippedInit = decodedPosts().find((message) => message?.type === 'init');
      expect(shippedInit?.type === 'init' ? shippedInit.linkOverlay : 'no init').toBe('slots');

      mockRetentionProbeVariant.current = 'rebuilt-link-overlay';
      try {
        webViewMock.__postMessageMock.mockClear();
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        const probedInit = decodedPosts().find((message) => message?.type === 'init');
        expect(probedInit?.type === 'init' ? probedInit.linkOverlay : 'no init').toBe('rebuild');
        // The arm keeps the links on: it changes the overlay, not the scan.
        expect(probedInit?.type === 'init' ? probedInit.terminalLinks : 'no init').toBe(true);
      } finally {
        mockRetentionProbeVariant.current = 'off';
      }
    });

    it('marks the session painted only on a non-blank report that answers the latest init', async () => {
      retainTerminal('sess-1');
      appendChunk('sess-1', 'hello');
      await renderPaneAndReady();

      // Blank: the page is up, but nothing is on screen yet.
      await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));
      expect(selectTerminalPainted(useTerminalUiStore.getState(), 'sess-1')).toBe(false);
      // A stale seq: a late report for an init this pane has since superseded.
      await postFromWebView(JSON.stringify({ type: 'painted', seq: 0, blank: false }));
      expect(selectTerminalPainted(useTerminalUiStore.getState(), 'sess-1')).toBe(false);

      await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: false }));
      expect(selectTerminalPainted(useTerminalUiStore.getState(), 'sess-1')).toBe(true);
    });

    it('holds an empty same-session re-seed until visible bytes arrive, instead of painting a blank grid', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        appendChunk('sess-1', 'hello');
        await renderPaneAndReady();
        webViewMock.__postMessageMock.mockClear();

        // The stream refresh came back with nothing: the frame on screen stays.
        await act(() => seedScrollback('sess-1', ''));
        expect(decodedPosts()).toEqual([]);
        // An escape-only chunk still paints nothing - and it must not be
        // WRITTEN into the held frame either, even once the batch timer fires.
        await act(() => appendChunk('sess-1', '\x1b[2J'));
        await act(() => {
          jest.advanceTimersByTime(100);
        });
        expect(decodedPosts()).toEqual([]);

        await act(() => appendChunk('sess-1', 'world'));
        const posts = decodedPosts();
        expect(posts).toHaveLength(1);
        expect(posts[0]?.type).toBe('init');
        if (posts[0]?.type === 'init') {
          // ONE init carrying the whole ring, not a write of the last chunk.
          expect(posts[0].scrollback).toBe('\x1b[2Jworld');
        }
      } finally {
        jest.useRealTimers();
      }
    });

    it('posts no init on re-activation when the ring was released underneath a painted frame', async () => {
      retainTerminal('sess-1');
      appendChunk('sess-1', 'hello');
      const result = await renderPaneAndReady();
      await rerenderPane(result, false);
      releaseTerminal('sess-1');
      webViewMock.__postMessageMock.mockClear();

      await rerenderPane(result, true);

      expect(decodedPosts().some((message) => message?.type === 'init')).toBe(false);
    });
  });

  /**
   * Board task #131: a Command Terminal started from a Pixel wrapped every row
   * at 80 columns while its bytes were laid out for the desktop's 210x48 park
   * grid, until the app restarted. The page had been inited with no grid (80
   * columns guessed from an empty ring, rows unknown) and never told the real
   * one: the 'ready' handler posted the init, and the listener attached in an
   * effect a task or more later, so a snapshot landing in between emitted its
   * dims and its seed to nobody.
   */
  describe('the ready gap and the grid check', () => {
    const PARK_GRID = { cols: 210, rows: 48 };

    async function renderPaneWithoutReady(cleanFeedEnabled = false): Promise<RenderResult> {
      const result = await render(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive cleanFeedEnabled={cleanFeedEnabled} />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      return result;
    }

    /**
     * Fires 'ready' and then the ring writes inside ONE act(), so they land
     * after the handler ran and before the commit that attaches the listener.
     * postFromWebView would flush that commit first and hide the gap.
     */
    async function readyWithRingWritesInTheGap(landInGap: () => void): Promise<void> {
      await act(() => {
        webViewMock.__capturedProps.current?.onMessage?.({ nativeEvent: { data: JSON.stringify({ type: 'ready' }) } });
        landInGap();
      });
    }

    function postedInits(): Extract<NonNullable<ReturnType<typeof decodeHostMessage>>, { type: 'init' }>[] {
      return decodedPosts().flatMap((message) => (message?.type === 'init' ? [message] : []));
    }

    function tracedInitReasons(): unknown[] {
      return connectionTraceMock.traceConnection.mock.calls
        .filter((call) => call[0] === 'terminal-init')
        .map((call) => (call[1] as { reason: unknown }).reason);
    }

    function fitReport(cols: number, rows: number | null): string {
      return JSON.stringify({ type: 'font-size', fontSizePx: 10, source: 'settled', trigger: 'init', cols, rows });
    }

    /** The data of every 'write' the pane has posted since the mock was last cleared. */
    function postedWriteData(): string[] {
      return decodedPosts().flatMap((message) => (message?.type === 'write' ? [message.data] : []));
    }

    /**
     * The screenshot: the snapshot's dims and seed both land in the gap.
     * Mutation seen failing: post `postInit('ready')` from the 'ready' branch
     * of onWebViewMessage (the one init carries 80 columns, null rows and an
     * empty scrollback).
     */
    it('inits a fresh page at the grid and with the seed of a snapshot that lands in the gap', async () => {
      retainTerminal('sess-1');
      await renderPaneWithoutReady();

      await readyWithRingWritesInTheGap(() => {
        setTerminalDimensions('sess-1', PARK_GRID);
        seedScrollback('sess-1', 'Beyond the issue in #51');
      });

      const inits = postedInits();
      expect(inits).toHaveLength(1);
      expect(inits[0]?.cols).toBe(210);
      expect(inits[0]?.rows).toBe(48);
      expect(inits[0]?.scrollback).toBe('Beyond the issue in #51');
      expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith('terminal-ready-gap', {
        seedLanded: true,
        dimsLanded: true,
      });
    });

    /**
     * The terminal that never loads (inferred, no capture yet): an idle TUI
     * sends no live bytes, so a seed lost in the gap left the page blank with
     * nothing retrying. Mutation seen failing: the same as above.
     */
    it('inits a fresh page with a seed that lands in the gap without dims', async () => {
      retainTerminal('sess-1');
      await renderPaneWithoutReady();

      await readyWithRingWritesInTheGap(() => seedScrollback('sess-1', 'idle prompt'));

      const inits = postedInits();
      expect(inits).toHaveLength(1);
      expect(inits[0]?.scrollback).toBe('idle prompt');
      expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith('terminal-ready-gap', {
        seedLanded: true,
        dimsLanded: false,
      });
    });

    it('traces no gap when the ring was already seeded before the page was ready', async () => {
      retainTerminal('sess-1');
      setTerminalDimensions('sess-1', PARK_GRID);
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();

      expect(postedInits()).toHaveLength(1);
      expect(connectionTraceMock.traceConnection).not.toHaveBeenCalledWith('terminal-ready-gap', expect.anything());
    });

    /**
     * The live-feed effect re-runs on every dependency change; only a 'ready'
     * it has not answered may post a ready init. Mutation seen failing: drop
     * the `postedReadyInitRequestRef.current = readyInitRequest` write (the
     * clean-feed flip posted a second 'ready' init beside its own).
     */
    it('posts no second ready init when the live feed re-attaches for another reason', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      const result = await renderPaneWithoutReady();
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      expect(tracedInitReasons()).toEqual(['ready']);

      await result.rerender(
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive cleanFeedEnabled />
        </ThemeProvider>,
      );

      expect(tracedInitReasons()).toEqual(['ready', 'clean-feed']);
    });

    /**
     * A page that says 'ready' again without a remount has the listener
     * already attached, so it is answered at once. Mutation seen failing: drop
     * the `postInit('ready')` from the already-ready branch (no init at all).
     */
    it('answers a second ready from the same page with an init', async () => {
      retainTerminal('sess-1');
      setTerminalDimensions('sess-1', PARK_GRID);
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      await postFromWebView(JSON.stringify({ type: 'ready' }));

      const inits = postedInits();
      expect(inits).toHaveLength(1);
      expect(inits[0]?.cols).toBe(210);
    });

    /**
     * Two 'ready' messages that land before the commit attaching the live feed
     * join ONE request: the ready ref is written only once the listener is
     * attached, so the second cannot take the already-ready branch and post an
     * init into the gap. Mutation seen failing: write `terminalReadyRef.current
     * = true` in the 'ready' branch just before `setTerminalReady(true)` (the
     * second ready posts its own init into the gap, then the effect posts the
     * request's: two inits, expected length 1 received 2).
     */
    it('answers two ready messages that land before the live feed attaches with exactly one init', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneWithoutReady();

      await act(() => {
        const onMessage = webViewMock.__capturedProps.current?.onMessage;
        onMessage?.({ nativeEvent: { data: JSON.stringify({ type: 'ready' }) } });
        onMessage?.({ nativeEvent: { data: JSON.stringify({ type: 'ready' }) } });
      });

      expect(postedInits()).toHaveLength(1);
      expect(tracedInitReasons()).toEqual(['ready']);
    });

    /**
     * The checked invariant: a page reporting a grid other than the ring's is
     * re-inited from the ring, once per ring grid until a report matches.
     * Mutation seen failing: delete the comparison in the 'font-size' branch
     * (no repair at all), and drop the `gridRepairKeyRef.current = null` reset
     * on a match (the later divergence goes unrepaired).
     */
    it('re-inits a page whose fit report shows a grid other than the ring, once until a report matches', async () => {
      retainTerminal('sess-1');
      setTerminalDimensions('sess-1', PARK_GRID);
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();
      connectionTraceMock.traceConnection.mockClear();

      // The page on its 80-column guess, rows unknown: the screenshot's state.
      await postFromWebView(fitReport(80, null));
      let inits = postedInits();
      expect(inits).toHaveLength(1);
      expect(inits[0]?.cols).toBe(210);
      expect(inits[0]?.rows).toBe(48);
      expect(inits[0]?.scrollback).toBe('hello');
      expect(tracedInitReasons()).toEqual(['grid-mismatch']);

      // The same wrong report again: no loop.
      webViewMock.__postMessageMock.mockClear();
      await postFromWebView(fitReport(80, null));
      expect(postedInits()).toHaveLength(0);

      // A matching report, then a later divergence: repaired again.
      await postFromWebView(fitReport(210, 48));
      expect(postedInits()).toHaveLength(0);
      await postFromWebView(fitReport(80, null));
      inits = postedInits();
      expect(inits).toHaveLength(1);
      expect(inits[0]?.cols).toBe(210);
    });

    /**
     * The re-init replays the whole ring, so a chunk still queued for the
     * batch flush is already inside it: the repair drops the queue and the
     * timer, and the chunk is not written a second time on top of the replay.
     * Mutation seen failing: delete `pendingChunksRef.current = []` and
     * `clearFlushTimer()` from the grid-mismatch branch (the batch timer then
     * writes the chunk a second time after the init: expected no writes,
     * received the queued chunk).
     */
    it('drops the chunks queued for the batch flush when a grid mismatch re-inits, so they are not written twice', async () => {
      jest.useFakeTimers();
      try {
        const queuedChunk = 'queued-behind-the-batch-timer';
        retainTerminal('sess-1');
        setTerminalDimensions('sess-1', PARK_GRID);
        seedScrollback('sess-1', 'hello');
        await renderPaneAndReady();
        webViewMock.__postMessageMock.mockClear();
        connectionTraceMock.traceConnection.mockClear();

        // No input was sent, so the echo fast path is closed and the chunk
        // waits on the batch timer: nothing is written yet.
        await act(() => appendChunk('sess-1', queuedChunk));
        expect(postedWriteData()).toEqual([]);

        await postFromWebView(fitReport(80, null));
        // Past the batch interval, so a timer the repair left armed would fire.
        await act(() => {
          jest.advanceTimersByTime(100);
        });

        expect(tracedInitReasons()).toEqual(['grid-mismatch']);
        const inits = postedInits();
        expect(inits).toHaveLength(1);
        // The replay already carries the chunk...
        expect(inits[0]?.scrollback).toBe(`hello${queuedChunk}`);
        // ...so nothing writes it again.
        expect(postedWriteData()).toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * A new session is a new episode with its own grid repair: the repair the
     * previous session spent at this grid key must not swallow the successor's
     * first divergence. Mutation seen failing: drop `gridRepairKeyRef.current
     * = null` from the `sessionChanged` block of the session-change effect (the
     * swap init still posts, but the successor's report finds the key already
     * spent: no grid-mismatch init, expected ['grid-mismatch'] received []).
     */
    it("repairs the successor session's first divergence at the same grid key after a session change", async () => {
      retainTerminal('sess-1');
      setTerminalDimensions('sess-1', PARK_GRID);
      seedScrollback('sess-1', 'hello');
      const result = await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();
      connectionTraceMock.traceConnection.mockClear();

      // The first session spends the repair for its 210x48 ring grid.
      await postFromWebView(fitReport(80, null));
      expect(postedInits()).toHaveLength(1);
      expect(tracedInitReasons()).toEqual(['grid-mismatch']);

      // The successor is seeded with VISIBLE bytes at the same grid, so its
      // swap init is posted rather than held (a held init would make the grid
      // check skip and this test pass vacuously).
      retainTerminal('sess-2');
      setTerminalDimensions('sess-2', PARK_GRID);
      seedScrollback('sess-2', 'world');
      webViewMock.__postMessageMock.mockClear();
      connectionTraceMock.traceConnection.mockClear();
      await result.rerender(
        <ThemeProvider>
          <TerminalPane sessionId="sess-2" isActive />
        </ThemeProvider>,
      );
      expect(tracedInitReasons()).toEqual(['swap']);
      expect(postedInits()).toHaveLength(1);

      webViewMock.__postMessageMock.mockClear();
      connectionTraceMock.traceConnection.mockClear();
      await postFromWebView(fitReport(80, null));

      expect(tracedInitReasons()).toEqual(['grid-mismatch']);
      const inits = postedInits();
      expect(inits).toHaveLength(1);
      expect(inits[0]?.cols).toBe(210);
      expect(inits[0]?.rows).toBe(48);
      expect(inits[0]?.scrollback).toBe('world');
    });

    it('leaves the grid to the reactivate init while the pane is hidden', async () => {
      retainTerminal('sess-1');
      setTerminalDimensions('sess-1', PARK_GRID);
      seedScrollback('sess-1', 'hello');
      const result = await renderPaneAndReady();
      await rerenderPane(result, false);
      webViewMock.__postMessageMock.mockClear();

      await postFromWebView(fitReport(80, null));

      expect(postedInits()).toHaveLength(0);
    });

    /**
     * A held init keeps the frame on screen on purpose (a swap hold shows the
     * previous session's grid), so a report taken then is no divergence and
     * must not spend the one repair the grid gets. Mutation seen failing: drop
     * the `heldInitSessionIdRef.current !== sessionId` gate (the report during
     * the hold spent the repair, and the real divergence after the release
     * went unrepaired; postInitOrHold's own hold hides the difference before).
     */
    it('leaves the grid alone while an init is held, and keeps its repair for after', async () => {
      retainTerminal('sess-1');
      setTerminalDimensions('sess-1', PARK_GRID);
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      // An empty re-seed over the painted frame: held until visible bytes come.
      await act(() => seedScrollback('sess-1', ''));
      webViewMock.__postMessageMock.mockClear();

      await postFromWebView(fitReport(80, null));
      expect(postedInits()).toHaveLength(0);

      // Visible bytes release the hold, and a divergence after that is repaired.
      await act(() => appendChunk('sess-1', 'world'));
      expect(postedInits()).toHaveLength(1);
      webViewMock.__postMessageMock.mockClear();
      await postFromWebView(fitReport(80, null));
      const inits = postedInits();
      expect(inits).toHaveLength(1);
      expect(inits[0]?.cols).toBe(210);
    });

    it('checks nothing when the desktop has reported no grid', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', 'hello');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      await postFromWebView(fitReport(80, null));

      expect(postedInits()).toHaveLength(0);
    });
  });

  /**
   * Board task #107: opening a session while the desktop is slow showed a bare
   * black pane, which read as a broken phone. The pane now covers itself with
   * the swap veil's wait cursor until the desktop's answer is on screen, and
   * after TERMINAL_WAIT_CAPTION_AFTER_MS says the wait is the desktop's, but
   * only while the ring still lacks the desktop's seed.
   */
  describe('the wait before the first frame', () => {
    const { intervalMs, opacityMin, opacityMax } = darkTerminalTheme.motion.waitCursorBlink;
    const restingOpacity = (opacityMin + opacityMax) / 2;
    const cursorOpacity = (): number =>
      StyleSheet.flatten(screen.getByTestId('terminal-wait-cursor').props.style).opacity as number;

    /**
     * Mutations seen failing: dropping `setAwaitingFirstFrame(false)` from the
     * painted handler (the wait never ends), and ending the wait on ANY report
     * (the empty ring's blank report ends it).
     */
    it('covers an unseeded pane until the seeded frame paints, through the blank report of the empty ring', async () => {
      retainTerminal('sess-1');
      await renderPaneAndReady();
      expect(screen.getByTestId('terminal-wait')).toBeTruthy();
      expect(screen.getByTestId('terminal-wait').props.pointerEvents).toBe('none');

      // The 'ready' init came from an empty ring: blank, and still waiting.
      await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));
      expect(screen.queryByTestId('terminal-wait')).not.toBeNull();

      await act(() => seedScrollback('sess-1', 'hello'));
      await postFromWebView(JSON.stringify({ type: 'painted', seq: 2, blank: false }));
      expect(screen.queryByTestId('terminal-wait')).toBeNull();
    });

    /**
     * Measured on the Pixel (release build, 2026-10-07): the seed landed 19 ms
     * after 'ready', its flush reported blank at +99 ms, and the frame painted
     * with the next live write at +494 ms. An earlier revision ended the wait
     * on any report once the ring was seeded, and the screen recording showed
     * the bare black pane for those 395 ms. Mutation seen failing: restoring
     * that `|| hasSeed(...)` clause to the painted handler.
     */
    it('keeps waiting through a blank report even once the ring holds the seed, until the frame paints', async () => {
      retainTerminal('sess-1');
      seedScrollback('sess-1', '\x1b[?1049h');
      await renderPaneAndReady();

      await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));
      expect(screen.queryByTestId('terminal-wait')).not.toBeNull();

      await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: false }));
      expect(screen.queryByTestId('terminal-wait')).toBeNull();
    });

    it('paints the terminal background under the cursor, so xterm\'s own cursor never shows beside it', async () => {
      retainTerminal('sess-1');
      await renderPaneAndReady();
      expect(StyleSheet.flatten(screen.getByTestId('terminal-wait').props.style).backgroundColor).toBe(
        darkTerminalTheme.colors.terminalBackground,
      );
    });

    it('comes back when the renderer is replaced, since the new page starts blank', async () => {
      retainTerminal('sess-1');
      appendChunk('sess-1', 'hello');
      await renderPaneAndReady();
      await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: false }));
      expect(screen.queryByTestId('terminal-wait')).toBeNull();

      await act(() => {
        webViewMock.__capturedProps.current?.onRenderProcessGone?.();
      });
      expect(screen.queryByTestId('terminal-wait')).not.toBeNull();
    });

    it('names the desktop after the caption delay, and only while the seed is missing', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        await renderPaneAndReady();
        await act(() => {
          jest.advanceTimersByTime(TERMINAL_WAIT_CAPTION_AFTER_MS - 1);
        });
        expect(screen.queryByTestId('terminal-wait-caption')).toBeNull();
        await act(() => {
          jest.advanceTimersByTime(1);
        });
        expect(screen.getByTestId('terminal-wait-caption')).toHaveTextContent('Waiting for desktop');
      } finally {
        jest.useRealTimers();
      }
    });

    it('never names the desktop once the seed has landed, even with the page yet to report', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        seedScrollback('sess-1', 'hello');
        await renderPaneAndReady();
        await act(() => {
          jest.advanceTimersByTime(TERMINAL_WAIT_CAPTION_AFTER_MS);
        });
        expect(screen.queryByTestId('terminal-wait')).not.toBeNull();
        expect(screen.queryByTestId('terminal-wait-caption')).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * motion-conventions.md: a loop must stop even when what it waits for
     * never comes. The swap veil's cursor is the one sanctioned unbounded
     * blink; this one holds still at `terminalWaitCursor.holdAfterMs`.
     * Mutation seen failing: dropping `!blinkExpired` from the blink gate (the
     * cursor kept toggling past the bound).
     */
    it('blinks on the wait-cursor interval and holds still past the bound', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        await renderPaneAndReady();
        expect(cursorOpacity()).toBe(opacityMax);
        await act(() => {
          jest.advanceTimersByTime(intervalMs);
        });
        expect(cursorOpacity()).toBe(opacityMin);

        await act(() => {
          jest.advanceTimersByTime(darkTerminalTheme.motion.terminalWaitCursor.holdAfterMs);
        });
        expect(cursorOpacity()).toBe(restingOpacity);
        await act(() => {
          jest.advanceTimersByTime(intervalMs);
        });
        expect(cursorOpacity()).toBe(restingOpacity);
      } finally {
        jest.useRealTimers();
      }
    });

    /** Mutation seen failing: dropping `active` from the blink gate (the hidden pane's cursor started lit at full opacity). */
    it('holds the cursor still while the pane is not the visible lens', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        await renderPaneAndReady(false);
        expect(cursorOpacity()).toBe(restingOpacity);
        await act(() => {
          jest.advanceTimersByTime(intervalMs);
        });
        expect(cursorOpacity()).toBe(restingOpacity);
      } finally {
        jest.useRealTimers();
      }
    });

    /** Mutation seen failing: dropping `!reducedMotion` from the blink gate (the cursor started lit at full opacity under OS reduced motion). */
    it('holds the cursor still at its resting opacity under OS reduced motion', async () => {
      jest.useFakeTimers();
      jest.spyOn(Reanimated, 'useReducedMotion').mockReturnValue(true);
      try {
        retainTerminal('sess-1');
        await renderPaneAndReady();
        expect(cursorOpacity()).toBe(restingOpacity);
        await act(() => {
          jest.advanceTimersByTime(intervalMs);
        });
        expect(cursorOpacity()).toBe(restingOpacity);
      } finally {
        jest.useRealTimers();
      }
    });

    /** Mutation seen failing: dropping `screenMotionActive` from the blink gate (the cursor started lit at full opacity under a covered screen). */
    it('holds the cursor still at its resting opacity while the screen motion gate is inactive', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        await render(
          <ThemeProvider>
            <ScreenMotionOverride active={false}>
              <TerminalPane sessionId="sess-1" isActive />
            </ScreenMotionOverride>
          </ThemeProvider>,
        );
        await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        expect(cursorOpacity()).toBe(restingOpacity);
        await act(() => {
          jest.advanceTimersByTime(intervalMs);
        });
        expect(cursorOpacity()).toBe(restingOpacity);
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * A page that reports 'ready' AGAIN (a reload the pane did not start) starts
     * blank, so the wait must come back. Only the renderer-gone path was tested.
     * Mutation seen failing: removing `setAwaitingFirstFrame(true)` from the
     * 'ready' branch of onWebViewMessage.
     */
    it('comes back when the page reports ready again after it had painted', async () => {
      retainTerminal('sess-1');
      appendChunk('sess-1', 'hello');
      await renderPaneAndReady();
      await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: false }));
      expect(screen.queryByTestId('terminal-wait')).toBeNull();

      await postFromWebView(JSON.stringify({ type: 'ready' }));
      expect(screen.queryByTestId('terminal-wait')).not.toBeNull();
    });

    /**
     * The desktop answered after the caption was already up, with a seed that
     * paints nothing (an empty scrollback never ends the wait), so the caption
     * has to come down on the seed itself. Mutation seen failing: removing
     * `setCaptionVisible(false)` from the seed listener (the caption stayed up
     * for good).
     */
    it('takes the caption down when the seed lands after it showed, while the wait goes on', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        await renderPaneAndReady();
        await act(() => {
          jest.advanceTimersByTime(TERMINAL_WAIT_CAPTION_AFTER_MS);
        });
        expect(screen.getByTestId('terminal-wait-caption')).toBeTruthy();

        await act(() => seedScrollback('sess-1', ''));
        expect(screen.queryByTestId('terminal-wait-caption')).toBeNull();
        expect(screen.queryByTestId('terminal-wait')).not.toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * TerminalPane keys the overlay on the session id, so a swap while the pane
     * still waits starts the caption delay over for the successor instead of
     * carrying the predecessor's caption across. Mutation seen failing:
     * dropping `key={sessionId}` from the overlay (the predecessor's caption
     * stayed up over the seeded successor).
     */
    it('starts the caption over for the successor when the session swaps in place', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        retainTerminal('sess-2');
        seedScrollback('sess-2', 'hello');
        const result = await renderPaneAndReady();
        await act(() => {
          jest.advanceTimersByTime(TERMINAL_WAIT_CAPTION_AFTER_MS);
        });
        expect(screen.getByTestId('terminal-wait-caption')).toBeTruthy();

        await result.rerender(
          <ThemeProvider>
            <TerminalPane sessionId="sess-2" isActive />
          </ThemeProvider>,
        );
        expect(screen.queryByTestId('terminal-wait-caption')).toBeNull();
        await act(() => {
          jest.advanceTimersByTime(TERMINAL_WAIT_CAPTION_AFTER_MS);
        });
        expect(screen.queryByTestId('terminal-wait-caption')).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * The same per-session keying covers the blink bound: a successor that
     * arrives while the pane still waits owes a full `holdAfterMs` of blinking
     * of its own, not what is left of its predecessor's. The predecessor is
     * swapped out one second short of the bound, then the clock passes the
     * bound the predecessor would have hit.
     *
     * Mutation seen failing: dropping `key={sessionId}` from the overlay in
     * TerminalPane (the hold timer carried across the swap, so the cursor sat
     * at its resting opacity, 0.575, instead of blinking).
     */
    it('gives the successor a full blink bound when the session swaps in place near the predecessor\'s', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        retainTerminal('sess-2');
        const result = await renderPaneAndReady();
        await act(() => {
          jest.advanceTimersByTime(darkTerminalTheme.motion.terminalWaitCursor.holdAfterMs - 1000);
        });

        await result.rerender(
          <ThemeProvider>
            <TerminalPane sessionId="sess-2" isActive />
          </ThemeProvider>,
        );
        expect(screen.queryByTestId('terminal-wait')).not.toBeNull();

        // Past the point where the predecessor's bound would have expired.
        await act(() => {
          jest.advanceTimersByTime(2000);
        });
        // 2000 ms is three whole 600 ms intervals plus 200: an odd number of
        // toggles from the lit start, so a blinking cursor reads dim here.
        expect(cursorOpacity()).toBe(opacityMin);
        await act(() => {
          jest.advanceTimersByTime(intervalMs);
        });
        expect(cursorOpacity()).toBe(opacityMax);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  /**
   * A black terminal used to need the screen remounted (back out and re-open,
   * or kill the app). The pane now checks every init after a deadline and
   * repairs the one thing that is actually wrong. Mutations that redden these:
   * drop the armBlankRecovery() call from postInit (both positive cases), or key
   * the dead-page arm on a `blank` report instead of on silence (the negative).
   */
  describe('a path back from a black terminal', () => {
    const RECOVERY_DELAY_MS = 5000;
    // jest's react-native mock defines AppState.currentState as a function, not
    // the status string the app reads; pin the foreground for these cases.
    const appStateRecord = AppState as unknown as { currentState: unknown };
    let originalCurrentState: unknown;

    function foreground(): void {
      appStateRecord.currentState = 'active';
    }

    function liveForegroundChannel(): void {
      useChannelStore.setState({ established: true });
      foreground();
    }

    beforeEach(() => {
      originalCurrentState = appStateRecord.currentState;
    });

    afterEach(async () => {
      appStateRecord.currentState = originalCurrentState;
      await act(() => useChannelStore.getState().reset());
    });

    it('asks the desktop for a fresh frame when the ring never gets a seed, at most twice', async () => {
      jest.useFakeTimers();
      try {
        liveForegroundChannel();
        retainTerminal('sess-1');
        await renderPaneAndReady();
        // The page is alive and honestly blank: nothing ever arrived.
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));

        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS);
        });
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(1);
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledWith('sess-1');

        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS * 3);
        });
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('remounts the page when an init gets no paint report of any kind', async () => {
      jest.useFakeTimers();
      try {
        liveForegroundChannel();
        retainTerminal('sess-1');
        seedScrollback('sess-1', 'the frame');
        await renderPaneAndReady();
        // No 'painted' report for init 1: the renderer is gone.

        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS);
        });

        expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith('terminal-recovery', { action: 'remount', attempt: 1 });
        expect(actionsMock.refreshTerminalStream).not.toHaveBeenCalled();
        // The remounted page reports ready and is re-inited from the ring.
        webViewMock.__postMessageMock.mockClear();
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        const reinit = decodedPosts().find((message) => message?.type === 'init');
        expect(reinit?.type === 'init' ? reinit.scrollback : null).toBe('the frame');
      } finally {
        jest.useRealTimers();
      }
    });

    it('leaves a healthy page alone when it reports blank over a seeded ring (a cleared screen)', async () => {
      jest.useFakeTimers();
      try {
        liveForegroundChannel();
        retainTerminal('sess-1');
        seedScrollback('sess-1', 'old output\x1b[2J');
        await renderPaneAndReady();
        // The viewport really is blank after the clear; the page says so.
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));

        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS * 3);
        });

        expect(connectionTraceMock.traceConnection).not.toHaveBeenCalledWith('terminal-recovery', expect.anything());
        expect(actionsMock.refreshTerminalStream).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('does nothing while the channel is down, and checks again once it is established', async () => {
      jest.useFakeTimers();
      try {
        foreground();
        retainTerminal('sess-1');
        await renderPaneAndReady();
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));

        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS * 3);
        });
        expect(actionsMock.refreshTerminalStream).not.toHaveBeenCalled();

        await act(() => useChannelStore.setState({ established: true }));
        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS);
        });
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * Only the visible page repairs itself. A hidden terminal (the user is on
     * Chat) has a WebView that paints nothing and a deadline that still fires;
     * remounting it or asking the desktop for a frame on its behalf would spend
     * the attempt budget and wire traffic on a surface nobody is looking at,
     * and leave nothing for the moment it is shown. Both repairs are checked,
     * and each ends on a positive control (the same pane, once shown, DOES
     * repair, on attempt 1) so a deadline that never fired would not read as a
     * pass.
     *
     * Mutation that reddens these: remove `!isActiveRef.current ||` from the
     * guard at the top of runBlankRecovery.
     */
    it('never remounts a hidden pane whose page is silent, and still has its whole budget once shown', async () => {
      jest.useFakeTimers();
      try {
        liveForegroundChannel();
        retainTerminal('sess-1');
        seedScrollback('sess-1', 'the frame');
        const result = await renderPaneAndReady(false);
        // No 'painted' report for init 1: the page is silent. Hidden, so it is
        // nobody's problem.

        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS * 3);
        });
        expect(connectionTraceMock.traceConnection).not.toHaveBeenCalledWith('terminal-recovery', expect.anything());
        expect(actionsMock.refreshTerminalStream).not.toHaveBeenCalled();

        // Shown: the reactivate init re-arms the check, the page is still
        // silent for it, and the repair runs with the attempts untouched.
        await rerenderPane(result, true);
        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS);
        });
        expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith('terminal-recovery', {
          action: 'remount',
          attempt: 1,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('never asks the desktop for a frame on behalf of a hidden pane whose ring was never seeded', async () => {
      jest.useFakeTimers();
      try {
        liveForegroundChannel();
        retainTerminal('sess-1');
        const result = await renderPaneAndReady(false);
        // The page is alive and honestly blank: nothing ever arrived.
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));

        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS * 3);
        });
        expect(actionsMock.refreshTerminalStream).not.toHaveBeenCalled();
        expect(connectionTraceMock.traceConnection).not.toHaveBeenCalledWith('terminal-recovery', expect.anything());

        // Shown: the reactivate init is seq 2, and the page answers it blank
        // too, so the only thing wrong is the missing seed.
        await rerenderPane(result, true);
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 2, blank: true }));
        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS);
        });
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(1);
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledWith('sess-1');
        expect(connectionTraceMock.traceConnection).toHaveBeenCalledWith('terminal-recovery', {
          action: 'refresh',
          attempt: 1,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * The attempt budget belongs to an EPISODE, and a non-blank paint is what
     * ends one: the frame is on screen, so whatever was wrong is over. Without
     * the reset a pane that burned both attempts once could never repair
     * itself again for the rest of its life, however many separate failures
     * followed.
     *
     * Mutation that reddens this: delete `blankRecoveryAttemptsRef.current = 0;`
     * from the `if (!message.blank)` block of the painted handler.
     */
    it('gives a later episode a fresh repair budget once a non-blank paint ended the earlier one', async () => {
      jest.useFakeTimers();
      try {
        liveForegroundChannel();
        retainTerminal('sess-1');
        await renderPaneAndReady();
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));

        // Episode one spends the whole budget (two attempts) and then stops,
        // however long it is left.
        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS * 5);
        });
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(2);

        // The page finally paints real content for the current init: over.
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: false }));

        // A separate, later failure: back from the background re-arms the
        // check while the ring is still unseeded.
        await act(() => emitAppState('active'));
        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS);
        });
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(3);
        expect(connectionTraceMock.traceConnection).toHaveBeenLastCalledWith('terminal-recovery', {
          action: 'refresh',
          attempt: 1,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * A new SESSION is a new episode too, even when the old one never ended: a
     * predecessor that burned both repairs without ever painting must not leave
     * its successor (the desktop respawned the task) with no repair at all. The
     * trace's `attempt: 1` is what proves the budget was reset, rather than
     * merely that some call went out.
     *
     * Mutation that reddens this: delete `if (sessionChanged)
     * blankRecoveryAttemptsRef.current = 0;` from the session-swap effect.
     */
    it('gives a swapped-in session its own repair budget, even when the predecessor spent both', async () => {
      jest.useFakeTimers();
      try {
        liveForegroundChannel();
        retainTerminal('sess-1');
        const result = await renderPaneAndReady();
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: true }));

        // The predecessor spends its whole budget and never paints.
        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS * 5);
        });
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(2);

        // Nothing was ever displayed, so the swap posts its init at once (seq 2)
        // rather than holding; the page answers it honestly blank.
        retainTerminal('sess-2');
        await result.rerender(
          <ThemeProvider>
            <TerminalPane sessionId="sess-2" isActive />
          </ThemeProvider>,
        );
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 2, blank: true }));
        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS);
        });

        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(3);
        expect(actionsMock.refreshTerminalStream).toHaveBeenLastCalledWith('sess-2');
        expect(connectionTraceMock.traceConnection).toHaveBeenLastCalledWith('terminal-recovery', {
          action: 'refresh',
          attempt: 1,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * A hold waiting on a seed that never comes is the frozen half of the same
     * failure, so the hold arms the check itself. The init that preceded it
     * armed one too, so the test ends THAT episode first (a non-blank paint
     * clears the pending deadline): only the hold's own arm is left to fire.
     * The refresh is for the SUCCESSOR's ring, which is the one never seeded.
     *
     * Mutation that reddens this: remove the armBlankRecovery() call from the
     * hold branch of postInitOrHold.
     */
    it('arms the deadline when an init is held, and asks for the successor frame when it fires', async () => {
      jest.useFakeTimers();
      try {
        liveForegroundChannel();
        retainTerminal('sess-1');
        seedScrollback('sess-1', 'the frame');
        const result = await render(
          <ThemeProvider>
            <TerminalPane sessionId="sess-1" isActive />
          </ThemeProvider>,
        );
        await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
        await postFromWebView(JSON.stringify({ type: 'ready' }));
        // The frame is on screen: this ends the episode and clears the ready
        // init's deadline.
        await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: false }));

        // The desktop respawned the task: the successor's ring is retained
        // (the screen's open does that) but its snapshot has not landed.
        retainTerminal('sess-2');
        webViewMock.__postMessageMock.mockClear();
        await result.rerender(
          <ThemeProvider>
            <TerminalPane sessionId="sess-2" isActive />
          </ThemeProvider>,
        );
        // Held: the dead session's frame stays, nothing is posted over it.
        expect(decodedPosts().some((message) => message?.type === 'init')).toBe(false);

        await act(() => {
          jest.advanceTimersByTime(RECOVERY_DELAY_MS - 1);
        });
        expect(actionsMock.refreshTerminalStream).not.toHaveBeenCalled();
        await act(() => {
          jest.advanceTimersByTime(1);
        });
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledTimes(1);
        expect(actionsMock.refreshTerminalStream).toHaveBeenCalledWith('sess-2');
      } finally {
        jest.useRealTimers();
      }
    });
  });

  /**
   * The pinch lifecycle: the WebView cannot tell reliably that a pinch is
   * happening on its own (see the long comment on pinchGesture in
   * TerminalPane.tsx), so this layer reports it, gated on numberOfTouches
   * rather than the gesture's own begin/end lifecycle. These thresholds
   * shipped broken twice before landing here (onBegin fired on the very
   * first touch of any kind; onFinalize stayed high through a full
   * lift-one-finger-and-drag motion), so pinning the >= 2 / <= 1 thresholds
   * is pinning a regression that has already happened.
   */
  describe('pinch lifecycle reports to the WebView', () => {
    it('reports pinch-active once two touches are down, not on the first', async () => {
      retainTerminal('sess-1');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      await firePinchCallback('onTouchesDown', { numberOfTouches: 1 });
      expect(findPinchMessage()).toBeUndefined();

      await firePinchCallback('onTouchesDown', { numberOfTouches: 2 });
      expect(findPinchMessage()?.active).toBe(true);
    });

    it('reports pinch-active on start unconditionally (the second-finger-mid-gesture backstop)', async () => {
      retainTerminal('sess-1');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      await firePinchCallback('onStart');
      expect(findPinchMessage()?.active).toBe(true);
    });

    it('ends the pinch once touches drop to one, not while two remain', async () => {
      retainTerminal('sess-1');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      await firePinchCallback('onTouchesUp', { numberOfTouches: 2 });
      expect(findPinchMessage()).toBeUndefined();

      await firePinchCallback('onTouchesUp', { numberOfTouches: 1 });
      expect(findPinchMessage()?.active).toBe(false);
    });

    it('ends the pinch on cancellation once touches drop to one, not while two remain', async () => {
      retainTerminal('sess-1');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      await firePinchCallback('onTouchesCancelled', { numberOfTouches: 2 });
      expect(findPinchMessage()).toBeUndefined();

      // 1, not 0: the boundary value is what actually distinguishes <= 1
      // from a narrower threshold - a call with 0 would pass either way.
      await firePinchCallback('onTouchesCancelled', { numberOfTouches: 1 });
      expect(findPinchMessage()?.active).toBe(false);
    });

    it('always ends the pinch on finalize, regardless of touch count', async () => {
      retainTerminal('sess-1');
      await renderPaneAndReady();
      webViewMock.__postMessageMock.mockClear();

      await firePinchCallback('onFinalize');
      expect(findPinchMessage()?.active).toBe(false);
    });
  });

  /**
   * THE INPUT GATE (protocol 0.20.0, Command Terminals). A terminal's PTY is a
   * bare shell at the project root until the desktop has classified its agent,
   * and keeping it untyped is the phone's half of the promise that the
   * `command-terminal` verb adds no shell reach. The pane is where that is
   * enforced for everything typed INTO the terminal: the WebView's 'input'
   * messages (keys and scroll bursts), the 'tapped' message that raises the
   * soft keyboard, and the direct-key field itself.
   *
   * Every denial here is paired with an enabled control in the same block that
   * proves the same message DOES write or toggle, so a message the harness
   * never delivered cannot pass for the gate holding.
   */
  describe('the input gate (inputEnabled)', () => {
    beforeEach(() => {
      directKeyInputMock.__lastProps.current = null;
    });

    function paneWithInput(inputEnabled: boolean): React.JSX.Element {
      return (
        <ThemeProvider>
          <TerminalPane sessionId="sess-1" isActive inputEnabled={inputEnabled} />
        </ThemeProvider>
      );
    }

    async function renderGatedPaneAndReady(inputEnabled: boolean): Promise<RenderResult> {
      const result = await render(paneWithInput(inputEnabled));
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      return result;
    }

    it('writes an input message to the PTY while input is enabled', async () => {
      retainTerminal('sess-1');
      await renderGatedPaneAndReady(true);

      await postFromWebView(JSON.stringify({ type: 'input', data: 'ls' }));

      expect(actionsMock.writeTerminal).toHaveBeenCalledTimes(1);
      expect(actionsMock.writeTerminal).toHaveBeenCalledWith('sess-1', 'ls');
    });

    it('drops an input message while input is held, writing nothing', async () => {
      retainTerminal('sess-1');
      await renderGatedPaneAndReady(false);

      await postFromWebView(JSON.stringify({ type: 'input', data: 'rm -rf /' }));
      await postFromWebView(JSON.stringify({ type: 'input', data: '\r' }));

      expect(actionsMock.writeTerminal).not.toHaveBeenCalled();
    });

    /**
     * A hardware keyboard types into the WebView, past the quick keys and the
     * soft keyboard's field, which note their own typing (task #194). Mutations
     * seen failing: dropping the noteTypedInTerminal call, making it on every
     * input, and making it before the gate.
     */
    it('hands a waiting question over on typed input, and never on what the page or a held gate kept', async () => {
      useActivityStore.getState().reset();
      useQuestionRoundStore.getState().reset();
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'permission', promptId: 'sess-1:tool-1', pending: true },
      });
      const isHandedOver = (): boolean => selectQuestionRound(useQuestionRoundStore.getState(), 'sess-1:tool-1').handedToTerminal;
      retainTerminal('sess-1');

      const pane = await renderGatedPaneAndReady(false);
      await postFromWebView(JSON.stringify({ type: 'input', data: '1', typed: true }));
      expect(isHandedOver()).toBe(false);

      await pane.rerender(paneWithInput(true));
      await postFromWebView(JSON.stringify({ type: 'input', data: '\u001b[5~' }));
      expect(actionsMock.writeTerminal).toHaveBeenCalledTimes(1);
      expect(isHandedOver()).toBe(false);

      await postFromWebView(JSON.stringify({ type: 'input', data: '1', typed: true }));
      expect(isHandedOver()).toBe(true);
    });

    it('does not count a held input as an echo, so the batch timer is not skipped for bytes nobody sent', async () => {
      jest.useFakeTimers();
      try {
        retainTerminal('sess-1');
        await renderGatedPaneAndReady(false);
        webViewMock.__postMessageMock.mockClear();

        await postFromWebView(JSON.stringify({ type: 'input', data: 'ls' }));
        await act(() => appendChunk('sess-1', 'unprompted-output'));

        // Still waiting out the batch timer: the held input did not open the echo window.
        expect(decodedPosts().some((message) => message?.type === 'write')).toBe(false);
        await act(() => {
          jest.advanceTimersByTime(32);
        });
        expect(decodedPosts().some((message) => message?.type === 'write')).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('raises the soft keyboard on a tap while input is enabled', async () => {
      retainTerminal('sess-1');
      await renderGatedPaneAndReady(true);

      await postFromWebView(JSON.stringify({ type: 'tapped' }));

      expect(directKeyInputMock.__toggleMock).toHaveBeenCalledTimes(1);
    });

    it('does not raise the soft keyboard on a tap while input is held', async () => {
      retainTerminal('sess-1');
      await renderGatedPaneAndReady(false);

      await postFromWebView(JSON.stringify({ type: 'tapped' }));

      expect(directKeyInputMock.__toggleMock).not.toHaveBeenCalled();
      expect(directKeyInputMock.__focusMock).not.toHaveBeenCalled();
    });

    /**
     * A tap on a link (task #144) opens it through the OS opener, and is
     * nothing else: no keyboard, no write. It is NOT behind the input gate,
     * because opening a link sends nothing to the PTY, so a Command Terminal
     * whose agent is not classified yet still opens one.
     *
     * Mutation that reddens this: move the open-link branch below the
     * `inputEnabledRef` check.
     */
    it.each([true, false])('opens a tapped https link with input %s, writing nothing', async (inputEnabled) => {
      const openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      try {
        retainTerminal('sess-1');
        await renderGatedPaneAndReady(inputEnabled);

        await postFromWebView(
          JSON.stringify({ type: 'open-link', url: 'https://github.com/kangentic/kangentic-mobile/pull/146' }),
        );

        expect(openUrl).toHaveBeenCalledTimes(1);
        expect(openUrl).toHaveBeenCalledWith('https://github.com/kangentic/kangentic-mobile/pull/146');
        expect(actionsMock.writeTerminal).not.toHaveBeenCalled();
        expect(directKeyInputMock.__toggleMock).not.toHaveBeenCalled();
      } finally {
        openUrl.mockRestore();
      }
    });

    /**
     * The URL is agent-printed text, and the pane's https check is the
     * boundary: the page's own rule is only there so it underlines nothing a
     * tap would refuse. A page that posted anything else (a bug, or a page
     * built from an older rule) opens nothing.
     *
     * Mutation that reddens this: drop the httpsUrlOrNull check.
     */
    it.each([
      'http://localhost:5173/',
      'javascript:alert(1)',
      'intent://scan#Intent;end',
      'file:///etc/hosts',
      'kangentic-pair://demo',
      'https://',
    ])('refuses to open %s', async (url) => {
      const openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      try {
        retainTerminal('sess-1');
        await renderGatedPaneAndReady(true);

        await postFromWebView(JSON.stringify({ type: 'open-link', url }));

        expect(openUrl).not.toHaveBeenCalled();
        expect(actionsMock.writeTerminal).not.toHaveBeenCalled();
        expect(directKeyInputMock.__toggleMock).not.toHaveBeenCalled();
      } finally {
        openUrl.mockRestore();
      }
    });

    it('swallows an opener refusal, since the terminal has no error surface', async () => {
      const openUrl = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no handler'));
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        retainTerminal('sess-1');
        await renderGatedPaneAndReady(true);

        await postFromWebView(JSON.stringify({ type: 'open-link', url: 'https://example.com/a' }));

        expect(openUrl).toHaveBeenCalledTimes(1);
      } finally {
        openUrl.mockRestore();
        warn.mockRestore();
      }
    });

    it('hands the gate to the direct-key field, enabled and held alike', async () => {
      retainTerminal('sess-1');
      const result = await renderGatedPaneAndReady(false);
      expect(directKeyInputMock.__lastProps.current?.inputEnabled).toBe(false);

      await result.rerender(paneWithInput(true));
      expect(directKeyInputMock.__lastProps.current?.inputEnabled).toBe(true);
    });

    it('opens when the desktop classifies the agent', async () => {
      retainTerminal('sess-1');
      const result = await renderGatedPaneAndReady(false);
      await postFromWebView(JSON.stringify({ type: 'input', data: 'before' }));
      await postFromWebView(JSON.stringify({ type: 'tapped' }));
      expect(actionsMock.writeTerminal).not.toHaveBeenCalled();
      expect(directKeyInputMock.__toggleMock).not.toHaveBeenCalled();

      await result.rerender(paneWithInput(true));
      await postFromWebView(JSON.stringify({ type: 'input', data: 'after' }));
      await postFromWebView(JSON.stringify({ type: 'tapped' }));

      expect(actionsMock.writeTerminal).toHaveBeenCalledTimes(1);
      expect(actionsMock.writeTerminal).toHaveBeenCalledWith('sess-1', 'after');
      expect(directKeyInputMock.__toggleMock).toHaveBeenCalledTimes(1);
    });

    it('closes again if the gate is held after having been open', async () => {
      retainTerminal('sess-1');
      const result = await renderGatedPaneAndReady(true);
      await postFromWebView(JSON.stringify({ type: 'input', data: 'open' }));
      expect(actionsMock.writeTerminal).toHaveBeenCalledTimes(1);

      await result.rerender(paneWithInput(false));
      await postFromWebView(JSON.stringify({ type: 'input', data: 'closed' }));
      await postFromWebView(JSON.stringify({ type: 'tapped' }));

      expect(actionsMock.writeTerminal).toHaveBeenCalledTimes(1);
      expect(directKeyInputMock.__toggleMock).not.toHaveBeenCalled();
    });

    it('keeps a keyboard-focus request pending while input is held, and serves it once input opens', async () => {
      retainTerminal('sess-1');
      useTerminalUiStore.getState().requestSessionMode('sess-1', 'terminal', { focusKeyboard: true });
      const result = await renderGatedPaneAndReady(false);

      // Held: no keyboard for a field that can type nothing, and the request
      // is not spent, so it is still there when input opens.
      expect(directKeyInputMock.__focusMock).not.toHaveBeenCalled();
      expect(useTerminalUiStore.getState().focusKeyboardRequestBySessionId['sess-1']).toBe(true);

      await result.rerender(paneWithInput(true));

      await waitFor(() => expect(directKeyInputMock.__focusMock).toHaveBeenCalledTimes(1));
      expect(useTerminalUiStore.getState().focusKeyboardRequestBySessionId['sess-1']).toBeUndefined();
    });

    it('still takes the non-typing messages while input is held (modes, paint reports)', async () => {
      retainTerminal('sess-1');
      await renderGatedPaneAndReady(false);

      await postFromWebView(JSON.stringify({ type: 'modes', applicationCursorKeys: true }));

      expect(useTerminalUiStore.getState().applicationCursorModeBySessionId['sess-1']).toBe(true);
    });
  });
});
