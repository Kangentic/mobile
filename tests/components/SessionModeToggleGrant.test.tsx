import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import type { CapabilityVerb } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';
import { SessionModeToggle } from '@/screens/task/SessionModeToggle';
import { useBoardStore } from '@/state/boardStore';

async function grant(verbs: CapabilityVerb[]): Promise<void> {
  await act(async () => {
    useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities: verbs }));
  });
}

async function renderToggle(chatAttention: boolean): Promise<{ onModeChange: jest.Mock }> {
  const onModeChange = jest.fn();
  await render(
    <ThemeProvider>
      <SessionModeToggle mode="terminal" onModeChange={onModeChange} chatAttention={chatAttention} />
    </ThemeProvider>,
  );
  return { onModeChange };
}

function isDisabled(testID: string): boolean {
  const state = screen.getByTestId(testID).props.accessibilityState as { disabled?: boolean } | undefined;
  return state?.disabled === true;
}

describe('SessionModeToggle grant', () => {
  afterEach(async () => {
    await cleanup();
    useBoardStore.getState().reset();
  });

  it('disables Terminal and Chat without read-stream, and leaves Changes live', async () => {
    await grant(['read-diff']);
    const { onModeChange } = await renderToggle(false);

    expect(isDisabled('session-mode-terminal')).toBe(true);
    expect(isDisabled('session-mode-chat')).toBe(true);
    expect(isDisabled('session-mode-changes')).toBe(false);

    await fireEvent.press(screen.getByTestId('session-mode-chat'));
    expect(onModeChange).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('session-mode-changes'));
    expect(onModeChange).toHaveBeenCalledWith('changes');
  });

  it('disables Changes without read-diff, and leaves Terminal and Chat live', async () => {
    await grant(['read-stream']);
    const { onModeChange } = await renderToggle(false);

    expect(isDisabled('session-mode-changes')).toBe(true);
    expect(isDisabled('session-mode-terminal')).toBe(false);
    expect(isDisabled('session-mode-chat')).toBe(false);

    await fireEvent.press(screen.getByTestId('session-mode-changes'));
    expect(onModeChange).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('session-mode-chat'));
    expect(onModeChange).toHaveBeenCalledWith('chat');
  });

  it('disables nothing when both verbs are granted', async () => {
    await grant(['read-stream', 'read-diff']);
    await renderToggle(false);

    expect(isDisabled('session-mode-terminal')).toBe(false);
    expect(isDisabled('session-mode-chat')).toBe(false);
    expect(isDisabled('session-mode-changes')).toBe(false);
  });

  it('shows the chat attention dot with read-stream and hides it without', async () => {
    await grant(['read-stream']);
    const granted = await renderToggle(true);
    expect(granted.onModeChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('session-mode-chat-attention')).toBeTruthy();

    await cleanup();
    await grant(['read-diff']);
    await renderToggle(true);
    expect(screen.queryByTestId('session-mode-chat-attention')).toBeNull();
  });

  it('returns the controls on a regrant', async () => {
    await grant(['read-diff']);
    await renderToggle(true);
    expect(isDisabled('session-mode-chat')).toBe(true);
    expect(screen.queryByTestId('session-mode-chat-attention')).toBeNull();

    await grant(['read-diff', 'read-stream']);
    expect(isDisabled('session-mode-chat')).toBe(false);
    expect(screen.getByTestId('session-mode-chat-attention')).toBeTruthy();
  });
});
