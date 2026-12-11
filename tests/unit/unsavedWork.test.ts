/** The question a sheet asks before a move that deletes work (task #180, design decision 2 M1). */
import { describe, expect, it } from 'vitest';
import { unsavedWorkQuestion } from '@/lib/unsavedWork';

const work = (uncommittedFileCount: number, unpushedCommitCount: number) => ({ uncommittedFileCount, unpushedCommitCount });

describe('unsavedWorkQuestion', () => {
  it('asks to reset the task for To Do', () => {
    expect(unsavedWorkQuestion('todo', work(3, 2))).toEqual({
      title: 'Reset task?',
      deleted: '3 uncommitted files, 2 commits, history',
      kept: 'Task and description',
      confirmLabel: 'Reset',
      cancelLabel: 'Keep Working',
    });
  });

  it('asks to move for Done, with no word of the commits it keeps', () => {
    expect(unsavedWorkQuestion('done', work(3, 2))).toEqual({
      title: 'Move to Done?',
      deleted: '3 uncommitted files',
      kept: 'Branch and history',
      confirmLabel: 'Move',
      cancelLabel: 'Cancel',
    });
  });

  it.each([
    ['one of each', work(1, 1), '1 uncommitted file, 1 commit, history'],
    ['commits alone, as out of Done', work(0, 2), '2 commits, history'],
    ['files alone', work(4, 0), '4 uncommitted files, history'],
  ])('lists only what goes to To Do: %s', (_label, counts, deleted) => {
    expect(unsavedWorkQuestion('todo', counts).deleted).toBe(deleted);
  });

  it.each(['todo', 'done'])('counts nothing when the desktop could not check (%s)', (role) => {
    expect(unsavedWorkQuestion(role, work(0, 0)).deleted).toBe('Any unsaved work');
  });
});
