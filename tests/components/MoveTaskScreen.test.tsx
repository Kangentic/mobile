import React from 'react';
import { Dimensions, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';
import type { BoardTaskWorkflowWire } from '@kangentic/protocol';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@/components';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { MoveTaskScreen } from '@/screens/MoveTaskScreen';
import { CapabilityError, CapabilityTimeoutError, UnreadableReplyError } from '@/channel';
import { useBoardStore } from '@/state/boardStore';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import { WORKFLOW_LOCK_REASON, workflowWireFixture } from '../helpers/workflows';
import {
  clampSheetContentHeight,
  LIST_FLOOR_HEIGHT,
  MOVE_SHEET_RESERVED_HEIGHT,
  SHEET_CONTENT_CEILING,
} from '@/lib/sheetContentHeights';

/**
 * Returns the nearest HOST ancestor of a queried host node, so the caller can
 * assert that ancestor IS the SheetScrollerSlot's View rather than merely that
 * a slot exists somewhere above it. Test Renderer (RNTL 14) only exposes host
 * instances, so `parent` is already the nearest host: there are no composite
 * wrapper layers to skip any more, which the previous react-test-renderer
 * helper had to walk past. Stopping at anything but the nearest host would let
 * a slot that wraps the wrong element (e.g. the whole Stack, which is exactly
 * the misplacement SheetScrollerSlot's own invariant comment warns against)
 * pass this check by accident.
 */
function nearestHostAncestor(instance: TestInstance): TestInstance {
  const hostAncestor = instance.parent;
  if (hostAncestor === null) {
    throw new Error('expected a host ancestor');
  }
  return hostAncestor;
}

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockBack = jest.fn();
let mockParams: { taskId?: string; projectId?: string } = { taskId: 'task-1', projectId: 'project-1' };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: jest.fn(), back: mockBack, push: jest.fn() }),
}));

const mockMoveTaskOptimistic = jest.fn().mockResolvedValue(undefined);
jest.mock('@/connection/actions', () => ({
  moveTaskOptimistic: (input: unknown) => mockMoveTaskOptimistic(input),
}));

// Usage analytics' door is a no-op under jest (`__DEV__`), so the call is
// recorded instead (task #173): `task_moved`, with no data at all.
const mockTrackAnalyticsEvent = jest.fn();
jest.mock('@/analytics/analytics', () => ({
  trackAnalyticsEvent: (name: string, data: unknown) => mockTrackAnalyticsEvent(name, data),
}));

const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

// The cue a move fires, recorded: a move with no answer must feel as one with
// its answer does (task #197).
const mockTriggerHaptic = jest.fn();
jest.mock('@/lib/haptics', () => ({
  triggerHaptic: (cue: string) => mockTriggerHaptic(cue),
  useHaptics: () => (cue: string) => mockTriggerHaptic(cue),
}));

/** Two tasks already sitting in Doing, so an append is distinguishable from a hardcoded 0. */
function seedBoard(): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [
          boardColumnFixture({ id: 'lane-todo', name: 'To Do', position: 0 }),
          // Its real role: the fixture's default is `todo`.
          boardColumnFixture({ id: 'lane-doing', name: 'Doing', position: 1, role: null }),
        ],
        tasksById: {
          'task-1': boardTaskFixture({ id: 'task-1', swimlane_id: 'lane-todo', title: 'Fix the login redirect' }),
          'task-2': boardTaskFixture({ id: 'task-2', swimlane_id: 'lane-doing' }),
          'task-3': boardTaskFixture({ id: 'task-3', swimlane_id: 'lane-doing' }),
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

function renderMoveTaskScreen(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <MoveTaskScreen />
    </ThemeProvider>,
  );
}

describe('MoveTaskScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { taskId: 'task-1', projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard();
  });

  it('shows the task and disables its current column', async () => {
    await renderMoveTaskScreen();

    expect(screen.getByText('Fix the login redirect')).toBeTruthy();
    expect(screen.getByTestId('move-target-lane-todo').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('move-target-lane-doing').props.accessibilityState.disabled).toBe(false);
    // Nothing picked yet, so there is nothing to confirm.
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(true);
  });

  /**
   * Appending to the BOTTOM of the target column is the one true Kanban
   * convention here, so targetPosition is the column's existing task count.
   * Hardcoding 0 would silently move every task to the top instead.
   */
  it('appends after the tasks already in the target column', async () => {
    await renderMoveTaskScreen();

    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });

    expect(mockMoveTaskOptimistic).toHaveBeenCalledWith({
      projectId: 'project-1',
      taskId: 'task-1',
      targetSwimlaneId: 'lane-doing',
      targetPosition: 2,
    });
    expect(mockBack).toHaveBeenCalled();
    // Counted once the move went through, with no task or column.
    expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
    expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('task_moved', {});
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  /**
   * A desktop refusal carries a reason worth showing; any other failure is a
   * transport blip whose raw message would mean nothing to the user. Every task
   * screen follows this rule (`taskActionFailureLine`, task #197).
   */
  it('shows a desktop refusal verbatim but generalises any other failure', async () => {
    mockMoveTaskOptimistic.mockRejectedValueOnce(new CapabilityError('move-task', 'The desktop rejected the move'));
    const refused = await renderMoveTaskScreen();
    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });
    expect(screen.getByText('The desktop rejected the move')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    await refused.unmount();

    const failure = new Error('some transport blip');
    mockMoveTaskOptimistic.mockRejectedValueOnce(failure);
    await renderMoveTaskScreen();
    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });
    expect(screen.getByText('Move failed - check the connection')).toBeTruthy();
    expect(screen.queryByText('some transport blip')).toBeNull();
    expect(mockReportHandledError).toHaveBeenLastCalledWith('task-move', failure);
    expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    expect(mockTriggerHaptic).not.toHaveBeenCalledWith('taskMoved');
  });

  /**
   * Task #197: a reply the phone could not read carries text written for a log.
   * Mutation seen failing: `error instanceof Error ? error.message` in place of
   * `taskActionFailureLine`.
   */
  it('shows the fixed line, never the log text, for a reply it could not read', async () => {
    const logText = 'move-task response is missing "ok"';
    mockMoveTaskOptimistic.mockRejectedValueOnce(new UnreadableReplyError('move-task', logText));
    await renderMoveTaskScreen();
    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });

    expect(screen.getByText('Move failed - check the connection')).toBeTruthy();
    expect(screen.queryByText(logText)).toBeNull();
    expect(mockBack).not.toHaveBeenCalled();
  });

  /**
   * Task #197: the desktop answers a move once the row is written, so one with
   * no answer most likely landed and is not shown as a failure. It is not
   * counted either, since nothing confirmed it. Seen failing against the code
   * before it: the sheet stayed open on "Move failed - check the connection".
   */
  it('closes the sheet when the move gets no answer, as a move with its answer does, and still reports it', async () => {
    const timeout = new CapabilityTimeoutError('move-task');
    mockMoveTaskOptimistic.mockRejectedValueOnce(timeout);
    await renderMoveTaskScreen();
    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockTriggerHaptic).toHaveBeenCalledWith('taskMoved');
    expect(screen.queryByText('Move failed - check the connection')).toBeNull();
    expect(screen.queryByText(/timed out/)).toBeNull();
    expect(mockReportHandledError).toHaveBeenCalledTimes(1);
    expect(mockReportHandledError).toHaveBeenCalledWith('task-move', timeout);
    expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
  });

  /** Mutation seen failing: the timeout branch calling `router.back()` without the mounted check. */
  it('does not pop a screen underneath when the sheet is dismissed before an unanswered move times out', async () => {
    let rejectMove: (error: Error) => void = () => undefined;
    mockMoveTaskOptimistic.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectMove = reject;
      }),
    );
    const { unmount } = await renderMoveTaskScreen();
    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });

    await unmount();
    await act(async () => {
      rejectMove(new CapabilityTimeoutError('move-task'));
    });

    expect(mockBack).not.toHaveBeenCalled();
  });

  /**
   * The feed spans every paired project, so the columns offered must come from
   * the TASK's own board, not from whichever board was last looked at.
   */
  it('renders the columns of the project named in the params', async () => {
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        ...state.boardsByProjectId,
        'project-2': {
          columns: [boardColumnFixture({ id: 'p2-triage', name: 'Triage', position: 0 })],
          tasksById: { 'task-9': boardTaskFixture({ id: 'task-9', swimlane_id: 'p2-triage' }) },
          snapshotAt: 0,
          showTicketNumbers: true,
          view: 'full' as const,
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
    }));
    mockParams = { taskId: 'task-9', projectId: 'project-2' };

    await renderMoveTaskScreen();

    expect(screen.getByTestId('move-target-p2-triage')).toBeTruthy();
    expect(screen.queryByTestId('move-target-lane-doing')).toBeNull();
  });

  /** The answer can land after the sheet was swiped away, and a late `router.back()` would pop what is under it. */
  it('does not pop a screen underneath when the sheet is dismissed before the move resolves', async () => {
    let resolveMove: () => void = () => undefined;
    mockMoveTaskOptimistic.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveMove = resolve;
      }),
    );
    const { unmount } = await renderMoveTaskScreen();
    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });
    expect(mockMoveTaskOptimistic).toHaveBeenCalledTimes(1);

    await unmount();
    await act(async () => {
      resolveMove();
    });

    expect(mockBack).not.toHaveBeenCalled();
  });

  /** A finished task, "Ship it", in the archive of a board with a Done column. */
  function seedFinishedTask(pullRequestChecksOffered: boolean): void {
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        'project-1': {
          ...state.boardsByProjectId['project-1'],
          pullRequestChecksOffered,
          columns: [
            ...state.boardsByProjectId['project-1'].columns,
            boardColumnFixture({ id: 'lane-done', name: 'Done', position: 2, role: 'done', is_archived: true }),
          ],
        },
      },
    }));
    useBoardStore.getState().applyArchivedPage(
      {
        projectId: 'project-1',
        archivedTasks: [
          boardTaskFixture({ id: 'task-9', title: 'Ship it', swimlane_id: 'lane-done', archived_at: '2026-12-01T10:00:00.000Z' }),
        ],
        archivedTotalCount: 1,
        summariesByTaskId: {},
      },
      { append: false },
    );
    mockParams = { taskId: 'task-9', projectId: 'project-1' };
  }

  /**
   * A finished task's row is in the archive, not on the board (design item 3).
   * Mutation seen failing: the sheet reading the live boards alone, which left
   * no column to pick.
   */
  it('moves a finished task back out of Done, with Done marked Current', async () => {
    seedFinishedTask(false);
    await renderMoveTaskScreen();

    expect(screen.getByText('Ship it')).toBeTruthy();
    expect(screen.getByTestId('move-target-lane-done-current')).toBeTruthy();
    expect(screen.getByTestId('move-target-lane-done').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });

    expect(mockMoveTaskOptimistic).toHaveBeenCalledWith({
      projectId: 'project-1',
      taskId: 'task-9',
      targetSwimlaneId: 'lane-doing',
      targetPosition: 2,
    });
  });

  /**
   * Task #182: a desktop before protocol 0.34.0 cannot ask before a move into
   * To Do deletes a finished task's branch, so the phone does not offer it.
   * Mutation seen failing: `desktopAsksBeforeDeletingWork` always true
   * ("Expected: true, Received: false" on To Do's disabled state).
   */
  it('refuses a finished task To Do on a desktop that cannot ask first, and a press there picks nothing', async () => {
    seedFinishedTask(false);
    await renderMoveTaskScreen();

    expect(screen.getByTestId('move-target-lane-todo').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('move-target-lane-doing').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('move-target-lane-todo'));
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(true);
  });

  /**
   * The flag that says so is the pull request checks' one, read raw: what the
   * phone may read of a diff has nothing to do with the question. Mutation seen
   * failing: reading it through `selectPullRequestChecksOffered`, which closed
   * To Do on the phone without `read-diff` ("Expected: false, Received: true").
   */
  it.each([
    ['a phone granted everything', undefined],
    ['a phone without read-diff', ['read-board', 'read-stream', 'move-task']],
  ] as const)('offers a finished task To Do on a desktop that asks first, on %s', async (_label, grantedCapabilities) => {
    seedFinishedTask(true);
    useBoardStore.setState({ grantedCapabilities: grantedCapabilities === undefined ? undefined : [...grantedCapabilities] });
    await renderMoveTaskScreen();

    expect(screen.getByTestId('move-target-lane-todo').props.accessibilityState.disabled).toBe(false);
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: undefined });
    });
  });

  /**
   * Task #180 item 2, protocol 0.34.0: the desktop refuses a move that would
   * delete work until the person has been asked.
   */
  describe('a move that would delete work', () => {
    function seedDoneColumn(): void {
      useBoardStore.setState((state) => ({
        boardsByProjectId: {
          'project-1': {
            ...state.boardsByProjectId['project-1'],
            columns: [
              boardColumnFixture({ id: 'lane-todo', name: 'To Do', role: 'todo', position: 0 }),
              boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, position: 1 }),
              boardColumnFixture({ id: 'lane-done', name: 'Done', role: 'done', position: 2 }),
            ],
          },
        },
      }));
    }

    function refusal(uncommittedFileCount: number, unpushedCommitCount: number): CapabilityError {
      return new CapabilityError('move-task', 'This task has unsaved work.', 'unsaved-work', { uncommittedFileCount, unpushedCommitCount });
    }

    async function pickAndMove(columnId: string): Promise<void> {
      await fireEvent.press(screen.getByTestId(`move-target-${columnId}`));
      await act(async () => {
        await fireEvent.press(screen.getByTestId('move-confirm'));
      });
    }

    beforeEach(() => {
      seedDoneColumn();
      // In Doing, so that To Do is a target too.
      mockParams = { taskId: 'task-2', projectId: 'project-1' };
    });

    it('asks in place of the list, and moves only once the person agrees', async () => {
      mockMoveTaskOptimistic.mockRejectedValueOnce(refusal(3, 2));
      await renderMoveTaskScreen();
      await pickAndMove('lane-done');

      const ask = within(screen.getByTestId('move-task-ask'));
      expect(ask.getByText('Move to Done?')).toBeTruthy();
      expect(ask.getByText('3 uncommitted files')).toBeTruthy();
      expect(ask.getByText('Branch and history')).toBeTruthy();
      expect(screen.queryByTestId('move-target-list')).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
      // The desktop's own sentence is the question, never an error line as well.
      expect(screen.queryByText('This task has unsaved work.')).toBeNull();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('move-task-ask-confirm'));
      });
      expect(mockMoveTaskOptimistic).toHaveBeenCalledTimes(2);
      expect(mockMoveTaskOptimistic).toHaveBeenLastCalledWith({
        projectId: 'project-1',
        taskId: 'task-2',
        targetSwimlaneId: 'lane-done',
        targetPosition: 0,
        confirmUnsavedWork: true,
      });
      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('task_moved', {});
      // A refusal that asks is an answer, not a failure.
      expect(mockReportHandledError).not.toHaveBeenCalled();
    });

    it('asks the To Do question for To Do, commits counted', async () => {
      mockMoveTaskOptimistic.mockRejectedValueOnce(refusal(3, 2));
      await renderMoveTaskScreen();
      await pickAndMove('lane-todo');

      const ask = within(screen.getByTestId('move-task-ask'));
      expect(ask.getByText('Reset task?')).toBeTruthy();
      expect(ask.getByText('3 uncommitted files, 2 commits, history')).toBeTruthy();
      expect(ask.getByText('Task and description')).toBeTruthy();
      expect(screen.getByTestId('move-task-ask-confirm')).toHaveTextContent('Reset');
      expect(screen.getByTestId('move-task-ask-cancel')).toHaveTextContent('Keep Working');
    });

    it('goes back to the list with the pick kept, and nothing moved', async () => {
      mockMoveTaskOptimistic.mockRejectedValueOnce(refusal(1, 0));
      await renderMoveTaskScreen();
      await pickAndMove('lane-done');
      await fireEvent.press(screen.getByTestId('move-task-ask-cancel'));

      expect(screen.queryByTestId('move-task-ask')).toBeNull();
      expect(screen.getByTestId('move-target-lane-done').props.accessibilityState.selected).toBe(true);
      expect(mockMoveTaskOptimistic).toHaveBeenCalledTimes(1);
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('keeps the question up with the reason when the agreed move fails', async () => {
      mockMoveTaskOptimistic.mockRejectedValueOnce(refusal(1, 0)).mockRejectedValueOnce(new Error('some transport blip'));
      await renderMoveTaskScreen();
      await pickAndMove('lane-done');
      await act(async () => {
        await fireEvent.press(screen.getByTestId('move-task-ask-confirm'));
      });

      expect(screen.getByTestId('move-task-ask-error')).toHaveTextContent('Move failed - check the connection');
      expect(screen.getByTestId('move-task-ask-confirm')).not.toBeDisabled();
      expect(mockBack).not.toHaveBeenCalled();
    });
  });

  /** Protocol 0.33.0: the grant can narrow while the sheet is open (design A: dim, say nothing). */
  describe('a phone narrowed by the desktop', () => {
    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    it('dims Move without move-task, even with a column picked, and a press moves nothing', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream'] });
      await renderMoveTaskScreen();

      await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
      const confirm = screen.getByTestId('move-confirm');
      expect(confirm.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      expect((StyleSheet.flatten(confirm.props.style as StyleProp<ViewStyle>) as ViewStyle).opacity).toBe(0.4);
      await fireEvent.press(confirm);
      expect(mockMoveTaskOptimistic).not.toHaveBeenCalled();
    });

    it('leaves Move live once a column is picked when move-task is granted', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'move-task'] });
      await renderMoveTaskScreen();

      await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
      expect(screen.getByTestId('move-confirm').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    });

    it('shows no error line when the desktop refuses the move as not-granted, and the sheet stays open', async () => {
      mockMoveTaskOptimistic.mockRejectedValueOnce(new CapabilityError('move-task', 'This phone may not do that', 'not-granted'));
      await renderMoveTaskScreen();

      await fireEvent.press(screen.getByTestId('move-target-lane-doing'));
      await act(async () => {
        await fireEvent.press(screen.getByTestId('move-confirm'));
      });

      expect(mockMoveTaskOptimistic).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('This phone may not do that')).toBeNull();
      expect(screen.queryByText('Move failed - check the connection')).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });
  });
});

/**
 * Regression cover for task #113 change 4: the current column wore the accent
 * wash and the picked column a quiet raised fill, so the sheet highlighted two
 * rows in two ways and the loud one was the one that cannot be chosen. Now only
 * the user's pick is highlighted (the same accent wash and muted outline the
 * Board's active chip wears); every other row is a raised button, and the
 * current column recedes with a "Current" tag.
 */
describe('MoveTaskScreen row highlight', () => {
  const { colors } = darkTerminalTheme;

  beforeEach(() => {
    mockParams = { taskId: 'task-1', projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard();
  });

  function rowStyle(columnId: string): ViewStyle {
    return StyleSheet.flatten(screen.getByTestId(`move-target-${columnId}`).props.style as StyleProp<ViewStyle>) as ViewStyle;
  }

  it('fades the current column and tags it Current, without the accent fill', async () => {
    await renderMoveTaskScreen();

    const currentRow = rowStyle('lane-todo');
    // An unset opacity is a full-strength row, so default it for a readable failure.
    expect(currentRow.opacity ?? 1).toBeLessThan(1);
    expect(currentRow.backgroundColor).not.toBe(colors.accentSubtle);
    expect(currentRow.backgroundColor).toBe(colors.surfaceRaised);
    expect(within(screen.getByTestId('move-target-lane-todo-current')).getByText('Current')).toBeTruthy();
  });

  it('leaves the other columns full strength, raised and untagged', async () => {
    await renderMoveTaskScreen();

    const otherRow = rowStyle('lane-doing');
    expect(otherRow.opacity ?? 1).toBe(1);
    expect(otherRow.backgroundColor).toBe(colors.surfaceRaised);
    expect(otherRow.borderColor).toBe(colors.border);
    expect(otherRow.borderWidth).toBe(StyleSheet.hairlineWidth);
    expect(screen.queryByTestId('move-target-lane-doing-current')).toBeNull();
  });

  it('highlights only the picked column, with the accent wash and the muted accent outline', async () => {
    await renderMoveTaskScreen();

    await fireEvent.press(screen.getByTestId('move-target-lane-doing'));

    const pickedRow = rowStyle('lane-doing');
    expect(pickedRow.backgroundColor).toBe(colors.accentSubtle);
    expect(pickedRow.borderColor).toBe(colors.accentMuted);
    // The current column stays unhighlighted once something else is picked:
    // exactly one row wears the accent.
    expect(rowStyle('lane-todo').backgroundColor).toBe(colors.surfaceRaised);
    expect(rowStyle('lane-todo').borderColor).toBe(colors.border);
  });
});

/**
 * A workflow task (protocol 0.21.0) is moved by the desktop's rule, not freely:
 * a refused column stays in the list, disabled, with no reason (design sign-off,
 * screens 3 to 5). Every column here carries its REAL role: `boardColumnFixture`
 * defaults to `todo`, so a working column left to the default would be refused as
 * a To Do move and every case below would pass for the wrong reason.
 */
describe('MoveTaskScreen workflow tasks', () => {
  /**
   * `held`: the task's own automations are paused (protocol 0.25.0), which frees
   * its card as a paused workflow's is. `pullRequestChecksOffered`: the desktop
   * asks before a move deletes work (protocol 0.34.0).
   */
  function seedWorkflowBoard(
    workflow: Partial<BoardTaskWorkflowWire> | null,
    taskColumnId = 'lane-doing',
    held = false,
    pullRequestChecksOffered = false,
  ): void {
    useBoardStore.setState({
      projects: [{ id: 'project-1', name: 'Alpha' }],
      boardsByProjectId: {
        'project-1': {
          columns: [
            boardColumnFixture({ id: 'lane-todo', name: 'To Do', role: 'todo', position: 0 }),
            boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, position: 1 }),
            boardColumnFixture({ id: 'lane-review', name: 'Review', role: null, position: 2 }),
            boardColumnFixture({ id: 'lane-done', name: 'Done', role: 'done', position: 3 }),
          ],
          tasksById: {
            'task-1': boardTaskFixture({
              id: 'task-1',
              swimlane_id: taskColumnId,
              title: 'Fix the login redirect',
              automations_disabled: held,
              workflow: workflow === null ? null : workflowWireFixture(workflow),
            }),
          },
          snapshotAt: 0,
          showTicketNumbers: true,
          view: 'full',
          taskCountsByColumnId: {},
          commandTerminals: [],
          commandTerminalsOffered: false,
          earlierConversationsOffered: false,
          resumeOnOpenOffered: false,
          pullRequestChecksOffered,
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

  function rowDisabled(columnId: string): boolean {
    return screen.getByTestId(`move-target-${columnId}`).props.accessibilityState.disabled as boolean;
  }

  function rowSelected(columnId: string): boolean {
    return screen.getByTestId(`move-target-${columnId}`).props.accessibilityState.selected as boolean;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { taskId: 'task-1', projectId: 'project-1' };
    useBoardStore.getState().reset();
  });

  /**
   * Mutation seen failing: `workflowAllowsMove` ending in `return true` instead
   * of the gate comparison (a running workflow's locked card). The Review row
   * read enabled: "Expected: true, Received: false" on its disabled state. (The
   * To Do row stayed refused, by the role check ahead of it.)
   */
  it('refuses every column for a running workflow task that is locked and not at a gate', async () => {
    seedWorkflowBoard({ state: 'running', lock_reason: WORKFLOW_LOCK_REASON, gate_target_id: null });
    await renderMoveTaskScreen();

    for (const columnId of ['lane-todo', 'lane-doing', 'lane-review', 'lane-done']) {
      expect(rowDisabled(columnId)).toBe(true);
    }
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(true);
  });

  /**
   * Mutations seen failing: dropping the gate preselection (`gateColumnId`
   * forced to null) left the gated row unchosen: "Expected: true, Received:
   * false" on its selected state, before Move was even looked at; and the same
   * `return true` mutation as above opened the columns the gate refuses.
   */
  it('opens only the gate target for a running workflow task at a human gate, already chosen, on a desktop before v0.55.0', async () => {
    seedWorkflowBoard({ state: 'running', gate_target_id: 'lane-review' });
    await renderMoveTaskScreen();

    expect(rowDisabled('lane-review')).toBe(false);
    for (const columnId of ['lane-todo', 'lane-doing', 'lane-done']) {
      expect(rowDisabled(columnId)).toBe(true);
    }
    // Chosen without a tap, so reporting the step done is one press.
    expect(rowSelected('lane-review')).toBe(true);
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(false);

    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-confirm'));
    });

    expect(mockMoveTaskOptimistic).toHaveBeenCalledWith({
      projectId: 'project-1',
      taskId: 'task-1',
      targetSwimlaneId: 'lane-review',
      targetPosition: 0,
    });
  });

  /**
   * Desktop v0.55.0 (kangentic ec403ad81): a stopped card of a running
   * workflow is the owner's to move, to any column but To Do. That desktop says
   * a card stopped with a null lock, names the next column on its route in
   * `gate_target_id`, and marks itself with `automations_pausable: false`.
   * Mutation seen failing: deleting the stopped-card branch in
   * `workflowAllowsMove` left Done refused ("Expected: false, Received: true"
   * on its disabled state).
   */
  it('opens every column but To Do for a stopped card on a v0.55.0 desktop, its next column chosen', async () => {
    seedWorkflowBoard({ state: 'running', lock_reason: null, gate_target_id: 'lane-review', automations_pausable: false });
    await renderMoveTaskScreen();

    expect(rowDisabled('lane-todo')).toBe(true);
    expect(rowDisabled('lane-review')).toBe(false);
    expect(rowDisabled('lane-done')).toBe(false);
    // The next column on its route is chosen, so the likeliest move is one press.
    expect(rowSelected('lane-review')).toBe(true);
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(false);

    await act(async () => {
      await fireEvent.press(screen.getByTestId('move-target-lane-done'));
    });
    expect(rowSelected('lane-done')).toBe(true);
  });

  it('refuses every column for a card in motion on a v0.55.0 desktop', async () => {
    seedWorkflowBoard({ state: 'running', lock_reason: WORKFLOW_LOCK_REASON, gate_target_id: null, automations_pausable: false });
    await renderMoveTaskScreen();

    for (const columnId of ['lane-todo', 'lane-doing', 'lane-review', 'lane-done']) {
      expect(rowDisabled(columnId)).toBe(true);
    }
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(true);
  });


  /**
   * Kangentic #923 (design change 5): a held card of a running workflow moves by
   * hand to any column but To Do, read from the row's own switch.
   */
  it('opens every column but To Do for a held card of a running workflow', async () => {
    seedWorkflowBoard({ state: 'running', lock_reason: null, gate_target_id: null }, 'lane-doing', true);
    await renderMoveTaskScreen();

    expect(rowDisabled('lane-todo')).toBe(true);
    expect(rowDisabled('lane-review')).toBe(false);
    expect(rowDisabled('lane-done')).toBe(false);
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(true);
  });

  /**
   * The desktop names no gate for a held card, but the optimistic hold lands
   * before the snapshot that drops it. A stale gate must neither limit the
   * card nor pre-choose a column. Mutation seen failing: removing the
   * `automations_disabled !== true` clause from MoveTaskScreen's gateTargetId
   * left Review chosen ("Expected: false, Received: true" on its selected state).
   */
  it('chooses nothing for a held card that still carries a stale gate, and opens the rest', async () => {
    seedWorkflowBoard({ state: 'running', lock_reason: null, gate_target_id: 'lane-review' }, 'lane-doing', true);
    await renderMoveTaskScreen();

    expect(rowSelected('lane-review')).toBe(false);
    expect(rowDisabled('lane-done')).toBe(false);
    expect(rowDisabled('lane-todo')).toBe(true);
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(true);
  });

  /**
   * Regression: the preselect keyed on "exactly one column allowed", not on the
   * gate. On a two-column board a paused workflow's card in Doing has one
   * column open, so Done came pre-chosen and one tap away: the archive the hub
   * refuses, unchosen. Seen failing against that code: "Expected: false,
   * Received: true" on Done's selected state.
   */
  it('chooses nothing for a paused workflow task whose one open column is not a gate', async () => {
    seedWorkflowBoard({ state: 'paused', gate_target_id: null });
    const board = useBoardStore.getState().boardsByProjectId['project-1'];
    if (!board) throw new Error('board not seeded');
    useBoardStore.setState({
      boardsByProjectId: {
        'project-1': { ...board, columns: board.columns.filter((column) => column.id === 'lane-doing' || column.id === 'lane-done') },
      },
    });
    await renderMoveTaskScreen();

    expect(rowDisabled('lane-done')).toBe(false);
    expect(rowSelected('lane-done')).toBe(false);
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(true);
  });

  /**
   * Mutations seen failing: removing the `draft`/`done` early return, so a
   * finished workflow's task fell through to the To Do refusal and the To Do row
   * stayed disabled ("Expected: false, Received: true"), for both states; and
   * the To Do check ahead of the paused one, for `paused` (task #180 item 4).
   */
  it.each(['done', 'draft', 'paused'])('lets a %s workflow task go anywhere, To Do included', async (state) => {
    seedWorkflowBoard({ state }, 'lane-doing', false, true);
    await renderMoveTaskScreen();

    for (const columnId of ['lane-todo', 'lane-review', 'lane-done']) {
      expect(rowDisabled(columnId)).toBe(false);
    }
    // The current column is still not a target.
    expect(rowDisabled('lane-doing')).toBe(true);
  });

  /**
   * Task #182: a desktop before protocol 0.34.0 removes the card's worktree
   * without a question. Mutation seen failing: `desktopAsksBeforeDeletingWork`
   * always true ("Expected: true, Received: false" on To Do's disabled state).
   */
  it('refuses a paused workflow task To Do on a desktop that cannot ask first, and opens the rest', async () => {
    seedWorkflowBoard({ state: 'paused' });
    await renderMoveTaskScreen();

    expect(rowDisabled('lane-todo')).toBe(true);
    expect(rowDisabled('lane-review')).toBe(false);
    expect(rowDisabled('lane-done')).toBe(false);
  });

  /**
   * A state this app does not know reads as running (the protocol says so), the
   * strictest reading: a state a newer desktop adds must not unlock a card the
   * desktop still locks.
   */
  it('reads a workflow state it does not know as running, so the card stays locked', async () => {
    seedWorkflowBoard({ state: 'archived-by-a-newer-desktop', lock_reason: WORKFLOW_LOCK_REASON });
    await renderMoveTaskScreen();

    expect(rowDisabled('lane-todo')).toBe(true);
    expect(rowDisabled('lane-review')).toBe(true);
    expect(rowDisabled('lane-done')).toBe(true);
  });

  /**
   * Mutation seen failing: `if (!workflow) return false` in `workflowAllowsMove`
   * (the ordinary task refused everywhere): "Expected: false, Received: true"
   * on the first other column's disabled state.
   */
  it('leaves an ordinary task exactly as it was: every other column open, To Do included, nothing chosen', async () => {
    seedWorkflowBoard(null);
    await renderMoveTaskScreen();

    for (const columnId of ['lane-todo', 'lane-review', 'lane-done']) {
      expect(rowDisabled(columnId)).toBe(false);
    }
    expect(rowDisabled('lane-doing')).toBe(true);
    expect(screen.getByTestId('move-confirm').props.accessibilityState.disabled).toBe(true);
  });
});

/**
 * The iOS form-sheet fix (SheetScrollerSlot) works by owning the scroller's
 * layout slot (see the component's invariant comment); a future refactor
 * that unwraps the ScrollView from its slot would silently reopen the bug
 * the wrapper exists to fix, and nothing else here would notice. This locks
 * the WIRING (the slot actually sits between the Stack and the list), not
 * the slot's own structural behavior, which SheetScrollerSlot.test.tsx
 * already covers.
 */
describe('MoveTaskScreen scroller slot wiring', () => {
  beforeEach(() => {
    mockParams = { taskId: 'task-1', projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard();
  });

  it('renders the column list inside a SheetScrollerSlot', async () => {
    await renderMoveTaskScreen();

    const scroller = screen.getByTestId('move-target-list');
    const slotHost = nearestHostAncestor(scroller);

    expect(slotHost.props.collapsable).toBe(false);
    expect(StyleSheet.flatten(slotHost.props.style)).toMatchObject({ overflow: 'hidden' });
  });
});

/**
 * The column list's height cap is derived from the window, not fixed: a
 * fixed maxHeight: 420 shipped first and pushed the Move button off screen on
 * small phones with enough columns (the 2026-08-15 iOS tester recording).
 * These tests pin the WIRING (windowHeight + insets.bottom + the screen's own
 * budget reach the rendered style), not the derivation math itself, which is
 * pinned separately in tests/unit/sheetContentHeights.test.ts.
 */
describe('MoveTaskScreen column list height cap', () => {
  // A non-zero, non-default gesture-bar-shaped inset: with the safe-area
  // mock's default of 0, a screen that forgot to add insets.bottom would
  // pass every assertion below by coincidence.
  const BOTTOM_INSET = 34;
  const HISTORICAL_FIXED_CAP = 420; // the bug this module's derivation replaced

  beforeEach(() => {
    // Deliberately independent of the sibling describe above: do not rely on
    // whatever mockParams/store state its last test happened to leave behind.
    mockParams = { taskId: 'task-1', projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function mockWindowHeight(height: number): void {
    jest.spyOn(Dimensions, 'get').mockImplementation(() => ({ width: 400, height, scale: 2, fontScale: 1 }));
  }

  function renderWithInsets(): ReturnType<typeof render> {
    return render(
      <ThemeProvider>
        <SafeAreaProvider
          initialMetrics={{
            frame: { x: 0, y: 0, width: 400, height: 800 },
            insets: { top: 0, left: 0, right: 0, bottom: BOTTOM_INSET },
          }}
        >
          <MoveTaskScreen />
        </SafeAreaProvider>
      </ThemeProvider>,
    );
  }

  /** Mirrors exactly what MoveTaskScreen derives listMaxHeight from. */
  function expectedListMaxHeight(windowHeight: number): number {
    return clampSheetContentHeight({
      windowHeight,
      reservedHeight: MOVE_SHEET_RESERVED_HEIGHT + BOTTOM_INSET,
      floorHeight: LIST_FLOOR_HEIGHT,
    });
  }

  it('rests at the historical 420 ceiling on a tall window, unaligned (lists stay unaligned)', async () => {
    mockWindowHeight(1280);
    await renderWithInsets();

    const style = StyleSheet.flatten(screen.getByTestId('move-target-list').props.style);

    expect(expectedListMaxHeight(1280)).toBe(SHEET_CONTENT_CEILING);
    expect(style.maxHeight).toBe(SHEET_CONTENT_CEILING);
  });

  it('shrinks the list cap on a short window, strictly between the floor and the ceiling', async () => {
    mockWindowHeight(600);
    await renderWithInsets();

    const style = StyleSheet.flatten(screen.getByTestId('move-target-list').props.style);
    const expectedMaxHeight = expectedListMaxHeight(600);

    // Sanity: this window actually exercises the clamp, not either saturated end.
    expect(expectedMaxHeight).toBeGreaterThan(LIST_FLOOR_HEIGHT);
    expect(expectedMaxHeight).toBeLessThan(SHEET_CONTENT_CEILING);
    expect(expectedMaxHeight).not.toBe(HISTORICAL_FIXED_CAP);
    expect(style.maxHeight).toBe(expectedMaxHeight);
  });
});
