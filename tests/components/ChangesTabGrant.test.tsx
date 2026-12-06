import React from 'react';
import { act, cleanup, render } from '@testing-library/react-native';
import type { CapabilityVerb } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';
import { ChangesTab } from '@/screens/task/ChangesTab';
import { useBoardStore } from '@/state/boardStore';
import { useDiffStore } from '@/state/diffStore';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), push: jest.fn() }),
}));

jest.mock('@/connection/actions', () => ({
  setDiffWatch: jest.fn(),
}));

const TARGET = { taskId: 'task-1', projectId: 'project-1' };

async function grant(verbs: CapabilityVerb[]): Promise<void> {
  await act(async () => {
    useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: verbs }));
  });
}

function getSetDiffWatch(): jest.Mock {
  return jest.requireMock<{ setDiffWatch: jest.Mock }>('@/connection/actions').setDiffWatch;
}

describe('ChangesTab grant', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(async () => {
    await cleanup();
    useDiffStore.getState().reset();
    useBoardStore.getState().reset();
  });

  it('sets no diff watch without read-diff, even while active', async () => {
    await grant(['read-stream']);
    await render(
      <ThemeProvider>
        <ChangesTab taskId="task-1" projectId="project-1" isActive />
      </ThemeProvider>,
    );
    expect(getSetDiffWatch()).not.toHaveBeenCalled();
  });

  it('sets the watch with read-diff, and a regrant while mounted sets it with the target and scope', async () => {
    await grant(['read-stream']);
    await render(
      <ThemeProvider>
        <ChangesTab taskId="task-1" projectId="project-1" isActive />
      </ThemeProvider>,
    );
    expect(getSetDiffWatch()).not.toHaveBeenCalled();

    await grant(['read-stream', 'read-diff']);
    expect(getSetDiffWatch()).toHaveBeenCalledTimes(1);
    expect(getSetDiffWatch()).toHaveBeenCalledWith(TARGET, 'working');
  });

  it('clears the watch when read-diff is revoked while mounted', async () => {
    await grant(['read-diff']);
    await render(
      <ThemeProvider>
        <ChangesTab taskId="task-1" projectId="project-1" isActive />
      </ThemeProvider>,
    );
    expect(getSetDiffWatch()).toHaveBeenCalledWith(TARGET, 'working');

    await grant(['read-stream']);
    expect(getSetDiffWatch()).toHaveBeenLastCalledWith(TARGET, null);
  });
});
