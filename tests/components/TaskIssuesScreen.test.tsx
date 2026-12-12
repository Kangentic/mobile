import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { BoardTaskIssueLinkWire } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { TaskIssuesScreen } from '@/screens/TaskIssuesScreen';
import { useBoardStore, type ArchivedTasks } from '@/state/boardStore';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockBack = jest.fn();
let mockCanGoBack = true;
let mockParams: { taskId?: string } = { taskId: 'task-1' };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack, canGoBack: () => mockCanGoBack, replace: jest.fn(), push: jest.fn() }),
}));

const mockOpenURL = jest.fn().mockResolvedValue(true);
jest.mock('expo-linking', () => ({
  openURL: (url: string) => mockOpenURL(url),
}));

const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

const GITHUB_ISSUE: BoardTaskIssueLinkWire = {
  url: 'https://github.com/acme/app/issues/212',
  tracker: 'github',
  display_id: '#212',
  title: 'Sign-in drops the return path',
};
const LINEAR_ISSUE: BoardTaskIssueLinkWire = {
  url: 'https://linear.app/acme/issue/ENG-48/keep-the-return-path',
  tracker: 'linear',
  display_id: 'ENG-48',
  title: 'Keep the return path through SSO',
};
const UNTITLED_JIRA: BoardTaskIssueLinkWire = { url: 'https://acme.atlassian.net/browse/PAY-311', tracker: 'jira', display_id: 'PAY-311', title: null };
const INSECURE: BoardTaskIssueLinkWire = { url: 'http://example.com/issues/1', tracker: 'github', display_id: '#1', title: 'Insecure' };

function seedLiveTask(issueLinks: BoardTaskIssueLinkWire[] | null | undefined): void {
  const task = boardTaskFixture({ id: 'task-1', swimlane_id: 'lane-todo', issue_links: issueLinks });
  if (issueLinks === undefined) delete task.issue_links;
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [boardColumnFixture({ id: 'lane-todo', name: 'To Do', position: 0 })],
        tasksById: { 'task-1': task },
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
  });
}

function seedArchivedTask(issueLinks: BoardTaskIssueLinkWire[]): void {
  const archived: ArchivedTasks = {
    tasks: [boardTaskFixture({ id: 'task-1', issue_links: issueLinks })],
    totalCount: 1,
    summariesByTaskId: {},
    nextOffset: 1,
    loading: false,
  };
  useBoardStore.setState({ archivedByProjectId: { 'project-1': archived }, archivedProjectOrder: ['project-1'] });
}

async function renderSheet(): Promise<void> {
  await render(
    <ThemeProvider>
      <TaskIssuesScreen />
    </ThemeProvider>,
  );
}

async function pressRow(index: number): Promise<void> {
  await act(async () => {
    await fireEvent.press(screen.getByTestId(`task-issues-row-${index}`));
  });
}

describe('TaskIssuesScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCanGoBack = true;
    mockParams = { taskId: 'task-1' };
    useBoardStore.getState().reset();
  });

  /**
   * The desktop's issue row: the tracker's id in gray, then the title, on one
   * line. Mutation seen failing: the row map rendering `links.slice(1)` (the
   * first row went missing).
   */
  it('lists one row per issue, its id ahead of its title', async () => {
    seedLiveTask([GITHUB_ISSUE, LINEAR_ISSUE]);
    await renderSheet();

    expect(screen.getByTestId('task-issues-row-0')).toHaveTextContent('#212 Sign-in drops the return path');
    expect(screen.getByTestId('task-issues-row-1')).toHaveTextContent('ENG-48 Keep the return path through SSO');
    expect(screen.queryByTestId('task-issues-row-2')).toBeNull();
  });

  /** Mutation seen failing: the lead passed whatever the title, so an untitled row read "PAY-311 PAY-311". */
  it('shows an issue with no title by its id alone', async () => {
    seedLiveTask([UNTITLED_JIRA]);
    await renderSheet();

    expect(screen.getByTestId('task-issues-row-0')).toHaveTextContent('PAY-311', { exact: true });
  });

  /**
   * Decision A1: a row wears its tracker's logo, and the plain link icon for a
   * tracker the phone does not know. Mutation seen failing: the row handing the
   * logo no platform.
   */
  it('wears each tracker\'s logo, and the link icon for an unknown tracker', async () => {
    seedLiveTask([GITHUB_ISSUE, { ...LINEAR_ISSUE, tracker: 'constructor' }]);
    await renderSheet();

    expect(screen.getByTestId('task-issues-row-0-logo-mark')).toBeTruthy();
    expect(screen.getByTestId('task-issues-row-1-logo-link')).toBeTruthy();
    expect(screen.queryByTestId('task-issues-row-1-logo-mark')).toBeNull();
  });

  it('leaves an issue whose link is not https out of the list', async () => {
    seedLiveTask([GITHUB_ISSUE, INSECURE, LINEAR_ISSUE]);
    await renderSheet();

    expect(screen.getByTestId('task-issues-row-1')).toHaveTextContent('ENG-48 Keep the return path through SSO');
    expect(screen.queryByTestId('task-issues-row-2')).toBeNull();
    expect(screen.queryByText('Insecure')).toBeNull();
  });

  /** Mutation seen failing: the then-branch no longer calling router.back(). */
  it('opens the pressed issue in the OS handler and closes the sheet', async () => {
    seedLiveTask([GITHUB_ISSUE, LINEAR_ISSUE]);
    await renderSheet();

    await pressRow(1);

    expect(mockOpenURL).toHaveBeenCalledWith('https://linear.app/acme/issue/ENG-48/keep-the-return-path');
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('task-issues-error')).toBeNull();
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  /** Mutation seen failing: the site reported as `task-artifact-open`, which would merge two issues' fingerprints. */
  it('says "Could not open the link", reports it as an issue open, and stays open when the OS refuses', async () => {
    seedLiveTask([GITHUB_ISSUE, LINEAR_ISSUE]);
    const refusal = new Error('No app can handle this link');
    mockOpenURL.mockRejectedValueOnce(refusal);
    await renderSheet();

    await pressRow(0);

    expect(screen.getByTestId('task-issues-error')).toHaveTextContent('Could not open the link');
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReportHandledError).toHaveBeenCalledTimes(1);
    expect(mockReportHandledError).toHaveBeenCalledWith('task-issue-open', refusal);
  });

  it('does not pop a screen that cannot go back', async () => {
    mockCanGoBack = false;
    seedLiveTask([GITHUB_ISSUE, LINEAR_ISSUE]);
    await renderSheet();

    await pressRow(0);

    expect(mockOpenURL).toHaveBeenCalledTimes(1);
    expect(mockBack).not.toHaveBeenCalled();
  });

  /** Mutation seen failing: the archived lookup removed from useTaskIssueLinks. */
  it('finds the issues of an ARCHIVED task as well as a live one', async () => {
    seedArchivedTask([GITHUB_ISSUE, LINEAR_ISSUE]);
    await renderSheet();

    expect(screen.getByTestId('task-issues-row-0')).toHaveTextContent('#212 Sign-in drops the return path');
    expect(screen.getByTestId('task-issues-row-1')).toBeTruthy();
  });

  it.each([
    ['an empty list', []],
    ['null', null],
    ['no field at all (a desktop older than protocol 0.35.0)', undefined],
  ] as const)('lists no rows for a task whose issues are %s', async (_label, issueLinks) => {
    seedLiveTask(issueLinks === undefined || issueLinks === null ? issueLinks : [...issueLinks]);
    await renderSheet();

    expect(screen.queryByTestId('task-issues-row-0')).toBeNull();
  });

  /**
   * A late open must not pop whatever screen is on top once the sheet was
   * swiped away. The open is held on a deferred promise, the sheet unmounts,
   * then the open settles. Mutation seen failing: `mountedRef.current && `
   * removed from the success branch (router.back was called after unmount).
   */
  describe('an open that settles after the sheet unmounted', () => {
    async function pressRowThenUnmountWithOpenPending(): Promise<void> {
      seedLiveTask([GITHUB_ISSUE, LINEAR_ISSUE]);
      const { unmount } = await render(
        <ThemeProvider>
          <TaskIssuesScreen />
        </ThemeProvider>,
      );
      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-issues-row-0'));
      });
      expect(mockOpenURL).toHaveBeenCalledTimes(1);
      await act(async () => {
        unmount();
      });
    }

    it('does not go back when the open succeeds', async () => {
      let resolveOpen: (opened: boolean) => void = () => undefined;
      mockOpenURL.mockReturnValueOnce(
        new Promise<boolean>((resolve) => {
          resolveOpen = resolve;
        }),
      );
      await pressRowThenUnmountWithOpenPending();

      await act(async () => {
        resolveOpen(true);
        await Promise.resolve();
      });

      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReportHandledError).not.toHaveBeenCalled();
    });

    it('still reports a refused open, and does not go back', async () => {
      let rejectOpen: (reason: unknown) => void = () => undefined;
      mockOpenURL.mockReturnValueOnce(
        new Promise<boolean>((_resolve, reject) => {
          rejectOpen = reject;
        }),
      );
      await pressRowThenUnmountWithOpenPending();
      const refusal = new Error('No app can handle this link');

      await act(async () => {
        rejectOpen(refusal);
        await Promise.resolve();
      });

      expect(mockReportHandledError).toHaveBeenCalledTimes(1);
      expect(mockReportHandledError).toHaveBeenCalledWith('task-issue-open', refusal);
      expect(mockBack).not.toHaveBeenCalled();
    });
  });
});
