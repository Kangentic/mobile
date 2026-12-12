import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { SessionScreen } from '@/screens/task/SessionScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useSettingsStore } from '@/state/settingsStore';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';

/**
 * Protocol 0.32.0: the Terminal lens's paperclip is live only where the task's
 * PROJECT board offers attachments, so the session screen has to hand its
 * footer the project. The other SessionScreen suites stub SessionInputBar, which
 * cannot show this; this one keeps the footer REAL and stubs the panes.
 *
 * Mutation seen failing: dropping `projectId` from the SessionInputBar props in
 * SessionScreen (the paperclip stayed disabled on an offering board).
 */

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

// The real footer mounts the composer, which pulls in the dictation engine.
jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: jest.fn().mockReturnValue(true),
    requestPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
    start: jest.fn(),
    stop: jest.fn(),
  },
  useSpeechRecognitionEvent: jest.fn(),
}));

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ taskId: 'task-1', sessionId: 'sess-1', projectId: 'project-1', mode: 'terminal' }),
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), push: jest.fn(), canGoBack: () => true }),
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));

jest.mock('@/connection/actions', () => ({
  openSessionScreen: jest.fn(),
  closeSessionScreen: jest.fn(),
  moveTaskOptimistic: jest.fn().mockResolvedValue(undefined),
  loadArchivedTasks: jest.fn().mockResolvedValue(undefined),
  setDiffWatch: jest.fn(),
  resumeTaskSession: jest.fn().mockResolvedValue(undefined),
  resumeTaskOnOpen: jest.fn().mockResolvedValue(undefined),
  writeTerminal: jest.fn(),
  sendUserMessage: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/screens/task/ChatPane', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return { __esModule: true, ChatPane: () => <View testID="stub-chat-pane" /> };
});
jest.mock('@/screens/task/ChangesTab', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return { __esModule: true, ChangesTab: () => <View testID="stub-changes-tab" /> };
});
jest.mock('@/screens/task/TerminalTab', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { View } = require('react-native');
  return { __esModule: true, TerminalTab: () => <View testID="stub-terminal-tab" /> };
});

function seedBoard(attachmentsOffered: boolean): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [boardColumnFixture(), boardColumnFixture({ id: 'lane-review', name: 'Code Review', role: null, position: 1 })],
        tasksById: { 'task-1': boardTaskFixture({ id: 'task-1', session_id: 'sess-1', swimlane_id: 'lane-review' }) },
        snapshotAt: 0,
        showTicketNumbers: true,
        showTaskPriority: true,
        showTaskLabels: true,
        showTaskPullRequests: true,
        showTaskArtifacts: true,
        showTaskIssues: true,
        view: 'full',
        taskCountsByColumnId: {},
        commandTerminals: [],
        commandTerminalsOffered: false,
        earlierConversationsOffered: false,
        resumeOnOpenOffered: false,
        pullRequestChecksOffered: false,
        attachmentsOffered,
        priorities: null,
      },
    },
    pendingMoves: [],
  });
}

describe('SessionScreen footer paperclip', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useSettingsStore.setState({ hydrated: true, preferredSessionLensByTaskId: {} });
  });

  it.each([
    [true, false],
    [false, true],
  ])("follows the task's project board attachmentsOffered=%s (disabled=%s)", async (attachmentsOffered, disabled) => {
    seedBoard(attachmentsOffered);
    await render(
      <ThemeProvider>
        <SessionScreen />
      </ThemeProvider>,
    );

    const paperclip = screen.getByTestId('quick-key-attach', { includeHiddenElements: true });
    expect(paperclip.props.accessibilityState).toEqual(expect.objectContaining({ disabled }));
  });
});
