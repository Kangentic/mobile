import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { UnsavedWorkRefusalPayload } from '@kangentic/protocol';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import { Badge, Button, Icon, Row, SheetScrollerSlot, Stack, Text, sheetRowSurface, useTheme } from '@/components';
import { UnsavedWorkAsk } from '@/components/board/UnsavedWorkAsk';
import { CapabilityTimeoutError, isNotGrantedRefusal, taskActionFailureLine, unsavedWorkRefusal } from '@/channel';
import { moveTaskOptimistic } from '@/connection/actions';
import { reportHandledError } from '@/observability/crashReporting';
import {
  desktopAsksBeforeDeletingWork,
  isDoneColumn,
  selectColumnsOrdered,
  selectColumnTaskCount,
  useBoardStore,
  useGranted,
} from '@/state/boardStore';
import { triggerHaptic } from '@/lib/haptics';
import { unsavedWorkQuestion } from '@/lib/unsavedWork';
import { workflowMoveTargetIds } from '@/workflow/workflowMove';
import { normalizeWorkflowState } from '@/workflow/workflowState';
import {
  clampSheetContentHeight,
  LIST_FLOOR_HEIGHT,
  MOVE_SHEET_RESERVED_HEIGHT,
} from '@/lib/sheetContentHeights';
import { useLiveOrArchivedTask } from './board/useLiveOrArchivedTask';

/** The current column is not a target, so it recedes behind the choices. */
const CURRENT_COLUMN_OPACITY = 0.55;
/** A column a workflow refuses: the disabled strength every sheet row uses (SheetActionRow). */
const REFUSED_COLUMN_OPACITY = 0.4;

/**
 * Move a task to another column, as a native form sheet route.
 *
 * Being a route also collapses three copies of this flow into one: the board,
 * the triage feed and the session screen each held their own visible/inFlight/
 * error state and their own moveTaskOptimistic call. They now all navigate
 * here, so the target-position rule (always append to the bottom of the target
 * column, the one true Kanban convention) is stated once.
 *
 * A move into To Do or Done that the desktop refuses because it would delete
 * work turns the sheet into the question (`UnsavedWorkAsk`, design decision 2
 * M1). Backing out returns to the list with the pick kept.
 */
export function MoveTaskScreen(): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { taskId, projectId } = useLocalSearchParams<{ taskId?: string; projectId?: string }>();
  // Keeps the column list inside the sheet rather than growing it past the
  // screen: 'fitToContents' sizes the sheet to its content, so a board with
  // enough columns would otherwise push the Move button below the fold with no
  // way to scroll down to it. The cap derives from the window height, and the
  // reserve (everything else this sheet needs around the list) is budgeted in
  // sheetContentHeights.ts next to the math that consumes it.
  //
  // A capped ScrollView rather than a FlashList because a board's columns are
  // a handful, set by hand on the desktop - the cap is about the sheet's
  // height, not about virtualizing a list that grows without bound.
  const listMaxHeight = clampSheetContentHeight({
    windowHeight,
    reservedHeight: MOVE_SHEET_RESERVED_HEIGHT + insets.bottom,
    floorHeight: LIST_FLOOR_HEIGHT,
  });

  // Select stable store references only; derive the arrays with useMemo. A
  // selector that returns a fresh array every render loops useSyncExternalStore.
  const board = useBoardStore((state) => (projectId ? (state.boardsByProjectId[projectId] ?? null) : null));
  // A finished task's row is in the archive, not on the board, and it moves
  // back out of Done from here as any other card moves (design item 3), To Do
  // aside on a desktop that cannot ask first.
  const task = useLiveOrArchivedTask(taskId ?? null);
  const columns = useMemo(() => (board ? selectColumnsOrdered(board) : []), [board]);

  // The columns a hand may move this task to (protocol 0.21.0): every other
  // column for an ordinary task; for a workflow task, the desktop's rule
  // (workflowAllowsMove). To Do also needs a desktop that asks before it
  // deletes work, for a finished task or a paused workflow's. A refused column
  // stays listed and disabled, with no reason, as the desktop's menu keeps it
  // (design sign-off, screens 3 to 5).
  const desktopAsksFirst = desktopAsksBeforeDeletingWork(board);
  const allowedColumnIds = useMemo(
    () => (task ? workflowMoveTargetIds(task, columns, desktopAsksFirst) : new Set<string>()),
    [task, columns, desktopAsksFirst],
  );

  const [chosenColumnId, setChosenColumnId] = useState<string | null>(null);
  // A running workflow's `gate_target_id` is chosen already (screen 4): on a
  // current desktop the next column on a stopped card's route, the move a
  // person is most likely waiting to make; before v0.55.0 a human gate's one
  // open column. Keyed on that column itself, never on "one column open": a
  // paused card can have only Done open (To Do is refused on a desktop that
  // cannot ask first), and pre-choosing it would put the archive the hub
  // refuses one tap away. A pick a newer row
  // has since refused falls back to it, or to nothing. A held card (its own
  // automations paused, which only a desktop before v0.55.0 sends) gets none
  // either: that desktop names no next step for one, since the person moves
  // it on, and the optimistic hold can briefly leave a stale gate here.
  const gateTargetId =
    task?.workflow && normalizeWorkflowState(task.workflow.state) === 'running' && task.automations_disabled !== true
      ? task.workflow.gate_target_id
      : null;
  const gateColumnId = gateTargetId !== null && allowedColumnIds.has(gateTargetId) ? gateTargetId : null;
  const selectedColumnId = chosenColumnId !== null && allowedColumnIds.has(chosenColumnId) ? chosenColumnId : gateColumnId;
  const [moveInFlight, setMoveInFlight] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // The move the desktop refused for the work it would delete, while the
  // person is being asked about it.
  const [unsavedMove, setUnsavedMove] = useState<{ columnId: string; work: UnsavedWorkRefusalPayload } | null>(null);
  // Narrowed while the sheet is open (protocol 0.33.0): it stays open, the
  // pick is kept, and Move dims.
  const moveGranted = useGranted('move-task');

  // The sheet can be swiped away while the move is in flight, and a late
  // `router.back()` would then pop the screen beneath it.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const moveTo = useCallback(
    (columnId: string, confirmUnsavedWork: boolean) => {
      if (!projectId || !taskId || !board) return;
      setMoveInFlight(true);
      setErrorMessage(null);
      void moveTaskOptimistic({
        projectId,
        taskId,
        targetSwimlaneId: columnId,
        targetPosition: selectColumnTaskCount(board, columnId),
        ...(confirmUnsavedWork ? { confirmUnsavedWork: true } : {}),
      })
        .then(() => {
          triggerHaptic('taskMoved');
          // No data: column names are the person's own. The hub's Archive is
          // not a move and is not counted (it goes through archiveTask).
          trackAnalyticsEvent('task_moved', {});
          if (mountedRef.current) router.back();
        })
        .catch((error: unknown) => {
          // A not-granted refusal dims Move as it lands; no line says why.
          if (isNotGrantedRefusal(error)) return;
          const work = unsavedWorkRefusal(error);
          if (work !== null) {
            setUnsavedMove({ columnId, work });
            return;
          }
          reportHandledError('task-move', error);
          if (error instanceof CapabilityTimeoutError) {
            // Not a failure (task #197): the move most likely landed with only
            // the answer lost, and the next board decides. So the sheet closes
            // as a move with its answer does, uncounted, since nothing
            // confirmed it. Into To Do or Done the lost answer may instead have
            // been the unsaved-work refusal: the card has not moved, and moving
            // it again asks.
            triggerHaptic('taskMoved');
            if (mountedRef.current) router.back();
            return;
          }
          setErrorMessage(taskActionFailureLine(error, 'Move failed - check the connection'));
        })
        .finally(() => setMoveInFlight(false));
    },
    [projectId, taskId, board, router],
  );
  const question =
    unsavedMove !== null
      ? unsavedWorkQuestion(columns.find((column) => column.id === unsavedMove.columnId)?.role ?? null, unsavedMove.work)
      : null;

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
      testID="move-task-sheet"
    >
      {unsavedMove !== null && question !== null ? (
        <UnsavedWorkAsk
          {...question}
          taskName={task?.title ?? 'Task'}
          onConfirm={() => moveTo(unsavedMove.columnId, true)}
          onCancel={() => {
            setErrorMessage(null);
            setUnsavedMove(null);
          }}
          busy={moveInFlight}
          dimmed={!moveGranted}
          errorMessage={errorMessage}
          confirmTestID="move-task-ask-confirm"
          cancelTestID="move-task-ask-cancel"
          testID="move-task-ask"
        />
      ) : (
        <Stack gap="sm">
          <Text variant="title">Move</Text>
          {task ? (
            <Text variant="body" color="secondary" numberOfLines={2}>
              {task.title}
            </Text>
          ) : null}
          <SheetScrollerSlot>
            <ScrollView
              style={{ maxHeight: listMaxHeight }}
              contentContainerStyle={{ paddingBottom: theme.spacing.sm }}
              keyboardShouldPersistTaps="handled"
              testID="move-target-list"
            >
              {columns.map((column) => {
                // A finished task is in Done whatever column its row names.
                const isCurrent =
                  task?.swimlane_id === column.id || (task !== null && task.archived_at !== null && isDoneColumn(column));
                const isRefused = !isCurrent && !allowedColumnIds.has(column.id);
                const isSelected = selectedColumnId === column.id;
                return (
                  <Pressable
                    key={column.id}
                    testID={`move-target-${column.id}`}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: isSelected, disabled: isCurrent || isRefused }}
                    disabled={isCurrent || isRefused}
                    onPress={() => setChosenColumnId(column.id)}
                    // One highlight, for the user's pick: the current column is
                    // not a choice (you cannot move a task to where it is), so it
                    // fades with a quiet tag rather than wearing the accent too.
                    style={[
                      styles.columnRow,
                      sheetRowSurface(theme, isSelected),
                      {
                        minHeight: theme.minTouchSize,
                        paddingHorizontal: theme.spacing.md,
                        marginBottom: theme.spacing.xs,
                        opacity: isCurrent ? CURRENT_COLUMN_OPACITY : isRefused ? REFUSED_COLUMN_OPACITY : 1,
                      },
                    ]}
                  >
                    <Row gap="sm" style={styles.columnRowContent}>
                      <Icon
                        name={isSelected ? 'radio-button-on' : 'radio-button-off'}
                        color={isSelected ? 'accent' : isCurrent ? 'muted' : 'secondary'}
                        size={20}
                      />
                      <Text variant="body" color={isCurrent ? 'secondary' : 'primary'} style={styles.flex}>
                        {column.name}
                      </Text>
                      {isCurrent ? <Badge label="Current" shape="pill" align="center" testID={`move-target-${column.id}-current`} /> : null}
                    </Row>
                  </Pressable>
                );
              })}
            </ScrollView>
          </SheetScrollerSlot>

          {errorMessage ? (
            <Text variant="caption" color="danger">
              {errorMessage}
            </Text>
          ) : null}

          <View style={{ marginTop: theme.spacing.xs }}>
            <Button
              label={moveInFlight ? 'Moving...' : 'Move'}
              onPress={() => {
                if (selectedColumnId !== null) moveTo(selectedColumnId, false);
              }}
              disabled={selectedColumnId === null || moveInFlight}
              dimmed={!moveGranted}
              testID="move-confirm"
            />
          </View>
        </Stack>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  columnRow: {
    justifyContent: 'center',
  },
  columnRowContent: {
    alignItems: 'center',
  },
  container: {
    // Deliberately not flex: 1 - 'fitToContents' needs measurable content.
    width: '100%',
  },
  flex: {
    flex: 1,
  },
});
