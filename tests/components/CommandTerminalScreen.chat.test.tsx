/**
 * A Command Terminal's Chat with the real pane, feed, prompt cards and actions
 * under it, where CommandTerminalScreen.test.tsx stubs the panes: the
 * conversation the desktop serves for a terminal, its recovery, and answering a
 * prompt there. Only the desktop is faked, as the verbs a connection would send.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { TranscriptEntryWire, TranscriptWindowResponsePayload } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { streamSnapshotFixture } from '@/devsupport/desktopFixtures';
import { CommandTerminalScreen } from '@/screens/terminals/CommandTerminalScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useQuestionRoundStore } from '@/state/questionRoundStore';
import { useTerminalUiStore } from '@/state/terminalUiStore';
import { useTranscriptStore } from '@/state/transcriptStore';
import { commandTerminalWireFixture, seedCommandTerminalBoard } from '../helpers/commandTerminals';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: jest.fn().mockReturnValue(true),
    requestPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
    start: jest.fn(),
    stop: jest.fn(),
  },
  useSpeechRecognitionEvent: jest.fn(),
}));

jest.mock('react-native-enriched-markdown', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return {
    __esModule: true,
    EnrichedMarkdownText: (props: object) => ReactModule.createElement(View, props),
  };
});

jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  const mockRouter = { back: jest.fn(), replace: jest.fn(), push: jest.fn(), canGoBack: () => true };
  const mockNavigation = { setParams: jest.fn() };
  return {
    useLocalSearchParams: () => ({ sessionId: 'terminal-1', projectId: 'project-1' }),
    useRouter: () => mockRouter,
    useNavigation: () => mockNavigation,
    useFocusEffect: (effect: () => void | (() => void)) => ReactModule.useEffect(effect, [effect]),
  };
});
jest.mock('@/navigation/screenTracking', () => ({ useReportedLens: jest.fn() }));

const mockReadTranscriptWindow = jest.fn();
const mockAnswerPermissionPrompt = jest.fn();
jest.mock('@/connection/connectionManager', () => ({
  NotConnectedError: class NotConnectedError extends Error {},
  getActiveConnection: () => null,
  reconnectNow: jest.fn(),
  requireSubscriptions: jest.fn(),
  requireVerbClient: () => ({
    readTranscriptWindow: (sessionId: string, options: object) => mockReadTranscriptWindow(sessionId, options),
    answerPermissionPrompt: (answer: object) => mockAnswerPermissionPrompt(answer),
  }),
}));

// The xterm WebView and the diff list have no part in this.
const mockTerminalTabActive: { current: boolean | null } = { current: null };
const mockReadingViewShown: { current: boolean | undefined } = { current: undefined };
jest.mock('@/screens/task/TerminalTab', () => ({
  __esModule: true,
  TerminalTab: ({ active, readingViewShown }: { active: boolean; readingViewShown?: boolean }) => {
    mockTerminalTabActive.current = active;
    mockReadingViewShown.current = readingViewShown;
    return null;
  },
}));
jest.mock('@/screens/task/ChangesTab', () => ({ __esModule: true, ChangesTab: () => null }));

const PROJECT_ID = 'project-1';
const SESSION_ID = 'terminal-1';

function userEntry(uuid: string, text: string): TranscriptEntryWire {
  return { kind: 'user', uuid, ts: 1, text };
}

function windowOf(revision: number, entries: TranscriptEntryWire[]): TranscriptWindowResponsePayload {
  return { revision, startIndex: 0, totalEntries: entries.length, entries };
}

/** The agent asked for something: its call is in the transcript, then the prompt is raised. */
function askingEntry(toolUseId: string, name: string, input: object): TranscriptEntryWire {
  return {
    kind: 'assistant',
    uuid: `asking-${toolUseId}`,
    ts: 2,
    agentName: 'Claude Code',
    blocks: [{ type: 'tool_use', id: toolUseId, name, input: JSON.parse(JSON.stringify(input)) }],
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

/** Opens the terminal on its Chat, past the moment the feed takes no taps because it is still settling. */
async function openChat(): Promise<void> {
  await render(
    <ThemeProvider>
      <CommandTerminalScreen />
    </ThemeProvider>,
  );
  await fireEvent.press(screen.getByTestId('session-mode-chat'));
  await act(async () => {
    jest.advanceTimersByTime(1000);
  });
  await flush();
}

/** The desktop has classified the terminal's agent, which opens its input. */
function classifyAgent(): void {
  useActivityStore
    .getState()
    .applySnapshot(SESSION_ID, '', PROJECT_ID, streamSnapshotFixture({ activity: { state: 'thinking', reason: null } }));
}

function raisePrompt(toolUseId: string): void {
  useActivityStore.getState().applyActivityEvent({
    kind: 'activity',
    sessionId: SESSION_ID,
    taskId: '',
    payload: { type: 'permission', promptId: `${SESSION_ID}:${toolUseId}`, pending: true },
  });
}

describe('a Command Terminal\'s Chat', () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    mockReadTranscriptWindow.mockReset().mockResolvedValue(windowOf(1, [userEntry('u-1', 'Which routes need a sign in?')]));
    mockAnswerPermissionPrompt.mockReset().mockResolvedValue({ answered: true });
    mockTerminalTabActive.current = null;
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useTranscriptStore.getState().reset();
    useTerminalUiStore.setState({ requestedModeBySessionId: {}, focusKeyboardRequestBySessionId: {} });
    seedCommandTerminalBoard({ terminals: [commandTerminalWireFixture({ sessionId: SESSION_ID, projectId: PROJECT_ID, slot: 1 })] });
    useActivityStore.getState().registerCommandTerminal(SESSION_ID, PROJECT_ID);
    await act(() => {
      useChannelStore.setState({ established: true });
    });
  });

  afterEach(async () => {
    await act(() => {
      useChannelStore.getState().reset();
      useBoardStore.getState().reset();
      useTranscriptStore.getState().reset();
      useQuestionRoundStore.getState().reset();
    });
    jest.useRealTimers();
  });

  it('shows the conversation the desktop has for the terminal', async () => {
    await openChat();

    expect(screen.getByText('Which routes need a sign in?')).toBeTruthy();
    expect(screen.queryByTestId('reading-view')).toBeNull();
  });

  it('keeps the reading view for an agent with no transcript, and for a desktop that sends none', async () => {
    mockReadTranscriptWindow.mockResolvedValue(windowOf(0, []));
    await openChat();

    expect(screen.getByTestId('reading-view')).toBeTruthy();
  });

  /** The page only sends the hidden terminal's text while it is told Chat is reading it. */
  it('keeps the reading view\'s text live while Chat shows it, and only then', async () => {
    mockReadTranscriptWindow.mockResolvedValue(windowOf(0, []));
    await openChat();
    expect(mockReadingViewShown.current).toBe(true);

    await fireEvent.press(screen.getByTestId('session-mode-changes'));
    expect(mockReadingViewShown.current).toBe(false);
  });

  /**
   * A structured transcript is drawn natively, so the hidden page has no text
   * to keep live.
   *
   * Mutation that reddens this: drop the `chatFallbackActive` half of
   * readingViewShown.
   */
  it('does not say the reading view is shown when Chat shows a structured transcript', async () => {
    await openChat();

    expect(screen.getByText('Which routes need a sign in?')).toBeTruthy();
    expect(mockReadingViewShown.current).toBe(false);
  });

  /** Seen failing with the refetch in ConversationTab: Chat stayed on "Loading conversation...". */
  it('comes back by itself after a reset, as a /clear in the terminal sends', async () => {
    await openChat();
    mockReadTranscriptWindow.mockResolvedValue(windowOf(3, [userEntry('u-2', 'A fresh start')]));

    await act(() => {
      useTranscriptStore.getState().applyTranscript({
        kind: 'transcript',
        sessionId: SESSION_ID,
        taskId: '',
        payload: { mode: 'reset', revision: 2, totalEntries: 0 },
      });
    });
    await flush();

    expect(screen.queryByTestId('chat-pane-loading')).toBeNull();
    expect(screen.getByText('A fresh start')).toBeTruthy();
  });

  it('answers a permission prompt', async () => {
    mockReadTranscriptWindow.mockResolvedValue(windowOf(1, [askingEntry('tool-1', 'Bash', { command: 'npm test' })]));
    classifyAgent();
    raisePrompt('tool-1');
    await openChat();

    await fireEvent.press(screen.getByTestId('permission-approve'));
    await flush();

    expect(mockAnswerPermissionPrompt).toHaveBeenCalledTimes(1);
    expect(mockAnswerPermissionPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION_ID, promptId: `${SESSION_ID}:tool-1` }),
    );
  });

  it('answers a question', async () => {
    const question = { question: 'Which one?', header: 'Pick', multiSelect: false, options: [{ label: 'The first' }, { label: 'The second' }] };
    mockReadTranscriptWindow.mockResolvedValue(windowOf(1, [askingEntry('tool-2', 'AskUserQuestion', { questions: [question] })]));
    classifyAgent();
    raisePrompt('tool-2');
    await openChat();

    await fireEvent.press(screen.getByTestId('ask-option-0-1'));
    await flush();

    expect(mockAnswerPermissionPrompt).toHaveBeenCalledTimes(1);
    expect(mockAnswerPermissionPrompt).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      promptId: `${SESSION_ID}:tool-2`,
      keystrokes: '2',
    });
  });

  /**
   * The cards ask for the Terminal through the store, and the screen has to act
   * on it. Seen failing: this screen never listened, so the row did nothing.
   */
  it('goes to the Terminal, with the keyboard up, from a prompt card\'s row', async () => {
    mockReadTranscriptWindow.mockResolvedValue(windowOf(1, [askingEntry('tool-1', 'Bash', { command: 'npm test' })]));
    classifyAgent();
    raisePrompt('tool-1');
    await openChat();
    expect(mockTerminalTabActive.current).toBe(false);

    await fireEvent.press(screen.getByTestId('permission-answer-in-terminal'));

    expect(mockTerminalTabActive.current).toBe(true);
    // Spent, so returning to Chat is not undone by the same request.
    expect(useTerminalUiStore.getState().requestedModeBySessionId[SESSION_ID]).toBeUndefined();
    expect(useTerminalUiStore.getState().focusKeyboardRequestBySessionId[SESSION_ID]).toBe(true);
  });
});
