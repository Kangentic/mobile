import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text, contextUsageColor, contextWindowDisplayPercent, isContextWindowKnown, useTheme } from '@/components';
import { useActivityStore } from '@/state/activityStore';
import { formatTokenCount } from '@/taskReport/format';

/**
 * The strip's height, held from the screen's first frame. The terminal's cell
 * is fitted to the room under the header, so a strip that arrived with the
 * first usage report would refit it under the reader.
 */
export const SESSION_USAGE_STRIP_HEIGHT = 32;

/** The room for a pill's caption line, its padding and border, inside the fixed height. */
const MAX_FONT_SCALE = 1.3;
const TRACK_HEIGHT = 6;
/** The least bar that still reads as one, once the model's name has given way. */
const TRACK_MIN_WIDTH = 32;

export interface SessionUsageStripProps {
  sessionId: string | null;
  /** Opens the task's details. Null leaves the strip inert, while no board holds the task. */
  onPress: (() => void) | null;
}

/**
 * What the session runs on, under the task's title (task #180 item 18, the
 * desktop's `ContextBar`): the model, its effort, the tokens in its context
 * window, the bar and the percent. Short of room, the model's name gives way
 * first. Blank until the agent reports usage, and as the desktop's, without
 * the window's half while its size is unknown.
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

  const modelName = usage?.model.displayName ?? '';
  const effort = usage?.model.effort ?? '';
  const windowShown = usage !== null && isContextWindowKnown(usage);
  const usedPercentage = usage === null ? 0 : contextWindowDisplayPercent(usage);
  const usedTokens = windowShown ? formatTokenCount(usage.contextWindow.usedTokens) : '';
  const windowSize = windowShown ? formatTokenCount(usage.contextWindow.contextWindowSize) : '';
  const spokenParts = [
    modelName,
    effort === '' ? '' : `${effort} effort`,
    windowShown ? `context window ${usedPercentage}% used, ${usedTokens} of ${windowSize} tokens` : '',
  ].filter((part) => part !== '');
  const pillStyle = {
    backgroundColor: theme.colors.surfaceRaised,
    borderColor: theme.colors.border,
    borderRadius: theme.radii.sm,
    paddingHorizontal: theme.spacing.xs,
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
      style={({ pressed }) => [
        styles.strip,
        {
          gap: theme.spacing.sm,
          paddingHorizontal: theme.spacing.md,
          backgroundColor: theme.colors.surface,
          borderBottomColor: theme.colors.border,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      {modelName !== '' ? (
        <View style={[styles.pill, styles.modelPill, pillStyle]}>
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
      {effort !== '' ? (
        <View style={[styles.pill, pillStyle]}>
          <Text
            variant="caption"
            color="secondary"
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_SCALE}
            testID="session-usage-effort"
          >
            {effort}
          </Text>
        </View>
      ) : null}
      {windowShown ? (
        <>
          <Text
            variant="caption"
            color="secondary"
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={styles.figure}
            testID="session-usage-tokens"
          >
            {`${usedTokens} / ${windowSize}`}
          </Text>
          <View style={[styles.track, { backgroundColor: theme.colors.border }]}>
            <View
              testID="session-usage-fill"
              style={[styles.fill, { backgroundColor: contextUsageColor(theme, usedPercentage), width: `${usedPercentage}%` }]}
            />
          </View>
          <Text
            variant="caption"
            color="secondary"
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={styles.figure}
            testID="session-usage-percent"
          >
            {`${usedPercentage}%`}
          </Text>
        </>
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
  },
  pill: {
    flexShrink: 0,
    borderWidth: StyleSheet.hairlineWidth,
  },
  modelPill: {
    flexShrink: 1,
    minWidth: 0,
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
