import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { Row } from './Row';
import { Stack } from './Stack';
import { Text, type TextColorRole } from './Text';
import { sheetRowSurface } from './sheetRowSurface';
import { useTheme } from './theme/ThemeProvider';

export interface SheetActionRowProps {
  label: string;
  /** The row's leading glyph: an `Icon`, or a brand mark (the stop control on a terminal's Stop). */
  glyph: React.ReactNode;
  onPress: () => void;
  disabled: boolean;
  testID: string;
  /** `danger` for a destructive action (Delete, Stop terminal). */
  color?: TextColorRole;
  caption?: string | null;
  /** A glyph at the row's end, for a row that leaves the app (a link's open-in-browser mark). */
  trailing?: React.ReactNode;
  /** One line for the label, truncating: peer-supplied names (a link's) can run long. */
  singleLineLabel?: boolean;
  /**
   * Muted text ahead of the label on its line: an issue's tracker id before its
   * title, as the desktop's issue row draws it. A span inside the label's one
   * `Text`, never a sibling, because a second `Text` in a flex row measures
   * narrow on Android and cuts the first.
   */
  labelLead?: string | null;
  /**
   * The role a screen reader announces: `link` for a row that opens a web page
   * rather than acting on the task, `radio` or `checkbox` for a row that is picked.
   */
  accessibilityRole?: 'button' | 'link' | 'radio' | 'checkbox';
  /** Picked, on a row that can be: the sheets' selected surface. */
  selected?: boolean;
}

/**
 * One action in a long-press sheet: a raised row (sheetRowSurface) with a
 * leading glyph, the action's label and an optional one-line caption under it.
 * Shared by the task actions hub and a Command Terminal's long-press sheet
 * (design change 19), so the two read as one family.
 */
export function SheetActionRow({
  label,
  glyph,
  onPress,
  disabled,
  testID,
  color = 'primary',
  caption = null,
  trailing = null,
  singleLineLabel = false,
  labelLead = null,
  accessibilityRole = 'button',
  selected = false,
}: SheetActionRowProps): React.JSX.Element {
  const theme = useTheme();
  const pickedState =
    accessibilityRole === 'radio' ? { selected } : accessibilityRole === 'checkbox' ? { checked: selected } : {};
  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      accessibilityState={{ disabled, ...pickedState }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[
        styles.actionRow,
        sheetRowSurface(theme, selected),
        {
          minHeight: theme.minTouchSize,
          paddingHorizontal: theme.spacing.md,
          // One weight for a row that cannot be used, whether it waits on
          // something or this phone was not granted it (protocol 0.33.0).
          opacity: disabled ? theme.dimmedOpacity : 1,
        },
      ]}
    >
      <Row gap="sm" style={styles.actionRowContent}>
        {glyph}
        <Stack gap="xs" style={styles.flex}>
          <Text variant="body" color={color} numberOfLines={singleLineLabel ? 1 : undefined}>
            {labelLead ? (
              <>
                <Text variant="body" color="muted">
                  {labelLead}
                </Text>{' '}
              </>
            ) : null}
            {label}
          </Text>
          {caption ? (
            <Text variant="caption" color="muted" numberOfLines={singleLineLabel ? 1 : undefined}>
              {caption}
            </Text>
          ) : null}
        </Stack>
        {trailing}
      </Row>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  actionRow: {
    justifyContent: 'center',
    paddingVertical: 8,
  },
  actionRowContent: {
    alignItems: 'center',
  },
  flex: {
    flex: 1,
  },
});
