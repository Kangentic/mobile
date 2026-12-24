import { create } from 'zustand';

/**
 * Where the answers to one agent question stand. An agent asks one or more
 * questions in a single call, and the whole call is answered at once.
 *
 * - `picking`: nothing has been sent.
 * - `sending`: the answers are on their way, one key at a time.
 * - `sent`: every key was accepted. The desktop clears the card.
 * - `failed`: the send stopped, and sending again from the start is safe.
 * - `stopped`: the send stopped part-way and sending again would undo what
 *   landed, so only the Terminal can finish it.
 * - `answered-elsewhere`: the desktop says the question is no longer open.
 */
export type QuestionRoundPhase = 'picking' | 'sending' | 'sent' | 'failed' | 'stopped' | 'answered-elsewhere';

export interface QuestionRound {
  /** The question on screen, by index. */
  step: number;
  /** The picked option indexes, by question index. */
  picks: Readonly<Record<number, readonly number[]>>;
  phase: QuestionRoundPhase;
  /**
   * The person went on in the Terminal, by the card's row or by typing there.
   * What the dialog holds is then unknown here, so Chat stops sending into it.
   */
  handedToTerminal: boolean;
}

const NEW_ROUND: QuestionRound = { step: 0, picks: {}, phase: 'picking', handedToTerminal: false };

/** Answers can still be changed, and a send can still begin. */
export function isRoundOpen(round: QuestionRound): boolean {
  return round.phase === 'picking' || round.phase === 'failed';
}

interface QuestionRoundStoreState {
  byPromptId: Record<string, QuestionRound>;
  /** The one answer of a one-pick question, replacing any earlier one. */
  setPick: (promptId: string, questionIndex: number, optionIndex: number) => void;
  /** One option of a several-picks question, on or off. */
  togglePick: (promptId: string, questionIndex: number, optionIndex: number) => void;
  goToStep: (promptId: string, step: number) => void;
  handOver: (promptId: string) => void;
  /**
   * Claims the round for one send, and says whether it did. The claim is what
   * makes a double tap send once. `evenIfHanded` is for a question that one
   * tap answers, which stays answerable after a visit to the Terminal.
   */
  beginSend: (promptId: string, options: { evenIfHanded: boolean }) => boolean;
  /** Ends a send. Ignored unless one is running, so a late reply cannot bring back a wiped round. */
  settleSend: (promptId: string, phase: Exclude<QuestionRoundPhase, 'sending'>) => void;
  reset: () => void;
}

/**
 * The picks for a pending agent question, keyed by its prompt id and held
 * outside the card: leaving the session and coming back must return to the
 * same question with the same picks, and must never make a sent one tappable
 * again. It knows nothing about which agent asked or which keys answer it.
 *
 * A prompt id names one tool call and is never reused. In memory only, so an
 * app the OS kills loses the mark on a round that `stopped` or was handed over:
 * the question comes back fresh while the desktop's dialog keeps its toggles.
 * Chat cannot tell, exactly as it cannot see what someone does at the desktop.
 */
export const useQuestionRoundStore = create<QuestionRoundStoreState>((set, get) => {
  function update(promptId: string, change: (round: QuestionRound) => Partial<QuestionRound> | null): void {
    set((state) => {
      const round = selectQuestionRound(state, promptId);
      const changes = change(round);
      if (changes === null) return state;
      return { byPromptId: { ...state.byPromptId, [promptId]: { ...round, ...changes } } };
    });
  }

  function updatePicks(promptId: string, questionIndex: number, nextPicks: (current: readonly number[]) => readonly number[]): void {
    update(promptId, (round) =>
      isRoundOpen(round)
        ? { picks: { ...round.picks, [questionIndex]: nextPicks(round.picks[questionIndex] ?? []) }, phase: 'picking' }
        : null,
    );
  }

  return {
    byPromptId: {},
    setPick: (promptId, questionIndex, optionIndex) => updatePicks(promptId, questionIndex, () => [optionIndex]),
    togglePick: (promptId, questionIndex, optionIndex) =>
      updatePicks(promptId, questionIndex, (current) =>
        current.includes(optionIndex) ? current.filter((picked) => picked !== optionIndex) : [...current, optionIndex],
      ),
    goToStep: (promptId, step) => update(promptId, (round) => (isRoundOpen(round) ? { step, phase: 'picking' } : null)),
    handOver: (promptId) => update(promptId, (round) => (round.handedToTerminal ? null : { handedToTerminal: true })),
    beginSend: (promptId, { evenIfHanded }) => {
      const round = selectQuestionRound(get(), promptId);
      if (!isRoundOpen(round) || (round.handedToTerminal && !evenIfHanded)) return false;
      update(promptId, () => ({ phase: 'sending' }));
      return true;
    },
    settleSend: (promptId, phase) => update(promptId, (round) => (round.phase === 'sending' ? { phase } : null)),
    reset: () => set({ byPromptId: {} }),
  };
});

export function selectQuestionRound(state: Pick<QuestionRoundStoreState, 'byPromptId'>, promptId: string): QuestionRound {
  return state.byPromptId[promptId] ?? NEW_ROUND;
}
