/**
 * The exact keystrokes the phone sends to answer prompts rendered by the
 * desktop's Claude Code TUI. They travel as the `answer-permission-prompt`
 * verb, NOT `interactive-terminal`: the desktop binds the answer to a specific
 * live promptId and rejects a stale or already-resolved one (see the desktop's
 * `handlers/answer-permission-prompt.ts`). Deliberately isolated in this one
 * module so a live-desktop verification correction is a one-file change.
 *
 * ALL THREE CONSTANTS WERE VERIFIED ON A PIXEL AGAINST A LIVE DESKTOP,
 * 2026-09-13. Nothing needed changing. Details on task #7; summary below.
 */

/**
 * Approve the pending permission prompt. The desktop repo's own
 * answer-permission-prompt tests drive the TUI with '1\r' (select option 1,
 * confirm), so the phone mirrors that byte-for-byte.
 */
export function approvePermissionKeystrokes(): string {
  return '1\r';
}

/**
 * Deny the pending permission prompt. Esc is the universal reject in Claude
 * Code select prompts; the 'No' option NUMBER varies between dialogs, so a
 * digit would be wrong for some of them.
 *
 * VERIFIED on a Pixel against a live desktop, 2026-09-13, across the two
 * dialog variants where the option numbering differs:
 *
 *   Write dialog -> `⎿ User rejected write to <file>`, and the file was
 *     absent on disk afterwards.
 *   Bash dialog  -> `⎿ Interrupted · What should Claude do instead?`, and the
 *     command never ran.
 *
 * Both left a `tool_start` with no matching `tool_end` in the session's
 * events.jsonl, and both rendered in the phone's own transcript as `✗ <tool>`
 * with "The user doesn't want to proceed with this tool use". The control
 * matters as much as the result: tapping Approve on an identical prompt on the
 * same rig DID create the file, so the absence is the deny, not a dead button.
 */
export function denyPermissionKeystrokes(): string {
  return '\x1b';
}

/**
 * Select an AskUserQuestion option by zero-based index. The TUI's digit
 * select covers options 1-9, so only indexes 0..8 are valid.
 *
 * VERIFIED on a Pixel against a live desktop, 2026-09-13, with a real
 * four-option AskUserQuestion (four so an off-by-one in EITHER direction is
 * visible). Tapping the third option sent `'3'` and the desktop recorded
 * `→ charlie-three`, the exact label the phone had rendered. So the TUI
 * accepts a bare digit with no CR - the asymmetry against approve's `'1\r'`
 * is real and fine - and the index-to-digit mapping is correct.
 *
 * There is deliberately NO permission-dialog equivalent. A permission
 * dialog's option labels reach the phone by screen-scraping the desktop's
 * PTY, and a scraped label is not trustworthy enough to render as a tappable
 * answer - mistaking one numbered option for another approves the wrong
 * thing. The permission card offers Approve, Deny, and "answer in terminal"
 * only; anything else goes through the raw terminal where the user reads the
 * real dialog.
 */
export function askUserQuestionOptionKeystrokes(optionIndex: number): string {
  if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex > 8) {
    throw new RangeError(
      `AskUserQuestion option index must be an integer in 0..8, got ${optionIndex}`,
    );
  }
  return String(optionIndex + 1);
}

/**
 * The agents whose question dialog these keys were tested against, by the name
 * the desktop puts on a transcript entry (`agentName`).
 *
 * The tool's name does not settle it. Kimi Code calls its own question tool
 * `AskUserQuestion` too, and its dialog takes the same keys differently (READ
 * in `question-dialog.ts` of MoonshotAI/kimi-code, 2026-12-24, not run): Left on
 * the first question wraps to the Submit tab, so the Lefts that open a round
 * would leave it on question 2, and even a lone question waits there for a
 * separate submit. Add an agent here only once every shape in
 * `questionRoundKeystrokes` was read back from its own answers.
 */
const AGENTS_WITH_TESTED_QUESTION_KEYS: ReadonlySet<string> = new Set(['Claude Code']);

/** Whether the phone may type an answer into this agent's question dialog. An unnamed agent is not known to be safe. */
export function hasTestedQuestionKeys(agentName: string | null): boolean {
  return agentName !== null && AGENTS_WITH_TESTED_QUESTION_KEYS.has(agentName);
}

/** The one fact about a question that its keys depend on. */
export interface QuestionKeyShape {
  /** Several options may be picked, so a digit toggles instead of answering. */
  multiSelect: boolean;
}

const LEFT_KEY = '\x1b[D';
const RIGHT_KEY = '\x1b[C';
const ENTER_KEY = '\r';
/** "1. Submit answers" on the review page that ends a round of several questions. */
const SUBMIT_ANSWERS_KEY = '1';

/**
 * How long to wait after one key is accepted before the next goes out.
 * Separate writes with no gap lost keys; 5 to 80 ms apart all worked on an
 * idle machine, so this leaves room for a busy one reading two writes as one.
 */
export const QUESTION_KEY_GAP_MS = 100;

/**
 * Every key that answers a whole AskUserQuestion call, in order. EACH ENTRY IS
 * ITS OWN WRITE, `QUESTION_KEY_GAP_MS` apart: several keys in one write are
 * ignored completely.
 *
 * `picks` holds the picked option indexes of each question. Throws a
 * RangeError when a question has none: an empty several-picks question submits
 * as "Not answered", and a skipped one-pick would shift every later digit onto
 * the wrong question.
 *
 * PROBED against Claude Code 2.1.358 in a scratch PTY, 2026-12-24, each answer
 * read back from the session's own tool_result:
 *
 * - One question, one pick: the digit answers and closes the dialog.
 * - One question, several picks: each digit toggles, Right goes to Submit, and
 *   ENTER submits. `1` there would toggle option 1 instead.
 * - Several questions: a digit answers a one-pick question and moves on; in a
 *   several-picks one digits toggle and Right moves on, also when it is the
 *   last. A review page follows, where `1` submits and `2` cancels.
 * - Left goes back one question and stops at the first, and a one-pick question
 *   answered again is overwritten. So a round starts with one Left per question,
 *   and does not depend on where the desktop left the dialog.
 * - A several-picks question keeps its toggles when it is left and returned to,
 *   so the same keys sent twice turn the options back off. Never resend one.
 *
 * This function's own output was then run through the same PTY, at the gap
 * above: every shape, several picks first, middle, last and alone, and with the
 * dialog already on question 2 or on the review page. All 11 came back with the
 * picks that went in. The one place the keys do NOT work is a dialog whose
 * "Type something else" field has the focus: the digits are typed into it, Left
 * only moves the text cursor, and the dialog stays open. That takes someone at
 * the desktop to do, or in the phone's Terminal, which hands the question over
 * (`noteTypedInTerminal`).
 */
export function questionRoundKeystrokes(questions: readonly QuestionKeyShape[], picks: readonly (readonly number[])[]): string[] {
  const answerKeys = questions.map((question, questionIndex) => {
    const optionIndexes = [...(picks[questionIndex] ?? [])].sort((first, second) => first - second);
    if (optionIndexes.length === 0 || (!question.multiSelect && optionIndexes.length > 1)) {
      throw new RangeError(`question ${questionIndex} has ${optionIndexes.length} picks`);
    }
    return optionIndexes.map(askUserQuestionOptionKeystrokes);
  });
  if (questions.length === 1) {
    return questions[0].multiSelect ? [...answerKeys[0], RIGHT_KEY, ENTER_KEY] : answerKeys[0];
  }
  return [
    ...questions.map(() => LEFT_KEY),
    ...questions.flatMap((question, questionIndex) =>
      question.multiSelect ? [...answerKeys[questionIndex], RIGHT_KEY] : answerKeys[questionIndex],
    ),
    SUBMIT_ANSWERS_KEY,
  ];
}
