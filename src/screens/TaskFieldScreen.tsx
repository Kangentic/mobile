import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Check, CircleDashed, Tag } from 'lucide-react-native';
import type { BoardTaskWire } from '@kangentic/protocol';
import { Icon, SheetActionRow, SheetScrollerSlot, Stack, Text, TextField, useTheme } from '@/components';
import { columnGlyph } from '@/components/board/columnGlyph';
import { PriorityMeter } from '@/components/board/PriorityMeter';
import { priorityChoices } from '@/lib/priority';
import {
  clampSheetContentHeight,
  LIST_FLOOR_HEIGHT,
  PICKER_FILTER_EXTRA_HEIGHT,
  PICKER_SHEET_RESERVED_HEIGHT,
  SHEET_KEYBOARD_ALLOWANCE,
} from '@/lib/sheetContentHeights';
import { BACKLOG_COLUMN_NAME, isBacklogDestination, labelChoices, typedLabels, withLabels, withLabelToggled } from '@/lib/taskFields';
import { findTaskById, useBoardStore } from '@/state/boardStore';
import { useTaskFieldStore, type TaskFieldPicks } from '@/state/taskFieldStore';
import type { TaskFieldName } from './taskForm/TaskFieldRows';
import { useTaskFields, type TaskFields } from './taskForm/useTaskFields';

const ROW_GLYPH_SIZE = 20;
const CHECK_GLYPH_SIZE = 18;

const TITLES: Record<TaskFieldName, string> = { column: 'Column', priority: 'Priority', labels: 'Labels' };

function readParam(value: string | undefined): string | null {
  return value !== undefined && value.length > 0 ? value : null;
}

function isTaskFieldName(value: string | undefined): value is TaskFieldName {
  return value !== undefined && value in TITLES;
}

/**
 * The sheet a New task or Edit task row opens (task #180, item 24), by the
 * route's `field`. Column and Priority take one pick and close. Labels takes
 * several, so it stays open until it is swiped away, and New label adds one.
 *
 * The pick lands in the task field store rather than going back through a
 * callback, as ProjectPicker's does: a route has no parent to call.
 *
 * A capped ScrollView rather than a FlashList, as the project picker's: each
 * list is a handful a person set by hand, and the cap is about the sheet's
 * height.
 */
export function TaskFieldScreen(): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const params = useLocalSearchParams<{ field?: string; draftKey?: string; projectId?: string; taskId?: string }>();
  const field = isTaskFieldName(params.field) ? params.field : 'labels';
  const draftKey = readParam(params.draftKey);
  const projectId = readParam(params.projectId);
  const taskId = readParam(params.taskId);
  const task = useBoardStore((state) => (taskId !== null ? (findTaskById(state, taskId)?.task ?? null) : null));
  const fields = useTaskFields(draftKey, projectId, task);
  const [typingLabel, setTypingLabel] = useState(false);

  const pick = useCallback(
    (picks: TaskFieldPicks) => {
      if (draftKey !== null) useTaskFieldStore.getState().pick(draftKey, picks);
    },
    [draftKey],
  );

  // One pick closes the sheet, once: a second tap while it slides away would
  // otherwise go back again, out of the form underneath and what was typed.
  const closingRef = useRef(false);
  const pickAndClose = (picks: TaskFieldPicks): void => {
    if (closingRef.current) return;
    closingRef.current = true;
    pick(picks);
    router.back();
  };

  const listMaxHeight = clampSheetContentHeight({
    windowHeight,
    reservedHeight:
      PICKER_SHEET_RESERVED_HEIGHT +
      insets.bottom +
      (field === 'labels' ? PICKER_FILTER_EXTRA_HEIGHT : 0) +
      (typingLabel ? SHEET_KEYBOARD_ALLOWANCE : 0),
    floorHeight: LIST_FLOOR_HEIGHT,
  });
  const labels = useOfferedLabels(field === 'labels' ? projectId : null, fields, task);

  const check = <Check size={CHECK_GLYPH_SIZE} color={theme.colors.accent} />;
  const rows =
    field === 'column' ? (
      <>
        {fields.columns.map((column) => (
          <SheetActionRow
            key={column.id}
            label={column.name}
            glyph={columnGlyph(column, ROW_GLYPH_SIZE)}
            trailing={column.name === fields.columnName ? check : null}
            selected={column.name === fields.columnName}
            accessibilityRole="radio"
            disabled={false}
            onPress={() => pickAndClose({ columnName: column.name })}
            testID={`task-field-option-${column.name}`}
          />
        ))}
        {/* A column of that name is the backlog already (isBacklogDestination). */}
        {fields.columns.some((column) => isBacklogDestination(column.name)) ? null : (
          <SheetActionRow
            label={BACKLOG_COLUMN_NAME}
            glyph={<CircleDashed size={ROW_GLYPH_SIZE} color={theme.colors.textSecondary} />}
            trailing={fields.columnName === BACKLOG_COLUMN_NAME ? check : null}
            selected={fields.columnName === BACKLOG_COLUMN_NAME}
            accessibilityRole="radio"
            disabled={false}
            onPress={() => pickAndClose({ columnName: BACKLOG_COLUMN_NAME })}
            testID={`task-field-option-${BACKLOG_COLUMN_NAME}`}
          />
        )}
      </>
    ) : field === 'priority' ? (
      priorityChoices(fields.priorityScale ?? []).map((level) => (
        <SheetActionRow
          key={level.level}
          label={level.label}
          glyph={<PriorityMeter level={level} />}
          trailing={level.level === fields.priority ? check : null}
          selected={level.level === fields.priority}
          accessibilityRole="radio"
          disabled={false}
          onPress={() => pickAndClose({ priority: level.level })}
          testID={`task-field-option-${level.label}`}
        />
      ))
    ) : (
      labels.map((label) => (
        <SheetActionRow
          key={label}
          label={label}
          glyph={<Tag size={ROW_GLYPH_SIZE} color={theme.colors.textSecondary} />}
          trailing={fields.labels.includes(label) ? check : null}
          selected={fields.labels.includes(label)}
          accessibilityRole="checkbox"
          disabled={false}
          onPress={() => pick({ labels: withLabelToggled(fields.labels, label) })}
          testID={`task-field-option-${label}`}
        />
      ))
    );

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
      testID="task-field-sheet"
    >
      <Stack gap="sm">
        <Text variant="title">{TITLES[field]}</Text>
        {field !== 'labels' || labels.length > 0 ? (
          <SheetScrollerSlot>
            <ScrollView style={{ maxHeight: listMaxHeight }} nestedScrollEnabled keyboardShouldPersistTaps="handled" testID="task-field-list">
              <Stack gap="xs">{rows}</Stack>
            </ScrollView>
          </SheetScrollerSlot>
        ) : null}
        {field === 'labels' ? (
          <NewLabelRow
            typing={typingLabel}
            onTypingChange={setTypingLabel}
            onAdd={(text) => {
              const added = typedLabels(text);
              if (added.length === 0) return;
              pick({ labels: withLabels(fields.labels, added), addedLabels: withLabels(fields.picks.addedLabels ?? [], added) });
            }}
          />
        ) : null}
      </Stack>
    </View>
  );
}

/**
 * The labels the sheet lists: every one on the board's cards, the task's own,
 * and any typed on this form. Labels used only in the Backlog or Done are not
 * among them, because the phone is not sent those.
 */
function useOfferedLabels(projectId: string | null, fields: TaskFields, task: BoardTaskWire | null): string[] {
  const tasksById = useBoardStore((state) => (projectId !== null ? state.boardsByProjectId[projectId]?.tasksById : undefined));
  return useMemo(
    () =>
      labelChoices(
        ...Object.values(tasksById ?? {}).map((held) => held.labels),
        task?.labels ?? [],
        fields.labels,
        fields.picks.addedLabels ?? [],
      ),
    [tasksById, task, fields.labels, fields.picks.addedLabels],
  );
}

/**
 * New label, last under the list: a row that becomes a text field. Enter adds
 * what was typed and leaves the field open for another; leaving the field, or
 * the sheet, adds it too, as the desktop's does.
 */
function NewLabelRow({
  typing,
  onTypingChange,
  onAdd,
}: {
  typing: boolean;
  onTypingChange: (typing: boolean) => void;
  onAdd: (text: string) => void;
}): React.JSX.Element {
  const [text, setText] = useState('');
  // Read by the cleanup below, which runs once and would hold the first text.
  const addOnCloseRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    addOnCloseRef.current = () => onAdd(text);
  });
  useEffect(() => () => addOnCloseRef.current(), []);

  if (!typing) {
    return (
      <SheetActionRow
        label="New label"
        glyph={<Icon name="add" color="secondary" size={ROW_GLYPH_SIZE} />}
        disabled={false}
        onPress={() => onTypingChange(true)}
        testID="task-field-new-label"
      />
    );
  }
  const finish = (): void => {
    onAdd(text);
    setText('');
    onTypingChange(false);
  };
  return (
    <TextField
      value={text}
      onChangeText={setText}
      placeholder="New label"
      autoFocus
      autoCapitalize="none"
      returnKeyType="done"
      submitBehavior="submit"
      onSubmitEditing={() => {
        if (text.trim().length === 0) {
          finish();
          return;
        }
        onAdd(text);
        setText('');
      }}
      onBlur={finish}
      testID="task-field-new-label-input"
    />
  );
}

const styles = StyleSheet.create({
  container: {
    // Not flex: 1 - 'fitToContents' needs measurable content.
    width: '100%',
  },
});
