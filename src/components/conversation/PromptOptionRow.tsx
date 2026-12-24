import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { CHECKBOX_SIZE, Checkbox, Icon, Text, useTheme } from '@/components';

export interface PromptOptionRowProps {
  label: string;
  description?: string;
  disabled: boolean;
  /**
   * There but not usable: this phone may not answer prompts (protocol
   * 0.33.0). Inert like `disabled`, at `theme.dimmedOpacity`. Nothing says why.
   */
  dimmed?: boolean;
  onPress: () => void;
  /** Muted treatment for escape hatches that are not one of the dialog's own options. */
  muted?: boolean;
  /** A leading mark for an option that is picked and then sent: a circle where one may be picked, a square where several may. */
  mark?: 'circle' | 'square';
  /** Picked: the accent wash and outline, and the mark filled in. */
  picked?: boolean;
  /** Draws a `disabled` row at full strength: the pick that is being sent stays lit while the rest fade. */
  keepLit?: boolean;
  testID: string;
}

const CIRCLE_SIZE = 20;

/**
 * One selectable prompt option: an outlined row, identical for every
 * option. Deliberately NO primary emphasis - the agent's dialog options
 * are the user's decision, so none of them gets visually blessed as the
 * default. Shared by the permission and AskUserQuestion cards so the two
 * prompt kinds read the same.
 */
export function PromptOptionRow({
  label,
  description,
  disabled,
  dimmed = false,
  onPress,
  muted = false,
  mark,
  picked = false,
  keepLit = false,
  testID,
}: PromptOptionRowProps): React.JSX.Element {
  const theme = useTheme();
  const inert = disabled || dimmed;
  const words = (
    <>
      <Text variant={muted ? 'body' : 'bodyStrong'} color={muted ? 'secondary' : 'primary'}>
        {label}
      </Text>
      {description !== undefined ? (
        <Text variant="caption" color={muted ? 'muted' : 'secondary'}>
          {description}
        </Text>
      ) : null}
    </>
  );
  return (
    <Pressable
      accessibilityRole={mark === undefined ? 'button' : mark === 'circle' ? 'radio' : 'checkbox'}
      accessibilityState={mark === undefined ? { disabled: inert } : { disabled: inert, checked: picked }}
      testID={testID}
      disabled={inert}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          minHeight: theme.minTouchSize,
          backgroundColor: picked ? theme.colors.accentSubtle : theme.colors.surfaceRaised,
          borderColor: picked ? theme.colors.accentMuted : theme.colors.border,
          borderRadius: theme.radii.sm,
          padding: theme.spacing.sm,
          opacity: dimmed ? theme.dimmedOpacity : disabled && !keepLit ? 0.5 : pressed ? 0.7 : 1,
        },
        mark !== undefined ? [styles.markedRow, { gap: theme.spacing.md }] : null,
      ]}
    >
      {mark !== undefined ? (
        <>
          {mark === 'circle' ? (
            <View style={styles.circle}>
              <Icon name={picked ? 'radio-button-on' : 'radio-button-off'} size={CIRCLE_SIZE} color={picked ? 'accent' : 'secondary'} />
            </View>
          ) : (
            <Checkbox checked={picked} />
          )}
          <View style={styles.words}>{words}</View>
        </>
      ) : (
        words
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
  },
  markedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  /** The checkbox's own box, so the words start at the same place under either mark. */
  circle: {
    width: CHECKBOX_SIZE,
    height: CHECKBOX_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  words: {
    flex: 1,
  },
});
