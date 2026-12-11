import type { TranscriptEntryWire } from '@kangentic/protocol';
import { buildConversationCells, type ConversationCell } from './transcriptCells';

/** The desktop's own cap on a search's results. */
export const MAX_CONVERSATION_MATCHES = 200;

/**
 * A cell's words, as the desktop's search reads a turn (`display-rows.ts`): a
 * message, a thought, a divider, and a tool call's name, input and result.
 * Null for what is not conversation yet: the live tail and a pending prompt.
 */
function cellSearchText(cell: ConversationCell): string | null {
  switch (cell.kind) {
    case 'user-message':
      return cell.entry.text;
    case 'markdown':
    case 'thinking':
    case 'system-divider':
      return cell.text;
    case 'tool-call':
      return [cell.toolName, JSON.stringify(cell.input), cell.result?.content ?? ''].join(' ');
    case 'tool-result-orphan':
      return cell.content;
    case 'live-tail':
    case 'permission-prompt':
    case 'ask-user-question':
      return null;
  }
}

/** The transcript entry a cell belongs to: an assistant turn's blocks share one. */
function cellEntryId(cell: ConversationCell): string {
  return 'entryUuid' in cell ? cell.entryUuid : cell.key;
}

/**
 * Where `query` is found among the loaded entries, oldest first: the key of
 * the first cell that holds it in each turn, one match to a turn as on the
 * desktop. A case-insensitive substring; nothing for an empty query.
 */
export function findConversationMatches(entries: TranscriptEntryWire[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const matchedCellKeys: string[] = [];
  let lastMatchedEntryId: string | null = null;
  for (const cell of buildConversationCells(entries, { liveTailLines: null, pendingPrompt: null })) {
    const entryId = cellEntryId(cell);
    if (entryId === lastMatchedEntryId) continue;
    const searchText = cellSearchText(cell);
    if (searchText === null || !searchText.toLowerCase().includes(needle)) continue;
    lastMatchedEntryId = entryId;
    matchedCellKeys.push(cell.key);
    if (matchedCellKeys.length >= MAX_CONVERSATION_MATCHES) break;
  }
  return matchedCellKeys;
}
