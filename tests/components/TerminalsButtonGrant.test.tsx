import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { CapabilityVerb } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { TerminalsButton } from '@/screens/terminals/TerminalsButton';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useCommandTerminalStore } from '@/state/commandTerminalStore';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';

/**
 * Protocol 0.33.0: a phone that knows its grant and lacks `command-terminal`
 * still sees the Terminals button, dimmed and inert, and reads no Earlier list.
 * Each test has a not-granted arm and a granted control arm, so reverting the
 * gate (`live` in TerminalsButton, or `selectCommandTerminalsLive`) fails one.
 */

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const mockLaunchCommandTerminal = jest.fn();
const mockFetchEarlierConversations = jest.fn();
jest.mock('@/connection/actions', () => ({
  launchCommandTerminal: (projectId: string) => mockLaunchCommandTerminal(projectId),
  fetchEarlierConversations: (projectId: string) => mockFetchEarlierConversations(projectId),
}));

const PROJECT_ID = 'project-1';
const DIMMED_OPACITY = 0.4;

function applyGrant(grantedCapabilities: CapabilityVerb[]): void {
  useBoardStore.getState().applyBoardSnapshot(
    boardSnapshotFixture({
      projectId: PROJECT_ID,
      grantedCapabilities,
      commandTerminalsOffered: true,
      earlierConversationsOffered: true,
    }),
  );
}

async function renderButton(): Promise<void> {
  await render(
    <ThemeProvider>
      <TerminalsButton projectId={PROJECT_ID} />
    </ThemeProvider>,
  );
}

describe('TerminalsButton and the per-phone grant', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLaunchCommandTerminal.mockReturnValue('launch-from-button');
    mockFetchEarlierConversations.mockResolvedValue(undefined);
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useCommandTerminalStore.getState().reset();
  });

  describe('without command-terminal granted', () => {
    beforeEach(() => {
      applyGrant(['read-board']);
    });

    it('draws the button dimmed and disabled', async () => {
      await renderButton();

      const button = screen.getByTestId('header-terminals-button');
      expect(button.props.accessibilityState.disabled).toBe(true);
      expect(button).toHaveStyle({ opacity: DIMMED_OPACITY });
    });

    it('does not start a terminal or navigate on a press', async () => {
      await renderButton();

      await fireEvent.press(screen.getByTestId('header-terminals-button'));

      expect(mockLaunchCommandTerminal).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('does not read the Earlier list on mount', async () => {
      await renderButton();

      expect(mockFetchEarlierConversations).not.toHaveBeenCalled();
    });
  });

  describe('with command-terminal granted (control)', () => {
    beforeEach(() => {
      applyGrant(['read-board', 'command-terminal']);
    });

    it('draws the button enabled at full opacity', async () => {
      await renderButton();

      const button = screen.getByTestId('header-terminals-button');
      expect(button.props.accessibilityState.disabled).toBe(false);
      expect(button).toHaveStyle({ opacity: 1 });
    });

    it('starts a terminal and navigates on a press', async () => {
      await renderButton();

      await fireEvent.press(screen.getByTestId('header-terminals-button'));

      expect(mockLaunchCommandTerminal).toHaveBeenCalledWith(PROJECT_ID);
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/command-terminal',
        params: { launchId: 'launch-from-button', projectId: PROJECT_ID },
      });
    });

    it('reads the Earlier list on mount', async () => {
      await renderButton();

      expect(mockFetchEarlierConversations).toHaveBeenCalledWith(PROJECT_ID);
    });
  });
});
