import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import { Button, SheetScrollerSlot, Stack, Text, TextField, useTheme } from '@/components';
import { ColumnChip } from '@/components/board/ColumnChip';
import { AttachmentChipRow } from '@/components/composer/AttachmentChipRow';
import { TaskSheetConfirmRow } from '@/components/composer/TaskSheetAttachButton';
import { useTaskSheetAttachments } from '@/components/composer/useTaskSheetAttachments';
import { CapabilityError, CapabilityTimeoutError, isNotGrantedRefusal } from '@/channel';
import { uploadRefusalCopy } from '@/attachments/attachmentRules';
import { createTaskDraftKey } from '@/attachments/attachmentTargets';
import { createTask, refreshProjectBoard } from '@/connection/actions';
import { reportHandledError } from '@/observability/crashReporting';
import { selectAttachmentsOffered, selectColumnsOrdered, useBoardStore, useGranted, type ProjectBoard } from '@/state/boardStore';
import { triggerHaptic } from '@/lib/haptics';
import { DESKTOP_TASK_TITLE_MAX_LENGTH } from '@/lib/taskTitle';
import {
  alignHeightToTextLineGrid,
  ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT,
  clampSheetContentHeight,
  CREATE_SHEET_RESERVED_HEIGHT,
  DESCRIPTION_FLOOR_HEIGHT,
  DESCRIPTION_FLOOR_WITH_ATTACHMENTS_HEIGHT,
  SHEET_KEYBOARD_ALLOWANCE,
} from '@/lib/sheetContentHeights';

const BACKLOG_COLUMN_NAME = 'Backlog';

/** The empty box's resting height, when the window's cap leaves it room. */
const DESCRIPTION_PREFERRED_MIN_HEIGHT = 120;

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

/** The desktop's own rule: a create whose column is "Backlog", in any case, makes a backlog item, never a card. */
function isBacklogDestination(columnName: string): boolean {
  return columnName.trim().toLowerCase() === BACKLOG_COLUMN_NAME.toLowerCase();
}

/**
 * New-task form, presented as a NATIVE form sheet (see app/_layout.tsx's
 * `presentation: 'formSheet'`), not a hand-rolled Modal.
 *
 * The custom Sheet this replaced put a bottom-anchored card inside a
 * transparent Android Dialog and did its own keyboard avoidance. That is a
 * layout race we do not want to own: on first open the dialog window had not
 * settled edge-to-edge yet, so the card rendered one tab-bar-height above the
 * screen bottom with the Agents/Board tabs showing underneath, and only
 * snapped flush once the keyboard forced a relayout. Reported from the device
 * as "it opens just above the navigation icons, then typing pins it".
 *
 * A form sheet has no such window to miss: the platform owns the presentation
 * (UISheetPresentationController on iOS, the Compose bottom sheet on Android),
 * the backdrop, and keyboard avoidance, identically on both. There is
 * deliberately no KeyboardAvoidingView or backdrop Pressable here - adding
 * either would be fighting the platform for a job it already does. (The
 * container's bottom inset padding is spacing, not avoidance: 'fitToContents'
 * hugs the content, so the button needs clearance from the gesture bar.)
 */
export function CreateTaskScreen(): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  // Select the BOARD (a stable store reference), never the derived array:
  // selectColumnsOrdered builds a new array per call, so returning it straight
  // from the selector changes identity every render and drives
  // useSyncExternalStore into an infinite loop. Same rule as SessionScreen.
  const board = useBoardStore((state) => (projectId ? (state.boardsByProjectId[projectId] ?? null) : null));
  const columns = useMemo(() => (board ? selectColumnsOrdered(board) : []), [board]);
  // Files picked for the new task (task #172, design 6): staged on the desktop
  // first, then stored on the task by create_task's uploadIds.
  const draftKey = projectId ? createTaskDraftKey(projectId) : null;
  const attachmentsOffered = useBoardStore((state) => selectAttachmentsOffered(state, projectId ?? null));
  // Creating is a board write (protocol 0.33.0's grant). The FAB that opens
  // this sheet dims without it; a narrowing while it is open dims Create.
  const writeGranted = useGranted('board-tool-write');
  const {
    hasAttachments,
    blocksSubmit: attachmentsBlockCreate,
    beginSubmit,
    submitSucceeded,
    submitFailed,
    isMounted,
  } = useTaskSheetAttachments(draftKey);

  const { height: windowHeight } = useWindowDimensions();
  /**
   * The description box is sized by its CONTENT, not pinned: a multiline
   * TextInput with no fixed height grows to fit, and 'fitToContents' grows
   * the sheet with it, so the sheet is as tall as what is actually being
   * written.
   *
   * Fractional detents were tried instead of all this and are worse: a
   * fixed-fraction sheet does not shrink when the keyboard opens, so its
   * lower third - the column chips and the Create button - became
   * unreachable. 'fitToContents' is what keeps the sheet clear of the
   * keyboard, and this cap is what keeps 'fitToContents' honest: it derives
   * from the window height so the whole keyboard-up sheet fits above the
   * keyboard on small phones too (a fixed 420 did not, per the 2026-08-15
   * iOS tester recording), and it is aligned to the text line grid so an
   * overflowing description clips at a whole line instead of mid-line.
   *
   * Picked files add a chip row, which the budget counts while it shows; the
   * floor drops to three lines then, so the sheet still fits an 852pt window
   * with the keyboard up (see DESCRIPTION_FLOOR_WITH_ATTACHMENTS_HEIGHT).
   */
  const descriptionMaxHeight = alignHeightToTextLineGrid({
    height: clampSheetContentHeight({
      windowHeight,
      reservedHeight:
        CREATE_SHEET_RESERVED_HEIGHT + (hasAttachments ? ATTACHMENT_CHIP_ROW_EXTRA_HEIGHT : 0) + insets.bottom + SHEET_KEYBOARD_ALLOWANCE,
      floorHeight: hasAttachments ? DESCRIPTION_FLOOR_WITH_ATTACHMENTS_HEIGHT : DESCRIPTION_FLOOR_HEIGHT,
    }),
    lineHeight: theme.typography.body.lineHeight,
    verticalPadding: 2 * theme.spacing.sm,
  });

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  // null = untouched, so the default column stays selected until an explicit
  // tap. The screen unmounts on dismiss, so there is nothing to reset.
  const [pickedColumnName, setPickedColumnName] = useState<string | null>(null);
  const [createInFlight, setCreateInFlight] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // A Create that got no answer, whose card the sheet watches the board for.
  const [unconfirmedCreate, setUnconfirmedCreate] = useState<CreateBaseline | null>(null);
  // The baseline whose card has already settled. The settle effect runs again
  // whenever any of its dependencies changes identity, and the baseline stays
  // set after it settles, so without this a re-run would settle it twice.
  const settledBaselineRef = useRef<CreateBaseline | null>(null);

  // Always the board's first column (To Do by convention), never whichever
  // column the pager happened to be showing: a new task is new work.
  const defaultColumnName = columns[0]?.name ?? null;
  const columnName = pickedColumnName ?? defaultColumnName ?? BACKLOG_COLUMN_NAME;
  // Each board column carries itself, so its chip draws the column's own icon
  // and colour as the Board's chip bar does; Backlog is not a column and draws
  // its name alone.
  const columnChoices = useMemo(
    () => [...columns.map((column) => ({ name: column.name, column })), { name: BACKLOG_COLUMN_NAME, column: null }],
    [columns],
  );

  /** The task exists on the desktop: its files leave the draft, and the sheet closes if it is still open. */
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
          // making a second task. Re-read even with the sheet gone: the board
          // beneath it is where the person will look.
          refreshProjectBoard(projectId);
          if (!isMounted()) return;
          setErrorMessage(createsBacklogItem ? UNCONFIRMED_BACKLOG_CREATE_LINE : UNCONFIRMED_CREATE_LINE);
          setUnconfirmedCreate(baseline);
          return;
        }
        // Narrowed while the sheet was open (protocol 0.33.0): Create dims as
        // the refusal lands, what was typed stays, and no line says why.
        if (isNotGrantedRefusal(error)) return;
        setErrorMessage(
          error instanceof CapabilityError ? (uploadRefusalCopy(error.code) ?? error.message) : 'Create failed - check the connection',
        );
      })
      .finally(() => setCreateInFlight(false));
  }, [projectId, draftKey, title, description, columnName, columns, board, beginSubmit, submitFailed, isMounted, settleCreated]);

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
    <View
      testID="create-task-sheet"
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.surfaceOverlay,
          padding: theme.spacing.lg,
          // 'fitToContents' hugs the content exactly, so the Create button
          // would otherwise sit hard against the sheet's bottom edge. The
          // safe-area inset on top of that keeps it clear of the gesture bar.
          paddingBottom: theme.spacing.xl + insets.bottom,
        },
      ]}
    >
      <Stack gap="sm">
        <Text variant="title">New task</Text>
        <TextField value={title} onChangeText={setTitle} placeholder="Title" testID="create-task-title" autoFocus />
        {/*
          Plain TextField, not DictationTextField: a custom in-field mic button
          left a column of dead space beside a tall multiline box and duplicated
          the keyboard's own voice-typing button. A fixed height rather than
          flex: 1 - 'fitToContents' sizes the sheet from its content, and a
          flexing child gives it nothing to measure.
        */}
        <TextField
          value={description}
          onChangeText={setDescription}
          placeholder="Description (optional)"
          multiline
          testID="create-task-description"
          style={{
            maxHeight: descriptionMaxHeight,
            // minHeight follows the cap: in layout, minHeight beats maxHeight,
            // so a fixed floor above a tiny window's cap would grow the box
            // right back past it.
            minHeight: Math.min(DESCRIPTION_PREFERRED_MIN_HEIGHT, descriptionMaxHeight),
          }}
        />
        {/* keyboardShouldPersistTaps is not inherited from an outer scroll
            view, and defaults to "never": without it the first tap on a chip
            is spent dismissing the keyboard and the column never changes. */}
        <SheetScrollerSlot>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            testID="create-task-column-scroller"
          >
            <View style={[styles.columnChips, { gap: theme.spacing.sm }]}>
              {columnChoices.map((choice) => (
                <ColumnChip
                  key={choice.name}
                  label={choice.name}
                  column={choice.column}
                  active={columnName === choice.name}
                  testID={`create-task-column-${choice.name}`}
                  accessibilityRole="radio"
                  onPress={() => setPickedColumnName(choice.name)}
                />
              ))}
            </View>
          </ScrollView>
        </SheetScrollerSlot>

        {draftKey !== null ? <AttachmentChipRow draftKey={draftKey} inSheet testID="create-task-attachments" /> : null}

        {errorMessage ? (
          <Text variant="caption" color="danger">
            {errorMessage}
          </Text>
        ) : null}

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
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({
  columnChips: {
    flexDirection: 'row',
  },
  container: {
    // Deliberately NOT flex: 1 - see the sheetAllowedDetents note above.
    width: '100%',
  },
});
