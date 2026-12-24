import { trackAnalyticsEvent } from '@/analytics/analytics';
import { isDesktopRefusal, isNotGrantedRefusal, isStalePromptRefusal } from '@/channel';
import { QUESTION_KEY_GAP_MS, questionRoundKeystrokes, type QuestionKeyShape } from '@/conversation/promptKeystrokes';
import { useActivityStore } from '@/state/activityStore';
import { selectQuestionRound, useQuestionRoundStore, type QuestionRound, type QuestionRoundPhase } from '@/state/questionRoundStore';
import { answerPermissionPrompt } from './actions';
import { CommandTerminalInputHeldError, NotConnectedError } from './connectionErrors';

/** A single question that takes a single pick: the tap on an option is the whole answer. */
export function answersOnOneTap(questions: readonly QuestionKeyShape[]): boolean {
  return questions.length === 1 && !questions[0].multiSelect;
}

/**
 * Sends the picks for a whole agent question, one key at a time, and records
 * how it went in the question round store. A failed send does not reject.
 *
 * It lives here and not in the card so that leaving the session neither stops
 * a send half-way nor lets the remounted card start a second one.
 *
 * Every key names the same prompt id, which the desktop checks before it types
 * anything, so the send stops at the first key the prompt no longer takes.
 */
export async function sendQuestionRound(sessionId: string, promptId: string, questions: readonly QuestionKeyShape[]): Promise<void> {
  const store = useQuestionRoundStore.getState();
  // One key and it is over, so there is nothing half-typed for the Terminal to take over.
  const evenIfHanded = answersOnOneTap(questions);
  const { picks } = selectQuestionRound(store, promptId);
  const keystrokes = questionRoundKeystrokes(
    questions,
    questions.map((_question, questionIndex) => picks[questionIndex] ?? []),
  );
  if (!store.beginSend(promptId, { evenIfHanded })) return;

  const currentRound = (): QuestionRound => selectQuestionRound(useQuestionRoundStore.getState(), promptId);
  /** False once the person took the question to the Terminal, or an unpair wiped it. */
  const ownsRound = (): boolean => {
    const round = currentRound();
    return round.phase === 'sending' && (evenIfHanded || !round.handedToTerminal);
  };

  for (const [keyIndex, keystroke] of keystrokes.entries()) {
    if (keyIndex > 0) await new Promise((resolve) => setTimeout(resolve, QUESTION_KEY_GAP_MS));
    if (!ownsRound()) return;
    try {
      await answerPermissionPrompt(sessionId, promptId, keystroke);
    } catch (error) {
      if (ownsRound()) store.settleSend(promptId, phaseAfterFailure(error, questions, keyIndex));
      return;
    }
  }
  // Every key was accepted, the submitting one included, so a hand-over that
  // came while that last key was out was too late to take anything over. Only
  // an unpair still counts: it wiped the round, and nothing brings it back.
  if (currentRound().phase !== 'sending') return;
  store.settleSend(promptId, 'sent');
  trackAnalyticsEvent('prompt_answered', { kind: 'question' });
}

/**
 * Whether a stopped send may be repeated is the whole question. One-pick
 * answers are overwritten by a second send, so they always may. A several-picks
 * question keeps its toggles, so repeating the keys would turn the options back
 * off: it may only when no key can have reached the dialog.
 */
function phaseAfterFailure(error: unknown, questions: readonly QuestionKeyShape[], keyIndex: number): Exclude<QuestionRoundPhase, 'sending'> {
  if (isStalePromptRefusal(error)) return 'answered-elsewhere';
  const mayHaveTyped = keyIndex > 0 || !isCertainlyUnsent(error);
  if (mayHaveTyped && questions.some((question) => question.multiSelect)) return 'stopped';
  // The desktop narrowed this phone a moment before the tap (protocol 0.33.0):
  // the card dims as the refusal lands, and nothing is said.
  return isNotGrantedRefusal(error) ? 'picking' : 'failed';
}

/** A list of what proves a key never went out. A timeout, a dropped connection and an unreadable reply do not. */
function isCertainlyUnsent(error: unknown): boolean {
  return error instanceof NotConnectedError || error instanceof CommandTerminalInputHeldError || isDesktopRefusal(error);
}

/**
 * The person typed into this session's Terminal. Called where a person's own
 * keys leave (the quick keys, the soft keyboard, a hardware keyboard in the
 * terminal page), never in `writeTerminal`, which also carries the scroll keys
 * and replies that page sends by itself. A chat message or a diff comment
 * counts too: the desktop pastes it into the same terminal and presses Enter,
 * whatever dialog is open there.
 *
 * If a prompt is waiting, the keys went into it, so Chat no longer knows what
 * the dialog holds and must not send on top of it. Which kind of prompt it is
 * does not matter here: only the question card reads the mark.
 */
export function noteTypedInTerminal(sessionId: string): void {
  const awaitedPromptId = useActivityStore.getState().bySessionId[sessionId]?.awaitedPromptId ?? null;
  if (awaitedPromptId !== null) useQuestionRoundStore.getState().handOver(awaitedPromptId);
}
