import React from 'react';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { UNKNOWN_SESSION_ERROR_CODE } from '@kangentic/protocol';
import { CapabilityError, CapabilityTimeoutError, ChannelDisconnectedError, UnreadableReplyError } from '@/channel';
import { ThemeProvider } from '@/components';
import { ComposerBar } from '@/components/composer/ComposerBar';
import { SEND_CHAT_WAIT_MS, SEND_FAILED_NOTE, SEND_UNANSWERED_NOTE } from '@/components/composer/useUnansweredSend';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { sendUserMessage } from '@/connection/actions';
import { assistantEntryFixture, userEntryFixture } from '@/devsupport/desktopFixtures';
import type { RetentionProbeVariant } from '@/devsupport/retentionProbe';
import { useActivityStore } from '@/state/activityStore';
import { useAttachmentStore, type PickedAttachment } from '@/state/attachmentStore';
import { useChannelStore } from '@/state/channelStore';
import { selectQuestionRound, useQuestionRoundStore } from '@/state/questionRoundStore';
import { useSettingsStore } from '@/state/settingsStore';
import { useTranscriptStore } from '@/state/transcriptStore';
import type { UseDictationOptions } from '@/voice/useDictation';

jest.mock('@/connection/actions', () => ({
  sendUserMessage: jest.fn(),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
}));

// The attachment actions (task #172) reach the native pickers and the channel;
// the composer's part is which of them it calls, and with what.
const mockClearSentAttachments = jest.fn();
const mockRefreshExpiredAttachments = jest.fn().mockResolvedValue(undefined);
jest.mock('@/connection/attachmentActions', () => ({
  clearSentAttachments: (...args: unknown[]) => mockClearSentAttachments(...args),
  refreshExpiredAttachments: (...args: unknown[]) => mockRefreshExpiredAttachments(...args),
  isExpiredUploadRefusal: (error: unknown) => (error as { code?: string } | null)?.code === 'unknown-upload',
  removeAttachment: jest.fn(),
  retryAttachment: jest.fn(),
}));

// The handled-error door: asserted WITH the rejected instance on failure
// (which is why the arrow forwards its arguments), and asserted absent on
// success, so the call cannot become unconditional without a test noticing.
const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

// The dictation engine boundary is mocked as a controllable plain object so
// no expo-speech-recognition native module is ever touched.
const mockDictationControls = {
  available: true,
  listening: false,
  start: jest.fn(),
  stop: jest.fn(),
};
// Counted, not just stubbed: the retention probe test below asserts the
// subscription never registers, which no rendered output can show. It also
// keeps the options each call received, because the dictation tests below
// drive the composer the way the speech engine does: by invoking the
// onPartialResult / onFinalResult it was handed.
const mockUseDictation = jest.fn((_options: UseDictationOptions) => mockDictationControls);
jest.mock('@/voice/useDictation', () => ({
  useDictation: (options: UseDictationOptions) => mockUseDictation(options),
}));

// Usage analytics' door is a no-op under jest (`__DEV__`), so the call is
// recorded instead (task #173): `message_sent` with whether it was spoken and
// how many files rode it.
const mockTrackAnalyticsEvent = jest.fn();
jest.mock('@/analytics/analytics', () => ({
  trackAnalyticsEvent: (name: string, data: unknown) => mockTrackAnalyticsEvent(name, data),
}));

let mockRetentionProbeVariant: RetentionProbeVariant = 'off';
jest.mock('@/devsupport/retentionProbe', () => ({
  getRetentionProbeVariant: () => mockRetentionProbeVariant,
}));

const mockSendUserMessage = jest.mocked(sendUserMessage);

async function renderComposer(): Promise<void> {
  await render(
    <ThemeProvider>
      <ComposerBar sessionId="sess-1" />
    </ThemeProvider>,
  );
}

/** The color the failure note actually renders in, read off the real `Text` style. */
function composerNoteColor(): string | undefined {
  const noteStyle = StyleSheet.flatten(screen.getByTestId('composer-note').props.style as StyleProp<TextStyle>) as TextStyle;
  return noteStyle.color as string | undefined;
}

describe('ComposerBar', () => {
  beforeEach(() => {
    mockSendUserMessage.mockReset();
    mockSendUserMessage.mockResolvedValue(undefined);
    mockReportHandledError.mockClear();
    mockTrackAnalyticsEvent.mockClear();
    mockDictationControls.available = true;
    mockDictationControls.listening = false;
    mockDictationControls.start.mockClear();
    mockDictationControls.stop.mockClear();
    mockUseDictation.mockClear();
    mockRetentionProbeVariant = 'off';
    mockPush.mockClear();
    mockClearSentAttachments.mockClear();
    mockRefreshExpiredAttachments.mockClear();
    useAttachmentStore.getState().reset();
    useChannelStore.setState({ established: true });
    useSettingsStore.setState({ dictationMode: 'auto-send', hydrated: true });
  });

  it('sends the trimmed message and clears the input on success', async () => {
    await renderComposer();
    await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent ');
    await fireEvent.press(screen.getByTestId('composer-send'));
    expect(mockSendUserMessage).toHaveBeenCalledWith('sess-1', 'hello agent', []);
    await waitFor(() => expect(screen.getByTestId('composer-input').props.value).toBe(''));
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  it('disables send while the channel is not established', async () => {
    useChannelStore.setState({ established: false });
    await renderComposer();
    await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello');
    expect(screen.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
  });

  it('disables send while the input is empty', async () => {
    await renderComposer();
    expect(screen.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
  });

  it('keeps the text and shows an inline error when sending fails, and reports it through the door', async () => {
    const failure = new UnreadableReplyError('send-user-message', 'send-user-message response is missing "ok"');
    mockSendUserMessage.mockRejectedValue(failure);
    await renderComposer();
    await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');
    await fireEvent.press(screen.getByTestId('composer-send'));
    expect(await screen.findByText(SEND_FAILED_NOTE)).toBeTruthy();
    expect(screen.getByTestId('composer-input').props.value).toBe('hello agent');
    expect(mockReportHandledError).toHaveBeenCalledWith('composer-send', failure);
  });

  /**
   * Task #197: a dropped channel's text was written for a log. Mutation seen
   * failing: `error instanceof Error ? error.message : SEND_FAILED_NOTE`.
   */
  it("shows the fixed line, never a dropped channel's own text", async () => {
    mockSendUserMessage.mockRejectedValue(new ChannelDisconnectedError('Relay socket closed (1006)'));
    await renderComposer();
    await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');
    await fireEvent.press(screen.getByTestId('composer-send'));

    expect(await screen.findByText(SEND_FAILED_NOTE)).toBeTruthy();
    expect(screen.queryByText(/Relay socket closed/)).toBeNull();
  });

  it('says the session ended, and reports nothing, when the desktop refuses with unknown-session', async () => {
    // Sentry MOBILE-C: the composer renders only while the phone believes the
    // session is live, so a send that lands just after it ended on the desktop
    // is a normal condition, not a defect, and the raw refusal text is noise.
    mockSendUserMessage.mockRejectedValue(
      new CapabilityError('send-user-message', 'No such session: sess-1', UNKNOWN_SESSION_ERROR_CODE),
    );
    await renderComposer();
    await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');
    await fireEvent.press(screen.getByTestId('composer-send'));
    expect(await screen.findByText('Session ended')).toBeTruthy();
    expect(screen.queryByText(/No such session/)).toBeNull();
    // An ended session is a normal condition, so the note is muted, never the
    // danger red that marks a real failure. The text alone would not catch a swap.
    expect(composerNoteColor()).toBe(darkTerminalTheme.colors.textMuted);
    expect(screen.getByTestId('composer-input').props.value).toBe('hello agent');
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  it('still shows and reports an uncoded refusal, matching on the code and never the text', async () => {
    // A desktop that predates the code sends only the text. Branching on it
    // would be a message match, which the door's rule names as debt.
    const failure = new CapabilityError('send-user-message', 'No such session: sess-1');
    mockSendUserMessage.mockRejectedValue(failure);
    await renderComposer();
    await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');
    await fireEvent.press(screen.getByTestId('composer-send'));
    expect(await screen.findByText('No such session: sess-1')).toBeTruthy();
    expect(screen.queryByText('Session ended')).toBeNull();
    // A refusal that is not the ended-session code is a real failure: danger red.
    expect(composerNoteColor()).toBe(darkTerminalTheme.colors.danger);
    expect(mockReportHandledError).toHaveBeenCalledWith('composer-send', failure);
  });

  /**
   * Narrowed while the message was on its way (protocol 0.33.0): the composer
   * leaves as the grant lands, so a red refusal line would only flash, and the
   * design says no line names why (A). The text stays for a regrant.
   *
   * Mutation seen failing: removing the `isNotGrantedRefusal` return from the
   * send's catch, which shows the desktop's text in red and reports it.
   */
  it('shows no line and reports nothing when the send is refused not-granted', async () => {
    mockSendUserMessage.mockRejectedValue(
      new CapabilityError('send-user-message', 'Device is not authorized for verb: send-user-message', 'not-granted'),
    );
    await renderComposer();
    await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');
    await fireEvent.press(screen.getByTestId('composer-send'));
    await waitFor(() => expect(mockSendUserMessage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    expect(screen.queryByText(/not authorized/)).toBeNull();
    expect(screen.queryByText('Message failed to send')).toBeNull();
    expect(screen.getByTestId('composer-input').props.value).toBe('hello agent');
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  it('hides the mic when dictation mode is off', async () => {
    useSettingsStore.setState({ dictationMode: 'off' });
    await renderComposer();
    expect(screen.queryByTestId('composer-mic')).toBeNull();
    expect(screen.queryByTestId('composer-mic-active')).toBeNull();
  });

  it('hides the mic when the engine is unavailable', async () => {
    mockDictationControls.available = false;
    await renderComposer();
    expect(screen.queryByTestId('composer-mic')).toBeNull();
  });

  it('starts dictation on mic tap and shows the active state while listening', async () => {
    await renderComposer();
    await fireEvent.press(screen.getByTestId('composer-mic'));
    expect(mockDictationControls.start).toHaveBeenCalled();
  });

  it('shows the active mic and stops on tap while listening', async () => {
    mockDictationControls.listening = true;
    await renderComposer();
    const activeMicButton = screen.getByTestId('composer-mic-active');
    expect(screen.queryByTestId('composer-mic')).toBeNull();
    await fireEvent.press(activeMicButton);
    expect(mockDictationControls.stop).toHaveBeenCalled();
  });

  it('still subscribes the dictation engine when dictation mode is off', async () => {
    // The shipped behaviour the mic-button extraction must preserve: the engine
    // subscription is independent of the setting, only the mic is hidden.
    useSettingsStore.setState({ dictationMode: 'off' });
    await renderComposer();
    expect(mockUseDictation).toHaveBeenCalled();
  });

  describe('dictation results', () => {
    /**
     * The speech engine reaches the composer only through the two callbacks
     * `ComposerBar` hands `DictationMicButton`, which hands them to
     * `useDictation`. The mock above keeps what that hook was called with, so
     * these tests drive the composer exactly as the engine does, and they fail
     * if the mic-button extraction stops forwarding a callback or stops calling
     * `onStart` before the engine starts.
     */
    function latestDictationOptions(): UseDictationOptions {
      const latestCall = mockUseDictation.mock.calls.at(-1);
      if (latestCall === undefined) throw new Error('useDictation was never called');
      return latestCall[0];
    }

    it('appends a partial result to what was typed before the mic was tapped', async () => {
      await renderComposer();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello');
      await fireEvent.press(screen.getByTestId('composer-mic'));

      await act(() => {
        latestDictationOptions().onPartialResult('world');
      });
      expect(screen.getByTestId('composer-input').props.value).toBe('hello world');

      // A later partial replaces the earlier one after the same typed prefix,
      // rather than stacking on top of it.
      await act(() => {
        latestDictationOptions().onPartialResult('world again');
      });
      expect(screen.getByTestId('composer-input').props.value).toBe('hello world again');
      expect(mockSendUserMessage).not.toHaveBeenCalled();
    });

    it('sends the typed text plus the final result in auto-send mode, then clears the input', async () => {
      await renderComposer();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello');
      await fireEvent.press(screen.getByTestId('composer-mic'));

      await act(() => {
        latestDictationOptions().onFinalResult('world');
      });

      expect(mockSendUserMessage).toHaveBeenCalledWith('sess-1', 'hello world', []);
      await waitFor(() => expect(screen.getByTestId('composer-input').props.value).toBe(''));
    });

    it('keeps the final result in the input without sending in manual-send mode', async () => {
      useSettingsStore.setState({ dictationMode: 'manual-send' });
      await renderComposer();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello');
      await fireEvent.press(screen.getByTestId('composer-mic'));

      await act(() => {
        latestDictationOptions().onFinalResult('world');
      });

      expect(screen.getByTestId('composer-input').props.value).toBe('hello world');
      expect(mockSendUserMessage).not.toHaveBeenCalled();
    });

    /**
     * `message_sent` (task #173): counted once the desktop accepted the
     * message, with `dictated` true when the draft holds dictated text, whether
     * dictation sent it or the person did.
     */
    describe('usage analytics', () => {
      it('counts a typed message as not dictated, with no text', async () => {
        await renderComposer();
        await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');
        await fireEvent.press(screen.getByTestId('composer-send'));

        await waitFor(() => expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1));
        expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 0 });
        expect(JSON.stringify(mockTrackAnalyticsEvent.mock.calls)).not.toContain('hello');
      });

      it('counts an auto-sent dictation as dictated', async () => {
        await renderComposer();
        await fireEvent.press(screen.getByTestId('composer-mic'));
        await act(() => {
          latestDictationOptions().onFinalResult('fix the build');
        });

        await waitFor(() => expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: true, attachments: 0 }));
      });

      it('counts a dictated draft sent by hand as dictated, and the next typed one as not', async () => {
        useSettingsStore.setState({ dictationMode: 'manual-send' });
        await renderComposer();
        await fireEvent.press(screen.getByTestId('composer-mic'));
        await act(() => {
          latestDictationOptions().onFinalResult('fix the build');
        });
        await fireEvent.press(screen.getByTestId('composer-send'));
        await waitFor(() => expect(screen.getByTestId('composer-input').props.value).toBe(''));

        await fireEvent.changeText(screen.getByTestId('composer-input'), 'and run the tests');
        await fireEvent.press(screen.getByTestId('composer-send'));
        await waitFor(() => expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(2));

        expect(mockTrackAnalyticsEvent.mock.calls).toEqual([
          ['message_sent', { dictated: true, attachments: 0 }],
          ['message_sent', { dictated: false, attachments: 0 }],
        ]);
      });

      it('forgets a dictation the person erased before typing a message of their own', async () => {
        useSettingsStore.setState({ dictationMode: 'manual-send' });
        await renderComposer();
        await fireEvent.press(screen.getByTestId('composer-mic'));
        await act(() => {
          latestDictationOptions().onFinalResult('fix the build');
        });
        await fireEvent.changeText(screen.getByTestId('composer-input'), '');
        await fireEvent.changeText(screen.getByTestId('composer-input'), 'typed instead');
        await fireEvent.press(screen.getByTestId('composer-send'));

        await waitFor(() => expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 0 }));
      });

      it('counts nothing when the send fails', async () => {
        mockSendUserMessage.mockRejectedValue(new ChannelDisconnectedError('Relay socket closed (1006)'));
        await renderComposer();
        await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');
        await fireEvent.press(screen.getByTestId('composer-send'));

        await waitFor(() => expect(screen.getByTestId('composer-note')).toBeTruthy());
        expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
      });
    });
  });

  it("registers no dictation listeners under the retention probe's composer-no-dictation arm", async () => {
    // The arm exists to isolate expo-modules-core #50603 (removed listeners
    // retained as GC roots), so it has to remove the SUBSCRIPTION, not merely
    // hide the mic. Asserted on the hook call because the two look identical.
    mockRetentionProbeVariant = 'composer-no-dictation';
    await renderComposer();
    expect(mockUseDictation).not.toHaveBeenCalled();
    expect(screen.queryByTestId('composer-mic')).toBeNull();
    expect(screen.getByTestId('composer-input')).toBeTruthy();
  });

  /**
   * Task #172: the G2 composer (the field full width in a box, the paperclip
   * and mic under it with Send at the right) and the files that wait as chips
   * until Send (design 2, D1, 4).
   */
  describe('attachments', () => {
    const PICKED: PickedAttachment = {
      uri: 'file:///cache/screenshot.png',
      name: 'Screenshot_20261130_093012.jpg',
      mediaType: 'image/jpeg',
      sizeBytes: 421_888,
      origin: 'photo',
      source: 'photos',
      thumbUri: 'file:///cache/screenshot.png',
    };

    async function renderWithAttach(available = true): Promise<void> {
      await render(
        <ThemeProvider>
          <ComposerBar sessionId="sess-1" attach={{ projectId: 'project-1', available }} />
        </ThemeProvider>,
      );
    }

    function pick(delivery: 'hold' | 'paste' = 'hold'): string {
      const [localId] = useAttachmentStore.getState().addPicked('sess-1', 'project-1', delivery, [PICKED]);
      return localId;
    }

    afterEach(async () => {
      await act(() => {
        useAttachmentStore.getState().reset();
      });
    });

    it('lays the field out full width in the box, over the paperclip and mic, with Send at the right', async () => {
      await renderWithAttach();

      const box = within(screen.getByTestId('composer-box'));
      for (const testID of ['composer-input', 'composer-attach', 'composer-mic', 'composer-send']) {
        expect(box.getByTestId(testID)).toBeTruthy();
      }
      const field = screen.getByTestId('composer-input');
      const actionRow = screen.getByTestId('composer-send').parent;
      expect(field.parent).toBe(screen.getByTestId('composer-box'));
      expect(actionRow?.children.map((child) => (typeof child === 'string' ? child : child.props.testID))).toEqual([
        'composer-attach',
        'composer-mic',
        undefined,
        'composer-send',
      ]);
    });

    it('shows the paperclip dimmed and inert where the desktop takes no files', async () => {
      await renderWithAttach(false);

      const paperclip = screen.getByTestId('composer-attach');
      expect(paperclip.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
      expect((StyleSheet.flatten(paperclip.props.style as StyleProp<TextStyle>) as TextStyle).opacity).toBe(0.4);
      await fireEvent.press(paperclip);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('opens the source sheet for this session, holding the file for Send', async () => {
      await renderWithAttach();

      await fireEvent.press(screen.getByTestId('composer-attach'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/attach-source', params: { draftKey: 'sess-1', projectId: 'project-1', delivery: 'hold' } });
    });

    it("shows the held file as a chip, and never the Terminal lens's paste", async () => {
      const held = pick('hold');
      const pasted = pick('paste');
      await renderWithAttach();

      expect(screen.getByTestId(`attachment-chip-${held}`)).toBeTruthy();
      expect(screen.queryByTestId(`attachment-chip-${pasted}`)).toBeNull();
      expect(screen.getByTestId(`attachment-chip-${held}-spinner`)).toBeTruthy();
      expect(screen.getByTestId(`attachment-chip-${held}-caption`).props.children).toBe('0%');
    });

    it('holds Send while a file is on its way, then sends the ready file with no text and clears the chips', async () => {
      const localId = pick();
      await renderWithAttach();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'Why is this cut off?');
      expect(screen.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);

      await fireEvent.changeText(screen.getByTestId('composer-input'), '');
      await act(() => {
        useAttachmentStore.getState().update(localId, { status: 'ready', progress: 100, uploadId: 'upload-1', finished: true });
      });
      expect(screen.getByTestId(`attachment-chip-${localId}-caption`).props.children).toBe('412 KB');
      expect(screen.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false);
      await act(async () => {
        await fireEvent.press(screen.getByTestId('composer-send'));
      });

      expect(mockSendUserMessage).toHaveBeenCalledWith('sess-1', '', ['upload-1']);
      expect(mockClearSentAttachments).toHaveBeenCalledWith('sess-1', ['upload-1'], 'hold');
      // Counted with the number of files that rode it, never their names.
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 1 });
    });

    /**
     * The desktop pastes a message into the terminal and presses Enter, which
     * a waiting question's dialog takes as an answer, so Chat must not send its
     * own keys on top (task #194). With files it refuses while a prompt is open
     * and types nothing. Mutations seen failing: dropping the
     * noteTypedInTerminal call, and dropping its no-files condition.
     */
    it('hands a waiting question over when a message goes out, but not one with files', async () => {
      useActivityStore.getState().reset();
      useQuestionRoundStore.getState().reset();
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent({
        kind: 'activity',
        sessionId: 'sess-1',
        taskId: 'task-1',
        payload: { type: 'permission', promptId: 'sess-1:tool-1', pending: true },
      });
      const isHandedOver = (): boolean => selectQuestionRound(useQuestionRoundStore.getState(), 'sess-1:tool-1').handedToTerminal;
      const localId = pick();
      useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
      await renderWithAttach();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'Look at this');
      await fireEvent.press(screen.getByTestId('composer-send'));
      expect(mockSendUserMessage).toHaveBeenLastCalledWith('sess-1', 'Look at this', ['upload-1']);
      expect(isHandedOver()).toBe(false);

      await act(() => {
        useAttachmentStore.getState().reset();
      });
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'Use the first one');
      await fireEvent.press(screen.getByTestId('composer-send'));
      expect(mockSendUserMessage).toHaveBeenLastCalledWith('sess-1', 'Use the first one', []);
      expect(isHandedOver()).toBe(true);
    });

    it('says why a file did not arrive, with Retry, and holds Send on it', async () => {
      const localId = pick();
      useAttachmentStore.getState().update(localId, { status: 'failed', failure: 'Over 10 MB' });
      await renderWithAttach();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello');

      expect(screen.getByTestId(`attachment-chip-${localId}-caption`).props.children).toBe('Over 10 MB');
      expect(screen.getByTestId(`attachment-chip-${localId}-retry`)).toBeTruthy();
      expect(screen.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
    });

    describe('when the paperclip is not live', () => {
      async function renderNotLive(attach?: { projectId: string | null; available: boolean }): Promise<void> {
        await render(
          <ThemeProvider>
            {attach === undefined ? <ComposerBar sessionId="sess-1" /> : <ComposerBar sessionId="sess-1" attach={attach} />}
          </ThemeProvider>,
        );
      }

      it.each<[string, { projectId: string | null; available: boolean } | undefined]>([
        ['attach omitted', undefined],
        ['the desktop taking no files', { projectId: 'project-1', available: false }],
        ['no project', { projectId: null, available: true }],
      ])('sends the text alone, never a ready held chip, with %s', async (_description, attach) => {
        const localId = pick();
        useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
        await renderNotLive(attach);
        await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');
        await act(async () => {
          await fireEvent.press(screen.getByTestId('composer-send'));
        });

        expect(mockSendUserMessage).toHaveBeenCalledWith('sess-1', 'hello agent', []);
      });

      it('keeps Send disabled with no text, since a ready chip does not count', async () => {
        const localId = pick();
        useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
        await renderNotLive();

        expect(screen.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
      });

      it('does not let a failed or sending chip hold Send', async () => {
        const failedId = pick();
        useAttachmentStore.getState().update(failedId, { status: 'failed', failure: 'Over 10 MB' });
        pick();
        await renderNotLive();
        await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent');

        expect(screen.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false);
        await act(async () => {
          await fireEvent.press(screen.getByTestId('composer-send'));
        });
        expect(mockSendUserMessage).toHaveBeenCalledWith('sess-1', 'hello agent', []);
      });
    });

    it('does not auto-send a dictated final result while a held chip is still on its way', async () => {
      const localId = pick();
      await renderWithAttach();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'look');
      await fireEvent.press(screen.getByTestId('composer-mic'));
      const latestCall = mockUseDictation.mock.calls.at(-1);
      if (latestCall === undefined) throw new Error('useDictation was never called');

      await act(() => {
        latestCall[0].onFinalResult('at this');
      });
      expect(mockSendUserMessage).not.toHaveBeenCalled();
      // The dictated text stays in the field for the person.
      expect(screen.getByTestId('composer-input').props.value).toBe('look at this');

      // Control: once the file is ready the same dictation does send, with its id.
      await act(() => {
        useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
      });
      const readyCall = mockUseDictation.mock.calls.at(-1);
      if (readyCall === undefined) throw new Error('useDictation was never called');
      await act(async () => {
        readyCall[0].onFinalResult('now');
      });
      expect(mockSendUserMessage).toHaveBeenCalledWith('sess-1', 'look at this now', ['upload-1']);
    });

    it('keeps the text and chips, sends the gone files again and reports nothing when the desktop forgot an upload', async () => {
      const localId = pick();
      useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
      mockSendUserMessage.mockRejectedValue(new CapabilityError('send-user-message', 'The upload is gone', 'unknown-upload'));
      await renderWithAttach();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'look');
      await act(async () => {
        await fireEvent.press(screen.getByTestId('composer-send'));
      });

      expect(mockRefreshExpiredAttachments).toHaveBeenCalledWith('sess-1', 'hold');
      expect(mockClearSentAttachments).not.toHaveBeenCalled();
      expect(mockReportHandledError).not.toHaveBeenCalled();
      expect(screen.getByTestId('composer-input').props.value).toBe('look');
      expect(screen.getByTestId(`attachment-chip-${localId}`)).toBeTruthy();
      expect(screen.getByTestId('composer-note')).toHaveTextContent('Upload failed');
    });

    /** Design item 12: one set of words for a file that did not go, whichever request carried it. */
    it('says why a message was refused over its files in those words, and reports it', async () => {
      const localId = pick();
      useAttachmentStore.getState().update(localId, { status: 'ready', uploadId: 'upload-1', finished: true });
      const refusal = new CapabilityError('send-user-message', 'This upload needs a live session to paste into.', 'upload-needs-live-session');
      mockSendUserMessage.mockRejectedValue(refusal);
      await renderWithAttach();
      await act(async () => {
        await fireEvent.press(screen.getByTestId('composer-send'));
      });

      expect(screen.getByTestId('composer-note')).toHaveTextContent('Agent not running');
      expect(mockReportHandledError).toHaveBeenCalledWith('composer-send', refusal);
    });

    it("keeps the desktop's own sentence for a refusal that is not about a file", async () => {
      mockSendUserMessage.mockRejectedValue(new CapabilityError('send-user-message', 'The agent is compacting.'));
      await renderWithAttach();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'look');
      await act(async () => {
        await fireEvent.press(screen.getByTestId('composer-send'));
      });

      expect(screen.getByTestId('composer-note')).toHaveTextContent('The agent is compacting.');
    });
  });

  /**
   * Task #188 (Sentry MOBILE-T): the desktop answers once its paste is
   * submitted, so a send whose answer was lost may well be in. Showing the
   * raw timeout and leaving Send live invited a second send, which types the
   * message again and can start a second turn. The text and chips stay, Send
   * waits for the chat, and after SEND_CHAT_WAIT_MS it works again.
   *
   * The chat held two entries when Send was pressed, so the message, if it
   * arrived, is a user entry from index 2 on.
   */
  describe('a send the desktop does not answer', () => {
    const EARLIER_ENTRIES = [
      userEntryFixture({ uuid: 'entry-user-0', text: 'fix the login bug' }),
      assistantEntryFixture({ uuid: 'entry-assistant-0' }),
    ];
    const PICKED: PickedAttachment = {
      uri: 'file:///cache/screenshot.png',
      name: 'Screenshot_20261130_093012.jpg',
      mediaType: 'image/jpeg',
      sizeBytes: 421_888,
      origin: 'photo',
      source: 'photos',
      thumbUri: 'file:///cache/screenshot.png',
    };

    function seedChat(entries = EARLIER_ENTRIES): void {
      useTranscriptStore.getState().retainSession('sess-1');
      useTranscriptStore.getState().applyWindow('sess-1', { revision: 1, totalEntries: entries.length, startIndex: 0, entries });
    }

    /** The chat's next window, with one more user entry: what the agent was typed. */
    async function showInChat(text: string): Promise<void> {
      await act(() => {
        useTranscriptStore.getState().applyWindow('sess-1', {
          revision: 2,
          totalEntries: EARLIER_ENTRIES.length + 1,
          startIndex: 0,
          entries: [...EARLIER_ENTRIES, userEntryFixture({ uuid: 'entry-user-2', text })],
        });
      });
    }

    async function renderAndSend(text: string, attach?: { projectId: string; available: boolean }): Promise<void> {
      await render(
        <ThemeProvider>
          {attach === undefined ? <ComposerBar sessionId="sess-1" /> : <ComposerBar sessionId="sess-1" attach={attach} />}
        </ThemeProvider>,
      );
      await fireEvent.changeText(screen.getByTestId('composer-input'), text);
      await pressSend();
    }

    async function pressSend(): Promise<void> {
      await act(async () => {
        await fireEvent.press(screen.getByTestId('composer-send'));
      });
    }

    function sendIsDisabled(): boolean {
      return screen.getByTestId('composer-send').props.accessibilityState.disabled === true;
    }

    beforeEach(() => {
      useTranscriptStore.getState().reset();
      mockSendUserMessage.mockRejectedValue(new CapabilityTimeoutError('send-user-message'));
    });

    afterEach(async () => {
      jest.useRealTimers();
      await act(() => {
        useAttachmentStore.getState().reset();
      });
    });

    /**
     * Mutation seen failing: the timeout branch removed from sendText's catch,
     * which shows the raw timeout in red and sends a second time on the next
     * press.
     */
    it('keeps the text, says it is waiting for the chat, and will not send it again', async () => {
      seedChat();
      await renderAndSend('hello agent');

      expect(screen.getByTestId('composer-note')).toHaveTextContent(SEND_UNANSWERED_NOTE);
      expect(composerNoteColor()).toBe(darkTerminalTheme.colors.textMuted);
      expect(screen.queryByText(/timed out/)).toBeNull();
      expect(screen.getByTestId('composer-input').props.value).toBe('hello agent');
      expect(sendIsDisabled()).toBe(true);

      await pressSend();
      expect(mockSendUserMessage).toHaveBeenCalledTimes(1);
      // Reported once, so a send with no answer shows in Sentry.
      expect(mockReportHandledError).toHaveBeenCalledTimes(1);
      expect(mockReportHandledError).toHaveBeenCalledWith('composer-send', expect.any(CapabilityTimeoutError));
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });

    /**
     * Mutation seen failing: the guard inside sendText dropped, leaving only the
     * disabled button ("Received number of calls: 2").
     */
    it("does not let dictation's auto-send send it again while it waits", async () => {
      seedChat();
      await renderAndSend('hello agent');
      await fireEvent.press(screen.getByTestId('composer-mic'));
      const latestCall = mockUseDictation.mock.calls.at(-1);
      if (latestCall === undefined) throw new Error('useDictation was never called');

      await act(() => {
        latestCall[0].onFinalResult('and the tests');
      });

      expect(mockSendUserMessage).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('composer-input').props.value).toBe('hello agent and the tests');
    });

    it('empties the box and clears the sent chips once the chat shows the message, and counts it then', async () => {
      seedChat();
      const [localId] = useAttachmentStore.getState().addPicked('sess-1', 'project-1', 'hold', [PICKED]);
      useAttachmentStore.getState().update(localId ?? '', { status: 'ready', uploadId: 'upload-1', finished: true });
      await renderAndSend('now check the tests', { projectId: 'project-1', available: true });
      expect(mockClearSentAttachments).not.toHaveBeenCalled();

      // The desktop pastes the file's path ahead of the text.
      await showInChat('/uploads/Screenshot_20261130_093012.jpg now check the tests');

      expect(screen.getByTestId('composer-input').props.value).toBe('');
      expect(screen.queryByTestId('composer-note')).toBeNull();
      expect(mockClearSentAttachments).toHaveBeenCalledTimes(1);
      expect(mockClearSentAttachments).toHaveBeenCalledWith('sess-1', ['upload-1'], 'hold');
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 1 });

      // The hold is over: the next message sends.
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'and the docs');
      expect(sendIsDisabled()).toBe(false);
    });

    // Mutation seen failing: settleShownSend reading the draft's ready uploads at settle in place of the ones captured at Send.
    it('clears and counts only the chips that rode the send, not one picked during the wait', async () => {
      seedChat();
      const [sentLocalId] = useAttachmentStore.getState().addPicked('sess-1', 'project-1', 'hold', [PICKED]);
      useAttachmentStore.getState().update(sentLocalId ?? '', { status: 'ready', uploadId: 'upload-1', finished: true });
      await renderAndSend('now check the tests', { projectId: 'project-1', available: true });

      await act(() => {
        const [laterLocalId] = useAttachmentStore.getState().addPicked('sess-1', 'project-1', 'hold', [PICKED]);
        useAttachmentStore.getState().update(laterLocalId ?? '', { status: 'ready', uploadId: 'upload-2', finished: true });
      });
      await showInChat('now check the tests');

      expect(mockClearSentAttachments).toHaveBeenCalledTimes(1);
      expect(mockClearSentAttachments).toHaveBeenCalledWith('sess-1', ['upload-1'], 'hold');
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 1 });
    });

    /** Mutation seen failing: the watch's first check dropped, leaving only the subscription. */
    it('settles at once when the chat showed the message before the timeout landed', async () => {
      seedChat();
      let rejectSend: (error: Error) => void = () => undefined;
      mockSendUserMessage.mockReturnValueOnce(
        new Promise<void>((_resolve, reject) => {
          rejectSend = reject;
        }),
      );
      await renderAndSend('hello agent');
      await showInChat('hello agent');

      await act(async () => {
        rejectSend(new CapabilityTimeoutError('send-user-message'));
      });

      expect(screen.getByTestId('composer-input').props.value).toBe('');
      expect(screen.queryByTestId('composer-note')).toBeNull();
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
    });

    it('does not settle on an entry from before Send, nor on a new one with other words', async () => {
      // The chat already holds the same words, from before Send.
      seedChat([userEntryFixture({ uuid: 'entry-user-0', text: 'hello agent' }), assistantEntryFixture({ uuid: 'entry-assistant-0' })]);
      await renderAndSend('hello agent');
      await showInChat('something typed on the desktop');

      expect(screen.getByTestId('composer-input').props.value).toBe('hello agent');
      expect(screen.getByTestId('composer-note')).toHaveTextContent(SEND_UNANSWERED_NOTE);
      expect(mockClearSentAttachments).not.toHaveBeenCalled();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('keeps what was typed during the wait when the message shows', async () => {
      seedChat();
      await renderAndSend('hello agent');
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'hello agent, and the docs');

      await showInChat('hello agent');

      expect(screen.getByTestId('composer-input').props.value).toBe('hello agent, and the docs');
      expect(screen.queryByTestId('composer-note')).toBeNull();
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: false, attachments: 0 });
      expect(sendIsDisabled()).toBe(false);
    });

    /** Mutation seen failing: the wait's timer removed, which leaves Send held for good. */
    it('says the message failed and lets Send work again once the wait is over', async () => {
      jest.useFakeTimers();
      seedChat();
      await renderAndSend('hello agent');

      await act(() => {
        jest.advanceTimersByTime(SEND_CHAT_WAIT_MS - 1);
      });
      expect(screen.getByTestId('composer-note')).toHaveTextContent(SEND_UNANSWERED_NOTE);
      expect(sendIsDisabled()).toBe(true);

      await act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(screen.getByTestId('composer-note')).toHaveTextContent(SEND_FAILED_NOTE);
      expect(composerNoteColor()).toBe(darkTerminalTheme.colors.danger);
      expect(screen.getByTestId('composer-input').props.value).toBe('hello agent');
      expect(sendIsDisabled()).toBe(false);

      await pressSend();
      expect(mockSendUserMessage).toHaveBeenCalledTimes(2);
    });

    it('still empties the box when the message shows after the wait is over', async () => {
      jest.useFakeTimers();
      seedChat();
      await renderAndSend('hello agent');
      await act(() => {
        jest.advanceTimersByTime(SEND_CHAT_WAIT_MS);
      });
      expect(screen.getByTestId('composer-note')).toHaveTextContent(SEND_FAILED_NOTE);

      await showInChat('hello agent');

      expect(screen.getByTestId('composer-input').props.value).toBe('');
      expect(screen.queryByTestId('composer-note')).toBeNull();
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
    });

    it('waits the whole wait in a session with no transcript to watch', async () => {
      jest.useFakeTimers();
      // No window when Send was pressed, so nothing marks where the message would land.
      await renderAndSend('hello agent');
      seedChat();
      await showInChat('hello agent');

      expect(screen.getByTestId('composer-input').props.value).toBe('hello agent');
      expect(sendIsDisabled()).toBe(true);
      await act(() => {
        jest.advanceTimersByTime(SEND_CHAT_WAIT_MS);
      });
      expect(screen.getByTestId('composer-note')).toHaveTextContent(SEND_FAILED_NOTE);
      expect(sendIsDisabled()).toBe(false);
    });

    /**
     * The session screen swaps sessions under one composer (no remount), so the
     * wait stays with the session that sent: another session's composer shows
     * no wait and holds nothing, and the old session's chat never settles the
     * new one's draft. Back on the sending session, the wait picks up again.
     *
     * Mutation seen failing: the wait, its note and its watch keyed on the
     * unanswered send alone rather than on the session showing.
     */
    it('keeps the wait with the session that sent when the composer moves to another', async () => {
      seedChat();
      await renderAndSend('hello agent');

      await screen.rerender(
        <ThemeProvider>
          <ComposerBar sessionId="sess-2" />
        </ThemeProvider>,
      );
      expect(screen.queryByTestId('composer-note')).toBeNull();
      expect(sendIsDisabled()).toBe(false);

      await showInChat('hello agent');
      expect(screen.getByTestId('composer-input').props.value).toBe('hello agent');
      expect(mockClearSentAttachments).not.toHaveBeenCalled();
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();

      await screen.rerender(
        <ThemeProvider>
          <ComposerBar sessionId="sess-1" />
        </ThemeProvider>,
      );
      expect(screen.getByTestId('composer-input').props.value).toBe('');
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
    });

    // Mutation seen failing: setWaitOver(false) removed from both useUnansweredSend's clear and its hold (either alone still passes).
    it('holds Send and waits again when a send is pressed after the wait is over and is not answered either', async () => {
      jest.useFakeTimers();
      seedChat();
      await renderAndSend('hello agent');
      await act(() => {
        jest.advanceTimersByTime(SEND_CHAT_WAIT_MS);
      });
      expect(sendIsDisabled()).toBe(false);

      await pressSend();

      expect(mockSendUserMessage).toHaveBeenCalledTimes(2);
      expect(sendIsDisabled()).toBe(true);
      expect(screen.getByTestId('composer-note')).toHaveTextContent(SEND_UNANSWERED_NOTE);
      expect(composerNoteColor()).toBe(darkTerminalTheme.colors.textMuted);

      await act(() => {
        jest.advanceTimersByTime(SEND_CHAT_WAIT_MS);
      });
      expect(screen.getByTestId('composer-note')).toHaveTextContent(SEND_FAILED_NOTE);
      expect(sendIsDisabled()).toBe(false);
    });

    // Mutation seen failing: clearUnansweredWait() removed from the start of sendText.
    it('counts a message once when a later send lands and the earlier unanswered one then shows in the chat', async () => {
      jest.useFakeTimers();
      seedChat();
      await renderAndSend('hello agent');
      await act(() => {
        jest.advanceTimersByTime(SEND_CHAT_WAIT_MS);
      });
      mockSendUserMessage.mockResolvedValueOnce(undefined);

      await pressSend();
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);

      await showInChat('hello agent');

      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
    });

    // Mutation seen failing: `heldSessionIdRef.current = null;` removed from useUnansweredSend's clear (the press drops silently).
    it('sends the next message once the chat has shown the unanswered one', async () => {
      seedChat();
      await renderAndSend('hello agent');
      await showInChat('hello agent');
      mockSendUserMessage.mockResolvedValueOnce(undefined);

      await fireEvent.changeText(screen.getByTestId('composer-input'), 'and the docs');
      await pressSend();

      expect(mockSendUserMessage).toHaveBeenCalledTimes(2);
      expect(mockSendUserMessage).toHaveBeenLastCalledWith('sess-1', 'and the docs', []);
    });

    // Mutation seen failing: `heldSessionIdRef.current = null;` removed from useUnansweredSend's clear (the auto-send drops silently).
    it("lets dictation's auto-send send once the chat has shown the unanswered message", async () => {
      seedChat();
      await renderAndSend('hello agent');
      await showInChat('hello agent');
      mockSendUserMessage.mockResolvedValueOnce(undefined);
      await fireEvent.press(screen.getByTestId('composer-mic'));
      const latestCall = mockUseDictation.mock.calls.at(-1);
      if (latestCall === undefined) throw new Error('useDictation was never called');

      await act(() => {
        latestCall[0].onFinalResult('and the tests');
      });

      expect(mockSendUserMessage).toHaveBeenCalledTimes(2);
      expect(mockSendUserMessage).toHaveBeenLastCalledWith('sess-1', 'and the tests', []);
    });

    // Mutation seen failing: settleShownSend's recordLandedSend(shownSend) replaced by recordLandedSend({ ...shownSend, dictated: dictatedRef.current }).
    it('counts a message as dictated from what Send captured, though the field was emptied before the chat showed it', async () => {
      useSettingsStore.setState({ dictationMode: 'manual-send' });
      seedChat();
      await render(
        <ThemeProvider>
          <ComposerBar sessionId="sess-1" />
        </ThemeProvider>,
      );
      await fireEvent.press(screen.getByTestId('composer-mic'));
      const latestCall = mockUseDictation.mock.calls.at(-1);
      if (latestCall === undefined) throw new Error('useDictation was never called');
      await act(() => {
        latestCall[0].onFinalResult('hello agent');
      });
      expect(mockSendUserMessage).not.toHaveBeenCalled();
      await pressSend();
      expect(mockSendUserMessage).toHaveBeenCalledTimes(1);

      // Emptying the field resets the live dictated flag; the capture at Send must win.
      await fireEvent.changeText(screen.getByTestId('composer-input'), '');
      await showInChat('hello agent');

      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('message_sent', { dictated: true, attachments: 0 });
    });

    /**
     * The guard holds only the session that sent. A send from the session the
     * composer moved to goes out, and it ends the old session's wait (one wait
     * at a time), so going back shows no note and holds nothing.
     *
     * Mutation seen failing: useUnansweredSend's isHeld changed to
     * `heldSessionIdRef.current !== null`, holding every session.
     */
    it("sends from another session while one session's send is unanswered, and ends the old wait", async () => {
      seedChat();
      await renderAndSend('hello agent');

      await screen.rerender(
        <ThemeProvider>
          <ComposerBar sessionId="sess-2" />
        </ThemeProvider>,
      );
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'a message for the second session');
      mockSendUserMessage.mockResolvedValueOnce(undefined);
      await pressSend();

      expect(mockSendUserMessage).toHaveBeenCalledTimes(2);
      expect(mockSendUserMessage.mock.calls.at(-1)?.[0]).toBe('sess-2');

      await screen.rerender(
        <ThemeProvider>
          <ComposerBar sessionId="sess-1" />
        </ThemeProvider>,
      );
      expect(screen.queryByTestId('composer-note')).toBeNull();
      await fireEvent.changeText(screen.getByTestId('composer-input'), 'back on the first');
      expect(sendIsDisabled()).toBe(false);
    });
  });
});
