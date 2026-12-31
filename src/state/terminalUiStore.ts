import { create } from 'zustand';
import type { TerminalStickyModes } from '@/terminal/modeRestore';

/**
 * The quick keys' Shift (task #169, decision F2). `once` applies to the next
 * Tab or arrow and then releases; `locked` holds until tapped off, as a phone
 * keyboard's caps lock does.
 */
export type ShiftState = 'off' | 'once' | 'locked';

/**
 * One tap on Shift. A tap turns it on for the next key; a second tap inside
 * the double-tap window locks it; a slower second tap turns it off again, and
 * a tap on a locked Shift turns it off. That is a phone keyboard's Shift key.
 */
export function nextShiftState(current: ShiftState, doubleTap: boolean): ShiftState {
  switch (current) {
    case 'off':
      return 'once';
    case 'once':
      return doubleTap ? 'locked' : 'off';
    case 'locked':
      return 'off';
  }
}

interface TerminalUiStoreState {
  /**
   * DECCKM (application cursor mode) per session, reported by the xterm
   * WebView's VT parser. The quick-key bar reads it to build SS3 arrow
   * sequences instead of CSI; everything defaults to false (normal mode).
   */
  applicationCursorModeBySessionId: Record<string, boolean>;
  /**
   * The last sticky VT modes the WebView reported per session, replayed ahead
   * of the scrollback on every re-init. It OUTLIVES the WebView deliberately:
   * a terminal recreated from a ring that no longer holds the TUI's startup
   * DECSETs cannot rediscover them, and this is the only surviving record.
   * Cleared with the rest of the session's render state on unmount.
   */
  stickyModesBySessionId: Record<string, TerminalStickyModes>;
  /**
   * A one-shot request to flip the session's lens, raised by deep chat
   * content (the prompt cards' "Answer in terminal" escape hatch - the
   * agent-agnostic path for free-text and exotic prompt options).
   * The screen that shows the session consumes and clears it.
   */
  requestedModeBySessionId: Record<string, 'terminal' | 'chat'>;
  /**
   * A one-shot request to raise the OS keyboard once the terminal lens is
   * visible and ready, raised alongside a `requestSessionMode('terminal')`
   * from the escape hatch only - never set on a manual lens toggle, so
   * switching to Terminal by hand never pops the keyboard. TerminalPane
   * consumes and clears it once it can actually focus (pane active and the
   * WebView ready).
   */
  focusKeyboardRequestBySessionId: Record<string, boolean>;
  /**
   * Sessions whose terminal pane has reported a NON-BLANK first paint since
   * its init (the WebView's 'painted' report, see terminalBridge.ts). The
   * session screen releases its swap veil on the successor's entry here: the
   * bind alone says the board knows the new session, this says its frame is
   * on screen. Cleared with the rest of the session's render state.
   */
  paintedSessionIds: Record<string, true>;
  /**
   * The quick keys' Shift per session; a session with no entry is `off`. In
   * memory only and never persisted, so every launch starts with Shift off.
   */
  shiftBySessionId: Record<string, Exclude<ShiftState, 'off'>>;
  /**
   * Sessions whose quick keys show the arrows layer (the arrows key swapped
   * the first four keys for the arrows, decision E2). Absent means the default
   * layer, so a fresh launch always shows Esc, the key Maestro's flows find.
   */
  arrowsShownSessionIds: Record<string, true>;
  setApplicationCursorMode: (sessionId: string, enabled: boolean) => void;
  markTerminalPainted: (sessionId: string) => void;
  setStickyModes: (sessionId: string, modes: TerminalStickyModes) => void;
  requestSessionMode: (sessionId: string, mode: 'terminal' | 'chat', options?: { focusKeyboard?: boolean }) => void;
  consumeRequestedMode: (sessionId: string) => void;
  consumeFocusKeyboardRequest: (sessionId: string) => void;
  /** One tap on Shift; `doubleTap` when it follows the previous tap inside the double-tap window. */
  pressShift: (sessionId: string, options: { doubleTap: boolean }) => void;
  /**
   * For a key Shift changes (Tab, an arrow): whether Shift applies to it, read
   * from the store's CURRENT state, and a one-shot Shift spent. A locked Shift
   * stays locked.
   */
  takeShift: (sessionId: string) => boolean;
  /** For a key Shift does not change (Esc, Enter, Ctrl+C): a one-shot Shift is released unused. */
  releaseShiftOnce: (sessionId: string) => void;
  toggleArrows: (sessionId: string) => void;
  clearSession: (sessionId: string) => void;
}

function withoutSession<Value>(record: Record<string, Value>, sessionId: string): Record<string, Value> {
  const next = { ...record };
  delete next[sessionId];
  return next;
}

/**
 * Terminal render-layer state shared across the task screen's separate
 * component trees (the xterm pane owns the WebView that knows the VT modes;
 * the footer's quick keys need them, and keep their own Shift and arrows
 * layer here so both outlive a lens switch). Ephemeral, never persisted, and
 * cleared per session when the xterm pane unmounts.
 */
export const useTerminalUiStore = create<TerminalUiStoreState>((set, get) => ({
  applicationCursorModeBySessionId: {},
  stickyModesBySessionId: {},
  requestedModeBySessionId: {},
  focusKeyboardRequestBySessionId: {},
  paintedSessionIds: {},
  shiftBySessionId: {},
  arrowsShownSessionIds: {},

  pressShift: (sessionId, { doubleTap }) =>
    set((state) => {
      const next = nextShiftState(state.shiftBySessionId[sessionId] ?? 'off', doubleTap);
      if (next === 'off') return { shiftBySessionId: withoutSession(state.shiftBySessionId, sessionId) };
      return { shiftBySessionId: { ...state.shiftBySessionId, [sessionId]: next } };
    }),

  takeShift: (sessionId) => {
    const shift = get().shiftBySessionId[sessionId];
    if (shift === 'once') get().releaseShiftOnce(sessionId);
    return shift !== undefined;
  },

  releaseShiftOnce: (sessionId) =>
    set((state) => {
      if (state.shiftBySessionId[sessionId] !== 'once') return state;
      return { shiftBySessionId: withoutSession(state.shiftBySessionId, sessionId) };
    }),

  toggleArrows: (sessionId) =>
    set((state) =>
      state.arrowsShownSessionIds[sessionId] === true
        ? { arrowsShownSessionIds: withoutSession(state.arrowsShownSessionIds, sessionId) }
        : { arrowsShownSessionIds: { ...state.arrowsShownSessionIds, [sessionId]: true } },
    ),

  markTerminalPainted: (sessionId) =>
    set((state) => {
      if (state.paintedSessionIds[sessionId] === true) return state;
      return { paintedSessionIds: { ...state.paintedSessionIds, [sessionId]: true } };
    }),

  setApplicationCursorMode: (sessionId, enabled) =>
    set((state) => {
      if ((state.applicationCursorModeBySessionId[sessionId] ?? false) === enabled) return state;
      return {
        applicationCursorModeBySessionId: { ...state.applicationCursorModeBySessionId, [sessionId]: enabled },
      };
    }),

  setStickyModes: (sessionId, modes) =>
    set((state) => {
      const current = state.stickyModesBySessionId[sessionId];
      if (
        current !== undefined &&
        current.applicationCursorKeys === modes.applicationCursorKeys &&
        current.mouseTrackingMode === modes.mouseTrackingMode &&
        current.mouseEncoding === modes.mouseEncoding &&
        current.alternateBuffer === modes.alternateBuffer
      ) {
        return state;
      }
      return { stickyModesBySessionId: { ...state.stickyModesBySessionId, [sessionId]: modes } };
    }),

  requestSessionMode: (sessionId, mode, options) =>
    set((state) => ({
      requestedModeBySessionId: { ...state.requestedModeBySessionId, [sessionId]: mode },
      focusKeyboardRequestBySessionId: options?.focusKeyboard
        ? { ...state.focusKeyboardRequestBySessionId, [sessionId]: true }
        : state.focusKeyboardRequestBySessionId,
    })),

  consumeRequestedMode: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.requestedModeBySessionId)) return state;
      const next = { ...state.requestedModeBySessionId };
      delete next[sessionId];
      return { requestedModeBySessionId: next };
    }),

  consumeFocusKeyboardRequest: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.focusKeyboardRequestBySessionId)) return state;
      const next = { ...state.focusKeyboardRequestBySessionId };
      delete next[sessionId];
      return { focusKeyboardRequestBySessionId: next };
    }),

  clearSession: (sessionId) =>
    set((state) => {
      const hasCursorMode = sessionId in state.applicationCursorModeBySessionId;
      const hasStickyModes = sessionId in state.stickyModesBySessionId;
      const hasRequestedMode = sessionId in state.requestedModeBySessionId;
      const hasFocusRequest = sessionId in state.focusKeyboardRequestBySessionId;
      const hasPainted = sessionId in state.paintedSessionIds;
      const hasShift = sessionId in state.shiftBySessionId;
      const hasArrowsShown = sessionId in state.arrowsShownSessionIds;
      if (!hasCursorMode && !hasStickyModes && !hasRequestedMode && !hasFocusRequest && !hasPainted && !hasShift && !hasArrowsShown) {
        return state;
      }
      return {
        applicationCursorModeBySessionId: withoutSession(state.applicationCursorModeBySessionId, sessionId),
        stickyModesBySessionId: withoutSession(state.stickyModesBySessionId, sessionId),
        requestedModeBySessionId: withoutSession(state.requestedModeBySessionId, sessionId),
        focusKeyboardRequestBySessionId: withoutSession(state.focusKeyboardRequestBySessionId, sessionId),
        paintedSessionIds: withoutSession(state.paintedSessionIds, sessionId),
        shiftBySessionId: withoutSession(state.shiftBySessionId, sessionId),
        arrowsShownSessionIds: withoutSession(state.arrowsShownSessionIds, sessionId),
      };
    }),
}));

/** The quick keys' Shift for this session. */
export function selectShiftState(state: Pick<TerminalUiStoreState, 'shiftBySessionId'>, sessionId: string): ShiftState {
  return state.shiftBySessionId[sessionId] ?? 'off';
}

/** Whether this session's quick keys show the arrows layer. */
export function selectArrowsShown(state: Pick<TerminalUiStoreState, 'arrowsShownSessionIds'>, sessionId: string): boolean {
  return state.arrowsShownSessionIds[sessionId] === true;
}

/** Whether the terminal pane has painted a non-blank frame for this session since its last init. */
export function selectTerminalPainted(state: { paintedSessionIds: Record<string, true> }, sessionId: string | null): boolean {
  return sessionId !== null && state.paintedSessionIds[sessionId] === true;
}
