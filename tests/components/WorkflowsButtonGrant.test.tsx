import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { CapabilityVerb } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { WorkflowsButton } from '@/screens/board/WorkflowsButton';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useWorkflowStore } from '@/state/workflowStore';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';
import type { WorkflowListEntry } from '@/workflow/workflowView';

/**
 * Protocol 0.33.0: without `board-tool-read` the Workflows button keeps the
 * list it last had, dimmed and inert. Each test has a not-granted arm and a
 * granted control arm, so reverting `live` in WorkflowsButton fails one.
 */

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));

jest.mock('@/connection/workflowActions', () => ({
  fetchProjectWorkflows: jest.fn().mockResolvedValue(undefined),
}));

const PROJECT_ID = 'project-1';
const DIMMED_OPACITY = 0.4;
const SHIPPING: WorkflowListEntry = { id: 'workflow-1', title: 'Ship the checkout', state: 'running', shownState: 'running' };

function applyGrant(grantedCapabilities: CapabilityVerb[]): void {
  useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: PROJECT_ID, grantedCapabilities }));
}

async function renderButton(): Promise<void> {
  await render(
    <ThemeProvider>
      <WorkflowsButton projectId={PROJECT_ID} />
    </ThemeProvider>,
  );
}

describe('WorkflowsButton and the per-phone grant', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useWorkflowStore.getState().reset();
    useWorkflowStore.getState().setList(PROJECT_ID, [SHIPPING]);
  });

  describe('without board-tool-read granted', () => {
    beforeEach(() => {
      applyGrant(['read-board']);
    });

    it('draws the button dimmed and disabled', async () => {
      await renderButton();

      const button = screen.getByTestId('header-workflows-button');
      expect(button.props.accessibilityState.disabled).toBe(true);
      expect(button).toHaveStyle({ opacity: DIMMED_OPACITY });
    });

    it('does not navigate on a press', async () => {
      await renderButton();

      await fireEvent.press(screen.getByTestId('header-workflows-button'));

      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  describe('with board-tool-read granted (control)', () => {
    beforeEach(() => {
      applyGrant(['read-board', 'board-tool-read']);
    });

    it('draws the button enabled at full opacity', async () => {
      await renderButton();

      const button = screen.getByTestId('header-workflows-button');
      expect(button.props.accessibilityState.disabled).toBe(false);
      expect(button).toHaveStyle({ opacity: 1 });
    });

    it('navigates to the Workflows sheet on a press', async () => {
      await renderButton();

      await fireEvent.press(screen.getByTestId('header-workflows-button'));

      expect(mockPush).toHaveBeenCalledWith({ pathname: '/workflows', params: { projectId: PROJECT_ID } });
    });
  });
});
