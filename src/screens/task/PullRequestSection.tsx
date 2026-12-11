import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import * as Linking from 'expo-linking';
import { Check, CircleX, Clock, ExternalLink, GitMergeConflict } from 'lucide-react-native';
import type { BoardTaskWire, PullRequestCheckWire, PullRequestChecksWire } from '@kangentic/protocol';
import { CapabilityError, isNotGrantedRefusal } from '@/channel';
import { Button, Icon, IconButton, Text, useTheme } from '@/components';
import { StatusSpinner } from '@/components/StatusSpinner';
import { sendPullRequestProblems } from '@/connection/actions';
import { httpsUrlOrNull } from '@/lib/httpsUrl';
import { checksProgress, pullRequestConflicts, pullRequestProblemCount } from '@/lib/pullRequestChecks';
import { reportHandledError } from '@/observability/crashReporting';
import { selectPullRequestChecksOffered, useBoardStore, useGranted } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useHeldTaskRow } from './useHeldTaskRow';
import { usePullRequestChecks } from './usePullRequestChecks';

/**
 * The desktop's cap: the rows scroll past it, so the file list keeps its room.
 * A capped ScrollView and not a FlashList, as the Move and Artifacts sheets:
 * it sizes to its rows, which are one pull request's failed and running checks.
 */
const BODY_MAX_HEIGHT = 240;
const CHEVRON_SIZE = 16;
const ROW_GLYPH_SIZE = 16;
const LINK_GLYPH_SIZE = 14;
const BADGE_GLYPH_SIZE = 10;
const BADGE_HEIGHT = 18;

function openLink(url: string): void {
  // No error surface here, so a link the OS refuses does nothing, as a markdown link's does.
  void Linking.openURL(url).catch((error: unknown) => {
    if (__DEV__) console.warn('[pull-request] could not open the link:', error);
  });
}

export interface PullRequestSectionProps {
  taskId: string;
  projectId: string;
  /** True while Changes is the visible lens: the checks are read only then. */
  isActive: boolean;
}

/**
 * The desktop's Pull request section in Changes (task #180 item 21, protocol
 * 0.34.0): what to fix on the task's pull request, a button that hands it to
 * the agent, and how its checks are going. Drawn for a live task with a linked
 * pull request, on a desktop that serves the checks.
 *
 * It holds itself open while something needs fixing. A collapse then lasts
 * until the problems are gone; otherwise it is closed until it is opened.
 */
export function PullRequestSection({ taskId, projectId, isActive }: PullRequestSectionProps): React.JSX.Element | null {
  const theme = useTheme();
  const offered = useBoardStore((state) => selectPullRequestChecksOffered(state, projectId));
  const heldTask = useHeldTaskRow(taskId);
  const task = offered ? heldTask : null;
  const { checks, refresh } = usePullRequestChecks(task, projectId, isActive);
  const problemCount = task === null ? 0 : pullRequestProblemCount(task, checks);

  const [opened, setOpened] = useState(false);
  const [collapsedWhileProblems, setCollapsedWhileProblems] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<SendNote | null>(null);
  if (problemCount === 0 && collapsedWhileProblems) setCollapsedWhileProblems(false);
  if (problemCount === 0 && note !== null) setNote(null);

  if (task === null || !task.pr_url) return null;

  const open = problemCount > 0 ? !collapsedWhileProblems : opened;
  const collapsible = (checks?.checks.length ?? 0) > 0 || checks?.signInRequired !== undefined || problemCount > 0;

  const send = (): void => {
    if (sending) return;
    setSending(true);
    setNote(null);
    // Sent once and never retried: a send after the first one landed types the
    // message into the agent again.
    void sendPullRequestProblems({ taskId, projectId })
      .then((outcome) => {
        if (outcome === 'held') setNote({ text: 'Held for the next agent', color: 'secondary' });
      })
      .catch((error: unknown) => {
        // A not-granted refusal dims the button as it lands; no line says why.
        if (isNotGrantedRefusal(error)) return;
        setNote({ text: "Couldn't send the failed checks", color: 'danger' });
        // The desktop's refusal (nothing left to fix) is an answer.
        if (!(error instanceof CapabilityError)) reportHandledError('pull-request-send', error);
      })
      .finally(() => {
        setSending(false);
        refresh();
      });
  };

  return (
    <View
      testID="pull-request-section"
      style={[styles.section, { backgroundColor: theme.colors.background, borderBottomColor: theme.colors.border }]}
    >
      <SectionHeader
        task={task}
        checks={checks}
        problemCount={problemCount}
        open={open}
        onToggle={
          collapsible ? () => (problemCount > 0 ? setCollapsedWhileProblems(open) : setOpened(!open)) : null
        }
      />
      {collapsible && open ? (
        <ScrollView
          style={styles.body}
          contentContainerStyle={{ paddingBottom: theme.spacing.xs }}
          keyboardShouldPersistTaps="handled"
          testID="pull-request-body"
        >
          <SectionBody task={task} checks={checks} sending={sending} note={note} onSend={send} />
        </ScrollView>
      ) : null}
    </View>
  );
}

interface SendNote {
  text: string;
  color: 'secondary' | 'danger';
}

function SectionHeader({
  task,
  checks,
  problemCount,
  open,
  onToggle,
}: {
  task: BoardTaskWire;
  checks: PullRequestChecksWire | null;
  problemCount: number;
  open: boolean;
  /** Null when there is nothing to open, and then there is no chevron. */
  onToggle: (() => void) | null;
}): React.JSX.Element {
  const theme = useTheme();
  const url = httpsUrlOrNull(task.pr_url);
  const progress = checksProgress(checks);
  const spoken =
    problemCount > 0
      ? `, ${problemCount} ${problemCount === 1 ? 'problem' : 'problems'}`
      : progress !== null
        ? `, ${progress.passed} of ${progress.total} checks passed${progress.pending ? ', some still running' : ''}`
        : '';
  const label = (
    <>
      {onToggle !== null ? (
        <Icon name={open ? 'chevron-down' : 'chevron-forward'} size={CHEVRON_SIZE} color="secondary" />
      ) : (
        <View style={{ width: CHEVRON_SIZE }} />
      )}
      <Text variant="bodyStrong" numberOfLines={1} style={styles.shrinks}>
        Pull request
      </Text>
      {problemCount > 0 ? (
        <ProblemBadge count={problemCount} />
      ) : progress !== null ? (
        <ProgressBadge passed={progress.passed} total={progress.total} pending={progress.pending} open={open} />
      ) : null}
    </>
  );
  const labelStyle = [styles.headerLabel, { gap: theme.spacing.sm, minHeight: theme.minTouchSize, paddingLeft: theme.spacing.md }];

  return (
    <View style={[styles.header, { paddingRight: theme.spacing.xs }]}>
      {onToggle !== null ? (
        <Pressable
          testID="pull-request-toggle"
          accessibilityRole="button"
          accessibilityLabel={`Pull request${spoken}`}
          accessibilityState={{ expanded: open }}
          onPress={onToggle}
          style={({ pressed }) => [labelStyle, { opacity: pressed ? 0.7 : 1 }]}
        >
          {label}
        </Pressable>
      ) : (
        <View testID="pull-request-header" style={labelStyle}>
          {label}
        </View>
      )}
      {url !== null ? (
        <IconButton
          iconName="git-pull-request"
          iconColor="secondary"
          testID="pull-request-open"
          accessibilityLabel={task.pr_number === null ? 'Open pull request' : `Open pull request #${task.pr_number}`}
          onPress={() => openLink(url)}
        />
      ) : null}
    </View>
  );
}

/** How many problems there are, in the red the desktop marks one with. */
function ProblemBadge({ count }: { count: number }): React.JSX.Element {
  const theme = useTheme();
  return (
    <View
      testID="pull-request-problem-count"
      style={[styles.problemBadge, { backgroundColor: theme.colors.danger, borderRadius: theme.radii.full }]}
    >
      <Text variant="caption" style={[styles.problemCount, { color: theme.colors.onAccent }]}>
        {count}
      </Text>
    </View>
  );
}

/**
 * How many checks passed, shown while nothing needs fixing. A pending run
 * spins only while the section is closed: open, the pending rows below spin.
 */
function ProgressBadge({
  passed,
  total,
  pending,
  open,
}: {
  passed: number;
  total: number;
  pending: boolean;
  open: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const color = pending ? theme.colors.textMuted : theme.colors.success;
  return (
    <View
      testID="pull-request-progress"
      style={[
        styles.progressBadge,
        { backgroundColor: theme.colors.surfaceRaised, borderColor: theme.colors.border, borderRadius: theme.radii.full },
      ]}
    >
      {!pending ? (
        <Check size={BADGE_GLYPH_SIZE} color={color} />
      ) : open ? (
        <Clock size={BADGE_GLYPH_SIZE} color={color} />
      ) : (
        <StatusSpinner size={BADGE_GLYPH_SIZE} color={color} testID="pull-request-progress-spinner" />
      )}
      <Text variant="caption" style={{ color }}>
        {`${passed}/${total}`}
      </Text>
    </View>
  );
}

/** One tier of rows, in the desktop's order: what to fix, the button that sends it, then how the rest is going. */
function SectionBody({
  task,
  checks,
  sending,
  note,
  onSend,
}: {
  task: BoardTaskWire;
  checks: PullRequestChecksWire | null;
  sending: boolean;
  note: SendNote | null;
  onSend: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const established = useChannelStore((state) => state.established);
  const messagesGranted = useGranted('send-user-message');
  const conflicting = pullRequestConflicts(task);
  const failed = checks?.checks.filter((check) => check.status === 'failed') ?? [];
  const pending = checks?.checks.filter((check) => check.status === 'pending') ?? [];
  const passedCount = checks?.checks.filter((check) => check.status === 'passed').length ?? 0;
  const checksPageUrl = httpsUrlOrNull(checks?.checksPageUrl);

  return (
    <>
      {conflicting ? (
        <SectionRow
          testID="pull-request-conflict"
          glyph={<GitMergeConflict size={ROW_GLYPH_SIZE} color={theme.colors.danger} />}
          text={`Conflicts with ${task.base_branch ?? 'the base branch'}`}
          url={httpsUrlOrNull(task.pr_url)}
        />
      ) : null}
      {failed.map((check, index) => (
        <CheckRow
          key={check.id}
          testID={`pull-request-failed-${index}`}
          check={check}
          spokenStatus="Failed"
          glyph={<CircleX size={ROW_GLYPH_SIZE} color={theme.colors.danger} />}
        />
      ))}
      {conflicting || failed.length > 0 ? (
        <View style={{ gap: theme.spacing.xs, paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.xs }}>
          <Button
            label={sending ? 'Sending...' : 'Send to agent'}
            labelVariant="body"
            variant="ghost"
            testID="pull-request-send"
            disabled={sending || !established}
            dimmed={!messagesGranted}
            leading={
              sending ? (
                <StatusSpinner size={ROW_GLYPH_SIZE} color={theme.colors.textSecondary} testID="pull-request-send-spinner" />
              ) : (
                <Icon name="send" size={ROW_GLYPH_SIZE} color="secondary" />
              )
            }
            onPress={onSend}
          />
          {note !== null ? (
            <Text variant="caption" color={note.color} testID="pull-request-send-note">
              {note.text}
            </Text>
          ) : null}
        </View>
      ) : null}
      {pending.map((check, index) => (
        <CheckRow
          key={check.id}
          testID={`pull-request-pending-${index}`}
          check={check}
          spokenStatus="Running"
          glyph={<StatusSpinner size={ROW_GLYPH_SIZE} color={theme.colors.textMuted} testID={`pull-request-spinner-${check.id}`} />}
        />
      ))}
      {checks?.signInRequired !== undefined ? (
        <SectionRow
          testID="pull-request-sign-in"
          glyph={null}
          text={`Connect ${checks.signInRequired.host} in Backlog > Import Tasks`}
          url={null}
        />
      ) : null}
      {passedCount > 0 && checksPageUrl !== null ? (
        <SectionRow
          testID="pull-request-passed"
          glyph={<Check size={ROW_GLYPH_SIZE} color={theme.colors.success} />}
          text={`${passedCount} passed`}
          url={checksPageUrl}
        />
      ) : null}
    </>
  );
}

/** A check's own name, with its workflow muted in front ("CI / Unit Tests"). */
function CheckRow({
  check,
  spokenStatus,
  glyph,
  testID,
}: {
  check: PullRequestCheckWire;
  spokenStatus: string;
  glyph: React.ReactNode;
  testID: string;
}): React.JSX.Element {
  return (
    <SectionRow
      testID={testID}
      glyph={glyph}
      group={check.group}
      text={check.name}
      accessibilityLabel={`${spokenStatus}: ${check.group !== null ? `${check.group}, ` : ''}${check.name}`}
      url={httpsUrlOrNull(check.url)}
    />
  );
}

/** A row that opens its own page, or a plain line where there is none to open. */
function SectionRow({
  glyph,
  group = null,
  text,
  accessibilityLabel = text,
  url,
  testID,
}: {
  glyph: React.ReactNode;
  group?: string | null;
  text: string;
  accessibilityLabel?: string;
  url: string | null;
  testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  const rowStyle = [
    styles.row,
    { gap: theme.spacing.sm, minHeight: theme.minTouchSize, paddingLeft: theme.spacing.md, paddingRight: theme.spacing.lg },
  ];
  const content = (
    <>
      {glyph}
      <Text variant="body" color="secondary" numberOfLines={1} style={styles.rowText}>
        {group !== null ? <Text variant="body" color="muted">{`${group} / `}</Text> : null}
        {text}
      </Text>
      {url !== null ? <ExternalLink size={LINK_GLYPH_SIZE} color={theme.colors.textMuted} /> : null}
    </>
  );
  if (url === null) {
    return (
      <View testID={testID} accessible accessibilityLabel={accessibilityLabel} style={rowStyle}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel}
      onPress={() => openLink(url)}
      style={({ pressed }) => [rowStyle, { opacity: pressed ? 0.7 : 1 }]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerLabel: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  shrinks: {
    flexShrink: 1,
  },
  body: {
    flexGrow: 0,
    maxHeight: BODY_MAX_HEIGHT,
  },
  problemBadge: {
    minWidth: BADGE_HEIGHT,
    minHeight: BADGE_HEIGHT,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  problemCount: {
    fontWeight: '700',
  },
  progressBadge: {
    minHeight: BADGE_HEIGHT,
    paddingHorizontal: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: StyleSheet.hairlineWidth,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  rowText: {
    flex: 1,
  },
});
