import React, { useCallback, useRef, useState } from 'react';
import { StyleSheet, View, type TextInputInstance } from 'react-native';
import { useRouter } from 'expo-router';
import { UNKNOWN_SESSION_ERROR_CODE } from '@kangentic/protocol';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import { CapabilityError, isNotGrantedRefusal } from '@/channel';
import { IconButton, Row, Text, TextField, useTheme } from '@/components';
import { uploadRefusalCopy } from '@/attachments/attachmentRules';
import { NO_SESSION_ATTACH, sessionDraftKey, type SessionAttach } from '@/attachments/attachmentTargets';
import { sendUserMessage } from '@/connection/actions';
import { clearSentAttachments, isExpiredUploadRefusal, refreshExpiredAttachments } from '@/connection/attachmentActions';
import { getRetentionProbeVariant } from '@/devsupport/retentionProbe';
import { reportHandledError } from '@/observability/crashReporting';
import { selectDraftBlocksSubmit, selectReadyUploadIds, useAttachmentStore } from '@/state/attachmentStore';
import { useChannelStore } from '@/state/channelStore';
import { useSettingsStore } from '@/state/settingsStore';
import { useDictation } from '@/voice/useDictation';
import { AttachmentChipRow } from './AttachmentChipRow';

export interface ComposerBarProps {
  sessionId: string;
  /**
   * Whether the paperclip can send a file, and to which project (task #172).
   * Omitted (or unavailable), the paperclip shows dimmed and inert, and chips
   * left in the draft from when it was live neither ride Send nor hold it.
   */
  attach?: SessionAttach;
}

const COMPOSER_MAX_HEIGHT = 120;
/** The field's least height inside the box (design G2): one line and its padding. */
const COMPOSER_FIELD_MIN_HEIGHT = 40;

/** The line above the input after a send that did not land: a failure in danger, a session that ended muted. */
interface ComposerNote {
  text: string;
  color: 'danger' | 'muted';
}

/** Appends dictated text to whatever was typed before dictation began, inserting one space if needed. */
function joinDictationText(baseText: string, dictatedText: string): string {
  if (baseText.length === 0) return dictatedText;
  if (dictatedText.length === 0) return baseText;
  const separator = /\s$/.test(baseText) ? '' : ' ';
  return `${baseText}${separator}${dictatedText}`;
}

/**
 * The conversation footer (task #172, design G2): a bordered box with the
 * growing multiline field full width on top and, under it, the paperclip and
 * the dictation mic on the left and Send on the right. Picked files wait above
 * the box as chips (design 2, D1): one takes the row, several share it and
 * scroll sideways. Send waits while a file is on its way or did not arrive,
 * carries the ready ones as `uploadIds`, and may go with no text when files
 * are ready. Partial dictation results stream into the field; a final result
 * auto-sends when the setting says so. The mic hides when dictation is off or
 * the engine is unavailable.
 */
export function ComposerBar({ sessionId, attach = NO_SESSION_ATTACH }: ComposerBarProps): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const draftKey = sessionDraftKey(sessionId);
  const attachProjectId = attach.projectId;
  // Files ride Send only while the paperclip is live. Chips left in the draft
  // after it went dim (the desktop stopped offering files, or the task paused
  // and the footer now holds its message for the next agent, which takes no
  // paste) would be refused, so they neither ride Send nor hold it; the
  // person can still remove them.
  const attachLive = attach.available && attachProjectId !== null;
  const established = useChannelStore((state) => state.established);
  const dictationMode = useSettingsStore((state) => state.dictationMode);
  const attachmentsBlockSend = useAttachmentStore((state) => attachLive && selectDraftBlocksSubmit(state, draftKey, 'hold'));
  const readyAttachmentCount = useAttachmentStore((state) => (attachLive ? selectReadyUploadIds(state, draftKey, 'hold').length : 0));
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<ComposerNote | null>(null);
  const inputRef = useRef<TextInputInstance>(null);
  // Mirror of `text` for callbacks that must read the latest value without re-binding.
  const textRef = useRef('');
  // What was in the input when dictation began; partials append after this.
  const dictationBaseRef = useRef('');
  // Whether the draft holds dictated text, for usage analytics' `dictated`.
  // Set by a final dictation result (auto-sent or left for Send) and cleared by
  // a send or by emptying the field, so a later typed message is not counted.
  const dictatedRef = useRef(false);

  const updateText = useCallback((nextText: string) => {
    textRef.current = nextText;
    setText(nextText);
  }, []);

  const onChangeText = useCallback(
    (nextText: string) => {
      if (nextText.length === 0) dictatedRef.current = false;
      updateText(nextText);
    },
    [updateText],
  );

  const sendText = useCallback(
    (messageText: string) => {
      const trimmedText = messageText.trim();
      const attachmentState = useAttachmentStore.getState();
      // A file on its way, or one that did not arrive, holds the send (design
      // 4: "Send waits on it"); the text stays put.
      if (attachLive && selectDraftBlocksSubmit(attachmentState, draftKey, 'hold')) return;
      const uploadIds = attachLive ? selectReadyUploadIds(attachmentState, draftKey, 'hold') : [];
      if (trimmedText.length === 0 && uploadIds.length === 0) return;
      setSending(true);
      setNote(null);
      const dictated = dictatedRef.current;
      void sendUserMessage(sessionId, trimmedText, uploadIds)
        .then(() => {
          textRef.current = '';
          dictationBaseRef.current = '';
          dictatedRef.current = false;
          setText('');
          // Counted once the desktop accepted it: whether it was spoken and
          // how many files rode it, never what it said.
          trackAnalyticsEvent('message_sent', { dictated, attachments: uploadIds.length });
          // The desktop pasted them into the agent's input and keeps them.
          // Only these: a file picked while the send was in flight did not
          // ride it, and waits for the next one.
          clearSentAttachments(draftKey, uploadIds, 'hold');
        })
        .catch((error: unknown) => {
          // Keep the text and the chips in every branch, so it can be retried
          // or copied. The composer renders only while the session looks live
          // or the desktop holds messages for its paused task, so a send that
          // lands just after it ended is a normal condition, not a failure to
          // report (Sentry MOBILE-C). Keyed on the code, never the text, as
          // stopCommandTerminal does: a desktop that predates the code keeps
          // the branch below.
          if (error instanceof CapabilityError && error.code === UNKNOWN_SESSION_ERROR_CODE) {
            setNote({ text: 'Session ended', color: 'muted' });
            return;
          }
          // Narrowed while the message was on its way (protocol 0.33.0): the
          // composer leaves as the refusal lands, the text and chips stay for a
          // regrant, and no line says why (design A).
          if (isNotGrantedRefusal(error)) return;
          // Over the files it carried: the reason in a few words, as a chip
          // says it. Over anything else: the desktop's own sentence.
          const fileReason = error instanceof CapabilityError ? uploadRefusalCopy(error.code) : null;
          setNote({ text: fileReason ?? (error instanceof Error ? error.message : 'Message failed to send'), color: 'danger' });
          if (isExpiredUploadRefusal(error)) {
            // The desktop no longer holds a chip's file (it restarted, or the
            // file sat past its day): send those again; the person taps Send
            // once they are back. Expected, so not reported.
            void refreshExpiredAttachments(draftKey, 'hold');
            return;
          }
          reportHandledError('composer-send', error);
        })
        .finally(() => setSending(false));
    },
    [attachLive, draftKey, sessionId],
  );

  const onDictationStart = useCallback(() => {
    dictationBaseRef.current = textRef.current;
  }, []);

  const onPartialResult = useCallback(
    (partialText: string) => {
      updateText(joinDictationText(dictationBaseRef.current, partialText));
    },
    [updateText],
  );

  const onFinalResult = useCallback(
    (finalText: string) => {
      const combinedText = joinDictationText(dictationBaseRef.current, finalText);
      updateText(combinedText);
      dictationBaseRef.current = combinedText;
      if (finalText.trim().length > 0) dictatedRef.current = true;
      if (useSettingsStore.getState().dictationMode === 'auto-send') {
        sendText(combinedText);
      } else {
        inputRef.current?.focus();
      }
    },
    [sendText, updateText],
  );

  const sendDisabled = sending || !established || attachmentsBlockSend || (text.trim().length === 0 && readyAttachmentCount === 0);

  // The parent footer (SessionInputBar) owns the footer's outer border and
  // padding; the composer draws its own box inside it (design G2).
  return (
    <View style={{ gap: theme.spacing.sm }}>
      {note !== null ? (
        <Text variant="caption" color={note.color} style={{ paddingHorizontal: theme.spacing.xs }} testID="composer-note">
          {note.text}
        </Text>
      ) : null}
      <AttachmentChipRow draftKey={draftKey} delivery="hold" testID="composer-attachments" />
      <View
        testID="composer-box"
        style={[
          styles.box,
          {
            gap: theme.spacing.xs,
            padding: theme.spacing.xs,
            borderRadius: theme.radii.lg,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface,
          },
        ]}
      >
        <TextField
          ref={inputRef}
          testID="composer-input"
          multiline
          value={text}
          onChangeText={onChangeText}
          placeholder="Message the agent"
          style={[
            styles.input,
            {
              minHeight: COMPOSER_FIELD_MIN_HEIGHT,
              maxHeight: COMPOSER_MAX_HEIGHT,
              paddingHorizontal: theme.spacing.sm,
              paddingVertical: theme.spacing.sm + 2,
            },
          ]}
        />
        <Row gap="sm" style={styles.actionRow}>
          <IconButton
            iconName="attach"
            variant="raised"
            testID="composer-attach"
            accessibilityLabel={attachLive ? 'Attach a file' : 'Attach a file, unavailable'}
            dimmed={!attachLive}
            onPress={() => {
              if (!attachLive || attachProjectId === null) return;
              router.push({ pathname: '/attach-source', params: { draftKey, projectId: attachProjectId, delivery: 'hold' } });
            }}
          />
          {/* Read at render, not subscribed: one composer mounts per session
              open, so a probe switch takes effect on the NEXT open, which is
              exactly the open/close cycle this arm measures. */}
          {getRetentionProbeVariant() === 'composer-no-dictation' ? null : (
            <DictationMicButton
              dictationEnabled={dictationMode !== 'off'}
              onStart={onDictationStart}
              onPartialResult={onPartialResult}
              onFinalResult={onFinalResult}
            />
          )}
          <View style={styles.spacer} />
          <IconButton
            iconName="send"
            variant="raised"
            testID="composer-send"
            accessibilityLabel="Send message"
            disabled={sendDisabled}
            onPress={() => sendText(textRef.current)}
          />
        </Row>
      </View>
    </View>
  );
}

interface DictationMicButtonProps {
  /** False when the user has dictation off; the engine still subscribes, the mic is just hidden. */
  dictationEnabled: boolean;
  /** Runs before a new utterance starts, so partials append to what was typed. */
  onStart: () => void;
  onPartialResult: (text: string) => void;
  onFinalResult: (text: string) => void;
}

/**
 * The mic and the dictation engine subscription it needs, as one child.
 *
 * A separate component so the speech-event listeners register only where this
 * mounts. That is what lets the retention probe's 'composer-no-dictation' arm
 * drop them from a session screen without a conditional hook call. The shipped
 * path mounts it unconditionally, so registration and rendering are unchanged.
 * A child that renders null adds no native view, so `Row`'s `gap` is unaffected.
 */
function DictationMicButton({
  dictationEnabled,
  onStart,
  onPartialResult,
  onFinalResult,
}: DictationMicButtonProps): React.JSX.Element | null {
  const dictation = useDictation({ onPartialResult, onFinalResult });

  const onMicPress = useCallback(() => {
    if (dictation.listening) {
      dictation.stop();
      return;
    }
    onStart();
    dictation.start();
  }, [dictation, onStart]);

  if (!dictationEnabled || !dictation.available) return null;

  return (
    <IconButton
      iconName="mic"
      variant={dictation.listening ? 'fab' : 'raised'}
      testID={dictation.listening ? 'composer-mic-active' : 'composer-mic'}
      accessibilityLabel={dictation.listening ? 'Stop dictation' : 'Start dictation'}
      onPress={onMicPress}
    />
  );
}

const styles = StyleSheet.create({
  box: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    // The box draws the border and the fill; the field is bare inside it.
    borderWidth: 0,
    backgroundColor: 'transparent',
    // Android top-aligns multiline text; center it so the placeholder and a
    // single typed line sit mid-field like every chat composer.
    textAlignVertical: 'center',
  },
  actionRow: {
    alignItems: 'center',
  },
  spacer: {
    flex: 1,
  },
});
