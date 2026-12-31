import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptEntryWire } from '@kangentic/protocol';
import { loadOlderTranscript, loadTranscriptTail } from '@/connection/actions';
import { userEntryFixture } from '@/devsupport/desktopFixtures';
import { useTranscriptStore } from '@/state/transcriptStore';

const { readTranscriptWindow } = vi.hoisted(() => ({ readTranscriptWindow: vi.fn() }));

vi.mock('@/connection/connectionManager', () => ({
  getActiveConnection: vi.fn(() => null),
  requireSubscriptions: vi.fn(),
  requireVerbClient: () => ({ readTranscriptWindow }),
}));
vi.mock('@/connection/bootstrap', () => ({ runBootstrap: vi.fn() }));
// actions.ts reaches the crash-reporting door, whose Sentry import reads native modules at load.
vi.mock('@/observability/crashReporting', () => ({ reportHandledError: vi.fn() }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
}));

function tailWindow(): { revision: number; totalEntries: number; startIndex: number; entries: [] } {
  return { revision: 7, totalEntries: 60, startIndex: 0, entries: [] };
}

afterEach(() => {
  readTranscriptWindow.mockReset();
  useTranscriptStore.getState().reset();
});

/**
 * openSessionScreen fires a tail fetch, and the pane's useTranscriptTail sees
 * no window while that request is still in flight and fires a second. Both
 * resolved with the same window and each applied it wholesale, replacing the
 * feed's cell identity twice mid-layout for no gain - one of the things that
 * left the chat lens parked in empty space on open.
 */
describe('loadTranscriptTail request sharing', () => {
  it('shares one in-flight request between concurrent callers', async () => {
    readTranscriptWindow.mockResolvedValue(tailWindow());

    await Promise.all([loadTranscriptTail('session-1'), loadTranscriptTail('session-1')]);

    expect(readTranscriptWindow).toHaveBeenCalledTimes(1);
  });

  it('does not share across different sessions', async () => {
    readTranscriptWindow.mockResolvedValue(tailWindow());

    await Promise.all([loadTranscriptTail('session-1'), loadTranscriptTail('session-2')]);

    expect(readTranscriptWindow).toHaveBeenCalledTimes(2);
  });

  it('fetches again once the shared request has settled', async () => {
    readTranscriptWindow.mockResolvedValue(tailWindow());

    await loadTranscriptTail('session-1');
    await loadTranscriptTail('session-1');

    expect(readTranscriptWindow).toHaveBeenCalledTimes(2);
  });

  /**
   * The self-heal path retries on the next needsTailFetch change, so a failed
   * request must not leave a poisoned entry that swallows every later attempt.
   */
  it('clears the shared request after a failure so the retry refetches', async () => {
    readTranscriptWindow.mockRejectedValueOnce(new Error('not connected'));

    await expect(loadTranscriptTail('session-1')).rejects.toThrow('not connected');

    readTranscriptWindow.mockResolvedValue(tailWindow());
    await loadTranscriptTail('session-1');

    expect(readTranscriptWindow).toHaveBeenCalledTimes(2);
  });
});

/**
 * A page of history is never the newest window, so it must not stand in for
 * one. The page carries the desktop's revision at the moment it was read, and
 * the held window can be at another: a delta landed meanwhile, or the window
 * was kept across a reconnect (`markWindowsBehind`). Such a page used to
 * replace the newest entries with older ones and call the window current, so
 * nothing read the newest ones again.
 *
 * Seen failing with `loadOlderTranscript` applying its page through
 * `applyWindow`: the feed was left holding the older page alone.
 */
describe('loadOlderTranscript against a window that moved', () => {
  const SESSION_ID = 'session-1';

  function entriesFrom(from: number, to: number, prefix = 'entry'): TranscriptEntryWire[] {
    return Array.from({ length: to - from }, (_, offset) => userEntryFixture({ uuid: `${prefix}-${from + offset}` }));
  }

  function heldUuids(): string[] {
    return useTranscriptStore.getState().bySessionId[SESSION_ID].entries.map((entry) => entry.uuid);
  }

  it('adds the page above a window held across a reconnect, which still needs its newest read', async () => {
    const { retainSession, applyWindow, markWindowsBehind } = useTranscriptStore.getState();
    retainSession(SESSION_ID);
    applyWindow(SESSION_ID, { revision: 4, totalEntries: 6, startIndex: 4, entries: entriesFrom(4, 6) });
    markWindowsBehind();

    readTranscriptWindow.mockResolvedValue({ revision: 9, totalEntries: 8, startIndex: 2, entries: entriesFrom(2, 4) });
    await loadOlderTranscript(SESSION_ID);

    expect(readTranscriptWindow).toHaveBeenCalledWith(SESSION_ID, { beforeIndex: 4, limit: 60 });
    expect(heldUuids()).toEqual(['entry-2', 'entry-3', 'entry-4', 'entry-5']);
    const session = useTranscriptStore.getState().bySessionId[SESSION_ID];
    expect(session.startIndex).toBe(2);
    expect(session.needsTailFetch).toBe(true);
    // Still the revision its newest entries were read at, so the deltas after it apply.
    expect(session.revision).toBe(4);
  });

  it('drops the page when the newest window moved on while it was being read', async () => {
    const { retainSession, applyWindow } = useTranscriptStore.getState();
    retainSession(SESSION_ID);
    applyWindow(SESSION_ID, { revision: 4, totalEntries: 6, startIndex: 4, entries: entriesFrom(4, 6) });

    readTranscriptWindow.mockImplementation(async () => {
      // More than a window's worth arrived while away, so this one does not reach the held one.
      applyWindow(SESSION_ID, { revision: 9, totalEntries: 90, startIndex: 88, entries: entriesFrom(88, 90) });
      return { revision: 9, totalEntries: 90, startIndex: 2, entries: entriesFrom(2, 4) };
    });
    await loadOlderTranscript(SESSION_ID);

    expect(heldUuids()).toEqual(['entry-88', 'entry-89']);
    expect(useTranscriptStore.getState().bySessionId[SESSION_ID].startIndex).toBe(88);
  });

  it('drops the page when the conversation was reset while it was being read', async () => {
    const { retainSession, applyWindow, applyTranscript } = useTranscriptStore.getState();
    retainSession(SESSION_ID);
    applyWindow(SESSION_ID, { revision: 4, totalEntries: 6, startIndex: 4, entries: entriesFrom(4, 6) });

    readTranscriptWindow.mockImplementation(async () => {
      applyTranscript({ kind: 'transcript', sessionId: SESSION_ID, taskId: 'task-1', payload: { mode: 'reset', revision: 5, totalEntries: 0 } });
      return { revision: 4, totalEntries: 6, startIndex: 2, entries: entriesFrom(2, 4) };
    });
    await loadOlderTranscript(SESSION_ID);

    const session = useTranscriptStore.getState().bySessionId[SESSION_ID];
    expect(session.hasWindow).toBe(false);
    expect(session.needsTailFetch).toBe(true);
  });
});
