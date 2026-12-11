import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { SessionUsageWire } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { SESSION_USAGE_STRIP_HEIGHT, SessionUsageStrip } from '@/screens/task/SessionUsageStrip';
import { useActivityStore } from '@/state/activityStore';
import { streamSnapshotFixture, usageFixture } from '@/devsupport/desktopFixtures';

const OPUS_USAGE: SessionUsageWire = usageFixture({
  contextWindow: {
    usedPercentage: 41,
    usedTokens: 82_000,
    cacheTokens: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    contextWindowSize: 200_000,
  },
  model: { id: 'claude-opus-5-5', displayName: 'Opus 5.5', effort: 'high' },
});

function report(sessionId: string, usage: SessionUsageWire | null): void {
  useActivityStore.getState().applySnapshot(sessionId, 'task-1', 'project-1', streamSnapshotFixture({ usage, sessionStatus: 'running' }));
}

async function renderStrip(props: Partial<React.ComponentProps<typeof SessionUsageStrip>> = {}): Promise<void> {
  await render(
    <ThemeProvider>
      <SessionUsageStrip sessionId="sess-1" onPress={null} {...props} />
    </ThemeProvider>,
  );
}

function stripHeight(): unknown {
  return StyleSheet.flatten(screen.getByTestId('session-usage-strip').props.style).height;
}

describe('SessionUsageStrip', () => {
  beforeEach(() => {
    useActivityStore.getState().reset();
  });

  it('shows the model, its effort, the tokens, and the percent', async () => {
    report('sess-1', OPUS_USAGE);
    await renderStrip();

    expect(screen.getByTestId('session-usage-model')).toHaveTextContent('Opus 5.5');
    expect(screen.getByTestId('session-usage-effort')).toHaveTextContent('high');
    expect(screen.getByTestId('session-usage-tokens')).toHaveTextContent('82k / 200k');
    expect(screen.getByTestId('session-usage-percent')).toHaveTextContent('41%');
    expect(StyleSheet.flatten(screen.getByTestId('session-usage-fill').props.style).width).toBe('41%');
    expect(screen.getByLabelText('Opus 5.5, high effort, context window 41% used, 82k of 200k tokens')).toBeTruthy();
  });

  /** The terminal's cell is fitted to the room under this strip, so it must not come and go. */
  it('stands at one height with nothing to show and with everything', async () => {
    await renderStrip();
    expect(stripHeight()).toBe(SESSION_USAGE_STRIP_HEIGHT);
    expect(screen.queryByTestId('session-usage-model')).toBeNull();

    await act(async () => report('sess-1', OPUS_USAGE));
    expect(screen.getByTestId('session-usage-model')).toBeTruthy();
    expect(stripHeight()).toBe(SESSION_USAGE_STRIP_HEIGHT);
  });

  it('draws no effort pill for a model that reports none', async () => {
    report('sess-1', { ...OPUS_USAGE, model: { id: 'gemini-3-pro', displayName: 'Gemini 3 Pro' } });
    await renderStrip();

    expect(screen.getByTestId('session-usage-model')).toBeTruthy();
    expect(screen.queryByTestId('session-usage-effort')).toBeNull();
  });

  it('draws no context figures until the window size is known', async () => {
    report('sess-1', { ...OPUS_USAGE, contextWindow: { ...OPUS_USAGE.contextWindow, contextWindowSize: 0 } });
    await renderStrip();

    expect(screen.getByTestId('session-usage-model')).toBeTruthy();
    expect(screen.queryByTestId('session-usage-tokens')).toBeNull();
    expect(screen.queryByTestId('session-usage-percent')).toBeNull();
  });

  /** A move respawns the session, and the successor reports usage only a few seconds in. */
  it('keeps the last figures through a session swap until the successor reports its own', async () => {
    report('sess-1', OPUS_USAGE);
    await renderStrip();

    await act(async () => report('sess-2', null));
    await screen.rerender(
      <ThemeProvider>
        <SessionUsageStrip sessionId="sess-2" onPress={null} />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('session-usage-model')).toHaveTextContent('Opus 5.5');
    expect(screen.getByTestId('session-usage-percent')).toHaveTextContent('41%');

    await act(async () => report('sess-2', { ...OPUS_USAGE, model: { id: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' } }));
    expect(screen.getByTestId('session-usage-model')).toHaveTextContent('Sonnet 5.5');
  });

  it('opens the details on a tap, and does nothing with none to open', async () => {
    const onPress = jest.fn();
    await renderStrip({ onPress });
    await fireEvent.press(screen.getByTestId('session-usage-strip'));
    expect(onPress).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <ThemeProvider>
        <SessionUsageStrip sessionId="sess-1" onPress={null} />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('session-usage-strip')).toBeDisabled();
  });
});
