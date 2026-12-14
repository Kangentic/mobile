import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { SessionUsageWire } from '@kangentic/protocol';
import { ThemeProvider, darkTerminalTheme } from '@/components';
import { TRACK_MIN_WIDTH } from '@/lib/usageStripFold';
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

/** The measuring copy is hidden from screen readers, so these reach hidden elements too. */
function styleOf(testID: string): Record<string, unknown> {
  return (StyleSheet.flatten(screen.getByTestId(testID, { includeHiddenElements: true }).props.style) ?? {}) as Record<string, unknown>;
}

/**
 * The signed-off look (task #189): the desktop ContextBar's pill for every
 * piece, one context pill for the figures and the bar, no outline, and the
 * model one tone above the rest.
 */
describe('SessionUsageStrip pills', () => {
  beforeEach(() => {
    useActivityStore.getState().reset();
    report('sess-1', OPUS_USAGE);
  });

  it('draws the tokens, the bar and the percent inside one context pill', async () => {
    await renderStrip();
    const contextPill = within(screen.getByTestId('session-usage-context'));

    expect(contextPill.getByTestId('session-usage-tokens')).toBeTruthy();
    expect(contextPill.getByTestId('session-usage-fill')).toBeTruthy();
    expect(contextPill.getByTestId('session-usage-percent')).toBeTruthy();
  });

  it('draws every pill with no outline, inset 9 across and 3 down', async () => {
    await renderStrip();

    for (const pill of ['session-usage-model-pill', 'session-usage-effort-pill', 'session-usage-context']) {
      expect(styleOf(pill).borderWidth ?? 0).toBe(0);
      expect(styleOf(pill).paddingHorizontal).toBe(9);
      expect(styleOf(pill).paddingVertical).toBe(3);
      expect(styleOf(pill).backgroundColor).toBe(darkTerminalTheme.colors.surfaceRaised);
    }
  });

  /**
   * Jest lays nothing out, so this pins the mechanism: at basis auto Yoga grew
   * the track to the whole row and the pill ran off the screen on a release
   * build, its percent cut off.
   */
  it('gives the context pill only the room left, the desktop\'s flex-1 basis-0', async () => {
    await renderStrip();

    expect(styleOf('session-usage-context').flexGrow).toBe(1);
    expect(styleOf('session-usage-context').flexBasis).toBe(0);
  });

  it('never lets the model pill shrink', async () => {
    await renderStrip();

    expect(styleOf('session-usage-model-pill').flexShrink ?? 0).toBe(0);
    expect(styleOf('session-usage-model-pill').minWidth).toBeUndefined();
  });

  it('leads with the model and draws the effort and figures one tone down', async () => {
    await renderStrip();

    expect(styleOf('session-usage-model').color).toBe(darkTerminalTheme.colors.textSecondary);
    for (const piece of ['session-usage-effort', 'session-usage-tokens', 'session-usage-percent']) {
      expect(styleOf(piece).color).toBe(darkTerminalTheme.colors.textMuted);
    }
  });

  it('starts at the back button\'s edge and ends at the column chip\'s', async () => {
    await renderStrip();

    expect(styleOf('session-usage-strip').paddingLeft).toBe(4);
    expect(styleOf('session-usage-strip').paddingRight).toBe(12);
  });
});

/**
 * The fold (G1, the desktop's `context-bar-fold.ts`): the model and effort
 * always show whole, the token fraction goes once it would squeeze the bar
 * under 80, and the context pill goes whole below the bar's 40 floor. Widths:
 * an 80 model and 60 effort pill (148 with the gap), a 22 percent (a 96
 * context pill at the floor), a 64 fraction (72 with its gap). Everything at
 * comfort is 356, so a 360 strip (344 inside its padding) folds the fraction.
 */
describe('SessionUsageStrip fold', () => {
  beforeEach(() => {
    useActivityStore.getState().reset();
    report('sess-1', OPUS_USAGE);
  });

  // Each test renders the strip live (with an onPress): RNTL delivers no event,
  // layout included, under a responder that refuses the touch, and a disabled
  // Pressable does.
  async function layout(testID: string, width: number): Promise<void> {
    await fireEvent(screen.getByTestId(testID, { includeHiddenElements: true }), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width, height: 22 } },
    });
  }

  async function measureStrip(stripWidth: number): Promise<void> {
    await layout('session-usage-model-pill', 80);
    await layout('session-usage-effort-pill', 60);
    await layout('session-usage-tokens-measure', 64);
    await layout('session-usage-percent-measure', 22);
    await layout('session-usage-strip', stripWidth);
  }

  it('keeps every piece where the bar keeps its comfort width', async () => {
    await renderStrip({ onPress: jest.fn() });
    await measureStrip(410);

    expect(screen.getByTestId('session-usage-tokens')).toBeTruthy();
    expect(screen.getByTestId('session-usage-percent')).toBeTruthy();
  });

  it('drops the token fraction first, and keeps the model, effort, bar and percent', async () => {
    await renderStrip({ onPress: jest.fn() });
    await measureStrip(360);

    expect(screen.queryByTestId('session-usage-tokens')).toBeNull();
    expect(screen.getByTestId('session-usage-model')).toHaveTextContent('Opus 5.5');
    expect(screen.getByTestId('session-usage-effort')).toHaveTextContent('high');
    expect(screen.getByTestId('session-usage-fill')).toBeTruthy();
    expect(screen.getByTestId('session-usage-percent')).toHaveTextContent('41%');
  });

  it('drops the bar and percent together, never the model or effort, below the bar\'s floor', async () => {
    await renderStrip({ onPress: jest.fn() });
    await measureStrip(250);

    expect(screen.queryByTestId('session-usage-context')).toBeNull();
    expect(screen.queryByTestId('session-usage-percent')).toBeNull();
    expect(screen.getByTestId('session-usage-model')).toBeTruthy();
    expect(screen.getByTestId('session-usage-effort')).toBeTruthy();
  });

  it('brings the fraction back when the strip widens', async () => {
    await renderStrip({ onPress: jest.fn() });
    await measureStrip(360);
    expect(screen.queryByTestId('session-usage-tokens')).toBeNull();

    await layout('session-usage-strip', 410);
    expect(screen.getByTestId('session-usage-tokens')).toHaveTextContent('82k / 200k');
  });

  /**
   * The desktop's note: deciding from the row's live overflow would flip a
   * piece in and out at the edge. So the fraction is still laid out, unseen,
   * while it is folded, and the bar's pill reports no width for the fold to read.
   */
  it('decides only from widths the fold cannot change', async () => {
    await renderStrip({ onPress: jest.fn() });
    await measureStrip(360);

    const measure = screen.getByTestId('session-usage-tokens-measure', { includeHiddenElements: true });
    expect(measure).toHaveTextContent('82k / 200k');
    expect(measure).not.toBeVisible();
    expect(styleOf('session-usage-tokens-measure').fontVariant).toEqual(['tabular-nums']);
    expect(screen.getByTestId('session-usage-context').props.onLayout).toBeUndefined();
  });

  it('still speaks the tokens while they are folded', async () => {
    await renderStrip({ onPress: jest.fn() });
    await measureStrip(360);

    expect(screen.getByLabelText('Opus 5.5, high effort, context window 41% used, 82k of 200k tokens')).toBeTruthy();
  });

  /** Everything at comfort is 356, so a strip of 372 (356 inside its 16 of padding) is the last that keeps the tokens. */
  it('keeps the tokens at the exact strip width that fits everything, and folds them one dp under', async () => {
    await renderStrip({ onPress: jest.fn() });
    await measureStrip(372);
    expect(screen.getByTestId('session-usage-tokens')).toBeTruthy();

    await layout('session-usage-strip', 371);
    expect(screen.queryByTestId('session-usage-tokens')).toBeNull();
    expect(screen.getByTestId('session-usage-percent')).toBeTruthy();
  });

  /** The model, effort and the context pill at its floor are 244, so 260 is the last strip that keeps the pill. */
  it('keeps the context pill at the exact strip width that fits it, and folds it one dp under', async () => {
    await renderStrip({ onPress: jest.fn() });
    await measureStrip(260);
    expect(screen.getByTestId('session-usage-context')).toBeTruthy();
    expect(screen.getByTestId('session-usage-percent')).toBeTruthy();
    expect(screen.queryByTestId('session-usage-tokens')).toBeNull();

    await layout('session-usage-strip', 259);
    expect(screen.queryByTestId('session-usage-context')).toBeNull();
    expect(screen.queryByTestId('session-usage-percent')).toBeNull();
  });

  /** No effort pill means no gap between the model and it: fixed 80, context 96, fraction 72, comfort 40 is 288. */
  it('counts no gap for an effort a model does not report', async () => {
    report('sess-1', { ...OPUS_USAGE, model: { id: 'claude-opus-5-5', displayName: 'Opus 5.5' } });
    await renderStrip({ onPress: jest.fn() });
    await layout('session-usage-model-pill', 80);
    await layout('session-usage-tokens-measure', 64);
    await layout('session-usage-percent-measure', 22);
    await layout('session-usage-strip', 304);
    expect(screen.getByTestId('session-usage-tokens')).toBeTruthy();

    await layout('session-usage-strip', 303);
    expect(screen.queryByTestId('session-usage-tokens')).toBeNull();
    expect(screen.getByTestId('session-usage-percent')).toBeTruthy();
  });

  /** Nothing folds before the pieces are measured: a zero width reads as unmeasured, not as no room. */
  it('folds nothing while only the strip has been measured', async () => {
    await renderStrip({ onPress: jest.fn() });
    await layout('session-usage-strip', 60);

    expect(screen.getByTestId('session-usage-tokens')).toBeTruthy();
    expect(screen.getByTestId('session-usage-percent')).toBeTruthy();
  });

  /** Layout events land one at a time, so each piece is missing for a moment with the strip already measured. */
  it.each([
    ['model pill', 'session-usage-model-pill'],
    ['effort pill', 'session-usage-effort-pill'],
    ['copy of the tokens', 'session-usage-tokens-measure'],
    ['copy of the percent', 'session-usage-percent-measure'],
  ])('folds nothing while the %s is the one piece not yet measured', async (_name, unmeasured) => {
    await renderStrip({ onPress: jest.fn() });
    const pieces: [string, number][] = [
      ['session-usage-model-pill', 80],
      ['session-usage-effort-pill', 60],
      ['session-usage-tokens-measure', 64],
      ['session-usage-percent-measure', 22],
    ];
    for (const [testID, width] of pieces) {
      if (testID !== unmeasured) await layout(testID, width);
    }
    await layout('session-usage-strip', 250);

    expect(screen.getByTestId('session-usage-tokens')).toBeTruthy();
    expect(screen.getByTestId('session-usage-percent')).toBeTruthy();
  });

  /** No model pill means no gap before the effort: fixed 60, context 96, fraction 72, comfort 40 is 268. */
  it('counts no gap before an effort that has no model name ahead of it', async () => {
    report('sess-1', { ...OPUS_USAGE, model: { id: 'claude-opus-5-5', displayName: '', effort: 'high' } });
    await renderStrip({ onPress: jest.fn() });
    await layout('session-usage-effort-pill', 60);
    await layout('session-usage-tokens-measure', 64);
    await layout('session-usage-percent-measure', 22);
    await layout('session-usage-strip', 284);
    expect(screen.getByTestId('session-usage-tokens')).toBeTruthy();

    await layout('session-usage-strip', 283);
    expect(screen.queryByTestId('session-usage-tokens')).toBeNull();
    expect(screen.getByTestId('session-usage-percent')).toBeTruthy();
  });

  /** With neither pill the context pill is first in the row, so no gap leads it: 88, fraction 72, comfort 40 is 200. */
  it('counts no leading gap when the context pill stands alone', async () => {
    report('sess-1', { ...OPUS_USAGE, model: { id: 'claude-opus-5-5', displayName: '' } });
    await renderStrip({ onPress: jest.fn() });
    await layout('session-usage-tokens-measure', 64);
    await layout('session-usage-percent-measure', 22);
    await layout('session-usage-strip', 216);
    expect(screen.queryByTestId('session-usage-model-pill')).toBeNull();
    expect(screen.getByTestId('session-usage-tokens')).toBeTruthy();

    await layout('session-usage-strip', 215);
    expect(screen.queryByTestId('session-usage-tokens')).toBeNull();
    expect(screen.getByTestId('session-usage-percent')).toBeTruthy();
  });

  it('hides the measuring copy of the tokens and the percent from screen readers', async () => {
    await renderStrip();

    expect(screen.queryByTestId('session-usage-tokens-measure')).toBeNull();
    expect(screen.queryByTestId('session-usage-percent-measure')).toBeNull();
    expect(screen.getByTestId('session-usage-tokens-measure', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('session-usage-percent-measure', { includeHiddenElements: true })).toBeTruthy();
  });

  it('lays out no measuring copy while the window size is unknown', async () => {
    report('sess-1', { ...OPUS_USAGE, contextWindow: { ...OPUS_USAGE.contextWindow, contextWindowSize: 0 } });
    await renderStrip();

    expect(screen.queryByTestId('session-usage-tokens-measure', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByTestId('session-usage-percent-measure', { includeHiddenElements: true })).toBeNull();
  });

  it('keeps the bar at least 40 wide', async () => {
    await renderStrip();

    expect(styleOf('session-usage-track').minWidth).toBe(TRACK_MIN_WIDTH);
  });
});
