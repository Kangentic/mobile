import React, { useRef, useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { UNKNOWN_SESSION_ERROR_CODE } from '@kangentic/protocol';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import { CapabilityError, isNotGrantedRefusal } from '@/channel';
import { IconButton, Row, Text, TextField, useTheme } from '@/components';
import { sendUserMessage } from '@/connection/actions';
import { reportHandledError } from '@/observability/crashReporting';
import { useGranted } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';

const INPUT_MAX_HEIGHT = 120;

export interface DiffCommentBarProps {
  /** The picked lines' name ("Lines 13-15"), or null when nothing is picked and the bar is away. */
  title: string | null;
  /** The agent's session, or null while it has none to send to. */
  sessionId: string | null;
  /** The message a comment goes out as. */
  buildMessage: (comment: string) => string;
  /** Moves the pick's last line. Null where there is no line to move to. */
  onMoveUp: (() => void) | null;
  onMoveDown: (() => void) | null;
  /** Lets go of the picked lines: the close button, and a comment that was sent. */
  onClose: () => void;
}

/**
 * The bar under a diff with lines picked (task #180 item 20): their numbers,
 * arrows that move the last of them by one, since a diff line is too short to
 * hit every time, and the comment that goes to the agent with them.
 *
 * Mounted whether or not it shows, so a comment half written survives
 * letting the lines go and picking others.
 */
export function DiffCommentBar({ title, sessionId, buildMessage, onMoveUp, onMoveDown, onClose }: DiffCommentBarProps): React.JSX.Element | null {
  const theme = useTheme();
  const established = useChannelStore((state) => state.established);
  const messagesGranted = useGranted('send-user-message');
  const [comment, setComment] = useState('');
  // The same text, for a send that answers after a later render.
  const latestCommentRef = useRef('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ text: string; color: 'danger' | 'muted' } | null>(null);

  const onChangeComment = (text: string): void => {
    latestCommentRef.current = text;
    setComment(text);
  };

  if (title === null) return null;

  const sendDisabled = sending || !established || sessionId === null || comment.trim().length === 0;

  const send = (): void => {
    if (sendDisabled || sessionId === null) return;
    setSending(true);
    setNote(null);
    void sendUserMessage(sessionId, buildMessage(comment))
      .then(() => {
        trackAnalyticsEvent('message_sent', { dictated: false, attachments: 0 });
        // Written on while it sent: that is the next comment, so it and its lines stay.
        if (latestCommentRef.current !== comment) return;
        onChangeComment('');
        Keyboard.dismiss();
        onClose();
      })
      .catch((error: unknown) => {
        // The comment stays in every branch, so it can be sent again or
        // copied. The composer's own rules (ComposerBar's catch): a session
        // that just ended is a normal condition, and a phone narrowed
        // meanwhile dims with no line saying why.
        if (error instanceof CapabilityError && error.code === UNKNOWN_SESSION_ERROR_CODE) {
          setNote({ text: 'Session ended', color: 'muted' });
          return;
        }
        if (isNotGrantedRefusal(error)) return;
        reportHandledError('diff-comment-send', error);
        setNote({ text: error instanceof Error ? error.message : 'Message failed to send', color: 'danger' });
      })
      .finally(() => setSending(false));
  };

  return (
    <View
      testID="diff-comment-bar"
      style={{
        gap: theme.spacing.sm,
        paddingTop: theme.spacing.sm,
        paddingHorizontal: theme.spacing.md,
        paddingBottom: theme.spacing.md,
        backgroundColor: theme.colors.surface,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border,
      }}
    >
      <Row gap="sm">
        <Text variant="body" numberOfLines={1} style={styles.title} testID="diff-comment-lines">
          {title}
        </Text>
        <IconButton
          iconName="chevron-up"
          iconColor="secondary"
          testID="diff-comment-up"
          accessibilityLabel="Move the last line up"
          disabled={onMoveUp === null}
          onPress={() => onMoveUp?.()}
        />
        <IconButton
          iconName="chevron-down"
          iconColor="secondary"
          testID="diff-comment-down"
          accessibilityLabel="Move the last line down"
          disabled={onMoveDown === null}
          onPress={() => onMoveDown?.()}
        />
        <IconButton
          iconName="close"
          iconColor="secondary"
          testID="diff-comment-close"
          accessibilityLabel="Cancel the comment"
          onPress={() => {
            setNote(null);
            Keyboard.dismiss();
            onClose();
          }}
        />
      </Row>
      {note !== null ? (
        <Text variant="caption" color={note.color} testID="diff-comment-note">
          {note.text}
        </Text>
      ) : null}
      <View
        style={[
          styles.box,
          {
            gap: theme.spacing.sm,
            padding: theme.spacing.xs,
            borderRadius: theme.radii.lg,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.background,
          },
        ]}
      >
        <TextField
          testID="diff-comment-input"
          multiline
          value={comment}
          onChangeText={onChangeComment}
          placeholder="Message the agent"
          style={[
            styles.input,
            { maxHeight: INPUT_MAX_HEIGHT, paddingHorizontal: theme.spacing.sm, paddingVertical: theme.spacing.sm + 2 },
          ]}
        />
        <IconButton
          iconName="arrow-up"
          variant="accent"
          testID="diff-comment-send"
          accessibilityLabel="Send to the agent"
          dimmed={!messagesGranted}
          disabled={sendDisabled}
          onPress={send}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  title: {
    flex: 1,
  },
  box: {
    flexDirection: 'row',
    // Send stays by the last line of a comment that grows.
    alignItems: 'flex-end',
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    // The box draws the border and the fill; the field is bare inside it.
    flex: 1,
    minWidth: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    textAlignVertical: 'center',
  },
});
