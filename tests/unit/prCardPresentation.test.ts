/**
 * A card's PR pill, copied value for value from the desktop's
 * `prCardPresentation` (`renderer/lib/pr-state.ts`): its lead glyph, its tint,
 * the icon after the number, and the one word.
 */
import { describe, expect, it } from 'vitest';
import { PR_READINESS_FRESHNESS_CAVEAT, PR_READINESS_VERDICTS } from '@/components/board/prChipPresentation';
import { prCardAccessibilityLabel, prCardPresentation } from '@/components/board/prCardPresentation';

const PLAIN_OPEN = { glyph: 'pull-request', tone: 'success', stateIcon: null, word: 'Open' };

describe('prCardPresentation', () => {
  it.each([
    ['ready', { glyph: 'pull-request', tone: 'success', stateIcon: 'check', word: 'Ready' }],
    ['failing', { glyph: 'pull-request', tone: 'danger', stateIcon: 'cross', word: 'Checks' }],
    ['conflicting', { glyph: 'pull-request', tone: 'danger', stateIcon: 'cross', word: 'Conflicts' }],
    ['blocked', { glyph: 'pull-request', tone: 'warning', stateIcon: 'ban', word: 'Blocked' }],
    ['queued', { glyph: 'pull-request', tone: 'info', stateIcon: 'clock', word: 'Queued' }],
    ['running', { glyph: 'pull-request', tone: 'info', stateIcon: 'clock', word: 'Running' }],
  ])('an open pull request that is %s', (readiness, expected) => {
    expect(prCardPresentation('open', readiness)).toEqual(expected);
  });

  it('knows every verdict the rest of the app knows, so the pill and the menu never disagree', () => {
    for (const verdict of PR_READINESS_VERDICTS) {
      expect(prCardPresentation('open', verdict), verdict).not.toEqual(PLAIN_OPEN);
    }
  });

  it.each([[null], [undefined], ['unknown'], ['constructor'], ['toString'], ['__proto__']])(
    'draws an open pull request with the verdict %s as plain open',
    (readiness) => {
      expect(prCardPresentation('open', readiness)).toEqual(PLAIN_OPEN);
    },
  );

  it.each([
    ['draft', { glyph: 'draft', tone: 'neutral', stateIcon: null, word: 'Draft' }],
    ['merged', { glyph: 'merge', tone: 'merged', stateIcon: null, word: 'Merged' }],
    ['closed', { glyph: 'closed', tone: 'neutral', stateIcon: null, word: 'Closed' }],
  ])('never shows a stale verdict on a %s one', (prState, expected) => {
    expect(prCardPresentation(prState, 'ready')).toEqual(expected);
  });

  it.each([[null], ['superseded']])('draws a state it does not know (%s) as the number alone', (prState) => {
    expect(prCardPresentation(prState, 'ready')).toEqual({ glyph: 'pull-request', tone: 'neutral', stateIcon: null, word: '' });
  });
});

describe('prCardAccessibilityLabel', () => {
  it('says the number, the state and how fresh the verdict is', () => {
    expect(prCardAccessibilityLabel(42, 'open', 'blocked')).toBe(
      `Pull request #42 merge blocked by reviews or branch rules, ${PR_READINESS_FRESHNESS_CAVEAT}`,
    );
    expect(prCardAccessibilityLabel(42, 'merged', 'ready')).toBe('Pull request #42 merged');
  });

  it('says no state for one that was never tracked, and no number for one with none', () => {
    expect(prCardAccessibilityLabel(42, null, null)).toBe('Pull request #42');
    expect(prCardAccessibilityLabel(null, 'closed', null)).toBe('Pull request closed');
  });
});
