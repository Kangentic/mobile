import { describe, expect, it } from 'vitest';
import {
  approvePermissionKeystrokes,
  askUserQuestionOptionKeystrokes,
  denyPermissionKeystrokes,
  questionRoundKeystrokes,
} from '@/conversation/promptKeystrokes';
import { createQuestionDialog, type QuestionDialogQuestion } from '@/devsupport/questionDialog';

describe('approvePermissionKeystrokes', () => {
  it('selects option 1 and confirms, matching the desktop repo tests', () => {
    expect(approvePermissionKeystrokes()).toBe('1\r');
  });
});

describe('denyPermissionKeystrokes', () => {
  it('sends Esc, the universal reject in Claude Code select prompts', () => {
    expect(denyPermissionKeystrokes()).toBe('\x1b');
  });
});

describe('askUserQuestionOptionKeystrokes', () => {
  it('maps zero-based option indexes to the 1-9 digit select', () => {
    expect(askUserQuestionOptionKeystrokes(0)).toBe('1');
    expect(askUserQuestionOptionKeystrokes(4)).toBe('5');
    expect(askUserQuestionOptionKeystrokes(8)).toBe('9');
  });

  it('throws a RangeError outside 0..8', () => {
    expect(() => askUserQuestionOptionKeystrokes(-1)).toThrow(RangeError);
    expect(() => askUserQuestionOptionKeystrokes(9)).toThrow(RangeError);
  });

  it('throws a RangeError for a non-integer index', () => {
    expect(() => askUserQuestionOptionKeystrokes(1.5)).toThrow(RangeError);
  });
});

const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';

function onePick(question: string): QuestionDialogQuestion {
  return { question, multiSelect: false, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] };
}
function severalPicks(question: string): QuestionDialogQuestion {
  return { ...onePick(question), multiSelect: true };
}

/** Each shape a call can take, with the exact writes that were probed on a real dialog. */
const ROUNDS: { shape: string; questions: QuestionDialogQuestion[]; picks: number[][]; writes: string[]; answers: string[][] }[] = [
  { shape: 'one question, one pick', questions: [onePick('a')], picks: [[1]], writes: ['2'], answers: [['B']] },
  {
    shape: 'one question, several picks',
    questions: [severalPicks('a')],
    picks: [[2, 0]],
    writes: ['1', '3', RIGHT, '\r'],
    answers: [['A', 'C']],
  },
  {
    shape: 'a round of one-picks',
    questions: [onePick('a'), onePick('b')],
    picks: [[1], [2]],
    writes: [LEFT, LEFT, '2', '3', '1'],
    answers: [['B'], ['C']],
  },
  {
    shape: 'several picks first',
    questions: [severalPicks('a'), onePick('b')],
    picks: [[0, 1], [2]],
    writes: [LEFT, LEFT, '1', '2', RIGHT, '3', '1'],
    answers: [['A', 'B'], ['C']],
  },
  {
    shape: 'several picks last',
    questions: [onePick('a'), severalPicks('b')],
    picks: [[0], [1, 2]],
    writes: [LEFT, LEFT, '1', '2', '3', RIGHT, '1'],
    answers: [['A'], ['B', 'C']],
  },
];

describe('questionRoundKeystrokes', () => {
  it.each(ROUNDS)('answers $shape', ({ questions, picks, writes, answers }) => {
    const keystrokes = questionRoundKeystrokes(questions, picks);
    expect(keystrokes).toEqual(writes);

    const dialog = createQuestionDialog(questions);
    keystrokes.forEach((keystroke) => dialog.write(keystroke));
    expect(dialog.submittedAnswers()).toEqual(answers);
  });

  it('lands the same answers when the desktop had already moved on, or was on the review page', () => {
    const questions = [onePick('a'), onePick('b'), onePick('c')];
    for (const alreadyPressed of [['3'], ['3', '3'], ['3', '3', '3']]) {
      const dialog = createQuestionDialog(questions);
      alreadyPressed.forEach((key) => dialog.write(key));
      questionRoundKeystrokes(questions, [[0], [1], [0]]).forEach((keystroke) => dialog.write(keystroke));
      expect(dialog.submittedAnswers(), alreadyPressed.join()).toEqual([['A'], ['B'], ['A']]);
    }
  });

  it('refuses a question with no pick, and two picks where one is allowed', () => {
    expect(() => questionRoundKeystrokes([onePick('a'), onePick('b')], [[0], []])).toThrow(RangeError);
    expect(() => questionRoundKeystrokes([onePick('a')], [[0, 1]])).toThrow(RangeError);
  });
});
