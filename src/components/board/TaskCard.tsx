import React, { useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { BoardColumnWire, BoardTaskWire, SessionUsageWire } from '@kangentic/protocol';
import {
  AgentStatusIcon,
  Badge,
  Card,
  MonoText,
  Row,
  Stack,
  Text,
  useTheme,
  colorForTextRole,
  type AgentStatusKind,
} from '@/components';
import type { CardPriorityLevel } from '@/lib/priority';
import { AutomationsDisabledStrip, CardStripBleed } from './CardStrip';
import { AttachmentCountBar, cardStatusFooter } from './CardStatusFooter';
import type { CardSessionDisplay } from './cardSessionDisplay';
import { ColumnStrip, type StripWorkflow } from './ColumnStrip';
import type { ColumnTrackStep } from './columnTrack';
import { computeVisibleLabelCount } from './labelFit';
import { PriorityMeter } from './PriorityMeter';
import { prChipAccessibilityLabel, prChipPresentation } from './prChipPresentation';
import { prGlyph } from './prGlyph';
import type { WorkflowWaitingFooter } from '@/workflow/workflowWaiting';

/** Before the labels row's real width is measured (its first layout pass). */
const FALLBACK_LABEL_LIMIT = 3;

/** The PR icon's size: the card's other title-row glyphs are 14 to 16. */
const PR_GLYPH_SIZE = 14;

export interface TaskCardProps {
  /** Base testID; sub-parts key off it as `${testID}-status`, `-title`, `-display-id`, `-priority` (the meter, whose bars are `-priority-bar-<n>`), `-pr`, `-snippet`, `-labels`, `-wait`, `-usage`, `-status-bar`, `-attachments`, `-strips` (the bleed around the strips below), `-column` (whose own parts include `-column-project`), `-automations-disabled` (whose own part is `-automations-disabled-icon`). */
  testID: string;
  task: BoardTaskWire;
  /** The title row's status icon. The desktop draws one only for a running session, so callers pass null for every other `sessionDisplay`. */
  statusKind: AgentStatusKind | null;
  showTicketNumbers: boolean;
  /**
   * Which of the desktop card's session states this card is in
   * (`cardSessionDisplay`). It picks the footer: the usage bar, a status bar
   * ("Starting agent...", "Queued...", "Paused", a respawn's step), or none.
   */
  sessionDisplay: CardSessionDisplay;
  usage: SessionUsageWire | null;
  /**
   * The card's one body line: the board shows the task's own description
   * preview; the Agents feed shows a live inbox-style snippet (the pending
   * decision, or the agent's last message) instead - same slot, different
   * source, so neither screen loses its own information.
   */
  bodyText: string;
  bodyNumberOfLines?: number;
  /**
   * Fixes the body slot's height so the card NEVER changes size as its text
   * arrives or changes length. Pass the full height you want reserved
   * (typically `lineHeight * bodyNumberOfLines`): a shorter snippet is
   * centered in that box rather than collapsing it, so an async update -
   * or a live snippet growing from one line to two - moves nothing below it.
   */
  bodyMinHeight?: number;
  /**
   * The Agents feed's top band, the card's status line: the project the task
   * lives in, how long it has waited on you, and the step track with its
   * current column marked by the column's icon - the desktop's workflow card
   * strip and project row (kangentic #732) folded into one row. The desktop's
   * rule for it applies here as well: new information goes in the band, never
   * into one of the rows below it. That is why the project lives here rather
   * than as a pill in the title row, where it used to take width from the title.
   *
   * Omitted on the board, where both the project and the column are the page
   * being viewed, and whose body is the task DESCRIPTION - static because the
   * user wrote it, not because a session stalled, so a wait time beside it
   * would date the wrong thing. Present with `column: null` when the task
   * cannot be located yet: the band still draws, so the row never changes
   * height (see ColumnStrip).
   *
   * `waitingSinceMs` is `selectWaitingSince`: epoch ms the session first needed
   * the user, or null while it works. Shown at its `-wait` testID.
   *
   * A workflow task's board card draws the band too (protocol 0.21.0, design
   * screen 1), naming its `workflow` and no project, which is the board being
   * viewed. Its Agents card names both, the project first; see ColumnStrip.
   */
  columnStrip?: {
    column: BoardColumnWire | null;
    track: readonly ColumnTrackStep[];
    projectName: string | null;
    workflow?: StripWorkflow | null;
    waitingSinceMs: number | null;
  };
  /** A workflow task's wait in To Do, for the footer when its session has nothing to say (see cardStatusFooter). */
  waiting?: WorkflowWaitingFooter | null;
  /**
   * The task's column automations are paused (protocol 0.22.0): the
   * desktop's "Automations paused" strip across the top of the card. With a
   * `columnStrip` it stacks above that band, as the desktop's Agent Monitor
   * card stacks it above its project strip (kangentic #877) and a held
   * workflow card above its workflow strip (#923), so a held card is one strip
   * taller than its neighbours, as the desktop's is. The flag alone decides,
   * as on the desktop. A workflow task's strip speaks the workflow's tip.
   */
  automationsDisabled?: boolean;
  /**
   * Whether to render board/backlog reference chrome: the labels row, the
   * title row's priority meter and PR chip (same category as the ticket
   * number), and the attachment count. Defaults true (the board).
   */
  showMetaRow?: boolean;
  /**
   * The desktop's Settings > Task > Cards "Priority" switch (protocol 0.29.0's
   * `showTaskPriority`, `selectShowTaskPriority`). Off draws no meter and keeps
   * no room for it, as a task with no priority. Kept apart from `showMetaRow`,
   * which also hides the PR glyph and the attachment count: the desktop's
   * switch hides the priority alone. Defaults true, the desktop default.
   */
  showPriority?: boolean;
  /**
   * The desktop's Settings > Task > Cards "Labels" switch (protocol 0.29.0's
   * `showTaskLabels`, `selectShowTaskLabels`). Off draws no labels row. Kept
   * apart from `showMetaRow` for the same reason as `showPriority`. Defaults
   * true, the desktop default.
   */
  showLabels?: boolean;
  /**
   * The task's priority level (protocol 0.28.0), from `priorityLevelFor`
   * against its project's scale: the equal-bar meter in the title row, after
   * the ticket number and before the PR glyph, as the desktop card draws it
   * since kangentic #1160. Null draws nothing and reserves no room, which is
   * the bottom of the scale, or a desktop that sends no scale.
   */
  priorityLevel?: CardPriorityLevel | null;
  onPress: () => void;
  onLongPress?: () => void;
  /** Absolutely-positioned content painted over the whole card - the Agents feed's section-change pulse. The board has none. */
  overlay?: React.ReactNode;
}

/**
 * The task card shared by the board and the Agents feed. Its title row reads,
 * left to right, as the desktop's does since kangentic #1160: the status icon
 * (a running session only), the title, the ticket number, the priority meter,
 * and the PR glyph, each drawn only when it applies, with no room kept for an
 * absent one. The PR glyph holds the corner the desktop gives its Browser globe;
 * the desktop draws the PR as a pill in a link row instead, and the phone has
 * no globe, since the wire carries no browser state. Then a body line, the
 * labels row, and the footer (the usage bar, or the session's state as the
 * desktop card's footer shows it: Queued, Paused, a step; or, on a task with no
 * session and nothing else to say there, its attachment count) - the two screens render
 * nearly identical cards. The Agents feed adds one thing: the band across the
 * top naming the project, the wait time and the column's step track. A held
 * task wears the automations strip on either screen, above the band if the
 * card has one.
 */
export function TaskCard({
  testID,
  task,
  statusKind,
  showTicketNumbers,
  sessionDisplay,
  usage,
  bodyText,
  bodyNumberOfLines = 2,
  bodyMinHeight,
  columnStrip,
  waiting = null,
  automationsDisabled = false,
  showMetaRow = true,
  showPriority = true,
  showLabels = true,
  priorityLevel = null,
  onPress,
  onLongPress,
  overlay,
}: TaskCardProps): React.JSX.Element {
  const theme = useTheme();
  // The labels row stretches to the card's full content width regardless of
  // how many labels are inside it (a Stack's default cross-axis stretch), so
  // its first onLayout reports the real available width - reused directly
  // to decide how many labels actually fit before falling back to "+N". The
  // labels have it to themselves: the priority is a meter in the title row.
  const [labelsRowWidth, setLabelsRowWidth] = useState<number | null>(null);
  const priorityShown = showMetaRow && showPriority && priorityLevel !== null;
  const visibleLabelCount =
    labelsRowWidth === null
      ? Math.min(task.labels.length, FALLBACK_LABEL_LIMIT)
      : computeVisibleLabelCount(task.labels, labelsRowWidth);
  const visibleLabels = task.labels.slice(0, visibleLabelCount);
  const hiddenLabelCount = task.labels.length - visibleLabels.length;
  // Existence + state is what matters here (it decides whether the task is
  // ready to move to Done), not the PR number - an icon on the title row says
  // that without adding another stacked row of chrome, and without spending
  // title width on a word: its shape is the state, its color the merge verdict
  // (see prChipPresentation). The number itself is one tap away in the detail view.
  const hasPr = showMetaRow && task.pr_number !== null;
  const prChip = prChipPresentation(task.pr_state, task.pr_merge_readiness);
  // A card with a priority and no labels has no labels row: the priority
  // lives in the title row, so nothing else would hold the row open. The
  // desktop's Labels switch off takes the row away the same way.
  const hasMetaRow = showMetaRow && showLabels && task.labels.length > 0;
  const statusFooter = cardStatusFooter({
    display: sessionDisplay,
    usage,
    waiting,
    queuePlace: task.queue_place ?? null,
    startBlockedReason: task.start_blocked_reason ?? null,
    pausedBy: task.paused_by ?? null,
    testID,
  });
  // The desktop's attachment count (#159 A1): only where its card has no
  // session at all (`displayState.kind === 'none'`) and no other footer. The
  // phone's own `none` also covers an ended session it holds no entry for,
  // which the desktop calls exited and draws nothing on, so the row's own
  // session id decides. An archived task is the desktop's compact Done card,
  // which draws no count.
  const attachmentsShown =
    showMetaRow &&
    statusFooter === null &&
    task.attachment_count > 0 &&
    sessionDisplay.kind === 'none' &&
    task.session_id === null &&
    task.archived_at === null;
  const footer = attachmentsShown ? <AttachmentCountBar count={task.attachment_count} testID={`${testID}-attachments`} /> : statusFooter;

  return (
    <Card testID={testID} onPress={onPress} onLongPress={onLongPress}>
      {/* Outside the Stack on purpose: the bleed sets its own 8 below the
          strips (the desktop's gap), and the Stack's xs would add to that.
          The automations strip goes on top, as the desktop's Agent Monitor
          card stacks it above its project strip (kangentic #877) and a held
          workflow card above its workflow strip (#923). */}
      {automationsDisabled || columnStrip ? (
        <CardStripBleed testID={`${testID}-strips`}>
          {automationsDisabled ? (
            <AutomationsDisabledStrip testID={`${testID}-automations-disabled`} inWorkflow={(task.workflow ?? null) !== null} />
          ) : null}
          {columnStrip ? (
            <ColumnStrip
              column={columnStrip.column}
              track={columnStrip.track}
              projectName={columnStrip.projectName}
              workflow={columnStrip.workflow ?? null}
              waitingSinceMs={columnStrip.waitingSinceMs}
              waitTestID={`${testID}-wait`}
              testID={`${testID}-column`}
            />
          ) : null}
        </CardStripBleed>
      ) : null}
      {/* AFTER the strips: later siblings paint on top, and a strip's fill is
          opaque, so an overlay ahead of them would tint every part of the card
          except the strips. Still ahead of the Stack, so the text reads over the
          tint as it always has. */}
      {overlay}
      <Stack gap="xs">
        <Row gap="sm" style={styles.spaceBetween}>
          {statusKind ? <AgentStatusIcon kind={statusKind} testID={`${testID}-status`} /> : null}
          {/* Desktop parity: single-line truncating title, no agent badge
              (the agent shows inside the session, not on the card). */}
          <Text variant="bodyStrong" style={styles.flex} numberOfLines={1} testID={`${testID}-title`}>
            {task.title}
          </Text>
          {showTicketNumbers ? (
            <MonoText size="caption" color="muted" testID={`${testID}-display-id`}>
              #{task.display_id}
            </MonoText>
          ) : null}
          {priorityShown ? <PriorityMeter level={priorityLevel} testID={`${testID}-priority`} /> : null}
          {/* The testID goes on a wrapping View, not the lucide glyph: lucide
              forwards `testID` as the web-only `data-testid` prop, which is
              inert in React Native, so neither RNTL nor Maestro can select it.
              AgentStatusIcon needs no wrapper - it draws react-native-svg,
              which forwards testID properly.

              The same wrapper carries the accessibility label, because the
              glyph alone cannot say which state it is in and the merge verdict
              has a freshness caveat that has nowhere else to live on a touch
              surface (no hover, so no tooltip). */}
          {hasPr ? (
            <View
              testID={`${testID}-pr`}
              accessible
              accessibilityRole="text"
              accessibilityLabel={prChipAccessibilityLabel(task.pr_state, task.pr_merge_readiness)}
            >
              {prGlyph(prChip.glyph, colorForTextRole(prChip.color, theme.colors), PR_GLYPH_SIZE)}
            </View>
          ) : null}
        </Row>
        {bodyText.length > 0 || bodyMinHeight !== undefined ? (
          bodyMinHeight !== undefined ? (
            // Fixed slot: the box owns the height and the text is centered
            // inside it, so one-line and two-line snippets occupy exactly
            // the same space and neighbouring cards never shift. It has the
            // full width: the wait time that used to end this line moved up
            // into the band.
            <View style={{ height: bodyMinHeight, justifyContent: 'center' }}>
              <Text variant="caption" color="muted" numberOfLines={bodyNumberOfLines} testID={`${testID}-snippet`}>
                {bodyText}
              </Text>
            </View>
          ) : (
            <Text variant="caption" color="muted" numberOfLines={bodyNumberOfLines} testID={`${testID}-snippet`}>
              {bodyText}
            </Text>
          )
        ) : null}
        {hasMetaRow ? (
          <Row
            gap="sm"
            style={styles.metaRow}
            testID={`${testID}-labels`}
            onLayout={(event: LayoutChangeEvent) => setLabelsRowWidth(event.nativeEvent.layout.width)}
          >
            {visibleLabels.map((label) => (
              <Badge key={label} label={label} color="secondary" />
            ))}
            {hiddenLabelCount > 0 ? <Badge label={`+${hiddenLabelCount}`} color="secondary" /> : null}
          </Row>
        ) : null}
        {footer !== null ? (
          <View
            style={[styles.utilityStrip, { borderTopColor: theme.colors.border, marginTop: theme.spacing.xs, paddingTop: theme.spacing.sm }]}
          >
            {footer}
          </View>
        ) : null}
      </Stack>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  spaceBetween: {
    justifyContent: 'space-between',
  },
  metaRow: {
    alignItems: 'center',
  },
  utilityStrip: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
