import { BOARD_TASK_ISSUE_LINKS_WIRE_MAX, type BoardTaskIssueLinkWire } from '@kangentic/protocol';
import { httpsLinkParts } from './artifactPlatforms';
import { httpsUrlOrNull } from './httpsUrl';
import { ARTIFACT_NAME_MAX_LENGTH } from './taskArtifacts';

/**
 * The longest display id drawn. The tracker's own id (`#1089`, `ENG-12`, `!12`)
 * is peer-supplied text, so it is capped here as an artifact's name is, and the
 * row's single line truncates what is left.
 */
export const ISSUE_DISPLAY_ID_MAX_LENGTH = 64;

/**
 * The trackers the desktop names an issue's tracker by (protocol 0.35.0's
 * `BoardTaskIssueLinkWire.tracker`). Each name is also the id of its platform
 * in `artifactPlatforms.ts`, and so the key of its logo. Azure DevOps has no
 * logo and draws the plain link icon, as on the desktop.
 *
 * A closed set: the wire's string is untrusted, and only a member reaches the
 * logo, so `constructor` or `__proto__` never indexes the marks table, which
 * would hand the logo an inherited value and throw in render.
 * `ArtifactPlatformLogo` checks own keys as well, as a second layer.
 */
export const ISSUE_TRACKER_IDS: ReadonlySet<string> = new Set(['github', 'gitlab', 'jira', 'linear', 'azuredevops', 'bitbucket', 'trello']);

function trackerPlatformId(tracker: string): string | null {
  return ISSUE_TRACKER_IDS.has(tracker) ? tracker : null;
}

/** One of a task's issue links as the phone draws it: an https link, its tracker's id and title, and the tracker's logo. */
export interface TaskIssueLink {
  url: string;
  /**
   * The tracker's own id, as the desktop formats it: `#212`, `ENG-48`, and for a
   * pull request from another repository `#12` (GitHub, Bitbucket) or `!12`
   * (GitLab, Azure DevOps). Drawn verbatim, never rebuilt here. A blank one
   * reads as the link's host, without `www.`, so a pill is never empty.
   */
  displayId: string;
  /** The issue's title, or null while the desktop could not reach the tracker. */
  title: string | null;
  /** The tracker's platform id, for its logo (decision A1). Null for a tracker the phone does not know. */
  platformId: string | null;
}

/**
 * A task's issue links that the phone may open (protocol 0.35.0), in the
 * desktop card's order, so the first is the one on the pill. Only https links
 * whose host can be shown truthfully, the same checks `openableArtifacts` makes,
 * and at most `BOARD_TASK_ISSUE_LINKS_WIRE_MAX`, which the parser does not
 * enforce. Null or absent on the row (a desktop older than 0.35.0) reads as
 * none, so its card draws no issue pill.
 */
export function openableIssues(links: readonly BoardTaskIssueLinkWire[] | null | undefined): TaskIssueLink[] {
  if (!links) return [];
  return links.slice(0, BOARD_TASK_ISSUE_LINKS_WIRE_MAX).flatMap((link): TaskIssueLink[] => {
    const url = httpsUrlOrNull(link.url);
    if (url === null) return [];
    const parts = httpsLinkParts(url);
    if (parts === null) return [];
    const trimmedId = link.display_id.trim();
    const trimmedTitle = link.title?.trim() ?? '';
    return [
      {
        url,
        displayId: (trimmedId.length > 0 ? trimmedId : parts.host).slice(0, ISSUE_DISPLAY_ID_MAX_LENGTH),
        title: trimmedTitle.length > 0 ? trimmedTitle.slice(0, ARTIFACT_NAME_MAX_LENGTH) : null,
        platformId: trackerPlatformId(link.tracker),
      },
    ];
  });
}

/** What the card's issue pill names: the title, else the display id, as the desktop's `title || display_id`. */
export function issuePillLabel(link: TaskIssueLink): string {
  return link.title ?? link.displayId;
}

/** The several-issues menu row's caption: every display id, comma separated, for its one truncating line. */
export function issueIdsCaption(links: readonly TaskIssueLink[]): string {
  return links.map((link) => link.displayId).join(', ');
}
