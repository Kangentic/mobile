/**
 * How Claude Code's question dialog answers to keys, so the mock desktop and
 * the tests can check that what the phone sends ends on the picks a person
 * made. Every rule here was probed on a real one (2.1.358, 2026-12-24; the
 * results are on `questionRoundKeystrokes`), never assumed: extend it from a
 * new probe, not from what would be convenient.
 *
 * Not modelled: "Type something else", which takes every key as text once it
 * has the focus, and cancelling.
 */

export interface QuestionDialogQuestion {
  question: string;
  multiSelect: boolean;
  options: readonly { label: string }[];
}

export interface QuestionDialog {
  /** One write to the terminal. */
  write: (data: string) => void;
  /** The picked labels per question once the dialog was submitted, null while it is open. */
  submittedAnswers: () => string[][] | null;
}

const LEFT = '\u001b[D';
const RIGHT = '\u001b[C';
const ENTER = '\r';

export function createQuestionDialog(questions: readonly QuestionDialogQuestion[]): QuestionDialog {
  const isRound = questions.length > 1;
  const picksByQuestion = questions.map(() => new Set<number>());
  /** The question on screen; `questions.length` is the review page of a round, or a lone question's Submit. */
  let position = 0;
  let submitted = false;

  function pressDigit(questionIndex: number, digit: number): void {
    const question = questions[questionIndex];
    const picks = picksByQuestion[questionIndex];
    const optionIndex = digit - 1;
    if (optionIndex >= question.options.length) return;
    if (question.multiSelect) {
      if (!picks.delete(optionIndex)) picks.add(optionIndex);
      return;
    }
    picks.clear();
    picks.add(optionIndex);
    if (isRound) position = questionIndex + 1;
    else submitted = true;
  }

  return {
    write: (data) => {
      if (submitted) return;
      const onSubmit = position === questions.length;
      if (data === LEFT) {
        if (isRound) position = Math.max(0, position - 1);
      } else if (data === RIGHT) {
        position = Math.min(questions.length, position + 1);
      } else if (data === ENTER) {
        if (onSubmit) submitted = true;
      } else if (/^[1-9]$/.test(data)) {
        // Several keys in one write match nothing here, as in the real dialog.
        if (!onSubmit) pressDigit(position, Number(data));
        else if (!isRound) pressDigit(0, Number(data));
        else if (data === '1') submitted = true;
      }
    },
    submittedAnswers: () =>
      submitted
        ? questions.map((question, questionIndex) =>
            [...picksByQuestion[questionIndex]].sort((left, right) => left - right).map((optionIndex) => question.options[optionIndex].label),
          )
        : null,
  };
}
