import React, { useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import { Badge, MarkdownBlock, Row, SheetScrollerSlot, Stack, Text, useTheme } from '@/components';
import { PriorityMeter } from '@/components/board/PriorityMeter';
import { priorityLevelFor } from '@/lib/priority';
import { LIST_FLOOR_HEIGHT, TASK_DETAILS_SHEET_RESERVED_HEIGHT, clampSheetContentHeight } from '@/lib/sheetContentHeights';
import { useActivityStore } from '@/state/activityStore';
import { findTaskById, selectPriorityScale, selectTaskRow, useBoardStore } from '@/state/boardStore';
import { formatCost } from '@/taskReport/format';

/**
 * An open task's details as a native form sheet, read only (task #180 item
 * 19): its priority, its labels, its whole description, and what its session
 * has cost so far. Opened by a tap on the session screen's title or the strip
 * under it. The desktop shows the same in a side panel of its task window.
 *
 * The description scrolls inside the sheet; a row with nothing to say is not
 * drawn.
 */
export function TaskDetailsScreen(): React.JSX.Element {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const params = useLocalSearchParams<{ taskId?: string }>();
  const taskId = params.taskId !== undefined && params.taskId.length > 0 ? params.taskId : null;

  const locatedTask = useBoardStore((state) => selectTaskRow(state, taskId));
  const locatedProjectId = useBoardStore((state) => (taskId === null ? null : (findTaskById(state, taskId)?.projectId ?? null)));
  // Held, because a session swap can take the task off the board for a second
  // or two under an open sheet (the 'sessions' projection).
  const [held, setHeld] = useState({ task: locatedTask, projectId: locatedProjectId });
  if (locatedTask !== null && (held.task !== locatedTask || held.projectId !== locatedProjectId)) {
    setHeld({ task: locatedTask, projectId: locatedProjectId });
  }
  const task = locatedTask ?? held.task;
  const priorityScale = useBoardStore((state) => selectPriorityScale(state, locatedProjectId ?? held.projectId));
  const priorityLevel = priorityLevelFor(task?.priority, priorityScale);
  const sessionId = task?.session_id ?? null;
  const costUsd = useActivityStore((state) => (sessionId === null ? null : (state.bySessionId[sessionId]?.usage?.cost.totalCostUsd ?? null)));
  const costShown = costUsd !== null && costUsd > 0;

  const labels = task?.labels ?? [];
  const description = task?.description ?? '';
  const detailsMaxHeight = clampSheetContentHeight({
    windowHeight,
    reservedHeight: TASK_DETAILS_SHEET_RESERVED_HEIGHT + insets.bottom,
    floorHeight: LIST_FLOOR_HEIGHT,
  });

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: theme.colors.surfaceOverlay, padding: theme.spacing.lg, paddingBottom: theme.spacing.xl + insets.bottom },
      ]}
      testID="task-details-sheet"
    >
      <Stack gap="md">
        <Text variant="title" testID="task-details-title">
          {task?.title ?? 'Task'}
        </Text>
        <SheetScrollerSlot>
          {/* nestedScrollEnabled: on Android a sheet takes a downward drag for
              itself unless its scroller says it can scroll. */}
          <ScrollView style={{ maxHeight: detailsMaxHeight }} nestedScrollEnabled testID="task-details-scroll">
            <Stack gap="md">
              {priorityLevel !== null || labels.length > 0 ? (
                <Row gap="sm" style={styles.badges}>
                  {priorityLevel !== null ? (
                    <Badge
                      label={priorityLevel.label}
                      icon={<PriorityMeter level={priorityLevel} testID="task-details-priority-meter" />}
                      testID="task-details-priority"
                    />
                  ) : null}
                  {labels.map((label) => (
                    <Badge key={label} label={label} testID={`task-details-label-${label}`} />
                  ))}
                </Row>
              ) : null}
              {description.trim().length > 0 ? (
                <MarkdownBlock markdown={description} flavor="github" testID="task-details-description" />
              ) : (
                <Text color="muted" testID="task-details-no-description">
                  No description
                </Text>
              )}
            </Stack>
          </ScrollView>
        </SheetScrollerSlot>
        {costShown ? (
          <>
            <View style={[styles.rule, { backgroundColor: theme.colors.border }]} />
            <Row style={styles.costRow} testID="task-details-cost">
              <Text color="secondary">Cost</Text>
              <Text variant="bodyStrong">{formatCost(costUsd)}</Text>
            </Row>
          </>
        ) : null}
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    // Not flex: 1 - 'fitToContents' needs measurable content.
    width: '100%',
  },
  badges: {
    flexWrap: 'wrap',
  },
  rule: {
    height: StyleSheet.hairlineWidth,
  },
  costRow: {
    justifyContent: 'space-between',
  },
});
