import { beforeEach, describe, expect, it } from 'vitest';
import { selectTaskFieldPicks, useTaskFieldStore } from '../../src/state/taskFieldStore';

function picksOf(draftKey: string | null): ReturnType<typeof selectTaskFieldPicks> {
  return selectTaskFieldPicks(useTaskFieldStore.getState(), draftKey);
}

beforeEach(() => {
  useTaskFieldStore.getState().reset();
});

describe('taskFieldStore', () => {
  it('merges picks into a form and leaves other forms alone', () => {
    const { pick } = useTaskFieldStore.getState();
    pick('create:project-1', { columnName: 'Doing' });
    pick('create:project-1', { priority: 2 });
    pick('edit:task-1', { priority: 0 });

    expect(picksOf('create:project-1')).toEqual({ columnName: 'Doing', priority: 2 });
    expect(picksOf('edit:task-1')).toEqual({ priority: 0 });
  });

  it('clears one form', () => {
    const { pick, clear } = useTaskFieldStore.getState();
    pick('create:project-1', { priority: 1 });
    pick('edit:task-1', { priority: 2 });

    clear('create:project-1');

    expect(useTaskFieldStore.getState().picksByDraftKey).toEqual({ 'edit:task-1': { priority: 2 } });
  });

  // A selector that returns a new value each call loops useSyncExternalStore.
  it('gives a form with no picks the same empty value every time', () => {
    expect(picksOf('create:project-1')).toBe(picksOf('edit:task-1'));
    expect(picksOf(null)).toBe(picksOf(null));
  });
});
