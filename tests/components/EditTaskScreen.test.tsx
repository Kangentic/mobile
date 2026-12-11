import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import type { BoardTaskWire } from '@kangentic/protocol';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { CapabilityError } from '@/channel';
import { ThemeProvider } from '@/components';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { EditTaskScreen } from '@/screens/EditTaskScreen';
import { useAttachmentStore } from '@/state/attachmentStore';
import { useBoardStore } from '@/state/boardStore';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import {
  alignHeightToTextLineGrid,
  ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT,
  ATTACHMENT_COUNT_LINE_EXTRA_HEIGHT,
  clampSheetContentHeight,
  DESCRIPTION_FLOOR_HEIGHT,
  EDIT_SHEET_RESERVED_HEIGHT,
  SHEET_KEYBOARD_ALLOWANCE,
} from '@/lib/sheetContentHeights';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockBack = jest.fn();
const mockPush = jest.fn();
let mockParams: { taskId?: string; projectId?: string } = { taskId: 'task-1', projectId: 'project-1' };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: jest.fn(), back: mockBack, push: mockPush }),
}));

const mockUpdateTaskFields = jest.fn().mockResolvedValue(undefined);
jest.mock('@/connection/actions', () => ({
  updateTaskFields: (input: unknown) => mockUpdateTaskFields(input),
}));

// Every argument is forwarded, so an assertion sees the ids a call carries.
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

function seedBoard(): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [boardColumnFixture()],
        tasksById: {
          'task-1': boardTaskFixture({ id: 'task-1', title: 'Original title', description: 'Original description' }),
        },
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

function renderEditTaskScreen(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <EditTaskScreen />
    </ThemeProvider>,
  );
}

describe('EditTaskScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { taskId: 'task-1', projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard();
  });

  it('prefills the current values and gates save on dirtiness', async () => {
    await renderEditTaskScreen();
    expect(screen.getByTestId('edit-task-title').props.value).toBe('Original title');
    expect(screen.getByTestId('edit-task-description').props.value).toBe('Original description');

    // Unchanged: save is disabled, so an untouched open cannot overwrite a
    // field the desktop changed underneath.
    await fireEvent.press(screen.getByTestId('edit-task-save'));
    expect(mockUpdateTaskFields).not.toHaveBeenCalled();
  });

  it('sends only the changed fields, with the task and project from the params', async () => {
    await renderEditTaskScreen();
    await fireEvent.changeText(screen.getByTestId('edit-task-title'), 'Renamed title');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('edit-task-save'));
    });

    expect(mockUpdateTaskFields).toHaveBeenCalledWith({
      projectId: 'project-1',
      taskId: 'task-1',
      title: 'Renamed title',
    });
    expect(mockBack).toHaveBeenCalled();
  });

  it('never saves an empty title', async () => {
    await renderEditTaskScreen();
    await fireEvent.changeText(screen.getByTestId('edit-task-title'), '   ');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('edit-task-save'));
    });
    expect(mockUpdateTaskFields).not.toHaveBeenCalled();
  });

  it('keeps the sheet open with the reason when the save fails', async () => {
    mockUpdateTaskFields.mockRejectedValueOnce(new Error('The desktop rejected the edit'));
    await renderEditTaskScreen();
    await fireEvent.changeText(screen.getByTestId('edit-task-title'), 'Renamed title');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('edit-task-save'));
    });

    expect(screen.getByText('The desktop rejected the edit')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  /** A task the board has not located yet must not render a form over empty values. */
  it('renders nothing for an unknown task', async () => {
    mockParams = { taskId: 'task-missing', projectId: 'project-1' };
    await renderEditTaskScreen();
    expect(screen.queryByTestId('edit-task-title')).toBeNull();
  });

  /**
   * Attaching files to the task (task #172, design 6 and the planning pick on
   * #169): the paperclip beside Save, the files the task already has, and a
   * save that may carry nothing but a ready file.
   */
  describe('attachments', () => {
    const DRAFT_KEY = 'edit:task-1';

    function setTask(fields: Partial<BoardTaskWire>, attachmentsOffered = true): void {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        return {
          boardsByProjectId: {
            'project-1': { ...board, attachmentsOffered, tasksById: { 'task-1': { ...board.tasksById['task-1'], ...fields } } },
          },
        };
      });
    }

    beforeEach(() => {
      useAttachmentStore.getState().reset();
    });

    afterEach(async () => {
      await act(() => {
        useAttachmentStore.getState().reset();
      });
    });

    it.each([
      [0, null],
      [1, '1 file already on this task'],
      [2, '2 files already on this task'],
    ])('says how many files a task with %d already has', async (attachmentCount, line) => {
      setTask({ attachment_count: attachmentCount });
      await renderEditTaskScreen();

      if (line === null) expect(screen.queryByTestId('edit-task-attachment-count')).toBeNull();
      else expect(screen.getByTestId('edit-task-attachment-count').props.children).toBe(line);
    });

    it('opens the source sheet for this task where the desktop takes files', async () => {
      setTask({});
      await renderEditTaskScreen();

      await fireEvent.press(screen.getByTestId('edit-task-attach'));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/attach-source',
        params: { draftKey: DRAFT_KEY, projectId: 'project-1', delivery: 'hold' },
      });
    });

    const WORKFLOW_FIELDS: Partial<BoardTaskWire> = {
      workflow: {
        id: 'workflow-1',
        title: 'Checkout hardening',
        project_id: 'project-1',
        state: 'running',
        color_slot: 1,
        route: [],
        waiting_for: [],
        lock_reason: null,
        gate_target_id: null,
      },
    };

    it.each<[string, Partial<BoardTaskWire>, boolean]>([
      ['a workflow task, as on the desktop', WORKFLOW_FIELDS, true],
      ['a desktop that takes no files', {}, false],
    ])('dims the paperclip for %s', async (_description, fields, offered) => {
      setTask(fields, offered);
      await renderEditTaskScreen();

      const paperclip = screen.getByTestId('edit-task-attach');
      expect(paperclip.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      await fireEvent.press(paperclip);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('saves a ready file alone, sending it as uploadIds, then clears the draft', async () => {
      setTask({});
      const [localId] = useAttachmentStore.getState().addPicked(DRAFT_KEY, 'project-1', 'hold', [
        { uri: 'file:///cache/a.jpg', name: 'a.jpg', mediaType: 'image/jpeg', sizeBytes: 100, origin: 'photo', source: 'photos', thumbUri: null },
      ]);
      await renderEditTaskScreen();
      expect(screen.getByTestId('edit-task-save').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));

      await act(() => {
        useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
      });
      await act(async () => {
        await fireEvent.press(screen.getByTestId('edit-task-save'));
      });

      expect(mockUpdateTaskFields).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1', uploadIds: ['upload-1'] });
      expect(mockClearSentAttachments).toHaveBeenCalledWith(DRAFT_KEY, ['upload-1']);
      expect(mockBack).toHaveBeenCalled();
    });

    function pickHeld(status: 'ready' | 'sending' | 'failed'): string {
      const [localId] = useAttachmentStore.getState().addPicked(DRAFT_KEY, 'project-1', 'hold', [
        { uri: 'file:///cache/a.jpg', name: 'a.jpg', mediaType: 'image/jpeg', sizeBytes: 100, origin: 'photo', source: 'photos', thumbUri: null },
      ]);
      if (status === 'ready') useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
      if (status === 'failed') useAttachmentStore.getState().update(localId, { status: 'failed', failure: 'Not sent: over 10 MB' });
      return localId;
    }

    it('sends the gone files again, shows the refusal and stays open when the desktop forgot an upload', async () => {
      setTask({});
      pickHeld('ready');
      mockUpdateTaskFields.mockRejectedValueOnce(Object.assign(new Error('The upload is gone'), { code: 'unknown-upload' }));
      await renderEditTaskScreen();
      await act(async () => {
        await fireEvent.press(screen.getByTestId('edit-task-save'));
      });

      expect(mockRefreshExpiredAttachments).toHaveBeenCalledWith(DRAFT_KEY);
      expect(screen.getByText('The upload is gone')).toBeTruthy();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it.each<['sending' | 'failed']>([['sending'], ['failed']])('keeps Save disabled while a chip is %s, even with a changed title', async (status) => {
      setTask({});
      pickHeld(status);
      await renderEditTaskScreen();
      await fireEvent.changeText(screen.getByTestId('edit-task-title'), 'Renamed title');

      expect(screen.getByTestId('edit-task-save').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      await fireEvent.press(screen.getByTestId('edit-task-save'));
      expect(mockUpdateTaskFields).not.toHaveBeenCalled();
    });

    describe('the sheet closing while Save is in flight', () => {
      async function pressSaveAndLeaveItPending(): Promise<{
        saved: Awaited<ReturnType<typeof render>>;
        settle: { resolve: () => void; reject: (error: Error) => void };
      }> {
        setTask({});
        pickHeld('ready');
        const settle: { resolve: () => void; reject: (error: Error) => void } = {
          resolve: () => undefined,
          reject: () => undefined,
        };
        mockUpdateTaskFields.mockReturnValueOnce(
          new Promise<void>((resolve, reject) => {
            settle.resolve = () => resolve();
            settle.reject = (error: Error) => reject(error);
          }),
        );
        const saved = await renderEditTaskScreen();
        await act(async () => {
          await fireEvent.press(screen.getByTestId('edit-task-save'));
        });
        expect(mockUpdateTaskFields).toHaveBeenCalledTimes(1);
        return { saved, settle };
      }

      it('spares the in-flight file from the close discard, then clears it on success without going back', async () => {
        const { saved, settle } = await pressSaveAndLeaveItPending();
        await saved.unmount();
        expect(mockDiscardDraftAttachments).toHaveBeenCalledWith(DRAFT_KEY, ['upload-1']);

        await act(async () => {
          settle.resolve();
        });
        expect(mockClearSentAttachments).toHaveBeenCalledWith(DRAFT_KEY, ['upload-1']);
        expect(mockBack).not.toHaveBeenCalled();
      });

      it('discards the spared file once the save fails after the sheet closed', async () => {
        const { saved, settle } = await pressSaveAndLeaveItPending();
        await saved.unmount();
        mockDiscardDraftAttachments.mockClear();

        await act(async () => {
          settle.reject(new Error('relay down'));
        });
        expect(mockDiscardDraftAttachments).toHaveBeenCalledTimes(1);
        expect(mockDiscardDraftAttachments.mock.calls[0]).toEqual([DRAFT_KEY]);
        expect(mockClearSentAttachments).not.toHaveBeenCalled();
        expect(mockBack).not.toHaveBeenCalled();
      });
    });

    it('discards what was picked when the sheet closes without Save', async () => {
      setTask({});
      const { unmount } = await renderEditTaskScreen();
      await unmount();
      expect(mockDiscardDraftAttachments).toHaveBeenCalledWith(DRAFT_KEY, []);
    });
  });
});

/**
 * The description box's height cap is derived from the window, not fixed: a
 * fixed maxHeight: 420 shipped first and hid the Save button behind the
 * keyboard on small phones (the 2026-08-15 iOS tester recording). These
 * tests pin the WIRING (windowHeight + insets.bottom + the screen's own
 * budget reach the rendered style), not the derivation math itself, which is
 * pinned separately in tests/unit/sheetContentHeights.test.ts.
 */
describe('EditTaskScreen description height cap', () => {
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
          <EditTaskScreen />
        </SafeAreaProvider>
      </ThemeProvider>,
    );
  }

  /** Mirrors exactly what EditTaskScreen derives descriptionMaxHeight from. */
  function expectedDescriptionMaxHeight(windowHeight: number): number {
    return alignHeightToTextLineGrid({
      height: clampSheetContentHeight({
        windowHeight,
        reservedHeight: EDIT_SHEET_RESERVED_HEIGHT + BOTTOM_INSET + SHEET_KEYBOARD_ALLOWANCE,
        floorHeight: DESCRIPTION_FLOOR_HEIGHT,
      }),
      lineHeight: darkTerminalTheme.typography.body.lineHeight,
      verticalPadding: 2 * darkTerminalTheme.spacing.sm,
    });
  }

  it('caps the description at the aligned ceiling on a tall window, resting at 160', async () => {
    mockWindowHeight(1280);
    await renderWithInsets();

    const style = StyleSheet.flatten(screen.getByTestId('edit-task-description').props.style);
    const expectedMaxHeight = expectedDescriptionMaxHeight(1280);

    expect(expectedMaxHeight).not.toBe(HISTORICAL_FIXED_CAP); // alignment brings the 420 ceiling down to 416
    expect(style.maxHeight).toBe(expectedMaxHeight);
    expect(style.minHeight).toBe(160);
  });

  /** The exact window size from the tester recording that motivated this module. */
  it('shrinks the description cap on the 852pt tester-recording window', async () => {
    mockWindowHeight(852);
    await renderWithInsets();

    const style = StyleSheet.flatten(screen.getByTestId('edit-task-description').props.style);
    const expectedMaxHeight = expectedDescriptionMaxHeight(852);

    expect(expectedMaxHeight).not.toBe(HISTORICAL_FIXED_CAP);
    expect(style.maxHeight).toBe(expectedMaxHeight);
    expect(style.minHeight).toBe(160);
  });

  /** Below this window, the cap itself drops under the 160 resting height, and minHeight must follow it down. */
  it('follows the cap below the 160 resting height on a small window', async () => {
    mockWindowHeight(820);
    await renderWithInsets();

    const style = StyleSheet.flatten(screen.getByTestId('edit-task-description').props.style);
    const expectedMaxHeight = expectedDescriptionMaxHeight(820);

    expect(expectedMaxHeight).toBeLessThan(160); // sanity: this window actually exercises the cap-below-rest branch
    expect(expectedMaxHeight).not.toBe(HISTORICAL_FIXED_CAP);
    expect(style.maxHeight).toBe(expectedMaxHeight);
    expect(style.minHeight).toBe(expectedMaxHeight);
  });

  // Task #172: the chip row and the existing-files line sit above Save, so both
  // have to come out of the description's height or Save goes under the keyboard.
  describe('with files', () => {
    beforeEach(() => {
      useAttachmentStore.getState().reset();
    });

    afterEach(async () => {
      await act(() => {
        useAttachmentStore.getState().reset();
      });
    });

    function expectedWithExtras(extraHeight: number): number {
      return alignHeightToTextLineGrid({
        height: clampSheetContentHeight({
          windowHeight: 852,
          reservedHeight: EDIT_SHEET_RESERVED_HEIGHT + extraHeight + BOTTOM_INSET + SHEET_KEYBOARD_ALLOWANCE,
          floorHeight: DESCRIPTION_FLOOR_HEIGHT,
        }),
        lineHeight: darkTerminalTheme.typography.body.lineHeight,
        verticalPadding: 2 * darkTerminalTheme.spacing.sm,
      });
    }

    it.each<[string, number, boolean, number]>([
      ['the existing-files line', 2, false, ATTACHMENT_COUNT_LINE_EXTRA_HEIGHT],
      ['the chip row', 0, true, ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT],
      ['both', 2, true, ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT + ATTACHMENT_COUNT_LINE_EXTRA_HEIGHT],
    ])('takes %s out of the description height', async (_description, attachmentCount, picked, extraHeight) => {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        return {
          boardsByProjectId: {
            'project-1': { ...board, tasksById: { 'task-1': { ...board.tasksById['task-1'], attachment_count: attachmentCount } } },
          },
        };
      });
      if (picked) {
        useAttachmentStore.getState().addPicked('edit:task-1', 'project-1', 'hold', [
          { uri: 'file:///cache/a.jpg', name: 'a.jpg', mediaType: 'image/jpeg', sizeBytes: 100, origin: 'photo', source: 'photos', thumbUri: null },
        ]);
      }
      mockWindowHeight(852);
      await renderWithInsets();

      // Sanity: on this window the extra really moves the aligned cap.
      expect(expectedWithExtras(extraHeight)).toBeLessThan(expectedWithExtras(0));
      const style = StyleSheet.flatten(screen.getByTestId('edit-task-description').props.style);
      expect(style.maxHeight).toBe(expectedWithExtras(extraHeight));
    });
  });
});

/**
 * Protocol 0.33.0, design B1: a phone without `board-tool-write` still opens
 * Edit task (a sessionless card's tap lands here) to READ the task. Title and
 * Description take no edits, and Save and the paperclip dim.
 */
describe('EditTaskScreen on a phone without board-tool-write', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockParams = { taskId: 'task-1', projectId: 'project-1' };
    useBoardStore.getState().reset();
    seedBoard();
    useAttachmentStore.getState().reset();
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream'] });
    });
  });

  afterEach(async () => {
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
    });
  });

  it('shows the task with both fields read-only', async () => {
    await renderEditTaskScreen();

    expect(screen.getByTestId('edit-task-title').props.value).toBe('Original title');
    expect(screen.getByTestId('edit-task-description').props.value).toBe('Original description');
    expect(screen.getByTestId('edit-task-title').props.editable).toBe(false);
    expect(screen.getByTestId('edit-task-description').props.editable).toBe(false);
  });

  it('dims Save and sends nothing on a press', async () => {
    await renderEditTaskScreen();

    const save = screen.getByTestId('edit-task-save');
    expect(save.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect((StyleSheet.flatten(save.props.style) as { opacity?: number }).opacity).toBe(0.4);
    await fireEvent.press(save);
    expect(mockUpdateTaskFields).not.toHaveBeenCalled();
  });

  it('dims the paperclip even where the desktop takes files', async () => {
    await act(async () => {
      useBoardStore.setState((state) => {
        const board = state.boardsByProjectId['project-1'];
        return { boardsByProjectId: { 'project-1': { ...board, attachmentsOffered: true } } };
      });
    });
    await renderEditTaskScreen();

    const paperclip = screen.getByTestId('edit-task-attach');
    expect(paperclip.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    await fireEvent.press(paperclip);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('keeps both fields editable with board-tool-write granted', async () => {
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'board-tool-write'] });
    });
    await renderEditTaskScreen();

    expect(screen.getByTestId('edit-task-title').props.editable).not.toBe(false);
    expect(screen.getByTestId('edit-task-description').props.editable).not.toBe(false);
  });

  it('shows no error line when the desktop refuses the save as not-granted', async () => {
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: undefined });
    });
    mockUpdateTaskFields.mockRejectedValueOnce(new CapabilityError('board-tool-write', 'This phone may not do that', 'not-granted'));
    await renderEditTaskScreen();

    await fireEvent.changeText(screen.getByTestId('edit-task-title'), 'Renamed title');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('edit-task-save'));
    });

    expect(mockUpdateTaskFields).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('This phone may not do that')).toBeNull();
    expect(screen.getByTestId('edit-task-title').props.value).toBe('Renamed title');
    expect(mockBack).not.toHaveBeenCalled();
  });
});
