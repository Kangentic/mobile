import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { BoardTaskWire } from '@kangentic/protocol';
import { Button, Stack, Text, TextField, useTheme } from '@/components';
import { AttachmentChipRow } from '@/components/composer/AttachmentChipRow';
import { TaskSheetAttachButton } from '@/components/composer/TaskSheetAttachButton';
import { CapabilityError } from '@/channel';
import { editTaskDraftKey } from '@/attachments/attachmentTargets';
import { updateTaskFields } from '@/connection/actions';
import {
  clearSentAttachments,
  discardDraftAttachments,
  isExpiredUploadRefusal,
  refreshExpiredAttachments,
} from '@/connection/attachmentActions';
import { selectDraftBlocksSubmit, selectDraftItems, selectReadyUploadIds, useAttachmentStore } from '@/state/attachmentStore';
import { findTaskById, selectAttachmentsOffered, useBoardStore } from '@/state/boardStore';
import {
  alignHeightToTextLineGrid,
  ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT,
  ATTACHMENT_COUNT_LINE_EXTRA_HEIGHT,
  clampSheetContentHeight,
  DESCRIPTION_FLOOR_HEIGHT,
  EDIT_SHEET_RESERVED_HEIGHT,
  SHEET_KEYBOARD_ALLOWANCE,
} from '@/lib/sheetContentHeights';

const TASK_TITLE_MAX_LENGTH = 200;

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
  const attachmentsOffered = useBoardStore((state) => selectAttachmentsOffered(state, projectId ?? null));
  const attachmentsAvailable = attachmentsOffered && (task.workflow === null || task.workflow === undefined);
  const hasAttachments = useAttachmentStore((state) => selectDraftItems(state, draftKey).length > 0);
  const readyAttachmentCount = useAttachmentStore((state) => selectReadyUploadIds(state, draftKey).length);
  const attachmentsBlockSave = useAttachmentStore((state) => selectDraftBlocksSubmit(state, draftKey));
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

  const trimmedTitle = title.trim().slice(0, TASK_TITLE_MAX_LENGTH);
  const titleChanged = trimmedTitle !== task.title;
  const descriptionChanged = description !== task.description;
  const saveDisabled =
    saveInFlight ||
    trimmedTitle.length === 0 ||
    attachmentsBlockSave ||
    (!titleChanged && !descriptionChanged && readyAttachmentCount === 0);

  // Set once a save carried the draft's files, so leaving the sheet does not
  // discard uploads the desktop is storing on the task.
  const draftSentRef = useRef(false);
  useEffect(
    () => () => {
      // Closed without Save: nothing picked here stays on the desktop against
      // the device's upload cap.
      if (!draftSentRef.current) discardDraftAttachments(draftKey);
    },
    [draftKey],
  );

  const confirm = useCallback(() => {
    if (!projectId) return;
    const uploadIds = selectReadyUploadIds(useAttachmentStore.getState(), draftKey);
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
        draftSentRef.current = true;
        clearSentAttachments(draftKey);
        router.back();
      })
      .catch((error: unknown) => {
        // The desktop no longer holds a picked file: send those again and let
        // the person tap Save once they are back.
        if (isExpiredUploadRefusal(error)) void refreshExpiredAttachments(draftKey);
        setErrorMessage(
          error instanceof CapabilityError || error instanceof Error
            ? error.message
            : 'Edit failed - check the connection',
        );
      })
      .finally(() => setSaveInFlight(false));
  }, [projectId, draftKey, task.id, titleChanged, descriptionChanged, trimmedTitle, description, router]);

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
        <TextField value={title} onChangeText={setTitle} placeholder="Title" testID="edit-task-title" />
        {/* Plain TextField, not DictationTextField - see CreateTaskScreen for why. */}
        <TextField
          value={description}
          onChangeText={setDescription}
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
        {/* The paperclip shares Save's row (planning pick on #169). */}
        <View style={[styles.confirmRow, { gap: theme.spacing.sm }]}>
          <TaskSheetAttachButton
            draftKey={draftKey}
            projectId={projectId ?? null}
            available={attachmentsAvailable}
            testID="edit-task-attach"
          />
          <View style={styles.confirmButton}>
            <Button
              label={saveInFlight ? 'Saving...' : 'Save changes'}
              onPress={confirm}
              disabled={saveDisabled}
              testID="edit-task-save"
            />
          </View>
        </View>
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({
  confirmRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  confirmButton: {
    flex: 1,
  },
  container: {
    // Deliberately not flex: 1 - 'fitToContents' needs measurable content.
    width: '100%',
  },
});
