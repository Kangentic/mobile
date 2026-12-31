import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import { ListTodo, Shapes } from 'lucide-react-native';
import type { UnsavedWorkRefusalPayload } from '@kangentic/protocol';
import { ArtifactPlatformLogo, Icon, SheetActionRow, Stack, Text, useTheme, type TextColorRole } from '@/components';
import { prStateSummary } from '@/components/board/prChipPresentation';
import { UnsavedWorkAsk } from '@/components/board/UnsavedWorkAsk';
import { CapabilityTimeoutError, taskActionFailureLine, unsavedWorkRefusal } from '@/channel';
import {
  PAUSE_WAIT_MS,
  archiveTask,
  deleteTaskFromBoard,
  pauseTaskSession,
  resumeTaskSession,
  updateTaskFields,
} from '@/connection/actions';
import { reportHandledError } from '@/observability/crashReporting';
import { desktopAsksBeforeDeletingWork, isDoneColumn, selectColumnsOrdered, useBoardStore, useGranted } from '@/state/boardStore';
import { triggerHaptic } from '@/lib/haptics';
import { httpsUrlOrNull } from '@/lib/httpsUrl';
import { unsavedWorkQuestion } from '@/lib/unsavedWork';
import { WorkflowGlyph } from '@/components/board/WorkflowGlyph';
import { workflowBlocksArchive, workflowMoveTargetIds } from '@/workflow/workflowMove';
import { artifactNamesCaption } from '@/lib/taskArtifacts';
import { issueIdsCaption } from '@/lib/taskIssues';
import { useLiveOrArchivedTask } from './board/useLiveOrArchivedTask';
import { RESUME_FAILED_MESSAGE, useResumeOffer } from './task/useResumeOffer';
import { LINK_OPEN_FAILED_MESSAGE } from '@/lib/openLink';
import { openArtifactLink, useTaskArtifactLinks } from './artifacts/taskArtifactLinks';
import { openIssueLink, useTaskIssueLinks } from './issues/taskIssueLinks';

/** The hub's glyph size (SheetActionRow's icons): the workflow's own mark and the links rows' lucide glyphs. */
const ROW_GLYPH_SIZE = 20;

/**
 * Every row here needs both route params. Missing one is a routing defect the
 * user cannot act on, but a row that does NOTHING when tapped is worse than
 * one that admits it: a broken app and a deliberate refusal look identical
 * from the outside, and on the destructive row that is unforgivable.
 */
const MISSING_TASK_CONTEXT = 'Cannot act on this task - close and reopen it';

/** The generic line for a pause the desktop refused without text, or one that never reached it. */
export const PAUSE_FAILED_MESSAGE = 'Pause failed - check the connection';

/** Past PAUSE_WAIT_MS with no paused row. Not a failure: the pause may still land. */
export const PAUSE_UNCONFIRMED_MESSAGE = 'Desktop has not confirmed the pause yet';

/**
 * The generic lines for an automations change the desktop refused without
 * text, or one that never reached it: the desktop's own failure words, one per
 * direction (kangentic #923), with the phone's usual hint (design decision A1).
 */
export const AUTOMATIONS_PAUSE_FAILED_MESSAGE = "Couldn't pause automations - check the connection";
export const AUTOMATIONS_RESUME_FAILED_MESSAGE = "Couldn't resume automations - check the connection";

/**
 * The long-press hub for a task card, as a native form sheet route: the full
 * task lifecycle from the phone.
 *
 * Move and Edit REPLACE this route rather than pushing over it, so dismissing
 * the sheet they open returns to the board instead of to a menu the user has
 * already finished with.
 *
 * Delete asks first, in this same sheet (`UnsavedWorkAsk`) rather than a system
 * Alert, so it stays themed and Maestro-testable. Deleting also kills the
 * task's live desktop session. Archive asks the same way, and only when the
 * desktop refuses it because it would delete work.
 *
 * A FINISHED task's hub is its own shorter list (design item 3, the desktop's
 * ArchivedTaskContextMenu): View conversation, View pull request, Move to
 * column, Delete task. It has no session to pause, no field to edit, and it is
 * already archived.
 */
export function TaskActionsScreen(): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { taskId, projectId } = useLocalSearchParams<{ taskId?: string; projectId?: string }>();

  const task = useLiveOrArchivedTask(taskId ?? null);
  const finished = task !== null && task.archived_at !== null;
  const board = useBoardStore((state) => (projectId ? (state.boardsByProjectId[projectId] ?? null) : null));
  // Archive is a move into the board's done-role column, so it needs one.
  const archiveAvailable = useMemo(
    () => (board ? selectColumnsOrdered(board).some(isDoneColumn) : false),
    [board],
  );
  // Move stays in the list but is disabled while no column will take the task:
  // a running workflow's locked card (protocol 0.21.0, design screens 3 to 5),
  // or a paused workflow's card or a finished task with only To Do to go to, on
  // a desktop that cannot ask first. Archive is disabled for every workflow
  // task, since only the desktop can take a task out of its workflow. Neither
  // says why, as the desktop's own menu does not on a touch screen.
  const workflow = task?.workflow ?? null;
  const moveAvailable = useMemo(() => {
    if (!task || !board || (!workflow && !finished)) return true;
    return workflowMoveTargetIds(task, selectColumnsOrdered(board), desktopAsksBeforeDeletingWork(board)).size > 0;
  }, [task, workflow, finished, board]);
  const archiveBlockedByWorkflow = workflowBlocksArchive(workflow);

  const [actionInFlight, setActionInFlight] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // The task's name while the delete question is up, or null. Held rather than
  // read from the row, which the delete takes off the board as it is sent.
  const [deleteAskName, setDeleteAskName] = useState<string | null>(null);
  // The archive the desktop refused for the work it would delete, while the
  // person is being asked about it. Its name is held for the same reason.
  const [unsavedArchive, setUnsavedArchive] = useState<{ taskName: string; work: UnsavedWorkRefusalPayload } | null>(null);
  // Design review round 2, decision B: the desktop card's right-click menu
  // has no Resume, so this row is the phone's one addition to the hub, shown
  // only where the session view would offer Resume.
  const resumeOffer = useResumeOffer(taskId ?? null, task?.session_id ?? null);
  // A Pause sent from this sheet and not yet settled. The sheet stays open on
  // "Pausing agent..." until the task's row reads paused, because the desktop
  // answers on ACCEPT while the agent shuts down behind it (protocol 0.18.0).
  const [pausing, setPausing] = useState(false);
  // The column automations switch (protocol 0.22.0), the desktop card menu's
  // Pause/Resume automations. On a workflow task it is that task's own hold:
  // the rest of its workflow keeps running (protocol 0.25.0, kangentic #923).
  // Left out rather than disabled where it cannot work: a desktop older than
  // the switch, whose row cannot say which way it is set, and, for a workflow
  // task, a desktop that does not send `automations_pausable: true`, which
  // refuses to hold one. `typeof` rather than a null check, because a row can
  // lack the key as well as carry null.
  const automationsDisabled = task?.automations_disabled;
  // A held task always keeps the row, as the desktop menu's own rule does
  // (`offersAutomationsSwitch`: held, or not in a running or paused workflow).
  // No desktop refuses a resume, and v0.55.0, which refuses every pause on a
  // running or paused workflow's task, can still carry a hold on one.
  const automationsOffered =
    typeof automationsDisabled === 'boolean' &&
    (workflow === null || workflow.automations_pausable === true || automationsDisabled === true);
  // What a tap on the row writes, from the row as the store has it now.
  const tapPausesAutomations = automationsDisabled !== true;
  // The value a tap is writing, held until the desktop answers. The store
  // flips the row at once (optimistic, rolled back on a refusal), so without
  // this the row would relabel itself under the finger while the sheet waits.
  const [automationsWriteTarget, setAutomationsWriteTarget] = useState<boolean | null>(null);
  const offersPauseAutomations = automationsWriteTarget ?? tapPausesAutomations;
  // The same flip takes a held workflow card on a v0.55.0 desktop out of the
  // rule above, so the row stays while its write is in flight, as the Pause
  // session row stays while a pause is pending (design decision A1, task #146).
  const automationsRowShown = automationsOffered || automationsWriteTarget !== null;
  // Resume session hangs on the hold too: a paused workflow's task offers it
  // only while held (`useResumeOffer`), so the same flip would drop that row
  // from above the one just tapped, or add it. Held at the tap, as the label
  // is, so the rows stay put until the desktop answers.
  const [resumeOfferedAtAutomationsTap, setResumeOfferedAtAutomationsTap] = useState(false);
  const resumeRowShown = automationsWriteTarget !== null ? resumeOfferedAtAutomationsTap : resumeOffer.offered;
  const busy = actionInFlight || pausing || automationsWriteTarget !== null;
  // A phone the desktop narrowed (protocol 0.33.0) keeps every row; the ones it
  // may not use dim in place, and nothing says why (design A). Rows that need
  // no verb (View pull request, the links) stay live.
  const moveGranted = useGranted('move-task');
  const resumeGranted = useGranted('start-session');
  const pauseGranted = useGranted('pause-session');
  const writeGranted = useGranted('board-tool-write');
  const toolReadGranted = useGranted('board-tool-read');
  const streamGranted = useGranted('read-stream');

  /**
   * Resume, Archive and Delete each close the sheet only after an await, and
   * the user can swipe the sheet away while that request is in flight. A late
   * `router.back()` would then pop whatever screen is on top by then (the
   * session screen, say), so it only fires while this sheet is still mounted.
   */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const closeIfStillOpen = useCallback(() => {
    if (mountedRef.current) router.back();
  }, [router]);

  // The one non-mutating row in the sheet, and the only place the phone can
  // act on the PR the card's readiness chip is talking about. A URL that is
  // not https means the row does not render, rather than rendering a tap that
  // refuses.
  const prUrl = httpsUrlOrNull(task?.pr_url);
  const prCaption = useMemo(() => {
    if (!task) return null;
    const state = prStateSummary(task.pr_state, task.pr_merge_readiness);
    return task.pr_number === null ? state : `#${task.pr_number} - ${state}`;
  }, [task]);

  /**
   * `Linking.openURL` hands the URL to the OS default handler, which is what
   * lets a github.com PR open in the GitHub app through Android App Links /
   * iOS Universal Links. An in-app browser (expo-web-browser) would keep it in
   * a web view and deliberately skip that handoff.
   */
  const onViewPr = useCallback(() => {
    if (prUrl === null) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    setErrorMessage(null);
    // The OS link opener's own reason, not the desktop's, so this row does not
    // follow `taskActionFailureLine`.
    void Linking.openURL(prUrl).catch((error: unknown) =>
      setErrorMessage(error instanceof Error ? error.message : 'Could not open the pull request'),
    );
  }, [prUrl]);

  // The task's links (protocol 0.28.0). One opens in place, as View pull
  // request does; several open the Artifacts sheet by REPLACING this one, as
  // Move and Edit do, so dismissing it returns to where the hub was opened.
  const artifactLinks = useTaskArtifactLinks(taskId ?? null);
  const onOpenOnlyArtifact = useCallback(() => {
    const link = artifactLinks[0];
    if (link === undefined) return;
    setErrorMessage(null);
    openArtifactLink(link).catch((error: unknown) => {
      reportHandledError('task-artifact-open', error);
      setErrorMessage(LINK_OPEN_FAILED_MESSAGE);
    });
  }, [artifactLinks]);
  const onOpenArtifacts = useCallback(() => {
    if (!taskId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    router.replace({ pathname: '/task-artifacts', params: { taskId } });
  }, [router, taskId]);

  // The task's issue links (protocol 0.35.0, task #185 decision B1), after the
  // artifacts as on the desktop's menu (`IssueKebabItems`): one opens in place,
  // several open the Issues sheet by replacing this one, as Artifacts does.
  const issueLinks = useTaskIssueLinks(taskId ?? null);
  const onOpenOnlyIssue = useCallback(() => {
    const link = issueLinks[0];
    if (link === undefined) return;
    setErrorMessage(null);
    openIssueLink(link).catch((error: unknown) => {
      reportHandledError('task-issue-open', error);
      setErrorMessage(LINK_OPEN_FAILED_MESSAGE);
    });
  }, [issueLinks]);
  const onOpenIssues = useCallback(() => {
    if (!taskId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    router.replace({ pathname: '/task-issues', params: { taskId } });
  }, [router, taskId]);

  /**
   * As the desktop's menu item does, closes and resumes, but only once the
   * desktop has ACCEPTED the start: a refusal (a column that blocks Resume, a
   * lost connection) stays in the sheet, where the user tapped. The resume
   * itself then runs on the desktop and reaches the card as its usual events.
   */
  const onResume = useCallback(() => {
    if (!taskId || !projectId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    setActionInFlight(true);
    setErrorMessage(null);
    void resumeTaskSession(taskId, projectId).then((attempt) => {
      setActionInFlight(false);
      if (attempt.phase === 'not-granted') return;
      if (attempt.phase === 'failed') {
        setErrorMessage(attempt.message ?? RESUME_FAILED_MESSAGE);
        return;
      }
      closeIfStillOpen();
    });
  }, [taskId, projectId, closeIfStillOpen]);

  /**
   * The desktop task header's Pause, which the desktop card's menu does not
   * carry either: a second phone addition beside Resume, offered only where
   * the row's `pausable` promises the desktop's own Pause path. A refusal
   * stays in the sheet with the desktop's text; anything else waits for the
   * paused row (see the settle effect below).
   */
  const onPause = useCallback(() => {
    if (!taskId || !projectId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    setPausing(true);
    setErrorMessage(null);
    void pauseTaskSession(taskId, projectId).then((outcome) => {
      if (outcome.kind === 'not-granted') {
        setPausing(false);
        return;
      }
      if (outcome.kind !== 'refused') return;
      setPausing(false);
      setErrorMessage(outcome.message ?? PAUSE_FAILED_MESSAGE);
    });
  }, [taskId, projectId]);

  // The pause settles on the BOARD ROW, never on the verb's answer: the row
  // reading `paused: true`, or the row leaving the store, which is what the
  // Agents feed's sessions projection does with a paused task that offers no
  // Resume (one in Done, say). Bounded from the tap, so a pause the desktop
  // never confirms re-enables the row instead of holding the sheet forever.
  const taskGone = task === null;
  const taskPaused = task?.paused === true;
  useEffect(() => {
    if (!pausing) return;
    if (taskGone || taskPaused) {
      // Closing unmounts the sheet, so `pausing` needs no reset here.
      closeIfStillOpen();
      return;
    }
    const waitBound = setTimeout(() => {
      setPausing(false);
      setErrorMessage(PAUSE_UNCONFIRMED_MESSAGE);
    }, PAUSE_WAIT_MS);
    return () => clearTimeout(waitBound);
  }, [pausing, taskGone, taskPaused, closeIfStillOpen]);

  // A pause the bound gave up on can still land, since the desktop may have
  // been waiting on the task lock. Its paused row retracts the line that said
  // it had not been confirmed; the sheet stays open, where the user now is.
  // Cleared rather than hidden, so a later resume cannot bring it back.
  // Adjusted during render on the change itself, React's alternative to a
  // setState in an effect.
  const [previousTaskPaused, setPreviousTaskPaused] = useState(taskPaused);
  if (taskPaused !== previousTaskPaused) {
    setPreviousTaskPaused(taskPaused);
    if (taskPaused && errorMessage === PAUSE_UNCONFIRMED_MESSAGE) setErrorMessage(null);
  }

  /**
   * Flips the switch the way the desktop's menu row does, through
   * `update_task`, which never restarts the session. The card changes at once
   * and the sheet closes once the desktop accepts; a refusal or a lost
   * connection puts the card back and stays in the sheet with the reason,
   * where the desktop would raise a toast. No answer closes the sheet too: the
   * switch most likely landed, and the next board decides (task #197).
   */
  const onToggleAutomations = useCallback(() => {
    if (!taskId || !projectId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    // The direction is fixed at the tap, so the failure line names what was
    // asked even after the optimistic flip has been rolled back.
    const pauseRequested = tapPausesAutomations;
    setResumeOfferedAtAutomationsTap(resumeOffer.offered);
    setAutomationsWriteTarget(pauseRequested);
    setErrorMessage(null);
    void updateTaskFields({ projectId, taskId, automationsDisabled: pauseRequested })
      .then(() => closeIfStillOpen())
      .catch((error: unknown) => {
        reportHandledError('task-automations', error);
        if (error instanceof CapabilityTimeoutError) {
          // The write target stays held, so the row keeps its label as the
          // sheet closes.
          closeIfStillOpen();
          return;
        }
        setAutomationsWriteTarget(null);
        setErrorMessage(
          taskActionFailureLine(error, pauseRequested ? AUTOMATIONS_PAUSE_FAILED_MESSAGE : AUTOMATIONS_RESUME_FAILED_MESSAGE),
        );
      });
  }, [taskId, projectId, tapPausesAutomations, resumeOffer.offered, closeIfStillOpen]);

  const onMove = useCallback(() => {
    if (!taskId || !projectId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    router.replace({ pathname: '/move-task', params: { taskId, projectId } });
  }, [taskId, projectId, router]);

  // A finished task's conversation, where a tap on its card goes too.
  const onViewConversation = useCallback(() => {
    if (!taskId || !projectId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    router.replace({ pathname: '/completed-task', params: { taskId, projectId } });
  }, [taskId, projectId, router]);

  const onEdit = useCallback(() => {
    if (!taskId || !projectId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    router.replace({ pathname: '/edit-task', params: { taskId, projectId } });
  }, [taskId, projectId, router]);

  // The desktop card menu's Open workflow, worded as this sheet's View pull
  // request is. The workflow lives in its HOME project, which can be another
  // board's, so that is the project the view asks.
  const workflowId = workflow?.id ?? null;
  const workflowHomeProjectId = workflow?.project_id ?? null;
  const onViewWorkflow = useCallback(() => {
    if (workflowId === null || workflowHomeProjectId === null) return;
    router.replace({ pathname: '/workflow', params: { workflowId, projectId: workflowHomeProjectId } });
  }, [workflowId, workflowHomeProjectId, router]);

  const taskName = task?.title ?? 'Task';

  const archive = useCallback(
    (confirmUnsavedWork: boolean) => {
      if (!taskId || !projectId) {
        setErrorMessage(MISSING_TASK_CONTEXT);
        return;
      }
      setActionInFlight(true);
      setErrorMessage(null);
      void archiveTask({ projectId, taskId, ...(confirmUnsavedWork ? { confirmUnsavedWork: true } : {}) })
        .then(() => closeIfStillOpen())
        .catch((error: unknown) => {
          const work = unsavedWorkRefusal(error);
          if (work !== null) {
            setUnsavedArchive({ taskName, work });
            return;
          }
          reportHandledError('task-archive', error);
          if (error instanceof CapabilityTimeoutError) {
            // Not a failure (task #197): the desktop may have archived it with
            // only the answer lost. The card stays put until the next board
            // says, and archiving it again asks again if there is work to lose.
            closeIfStillOpen();
            return;
          }
          setErrorMessage(taskActionFailureLine(error, 'Archive failed - check the connection'));
        })
        .finally(() => setActionInFlight(false));
    },
    [taskId, projectId, taskName, closeIfStillOpen],
  );

  /**
   * Asks, always: the desktop counts no unsaved work for a delete, so there is
   * never a delete known to be safe (design decision 2 N1). The question stays
   * up until it is answered, never on a clock.
   */
  const onAskDelete = useCallback(() => {
    setErrorMessage(null);
    setDeleteAskName(taskName);
  }, [taskName]);

  const onKeep = useCallback(() => {
    setErrorMessage(null);
    setDeleteAskName(null);
    setUnsavedArchive(null);
  }, []);

  const onDelete = useCallback(() => {
    if (!taskId || !projectId) {
      setErrorMessage(MISSING_TASK_CONTEXT);
      return;
    }
    setActionInFlight(true);
    setErrorMessage(null);
    void deleteTaskFromBoard({ projectId, taskId })
      .then(() => {
        triggerHaptic('destructiveConfirmed');
        closeIfStillOpen();
      })
      .catch((error: unknown) => {
        // A timeout is reported too, so a delete with no answer shows in
        // Sentry (a lower bound, not a count).
        reportHandledError('task-delete', error);
        if (error instanceof CapabilityTimeoutError) {
          // Taken as done (Sentry MOBILE-S, task #188): the card stays off the
          // board and the next board decides, so the sheet closes as a delete
          // with its answer does. Staying open invited the second Delete the
          // desktop refused as not found (MOBILE-R).
          triggerHaptic('destructiveConfirmed');
          closeIfStillOpen();
          return;
        }
        setErrorMessage(taskActionFailureLine(error, 'Delete failed - check the connection'));
      })
      .finally(() => setActionInFlight(false));
  }, [taskId, projectId, closeIfStillOpen]);

  const prRow =
    prUrl !== null ? (
      <ActionRow
        label="View pull request"
        iconName="git-pull-request"
        onPress={onViewPr}
        disabled={busy}
        caption={prCaption}
        testID="task-action-view-pr"
      />
    ) : null;
  const moveRow = (
    <ActionRow
      label="Move to column"
      iconName="swap-horizontal"
      onPress={onMove}
      disabled={busy || !moveAvailable || !moveGranted}
      testID="task-action-move"
    />
  );
  const deleteRow = (
    <ActionRow
      label="Delete task"
      iconName="trash"
      color="danger"
      onPress={onAskDelete}
      disabled={busy || !writeGranted}
      testID="task-action-delete"
    />
  );
  const errorLine = errorMessage ? (
    <Text variant="caption" color="danger" testID="task-action-error">
      {errorMessage}
    </Text>
  ) : null;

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
      testID="task-actions-sheet"
    >
      {deleteAskName !== null ? (
        <UnsavedWorkAsk
          title="Delete task?"
          taskName={deleteAskName}
          deleted="Task, history and any unsaved work"
          confirmLabel="Delete"
          cancelLabel="Cancel"
          onConfirm={onDelete}
          onCancel={onKeep}
          busy={busy}
          dimmed={!writeGranted}
          errorMessage={errorMessage}
          confirmTestID="task-action-delete-confirm"
          cancelTestID="task-action-delete-cancel"
          testID="task-action-delete-ask"
        />
      ) : unsavedArchive !== null ? (
        <UnsavedWorkAsk
          {...unsavedWorkQuestion('done', unsavedArchive.work)}
          taskName={unsavedArchive.taskName}
          onConfirm={() => archive(true)}
          onCancel={onKeep}
          busy={busy}
          dimmed={!moveGranted}
          errorMessage={errorMessage}
          confirmTestID="task-action-archive-confirm"
          cancelTestID="task-action-archive-cancel"
          testID="task-action-archive-ask"
        />
      ) : finished ? (
        <Stack gap="xs">
          <Text variant="title" numberOfLines={2}>
            {taskName}
          </Text>
          <ActionRow
            label="View conversation"
            iconName="conversation"
            onPress={onViewConversation}
            disabled={busy || !streamGranted}
            testID="task-action-view-conversation"
          />
          {prRow}
          {moveRow}
          {deleteRow}
          {errorLine}
        </Stack>
      ) : (
        <Stack gap="xs">
          <Text variant="title" numberOfLines={2}>
            {taskName}
          </Text>
          {resumeRowShown ? (
            <ActionRow
              label="Resume session"
              iconName="resume"
              onPress={onResume}
              disabled={busy || resumeOffer.attempt?.phase === 'resuming' || !resumeGranted}
              testID="task-action-resume"
            />
          ) : null}
          {/* Never beside Resume: `pausable` is never true while `paused` is.
              Kept while a pause is pending, so the row does not vanish under
              the user the moment the desktop starts shutting the agent down. */}
          {task?.pausable === true || pausing ? (
            <ActionRow
              label={pausing ? 'Pausing agent...' : 'Pause session'}
              iconName="pause"
              onPress={onPause}
              disabled={busy || !pauseGranted}
              testID="task-action-pause"
            />
          ) : null}
          {prRow}
          {/* The task's links (protocol 0.28.0), beside the sheet's other row
              that goes somewhere. One link is its own row; several are one
              Artifacts row that opens their sheet, as the desktop's menu has a
              single Artifacts item (design decision C1). The one link wears
              its tool's logo, as the card's pill does (task #184, A1). */}
          {artifactLinks.length === 1 ? (
            <SheetActionRow
              label={artifactLinks[0].name}
              caption={artifactLinks[0].host}
              glyph={
                <ArtifactPlatformLogo
                  platformId={artifactLinks[0].platformId}
                  size={ROW_GLYPH_SIZE}
                  color={theme.colors.textSecondary}
                  testID="task-action-artifact-logo"
                />
              }
              singleLineLabel
              accessibilityRole="link"
              onPress={onOpenOnlyArtifact}
              disabled={busy}
              testID="task-action-artifact"
            />
          ) : artifactLinks.length > 1 ? (
            <SheetActionRow
              label="Artifacts"
              caption={artifactNamesCaption(artifactLinks)}
              glyph={<Shapes size={ROW_GLYPH_SIZE} color={theme.colors.textSecondary} />}
              singleLineLabel
              onPress={onOpenArtifacts}
              disabled={busy}
              testID="task-action-artifacts"
            />
          ) : null}
          {/* The task's issues (decision B1), right after its artifacts as on
              the desktop's menu. One is "Open issue #212" under its tracker's
              logo, with its title as the caption; several are one Issues row
              that opens their sheet. No "Link issue": a phone cannot link one. */}
          {issueLinks.length === 1 ? (
            <SheetActionRow
              label={`Open issue ${issueLinks[0].displayId}`}
              caption={issueLinks[0].title}
              glyph={
                <ArtifactPlatformLogo
                  platformId={issueLinks[0].platformId}
                  size={ROW_GLYPH_SIZE}
                  color={theme.colors.textSecondary}
                  testID="task-action-issue-logo"
                />
              }
              singleLineLabel
              accessibilityRole="link"
              onPress={onOpenOnlyIssue}
              disabled={busy}
              testID="task-action-issue"
            />
          ) : issueLinks.length > 1 ? (
            <SheetActionRow
              label="Issues"
              caption={issueIdsCaption(issueLinks)}
              glyph={<ListTodo size={ROW_GLYPH_SIZE} color={theme.colors.textSecondary} />}
              singleLineLabel
              onPress={onOpenIssues}
              disabled={busy}
              testID="task-action-issues"
            />
          ) : null}
          {/* Directly above View workflow: the desktop's menu puts the switch
              just before the row that goes somewhere else (Open workflow), and
              a workflow task shows both (design change 1, task #133). */}
          {automationsRowShown ? (
            <ActionRow
              label={offersPauseAutomations ? 'Pause automations' : 'Resume automations'}
              iconName={offersPauseAutomations ? 'disable-automations' : 'enable-automations'}
              onPress={onToggleAutomations}
              disabled={busy || !writeGranted}
              testID="task-action-automations"
            />
          ) : null}
          {workflow !== null ? (
            <SheetActionRow
              label="View workflow"
              glyph={<WorkflowGlyph colorSlot={workflow.color_slot} size={ROW_GLYPH_SIZE} />}
              onPress={onViewWorkflow}
              disabled={busy || !toolReadGranted}
              testID="task-action-view-workflow"
            />
          ) : null}
          {moveRow}
          <ActionRow
            label="Edit task"
            iconName="create"
            onPress={onEdit}
            disabled={busy || !writeGranted}
            testID="task-action-edit"
          />
          <ActionRow
            label="Archive"
            iconName="archive"
            onPress={() => archive(false)}
            disabled={busy || !archiveAvailable || archiveBlockedByWorkflow || !moveGranted}
            caption={archiveAvailable || archiveBlockedByWorkflow ? null : 'No Done column on this board'}
            testID="task-action-archive"
          />
          {deleteRow}
          {errorLine}
        </Stack>
      )}
    </View>
  );
}

function ActionRow({
  label,
  iconName,
  onPress,
  disabled,
  testID,
  color = 'primary',
  caption = null,
}: {
  label: string;
  iconName: React.ComponentProps<typeof Icon>['name'];
  onPress: () => void;
  disabled: boolean;
  testID: string;
  color?: TextColorRole;
  caption?: string | null;
}): React.JSX.Element {
  return (
    <SheetActionRow
      label={label}
      glyph={<Icon name={iconName} color={color === 'danger' ? 'danger' : 'secondary'} size={20} />}
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      color={color}
      caption={caption}
    />
  );
}

const styles = StyleSheet.create({
  container: {
    // Deliberately not flex: 1 - 'fitToContents' needs measurable content.
    width: '100%',
  },
});
