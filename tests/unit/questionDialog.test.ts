import { describe, expect, it } from 'vitest';
import { createQuestionDialog, type QuestionDialog, type QuestionDialogQuestion } from '@/devsupport/questionDialog';

/**
 * The model the mock desktop and the key tests are judged by, held to what a
 * real Claude Code 2.1.358 dialog did in the 2026-12-24 probe. If a later probe
 * disagrees, change the model and these together.
 */

const LEFT = '\u001b[D';
const RIGHT = '\u001b[C';
const ENTER = '\r';

const COLOR: QuestionDialogQuestion = { question: 'Color?', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] };
const FRUIT: QuestionDialogQuestion = { question: 'Fruit?', multiSelect: true, options: [{ label: 'Apples' }, { label: 'Pears' }, { label: 'Plums' }] };

function dialogAfter(questions: QuestionDialogQuestion[], ...writes: string[]): QuestionDialog {
  const dialog = createQuestionDialog(questions);
  writes.forEach((data) => dialog.write(data));
  return dialog;
}

describe('a round', () => {
  it('stays open on the review page until 1 submits it', () => {
    const dialog = dialogAfter([COLOR, COLOR], '1', '2');
    expect(dialog.submittedAnswers()).toBeNull();
    dialog.write('1');
    expect(dialog.submittedAnswers()).toEqual([['Red'], ['Green']]);
  });

  it('ignores several keys in one write', () => {
    expect(dialogAfter([COLOR, COLOR], '12', '1', '1', '1').submittedAnswers()).toEqual([['Red'], ['Red']]);
  });

  it('stops Left at the first question, and overwrites a one-pick answer', () => {
    expect(dialogAfter([COLOR, COLOR], '1', LEFT, LEFT, LEFT, '3', '2', '1').submittedAnswers()).toEqual([['Blue'], ['Green']]);
  });

  it('keeps several-picks toggles, so the same digit twice takes the pick back', () => {
    expect(dialogAfter([COLOR, FRUIT], '1', '1', '2', LEFT, RIGHT, '1', RIGHT, '1').submittedAnswers()).toEqual([['Red'], ['Pears']]);
  });
});

describe('a lone question', () => {
  it('closes on the digit when it takes one pick', () => {
    expect(dialogAfter([COLOR], '2').submittedAnswers()).toEqual([['Green']]);
  });

  it('submits several picks with Right then Enter, and 1 on Submit toggles the first option instead', () => {
    expect(dialogAfter([FRUIT], '1', '3', RIGHT, ENTER).submittedAnswers()).toEqual([['Apples', 'Plums']]);
    const dialog = dialogAfter([FRUIT], '1', '3', RIGHT, '1');
    expect(dialog.submittedAnswers()).toBeNull();
    dialog.write(ENTER);
    expect(dialog.submittedAnswers()).toEqual([['Plums']]);
  });
});
