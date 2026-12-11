import { create } from 'zustand';

/**
 * What a person has picked on an open New task or Edit task form (task #180,
 * item 24): the column, the priority and the labels, which are chosen on a
 * sheet of their own (`/task-field`). A route has no parent to hand a pick back
 * to, so it lands here, keyed as the form's files are (`createTaskDraftKey`,
 * `editTaskDraftKey`).
 *
 * Only what was PICKED is held. An absent field is untouched, and the form
 * reads it from the board instead, so a field the desktop changes while the
 * form is open is never sent back over the top. In memory only, and cleared
 * when the form closes.
 */
export interface TaskFieldPicks {
  /** The column's name, as `create_task` takes it. */
  columnName?: string;
  /** An index into the project's priority scale. */
  priority?: number;
  labels?: readonly string[];
  /** Labels typed on this form, which the sheet goes on listing after one is taken off. */
  addedLabels?: readonly string[];
}

interface TaskFieldStoreState {
  picksByDraftKey: Record<string, TaskFieldPicks>;
  /** Merges picks into a form's own. */
  pick: (draftKey: string, picks: TaskFieldPicks) => void;
  clear: (draftKey: string) => void;
  reset: () => void;
}

export const useTaskFieldStore = create<TaskFieldStoreState>((set) => ({
  picksByDraftKey: {},

  pick: (draftKey, picks) =>
    set((state) => ({
      picksByDraftKey: { ...state.picksByDraftKey, [draftKey]: { ...state.picksByDraftKey[draftKey], ...picks } },
    })),

  clear: (draftKey) =>
    set((state) => {
      if (!(draftKey in state.picksByDraftKey)) return state;
      const picksByDraftKey = { ...state.picksByDraftKey };
      delete picksByDraftKey[draftKey];
      return { picksByDraftKey };
    }),

  reset: () => set({ picksByDraftKey: {} }),
}));

const NO_PICKS: TaskFieldPicks = {};

/** A form's picks; a stable empty value when it has none. */
export function selectTaskFieldPicks(state: Pick<TaskFieldStoreState, 'picksByDraftKey'>, draftKey: string | null): TaskFieldPicks {
  if (draftKey === null) return NO_PICKS;
  return state.picksByDraftKey[draftKey] ?? NO_PICKS;
}
