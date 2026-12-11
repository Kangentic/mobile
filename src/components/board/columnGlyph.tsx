import React from 'react';
import { View } from 'react-native';
import type { BoardColumnWire } from '@kangentic/protocol';
import { getColumnIcon } from './columnIcons';

const COLOR_DOT_SIZE = 8;

/**
 * The desktop's column icon (its own icon picker, tinted with the column's
 * color), falling back to a plain color dot for a column with neither a custom
 * icon nor a matching role default - never a fill, always a small tinted glyph.
 *
 * A plain function, not a component, for the reason ColumnStrip's
 * `columnMarker` gives: the glyph is a stable registry entry, but the React
 * Compiler's static-components rule cannot see that through a function call.
 */
export function columnGlyph(column: BoardColumnWire, size: number): React.JSX.Element | null {
  const ColumnIcon = getColumnIcon(column);
  if (ColumnIcon !== null) return <ColumnIcon size={size} color={column.color} strokeWidth={2} />;
  if (!column.color) return null;
  return (
    <View
      style={{ width: COLOR_DOT_SIZE, height: COLOR_DOT_SIZE, borderRadius: COLOR_DOT_SIZE / 2, backgroundColor: column.color }}
    />
  );
}
