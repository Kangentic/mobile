import { create } from 'zustand';

/**
 * The chat reading view's line buffer: cleaned, readable lines derived live
 * from the terminal by the WebView's clean feed (see terminalBridge's
 * 'clean-lines' message). Updates arrive already debounced (~48ms) so a
 * store write per batch is cheap; the cap bounds a long session's memory.
 */
const READING_VIEW_LINE_CAP = 500;

export interface ReadingViewState {
  /** Monotonic per session; lets list consumers key changes cheaply. */
  revision: number;
  lines: string[];
  /**
   * Lines the cap has dropped off the front since the last reset, so a line's
   * number (this plus its index) does not change while output arrives. The feed
   * cuts its blocks by that number.
   */
  droppedLineCount: number;
}

interface ReadingViewStoreState {
  bySessionId: Record<string, ReadingViewState>;
  /**
   * Messages sent from this phone, per session. Only a change means anything:
   * it tells a feed held still under a selection to follow the output again.
   */
  sentMessageCountBySessionId: Record<string, number>;
  applyCleanLines: (sessionId: string, lines: string[], reset: boolean) => void;
  noteMessageSent: (sessionId: string) => void;
  clearSession: (sessionId: string) => void;
  reset: () => void;
}

export const useReadingViewStore = create<ReadingViewStoreState>((set) => ({
  bySessionId: {},
  sentMessageCountBySessionId: {},

  applyCleanLines: (sessionId, lines, reset) =>
    set((state) => {
      const existing = state.bySessionId[sessionId] ?? { revision: 0, lines: [], droppedLineCount: 0 };
      const merged = reset ? [...lines] : [...existing.lines, ...lines];
      const overflow = Math.max(0, merged.length - READING_VIEW_LINE_CAP);
      return {
        bySessionId: {
          ...state.bySessionId,
          [sessionId]: {
            revision: existing.revision + 1,
            lines: overflow > 0 ? merged.slice(overflow) : merged,
            droppedLineCount: (reset ? 0 : existing.droppedLineCount) + overflow,
          },
        },
      };
    }),

  noteMessageSent: (sessionId) =>
    set((state) => ({
      sentMessageCountBySessionId: {
        ...state.sentMessageCountBySessionId,
        [sessionId]: (state.sentMessageCountBySessionId[sessionId] ?? 0) + 1,
      },
    })),

  clearSession: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.bySessionId) && !(sessionId in state.sentMessageCountBySessionId)) return state;
      const bySessionId = { ...state.bySessionId };
      delete bySessionId[sessionId];
      const sentMessageCountBySessionId = { ...state.sentMessageCountBySessionId };
      delete sentMessageCountBySessionId[sessionId];
      return { bySessionId, sentMessageCountBySessionId };
    }),

  reset: () => set({ bySessionId: {}, sentMessageCountBySessionId: {} }),
}));
