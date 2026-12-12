import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { BoardTaskWire } from '@kangentic/protocol';
import { Ban, ChevronDown, CircleCheck, CircleX, Clock } from 'lucide-react-native';
import { ArtifactPlatformLogo } from '../ArtifactPlatformLogo';
import { PressScale } from '../motion/PressScale';
import { Text } from '../Text';
import { useTheme } from '../theme/ThemeProvider';
import { hexWithAlpha } from '../theme/color';
import type { ColorTokens } from '../theme/tokens';
import { prCardAccessibilityLabel, prCardPresentation, type PrCardStateIcon, type PrCardTone } from './prCardPresentation';
import { prGlyph } from './prGlyph';

/**
 * A card's issue pill: the first issue, which it names and wears the logo of,
 * and how many there are.
 */
export interface CardIssuePill {
  /** What the pill draws: the title, else the display id (`issuePillLabel`, the one place that rule lives). */
  firstLabel: string;
  /** The tracker's id and the title, for the screen reader, as the desktop's tip carries them. */
  firstDisplayId: string;
  firstTitle: string | null;
  /** The tracker's logo; null for a tracker with none. */
  firstPlatformId: string | null;
  /** More than one draws a chevron. */
  count: number;
  onOpen: () => void;
}

/**
 * A card's links, as the card draws and opens them. Built by `useCardLinks`,
 * which knows the desktop's switches and where each link goes, so the card
 * itself stays free of the router and the OS opener.
 */
export interface CardLinks {
  /** Null draws no issue pill. */
  issues: CardIssuePill | null;
  /** Null draws no PR pill. `onOpen` is null for a PR with no https link: it is drawn and does not press. */
  pullRequest: { onOpen: (() => void) | null } | null;
  /**
   * Null draws no artifacts pill. The pill names the first one and wears its
   * tool's logo (`firstPlatformId`, null for any other site); `count` decides
   * its chevron.
   */
  artifacts: { firstName: string; firstPlatformId: string | null; count: number; onOpen: () => void } | null;
}

/** The desktop's card pill, in its own numbers: 22 tall, 6 from the title and 6 apart. */
const PILL_MIN_HEIGHT = 22;
const PILL_GAP = 6;
/** The card's column already leaves 4 above and below each row, so 2 more makes the 6. */
const ROW_MARGIN = 2;
const LEAD_GLYPH_SIZE = 13;
const STATE_ICON_SIZE = 12;
const DIVIDER_HEIGHT = 12;
/** Grows the 22 pt pill's touch area to the 44 pt floor without growing what is drawn. */
const PILL_HIT_SLOP = { top: 11, bottom: 11, left: 0, right: 0 };

/** The desktop's tinted pill: its color at 10% behind it and 20% around it. */
const PILL_FILL_ALPHA = 0.1;
const PILL_RING_ALPHA = 0.2;

function toneColor(tone: PrCardTone, colors: ColorTokens): string {
  return tone === 'neutral' ? colors.textSecondary : colors[tone];
}

function StateIcon({ icon, color }: { icon: PrCardStateIcon; color: string }): React.JSX.Element {
  switch (icon) {
    case 'check':
      return <CircleCheck size={STATE_ICON_SIZE} color={color} />;
    case 'cross':
      return <CircleX size={STATE_ICON_SIZE} color={color} />;
    case 'ban':
      return <Ban size={STATE_ICON_SIZE} color={color} />;
    case 'clock':
      return <Clock size={STATE_ICON_SIZE} color={color} />;
  }
}

interface LinkPillProps {
  testID: string;
  color: string;
  tinted: boolean;
  accessibilityLabel: string;
  onPress: (() => void) | null;
  /** The card's own long press, so holding a pill opens the same menu as holding the card around it. */
  onLongPress: (() => void) | undefined;
  children: React.ReactNode;
}

function LinkPill({ testID, color, tinted, accessibilityLabel, onPress, onLongPress, children }: LinkPillProps): React.JSX.Element {
  const theme = useTheme();
  const pillStyle = [
    styles.pill,
    {
      backgroundColor: tinted ? hexWithAlpha(color, PILL_FILL_ALPHA) : theme.colors.surfaceOverlay,
      borderColor: hexWithAlpha(color, PILL_RING_ALPHA),
      borderRadius: theme.radii.md,
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.sm,
    },
  ];
  if (onPress === null) {
    return (
      <View testID={testID} accessible accessibilityLabel={accessibilityLabel} style={pillStyle}>
        {children}
      </View>
    );
  }
  return (
    <PressScale
      testID={testID}
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel}
      hitSlop={PILL_HIT_SLOP}
      onPress={onPress}
      onLongPress={onLongPress}
      style={pillStyle}
    >
      {children}
    </PressScale>
  );
}

/** The issue pill's screen reader label: the desktop's `Open issue #212` and, with no tip on a phone, the title its tip would show. */
function issuesAccessibilityLabel(issues: CardIssuePill): string {
  if (issues.count > 1) return `${issues.count} issues`;
  return issues.firstTitle === null ? `Open issue ${issues.firstDisplayId}` : `Open issue ${issues.firstDisplayId}, ${issues.firstTitle}`;
}

/**
 * A card's links under its title, the desktop board card's link row (kangentic
 * #1317, #1342), on the Board and the Agents feed alike (tasks #184, #185): the
 * issue, the artifacts and then the pull request, in one order on every card.
 * Each pill takes an equal share of its row and one alone takes the whole of
 * it. At most two share a row, so with all three the pull request takes a second
 * row of its own, as the desktop's `prOnOwnRow` does. The issue and the artifact
 * wear their tool's logo: the issue's tracker as the desktop names it, the
 * artifact's worked out from the link as the desktop does
 * (`artifactPlatforms.ts`), or the plain link icon for any other.
 *
 * One departure, forced: the state word cuts short where the desktop measures
 * its pill and drops the word.
 */
export function CardLinkRow({
  task,
  links,
  onLongPress,
  testID,
}: {
  task: BoardTaskWire;
  links: CardLinks;
  onLongPress: (() => void) | undefined;
  /** The card's own testID; the pills are `<testID>-issues`, `<testID>-artifacts` and `<testID>-pr`. */
  testID: string;
}): React.JSX.Element | null {
  const theme = useTheme();
  const { issues, pullRequest, artifacts } = links;
  if (issues === null && pullRequest === null && artifacts === null) return null;

  const presentation = prCardPresentation(task.pr_state, task.pr_merge_readiness);
  const prColor = toneColor(presentation.tone, theme.colors);
  const linkColor = theme.colors.textSecondary;
  // Two pills to a row, as on the desktop board card: with all three, the pull
  // request goes under the other two.
  const prOnOwnRow = issues !== null && artifacts !== null && pullRequest !== null;

  const prPill =
    pullRequest !== null ? (
      <LinkPill
        testID={`${testID}-pr`}
        color={prColor}
        tinted={presentation.tone !== 'neutral'}
        accessibilityLabel={prCardAccessibilityLabel(task.pr_number, task.pr_state, task.pr_merge_readiness)}
        onPress={pullRequest.onOpen}
        onLongPress={onLongPress}
      >
        {prGlyph(presentation.glyph, prColor, LEAD_GLYPH_SIZE)}
        <Text variant="caption" style={{ color: prColor }}>
          {task.pr_number === null ? 'PR' : `#${task.pr_number}`}
        </Text>
        {presentation.word !== '' ? <View style={[styles.divider, { backgroundColor: prColor }]} /> : null}
        {presentation.stateIcon !== null ? <StateIcon icon={presentation.stateIcon} color={prColor} /> : null}
        {presentation.word !== '' ? (
          <Text variant="caption" numberOfLines={1} style={[styles.shrinks, styles.stateWord, { color: prColor }]}>
            {presentation.word}
          </Text>
        ) : null}
      </LinkPill>
    ) : null;

  return (
    <View style={styles.rows} testID={`${testID}-links`}>
      <View style={styles.row}>
        {issues !== null ? (
          <LinkPill
            testID={`${testID}-issues`}
            color={linkColor}
            tinted={false}
            accessibilityLabel={issuesAccessibilityLabel(issues)}
            onPress={issues.onOpen}
            onLongPress={onLongPress}
          >
            <ArtifactPlatformLogo platformId={issues.firstPlatformId} size={LEAD_GLYPH_SIZE} color={linkColor} testID={`${testID}-issues-logo`} />
            <Text variant="caption" color="secondary" numberOfLines={1} style={styles.shrinks}>
              {issues.firstLabel}
            </Text>
            {issues.count > 1 ? <ChevronDown size={STATE_ICON_SIZE} color={linkColor} /> : null}
          </LinkPill>
        ) : null}
        {artifacts !== null ? (
          <LinkPill
            testID={`${testID}-artifacts`}
            color={linkColor}
            tinted={false}
            accessibilityLabel={artifacts.count === 1 ? `Open artifact: ${artifacts.firstName}` : `${artifacts.count} artifacts`}
            onPress={artifacts.onOpen}
            onLongPress={onLongPress}
          >
            <ArtifactPlatformLogo platformId={artifacts.firstPlatformId} size={LEAD_GLYPH_SIZE} color={linkColor} testID={`${testID}-artifacts-logo`} />
            <Text variant="caption" color="secondary" numberOfLines={1} style={styles.shrinks}>
              {artifacts.firstName}
            </Text>
            {artifacts.count > 1 ? <ChevronDown size={STATE_ICON_SIZE} color={linkColor} /> : null}
          </LinkPill>
        ) : null}
        {prOnOwnRow ? null : prPill}
      </View>
      {prOnOwnRow ? (
        <View style={styles.row} testID={`${testID}-links-pr-row`}>
          {prPill}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  rows: {
    gap: PILL_GAP,
    marginVertical: ROW_MARGIN,
  },
  row: {
    flexDirection: 'row',
    gap: PILL_GAP,
  },
  pill: {
    alignItems: 'center',
    borderWidth: 1,
    flexBasis: 0,
    flexDirection: 'row',
    flexGrow: 1,
    flexShrink: 1,
    justifyContent: 'center',
    minHeight: PILL_MIN_HEIGHT,
    minWidth: 0,
  },
  divider: {
    height: DIVIDER_HEIGHT,
    opacity: 0.35,
    width: 1,
  },
  shrinks: {
    flexShrink: 1,
  },
  stateWord: {
    opacity: 0.75,
  },
});
