import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { UNKNOWN_SESSION_ERROR_CODE, NOT_GRANTED_ERROR_CODE, type BoardTaskWire, type CapabilityVerb } from '@kangentic/protocol';
import { CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError } from '@/channel';
import { ThemeProvider } from '@/components';
import { SEND_CHAT_WAIT_MS, SEND_FAILED_NOTE, SEND_UNANSWERED_NOTE } from '@/components/composer/useUnansweredSend';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { sendUserMessage } from '@/connection/actions';
import { assistantEntryFixture, boardSnapshotFixture, boardTaskFixture, userEntryFixture } from '@/devsupport/desktopFixtures';
import { FileDiffScreen } from '@/screens/FileDiffScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useDiffStore } from '@/state/diffStore';
import { selectQuestionRound, useQuestionRoundStore } from '@/state/questionRoundStore';
import { useTranscriptStore } from '@/state/transcriptStore';

/** Every options object handed to Stack.Screen this render, newest last. */
const mockStackScreenOptions: Record<string, unknown>[] = [];

/** A task's file route, which is what every case uses unless it swaps the params. */
const TASK_ROUTE_PARAMS: Record<string, string | undefined> = {
  taskId: 'task-1',
  projectId: 'project-1',
  path: 'src/alpha.ts',
  scope: 'working',
};
/** The route params the screen reads this render; `beforeEach` puts the task route back. */
let mockSearchParams: Record<string, string | undefined> = TASK_ROUTE_PARAMS;

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockSearchParams,
  // The screen sets its native header title (the file name) via Stack.Screen.
  // Recorded rather than discarded: a `() => null` mock throws the options away,
  // so the header was the one part of this screen no test could see.
  Stack: {
    Screen: (props: { options?: Record<string, unknown> }) => {
      if (props.options) mockStackScreenOptions.push(props.options);
      return null;
    },
  },
}));

// The navigator's own header, which the keyboard offset is measured from.
jest.mock('expo-router/react-navigation', () => ({ useHeaderHeight: () => 92 }));

jest.mock('@/connection/actions', () => ({
  fetchDiffFileContent: jest.fn().mockResolvedValue(undefined),
  sendUserMessage: jest.fn().mockResolvedValue(undefined),
}));

const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

const mockTrackAnalyticsEvent = jest.fn();
jest.mock('@/analytics/analytics', () => ({
  trackAnalyticsEvent: (name: string, data: unknown) => mockTrackAnalyticsEvent(name, data),
}));

function seedFileContent(): void {
  useDiffStore.setState({
    byKey: {
      'task-1': {
        scope: 'working',
        fileList: null,
        fileListStatus: 'idle',
        contentByPath: {
          'src/alpha.ts': {
            original: 'const value = 1;\nshared line\n',
            modified: 'const value = 2;\nshared line\n',
            language: 'typescript',
          },
        },
        stale: false,
      },
    },
  });
}

/**
 * The project folder's cached diff for the same path the task route opens,
 * under the key a Command Terminal's Changes stores it at. The text differs
 * from the task's so a render shows which key the screen read.
 */
const PROJECT_FOLDER_DIFF_KEY = 'project:project-1';

function projectFolderDiffState() {
  return {
    scope: 'working' as const,
    fileList: null,
    fileListStatus: 'idle' as const,
    contentByPath: {
      'src/alpha.ts': {
        original: 'const folder = 1;\nshared line\n',
        modified: 'const folder = 2;\nshared line\n',
        language: 'typescript',
      },
    },
    stale: false,
  };
}

describe('FileDiffScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStackScreenOptions.length = 0;
    mockSearchParams = TASK_ROUTE_PARAMS;
    seedFileContent();
  });

  afterEach(async () => {
    // Unmount before resetting the store so the reset does not re-render a
    // still-mounted subscriber outside act().
    await cleanup();
    useDiffStore.getState().reset();
  });

  it('titles the header with the file name and pins no back label', async () => {
    await render(
      <ThemeProvider>
        <FileDiffScreen />
      </ThemeProvider>,
    );

    const options = mockStackScreenOptions.at(-1);
    expect(options?.title).toBe('alpha.ts');
    // Back buttons are chevron-only app-wide (headerBackButtonDisplayMode
    // 'minimal' in app/_layout.tsx). An explicit headerBackTitle is the one
    // combination with a history of defeating that mode upstream, so no
    // screen may reintroduce one - see FileDiffScreen's comment.
    expect(options?.headerBackTitle).toBeUndefined();
  });

  it('renders add and remove lines from the stored file content', async () => {
    await render(
      <ThemeProvider>
        <FileDiffScreen />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('file-diff-lines')).toBeTruthy();
    expect(screen.getByText('const value = 1;')).toBeTruthy();
    expect(screen.getByText('const value = 2;')).toBeTruthy();
    expect(screen.getByText('shared line')).toBeTruthy();
    expect(screen.getByText('@@ -1,2 +1,2 @@')).toBeTruthy();
  });

  it('fetches the file content once on mount with the route params', async () => {
    const { fetchDiffFileContent } = jest.requireMock<{ fetchDiffFileContent: jest.Mock }>('@/connection/actions');

    await render(
      <ThemeProvider>
        <FileDiffScreen />
      </ThemeProvider>,
    );

    expect(fetchDiffFileContent).toHaveBeenCalledTimes(1);
    expect(fetchDiffFileContent).toHaveBeenCalledWith({
      taskId: 'task-1',
      projectId: 'project-1',
      filePath: 'src/alpha.ts',
      scope: 'working',
    });
  });

  it('shows the mono-line skeleton while no content is stored yet', async () => {
    useDiffStore.getState().reset();

    await render(
      <ThemeProvider>
        <FileDiffScreen />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('file-diff-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('file-diff-lines')).toBeNull();
  });

  /** Task #180 item 20: tap lines, write about them, and the agent gets both. */
  describe('a comment on picked lines', () => {
    function seedTask(overrides: Partial<BoardTaskWire> = {}, grantedCapabilities?: CapabilityVerb[]): void {
      useBoardStore.getState().applyBoardSnapshot(
        boardSnapshotFixture({
          projectId: 'project-1',
          tasks: [boardTaskFixture({ id: 'task-1', session_id: 'sess-1', branch_name: 'fix/alpha', ...overrides })],
          ...(grantedCapabilities !== undefined ? { grantedCapabilities } : {}),
        }),
      );
    }

    async function renderDiff(): Promise<void> {
      await render(
        <ThemeProvider>
          <FileDiffScreen />
        </ThemeProvider>,
      );
    }

    // Row 0 is the hunk header, 1 the removed line, 2 the added one, 3 the shared one.
    async function tapRow(index: number): Promise<void> {
      await fireEvent.press(screen.getByTestId(`file-diff-line-${index}`));
    }

    async function writeAndSend(comment: string): Promise<void> {
      await fireEvent.changeText(screen.getByTestId('diff-comment-input'), comment);
      await fireEvent.press(screen.getByTestId('diff-comment-send'));
    }

    beforeEach(() => {
      jest.mocked(sendUserMessage).mockResolvedValue(undefined);
      useChannelStore.setState({ established: true });
      seedTask();
    });

    afterEach(async () => {
      await cleanup();
      useBoardStore.getState().reset();
    });

    it('shows the bar only while lines are picked', async () => {
      await renderDiff();
      expect(screen.queryByTestId('diff-comment-bar')).toBeNull();

      await tapRow(2);
      expect(screen.getByTestId('diff-comment-lines')).toHaveTextContent('Line 1');

      await fireEvent.press(screen.getByTestId('diff-comment-close'));
      expect(screen.queryByTestId('diff-comment-bar')).toBeNull();
    });

    it('tints every picked line', async () => {
      await renderDiff();
      await tapRow(1);
      await tapRow(3);

      const { colors } = darkTerminalTheme;
      for (const [index, fill] of [
        [1, colors.diffRemovePickedBackground],
        [2, colors.diffAddPickedBackground],
        [3, colors.diffPickedBackground],
      ] as const) {
        const row = screen.getByTestId(`file-diff-line-${index}`);
        expect(row).toHaveStyle({ backgroundColor: fill });
        expect(row).toBeSelected();
      }
    });

    it('moves the last line with the arrows, and stops where there is none', async () => {
      await renderDiff();
      await tapRow(2);
      expect(screen.getByTestId('diff-comment-up')).toBeDisabled();

      await fireEvent.press(screen.getByTestId('diff-comment-down'));
      expect(screen.getByTestId('diff-comment-lines')).toHaveTextContent('Lines 1-2');
      expect(screen.getByTestId('diff-comment-down')).toBeDisabled();

      await fireEvent.press(screen.getByTestId('diff-comment-up'));
      expect(screen.getByTestId('diff-comment-lines')).toHaveTextContent('Line 1');
    });

    it('sends the agent the comment with the lines, and puts the bar away', async () => {
      await renderDiff();
      await tapRow(2);
      await writeAndSend('Why two?');

      expect(sendUserMessage).toHaveBeenCalledTimes(1);
      const [sessionId, message] = jest.mocked(sendUserMessage).mock.calls[0];
      expect(sessionId).toBe('sess-1');
      expect(message).toBe(
        [
          'Why two?',
          '',
          '<changes_context>',
          '  <branch>fix/alpha</branch>',
          '  <view>unstaged changes</view>',
          '  <picked_lines file="src/alpha.ts" lines="1">',
          '-const value = 1;',
          '+const value = 2;',
          '  </picked_lines>',
          '</changes_context>',
        ].join('\n'),
      );
      expect(screen.queryByTestId('diff-comment-bar')).toBeNull();
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 0 });
      expect(mockReportHandledError).not.toHaveBeenCalled();

      // The next pick starts on an empty comment.
      await tapRow(3);
      expect(screen.getByTestId('diff-comment-input').props.value).toBe('');
    });

    /**
     * The comment is pasted into the agent's terminal with an Enter, like a chat
     * message, so a question waiting there took it (task #194). Mutation seen
     * failing: dropping DiffCommentBar's noteTypedInTerminal call.
     */
    it('hands a question the session is waiting on over to the Terminal', async () => {
      useActivityStore.getState().reset();
      useQuestionRoundStore.getState().reset();
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'permission', promptId: 'sess-1:tool-1', pending: true },
      });
      await renderDiff();
      await tapRow(2);
      await writeAndSend('Why two?');

      expect(selectQuestionRound(useQuestionRoundStore.getState(), 'sess-1:tool-1').handedToTerminal).toBe(true);
    });

    it('sends to the session a paused task\'s messages are held for', async () => {
      seedTask({ session_id: null, resumable: true, paused_session_id: 'paused-1' });
      await renderDiff();
      await tapRow(2);
      await writeAndSend('Why two?');

      expect(jest.mocked(sendUserMessage).mock.calls[0][0]).toBe('paused-1');
    });

    it('keeps what was written when the lines are let go', async () => {
      await renderDiff();
      await tapRow(2);
      await fireEvent.changeText(screen.getByTestId('diff-comment-input'), 'Why');
      await fireEvent.press(screen.getByTestId('diff-comment-close'));
      await tapRow(3);

      expect(screen.getByTestId('diff-comment-input').props.value).toBe('Why');
    });

    it('waits for something to send, and for the connection', async () => {
      await renderDiff();
      await tapRow(2);
      expect(screen.getByTestId('diff-comment-send')).toBeDisabled();

      await fireEvent.changeText(screen.getByTestId('diff-comment-input'), 'Why two?');
      expect(screen.getByTestId('diff-comment-send')).not.toBeDisabled();
      await act(async () => {
        useChannelStore.setState({ established: false });
      });
      expect(screen.getByTestId('diff-comment-send')).toBeDisabled();
    });

    /** Both seen failing before the fix: a comment that went cleared whatever the bar then held, and put it away. */
    describe('what is done while a comment is on its way', () => {
      async function sendAndLeaveItPending(): Promise<() => void> {
        let finish: () => void = () => undefined;
        jest.mocked(sendUserMessage).mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
        await renderDiff();
        await tapRow(2);
        await writeAndSend('Why two?');
        return finish;
      }

      it('keeps the next comment, and its lines', async () => {
        const finish = await sendAndLeaveItPending();
        await fireEvent.changeText(screen.getByTestId('diff-comment-input'), 'And this one?');
        await act(async () => finish());

        expect(screen.getByTestId('diff-comment-input').props.value).toBe('And this one?');
        expect(screen.getByTestId('diff-comment-lines')).toHaveTextContent('Line 1');
      });

      it('keeps the lines picked for the next comment', async () => {
        const finish = await sendAndLeaveItPending();
        await tapRow(3);
        await act(async () => finish());

        expect(screen.getByTestId('diff-comment-lines')).toHaveTextContent('Lines 1-2');
        expect(screen.getByTestId('diff-comment-input').props.value).toBe('');
      });
    });

    /** Task #197. Mutation seen failing: the fixed line shown for every error. */
    it('keeps the comment and says why when it did not go, and reports it', async () => {
      const failure = new CapabilityError('send-user-message', 'No room in the queue');
      jest.mocked(sendUserMessage).mockRejectedValue(failure);
      await renderDiff();
      await tapRow(2);
      await writeAndSend('Why two?');

      expect(screen.getByTestId('diff-comment-note')).toHaveTextContent('No room in the queue');
      expect(screen.getByTestId('diff-comment-input').props.value).toBe('Why two?');
      expect(mockReportHandledError).toHaveBeenCalledWith('diff-comment-send', failure);
    });

    /** Task #197. Mutation seen failing: `error instanceof Error ? error.message : SEND_FAILED_NOTE`. */
    it("shows the fixed line, never a dropped channel's own text", async () => {
      jest.mocked(sendUserMessage).mockRejectedValue(new ChannelDisconnectedError('Relay socket closed (1006)'));
      await renderDiff();
      await tapRow(2);
      await writeAndSend('Why two?');

      expect(screen.getByTestId('diff-comment-note')).toHaveTextContent(SEND_FAILED_NOTE);
      expect(screen.queryByText(/Relay socket closed/)).toBeNull();
      expect(screen.getByTestId('diff-comment-input').props.value).toBe('Why two?');
    });

    it('says a session ended without reporting it', async () => {
      jest.mocked(sendUserMessage).mockRejectedValue(new CapabilityError('send-user-message', 'gone', UNKNOWN_SESSION_ERROR_CODE));
      await renderDiff();
      await tapRow(2);
      await writeAndSend('Why two?');

      expect(screen.getByTestId('diff-comment-note')).toHaveTextContent('Session ended');
      expect(mockReportHandledError).not.toHaveBeenCalled();
    });

    it('says nothing when the phone was narrowed meanwhile', async () => {
      jest.mocked(sendUserMessage).mockRejectedValue(new CapabilityError('send-user-message', 'no', NOT_GRANTED_ERROR_CODE));
      await renderDiff();
      await tapRow(2);
      await writeAndSend('Why two?');

      expect(screen.queryByTestId('diff-comment-note')).toBeNull();
      expect(mockReportHandledError).not.toHaveBeenCalled();
    });

    /**
     * Task #188, the composer's signed-off shape on the diff's comment: the
     * desktop answers once its paste is submitted, so a comment with no answer
     * most likely arrived, and a second Send would type it again. It waits for
     * the chat, which shows the whole message (the picked lines included).
     */
    describe('a comment the desktop does not answer', () => {
      const EARLIER_ENTRIES = [
        userEntryFixture({ uuid: 'entry-user-0', text: 'fix the login bug' }),
        assistantEntryFixture({ uuid: 'entry-assistant-0' }),
      ];
      const timeout = new CapabilityTimeoutError('send-user-message');

      function sendIsDisabled(): boolean {
        return screen.getByTestId('diff-comment-send').props.accessibilityState.disabled === true;
      }

      /** Picks a line, writes, and sends into a timeout, with the chat seeded as Send sees it. */
      async function sendUnanswered(): Promise<string> {
        useTranscriptStore.getState().retainSession('sess-1');
        useTranscriptStore
          .getState()
          .applyWindow('sess-1', { revision: 1, totalEntries: EARLIER_ENTRIES.length, startIndex: 0, entries: EARLIER_ENTRIES });
        await renderDiff();
        await tapRow(2);
        await writeAndSend('Why two?');
        return jest.mocked(sendUserMessage).mock.calls[0][1];
      }

      /** The chat's next window, with one more user entry: what the agent was typed. */
      async function showInChat(text: string): Promise<void> {
        await act(() => {
          useTranscriptStore.getState().applyWindow('sess-1', {
            revision: 2,
            totalEntries: EARLIER_ENTRIES.length + 1,
            startIndex: 0,
            entries: [...EARLIER_ENTRIES, userEntryFixture({ uuid: 'entry-user-2', text })],
          });
        });
      }

      beforeEach(() => {
        useTranscriptStore.getState().reset();
        jest.mocked(sendUserMessage).mockRejectedValue(timeout);
      });

      afterEach(async () => {
        jest.useRealTimers();
        await cleanup();
        useTranscriptStore.getState().reset();
      });

      /** Mutation seen failing: the timeout branch removed from the bar's catch. */
      it('keeps the comment, holds Send and says it waits for the chat', async () => {
        await sendUnanswered();

        expect(screen.getByTestId('diff-comment-note')).toHaveTextContent(SEND_UNANSWERED_NOTE);
        expect(screen.getByTestId('diff-comment-input').props.value).toBe('Why two?');
        expect(sendIsDisabled()).toBe(true);
        expect(mockReportHandledError).toHaveBeenCalledTimes(1);
        expect(mockReportHandledError).toHaveBeenCalledWith('diff-comment-send', timeout);

        await fireEvent.press(screen.getByTestId('diff-comment-send'));
        expect(sendUserMessage).toHaveBeenCalledTimes(1);
      });

      /** Mutation seen failing: the comment alone matched in place of the whole message. */
      it('puts the bar away once the chat shows the comment with its lines, and counts it', async () => {
        const sentMessage = await sendUnanswered();
        expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();

        await showInChat(sentMessage);

        expect(screen.queryByTestId('diff-comment-bar')).toBeNull();
        expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
        expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 0 });
        await tapRow(3);
        expect(screen.getByTestId('diff-comment-input').props.value).toBe('');
        expect(screen.queryByTestId('diff-comment-note')).toBeNull();
      });

      it('leaves the bar and the comment for one written on during the wait', async () => {
        const sentMessage = await sendUnanswered();
        await fireEvent.changeText(screen.getByTestId('diff-comment-input'), 'Why two? And three?');

        await showInChat(sentMessage);

        expect(screen.getByTestId('diff-comment-input').props.value).toBe('Why two? And three?');
        expect(screen.getByTestId('diff-comment-lines')).toHaveTextContent('Line 1');
        expect(screen.queryByTestId('diff-comment-note')).toBeNull();
        expect(sendIsDisabled()).toBe(false);
      });

      /**
       * Closing lets the lines go and keeps the comment, so the wait has to
       * survive it, or the next pick offers the second Send.
       *
       * Mutation seen failing: the close button ending the wait as it clears
       * the bar's own note.
       */
      it('keeps waiting when the lines are let go and picked again', async () => {
        await sendUnanswered();
        await fireEvent.press(screen.getByTestId('diff-comment-close'));
        await tapRow(2);

        expect(screen.getByTestId('diff-comment-note')).toHaveTextContent(SEND_UNANSWERED_NOTE);
        expect(screen.getByTestId('diff-comment-input').props.value).toBe('Why two?');
        expect(sendIsDisabled()).toBe(true);
      });

      // Mutation seen failing: DiffCommentBar calls useUnansweredSend(title === null ? null : sessionId, landComment), so the wait is lost while the bar is away.
      it('settles a comment the chat shows while the bar is away', async () => {
        const sentMessage = await sendUnanswered();
        await fireEvent.press(screen.getByTestId('diff-comment-close'));
        expect(screen.queryByTestId('diff-comment-bar')).toBeNull();

        await showInChat(sentMessage);

        expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
        expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 0 });
        await tapRow(2);
        expect(screen.getByTestId('diff-comment-input').props.value).toBe('');
        expect(screen.queryByTestId('diff-comment-note')).toBeNull();
      });

      // Mutation seen failing: `unansweredWait.clear();` removed from DiffCommentBar's send.
      it('counts a comment once when a later one lands and the earlier unanswered one then shows in the chat', async () => {
        jest.useFakeTimers();
        const firstMessage = await sendUnanswered();
        await act(() => {
          jest.advanceTimersByTime(SEND_CHAT_WAIT_MS);
        });
        jest.mocked(sendUserMessage).mockResolvedValueOnce(undefined);

        await act(async () => {
          await fireEvent.press(screen.getByTestId('diff-comment-send'));
        });
        expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('diff-comment-bar')).toBeNull();

        await showInChat(firstMessage);

        expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
      });

      // Mutation seen failing: `const baselineIndex = unansweredWait.baselineFor(sessionId);` moved into the timeout branch, just before hold.
      it('settles at once when the chat showed the comment before the timeout landed', async () => {
        useTranscriptStore.getState().retainSession('sess-1');
        useTranscriptStore
          .getState()
          .applyWindow('sess-1', { revision: 1, totalEntries: EARLIER_ENTRIES.length, startIndex: 0, entries: EARLIER_ENTRIES });
        let rejectSend: (error: Error) => void = () => undefined;
        jest.mocked(sendUserMessage).mockReturnValueOnce(
          new Promise<void>((_resolve, reject) => {
            rejectSend = reject;
          }),
        );
        await renderDiff();
        await tapRow(2);
        await writeAndSend('Why two?');
        const sentMessage = jest.mocked(sendUserMessage).mock.calls[0][1];
        await showInChat(sentMessage);

        await act(async () => {
          rejectSend(timeout);
        });

        expect(screen.queryByTestId('diff-comment-bar')).toBeNull();
        expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
      });

      it('says the comment failed and lets Send work again once the wait is over', async () => {
        jest.useFakeTimers();
        await sendUnanswered();

        await act(() => {
          jest.advanceTimersByTime(SEND_CHAT_WAIT_MS);
        });
        expect(screen.getByTestId('diff-comment-note')).toHaveTextContent(SEND_FAILED_NOTE);
        expect(screen.getByTestId('diff-comment-input').props.value).toBe('Why two?');
        expect(sendIsDisabled()).toBe(false);

        await act(async () => {
          await fireEvent.press(screen.getByTestId('diff-comment-send'));
        });
        expect(sendUserMessage).toHaveBeenCalledTimes(2);
      });
    });

    it('dims Send on a phone not granted messages', async () => {
      seedTask({}, ['read-board', 'read-diff']);
      await renderDiff();
      await tapRow(2);
      await fireEvent.changeText(screen.getByTestId('diff-comment-input'), 'Why two?');

      expect(screen.getByTestId('diff-comment-send')).toHaveStyle({ opacity: darkTerminalTheme.dimmedOpacity });
      await fireEvent.press(screen.getByTestId('diff-comment-send'));
      expect(sendUserMessage).not.toHaveBeenCalled();
    });

    it('picks nothing on a task with no agent to tell', async () => {
      seedTask({ session_id: null });
      await renderDiff();
      await tapRow(2);

      expect(screen.queryByTestId('diff-comment-bar')).toBeNull();
    });

    it('picks no hunk header', async () => {
      await renderDiff();
      await tapRow(0);

      expect(screen.queryByTestId('diff-comment-bar')).toBeNull();
    });

    it('picks nothing in the project folder\'s diff, which belongs to no agent', async () => {
      mockSearchParams = { target: 'project', projectId: 'project-1', path: 'src/alpha.ts', scope: 'working' };
      useDiffStore.setState({ byKey: { [PROJECT_FOLDER_DIFF_KEY]: projectFolderDiffState() } });
      await renderDiff();
      await tapRow(2);

      expect(screen.queryByTestId('diff-comment-bar')).toBeNull();
    });
  });

  describe('for a project folder (a Command Terminal\'s Changes)', () => {
    beforeEach(() => {
      mockSearchParams = { target: 'project', projectId: 'project-1', path: 'src/alpha.ts', scope: 'working' };
      useDiffStore.setState({
        byKey: { ...useDiffStore.getState().byKey, [PROJECT_FOLDER_DIFF_KEY]: projectFolderDiffState() },
      });
    });

    it('fetches with a null taskId and renders the diff stored under the project folder key, not the task\'s', async () => {
      const { fetchDiffFileContent } = jest.requireMock<{ fetchDiffFileContent: jest.Mock }>('@/connection/actions');

      await render(
        <ThemeProvider>
          <FileDiffScreen />
        </ThemeProvider>,
      );

      expect(fetchDiffFileContent).toHaveBeenCalledTimes(1);
      expect(fetchDiffFileContent).toHaveBeenCalledWith({
        taskId: null,
        projectId: 'project-1',
        filePath: 'src/alpha.ts',
        scope: 'working',
      });
      expect(screen.getByTestId('file-diff-lines')).toBeTruthy();
      expect(screen.getByText('const folder = 1;')).toBeTruthy();
      expect(screen.getByText('const folder = 2;')).toBeTruthy();
      // The task-1 seed holds the same path with other text: reading that key
      // would show it here.
      expect(screen.queryByText('const value = 2;')).toBeNull();
    });
  });

  /**
   * The guard: a task route that lost its id must FAIL, not read the missing
   * taskId as "the project folder". The project folder's cache is seeded with
   * content for the SAME path, because that cache is exactly what an
   * unguarded read would find and show under a task's name; without the seed
   * this case passes against the bug.
   */
  describe('for a route naming neither a task nor the project target', () => {
    it.each([
      ['no taskId', { projectId: 'project-1', path: 'src/alpha.ts', scope: 'working' }],
      ['an empty taskId', { taskId: '', projectId: 'project-1', path: 'src/alpha.ts', scope: 'working' }],
    ])('fetches nothing and shows the failure note instead of the cached project folder diff (%s)', async (_label, routeParams) => {
      const { fetchDiffFileContent } = jest.requireMock<{ fetchDiffFileContent: jest.Mock }>('@/connection/actions');
      mockSearchParams = routeParams;
      useDiffStore.setState({ byKey: { [PROJECT_FOLDER_DIFF_KEY]: projectFolderDiffState() } });

      await render(
        <ThemeProvider>
          <FileDiffScreen />
        </ThemeProvider>,
      );

      expect(fetchDiffFileContent).not.toHaveBeenCalled();
      expect(screen.getByText('Could not load this diff')).toBeTruthy();
      expect(screen.queryByTestId('file-diff-lines')).toBeNull();
      expect(screen.queryByText('const folder = 2;')).toBeNull();
      expect(screen.queryByTestId('file-diff-skeleton')).toBeNull();
    });
  });
});
