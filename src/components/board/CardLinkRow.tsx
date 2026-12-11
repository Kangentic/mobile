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
 * A card's links, as the card draws and opens them. Built by `useCardLinks`,
 * which knows the desktop's switches and where each link goes, so the card
 * itself stays free of the router and the OS opener.
 */
export interface CardLinks {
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

/**
 * A card's links under its title, the desktop board card's link row (kangentic
 * #1317, #1342), on the Board and the Agents feed alike (task #184): the
 * artifacts and then the pull request, each an equal share of the row, and one
 * alone the whole of it. The artifact wears its tool's logo, which the phone
 * works out from the link as the desktop does (`artifactPlatforms.ts`), or the
 * plain link icon for any other site. The desktop's third pill, a task's linked
 * issue, is not on the wire yet.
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
  /** The card's own testID; the pills are `<testID>-pr` and `<testID>-artifacts`. */
  testID: string;
}): React.JSX.Element | null {
  const theme = useTheme();
  const { pullRequest, artifacts } = links;
  if (pullRequest === null && artifacts === null) return null;

  const presentation = prCardPresentation(task.pr_state, task.pr_merge_readiness);
  const prColor = toneColor(presentation.tone, theme.colors);
  const artifactColor = theme.colors.textSecondary;

  return (
    <View style={styles.row} testID={`${testID}-links`}>
      {artifacts !== null ? (
        <LinkPill
          testID={`${testID}-artifacts`}
          color={artifactColor}
          tinted={false}
          accessibilityLabel={artifacts.count === 1 ? `Open artifact: ${artifacts.firstName}` : `${artifacts.count} artifacts`}
          onPress={artifacts.onOpen}
          onLongPress={onLongPress}
        >
          <ArtifactPlatformLogo
            platformId={artifacts.firstPlatformId}
            size={LEAD_GLYPH_SIZE}
            color={artifactColor}
            testID={`${testID}-artifacts-logo`}
          />
          <Text variant="caption" color="secondary" numberOfLines={1} style={styles.shrinks}>
            {artifacts.firstName}
          </Text>
          {artifacts.count > 1 ? <ChevronDown size={STATE_ICON_SIZE} color={artifactColor} /> : null}
        </LinkPill>
      ) : null}
      {pullRequest !== null ? (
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
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: PILL_GAP,
    marginVertical: ROW_MARGIN,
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
