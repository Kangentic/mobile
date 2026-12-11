import { useMemo } from 'react';
import type { BoardTaskWire } from '@kangentic/protocol';
import { findArchivedTaskById, findTaskById, useBoardStore } from '@/state/boardStore';

/**
 * A task's row wherever the phone holds it: a live board, or a project's
 * archive for a finished task, whose row neither board projection carries.
 * Null when it is in neither.
 *
 * Selects the stored slice and derives from it: `findArchivedTaskById` builds a
 * fresh object per call, which as a selector would re-render forever.
 */
export function useLiveOrArchivedTask(taskId: string | null): BoardTaskWire | null {
  const liveTask = useBoardStore((state) => (taskId !== null ? (findTaskById(state, taskId)?.task ?? null) : null));
  const archivedByProjectId = useBoardStore((state) => state.archivedByProjectId);
  const archivedTask = useMemo(
    () => (taskId !== null && liveTask === null ? (findArchivedTaskById({ archivedByProjectId }, taskId)?.task ?? null) : null),
    [archivedByProjectId, taskId, liveTask],
  );
  return liveTask ?? archivedTask;
}
