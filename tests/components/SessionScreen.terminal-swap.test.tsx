import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { SESSION_SWAP_QUIET_MS, SessionScreen } from '@/screens/task/SessionScreen';
import { decodeHostMessage } from '@/terminal/terminalBridge';
import {
  appendChunk,
  getTerminalFeedStats,
  hasPaintableFrame,
  resetTerminalFeed,
  retainTerminal,
  seedScrollback,
} from '@/state/terminalFeed';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useSettingsStore } from '@/state/settingsStore';
import { useTranscriptStore } from '@/state/transcriptStore';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';

/**
 * The session-swap suite next door stubs TerminalTab, which is exactly why a
 * dead terminal feed was invisible to the component tier: every assertion it
 * makes about a swap is about the sessionId the screen hands down, and none
 * about whether anything still reaches the WebView.
 *
 * This suite mounts the REAL TerminalPane over the REAL @/connection/actions
 * (its openSessionScreen / closeSessionScreen are the retain and release
 * under test) with only the connection stubbed out, so the wire calls
 * short-circuit and just the store bookkeeping runs.
 */

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockParams: { taskId: string; sessionId?: string; projectId?: string } = {
  taskId: 'task-1',
  sessionId: 'sess-a',
  projectId: 'project-1',
};
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), push: jest.fn(), canGoBack: () => true }),
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));

jest.mock('@/connection/connectionManager', () => ({
  getActiveConnection: () => null,
  requireVerbClient: () => {
    throw new Error('not connected (probe)');
  },
  requireSubscriptions: () => {
    throw new Error('not connected (probe)');
  },
  reconnectNow: jest.fn(),
}));

jest.mock('@/screens/task/ChatPane', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return { __esModule: true, ChatPane: () => ReactModule.createElement(View, { testID: 'stub-chat-pane' }) };
});
jest.mock('@/screens/task/ChangesTab', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return { __esModule: true, ChangesTab: () => ReactModule.createElement(View, { testID: 'stub-changes-tab' }) };
});
jest.mock('@/screens/task/SessionInputBar', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return { __esModule: true, SessionInputBar: () => ReactModule.createElement(View, { testID: 'stub-input-bar' }) };
});

jest.mock('expo-asset', () => ({
  Asset: {
    fromModule: () => ({
      uri: 'file:///assets/xterm.html',
      localUri: 'file:///assets/xterm.html',
      downloadAsync: jest.fn().mockResolvedValue(undefined),
    }),
  },
}));

jest.mock('react-native-gesture-handler', () => {
  const mockChainablePinch = (): Record<string, unknown> => {
    const gestureStub: Record<string, unknown> = new Proxy(
      {},
      {
        get: (_target, propertyName) => {
          if (typeof propertyName !== 'string' || propertyName === 'then') return undefined;
          return () => gestureStub;
        },
      },
    );
    return gestureStub;
  };
  return {
    GestureDetector: ({ children }: { children: unknown }) => children,
    Gesture: { Pinch: mockChainablePinch },
  };
});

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

jest.mock('@/components/terminal/DirectKeyInput', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const mockReact = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  const MockDirectKeyInput = mockReact.forwardRef(function MockDirectKeyInput(_props: unknown, ref: unknown) {
    mockReact.useImperativeHandle(ref, () => ({ toggle: jest.fn(), focus: jest.fn(), blur: jest.fn() }));
    return mockReact.createElement(View, { testID: 'terminal-direct-key-input' });
  });
  return { __esModule: true, DirectKeyInput: MockDirectKeyInput };
});

interface WebViewMockModule {
  __postMessageMock: jest.Mock;
  __capturedProps: {
    current: {
      onMessage?: (event: { nativeEvent: { data: string } }) => void;
      onLayout?: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void;
    } | null;
  };
}
const webViewMock = jest.requireMock<WebViewMockModule>('react-native-webview');

function seedTaskWithSession(sessionId: string | null): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        // A working column with no role: boardColumnFixture defaults to the
        // To Do role, and a To Do task with a bound session now LEAVES the
        // session screen (a move there is a reset), which is not the swap
        // this suite is about.
        columns: [boardColumnFixture(), boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, position: 1 })],
        tasksById: { 'task-1': boardTaskFixture({ id: 'task-1', session_id: sessionId, swimlane_id: 'lane-doing' }) },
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

function decodedPosts(): ReturnType<typeof decodeHostMessage>[] {
  return webViewMock.__postMessageMock.mock.calls.map((call) => decodeHostMessage(call[0] as string));
}

function postsCarrying(marker: string): ReturnType<typeof decodeHostMessage>[] {
  return decodedPosts().filter((message) => {
    if (message === null) return false;
    if (message.type === 'init') return message.scrollback.includes(marker);
    if (message.type === 'write') return message.data.includes(marker);
    return false;
  });
}

/**
 * Inits from `fromIndex` onwards whose scrollback carries no terminal
 * content. postInit prepends a mode-restore sequence built from the sticky
 * modes, so "blank" is "nothing but escape sequences", not a zero-length
 * string. Scoped to a starting index because the mount-time init is
 * legitimately blank - the ring holds nothing until the first snapshot.
 */
function blankInitPostsSince(fromIndex: number): ReturnType<typeof decodeHostMessage>[] {
  return decodedPosts()
    .slice(fromIndex)
    .filter(
      (message) =>
        message !== null &&
        message.type === 'init' &&
        message.scrollback.replace(/\x1b\[[?0-9;]*[a-zA-Z]/g, '') === '',
    );
}

describe('SessionScreen terminal pane across a session swap', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetTerminalFeed();
    webViewMock.__capturedProps.current = null;
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useTranscriptStore.getState().reset();
    useSettingsStore.setState({ hydrated: true });
  });

  it('keeps the mounted terminal pane fed when the board swaps the task session', async () => {
    seedTaskWithSession('sess-a');
    await render(
      <ThemeProvider>
        <SessionScreen />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
    await postFromWebView(JSON.stringify({ type: 'ready' }));

    // While the page waits for its first frame, the wait overlay holds a
    // second listener on the same ring (the seed edge that takes its
    // caption down): the pane's own, plus the overlay's.
    expect(getTerminalFeedStats()).toEqual([expect.objectContaining({ sessionId: 'sess-a', listeners: 2 })]);
    // The first paint unmounts the overlay, which must give its listener back,
    // leaving the pane's alone for the leak checks below. Mutation seen
    // failing: dropping unsubscribeSeed() from TerminalWaitOverlay's cleanup
    // (the count stayed at 2 after the paint).
    await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: false }));

    // Mount path: the pane attached to the ORIGINAL session's ring.
    expect(getTerminalFeedStats()).toEqual([expect.objectContaining({ sessionId: 'sess-a', listeners: 1 })]);

    await act(() => {
      seedScrollback('sess-a', 'ORIGINAL FRAME');
    });
    const postCountBeforeSwap = webViewMock.__postMessageMock.mock.calls.length;

    // The desktop respawned the task under a successor id: one board
    // snapshot, no intermediate null (the sessions projection + nav-param
    // fallback path, or a full-board race that skips the null snapshot).
    await act(() => {
      seedTaskWithSession('sess-b');
    });

    const statsAfterSwap = getTerminalFeedStats();
    // The old ring is released, the successor's ring exists (openSessionScreen
    // retained it) - and the pane must be listening on it.
    expect(statsAfterSwap.map((stats) => stats.sessionId)).toEqual(['sess-b']);
    expect(statsAfterSwap[0]?.listeners).toBe(1);

    // Nothing may repaint the WebView between the swap and the successor's
    // seed. An init built from the empty successor ring wipes the last good
    // frame to an empty grid, which is the reported black terminal - and it
    // is invisible to the listener assertion above, because the seed's own
    // init lands either way.
    expect(blankInitPostsSince(postCountBeforeSwap)).toHaveLength(0);
    expect(webViewMock.__postMessageMock.mock.calls.length).toBe(postCountBeforeSwap);

    // The consequence, not just the bookkeeping: the successor's seed must
    // reach the WebView. Nothing else repaints the pane after a swap.
    await act(() => {
      seedScrollback('sess-b', 'SUCCESSOR FRAME');
    });
    expect(postsCarrying('SUCCESSOR FRAME')).toHaveLength(1);
  });

  it('re-inits immediately when the successor ring is already seeded', async () => {
    seedTaskWithSession('sess-a');
    await render(
      <ThemeProvider>
        <SessionScreen />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
    await postFromWebView(JSON.stringify({ type: 'ready' }));

    // The successor's snapshot landed while the pane was still bound to the
    // dead session: its ring is retained and seeded BEFORE the screen sees
    // the new id. Waiting for a 'seed' event would hang forever here, so the
    // swap has to init from the ring it finds.
    await act(() => {
      retainTerminal('sess-b');
      seedScrollback('sess-b', 'ALREADY HERE');
    });
    expect(postsCarrying('ALREADY HERE')).toHaveLength(0);

    await act(() => {
      seedTaskWithSession('sess-b');
    });

    expect(postsCarrying('ALREADY HERE')).toHaveLength(1);
  });

  /**
   * A fresh `--resume` PTY does not seed a frame: its read-stream snapshot
   * lands EMPTY, and its first chunk is the alternate-screen switch plus a
   * clear, which has bytes and paints nothing. Both used to reach the WebView
   * (the seed as an empty init, the chunk as a write into the dead session's
   * grid), so the user saw the old frame, a blank grid, then the TUI's first
   * paint. The hold keeps the old frame until the successor's ring can draw a
   * glyph, then inits ONCE from the whole ring - no blank interval, no write
   * of the successor's bytes into the predecessor's frame.
   */
  it('holds the successor init through an empty seed and an escape-only chunk, then inits once from the whole ring', async () => {
    jest.useFakeTimers();
    try {
      seedTaskWithSession('sess-a');
      await render(
        <ThemeProvider>
          <SessionScreen />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      await act(() => {
        seedScrollback('sess-a', 'ORIGINAL FRAME');
      });
      await act(() => {
        seedTaskWithSession('sess-b');
      });
      const postCountAfterSwap = webViewMock.__postMessageMock.mock.calls.length;

      await act(() => {
        seedScrollback('sess-b', '');
      });
      await act(() => {
        appendChunk('sess-b', '\x1b[?1049h\x1b[H\x1b[2J');
      });
      // Past the chunk batch timer (CHUNK_BATCH_INTERVAL_MS is 32ms): a chunk
      // merely queued would flush as a write here, into the OLD frame.
      await act(() => {
        jest.advanceTimersByTime(100);
      });
      // Nothing reached the WebView: no empty init, no write into the old frame.
      expect(webViewMock.__postMessageMock.mock.calls.length).toBe(postCountAfterSwap);

      await act(() => {
        appendChunk('sess-b', 'hello');
      });
      const postsSinceSwap = decodedPosts().slice(postCountAfterSwap);
      expect(postsSinceSwap).toHaveLength(1);
      expect(postsSinceSwap[0]?.type).toBe('init');
      if (postsSinceSwap[0]?.type === 'init') {
        // The whole ring, escape prefix included: the deferred init replays it.
        expect(postsSinceSwap[0].scrollback).toContain('\x1b[?1049h\x1b[H\x1b[2Jhello');
      }
      expect(blankInitPostsSince(postCountAfterSwap)).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The other order the same swap arrives in: the successor's live output
   * beats its snapshot. The desktop pushes chunks the moment the subscription
   * exists and serialises the scrollback a beat later, so a frame built from
   * the early chunks paints, the veil lets go on it, and then the seed's own
   * init resets the grid and replays - measured live as a black grid for about
   * a second on a column move (Executing to Planning, 2026-09-18). The hold
   * waits for the seed: the successor's first init is its last, and it keeps
   * the predecessor's cell size.
   */
  it('holds the successor init through visible chunks that beat its seed, then inits once from the seed', async () => {
    jest.useFakeTimers();
    try {
      seedTaskWithSession('sess-a');
      await render(
        <ThemeProvider>
          <SessionScreen />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await postFromWebView(JSON.stringify({ type: 'ready' }));
      await act(() => {
        seedScrollback('sess-a', 'ORIGINAL FRAME');
      });
      await act(() => {
        seedTaskWithSession('sess-b');
      });
      const postCountAfterSwap = webViewMock.__postMessageMock.mock.calls.length;

      await act(() => {
        appendChunk('sess-b', 'Claude Code v2 booting');
      });
      await act(() => {
        jest.advanceTimersByTime(100);
      });
      // Glyphs arrived, but the snapshot that will replace them has not:
      // nothing reached the WebView, so nothing will be torn down later.
      expect(webViewMock.__postMessageMock.mock.calls.length).toBe(postCountAfterSwap);

      await act(() => {
        seedScrollback('sess-b', 'SUCCESSOR FRAME');
      });
      const postsSinceSwap = decodedPosts().slice(postCountAfterSwap);
      expect(postsSinceSwap).toHaveLength(1);
      expect(postsSinceSwap[0]?.type).toBe('init');
      if (postsSinceSwap[0]?.type === 'init') {
        expect(postsSinceSwap[0].scrollback).toContain('SUCCESSOR FRAME');
        // The dead session's frame is held until the successor paints, and a
        // pinch made on the dead session does not carry onto the successor.
        expect(postsSinceSwap[0].holdFrame).toBe(true);
        expect(postsSinceSwap[0].preservePinch).toBe(false);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The hold protects a PAINTED frame. On a fresh page nothing is displayed,
   * so a CLEAN-FEED flip must still post even with an empty ring: the flag
   * only takes effect at init, and skipping it would leave the WebView's
   * parser stuck in the wrong mode. A hold that keyed on "ring empty" alone
   * (rather than "ring empty AND a frame on screen") would swallow this init
   * exactly when the ring is empty, which is the ordinary case for a session
   * whose agent has no structured transcript.
   */
  it('re-inits on a clean-feed flip even with an empty ring, on the SAME session', async () => {
    seedTaskWithSession('sess-a');
    await render(
      <ThemeProvider>
        <SessionScreen />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
    await postFromWebView(JSON.stringify({ type: 'ready' }));

    // The precondition that makes this case distinct from the swap tests
    // above: nothing has ever seeded this session's ring.
    expect(hasPaintableFrame('sess-a')).toBe(false);

    const postCountBeforeFlip = webViewMock.__postMessageMock.mock.calls.length;

    // The window lands empty: selectChatLens flips to 'reading-view', which
    // is what SessionScreen forwards to TerminalTab as cleanFeedEnabled - no
    // session change at all.
    await act(() => {
      useTranscriptStore.getState().retainSession('sess-a');
      useTranscriptStore.getState().applyWindow('sess-a', { revision: 1, totalEntries: 0, startIndex: 0, entries: [] });
    });

    const cleanFeedInitsSinceFlip = decodedPosts()
      .slice(postCountBeforeFlip)
      .filter((message) => message !== null && message.type === 'init' && message.cleanFeed === true);
    expect(cleanFeedInitsSinceFlip).toHaveLength(1);
  });

  /**
   * Two session screens on ONE session: one buried under a sheet or a diff,
   * then a notification tap for the same task. Dismissing either used to run
   * closeSessionScreen's release against the SHARED ring - deleted, so every
   * later seed and chunk for the session was dropped at the terminalFeed
   * boundary, and the surviving screen's mirror had nothing to repaint from
   * until it was remounted. Retention is reference counted now.
   *
   * Mutation that reddens this: make releaseTerminal delete the ring
   * regardless of the count.
   */
  it('keeps the surviving screen fed when a second screen on the same session is dismissed', async () => {
    seedTaskWithSession('sess-a');
    function Screens({ showDuplicate }: { showDuplicate: boolean }): React.JSX.Element {
      return (
        <ThemeProvider>
          <SessionScreen />
          {showDuplicate ? <SessionScreen /> : null}
        </ThemeProvider>
      );
    }
    const result = await render(<Screens showDuplicate={false} />);
    await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
    await postFromWebView(JSON.stringify({ type: 'ready' }));
    // The survivor's first paint, posted BEFORE the duplicate mounts (the
    // WebView mock captures the latest-mounted view's props): it unmounts the
    // survivor's wait overlay, so the listener count below is the pane's own.
    await postFromWebView(JSON.stringify({ type: 'painted', seq: 1, blank: false }));

    await result.rerender(<Screens showDuplicate />);
    await waitFor(() => expect(screen.getAllByTestId('terminal-webview')).toHaveLength(2));
    // The duplicate's page reports ready too (the WebView mock captures the
    // latest-mounted view's props).
    await postFromWebView(JSON.stringify({ type: 'ready' }));
    expect(getTerminalFeedStats()).toEqual([expect.objectContaining({ sessionId: 'sess-a', retainCount: 2 })]);

    await result.rerender(<Screens showDuplicate={false} />);

    expect(getTerminalFeedStats()).toEqual([expect.objectContaining({ sessionId: 'sess-a', retainCount: 1, listeners: 1 })]);
    // The consequence, not just the bookkeeping: a fresh frame for the
    // session still reaches the survivor's WebView.
    await act(() => {
      seedScrollback('sess-a', 'SURVIVOR FRAME');
    });
    expect(postsCarrying('SURVIVOR FRAME')).toHaveLength(1);
  });

  /**
   * The swap veil's WAITING phase drops the footer to the switcher alone, so
   * the pane is TALLER than the Terminal lens is ever read at; a layout
   * measured then must not become the fit height, or the successor's grid is
   * fitted to a pane that no longer exists once the keys come back and its
   * last rows are clipped. SessionScreen derives that from the veil phase
   * (`fitLayoutIsReference={!footerSwitcherOnly}`) and TerminalTab passes it
   * through to TerminalPane, which owns the gate (TerminalPane.test.tsx pins
   * the gate itself with the prop set directly). The wiring between them is
   * only visible with all three real: with TerminalTab stubbed, as the
   * session-swap suite has it, a screen that passed `true` always, or a tab
   * that dropped the prop, would change nothing anyone could observe.
   *
   * Mutations that redden this, each on its own: pass
   * `fitLayoutIsReference={true}` from SessionScreen, or drop the
   * `fitLayoutIsReference` pass-through in TerminalTab.
   */
  it('ignores a layout measured in the veil waiting phase, and takes layouts again once a successor binds', async () => {
    jest.useFakeTimers();
    try {
      seedTaskWithSession('sess-a');
      await render(
        <ThemeProvider>
          <SessionScreen />
        </ThemeProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('terminal-webview')).toBeTruthy());
      await layoutWebView(411, 635);
      await postFromWebView(JSON.stringify({ type: 'ready' }));

      // The session ends with no successor, and the quiet window runs out:
      // the veil enters its waiting phase (the empty layer is its marker).
      await act(() => {
        seedTaskWithSession(null);
      });
      await act(() => {
        jest.advanceTimersByTime(SESSION_SWAP_QUIET_MS + 1);
      });
      expect(screen.getByTestId('session-swap-veil-empty')).toBeTruthy();

      // The taller, keyless pane: not a reference layout, so nothing is told
      // to the page.
      webViewMock.__postMessageMock.mockClear();
      await layoutWebView(411, 690);
      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([]);

      // A successor binds: the footer is whole again, so the layouts that
      // follow are the real ones. 650 differs from the 635 the page has,
      // which is what makes an adopted layout observable as a post.
      await act(() => {
        seedTaskWithSession('sess-b');
      });
      await layoutWebView(411, 650);
      expect(decodedPosts().filter((message) => message?.type === 'fit-height')).toEqual([
        { type: 'fit-height', fitHeightPx: 650 },
      ]);

      // And the consumer of the height, the successor's next init, carries
      // the settled 650, never the waiting phase's 690.
      await act(() => {
        seedScrollback('sess-b', 'SUCCESSOR FRAME');
      });
      const successorInit = postsCarrying('SUCCESSOR FRAME').find((message) => message?.type === 'init');
      expect(successorInit?.type === 'init' ? successorInit.fitHeightPx : 'no init').toBe(650);
    } finally {
      jest.useRealTimers();
    }
  });
});
