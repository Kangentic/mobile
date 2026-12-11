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
export function columnGlyph(
  column: BoardColumnWire,
  size: number,
  { strokeWidth = 2, dotSize = COLOR_DOT_SIZE }: { strokeWidth?: number; dotSize?: number } = {},
): React.JSX.Element | null {
  const ColumnIcon = getColumnIcon(column);
  if (ColumnIcon !== null) return <ColumnIcon size={size} color={column.color} strokeWidth={strokeWidth} />;
  if (!column.color) return null;
  return <View style={{ width: dotSize, height: dotSize, borderRadius: dotSize / 2, backgroundColor: column.color }} />;
}
