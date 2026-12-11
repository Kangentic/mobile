import React from 'react';
import { StyleSheet, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from './theme/ThemeProvider';
import { Row } from './Row';
import { Text } from './Text';
import { PressScale } from './motion/PressScale';

/**
 * `tinted` is the desktop's in-place action button (the task view's Resume
 * session): an accent wash with an accent outline and accent ink, for an
 * action that belongs in the content area rather than a primary call to action.
 * `ghost` is the secondary choice beside a primary (Deny, Cancel): a raised
 * fill with a hairline outline, so it reads as a button.
 */
export type ButtonVariant = 'primary' | 'ghost' | 'danger' | 'tinted';

export interface ButtonProps {
  label: string;
  onPress: (event: GestureResponderEvent) => void;
  testID: string;
  variant?: ButtonVariant;
  disabled?: boolean;
  /**
   * There but not usable, for a reason the person cannot fix from here (an
   * action this phone was not granted, protocol 0.33.0): inert like
   * `disabled`, at `theme.dimmedOpacity`. Nothing says why.
   */
  dimmed?: boolean;
  /** A glyph drawn before the label (e.g. a play icon or a spinner), in the label's colour by the caller's choice. */
  leading?: React.ReactNode;
  /** The label's weight: `body` for an action that closes a list of rows and should read no louder than they do. */
  labelVariant?: 'bodyStrong' | 'body';
  /** Caller layout overrides (width, extra padding, alignSelf), merged last over the base style. */
  style?: StyleProp<ViewStyle>;
}

export function Button({
  label,
  onPress,
  testID,
  variant = 'primary',
  disabled = false,
  dimmed = false,
  leading,
  labelVariant = 'bodyStrong',
  style,
}: ButtonProps): React.JSX.Element {
  const theme = useTheme();
  const backgroundColor = backgroundForVariant(variant, theme.colors);
  const textColor = textColorForVariant(variant, theme.colors);
  const inert = disabled || dimmed;

  // Pressed depth comes from PressScale's scale transform; opacity only
  // signals the disabled and dimmed states.
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityState={{ disabled: inert }}
      testID={testID}
      onPress={onPress}
      disabled={inert}
      style={[
        styles.base,
        {
          minHeight: theme.minTouchSize,
          minWidth: theme.minTouchSize,
          paddingHorizontal: theme.spacing.lg,
          borderRadius: theme.radii.md,
          backgroundColor,
          opacity: dimmed ? theme.dimmedOpacity : disabled ? 0.5 : 1,
        },
        variant === 'tinted' ? { borderWidth: 1, borderColor: theme.colors.accentMuted } : null,
        variant === 'ghost' ? { borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border } : null,
        style,
      ]}
    >
      {leading !== undefined ? (
        <Row gap="sm" style={styles.content}>
          {leading}
          <Text variant={labelVariant} style={{ color: textColor }}>
            {label}
          </Text>
        </Row>
      ) : (
        <Text variant={labelVariant} style={{ color: textColor }}>
          {label}
        </Text>
      )}
    </PressScale>
  );
}

function backgroundForVariant(variant: ButtonVariant, colors: ReturnType<typeof useTheme>['colors']): string {
  switch (variant) {
    case 'primary':
      return colors.accent;
    // Not transparent: a bare label is a naked tap target (ui-conventions.md),
    // and beside a filled primary it read as text rather than a choice.
    case 'ghost':
      return colors.surfaceRaised;
    case 'danger':
      return colors.danger;
    case 'tinted':
      return colors.accentSubtle;
  }
}

/**
 * Solid fills (primary/danger) carry onAccent ink, guaranteed readable on
 * accent and semantic fills; the raised ghost uses textPrimary, and the
 * tinted wash takes the accent itself, as the desktop's accent-fg does.
 */
function textColorForVariant(variant: ButtonVariant, colors: ReturnType<typeof useTheme>['colors']): string {
  switch (variant) {
    case 'primary':
    case 'danger':
      return colors.onAccent;
    case 'ghost':
      return colors.textPrimary;
    case 'tinted':
      return colors.accent;
  }
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    alignItems: 'center',
  },
});
