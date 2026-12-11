import React from 'react';
import { StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { useTheme } from './theme/ThemeProvider';
import type { Theme } from './theme/tokens';
import { Icon, type IconProps } from './Icon';
import { PressScale } from './motion/PressScale';

export type IconButtonVariant = 'plain' | 'raised' | 'fab' | 'accent';

export interface IconButtonProps {
  iconName: IconProps['name'];
  onPress: (event: GestureResponderEvent) => void;
  testID: string;
  accessibilityLabel: string;
  variant?: IconButtonVariant;
  disabled?: boolean;
  /**
   * Shown but unavailable for a reason the person cannot fix from here (the
   * paperclip on a desktop that takes no files, task #172; a control this
   * phone was not granted, #177): inert like `disabled`, at
   * `theme.dimmedOpacity` rather than a disabled button's 0.5, so it reads
   * apart from one waiting on input.
   */
  dimmed?: boolean;
  /** The glyph's colour role on a plain or raised button (one on the accent fill always uses onAccent). */
  iconColor?: IconProps['color'];
  /**
   * A small status mark drawn over the button's top-right edge (the section
   * filter's "sections hidden" dot). The caller owns its look and testID; the
   * button only positions it.
   */
  badge?: React.ReactNode;
}

const FAB_ICON_SIZE = 24;
/** A control waiting on input (`disabled`). A `dimmed` one takes `theme.dimmedOpacity`. */
const DISABLED_OPACITY = 0.5;
const BADGE_INSET = 4;

/** The `fab` variant's diameter, for screens that must keep content clear of it. */
export function fabDiameter(theme: Theme): number {
  return theme.minTouchSize + theme.spacing.md;
}

/**
 * A 44pt-minimum icon-only button. `raised` is the default, per
 * ui-conventions.md (visible tap targets): a circular raised surface with a
 * hairline outline. `plain` is a transparent target for dense toolbars where
 * the container already frames the control; `fab` is the accent circular
 * action button meant to be absolutely positioned; `accent` is that fill at
 * the raised button's size, for the one action in a row that sends.
 */
export function IconButton({
  iconName,
  onPress,
  testID,
  accessibilityLabel,
  variant = 'raised',
  disabled = false,
  dimmed = false,
  iconColor = 'primary',
  badge,
}: IconButtonProps): React.JSX.Element {
  const theme = useTheme();
  const isFab = variant === 'fab';
  const isRaised = variant === 'raised';
  const isAccent = variant === 'accent';
  const diameter = fabDiameter(theme);
  const inert = disabled || dimmed;

  // Pressed depth comes from PressScale's scale transform; opacity only
  // signals the disabled and dimmed states.
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: inert }}
      testID={testID}
      onPress={onPress}
      disabled={inert}
      style={[
        styles.base,
        {
          minHeight: theme.minTouchSize,
          minWidth: theme.minTouchSize,
          opacity: dimmed ? theme.dimmedOpacity : disabled ? DISABLED_OPACITY : 1,
        },
        isRaised && {
          backgroundColor: theme.colors.surfaceRaised,
          borderColor: theme.colors.border,
          borderRadius: theme.minTouchSize / 2,
          borderWidth: StyleSheet.hairlineWidth,
        },
        isAccent && { backgroundColor: theme.colors.accent, borderRadius: theme.minTouchSize / 2 },
        isFab && [
          styles.fabShadow,
          {
            width: diameter,
            height: diameter,
            borderRadius: diameter / 2,
            backgroundColor: theme.colors.accent,
          },
        ],
      ]}
    >
      {isFab ? (
        // The fab glyph sits on the accent fill, so it uses onAccent (same
        // pattern as Button's primary label).
        <Icon name={iconName} size={FAB_ICON_SIZE} colorOverride={theme.colors.onAccent} />
      ) : isAccent ? (
        <Icon name={iconName} colorOverride={theme.colors.onAccent} />
      ) : (
        <Icon name={iconName} color={iconColor} />
      )}
      {badge !== undefined ? <View pointerEvents="none" style={styles.badge}>{badge}</View> : null}
    </PressScale>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: BADGE_INSET,
    right: BADGE_INSET,
  },
  fabShadow: {
    elevation: 6,
    shadowOpacity: 0.3,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
});
