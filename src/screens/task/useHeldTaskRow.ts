import { useState } from 'react';
import type { BoardTaskWire } from '@kangentic/protocol';
import { selectTaskRow, useBoardStore } from '@/state/boardStore';

/**
 * A task's board row, kept through a session swap, which can take it off the
 * board for a second or two. For what sits above the Changes tabs, so the tabs
 * under it hold still, and for the details sheet. Null until the board first
 * has it.
 */
export function useHeldTaskRow(taskId: string | null): BoardTaskWire | null {
  const locatedTask = useBoardStore((state) => selectTaskRow(state, taskId));
  const [heldTask, setHeldTask] = useState(locatedTask);
  if (locatedTask !== null && locatedTask !== heldTask) setHeldTask(locatedTask);
  const task = locatedTask ?? heldTask;
  return task !== null && task.id === taskId ? task : null;
}
