import React, { useCallback, useRef, useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { UNKNOWN_SESSION_ERROR_CODE } from '@kangentic/protocol';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import { CapabilityError, CapabilityTimeoutError, isNotGrantedRefusal } from '@/channel';
import { IconButton, Row, Text, TextField, useTheme } from '@/components';
import { SEND_FAILED_NOTE, useUnansweredSend, type SendNote, type UnansweredSendRecord } from '@/components/composer/useUnansweredSend';
import { sendUserMessage } from '@/connection/actions';
import { noteTypedInTerminal } from '@/connection/questionActions';
import { sendFailureLine } from '@/connection/sendFailureLine';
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
 * A comment the desktop never answered (task #188), with what its success
 * path would have used, captured at Send: the comment it was written as, and
 * the close of the pick it went with, never a later one.
 */
interface UnansweredComment extends UnansweredSendRecord {
  comment: string;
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
  const [note, setNote] = useState<SendNote | null>(null);

  const onChangeComment = (text: string): void => {
    latestCommentRef.current = text;
    setComment(text);
  };

  /** A comment that went: counted, and the bar put away unless it was written on since. */
  const landComment = useCallback((landed: { comment: string; onClose: () => void }): void => {
    trackAnalyticsEvent('message_sent', { dictated: false, attachments: 0 });
    // Written on while it sent: that is the next comment, so it and its lines stay.
    if (latestCommentRef.current !== landed.comment) return;
    latestCommentRef.current = '';
    setComment('');
    Keyboard.dismiss();
    landed.onClose();
  }, []);
  // The composer's wait for a send the desktop did not answer, and for the
  // same reason: a second Send would type the comment again. It outlives the
  // bar going away, so a comment let go and picked again still waits.
  const unansweredWait = useUnansweredSend<UnansweredComment>(sessionId, landComment);

  if (title === null) return null;

  const sendDisabled = sending || unansweredWait.waiting || !established || sessionId === null || comment.trim().length === 0;
  // The wait's line while there is one; the bar's own otherwise (a new Send clears both).
  const shownNote = unansweredWait.note ?? note;

  const send = (): void => {
    if (sendDisabled || sessionId === null) return;
    setSending(true);
    setNote(null);
    unansweredWait.clear();
    const message = buildMessage(comment);
    const baselineIndex = unansweredWait.baselineFor(sessionId);
    // Typed into a waiting question's dialog too, as the composer's is.
    noteTypedInTerminal(sessionId);
    void sendUserMessage(sessionId, message)
      .then(() => landComment({ comment, onClose }))
      .catch((error: unknown) => {
        // The comment stays in every branch, so it can be sent again or
        // copied. The composer's own rules (ComposerBar's catch): an answer
        // that never came waits for the chat, a session that just ended is a
        // normal condition, and a phone narrowed meanwhile dims with no line
        // saying why. The chat's entry ends with the whole message, the
        // picked lines included, so that is what it is matched on.
        if (error instanceof CapabilityTimeoutError) {
          reportHandledError('diff-comment-send', error);
          unansweredWait.hold({ sessionId, text: message, baselineIndex, comment, onClose });
          return;
        }
        if (error instanceof CapabilityError && error.code === UNKNOWN_SESSION_ERROR_CODE) {
          setNote({ text: 'Session ended', color: 'muted' });
          return;
        }
        if (isNotGrantedRefusal(error)) return;
        reportHandledError('diff-comment-send', error);
        setNote({ text: sendFailureLine(error, SEND_FAILED_NOTE), color: 'danger' });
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
      {shownNote !== null ? (
        <Text variant="caption" color={shownNote.color} testID="diff-comment-note">
          {shownNote.text}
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
