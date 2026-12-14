import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Text, contextUsageColor, contextWindowDisplayPercent, isContextWindowKnown, useTheme, type TextProps } from '@/components';
import { TRACK_MIN_WIDTH, resolveUsageStripFold } from '@/lib/usageStripFold';
import { useActivityStore } from '@/state/activityStore';
import { formatTokenCount } from '@/taskReport/format';

/**
 * The strip's height, held from the screen's first frame. The terminal's cell
 * is fitted to the room under the header, so a strip that arrived with the
 * first usage report would refit it under the reader.
 */
export const SESSION_USAGE_STRIP_HEIGHT = 32;

/** The largest text the fixed height holds, with a pill's padding around it. */
const MAX_FONT_SCALE = 1.3;
const TRACK_HEIGHT = 6;
/**
 * A pill's text inset: the desktop's `px-2 py-0.5` (8 and 2) inside its 1 px
 * transparent border (`context-bar-pill.ts`). A caption pill is 22 tall, 27 at
 * the 1.3 cap, inside the 32 row.
 */
const PILL_PADDING_HORIZONTAL = 9;
const PILL_PADDING_VERTICAL = 3;

/** The widths the fold decides from: none of them changes with what folds. */
interface MeasuredWidths {
  strip: number;
  model: number;
  effort: number;
  fraction: number;
  percent: number;
}

const UNMEASURED: MeasuredWidths = { strip: 0, model: 0, effort: 0, fraction: 0, percent: 0 };

export interface SessionUsageStripProps {
  sessionId: string | null;
  /** Opens the task's details. Null leaves the strip inert, while no board holds the task. */
  onPress: (() => void) | null;
}

/**
 * What the session runs on, under the task's title (task #180 item 18, the
 * desktop's `ContextBar`, rebalanced in task #189): a model pill, an effort
 * pill, and one context pill holding the tokens in its context window, the bar
 * and the percent. Blank until the agent reports usage, and as the desktop's,
 * without the context pill while the window's size is unknown.
 *
 * The model and effort always show whole. Short of room, whole pieces fold in
 * the desktop's order (`src/lib/usageStripFold.ts`): the token fraction first,
 * once it would squeeze the bar under 80, then the whole context pill below the
 * bar's 40 floor. The fold decides from widths it cannot change, so the visible
 * bar's width is never read: the strip, the two pills, and an unseen copy of
 * the fraction and the percent that is always laid out.
 *
 * Through a session swap it keeps the last figures it had, so a move does not
 * blink it: the successor reports its own in a few seconds.
 */
export function SessionUsageStrip({ sessionId, onPress }: SessionUsageStripProps): React.JSX.Element {
  const theme = useTheme();
  const liveUsage = useActivityStore((state) => (sessionId === null ? null : (state.bySessionId[sessionId]?.usage ?? null)));
  const [heldUsage, setHeldUsage] = useState(liveUsage);
  if (liveUsage !== null && liveUsage !== heldUsage) setHeldUsage(liveUsage);
  const usage = liveUsage ?? heldUsage;

  const [widths, setWidths] = useState<MeasuredWidths>(UNMEASURED);
  const measureHandlers = useMemo(() => {
    const handlerFor = (key: keyof MeasuredWidths) => (event: LayoutChangeEvent) => {
      const { width } = event.nativeEvent.layout;
      setWidths((previous) => (previous[key] === width ? previous : { ...previous, [key]: width }));
    };
    return {
      strip: handlerFor('strip'),
      model: handlerFor('model'),
      effort: handlerFor('effort'),
      fraction: handlerFor('fraction'),
      percent: handlerFor('percent'),
    };
  }, []);

  const modelName = usage?.model.displayName ?? '';
  const effort = usage?.model.effort ?? '';
  const windowShown = usage !== null && isContextWindowKnown(usage);
  const usedPercentage = usage === null ? 0 : contextWindowDisplayPercent(usage);
  const usedTokens = windowShown ? formatTokenCount(usage.contextWindow.usedTokens) : '';
  const windowSize = windowShown ? formatTokenCount(usage.contextWindow.contextWindowSize) : '';
  const fractionLabel = `${usedTokens} / ${windowSize}`;
  const percentLabel = `${usedPercentage}%`;
  const spokenParts = [
    modelName,
    effort === '' ? '' : `${effort} effort`,
    windowShown ? `context window ${usedPercentage}% used, ${usedTokens} of ${windowSize} tokens` : '',
  ].filter((part) => part !== '');

  // The fold subtracts the strip's own padding, so the style below reads the same two values.
  const stripPaddingLeft = theme.spacing.xs;
  const stripPaddingRight = theme.spacing.md;
  const gap = theme.spacing.sm;
  const hasModel = modelName !== '';
  const hasEffort = effort !== '';
  const measured =
    widths.strip > 0 &&
    (!hasModel || widths.model > 0) &&
    (!hasEffort || widths.effort > 0) &&
    (!windowShown || (widths.fraction > 0 && widths.percent > 0));
  const foldedPieces = resolveUsageStripFold({
    available: measured ? widths.strip - stripPaddingLeft - stripPaddingRight : 0,
    fixedWidth: (hasModel ? widths.model : 0) + (hasEffort ? (hasModel ? gap : 0) + widths.effort : 0),
    contextWidth: windowShown
      ? (hasModel || hasEffort ? gap : 0) + PILL_PADDING_HORIZONTAL * 2 + TRACK_MIN_WIDTH + gap + widths.percent
      : 0,
    fractionWidth: windowShown ? widths.fraction + gap : 0,
  });
  const contextShown = windowShown && !foldedPieces.has('context');
  const fractionShown = contextShown && !foldedPieces.has('context-fraction');

  const pillStyle = {
    backgroundColor: theme.colors.surfaceRaised,
    borderRadius: theme.radii.sm,
    paddingHorizontal: PILL_PADDING_HORIZONTAL,
    paddingVertical: PILL_PADDING_VERTICAL,
  };

  return (
    <Pressable
      testID="session-usage-strip"
      accessibilityRole="button"
      accessibilityLabel={spokenParts.length === 0 ? 'Task details' : spokenParts.join(', ')}
      accessibilityHint="Shows the task's details"
      accessibilityState={{ disabled: onPress === null }}
      disabled={onPress === null}
      onPress={onPress ?? undefined}
      onLayout={measureHandlers.strip}
      style={({ pressed }) => [
        styles.strip,
        {
          gap,
          paddingLeft: stripPaddingLeft,
          paddingRight: stripPaddingRight,
          backgroundColor: theme.colors.surface,
          borderBottomColor: theme.colors.border,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      {windowShown ? (
        // Laid out on every report, folded or not, and never seen: the fold's
        // widths for the two figures, as the desktop keeps a folded pill mounted.
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.measure}
        >
          <Text {...FIGURE_TEXT_PROPS} onLayout={measureHandlers.fraction} testID="session-usage-tokens-measure">
            {fractionLabel}
          </Text>
          <Text {...FIGURE_TEXT_PROPS} onLayout={measureHandlers.percent} testID="session-usage-percent-measure">
            {percentLabel}
          </Text>
        </View>
      ) : null}
      {hasModel ? (
        <View testID="session-usage-model-pill" style={[styles.pill, pillStyle]} onLayout={measureHandlers.model}>
          <Text
            variant="caption"
            color="secondary"
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_SCALE}
            testID="session-usage-model"
          >
            {modelName}
          </Text>
        </View>
      ) : null}
      {hasEffort ? (
        <View testID="session-usage-effort-pill" style={[styles.pill, pillStyle]} onLayout={measureHandlers.effort}>
          <Text
            variant="caption"
            color="muted"
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_SCALE}
            testID="session-usage-effort"
          >
            {effort}
          </Text>
        </View>
      ) : null}
      {contextShown ? (
        <View testID="session-usage-context" style={[styles.pill, styles.contextPill, pillStyle, { gap }]}>
          {fractionShown ? (
            <Text {...FIGURE_TEXT_PROPS} color="muted" testID="session-usage-tokens">
              {fractionLabel}
            </Text>
          ) : null}
          <View testID="session-usage-track" style={[styles.track, { backgroundColor: theme.colors.border }]}>
            <View
              testID="session-usage-fill"
              style={[styles.fill, { backgroundColor: contextUsageColor(theme, usedPercentage), width: `${usedPercentage}%` }]}
            />
          </View>
          <Text {...FIGURE_TEXT_PROPS} color="muted" testID="session-usage-percent">
            {percentLabel}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  strip: {
    height: SESSION_USAGE_STRIP_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    // Model and effort never shrink: a name too long for the row (no real one
    // is) is clipped at the edge rather than drawn past it.
    overflow: 'hidden',
  },
  pill: {
    flexShrink: 0,
  },
  /**
   * Takes the room the model and effort leave (the desktop's `flex-1 basis-0`).
   * Basis 0, not auto: measured at auto width, Yoga grows the track inside to
   * the whole row, and the pill ran past the screen's edge with its percent
   * cut off (seen on a release build). The fold keeps its content inside that
   * room, so basis 0 never squeezes a figure.
   */
  contextPill: {
    flexGrow: 1,
    flexBasis: 0,
    flexDirection: 'row',
    alignItems: 'center',
  },
  measure: {
    position: 'absolute',
    top: 0,
    left: 0,
    opacity: 0,
    alignItems: 'flex-start',
  },
  figure: {
    flexShrink: 0,
    fontVariant: ['tabular-nums'],
  },
  track: {
    flexGrow: 1,
    flexBasis: 0,
    flexShrink: 0,
    minWidth: TRACK_MIN_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: TRACK_HEIGHT / 2,
  },
});

/**
 * Every prop that sets a figure's width. The visible figures and the fold's
 * unseen copy both spread it, so the copy always measures what is drawn.
 */
const FIGURE_TEXT_PROPS = {
  variant: 'caption',
  numberOfLines: 1,
  maxFontSizeMultiplier: MAX_FONT_SCALE,
  style: styles.figure,
} as const satisfies Partial<TextProps>;
