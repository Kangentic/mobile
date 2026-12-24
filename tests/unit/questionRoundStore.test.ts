import { beforeEach, describe, expect, it } from 'vitest';
import { selectQuestionRound, useQuestionRoundStore, type QuestionRound } from '@/state/questionRoundStore';

const PROMPT_ID = 'sess-1:tool-1';

function round(promptId: string = PROMPT_ID): QuestionRound {
  return selectQuestionRound(useQuestionRoundStore.getState(), promptId);
}

beforeEach(() => {
  useQuestionRoundStore.getState().reset();
});

describe('questionRoundStore', () => {
  it('starts every question on the first step with nothing picked', () => {
    expect(round()).toEqual({ step: 0, picks: {}, phase: 'picking', handedToTerminal: false });
  });

  it('replaces a one-pick answer and toggles several-picks ones, per question and per prompt', () => {
    const store = useQuestionRoundStore.getState();
    store.setPick(PROMPT_ID, 0, 1);
    store.setPick(PROMPT_ID, 0, 2);
    store.togglePick(PROMPT_ID, 1, 0);
    store.togglePick(PROMPT_ID, 1, 3);
    store.togglePick(PROMPT_ID, 1, 0);
    expect(round().picks).toEqual({ 0: [2], 1: [3] });
    expect(round('sess-1:tool-2').picks).toEqual({});
  });

  it('gives the send to the first caller only', () => {
    const store = useQuestionRoundStore.getState();
    expect(store.beginSend(PROMPT_ID, { evenIfHanded: false })).toBe(true);
    expect(store.beginSend(PROMPT_ID, { evenIfHanded: false })).toBe(false);
  });

  it.each(['sent', 'stopped', 'answered-elsewhere'] as const)('refuses a send, a pick and a step once %s', (phase) => {
    const store = useQuestionRoundStore.getState();
    store.setPick(PROMPT_ID, 0, 1);
    store.beginSend(PROMPT_ID, { evenIfHanded: false });
    store.settleSend(PROMPT_ID, phase);
    const settled = round();

    expect(store.beginSend(PROMPT_ID, { evenIfHanded: true })).toBe(false);
    store.setPick(PROMPT_ID, 0, 0);
    store.togglePick(PROMPT_ID, 0, 0);
    store.goToStep(PROMPT_ID, 3);
    expect(round()).toEqual(settled);
  });

  it('allows another send after a failure, and drops the failure once an answer changes', () => {
    const store = useQuestionRoundStore.getState();
    store.beginSend(PROMPT_ID, { evenIfHanded: false });
    store.settleSend(PROMPT_ID, 'failed');
    store.setPick(PROMPT_ID, 0, 1);
    expect(round().phase).toBe('picking');
    expect(store.beginSend(PROMPT_ID, { evenIfHanded: false })).toBe(true);
  });

  /** Mutation seen failing: goToStep setting the step without `phase: 'picking'`. */
  it('drops the failure on a change of question, keeping the picks and the hand-over', () => {
    const store = useQuestionRoundStore.getState();
    store.setPick(PROMPT_ID, 0, 1);
    store.beginSend(PROMPT_ID, { evenIfHanded: false });
    store.settleSend(PROMPT_ID, 'failed');
    store.handOver(PROMPT_ID);
    store.goToStep(PROMPT_ID, 1);
    expect(round()).toEqual({ step: 1, picks: { 0: [1] }, phase: 'picking', handedToTerminal: true });
  });

  /** Mutation seen failing: goToStep with no isRoundOpen check. */
  it('keeps the question on screen while a send is running', () => {
    const store = useQuestionRoundStore.getState();
    store.beginSend(PROMPT_ID, { evenIfHanded: false });
    store.goToStep(PROMPT_ID, 1);
    expect(round()).toEqual({ step: 0, picks: {}, phase: 'sending', handedToTerminal: false });
  });

  it('refuses a send once handed to the Terminal, except for a one-tap question', () => {
    const store = useQuestionRoundStore.getState();
    store.handOver(PROMPT_ID);
    expect(store.beginSend(PROMPT_ID, { evenIfHanded: false })).toBe(false);
    expect(store.beginSend(PROMPT_ID, { evenIfHanded: true })).toBe(true);
  });

  it('ignores a send that settles after the store was wiped', () => {
    const store = useQuestionRoundStore.getState();
    store.beginSend(PROMPT_ID, { evenIfHanded: false });
    store.reset();
    store.settleSend(PROMPT_ID, 'sent');
    expect(useQuestionRoundStore.getState().byPromptId).toEqual({});
  });
});
