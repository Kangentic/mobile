import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StyleSheet, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import * as Haptics from 'expo-haptics';
import { CapabilityError } from '@/channel';
import { ThemeProvider } from '@/components';
import { useBoardStore } from '@/state/boardStore';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { AskUserQuestionCard } from '@/components/conversation/AskUserQuestionCard';
import { answerPermissionPrompt } from '@/connection/actions';
import type { PendingPromptDescriptor } from '@/conversation/transcriptCells';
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

const questionPrompt: PendingPromptDescriptor = {
  promptId: 'sess-1:tool-9',
  sessionId: 'sess-1',
  toolUseId: 'tool-9',
  toolName: 'AskUserQuestion',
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

  it('sets the multi-select hint in accent ink, not the caution yellow', async () => {
    await renderCard({
      ...questionPrompt,
      input: { questions: [{ question: 'Pick all that apply', multiSelect: true, options: [{ label: 'Option one' }] }] },
    });

    const hintStyle = StyleSheet.flatten(
      screen.getByText('Multi-select question - answer in the Terminal tab for full control').props.style as StyleProp<TextStyle>,
    ) as TextStyle;
    expect(hintStyle.color).toBe(darkTerminalTheme.colors.accent);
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

  it('warns on multi-select but still allows single-select taps', async () => {
    await renderCard({
      ...questionPrompt,
      input: {
        questions: [
          {
            question: 'Pick all that apply',
            multiSelect: true,
            options: [{ label: 'Option one' }, { label: 'Option two' }],
          },
        ],
      },
    });
    expect(screen.getByText('Multi-select question - answer in the Terminal tab for full control')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('ask-option-0-0'));
    expect(mockAnswerPermissionPrompt).toHaveBeenCalledWith('sess-1', 'sess-1:tool-9', '1');
  });

  it('notes when more questions follow', async () => {
    await renderCard({
      ...questionPrompt,
      input: {
        questions: [
          { question: 'First question?', options: [{ label: 'Yes' }] },
          { question: 'Second question?', options: [{ label: 'No' }] },
        ],
      },
    });
    expect(screen.getByText('More questions follow on the desktop after this one')).toBeTruthy();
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
    });
  });
});
