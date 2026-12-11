import React from 'react';
import { Keyboard, Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Icon, Text, useTheme } from '@/components';
import { columnGlyph } from '@/components/board/columnGlyph';
import { PriorityMeter } from '@/components/board/PriorityMeter';
import { priorityLevelFor } from '@/lib/priority';
import type { TaskFields } from './useTaskFields';

/** A field a form picks from a sheet, as the `/task-field` route names it. */
export type TaskFieldName = 'column' | 'priority' | 'labels';

const ROW_GLYPH_SIZE = 16;
/** A row's value, when the task has none. */
const NO_LABELS_VALUE = 'None';

export interface TaskFieldRowsProps {
  /** `create-task` or `edit-task`: the rows' testIDs start with it. */
  idPrefix: string;
  draftKey: string;
  projectId: string;
  /** The task being edited; null on New task, the only form with a Column row. */
  taskId: string | null;
  fields: TaskFields;
  /** Edit task on a phone that may not write (protocol 0.33.0): the rows stay, dimmed and inert. */
  dimmed?: boolean;
}

/**
 * The rows under the description on New task and Edit task (task #180, item
 * 24): one each for Column, Priority and Labels, showing its value and opening
 * its sheet. Priority is the project's own scale, so a desktop that sends none
 * gets no row.
 */
export function TaskFieldRows({ idPrefix, draftKey, projectId, taskId, fields, dimmed = false }: TaskFieldRowsProps): React.JSX.Element {
  const router = useRouter();

  const open = (field: TaskFieldName): void => {
    // The keyboard goes first: the sheet has its own bottom edge to sit on.
    Keyboard.dismiss();
    router.push({ pathname: '/task-field', params: { field, draftKey, projectId, ...(taskId !== null ? { taskId } : {}) } });
  };

  const column = fields.columns.find((candidate) => candidate.name === fields.columnName) ?? null;
  const priorityLevel = priorityLevelFor(fields.priority, fields.priorityScale);
  return (
    <>
      {taskId === null ? (
        <TaskFieldRow
          name="Column"
          value={fields.columnName}
          glyph={column !== null ? columnGlyph(column, ROW_GLYPH_SIZE) : null}
          dimmed={dimmed}
          onPress={() => open('column')}
          testID={`${idPrefix}-column`}
        />
      ) : null}
      {fields.priorityScale !== null ? (
        <TaskFieldRow
          name="Priority"
          // The bottom of the scale draws no meter, as on a card, so its name stands alone.
          value={priorityLevel?.label ?? fields.priorityScale[0]?.label ?? NO_LABELS_VALUE}
          glyph={priorityLevel !== null ? <PriorityMeter level={priorityLevel} /> : null}
          dimmed={dimmed}
          onPress={() => open('priority')}
          testID={`${idPrefix}-priority`}
        />
      ) : null}
      <TaskFieldRow
        name="Labels"
        value={fields.labels.length > 0 ? fields.labels.join(', ') : NO_LABELS_VALUE}
        glyph={null}
        dimmed={dimmed}
        onPress={() => open('labels')}
        testID={`${idPrefix}-labels`}
      />
    </>
  );
}

function TaskFieldRow({
  name,
  value,
  glyph,
  dimmed,
  onPress,
  testID,
}: {
  name: string;
  value: string;
  glyph: React.ReactNode;
  dimmed: boolean;
  onPress: () => void;
  testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}: ${value}`}
      accessibilityState={{ disabled: dimmed }}
      disabled={dimmed}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.row,
        {
          minHeight: theme.minTouchSize,
          gap: theme.spacing.sm,
          paddingHorizontal: theme.spacing.md,
          borderRadius: theme.radii.md,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surfaceRaised,
          opacity: dimmed ? theme.dimmedOpacity : pressed ? 0.7 : 1,
        },
      ]}
    >
      {/* The name takes what the value leaves, so it is never the one that
          measures narrow in this flex row and clips (Android). */}
      <Text variant="body" color="secondary" numberOfLines={1} style={styles.name}>
        {name}
      </Text>
      <View style={[styles.value, { gap: theme.spacing.sm }]}>
        {glyph}
        <Text variant="bodyStrong" numberOfLines={1} style={styles.valueText}>
          {value}
        </Text>
      </View>
      <Icon name="chevron-down" color="muted" size={ROW_GLYPH_SIZE} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  name: {
    flex: 1,
  },
  value: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    maxWidth: '70%',
  },
  valueText: {
    flexShrink: 1,
  },
});
