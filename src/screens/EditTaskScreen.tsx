import React, { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { BoardTaskWire } from '@kangentic/protocol';
import { Button, Screen, Text } from '@/components';
import { AttachmentChipRow } from '@/components/composer/AttachmentChipRow';
import { TaskSheetConfirmRow } from '@/components/composer/TaskSheetAttachButton';
import { useTaskSheetAttachments } from '@/components/composer/useTaskSheetAttachments';
import { CapabilityError, isNotGrantedRefusal, taskActionFailureLine } from '@/channel';
import { uploadRefusalCopy } from '@/attachments/attachmentRules';
import { editTaskDraftKey } from '@/attachments/attachmentTargets';
import { updateTaskFields } from '@/connection/actions';
import { findTaskById, selectAttachmentsOffered, useBoardStore, useGranted } from '@/state/boardStore';
import { sameLabels } from '@/lib/taskFields';
import { DESKTOP_TASK_TITLE_MAX_LENGTH } from '@/lib/taskTitle';
import { TaskFieldRows } from './taskForm/TaskFieldRows';
import { TaskFormHeader, TaskFormPage } from './taskForm/TaskFormPage';
import { useClearTaskFieldsOnClose, useTaskFields } from './taskForm/useTaskFields';

/** Edit task's line about the files the task already carries (design 6), from the board row's count. */
export function existingAttachmentsLine(attachmentCount: number): string | null {
  if (attachmentCount <= 0) return null;
  return attachmentCount === 1 ? '1 file already on this task' : `${attachmentCount} files already on this task`;
}

/**
 * Edit a task's title, description, priority and labels, as a full screen
 * (TaskFormPage has the layout).
 *
 * Save stays disabled until something actually changed and sends only the
 * changed fields, so an untouched open cannot overwrite a field the desktop
 * changed underneath.
 */
export function EditTaskScreen(): React.JSX.Element {
  const { taskId } = useLocalSearchParams<{ taskId?: string; projectId?: string }>();
  const task = useBoardStore((state) => (taskId ? (findTaskById(state, taskId)?.task ?? null) : null));
  // Keyed on the task id so opening a different task always starts from that
  // task's current values rather than the previous one's edits.
  if (task) return <EditTaskForm key={task.id} task={task} />;
  // A task the phone does not hold, or no longer does: nothing to edit, and a
  // way back.
  return (
    <Screen testID="edit-task-missing">
      <TaskFormHeader idPrefix="edit-task" heading="Edit task" />
    </Screen>
  );
}

function EditTaskForm({ task }: { task: BoardTaskWire }): React.JSX.Element {
  const router = useRouter();
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  // What the form opened with, and so what typing is measured against: a field
  // the desktop changes meanwhile is not an edit made here, and Save must not
  // put the old words back over it.
  const [opened] = useState({ title: task.title, description: task.description });
  const [title, setTitle] = useState(opened.title);
  const [description, setDescription] = useState(opened.description);
  const [saveInFlight, setSaveInFlight] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Files picked for the task (task #172, design 6), stored on it by
  // update_task's uploadIds. A workflow task takes none, as on the desktop.
  const draftKey = editTaskDraftKey(task.id);
  const fields = useTaskFields(draftKey, projectId ?? null, task);
  useClearTaskFieldsOnClose(draftKey);
  // Design B1 (protocol 0.33.0): a phone without board-tool-write still opens
  // the form, from a sessionless card's tap, to READ the task. Title and
  // Description take no edits, and the rows, the paperclip and Save dim. A
  // narrowing while it is open keeps what was typed.
  const writeGranted = useGranted('board-tool-write');
  const attachmentsOffered = useBoardStore((state) => selectAttachmentsOffered(state, projectId ?? null));
  const attachmentsAvailable = attachmentsOffered && writeGranted && (task.workflow === null || task.workflow === undefined);
  const {
    readyCount: readyAttachmentCount,
    blocksSubmit: attachmentsBlockSave,
    beginSubmit,
    submitSucceeded,
    submitFailed,
    isMounted,
  } = useTaskSheetAttachments(draftKey);
  const existingAttachments = existingAttachmentsLine(task.attachment_count);

  const trimmedTitle = title.trim().slice(0, DESKTOP_TASK_TITLE_MAX_LENGTH);
  const titleChanged = trimmedTitle !== opened.title;
  const descriptionChanged = description !== opened.description;
  // Read from what was picked, for the same reason.
  const { priority: pickedPriority, labels: pickedLabels } = fields.picks;
  const newPriority = pickedPriority !== undefined && pickedPriority !== task.priority ? pickedPriority : null;
  const newLabels = pickedLabels !== undefined && !sameLabels(pickedLabels, task.labels) ? pickedLabels : null;
  const saveDisabled =
    saveInFlight ||
    trimmedTitle.length === 0 ||
    attachmentsBlockSave ||
    (!titleChanged && !descriptionChanged && newPriority === null && newLabels === null && readyAttachmentCount === 0);

  const confirm = useCallback(() => {
    if (!projectId) return;
    const uploadIds = beginSubmit();
    setSaveInFlight(true);
    setErrorMessage(null);
    void updateTaskFields({
      projectId,
      taskId: task.id,
      ...(titleChanged ? { title: trimmedTitle } : {}),
      ...(descriptionChanged ? { description } : {}),
      ...(newPriority !== null ? { priority: newPriority } : {}),
      ...(newLabels !== null ? { labels: newLabels } : {}),
      ...(uploadIds.length > 0 ? { uploadIds } : {}),
    })
      .then(() => {
        submitSucceeded(uploadIds);
        if (isMounted()) router.back();
      })
      .catch((error: unknown) => {
        // An expired upload's files are already going up again (the hook);
        // Edit task reports no failure yet (an owed site, crash-reporting-scope.md).
        submitFailed(error);
        // Narrowed a moment before the tap: Save dims as the refusal lands.
        if (isNotGrantedRefusal(error)) return;
        // A timeout stays open like any failure, where Move and Archive close:
        // if the save never arrived, closing would lose what was typed.
        const fileReason = error instanceof CapabilityError ? uploadRefusalCopy(error.code) : null;
        setErrorMessage(fileReason ?? taskActionFailureLine(error, 'Edit failed - check the connection'));
      })
      .finally(() => setSaveInFlight(false));
  }, [
    projectId,
    task.id,
    titleChanged,
    descriptionChanged,
    trimmedTitle,
    description,
    newPriority,
    newLabels,
    router,
    beginSubmit,
    submitSucceeded,
    submitFailed,
    isMounted,
  ]);

  return (
    <TaskFormPage
      idPrefix="edit-task"
      heading="Edit task"
      title={{ value: title, onChangeText: setTitle, placeholder: 'Title', editable: writeGranted }}
      description={{ value: description, onChangeText: setDescription, placeholder: 'Description', editable: writeGranted }}
      confirmRow={
        <TaskSheetConfirmRow
          attach={{ draftKey, projectId: projectId ?? null, available: attachmentsAvailable, testID: 'edit-task-attach' }}
        >
          <Button
            label={saveInFlight ? 'Saving...' : 'Save changes'}
            onPress={confirm}
            disabled={saveDisabled}
            dimmed={!writeGranted}
            testID="edit-task-save"
          />
        </TaskSheetConfirmRow>
      }
    >
      {projectId ? (
        <TaskFieldRows
          idPrefix="edit-task"
          draftKey={draftKey}
          projectId={projectId}
          taskId={task.id}
          fields={fields}
          dimmed={!writeGranted}
        />
      ) : null}
      <AttachmentChipRow draftKey={draftKey} testID="edit-task-attachments" />
      {existingAttachments !== null ? (
        <Text variant="caption" color="secondary" testID="edit-task-attachment-count">
          {existingAttachments}
        </Text>
      ) : null}
      {errorMessage ? (
        <Text variant="caption" color="danger">
          {errorMessage}
        </Text>
      ) : null}
    </TaskFormPage>
  );
}
