import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { MonoText, useTheme } from '@/components';
import type { DiffLine } from '@/diff/diffLines';

export interface DiffLineCellProps {
  line: DiffLine;
  /** Picked for a comment to the agent (task #180 item 20). */
  picked?: boolean;
  /** Picks the line. Omitted, the line is only read: a hunk header, or a diff no agent can be told about. */
  onPress?: () => void;
  testID?: string;
}

const LINE_NUMBER_COLUMN_WIDTH_PX = 34;
const PICKED_BAR_WIDTH_PX = 3;

/** What the row says to a screen reader, which cannot see the gutter's columns or the fill. */
function spokenLine(line: DiffLine): string {
  if (line.kind === 'add') return `Added line ${line.newLineNumber}, ${line.text}`;
  if (line.kind === 'remove') return `Removed line ${line.oldLineNumber}, ${line.text}`;
  return `Line ${line.newLineNumber}, ${line.text}`;
}

/**
 * One row of the unified diff: a fixed-width old/new line-number gutter and
 * the line text, mono caption (12px dense floor), never wrapping - the parent
 * horizontal ScrollView owns overflow.
 *
 * The whole row is the tap that picks the line, at the line's own height: 44
 * would spread the diff out, and the comment bar's arrows fix a missed one.
 */
export function DiffLineCell({ line, picked = false, onPress, testID }: DiffLineCellProps): React.JSX.Element {
  const theme = useTheme();

  let backgroundColor = picked ? theme.colors.diffPickedBackground : 'transparent';
  let textColor = theme.colors.textPrimary;
  if (line.kind === 'add') {
    backgroundColor = picked ? theme.colors.diffAddPickedBackground : theme.colors.diffAddBackground;
    textColor = theme.colors.diffAddText;
  } else if (line.kind === 'remove') {
    backgroundColor = picked ? theme.colors.diffRemovePickedBackground : theme.colors.diffRemoveBackground;
    textColor = theme.colors.diffRemoveText;
  } else if (line.kind === 'hunk-header') {
    backgroundColor = theme.colors.codeBackground;
    textColor = theme.colors.textMuted;
  }

  const content = (
    <>
      {picked ? <View pointerEvents="none" style={[styles.pickedBar, { backgroundColor: theme.colors.accent }]} /> : null}
      <MonoText size="caption" color="muted" numberOfLines={1} style={styles.lineNumber}>
        {line.oldLineNumber === null ? '' : String(line.oldLineNumber)}
      </MonoText>
      <MonoText size="caption" color="muted" numberOfLines={1} style={styles.lineNumber}>
        {line.newLineNumber === null ? '' : String(line.newLineNumber)}
      </MonoText>
      <MonoText size="caption" numberOfLines={1} style={[styles.lineText, { color: textColor }]}>
        {line.text}
      </MonoText>
    </>
  );

  if (onPress === undefined) {
    return (
      <View testID={testID} style={[styles.row, { backgroundColor }]}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={spokenLine(line)}
      accessibilityState={{ selected: picked }}
      onPress={onPress}
      style={[styles.row, { backgroundColor }]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  pickedBar: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: PICKED_BAR_WIDTH_PX,
  },
  lineNumber: {
    width: LINE_NUMBER_COLUMN_WIDTH_PX,
    textAlign: 'right',
    paddingRight: 4,
  },
  lineText: {
    flexShrink: 0,
  },
});
