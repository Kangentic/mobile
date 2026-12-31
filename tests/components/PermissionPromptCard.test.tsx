import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { CapabilityVerb } from '@kangentic/protocol';
import * as Haptics from 'expo-haptics';
import { CapabilityError, ChannelDisconnectedError } from '@/channel';
import { ThemeProvider } from '@/components';
import { useBoardStore } from '@/state/boardStore';
import { PermissionPromptCard } from '@/components/conversation/PermissionPromptCard';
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

const bashPrompt: PendingPromptDescriptor = {
  promptId: 'sess-1:tool-1',
  sessionId: 'sess-1',
  toolUseId: 'tool-1',
  toolName: 'Bash',
  agentName: 'Claude Code',
  input: { command: 'npm run lint\nnpm run test:unit' },
  options: null,
};

async function renderCard(prompt: PendingPromptDescriptor = bashPrompt): Promise<void> {
  await render(
    <ThemeProvider>
      <PermissionPromptCard sessionId="sess-1" prompt={prompt} />
    </ThemeProvider>,
  );
}

describe('PermissionPromptCard', () => {
  beforeEach(() => {
    mockAnswerPermissionPrompt.mockReset();
    mockAnswerPermissionPrompt.mockResolvedValue(undefined);
    mockImpactAsync.mockClear();
    mockTrackAnalyticsEvent.mockClear();
    useTerminalUiStore.setState({ requestedModeBySessionId: {}, focusKeyboardRequestBySessionId: {} });
  });

  /**
   * `prompt_answered` (task #173): counted only once the desktop accepted the
   * answer, as a permission, and never with the tool, command or keystrokes.
   */
  describe('usage analytics', () => {
    it('counts an accepted answer as a permission, with nothing else', async () => {
      await renderCard();
      await fireEvent.press(screen.getByTestId('permission-approve'));
      await waitFor(() => expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1));
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('prompt_answered', { kind: 'permission' });
      expect(JSON.stringify(mockTrackAnalyticsEvent.mock.calls)).not.toMatch(/Bash|npm/);
    });

    it('counts nothing when the answer fails', async () => {
      mockAnswerPermissionPrompt.mockRejectedValue(new ChannelDisconnectedError('Relay socket closed (1006)'));
      await renderCard();
      await fireEvent.press(screen.getByTestId('permission-approve'));
      await waitFor(() => expect(screen.getByText('Could not send. Try again.')).toBeTruthy());
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('counts nothing when the prompt was already answered on the desktop', async () => {
      mockAnswerPermissionPrompt.mockRejectedValue(new Error('No permission prompt is pending'));
      await renderCard();
      await fireEvent.press(screen.getByTestId('permission-deny'));
      await waitFor(() => expect(screen.getByText('Already answered on the desktop')).toBeTruthy());
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });
  });

  it('renders the full Bash command being approved', async () => {
    await renderCard();
    expect(screen.getByText('Permission requested')).toBeTruthy();
    expect(screen.getByText('Bash')).toBeTruthy();
    expect(screen.getByText('npm run lint\nnpm run test:unit')).toBeTruthy();
  });

  /**
   * Live on a Pixel against a real desktop: an AskUserQuestion ("1 Red /
   * 2 Blue / 3 Type something") reaches the phone in exactly this shape -
   * no tool_use in the transcript yet (the agent blocks at a pre-execution
   * gate) and no published option labels. The card used to claim
   * "Permission requested" and offer Approve, whose '1\r' would have
   * silently selected "Red". An unidentified prompt must not offer a
   * grant-shaped action.
   */
  it('offers no blind action when the prompt kind is unknown - only the terminal', async () => {
    await renderCard({ ...bashPrompt, toolUseId: null, toolName: null, input: null, options: null });

    // Approve would send '1\r' and could answer "Red" to a question.
    expect(screen.queryByTestId('permission-approve')).toBeNull();
    // Dismissing is equally blind: it might cancel something the user would
    // have accepted. Neither belongs on a prompt the app cannot describe.
    expect(screen.queryByTestId('permission-deny')).toBeNull();
    expect(screen.queryByText('Permission requested')).toBeNull();
    expect(screen.getByText('The agent needs you')).toBeTruthy();
    expect(screen.getByText('Open in terminal')).toBeTruthy();
  });


  it('approve answers with the approve keystrokes', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    expect(mockAnswerPermissionPrompt).toHaveBeenCalledWith('sess-1', 'sess-1:tool-1', '1\r');
  });

  it('deny answers with escape', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-deny'));
    expect(mockAnswerPermissionPrompt).toHaveBeenCalledWith('sess-1', 'sess-1:tool-1', '\u001b');
  });

  /**
   * `answering` is shared lifecycle state in usePromptAnswer, set by EITHER
   * action. Keying the Approve label off it alone meant a user who tapped
   * Deny watched the card say "Approving..." - wrong in the one direction a
   * permission UI must never be wrong in. Observed on a Pixel against a live
   * desktop, 2026-09-13, while the desktop had already rejected the write.
   */
  it('shows the in-flight label on the button that was actually pressed', async () => {
    mockAnswerPermissionPrompt.mockReturnValue(new Promise<void>(() => undefined));
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-deny'));
    expect(screen.queryByText('Approving...')).toBeNull();
    expect(screen.getByText('Denying...')).toBeTruthy();
  });

  /**
   * THIS IS NOT THE GUARD FOR THE BUG ABOVE, and it cannot be: an approve
   * press renders byte-identically before and after that fix, so reverting
   * the fix leaves this test green (verified by mutation, 2026-09-13).
   *
   * What it does guard, verified red by mutation the same way: the NAIVE
   * symmetric repair. Writing the Deny label as `answering ? 'Denying...' :
   * 'Deny'` - the obvious thing to reach for when adding an in-flight label
   * without tracking WHICH button was pressed - makes an approve press light
   * up "Denying..." on the other button, and the queryByText assertion below
   * reddens.
   */
  it('shows the approving label only when approve was pressed', async () => {
    mockAnswerPermissionPrompt.mockReturnValue(new Promise<void>(() => undefined));
    await renderCard();
    expect(screen.getByText('Approve')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    expect(screen.getByText('Approving...')).toBeTruthy();
    expect(screen.queryByText('Denying...')).toBeNull();
  });

  /**
   * `options` is scraped off the desktop's terminal grid, and live on a
   * Pixel it produced "Yes, and use auto mode" with half a plan document
   * glued to the end (the TUI redraws a row without clearing to end-of-line,
   * so the buffer keeps stale characters past the painted text). Answering
   * sends a digit, so a wrong label means a wrong answer with no way to
   * tell. Screen-scraped text is never rendered as a tappable option.
   */
  it('ignores scraped option labels entirely - they are never rendered as buttons', async () => {
    await renderCard({
      ...bashPrompt,
      options: ['Yes', "Yes, and don't ask again for this command", 'No, and tell Claude what to do differently'],
    });

    expect(screen.queryByTestId('permission-option-1')).toBeNull();
    expect(screen.queryByTestId('permission-option-2')).toBeNull();
    expect(screen.queryByText("Yes, and don't ask again for this command")).toBeNull();
  });

  it('a transcript-identified tool still gets one-tap Approve/Deny, from structured input', async () => {
    // toolName + input come from the transcript's tool_use block (real JSON
    // from the session history), which is why acting on them is safe.
    await renderCard({ ...bashPrompt, options: ['Yes', 'No'] });
    expect(screen.getByText('npm run lint\nnpm run test:unit')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    expect(mockAnswerPermissionPrompt).toHaveBeenCalledWith('sess-1', 'sess-1:tool-1', '1\r');
  });

  it('routes to the terminal when only scraped options identify the prompt', async () => {
    // No transcript tool_use: scraped labels alone are not evidence.
    await renderCard({ ...bashPrompt, toolUseId: null, toolName: null, input: null, options: ['Yes', 'No'] });
    expect(screen.queryByTestId('permission-approve')).toBeNull();
    expect(screen.queryByTestId('permission-deny')).toBeNull();
    expect(screen.getByText('Open in terminal')).toBeTruthy();
  });

  it('fires the promptAnswered haptic on approve', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    expect(mockImpactAsync).toHaveBeenCalledTimes(1);
    expect(mockImpactAsync).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
  });

  it('fires the promptAnswered haptic on deny', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-deny'));
    expect(mockImpactAsync).toHaveBeenCalledTimes(1);
    expect(mockImpactAsync).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
  });

  it('disables both buttons while the answer is pending', async () => {
    mockAnswerPermissionPrompt.mockReturnValue(new Promise<void>(() => undefined));
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    expect(screen.getByTestId('permission-approve').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('permission-deny').props.accessibilityState.disabled).toBe(true);
  });

  it('stays disabled after a successful answer', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    await waitFor(() =>
      expect(screen.getByTestId('permission-approve').props.accessibilityState.disabled).toBe(true),
    );
  });

  it('shows the already-answered note on a stale-prompt rejection and stays disabled', async () => {
    mockAnswerPermissionPrompt.mockRejectedValue(
      new Error('Prompt sess-1:tool-1 does not match the awaited prompt'),
    );
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    expect(await screen.findByText('Already answered on the desktop')).toBeTruthy();
    expect(screen.getByTestId('permission-approve').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('permission-deny').props.accessibilityState.disabled).toBe(true);
  });

  /**
   * Task #197: the phone's own errors were written for a log. Mutation seen
   * failing: `setErrorNote(error instanceof Error ? error.message : ...)`.
   */
  it('re-enables and shows the fixed line, never the log text, on any other error', async () => {
    mockAnswerPermissionPrompt.mockRejectedValue(new ChannelDisconnectedError('Relay socket closed (1006)'));
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    expect(await screen.findByText('Could not send. Try again.')).toBeTruthy();
    expect(screen.queryByText(/Relay socket closed/)).toBeNull();
    expect(screen.getByTestId('permission-approve').props.accessibilityState.disabled).toBe(false);
  });

  /** Mutation seen failing: the fixed line shown for every error. */
  it("still shows a desktop refusal's sentence, and re-enables", async () => {
    mockAnswerPermissionPrompt.mockRejectedValue(new CapabilityError('answer-permission-prompt', 'The session is compacting.'));
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-approve'));
    expect(await screen.findByText('The session is compacting.')).toBeTruthy();
    expect(screen.getByTestId('permission-approve').props.accessibilityState.disabled).toBe(false);
  });

  it('"More options in terminal" flips the lens and requests keyboard focus, sending no keystrokes', async () => {
    await renderCard();
    await fireEvent.press(screen.getByTestId('permission-answer-in-terminal'));

    expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBe('terminal');
    expect(useTerminalUiStore.getState().focusKeyboardRequestBySessionId['sess-1']).toBe(true);
    // The invariant: the escape hatch never sends free text (or anything
    // else) as a numbered-select keystroke.
    expect(mockAnswerPermissionPrompt).not.toHaveBeenCalled();
  });

  /** Protocol 0.33.0: a narrowed phone sees the prompt, dimmed and inert where it may not act (design A). */
  describe('a phone narrowed by the desktop', () => {
    const EVERY_OTHER_VERB: CapabilityVerb[] = ['read-board', 'read-stream', 'send-user-message'];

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

    it('dims Approve and Deny without answer-permission-prompt, and a press sends nothing', async () => {
      useBoardStore.setState({ grantedCapabilities: [...EVERY_OTHER_VERB, 'interactive-terminal'] });
      await renderCard();

      expectDimmedAndInert('permission-approve');
      expectDimmedAndInert('permission-deny');
      await fireEvent.press(screen.getByTestId('permission-approve'));
      await fireEvent.press(screen.getByTestId('permission-deny'));
      expect(mockAnswerPermissionPrompt).not.toHaveBeenCalled();
    });

    it('dims "More options in terminal" without interactive-terminal, and a press does not flip the lens', async () => {
      useBoardStore.setState({ grantedCapabilities: [...EVERY_OTHER_VERB, 'answer-permission-prompt'] });
      await renderCard();

      expectDimmedAndInert('permission-answer-in-terminal');
      await fireEvent.press(screen.getByTestId('permission-answer-in-terminal'));
      expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBeUndefined();
      // Approve is still live: only the verbs missing from the grant dim.
      expect(screen.getByTestId('permission-approve').props.accessibilityState.disabled).toBe(false);
    });

    it('keeps an unidentified prompt\'s "More options" row live, because it is also how the phone sees the prompt', async () => {
      useBoardStore.setState({ grantedCapabilities: [...EVERY_OTHER_VERB] });
      await renderCard({ ...bashPrompt, toolUseId: null, toolName: null, input: null, options: null });

      const row = screen.getByTestId('permission-answer-in-terminal');
      expect(row.props.accessibilityState.disabled).toBe(false);
      await fireEvent.press(row);
      expect(useTerminalUiStore.getState().requestedModeBySessionId['sess-1']).toBe('terminal');
    });

    it('shows no error line when the desktop refuses the answer as not-granted', async () => {
      mockAnswerPermissionPrompt.mockRejectedValue(new CapabilityError('answer-permission-prompt', 'This phone may not do that', 'not-granted'));
      await renderCard();

      await fireEvent.press(screen.getByTestId('permission-approve'));
      await waitFor(() => expect(mockAnswerPermissionPrompt).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByTestId('permission-approve').props.accessibilityState.disabled).toBe(false));
      expect(screen.queryByText('This phone may not do that')).toBeNull();
      expect(screen.queryByText('Already answered on the desktop')).toBeNull();
    });
  });
});
