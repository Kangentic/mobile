import React, { useCallback, useRef, useState } from 'react';
import { StyleSheet, View, type TextInputInstance } from 'react-native';
import { useRouter } from 'expo-router';
import { UNKNOWN_SESSION_ERROR_CODE } from '@kangentic/protocol';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import { CapabilityError, CapabilityTimeoutError, isNotGrantedRefusal } from '@/channel';
import { IconButton, Row, Text, TextField, useTheme } from '@/components';
import { uploadRefusalCopy } from '@/attachments/attachmentRules';
import { NO_SESSION_ATTACH, sessionDraftKey, type SessionAttach } from '@/attachments/attachmentTargets';
import { sendUserMessage } from '@/connection/actions';
import { clearSentAttachments, isExpiredUploadRefusal, refreshExpiredAttachments } from '@/connection/attachmentActions';
import { noteTypedInTerminal } from '@/connection/questionActions';
import { sendFailureLine } from '@/connection/sendFailureLine';
import { getRetentionProbeVariant } from '@/devsupport/retentionProbe';
import { reportHandledError } from '@/observability/crashReporting';
import { selectDraftBlocksSubmit, selectReadyUploadIds, useAttachmentStore } from '@/state/attachmentStore';
import { useChannelStore } from '@/state/channelStore';
import { useSettingsStore } from '@/state/settingsStore';
import { useDictation } from '@/voice/useDictation';
import { AttachmentChipRow } from './AttachmentChipRow';
import { SEND_FAILED_NOTE, useUnansweredSend, type SendNote, type UnansweredSendRecord } from './useUnansweredSend';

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

/**
 * A send the desktop never answered, with what the success path would have
 * used, captured at Send: the draft included, so a settle never clears
 * another draft's chips.
 */
interface UnansweredSend extends UnansweredSendRecord {
  draftKey: string;
  uploadIds: readonly string[];
  dictated: boolean;
}

/**
 * What a send leaves once it is known to have landed, whether the desktop
 * answered for it or the chat showed it: its count (whether it was spoken and
 * how many files rode it, never what it said) and its chips, which the desktop
 * pasted into the agent's input and keeps. Only the chips that rode it: a file
 * picked while the send was out waits for the next one.
 */
function recordLandedSend(landed: { draftKey: string; uploadIds: readonly string[]; dictated: boolean }): void {
  trackAnalyticsEvent('message_sent', { dictated: landed.dictated, attachments: landed.uploadIds.length });
  clearSentAttachments(landed.draftKey, landed.uploadIds, 'hold');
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
  const [note, setNote] = useState<SendNote | null>(null);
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

  /** Empties the field and forgets its dictation, as a send that landed does. */
  const emptyField = useCallback(() => {
    dictationBaseRef.current = '';
    dictatedRef.current = false;
    updateText('');
  }, [updateText]);

  /**
   * The chat shows a send the desktop never answered: settle it as the success
   * path would have. The field empties only if it still holds what was sent,
   * so words typed or dictated during the wait stay.
   */
  const settleShownSend = useCallback(
    (shownSend: UnansweredSend) => {
      if (textRef.current.trim() === shownSend.text) emptyField();
      // Counted once the chat showed it, the same event and data as a send the
      // desktop answered for.
      recordLandedSend(shownSend);
    },
    [emptyField],
  );
  const unansweredWait = useUnansweredSend<UnansweredSend>(sessionId, settleShownSend);
  const { isHeld: isSendHeld, baselineFor, clear: clearUnansweredWait, hold: holdUnansweredSend } = unansweredWait;

  const sendText = useCallback(
    (messageText: string) => {
      // A send the desktop did not answer holds Send, auto-send included,
      // until the chat shows it or the wait is over: a second send would type
      // the message again and could start a second turn (Sentry MOBILE-T).
      if (isSendHeld(sessionId)) return;
      const trimmedText = messageText.trim();
      const attachmentState = useAttachmentStore.getState();
      // A file on its way, or one that did not arrive, holds the send (design
      // 4: "Send waits on it"); the text stays put.
      if (attachLive && selectDraftBlocksSubmit(attachmentState, draftKey, 'hold')) return;
      const uploadIds = attachLive ? selectReadyUploadIds(attachmentState, draftKey, 'hold') : [];
      if (trimmedText.length === 0 && uploadIds.length === 0) return;
      setSending(true);
      setNote(null);
      // A new send answers for itself: the last unanswered one's watch ends,
      // another session's included (one wait at a time, see useUnansweredSend).
      clearUnansweredWait();
      const dictated = dictatedRef.current;
      // Taken now, not at the timeout, since the message can land while the
      // request is still out.
      const baselineIndex = baselineFor(sessionId);
      // The desktop pastes the text and presses Enter in whatever has the
      // terminal's input, a waiting question included. One with files it
      // refuses while a prompt is open, so nothing is typed.
      if (uploadIds.length === 0) noteTypedInTerminal(sessionId);
      void sendUserMessage(sessionId, trimmedText, uploadIds)
        .then(() => {
          emptyField();
          // Counted once the desktop accepted it.
          recordLandedSend({ draftKey, uploadIds, dictated });
        })
        .catch((error: unknown) => {
          if (error instanceof CapabilityTimeoutError) {
            // Unanswered, not failed (Sentry MOBILE-T, task #188): the desktop
            // answers once its paste is submitted, so the message may be in
            // with only the answer lost. The chat settles it; until then the
            // text and chips stay and Send waits. Reported once, so a send
            // with no answer shows in Sentry (a lower bound, not a count).
            reportHandledError('composer-send', error);
            holdUnansweredSend({ sessionId, draftKey, text: trimmedText, uploadIds, dictated, baselineIndex });
            return;
          }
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
          setNote({ text: fileReason ?? sendFailureLine(error, SEND_FAILED_NOTE), color: 'danger' });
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
    [attachLive, baselineFor, clearUnansweredWait, draftKey, emptyField, holdUnansweredSend, isSendHeld, sessionId],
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

  // The wait's line while there is one; this composer's own otherwise (a new
  // Send clears both).
  const shownNote = unansweredWait.note ?? note;
  const sendDisabled =
    sending || unansweredWait.waiting || !established || attachmentsBlockSend || (text.trim().length === 0 && readyAttachmentCount === 0);

  // The parent footer (SessionInputBar) owns the footer's outer border and
  // padding; the composer draws its own box inside it (design G2).
  return (
    <View style={{ gap: theme.spacing.sm }}>
      {shownNote !== null ? (
        <Text variant="caption" color={shownNote.color} style={{ paddingHorizontal: theme.spacing.xs }} testID="composer-note">
          {shownNote.text}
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
