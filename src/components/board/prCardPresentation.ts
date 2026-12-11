import { prChipAccessibilityLabel, type PrChipGlyph } from './prChipPresentation';

/** The tint a card's PR pill wears, as a name the pill maps to a theme color. `neutral` is the untinted link pill. */
export type PrCardTone = 'success' | 'warning' | 'danger' | 'info' | 'merged' | 'neutral';

/** The icon after the PR's number, which says whether it can merge. */
export type PrCardStateIcon = 'check' | 'cross' | 'ban' | 'clock';

/**
 * How a task's PR reads on its card's link row: the desktop's own
 * `prCardPresentation` (`renderer/lib/pr-state.ts`, kangentic #1330), copied
 * value for value. The lead glyph says what the PR is, the icon after its number
 * whether it can merge, and the word tells apart the states that share an icon.
 *
 * It is not `prChipPresentation`, which the completed task's strip still reads:
 * that one draws a glyph and no word, so it carries the verdict in its shape and
 * color alone, and colors a conflict rust where the desktop's card pill is red.
 */
export interface PrCardPresentation {
  glyph: PrChipGlyph;
  tone: PrCardTone;
  /** Null where the lead glyph already says it (draft, merged, closed), and for an open PR with no verdict. */
  stateIcon: PrCardStateIcon | null;
  /** Empty for a PR whose state was never tracked, which draws the number alone. */
  word: string;
}

/** An open PR with no verdict, or with one this client does not know (the protocol's own instruction). */
const PLAIN_OPEN: PrCardPresentation = { glyph: 'pull-request', tone: 'success', stateIcon: null, word: 'Open' };

/**
 * A `Map` and not an object literal for the reason `prChipPresentation` gives:
 * a wire value naming a member of `Object.prototype` must miss.
 */
const OPEN_BY_READINESS: ReadonlyMap<string, PrCardPresentation> = new Map<string, PrCardPresentation>([
  ['ready', { glyph: 'pull-request', tone: 'success', stateIcon: 'check', word: 'Ready' }],
  ['failing', { glyph: 'pull-request', tone: 'danger', stateIcon: 'cross', word: 'Checks' }],
  ['conflicting', { glyph: 'pull-request', tone: 'danger', stateIcon: 'cross', word: 'Conflicts' }],
  ['blocked', { glyph: 'pull-request', tone: 'warning', stateIcon: 'ban', word: 'Blocked' }],
  ['queued', { glyph: 'pull-request', tone: 'info', stateIcon: 'clock', word: 'Queued' }],
  ['running', { glyph: 'pull-request', tone: 'info', stateIcon: 'clock', word: 'Running' }],
]);

const DRAFT: PrCardPresentation = { glyph: 'draft', tone: 'neutral', stateIcon: null, word: 'Draft' };
const MERGED: PrCardPresentation = { glyph: 'merge', tone: 'merged', stateIcon: null, word: 'Merged' };
const CLOSED: PrCardPresentation = { glyph: 'closed', tone: 'neutral', stateIcon: null, word: 'Closed' };
const UNTRACKED: PrCardPresentation = { glyph: 'pull-request', tone: 'neutral', stateIcon: null, word: '' };

/** Readiness is read only while the PR is open: a stale verdict on a merged PR must never show. */
export function prCardPresentation(prState: string | null, prMergeReadiness: string | null | undefined): PrCardPresentation {
  switch (prState) {
    case 'open':
      return (prMergeReadiness ? OPEN_BY_READINESS.get(prMergeReadiness) : undefined) ?? PLAIN_OPEN;
    case 'draft':
      return DRAFT;
    case 'merged':
      return MERGED;
    case 'closed':
      return CLOSED;
    default:
      return UNTRACKED;
  }
}

/** What a screen reader says for the pill: the number, then the state with its freshness caveat (`prChipAccessibilityLabel`). */
export function prCardAccessibilityLabel(
  prNumber: number | null,
  prState: string | null,
  prMergeReadiness: string | null | undefined,
): string {
  const subject = prNumber === null ? 'Pull request' : `Pull request #${prNumber}`;
  if (prCardPresentation(prState, prMergeReadiness).word === '') return subject;
  return prChipAccessibilityLabel(prState, prMergeReadiness).replace('Pull request', subject);
}
