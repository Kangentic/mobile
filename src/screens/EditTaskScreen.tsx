import React, { useCallback, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { BoardTaskWire } from '@kangentic/protocol';
import { Button, Stack, Text, TextField, useTheme } from '@/components';
import { AttachmentChipRow } from '@/components/composer/AttachmentChipRow';
import { TaskSheetConfirmRow } from '@/components/composer/TaskSheetAttachButton';
import { useTaskSheetAttachments } from '@/components/composer/useTaskSheetAttachments';
import { CapabilityError, isNotGrantedRefusal } from '@/channel';
import { uploadRefusalCopy } from '@/attachments/attachmentRules';
import { editTaskDraftKey } from '@/attachments/attachmentTargets';
import { updateTaskFields } from '@/connection/actions';
import { findTaskById, selectAttachmentsOffered, useBoardStore, useGranted } from '@/state/boardStore';
import {
  alignHeightToTextLineGrid,
  ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT,
  ATTACHMENT_COUNT_LINE_EXTRA_HEIGHT,
  clampSheetContentHeight,
  DESCRIPTION_FLOOR_HEIGHT,
  EDIT_SHEET_RESERVED_HEIGHT,
  SHEET_KEYBOARD_ALLOWANCE,
} from '@/lib/sheetContentHeights';
import { DESKTOP_TASK_TITLE_MAX_LENGTH } from '@/lib/taskTitle';

/** The short-description resting height, when the window's cap leaves room. */
const DESCRIPTION_PREFERRED_MIN_HEIGHT = 160;

/** Edit task's line about the files the task already carries (design 6), from the board row's count. */
export function existingAttachmentsLine(attachmentCount: number): string | null {
  if (attachmentCount <= 0) return null;
  return attachmentCount === 1 ? '1 file already on this task' : `${attachmentCount} files already on this task`;
}

/**
 * Edit a task's title/description, as a native form sheet route.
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
  return task ? <EditTaskForm key={task.id} task={task} /> : <View />;
}

function EditTaskForm({ task }: { task: BoardTaskWire }): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [saveInFlight, setSaveInFlight] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Files picked for the task (task #172, design 6), stored on it by
  // update_task's uploadIds. A workflow task takes none, as on the desktop.
  const draftKey = editTaskDraftKey(task.id);
  // Design B1 (protocol 0.33.0): a phone without board-tool-write still opens
  // the sheet, from a sessionless card's tap, to READ the task. Title and
  // Description take no edits, and the paperclip and Save dim. A narrowing
  // while it is open keeps what was typed.
  const writeGranted = useGranted('board-tool-write');
  const attachmentsOffered = useBoardStore((state) => selectAttachmentsOffered(state, projectId ?? null));
  const attachmentsAvailable = attachmentsOffered && writeGranted && (task.workflow === null || task.workflow === undefined);
  const {
    hasAttachments,
    readyCount: readyAttachmentCount,
    blocksSubmit: attachmentsBlockSave,
    beginSubmit,
    submitSucceeded,
    submitFailed,
    isMounted,
  } = useTaskSheetAttachments(draftKey);
  const existingAttachments = existingAttachmentsLine(task.attachment_count);

  /**
   * The description box is sized by its CONTENT, not pinned: a multiline
   * TextInput with no fixed height grows to fit, and 'fitToContents' grows
   * the sheet with it. So a long description opens a tall sheet and a short
   * one does not reserve dead space - which a fixed height gets wrong in
   * both directions at once. Past the cap the box scrolls internally, the
   * honest trade for a description longer than a phone screen. See
   * CreateTaskScreen for why this is a cap and not a flex or a fractional
   * detent.
   *
   * The cap derives from the window height so the whole keyboard-up sheet
   * fits above the keyboard on small phones too (a fixed 420 hid the Save
   * button behind the keyboard in the 2026-08-15 iOS tester recording), and
   * it is aligned to the text line grid so an overflowing description clips
   * at a whole line instead of mid-line. The chip row and the existing-files
   * line join the budget while they show; the four-line floor still fits an
   * 852pt window with both (pinned in tests/unit/sheetContentHeights.test.ts).
   */
  const descriptionMaxHeight = alignHeightToTextLineGrid({
    height: clampSheetContentHeight({
      windowHeight,
      reservedHeight:
        EDIT_SHEET_RESERVED_HEIGHT +
        (hasAttachments ? ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT : 0) +
        (existingAttachments !== null ? ATTACHMENT_COUNT_LINE_EXTRA_HEIGHT : 0) +
        insets.bottom +
        SHEET_KEYBOARD_ALLOWANCE,
      floorHeight: DESCRIPTION_FLOOR_HEIGHT,
    }),
    lineHeight: theme.typography.body.lineHeight,
    verticalPadding: 2 * theme.spacing.sm,
  });

  const trimmedTitle = title.trim().slice(0, DESKTOP_TASK_TITLE_MAX_LENGTH);
  const titleChanged = trimmedTitle !== task.title;
  const descriptionChanged = description !== task.description;
  const saveDisabled =
    saveInFlight ||
    trimmedTitle.length === 0 ||
    attachmentsBlockSave ||
    (!titleChanged && !descriptionChanged && readyAttachmentCount === 0);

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
        const fileReason = error instanceof CapabilityError ? uploadRefusalCopy(error.code) : null;
        setErrorMessage(fileReason ?? (error instanceof Error ? error.message : 'Edit failed - check the connection'));
      })
      .finally(() => setSaveInFlight(false));
  }, [
    projectId,
    task.id,
    titleChanged,
    descriptionChanged,
    trimmedTitle,
    description,
    router,
    beginSubmit,
    submitSucceeded,
    submitFailed,
    isMounted,
  ]);

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.surfaceOverlay,
          padding: theme.spacing.lg,
          paddingBottom: theme.spacing.xl + insets.bottom,
        },
      ]}
      testID="edit-task-sheet"
    >
      <Stack gap="sm">
        <Text variant="title">Edit task</Text>
        <TextField
          value={title}
          onChangeText={setTitle}
          editable={writeGranted}
          placeholder="Title"
          testID="edit-task-title"
        />
        {/* Plain TextField, not DictationTextField - see CreateTaskScreen for why. */}
        <TextField
          value={description}
          onChangeText={setDescription}
          editable={writeGranted}
          placeholder="Description"
          multiline
          testID="edit-task-description"
          style={{
            maxHeight: descriptionMaxHeight,
            // minHeight follows the cap: in layout, minHeight beats maxHeight,
            // so a fixed floor above a tiny window's cap would grow the box
            // right back past it.
            minHeight: Math.min(DESCRIPTION_PREFERRED_MIN_HEIGHT, descriptionMaxHeight),
          }}
        />
        <AttachmentChipRow draftKey={draftKey} inSheet testID="edit-task-attachments" />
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
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    // Deliberately not flex: 1 - 'fitToContents' needs measurable content.
    width: '100%',
  },
});
