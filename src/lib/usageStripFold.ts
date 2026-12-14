/**
 * Which of the session usage strip's pieces fold away (task #189). Ported from
 * the desktop context bar's fold rule (kangentic
 * `src/renderer/components/terminal/context-bar-fold.ts`), reduced to the two
 * pieces the strip can fold and kept in the desktop's order and names:
 *
 * - The model and effort pills never fold, as the desktop's pickers never do.
 * - The token fraction (`context-fraction`) folds first, as soon as it would
 *   squeeze the bar under `METER_COMFORT_TRACK_PX`. The bar then narrows toward
 *   its own minimum, `TRACK_MIN_WIDTH`.
 * - Below that floor the whole context pill (`context`, the bar and the percent
 *   together) folds. Inferred from the review page's widths, not measured on a
 *   device: with Claude's model names this does not happen at 320 dp or wider,
 *   even at the 1.3 text cap.
 *
 * Only whole pieces fold, so no figure is ever cut mid-number. The phone has no
 * +N list: a folded piece is simply not drawn.
 *
 * Every width here is one the fold cannot change: a pill's own width and the
 * context pill's with its track at its minimum. Deciding from the row's live
 * overflow would flip a piece in and out at the edge.
 */

/** The two foldable pieces, in the desktop's fold order: the sets below follow it. */
export type UsageStripFoldId = 'context-fraction' | 'context';

/** The width the bar keeps before the token fraction gives up its room to it (the desktop's). */
export const METER_COMFORT_TRACK_PX = 80;

/** The least bar that still reads as one (the desktop's `min-w-[40px]`). */
export const TRACK_MIN_WIDTH = 40;

export interface UsageStripFoldInput {
  /** The strip's width, less its padding. Zero or less before the first layout. */
  available: number;
  /** The model and effort pills and the gap between them: never folds. */
  fixedWidth: number;
  /**
   * The context pill with its track at `TRACK_MIN_WIDTH` and without the token
   * fraction, the gap before it included. Zero when there is no context pill.
   */
  contextWidth: number;
  /** The token fraction and the gap after it inside the pill. Zero when there is none. */
  fractionWidth: number;
}

const NOTHING_FOLDED: ReadonlySet<UsageStripFoldId> = new Set();
const FRACTION_FOLDED: ReadonlySet<UsageStripFoldId> = new Set(['context-fraction']);
const CONTEXT_FOLDED: ReadonlySet<UsageStripFoldId> = new Set(['context-fraction', 'context']);

export function resolveUsageStripFold({ available, fixedWidth, contextWidth, fractionWidth }: UsageStripFoldInput): ReadonlySet<UsageStripFoldId> {
  // Nothing measured yet: show everything, as the desktop starts with nothing folded.
  if (available <= 0 || contextWidth <= 0) return NOTHING_FOLDED;
  // The comfort width counts only while the fraction, the one optional piece, still shows.
  const comfort = fractionWidth > 0 ? METER_COMFORT_TRACK_PX - TRACK_MIN_WIDTH : 0;
  if (fixedWidth + contextWidth + fractionWidth + comfort <= available) return NOTHING_FOLDED;
  if (fixedWidth + contextWidth <= available) return FRACTION_FOLDED;
  return CONTEXT_FOLDED;
}
