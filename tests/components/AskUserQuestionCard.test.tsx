import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import * as Haptics from 'expo-haptics';
import { CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError, UnreadableReplyError } from '@/channel';
import { ThemeProvider } from '@/components';
import { useBoardStore } from '@/state/boardStore';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { AskUserQuestionCard } from '@/components/conversation/AskUserQuestionCard';
import { answerPermissionPrompt } from '@/connection/actions';
import { NotConnectedError } from '@/connection/connectionErrors';
import { createQuestionDialog } from '@/devsupport/questionDialog';
import type { PendingPromptDescriptor } from '@/conversation/transcriptCells';
import { useQuestionRoundStore } from '@/state/questionRoundStore';
import { useTerminalUiStore } from '@/state/terminalUiStore';

jest.mock('@/connection/actions', () => ({
  answerPermissionPrompt: jest.fn(),
}));

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn().mockResolvedValue(undefined),
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  selectionAsync: jest.fn().mockResolvedValue(undefined),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));

// Usage analytics' door is a no-op under jest (`__DEV__`), so the call is
// recorded instead (task #173).
const mockTrackAnalyticsEvent = jest.fn();
jest.mock('@/analytics/analytics', () => ({
  trackAnalyticsEvent: (name: string, data: unknown) => mockTrackAnalyticsEvent(name, data),
}));

const mockAnswerPermissionPrompt = jest.mocked(answerPermissionPrompt);
const mockImpactAsync = jest.mocked(Haptics.impactAsync);
const mockSelectionAsync = jest.mocked(Haptics.selectionAsync);

const questionPrompt: PendingPromptDescriptor = {
  promptId: 'sess-1:tool-9',
  sessionId: 'sess-1',
  toolUseId: 'tool-9',
  toolName: 'AskUserQuestion',
  agentName: 'Claude Code',
  input: {
    questions: [
      {
        question: 'Which approach should I take?',
        header: 'Approach',
        multiSelect: false,
        options: [
          { label: 'Refactor in place', description: 'Smaller diff' },
          { label: 'Rewrite the module' },
        ],
      },
    ],
  },
  options: null,
};

async function renderCard(prompt: PendingPromptDescriptor = questionPrompt): Promise<void> {
  await render(
    <ThemeProvider>
      <AskUserQuestionCard sessionId="sess-1" prompt={prompt} />
    </ThemeProvider>,
  );
}

/**
 * The header Badge carries no testID (see Badge.tsx's `align` prop doc,
 * which names this card as the reason the default shrink-wraps), so it is
 * reached through its label text, walking up to the nearest ancestor that
 * sets `alignSelf` - Badge's own root View is the only node in this subtree
 * that does.
 */
function headerBadgeAlignSelf(labelText: string): string | undefined {
  let ancestor = screen.getByText(labelText).parent;
  while (ancestor !== null) {
    const flattenedStyle = StyleSheet.flatten(ancestor.props.style);
    if (flattenedStyle?.alignSelf !== undefined) {
      return flattenedStyle.alignSelf;
    }
    ancestor = ancestor.parent;
  }
  return undefined;
}

describe('AskUserQuestionCard', () => {
  beforeEach(() => {
    mockAnswerPermissionPrompt.mockReset();
    mockAnswerPermissionPrompt.mockResolvedValue(undefined);
    mockImpactAsync.mockClear();
    mockTrackAnalyticsEvent.mockClear();
    useTerminalUiStore.setState({ requestedModeBySessionId: {}, focusKeyboardRequestBySessionId: {} });
    useQuestionRoundStore.getState().reset();
  });

  /**
   * `prompt_answered` (task #173): counted as a question once the desktop
   * accepted the answer, and still as a question when the card falls back to
   * the permission card's buttons, because the kind is the transcript cell's.
   */
  it('counts an answered question as a question, with no answer text', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('ask-option-0-1'));
    await waitFor(() => expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1));
    expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('prompt_answered', { kind: 'question' });
    expect(JSON.stringify(mockTrackAnalyticsEvent.mock.calls)).not.toContain('Rewrite');
  });

  it('counts a question answered through the fallback card as a question', async () => {
    await renderCard({ ...questionPrompt, input: { unexpected: 'shape' } });
    await fireEvent.press(screen.getByTestId('permission-approve'));
    await waitFor(() => expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('prompt_answered', { kind: 'question' }));
  });

  it('renders the first question with its header and options', async () => {
    await renderCard();
    expect(screen.getByText('Approach')).toBeTruthy();
    expect(screen.getByText('Which approach should I take?')).toBeTruthy();
    expect(screen.getByText('Refactor in place')).toBeTruthy();
    expect(screen.getByText('Smaller diff')).toBeTruthy();
    expect(screen.getByText('Rewrite the module')).toBeTruthy();
  });

  // THE REGRESSION GUARD: this card is the motivating case named in Badge's
  // `align` prop doc for keeping the default at `start`. The header Badge
  // sits directly in a Stack, whose cross axis is horizontal and whose
  // default `alignItems` is `stretch`, so the pill only hugs its own label
  // because Badge sets `alignSelf` itself. Drop that (the tempting way to
  // "fix" the Changes tab's top-pinned badge) and this header stretches to
  // the full card width. A default of `center` would not stretch it, but it
  // would still be wrong here, so the assertion pins the exact value.
  it('keeps the question header badge shrink-wrapped in its Stack', async () => {
    await renderCard();
    expect(headerBadgeAlignSelf('Approach')).toBe('flex-start');
  });

  /**
   * Regression cover for task #113 (H1): the card asked for the user's answer
   * in the caution yellow while the permission card, which asks for the same
   * thing, wore the amber frame. Both are "needs you" now, so both take
   * accentMuted for the frame; the yellow is for warnings only.
   */
  it('frames the card in the attention amber, as the permission card does', async () => {
    await renderCard();

    const cardFrame = StyleSheet.flatten(screen.getByTestId('ask-user-question-card').props.style as StyleProp<ViewStyle>) as ViewStyle;
    expect(cardFrame.borderColor).toBe(darkTerminalTheme.colors.accentMuted);
    expect(cardFrame.borderColor).not.toBe(darkTerminalTheme.colors.warning);
  });

  it('sends the digit keystroke for the tapped option', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('ask-option-0-1'));
    expect(mockAnswerPermissionPrompt).toHaveBeenCalledWith('sess-1', 'sess-1:tool-9', '2');
  });

  it('fires the promptAnswered haptic when an option is tapped', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('ask-option-0-0'));
    expect(mockImpactAsync).toHaveBeenCalledTimes(1);
    expect(mockImpactAsync).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
  });

  it('falls back to the generic permission card on malformed input', async () => {
    await renderCard({ ...questionPrompt, input: { unexpected: 'shape' } });
    expect(screen.getByText('Permission requested')).toBeTruthy();
    expect(screen.getByTestId('permission-approve')).toBeTruthy();
  });

  it('"Type your own answer..." flips the lens and requests keyboard focus, sending no keystrokes', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('ask-answer-in-terminal'));

    expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBe('terminal');
    expect(useTerminalUiStore.getState().focusKeyboardRequestBySessionId['sess-1']).toBe(true);
    // The invariant: free text is NEVER sent as a keystroke into the
    // numbered select.
    expect(mockAnswerPermissionPrompt).not.toHaveBeenCalled();
  });

  /** Protocol 0.33.0: a narrowed phone sees the question, dimmed and inert where it may not act (design A). */
  describe('a phone narrowed by the desktop', () => {
    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    function expectDimmedAndInert(testID: string): void {
      const control = screen.getByTestId(testID);
      expect(control.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      expect((StyleSheet.flatten(control.props.style as StyleProp<ViewStyle>) as ViewStyle).opacity).toBe(0.4);
    }

    it('dims every option row without answer-permission-prompt, and a press sends nothing', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream', 'interactive-terminal'] });
      await renderCard();

      expectDimmedAndInert('ask-option-0-0');
      expectDimmedAndInert('ask-option-0-1');
      await fireEvent.press(screen.getByTestId('ask-option-0-0'));
      expect(mockAnswerPermissionPrompt).not.toHaveBeenCalled();
    });

    it('dims "Type your own answer" without interactive-terminal, and a press does not flip the lens', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream', 'answer-permission-prompt'] });
      await renderCard();

      expectDimmedAndInert('ask-answer-in-terminal');
      await fireEvent.press(screen.getByTestId('ask-answer-in-terminal'));
      expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBeUndefined();
      expect(screen.getByTestId('ask-option-0-0').props.accessibilityState.disabled).toBe(false);
    });

    it('shows no error line when the desktop refuses the answer as not-granted', async () => {
      mockAnswerPermissionPrompt.mockRejectedValue(new CapabilityError('answer-permission-prompt', 'This phone may not do that', 'not-granted'));
      await renderCard();

      await fireEvent.press(screen.getByTestId('ask-option-0-0'));
      await waitFor(() => expect(mockAnswerPermissionPrompt).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByTestId('ask-option-0-0').props.accessibilityState.disabled).toBe(false));
      expect(screen.queryByText('This phone may not do that')).toBeNull();
      // Mutation seen failing: phaseAfterFailure returning 'failed' for this refusal.
      expect(screen.queryByText('Could not send. Try again.')).toBeNull();
    });

    it('dims "Finish in terminal" without interactive-terminal, and a press does not flip the lens', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream', 'answer-permission-prompt'] });
      // An agent whose dialog the keys were not tested on, so the button shows at once.
      await renderCard({ ...questionPrompt, agentName: 'Kimi Code' });

      // Mutation seen failing: the button without its `dimmed` prop.
      expectDimmedAndInert('ask-finish-in-terminal');
      await fireEvent.press(screen.getByTestId('ask-finish-in-terminal'));
      expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBeUndefined();
    });
  });
});

/** What `/questions` asks in the mock: the most one call may hold, with a several-picks question third. */
const ROUND_QUESTIONS = [
  { question: 'Where should the test live?', header: 'Test tier', multiSelect: false, options: [{ label: 'Unit' }, { label: 'Component' }] },
  { question: 'Where should sign-in go?', header: 'Fallback', multiSelect: false, options: [{ label: 'Dashboard' }, { label: 'Account home' }] },
  {
    question: 'Which browsers?',
    header: 'Browsers',
    multiSelect: true,
    options: [{ label: 'Chrome' }, { label: 'Safari' }, { label: 'Firefox' }],
  },
  { question: 'How should it ship?', header: 'Rollout', multiSelect: false, options: [{ label: 'Next release' }, { label: 'Hotfix' }] },
];
const ONE_PICK_QUESTIONS = [ROUND_QUESTIONS[0], ROUND_QUESTIONS[1]];
const LONE_SEVERAL_PICKS = [ROUND_QUESTIONS[2]];

function promptAsking(questions: typeof ROUND_QUESTIONS): PendingPromptDescriptor {
  return { ...questionPrompt, input: { questions } };
}

const LEFT = '\u001b[D';
const RIGHT = '\u001b[C';

/**
 * Several questions in one call (task #194). The card used to draw only the
 * first and lock once it was answered, so the rest could be answered at the
 * desktop alone. These run the real store and the real send over a mocked verb.
 */
describe('AskUserQuestionCard, answering a whole round', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockAnswerPermissionPrompt.mockReset();
    mockAnswerPermissionPrompt.mockResolvedValue(undefined);
    mockImpactAsync.mockClear();
    mockSelectionAsync.mockClear();
    mockTrackAnalyticsEvent.mockClear();
    useTerminalUiStore.setState({ requestedModeBySessionId: {}, focusKeyboardRequestBySessionId: {} });
    useQuestionRoundStore.getState().reset();
  });

  afterEach(async () => {
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
    });
    jest.useRealTimers();
  });

  /** Past the 300 ms in which a tap after a question change is ignored. */
  async function letQuestionSettle(): Promise<void> {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(300);
    });
  }

  /** Long enough for every key of the longest round, at 100 ms apart. */
  async function letSendFinish(): Promise<void> {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3_000);
    });
  }

  async function press(testID: string): Promise<void> {
    await fireEvent.press(screen.getByTestId(testID));
    await letQuestionSettle();
  }

  /** Unit, Account home, Chrome and Firefox, then Next release; stops short of Send. */
  async function answerRound(): Promise<void> {
    await press('ask-option-0-0');
    await press('ask-option-1-1');
    await press('ask-option-2-0');
    await press('ask-option-2-2');
    await press('ask-next');
    await press('ask-option-3-0');
  }

  function keysSent(): string[] {
    return mockAnswerPermissionPrompt.mock.calls.map(([, , keystrokes]) => keystrokes);
  }

  function isDisabled(testID: string): boolean {
    return screen.getByTestId(testID).props.accessibilityState.disabled === true;
  }

  function isChecked(testID: string): boolean {
    return screen.getByTestId(testID).props.accessibilityState.checked === true;
  }

  function styleOf(testID: string): ViewStyle {
    return StyleSheet.flatten(screen.getByTestId(testID).props.style as StyleProp<ViewStyle>) as ViewStyle;
  }

  it('answers every question, and sends nothing before Send', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    expect(screen.getByText('1 of 4')).toBeTruthy();
    await answerRound();

    expect(screen.getByText('How should it ship?')).toBeTruthy();
    expect(screen.getByText('4 of 4')).toBeTruthy();
    expect(mockAnswerPermissionPrompt).not.toHaveBeenCalled();

    await press('ask-send');
    await letSendFinish();

    // Judged by the dialog the keys go into, not by the keys themselves.
    const dialog = createQuestionDialog(ROUND_QUESTIONS);
    keysSent().forEach((keystrokes) => dialog.write(keystrokes));
    expect(dialog.submittedAnswers()).toEqual([['Unit'], ['Account home'], ['Chrome', 'Firefox'], ['Next release']]);
    expect(mockAnswerPermissionPrompt.mock.calls.every(([sessionId, promptId]) => sessionId === 'sess-1' && promptId === 'sess-1:tool-9')).toBe(true);
    expect(screen.getByText('Sent')).toBeTruthy();
  });

  it('comes back to the same question with the same picks after leaving the session', async () => {
    const prompt = promptAsking(ROUND_QUESTIONS);
    await renderCard(prompt);
    await press('ask-option-0-1');
    await press('ask-option-1-0');
    await press('ask-option-2-1');

    await screen.unmount();
    await renderCard(prompt);

    expect(screen.getByText('3 of 4')).toBeTruthy();
    expect(isChecked('ask-option-2-1')).toBe(true);
    await press('ask-back');
    expect(isChecked('ask-option-1-0')).toBe(true);
  });

  it('cannot send again after leaving and returning, during a send or after one', async () => {
    const prompt = promptAsking(ROUND_QUESTIONS);
    await renderCard(prompt);
    await answerRound();
    await fireEvent.press(screen.getByTestId('ask-send'));
    expect(screen.getByText('Sending...')).toBeTruthy();

    await screen.unmount();
    await renderCard(prompt);
    expect(isDisabled('ask-send')).toBe(true);
    await fireEvent.press(screen.getByTestId('ask-send'));
    await letSendFinish();
    const keysOfOneSend = keysSent().length;

    await screen.unmount();
    await renderCard(prompt);
    expect(screen.getByText('Sent')).toBeTruthy();
    expect(isDisabled('ask-send')).toBe(true);
    expect(isDisabled('ask-back')).toBe(true);
    await fireEvent.press(screen.getByTestId('ask-send'));
    await letSendFinish();

    expect(keysSent()).toHaveLength(keysOfOneSend);
    expect(keysSent().filter((keystrokes) => keystrokes === LEFT)).toHaveLength(ROUND_QUESTIONS.length);
  });

  it('sends once on a double tap of Send', async () => {
    await renderCard(promptAsking(ONE_PICK_QUESTIONS));
    await press('ask-option-0-0');
    await press('ask-option-1-1');
    await fireEvent.press(screen.getByTestId('ask-send'));
    await fireEvent.press(screen.getByTestId('ask-send'));
    await letSendFinish();

    expect(keysSent()).toEqual([LEFT, LEFT, '1', '2', '1']);
    expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
  });

  it('counts one answered prompt for the whole round', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    await answerRound();
    await press('ask-send');
    await letSendFinish();
    expect(mockTrackAnalyticsEvent.mock.calls).toEqual([['prompt_answered', { kind: 'question' }]]);
  });

  it('ignores the second half of a double tap that would answer the next question unseen', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    await fireEvent.press(screen.getByTestId('ask-option-0-0'));
    expect(screen.getByText('2 of 4')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('ask-option-1-0'));
    expect(screen.getByText('2 of 4')).toBeTruthy();
    expect(isChecked('ask-option-1-0')).toBe(false);

    await fireEvent.press(screen.getByTestId('ask-back'));
    expect(screen.getByText('2 of 4')).toBeTruthy();

    await letQuestionSettle();
    await fireEvent.press(screen.getByTestId('ask-option-1-0'));
    expect(screen.getByText('3 of 4')).toBeTruthy();
  });

  /**
   * The rows below the options move up when the next question is shorter, and a
   * hand-over cannot be taken back. Mutation seen failing: calling openTerminal
   * with no changeGuard check.
   */
  it('ignores the second half of a double tap that would hand the round to the Terminal', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    await fireEvent.press(screen.getByTestId('ask-option-0-0'));
    await fireEvent.press(screen.getByTestId('ask-answer-in-terminal'));
    expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBeUndefined();
    expect(screen.queryByTestId('ask-finish-in-terminal')).toBeNull();

    await letQuestionSettle();
    await fireEvent.press(screen.getByTestId('ask-answer-in-terminal'));
    expect(screen.getByTestId('ask-finish-in-terminal')).toBeTruthy();
  });

  it('ignores a double tap on Next that would land on Send', async () => {
    const questions = [ROUND_QUESTIONS[2], ROUND_QUESTIONS[0]];
    await renderCard(promptAsking(questions));
    await press('ask-option-0-0');
    await press('ask-next');
    await press('ask-option-1-0');
    await press('ask-back');
    await fireEvent.press(screen.getByTestId('ask-next'));
    await fireEvent.press(screen.getByTestId('ask-send'));
    await letSendFinish();
    expect(mockAnswerPermissionPrompt).not.toHaveBeenCalled();
  });

  /** Mutation seen failing: Next calling goToStep with no changeGuard check. */
  it('ignores a double tap on Next that would skip a question', async () => {
    const otherSeveralPicks = { ...ROUND_QUESTIONS[2], question: 'Which devices?', header: 'Devices' };
    await renderCard(promptAsking([ROUND_QUESTIONS[2], otherSeveralPicks, ROUND_QUESTIONS[0]]));
    await press('ask-option-0-0');
    await press('ask-next');
    await press('ask-option-1-0');
    await press('ask-back');

    // Both questions have a pick, so Next is live again the moment the first tap lands.
    await fireEvent.press(screen.getByTestId('ask-next'));
    await fireEvent.press(screen.getByTestId('ask-next'));
    expect(screen.getByText('2 of 3')).toBeTruthy();
  });

  it('sends a changed answer rather than the first one', async () => {
    await renderCard(promptAsking(ONE_PICK_QUESTIONS));
    await press('ask-option-0-0');
    await press('ask-back');
    expect(isChecked('ask-option-0-0')).toBe(true);
    await press('ask-option-0-1');
    expect(screen.getByText('2 of 2')).toBeTruthy();
    await press('ask-option-1-0');
    await press('ask-send');
    await letSendFinish();
    expect(keysSent()).toEqual([LEFT, LEFT, '2', '1', '1']);
  });

  it('offers Next on a one-pick question only once Back has returned to it', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    expect(screen.queryByTestId('ask-next')).toBeNull();
    expect(screen.queryByTestId('ask-back')).toBeNull();
    await press('ask-option-0-0');
    expect(screen.queryByTestId('ask-next')).toBeNull();
    await press('ask-back');
    await press('ask-next');
    expect(screen.getByText('2 of 4')).toBeTruthy();
  });

  it('holds Next on a several-picks question, and Send on the last one, until there is a pick', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    await press('ask-option-0-0');
    await press('ask-option-1-0');
    expect(isDisabled('ask-next')).toBe(true);
    await press('ask-option-2-1');
    expect(isDisabled('ask-next')).toBe(false);
    await press('ask-option-2-1');
    expect(isDisabled('ask-next')).toBe(true);
    await press('ask-option-2-1');
    await press('ask-next');
    expect(isDisabled('ask-send')).toBe(true);
    await press('ask-option-3-1');
    expect(isDisabled('ask-send')).toBe(false);
  });

  /** The owner's change on 2026-12-24: the same width, and a Back with some weight. */
  it('gives Back and Next half the row each, and Back the tinted look', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    await press('ask-option-0-0');
    // Back alone still holds its own half, so it does not move between questions.
    expect(styleOf('ask-back-half').flex).toBe(1);
    expect(styleOf('ask-forward-half').flex).toBe(1);
    expect(styleOf('ask-back').backgroundColor).toBe(darkTerminalTheme.colors.accentSubtle);
    expect(styleOf('ask-back').borderColor).toBe(darkTerminalTheme.colors.accentMuted);
  });

  it('marks one-pick options as radios and several-picks options as checkboxes', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    expect(screen.getByTestId('ask-option-0-0').props.accessibilityRole).toBe('radio');
    await press('ask-option-0-0');
    await press('ask-option-1-0');
    expect(screen.getByTestId('ask-option-2-0').props.accessibilityRole).toBe('checkbox');
  });

  /** Mutations seen failing: either `modeToggled` call in pickOption removed. */
  it('ticks lightly on a pick and heavily on Send', async () => {
    await renderCard(promptAsking([ROUND_QUESTIONS[0], ROUND_QUESTIONS[2]]));
    await press('ask-option-0-0');
    expect(mockSelectionAsync).toHaveBeenCalledTimes(1);
    // Several picks: on, off and on again each tick.
    await press('ask-option-1-0');
    expect(mockSelectionAsync).toHaveBeenCalledTimes(2);
    await press('ask-option-1-0');
    expect(mockSelectionAsync).toHaveBeenCalledTimes(3);
    await press('ask-option-1-0');
    expect(mockSelectionAsync).toHaveBeenCalledTimes(4);
    expect(mockImpactAsync).not.toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
    await press('ask-send');
    expect(mockImpactAsync).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
  });

  describe('a lone question that takes several picks', () => {
    it('sends every pick', async () => {
      await renderCard(promptAsking(LONE_SEVERAL_PICKS));
      expect(screen.queryByTestId('ask-step-count')).toBeNull();
      await press('ask-option-0-2');
      await press('ask-option-0-0');
      await press('ask-send');
      await letSendFinish();

      const dialog = createQuestionDialog(LONE_SEVERAL_PICKS);
      keysSent().forEach((keystrokes) => dialog.write(keystrokes));
      expect(dialog.submittedAnswers()).toEqual([['Chrome', 'Firefox']]);
    });

    it('goes to the Terminal once handed over', async () => {
      await renderCard(promptAsking(LONE_SEVERAL_PICKS));
      await press('ask-option-0-0');
      await press('ask-answer-in-terminal');
      expect(screen.queryByTestId('ask-send')).toBeNull();
      expect(isDisabled('ask-option-0-0')).toBe(true);
      expect(isChecked('ask-option-0-0')).toBe(true);
      expect(screen.getByTestId('ask-finish-in-terminal')).toBeTruthy();
    });
  });

  describe('a lone question with one answer', () => {
    it('sends on the tap, with no Send button and no mark', async () => {
      await renderCard();
      expect(screen.queryByTestId('ask-send')).toBeNull();
      expect(screen.getByTestId('ask-option-0-0').props.accessibilityRole).toBe('button');
      await fireEvent.press(screen.getByTestId('ask-option-0-1'));
      await fireEvent.press(screen.getByTestId('ask-option-0-1'));
      await letSendFinish();
      expect(keysSent()).toEqual(['2']);
      expect(styleOf('ask-option-0-1').opacity).toBe(1);
      expect(styleOf('ask-option-0-0').opacity).toBe(0.5);
    });

    it('stays answerable after a visit to the Terminal, with a key typed there or not', async () => {
      await renderCard();
      await press('ask-answer-in-terminal');
      // What a key typed in the Terminal does (noteTypedInTerminal).
      await act(async () => {
        useQuestionRoundStore.getState().handOver('sess-1:tool-9');
      });
      expect(screen.queryByTestId('ask-finish-in-terminal')).toBeNull();
      await press('ask-option-0-0');
      expect(keysSent()).toEqual(['1']);
    });

    it('can be tapped again after a failure', async () => {
      mockAnswerPermissionPrompt.mockRejectedValueOnce(new CapabilityTimeoutError('answer-permission-prompt'));
      await renderCard();
      await press('ask-option-0-0');
      expect(screen.getByText('Could not send. Try again.')).toBeTruthy();
      await press('ask-option-0-1');
      expect(keysSent()).toEqual(['1', '2']);
      expect(screen.queryByText('Could not send. Try again.')).toBeNull();
    });
  });

  describe('taking it to the Terminal', () => {
    it('opens it from an open round and leaves nothing half sent', async () => {
      await renderCard(promptAsking(ROUND_QUESTIONS));
      await press('ask-option-0-0');
      await press('ask-answer-in-terminal');

      expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBe('terminal');
      expect(useTerminalUiStore.getState().focusKeyboardRequestBySessionId['sess-1']).toBe(true);
      expect(mockAnswerPermissionPrompt).not.toHaveBeenCalled();
      expect(screen.queryByTestId('ask-back')).toBeNull();
      expect(isDisabled('ask-option-1-0')).toBe(true);
    });

    it('stops a send in progress before its next key', async () => {
      await renderCard(promptAsking(ROUND_QUESTIONS));
      await answerRound();
      await fireEvent.press(screen.getByTestId('ask-send'));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(250);
      });
      const keysBefore = keysSent().length;
      expect(keysBefore).toBeGreaterThan(0);

      await fireEvent.press(screen.getByTestId('ask-answer-in-terminal'));
      await letSendFinish();

      expect(keysSent()).toHaveLength(keysBefore);
      expect(screen.getByTestId('ask-finish-in-terminal')).toBeTruthy();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('stays open after the answers were sent', async () => {
      await renderCard(promptAsking(ONE_PICK_QUESTIONS));
      await press('ask-option-0-0');
      await press('ask-option-1-0');
      await press('ask-send');
      await letSendFinish();
      await press('ask-answer-in-terminal');
      expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBe('terminal');
      expect(screen.getByText('Sent')).toBeTruthy();
    });
  });

  /**
   * Kimi Code names its question tool `AskUserQuestion` too, and its dialog
   * takes the same keys differently: Left on the first question wraps to the
   * Submit tab, so a round's first digit would answer question 2.
   */
  describe('an agent whose dialog the keys were not tested against', () => {
    const shapes: [string, typeof ROUND_QUESTIONS][] = [
      ['a round', ROUND_QUESTIONS],
      ['a lone question', [ROUND_QUESTIONS[0]]],
      ['a lone several-picks question', LONE_SEVERAL_PICKS],
    ];

    it.each(shapes)('types nothing for %s, and offers the Terminal', async (_shape, questions) => {
      for (const agentName of ['Kimi Code', null]) {
        await renderCard({ ...promptAsking(questions), agentName });
        expect(screen.getByText(questions[0].question)).toBeTruthy();
        expect(isDisabled('ask-option-0-0')).toBe(true);
        await press('ask-option-0-0');
        await letSendFinish();
        expect(mockAnswerPermissionPrompt).not.toHaveBeenCalled();
        expect(screen.queryByTestId('ask-send')).toBeNull();
        expect(screen.queryByTestId('ask-next')).toBeNull();

        await press('ask-finish-in-terminal');
        expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBe('terminal');
        await screen.unmount();
        useQuestionRoundStore.getState().reset();
        useTerminalUiStore.setState({ requestedModeBySessionId: {} });
      }
    });
  });

  describe('when a send fails', () => {
    const NOT_GRANTED = new CapabilityError('answer-permission-prompt', 'This phone may not do that', 'not-granted');
    const STALE = new CapabilityError('answer-permission-prompt', 'promptId does not match the currently outstanding prompt');

    async function failAtKey(questions: typeof ROUND_QUESTIONS, keyNumber: number, error: Error): Promise<void> {
      let keyCount = 0;
      mockAnswerPermissionPrompt.mockImplementation(async () => {
        keyCount += 1;
        if (keyCount === keyNumber) throw error;
      });
      await renderCard(promptAsking(questions));
      if (questions === ROUND_QUESTIONS) {
        await answerRound();
      } else {
        await press('ask-option-0-0');
        await press('ask-option-1-1');
      }
      await press('ask-send');
      await letSendFinish();
    }

    it('sends a one-pick round again from the start, since each answer overwrites', async () => {
      await failAtKey(ONE_PICK_QUESTIONS, 4, new CapabilityTimeoutError('answer-permission-prompt'));
      expect(screen.getByText('Could not send. Try again.')).toBeTruthy();
      mockAnswerPermissionPrompt.mockClear();
      await press('ask-send');
      await letSendFinish();
      expect(keysSent()).toEqual([LEFT, LEFT, '1', '2', '1']);
      expect(screen.getByText('Sent')).toBeTruthy();
    });

    it.each([
      ['a timeout', new CapabilityTimeoutError('answer-permission-prompt')],
      ['a dropped connection', new ChannelDisconnectedError('closed')],
      ['a reply it could not read', new UnreadableReplyError('answer-permission-prompt', 'bad payload')],
    ])('never repeats a several-picks round after %s on its first key', async (_name, error) => {
      await failAtKey(ROUND_QUESTIONS, 1, error);
      expect(screen.getByText('Only part of it was sent.')).toBeTruthy();
      expect(screen.queryByTestId('ask-send')).toBeNull();
      await press('ask-finish-in-terminal');
      expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBe('terminal');
      expect(keysSent()).toHaveLength(1);
    });

    it('never repeats a several-picks round once a key went in, whatever stopped it', async () => {
      await failAtKey(ROUND_QUESTIONS, 3, new NotConnectedError());
      expect(screen.getByText('Only part of it was sent.')).toBeTruthy();
      expect(screen.queryByTestId('ask-send')).toBeNull();
    });

    /** Mutations seen failing: keepPicksLit without its `stopped` case, and without `!handedOver`. */
    it('keeps what went out lit on a stopped round, until it is handed to the Terminal', async () => {
      await failAtKey(ROUND_QUESTIONS, 3, new NotConnectedError());
      expect(isDisabled('ask-option-3-0')).toBe(true);
      expect(styleOf('ask-option-3-0').opacity).toBe(1);
      expect(styleOf('ask-option-3-1').opacity).toBe(0.5);

      await press('ask-finish-in-terminal');
      expect(styleOf('ask-option-3-0').opacity).toBe(0.5);
    });

    it('may repeat a several-picks round when its first key never left', async () => {
      await failAtKey(ROUND_QUESTIONS, 1, new NotConnectedError());
      expect(screen.getByText('Could not send. Try again.')).toBeTruthy();
      expect(isDisabled('ask-send')).toBe(false);
      expect(keysSent().filter((keystrokes) => keystrokes === RIGHT)).toHaveLength(0);
    });

    /** Mutation seen failing: showing the failed line whatever `handedOver` is. */
    it('no longer says to try again once the round is in the Terminal, where there is no Send', async () => {
      await failAtKey(ONE_PICK_QUESTIONS, 1, new NotConnectedError());
      expect(screen.getByText('Could not send. Try again.')).toBeTruthy();
      await press('ask-answer-in-terminal');
      expect(screen.getByTestId('ask-finish-in-terminal')).toBeTruthy();
      expect(screen.queryByText('Could not send. Try again.')).toBeNull();
    });

    it('says the desktop answered it, and turns everything off', async () => {
      await failAtKey(ONE_PICK_QUESTIONS, 1, STALE);
      expect(screen.getByText('Already answered on the desktop')).toBeTruthy();
      expect(isDisabled('ask-option-1-0')).toBe(true);
      expect(isDisabled('ask-answer-in-terminal')).toBe(true);
      expect(screen.queryByTestId('ask-send')).toBeNull();
    });

    it('says nothing when the phone was narrowed a moment before the tap', async () => {
      await failAtKey(ROUND_QUESTIONS, 1, NOT_GRANTED);
      expect(screen.queryByText('Could not send. Try again.')).toBeNull();
      expect(screen.queryByText('This phone may not do that')).toBeNull();
      expect(isDisabled('ask-send')).toBe(false);
    });
  });

  it('shows a phone that may not answer the first question, dimmed, with no buttons', async () => {
    await renderCard(promptAsking(ROUND_QUESTIONS));
    await press('ask-option-0-0');
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream', 'interactive-terminal'] });
    });
    expect(screen.getByText('1 of 4')).toBeTruthy();
    expect(styleOf('ask-option-0-1').opacity).toBe(0.4);
    expect(screen.queryByTestId('ask-back')).toBeNull();
    expect(screen.queryByTestId('ask-next')).toBeNull();
  });
});
