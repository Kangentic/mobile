import { describe, expect, it } from 'vitest';
import type { TranscriptEntryWire } from '@kangentic/protocol';
import { findConversationMatches, MAX_CONVERSATION_MATCHES } from '@/conversation/conversationSearch';
import { buildConversationCells } from '@/conversation/transcriptCells';

const ENTRIES: TranscriptEntryWire[] = [
  { kind: 'user', uuid: 'u1', ts: 1, text: 'Fix the login redirect' },
  {
    kind: 'assistant',
    uuid: 'a1',
    ts: 2,
    blocks: [
      { type: 'text', text: 'Looking at the auth flow.' },
      { type: 'thinking', text: 'The REDIRECT helper drops the path.' },
      { type: 'tool_use', id: 'tool-1', name: 'Grep', input: { pattern: 'redirectAfterLogin' } },
    ],
  },
  { kind: 'tool_result', uuid: 'r1', ts: 3, toolUseId: 'tool-1', content: 'src/auth/session.ts:12' },
  { kind: 'system', uuid: 's1', ts: 4, subtype: 'compaction', text: 'Context compacted' },
  { kind: 'tool_result', uuid: 'r-orphan', ts: 5, toolUseId: 'never-seen', content: 'stray output' },
];

describe('findConversationMatches', () => {
  it('finds a message in any case, one match to a turn, oldest first', () => {
    // "redirect" is in the user's message, and in both the agent's thought and
    // its tool call: the turn counts once, at the first block that holds it.
    expect(findConversationMatches(ENTRIES, 'Redirect')).toEqual(['u1', 'a1:1']);
  });

  it.each([
    ['a tool by its name', 'grep', 'a1:2'],
    ['what a tool was given', 'redirectafterlogin', 'a1:2'],
    ['what a tool said, at the call that ran it', 'session.ts', 'a1:2'],
    ['a result whose call is not loaded', 'stray', 'r-orphan'],
    ['a divider', 'compacted', 's1'],
  ])('finds %s', (_what, query, cellKey) => {
    expect(findConversationMatches(ENTRIES, query)).toEqual([cellKey]);
  });

  it('names cells the feed draws', () => {
    const drawnKeys = buildConversationCells(ENTRIES, { liveTailLines: ['redirect'], pendingPrompt: null }).map((cell) => cell.key);
    for (const cellKey of findConversationMatches(ENTRIES, 'redirect')) expect(drawnKeys).toContain(cellKey);
  });

  it.each(['', '   '])('finds nothing for an empty query', (query) => {
    expect(findConversationMatches(ENTRIES, query)).toEqual([]);
  });

  it('ignores the spaces around a query', () => {
    expect(findConversationMatches(ENTRIES, '  compacted ')).toEqual(['s1']);
  });

  it('stops at the cap', () => {
    const longConversation = Array.from({ length: MAX_CONVERSATION_MATCHES + 5 }, (_unused, index): TranscriptEntryWire => ({
      kind: 'user',
      uuid: `u${index}`,
      ts: index,
      text: 'again',
    }));
    const matches = findConversationMatches(longConversation, 'again');
    expect(matches).toHaveLength(MAX_CONVERSATION_MATCHES);
    expect(matches[0]).toBe('u0');
  });
});
