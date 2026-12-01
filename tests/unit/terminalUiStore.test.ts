import { beforeEach, describe, expect, it } from 'vitest';
import {
  nextShiftState,
  selectArrowsShown,
  selectShiftState,
  selectTerminalPainted,
  useTerminalUiStore,
  type ShiftState,
} from '@/state/terminalUiStore';
import type { TerminalStickyModes } from '@/terminal/modeRestore';

const SESSION_ID = 'sess-sticky-modes';

const BASELINE_MODES: TerminalStickyModes = {
  applicationCursorKeys: true,
  mouseTrackingMode: 'vt200',
  mouseEncoding: 'SGR',
  alternateBuffer: true,
};

function resetStore(): void {
  useTerminalUiStore.setState({
    applicationCursorModeBySessionId: {},
    stickyModesBySessionId: {},
    requestedModeBySessionId: {},
    focusKeyboardRequestBySessionId: {},
    paintedSessionIds: {},
    shiftBySessionId: {},
    arrowsShownSessionIds: {},
  });
}

describe('terminalUiStore setStickyModes', () => {
  beforeEach(resetStore);

  it('returns the same state object (no update) when all four fields are unchanged', () => {
    useTerminalUiStore.getState().setStickyModes(SESSION_ID, BASELINE_MODES);
    const stateAfterFirstWrite = useTerminalUiStore.getState();

    let notified = false;
    const unsubscribe = useTerminalUiStore.subscribe(() => {
      notified = true;
    });
    // A fresh object with the identical field values, not the same reference -
    // the equality check must compare fields, not identity.
    useTerminalUiStore.getState().setStickyModes(SESSION_ID, { ...BASELINE_MODES });
    unsubscribe();

    expect(useTerminalUiStore.getState()).toBe(stateAfterFirstWrite);
    expect(notified).toBe(false);
  });

  it('updates when any single field changes', () => {
    useTerminalUiStore.getState().setStickyModes(SESSION_ID, BASELINE_MODES);
    const stateAfterFirstWrite = useTerminalUiStore.getState();

    let notified = false;
    const unsubscribe = useTerminalUiStore.subscribe(() => {
      notified = true;
    });
    useTerminalUiStore.getState().setStickyModes(SESSION_ID, { ...BASELINE_MODES, mouseTrackingMode: 'any' });
    unsubscribe();

    expect(useTerminalUiStore.getState()).not.toBe(stateAfterFirstWrite);
    expect(notified).toBe(true);
    expect(useTerminalUiStore.getState().stickyModesBySessionId[SESSION_ID]).toEqual({
      ...BASELINE_MODES,
      mouseTrackingMode: 'any',
    });
  });

  it('clearSession removes the session entry from stickyModesBySessionId and the other six maps', () => {
    const otherSessionId = 'sess-other';
    useTerminalUiStore.getState().setStickyModes(SESSION_ID, BASELINE_MODES);
    useTerminalUiStore.getState().setStickyModes(otherSessionId, BASELINE_MODES);
    useTerminalUiStore.getState().setApplicationCursorMode(SESSION_ID, true);
    useTerminalUiStore.getState().requestSessionMode(SESSION_ID, 'terminal', { focusKeyboard: true });
    useTerminalUiStore.getState().markTerminalPainted(SESSION_ID);
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);
    useTerminalUiStore.getState().pressShift(otherSessionId, { doubleTap: false });
    useTerminalUiStore.getState().toggleArrows(otherSessionId);

    useTerminalUiStore.getState().clearSession(SESSION_ID);

    const stateAfterClear = useTerminalUiStore.getState();
    expect(stateAfterClear.stickyModesBySessionId[SESSION_ID]).toBeUndefined();
    expect(stateAfterClear.applicationCursorModeBySessionId[SESSION_ID]).toBeUndefined();
    expect(stateAfterClear.requestedModeBySessionId[SESSION_ID]).toBeUndefined();
    expect(stateAfterClear.focusKeyboardRequestBySessionId[SESSION_ID]).toBeUndefined();
    expect(selectTerminalPainted(stateAfterClear, SESSION_ID)).toBe(false);
    expect(selectShiftState(stateAfterClear, SESSION_ID)).toBe('off');
    expect(selectArrowsShown(stateAfterClear, SESSION_ID)).toBe(false);
    // The other session's entries survive - clearSession is scoped, not a wipe.
    expect(stateAfterClear.stickyModesBySessionId[otherSessionId]).toEqual(BASELINE_MODES);
    expect(selectShiftState(stateAfterClear, otherSessionId)).toBe('once');
    expect(selectArrowsShown(stateAfterClear, otherSessionId)).toBe(true);
  });

  it('clearSession on a session holding only quick-key state still clears it', () => {
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });

    useTerminalUiStore.getState().clearSession(SESSION_ID);

    expect(selectShiftState(useTerminalUiStore.getState(), SESSION_ID)).toBe('off');
  });
});

describe('terminalUiStore markTerminalPainted', () => {
  beforeEach(resetStore);

  it('records the session as painted, and a null session id never reads as painted', () => {
    expect(selectTerminalPainted(useTerminalUiStore.getState(), SESSION_ID)).toBe(false);
    useTerminalUiStore.getState().markTerminalPainted(SESSION_ID);
    expect(selectTerminalPainted(useTerminalUiStore.getState(), SESSION_ID)).toBe(true);
    expect(selectTerminalPainted(useTerminalUiStore.getState(), null)).toBe(false);
  });

  it('returns the same state object when the session is already painted', () => {
    useTerminalUiStore.getState().markTerminalPainted(SESSION_ID);
    const stateAfterFirstMark = useTerminalUiStore.getState();

    useTerminalUiStore.getState().markTerminalPainted(SESSION_ID);

    expect(useTerminalUiStore.getState()).toBe(stateAfterFirstMark);
  });
});

/**
 * The quick keys' Shift: a phone keyboard's Shift key. A tap lights it for
 * the next key, a double tap locks it, a slow second tap or a tap on a locked
 * Shift turns it off.
 */
describe('nextShiftState', () => {
  it.each([
    ['off', false, 'once'],
    ['off', true, 'once'],
    ['once', true, 'locked'],
    ['once', false, 'off'],
    ['locked', false, 'off'],
    ['locked', true, 'off'],
  ] as const satisfies readonly (readonly [ShiftState, boolean, ShiftState])[])('%s, double tap %s -> %s', (current, doubleTap, expected) => {
    expect(nextShiftState(current, doubleTap)).toBe(expected);
  });
});

describe('terminalUiStore quick-key Shift', () => {
  beforeEach(resetStore);

  const shiftOf = (sessionId = SESSION_ID): ShiftState => selectShiftState(useTerminalUiStore.getState(), sessionId);

  it('starts off, with no entry for the session', () => {
    expect(shiftOf()).toBe('off');
    expect(useTerminalUiStore.getState().shiftBySessionId).toEqual({});
  });

  it('a tap gives once, a double tap after it gives locked, a tap on locked gives off', () => {
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    expect(shiftOf()).toBe('once');
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: true });
    expect(shiftOf()).toBe('locked');
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    expect(shiftOf()).toBe('off');
    // Off leaves no entry behind, so a cleared map and an untouched one read alike.
    expect(SESSION_ID in useTerminalUiStore.getState().shiftBySessionId).toBe(false);
  });

  it('a slow second tap turns a one-shot Shift off', () => {
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    expect(shiftOf()).toBe('off');
  });

  it('takeShift spends a one-shot Shift: it applies to one key, then is off', () => {
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });

    expect(useTerminalUiStore.getState().takeShift(SESSION_ID)).toBe(true);
    expect(shiftOf()).toBe('off');
    expect(useTerminalUiStore.getState().takeShift(SESSION_ID)).toBe(false);
  });

  it('takeShift leaves a locked Shift locked, applying to every key', () => {
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: true });

    expect(useTerminalUiStore.getState().takeShift(SESSION_ID)).toBe(true);
    expect(useTerminalUiStore.getState().takeShift(SESSION_ID)).toBe(true);
    expect(shiftOf()).toBe('locked');
  });

  it('releaseShiftOnce drops a one-shot Shift unused and leaves a locked one', () => {
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    useTerminalUiStore.getState().releaseShiftOnce(SESSION_ID);
    expect(shiftOf()).toBe('off');

    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: true });
    useTerminalUiStore.getState().releaseShiftOnce(SESSION_ID);
    expect(shiftOf()).toBe('locked');
  });

  it('takeShift and releaseShiftOnce with Shift off change nothing and notify no one', () => {
    const stateBefore = useTerminalUiStore.getState();
    let notified = false;
    const unsubscribe = useTerminalUiStore.subscribe(() => {
      notified = true;
    });

    expect(useTerminalUiStore.getState().takeShift(SESSION_ID)).toBe(false);
    useTerminalUiStore.getState().releaseShiftOnce(SESSION_ID);
    unsubscribe();

    expect(useTerminalUiStore.getState()).toBe(stateBefore);
    expect(notified).toBe(false);
  });

  it('is kept per session', () => {
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    expect(shiftOf('sess-other')).toBe('off');
    expect(useTerminalUiStore.getState().takeShift('sess-other')).toBe(false);
    expect(shiftOf()).toBe('once');
  });
});

describe('terminalUiStore quick-key arrows layer', () => {
  beforeEach(resetStore);

  it('starts on the default layer, toggles on, and toggles back off', () => {
    expect(selectArrowsShown(useTerminalUiStore.getState(), SESSION_ID)).toBe(false);
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);
    expect(selectArrowsShown(useTerminalUiStore.getState(), SESSION_ID)).toBe(true);
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);
    expect(selectArrowsShown(useTerminalUiStore.getState(), SESSION_ID)).toBe(false);
    expect(useTerminalUiStore.getState().arrowsShownSessionIds).toEqual({});
  });

  it('is kept per session, and does not touch Shift', () => {
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);

    expect(selectArrowsShown(useTerminalUiStore.getState(), 'sess-other')).toBe(false);
    expect(selectShiftState(useTerminalUiStore.getState(), SESSION_ID)).toBe('once');
  });
});
