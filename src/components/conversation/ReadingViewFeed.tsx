import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { MonoText, Text, useTheme } from '@/components';
import { useReadingViewStore, type ReadingViewState } from '@/state/readingViewStore';
import { useFeedEndAnchor } from './scrollFeedToEnd';

export interface ReadingViewFeedProps {
  sessionId: string;
}

const JUMP_TO_LATEST_THRESHOLD_PX = 600;

// A stable identity: an inline object literal re-triggers FlashList layout on
// every render, and this feed re-renders on every cleaned-output revision.
const MAINTAIN_VISIBLE_CONTENT_POSITION = { autoscrollToBottomThreshold: 0.2 } as const;

// A stable empty identity, so a session with no cleaned output yet does not
// hand the memo below a new array on every render.
const EMPTY_LINES: readonly string[] = [];

/**
 * Lines per block. A block is one native text view, which is as far as the
 * platform's copy reaches: Android selects a range inside it, and iOS's long
 * press copies all of it (`RCTParagraphComponentView`, read at 0.88). So it is
 * about a screen of lines, enough to hold an answer and not the whole session.
 *
 * The cost is a screen reader's: a block is one item to it, read out whole, where
 * each line used to be its own. Taken for the copying.
 */
const LINES_PER_BLOCK = 40;

/** The press after which the platform starts a selection. */
const LONG_PRESS_MS = Platform.OS === 'ios' ? 500 : 400;
/** Shorter than that, so the text is already still when the selection starts. */
const HOLD_AFTER_PRESS_MS = 250;
/** How long a held feed waits for the tap or drag that ends it. */
const HOLD_LIMIT_MS = 30_000;

interface ReadingViewBlock {
  key: string;
  /** Where the block starts in the buffer; the first block is always 0. */
  firstLineIndex: number;
  text: string;
}

/** Cuts the buffer into blocks by line NUMBER, so a boundary stays put while the cap drops lines off the front. */
function blocksOf(lines: readonly string[], droppedLineCount: number): ReadingViewBlock[] {
  const blocks: ReadingViewBlock[] = [];
  let start = 0;
  while (start < lines.length) {
    const blockNumber = Math.floor((droppedLineCount + start) / LINES_PER_BLOCK);
    const end = Math.min(lines.length, (blockNumber + 1) * LINES_PER_BLOCK - droppedLineCount);
    blocks.push({ key: `block-${blockNumber}`, firstLineIndex: start, text: lines.slice(start, end).join('\n') });
    start = end;
  }
  return blocks;
}

/**
 * Keeps the feed still from a long press until the next tap or drag, or until
 * someone goes on to type or send, so the text being selected is not replaced
 * under the selection. A full-screen agent redraws every line several times a
 * second, and a native text view drops its selection when its text is set.
 *
 * It listens to raw touches and claims no gesture: the selection is the
 * platform's. Nothing reports that a selection ended, hence the time limit.
 */
function useHeldWhileSelecting(sessionId: string): {
  held: ReadingViewState | null;
  release: () => void;
  onTouchStart: (event: GestureResponderEvent) => void;
  onTouchEnd: (event: GestureResponderEvent) => void;
  onTouchCancel: () => void;
} {
  const [held, setHeld] = useState<ReadingViewState | null>(null);
  const pressStartedAtRef = useRef(0);
  const pressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const limitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPress = useCallback(() => {
    if (pressTimerRef.current !== null) clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
  }, []);

  const release = useCallback(() => {
    cancelPress();
    if (limitTimerRef.current !== null) clearTimeout(limitTimerRef.current);
    limitTimerRef.current = null;
    setHeld(null);
  }, [cancelPress]);

  // On another session too: a held text belongs to the session it was pressed in.
  useEffect(() => release, [release, sessionId]);

  // Someone going on to type is done selecting, and must see the reply arrive.
  // The send counts too: a dictated message goes out with the keyboard closed.
  const isHeld = held !== null;
  useEffect(() => {
    if (!isHeld) return;
    const keyboardSubscription = Keyboard.addListener('keyboardDidShow', release);
    const unsubscribeFromSends = useReadingViewStore.subscribe((state, previousState) => {
      if (state.sentMessageCountBySessionId[sessionId] !== previousState.sentMessageCountBySessionId[sessionId]) release();
    });
    return () => {
      keyboardSubscription.remove();
      unsubscribeFromSends();
    };
  }, [isHeld, release, sessionId]);

  const onTouchStart = useCallback((event: GestureResponderEvent) => {
    cancelPress();
    pressStartedAtRef.current = event.nativeEvent.timestamp;
    pressTimerRef.current = setTimeout(() => {
      pressTimerRef.current = null;
      // A second long press keeps the text the first one held.
      setHeld((current) => current ?? useReadingViewStore.getState().bySessionId[sessionId] ?? null);
      if (limitTimerRef.current !== null) clearTimeout(limitTimerRef.current);
      limitTimerRef.current = setTimeout(release, HOLD_LIMIT_MS);
    }, HOLD_AFTER_PRESS_MS);
  }, [cancelPress, release, sessionId]);

  // Lifted before the platform would select anything, so it was a tap. Judged by
  // the touches' own times: JS can hear of both late and close together, and a
  // long press must still hold then (its timer goes on and does so).
  const onTouchEnd = useCallback(
    (event: GestureResponderEvent) => {
      if (event.nativeEvent.timestamp - pressStartedAtRef.current < LONG_PRESS_MS) release();
    },
    [release],
  );

  return { held, release, onTouchStart, onTouchEnd, onTouchCancel: cancelPress };
}

/**
 * The chat lens for sessions WITHOUT a structured transcript (codex, gemini,
 * plain shells): a readable, auto-cleaned line feed derived live from the
 * terminal by the WebView's clean feed. Terminal = exact; this = readable.
 * Input in this mode still composes agent messages; the terminal lens is one
 * tap away for full fidelity.
 */
export function ReadingViewFeed({ sessionId }: ReadingViewFeedProps): React.JSX.Element {
  const theme = useTheme();
  const liveState = useReadingViewStore((state) => state.bySessionId[sessionId] ?? null);
  const { held, release, onTouchStart, onTouchEnd, onTouchCancel } = useHeldWhileSelecting(sessionId);
  const readingState = held ?? liveState;
  const lines = readingState?.lines ?? EMPTY_LINES;
  const droppedLineCount = readingState?.droppedLineCount ?? 0;

  // Memoised for the same reason MAINTAIN_VISIBLE_CONTENT_POSITION is a
  // constant: a fresh `data` identity re-triggers FlashList layout. Rebuilt
  // inline, this ran on every render of a component that re-renders on every
  // cleaned-output revision - the streaming path, so constantly.
  // A reset renumbers, which is correct: the frame REPLACED the content.
  const blocks = useMemo(() => blocksOf(lines, droppedLineCount), [lines, droppedLineCount]);

  const listRef = useRef<FlashListRef<ReadingViewBlock>>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const showJumpToLatestRef = useRef(false);

  // Same initial anchor as the transcript feed: this lens is the newest-output
  // view, so it opens at the newest line and hands over on the first drag.
  const userTookOverScrollRef = useRef(false);
  const onScrollBeginDrag = useCallback(() => {
    userTookOverScrollRef.current = true;
    release();
  }, [release]);
  const anchorToEnd = useFeedEndAnchor(listRef, userTookOverScrollRef);
  // For the content's size and for the list's own, as ConversationFeed does: a
  // taller composer makes the list shorter and moves the end with it.
  const stayAtEnd = useCallback(() => {
    if (userTookOverScrollRef.current || blocks.length === 0) return;
    anchorToEnd();
  }, [anchorToEnd, blocks.length]);

  // Hands the feed back to the anchor, as ConversationFeed's button does and for
  // the same reason: keep the two in step. The latest is not in a held text.
  const jumpToLatest = useCallback(() => {
    userTookOverScrollRef.current = false;
    release();
    anchorToEnd();
  }, [anchorToEnd, release]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distanceFromBottom = contentSize.height - layoutMeasurement.height - contentOffset.y;
    const nextShowJumpToLatest = distanceFromBottom > JUMP_TO_LATEST_THRESHOLD_PX;
    if (nextShowJumpToLatest === showJumpToLatestRef.current) return;
    showJumpToLatestRef.current = nextShowJumpToLatest;
    setShowJumpToLatest(nextShowJumpToLatest);
  }, []);

  const renderItem = useCallback(
    ({ item }: { item: ReadingViewBlock }) => (
      <MonoText size="caption" selectable testID={`reading-view-line-${item.firstLineIndex}`} style={styles.block}>
        {item.text}
      </MonoText>
    ),
    [],
  );

  return (
    <View
      testID="reading-view"
      style={styles.flex}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
    >
      {blocks.length === 0 ? (
        <View style={styles.empty}>
          <Text variant="body" color="secondary">
            Waiting for output...
          </Text>
        </View>
      ) : (
        <FlashList<ReadingViewBlock>
          ref={listRef}
          testID="reading-view-list"
          data={blocks}
          keyExtractor={(block) => block.key}
          renderItem={renderItem}
          onScroll={onScroll}
          onScrollBeginDrag={onScrollBeginDrag}
          onContentSizeChange={stayAtEnd}
          onLayout={stayAtEnd}
          scrollEventThrottle={64}
          maintainVisibleContentPosition={MAINTAIN_VISIBLE_CONTENT_POSITION}
          contentContainerStyle={{ paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm }}
          // This lens shares the composer with the transcript one. No row is
          // tappable today, so this is consistency rather than a live bug -
          // but the moment one becomes tappable it would be.
          keyboardShouldPersistTaps="handled"
        />
      )}
      {showJumpToLatest ? (
        <Pressable
          accessibilityRole="button"
          testID="reading-view-jump-to-latest"
          onPress={jumpToLatest}
          style={[
            styles.jumpToLatest,
            {
              minHeight: theme.minTouchSize,
              borderRadius: theme.minTouchSize / 2,
              backgroundColor: theme.colors.surfaceRaised,
              borderColor: theme.colors.border,
              paddingHorizontal: theme.spacing.lg,
              bottom: theme.spacing.lg,
            },
          ]}
        >
          <Text variant="caption" color="accent">
            Jump to latest
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  block: {
    flexShrink: 1,
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  jumpToLatest: {
    position: 'absolute',
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
});
