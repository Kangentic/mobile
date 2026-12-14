import { useCallback, useEffect, useRef, useState } from 'react';
import { selectSentMessageShown, selectTranscriptForSession, useTranscriptStore } from '@/state/transcriptStore';

/** How long a send the desktop did not answer waits for the chat to show it before Send works again (task #188). */
export const SEND_CHAT_WAIT_MS = 20_000;
/** The note while it waits. Muted: the message most likely arrived. */
export const SEND_UNANSWERED_NOTE = "The desktop didn't answer. Waiting for the chat.";
/** The note once that wait is over, and for a failure with no words of its own. */
export const SEND_FAILED_NOTE = 'Message failed to send';

/** The line a send's surface shows over its input: a failure in danger, a wait or an ended session muted. */
export interface SendNote {
  text: string;
  color: 'danger' | 'muted';
}

/**
 * A send the desktop never answered (Sentry MOBILE-T, task #188), held until
 * the chat shows it. A surface adds whatever it needs to settle it as its
 * success path would have, captured at Send, so a later settle never reads
 * another session's chat or another draft.
 */
export interface UnansweredSendRecord {
  sessionId: string;
  /** The message as it went, which the chat's new user entry ends with. */
  text: string;
  /** The session's `totalEntries` when Send was pressed, or null with no transcript window to watch. */
  baselineIndex: number | null;
}

export interface UnansweredSendWait<Sent extends UnansweredSendRecord> {
  /** Whether Send waits on the chat now. */
  waiting: boolean;
  /** The wait's own line: muted while it waits, danger once it is over, null with no wait. */
  note: SendNote | null;
  /**
   * Whether a send from this session is held now. Read through a ref, never a
   * closure: dictation's auto-send can hold an older callback, and it must not
   * send twice either.
   */
  isHeld: (sessionId: string) => boolean;
  /** Where the session's chat stands now, taken at Send: the message, if it arrives, is a user entry from here on. */
  baselineFor: (sessionId: string) => number | null;
  /** A new send answers for itself: the last unanswered one's wait and watch end. */
  clear: () => void;
  /** The send timed out: hold Send and watch the chat for it. */
  hold: (sent: Sent) => void;
}

/**
 * The wait after a send the desktop did not answer, shared by every surface
 * that sends a message (the chat's composer, a diff's comment bar). The
 * desktop answers once its paste is submitted, so the message may be in with
 * only the answer lost: Send waits until the chat shows it, then `onShown`
 * settles it as the success path would have. After SEND_CHAT_WAIT_MS Send
 * works again under SEND_FAILED_NOTE, and the watch keeps going, so a message
 * that shows late still settles.
 *
 * The wait belongs to the session that sent. A surface can swap sessions
 * without a remount, so on another session it shows no wait and holds
 * nothing, as leaving would, and the old session's chat never settles the new
 * draft. One wait at a time, as a surface has one draft: a screen's session
 * only moves forward (a respawn binds a new id, never an earlier one), so a
 * Send from the session it moved to ends the old wait.
 *
 * `onShown` must be stable (a useCallback): the watch re-subscribes when it
 * changes.
 */
export function useUnansweredSend<Sent extends UnansweredSendRecord>(
  sessionId: string | null,
  onShown: (shown: Sent) => void,
): UnansweredSendWait<Sent> {
  const [unansweredSend, setUnansweredSend] = useState<Sent | null>(null);
  const [waitOver, setWaitOver] = useState(false);
  // The session whose unanswered send holds Send, or null. It mirrors the
  // wait, so every place the wait starts or ends sets it: hold sets it, and
  // clear, the wait's timer and a settle clear it.
  const heldSessionIdRef = useRef<string | null>(null);
  const activeSend = unansweredSend !== null && unansweredSend.sessionId === sessionId ? unansweredSend : null;

  const clear = useCallback(() => {
    heldSessionIdRef.current = null;
    setUnansweredSend(null);
    setWaitOver(false);
  }, []);

  const hold = useCallback((sent: Sent) => {
    heldSessionIdRef.current = sent.sessionId;
    setUnansweredSend(sent);
    setWaitOver(false);
  }, []);

  const isHeld = useCallback((heldSessionId: string) => heldSessionIdRef.current === heldSessionId, []);

  const baselineFor = useCallback((baselineSessionId: string) => {
    const transcript = selectTranscriptForSession(useTranscriptStore.getState(), baselineSessionId);
    return transcript?.hasWindow === true ? transcript.totalEntries : null;
  }, []);

  // Watches the chat, from the moment the timeout lands (checked at once,
  // since the message can have landed while the request was out) until it
  // shows, the next Send, or the surface leaving its session. Subscribed,
  // never selected, so streamed deltas do not re-render the surface.
  useEffect(() => {
    if (activeSend === null || activeSend.baselineIndex === null) return undefined;
    const watchedSend = activeSend;
    const sent = { baselineIndex: activeSend.baselineIndex, text: activeSend.text };
    // Settling ends the wait, but this effect is torn down only on the next
    // commit, and the store can notify again before then: settle once.
    let settled = false;
    const settleIfShown = (state: ReturnType<typeof useTranscriptStore.getState>): boolean => {
      if (settled || !selectSentMessageShown(state, watchedSend.sessionId, sent)) return false;
      settled = true;
      onShown(watchedSend);
      clear();
      return true;
    };
    if (settleIfShown(useTranscriptStore.getState())) return undefined;
    const unsubscribe = useTranscriptStore.subscribe((state) => {
      if (settleIfShown(state)) unsubscribe();
    });
    return unsubscribe;
  }, [activeSend, clear, onShown]);

  // The wait for the chat. Once it is over Send works again, and the message
  // is still there to send.
  useEffect(() => {
    if (activeSend === null || waitOver) return undefined;
    const waitTimer = setTimeout(() => {
      heldSessionIdRef.current = null;
      setWaitOver(true);
    }, SEND_CHAT_WAIT_MS);
    return () => clearTimeout(waitTimer);
  }, [activeSend, waitOver]);

  const note: SendNote | null =
    activeSend === null
      ? null
      : waitOver
        ? { text: SEND_FAILED_NOTE, color: 'danger' }
        : { text: SEND_UNANSWERED_NOTE, color: 'muted' };

  return { waiting: activeSend !== null && !waitOver, note, isHeld, baselineFor, clear, hold };
}
