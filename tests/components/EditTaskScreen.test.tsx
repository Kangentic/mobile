import React from 'react';
import { StyleSheet } from 'react-native';
import type { BoardTaskWire } from '@kangentic/protocol';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError } from '@/channel';
import { ThemeProvider } from '@/components';
import { EditTaskScreen } from '@/screens/EditTaskScreen';
import { useAttachmentStore } from '@/state/attachmentStore';
import { useBoardStore } from '@/state/boardStore';
import { useTaskFieldStore, type TaskFieldPicks } from '@/state/taskFieldStore';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';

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

const SCALE = [
  { label: 'None', color: '#888888' },
  { label: 'Low', color: '#22aa44' },
  { label: 'Urgent', color: '#ff0000' },
];

/** Changes the task's row as a board event from the desktop would, and the project's priority scale with it. */
function changeTask(fields: Partial<BoardTaskWire>): void {
  useBoardStore.setState((state) => {
    const board = state.boardsByProjectId['project-1'];
    return {
      boardsByProjectId: {
        'project-1': { ...board, priorities: SCALE, tasksById: { 'task-1': { ...board.tasksById['task-1'], ...fields } } },
      },
    };
  });
}

/** What a person picks on the form's sheet (TaskFieldScreen), which lands in the store under the form's draft. */
async function pickOnSheet(picks: TaskFieldPicks): Promise<void> {
  await act(() => {
    useTaskFieldStore.getState().pick('edit:task-1', picks);
  });
}

function rowLabel(field: 'priority' | 'labels'): unknown {
  return screen.getByTestId(`edit-task-${field}`).props.accessibilityLabel;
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

  it('keeps the form open with the reason when the desktop refuses the save', async () => {
    mockUpdateTaskFields.mockRejectedValueOnce(new CapabilityError('board-tool-write', 'The desktop rejected the edit'));
    await renderEditTaskScreen();
    await fireEvent.changeText(screen.getByTestId('edit-task-title'), 'Renamed title');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('edit-task-save'));
    });

    expect(screen.getByText('The desktop rejected the edit')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  /**
   * Task #197. An error the phone made itself was written for a log, so the
   * form's fixed line is shown. A timeout stays open too, unlike Move and
   * Archive: a save that never arrived would lose what was typed. Seen failing
   * against the code before it: each showed its own raw text.
   */
  it.each([
    ['the connection drops', new ChannelDisconnectedError('Relay socket closed (1006)')],
    ['the desktop never answers', new CapabilityTimeoutError('board-tool-write')],
  ])('shows the fixed line and keeps what was typed when %s', async (_label, failure) => {
    mockUpdateTaskFields.mockRejectedValueOnce(failure);
    await renderEditTaskScreen();
    await fireEvent.changeText(screen.getByTestId('edit-task-title'), 'Renamed title');
    await fireEvent.changeText(screen.getByTestId('edit-task-description'), 'Rewritten description');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('edit-task-save'));
    });

    expect(screen.getByText('Edit failed - check the connection')).toBeTruthy();
    expect(screen.queryByText(failure.message)).toBeNull();
    expect(mockBack).not.toHaveBeenCalled();
    expect(screen.getByTestId('edit-task-title').props.value).toBe('Renamed title');
    expect(screen.getByTestId('edit-task-description').props.value).toBe('Rewritten description');
    expect(screen.getByTestId('edit-task-save').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
  });

  /** A task the board has not located yet must not render a form over empty values, but a full screen still needs a way back. */
  it('renders no form for an unknown task, only its header and the X that closes it', async () => {
    mockParams = { taskId: 'task-missing', projectId: 'project-1' };
    await renderEditTaskScreen();
    expect(screen.queryByTestId('edit-task-title')).toBeNull();

    await fireEvent.press(screen.getByTestId('edit-task-close'));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  /** Task #180, item 24: Priority and Labels rows, whose picks come back through the task field store. */
  describe('the field rows', () => {
    beforeEach(() => {
      useTaskFieldStore.getState().reset();
      changeTask({ priority: 1, labels: ['api', 'bug'] });
    });

    it("shows the task's own priority and labels, and no Column row, since Move does that", async () => {
      await renderEditTaskScreen();

      expect(rowLabel('priority')).toBe('Priority: Low');
      expect(rowLabel('labels')).toBe('Labels: api, bug');
      expect(screen.queryByTestId('edit-task-column')).toBeNull();
    });

    it.each(['priority', 'labels'] as const)("opens the %s sheet for this task", async (field) => {
      await renderEditTaskScreen();

      await fireEvent.press(screen.getByTestId(`edit-task-${field}`));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/task-field',
        params: { field, draftKey: 'edit:task-1', projectId: 'project-1', taskId: 'task-1' },
      });
    });

    it('saves a picked priority alone', async () => {
      await renderEditTaskScreen();
      await pickOnSheet({ priority: 2 });
      expect(rowLabel('priority')).toBe('Priority: Urgent');

      await act(async () => {
        await fireEvent.press(screen.getByTestId('edit-task-save'));
      });
      expect(mockUpdateTaskFields).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1', priority: 2 });
    });

    it('saves picked labels alone, an emptied list included', async () => {
      await renderEditTaskScreen();
      await pickOnSheet({ labels: [] });

      await act(async () => {
        await fireEvent.press(screen.getByTestId('edit-task-save'));
      });
      expect(mockUpdateTaskFields).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1', labels: [] });
    });

    it('keeps Save disabled when what was picked is what the task already has, whatever order the labels are in', async () => {
      await renderEditTaskScreen();
      await pickOnSheet({ priority: 1, labels: ['bug', 'api'] });

      expect(screen.getByTestId('edit-task-save').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    });

    // An untouched field follows the desktop. Holding the values the form
    // opened with would read that change as an edit made here, and Save would
    // put the old ones back.
    it('follows a change the desktop makes while the form is open, and does not offer to undo it', async () => {
      await renderEditTaskScreen();
      await act(() => {
        changeTask({ priority: 2, labels: ['api'] });
      });

      expect(rowLabel('priority')).toBe('Priority: Urgent');
      expect(rowLabel('labels')).toBe('Labels: api');
      expect(screen.getByTestId('edit-task-save').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    });

    /** The same for the typed fields. Seen failing before the fix: Save sent the old title and description back. */
    it('does not put back a title and description the desktop changed while the form is open', async () => {
      await renderEditTaskScreen();
      await act(() => {
        changeTask({ title: 'Desktop title', description: 'Desktop description' });
      });
      expect(screen.getByTestId('edit-task-save').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));

      await pickOnSheet({ priority: 2 });
      await act(async () => {
        await fireEvent.press(screen.getByTestId('edit-task-save'));
      });
      expect(mockUpdateTaskFields).toHaveBeenCalledWith({ projectId: 'project-1', taskId: 'task-1', priority: 2 });
    });

    it('drops its picks when the form closes', async () => {
      const { unmount } = await renderEditTaskScreen();
      await pickOnSheet({ priority: 2 });

      await unmount();
      expect(useTaskFieldStore.getState().picksByDraftKey).toEqual({});
    });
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
      if (status === 'failed') useAttachmentStore.getState().update(localId, { status: 'failed', failure: 'Over 10 MB' });
      return localId;
    }

    it('sends the gone files again, says the upload failed and stays open when the desktop forgot an upload', async () => {
      setTask({});
      pickHeld('ready');
      mockUpdateTaskFields.mockRejectedValueOnce(new CapabilityError('board-tool-write', 'The upload is gone', 'unknown-upload'));
      await renderEditTaskScreen();
      await act(async () => {
        await fireEvent.press(screen.getByTestId('edit-task-save'));
      });

      expect(mockRefreshExpiredAttachments).toHaveBeenCalledWith(DRAFT_KEY);
      expect(screen.getByText('Upload failed')).toBeTruthy();
      expect(screen.queryByText('The upload is gone')).toBeNull();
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

    describe('the form closing while Save is in flight', () => {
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

      it('discards the spared file once the save fails after the form closed', async () => {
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

    it('discards what was picked when the form closes without Save', async () => {
      setTask({});
      const { unmount } = await renderEditTaskScreen();
      await unmount();
      expect(mockDiscardDraftAttachments).toHaveBeenCalledWith(DRAFT_KEY, []);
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

  it('dims the field rows, which open nothing', async () => {
    await act(async () => {
      changeTask({ priority: 1 });
    });
    await renderEditTaskScreen();

    for (const field of ['priority', 'labels']) {
      const row = screen.getByTestId(`edit-task-${field}`);
      expect(row.props.accessibilityState).toEqual({ disabled: true });
      expect((StyleSheet.flatten(row.props.style) as { opacity?: number }).opacity).toBe(0.4);
      await fireEvent.press(row);
    }
    expect(mockPush).not.toHaveBeenCalled();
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
