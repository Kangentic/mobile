import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { UNKNOWN_SESSION_ERROR_CODE, NOT_GRANTED_ERROR_CODE, type BoardTaskWire, type CapabilityVerb } from '@kangentic/protocol';
import { CapabilityError } from '@/channel';
import { ThemeProvider } from '@/components';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { sendUserMessage } from '@/connection/actions';
import { boardSnapshotFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import { FileDiffScreen } from '@/screens/FileDiffScreen';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useDiffStore } from '@/state/diffStore';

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

    it('keeps the comment and says why when it did not go, and reports it', async () => {
      const failure = new Error('No room in the queue');
      jest.mocked(sendUserMessage).mockRejectedValue(failure);
      await renderDiff();
      await tapRow(2);
      await writeAndSend('Why two?');

      expect(screen.getByTestId('diff-comment-note')).toHaveTextContent('No room in the queue');
      expect(screen.getByTestId('diff-comment-input').props.value).toBe('Why two?');
      expect(mockReportHandledError).toHaveBeenCalledWith('diff-comment-send', failure);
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
