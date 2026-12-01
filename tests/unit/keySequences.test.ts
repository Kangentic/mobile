import { describe, expect, it } from 'vitest';
import {
  arrowKeySequence,
  BACK_TAB,
  CTRL_C,
  ENTER,
  ESCAPE,
  quickKeySequence,
  quickKeyTakesShift,
  shiftedArrowKeySequence,
  SLASH,
  TAB,
  type QuickKeyInput,
} from '@/terminal/keySequences';

describe('key sequence constants', () => {
  it('match the raw PTY bytes Claude Code expects', () => {
    expect(ESCAPE).toBe('\x1b');
    expect(TAB).toBe('\t');
    expect(ENTER).toBe('\r');
    expect(CTRL_C).toBe('\x03');
    expect(SLASH).toBe('/');
  });

  it('back-tab is CSI Z, the bytes xterm sends for Shift+Tab', () => {
    expect(BACK_TAB).toBe('\x1b[Z');
  });
});

describe('arrowKeySequence', () => {
  it('returns CSI variants by default', () => {
    expect(arrowKeySequence('up')).toBe('\x1b[A');
    expect(arrowKeySequence('down')).toBe('\x1b[B');
    expect(arrowKeySequence('right')).toBe('\x1b[C');
    expect(arrowKeySequence('left')).toBe('\x1b[D');
  });

  it('returns CSI variants when applicationCursorMode is explicitly false', () => {
    expect(arrowKeySequence('up', false)).toBe('\x1b[A');
  });

  it('returns SS3 variants when applicationCursorMode is true', () => {
    expect(arrowKeySequence('up', true)).toBe('\x1bOA');
    expect(arrowKeySequence('down', true)).toBe('\x1bOB');
    expect(arrowKeySequence('right', true)).toBe('\x1bOC');
    expect(arrowKeySequence('left', true)).toBe('\x1bOD');
  });
});

describe('shiftedArrowKeySequence', () => {
  it("returns xterm's modifier form, CSI 1;2 plus the arrow's final byte", () => {
    expect(shiftedArrowKeySequence('up')).toBe('\x1b[1;2A');
    expect(shiftedArrowKeySequence('down')).toBe('\x1b[1;2B');
    expect(shiftedArrowKeySequence('right')).toBe('\x1b[1;2C');
    expect(shiftedArrowKeySequence('left')).toBe('\x1b[1;2D');
  });
});

/**
 * Every quick key, with and without Shift, in both cursor modes. Shift
 * changes Tab and the four arrows only, and a shifted arrow ignores DECCKM:
 * xterm's key evaluator tests the modifier before the cursor mode.
 */
const QUICK_KEY_TABLE: readonly {
  key: QuickKeyInput;
  plainNormal: string;
  plainApplication: string;
  shifted: string;
}[] = [
  { key: 'escape', plainNormal: '\x1b', plainApplication: '\x1b', shifted: '\x1b' },
  { key: 'tab', plainNormal: '\t', plainApplication: '\t', shifted: '\x1b[Z' },
  { key: 'enter', plainNormal: '\r', plainApplication: '\r', shifted: '\r' },
  { key: 'ctrl-c', plainNormal: '\x03', plainApplication: '\x03', shifted: '\x03' },
  { key: 'up', plainNormal: '\x1b[A', plainApplication: '\x1bOA', shifted: '\x1b[1;2A' },
  { key: 'down', plainNormal: '\x1b[B', plainApplication: '\x1bOB', shifted: '\x1b[1;2B' },
  { key: 'right', plainNormal: '\x1b[C', plainApplication: '\x1bOC', shifted: '\x1b[1;2C' },
  { key: 'left', plainNormal: '\x1b[D', plainApplication: '\x1bOD', shifted: '\x1b[1;2D' },
];

describe('quickKeySequence', () => {
  it.each(QUICK_KEY_TABLE)('$key without Shift follows the cursor mode', ({ key, plainNormal, plainApplication }) => {
    expect(quickKeySequence(key, false, false)).toBe(plainNormal);
    expect(quickKeySequence(key, false, true)).toBe(plainApplication);
  });

  it.each(QUICK_KEY_TABLE)('$key with Shift sends the same bytes in either cursor mode', ({ key, shifted }) => {
    expect(quickKeySequence(key, true, false)).toBe(shifted);
    expect(quickKeySequence(key, true, true)).toBe(shifted);
  });
});

describe('quickKeyTakesShift', () => {
  it('is true for exactly the keys Shift changes: Tab and the four arrows', () => {
    const takesShift = QUICK_KEY_TABLE.filter(({ key }) => quickKeyTakesShift(key)).map(({ key }) => key);
    expect(takesShift).toEqual(['tab', 'up', 'down', 'right', 'left']);
  });

  it('agrees with quickKeySequence: a key takes Shift exactly when Shift changes its bytes', () => {
    for (const { key } of QUICK_KEY_TABLE) {
      expect(quickKeyTakesShift(key)).toBe(quickKeySequence(key, true, false) !== quickKeySequence(key, false, false));
    }
  });
});
