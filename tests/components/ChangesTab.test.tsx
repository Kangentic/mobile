import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import type { BoardTaskWire } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { boardSnapshotFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import { ChangesTab } from '@/screens/task/ChangesTab';
import { useBoardStore } from '@/state/boardStore';
import { useDiffStore } from '@/state/diffStore';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), push: mockPush }),
}));

jest.mock('@/connection/actions', () => ({
  setDiffWatch: jest.fn(),
  readPullRequestChecks: jest.fn().mockResolvedValue(null),
  sendPullRequestProblems: jest.fn().mockResolvedValue('sent'),
}));

function seedFileList(): void {
  useDiffStore.setState({
    byKey: {
      'task-1': {
        scope: 'working',
        fileList: {
          files: [
            { path: 'src/screens/Alpha.tsx', status: 'M', insertions: 12, deletions: 4, binary: false },
            { path: 'assets/logo.png', status: 'A', insertions: 0, deletions: 0, binary: true },
          ],
          totalInsertions: 12,
          totalDeletions: 4,
        },
        fileListStatus: 'idle',
        contentByPath: {},
        stale: false,
      },
    },
  });
}

/**
 * The project folder's diff (a Command Terminal's Changes) is stored under
 * `project:<projectId>`, a different list from the task's, so a tab that read
 * the wrong key would show the wrong file.
 */
const PROJECT_FOLDER_DIFF_KEY = 'project:project-1';

function seedProjectFolderFileList(): void {
  useDiffStore.setState({
    byKey: {
      ...useDiffStore.getState().byKey,
      [PROJECT_FOLDER_DIFF_KEY]: {
        scope: 'working',
        fileList: {
          files: [{ path: 'docs/Guide.md', status: 'M', insertions: 3, deletions: 1, binary: false }],
          totalInsertions: 3,
          totalDeletions: 1,
        },
        fileListStatus: 'idle',
        contentByPath: {},
        stale: false,
      },
    },
  });
}

function renderChangesTab(isActive: boolean): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <ChangesTab taskId="task-1" projectId="project-1" isActive={isActive} />
    </ThemeProvider>,
  );
}

function renderProjectFolderChangesTab(isActive: boolean): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <ChangesTab taskId={null} projectId="project-1" isActive={isActive} />
    </ThemeProvider>,
  );
}

describe('ChangesTab', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    seedFileList();
  });

  afterEach(async () => {
    // Unmount before resetting the store so the reset does not re-render a
    // still-mounted subscriber outside act().
    await cleanup();
    useDiffStore.getState().reset();
  });

  it('renders file rows with status badges and insertion/deletion counts', async () => {
    await renderChangesTab(true);

    expect(screen.getByTestId('changes-file-list')).toBeTruthy();
    expect(screen.getByTestId('changes-file-0')).toBeTruthy();
    // The path renders as a dim directory span nested inside the basename
    // text, so the composed node text is the full path.
    expect(screen.getByText('src/screens/Alpha.tsx')).toBeTruthy();
    expect(screen.getByText('src/screens/')).toBeTruthy();
    expect(screen.getByText('+12')).toBeTruthy();
    expect(screen.getByText('-4')).toBeTruthy();
    expect(screen.getByText('M')).toBeTruthy();
    // The binary file shows a 'binary' badge instead of counts.
    expect(screen.getByTestId('changes-file-1-binary')).toBeTruthy();
  });

  it('centers every row badge against the filename, on both the text and binary branches', async () => {
    await renderChangesTab(true);

    // The default Badge alignment is flex-start, which on a row stretched to
    // the 44pt touch target pins the pill above the text it labels. Two call
    // sites opt in: the status pill, checked here through both wrappers (the
    // binary View and the text Pressable), and the separate binary pill.
    for (const badgeTestID of ['changes-file-0-status', 'changes-file-1-status', 'changes-file-1-binary']) {
      const flattenedStyle = StyleSheet.flatten(screen.getByTestId(badgeTestID).props.style);
      expect(flattenedStyle.alignSelf).toBe('center');
    }
  });

  /** Task #180 item 22: where the changes are, above the tabs. */
  describe('the branch line', () => {
    function seedTask(overrides: Partial<BoardTaskWire>): void {
      useBoardStore
        .getState()
        .applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', tasks: [boardTaskFixture({ id: 'task-1', ...overrides })] }));
    }

    afterEach(() => {
      useBoardStore.getState().reset();
    });

    it('shows the branch, and the base branch when the task has its own', async () => {
      seedTask({ branch_name: 'fix/retry-backoff', base_branch: 'develop', worktree_path: '/worktrees/retry' });
      await renderChangesTab(true);

      expect(screen.getByTestId('changes-branch-name')).toHaveTextContent('fix/retry-backoff');
      expect(screen.getByTestId('changes-base-branch')).toHaveTextContent('develop');
      expect(screen.queryByTestId('changes-project-folder')).toBeNull();
    });

    it('says so when the task has no worktree of its own', async () => {
      seedTask({ branch_name: null, base_branch: null, worktree_path: null });
      await renderChangesTab(true);

      expect(screen.getByTestId('changes-project-folder')).toHaveTextContent('Project folder');
      expect(screen.queryByTestId('changes-branch-name')).toBeNull();
      expect(screen.queryByTestId('changes-base-branch')).toBeNull();
    });

    it('draws nothing for a task with nothing to say, or one no board holds', async () => {
      await renderChangesTab(true);
      expect(screen.queryByTestId('changes-branch-line')).toBeNull();

      await act(async () => {
        seedTask({ branch_name: null, base_branch: null, worktree_path: '/worktrees/retry' });
      });
      expect(screen.queryByTestId('changes-branch-line')).toBeNull();
    });

    it('holds through a swap that takes the task off the board', async () => {
      seedTask({ branch_name: 'fix/retry-backoff', worktree_path: '/worktrees/retry' });
      await renderChangesTab(true);

      await act(async () => {
        useBoardStore.getState().reset();
      });
      expect(screen.getByTestId('changes-branch-name')).toHaveTextContent('fix/retry-backoff');
    });

    it('is not there for a project folder\'s own changes', async () => {
      seedTask({ branch_name: 'fix/retry-backoff', worktree_path: '/worktrees/retry' });
      seedProjectFolderFileList();
      await renderProjectFolderChangesTab(true);

      expect(screen.queryByTestId('changes-branch-line')).toBeNull();
    });
  });

  /** Task #180 item 21. Its own cases are in PullRequestSection.test.tsx. */
  describe('the pull request section', () => {
    function seedLinkedTask(): void {
      useBoardStore.getState().applyBoardSnapshot(
        boardSnapshotFixture({
          projectId: 'project-1',
          tasks: [
            boardTaskFixture({
              id: 'task-1',
              branch_name: 'fix/retry-backoff',
              pr_number: 38,
              pr_url: 'https://github.com/acme/checkout/pull/38',
              pr_state: 'open',
            }),
          ],
          pullRequestChecksOffered: true,
        }),
      );
    }

    afterEach(() => {
      useBoardStore.getState().reset();
    });

    it('sits between the branch and the tabs', async () => {
      seedLinkedTask();
      await renderChangesTab(true);

      const order = screen
        .getAllByTestId(/^(changes-branch-line|pull-request-section|changes-scope)$/)
        .map((element) => element.props.testID as string);
      expect(order).toEqual(['changes-branch-line', 'pull-request-section', 'changes-scope']);
    });

    it('is not there for a project folder\'s own changes', async () => {
      seedLinkedTask();
      seedProjectFolderFileList();
      await renderProjectFolderChangesTab(true);

      expect(screen.queryByTestId('pull-request-section')).toBeNull();
    });
  });

  it('pushes the file-diff route when a text file row is tapped', async () => {
    await renderChangesTab(true);

    await fireEvent.press(screen.getByTestId('changes-file-0'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/file-diff',
      params: { taskId: 'task-1', projectId: 'project-1', path: 'src/screens/Alpha.tsx', scope: 'working' },
    });
  });

  it('does not navigate when a binary file row is tapped', async () => {
    await renderChangesTab(true);

    await fireEvent.press(screen.getByTestId('changes-file-1'));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('sets the diff watch while active and clears it when inactive', async () => {
    const { setDiffWatch } = jest.requireMock<{ setDiffWatch: jest.Mock }>('@/connection/actions');

    const view = await renderChangesTab(true);
    expect(setDiffWatch).toHaveBeenCalledWith({ taskId: 'task-1', projectId: 'project-1' }, 'working');

    await view.rerender(
      <ThemeProvider>
        <ChangesTab taskId="task-1" projectId="project-1" isActive={false} />
      </ThemeProvider>,
    );
    expect(setDiffWatch).toHaveBeenLastCalledWith({ taskId: 'task-1', projectId: 'project-1' }, null);
  });

  it('re-subscribes the watch when the scope changes', async () => {
    const { setDiffWatch } = jest.requireMock<{ setDiffWatch: jest.Mock }>('@/connection/actions');

    await renderChangesTab(true);
    setDiffWatch.mockClear();

    await fireEvent.press(screen.getByTestId('changes-scope-staged'));
    expect(setDiffWatch).toHaveBeenNthCalledWith(1, { taskId: 'task-1', projectId: 'project-1' }, null);
    expect(setDiffWatch).toHaveBeenNthCalledWith(2, { taskId: 'task-1', projectId: 'project-1' }, 'staged');
  });

  it('shows the refreshing caption when the list is stale', async () => {
    useDiffStore.getState().markStale('task-1');
    await renderChangesTab(true);
    expect(screen.getByTestId('changes-refreshing')).toBeTruthy();
  });

  it('shows the row skeleton while the file list is loading', async () => {
    useDiffStore.getState().reset();
    await renderChangesTab(true);
    expect(screen.getByTestId('changes-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('changes-file-list')).toBeNull();
  });

  /**
   * DiffFetchStatus's 'error' member had no writer until subscribeDiff's catch
   * started reporting through the sink, so a refused or timed-out fetch sat on
   * the loading skeleton forever. These two pin the pair of branches that
   * status now drives.
   */
  it('reports a failed fetch when there is no list to show', async () => {
    useDiffStore.getState().reset();
    useDiffStore.getState().setStatus('task-1', 'working', 'error');
    await renderChangesTab(true);
    expect(screen.getByText('Could not load changes')).toBeTruthy();
    expect(screen.queryByTestId('changes-skeleton')).toBeNull();
  });

  it('keeps a list already on screen when a refresh fails', async () => {
    // The error branch is deliberately behind the fileList check: blanking
    // readable work because a REFRESH failed is worse than showing it.
    useDiffStore.getState().setStatus('task-1', 'working', 'error');
    await renderChangesTab(true);
    expect(screen.getByTestId('changes-file-list')).toBeTruthy();
    expect(screen.queryByText('Could not load changes')).toBeNull();
  });

  it('shows the Overseer empty state when there are no changes', async () => {
    useDiffStore.setState({
      byKey: {
        'task-1': {
          scope: 'working',
          fileList: { files: [], totalInsertions: 0, totalDeletions: 0 },
          fileListStatus: 'idle',
          contentByPath: {},
          stale: false,
        },
      },
    });
    await renderChangesTab(true);
    expect(screen.getByTestId('changes-empty')).toBeTruthy();
    expect(screen.getByText('No changes')).toBeTruthy();
    // The mascot subtree is hidden from accessibility (decorative art).
    expect(screen.getByTestId('changes-empty-overseer', { includeHiddenElements: true })).toBeTruthy();
  });

  /**
   * A Command Terminal's Changes lens passes `taskId={null}`: it diffs the
   * project folder. Every case above renders a task, so none of them reaches
   * the null branch of the watch effect or of openFile.
   */
  describe('for a project folder (taskId null)', () => {
    beforeEach(() => {
      seedProjectFolderFileList();
    });

    it('sets the diff watch for the project folder while active, and clears it on blur', async () => {
      const { setDiffWatch } = jest.requireMock<{ setDiffWatch: jest.Mock }>('@/connection/actions');

      const view = await renderProjectFolderChangesTab(true);
      expect(setDiffWatch).toHaveBeenCalledTimes(1);
      expect(setDiffWatch).toHaveBeenCalledWith({ taskId: null, projectId: 'project-1' }, 'working');

      await view.rerender(
        <ThemeProvider>
          <ChangesTab taskId={null} projectId="project-1" isActive={false} />
        </ThemeProvider>,
      );
      expect(setDiffWatch).toHaveBeenCalledTimes(2);
      expect(setDiffWatch).toHaveBeenLastCalledWith({ taskId: null, projectId: 'project-1' }, null);
    });

    it('clears the project folder watch when the tab unmounts', async () => {
      const { setDiffWatch } = jest.requireMock<{ setDiffWatch: jest.Mock }>('@/connection/actions');

      const view = await renderProjectFolderChangesTab(true);
      setDiffWatch.mockClear();

      await view.unmount();
      expect(setDiffWatch).toHaveBeenCalledTimes(1);
      expect(setDiffWatch).toHaveBeenCalledWith({ taskId: null, projectId: 'project-1' }, null);
    });

    it('lists the project folder\'s files, not the task\'s', async () => {
      await renderProjectFolderChangesTab(true);

      expect(screen.getByText('docs/Guide.md')).toBeTruthy();
      expect(screen.queryByText('src/screens/Alpha.tsx')).toBeNull();
    });

    it('pushes the file-diff route naming the project target and carrying NO taskId', async () => {
      await renderProjectFolderChangesTab(true);

      // A non-default scope, so the project branch is also shown to forward it.
      await fireEvent.press(screen.getByTestId('changes-scope-staged'));
      await fireEvent.press(screen.getByTestId('changes-file-0'));

      expect(mockPush).toHaveBeenCalledTimes(1);
      const pushed = mockPush.mock.calls[0][0] as { pathname: string; params: Record<string, string> };
      // toStrictEqual, not toHaveBeenCalledWith: the latter treats
      // `taskId: undefined` as absent, and the file screen reads a missing
      // taskId without `target: 'project'` as a task route that lost its id.
      expect(pushed).toStrictEqual({
        pathname: '/file-diff',
        params: { target: 'project', projectId: 'project-1', path: 'docs/Guide.md', scope: 'staged' },
      });
      expect(pushed.params).not.toHaveProperty('taskId');
    });
  });
});
