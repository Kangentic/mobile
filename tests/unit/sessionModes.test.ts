import { describe, expect, it, vi } from 'vitest';

import {
  SESSION_MODE_OPTIONS,
  grantedSessionMode,
  sessionModeGranted,
  sessionModeOptions,
  type SessionMode,
  type SessionSurfaceGrant,
} from '@/screens/task/sessionModes';

// The module only needs the icons as opaque values; the real package pulls in react-native-svg.
vi.mock('lucide-react-native', () => ({
  GitCompareArrows: 'GitCompareArrows',
  MessagesSquare: 'MessagesSquare',
  SquareTerminal: 'SquareTerminal',
}));

const ALL_MODES: SessionMode[] = ['terminal', 'chat', 'changes'];

function grantOf(stream: boolean, diff: boolean): SessionSurfaceGrant {
  return { stream, diff };
}

describe('sessionModeGranted', () => {
  it('reads Terminal and Chat from the stream verb and Changes from the diff verb', () => {
    expect(sessionModeGranted('terminal', grantOf(true, false))).toBe(true);
    expect(sessionModeGranted('chat', grantOf(true, false))).toBe(true);
    expect(sessionModeGranted('changes', grantOf(true, false))).toBe(false);

    expect(sessionModeGranted('terminal', grantOf(false, true))).toBe(false);
    expect(sessionModeGranted('chat', grantOf(false, true))).toBe(false);
    expect(sessionModeGranted('changes', grantOf(false, true))).toBe(true);
  });
});

describe('grantedSessionMode truth table', () => {
  // [chosen mode, stream, diff, expected shown mode]
  const cases: [SessionMode, boolean, boolean, SessionMode][] = [
    // Everything granted: the person's choice stands.
    ['terminal', true, true, 'terminal'],
    ['chat', true, true, 'chat'],
    ['changes', true, true, 'changes'],
    // Stream only: Changes falls back to Terminal.
    ['terminal', true, false, 'terminal'],
    ['chat', true, false, 'chat'],
    ['changes', true, false, 'terminal'],
    // Diff only: Terminal and Chat fall to Changes.
    ['terminal', false, true, 'changes'],
    ['chat', false, true, 'changes'],
    ['changes', false, true, 'changes'],
    // Neither: it stays where it is.
    ['terminal', false, false, 'terminal'],
    ['chat', false, false, 'chat'],
    ['changes', false, false, 'changes'],
  ];

  it.each(cases)('chosen %s, stream %s, diff %s shows %s', (mode, stream, diff, expected) => {
    expect(grantedSessionMode(mode, grantOf(stream, diff))).toBe(expected);
  });
});

describe('sessionModeOptions', () => {
  it('returns the shared array when every surface is granted', () => {
    expect(sessionModeOptions(grantOf(true, true))).toBe(SESSION_MODE_OPTIONS);
  });

  it.each([
    [true, false, ['changes']],
    [false, true, ['terminal', 'chat']],
    [false, false, ['terminal', 'chat', 'changes']],
  ] as [boolean, boolean, SessionMode[]][])(
    'with stream %s and diff %s disables exactly %j',
    (stream, diff, expectedDisabled) => {
      const options = sessionModeOptions(grantOf(stream, diff));
      expect(options.map((option) => option.mode)).toEqual(ALL_MODES);
      const disabledModes = options.filter((option) => option.disabled === true).map((option) => option.mode);
      expect(disabledModes).toEqual(expectedDisabled);
      // Every other option is explicitly not disabled.
      for (const option of options) {
        expect(option.disabled).toBe(expectedDisabled.includes(option.mode));
      }
    },
  );

  it('does not mutate the shared options', () => {
    sessionModeOptions(grantOf(false, false));
    for (const option of SESSION_MODE_OPTIONS) {
      expect(option.disabled).toBeUndefined();
    }
  });
});
