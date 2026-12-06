/**
 * The dev rigs' `/grant` command parser, in both of its copies (task #177,
 * protocol 0.33.0): `src/devsupport/grantCommand.ts` (the in-app mock desktop)
 * and the hand-maintained copy in `scripts/stubDesktopPeer.mjs` (the Node stub
 * peer the Maestro paired suite drives). Both carry a comment saying to change
 * them together; the parity block below is what checks it.
 *
 * Parity is BEHAVIOURAL, not textual. `stubDesktopPeer.mjs` calls `main()` at
 * module scope (parses argv, may exit the process, opens a relay socket), so it
 * cannot be imported. Instead the function's source is extracted by regex
 * (as stubRefuseStreamReset.test.ts does for other stub code) and compiled with
 * `new Function`, with its two free dependencies, `capabilitiesForLevel` and
 * `isCapabilityVerb`, passed in as arguments from @kangentic/protocol. The
 * source is this repo's own checked-in file, not external input, and nothing
 * else of the script runs. The same input table then runs through both copies,
 * so a divergence in the regex, the dedupe or the null rule reddens the test
 * without comparing text.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { capabilitiesForLevel, isCapabilityVerb, type CapabilityVerb } from '@kangentic/protocol';
import { parseGrantCommand } from '@/devsupport/grantCommand';

const stubDesktopPeerSource = readFileSync(join(__dirname, '..', '..', 'scripts', 'stubDesktopPeer.mjs'), 'utf8');

type GrantParser = (text: string) => CapabilityVerb[] | null;

/** Compiles the stub's `parseGrantCommand` alone, handing it the protocol helpers it closes over. */
function loadStubParser(): GrantParser {
  const match = /\r?\nfunction parseGrantCommand\(text\) \{\r?\n[\s\S]*?\r?\n\}\r?\n/.exec(stubDesktopPeerSource);
  expect(match, 'could not find parseGrantCommand in stubDesktopPeer.mjs - update this extraction to its new form').not.toBeNull();
  const factory = new Function(
    'capabilitiesForLevel',
    'isCapabilityVerb',
    `${(match as RegExpExecArray)[0]}\nreturn parseGrantCommand;`,
  ) as (levelFn: typeof capabilitiesForLevel, verbGuard: typeof isCapabilityVerb) => GrantParser;
  return factory(capabilitiesForLevel, isCapabilityVerb);
}

const stubParseGrantCommand = loadStubParser();

/** Every input both copies must answer identically, with what the TS copy answers. */
const GRAMMAR_TABLE: readonly { name: string; input: string; expected: CapabilityVerb[] | null }[] = [
  { name: 'full is the full level set', input: '/grant full', expected: capabilitiesForLevel('full') },
  { name: 'view is the view level set', input: '/grant view', expected: capabilitiesForLevel('view') },
  { name: 'custom names the set outright', input: '/grant custom:read-board,send-user-message', expected: ['read-board', 'send-user-message'] },
  { name: 'custom with one verb', input: '/grant custom:read-stream', expected: ['read-stream'] },
  { name: 'custom with nothing grants nothing', input: '/grant custom:', expected: [] },
  { name: 'custom with only commas grants nothing', input: '/grant custom:,,', expected: [] },
  { name: 'duplicate verbs are listed once, in first-seen order', input: '/grant custom:read-board,read-stream,read-board', expected: ['read-board', 'read-stream'] },
  { name: 'empty segments between verbs are skipped', input: '/grant custom:read-board,,read-stream', expected: ['read-board', 'read-stream'] },
  { name: 'an unknown verb refuses the whole command', input: '/grant custom:read-board,not-a-verb', expected: null },
  { name: 'surrounding whitespace is trimmed', input: '  /grant view \n', expected: capabilitiesForLevel('view') },
  { name: 'several spaces before the argument are allowed', input: '/grant    full', expected: capabilitiesForLevel('full') },
  { name: 'a tab before the argument is allowed', input: '/grant\tfull', expected: capabilitiesForLevel('full') },
  { name: 'uppercase level is not the command', input: '/grant FULL', expected: null },
  { name: 'uppercase command word is not the command', input: '/GRANT view', expected: null },
  { name: 'uppercase verb is not a verb', input: '/grant custom:READ-BOARD', expected: null },
  { name: 'a missing argument is not the command', input: '/grant', expected: null },
  { name: 'a missing argument with a trailing space is not the command', input: '/grant ', expected: null },
  { name: 'an unknown level is not the command', input: '/grant admin', expected: null },
  { name: 'a trailing word after a level is not the command', input: '/grant view now', expected: null },
  { name: 'a space inside a custom list is not the command', input: '/grant custom:read-board, read-stream', expected: null },
  { name: 'no space after the command word is not the command', input: '/grantview', expected: null },
  { name: 'ordinary text is not the command', input: 'please grant full access', expected: null },
  { name: 'the command mid-message is not the command', input: 'hello /grant view', expected: null },
  { name: 'empty text is not the command', input: '', expected: null },
];

describe('parseGrantCommand (src/devsupport/grantCommand.ts)', () => {
  for (const { name, input, expected } of GRAMMAR_TABLE) {
    it(name, () => {
      expect(parseGrantCommand(input)).toEqual(expected);
    });
  }

  it('table sanity: the two levels differ and view is narrower than full, so the level cases cannot pass by accident', () => {
    expect(capabilitiesForLevel('full').length).toBeGreaterThan(capabilitiesForLevel('view').length);
    expect(capabilitiesForLevel('view')).not.toEqual([]);
  });
});

describe('the stub peer copy of the parser (scripts/stubDesktopPeer.mjs)', () => {
  it('extracts a callable parser (non-vacuity guard)', () => {
    expect(stubParseGrantCommand('/grant custom:read-board')).toEqual(['read-board']);
    expect(stubParseGrantCommand('hello')).toBeNull();
  });

  for (const { name, input, expected } of GRAMMAR_TABLE) {
    it(`answers like the TypeScript copy: ${name}`, () => {
      expect(stubParseGrantCommand(input)).toEqual(expected);
      expect(stubParseGrantCommand(input)).toEqual(parseGrantCommand(input));
    });
  }
});
