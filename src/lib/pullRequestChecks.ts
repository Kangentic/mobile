import type { BoardTaskWire, PullRequestChecksWire } from '@kangentic/protocol';

/** The fields of a task's row that say what its pull request needs. */
export type PullRequestRow = Pick<BoardTaskWire, 'pr_url' | 'pr_number' | 'pr_state' | 'pr_merge_readiness'>;

/** Whether a task's pull request can have checks worth reading: linked, numbered, open or draft (the desktop's `taskHasCheckablePr`). */
export function hasCheckablePullRequest(task: PullRequestRow): boolean {
  return Boolean(task.pr_url) && task.pr_number !== null && (task.pr_state === 'open' || task.pr_state === 'draft');
}

/** Whether the pull request conflicts with its base branch. A verdict left on one that has closed or merged does not count. */
export function pullRequestConflicts(task: PullRequestRow): boolean {
  return hasCheckablePullRequest(task) && task.pr_merge_readiness === 'conflicting';
}

/** How many problems on the pull request an agent could fix: each failed check, plus a conflict (the desktop's `prFixCount`). */
export function pullRequestProblemCount(task: PullRequestRow, checks: PullRequestChecksWire | null): number {
  if (!hasCheckablePullRequest(task)) return 0;
  const failedCount = checks?.checks.filter((check) => check.status === 'failed').length ?? 0;
  return failedCount + (pullRequestConflicts(task) ? 1 : 0);
}

export interface ChecksProgress {
  passed: number;
  /** Skipped checks count in neither number. */
  total: number;
  pending: boolean;
}

/** The section header's "9/12", or null when there is nothing to count. */
export function checksProgress(checks: PullRequestChecksWire | null): ChecksProgress | null {
  const counted = checks?.checks.filter((check) => check.status !== 'skipped') ?? [];
  if (counted.length === 0) return null;
  return {
    passed: counted.filter((check) => check.status === 'passed').length,
    total: counted.length,
    pending: counted.some((check) => check.status === 'pending'),
  };
}
