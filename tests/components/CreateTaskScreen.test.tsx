import React from 'react';
import { Dimensions, StyleSheet, type ColorValue, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { BoardTaskWire } from '@kangentic/protocol';
import { CapabilityError, CapabilityTimeoutError } from '@/channel';
import { ThemeProvider } from '@/components';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { CreateTaskScreen } from '@/screens/CreateTaskScreen';
import { useAttachmentStore, type PickedAttachment } from '@/state/attachmentStore';
import { useBoardStore } from '@/state/boardStore';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import {
  alignHeightToTextLineGrid,
  ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT,
  clampSheetContentHeight,
  CREATE_SHEET_RESERVED_HEIGHT,
  DESCRIPTION_FLOOR_HEIGHT,
  DESCRIPTION_FLOOR_WITH_ATTACHMENTS_HEIGHT,
  SHEET_KEYBOARD_ALLOWANCE,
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
const mockPush = jest.fn();
let mockParams: { projectId?: string } = { projectId: 'project-1' };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: jest.fn(), back: mockBack, push: mockPush }),
}));

const mockCreateTask = jest.fn().mockResolvedValue(undefined);
// The board re-read a Create with no answer asks for (Sentry MOBILE-P).
const mockRefreshProjectBoard = jest.fn();
jest.mock('@/connection/actions', () => ({
  createTask: (input: unknown) => mockCreateTask(input),
  refreshProjectBoard: (projectId: string) => mockRefreshProjectBoard(projectId),
}));

// The attachment actions (task #172) reach the native pickers and the channel;
// the sheet's part is which of them it calls, and with what. Every argument is
// forwarded, so an assertion sees the ids a call carries, not just the draft.
const mockClearSentAttachments = jest.fn();
const mockDiscardDraftAttachments = jest.fn();
const mockRefreshExpiredAttachments = jest.fn().mockResolvedValue(undefined);
jest.mock('@/connection/attachmentActions', () => ({
  clearSentAttachments: (...args: unknown[]) => mockClearSentAttachments(...args),
  discardDraftAttachments: (...args: unknown[]) => mockDiscardDraftAttachments(...args),
  refreshExpiredAttachments: (...args: unknown[]) => mockRefreshExpiredAttachments(...args),
  isExpiredUploadRefusal: (error: unknown) => (error as { code?: string } | null)?.code === 'unknown-upload',
  removeAttachment: jest.fn(),
  retryAttachment: jest.fn(),
}));

// The handled-error door: asserted with the rejected instance on failure and
// absent on success. The arrow forwards its arguments on purpose.
const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

// Usage analytics' door is a no-op under jest (`__DEV__`), so the call is
// recorded instead (task #173): `task_created`, with no data at all.
const mockTrackAnalyticsEvent = jest.fn();
jest.mock('@/analytics/analytics', () => ({
  trackAnalyticsEvent: (name: string, data: unknown) => mockTrackAnalyticsEvent(name, data),
}));

function seedBoard(): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [
          boardColumnFixture({ id: 'lane-todo', name: 'To Do', position: 0 }),
          boardColumnFixture({ id: 'lane-doing', name: 'Doing', position: 1 }),
        ],
        tasksById: {},
        snapshotAt: 0,
        showTicketNumbers: true,
        view: 'full',
        taskCountsByColumnId: {},
        commandTerminals: [],
        commandTerminalsOffered: false,
        earlierConversationsOffered: false,
        resumeOnOpenOffered: false,
        attachmentsOffered: false,
        showTaskPriority: true,
        showTaskLabels: true,
        showTaskPullRequests: true,
        showTaskArtifacts: true,
        priorities: null,
      },
    },
    pendingMoves: [],
  });
}

/** A card reaching the board, as a re-read's snapshot or the desktop's board event brings it. */
function addCardToBoard(task: BoardTaskWire): void {
  useBoardStore.setState((state) => {
    const board = state.boardsByProjectId['project-1'];
    return { boardsByProjectId: { 'project-1': { ...board, tasksById: { ...board.tasksById, [task.id]: task } } } };
  });
}

function renderCreateTaskScreen(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <CreateTaskScreen />
    </ThemeProvider>,
  );
}

describe('CreateTaskScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard();
  });

  /**
   * The column defaults to the board's FIRST column, never whichever one the
   * pager happened to be showing: a new task is new work, not a continuation
   * of whatever was being read.
   */
  it('creates in the first column by default and dismisses the sheet on success', async () => {
    await renderCreateTaskScreen();

    await fireEvent.changeText(screen.getByTestId('create-task-title'), 'New feature');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('create-task-confirm'));
    });

    expect(mockCreateTask).toHaveBeenCalledWith({
      projectId: 'project-1',
      title: 'New feature',
      description: '',
      column: 'To Do',
    });
    // Dismissing IS router.back() now: the sheet is a route, so there is no
    // visible prop for anything to leave stuck open.
    expect(mockBack).toHaveBeenCalled();
    expect(mockReportHandledError).not.toHaveBeenCalled();
    // Counted once the desktop made it, with no title, column or project.
    expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
    expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('task_created', {});
  });

  it('sends the tapped column, and offers Backlog alongside the real ones', async () => {
    await renderCreateTaskScreen();

    expect(screen.getByTestId('create-task-column-Backlog')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('create-task-column-Doing'));
    expect(screen.getByTestId('create-task-column-Doing').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('create-task-column-To Do').props.accessibilityState).toEqual({ selected: false });

    await fireEvent.changeText(screen.getByTestId('create-task-title'), 'Ship it');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('create-task-confirm'));
    });

    expect(mockCreateTask).toHaveBeenCalledWith({
      projectId: 'project-1',
      title: 'Ship it',
      description: '',
      column: 'Doing',
    });
  });

  /**
   * Regression cover for task #113 change 7: the destination chips were a
   * one-off look (a full accent outline, primary ink) that matched nothing
   * else. They are the Board's column chip now, so the selected one wears the
   * muted accent outline and accent ink, the same as the chip bar.
   */
  describe('destination chips', () => {
    const { colors } = darkTerminalTheme;

    function chipSurface(columnName: string): ViewStyle {
      return StyleSheet.flatten(screen.getByTestId(`create-task-column-${columnName}`).props.style as StyleProp<ViewStyle>) as ViewStyle;
    }

    function chipLabelInk(columnName: string): ColorValue | undefined {
      const labelStyle = StyleSheet.flatten(
        within(screen.getByTestId(`create-task-column-${columnName}`)).getByText(columnName).props.style as StyleProp<TextStyle>,
      ) as TextStyle;
      return labelStyle.color;
    }

    it("draws the selected chip as the Board's active chip: raised, muted accent outline, accent ink", async () => {
      await renderCreateTaskScreen();
      await fireEvent.press(screen.getByTestId('create-task-column-Doing'));

      expect(chipSurface('Doing').borderColor).toBe(colors.accentMuted);
      expect(chipSurface('Doing').backgroundColor).toBe(colors.surfaceRaised);
      expect(chipLabelInk('Doing')).toBe(colors.accent);
    });

    // A control for the test above: it holds under the old look as well, and
    // exists so the selected look cannot be "fixed" by painting every chip with it.
    it("draws an unselected chip as the Board's idle chip: hairline outline, no fill, secondary ink", async () => {
      await renderCreateTaskScreen();
      await fireEvent.press(screen.getByTestId('create-task-column-Doing'));

      expect(chipSurface('To Do').borderColor).toBe(colors.border);
      expect(chipSurface('To Do').backgroundColor).toBe('transparent');
      expect(chipLabelInk('To Do')).toBe(colors.textSecondary);
    });
  });

  it('trims the title and blocks confirm on a blank one', async () => {
    await renderCreateTaskScreen();

    // Whitespace only: the button stays disabled and nothing is sent.
    await fireEvent.changeText(screen.getByTestId('create-task-title'), '   ');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('create-task-confirm'));
    });
    expect(mockCreateTask).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('create-task-title'), '  Padded  ');
    await fireEvent.changeText(screen.getByTestId('create-task-description'), '  notes  ');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('create-task-confirm'));
    });
    expect(mockCreateTask).toHaveBeenCalledWith({
      projectId: 'project-1',
      title: 'Padded',
      description: 'notes',
      column: 'To Do',
    });
  });

  /** A failed create keeps the sheet open with the reason, so the typing is not lost, and reports through the door. */
  it('surfaces a failure and stays open', async () => {
    const failure = new Error('relay down');
    mockCreateTask.mockRejectedValueOnce(failure);
    await renderCreateTaskScreen();

    await fireEvent.changeText(screen.getByTestId('create-task-title'), 'New feature');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('create-task-confirm'));
    });

    expect(screen.getByText('Create failed - check the connection')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(screen.getByTestId('create-task-title').props.value).toBe('New feature');
    expect(mockReportHandledError).toHaveBeenCalledWith('create-task', failure);
    expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    expect(mockRefreshProjectBoard).not.toHaveBeenCalled();
  });

  /**
   * Sentry MOBILE-P: the desktop answers create_task once the row is written,
   * so a timeout is UNCONFIRMED, not failed. The task may exist with only the
   * answer lost, and "Create failed" invited a second tap that made a second
   * task. The sheet re-reads the board and settles from it instead.
   */
  describe('a Create that gets no answer', () => {
    const UNCONFIRMED_LINE = "The desktop didn't answer. Check the board first.";

    async function createAndTimeOut(taskTitle: string, columnTestId?: string): Promise<CapabilityTimeoutError> {
      const timeout = new CapabilityTimeoutError('board-tool-write');
      mockCreateTask.mockRejectedValueOnce(timeout);
      await renderCreateTaskScreen();
      if (columnTestId !== undefined) await fireEvent.press(screen.getByTestId(columnTestId));
      await fireEvent.changeText(screen.getByTestId('create-task-title'), taskTitle);
      await act(async () => {
        await fireEvent.press(screen.getByTestId('create-task-confirm'));
      });
      return timeout;
    }

    it('re-reads the board and says it got no answer, not that the create failed, still reporting it', async () => {
      const timeout = await createAndTimeOut('New feature');

      expect(mockRefreshProjectBoard).toHaveBeenCalledWith('project-1');
      expect(screen.queryByText('Create failed - check the connection')).toBeNull();
      expect(screen.getByText(UNCONFIRMED_LINE)).toBeTruthy();
      expect(mockBack).not.toHaveBeenCalled();
      expect(screen.getByTestId('create-task-title').props.value).toBe('New feature');
      // MOBILE-P is the only count of create timeouts, so it keeps arriving.
      expect(mockReportHandledError).toHaveBeenCalledWith('create-task', timeout);
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('closes as created once the board shows a new card with that title in that column', async () => {
      await createAndTimeOut('New feature');

      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: 'New feature', swimlane_id: 'lane-todo' }));
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('task_created', {});
    });

    // The desktop's board event can bring the card while the request is still
    // out, before its timer fires: the baseline is taken when Create is SENT,
    // so a card that arrived early still reads as new.
    it('closes as created when the card reached the board before the create timed out', async () => {
      let rejectCreate: (error: Error) => void = () => undefined;
      mockCreateTask.mockReturnValueOnce(
        new Promise<void>((_resolve, reject) => {
          rejectCreate = reject;
        }),
      );
      await renderCreateTaskScreen();
      await fireEvent.changeText(screen.getByTestId('create-task-title'), 'New feature');
      await act(async () => {
        await fireEvent.press(screen.getByTestId('create-task-confirm'));
      });
      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: 'New feature', swimlane_id: 'lane-todo' }));
      });
      expect(mockBack).not.toHaveBeenCalled();

      await act(async () => {
        rejectCreate(new CapabilityTimeoutError('board-tool-write'));
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it('looks for the title as the desktop stores it, cut at 200 characters', async () => {
      const longTitle = 'x'.repeat(250);
      await createAndTimeOut(longTitle);

      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: longTitle.slice(0, 200), swimlane_id: 'lane-todo' }));
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    // Controls for the match rule: each card below breaks exactly one of its
    // three clauses, so dropping that clause turns its case red.
    it.each([
      ['was on the board before the Create went out', boardTaskFixture({ id: 'task-old', title: 'New feature', swimlane_id: 'lane-todo' }), true],
      ['is in another column', boardTaskFixture({ id: 'task-new', title: 'New feature', swimlane_id: 'lane-doing' }), false],
      ['has another title', boardTaskFixture({ id: 'task-new', title: 'Something else', swimlane_id: 'lane-todo' }), false],
    ])('stays open for a card that %s', async (_label, card, seededBeforeCreate) => {
      if (seededBeforeCreate) addCardToBoard(card);
      await createAndTimeOut('New feature');

      if (!seededBeforeCreate) {
        await act(() => {
          addCardToBoard(card);
        });
      }

      expect(mockBack).not.toHaveBeenCalled();
      expect(screen.getByText(UNCONFIRMED_LINE)).toBeTruthy();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });

    // The board snapshot carries no backlog, so nothing on the phone can show
    // the item: the line sends the person to the desktop's backlog instead.
    it('says to check the backlog for a Backlog create, and never closes on a board card', async () => {
      await createAndTimeOut('Someday', 'create-task-column-Backlog');

      expect(mockRefreshProjectBoard).toHaveBeenCalledWith('project-1');
      expect(screen.getByText("The desktop didn't answer. Check its backlog first.")).toBeTruthy();
      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: 'Someday', swimlane_id: 'lane-todo' }));
      });
      expect(mockBack).not.toHaveBeenCalled();
    });

    // The feed projection ('sessions') leaves out every card with no agent on
    // it, so it can neither show a new task nor give a baseline of known ones.
    it('never closes on a board that was not the full view when Create went out', async () => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: { 'project-1': { ...state.boardsByProjectId['project-1'], view: 'sessions' } },
      }));
      await createAndTimeOut('New feature');

      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: 'New feature', swimlane_id: 'lane-todo' }));
      });

      expect(mockBack).not.toHaveBeenCalled();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
      expect(screen.getByText(UNCONFIRMED_LINE)).toBeTruthy();
    });

    // The desktop's rule is any case, so a real column named "backlog" makes a
    // backlog item too, and no board card can answer for it.
    it('treats a real column named backlog in lowercase as a Backlog create', async () => {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        return {
          boardsByProjectId: {
            'project-1': { ...board, columns: [...board.columns, boardColumnFixture({ id: 'lane-backlog', name: 'backlog', position: 2 })] },
          },
        };
      });
      await createAndTimeOut('Someday', 'create-task-column-backlog');

      expect(screen.getByText("The desktop didn't answer. Check its backlog first.")).toBeTruthy();
      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: 'Someday', swimlane_id: 'lane-backlog' }));
      });
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('settles once, however many more cards the board brings afterwards', async () => {
      await createAndTimeOut('New feature');
      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: 'New feature', swimlane_id: 'lane-todo' }));
      });
      expect(mockBack).toHaveBeenCalledTimes(1);

      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-unrelated', title: 'Unrelated', swimlane_id: 'lane-doing' }));
      });
      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-twin', title: 'New feature', swimlane_id: 'lane-todo' }));
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
    });

    it('stops watching for the unanswered card once Create is tapped again', async () => {
      await createAndTimeOut('New feature');
      // The retry stays out, so only the first Create's card could close the sheet.
      mockCreateTask.mockReturnValueOnce(new Promise<void>(() => undefined));
      await act(async () => {
        await fireEvent.press(screen.getByTestId('create-task-confirm'));
      });

      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: 'New feature', swimlane_id: 'lane-todo' }));
      });

      expect(mockBack).not.toHaveBeenCalled();
    });
  });

  /** Protocol 0.33.0: creating is a board write; a narrowed phone dims Create and says nothing (design A). */
  describe('a phone narrowed by the desktop', () => {
    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    it('dims Create without board-tool-write, even with a title, and a press creates nothing', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream'] });
      await renderCreateTaskScreen();

      await fireEvent.changeText(screen.getByTestId('create-task-title'), 'New feature');
      const confirm = screen.getByTestId('create-task-confirm');
      expect(confirm.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      expect((StyleSheet.flatten(confirm.props.style as StyleProp<ViewStyle>) as ViewStyle).opacity).toBe(0.4);
      await fireEvent.press(confirm);
      expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('keeps Create live with a title when board-tool-write is granted', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'board-tool-write'] });
      await renderCreateTaskScreen();

      await fireEvent.changeText(screen.getByTestId('create-task-title'), 'New feature');
      expect(screen.getByTestId('create-task-confirm').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    });

    it('shows no error line when the desktop refuses the create as not-granted, and keeps what was typed', async () => {
      mockCreateTask.mockRejectedValueOnce(new CapabilityError('board-tool-write', 'This phone may not do that', 'not-granted'));
      await renderCreateTaskScreen();

      await fireEvent.changeText(screen.getByTestId('create-task-title'), 'New feature');
      await act(async () => {
        await fireEvent.press(screen.getByTestId('create-task-confirm'));
      });

      expect(mockCreateTask).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('This phone may not do that')).toBeNull();
      expect(screen.queryByText('Create failed - check the connection')).toBeNull();
      expect(screen.getByTestId('create-task-title').props.value).toBe('New feature');
      expect(mockBack).not.toHaveBeenCalled();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });
  });
});

/**
 * Attaching files to the new task (task #172, design 6 and the planning pick
 * on #169): the paperclip beside Create, always shown and dimmed where the
 * desktop takes no files; the chip row above it; Create waits on a file on its
 * way and sends the ready ones as uploadIds.
 */
describe('CreateTaskScreen attachments', () => {
  const DRAFT_KEY = 'create:project-1';
  const PICKED: PickedAttachment = {
    uri: 'file:///cache/screenshot.png',
    name: 'Screenshot_20261130_093012.jpg',
    mediaType: 'image/jpeg',
    sizeBytes: 421_888,
    origin: 'photo',
    source: 'photos',
    thumbUri: 'file:///cache/screenshot.png',
  };

  function offerAttachments(): void {
    useBoardStore.setState((state) => ({
      boardsByProjectId: { 'project-1': { ...state.boardsByProjectId['project-1'], attachmentsOffered: true } },
    }));
  }

  function pickFile(): string {
    const [localId] = useAttachmentStore.getState().addPicked(DRAFT_KEY, 'project-1', 'hold', [PICKED]);
    return localId;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { projectId: 'project-1' };
    useBoardStore.getState().reset();
    useAttachmentStore.getState().reset();
    seedBoard();
  });

  // The height describes below assert the no-chip budget, so nothing picked
  // here may outlive this block.
  afterEach(async () => {
    await act(() => {
      useAttachmentStore.getState().reset();
    });
  });

  it('shows the paperclip dimmed and inert on a desktop that takes no files', async () => {
    await renderCreateTaskScreen();

    const paperclip = screen.getByTestId('create-task-attach');
    expect(paperclip.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect((StyleSheet.flatten(paperclip.props.style as StyleProp<ViewStyle>) as ViewStyle).opacity).toBe(0.4);
    await fireEvent.press(paperclip);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('opens the source sheet over this one for the new task, where the desktop takes files', async () => {
    offerAttachments();
    await renderCreateTaskScreen();

    const paperclip = screen.getByTestId('create-task-attach');
    expect((StyleSheet.flatten(paperclip.props.style as StyleProp<ViewStyle>) as ViewStyle).opacity).toBe(1);
    await fireEvent.press(paperclip);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/attach-source',
      params: { draftKey: DRAFT_KEY, projectId: 'project-1', delivery: 'hold' },
    });
  });

  it('holds Create while a file is on its way, then sends the ready file with the task and clears the draft', async () => {
    offerAttachments();
    const localId = pickFile();
    await renderCreateTaskScreen();

    expect(screen.getByTestId(`attachment-chip-${localId}`)).toBeTruthy();
    expect(screen.getByTestId(`attachment-chip-${localId}-caption`).props.children).toBe('0%');
    await fireEvent.changeText(screen.getByTestId('create-task-title'), 'Board cuts off the last column');
    expect(screen.getByTestId('create-task-confirm').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));

    await act(() => {
      useAttachmentStore.getState().update(localId, { status: 'ready', progress: 100, uploadId: 'upload-1', finished: true });
    });
    expect(screen.getByTestId(`attachment-chip-${localId}-caption`).props.children).toBe('412 KB');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('create-task-confirm'));
    });

    expect(mockCreateTask).toHaveBeenCalledWith({
      projectId: 'project-1',
      title: 'Board cuts off the last column',
      description: '',
      column: 'To Do',
      uploadIds: ['upload-1'],
    });
    // Only the ids the create carried: a file picked while it was in flight
    // did not ride it.
    expect(mockClearSentAttachments).toHaveBeenCalledWith(DRAFT_KEY, ['upload-1']);
    expect(mockBack).toHaveBeenCalled();
  });

  it('discards what was picked when the sheet closes without Create, and after one only what it did not carry', async () => {
    const { unmount } = await renderCreateTaskScreen();
    await unmount();
    expect(mockDiscardDraftAttachments).toHaveBeenCalledWith(DRAFT_KEY, []);

    jest.clearAllMocks();
    offerAttachments();
    const localId = pickFile();
    useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
    const created = await renderCreateTaskScreen();
    await fireEvent.changeText(screen.getByTestId('create-task-title'), 'With a file');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('create-task-confirm'));
    });
    await created.unmount();
    // The sent file left the draft first, with no discard; the close then
    // discards only what is left, and spares nothing (no request is in flight).
    expect(mockClearSentAttachments).toHaveBeenCalledWith(DRAFT_KEY, ['upload-1']);
    expect(mockDiscardDraftAttachments).toHaveBeenCalledWith(DRAFT_KEY, []);
    expect(mockClearSentAttachments.mock.invocationCallOrder[0]).toBeLessThan(mockDiscardDraftAttachments.mock.invocationCallOrder[0]);
  });

  describe('the sheet closing while Create is in flight', () => {
    async function pressCreateAndLeaveItPending(): Promise<{
      created: Awaited<ReturnType<typeof render>>;
      settle: { resolve: () => void; reject: (error: Error) => void };
    }> {
      offerAttachments();
      const localId = pickFile();
      useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
      const settle: { resolve: () => void; reject: (error: Error) => void } = {
        resolve: () => undefined,
        reject: () => undefined,
      };
      mockCreateTask.mockReturnValueOnce(
        new Promise<void>((resolve, reject) => {
          settle.resolve = () => resolve();
          settle.reject = (error: Error) => reject(error);
        }),
      );
      const created = await renderCreateTaskScreen();
      await fireEvent.changeText(screen.getByTestId('create-task-title'), 'With a file');
      await act(async () => {
        await fireEvent.press(screen.getByTestId('create-task-confirm'));
      });
      expect(mockCreateTask).toHaveBeenCalledTimes(1);
      return { created, settle };
    }

    it('spares the in-flight file from the close discard, then clears it on success without going back', async () => {
      const { created, settle } = await pressCreateAndLeaveItPending();
      await created.unmount();
      expect(mockDiscardDraftAttachments).toHaveBeenCalledWith(DRAFT_KEY, ['upload-1']);

      await act(async () => {
        settle.resolve();
      });
      expect(mockClearSentAttachments).toHaveBeenCalledWith(DRAFT_KEY, ['upload-1']);
      // The sheet is gone: going back would pop the screen beneath it.
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('discards the spared file once the create fails after the sheet closed', async () => {
      const { created, settle } = await pressCreateAndLeaveItPending();
      await created.unmount();
      mockDiscardDraftAttachments.mockClear();

      await act(async () => {
        settle.reject(new Error('relay down'));
      });
      expect(mockDiscardDraftAttachments).toHaveBeenCalledTimes(1);
      // One argument: no keep list, so the file the failed request carried goes too.
      expect(mockDiscardDraftAttachments.mock.calls[0]).toEqual([DRAFT_KEY]);
      expect(mockClearSentAttachments).not.toHaveBeenCalled();
      expect(mockBack).not.toHaveBeenCalled();
    });

    // With no answer the create may have landed, and then the desktop consumed
    // the file, so the discard finds nothing there. Nothing on the phone shows
    // the file again either way, and the board under the sheet is re-read.
    it('discards the spared file and still re-reads the board when the create gets no answer after the sheet closed', async () => {
      const { created, settle } = await pressCreateAndLeaveItPending();
      await created.unmount();
      mockDiscardDraftAttachments.mockClear();

      await act(async () => {
        settle.reject(new CapabilityTimeoutError('board-tool-write'));
      });
      expect(mockDiscardDraftAttachments).toHaveBeenCalledTimes(1);
      expect(mockDiscardDraftAttachments.mock.calls[0]).toEqual([DRAFT_KEY]);
      expect(mockClearSentAttachments).not.toHaveBeenCalled();
      expect(mockRefreshProjectBoard).toHaveBeenCalledWith('project-1');
      expect(mockBack).not.toHaveBeenCalled();
    });
  });

  /**
   * A Create with no answer (Sentry MOBILE-P) settles its files the way the
   * create settles: as sent once the board shows the task (the desktop
   * consumed them), and discarded by the close if the sheet closes first.
   */
  describe('a Create with files that gets no answer', () => {
    async function createWithFileAndTimeOut(): Promise<{ created: Awaited<ReturnType<typeof render>>; localId: string }> {
      offerAttachments();
      const localId = pickFile();
      useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
      mockCreateTask.mockRejectedValueOnce(new CapabilityTimeoutError('board-tool-write'));
      const created = await renderCreateTaskScreen();
      await fireEvent.changeText(screen.getByTestId('create-task-title'), 'With a file');
      await act(async () => {
        await fireEvent.press(screen.getByTestId('create-task-confirm'));
      });
      return { created, localId };
    }

    it('keeps the file while the sheet waits, then clears it as sent once the board shows the task', async () => {
      const { localId } = await createWithFileAndTimeOut();

      // Neither outcome yet: the file is not resent, not discarded, not cleared.
      expect(mockClearSentAttachments).not.toHaveBeenCalled();
      expect(mockDiscardDraftAttachments).not.toHaveBeenCalled();
      expect(mockRefreshExpiredAttachments).not.toHaveBeenCalled();
      expect(screen.getByTestId(`attachment-chip-${localId}`)).toBeTruthy();

      await act(() => {
        addCardToBoard(boardTaskFixture({ id: 'task-new', title: 'With a file', swimlane_id: 'lane-todo' }));
      });
      expect(mockClearSentAttachments).toHaveBeenCalledWith(DRAFT_KEY, ['upload-1']);
      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it('discards the file, sparing nothing, when the sheet closes before the board shows the task', async () => {
      const { created } = await createWithFileAndTimeOut();

      await created.unmount();
      // An empty keep list: no request is out any more that could still settle it.
      expect(mockDiscardDraftAttachments).toHaveBeenCalledWith(DRAFT_KEY, []);
      expect(mockClearSentAttachments).not.toHaveBeenCalled();
    });
  });

  it('sends the gone files again when the desktop no longer holds one, and reports nothing', async () => {
    offerAttachments();
    const localId = pickFile();
    useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
    mockCreateTask.mockRejectedValueOnce(Object.assign(new Error('The upload is gone'), { code: 'unknown-upload' }));
    await renderCreateTaskScreen();

    await fireEvent.changeText(screen.getByTestId('create-task-title'), 'With a file');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('create-task-confirm'));
    });

    expect(mockRefreshExpiredAttachments).toHaveBeenCalledWith(DRAFT_KEY);
    expect(mockReportHandledError).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('drops the description floor to three lines while chips show, so the sheet fits an 852pt window', async () => {
    jest.spyOn(Dimensions, 'get').mockImplementation(() => ({ width: 400, height: 852, scale: 2, fontScale: 1 }));
    pickFile();
    await render(
      <ThemeProvider>
        <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 400, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 34 } }}>
          <CreateTaskScreen />
        </SafeAreaProvider>
      </ThemeProvider>,
    );

    const expectedMaxHeight = alignHeightToTextLineGrid({
      height: clampSheetContentHeight({
        windowHeight: 852,
        reservedHeight: CREATE_SHEET_RESERVED_HEIGHT + ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT + 34 + SHEET_KEYBOARD_ALLOWANCE,
        floorHeight: DESCRIPTION_FLOOR_WITH_ATTACHMENTS_HEIGHT,
      }),
      lineHeight: darkTerminalTheme.typography.body.lineHeight,
      verticalPadding: 2 * darkTerminalTheme.spacing.sm,
    });
    const style = StyleSheet.flatten(screen.getByTestId('create-task-description').props.style);
    expect(expectedMaxHeight).toBe(76);
    expect(style.maxHeight).toBe(76);
    expect(style.minHeight).toBe(76);
    jest.restoreAllMocks();
  });
});

/**
 * The iOS form-sheet fix (SheetScrollerSlot) works by owning the scroller's
 * layout slot (see the component's invariant comment); a future refactor
 * that unwraps the ScrollView from its slot would silently reopen the bug
 * the wrapper exists to fix, and nothing else here would notice. This locks
 * the WIRING (the slot actually sits between the Stack and the column-chip
 * scroller), not the slot's own structural behavior, which
 * SheetScrollerSlot.test.tsx already covers.
 */
describe('CreateTaskScreen scroller slot wiring', () => {
  beforeEach(() => {
    mockParams = { projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard();
  });

  it('renders the column-chip scroller inside a SheetScrollerSlot', async () => {
    await renderCreateTaskScreen();

    const scroller = screen.getByTestId('create-task-column-scroller');
    const slotHost = nearestHostAncestor(scroller);

    expect(slotHost.props.collapsable).toBe(false);
    expect(StyleSheet.flatten(slotHost.props.style)).toMatchObject({ overflow: 'hidden' });
  });
});

/**
 * The description box's height cap is derived from the window, not fixed: a
 * fixed maxHeight: 420 shipped first and hid the confirm button behind the
 * keyboard on small phones (the 2026-08-15 iOS tester recording). These tests
 * pin the WIRING (windowHeight + insets.bottom + the screen's own budget
 * reach the rendered style), not the derivation math itself, which is
 * pinned separately in tests/unit/sheetContentHeights.test.ts.
 */
describe('CreateTaskScreen description height cap', () => {
  // A non-zero, non-default gesture-bar-shaped inset: with the safe-area
  // mock's default of 0, a screen that forgot to add insets.bottom would
  // pass every assertion below by coincidence.
  const BOTTOM_INSET = 34;
  const HISTORICAL_FIXED_CAP = 420; // the bug this module's derivation replaced

  beforeEach(() => {
    // Deliberately independent of the sibling describe above: do not rely on
    // whatever mockParams/store state its last test happened to leave behind.
    mockParams = { projectId: 'project-1' };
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
          <CreateTaskScreen />
        </SafeAreaProvider>
      </ThemeProvider>,
    );
  }

  /** Mirrors exactly what CreateTaskScreen derives descriptionMaxHeight from. */
  function expectedDescriptionMaxHeight(windowHeight: number): number {
    return alignHeightToTextLineGrid({
      height: clampSheetContentHeight({
        windowHeight,
        reservedHeight: CREATE_SHEET_RESERVED_HEIGHT + BOTTOM_INSET + SHEET_KEYBOARD_ALLOWANCE,
        floorHeight: DESCRIPTION_FLOOR_HEIGHT,
      }),
      lineHeight: darkTerminalTheme.typography.body.lineHeight,
      verticalPadding: 2 * darkTerminalTheme.spacing.sm,
    });
  }

  it('caps the description at the aligned ceiling on a tall window, resting at 120', async () => {
    mockWindowHeight(1280);
    await renderWithInsets();

    const style = StyleSheet.flatten(screen.getByTestId('create-task-description').props.style);
    const expectedMaxHeight = expectedDescriptionMaxHeight(1280);

    expect(expectedMaxHeight).not.toBe(HISTORICAL_FIXED_CAP); // alignment brings the 420 ceiling down to 416
    expect(style.maxHeight).toBe(expectedMaxHeight);
    expect(style.minHeight).toBe(120);
  });

  /** The exact window size from the tester recording that motivated this module. */
  it('shrinks the description cap on the 852pt tester-recording window', async () => {
    mockWindowHeight(852);
    await renderWithInsets();

    const style = StyleSheet.flatten(screen.getByTestId('create-task-description').props.style);
    const expectedMaxHeight = expectedDescriptionMaxHeight(852);

    expect(expectedMaxHeight).not.toBe(HISTORICAL_FIXED_CAP);
    expect(style.maxHeight).toBe(expectedMaxHeight);
    expect(style.minHeight).toBe(120);
  });

  /** Below this window, the cap itself drops under the 120 resting height, and minHeight must follow it down. */
  it('follows the cap below the 120 resting height on a very small window', async () => {
    mockWindowHeight(830);
    await renderWithInsets();

    const style = StyleSheet.flatten(screen.getByTestId('create-task-description').props.style);
    const expectedMaxHeight = expectedDescriptionMaxHeight(830);

    expect(expectedMaxHeight).toBeLessThan(120); // sanity: this window actually exercises the cap-below-rest branch
    expect(expectedMaxHeight).not.toBe(HISTORICAL_FIXED_CAP);
    expect(style.maxHeight).toBe(expectedMaxHeight);
    expect(style.minHeight).toBe(expectedMaxHeight);
  });
});
