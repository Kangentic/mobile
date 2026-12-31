import { useEffect } from 'react';
import { loadTranscriptTail } from '@/connection/actions';
import { useGranted } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { selectNeedsTranscriptTail, useTranscriptStore } from '@/state/transcriptStore';

/**
 * Waits before each retry of a failed newest-window fetch; the length is the
 * retry budget. Chosen, not measured: past the capability timeout (10 s) a
 * stuck desktop has three more chances over ~17 s, which covers a bootstrap
 * or a rekey without polling a desktop that is genuinely refusing.
 */
const TAIL_FETCH_RETRY_DELAYS_MS = [2000, 5000, 10000];

/**
 * Fetches a session's newest transcript window whenever the store has none it
 * can use: a first fetch that failed, a `reset` signal, a delta gap, a window
 * dropped under memory pressure, or one held across a reconnect, which may be
 * missing what happened meanwhile. Opening a screen does the first fetch.
 *
 * Called from something that stays mounted whatever the Chat lens shows
 * (`ChatPane`, `CompletedTaskScreen`), never from the conversation feed. It
 * lived there once: a `reset` leaves no window, the lens then draws "Loading
 * conversation...", the feed unmounts, and the fetch that would have ended the
 * loading state went with it. A first fetch that failed never mounted the feed
 * at all.
 *
 * It retries a bounded number of times. A fetch that fails on a channel that is
 * already up changes nothing this effect depends on, so without its own retry
 * it would wait for the next reconnect. A fetch that ANSWERS and still leaves
 * the store without a window (a reset overtook it) counts as failed too. A
 * landed window, a dropped channel or a session swap cancels the retries
 * through the cleanup.
 */
export function useTranscriptTail(sessionId: string | null): void {
  const needsTail = useTranscriptStore((state) => sessionId !== null && selectNeedsTranscriptTail(state, sessionId));
  const established = useChannelStore((state) => state.established);
  // A transcript window is a read-stream read (protocol 0.33.0): not sent
  // without the verb, and sent on a regrant.
  const streamGranted = useGranted('read-stream');

  useEffect(() => {
    if (sessionId === null || !needsTail || !established || !streamGranted) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const fetchTail = async (retryIndex: number): Promise<void> => {
      try {
        await loadTranscriptTail(sessionId);
      } catch {
        // The store still says it needs a window, which is what decides below.
      }
      if (cancelled || !selectNeedsTranscriptTail(useTranscriptStore.getState(), sessionId)) return;
      const retryDelayMs = TAIL_FETCH_RETRY_DELAYS_MS[retryIndex];
      // Out of retries: the next channel, flag, grant or session change starts
      // a fresh budget.
      if (retryDelayMs === undefined) return;
      retryTimer = setTimeout(() => void fetchTail(retryIndex + 1), retryDelayMs);
    };
    void fetchTail(0);
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [needsTail, established, streamGranted, sessionId]);
}
