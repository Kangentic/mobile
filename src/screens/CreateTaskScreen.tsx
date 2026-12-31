import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import { Button, Text } from '@/components';
import { AttachmentChipRow } from '@/components/composer/AttachmentChipRow';
import { TaskSheetConfirmRow } from '@/components/composer/TaskSheetAttachButton';
import { useTaskSheetAttachments } from '@/components/composer/useTaskSheetAttachments';
import { CapabilityError, CapabilityTimeoutError, isNotGrantedRefusal, taskActionFailureLine } from '@/channel';
import { uploadRefusalCopy } from '@/attachments/attachmentRules';
import { createTaskDraftKey } from '@/attachments/attachmentTargets';
import { createTask, refreshProjectBoard } from '@/connection/actions';
import { reportHandledError } from '@/observability/crashReporting';
import { selectAttachmentsOffered, useBoardStore, useGranted, type ProjectBoard } from '@/state/boardStore';
import { triggerHaptic } from '@/lib/haptics';
import { isBacklogDestination } from '@/lib/taskFields';
import { DESKTOP_TASK_TITLE_MAX_LENGTH } from '@/lib/taskTitle';
import { TaskFieldRows } from './taskForm/TaskFieldRows';
import { TaskFormPage } from './taskForm/TaskFormPage';
import { useClearTaskFieldsOnClose, useTaskFields } from './taskForm/useTaskFields';

/** A Create that got no answer may have landed, so the person looks before creating again (Sentry MOBILE-P). */
const UNCONFIRMED_CREATE_LINE = "The desktop didn't answer. Check the board first.";
/** The phone shows no backlog, so a Backlog create cannot be confirmed here: the person looks on the desktop. */
const UNCONFIRMED_BACKLOG_CREATE_LINE = "The desktop didn't answer. Check its backlog first.";

/**
 * What a Create looks for on the board if it gets no answer, taken when it is
 * SENT: the desktop's board event can bring the new card before the request
 * times out, so a baseline taken at the timeout could already hold it.
 */
interface CreateBaseline {
  /** The title as the desktop stores it. */
  title: string;
  /** The target column's id; null for Backlog, which the board does not carry. */
  swimlaneId: string | null;
  /** The board's task ids when the Create went out; null when that board was not the full one, so nothing can be compared. */
  knownTaskIds: ReadonlySet<string> | null;
  /** The files the Create carried, which the desktop consumed if it landed. */
  uploadIds: string[];
}

/**
 * The task a Create with no answer made, once the board shows it: one the
 * baseline did not hold, in the target column, with the title the desktop
 * stored. Only a FULL board can say: the feed projection leaves out every card
 * with no agent on it, which a new task usually is.
 */
function findCreatedTaskId(board: ProjectBoard | null, baseline: CreateBaseline): string | null {
  const { swimlaneId, knownTaskIds } = baseline;
  if (board === null || board.view !== 'full' || swimlaneId === null || knownTaskIds === null) return null;
  for (const task of Object.values(board.tasksById)) {
    if (task.swimlane_id === swimlaneId && task.title === baseline.title && !knownTaskIds.has(task.id)) return task.id;
  }
  return null;
}

/**
 * New task, as a full screen (TaskFormPage has the layout): a title, a
 * description, and a row each for Column, Priority and Labels.
 */
export function CreateTaskScreen(): React.JSX.Element {
  const router = useRouter();
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  // The BOARD (a stable store reference), never an array derived from it: a
  // selector that returns a new value each call loops useSyncExternalStore.
  const board = useBoardStore((state) => (projectId ? (state.boardsByProjectId[projectId] ?? null) : null));
  // Files picked for the new task (task #172, design 6): staged on the desktop
  // first, then stored on the task by create_task's uploadIds.
  const draftKey = projectId ? createTaskDraftKey(projectId) : null;
  const fields = useTaskFields(draftKey, projectId ?? null, null);
  useClearTaskFieldsOnClose(draftKey);
  const { columns, columnName, picks } = fields;
  const attachmentsOffered = useBoardStore((state) => selectAttachmentsOffered(state, projectId ?? null));
  // Creating is a board write (protocol 0.33.0's grant). The FAB that opens
  // this form dims without it; a narrowing while it is open dims Create.
  const writeGranted = useGranted('board-tool-write');
  const {
    blocksSubmit: attachmentsBlockCreate,
    beginSubmit,
    submitSucceeded,
    submitFailed,
    isMounted,
  } = useTaskSheetAttachments(draftKey);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');

  const [createInFlight, setCreateInFlight] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // A Create that got no answer, whose card the form watches the board for.
  const [unconfirmedCreate, setUnconfirmedCreate] = useState<CreateBaseline | null>(null);
  // The baseline whose card has already settled. The settle effect runs again
  // whenever any of its dependencies changes identity, and the baseline stays
  // set after it settles, so without this a re-run would settle it twice.
  const settledBaselineRef = useRef<CreateBaseline | null>(null);

  /** The task exists on the desktop: its files leave the draft, and the form closes if it is still open. */
  const settleCreated = useCallback(
    (uploadIds: readonly string[]) => {
      submitSucceeded(uploadIds);
      triggerHaptic('taskCreated');
      // No data: nothing about the task, its column or its project leaves.
      trackAnalyticsEvent('task_created', {});
      if (isMounted()) router.back();
    },
    [router, submitSucceeded, isMounted],
  );

  const confirm = useCallback(() => {
    const trimmedTitle = title.trim();
    if (trimmedTitle.length === 0 || !projectId || draftKey === null) return;
    const uploadIds = beginSubmit();
    const createsBacklogItem = isBacklogDestination(columnName);
    const baseline: CreateBaseline = {
      title: trimmedTitle.slice(0, DESKTOP_TASK_TITLE_MAX_LENGTH),
      swimlaneId: createsBacklogItem ? null : (columns.find((column) => column.name === columnName)?.id ?? null),
      knownTaskIds: board?.view === 'full' ? new Set(Object.keys(board.tasksById)) : null,
      uploadIds,
    };
    // A new Create answers for itself: the last one's watch ends here.
    setUnconfirmedCreate(null);
    setCreateInFlight(true);
    setErrorMessage(null);
    void createTask({
      projectId,
      title: trimmedTitle,
      description: description.trim(),
      column: columnName,
      // Only what was picked: an untouched field is the desktop's own default.
      ...(picks.priority !== undefined ? { priority: picks.priority } : {}),
      ...(picks.labels !== undefined && picks.labels.length > 0 ? { labels: picks.labels } : {}),
      ...(uploadIds.length > 0 ? { uploadIds } : {}),
    })
      .then(() => settleCreated(uploadIds))
      .catch((error: unknown) => {
        // An expired upload is an expected condition (its files are already
        // going up again), so only every other failure is reported. A timeout
        // is reported too: it is the one count of creates that got no answer.
        if (!submitFailed(error)) reportHandledError('create-task', error);
        if (error instanceof CapabilityTimeoutError) {
          // Unconfirmed, not failed (Sentry MOBILE-P): the desktop answers once
          // the row is written, so the task may exist with only the answer
          // lost. The board settles it, and the line keeps a second tap from
          // making a second task. Re-read even with the form gone: the board
          // beneath it is where the person will look.
          refreshProjectBoard(projectId);
          if (!isMounted()) return;
          setErrorMessage(createsBacklogItem ? UNCONFIRMED_BACKLOG_CREATE_LINE : UNCONFIRMED_CREATE_LINE);
          setUnconfirmedCreate(baseline);
          return;
        }
        // Narrowed while the form was open (protocol 0.33.0): Create dims as
        // the refusal lands, what was typed stays, and no line says why.
        if (isNotGrantedRefusal(error)) return;
        const fileReason = error instanceof CapabilityError ? uploadRefusalCopy(error.code) : null;
        setErrorMessage(fileReason ?? taskActionFailureLine(error, 'Create failed - check the connection'));
      })
      .finally(() => setCreateInFlight(false));
  }, [projectId, draftKey, title, description, columnName, columns, picks, board, beginSubmit, submitFailed, isMounted, settleCreated]);

  // The card a Create with no answer made, once the board shows it. Derived
  // from the board already selected above, never a new selector: one that
  // returned a fresh value would loop useSyncExternalStore.
  const createdTaskId = useMemo(
    () => (unconfirmedCreate === null ? null : findCreatedTaskId(board, unconfirmedCreate)),
    [board, unconfirmedCreate],
  );
  useEffect(() => {
    if (createdTaskId === null || unconfirmedCreate === null || settledBaselineRef.current === unconfirmedCreate) return;
    settledBaselineRef.current = unconfirmedCreate;
    // The Create landed with its answer lost: it settles as one that succeeded.
    settleCreated(unconfirmedCreate.uploadIds);
  }, [createdTaskId, unconfirmedCreate, settleCreated]);

  return (
    <TaskFormPage
      idPrefix="create-task"
      heading="New task"
      title={{ value: title, onChangeText: setTitle, placeholder: 'Title', autoFocus: true }}
      description={{ value: description, onChangeText: setDescription, placeholder: 'Description (optional)' }}
      confirmRow={
        <TaskSheetConfirmRow
          attach={{ draftKey, projectId: projectId ?? null, available: attachmentsOffered, testID: 'create-task-attach' }}
        >
          <Button
            label={createInFlight ? 'Creating...' : 'Create task'}
            onPress={confirm}
            disabled={title.trim().length === 0 || createInFlight || attachmentsBlockCreate}
            dimmed={!writeGranted}
            testID="create-task-confirm"
          />
        </TaskSheetConfirmRow>
      }
    >
      {draftKey !== null && projectId ? (
        <>
          <TaskFieldRows idPrefix="create-task" draftKey={draftKey} projectId={projectId} taskId={null} fields={fields} />
          <AttachmentChipRow draftKey={draftKey} testID="create-task-attachments" />
        </>
      ) : null}
      {errorMessage ? (
        <Text variant="caption" color="danger">
          {errorMessage}
        </Text>
      ) : null}
    </TaskFormPage>
  );
}
