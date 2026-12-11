import React from 'react';
import { Button } from '../Button';
import { Stack } from '../Stack';
import { Text, type TextColorRole } from '../Text';

export interface UnsavedWorkAskProps {
  /** The question ("Delete task?"). */
  title: string;
  /** The task it is about, which the list behind the question no longer names. */
  taskName: string;
  /** What goes, in a few words ("3 uncommitted files"). */
  deleted: string;
  /** What stays, or absent where nothing does. */
  kept?: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** The confirmed action is in flight: both buttons wait for it. */
  busy: boolean;
  /** The verb went while the question was up (protocol 0.33.0): the confirm dims, and nothing says why. */
  dimmed?: boolean;
  errorMessage?: string | null;
  confirmTestID: string;
  cancelTestID: string;
  testID: string;
}

/**
 * The question a sheet asks before it deletes work (design decisions 2 M1 and
 * 2 N1, signed off 2026-12-10): what is deleted, what is kept, then the two
 * buttons. It takes the sheet over rather than opening another.
 *
 * The safe button is LAST, at the bottom of the sheet where the button that
 * asked was, so a double tap lands on it.
 */
export function UnsavedWorkAsk({
  title,
  taskName,
  deleted,
  kept,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  busy,
  dimmed = false,
  errorMessage = null,
  confirmTestID,
  cancelTestID,
  testID,
}: UnsavedWorkAskProps): React.JSX.Element {
  return (
    <Stack gap="lg" testID={testID}>
      <Stack gap="xs">
        <Text variant="title" accessibilityRole="header">
          {title}
        </Text>
        <Text variant="body" color="secondary" numberOfLines={2}>
          {taskName}
        </Text>
      </Stack>
      <Stack gap="md">
        <Fate word="Deleted" color="danger" text={deleted} />
        {kept !== undefined ? <Fate word="Kept" color="success" text={kept} /> : null}
      </Stack>
      {errorMessage !== null ? (
        <Text variant="caption" color="danger" testID={`${testID}-error`}>
          {errorMessage}
        </Text>
      ) : null}
      <Stack gap="sm">
        <Button label={confirmLabel} variant="danger" onPress={onConfirm} disabled={busy} dimmed={dimmed} testID={confirmTestID} />
        <Button label={cancelLabel} variant="ghost" onPress={onCancel} disabled={busy} testID={cancelTestID} />
      </Stack>
    </Stack>
  );
}

/** One header and its line, read out as one ("Deleted: 3 uncommitted files"). */
function Fate({ word, color, text }: { word: string; color: TextColorRole; text: string }): React.JSX.Element {
  return (
    <Stack gap="xs" accessible accessibilityLabel={`${word}: ${text}`}>
      <Text variant="caption" color={color} style={HEADER_STYLE}>
        {word}
      </Text>
      <Text variant="body">{text}</Text>
    </Stack>
  );
}

const HEADER_STYLE = { fontWeight: '600' } as const;
