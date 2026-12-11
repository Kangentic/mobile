import { describe, expect, it } from 'vitest';
import { PRIORITY_FALLBACK_COLOR, type PriorityLevelWire } from '@kangentic/protocol';
import { priorityChoices, priorityLevelFor } from '../../src/lib/priority';

const SCALE: PriorityLevelWire[] = [
  { label: 'None', color: '#888888' },
  { label: 'Low', color: '#22aa44' },
  { label: 'Urgent', color: '#ff0000' },
];

describe('priorityLevelFor', () => {
  it('is null with no scale', () => {
    expect(priorityLevelFor(2, null)).toBeNull();
  });

  it('draws nothing for the bottom, negatives, fractions and absent values', () => {
    expect(priorityLevelFor(0, SCALE)).toBeNull();
    expect(priorityLevelFor(-1, SCALE)).toBeNull();
    expect(priorityLevelFor(1.5, SCALE)).toBeNull();
    expect(priorityLevelFor(undefined, SCALE)).toBeNull();
    expect(priorityLevelFor(null, SCALE)).toBeNull();
  });

  it('returns the level at the index, with its place on the scale for the meter', () => {
    expect(priorityLevelFor(1, SCALE)).toEqual({ ...SCALE[1], level: 1, levelCount: 3 });
    expect(priorityLevelFor(2, SCALE)).toEqual({ ...SCALE[2], level: 2, levelCount: 3 });
  });

  it('draws P<n> in the fallback gray past the end of the scale, keeping its index so the meter lights every bar', () => {
    expect(priorityLevelFor(7, SCALE)).toEqual({ label: 'P7', color: PRIORITY_FALLBACK_COLOR, level: 7, levelCount: 3 });
  });

  it('keeps the label but swaps a malformed color for the fallback', () => {
    const scale: PriorityLevelWire[] = [SCALE[0], { label: 'Odd', color: 'red' }];
    expect(priorityLevelFor(1, scale)).toEqual({ label: 'Odd', color: PRIORITY_FALLBACK_COLOR, level: 1, levelCount: 2 });
  });
});

describe('priorityChoices', () => {
  it('lists the whole scale in order, the bottom included, with each place on it', () => {
    expect(priorityChoices(SCALE)).toEqual([
      { ...SCALE[0], level: 0, levelCount: 3 },
      { ...SCALE[1], level: 1, levelCount: 3 },
      { ...SCALE[2], level: 2, levelCount: 3 },
    ]);
  });

  it('swaps a malformed color for the fallback', () => {
    expect(priorityChoices([{ label: 'Odd', color: 'red' }])).toEqual([{ label: 'Odd', color: PRIORITY_FALLBACK_COLOR, level: 0, levelCount: 1 }]);
  });
});
