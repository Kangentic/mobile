import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Play, Workflow } from 'lucide-react-native';
import { Button, StatusSpinner, Stack, Text, useTheme } from '@/components';
import { resumeTaskSession } from '@/connection/actions';
import { useGranted } from '@/state/boardStore';
import type { ResumeAttempt } from '@/state/resumeStore';
import { RESUME_FAILED_MESSAGE, type ResumeOffer } from './useResumeOffer';

/** The desktop's wording, verbatim (TaskDetailBody.tsx). */
const RESUME_LABEL = 'Resume session';
const RESUMING_LABEL = 'Resuming agent...';
/** The phone's word for the desktop menu's Open workflow, as the long-press sheet's View pull request is worded. */
const VIEW_WORKFLOW_LABEL = 'View workflow';
const GLYPH_SIZE = 16;

/**
 * What the terminal lens shows for a paused session: the desktop task view's
 * body for a suspended task (TaskDetailBody.tsx), a "Resume session" button
 * centred where the terminal would be. While the resume runs it reads
 * "Resuming agent..." with a spinner and cannot be pressed again; if it fails,
 * the desktop's line appears under it (the desktop's own refusal text when it
 * sent one) and the button is live again for a retry.
 *
 * A task of a PAUSED WORKFLOW (protocol 0.21.0) shows a single "View workflow"
 * button instead, and nothing else (design screen 5): the desktop refuses to
 * resume one task of a paused workflow, so the button takes the user to the
 * workflow view, the one place a workflow resumes.
 *
 * When the task's last start never reached its agent (protocol 0.28.0's
 * `start_blocked_reason`), the desktop card's hover tip for it ("Its worktree
 * folder is gone. Resume makes it again from the branch.") sits under the
 * button: the phone has no hover, and this is where the person decides whether
 * to resume.
 *
 * Otherwise, who paused it (protocol 0.29.0's `paused_by`, `resumePauseNote`)
 * puts one line there, as the desktop's task window does (kangentic 4fe1dfbdb,
 * `pauseNote`): "Stays paused until resumed." for a person's pause, "Paused
 * while idle." for the idle timeout's. Neither promises a resume. The panel
 * leaves it out while a resume runs, after one fails (that line speaks
 * instead) and beside a blocked start's tip, as the desktop does.
 *
 * Drawn over the terminal pane rather than in place of it: the xterm WebView
 * must never unmount, and the opaque panel hides it exactly as the desktop's
 * body hides its terminal.
 */
export function ResumePanel({
  taskId,
  projectId,
  attempt,
  pausedWorkflow = null,
  startBlockedTip = null,
  pauseNote = null,
}: {
  taskId: string;
  projectId: string;
  attempt: ResumeAttempt | null;
  pausedWorkflow?: ResumeOffer['pausedWorkflow'];
  /** The desktop's words for why the last start never reached an agent (`startBlockedCopy(...).tip`), or null. */
  startBlockedTip?: string | null;
  /** Who paused it, in the desktop's words (`resumePauseNote`), or null for none. Shown only at rest. */
  pauseNote?: string | null;
}): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  // A narrowed phone (protocol 0.33.0) keeps both buttons, dimmed: Resume
  // needs start-session, and the workflow view reads through board-tool-read.
  // The pause note stays, since it only says what happened.
  const resumeGranted = useGranted('start-session');
  const workflowGranted = useGranted('board-tool-read');
  const resuming = attempt?.phase === 'resuming';
  const pauseNoteShown = pauseNote !== null && !resuming && attempt?.phase !== 'failed' && startBlockedTip === null;
  return (
    <View testID="session-resume-panel" style={[styles.panel, { backgroundColor: theme.colors.background, padding: theme.spacing.lg }]}>
      {pausedWorkflow !== null ? (
        <Button
          variant="tinted"
          label={VIEW_WORKFLOW_LABEL}
          leading={<Workflow size={GLYPH_SIZE} color={theme.colors.accent} />}
          onPress={() =>
            router.push({
              pathname: '/workflow',
              params: { workflowId: pausedWorkflow.workflowId, projectId: pausedWorkflow.homeProjectId },
            })
          }
          dimmed={!workflowGranted}
          testID="session-view-workflow"
        />
      ) : (
        <Stack gap="md" style={styles.content}>
          <Button
            variant="tinted"
            label={resuming ? RESUMING_LABEL : RESUME_LABEL}
            leading={
              resuming ? (
                <StatusSpinner size={GLYPH_SIZE} color={theme.colors.accent} testID="session-resume-spinner" />
              ) : (
                <Play size={GLYPH_SIZE} color={theme.colors.accent} />
              )
            }
            disabled={resuming}
            dimmed={!resumeGranted}
            onPress={() => void resumeTaskSession(taskId, projectId)}
            testID="session-resume-button"
          />
          {startBlockedTip !== null ? (
            <Text variant="caption" color="muted" style={styles.note} testID="session-resume-start-blocked">
              {startBlockedTip}
            </Text>
          ) : null}
          {pauseNoteShown ? (
            <Text variant="caption" color="muted" style={styles.note} testID="session-resume-pause-note">
              {pauseNote}
            </Text>
          ) : null}
          {attempt?.phase === 'failed' ? (
            <Text variant="caption" color="muted" style={styles.note} testID="session-resume-error">
              {attempt.message ?? RESUME_FAILED_MESSAGE}
            </Text>
          ) : null}
        </Stack>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  content: {
    alignItems: 'center',
  },
  /** The one-line caption under Resume: a blocked start's tip, who paused it, or a failed resume. */
  note: {
    textAlign: 'center',
  },
});
