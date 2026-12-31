import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import type { TranscriptEntryWire } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { loadTranscriptTail } from '@/connection/actions';
import { ChatPane } from '@/screens/task/ChatPane';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useReadingViewStore } from '@/state/readingViewStore';
import { useTranscriptStore } from '@/state/transcriptStore';

const mockReportCaughtError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  ...jest.requireActual('@/observability/crashReporting'),
  reportCaughtError: (error: Error, boundary: string) => mockReportCaughtError(error, boundary),
}));

/** When set, the reading view throws. It has the same list shape as the transcript feed. */
const mockReadingViewFailure: { error: Error | null } = { error: null };
jest.mock('@/components/conversation/ReadingViewFeed', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  const ActualReadingViewFeedModule = jest.requireActual('@/components/conversation/ReadingViewFeed');
  return {
    ...ActualReadingViewFeedModule,
    ReadingViewFeed: (props: object) => {
      if (mockReadingViewFailure.error !== null) throw mockReadingViewFailure.error;
      return ReactModule.createElement(ActualReadingViewFeedModule.ReadingViewFeed, props);
    },
  };
});

jest.mock('@/connection/actions', () => ({
  sendUserMessage: jest.fn().mockResolvedValue(undefined),
  answerPermissionPrompt: jest.fn().mockResolvedValue(undefined),
  loadTranscriptTail: jest.fn().mockResolvedValue(undefined),
  loadOlderTranscript: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('react-native-enriched-markdown', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    EnrichedMarkdownText: (props: object) => ReactModule.createElement(View, props),
  };
});

jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: jest.fn().mockReturnValue(true),
    requestPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
    start: jest.fn(),
    stop: jest.fn(),
  },
  useSpeechRecognitionEvent: jest.fn(),
}));

function seedTranscript(sessionId: string, totalEntries: number): void {
  useTranscriptStore.setState({
    bySessionId: {
      [sessionId]: {
        // A window has landed. For totalEntries 0 that is the whole point:
        // "the desktop answered, and this session has no structured
        // transcript" is what selects the reading-view lens, and it must not
        // be confused with "the window has not come back yet".
        hasWindow: true,
        entries:
          totalEntries > 0
            ? [{ kind: 'user' as const, uuid: 'u-1', ts: 1, text: 'Structured entry' }]
            : [],
        startIndex: 0,
        totalEntries,
        revision: 1,
        tailRevision: 1,
        needsTailFetch: false,
      },
    },
    retainedSessionIds: [sessionId],
  });
}

function paneElement(sessionId: string | null, emptyMessage?: string): React.ReactElement {
  return (
    <ThemeProvider>
      <ChatPane taskId="task-1" sessionId={sessionId} projectId="project-1" emptyMessage={emptyMessage} />
    </ThemeProvider>
  );
}

async function renderPane(sessionId: string | null, emptyMessage?: string) {
  const view = await render(paneElement(sessionId, emptyMessage));
  return {
    rerenderPane: (nextSessionId: string | null) => view.rerender(paneElement(nextSessionId, emptyMessage)),
  };
}

describe('ChatPane lens selection', () => {
  beforeEach(() => {
    useTranscriptStore.getState().reset();
    useReadingViewStore.getState().reset();
  });

  it('shows the loading note before the transcript window loads', async () => {
    await renderPane('sess-1');
    expect(screen.getByTestId('chat-pane-loading')).toBeTruthy();
  });

  it('renders the conversation feed for a structured transcript', async () => {
    seedTranscript('sess-1', 1);
    await renderPane('sess-1');
    expect(screen.getByText('Structured entry')).toBeTruthy();
    expect(screen.queryByTestId('reading-view')).toBeNull();
  });

  it('renders the reading view for a loaded-but-empty transcript', async () => {
    seedTranscript('sess-1', 0);
    await act(() => {
      useReadingViewStore.getState().applyCleanLines('sess-1', ['Refactoring invoice.ts'], false);
    });
    await renderPane('sess-1');
    expect(screen.getByTestId('reading-view')).toBeTruthy();
    expect(screen.getByText('Refactoring invoice.ts')).toBeTruthy();
  });

  /**
   * A transcript delta can beat the window request and create the store entry
   * with a real totalEntries and no entries at all (transcriptStore's
   * revision === -1 branch). Routing on totalEntries alone sent that state to
   * the conversation feed, which rendered zero cells and no loading note - a
   * blank chat screen, seen live on a Pixel.
   */
  it('keeps the loading note when a delta lands before the window', async () => {
    useTranscriptStore.setState({
      bySessionId: {
        'sess-1': {
          hasWindow: false,
          entries: [],
          startIndex: 0,
          totalEntries: 476,
          revision: 312,
          tailRevision: 0,
          needsTailFetch: true,
        },
      },
      retainedSessionIds: ['sess-1'],
    });
    await renderPane('sess-1');
    expect(screen.getByTestId('chat-pane-loading')).toBeTruthy();
    expect(screen.queryByTestId('conversation-list')).toBeNull();
  });

  /**
   * `revision` is a raw wire number with no reserved "none" value, so the
   * lens choice must not read a sentinel out of it. A transcript-less
   * session whose window happens to report revision -1 still has a window,
   * and must reach the reading view rather than load forever.
   */
  it('picks the reading view even when the landed window reports revision -1', async () => {
    useTranscriptStore.setState({
      bySessionId: {
        'sess-1': { hasWindow: true, entries: [], startIndex: 0, totalEntries: 0, revision: -1, tailRevision: 1, needsTailFetch: false },
      },
      retainedSessionIds: ['sess-1'],
    });
    await renderPane('sess-1');
    expect(screen.getByTestId('reading-view')).toBeTruthy();
    expect(screen.queryByTestId('chat-pane-loading')).toBeNull();
  });

  it('shows the no-session empty state without a session', async () => {
    await renderPane(null);
    expect(screen.getByText('No active session for this task')).toBeTruthy();
  });

  /**
   * A paused task's live composer: the screen's line replaces the default, which
   * contradicts it. Mutation seen failing: dropping `emptyMessage` from the
   * no-session ConversationTab (the default line stayed).
   */
  it('shows the line it is given in place of the no-session empty state', async () => {
    await renderPane(null, 'Paused. Messages wait for the next agent.');
    expect(screen.getByText('Paused. Messages wait for the next agent.')).toBeTruthy();
    expect(screen.queryByText('No active session for this task')).toBeNull();
  });

  /** A bound pane has a conversation to show, so a line handed down for the empty state stays out of it. */
  it('ignores that line once it has a session to read', async () => {
    seedTranscript('sess-1', 1);
    await renderPane('sess-1', 'Paused. Messages wait for the next agent.');
    expect(screen.queryByText('Paused. Messages wait for the next agent.')).toBeNull();
    expect(screen.getByText('Structured entry')).toBeTruthy();
  });

  /**
   * The reading view re-anchors the way the transcript feed does, so it can
   * fail the way the transcript feed did (Sentry MOBILE-F).
   *
   * Mutation that reddens this: render ReadingViewFeed without its boundary.
   */
  it('keeps a reading view crash inside the pane and reports it under its own name', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const readingViewError = new Error('Maximum update depth exceeded.');
    mockReadingViewFailure.error = readingViewError;
    mockReportCaughtError.mockClear();
    seedTranscript('sess-1', 0);
    try {
      await renderPane('sess-1');

      expect(screen.getByTestId('feed-error')).toBeTruthy();
      expect(mockReportCaughtError).toHaveBeenCalledTimes(1);
      expect(mockReportCaughtError).toHaveBeenCalledWith(readingViewError, 'reading-view-feed');
    } finally {
      mockReadingViewFailure.error = null;
      consoleError.mockRestore();
    }
  });

  /**
   * A failed boundary stays failed until it remounts, so another session must
   * not inherit the first one's failure.
   *
   * Mutation that reddens this: remove `key={sessionId}` from the reading
   * view's FeedErrorBoundary in ChatPane.tsx.
   */
  it('gives another session a fresh reading view after one crashed', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockReadingViewFailure.error = new Error('Maximum update depth exceeded.');
    // Both sessions have a landed, empty window, so both pick the reading view.
    const emptyWindow = {
      hasWindow: true,
      entries: [],
      startIndex: 0,
      totalEntries: 0,
      revision: 1,
      tailRevision: 1,
      needsTailFetch: false,
    };
    useTranscriptStore.setState({
      bySessionId: { 'sess-1': emptyWindow, 'sess-2': emptyWindow },
      retainedSessionIds: ['sess-1', 'sess-2'],
    });
    try {
      const { rerenderPane } = await renderPane('sess-1');
      expect(screen.getByTestId('feed-error')).toBeTruthy();

      mockReadingViewFailure.error = null;
      await rerenderPane('sess-2');

      expect(screen.queryByTestId('feed-error')).toBeNull();
      expect(screen.getByTestId('reading-view')).toBeTruthy();
    } finally {
      mockReadingViewFailure.error = null;
      consoleError.mockRestore();
    }
  });
});

/**
 * The newest window is fetched again whenever the store has none it can use,
 * and the fetch belongs to the PANE. It lived in the conversation feed once,
 * which is unmounted for as long as the pane says "Loading conversation...", so
 * a `reset` or a first fetch that failed left Chat there for good.
 *
 * Seen failing with the effect in ConversationTab: the reset, the failed first
 * fetch and the dropped window each made no fetch at all.
 */
describe('ChatPane - fetching the newest window', () => {
  const SESSION_ID = 'sess-1';
  const tailFetch = loadTranscriptTail as jest.MockedFunction<typeof loadTranscriptTail>;

  function userEntry(uuid: string, text: string): TranscriptEntryWire {
    return { kind: 'user', uuid, ts: 1, text };
  }

  function landWindow(revision: number, entries: TranscriptEntryWire[]): void {
    useTranscriptStore.getState().applyWindow(SESSION_ID, { revision, startIndex: 0, totalEntries: entries.length, entries });
  }

  /** The desktop answers every fetch with this window. */
  function desktopHolds(revision: number, entries: TranscriptEntryWire[]): void {
    tailFetch.mockImplementation(async () => landWindow(revision, entries));
  }

  async function flushFetches(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
    });
  }

  async function advance(milliseconds: number): Promise<void> {
    await act(async () => {
      jest.advanceTimersByTime(milliseconds);
    });
    await flushFetches();
  }

  beforeEach(async () => {
    jest.useFakeTimers();
    tailFetch.mockReset();
    tailFetch.mockResolvedValue(undefined);
    useTranscriptStore.getState().reset();
    useReadingViewStore.getState().reset();
    useBoardStore.getState().reset();
    await act(() => {
      useChannelStore.setState({ established: true });
    });
    // The screen holds the session from the moment it opens.
    useTranscriptStore.getState().retainSession(SESSION_ID);
  });

  afterEach(async () => {
    await act(() => {
      useChannelStore.getState().reset();
      useBoardStore.getState().reset();
      useTranscriptStore.getState().reset();
    });
    tailFetch.mockReset();
    tailFetch.mockResolvedValue(undefined);
    jest.useRealTimers();
  });

  it('shows the conversation again by itself after the desktop resets it', async () => {
    landWindow(1, [userEntry('u-1', 'Before the reset')]);
    await renderPane(SESSION_ID);
    expect(screen.getByText('Before the reset')).toBeTruthy();
    expect(tailFetch).not.toHaveBeenCalled();

    desktopHolds(3, [userEntry('u-2', 'After the reset')]);
    await act(() => {
      useTranscriptStore.getState().applyTranscript({
        kind: 'transcript',
        sessionId: SESSION_ID,
        taskId: 'task-1',
        payload: { mode: 'reset', revision: 2, totalEntries: 1 },
      });
    });
    await flushFetches();

    expect(screen.queryByTestId('chat-pane-loading')).toBeNull();
    expect(screen.getByText('After the reset')).toBeTruthy();
    expect(tailFetch).toHaveBeenCalledTimes(1);
  });

  it('gets past a first fetch that failed', async () => {
    tailFetch.mockRejectedValueOnce(new Error('capability timeout'));
    await renderPane(SESSION_ID);
    await flushFetches();
    expect(screen.getByTestId('chat-pane-loading')).toBeTruthy();

    desktopHolds(1, [userEntry('u-1', 'Second time lucky')]);
    await advance(2000);

    expect(screen.queryByTestId('chat-pane-loading')).toBeNull();
    expect(screen.getByText('Second time lucky')).toBeTruthy();
  });

  it('refills a window that memory pressure emptied', async () => {
    landWindow(1, [userEntry('u-1', 'Here first')]);
    await renderPane(SESSION_ID);

    desktopHolds(1, [userEntry('u-1', 'Here again')]);
    await act(() => {
      useTranscriptStore.getState().retainSession('sess-2');
      useTranscriptStore.getState().shedBackgroundTranscripts();
    });
    await flushFetches();

    expect(screen.getByText('Here again')).toBeTruthy();
  });

  /** A brand new session: the desktop answers with an empty window, then the first message is a delta. */
  it('goes from the reading view to the conversation on the first message', async () => {
    desktopHolds(0, []);
    await renderPane(SESSION_ID);
    await flushFetches();
    expect(screen.getByTestId('reading-view')).toBeTruthy();

    await act(() => {
      useTranscriptStore.getState().applyTranscript({
        kind: 'transcript',
        sessionId: SESSION_ID,
        taskId: 'task-1',
        payload: { mode: 'delta', revision: 1, totalEntries: 1, upserts: [{ index: 0, entry: userEntry('u-1', 'The first message') }] },
      });
    });

    expect(screen.queryByTestId('reading-view')).toBeNull();
    expect(screen.getByText('The first message')).toBeTruthy();
  });

  it('waits for the channel, then fetches', async () => {
    await act(() => {
      useChannelStore.setState({ established: false });
    });
    desktopHolds(1, [userEntry('u-1', 'Connected')]);
    await renderPane(SESSION_ID);
    await advance(60000);
    expect(tailFetch).not.toHaveBeenCalled();

    await act(() => {
      useChannelStore.setState({ established: true });
    });
    await flushFetches();
    expect(screen.getByText('Connected')).toBeTruthy();
  });

  /** connectionManager flags what is held at every new session, before it says the session is up. */
  it('catches up on what it missed while the connection was down', async () => {
    landWindow(1, [userEntry('u-1', 'Before the drop')]);
    await renderPane(SESSION_ID);
    await act(() => {
      useChannelStore.setState({ established: false });
    });
    await flushFetches();
    expect(tailFetch).not.toHaveBeenCalled();

    let landMissed: () => void = () => {};
    tailFetch.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          landMissed = () => {
            landWindow(2, [userEntry('u-1', 'Before the drop'), userEntry('u-2', 'While it was down')]);
            resolve();
          };
        }),
    );
    await act(() => {
      useTranscriptStore.getState().markWindowsBehind();
      useChannelStore.setState({ established: true });
    });
    await flushFetches();
    expect(tailFetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('chat-pane-loading')).toBeNull();
    expect(screen.getByText('Before the drop')).toBeTruthy();

    await act(async () => landMissed());
    expect(screen.getByText('While it was down')).toBeTruthy();
    await advance(30000);
    expect(tailFetch).toHaveBeenCalledTimes(1);
  });

  /**
   * A new terminal, an agent with no transcript or an older desktop: the held
   * window is empty, and it is flagged at every return to the app like any other.
   *
   * Mutation that reddens this: make `selectChatLens` answer 'loading' while
   * `needsTailFetch` is set.
   */
  it('keeps the reading view up across a reconnect, and still catches a first message', async () => {
    landWindow(0, []);
    await renderPane(SESSION_ID);
    expect(screen.getByTestId('reading-view')).toBeTruthy();

    let land: () => void = () => {};
    tailFetch.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          land = () => {
            landWindow(1, [userEntry('u-1', 'Sent while it was away')]);
            resolve();
          };
        }),
    );
    await act(() => {
      useChannelStore.setState({ established: false });
    });
    await act(() => {
      useTranscriptStore.getState().markWindowsBehind();
      useChannelStore.setState({ established: true });
    });
    await flushFetches();
    expect(tailFetch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('reading-view')).toBeTruthy();
    expect(screen.queryByTestId('chat-pane-loading')).toBeNull();

    await act(async () => land());
    expect(screen.queryByTestId('reading-view')).toBeNull();
    expect(screen.getByText('Sent while it was away')).toBeTruthy();
  });

  /** Mutation that reddens this: drop the `streamGranted` gate (one fetch and three retries, all refused). */
  it('asks for nothing on a phone without read-stream', async () => {
    useBoardStore.setState({ grantedCapabilities: ['read-board'] });
    await renderPane(SESSION_ID);
    await advance(60000);
    expect(tailFetch).not.toHaveBeenCalled();
  });

  /** Mutation that reddens this: drop the retry from the hook. */
  it('retries on a bounded budget, then stops once a window lands', async () => {
    tailFetch.mockRejectedValue(new Error('capability timeout'));
    await renderPane(SESSION_ID);
    await flushFetches();
    expect(tailFetch).toHaveBeenCalledTimes(1);

    await advance(2000);
    expect(tailFetch).toHaveBeenCalledTimes(2);
    desktopHolds(1, [userEntry('u-1', 'Landed')]);
    await advance(5000);
    expect(tailFetch).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Landed')).toBeTruthy();

    await advance(30000);
    expect(tailFetch).toHaveBeenCalledTimes(3);
  });

  /** Mutation that reddens this: retry only when the fetch rejects. */
  it('retries an answer that left the store without a window', async () => {
    await renderPane(SESSION_ID);
    await flushFetches();
    expect(tailFetch).toHaveBeenCalledTimes(1);

    await advance(2000);
    expect(tailFetch).toHaveBeenCalledTimes(2);
  });

  it('gives up after three retries against a desktop that keeps failing', async () => {
    tailFetch.mockRejectedValue(new Error('refused'));
    await renderPane(SESSION_ID);
    await flushFetches();
    await advance(2000);
    await advance(5000);
    await advance(10000);
    expect(tailFetch).toHaveBeenCalledTimes(4);

    await advance(60000);
    expect(tailFetch).toHaveBeenCalledTimes(4);
  });

  /**
   * The cleanup has run by the time this fetch fails, so there is no timer for
   * it to clear: only the check after the await keeps one from being set.
   *
   * Mutation that reddens these: delete `cancelled ||` in useTranscriptTail.
   */
  it.each(['the channel drops', 'the pane is handed another session', 'the pane unmounts'] as const)(
    'schedules no retry for a fetch that fails after %s',
    async (change) => {
      let failFetch: (reason: Error) => void = () => {};
      tailFetch.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failFetch = reject;
          }),
      );
      const { rerenderPane } = await renderPane(SESSION_ID);
      const fetchesForFirstSession = (): number => tailFetch.mock.calls.filter(([sessionId]) => sessionId === SESSION_ID).length;
      expect(fetchesForFirstSession()).toBe(1);

      if (change === 'the channel drops') {
        await act(() => {
          useChannelStore.setState({ established: false });
        });
      } else if (change === 'the pane is handed another session') {
        await rerenderPane('sess-2');
      } else {
        await act(() => {
          screen.unmount();
        });
      }
      await act(async () => {
        failFetch(new Error('capability timeout'));
      });
      await flushFetches();
      await advance(60000);

      expect(fetchesForFirstSession()).toBe(1);
    },
  );

  /**
   * Mutation that reddens this: drop `streamGranted` from the effect's
   * dependency list.
   */
  it('sends the fetch when read-stream is granted again while the pane is open', async () => {
    useBoardStore.setState({ grantedCapabilities: ['read-board'] });
    desktopHolds(1, [userEntry('u-1', 'Allowed again')]);
    await renderPane(SESSION_ID);
    await flushFetches();
    expect(tailFetch).not.toHaveBeenCalled();

    await act(() => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream'] });
    });
    await flushFetches();

    expect(tailFetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Allowed again')).toBeTruthy();
  });

  it('drops a pending retry once the window lands some other way', async () => {
    tailFetch.mockRejectedValue(new Error('capability timeout'));
    await renderPane(SESSION_ID);
    await flushFetches();
    expect(tailFetch).toHaveBeenCalledTimes(1);

    await act(() => landWindow(1, [userEntry('u-1', 'Landed')]));
    await advance(20000);
    expect(tailFetch).toHaveBeenCalledTimes(1);
  });
});
