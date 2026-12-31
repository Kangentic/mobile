/**
 * ReadingViewFeed: the chat lens for sessions without a structured transcript.
 * This covers what is invisible on screen and easy to lose: the identity of
 * the list's `data` in the streaming path, the scroll to the newest line, and
 * what lets its text be copied (task #195). Selecting itself is the platform's
 * and was checked on an emulator, not here.
 */
import React from 'react';
import { DeviceEventEmitter } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { ReadingViewFeed } from '@/components/conversation/ReadingViewFeed';
import { useReadingViewStore } from '@/state/readingViewStore';

interface CapturedBlock {
  key: string;
  firstLineIndex: number;
  text: string;
}

const capturedData: unknown[] = [];
const mockCapturedProps: {
  current: {
    data?: CapturedBlock[];
    renderItem?: (info: { item: CapturedBlock }) => React.JSX.Element;
    onContentSizeChange?: () => void;
    onLayout?: () => void;
    onScroll?: (event: object) => void;
    onScrollBeginDrag?: () => void;
  };
} = {
  current: {},
};
const mockFlashListScrollToEnd = jest.fn();
const mockNativeScrollToEnd = jest.fn();

jest.mock('@shopify/flash-list', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  return {
    __esModule: true,
    FlashList: ReactModule.forwardRef(function MockFlashList(
      props: {
        data: CapturedBlock[];
        onContentSizeChange?: () => void;
        onLayout?: () => void;
        onScroll?: (event: object) => void;
        onScrollBeginDrag?: () => void;
      },
      forwardedRef: unknown,
    ) {
      capturedData.push(props.data);
      mockCapturedProps.current = props;
      ReactModule.useImperativeHandle(forwardedRef, () => ({
        scrollToEnd: mockFlashListScrollToEnd,
        getNativeScrollRef: () => ({ scrollToEnd: mockNativeScrollToEnd }),
      }));
      return null;
    }),
  };
});

async function renderFeed(): Promise<{ rerender: (sessionId?: string) => Promise<void> }> {
  const view = await render(
    <ThemeProvider>
      <ReadingViewFeed sessionId="sess-1" />
    </ThemeProvider>,
  );
  return {
    rerender: (sessionId = 'sess-1') =>
      view.rerender(
        <ThemeProvider>
          <ReadingViewFeed sessionId={sessionId} />
        </ThemeProvider>,
      ),
  };
}

/**
 * FlashList's own scrollToEnd is the walk behind Sentry MOBILE-F; the transcript
 * feed's half of this is tests/components/ConversationTab.anchorLoop.test.tsx.
 *
 * Mutation that reddens these: make `scrollFeedToEnd` call `list?.scrollToEnd`.
 */
describe('ReadingViewFeed scrolling to the newest line', () => {
  beforeEach(async () => {
    useReadingViewStore.getState().reset();
    mockFlashListScrollToEnd.mockClear();
    mockNativeScrollToEnd.mockClear();
    await act(() => {
      useReadingViewStore.getState().applyCleanLines('sess-1', ['npm run lint', 'All checks passed'], false);
    });
    await renderFeed();
  });

  it('anchors through the native scroll, not through the list', async () => {
    await act(() => {
      mockCapturedProps.current.onContentSizeChange?.();
    });

    expect(mockNativeScrollToEnd).toHaveBeenCalledWith({ animated: false });
    expect(mockFlashListScrollToEnd).not.toHaveBeenCalled();
  });

  /** As the transcript feed: opening Chat makes a settled list shorter, with the same content. */
  it('anchors when the list itself gets shorter, unless the reader has dragged', async () => {
    await act(() => {
      mockCapturedProps.current.onLayout?.();
    });
    expect(mockNativeScrollToEnd).toHaveBeenCalledWith({ animated: false });

    await act(() => {
      mockCapturedProps.current.onScrollBeginDrag?.();
    });
    mockNativeScrollToEnd.mockClear();
    await act(() => {
      mockCapturedProps.current.onLayout?.();
    });
    expect(mockNativeScrollToEnd).not.toHaveBeenCalled();
  });

  it('jumps through the native scroll and hands the feed back to the anchor', async () => {
    await act(() => {
      mockCapturedProps.current.onScroll?.({
        nativeEvent: {
          contentOffset: { x: 0, y: 0 },
          contentSize: { width: 400, height: 30000 },
          layoutMeasurement: { width: 400, height: 800 },
        },
      });
    });

    await fireEvent.press(screen.getByTestId('reading-view-jump-to-latest'));

    expect(mockNativeScrollToEnd).toHaveBeenCalledWith({ animated: false });
    expect(mockFlashListScrollToEnd).not.toHaveBeenCalled();
  });

  /**
   * A drag takes the feed off the anchor; Jump to latest hands it back, until the
   * next drag.
   *
   * Mutation that reddens this: delete `userTookOverScrollRef.current = false;`
   * from `jumpToLatest` in ReadingViewFeed.tsx.
   */
  it('hands the feed back to the anchor after Jump to latest, until the next drag', async () => {
    await act(() => {
      mockCapturedProps.current.onScroll?.({
        nativeEvent: {
          contentOffset: { x: 0, y: 0 },
          contentSize: { width: 400, height: 30000 },
          layoutMeasurement: { width: 400, height: 800 },
        },
      });
    });
    expect(screen.getByTestId('reading-view-jump-to-latest')).toBeTruthy();

    await act(() => {
      mockCapturedProps.current.onScrollBeginDrag?.();
    });
    await act(() => {
      mockCapturedProps.current.onContentSizeChange?.();
    });
    expect(mockNativeScrollToEnd).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('reading-view-jump-to-latest'));
    mockNativeScrollToEnd.mockClear();
    await act(() => {
      mockCapturedProps.current.onContentSizeChange?.();
    });
    expect(mockNativeScrollToEnd).toHaveBeenCalledWith({ animated: false });

    mockNativeScrollToEnd.mockClear();
    await act(() => {
      mockCapturedProps.current.onScrollBeginDrag?.();
    });
    await act(() => {
      mockCapturedProps.current.onContentSizeChange?.();
    });
    expect(mockNativeScrollToEnd).not.toHaveBeenCalled();
  });
});

/**
 * The transcript feed's half of this is in tests/components/ConversationTab.test.tsx
 * ("the end anchor lands after the mount"), with the shelf it was found on. The
 * immediate scroll can run before the taller content is mounted, so the anchor
 * scrolls once more on the next frame unless the reader has dragged by then.
 *
 * Mutations that redden these: drop the deferred `scrollFeedToEnd` from
 * `useFeedEndAnchor` (the first), or its `userTookOverScrollRef` check (the
 * second).
 */
describe('ReadingViewFeed end anchor after the mount', () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    useReadingViewStore.getState().reset();
    await act(() => {
      useReadingViewStore.getState().applyCleanLines('sess-1', ['npm run lint', 'All checks passed'], false);
    });
    await renderFeed();
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    mockNativeScrollToEnd.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('scrolls to the end again on the next frame', async () => {
    await act(() => {
      mockCapturedProps.current.onContentSizeChange?.();
    });
    expect(mockNativeScrollToEnd).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(32);
    });
    expect(mockNativeScrollToEnd).toHaveBeenCalledTimes(2);
  });

  it('leaves the feed where a drag in that frame put it', async () => {
    await act(() => {
      mockCapturedProps.current.onContentSizeChange?.();
    });
    await act(() => {
      mockCapturedProps.current.onScrollBeginDrag?.();
    });
    await act(async () => {
      jest.advanceTimersByTime(32);
    });

    expect(mockNativeScrollToEnd).toHaveBeenCalledTimes(1);
  });

  /**
   * Mutation that reddens this: delete `if (pendingFrameRef.current !== null)
   * cancelAnimationFrame(pendingFrameRef.current);` from the callback
   * `useFeedEndAnchor` returns. Two frames' worth of calls then each schedule
   * their own deferred scroll, so 4 native calls land instead of 3.
   */
  it('coalesces two anchors inside one frame into one deferred scroll', async () => {
    await act(() => {
      mockCapturedProps.current.onContentSizeChange?.();
      mockCapturedProps.current.onContentSizeChange?.();
    });
    expect(mockNativeScrollToEnd).toHaveBeenCalledTimes(2);

    await act(async () => {
      jest.advanceTimersByTime(32);
    });
    expect(mockNativeScrollToEnd).toHaveBeenCalledTimes(3);
  });

  /**
   * The mock's ref goes null on unmount, so a leaked frame's scroll would be a
   * no-op and the native call count alone cannot see it. Assert the mechanism:
   * the pending frame's id is cancelled.
   *
   * Mutation that reddens this: delete the cleanup `useEffect` in
   * `useFeedEndAnchor`. The pending frame then survives the unmount.
   */
  it('cancels the pending frame when the feed unmounts', async () => {
    const requestSpy = jest.spyOn(globalThis, 'requestAnimationFrame');
    const cancelSpy = jest.spyOn(globalThis, 'cancelAnimationFrame');
    await act(() => {
      mockCapturedProps.current.onContentSizeChange?.();
    });
    expect(requestSpy).toHaveBeenCalledTimes(1);
    const pendingFrameId = requestSpy.mock.results[0]?.value as number;
    mockNativeScrollToEnd.mockClear();
    cancelSpy.mockClear();

    await act(() => {
      screen.unmount();
    });
    expect(cancelSpy).toHaveBeenCalledWith(pendingFrameId);

    await act(async () => {
      jest.advanceTimersByTime(32);
    });
    expect(mockNativeScrollToEnd).not.toHaveBeenCalled();
  });

  /**
   * Mutation that reddens this: make `jumpToLatest` in ReadingViewFeed.tsx call
   * `scrollFeedToEnd(listRef.current)` directly (imported from
   * './scrollFeedToEnd') instead of `anchorToEnd()`.
   */
  it('scrolls again on the next frame after Jump to latest', async () => {
    await act(() => {
      mockCapturedProps.current.onScroll?.({
        nativeEvent: {
          contentOffset: { x: 0, y: 0 },
          contentSize: { width: 400, height: 30000 },
          layoutMeasurement: { width: 400, height: 800 },
        },
      });
    });
    await fireEvent.press(screen.getByTestId('reading-view-jump-to-latest'));
    expect(mockNativeScrollToEnd).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(32);
    });
    expect(mockNativeScrollToEnd).toHaveBeenCalledTimes(2);
    expect(mockNativeScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
  });
});

describe('ReadingViewFeed list data identity', () => {
  beforeEach(() => {
    capturedData.length = 0;
    useReadingViewStore.getState().reset();
  });

  /**
   * A fresh `data` array makes FlashList re-run layout for the whole list. This
   * component re-renders on every cleaned-output revision, so rebuilding the
   * rows inline meant re-laying-out the feed on every frame of a streaming
   * turn - the hot path, not an edge case.
   */
  it('hands FlashList the same rows array when the lines have not changed', async () => {
    await act(() => {
      useReadingViewStore.getState().applyCleanLines('sess-1', ['npm run lint', 'All checks passed'], false);
    });
    const { rerender } = await renderFeed();
    await rerender();

    expect(capturedData.length).toBeGreaterThanOrEqual(2);
    const [firstRows, secondRows] = capturedData;
    expect(secondRows).toBe(firstRows);
  });

  it('hands FlashList a new rows array once the lines change', async () => {
    await act(() => {
      useReadingViewStore.getState().applyCleanLines('sess-1', ['npm run lint'], false);
    });
    await renderFeed();
    const beforeAppend = capturedData[capturedData.length - 1];

    await act(() => {
      useReadingViewStore.getState().applyCleanLines('sess-1', ['All checks passed'], false);
    });

    const afterAppend = capturedData[capturedData.length - 1];
    expect(afterAppend).not.toBe(beforeAppend);
    expect(afterAppend).toEqual([expect.objectContaining({ text: 'npm run lint\nAll checks passed' })]);
  });
});

function numberedLines(from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, index) => `line ${from + index}`);
}

async function applyLines(lines: string[], { reset, sessionId = 'sess-1' }: { reset: boolean; sessionId?: string }): Promise<void> {
  await act(() => {
    useReadingViewStore.getState().applyCleanLines(sessionId, lines, reset);
  });
}

function shownBlocks(): CapturedBlock[] {
  return mockCapturedProps.current.data ?? [];
}

function shownText(): string {
  return shownBlocks()
    .map((block) => block.text)
    .join('\n');
}

/**
 * A selection cannot cross two native text views, so how the lines are grouped
 * is what decides how much can be copied at once.
 */
describe('ReadingViewFeed text blocks', () => {
  beforeEach(() => {
    useReadingViewStore.getState().reset();
  });

  /** Mutation that reddens this: drop `selectable` from the row's MonoText. */
  it('draws many lines as one selectable text', async () => {
    const lines = numberedLines(0, 90);
    await applyLines(lines, { reset: false });
    await renderFeed();

    expect(shownBlocks().map((block) => block.text)).toEqual([
      lines.slice(0, 40).join('\n'),
      lines.slice(40, 80).join('\n'),
      lines.slice(80).join('\n'),
    ]);

    const drawRow = mockCapturedProps.current.renderItem;
    if (drawRow === undefined) throw new Error('the list was given no renderItem');
    await render(<ThemeProvider>{drawRow({ item: shownBlocks()[0] })}</ThemeProvider>);
    const row = screen.getByTestId('reading-view-line-0');
    expect(row.props.selectable).toBe(true);
    expect(row).toHaveTextContent(/^line 0\s*line 1\s/);
  });

  /**
   * At the cap every new line drops one off the front. Blocks cut from the
   * front of the buffer would then all change text on every line of output,
   * under any selection.
   *
   * Mutation that reddens this: pass 0 for `droppedLineCount` in the feed's
   * `blocksOf` call.
   */
  it('leaves the blocks already on screen as they are while output runs past the line cap', async () => {
    await applyLines(numberedLines(0, 500), { reset: false });
    await renderFeed();
    const before = new Map(shownBlocks().map((block) => [block.key, block.text]));

    await applyLines(numberedLines(500, 507), { reset: false });

    const after = shownBlocks();
    const changed = after.filter((block) => before.has(block.key) && before.get(block.key) !== block.text).map((block) => block.key);
    // The oldest lost the 7 lines the cap dropped; the newest took lines in.
    expect(changed).toEqual([after[0].key, 'block-12']);
    expect(after[0].firstLineIndex).toBe(0);
    expect(shownText()).toBe(numberedLines(7, 507).join('\n'));
  });
});

/**
 * A native text view drops its selection when its text is set, and a
 * full-screen agent replaces every line several times a second. So a long press
 * holds the text still until the next tap or drag.
 *
 * Mutation that reddens the holding cases: read `liveState` instead of
 * `held ?? liveState` in ReadingViewFeed. Each release case names its own.
 */
describe('ReadingViewFeed while text is being selected', () => {
  const FRAME = ['Reading the guard', 'one moment'];
  const NEXT_FRAME = ['Reading the login page', 'two moments'];

  beforeEach(async () => {
    jest.useFakeTimers();
    useReadingViewStore.getState().reset();
    await applyLines(FRAME, { reset: false });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** A touch as the platforms send it: the time is the finger's, not the moment JS got to it. */
  async function touch(phase: 'touchStart' | 'touchEnd' | 'touchCancel', timestamp: number = Date.now()): Promise<void> {
    await fireEvent(screen.getByTestId('reading-view'), phase, { nativeEvent: { timestamp } });
  }

  async function pressFor(heldMs: number, end: 'touchEnd' | 'touchCancel' = 'touchEnd'): Promise<void> {
    await touch('touchStart');
    await act(async () => {
      jest.advanceTimersByTime(heldMs);
    });
    await touch(end);
  }

  const longPress = () => pressFor(600);
  const tap = () => pressFor(60);

  it('keeps the text under a long press while the agent redraws', async () => {
    await renderFeed();
    await touch('touchStart');
    // The platforms start a selection at 400 and 500 ms: still by then, finger down.
    await act(async () => {
      jest.advanceTimersByTime(390);
    });
    const held = shownBlocks();
    await applyLines(NEXT_FRAME, { reset: true });
    expect(shownBlocks()).toBe(held);

    await act(async () => {
      jest.advanceTimersByTime(210);
    });
    await touch('touchEnd');
    await applyLines(['a third frame'], { reset: true });
    expect(shownBlocks()).toBe(held);
    expect(shownText()).toBe(FRAME.join('\n'));
  });

  /** Mutation that reddens this: empty `onTouchEnd`. */
  it('shows the newest text again at the next tap', async () => {
    await renderFeed();
    await longPress();
    await applyLines(NEXT_FRAME, { reset: true });
    expect(shownText()).toBe(FRAME.join('\n'));

    await tap();
    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  /**
   * The text goes still before the platform calls the press a long one, so a
   * press lifted in between has selected nothing. Seen failing: it held the
   * feed until the next tap, or for half a minute.
   */
  it('lets go when the finger lifts before the platform starts a selection', async () => {
    await renderFeed();
    await pressFor(300);

    await applyLines(NEXT_FRAME, { reset: true });
    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  /**
   * JS can be busy for the whole press, and then gets both touches at once. The
   * selection is there all the same, so the finger's own times decide.
   *
   * Mutation that reddens this: release in `onTouchEnd` whenever the press timer
   * is still waiting.
   */
  it('holds the text under a long press that JS only heard of when it ended', async () => {
    await renderFeed();
    const pressedAt = Date.now();
    await touch('touchStart', pressedAt);
    await touch('touchEnd', pressedAt + 700);
    await act(async () => {
      jest.advanceTimersByTime(300);
    });

    await applyLines(NEXT_FRAME, { reset: true });
    expect(shownText()).toBe(FRAME.join('\n'));
  });

  /** The button sits over the feed, so its touch is not always one the feed sees end. Seen failing. */
  it('shows the newest text again at Jump to latest', async () => {
    await renderFeed();
    await longPress();
    await applyLines(NEXT_FRAME, { reset: true });
    await act(() => {
      mockCapturedProps.current.onScroll?.({
        nativeEvent: {
          contentOffset: { x: 0, y: 0 },
          contentSize: { width: 400, height: 30000 },
          layoutMeasurement: { width: 400, height: 800 },
        },
      });
    });

    await fireEvent.press(screen.getByTestId('reading-view-jump-to-latest'));
    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  /**
   * A dictated message goes out with the keyboard closed, and its reply must
   * not come in under text that is still held. Seen failing.
   */
  it('shows the newest text again when a message is sent to this session, and to no other', async () => {
    await renderFeed();
    await longPress();
    await applyLines(NEXT_FRAME, { reset: true });

    await act(() => {
      useReadingViewStore.getState().noteMessageSent('sess-2');
    });
    expect(shownText()).toBe(FRAME.join('\n'));

    await act(() => {
      useReadingViewStore.getState().noteMessageSent('sess-1');
    });
    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  /** Mutation that reddens this: delete `release();` from `onScrollBeginDrag`. */
  it('shows the newest text again when the feed is dragged', async () => {
    await renderFeed();
    await longPress();
    await applyLines(NEXT_FRAME, { reset: true });

    await act(() => {
      mockCapturedProps.current.onScrollBeginDrag?.();
    });
    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  /**
   * Copy, then paste into the message box: neither tap lands on the feed, and
   * the reply would come in under text that is still held.
   *
   * Mutation that reddens this: delete the keyboard listener.
   */
  it('shows the newest text again once the keyboard opens', async () => {
    await renderFeed();
    await longPress();
    await applyLines(NEXT_FRAME, { reset: true });
    expect(shownText()).toBe(FRAME.join('\n'));

    await act(() => {
      DeviceEventEmitter.emit('keyboardDidShow', {
        duration: 0,
        easing: 'keyboard',
        endCoordinates: { screenX: 0, screenY: 380, width: 411, height: 300 },
      });
    });

    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  /** Mutation that reddens this: delete the `HOLD_LIMIT_MS` timer. */
  it('never holds for longer than half a minute, since nothing reports that a selection ended', async () => {
    await renderFeed();
    await longPress();
    await applyLines(NEXT_FRAME, { reset: true });
    await act(async () => {
      jest.advanceTimersByTime(29_000);
    });
    expect(shownText()).toBe(FRAME.join('\n'));

    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  /** Mutation that reddens this: `setHeld(useReadingViewStore...)` without `current ??`. */
  it('keeps what the first long press held when a second one follows, as moving a selection does', async () => {
    await renderFeed();
    await longPress();
    await applyLines(NEXT_FRAME, { reset: true });

    await longPress();
    expect(shownText()).toBe(FRAME.join('\n'));
  });

  /**
   * The platform can cancel the touch once its own selection takes over, after
   * the text has gone still.
   *
   * Mutation that reddens this: make `onTouchCancel` call `release`.
   */
  it('keeps the hold when the touch of a long press is cancelled', async () => {
    await renderFeed();
    await pressFor(600, 'touchCancel');

    await applyLines(NEXT_FRAME, { reset: true });
    expect(shownText()).toBe(FRAME.join('\n'));
  });

  /**
   * Mutation that reddens this: arm the limit only when `limitTimerRef.current`
   * is null, so the first press's timer runs on.
   */
  it('counts the half minute again from a second long press', async () => {
    await renderFeed();
    await longPress();
    await applyLines(NEXT_FRAME, { reset: true });
    await act(async () => {
      jest.advanceTimersByTime(20_000);
    });
    await longPress();
    await act(async () => {
      jest.advanceTimersByTime(20_000);
    });
    expect(shownText()).toBe(FRAME.join('\n'));

    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  it.each([
    ['a tap', 'touchEnd'],
    ['the start of a scroll', 'touchCancel'],
  ] as const)('holds nothing for %s', async (_name, end) => {
    await renderFeed();
    await pressFor(100, end);
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });

    await applyLines(NEXT_FRAME, { reset: true });
    expect(shownText()).toBe(NEXT_FRAME.join('\n'));
  });

  /** Mutation that reddens this: drop `sessionId` from the hook's cleanup effect. */
  it("never shows one session's held text on the next", async () => {
    const { rerender } = await renderFeed();
    await longPress();
    await applyLines(['another session'], { reset: false, sessionId: 'sess-2' });

    await rerender('sess-2');
    expect(shownText()).toBe('another session');
  });
});
