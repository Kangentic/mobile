import React from 'react';
import { Pressable, StyleSheet, type LayoutChangeEvent } from 'react-native';
import type { BoardColumnWire } from '@kangentic/protocol';
import { Badge, Row, Text, useTheme } from '@/components';
import { columnGlyph } from './columnGlyph';

export interface ColumnChipProps {
  label: string;
  /** The board column the chip stands for, which supplies its icon and colour. */
  column: BoardColumnWire;
  active: boolean;
  onPress: () => void;
  testID: string;
  accessibilityLabel?: string;
  /** A trailing task count; no badge when omitted or zero. */
  count?: number;
  onLayout?: (event: LayoutChangeEvent) => void;
}

const CHIP_ICON_SIZE = 14;

/**
 * One column chip, as the Board's column navigator draws it: the desktop's
 * column icon in the column's colour, the name, and an optional count. The
 * active chip takes the raised fill, the muted accent outline and accent ink.
 */
export function ColumnChip({
  label,
  column,
  active,
  onPress,
  testID,
  accessibilityLabel,
  count,
  onLayout,
}: ColumnChipProps): React.JSX.Element {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      onLayout={onLayout}
      style={[
        styles.chip,
        {
          minHeight: theme.minTouchSize,
          borderRadius: theme.radii.md,
          paddingHorizontal: theme.spacing.md,
          backgroundColor: active ? theme.colors.surfaceRaised : 'transparent',
          borderColor: active ? theme.colors.accentMuted : theme.colors.border,
        },
      ]}
    >
      <Row gap="sm" style={styles.chipContent}>
        <Row gap="xs" style={styles.chipIdentity}>
          {columnGlyph(column, CHIP_ICON_SIZE)}
          <Text variant="caption" color={active ? 'accent' : 'secondary'}>
            {label}
          </Text>
        </Row>
        {/* The count reads as a neutral tally, not a second accented element -
            active state is already carried by the chip's border and the name's
            color, so the pill stays flat and unbordered (no double hairline
            against the chip's own). An empty column shows no pill at all: a
            row of "0"s on a fresh board is noise, and the bare chip already
            reads as empty. */}
        {count !== undefined && count > 0 ? <Badge label={String(count)} color="muted" shape="pill" outlined={false} /> : null}
      </Row>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipContent: {
    alignItems: 'center',
  },
  chipIdentity: {
    alignItems: 'center',
  },
});
