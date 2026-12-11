import { useCallback, useMemo } from 'react';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import type { BoardTaskWire } from '@kangentic/protocol';
import type { CardLinks } from '@/components/board/CardLinkRow';
import { httpsUrlOrNull } from '@/lib/httpsUrl';
import { openableArtifacts } from '@/lib/taskArtifacts';
import { reportHandledError } from '@/observability/crashReporting';
import { selectShowTaskArtifacts, selectShowTaskPullRequests, useBoardStore } from '@/state/boardStore';
import { openArtifactLink } from '../artifacts/taskArtifactLinks';

/**
 * The links a task's card draws (`CardLinkRow`), and where each one goes: the
 * pull request to the OS opener, one artifact straight to its link, several to
 * the Artifacts sheet. Each kind follows the desktop's own card switch (protocol
 * 0.29.0's `showTaskPullRequests` and `showTaskArtifacts`), from the task's own
 * board. Null draws no row: nothing to show, or an archived task, whose card is
 * the desktop's compact Done card.
 *
 * `artifacts: false` leaves the artifacts off, as the desktop's Agent Monitor
 * card does, whose one link is the pull request.
 *
 * A link the OS refuses does nothing here, as on the completed task's strip: a
 * card has no error line, and the long-press hub's own rows have one.
 */
export function useCardLinks(task: BoardTaskWire, projectId: string, { artifacts: withArtifacts }: { artifacts: boolean }): CardLinks | null {
  const router = useRouter();
  const showPullRequests = useBoardStore((state) => selectShowTaskPullRequests(state, projectId));
  const showArtifacts = useBoardStore((state) => selectShowTaskArtifacts(state, projectId));
  const live = task.archived_at === null;

  const prUrl = httpsUrlOrNull(task.pr_url);
  const hasPullRequest = live && showPullRequests && (task.pr_number !== null || prUrl !== null);
  const artifactLinks = useMemo(
    () => (live && withArtifacts && showArtifacts ? openableArtifacts(task.artifacts) : []),
    [live, withArtifacts, showArtifacts, task.artifacts],
  );

  const openPullRequest = useCallback(() => {
    if (prUrl === null) return;
    void Linking.openURL(prUrl).catch((error: unknown) => {
      if (__DEV__) console.warn('[card-links] could not open the pull request:', error);
    });
  }, [prUrl]);

  const openArtifacts = useCallback(() => {
    if (artifactLinks.length > 1) {
      router.push({ pathname: '/task-artifacts', params: { taskId: task.id } });
      return;
    }
    const only = artifactLinks[0];
    if (only !== undefined) openArtifactLink(only).catch((error: unknown) => reportHandledError('task-artifact-open', error));
  }, [artifactLinks, router, task.id]);

  return useMemo(() => {
    if (!hasPullRequest && artifactLinks.length === 0) return null;
    return {
      pullRequest: hasPullRequest ? { onOpen: prUrl === null ? null : openPullRequest } : null,
      artifacts: artifactLinks.length > 0 ? { firstName: artifactLinks[0].name, count: artifactLinks.length, onOpen: openArtifacts } : null,
    };
  }, [hasPullRequest, prUrl, artifactLinks, openPullRequest, openArtifacts]);
}
