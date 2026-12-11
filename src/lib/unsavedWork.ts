import type { UnsavedWorkRefusalPayload } from '@kangentic/protocol';
import { isTodoRole } from '@/state/boardStore';

/** What a sheet asks before a move that deletes work (`UnsavedWorkAsk`'s words). */
export interface UnsavedWorkQuestion {
  title: string;
  deleted: string;
  kept: string;
  confirmLabel: string;
  cancelLabel: string;
}

/**
 * The question for a move the desktop refused with `unsaved-work` (protocol
 * 0.34.0, design decision 2 M1). To Do takes the branch with it, so it counts
 * the commits too. Done keeps the branch, so it never mentions them.
 *
 * Both counts zero means the desktop could not check, so nothing is counted.
 */
export function unsavedWorkQuestion(toRole: string | null, work: UnsavedWorkRefusalPayload): UnsavedWorkQuestion {
  const unknown = work.uncommittedFileCount === 0 && work.unpushedCommitCount === 0;
  const files = counted(work.uncommittedFileCount, 'uncommitted file');
  if (isTodoRole(toRole)) {
    return {
      title: 'Reset task?',
      deleted: unknown ? UNKNOWN_WORK : [...files, ...counted(work.unpushedCommitCount, 'commit'), 'history'].join(', '),
      kept: 'Task and description',
      confirmLabel: 'Reset',
      cancelLabel: 'Keep Working',
    };
  }
  return {
    title: 'Move to Done?',
    deleted: files[0] ?? UNKNOWN_WORK,
    kept: 'Branch and history',
    confirmLabel: 'Move',
    cancelLabel: 'Cancel',
  };
}

const UNKNOWN_WORK = 'Any unsaved work';

/** "3 uncommitted files", or nothing for none. */
function counted(count: number, noun: string): string[] {
  return count > 0 ? [`${count} ${noun}${count === 1 ? '' : 's'}`] : [];
}
