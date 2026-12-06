import React from 'react';
import { act, render } from '@testing-library/react-native';
import type { CapabilityVerb } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { SessionScreen } from '@/screens/task/SessionScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useSettingsStore } from '@/state/settingsStore';
import { useTerminalUiStore } from '@/state/terminalUiStore';
import { useTranscriptStore } from '@/state/transcriptStore';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ taskId: 'task-1', sessionId: 'sess-a', projectId: 'project-1' }),
  useRouter: () => mockRouter,
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));

jest.mock('@/devsupport/retentionProbe', () => ({
  getRetentionProbeVariant: () => 'off',
}));

jest.mock('@/navigation/screenTracking', () => ({
  useReportedLens: jest.fn(),
}));

jest.mock('@/connection/actions', () => ({
  openSessionScreen: jest.fn(),
  closeSessionScreen: jest.fn(),
  moveTaskOptimistic: jest.fn().mockResolvedValue(undefined),
  loadArchivedTasks: jest.fn().mockResolvedValue(undefined),
  setDiffWatch: jest.fn(),
}));

jest.mock('@/screens/task/ChatPane', () => ({
  __esModule: true,
  ChatPane: () => null,
}));

jest.mock('@/screens/task/SessionInputBar', () => ({
  __esModule: true,
  SessionInputBar: () => null,
}));

// Captures the props the session screen hands the terminal lens.
const mockTerminalTabProps: { current: { inputEnabled?: boolean } | null } = { current: null };
jest.mock('@/screens/task/TerminalTab', () => ({
  __esModule: true,
  TerminalTab: (props: { inputEnabled?: boolean }) => {
    mockTerminalTabProps.current = props;
    return null;
  },
}));

async function renderSessionScreen(): Promise<void> {
  await render(
    <ThemeProvider>
      <SessionScreen />
    </ThemeProvider>,
  );
}

function grant(verbs: readonly CapabilityVerb[]): void {
  useBoardStore.setState({ grantedCapabilities: verbs });
}

describe('SessionScreen terminal input follows the interactive-terminal grant', () => {
  beforeEach(() => {
    mockTerminalTabProps.current = null;
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useTranscriptStore.getState().reset();
    useTerminalUiStore.setState({ paintedSessionIds: {} });
    useSettingsStore.setState({ hydrated: true });
  });

  it('keeps the keyboard off the Terminal lens without the grant and lets it on with the grant', async () => {
    // Narrowed phone: it may read a stream but not drive the terminal.
    grant(['read-stream']);
    await renderSessionScreen();
    expect(mockTerminalTabProps.current).not.toBeNull();
    expect(mockTerminalTabProps.current?.inputEnabled).toBe(false);

    // The desktop gives the verb back with no remount.
    await act(() => {
      grant(['read-stream', 'interactive-terminal']);
    });
    expect(mockTerminalTabProps.current?.inputEnabled).toBe(true);
  });

  it('treats a phone whose grant is unknown as allowed (an older desktop)', async () => {
    // grantedCapabilities is undefined after reset: no narrowing was announced.
    await renderSessionScreen();
    expect(mockTerminalTabProps.current?.inputEnabled).toBe(true);
  });
});
