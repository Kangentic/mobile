/**
 * Locating and summarizing the prompt a session is paused on. The desktop
 * signals a pause with activity state 'permission' plus an awaitedPromptId of
 * the form `${sessionId}:${toolUseId}`; the transcript's matching tool_use
 * block carries the tool name and input the phone summarizes on the triage
 * card and expands in the conversation view.
 */
import { isRecord, type JsonValue, type TranscriptEntryWire } from '@kangentic/protocol';
import { splitPathForDisplay } from '@/diff/pathDisplay';

const SUMMARY_MAX_LENGTH = 80;

/** Tools whose one-line summary shows the basename of `input.file_path`. */
const FILE_PATH_TOOL_NAMES = new Set(['Edit', 'Write', 'Read', 'NotebookEdit']);

/**
 * Extract the toolUseId from an awaitedPromptId (`${sessionId}:${toolUseId}`).
 * Returns null when the prefix does not match `sessionId + ':'` or the
 * remainder is empty.
 */
export function extractAwaitedToolUseId(
  sessionId: string,
  awaitedPromptId: string,
): string | null {
  const expectedPrefix = `${sessionId}:`;
  if (!awaitedPromptId.startsWith(expectedPrefix)) {
    return null;
  }
  const toolUseId = awaitedPromptId.slice(expectedPrefix.length);
  return toolUseId.length > 0 ? toolUseId : null;
}

export interface AwaitedToolUse {
  toolUseId: string;
  name: string;
  input: JsonValue;
  /** The agent that made the call, as the desktop names it; null when the entry does not say. */
  agentName: string | null;
}

const SNIPPET_MAX_LENGTH = 200;

/**
 * A line that is pure decoration: markdown rules, box-drawing, table
 * borders, and the wider dash/rule family (em/en dashes, horizontal
 * bars, minus, ellipses) that rendered output uses for separators.
 */
const DECORATION_ONLY_LINE = /^[\s\-=_*~#>|+:.·‒-―…−⋯⎯⏤─-╿▀-▟]+$/;
/** A code-fence delimiter line (```ts, ~~~), stripped so fences never leak into snippets. */
const CODE_FENCE_LINE = /^(?:`{3,}|~{3,})[\w-]*$/;
/** Leading markdown structure markers: headings, blockquotes, bullets, ordered lists. */
const LEADING_STRUCTURE_MARKERS = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d{1,3}[.)]\s+)+/;
/**
 * Terminal-UI chrome that the phone has no glyph for, so it renders as tofu
 * boxes. Seen live on a Pixel, where a card read as two empty boxes followed
 * by "auto mode on (shift+tab to cycle)": the agent's TUI draws that status
 * with U+23F5 (Miscellaneous Technical), which the system font does not
 * cover. These blocks are status indicators and icon-font glyphs - never
 * words - so dropping them costs a snippet nothing and spares it a pair of
 * boxes that read as a rendering bug.
 *
 * Deliberately narrow: arrows and bullets (which DO render, and carry
 * meaning in a status line) are untouched.
 */
const UNRENDERABLE_TERMINAL_CHROME = /[\u2300-\u23FF\uE000-\uF8FF\uFE00-\uFE0F\uFFFD]/g;

/**
 * Collapse markdown prose to plain inbox-snippet text: decoration-only
 * lines (horizontal rules render literally as line glyphs on the feed
 * card, seen live), fence markers, structure markers, emphasis, and link
 * syntax all drop; what survives is the words. Empty string when the text
 * was decoration through and through.
 */
export function collapseToSnippetText(text: string): string {
  const keptLines: string[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (CODE_FENCE_LINE.test(line)) continue;
    if (DECORATION_ONLY_LINE.test(line)) continue;
    keptLines.push(line.replace(LEADING_STRUCTURE_MARKERS, ''));
  }
  return keptLines
    .join(' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(UNRENDERABLE_TERMINAL_CHROME, '')
    // Inline separator runs (4+ rule glyphs between words) collapse too:
    // line-level filters only catch decoration-ONLY lines.
    .replace(/[‒-―−⋯⎯⏤─-╿▀-▟_=~-]{4,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The last assistant text in a transcript window that still says something
 * after markdown decoration is stripped, capped to an inbox-style snippet;
 * null when the window has no readable assistant text. Blocks that were
 * decoration-only (a closing horizontal rule, a bare fence) are skipped in
 * favor of earlier real prose. Powers the Agents feed's message preview.
 */
export function lastAssistantText(entries: TranscriptEntryWire[]): string | null {
  for (let entryIndex = entries.length - 1; entryIndex >= 0; entryIndex--) {
    const entry = entries[entryIndex];
    if (entry.kind !== 'assistant') continue;
    for (let blockIndex = entry.blocks.length - 1; blockIndex >= 0; blockIndex--) {
      const block = entry.blocks[blockIndex];
      if (block.type !== 'text') continue;
      const snippetText = collapseToSnippetText(block.text);
      if (snippetText.length > 0) return snippetText.slice(0, SNIPPET_MAX_LENGTH);
    }
  }
  return null;
}

/**
 * Scan the transcript BACKWARDS (the awaited tool_use is almost always in
 * the final assistant entry) for the assistant tool_use block whose id
 * matches the awaitedPromptId's toolUseId component.
 */
export function findAwaitedToolUse(
  entries: TranscriptEntryWire[],
  sessionId: string,
  awaitedPromptId: string,
): AwaitedToolUse | null {
  const toolUseId = extractAwaitedToolUseId(sessionId, awaitedPromptId);
  if (toolUseId === null) {
    return null;
  }
  for (let entryIndex = entries.length - 1; entryIndex >= 0; entryIndex--) {
    const entry = entries[entryIndex];
    if (entry.kind !== 'assistant') {
      continue;
    }
    for (const block of entry.blocks) {
      if (block.type === 'tool_use' && block.id === toolUseId) {
        return { toolUseId, name: block.name, input: block.input, agentName: entry.agentName ?? null };
      }
    }
  }
  return null;
}

export interface AskUserQuestionOption {
  label: string;
  description: string | null;
}

export interface AskUserQuestionQuestion {
  question: string;
  header: string | null;
  multiSelect: boolean;
  options: AskUserQuestionOption[];
}

export interface AskUserQuestionInput {
  questions: AskUserQuestionQuestion[];
}

function parseAskUserQuestionOption(value: unknown): AskUserQuestionOption | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.label !== 'string') {
    return null;
  }
  if (value.description !== undefined && typeof value.description !== 'string') {
    return null;
  }
  return { label: value.label, description: value.description ?? null };
}

function parseAskUserQuestionQuestion(value: unknown): AskUserQuestionQuestion | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.question !== 'string') {
    return null;
  }
  if (value.header !== undefined && typeof value.header !== 'string') {
    return null;
  }
  // Claude Code writes `multiSelect`, Kimi Code `multi_select`.
  const multiSelect = value.multiSelect ?? value.multi_select;
  if (multiSelect !== undefined && typeof multiSelect !== 'boolean') {
    return null;
  }
  if (!Array.isArray(value.options)) {
    return null;
  }
  const options: AskUserQuestionOption[] = [];
  for (const optionValue of value.options) {
    const option = parseAskUserQuestionOption(optionValue);
    if (option === null) {
      return null;
    }
    options.push(option);
  }
  return {
    question: value.question,
    header: value.header ?? null,
    multiSelect: multiSelect ?? false,
    options,
  };
}

/**
 * Defensively parse an AskUserQuestion tool input. Returns null on any
 * malformed shape (including an empty questions array) so the caller can
 * fall back to a generic prompt card.
 */
export function parseAskUserQuestionInput(input: JsonValue): AskUserQuestionInput | null {
  if (!isRecord(input)) {
    return null;
  }
  if (!Array.isArray(input.questions) || input.questions.length === 0) {
    return null;
  }
  const questions: AskUserQuestionQuestion[] = [];
  for (const questionValue of input.questions) {
    const question = parseAskUserQuestionQuestion(questionValue);
    if (question === null) {
      return null;
    }
    questions.push(question);
  }
  return { questions };
}

function capSummary(summary: string): string {
  if (summary.length <= SUMMARY_MAX_LENGTH) {
    return summary;
  }
  return `${summary.slice(0, SUMMARY_MAX_LENGTH - 3)}...`;
}

function firstLineOf(text: string): string {
  const newlineIndex = text.indexOf('\n');
  const firstLine = newlineIndex >= 0 ? text.slice(0, newlineIndex) : text;
  return firstLine.trim();
}

/**
 * One-line triage-card summary of the awaited prompt, or null when there is
 * nothing specific to say: the tool_use could not be located, or its input is
 * not the shape the summarizer expects.
 *
 * Null, never a generic line. This used to return "Waiting for your approval",
 * which restated what the card's Idle section and its icon already say (the
 * filler the UI copy rule bans) and displaced the agent's own words. The card
 * falls back to the agent's last message, then the task description, instead.
 */
export function buildPendingPromptSummary(
  toolUse: { name: string; input: JsonValue } | null,
): string | null {
  if (toolUse === null) {
    return null;
  }
  const { name, input } = toolUse;
  if (name === 'AskUserQuestion') {
    const parsedInput = parseAskUserQuestionInput(input);
    if (parsedInput === null) {
      return null;
    }
    return capSummary(parsedInput.questions[0].question);
  }
  if (name === 'ExitPlanMode') {
    return 'Review the plan';
  }
  if (name === 'Bash' && isRecord(input) && typeof input.command === 'string') {
    return capSummary(`Approve: ${firstLineOf(input.command)}`);
  }
  if (FILE_PATH_TOOL_NAMES.has(name) && isRecord(input) && typeof input.file_path === 'string') {
    const { basename } = splitPathForDisplay(input.file_path);
    return capSummary(`Approve: ${name} ${basename}`);
  }
  return capSummary(`Approve: ${name}`);
}
