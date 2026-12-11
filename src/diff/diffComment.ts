/**
 * A comment on picked diff lines, as the desktop's Changes panel sends one
 * (its `comment-payload.ts` and `changes-pick-diff.ts`): which lines a tap or
 * an arrow picks, what that pick is called, and the message the agent reads.
 *
 * The phone picks off its own unified diff, so a pick is a range of that
 * list's rows rather than a side and its line numbers.
 */
import type { ReadDiffScope } from '@kangentic/protocol';
import type { DiffLine } from './diffLines';

/** A picked range of rows, inclusive. It never holds a hunk header, so it is always one run of the file. */
export interface DiffPick {
  start: number;
  end: number;
}

function isPickable(lines: readonly DiffLine[], index: number): boolean {
  return index >= 0 && index < lines.length && lines[index].kind !== 'hunk-header';
}

/** Whether every row from one index to the other is a line of the same hunk. */
function inOneHunk(lines: readonly DiffLine[], from: number, to: number): boolean {
  for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) {
    if (!isPickable(lines, index)) return false;
  }
  return true;
}

/**
 * What a tap on a row picks: that line, and then everything up to the next
 * line tapped. A line inside the pick becomes its last, and one in another
 * hunk starts a pick of its own.
 */
export function pickAt(lines: readonly DiffLine[], pick: DiffPick | null, index: number): DiffPick | null {
  if (!isPickable(lines, index)) return pick;
  if (pick === null || !inOneHunk(lines, pick.start, index)) return { start: index, end: index };
  return index < pick.start ? { start: index, end: pick.end } : { start: pick.start, end: index };
}

/** The pick with its last line moved by one, or null when there is no line there to move to. */
export function movePickEnd(lines: readonly DiffLine[], pick: DiffPick, step: 1 | -1): DiffPick | null {
  const end = pick.end + step;
  return end >= pick.start && isPickable(lines, end) ? { start: pick.start, end } : null;
}

interface PickedNumbers {
  first: number;
  last: number;
  /** Only removed lines are picked, so the numbers are the old file's. */
  old: boolean;
}

/** The line numbers a pick goes by: the new file's, or the old one's when every picked line was removed. */
function pickedNumbers(lines: readonly DiffLine[], pick: DiffPick): PickedNumbers {
  const picked = lines.slice(pick.start, pick.end + 1);
  const newNumbers = picked.flatMap((line) => (line.newLineNumber === null ? [] : [line.newLineNumber]));
  const old = newNumbers.length === 0;
  const numbers = old ? picked.flatMap((line) => (line.oldLineNumber === null ? [] : [line.oldLineNumber])) : newNumbers;
  return { first: numbers[0] ?? 0, last: numbers[numbers.length - 1] ?? 0, old };
}

function rangeText({ first, last }: PickedNumbers): string {
  return first === last ? `${first}` : `${first}-${last}`;
}

/** The pick as the comment bar names it: "Line 13", "Lines 13-15", or "Old lines 12-14". */
export function pickTitle(lines: readonly DiffLine[], pick: DiffPick): string {
  const numbers = pickedNumbers(lines, pick);
  const plural = numbers.first === numbers.last ? '' : 's';
  return `${numbers.old ? 'Old line' : 'Line'}${plural} ${rangeText(numbers)}`;
}

/** The pick as the agent reads it, the desktop's `pickLabel`: `12`, `12-14`, or `old 12-14`. */
function pickLabel(lines: readonly DiffLine[], pick: DiffPick): string {
  const numbers = pickedNumbers(lines, pick);
  return numbers.old ? `old ${rangeText(numbers)}` : rangeText(numbers);
}

const LINE_PREFIX: Record<DiffLine['kind'], string> = { add: '+', remove: '-', context: ' ', 'hunk-header': '' };

/** The picked lines as a small diff. One that opens on an added line takes the removed lines it replaced, right above it. */
function pickedDiff(lines: readonly DiffLine[], pick: DiffPick): string {
  let start = pick.start;
  if (lines[start].kind === 'add') {
    while (start > 0 && lines[start - 1].kind === 'remove') start -= 1;
  }
  return lines
    .slice(start, pick.end + 1)
    .map((line) => `${LINE_PREFIX[line.kind]}${line.text.replace(/\r$/, '')}`)
    .join('\n');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const VIEW_LABELS: Record<ReadDiffScope, string> = {
  working: 'unstaged changes',
  staged: 'staged changes',
  branch: 'all changes on the branch',
};

/** The longest message the desktop holds for a paused task's next agent. */
const MESSAGE_MAX_CHARS = 20_000;
/** Kept free under that, as the desktop keeps it. */
const MESSAGE_SLACK_CHARS = 200;
/** What a diff cut to fit ends with. */
const CUT_MARKER = '[... cut to fit]';

/** An escaped diff cut to `budget` characters on a line's end, never inside an entity such as `&quot;`. */
function cutDiff(escapedDiff: string, budget: number): string {
  if (escapedDiff.length <= budget) return escapedDiff;
  if (budget < CUT_MARKER.length) return '';
  const room = budget - CUT_MARKER.length - 1;
  if (room <= 0) return CUT_MARKER;
  let head = escapedDiff.slice(0, room);
  const lastBreak = head.lastIndexOf('\n');
  if (lastBreak > 0) {
    head = head.slice(0, lastBreak);
  } else {
    const lastAmpersand = head.lastIndexOf('&');
    if (lastAmpersand !== -1 && !head.includes(';', lastAmpersand)) head = head.slice(0, lastAmpersand);
  }
  return `${head}\n${CUT_MARKER}`;
}

export interface DiffCommentInput {
  comment: string;
  /** The task's branch, or null when the desktop named none. */
  branch: string | null;
  scope: ReadDiffScope;
  filePath: string;
  lines: readonly DiffLine[];
  pick: DiffPick;
}

/**
 * The comment as the agent reads it. The desktop puts a long diff in a file
 * next to the agent instead; the phone cannot write there, so it cuts one to
 * the length the desktop holds for a paused task.
 */
export function buildDiffCommentMessage({ comment, branch, scope, filePath, lines, pick }: DiffCommentInput): string {
  const message = (diff: string): string =>
    [
      comment.trim(),
      '',
      '<changes_context>',
      ...(branch !== null ? [`  <branch>${escapeXml(branch)}</branch>`] : []),
      `  <view>${VIEW_LABELS[scope]}</view>`,
      `  <picked_lines file="${escapeXml(filePath)}" lines="${pickLabel(lines, pick)}">`,
      diff,
      '  </picked_lines>',
      '</changes_context>',
    ].join('\n');
  const budget = Math.max(0, MESSAGE_MAX_CHARS - message('').length - MESSAGE_SLACK_CHARS);
  return message(cutDiff(escapeXml(pickedDiff(lines, pick)), budget));
}
