import { create } from 'zustand';
import type { TranscriptEntryWire, TranscriptEvent, TranscriptWindowResponsePayload } from '@kangentic/protocol';

/**
 * How many sessions keep their transcript window in memory at once. The
 * task screen retains the session it shows (plus the last couple visited,
 * so backing out and returning is instant); everything else drops
 * transcript deltas at this boundary and re-fetches a window on the next
 * screen open.
 */
const RETAINED_SESSION_CAP = 3;

/**
 * A contiguous window of the session's transcript (protocol v2): the
 * desktop never sends the whole conversation. `entries[0]` sits at
 * absolute index `startIndex` in the full transcript; older history is
 * paged in via transcript-window requests, and live deltas upsert into or
 * append after the window.
 */
export interface TranscriptSessionState {
  /**
   * Whether a transcript window has ever been applied for this session.
   * Deliberately NOT derived from `revision`: that is a raw wire number and
   * nothing in the protocol reserves a value for "no window yet", so reading
   * a sentinel out of it would make the screen's loading state depend on
   * what the desktop happens to send. Until this is true the session has no
   * window - `entries` is empty and `totalEntries` may still be non-zero
   * (a delta can land first and report the length).
   */
  hasWindow: boolean;
  entries: TranscriptEntryWire[];
  /** Absolute index of entries[0] in the full transcript. > 0 means more history exists above the window. */
  startIndex: number;
  /** Full transcript length at `revision` - drives the load-older affordance. */
  totalEntries: number;
  /** The desktop's whole-transcript revision this window reflects. */
  revision: number;
  /**
   * Bumped only when settled content lands at or past the previous window
   * end - i.e. the streaming turn produced new tail entries. The live-tail
   * buffer resets on this, NOT on older-page prepends or mid-window edits,
   * so paging history never wipes an in-progress stream render.
   */
  tailRevision: number;
  /**
   * Set when a delta arrived that this window cannot apply (a gap past the
   * window end, a uuid conflict, a reset signal, or a delta seen before
   * any window), or when the window outlived its connection
   * (`markWindowsBehind`). The screen re-requests the newest window when it
   * sees this; deltas keep being tracked meanwhile.
   */
  needsTailFetch: boolean;
}

interface TranscriptStoreState {
  bySessionId: Record<string, TranscriptSessionState>;
  /** LRU, most recently retained last. */
  retainedSessionIds: string[];
  retainSession: (sessionId: string) => void;
  releaseSession: (sessionId: string) => void;
  shedBackgroundTranscripts: () => void;
  markWindowsBehind: () => void;
  applyTranscript: (event: TranscriptEvent) => void;
  applyWindow: (sessionId: string, window: TranscriptWindowResponsePayload) => void;
  applyOlderPage: (sessionId: string, page: TranscriptWindowResponsePayload) => void;
  reset: () => void;
}

function emptySessionState(): TranscriptSessionState {
  return { hasWindow: false, entries: [], startIndex: 0, totalEntries: 0, revision: -1, tailRevision: 0, needsTailFetch: true };
}

/** Reuse the previous entry object when content is unchanged so memoized rows skip re-render on `previous === next`. */
function preserveIdentity(previousEntry: TranscriptEntryWire | undefined, nextEntry: TranscriptEntryWire): TranscriptEntryWire {
  if (!previousEntry || previousEntry.uuid !== nextEntry.uuid) return nextEntry;
  return JSON.stringify(previousEntry) === JSON.stringify(nextEntry) ? previousEntry : nextEntry;
}

export const useTranscriptStore = create<TranscriptStoreState>((set, get) => ({
  bySessionId: {},
  retainedSessionIds: [],

  retainSession: (sessionId) =>
    set((state) => {
      const withoutSession = state.retainedSessionIds.filter((retainedId) => retainedId !== sessionId);
      const retainedSessionIds = [...withoutSession, sessionId];
      const evictedIds = retainedSessionIds.slice(0, Math.max(0, retainedSessionIds.length - RETAINED_SESSION_CAP));
      const keptIds = retainedSessionIds.slice(Math.max(0, retainedSessionIds.length - RETAINED_SESSION_CAP));
      if (evictedIds.length === 0) return { retainedSessionIds: keptIds };
      const bySessionId = { ...state.bySessionId };
      for (const evictedId of evictedIds) delete bySessionId[evictedId];
      return { retainedSessionIds: keptIds, bySessionId };
    }),

  releaseSession: (sessionId) =>
    set((state) => {
      if (!state.retainedSessionIds.includes(sessionId)) return state;
      const bySessionId = { ...state.bySessionId };
      delete bySessionId[sessionId];
      return {
        retainedSessionIds: state.retainedSessionIds.filter((retainedId) => retainedId !== sessionId),
        bySessionId,
      };
    }),

  /**
   * Empties every retained session's transcript except the most recent, which
   * is the one on screen (`retainedSessionIds` is LRU, newest last). Called on
   * an OS memory warning - see `src/observability/memoryPressure.ts`.
   *
   * Worth doing even though the cap is only three: a transcript's ENTRY count
   * is uncapped. `applyOlderPage` prepends and never trims,
   * and `applyTranscript` pushes tail entries and never trims, so a long
   * scrolled-back session holds an arbitrary number of entries carrying full
   * tool inputs and results. Three of those is not a small number.
   *
   * RETENTION IS NOT REVOKED, and that distinction is the whole correctness of
   * this function. Retention is a claim the SCREENS own (`retainSession` on
   * mount, `releaseSession` on unmount), and three separate guards key off it:
   * `applyTranscript` drops live deltas for a session that is not retained,
   * `applyWindow` DISCARDS a fetched window for one, and `releaseSession`
   * no-ops for one. An earlier revision deleted the shed sessions from
   * `retainedSessionIds` outright, which made the drop unrecoverable rather
   * than reconstructible: a `SessionScreen` lower in the stack is still
   * MOUNTED, so `openSessionScreen` (a mount effect, not a focus effect) never
   * runs again, and even an explicit refetch would have had its window thrown
   * away on arrival. The pane stayed blank for the life of the process while
   * the agent went on streaming into a store that was discarding it.
   *
   * So the entries go and the claim stays. `needsTailFetch` is the signal
   * `useTranscriptTail` watches from the pane, not from the feed inside it, so
   * a mounted pane refetches one BOUNDED window in place of the unbounded
   * scrolled-back accumulation this exists to release - which is the saving,
   * not a concession to it. Idempotent: re-running over an already-emptied
   * session produces the same state, and with one or zero retained sessions it
   * does nothing.
   */
  shedBackgroundTranscripts: () =>
    set((state) => {
      if (state.retainedSessionIds.length <= 1) return state;
      const keptId = state.retainedSessionIds[state.retainedSessionIds.length - 1];
      if (keptId === undefined) return state;
      let shedAnySession = false;
      const bySessionId = { ...state.bySessionId };
      for (const retainedId of state.retainedSessionIds) {
        if (retainedId === keptId) continue;
        const shedSession = bySessionId[retainedId];
        if (shedSession === undefined || !shedSession.hasWindow) continue;
        // Everything the desktop will re-send on the next window fetch, reset
        // to the pre-fetch shape. `totalEntries` is kept: it is a scalar the
        // feed reads for a row's position and costs nothing to hold.
        bySessionId[retainedId] = {
          ...emptySessionState(),
          totalEntries: shedSession.totalEntries,
          // Advanced, never rewound - the same thing `applyTranscript`'s reset
          // branch does with the same `emptySessionState()` spread, and for
          // the same reason. Every other writer only ever moves this forward,
          // and `ConversationTab` resets its live-tail buffer on any CHANGE,
          // so falling back to the spread's 0 would fire that reset twice
          // (once rewinding here, once when the refetched window advances past
          // it). Advancing once is independently correct: the buffered tail
          // describes entries this shed just dropped.
          tailRevision: shedSession.tailRevision + 1,
        };
        shedAnySession = true;
      }
      // Reference-stable when there was nothing to drop. Listeners fire on
      // EVERY warning, not only the ones that breadcrumb, and on Android 14+
      // `backgrounded` arrives on every app switch - so returning a fresh
      // object regardless would re-render every transcript consumer for a
      // no-op, several times a session.
      if (!shedAnySession) return state;
      return { bySessionId };
    }),

  /**
   * A new session with the desktop was established, so every window held here
   * was read on an earlier one and may be missing what happened in between. The
   * desktop does not say: it counts the transcript as known when a phone
   * subscribes, and sends only what changes after that. So Chat missed a turn
   * that ended while the phone was away, and showed the gap only when the next
   * change exposed it.
   *
   * The entries stay on screen, and the read that follows replaces or extends
   * them (`applyWindow`). Not covered: a change that lands after that read and
   * before the desktop has this phone subscribed again waits for the next one.
   */
  markWindowsBehind: () =>
    set((state) => {
      const heldIds = Object.keys(state.bySessionId).filter((sessionId) => {
        const session = state.bySessionId[sessionId];
        return session.hasWindow && !session.needsTailFetch;
      });
      if (heldIds.length === 0) return state;
      const bySessionId = { ...state.bySessionId };
      for (const heldId of heldIds) bySessionId[heldId] = { ...bySessionId[heldId], needsTailFetch: true };
      return { bySessionId };
    }),

  applyTranscript: (event) => {
    const state = get();
    // Non-retained sessions drop transcript payloads entirely - triage only
    // needs activity state, and a full conversation per background session
    // would grow without bound.
    if (!state.retainedSessionIds.includes(event.sessionId)) return;
    const previous = state.bySessionId[event.sessionId] ?? emptySessionState();
    const payload = event.payload;

    // Stale or duplicate delta (rekey replays, chunk arriving after a newer
    // window): revisions only move forward.
    if (payload.revision < previous.revision) return;

    if (payload.mode === 'reset') {
      set({
        bySessionId: {
          ...state.bySessionId,
          [event.sessionId]: {
            ...emptySessionState(),
            revision: payload.revision,
            totalEntries: payload.totalEntries,
            tailRevision: previous.tailRevision + 1,
          },
        },
      });
      return;
    }

    // A delta with no window yet only records that a fetch is needed - the
    // window request will bring the actual entries.
    if (!previous.hasWindow) {
      set({
        bySessionId: {
          ...state.bySessionId,
          [event.sessionId]: { ...previous, totalEntries: payload.totalEntries, needsTailFetch: true },
        },
      });
      return;
    }

    const windowEnd = previous.startIndex + previous.entries.length;
    let entries = previous.entries;
    let tailGrew = false;
    let gap = false;

    for (const upsert of payload.upserts) {
      if (upsert.index < previous.startIndex) continue; // above/below the loaded window - not visible
      const position = upsert.index - previous.startIndex;
      if (position < entries.length) {
        if (entries === previous.entries) entries = [...previous.entries];
        const isTail = upsert.index >= windowEnd - 1;
        // The streaming tail entry changes on every delta by definition, so the
        // O(entry-size) JSON.stringify identity check in preserveIdentity is pure
        // waste there (it always returns the new entry, and the tail entry grows
        // token by token). Only run it for stable mid-window entries, where an
        // unchanged upsert should reuse the object so memoized rows skip re-render.
        entries[position] = isTail ? upsert.entry : preserveIdentity(previous.entries[position], upsert.entry);
        if (isTail) tailGrew = true;
      } else if (position === entries.length) {
        if (entries === previous.entries) entries = [...previous.entries];
        entries.push(upsert.entry);
        tailGrew = true;
      } else {
        // A hole past the window end - entries between were never received
        // (e.g. deltas dropped while this session was unretained).
        gap = true;
        break;
      }
    }

    set({
      bySessionId: {
        ...state.bySessionId,
        [event.sessionId]: {
          hasWindow: true,
          entries: gap ? previous.entries : entries,
          startIndex: previous.startIndex,
          totalEntries: payload.totalEntries,
          revision: payload.revision,
          tailRevision: tailGrew && !gap ? previous.tailRevision + 1 : previous.tailRevision,
          needsTailFetch: previous.needsTailFetch || gap,
        },
      },
    });
  },

  /**
   * The NEWEST window: a first load, or a read again after a reset, a gap, a
   * shed or a reconnect. A page of history goes through `applyOlderPage`.
   */
  applyWindow: (sessionId, window) => {
    const state = get();
    if (!state.retainedSessionIds.includes(sessionId)) return;
    const previous = state.bySessionId[sessionId] ?? emptySessionState();

    const windowEnd = window.startIndex + window.entries.length;
    const previousEnd = previous.startIndex + previous.entries.length;

    // A newer window that starts inside the held one, on the same entry, is the
    // same conversation further on, so the older pages above it stay. Without
    // them, someone who had scrolled back would lose their place on every
    // return to the app (`markWindowsBehind`).
    const overlapPosition = window.startIndex - previous.startIndex;
    const overlappedEntry = overlapPosition > 0 ? previous.entries[overlapPosition] : undefined;
    const keepsOlderPages = overlappedEntry !== undefined && overlappedEntry.uuid === window.entries[0]?.uuid;
    const olderEntries = keepsOlderPages ? previous.entries.slice(0, overlapPosition) : [];

    // Otherwise wholesale. Either way, preserve identity for entries that were
    // already loaded at the same absolute index so unchanged rows skip re-render.
    const newestEntries = window.entries.map((entry, position) => {
      const absoluteIndex = window.startIndex + position;
      const previousPosition = absoluteIndex - previous.startIndex;
      const previousEntry =
        previousPosition >= 0 && previousPosition < previous.entries.length ? previous.entries[previousPosition] : undefined;
      return preserveIdentity(previousEntry, entry);
    });

    set({
      bySessionId: {
        ...state.bySessionId,
        [sessionId]: {
          hasWindow: true,
          entries: [...olderEntries, ...newestEntries],
          startIndex: keepsOlderPages ? previous.startIndex : window.startIndex,
          totalEntries: window.totalEntries,
          revision: window.revision,
          tailRevision: windowEnd > previousEnd || !previous.hasWindow ? previous.tailRevision + 1 : previous.tailRevision,
          needsTailFetch: false,
        },
      },
    });
  },

  /**
   * A page of history, read by `loadOlderTranscript`: it goes above the held
   * window when it still ends where that window starts, and is dropped when the
   * window moved while the page was on its way. The next scroll asks again.
   *
   * It says nothing about the newest entries, so `revision`, `totalEntries` and
   * `needsTailFetch` stay as they were. The two revisions need not match: a
   * delta can land while the page is on its way, and a window held across a
   * reconnect is behind (`markWindowsBehind`). Taking such a page for a newer
   * window left Chat on old history with nothing to correct it.
   */
  applyOlderPage: (sessionId, page) =>
    set((state) => {
      const held = state.bySessionId[sessionId];
      if (held === undefined || !held.hasWindow) return state;
      if (page.entries.length === 0 || page.startIndex + page.entries.length !== held.startIndex) return state;
      return {
        bySessionId: {
          ...state.bySessionId,
          [sessionId]: {
            ...held,
            entries: [...page.entries, ...held.entries],
            startIndex: page.startIndex,
          },
        },
      };
    }),

  reset: () => set({ bySessionId: {}, retainedSessionIds: [] }),
}));

export function selectTranscriptForSession(state: TranscriptStoreState, sessionId: string): TranscriptSessionState | null {
  return state.bySessionId[sessionId] ?? null;
}

export function selectHasMoreHistory(state: TranscriptStoreState, sessionId: string): boolean {
  const session = state.bySessionId[sessionId];
  return session ? session.startIndex > 0 : false;
}

/**
 * Whether a session on screen has no transcript window it can use, so the newest
 * one has to be fetched (`useTranscriptTail`). No entry at all counts: that is a
 * first fetch still on its way, or one that failed. A session nobody retains
 * needs none, because `applyWindow` would throw the answer away.
 */
export function selectNeedsTranscriptTail(state: TranscriptStoreState, sessionId: string): boolean {
  return state.retainedSessionIds.includes(sessionId) && (state.bySessionId[sessionId]?.needsTailFetch ?? true);
}

/** Which surface the Chat lens shows for a session. */
export type ChatLens = 'loading' | 'reading-view' | 'conversation';

/**
 * THE single answer to "what is the Chat lens showing", because two callers
 * need it and they must never disagree.
 *
 * `ChatPane` renders it, and `SessionScreen` reads it to decide whether the
 * terminal runs its clean-feed parser - the reading view is derived from that
 * feed, so the parser must be on exactly when the reading view is on. They
 * were computed separately and by different rules: the screen treated any
 * store entry with `totalEntries === 0` as the fallback, while the pane waited
 * for `hasWindow`. In the gap the terminal was told to start its clean feed
 * while the pane still showed "Loading conversation...", which re-keys
 * `TerminalPane`'s init and re-initialises the WebView for nothing.
 *
 * `hasWindow`, not the presence of an entry, is what says a window has landed:
 * a delta can arrive before the window request resolves and create the entry
 * with `totalEntries > 0` and no entries at all. Routing on `totalEntries`
 * alone rendered the conversation feed with zero cells and no loading state -
 * a blank screen, observed live.
 */
export function selectChatLens(state: TranscriptStoreState, sessionId: string | null): ChatLens {
  // ConversationTab owns the no-session empty state, so it is what renders.
  if (sessionId === null) return 'conversation';
  const session = state.bySessionId[sessionId];
  if (session === undefined || !session.hasWindow) return 'loading';
  return session.totalEntries === 0 ? 'reading-view' : 'conversation';
}

/** One space for every run of whitespace, trimmed: a transcript keeps what the agent was typed, not the phone's spacing. */
function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Whether the chat shows a message the desktop never answered for (Sentry
 * MOBILE-T, task #188): a `user` entry at or past `baselineIndex`, the
 * session's `totalEntries` when Send was pressed, whose text is what was sent
 * or ends with it after a space. "Ends with", because the desktop pastes a
 * sent file's path and one space ahead of the text; after a space, so a short
 * reply ("ok") never settles on an entry that only ends in its letters
 * ("book"). A send of files alone matches any new `user` entry.
 *
 * Only the loaded window can be seen, so an entry above it never matches and
 * the composer falls back to its failure line. Never the activity feed's
 * prompt event: that cannot say who typed the prompt, so a prompt typed on the
 * desktop would clear the phone's draft.
 */
export function selectSentMessageShown(
  state: TranscriptStoreState,
  sessionId: string,
  sent: { baselineIndex: number; text: string },
): boolean {
  const session = state.bySessionId[sessionId];
  if (session === undefined || !session.hasWindow) return false;
  const sentText = collapseWhitespace(sent.text);
  for (let position = Math.max(0, sent.baselineIndex - session.startIndex); position < session.entries.length; position += 1) {
    const entry = session.entries[position];
    if (entry?.kind !== 'user') continue;
    if (sentText.length === 0) return true;
    const entryText = collapseWhitespace(entry.text);
    if (entryText === sentText || entryText.endsWith(` ${sentText}`)) return true;
  }
  return false;
}
