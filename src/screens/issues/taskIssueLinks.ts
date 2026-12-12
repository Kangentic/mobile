import { useMemo } from 'react';
import * as Linking from 'expo-linking';
import { findArchivedTaskById, findTaskById, useBoardStore } from '@/state/boardStore';
import { openableIssues, type TaskIssueLink } from '@/lib/taskIssues';

/**
 * A task's issue links (protocol 0.35.0), the ones the phone may open, from its
 * row wherever the phone holds it: a live board, or a project's archive.
 * Empty for a task with none, and from a desktop older than 0.35.0.
 *
 * Selects the stored arrays and derives from them: `findArchivedTaskById`
 * builds a fresh object per call, which as a selector would re-render forever.
 */
export function useTaskIssueLinks(taskId: string | null): TaskIssueLink[] {
  const liveIssues = useBoardStore((state) => (taskId !== null ? (findTaskById(state, taskId)?.task.issue_links ?? null) : null));
  const archivedByProjectId = useBoardStore((state) => state.archivedByProjectId);
  const archivedIssues = useMemo(
    () => (taskId !== null && liveIssues === null ? (findArchivedTaskById({ archivedByProjectId }, taskId)?.task.issue_links ?? null) : null),
    [archivedByProjectId, taskId, liveIssues],
  );
  return useMemo(() => openableIssues(liveIssues ?? archivedIssues), [liveIssues, archivedIssues]);
}

/**
 * Opens an issue in the OS handler, as an artifact and the PR row do:
 * `Linking.openURL`, so a github.com or linear.app issue can open in its own app
 * through Universal Links / App Links. The link has already passed
 * `httpsUrlOrNull` (`openableIssues`). Rejects when the OS refuses it, so a
 * surface with an error line can say so.
 */
export function openIssueLink(link: TaskIssueLink): Promise<void> {
  return Linking.openURL(link.url).then(() => undefined);
}
