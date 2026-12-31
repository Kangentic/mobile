import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { BoardTaskWire, BoardTaskWorkflowWire, CapabilityVerb } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { Ban, Columns3Cog } from 'lucide-react-native';
import { CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError } from '@/channel';
import {
  AUTOMATIONS_PAUSE_FAILED_MESSAGE,
  AUTOMATIONS_RESUME_FAILED_MESSAGE,
  PAUSE_FAILED_MESSAGE,
  PAUSE_UNCONFIRMED_MESSAGE,
  TaskActionsScreen,
} from '@/screens/TaskActionsScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useResumeStore, type ResumeAttempt } from '@/state/resumeStore';
import { boardColumnFixture, boardTaskFixture, streamSnapshotFixture } from '@/devsupport/desktopFixtures';
import { WORKFLOW_LOCK_REASON, workflowWireFixture } from '../helpers/workflows';
import { getLucideGlyph } from '../helpers/lucideGlyphs';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockParams: { taskId?: string; projectId?: string } = { taskId: 'task-1', projectId: 'project-1' };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: mockReplace, back: mockBack, push: jest.fn() }),
}));

const mockOpenURL = jest.fn().mockResolvedValue(true);
jest.mock('expo-linking', () => ({
  openURL: (url: string) => mockOpenURL(url),
}));

const mockArchiveTask = jest.fn().mockResolvedValue(undefined);
const mockDeleteTaskFromBoard = jest.fn().mockResolvedValue(undefined);
const mockResumeTaskSession = jest.fn();
const mockPauseTaskSession = jest.fn();
const mockUpdateTaskFields = jest.fn().mockResolvedValue(undefined);
/** Mirrors PAUSE_WAIT_MS; the module is mocked whole, so the real constant is not there to import. */
const MOCK_PAUSE_WAIT_MS = 20_000;
jest.mock('@/connection/actions', () => ({
  archiveTask: (input: unknown) => mockArchiveTask(input),
  deleteTaskFromBoard: (input: unknown) => mockDeleteTaskFromBoard(input),
  updateTaskFields: (input: unknown) => mockUpdateTaskFields(input),
  resumeTaskSession: (taskId: string, projectId: string) => mockResumeTaskSession(taskId, projectId),
  pauseTaskSession: (taskId: string, projectId: string) => mockPauseTaskSession(taskId, projectId),
  // A getter: the factory is hoisted above the constant's initialization.
  get PAUSE_WAIT_MS() {
    return MOCK_PAUSE_WAIT_MS;
  },
}));

// The handled-error door: asserted with the rejected instance on failure and
// absent on success. The arrow forwards its arguments on purpose.
const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

// The cue a delete fires, recorded: a delete with no answer must read exactly
// as one with its answer, haptic included (task #188).
const mockTriggerHaptic = jest.fn();
jest.mock('@/lib/haptics', () => ({
  triggerHaptic: (cue: string) => mockTriggerHaptic(cue),
  useHaptics: () => (cue: string) => mockTriggerHaptic(cue),
}));

/** `withDoneColumn` decides whether Archive is even possible - it is a move into a done-role column. */
function seedBoard({
  withDoneColumn,
  task = {},
  taskOverride,
  pullRequestChecksOffered = false,
}: {
  withDoneColumn: boolean;
  task?: Partial<BoardTaskWire>;
  /** The desktop asks before a move deletes work (protocol 0.34.0). */
  pullRequestChecksOffered?: boolean;
  /**
   * A fully-built task stored as-is, bypassing the `boardTaskFixture` merge
   * below. `{ ...task }` spread over the fixture cannot produce a MISSING
   * key: an own `undefined` still leaves the key present, and an absent key
   * in `task` just falls through to the fixture's default. Needed only when
   * a caller has to `delete` a key first, the way the TaskCard test does.
   */
  taskOverride?: BoardTaskWire;
}): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [
          boardColumnFixture({ id: 'lane-todo', name: 'To Do', position: 0 }),
          ...(withDoneColumn ? [boardColumnFixture({ id: 'lane-done', name: 'Done', position: 1, role: 'done' })] : []),
        ],
        tasksById: {
          'task-1': taskOverride ?? boardTaskFixture({ id: 'task-1', title: 'Fix the login bug', swimlane_id: 'lane-todo', ...task }),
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

function renderTaskActions(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <TaskActionsScreen />
    </ThemeProvider>,
  );
}

describe('TaskActionsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { taskId: 'task-1', projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard({ withDoneColumn: true });
  });

  /**
   * Pause in the hub (protocol 0.18.0), gated on the board row's `pausable`,
   * the desktop's promise that `pause-session` takes its own Pause path. The
   * desktop answers on ACCEPT while the agent shuts down behind it, so the
   * sheet holds "Pausing agent..." until the row itself reads paused.
   */
  describe('Pause session', () => {
    function seedLiveSession(task: Partial<BoardTaskWire> = {}): void {
      seedBoard({ withDoneColumn: true, task: { session_id: 'sess-1', swimlane_id: 'lane-done', pausable: true, ...task } });
    }

    function pauseRow(): ReturnType<typeof screen.getByTestId> {
      return screen.getByTestId('task-action-pause');
    }

    async function tapPause(): Promise<void> {
      await act(async () => {
        await fireEvent.press(pauseRow());
      });
    }

    /** The desktop's paused row: no session, paused, nothing left to pause. */
    async function landPausedRow(): Promise<void> {
      await act(() => {
        useBoardStore.setState((state) => {
          const board = state.boardsByProjectId['project-1'];
          if (!board) return state;
          const task = board.tasksById['task-1'];
          if (!task) return state;
          return {
            boardsByProjectId: {
              ...state.boardsByProjectId,
              'project-1': { ...board, tasksById: { 'task-1': { ...task, session_id: null, paused: true, pausable: false } } },
            },
          };
        });
      });
    }

    it('is offered when the row says pausable', async () => {
      seedLiveSession();
      await renderTaskActions();

      expect(pauseRow()).toBeTruthy();
      expect(within(pauseRow()).getByText('Pause session')).toBeTruthy();
    });

    it.each([
      ['false (no live session)', false],
      ['null (a desktop older than 0.18.0)', null],
    ])('is not offered when pausable is %s', async (_description, pausable) => {
      seedLiveSession({ pausable });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-pause')).toBeNull();
    });

    it('is not offered when the row has no pausable key at all (an older desktop)', async () => {
      const olderRow = boardTaskFixture({ id: 'task-1', session_id: 'sess-1' });
      delete olderRow.pausable;
      seedBoard({ withDoneColumn: true, taskOverride: olderRow });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-pause')).toBeNull();
    });

    /**
     * Mutation seen failing: closing on the accept instead of on the row
     * (calling closeIfStillOpen in onPause's then): mockBack was called
     * before the paused row landed.
     */
    it('holds "Pausing agent..." with every row disabled, and closes only when the row reads paused', async () => {
      seedLiveSession();
      mockPauseTaskSession.mockResolvedValue({ kind: 'accepted' });
      await renderTaskActions();

      await tapPause();

      expect(mockPauseTaskSession).toHaveBeenCalledWith('task-1', 'project-1');
      expect(within(pauseRow()).getByText('Pausing agent...')).toBeTruthy();
      for (const testID of ['task-action-pause', 'task-action-move', 'task-action-edit', 'task-action-archive', 'task-action-delete']) {
        expect(screen.getByTestId(testID).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      }
      expect(mockBack).not.toHaveBeenCalled();

      await landPausedRow();

      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    /**
     * The Agents feed loads the sessions projection, which drops a paused
     * task that offers no Resume (one in Done). There the paused row never
     * arrives; the task leaves the store instead, and that settles it too.
     *
     * Mutation seen failing: settling on `taskPaused` alone (the sheet stayed
     * open on "Pausing agent..." after the row left).
     */
    it('closes when the task leaves the store, as the sessions projection drops a paused Done task', async () => {
      seedLiveSession();
      mockPauseTaskSession.mockResolvedValue({ kind: 'accepted' });
      await renderTaskActions();
      await tapPause();
      expect(mockBack).not.toHaveBeenCalled();

      await act(() => {
        useBoardStore.setState((state) => {
          const board = state.boardsByProjectId['project-1'];
          if (!board) return state;
          return { boardsByProjectId: { ...state.boardsByProjectId, 'project-1': { ...board, tasksById: {} } } };
        });
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it('stays open with the desktop\'s refusal text and gives the row back', async () => {
      seedLiveSession();
      mockPauseTaskSession.mockResolvedValue({ kind: 'refused', message: 'This task has no running session to pause.' });
      await renderTaskActions();

      await tapPause();

      expect(mockBack).not.toHaveBeenCalled();
      expect(screen.getByTestId('task-action-error').props.children).toBe('This task has no running session to pause.');
      expect(within(pauseRow()).getByText('Pause session')).toBeTruthy();
      expect(pauseRow().props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    });

    it('uses its generic line for a refusal with no text', async () => {
      seedLiveSession();
      mockPauseTaskSession.mockResolvedValue({ kind: 'refused', message: null });
      await renderTaskActions();

      await tapPause();

      expect(screen.getByTestId('task-action-error').props.children).toBe(PAUSE_FAILED_MESSAGE);
    });

    /**
     * A timed-out pause may still apply (the desktop waits for the task lock),
     * so the sheet keeps waiting on the row. Only once the bound from the tap
     * passes with no paused row does it give the row back, saying so without
     * calling it a failure.
     */
    it('keeps waiting through a timed-out pause, and says so when the bound passes with no paused row', async () => {
      jest.useFakeTimers();
      try {
        seedLiveSession();
        mockPauseTaskSession.mockResolvedValue({ kind: 'unconfirmed' });
        await renderTaskActions();
        await tapPause();

        expect(within(pauseRow()).getByText('Pausing agent...')).toBeTruthy();
        expect(screen.queryByTestId('task-action-error')).toBeNull();

        await act(() => {
          jest.advanceTimersByTime(MOCK_PAUSE_WAIT_MS);
        });

        expect(mockBack).not.toHaveBeenCalled();
        expect(screen.getByTestId('task-action-error').props.children).toBe(PAUSE_UNCONFIRMED_MESSAGE);
        expect(pauseRow().props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * The row is given back with "has not confirmed" so the user can try
     * again. The retry clears that line at once, holds "Pausing agent..."
     * again, and gets a FULL bound of its own: the effect's timer restarts
     * from the new tap, it does not resume the spent one.
     *
     * Mutation seen failing: dropping `setErrorMessage(null)` from onPause
     * (the "not confirmed" line stayed up beside "Pausing agent...").
     */
    it('clears the "not confirmed" line on a retry and waits a full bound again', async () => {
      jest.useFakeTimers();
      try {
        seedLiveSession();
        mockPauseTaskSession.mockResolvedValue({ kind: 'unconfirmed' });
        await renderTaskActions();
        await tapPause();
        await act(() => {
          jest.advanceTimersByTime(MOCK_PAUSE_WAIT_MS);
        });
        expect(screen.getByTestId('task-action-error').props.children).toBe(PAUSE_UNCONFIRMED_MESSAGE);

        await tapPause();

        expect(mockPauseTaskSession).toHaveBeenCalledTimes(2);
        expect(screen.queryByTestId('task-action-error')).toBeNull();
        expect(within(pauseRow()).getByText('Pausing agent...')).toBeTruthy();

        // Not yet a full bound from the retry: still waiting, no line.
        await act(() => {
          jest.advanceTimersByTime(MOCK_PAUSE_WAIT_MS - 1);
        });
        expect(screen.queryByTestId('task-action-error')).toBeNull();
        expect(within(pauseRow()).getByText('Pausing agent...')).toBeTruthy();

        await act(() => {
          jest.advanceTimersByTime(1);
        });
        expect(screen.getByTestId('task-action-error').props.children).toBe(PAUSE_UNCONFIRMED_MESSAGE);
        expect(mockBack).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * Pause needs the project to address the right desktop board, and the row
     * is offered from the task alone, so a route with a taskId and no
     * projectId must say so rather than send `undefined` as a project. The
     * mock RESOLVES an accepted outcome so a guard that went missing shows as
     * a call and a "Pausing agent..." row, not as a crash.
     *
     * Mutation seen failing: deleting the `!taskId || !projectId` guard in
     * onPause (the pause action was called with an undefined project).
     */
    it('says why and never calls the pause action when the route has no projectId', async () => {
      seedLiveSession();
      mockParams = { taskId: 'task-1' };
      mockPauseTaskSession.mockResolvedValue({ kind: 'accepted' });
      await renderTaskActions();
      expect(pauseRow()).toBeTruthy();

      await tapPause();

      expect(mockPauseTaskSession).not.toHaveBeenCalled();
      expect(screen.getByTestId('task-action-error').props.children).toBe('Cannot act on this task - close and reopen it');
      expect(within(pauseRow()).queryByText('Pausing agent...')).toBeNull();
      expect(within(pauseRow()).getByText('Pause session')).toBeTruthy();
      expect(mockBack).not.toHaveBeenCalled();
    });

    /**
     * The bound can give up on a pause the desktop still applies (it waits for
     * the task lock). When the paused row then lands, the "has not confirmed"
     * line is stale and goes, and the sheet stays open where the user is. Any
     * other line is not the paused row's to clear. The line is cleared, not
     * hidden, so a resume from the desktop afterwards cannot bring it back.
     *
     * Mutations seen failing: removing the clear on a paused row (the error
     * line was still shown after the row landed); hiding the line while the
     * row reads paused instead of clearing it (the line came back on the
     * resumed row).
     */
    it('retracts the "not confirmed" line, and stays open, when the paused row lands late', async () => {
      jest.useFakeTimers();
      try {
        seedLiveSession();
        mockPauseTaskSession.mockResolvedValue({ kind: 'unconfirmed' });
        await renderTaskActions();
        await tapPause();
        await act(() => {
          jest.advanceTimersByTime(MOCK_PAUSE_WAIT_MS);
        });
        expect(screen.getByTestId('task-action-error').props.children).toBe(PAUSE_UNCONFIRMED_MESSAGE);

        await landPausedRow();

        expect(screen.queryByTestId('task-action-error')).toBeNull();
        expect(mockBack).not.toHaveBeenCalled();

        // Resumed from the desktop: live again, pausable again.
        await act(() => {
          useBoardStore.setState((state) => {
            const board = state.boardsByProjectId['project-1'];
            if (!board) return state;
            const task = board.tasksById['task-1'];
            if (!task) return state;
            return {
              boardsByProjectId: {
                ...state.boardsByProjectId,
                'project-1': { ...board, tasksById: { 'task-1': { ...task, session_id: 'sess-2', paused: false, pausable: true } } },
              },
            };
          });
        });

        expect(within(pauseRow()).getByText('Pause session')).toBeTruthy();
        expect(screen.queryByTestId('task-action-error')).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it('leaves a different error line alone when a paused row lands', async () => {
      seedLiveSession();
      mockPauseTaskSession.mockResolvedValue({ kind: 'refused', message: 'This task has no running session to pause.' });
      await renderTaskActions();
      await tapPause();
      expect(screen.getByTestId('task-action-error').props.children).toBe('This task has no running session to pause.');

      await landPausedRow();

      expect(screen.getByTestId('task-action-error').props.children).toBe('This task has no running session to pause.');
    });
  });

  /**
   * Design review round 2, decision B: Resume in the hub for a paused card,
   * gated exactly as the session view's Resume is - on the board row's
   * `resumable` (protocol 0.16.0). The paused session here keeps its
   * `session_id` on the row (the idle-timeout suspend's shape), and the
   * snapshot carries the stream's copy of the flag.
   */
  describe('Resume session', () => {
    function seedPausedSession({ resumable }: { resumable: boolean }): void {
      seedBoard({ withDoneColumn: true, task: { session_id: 'sess-1', resumable } });
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot(
          'sess-1',
          'task-1',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'suspended', resumable }),
        );
    }

    /**
     * The long-press hub on the Agents feed's sessionless Paused card: a
     * desktop pause cleared `session_id`, so the board row is all there is.
     */
    it('is offered for a desktop-paused task with no session, from the board row alone', async () => {
      seedBoard({ withDoneColumn: true, task: { session_id: null, resumable: true } });
      await renderTaskActions();

      expect(screen.getByTestId('task-action-resume')).toBeTruthy();
    });

    it('is not offered while the desktop labels the paused task (its resume is already under way)', async () => {
      seedBoard({ withDoneColumn: true, task: { session_id: null, resumable: true, spawn_progress: 'Resuming session...' } });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-resume')).toBeNull();
    });

    beforeEach(() => {
      useActivityStore.getState().reset();
      useResumeStore.setState({ byTaskId: {} });
    });

    it('closes once the desktop accepts the resume', async () => {
      seedPausedSession({ resumable: true });
      mockResumeTaskSession.mockResolvedValue({ phase: 'resuming', startedAt: 0, origin: 'button' });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-resume'));
      });

      expect(mockResumeTaskSession).toHaveBeenCalledWith('task-1', 'project-1');
      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it('stays open with the desktop\'s refusal when the resume is refused', async () => {
      seedPausedSession({ resumable: true });
      mockResumeTaskSession.mockResolvedValue({ phase: 'failed', message: null });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-resume'));
      });

      expect(mockBack).not.toHaveBeenCalled();
      expect(screen.getByTestId('task-action-error').props.children).toBe('Session could not be resumed.');
    });

    it('stays open with the desktop\'s own refusal text when it sent one, not the generic line', async () => {
      seedPausedSession({ resumable: true });
      mockResumeTaskSession.mockResolvedValueOnce({ phase: 'failed', message: 'Cannot resume a task in To Do' });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-resume'));
      });

      expect(mockBack).not.toHaveBeenCalled();
      expect(screen.getByTestId('task-action-error').props.children).toBe('Cannot resume a task in To Do');
    });

    /**
     * The attempt is shared by every Resume surface, so a resume the session
     * view (or the header) started shows here too: the row takes no second tap.
     * Nothing is in flight in THIS sheet at mount, so the disable can only
     * come from the attempt's phase.
     */
    it('disables the row while an attempt is resuming, and takes no tap', async () => {
      seedPausedSession({ resumable: true });
      await renderTaskActions();
      expect(screen.getByTestId('task-action-resume').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));

      await act(() => {
        useResumeStore.getState().markResuming('task-1', 0, 'button');
      });

      expect(screen.getByTestId('task-action-resume').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      await fireEvent.press(screen.getByTestId('task-action-resume'));
      expect(mockResumeTaskSession).not.toHaveBeenCalled();
    });

    /**
     * The desktop's answer arrives after an await, and the user can swipe the
     * sheet away first. A late `router.back()` would pop whichever screen is
     * on top by then. The ACCEPTING shape is used on purpose: a refusal never
     * reaches the close, so it would pass whether or not the guard exists.
     */
    it('does not pop a screen underneath when the sheet is dismissed before the desktop accepts', async () => {
      seedPausedSession({ resumable: true });
      let resolveResume: (attempt: ResumeAttempt) => void = () => undefined;
      mockResumeTaskSession.mockReturnValueOnce(
        new Promise<ResumeAttempt>((resolve) => {
          resolveResume = resolve;
        }),
      );
      const { unmount } = await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-resume'));
      });
      expect(mockResumeTaskSession).toHaveBeenCalledTimes(1);

      await unmount();
      await act(async () => {
        resolveResume({ phase: 'resuming', startedAt: 0, origin: 'button' });
      });

      expect(mockBack).not.toHaveBeenCalled();
    });

    /**
     * The row is offered from the TASK id alone (the board lookup and the
     * resume gate never read the project), so a route that lost `projectId`
     * still draws it, and the press is the one place the missing context can
     * bite: resuming needs the project to address the right desktop board. It
     * must say so rather than send `undefined` as a project, or do nothing.
     * The mock RESOLVES an accepted attempt so that a guard that went missing
     * would show as a call and a close, not as a crash on an undefined return.
     */
    it('says why and never calls the resume action when the route has no projectId', async () => {
      seedPausedSession({ resumable: true });
      mockParams = { taskId: 'task-1' };
      mockResumeTaskSession.mockResolvedValue({ phase: 'resuming', startedAt: 0, origin: 'button' });
      await renderTaskActions();
      expect(screen.getByTestId('task-action-resume')).toBeTruthy();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-resume'));
      });

      expect(mockResumeTaskSession).not.toHaveBeenCalled();
      expect(screen.getByTestId('task-action-error').props.children).toBe('Cannot act on this task - close and reopen it');
      expect(mockBack).not.toHaveBeenCalled();
      // Nothing was started, so the row is not left locked behind an in-flight action.
      expect(screen.getByTestId('task-action-resume').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    });

    it('is not offered for a paused session the desktop does not mark resumable', async () => {
      seedPausedSession({ resumable: false });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-resume')).toBeNull();
    });

    it('is not offered for a task with no paused session', async () => {
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-resume')).toBeNull();
    });
  });

  describe('View pull request', () => {
    const linkedPr = {
      pr_number: 42,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/42',
      pr_state: 'open',
      pr_merge_readiness: 'conflicting',
    } satisfies Partial<BoardTaskWire>;

    it('is absent when the task has no linked PR', async () => {
      await renderTaskActions();
      expect(screen.queryByTestId('task-action-view-pr')).toBeNull();
    });

    it('opens the PR through the OS handler, so an installed GitHub app gets the handoff', async () => {
      seedBoard({ withDoneColumn: true, task: linkedPr });
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-view-pr'));

      // Assert the argument, not merely that it fired: a row wired to the
      // wrong task's URL would still "work" under a bare toHaveBeenCalled.
      expect(mockOpenURL).toHaveBeenCalledWith('https://github.com/Kangentic/kangentic-mobile/pull/42');
    });

    it('captions itself with the PR number and the same verdict word the card chip uses', async () => {
      seedBoard({ withDoneColumn: true, task: linkedPr });
      await renderTaskActions();

      expect(screen.getByText('#42 - conflicts')).toBeTruthy();
    });

    it('captions failing checks with the desktop two-word label, not plain open', async () => {
      // Before the `failing` row existed this caption read "#42 - open" for a
      // PR with red CI. The label is the desktop's own, two words.
      seedBoard({ withDoneColumn: true, task: { ...linkedPr, pr_merge_readiness: 'failing' } });
      await renderTaskActions();

      expect(screen.getByText('#42 - checks failing')).toBeTruthy();
    });

    it('captions an open PR whose wire omits the readiness field entirely as plain open', async () => {
      // `pr_merge_readiness` became OPTIONAL in protocol 0.13.1, so a desktop
      // may leave the key off rather than send null. `prStateSummary`'s only
      // production caller is this screen's caption, reading the field
      // straight off the stored BoardTaskWire, so an absent key must land
      // here as "no verdict" - the same as null - not as a mismatched
      // comparison. Mirrors the TaskCard test for the same key.
      //
      // The key is DELETED rather than left undefined on purpose: an own
      // `pr_merge_readiness: undefined` still leaves the key present, and
      // `boardTaskFixture` defaults the field to null.
      const task = boardTaskFixture({
        id: 'task-1',
        title: 'Fix the login bug',
        swimlane_id: 'lane-todo',
        pr_number: 42,
        pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/42',
        pr_state: 'open',
      });
      delete task.pr_merge_readiness;
      expect('pr_merge_readiness' in task).toBe(false);

      seedBoard({ withDoneColumn: true, taskOverride: task });
      await renderTaskActions();

      // Verified failing: resolving the absent-readiness arm of
      // `presentationForReadiness` to the `ready` entry instead of `undefined`
      // rendered "#42 - ready" and turned this red, which is what proves the
      // absent key actually reaches the caption rather than being
      // normalised somewhere on the way in.
      expect(screen.getByText('#42 - open')).toBeTruthy();
    });

    it('captions a merged PR without leaking its stale verdict', async () => {
      seedBoard({
        withDoneColumn: true,
        task: { ...linkedPr, pr_state: 'merged', pr_merge_readiness: 'ready' },
      });
      await renderTaskActions();

      expect(screen.getByText('#42 - merged')).toBeTruthy();
    });

    it('drops the number rather than captioning "#null" when a PR was linked before number tracking', async () => {
      seedBoard({ withDoneColumn: true, task: { ...linkedPr, pr_number: null } });
      await renderTaskActions();

      expect(screen.getByText('conflicts')).toBeTruthy();
    });

    it('accepts an uppercase scheme, which is case-insensitive, without lowercasing the path', async () => {
      seedBoard({
        withDoneColumn: true,
        task: { ...linkedPr, pr_url: 'HTTPS://github.com/Kangentic/Kangentic-Mobile/pull/42' },
      });
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-view-pr'));

      expect(mockOpenURL).toHaveBeenCalledWith('HTTPS://github.com/Kangentic/Kangentic-Mobile/pull/42');
    });

    it('keeps the sheet open with the reason when the OS refuses to open the pull request', async () => {
      // The `.catch` on `Linking.openURL` had no test at all - the mock was a
      // permanent `mockResolvedValue(true)`, never made to reject. This row keeps
      // a plain Error's text, unlike the rows that ask the desktop: the reason
      // is the OS link opener's (task #197).
      seedBoard({ withDoneColumn: true, task: linkedPr });
      mockOpenURL.mockRejectedValueOnce(new Error('No app can handle this link'));
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-view-pr'));
      });

      expect(screen.getByText('No app can handle this link')).toBeTruthy();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it.each([
      ['javascript:alert(1)'],
      ['http://github.com/Kangentic/kangentic-mobile/pull/42'],
      ['not a url at all'],
      ['https://'],
      [' https://github.com/x/y/pull/1'],
    ])('refuses to render a row for %s rather than handing it to the opener', async (prUrl) => {
      seedBoard({ withDoneColumn: true, task: { ...linkedPr, pr_url: prUrl } });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-view-pr')).toBeNull();
      expect(mockOpenURL).not.toHaveBeenCalled();
    });
  });

  /**
   * A task's links (protocol 0.28.0). One https link opens in place, as View pull
   * request does; several open the Artifacts sheet by replacing this one.
   * Non-https links are left out, since the phone hands only https to the OS.
   */
  describe('Task links', () => {
    const FIGMA = { url: 'https://www.figma.com/file/abc', name: 'Checkout design' };
    const DOCS = { url: 'https://claude.ai/chat/xyz', name: 'Plan' };

    /**
     * Mutation seen failing: the single-link branch rendering nothing (the
     * `artifactLinks.length === 1` arm removed).
     */
    it('shows one row, named for the link with its host, for a single https artifact', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [FIGMA] } });
      await renderTaskActions();

      const row = screen.getByTestId('task-action-artifact');
      expect(within(row).getByText('Checkout design')).toBeTruthy();
      expect(within(row).getByText('figma.com')).toBeTruthy();
      expect(screen.queryByTestId('task-action-artifacts')).toBeNull();
    });

    /**
     * Decision A1 (task #184): the one link's row wears its tool's logo, as
     * the card's pill does. Mutation seen failing: the row handing the logo no
     * platform ("Unable to find an element with testID:
     * task-action-artifact-logo-mark").
     */
    it('wears the link\'s tool logo on the one-link row', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [{ url: 'https://www.figma.com/design/AbC123xyz/Checkout', name: 'Checkout design' }] } });
      await renderTaskActions();

      expect(within(screen.getByTestId('task-action-artifact')).getByTestId('task-action-artifact-logo-mark')).toBeTruthy();
    });

    /** Mutation seen failing: onOpenOnlyArtifact opening nothing (mockOpenURL never called). */
    it('opens the link in the OS handler when pressed', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [FIGMA] } });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-artifact'));
      });

      expect(mockOpenURL).toHaveBeenCalledWith('https://www.figma.com/file/abc');
      expect(screen.queryByTestId('task-action-error')).toBeNull();
      expect(mockReportHandledError).not.toHaveBeenCalledWith('task-artifact-open', expect.anything());
    });

    /**
     * Mutation seen failing: the catch removed from onOpenOnlyArtifact (no
     * error line), and the door call removed (the refusal never reported).
     */
    it('says "Could not open the link", reports it, and stays open when the OS refuses it', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [FIGMA] } });
      const refusal = new Error('No app can handle this link');
      mockOpenURL.mockRejectedValueOnce(refusal);
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-artifact'));
      });

      expect(screen.getByTestId('task-action-error')).toHaveTextContent('Could not open the link');
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReportHandledError).toHaveBeenCalledWith('task-artifact-open', refusal);
    });

    /** Mutation seen failing: the several-links arm replaced by the single-link arm (testID task-action-artifact where -artifacts was expected). */
    it('shows one Artifacts row captioned with every name for several links', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [FIGMA, DOCS] } });
      await renderTaskActions();

      const row = screen.getByTestId('task-action-artifacts');
      expect(within(row).getByText('Artifacts')).toBeTruthy();
      expect(within(row).getByText('Checkout design, Plan')).toBeTruthy();
      expect(screen.queryByTestId('task-action-artifact')).toBeNull();
    });

    /** Mutation seen failing: router.replace swapped for router.push in onOpenArtifacts. */
    it('replaces the hub with the Artifacts sheet for several links, opening nothing itself', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [FIGMA, DOCS] } });
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-artifacts'));

      expect(mockReplace).toHaveBeenCalledWith({ pathname: '/task-artifacts', params: { taskId: 'task-1' } });
      expect(mockOpenURL).not.toHaveBeenCalled();
    });

    /** Mutation seen failing: openableArtifacts passing every link through (the http row appeared). */
    it('leaves out a link that is not https, so a task whose only link is http shows neither row', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [{ url: 'http://example.com/page', name: 'Insecure' }] } });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-artifact')).toBeNull();
      expect(screen.queryByTestId('task-action-artifacts')).toBeNull();
    });

    it('counts only the https links: an http link beside one https link leaves the single-link row', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [FIGMA, { url: 'http://example.com/page', name: 'Insecure' }] } });
      await renderTaskActions();

      expect(screen.getByTestId('task-action-artifact')).toBeTruthy();
      expect(screen.queryByTestId('task-action-artifacts')).toBeNull();
    });

    it.each([
      ['an empty list', []],
      ['null (a desktop older than 0.28.0)', null],
    ])('shows neither row for %s', async (_description, artifacts) => {
      seedBoard({ withDoneColumn: true, task: { artifacts } });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-artifact')).toBeNull();
      expect(screen.queryByTestId('task-action-artifacts')).toBeNull();
    });
  });

  /**
   * A task's issues (protocol 0.35.0, task #185 decision B1), after its
   * artifacts as on the desktop's menu (`IssueKebabItems`): one opens in
   * place, several open the Issues sheet by replacing this one. No Link issue
   * and no Edit issues: the phone cannot change a task's issues.
   */
  describe('Task issues', () => {
    const GITHUB_ISSUE = { url: 'https://github.com/acme/app/issues/212', tracker: 'github', display_id: '#212', title: 'Sign-in drops the return path' };
    const LINEAR_ISSUE = { url: 'https://linear.app/acme/issue/ENG-48/x', tracker: 'linear', display_id: 'ENG-48', title: 'Keep the return path through SSO' };

    /** Mutation seen failing: the one-issue row labelled by the title rather than "Open issue #212". */
    it('shows one issue as "Open issue #212", its title the caption and its tracker\'s logo the glyph', async () => {
      seedBoard({ withDoneColumn: true, task: { issue_links: [GITHUB_ISSUE] } });
      await renderTaskActions();

      const row = screen.getByTestId('task-action-issue');
      expect(within(row).getByText('Open issue #212')).toBeTruthy();
      expect(within(row).getByText('Sign-in drops the return path')).toBeTruthy();
      expect(within(row).getByTestId('task-action-issue-logo-mark')).toBeTruthy();
      expect(row.props.accessibilityRole).toBe('link');
      expect(screen.queryByTestId('task-action-issues')).toBeNull();
    });

    it('shows an issue with no title by its id alone, with no caption', async () => {
      seedBoard({ withDoneColumn: true, task: { issue_links: [{ ...GITHUB_ISSUE, title: null }] } });
      await renderTaskActions();

      expect(screen.getByTestId('task-action-issue')).toHaveTextContent('Open issue #212', { exact: true });
    });

    /** Mutation seen failing: onOpenOnlyIssue opening nothing (mockOpenURL never called). */
    it('opens the one issue in the OS handler when pressed, reporting nothing', async () => {
      seedBoard({ withDoneColumn: true, task: { issue_links: [GITHUB_ISSUE] } });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-issue'));
      });

      expect(mockOpenURL).toHaveBeenCalledWith('https://github.com/acme/app/issues/212');
      expect(screen.queryByTestId('task-action-error')).toBeNull();
      expect(mockReportHandledError).not.toHaveBeenCalled();
    });

    /** Mutation seen failing: the site reported as `task-artifact-open`. */
    it('says "Could not open the link" and reports it as an issue open when the OS refuses it', async () => {
      seedBoard({ withDoneColumn: true, task: { issue_links: [GITHUB_ISSUE] } });
      const refusal = new Error('No app can handle this link');
      mockOpenURL.mockRejectedValueOnce(refusal);
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-issue'));
      });

      expect(screen.getByTestId('task-action-error')).toHaveTextContent('Could not open the link');
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReportHandledError).toHaveBeenCalledWith('task-issue-open', refusal);
    });

    it('shows one Issues row captioned with every id for several, which replaces the hub with their sheet', async () => {
      seedBoard({ withDoneColumn: true, task: { issue_links: [GITHUB_ISSUE, LINEAR_ISSUE] } });
      await renderTaskActions();

      const row = screen.getByTestId('task-action-issues');
      expect(within(row).getByText('Issues')).toBeTruthy();
      expect(within(row).getByText('#212, ENG-48')).toBeTruthy();
      expect(screen.queryByTestId('task-action-issue')).toBeNull();

      await fireEvent.press(row);

      expect(mockReplace).toHaveBeenCalledWith({ pathname: '/task-issues', params: { taskId: 'task-1' } });
      expect(mockOpenURL).not.toHaveBeenCalled();
    });

    /** Mutation seen failing: the issue rows rendered ahead of the artifact rows. */
    it('sits right after the artifacts, as on the desktop\'s menu', async () => {
      seedBoard({ withDoneColumn: true, task: { artifacts: [{ url: 'https://www.figma.com/file/abc', name: 'Checkout design' }], issue_links: [GITHUB_ISSUE] } });
      await renderTaskActions();

      const renderOrder = screen.container.queryAll(() => true);
      const indexOf = (testID: string): number => renderOrder.indexOf(screen.getByTestId(testID));
      expect(indexOf('task-action-artifact')).toBeLessThan(indexOf('task-action-issue'));
    });

    it('keeps the row when the desktop hides issue pills on cards, as it keeps the other links', async () => {
      seedBoard({ withDoneColumn: true, task: { issue_links: [GITHUB_ISSUE] } });
      useBoardStore.setState((state) => ({
        boardsByProjectId: { 'project-1': { ...state.boardsByProjectId['project-1'], showTaskIssues: false } },
      }));
      await renderTaskActions();

      expect(screen.getByTestId('task-action-issue')).toBeTruthy();
    });

    it('leaves out an issue whose link is not https', async () => {
      seedBoard({ withDoneColumn: true, task: { issue_links: [{ ...GITHUB_ISSUE, url: 'http://github.com/acme/app/issues/212' }] } });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-issue')).toBeNull();
      expect(screen.queryByTestId('task-action-issues')).toBeNull();
    });

    it.each([
      ['an empty list', []],
      ['null', null],
    ])('shows neither row for %s', async (_description, issueLinks) => {
      seedBoard({ withDoneColumn: true, task: { issue_links: issueLinks } });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-issue')).toBeNull();
      expect(screen.queryByTestId('task-action-issues')).toBeNull();
    });

    it('shows neither row for a desktop older than protocol 0.35.0, which sends no field', async () => {
      const task = boardTaskFixture({ id: 'task-1', title: 'Fix the login bug', swimlane_id: 'lane-todo' });
      delete task.issue_links;
      seedBoard({ withDoneColumn: true, taskOverride: task });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-issue')).toBeNull();
      expect(screen.queryByTestId('task-action-issues')).toBeNull();
    });
  });

  /**
   * A workflow task (protocol 0.21.0, design screens 3 to 5). The workflow's
   * HOME project is deliberately not the board's here ('project-home' against
   * the route's 'project-1'), because a workflow can span boards and the view
   * has to ask the project that holds it.
   */
  describe('Workflow tasks', () => {
    const HOME_PROJECT_ID = 'project-home';

    function seedWorkflowTask({
      workflow = {},
      withDoneColumn = true,
      task = {},
      pullRequestChecksOffered = false,
    }: {
      workflow?: Partial<BoardTaskWorkflowWire>;
      withDoneColumn?: boolean;
      task?: Partial<BoardTaskWire>;
      pullRequestChecksOffered?: boolean;
    } = {}): void {
      seedBoard({
        withDoneColumn,
        pullRequestChecksOffered,
        task: { workflow: workflowWireFixture({ id: 'workflow-9', project_id: HOME_PROJECT_ID, ...workflow }), ...task },
      });
    }

    function disabledOf(testID: string): boolean {
      return screen.getByTestId(testID).props.accessibilityState.disabled as boolean;
    }

    beforeEach(() => {
      useActivityStore.getState().reset();
      useResumeStore.setState({ byTaskId: {} });
    });

    it('offers View workflow for a workflow task and not for an ordinary one', async () => {
      await renderTaskActions();
      expect(screen.queryByTestId('task-action-view-workflow')).toBeNull();
      await screen.unmount();

      seedWorkflowTask();
      await renderTaskActions();
      expect(within(screen.getByTestId('task-action-view-workflow')).getByText('View workflow')).toBeTruthy();
    });

    /**
     * Mutation seen failing: sending the route's `projectId` instead of the
     * workflow's home project in `onViewWorkflow` (the board's project is the
     * wrong one to ask for a workflow that sits on another board): the replace
     * carried "project-1" where "project-home" was expected (toHaveBeenCalledWith
     * diff on `params.projectId`).
     */
    it('replaces itself with the workflow view, asked of the workflow\'s home project', async () => {
      seedWorkflowTask();
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-view-workflow'));

      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/workflow',
        params: { workflowId: 'workflow-9', projectId: HOME_PROJECT_ID },
      });
    });

    /**
     * Mutations seen failing: dropping `!moveAvailable` from Move's disabled
     * (the locked card's row stayed enabled: "Expected: true, Received: false");
     * and disabling Move for every workflow task with `workflow !== null` in its
     * place (the gated card lost its way out: "Expected: false, Received: true").
     */
    it('disables Move for a running card the workflow locks, and takes no tap on it', async () => {
      seedWorkflowTask({ workflow: { state: 'running', lock_reason: WORKFLOW_LOCK_REASON, gate_target_id: null } });
      await renderTaskActions();

      expect(disabledOf('task-action-move')).toBe(true);
      await fireEvent.press(screen.getByTestId('task-action-move'));
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('keeps Move for a card waiting at a human gate, and for a paused workflow\'s card', async () => {
      seedWorkflowTask({ workflow: { state: 'running', gate_target_id: 'lane-done' } });
      await renderTaskActions();
      expect(disabledOf('task-action-move')).toBe(false);
      await fireEvent.press(screen.getByTestId('task-action-move'));
      expect(mockReplace).toHaveBeenCalledWith({ pathname: '/move-task', params: { taskId: 'task-1', projectId: 'project-1' } });
      await screen.unmount();

      seedWorkflowTask({ workflow: { state: 'paused' } });
      await renderTaskActions();
      expect(disabledOf('task-action-move')).toBe(false);
    });

    /**
     * Task #182: To Do is this board's only other column, and a desktop before
     * protocol 0.34.0 cannot ask before the move deletes the card's work, so
     * the Move sheet would have nothing to pick. Mutation seen failing:
     * `desktopAsksBeforeDeletingWork` always true ("Expected: true, Received: false").
     */
    it.each([
      ['disables', 'cannot ask first', false, true],
      ['keeps', 'asks first', true, false],
    ])("%s Move for a paused workflow's card with only To Do to go to, on a desktop that %s", async (_verb, _label, offered, disabled) => {
      seedWorkflowTask({
        workflow: { state: 'paused' },
        withDoneColumn: false,
        task: { swimlane_id: 'lane-doing' },
        pullRequestChecksOffered: offered,
      });
      await renderTaskActions();

      expect(disabledOf('task-action-move')).toBe(disabled);
    });

    /**
     * Desktop v0.55.0: a stopped card is the owner's to move, to any column but
     * To Do, even when the desktop names no next column for it (a board with no
     * Done). Mutation seen failing: deleting the stopped-card branch in
     * `workflowAllowsMove` left only the (null) gate, so the hub disabled Move
     * ("Expected: false, Received: true").
     */
    it('keeps Move for a stopped card on a v0.55.0 desktop that names no next column, and keeps Archive off', async () => {
      seedWorkflowTask({ workflow: { state: 'running', lock_reason: null, gate_target_id: null, automations_pausable: false } });
      await renderTaskActions();

      expect(disabledOf('task-action-move')).toBe(false);
      expect(disabledOf('task-action-archive')).toBe(true);
    });

    /**
     * Kangentic #923: a held card (its own automations paused) moves by hand
     * while its workflow runs on a desktop before v0.55.0, so the row the
     * locked card above loses comes back, and Archive still stays off. That
     * desktop sends no lock for one.
     */
    it('enables Move for a held card of a running workflow, and keeps Archive off', async () => {
      seedWorkflowTask({ workflow: { state: 'running', lock_reason: null, gate_target_id: null }, task: { automations_disabled: true } });
      await renderTaskActions();

      expect(disabledOf('task-action-move')).toBe(false);
      expect(disabledOf('task-action-archive')).toBe(true);
    });

    /**
     * Archive takes a task out of its workflow, which only the desktop can do,
     * so it is off for every state. The Done column IS there, so the workflow
     * is the only possible reason; a paused one is the case the desktop would
     * itself accept as a plain move into Done.
     *
     * Mutation seen failing: dropping `archiveBlockedByWorkflow` from Archive's
     * disabled, which left all four states' rows enabled ("Expected: true,
     * Received: false").
     */
    it.each(['running', 'paused', 'draft', 'done'])('disables Archive for a %s workflow task even with a Done column', async (state) => {
      seedWorkflowTask({ workflow: { state }, withDoneColumn: true });
      await renderTaskActions();

      expect(disabledOf('task-action-archive')).toBe(true);
      expect(screen.queryByText('No Done column on this board')).toBeNull();
      await fireEvent.press(screen.getByTestId('task-action-archive'));
      expect(mockArchiveTask).not.toHaveBeenCalled();
    });

    /**
     * The "No Done column" caption blames the board, which is wrong for a
     * workflow task that could not archive anywhere.
     *
     * Mutation seen failing: dropping `|| archiveBlockedByWorkflow` from the
     * caption's condition: a workflow task on a board with no Done column was
     * captioned "No Done column on this board" (the Text node came back from
     * `queryByText` where null was expected).
     */
    it('does not blame the board for a workflow task\'s disabled Archive', async () => {
      seedWorkflowTask({ withDoneColumn: false });
      await renderTaskActions();

      expect(disabledOf('task-action-archive')).toBe(true);
      expect(screen.queryByText('No Done column on this board')).toBeNull();
    });

    /**
     * A paused workflow refuses to resume one of its tasks, so the hub does not
     * offer Resume (the session panel offers View workflow there instead).
     *
     * Mutation seen failing: `offered: resumeOffered` in `useResumeOffer`
     * (without `&& pausedWorkflow === null`): the Resume row was offered for the
     * paused workflow's task (`queryByTestId` returned the "Resume session" row
     * where null was expected).
     */
    it('offers no Resume for a resumable paused task whose workflow is paused', async () => {
      seedWorkflowTask({ workflow: { state: 'paused' }, task: { session_id: null, resumable: true, paused: true } });
      await renderTaskActions();

      expect(screen.queryByTestId('task-action-resume')).toBeNull();
    });

    // The control for the test above: the very same row, with only the workflow's state changed.
    it('still offers Resume for the same paused task when its workflow runs', async () => {
      seedWorkflowTask({ workflow: { state: 'running' }, task: { session_id: null, resumable: true, paused: true } });
      await renderTaskActions();

      expect(screen.getByTestId('task-action-resume')).toBeTruthy();
    });

    /**
     * Kangentic #923: the workflow's Pause and Resume leave a held task's agent
     * alone, so Resume workflow would never resume this one, and the desktop's
     * own resume path has no workflow check. A held task keeps its Resume
     * session. Seen failing before `!held` joined useResumeOffer's
     * paused-workflow branch: the Resume row was missing (Unable to find an
     * element with testID: task-action-resume).
     */
    it('offers Resume for a held paused task even when its workflow is paused', async () => {
      seedWorkflowTask({ workflow: { state: 'paused' }, task: { session_id: null, resumable: true, paused: true, automations_disabled: true } });
      await renderTaskActions();

      expect(screen.getByTestId('task-action-resume')).toBeTruthy();
    });
  });

  /**
   * The column automations switch (protocol 0.22.0), the desktop card menu's
   * Pause/Resume automations (renamed in kangentic #923), written through
   * `update_task`. Left out rather than disabled where it cannot work: a
   * desktop older than the switch, whose row cannot say which way it is set,
   * and an un-held workflow task on a desktop that does not send
   * `automations_pausable: true` (protocol 0.25.0), which refuses to hold one.
   * A held workflow task keeps the row, since no desktop refuses a resume.
   */
  describe('Automations switch', () => {
    const AUTOMATIONS_ROW = 'task-action-automations';
    /** Any sentence the desktop refuses with; the sheet shows it as given. */
    const DESKTOP_REFUSAL = 'automationsDisabled must be true or false.';

    /** What the store's optimistic edit does to the row while the write is in flight. */
    function patchTaskRow(patch: Partial<BoardTaskWire>): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        const task = board?.tasksById['task-1'];
        if (!board || !task) return state;
        return {
          boardsByProjectId: {
            ...state.boardsByProjectId,
            'project-1': { ...board, tasksById: { ...board.tasksById, 'task-1': { ...task, ...patch } } },
          },
        };
      });
    }

    it('offers "Pause automations" with the desktop\'s Ban glyph while automations run', async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: false } });
      await renderTaskActions();

      const row = screen.getByTestId(AUTOMATIONS_ROW);
      expect(row).toHaveTextContent('Pause automations');
      expect(getLucideGlyph(row, Ban)).toBeTruthy();
    });

    it('offers "Resume automations" with the desktop\'s Columns3Cog glyph on a held task', async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: true } });
      await renderTaskActions();

      const row = screen.getByTestId(AUTOMATIONS_ROW);
      expect(row).toHaveTextContent('Resume automations');
      expect(getLucideGlyph(row, Columns3Cog)).toBeTruthy();
    });

    it('leaves the row out against a desktop older than the switch, whose row reads null', async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: null } });
      await renderTaskActions();

      expect(screen.queryByTestId(AUTOMATIONS_ROW)).toBeNull();
    });

    it('leaves the row out when the row carries no automations key at all', async () => {
      const taskWithoutKey = boardTaskFixture({ id: 'task-1', title: 'Fix the login bug', swimlane_id: 'lane-todo' });
      delete taskWithoutKey.automations_disabled;
      seedBoard({ withDoneColumn: true, taskOverride: taskWithoutKey });
      await renderTaskActions();

      expect(screen.queryByTestId(AUTOMATIONS_ROW)).toBeNull();
    });

    /**
     * Kangentic #923 (protocol 0.25.0): on a desktop that honours it, the
     * switch is a workflow task's own hold, offered directly above View
     * workflow as the desktop's menu puts it before Open workflow. Mutation
     * seen failing: restoring `workflow === null &&` to automationsOffered left
     * the row out ("Unable to find an element with testID").
     */
    it('offers the switch on a workflow task whose desktop honours it, directly above View workflow', async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: false, workflow: workflowWireFixture({ automations_pausable: true }) } });
      await renderTaskActions();

      expect(screen.getByTestId(AUTOMATIONS_ROW)).toHaveTextContent('Pause automations');
      const rowOrder = screen.getAllByRole('button').map((row) => row.props.testID as string);
      expect(rowOrder.indexOf(AUTOMATIONS_ROW)).toBeGreaterThan(-1);
      expect(rowOrder.indexOf('task-action-view-workflow')).toBe(rowOrder.indexOf(AUTOMATIONS_ROW) + 1);
    });

    /**
     * A desktop older than `automations_pausable` refuses to hold a workflow
     * task, so the row it would refuse is not offered. Mutation seen failing:
     * dropping the `automations_pausable === true` clause offered it on both.
     */
    it.each([
      ['absent', workflowWireFixture()],
      ['null', workflowWireFixture({ automations_pausable: null })],
      ['false', workflowWireFixture({ automations_pausable: false })],
    ])('leaves the row out for a workflow task when automations_pausable is %s', async (_label, workflow) => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: false, workflow } });
      await renderTaskActions();

      expect(screen.queryByTestId(AUTOMATIONS_ROW)).toBeNull();
      expect(screen.getByTestId('task-action-view-workflow')).toBeTruthy();
    });

    /**
     * A held workflow card keeps the row whatever `automations_pausable` says,
     * including a desktop that never sends it (absent) or sends null: no
     * desktop refuses a resume. Mutation seen failing: narrowing the clause to
     * `|| (automationsDisabled === true && workflow.automations_pausable === false)`
     * left the row out for both ("Unable to find an element with testID:
     * task-action-automations").
     */
    it.each([
      ['absent', workflowWireFixture()],
      ['null', workflowWireFixture({ automations_pausable: null })],
    ])('offers "Resume automations" on a held workflow card when automations_pausable is %s', async (_label, workflow) => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: true, workflow } });
      await renderTaskActions();

      const row = screen.getByTestId(AUTOMATIONS_ROW);
      expect(row).toHaveTextContent('Resume automations');
      expect(getLucideGlyph(row, Columns3Cog)).toBeTruthy();
    });

    it('releases a held workflow task with automationsDisabled false', async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: true, workflow: workflowWireFixture({ automations_pausable: true }) } });
      await renderTaskActions();

      expect(screen.getByTestId(AUTOMATIONS_ROW)).toHaveTextContent('Resume automations');
      await act(async () => {
        await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
      });
      expect(mockUpdateTaskFields).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: false });
    });

    /**
     * Task #146: desktop v0.55.0 sends `automations_pausable: false` on every
     * running or paused workflow row, yet a hold can still sit on one (its
     * migration cleared holds only outside Done), and it never refuses a
     * resume. Its menu keeps the row for a held card (`offersAutomationsSwitch`:
     * held, or not in a running or paused workflow), so the phone does too.
     */
    describe('a held workflow card on a v0.55.0 desktop', () => {
      function seedHeldWorkflowCard(): void {
        seedBoard({
          withDoneColumn: true,
          task: { automations_disabled: true, workflow: workflowWireFixture({ state: 'running', automations_pausable: false }) },
        });
      }

      /**
       * Mutation seen failing: dropping `|| automationsDisabled === true` from
       * automationsOffered left the row out ("Unable to find an element with
       * testID: task-action-automations").
       */
      it('offers "Resume automations" directly above View workflow, and releases the hold', async () => {
        seedHeldWorkflowCard();
        await renderTaskActions();

        const row = screen.getByTestId(AUTOMATIONS_ROW);
        expect(row).toHaveTextContent('Resume automations');
        expect(getLucideGlyph(row, Columns3Cog)).toBeTruthy();
        const rowOrder = screen.getAllByRole('button').map((button) => button.props.testID as string);
        expect(rowOrder.indexOf('task-action-view-workflow')).toBe(rowOrder.indexOf(AUTOMATIONS_ROW) + 1);

        await act(async () => {
          await fireEvent.press(row);
        });
        expect(mockUpdateTaskFields).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: false });
        expect(mockBack).toHaveBeenCalled();
      });

      /**
       * Design decision A1: the optimistic flip to `false` takes the card out
       * of the rule above, and the row stays where it was tapped, dimmed with
       * its label, until the sheet closes. Mutation seen failing: rendering the
       * row on `automationsOffered` alone removed it mid-write ("Unable to find
       * an element with testID: task-action-automations").
       */
      it('keeps the row, with its label and disabled, while the resume is in flight', async () => {
        seedHeldWorkflowCard();
        mockUpdateTaskFields.mockImplementationOnce(() => {
          patchTaskRow({ automations_disabled: false });
          return new Promise<void>(() => undefined);
        });
        await renderTaskActions();

        await act(async () => {
          await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
        });

        const row = screen.getByTestId(AUTOMATIONS_ROW);
        expect(row).toHaveTextContent('Resume automations');
        expect(getLucideGlyph(row, Columns3Cog)).toBeTruthy();
        expect(row.props.accessibilityState.disabled).toBe(true);
        expect(mockBack).not.toHaveBeenCalled();
      });

      /**
       * A paused workflow offers Resume session only while its task is held
       * (`useResumeOffer`), so the optimistic flip of `automations_disabled`
       * would drop that row from above the tapped row mid-write. Mutation seen
       * failing: rendering the row on `resumeOffer.offered` instead of
       * `resumeRowShown` removed it after the tap ("Unable to find an element
       * with testID: task-action-resume").
       */
      it('keeps the Resume session row, disabled and in place, while the resume is in flight', async () => {
        seedBoard({
          withDoneColumn: true,
          task: {
            session_id: null,
            resumable: true,
            paused: true,
            automations_disabled: true,
            workflow: workflowWireFixture({
              id: 'workflow-9',
              state: 'paused',
              automations_pausable: false,
            }),
          },
        });
        mockUpdateTaskFields.mockImplementationOnce(() => {
          patchTaskRow({ automations_disabled: false });
          return new Promise<void>(() => undefined);
        });
        await renderTaskActions();

        expect(screen.getByTestId('task-action-resume')).toBeTruthy();
        const rowOrderBefore = screen.getAllByRole('button').map((button) => button.props.testID as string);

        await act(async () => {
          await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
        });

        const resumeRow = screen.getByTestId('task-action-resume');
        expect(resumeRow.props.accessibilityState.disabled).toBe(true);
        expect(screen.getByTestId(AUTOMATIONS_ROW)).toHaveTextContent('Resume automations');
        const rowOrderAfter = screen.getAllByRole('button').map((button) => button.props.testID as string);
        expect(rowOrderAfter).toEqual(rowOrderBefore);
        expect(rowOrderAfter.indexOf('task-action-resume')).toBeLessThan(rowOrderAfter.indexOf(AUTOMATIONS_ROW));
      });

      it("offers the row again with the desktop's own sentence when it refuses", async () => {
        seedHeldWorkflowCard();
        const refusal = new CapabilityError('board-tool-write', DESKTOP_REFUSAL);
        mockUpdateTaskFields.mockRejectedValueOnce(refusal);
        await renderTaskActions();

        await act(async () => {
          await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
        });

        expect(mockReportHandledError).toHaveBeenCalledWith('task-automations', refusal);
        expect(screen.getByTestId('task-action-error')).toHaveTextContent(DESKTOP_REFUSAL);
        expect(mockBack).not.toHaveBeenCalled();
        const row = screen.getByTestId(AUTOMATIONS_ROW);
        expect(row).toHaveTextContent('Resume automations');
        expect(row.props.accessibilityState.disabled).toBe(false);
      });
    });

    it('holds a task through update_task and closes once the desktop accepts', async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: false } });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
      });

      expect(mockUpdateTaskFields).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: true });
      expect(mockBack).toHaveBeenCalled();
      expect(mockReportHandledError).not.toHaveBeenCalled();
    });

    it('releases a held task with automationsDisabled false', async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: true } });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
      });

      expect(mockUpdateTaskFields).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1', automationsDisabled: false });
      expect(mockBack).toHaveBeenCalled();
    });

    /**
     * The store flips the row at once, so without the held target the label
     * would turn into "Resume automations" under the finger that just tapped
     * "Pause automations", while the sheet waits on the desktop.
     */
    it('keeps the tapped label, with every row disabled, while the write is in flight', async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: false } });
      mockUpdateTaskFields.mockImplementationOnce(() => {
        patchTaskRow({ automations_disabled: true });
        return new Promise<void>(() => undefined);
      });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
      });

      const row = screen.getByTestId(AUTOMATIONS_ROW);
      expect(row).toHaveTextContent('Pause automations');
      expect(getLucideGlyph(row, Ban)).toBeTruthy();
      expect(row.props.accessibilityState.disabled).toBe(true);
      expect(screen.getByTestId('task-action-move').props.accessibilityState.disabled).toBe(true);
      expect(mockBack).not.toHaveBeenCalled();
    });

    it("stays open with the desktop's own sentence when it refuses, and offers the row again", async () => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: false } });
      const refusal = new CapabilityError('board-tool-write', DESKTOP_REFUSAL);
      mockUpdateTaskFields.mockRejectedValueOnce(refusal);
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
      });

      expect(mockReportHandledError).toHaveBeenCalledWith('task-automations', refusal);
      expect(screen.getByTestId('task-action-error')).toHaveTextContent(DESKTOP_REFUSAL);
      expect(mockBack).not.toHaveBeenCalled();
      const row = screen.getByTestId(AUTOMATIONS_ROW);
      expect(row).toHaveTextContent('Pause automations');
      expect(row.props.accessibilityState.disabled).toBe(false);
    });

    /**
     * Design decision A1 (task #133): the desktop's own failure words, one per
     * direction, with the phone's hint. Mutation seen failing: swapping the two
     * lines in onToggleAutomations' fallback read the wrong line in both rows.
     */
    it.each([
      ['pausing', false, AUTOMATIONS_PAUSE_FAILED_MESSAGE],
      ['resuming', true, AUTOMATIONS_RESUME_FAILED_MESSAGE],
    ])('names the direction when %s fails with no reason', async (_label, automationsDisabled, expectedLine) => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: automationsDisabled } });
      mockUpdateTaskFields.mockRejectedValueOnce('no reason');
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
      });

      expect(screen.getByTestId('task-action-error')).toHaveTextContent(expectedLine);
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockReportHandledError).toHaveBeenCalledWith('task-automations', 'no reason');
    });

    /**
     * Task #197. Seen failing against the code before it: the sheet stayed open
     * on the timeout, showing `Capability request "board-tool-write" timed out`.
     * Mutation seen failing: clearing the write target before the close, which
     * relabelled the row.
     */
    it.each([
      ['pausing', false, 'Pause automations'],
      ['resuming', true, 'Resume automations'],
    ])('closes when %s gets no answer, with the tapped label kept, and still reports it', async (_label, automationsDisabled, rowLabel) => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: automationsDisabled } });
      const timeout = new CapabilityTimeoutError('board-tool-write');
      // What the real action leaves on a timeout: the flip, which the next board decides.
      mockUpdateTaskFields.mockImplementationOnce(() => {
        patchTaskRow({ automations_disabled: !automationsDisabled });
        return Promise.reject(timeout);
      });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId(AUTOMATIONS_ROW));
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('task-action-error')).toBeNull();
      expect(screen.queryByText(/timed out/)).toBeNull();
      // The row must not relabel itself as the sheet slides away.
      expect(screen.getByTestId(AUTOMATIONS_ROW)).toHaveTextContent(rowLabel);
      expect(mockReportHandledError).toHaveBeenCalledTimes(1);
      expect(mockReportHandledError).toHaveBeenCalledWith('task-automations', timeout);
    });
  });

  /**
   * Task #197: one rule for a failure's text. The desktop's own sentence is
   * shown; an error the phone made itself was written for a log, so its action's
   * fixed line is shown instead. Seen failing against the code before it: each
   * row showed "Relay socket closed (1006)".
   */
  describe('a lost connection', () => {
    const LOG_TEXT = 'Relay socket closed (1006)';

    async function press(testID: string): Promise<void> {
      await act(async () => {
        await fireEvent.press(screen.getByTestId(testID));
      });
    }

    it('shows Archive\'s fixed line, and stays open', async () => {
      mockArchiveTask.mockRejectedValueOnce(new ChannelDisconnectedError(LOG_TEXT));
      await renderTaskActions();
      await press('task-action-archive');

      expect(screen.getByTestId('task-action-error')).toHaveTextContent('Archive failed - check the connection');
      expect(screen.queryByText(LOG_TEXT)).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('shows Delete\'s fixed line in the question, and stays open', async () => {
      mockDeleteTaskFromBoard.mockRejectedValueOnce(new ChannelDisconnectedError(LOG_TEXT));
      await renderTaskActions();
      await press('task-action-delete');
      await press('task-action-delete-confirm');

      expect(screen.getByTestId('task-action-delete-ask-error')).toHaveTextContent('Delete failed - check the connection');
      expect(screen.queryByText(LOG_TEXT)).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it.each([
      ['pause', false, AUTOMATIONS_PAUSE_FAILED_MESSAGE],
      ['resume', true, AUTOMATIONS_RESUME_FAILED_MESSAGE],
    ])('shows the fixed line for a failed automations %s, and stays open', async (_label, automationsDisabled, expectedLine) => {
      seedBoard({ withDoneColumn: true, task: { automations_disabled: automationsDisabled } });
      mockUpdateTaskFields.mockRejectedValueOnce(new ChannelDisconnectedError(LOG_TEXT));
      await renderTaskActions();
      await press('task-action-automations');

      expect(screen.getByTestId('task-action-error')).toHaveTextContent(expectedLine);
      expect(screen.queryByText(LOG_TEXT)).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();
    });
  });

  it('titles itself with the task and offers the full lifecycle', async () => {
    await renderTaskActions();
    expect(screen.getByText('Fix the login bug')).toBeTruthy();
    expect(screen.getByTestId('task-action-move')).toBeTruthy();
    expect(screen.getByTestId('task-action-edit')).toBeTruthy();
    expect(screen.getByTestId('task-action-archive')).toBeTruthy();
    expect(screen.getByTestId('task-action-delete')).toBeTruthy();
  });

  /**
   * Regression cover for task #113 change 3: the long-press hub's rows were
   * bare text on the sheet, a menu rather than a set of buttons
   * (ui-conventions.md, visible tap targets). Each one sits on the shared
   * raised sheet-row surface, whatever its role.
   */
  it.each(['task-action-move', 'task-action-edit', 'task-action-archive', 'task-action-delete'])(
    'draws %s on a raised row with a hairline outline',
    async (testID) => {
      await renderTaskActions();

      const rowSurface = StyleSheet.flatten(screen.getByTestId(testID).props.style as StyleProp<ViewStyle>) as ViewStyle;
      expect(rowSurface.backgroundColor).toBe(darkTerminalTheme.colors.surfaceRaised);
      expect(rowSurface.borderColor).toBe(darkTerminalTheme.colors.border);
      expect(rowSurface.borderWidth).toBe(StyleSheet.hairlineWidth);
    },
  );

  /**
   * REPLACE, not push: dismissing the sheet these open should return to the
   * board, not to a menu the user has already finished with.
   */
  it('replaces itself with the move and edit sheets rather than stacking on them', async () => {
    await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-move'));
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/move-task',
      params: { taskId: 'task-1', projectId: 'project-1' },
    });

    await fireEvent.press(screen.getByTestId('task-action-edit'));
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/edit-task',
      params: { taskId: 'task-1', projectId: 'project-1' },
    });
  });

  it('archives and dismisses', async () => {
    await renderTaskActions();
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-archive'));
    });
    expect(mockArchiveTask).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1' });
    expect(mockBack).toHaveBeenCalled();
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  /**
   * Archive and Delete close the sheet only after an await, and the user can
   * swipe the sheet away while the request is in flight. A late `router.back()`
   * would then pop whatever screen is on top by then, so it fires only while
   * the sheet is still mounted.
   */
  it('does not pop a screen underneath when the sheet is dismissed before an archive resolves', async () => {
    let resolveArchive: () => void = () => undefined;
    mockArchiveTask.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveArchive = resolve;
      }),
    );
    const { unmount } = await renderTaskActions();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-archive'));
    });
    expect(mockArchiveTask).toHaveBeenCalledTimes(1);

    await unmount();
    await act(async () => {
      resolveArchive();
    });

    expect(mockBack).not.toHaveBeenCalled();
  });

  /**
   * Task #197: an archive with no answer is not shown as a failure. The board is
   * read again and says where the card is. Seen failing against the code before
   * it: the sheet stayed open on `Capability request "move-task" timed out`.
   */
  it('closes the sheet when the archive gets no answer, showing no line, and still reports it', async () => {
    const timeout = new CapabilityTimeoutError('move-task');
    mockArchiveTask.mockRejectedValueOnce(timeout);
    await renderTaskActions();
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-archive'));
    });

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('task-action-error')).toBeNull();
    expect(screen.queryByText(/timed out/)).toBeNull();
    expect(mockReportHandledError).toHaveBeenCalledTimes(1);
    expect(mockReportHandledError).toHaveBeenCalledWith('task-archive', timeout);
  });

  /** The timeout's close goes through closeIfStillOpen too. Mutation seen failing: a bare `router.back()` in that branch. */
  it('does not pop a screen underneath when the sheet is dismissed before an unanswered archive times out', async () => {
    let rejectArchive: (error: Error) => void = () => undefined;
    mockArchiveTask.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectArchive = reject;
      }),
    );
    const { unmount } = await renderTaskActions();
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-archive'));
    });

    await unmount();
    await act(async () => {
      rejectArchive(new CapabilityTimeoutError('move-task'));
    });

    expect(mockBack).not.toHaveBeenCalled();
  });

  /** Task #197, the switch's counterpart of the archive's. Mutation seen failing: a bare `router.back()` in that branch. */
  it('does not pop a screen underneath when the sheet is dismissed before an unanswered automations switch times out', async () => {
    seedBoard({ withDoneColumn: true, task: { automations_disabled: false } });
    let rejectSwitch: (error: Error) => void = () => undefined;
    mockUpdateTaskFields.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectSwitch = reject;
      }),
    );
    const { unmount } = await renderTaskActions();
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-automations'));
    });
    expect(mockUpdateTaskFields).toHaveBeenCalledTimes(1);

    const timeout = new CapabilityTimeoutError('board-tool-write');
    await unmount();
    await act(async () => {
      rejectSwitch(timeout);
    });

    expect(mockReportHandledError).toHaveBeenCalledWith('task-automations', timeout);
    expect(mockBack).not.toHaveBeenCalled();
  });

  /** Task #180 item 2, protocol 0.34.0: the desktop refuses an archive that would delete work. */
  describe('an archive that would delete work', () => {
    const refusal = (): CapabilityError =>
      new CapabilityError('move-task', 'This task has unsaved work.', 'unsaved-work', { uncommittedFileCount: 3, unpushedCommitCount: 2 });

    async function pressArchive(): Promise<void> {
      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-archive'));
      });
    }

    it('asks, and archives only once the person agrees', async () => {
      mockArchiveTask.mockRejectedValueOnce(refusal());
      await renderTaskActions();
      await pressArchive();

      const ask = within(screen.getByTestId('task-action-archive-ask'));
      expect(ask.getByText('Move to Done?')).toBeTruthy();
      expect(ask.getByText('Fix the login bug')).toBeTruthy();
      // Done keeps the branch, so its commits are never mentioned.
      expect(ask.getByText('3 uncommitted files')).toBeTruthy();
      expect(ask.getByText('Branch and history')).toBeTruthy();
      expect(screen.queryByTestId('task-action-edit')).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-archive-confirm'));
      });
      expect(mockArchiveTask).toHaveBeenLastCalledWith({ projectId: 'project-1', taskId: 'task-1', confirmUnsavedWork: true });
      expect(mockBack).toHaveBeenCalledTimes(1);
      // A refusal that asks is an answer, not a failure.
      expect(mockReportHandledError).not.toHaveBeenCalled();
    });

    it('goes back to its rows on Cancel, with nothing archived', async () => {
      mockArchiveTask.mockRejectedValueOnce(refusal());
      await renderTaskActions();
      await pressArchive();
      await fireEvent.press(screen.getByTestId('task-action-archive-cancel'));

      expect(screen.getByTestId('task-action-edit')).toBeTruthy();
      expect(mockArchiveTask).toHaveBeenCalledTimes(1);
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('dims Move when the phone loses move-task while it asks', async () => {
      mockArchiveTask.mockRejectedValueOnce(refusal());
      await renderTaskActions();
      await pressArchive();
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: ['read-board'] });
      });

      expect(screen.getByTestId('task-action-archive-confirm')).toBeDisabled();
      expect(screen.getByTestId('task-action-archive-cancel')).not.toBeDisabled();
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined });
      });
    });
  });

  it('does not pop a screen underneath when the sheet is dismissed before a delete resolves', async () => {
    let resolveDelete: () => void = () => undefined;
    mockDeleteTaskFromBoard.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveDelete = resolve;
      }),
    );
    const { unmount } = await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-delete'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
    });
    expect(mockDeleteTaskFromBoard).toHaveBeenCalledTimes(1);

    await unmount();
    await act(async () => {
      resolveDelete();
    });

    expect(mockBack).not.toHaveBeenCalled();
  });

  /** Archive is a move into the done column, so a board without one cannot offer it. */
  it('disables archive on a board with no done column, and says why', async () => {
    seedBoard({ withDoneColumn: false });
    await renderTaskActions();
    expect(screen.getByTestId('task-action-archive').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText('No Done column on this board')).toBeTruthy();
  });

  /** Delete also kills the task's live desktop session, so one tap must never fire it. */
  it('asks before it deletes, naming the task and what goes, and nothing kept', async () => {
    await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-delete'));
    expect(mockDeleteTaskFromBoard).not.toHaveBeenCalled();
    const ask = within(screen.getByTestId('task-action-delete-ask'));
    expect(ask.getByText('Delete task?')).toBeTruthy();
    expect(ask.getByText('Fix the login bug')).toBeTruthy();
    expect(ask.getByText('Deleted')).toBeTruthy();
    expect(ask.getByText('Task, history and any unsaved work')).toBeTruthy();
    expect(ask.queryByText('Kept')).toBeNull();
    // The question takes the sheet over: no row is left to press behind it.
    expect(screen.queryByTestId('task-action-edit')).toBeNull();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
    });
    expect(mockDeleteTaskFromBoard).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1' });
    expect(mockBack).toHaveBeenCalled();
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  it('goes back to its rows on Cancel, with nothing deleted', async () => {
    await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-delete'));
    await fireEvent.press(screen.getByTestId('task-action-delete-cancel'));

    expect(screen.getByTestId('task-action-edit')).toBeTruthy();
    expect(screen.queryByTestId('task-action-delete-ask')).toBeNull();
    expect(mockDeleteTaskFromBoard).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  /**
   * The safe button is the LAST thing in the sheet, where the Delete row was
   * the last row, so a double tap on that row lands on Cancel. Mutation seen
   * failing: the two buttons swapped in `UnsavedWorkAsk`.
   */
  it('puts Cancel at the bottom of the sheet', async () => {
    await renderTaskActions();
    await fireEvent.press(screen.getByTestId('task-action-delete'));

    const buttons = within(screen.getByTestId('task-action-delete-ask')).getAllByRole('button');
    expect(buttons.map((button) => button.props.testID as string)).toEqual(['task-action-delete-confirm', 'task-action-delete-cancel']);
  });

  /**
   * The delete takes the row off the board as it is sent, so the question holds
   * the name itself. Mutation seen failing: the ask reading the live row's
   * title ("Unable to find an element with text: Fix the login bug").
   */
  it('keeps naming the task while the delete is in flight and its row is already gone', async () => {
    mockDeleteTaskFromBoard.mockImplementationOnce(() => {
      useBoardStore.getState().applyOptimisticRemoval({ projectId: 'project-1', taskId: 'task-1' });
      return new Promise<void>(() => undefined);
    });
    await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-delete'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
    });

    expect(screen.getByText('Fix the login bug')).toBeTruthy();
    expect(screen.getByTestId('task-action-delete-confirm').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('task-action-delete-cancel').props.accessibilityState.disabled).toBe(true);
  });

  it('keeps the question up with the reason when the desktop refuses the delete, and reports it', async () => {
    const failure = new CapabilityError('board-tool-write', 'The desktop refused');
    mockDeleteTaskFromBoard.mockRejectedValueOnce(failure);
    await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-delete'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
    });

    expect(mockReportHandledError).toHaveBeenCalledWith('task-delete', failure);
    expect(within(screen.getByTestId('task-action-delete-ask')).getByText('The desktop refused')).toBeTruthy();
    expect(screen.getByTestId('task-action-delete-confirm').props.accessibilityState.disabled).toBe(false);
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockTriggerHaptic).not.toHaveBeenCalledWith('destructiveConfirmed');
  });

  /**
   * Task #188 (Sentry MOBILE-S, then MOBILE-R): a delete with no answer is
   * taken as done. The sheet closes as a delete with its answer does, and the
   * next board brings the card back if the desktop kept it. Showing the raw
   * timeout with the sheet still open invited the second Delete the desktop
   * refused as not found.
   *
   * Mutation seen failing: the timeout branch removed from onDelete's catch
   * (mockBack never called, and the raw timeout shown as the ask's error).
   */
  it('closes the sheet when the delete gets no answer, as a delete with its answer does, and still reports it', async () => {
    const timeout = new CapabilityTimeoutError('board-tool-write');
    mockDeleteTaskFromBoard.mockRejectedValueOnce(timeout);
    await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-delete'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
    });

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockTriggerHaptic).toHaveBeenCalledWith('destructiveConfirmed');
    expect(screen.queryByTestId('task-action-delete-ask-error')).toBeNull();
    expect(screen.queryByText(/timed out/)).toBeNull();
    expect(mockReportHandledError).toHaveBeenCalledTimes(1);
    expect(mockReportHandledError).toHaveBeenCalledWith('task-delete', timeout);
  });

  /** The timeout's close goes through closeIfStillOpen too, never a bare back(). */
  it('does not pop a screen underneath when the sheet is dismissed before an unanswered delete times out', async () => {
    let rejectDelete: (error: Error) => void = () => undefined;
    mockDeleteTaskFromBoard.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectDelete = reject;
      }),
    );
    const { unmount } = await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-delete'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
    });

    await unmount();
    await act(async () => {
      rejectDelete(new CapabilityTimeoutError('board-tool-write'));
    });

    expect(mockBack).not.toHaveBeenCalled();
  });

  /**
   * The question must NOT expire on a clock.
   *
   * The two-tap confirm before it used to relax after ten seconds, and the E2E
   * flow caught it the only way it could: Maestro spent 14.8s between the two
   * tap gestures (6.2s of that waiting for the view hierarchy to settle), so
   * the confirm tap landed on a row that had quietly disarmed and merely
   * re-armed it. No delete_task ever reached the desktop and the sheet showed
   * no reason. A person who stops to read what goes hits the same wall.
   */
  it('still deletes long after it asked, with no confirmation deadline', async () => {
    jest.useFakeTimers();
    try {
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-delete'));
      expect(screen.getByTestId('task-action-delete-confirm')).toBeTruthy();

      // Well past both the removed 10s window and any successor to it.
      await act(() => {
        jest.advanceTimersByTime(120_000);
      });
      expect(screen.getByTestId('task-action-delete-confirm')).toBeTruthy();
      expect(screen.queryByTestId('task-action-delete')).toBeNull();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
      });
      expect(mockDeleteTaskFromBoard).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1' });
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * A destructive row that no-ops in silence is its own defect: the user
   * cannot tell a refusal from a broken app. Route params should always be
   * there, so this is a defect path - which is exactly why it must speak.
   */
  it('says why instead of doing nothing when the route params are missing', async () => {
    mockParams = {};
    await renderTaskActions();

    await fireEvent.press(screen.getByTestId('task-action-delete'));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
    });

    expect(mockDeleteTaskFromBoard).not.toHaveBeenCalled();
    expect(screen.getByTestId('task-action-delete-ask-error')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  /**
   * A finished task (design item 3): its row is in the project's archive, not
   * on the board, and its hub is the desktop's ArchivedTaskContextMenu. The
   * hub used to look on the boards alone, so it was titled "Task" and offered
   * Edit and Archive on a task that was already archived.
   */
  describe('a finished task', () => {
    const FINISHED_TITLE = 'Add pagination to the orders endpoint';

    /** On a board of To Do and Done alone, so To Do is the one column it can go to. */
    function seedFinished(overrides: Partial<BoardTaskWire> = {}, pullRequestChecksOffered = true): void {
      mockParams = { taskId: 'task-9', projectId: 'project-1' };
      seedBoard({ withDoneColumn: true, pullRequestChecksOffered });
      useBoardStore.getState().applyArchivedPage(
        {
          projectId: 'project-1',
          archivedTasks: [
            boardTaskFixture({
              id: 'task-9',
              title: FINISHED_TITLE,
              swimlane_id: 'lane-done',
              archived_at: '2026-12-01T10:00:00.000Z',
              paused: true,
              pausable: true,
              automations_disabled: false,
              artifacts: [{ url: 'https://www.figma.com/design/x', name: 'Orders design' }],
              ...overrides,
            }),
          ],
          archivedTotalCount: 1,
          summariesByTaskId: {},
        },
        { append: false },
      );
    }

    /** Mutation seen failing: `useLiveOrArchivedTask` reading the live boards alone ("Unable to find an element with text"). */
    it('is named, and offers only what a finished task can do', async () => {
      seedFinished({ pr_number: 41, pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/41', pr_state: 'merged' });
      await renderTaskActions();

      expect(screen.getByText(FINISHED_TITLE)).toBeTruthy();
      const rows = within(screen.getByTestId('task-actions-sheet'))
        .getAllByRole('button')
        .map((row) => row.props.testID as string);
      expect(rows).toEqual([
        'task-action-view-conversation',
        'task-action-view-pr',
        'task-action-move',
        'task-action-delete',
      ]);
      expect(screen.getByText('#41 - merged')).toBeTruthy();
    });

    it('offers no Issues row, as it offers no Artifacts row', async () => {
      seedFinished({
        issue_links: [
          { url: 'https://github.com/acme/app/issues/212', tracker: 'github', display_id: '#212', title: null },
          { url: 'https://github.com/acme/app/issues/213', tracker: 'github', display_id: '#213', title: null },
        ],
      });
      await renderTaskActions();

      expect(screen.getByText(FINISHED_TITLE)).toBeTruthy();
      expect(screen.queryByTestId('task-action-issues')).toBeNull();
      expect(screen.queryByTestId('task-action-issue')).toBeNull();
    });

    it('opens its conversation in place of the sheet', async () => {
      seedFinished();
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-view-conversation'));

      expect(mockReplace).toHaveBeenCalledWith({ pathname: '/completed-task', params: { taskId: 'task-9', projectId: 'project-1' } });
    });

    it('opens the Move sheet, which is how it leaves Done', async () => {
      seedFinished();
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-move'));

      expect(mockReplace).toHaveBeenCalledWith({ pathname: '/move-task', params: { taskId: 'task-9', projectId: 'project-1' } });
    });

    /**
     * Task #182: a desktop before protocol 0.34.0 cannot ask before To Do
     * deletes the branch, and To Do is the only column here, so the Move sheet
     * would have nothing to pick. Mutation seen failing: the hub asking the rule
     * for workflow tasks alone ("Expected: true, Received: false").
     */
    it('disables Move when the one column left is To Do and the desktop cannot ask first', async () => {
      seedFinished({}, false);
      await renderTaskActions();

      expect(screen.getByTestId('task-action-move').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByTestId('task-action-move'));
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('asks before it deletes one too', async () => {
      seedFinished();
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-delete'));
      expect(within(screen.getByTestId('task-action-delete-ask')).getByText(FINISHED_TITLE)).toBeTruthy();
      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
      });

      expect(mockDeleteTaskFromBoard).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-9' });
    });

    it('dims View conversation on a phone without read-stream', async () => {
      seedFinished();
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'move-task', 'board-tool-write'] });
      await renderTaskActions();

      expect(screen.getByTestId('task-action-view-conversation').props.accessibilityState.disabled).toBe(true);
      expect(screen.getByTestId('task-action-move').props.accessibilityState.disabled).toBe(false);
      await act(() => {
        useBoardStore.setState({ grantedCapabilities: undefined });
      });
    });
  });

  it('keeps the sheet open with the reason when the desktop refuses an archive, and reports it', async () => {
    const failure = new CapabilityError('move-task', 'The desktop refused');
    mockArchiveTask.mockRejectedValueOnce(failure);
    await renderTaskActions();
    await act(async () => {
      await fireEvent.press(screen.getByTestId('task-action-archive'));
    });
    expect(mockReportHandledError).toHaveBeenCalledWith('task-archive', failure);
    expect(screen.getByText('The desktop refused')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  /**
   * Protocol 0.33.0: the desktop can narrow a phone's grant. Each row that
   * needs a verb the phone lacks stays in place, dimmed and inert, and nothing
   * says why (design A). Rows that need no verb stay live.
   */
  describe('a phone narrowed by the desktop', () => {
    const EVERY_VERB: CapabilityVerb[] = [
      'read-board',
      'read-stream',
      'read-diff',
      'send-user-message',
      'move-task',
      'answer-permission-prompt',
      'interactive-terminal',
      'board-tool-read',
      'board-tool-write',
      'register-push',
      'start-session',
      'pause-session',
      'command-terminal',
      'upload-attachment',
    ];

    function grantEverythingExcept(verb: CapabilityVerb): void {
      useBoardStore.setState({ grantedCapabilities: EVERY_VERB.filter((granted) => granted !== verb) });
    }

    function rowOpacity(testID: string): number | undefined {
      return (StyleSheet.flatten(screen.getByTestId(testID).props.style as StyleProp<ViewStyle>) as ViewStyle).opacity;
    }

    beforeEach(() => {
      useActivityStore.getState().reset();
      useResumeStore.setState({ byTaskId: {} });
    });

    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    const ROWS_BY_VERB: { verb: CapabilityVerb; rowIds: string[]; seed: () => void }[] = [
      { verb: 'move-task', rowIds: ['task-action-move', 'task-action-archive'], seed: () => seedBoard({ withDoneColumn: true }) },
      { verb: 'start-session', rowIds: ['task-action-resume'], seed: () => seedBoard({ withDoneColumn: true, task: { session_id: null, resumable: true } }) },
      {
        verb: 'pause-session',
        rowIds: ['task-action-pause'],
        seed: () => seedBoard({ withDoneColumn: true, task: { session_id: 'sess-1', swimlane_id: 'lane-done', pausable: true } }),
      },
      {
        verb: 'board-tool-write',
        rowIds: ['task-action-edit', 'task-action-delete', 'task-action-automations'],
        seed: () => seedBoard({ withDoneColumn: true, task: { automations_disabled: false } }),
      },
      {
        verb: 'board-tool-read',
        rowIds: ['task-action-view-workflow'],
        seed: () => seedBoard({ withDoneColumn: true, task: { workflow: workflowWireFixture({ id: 'workflow-9', project_id: 'project-home' }) } }),
      },
    ];

    it.each(ROWS_BY_VERB)('dims $rowIds without $verb, and a press does nothing', async ({ verb, rowIds, seed }) => {
      seed();
      grantEverythingExcept(verb);
      await renderTaskActions();

      for (const testID of rowIds) {
        expect(screen.getByTestId(testID).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
        expect(rowOpacity(testID)).toBe(0.4);
        await fireEvent.press(screen.getByTestId(testID));
      }
      expect(mockArchiveTask).not.toHaveBeenCalled();
      expect(mockDeleteTaskFromBoard).not.toHaveBeenCalled();
      expect(mockResumeTaskSession).not.toHaveBeenCalled();
      expect(mockPauseTaskSession).not.toHaveBeenCalled();
      expect(mockUpdateTaskFields).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('leaves a row live when its verb is granted', async () => {
      seedBoard({ withDoneColumn: true });
      grantEverythingExcept('board-tool-write');
      await renderTaskActions();

      expect(screen.getByTestId('task-action-move').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
      expect(rowOpacity('task-action-move')).toBe(1);
    });

    it('keeps View pull request live whatever the grant', async () => {
      seedBoard({
        withDoneColumn: true,
        task: { pr_number: 42, pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/42', pr_state: 'open', pr_merge_readiness: 'conflicting' },
      });
      useBoardStore.setState({ grantedCapabilities: ['read-board'] });
      await renderTaskActions();

      expect(screen.getByTestId('task-action-view-pr').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
      await fireEvent.press(screen.getByTestId('task-action-view-pr'));
      expect(mockOpenURL).toHaveBeenCalledWith('https://github.com/Kangentic/kangentic-mobile/pull/42');
    });

    it('shows no error line when the desktop refuses Archive as not-granted', async () => {
      mockArchiveTask.mockRejectedValueOnce(new CapabilityError('move-task', 'This phone may not do that', 'not-granted'));
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-archive'));
      });

      expect(mockArchiveTask).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('task-action-error')).toBeNull();
      expect(screen.queryByText('This phone may not do that')).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('shows no error line when the desktop refuses Delete as not-granted', async () => {
      mockDeleteTaskFromBoard.mockRejectedValueOnce(new CapabilityError('board-tool-write', 'This phone may not do that', 'not-granted'));
      await renderTaskActions();

      await fireEvent.press(screen.getByTestId('task-action-delete'));
      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-delete-confirm'));
      });

      expect(mockDeleteTaskFromBoard).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('task-action-delete-ask-error')).toBeNull();
      expect(screen.queryByText('This phone may not do that')).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('shows no error line when the desktop refuses a Resume as not-granted', async () => {
      seedBoard({ withDoneColumn: true, task: { session_id: null, resumable: true } });
      mockResumeTaskSession.mockResolvedValue({ phase: 'not-granted' });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-resume'));
      });

      expect(mockResumeTaskSession).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('task-action-error')).toBeNull();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('shows no error line when the desktop refuses a Pause as not-granted', async () => {
      seedBoard({ withDoneColumn: true, task: { session_id: 'sess-1', swimlane_id: 'lane-done', pausable: true } });
      mockPauseTaskSession.mockResolvedValue({ kind: 'not-granted' });
      await renderTaskActions();

      await act(async () => {
        await fireEvent.press(screen.getByTestId('task-action-pause'));
      });

      expect(mockPauseTaskSession).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('task-action-error')).toBeNull();
      expect(within(screen.getByTestId('task-action-pause')).getByText('Pause session')).toBeTruthy();
    });
  });
});
