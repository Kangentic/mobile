import { useCallback, useMemo } from 'react';
import { useRouter } from 'expo-router';
import type { BoardTaskWire } from '@kangentic/protocol';
import type { CardLinks } from '@/components/board/CardLinkRow';
import { httpsUrlOrNull } from '@/lib/httpsUrl';
import { openLink } from '@/lib/openLink';
import { openableArtifacts } from '@/lib/taskArtifacts';
import { issuePillLabel, openableIssues } from '@/lib/taskIssues';
import { reportHandledError } from '@/observability/crashReporting';
import { selectShowTaskArtifacts, selectShowTaskIssues, selectShowTaskPullRequests, useBoardStore } from '@/state/boardStore';
import { openArtifactLink } from '../artifacts/taskArtifactLinks';
import { openIssueLink } from '../issues/taskIssueLinks';

/**
 * The links a task's card draws (`CardLinkRow`), and where each one goes: the
 * pull request to the OS opener, one artifact or issue straight to its link,
 * several to the Artifacts or Issues sheet. Each kind follows the desktop's own
 * card switch (protocol 0.33.0's `showTaskPullRequests`, `showTaskArtifacts` and
 * `showTaskIssues`), from the task's own board. Null draws no row: nothing to
 * show, or an archived task, whose card is the desktop's compact Done card.
 *
 * The Agents feed and the Board draw the same links, as the desktop's board
 * card does (task #184, which overruled #180's "pull request only" for Agents
 * cards: the owner reads the phone's card against the desktop's board card, not
 * its Agent Monitor card). Issues arrive with protocol 0.35.0 (task #185); an
 * older desktop sends none, so its cards draw no issue pill.
 *
 * A link the OS refuses does nothing here, as on the completed task's strip: a
 * card has no error line, and the long-press hub's own rows have one.
 */
export function useCardLinks(task: BoardTaskWire, projectId: string): CardLinks | null {
  const router = useRouter();
  const showPullRequests = useBoardStore((state) => selectShowTaskPullRequests(state, projectId));
  const showArtifacts = useBoardStore((state) => selectShowTaskArtifacts(state, projectId));
  const showIssues = useBoardStore((state) => selectShowTaskIssues(state, projectId));
  const live = task.archived_at === null;

  const prUrl = httpsUrlOrNull(task.pr_url);
  const hasPullRequest = live && showPullRequests && (task.pr_number !== null || prUrl !== null);
  const artifactLinks = useMemo(() => (live && showArtifacts ? openableArtifacts(task.artifacts) : []), [live, showArtifacts, task.artifacts]);
  const issueLinks = useMemo(() => (live && showIssues ? openableIssues(task.issue_links) : []), [live, showIssues, task.issue_links]);

  const openPullRequest = useCallback(() => {
    if (prUrl !== null) openLink(prUrl, 'card-links');
  }, [prUrl]);

  const openArtifacts = useCallback(() => {
    if (artifactLinks.length > 1) {
      router.push({ pathname: '/task-artifacts', params: { taskId: task.id } });
      return;
    }
    const only = artifactLinks[0];
    if (only !== undefined) openArtifactLink(only).catch((error: unknown) => reportHandledError('task-artifact-open', error));
  }, [artifactLinks, router, task.id]);

  const openIssues = useCallback(() => {
    if (issueLinks.length > 1) {
      router.push({ pathname: '/task-issues', params: { taskId: task.id } });
      return;
    }
    const only = issueLinks[0];
    if (only !== undefined) openIssueLink(only).catch((error: unknown) => reportHandledError('task-issue-open', error));
  }, [issueLinks, router, task.id]);

  return useMemo(() => {
    if (!hasPullRequest && artifactLinks.length === 0 && issueLinks.length === 0) return null;
    const firstIssue = issueLinks[0];
    return {
      issues:
        firstIssue !== undefined
          ? {
              firstLabel: issuePillLabel(firstIssue),
              firstDisplayId: firstIssue.displayId,
              firstTitle: firstIssue.title,
              firstPlatformId: firstIssue.platformId,
              count: issueLinks.length,
              onOpen: openIssues,
            }
          : null,
      pullRequest: hasPullRequest ? { onOpen: prUrl === null ? null : openPullRequest } : null,
      artifacts:
        artifactLinks.length > 0
          ? { firstName: artifactLinks[0].name, firstPlatformId: artifactLinks[0].platformId, count: artifactLinks.length, onOpen: openArtifacts }
          : null,
    };
  }, [hasPullRequest, prUrl, artifactLinks, issueLinks, openPullRequest, openArtifacts, openIssues]);
}
