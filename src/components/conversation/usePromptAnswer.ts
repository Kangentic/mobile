import { useCallback, useEffect, useRef, useState } from 'react';
import { trackAnalyticsEvent } from '@/analytics/analytics';
import type { AnalyticsPromptKind } from '@/analytics/analyticsVocabulary';
import { isNotGrantedRefusal } from '@/channel';
import { answerPermissionPrompt } from '@/connection/actions';

/**
 * The desktop's answer-permission-prompt rejection wording when the prompt
 * was already resolved (answered on the desktop, or superseded): treated as
 * "already answered" rather than a retryable failure.
 */
const STALE_PROMPT_MESSAGE_PATTERN = /does not match|No permission prompt/i;

export interface PromptAnswerLifecycle {
  /** True from submit until a retryable failure; stays true after success (the activity feed removes the card). */
  answering: boolean;
  /** Non-null when the prompt turned out to be already answered on the desktop; the card stays disabled. */
  answeredNote: string | null;
  /** Non-null after a retryable failure; the card re-enables. */
  errorNote: string | null;
  submit: (keystrokes: string) => void;
}

/**
 * Shared answer lifecycle for the permission and AskUserQuestion cards. On
 * success the card stays disabled and waits for the desktop's permission
 * event to remove it; a stale-prompt rejection pins an "already answered"
 * note; any other error surfaces inline and re-enables the buttons.
 *
 * `kind` is which prompt the TRANSCRIPT cell is, passed in by the card that
 * owns the cell rather than inferred here: an AskUserQuestion whose input
 * does not parse falls back to the permission card, and is still a question.
 * It is counted for usage analytics (`prompt_answered`) only once the desktop
 * has accepted the answer, never on a failure or an already-answered prompt.
 */
export function usePromptAnswer(sessionId: string, promptId: string, kind: AnalyticsPromptKind): PromptAnswerLifecycle {
  const [answering, setAnswering] = useState(false);
  const [answeredNote, setAnsweredNote] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset lifecycle state when FlashList recycles this card for a different prompt.
  const [trackedPromptId, setTrackedPromptId] = useState(promptId);
  if (trackedPromptId !== promptId) {
    setTrackedPromptId(promptId);
    setAnswering(false);
    setAnsweredNote(null);
    setErrorNote(null);
  }

  const submit = useCallback(
    (keystrokes: string) => {
      setAnswering(true);
      setErrorNote(null);
      void answerPermissionPrompt(sessionId, promptId, keystrokes).then(
        () => trackAnalyticsEvent('prompt_answered', { kind }),
        (error: unknown) => {
          if (!mountedRef.current) return;
          // The desktop narrowed this phone a moment before the tap (protocol
          // 0.33.0): the buttons dim as the refusal lands, and nothing is said.
          if (isNotGrantedRefusal(error)) {
            setAnswering(false);
            return;
          }
          const message = error instanceof Error ? error.message : String(error);
          if (STALE_PROMPT_MESSAGE_PATTERN.test(message)) {
            setAnswering(false);
            setAnsweredNote('Already answered on the desktop');
          } else {
            setAnswering(false);
            setErrorNote(message);
          }
        },
      );
    },
    [sessionId, promptId, kind],
  );

  return { answering, answeredNote, errorNote, submit };
}
