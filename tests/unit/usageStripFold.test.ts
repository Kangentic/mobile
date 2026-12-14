import { describe, expect, it } from 'vitest';
import { METER_COMFORT_TRACK_PX, TRACK_MIN_WIDTH, resolveUsageStripFold } from '@/lib/usageStripFold';

/**
 * The session usage strip's fold (task #189), the desktop context bar's rule
 * (`context-bar-fold.ts`) on the strip's two foldable pieces. Widths shaped
 * like the signed-off review page's: a 148 model-and-effort pair, a 96 context
 * pill at the bar's floor, a 72 token fraction.
 */
const FIXED = 148;
const CONTEXT = 96;
const FRACTION = 72;
const COMFORT = METER_COMFORT_TRACK_PX - TRACK_MIN_WIDTH;
const EVERYTHING = FIXED + CONTEXT + FRACTION + COMFORT;

function foldAt(available: number, overrides: Partial<Parameters<typeof resolveUsageStripFold>[0]> = {}): string[] {
  return [...resolveUsageStripFold({ available, fixedWidth: FIXED, contextWidth: CONTEXT, fractionWidth: FRACTION, ...overrides })].sort();
}

describe('resolveUsageStripFold', () => {
  it('keeps the desktop\'s comfort width and floor', () => {
    expect(METER_COMFORT_TRACK_PX).toBe(80);
    expect(TRACK_MIN_WIDTH).toBe(40);
  });

  it('folds nothing while the bar keeps its comfort width with the fraction shown', () => {
    expect(foldAt(EVERYTHING + 50)).toEqual([]);
    expect(foldAt(EVERYTHING)).toEqual([]);
  });

  it('folds the token fraction first, as soon as it would squeeze the bar under 80', () => {
    // One short of the comfort width: the bar would be 79 with the fraction in.
    expect(foldAt(EVERYTHING - 1)).toEqual(['context-fraction']);
  });

  it('keeps the bar and percent, narrowing the bar to its floor, once the fraction is gone', () => {
    expect(foldAt(FIXED + CONTEXT)).toEqual(['context-fraction']);
  });

  it('folds the whole context pill, bar and percent together, below the bar\'s floor', () => {
    expect(foldAt(FIXED + CONTEXT - 1)).toEqual(['context', 'context-fraction']);
  });

  it('never folds the model and effort, however narrow the strip', () => {
    // The set names only the two foldable pieces: there is no id for the model or effort to land in.
    expect(foldAt(1)).toEqual(['context', 'context-fraction']);
  });

  it('folds nothing before the strip is measured', () => {
    expect(foldAt(0)).toEqual([]);
    expect(foldAt(-16)).toEqual([]);
  });

  it('folds nothing with no context pill to fold', () => {
    expect(foldAt(FIXED - 20, { contextWidth: 0, fractionWidth: 0 })).toEqual([]);
  });

  it('counts no comfort width when there is no fraction to give it up', () => {
    // Without a fraction the bar narrows straight to its floor.
    expect(foldAt(FIXED + CONTEXT, { fractionWidth: 0 })).toEqual([]);
  });
});
