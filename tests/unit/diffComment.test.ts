import { describe, expect, it } from 'vitest';
import { buildDiffCommentMessage, movePickEnd, pickAt, pickTitle } from '@/diff/diffComment';
import { buildUnifiedDiffLines, type DiffLine } from '@/diff/diffLines';

const ORIGINAL = [
  'export function nextDelay(',
  '  attempt: number,',
  '): number {',
  '  return 2 ** attempt * 100;',
  '}',
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'gone',
  'gone too',
  'seven',
  '',
].join('\n');

const MODIFIED = [
  'export function nextDelay(',
  '  attempt: number,',
  '): number {',
  '  const delay = 2 ** attempt;',
  '  return Math.min(delay, 30000);',
  '}',
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  '',
].join('\n');

const LINES = buildUnifiedDiffLines(ORIGINAL, MODIFIED, { context: 1 });

function indexOf(text: string): number {
  const index = LINES.findIndex((line) => line.text === text);
  if (index < 0) throw new Error(`no line "${text}"`);
  return index;
}

const HEADER = 0;
const RETURN_REMOVED = indexOf('  return 2 ** attempt * 100;');
const DELAY_ADDED = indexOf('  const delay = 2 ** attempt;');
const RETURN_ADDED = indexOf('  return Math.min(delay, 30000);');
const GONE = indexOf('gone');
const GONE_TOO = indexOf('gone too');

describe('picking lines', () => {
  it('reads the fixture as two hunks', () => {
    expect(LINES.filter((line) => line.kind === 'hunk-header')).toHaveLength(2);
    expect(LINES[HEADER].kind).toBe('hunk-header');
  });

  it('picks the line tapped, then everything to the next one tapped', () => {
    const first = pickAt(LINES, null, DELAY_ADDED);
    expect(first).toEqual({ start: DELAY_ADDED, end: DELAY_ADDED });
    expect(pickAt(LINES, first, RETURN_ADDED)).toEqual({ start: DELAY_ADDED, end: RETURN_ADDED });
  });

  it('reaches up as well as down', () => {
    const pick = { start: RETURN_ADDED, end: RETURN_ADDED };
    expect(pickAt(LINES, pick, RETURN_REMOVED)).toEqual({ start: RETURN_REMOVED, end: RETURN_ADDED });
  });

  it('ends on a line tapped inside it', () => {
    expect(pickAt(LINES, { start: RETURN_REMOVED, end: RETURN_ADDED }, DELAY_ADDED)).toEqual({ start: RETURN_REMOVED, end: DELAY_ADDED });
  });

  it('starts again in another hunk, rather than reaching across its header', () => {
    expect(pickAt(LINES, { start: DELAY_ADDED, end: RETURN_ADDED }, GONE)).toEqual({ start: GONE, end: GONE });
  });

  it('ignores a hunk header', () => {
    const pick = { start: DELAY_ADDED, end: DELAY_ADDED };
    expect(pickAt(LINES, pick, HEADER)).toBe(pick);
    expect(pickAt(LINES, null, HEADER)).toBeNull();
  });

  it('moves the last line by one, and no further than the first or the hunk', () => {
    const pick = { start: RETURN_REMOVED, end: DELAY_ADDED };
    expect(movePickEnd(LINES, pick, 1)).toEqual({ start: RETURN_REMOVED, end: RETURN_ADDED });
    expect(movePickEnd(LINES, pick, -1)).toEqual({ start: RETURN_REMOVED, end: RETURN_REMOVED });
    expect(movePickEnd(LINES, { start: RETURN_REMOVED, end: RETURN_REMOVED }, -1)).toBeNull();
    const secondHeader = LINES.findIndex((line, index) => index > 0 && line.kind === 'hunk-header');
    expect(movePickEnd(LINES, { start: secondHeader - 1, end: secondHeader - 1 }, 1)).toBeNull();
    expect(movePickEnd(LINES, { start: LINES.length - 1, end: LINES.length - 1 }, 1)).toBeNull();
  });

  it('names a pick by the new file\'s numbers, or the old one\'s when all of it was removed', () => {
    expect(pickTitle(LINES, { start: DELAY_ADDED, end: DELAY_ADDED })).toBe('Line 4');
    expect(pickTitle(LINES, { start: RETURN_REMOVED, end: RETURN_ADDED })).toBe('Lines 4-5');
    expect(pickTitle(LINES, { start: GONE, end: GONE })).toBe('Old line 13');
    expect(pickTitle(LINES, { start: GONE, end: GONE_TOO })).toBe('Old lines 13-14');
  });
});

describe('buildDiffCommentMessage', () => {
  const BASE = { comment: '  Name this constant, please ', branch: 'fix/retry', scope: 'working' as const, filePath: 'src/retry.ts', lines: LINES };

  /** The desktop's own format (its `comment-payload.ts`), character for character. */
  it('is the comment, then where and what it is about', () => {
    expect(buildDiffCommentMessage({ ...BASE, pick: { start: RETURN_ADDED, end: RETURN_ADDED + 1 } })).toBe(
      [
        'Name this constant, please',
        '',
        '<changes_context>',
        '  <branch>fix/retry</branch>',
        '  <view>unstaged changes</view>',
        '  <picked_lines file="src/retry.ts" lines="5-6">',
        // A pick that opens on an added line takes the removed ones it
        // replaced only from right above it; here an added line is above.
        '+  return Math.min(delay, 30000);',
        ' }',
        '  </picked_lines>',
        '</changes_context>',
      ].join('\n'),
    );
  });

  it('shows what an added line replaced', () => {
    const message = buildDiffCommentMessage({ ...BASE, pick: { start: DELAY_ADDED, end: DELAY_ADDED } });
    expect(message).toContain('lines="4">\n-  return 2 ** attempt * 100;\n+  const delay = 2 ** attempt;\n  </picked_lines>');
  });

  it('says when the lines are the old file\'s', () => {
    const message = buildDiffCommentMessage({ ...BASE, pick: { start: GONE, end: GONE_TOO } });
    expect(message).toContain('lines="old 13-14">\n-gone\n-gone too\n');
  });

  it.each([
    ['staged' as const, 'staged changes'],
    ['branch' as const, 'all changes on the branch'],
  ])('names the %s view', (scope, label) => {
    expect(buildDiffCommentMessage({ ...BASE, scope, pick: { start: GONE, end: GONE } })).toContain(`<view>${label}</view>`);
  });

  it('leaves the branch out when there is none', () => {
    expect(buildDiffCommentMessage({ ...BASE, branch: null, pick: { start: GONE, end: GONE } })).not.toContain('<branch>');
  });

  it('escapes the repository\'s own text, and leaves the comment as written', () => {
    const lines: DiffLine[] = [{ kind: 'context', text: 'if (a < b && c) {}\r', oldLineNumber: 1, newLineNumber: 1 }];
    const message = buildDiffCommentMessage({
      ...BASE,
      comment: 'Is a < b right?',
      branch: 'a&b',
      filePath: 'src/"odd".ts',
      lines,
      pick: { start: 0, end: 0 },
    });
    expect(message).toContain('Is a < b right?');
    expect(message).toContain('<branch>a&amp;b</branch>');
    expect(message).toContain('file="src/&quot;odd&quot;.ts"');
    expect(message).toContain('\n if (a &lt; b &amp;&amp; c) {}\n');
  });

  it('cuts a long pick, on a line\'s end, to the length the desktop holds', () => {
    const lines: DiffLine[] = Array.from({ length: 400 }, (_unused, index) => ({
      kind: 'add',
      text: `const value${index} = "${'x'.repeat(80)}";`,
      oldLineNumber: null,
      newLineNumber: index + 1,
    }));
    const message = buildDiffCommentMessage({ ...BASE, lines, pick: { start: 0, end: lines.length - 1 } });
    expect(message.length).toBeLessThanOrEqual(20_000);
    expect(message.length).toBeGreaterThan(19_000);
    expect(message).toMatch(/;\n\[\.\.\. cut to fit\]\n {2}<\/picked_lines>\n<\/changes_context>$/);
  });

  it('cuts one endless line without splitting an entity', () => {
    const lines: DiffLine[] = [{ kind: 'add', text: '"'.repeat(30_000), oldLineNumber: null, newLineNumber: 1 }];
    const message = buildDiffCommentMessage({ ...BASE, lines, pick: { start: 0, end: 0 } });
    expect(message.length).toBeLessThanOrEqual(20_000);
    expect(message).toMatch(/&quot;\n\[\.\.\. cut to fit\]/);
  });
});
