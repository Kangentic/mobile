import { useEffect, useMemo } from 'react';
import type { BoardColumnWire, BoardTaskWire, PriorityLevelWire } from '@kangentic/protocol';
import { BACKLOG_COLUMN_NAME } from '@/lib/taskFields';
import { selectColumnsOrdered, selectPriorityScale, useBoardStore } from '@/state/boardStore';
import { selectTaskFieldPicks, useTaskFieldStore, type TaskFieldPicks } from '@/state/taskFieldStore';

export interface TaskFields {
  columns: BoardColumnWire[];
  /** Where a new task goes, by name: the pick, or the board's first column. Never whichever column the pager showed. */
  columnName: string;
  /** Null on a desktop that sends no scale, which hides the Priority row. */
  priorityScale: PriorityLevelWire[] | null;
  priority: number;
  labels: readonly string[];
  /** What was picked on this form; an absent field is untouched. */
  picks: TaskFieldPicks;
}

const NO_LABELS: readonly string[] = [];

/**
 * The column, priority and labels a New task or Edit task form shows: what was
 * picked on it, else the task's own (Edit), else the defaults of a new task.
 * The form and its picker sheet both read this, so they cannot disagree.
 */
export function useTaskFields(draftKey: string | null, projectId: string | null, task: BoardTaskWire | null): TaskFields {
  // The board itself, never a derived array: a selector returning a new array
  // each call loops useSyncExternalStore.
  const board = useBoardStore((state) => (projectId ? (state.boardsByProjectId[projectId] ?? null) : null));
  const columns = useMemo(() => (board ? selectColumnsOrdered(board) : []), [board]);
  const priorityScale = useBoardStore((state) => selectPriorityScale(state, projectId));
  const picks = useTaskFieldStore((state) => selectTaskFieldPicks(state, draftKey));
  return {
    columns,
    columnName: picks.columnName ?? columns[0]?.name ?? BACKLOG_COLUMN_NAME,
    priorityScale,
    priority: picks.priority ?? task?.priority ?? 0,
    labels: picks.labels ?? task?.labels ?? NO_LABELS,
    picks,
  };
}

/** Drops a form's picks when it closes, and any a crash left behind when it opens. */
export function useClearTaskFieldsOnClose(draftKey: string | null): void {
  useEffect(() => {
    if (draftKey === null) return;
    useTaskFieldStore.getState().clear(draftKey);
    return () => useTaskFieldStore.getState().clear(draftKey);
  }, [draftKey]);
}
