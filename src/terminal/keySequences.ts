/**
 * Byte-sequence constants and helpers for PTY input the phone sends to the
 * desktop's interactive terminal.
 *
 * DECCKM (application cursor mode) is tracked automatically: the WebView's
 * VT parser reports mode flips over the terminal bridge, TerminalPane writes
 * them into terminalUiStore, and QuickKeyBar passes the flag to
 * quickKeySequence per press, which picks the CSI (`ESC [ A`) or SS3
 * (`ESC O A`) arrow variant via arrowKeySequence.
 *
 * The quick keys' Shift (task #169, decision F2) changes only Tab and the
 * arrows, with the bytes xterm.js's own key evaluator sends (read in the copy
 * vendored into xterm.html): Shift+Tab is back-tab, `ESC [ Z`, and a modified
 * arrow is `ESC [ 1 ; 2 A`. The evaluator tests the modifier BEFORE DECCKM, so
 * a shifted arrow takes the same form in either cursor mode. It sends Esc and
 * Enter unchanged under Shift, and Ctrl+C is a fixed control byte.
 */

export const ESCAPE = '\x1b';
export const TAB = '\t';
export const BACK_TAB = '\x1b[Z';
export const ENTER = '\r';
export const CTRL_C = '\x03';
export const SLASH = '/';

export type ArrowKeyDirection = 'up' | 'down' | 'left' | 'right';

/** The keys the quick-key bar sends: everything but its Shift, arrows and attach controls. */
export type QuickKeyInput = 'escape' | 'tab' | 'enter' | 'ctrl-c' | ArrowKeyDirection;

const ARROW_FINAL_BYTES: Record<ArrowKeyDirection, string> = {
  up: 'A',
  down: 'B',
  right: 'C',
  left: 'D',
};

/**
 * The escape sequence for an arrow key press. CSI (`ESC [ A`) by default;
 * SS3 (`ESC O A`) when the terminal is in application cursor mode (DECCKM).
 */
export function arrowKeySequence(
  direction: ArrowKeyDirection,
  applicationCursorMode = false,
): string {
  const finalByte = ARROW_FINAL_BYTES[direction];
  return applicationCursorMode ? `\x1bO${finalByte}` : `\x1b[${finalByte}`;
}

/**
 * Shift plus an arrow: xterm's modifier form, `ESC [ 1 ; 2 <final>` (2 is
 * one plus Shift's modifier bit). DECCKM does not change it.
 */
export function shiftedArrowKeySequence(direction: ArrowKeyDirection): string {
  return `\x1b[1;2${ARROW_FINAL_BYTES[direction]}`;
}

/** Whether Shift changes this key's bytes, and so whether a press of it spends a one-shot Shift. */
export function quickKeyTakesShift(key: QuickKeyInput): boolean {
  return key !== 'escape' && key !== 'enter' && key !== 'ctrl-c';
}

/**
 * The bytes one quick key sends. Shift changes Tab and the four arrows only;
 * Esc, Enter and Ctrl+C send their plain bytes whatever Shift holds.
 */
export function quickKeySequence(key: QuickKeyInput, shift: boolean, applicationCursorMode: boolean): string {
  switch (key) {
    case 'escape':
      return ESCAPE;
    case 'enter':
      return ENTER;
    case 'ctrl-c':
      return CTRL_C;
    case 'tab':
      return shift ? BACK_TAB : TAB;
    default:
      return shift ? shiftedArrowKeySequence(key) : arrowKeySequence(key, applicationCursorMode);
  }
}
