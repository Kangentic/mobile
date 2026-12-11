import { useCallback, useEffect, useState } from 'react';
import { PULL_REQUEST_CHECKS_POLL_MS, type BoardTaskWire, type PullRequestChecksWire } from '@kangentic/protocol';
import { CapabilityError } from '@/channel';
import { readPullRequestChecks } from '@/connection/actions';
import { hasCheckablePullRequest } from '@/lib/pullRequestChecks';

export interface PullRequestChecks {
  /** Null before the first answer, and when the pull request's host lists none. */
  checks: PullRequestChecksWire | null;
  /** Reads again now (after a send). */
  refresh: () => void;
}

/**
 * The checks on a task's pull request (protocol 0.34.0), after the desktop's
 * `usePrChecks`. Read while `active` for a task with an open or draft pull
 * request, again when that request or its verdict changes, and every 30
 * seconds while a check is pending. A failed read keeps the last answer for
 * the same pull request.
 *
 * Unlike the desktop, a read that never got an answer (no connection, a
 * timeout) is tried again on the same 30 seconds: the phone's connection comes
 * and goes, and nothing else would ask. One the desktop refused is not.
 */
export function usePullRequestChecks(task: BoardTaskWire | null, projectId: string, active: boolean): PullRequestChecks {
  // Keyed by the pull request it is for, so another one's checks never show.
  const [answer, setAnswer] = useState<{ key: string; checks: PullRequestChecksWire | null } | null>(null);
  const [readCount, setReadCount] = useState(0);
  const taskId = task !== null && hasCheckablePullRequest(task) ? task.id : null;
  const answerKey = JSON.stringify([projectId, taskId, task?.pr_number ?? null]);
  const readKey = JSON.stringify([answerKey, task?.pr_state ?? null, task?.pr_merge_readiness ?? null]);

  useEffect(() => {
    if (!active || taskId === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = (): void => {
      timer = null;
      readPullRequestChecks({ taskId, projectId }).then(
        (checks) => {
          if (cancelled) return;
          setAnswer({ key: answerKey, checks });
          if (checks?.checks.some((check) => check.status === 'pending')) readLater();
        },
        (error: unknown) => {
          if (!cancelled && !(error instanceof CapabilityError)) readLater();
        },
      );
    };
    const readLater = (): void => {
      timer = setTimeout(read, PULL_REQUEST_CHECKS_POLL_MS);
    };
    read();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [active, taskId, projectId, answerKey, readKey, readCount]);

  const refresh = useCallback(() => setReadCount((count) => count + 1), []);
  return { checks: taskId !== null && answer?.key === answerKey ? answer.checks : null, refresh };
}
