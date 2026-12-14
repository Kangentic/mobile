import React, { useCallback } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CirclePlay, Clock, GitCompareArrows } from 'lucide-react-native';
import { useShallow } from 'zustand/react/shallow';
import type { BoardColumnWire } from '@kangentic/protocol';
import { AgentStatusIcon, agentStatusKindFor, ConnectionBanner, IconButton, MonoText, Row, StatusSpinner, Text, useTheme } from '@/components';
import { cardSessionDisplay, toCardSession, toCardTaskRow } from '@/components/board/cardSessionDisplay';
import { getColumnIcon } from '@/components/board/columnIcons';
import { selectTaskRespawn, useActivityStore } from '@/state/activityStore';
import { findTaskById, selectTaskColumn, selectTaskRow, useBoardStore, useGranted } from '@/state/boardStore';
import { resumeTaskSession } from '@/connection/actions';
import { SessionUsageStrip } from './SessionUsageStrip';
import { useResumeOffer } from './useResumeOffer';

export interface TaskHeaderProps {
  taskTitle: string;
  sessionId: string | null;
  /** The task's #N, shown top-right when the board's Ticket Numbers setting is on (pass null to hide). */
  displayId?: number | null;
  /**
   * When set, the header shows the task's current-column chip: tap opens the
   * move-task sheet, long-press the actions hub. Renders only once a cached
   * board locates the task (an unlocated task has no column and nothing to
   * move within; MoveTaskScreen renders a dead sheet on a null board).
   * CompletedTaskScreen passes nothing: archived tasks are on no board.
   */
  taskId?: string | null;
  /** When set, the header shows the Changes chip (the Session screen's second destination). */
  onOpenChanges?: () => void;
  /**
   * The session screen's two extras (task #180 items 18 and 19): the usage
   * strip under the title, and a tap on the title or the strip opening the
   * task's details. Off everywhere else, where the title is plain text.
   */
  taskDetails?: boolean;
}

/** The header's status glyph size, the agent icon's own. */
const STATUS_GLYPH_SIZE = 16;
const COLUMN_CHIP_MAX_WIDTH = 120;
const COLUMN_CHIP_ICON_SIZE = 14;
const COLUMN_CHIP_DOT_SIZE = 8;
/** The approved card's ring: 2 dp of padding inside a hairline circle. */
const RESUME_RING_PADDING = 2;

export function TaskHeader({
  taskTitle,
  sessionId,
  displayId = null,
  taskId = null,
  onOpenChanges,
  taskDetails = false,
}: TaskHeaderProps): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const activityEntry = useActivityStore((state) => (sessionId ? (state.bySessionId[sessionId] ?? null) : null));
  /**
   * The same state read the feed row and board card make (cardSessionDisplay),
   * so one task cannot report two different states on two screens at once. A
   * queued session is the case that bit: its entry is `state: 'idle'`, so this
   * header once drew the yellow idle envelope for it.
   *
   * Task-keyed like the other two, and guarded on `taskId` because this header
   * is also used by CompletedTaskScreen, which passes none.
   */
  const respawn = useActivityStore((state) => (taskId ? selectTaskRespawn(state, taskId) : null));
  const taskRow = useBoardStore(useShallow((state) => toCardTaskRow(selectTaskRow(state, taskId))));
  const sessionDisplay = cardSessionDisplay({ session: toCardSession(activityEntry), respawn, task: taskRow });
  const column = useBoardStore((state) => (taskId ? selectTaskColumn(state, taskId) : null));
  // locatedProjectId deliberately, never a route-param fallback: MoveTaskScreen
  // needs the board that actually HOLDS the task, which is findTaskById's
  // project by construction; a param only bridges the pre-snapshot window,
  // where the chip is hidden anyway.
  const locatedProjectId = useBoardStore((state) => (taskId ? (findTaskById(state, taskId)?.projectId ?? null) : null));
  const showColumnChip = column !== null && locatedProjectId !== null;
  const resumeOffer = useResumeOffer(taskId, sessionId);
  // What a phone the desktop narrowed (protocol 0.33.0) may not do dims in
  // place, and nothing says why (design A).
  const moveGranted = useGranted('move-task');
  const resumeGranted = useGranted('start-session');

  const openMoveSheet = useCallback(() => {
    if (!taskId || !locatedProjectId) return;
    router.push({ pathname: '/move-task', params: { taskId, projectId: locatedProjectId } });
  }, [router, taskId, locatedProjectId]);

  const openActionsSheet = useCallback(() => {
    if (!taskId || !locatedProjectId) return;
    router.push({ pathname: '/task-actions', params: { taskId, projectId: locatedProjectId } });
  }, [router, taskId, locatedProjectId]);

  const openDetailsSheet = useCallback(() => {
    if (!taskId) return;
    router.push({ pathname: '/task-details', params: { taskId } });
  }, [router, taskId]);
  // Nothing to show until a board holds the task.
  const detailsOpenable = taskDetails && locatedProjectId !== null;

  return (
    <>
      <Row
        gap="sm"
        testID="task-header-row"
        style={[
          styles.header,
          {
            paddingTop: insets.top,
            paddingHorizontal: theme.spacing.xs,
            backgroundColor: theme.colors.surface,
            borderBottomColor: theme.colors.border,
            // The usage strip under it draws the one line under both (task #189).
            borderBottomWidth: taskDetails ? 0 : StyleSheet.hairlineWidth,
          },
        ]}
      >
        <IconButton iconName="chevron-back" onPress={() => router.back()} testID="task-back-button" accessibilityLabel="Back" />
        {/* The desktop task view header's glyph for each state
            (TaskDetailHeader.tsx): the agent's own icon while it runs (green
            spinner working; in amber the bubble for a question, the shield
            for an approval, the envelope for a finished turn), a still clock while
            queued, the spinner while a respawn is in flight, the Resume
            control for a paused session the desktop offers Resume for, and
            nothing once the session has ended. A paused session WITHOUT the
            offer shows nothing, as the desktop shows no toggle when its own
            Resume is blocked. */}
        {resumeOffer.offered && taskId !== null && locatedProjectId !== null ? (
          <HeaderResumeButton
            resuming={resumeOffer.attempt?.phase === 'resuming'}
            dimmed={!resumeGranted}
            onPress={() => void resumeTaskSession(taskId, locatedProjectId)}
          />
        ) : sessionDisplay.kind === 'queued' ? (
          <View testID="task-header-status-queued">
            <Clock size={STATUS_GLYPH_SIZE} color={theme.colors.textMuted} />
          </View>
        ) : sessionDisplay.kind === 'preparing' ? (
          <StatusSpinner size={STATUS_GLYPH_SIZE} color={theme.colors.textMuted} testID="task-header-status-preparing" />
        ) : activityEntry !== null && sessionDisplay.kind === 'running' ? (
          <AgentStatusIcon kind={agentStatusKindFor(activityEntry.state, activityEntry.reason, false)} testID="task-header-status" />
        ) : null}
        {taskDetails ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={taskTitle}
            accessibilityHint="Shows the task's details"
            accessibilityState={{ disabled: !detailsOpenable }}
            disabled={!detailsOpenable}
            onPress={openDetailsSheet}
            testID="task-header-title"
            style={({ pressed }) => [styles.titleTarget, { minHeight: theme.minTouchSize, opacity: pressed ? 0.7 : 1 }]}
          >
            <Text variant="bodyStrong" numberOfLines={1}>
              {taskTitle}
            </Text>
          </Pressable>
        ) : (
          <Text variant="bodyStrong" numberOfLines={1} style={styles.title}>
            {taskTitle}
          </Text>
        )}
        {displayId !== null ? (
          // The header row's own padding is only xs; whichever element is
          // last carries an sm margin so it does not kiss the screen edge -
          // the column chip when it renders, this number otherwise.
          <MonoText
            size="caption"
            color="muted"
            style={{ marginRight: showColumnChip ? 0 : theme.spacing.sm }}
            testID="task-header-display-id"
          >
            #{displayId}
          </MonoText>
        ) : null}
        {column && locatedProjectId ? (
          <ColumnChip column={column} moveGranted={moveGranted} onPress={openMoveSheet} onLongPress={openActionsSheet} />
        ) : null}
        {onOpenChanges ? (
          // Icon-only with a full touch target: the title keeps its room and
          // the affordance still reads as a button (raised circle, pressed dim).
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="View changes"
            testID="task-header-changes"
            onPress={onOpenChanges}
            style={({ pressed }) => [
              styles.changesButton,
              {
                width: theme.minTouchSize,
                height: theme.minTouchSize,
                borderRadius: theme.minTouchSize / 2,
                backgroundColor: theme.colors.surfaceRaised,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <GitCompareArrows size={20} color={theme.colors.textSecondary} />
          </Pressable>
        ) : null}
      </Row>
      {taskDetails ? <SessionUsageStrip sessionId={sessionId} onPress={detailsOpenable ? openDetailsSheet : null} /> : null}
      <ConnectionBanner />
    </>
  );
}

/**
 * The desktop task header's Resume control for a paused session
 * (TaskDetailHeader.tsx 309-333): a muted play circle, and the muted spinner
 * while the resume runs, when it cannot be pressed again. Drawn in a hairline
 * ring so the tap target is visible, inside the 44pt touch box. `dimmed` (a
 * phone without `start-session`, protocol 0.33.0) keeps it in place, faded and
 * inert.
 */
function HeaderResumeButton({
  resuming,
  dimmed,
  onPress,
}: {
  resuming: boolean;
  dimmed: boolean;
  onPress: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const inert = resuming || dimmed;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={resuming ? 'Resuming session' : 'Resume session'}
      accessibilityState={{ disabled: inert, busy: resuming }}
      disabled={inert}
      onPress={onPress}
      testID="task-header-resume"
      style={[styles.resumeTarget, { minWidth: theme.minTouchSize, minHeight: theme.minTouchSize }]}
    >
      {({ pressed }) => (
        <View
          style={[
            styles.resumeRing,
            {
              borderRadius: theme.radii.full,
              borderColor: theme.colors.border,
              padding: RESUME_RING_PADDING,
              opacity: dimmed ? theme.dimmedOpacity : pressed ? 0.7 : 1,
            },
          ]}
        >
          {resuming ? (
            <StatusSpinner size={STATUS_GLYPH_SIZE} color={theme.colors.textMuted} testID="task-header-resume-spinner" />
          ) : (
            <CirclePlay size={STATUS_GLYPH_SIZE} color={theme.colors.textMuted} />
          )}
        </View>
      )}
    </Pressable>
  );
}

/**
 * The task's current column: status first (the session view has no other
 * indication of where the task sits), command second (tap = move sheet,
 * long-press = actions hub). A compact raised pill at caption volume, in the
 * header's own affordance language (raised fill, pressed dim, no outline) -
 * a bordered chip here read as a foreign button next to the plain title and
 * #N. The 44pt touch box lives on the invisible Pressable around the pill,
 * and the width cap keeps a long column name from squeezing the flex title
 * past its ellipsis.
 *
 * A phone without `move-task` (protocol 0.33.0) draws the chip at
 * `theme.dimmedOpacity` and its tap does nothing, while the long-press still
 * opens the hub: the hub holds rows that need no move. One Pressable keeps
 * both, so a screen reader is offered the hub as the chip's one action.
 */
function ColumnChip({
  column,
  moveGranted,
  onPress,
  onLongPress,
}: {
  column: BoardColumnWire;
  moveGranted: boolean;
  onPress: () => void;
  onLongPress: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const ColumnIcon = getColumnIcon(column);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={moveGranted ? `Move task, currently in ${column.name}` : `Task actions, currently in ${column.name}`}
      accessibilityActions={moveGranted ? undefined : [{ name: 'activate', label: 'Task actions' }]}
      onAccessibilityAction={moveGranted ? undefined : () => onLongPress()}
      testID="task-header-column"
      onPress={moveGranted ? onPress : undefined}
      onLongPress={onLongPress}
      style={[styles.columnChipTarget, { minHeight: theme.minTouchSize, marginRight: theme.spacing.sm }]}
    >
      {({ pressed }) => (
        <Row
          gap="xs"
          style={[
            styles.columnChipPill,
            {
              borderRadius: theme.radii.full,
              paddingHorizontal: theme.spacing.sm,
              paddingVertical: theme.spacing.xs,
              backgroundColor: theme.colors.surfaceRaised,
              opacity: !moveGranted ? theme.dimmedOpacity : pressed ? 0.7 : 1,
            },
          ]}
        >
          {/* ColumnChipBar's icon fallback, verbatim: the desktop's column icon
              tinted with the column's color, a plain color dot for a column
              with neither a custom icon nor a role default. */}
          {ColumnIcon !== null ? (
            <ColumnIcon size={COLUMN_CHIP_ICON_SIZE} color={column.color} strokeWidth={2} />
          ) : column.color ? (
            <View style={[styles.columnDot, { backgroundColor: column.color }]} />
          ) : null}
          <Text variant="caption" color="secondary" numberOfLines={1} style={styles.columnChipLabel}>
            {column.name}
          </Text>
        </Row>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    alignItems: 'center',
  },
  title: {
    flex: 1,
  },
  titleTarget: {
    flex: 1,
    justifyContent: 'center',
  },
  changesButton: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  resumeTarget: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  resumeRing: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  columnChipTarget: {
    justifyContent: 'center',
    maxWidth: COLUMN_CHIP_MAX_WIDTH,
    flexShrink: 0,
  },
  columnChipPill: {
    alignItems: 'center',
  },
  columnChipLabel: {
    flexShrink: 1,
  },
  columnDot: {
    width: COLUMN_CHIP_DOT_SIZE,
    height: COLUMN_CHIP_DOT_SIZE,
    borderRadius: COLUMN_CHIP_DOT_SIZE / 2,
  },
});
