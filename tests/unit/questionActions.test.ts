/**
 * The send behind the question card (task #194), driven without the card: what
 * goes out, how fast, and above all what must never happen twice. The card's
 * own suite covers what each outcome looks like.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CapabilityError, CapabilityTimeoutError } from '@/channel';
import { noteTypedInTerminal, sendQuestionRound } from '@/connection/questionActions';
import { CommandTerminalInputHeldError } from '@/connection/connectionErrors';
import { QUESTION_KEY_GAP_MS, questionRoundKeystrokes } from '@/conversation/promptKeystrokes';
import { useActivityStore } from '@/state/activityStore';
import { selectQuestionRound, useQuestionRoundStore } from '@/state/questionRoundStore';

const answerPermissionPrompt = vi.hoisted(() => vi.fn<(sessionId: string, promptId: string, keystrokes: string) => Promise<void>>());
vi.mock('@/connection/actions', () => ({ answerPermissionPrompt }));
const trackAnalyticsEvent = vi.hoisted(() => vi.fn());
vi.mock('@/analytics/analytics', () => ({ trackAnalyticsEvent }));

const SESSION_ID = 'sess-1';
const PROMPT_ID = 'sess-1:tool-1';
const ONE_PICKS = [{ multiSelect: false }, { multiSelect: false }];
const WITH_SEVERAL_PICKS = [{ multiSelect: false }, { multiSelect: true }];
const LONE_ONE_PICK = [{ multiSelect: false }];
/** Longer than any send here. */
const SEND_DONE_AFTER_MS = 5_000;

function phase(): string {
  return selectQuestionRound(useQuestionRoundStore.getState(), PROMPT_ID).phase;
}

function pickFirstOfEach(questions: readonly unknown[]): void {
  questions.forEach((_question, questionIndex) => useQuestionRoundStore.getState().setPick(PROMPT_ID, questionIndex, 0));
}

beforeEach(() => {
  vi.useFakeTimers();
  answerPermissionPrompt.mockReset();
  answerPermissionPrompt.mockResolvedValue(undefined);
  trackAnalyticsEvent.mockReset();
  useQuestionRoundStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sendQuestionRound', () => {
  it('waits for each key to be accepted, and then for the gap, before the next', async () => {
    pickFirstOfEach(ONE_PICKS);
    let acceptFirstKey: () => void = () => undefined;
    answerPermissionPrompt.mockImplementationOnce(() => new Promise((resolve) => (acceptFirstKey = resolve)));
    void sendQuestionRound(SESSION_ID, PROMPT_ID, ONE_PICKS);

    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(answerPermissionPrompt).toHaveBeenCalledTimes(1);

    acceptFirstKey();
    await vi.advanceTimersByTimeAsync(QUESTION_KEY_GAP_MS - 1);
    expect(answerPermissionPrompt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(answerPermissionPrompt).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(phase()).toBe('sent');
  });

  it('sends once when called twice in the same instant', async () => {
    pickFirstOfEach(LONE_ONE_PICK);
    void sendQuestionRound(SESSION_ID, PROMPT_ID, LONE_ONE_PICK);
    void sendQuestionRound(SESSION_ID, PROMPT_ID, LONE_ONE_PICK);
    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(answerPermissionPrompt).toHaveBeenCalledTimes(1);
    expect(trackAnalyticsEvent.mock.calls).toEqual([['prompt_answered', { kind: 'question' }]]);
  });

  it('keeps a hand-over that arrives while a key is in flight, however that key ends', async () => {
    for (const settle of ['accept', 'refuse'] as const) {
      useQuestionRoundStore.getState().reset();
      answerPermissionPrompt.mockReset();
      let endKey: () => void = () => undefined;
      answerPermissionPrompt.mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            endKey = () => (settle === 'accept' ? resolve() : reject(new CapabilityTimeoutError('answer-permission-prompt')));
          }),
      );
      pickFirstOfEach(ONE_PICKS);
      void sendQuestionRound(SESSION_ID, PROMPT_ID, ONE_PICKS);
      useQuestionRoundStore.getState().handOver(PROMPT_ID);
      endKey();
      await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);

      expect(answerPermissionPrompt, settle).toHaveBeenCalledTimes(1);
      expect(phase(), settle).toBe('sending');
      expect(selectQuestionRound(useQuestionRoundStore.getState(), PROMPT_ID).handedToTerminal, settle).toBe(true);
    }
  });

  /**
   * The last key is the one that submits, so a hand-over while it is out has
   * nothing left to take over: the answers went in. Mutation seen failing:
   * ending the send on ownsRound() after the loop ("expected 'sending' to be
   * 'sent'").
   */
  it('counts a round as sent when the hand-over came during its last key', async () => {
    pickFirstOfEach(WITH_SEVERAL_PICKS);
    const keyCount = questionRoundKeystrokes(WITH_SEVERAL_PICKS, [[0], [0]]).length;
    let acceptKey: () => void = () => undefined;
    answerPermissionPrompt.mockImplementation(() =>
      answerPermissionPrompt.mock.calls.length === keyCount ? new Promise((resolve) => (acceptKey = resolve)) : Promise.resolve(),
    );
    void sendQuestionRound(SESSION_ID, PROMPT_ID, WITH_SEVERAL_PICKS);
    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(answerPermissionPrompt).toHaveBeenCalledTimes(keyCount);
    expect(phase()).toBe('sending');

    useQuestionRoundStore.getState().handOver(PROMPT_ID);
    acceptKey();
    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(phase()).toBe('sent');
    expect(trackAnalyticsEvent.mock.calls).toEqual([['prompt_answered', { kind: 'question' }]]);
  });

  /** Mutation seen failing: dropping the check between the loop and settleSend. */
  it('counts nothing when an unpair wiped the round during its last key', async () => {
    pickFirstOfEach(LONE_ONE_PICK);
    let acceptKey: () => void = () => undefined;
    answerPermissionPrompt.mockImplementationOnce(() => new Promise((resolve) => (acceptKey = resolve)));
    void sendQuestionRound(SESSION_ID, PROMPT_ID, LONE_ONE_PICK);
    useQuestionRoundStore.getState().reset();
    acceptKey();
    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(useQuestionRoundStore.getState().byPromptId).toEqual({});
    expect(trackAnalyticsEvent).not.toHaveBeenCalled();
  });

  it('stops at its next key after an unpair, and brings nothing back', async () => {
    pickFirstOfEach(ONE_PICKS);
    void sendQuestionRound(SESSION_ID, PROMPT_ID, ONE_PICKS);
    useQuestionRoundStore.getState().reset();
    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(answerPermissionPrompt).toHaveBeenCalledTimes(1);
    expect(useQuestionRoundStore.getState().byPromptId).toEqual({});
    expect(trackAnalyticsEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['the terminal held its input', new CommandTerminalInputHeldError()],
    ['the desktop refused it', new CapabilityError('answer-permission-prompt', 'Agent is busy')],
  ])('may repeat a several-picks round when the first key provably did nothing: %s', async (_name, error) => {
    pickFirstOfEach(WITH_SEVERAL_PICKS);
    answerPermissionPrompt.mockRejectedValueOnce(error);
    void sendQuestionRound(SESSION_ID, PROMPT_ID, WITH_SEVERAL_PICKS);
    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(phase()).toBe('failed');
  });

  /**
   * The desktop's prompt moved on between two keys: someone answered there, so
   * there is nothing left to finish in the Terminal. Mutation seen failing: the
   * stale check below the several-picks one in phaseAfterFailure ("expected
   * 'stopped' to be 'answered-elsewhere'").
   */
  it('says the desktop answered when a later key of a several-picks round finds the prompt gone', async () => {
    pickFirstOfEach(WITH_SEVERAL_PICKS);
    answerPermissionPrompt
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new CapabilityError('answer-permission-prompt', 'promptId does not match the currently outstanding prompt'));
    void sendQuestionRound(SESSION_ID, PROMPT_ID, WITH_SEVERAL_PICKS);
    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(answerPermissionPrompt).toHaveBeenCalledTimes(2);
    expect(phase()).toBe('answered-elsewhere');
  });

  it('never repeats a several-picks round after an error it does not know', async () => {
    pickFirstOfEach(WITH_SEVERAL_PICKS);
    answerPermissionPrompt.mockRejectedValueOnce(new Error('something new'));
    void sendQuestionRound(SESSION_ID, PROMPT_ID, WITH_SEVERAL_PICKS);
    await vi.advanceTimersByTimeAsync(SEND_DONE_AFTER_MS);
    expect(phase()).toBe('stopped');
  });
});

describe('noteTypedInTerminal', () => {
  it('hands over the prompt that is waiting in that session, and nothing when none is', () => {
    noteTypedInTerminal(SESSION_ID);
    expect(useQuestionRoundStore.getState().byPromptId).toEqual({});

    useActivityStore.getState().registerSession(SESSION_ID, 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: SESSION_ID,
      taskId: 'task-1',
      payload: { type: 'permission', promptId: PROMPT_ID, pending: true },
    });
    noteTypedInTerminal('another-session');
    expect(useQuestionRoundStore.getState().byPromptId).toEqual({});

    noteTypedInTerminal(SESSION_ID);
    expect(selectQuestionRound(useQuestionRoundStore.getState(), PROMPT_ID).handedToTerminal).toBe(true);
  });
});
