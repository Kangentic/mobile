import { describe, expect, it } from 'vitest';
import { BOARD_TASK_ISSUE_LINKS_WIRE_MAX, type BoardTaskIssueLinkWire } from '@kangentic/protocol';
import { ARTIFACT_PLATFORMS } from '../../src/lib/artifactPlatforms';
import { ARTIFACT_NAME_MAX_LENGTH } from '../../src/lib/taskArtifacts';
import { ISSUE_DISPLAY_ID_MAX_LENGTH, ISSUE_TRACKER_IDS, issueIdsCaption, issuePillLabel, openableIssues } from '../../src/lib/taskIssues';

function issue(overrides: Partial<BoardTaskIssueLinkWire> = {}): BoardTaskIssueLinkWire {
  return { url: 'https://github.com/acme/app/issues/212', tracker: 'github', display_id: '#212', title: 'Sign-in drops the return path', ...overrides };
}

describe('openableIssues', () => {
  // A desktop older than protocol 0.35.0 sends no `issue_links`, and the parser
  // reads that as null: its cards draw no issue pill.
  it('reads absent as none', () => {
    expect(openableIssues(null)).toEqual([]);
    expect(openableIssues(undefined)).toEqual([]);
  });

  it('drops anything that is not a usable https link', () => {
    const links = openableIssues([
      issue({ url: 'http://github.com/acme/app/issues/1', display_id: '#1' }),
      issue({ url: 'javascript:alert(1)', display_id: '#2' }),
      issue({ url: 'https://', display_id: '#3' }),
      issue({ url: 'https://github.com/acme/app/issues/4', display_id: '#4' }),
    ]);
    expect(links.map((link) => link.displayId)).toEqual(['#4']);
  });

  // The same authority checks an artifact gets: an opener could read each of
  // these as a different host from the one the logo and the sheet imply.
  it('drops a link whose authority an opener could read as another host', () => {
    const links = openableIssues([
      issue({ url: 'https://evil.example\\@github.com/acme/app/issues/1' }),
      issue({ url: 'https://user:pw@github.com/acme/app/issues/1' }),
      issue({ url: 'https://git hub.com/acme/app/issues/1' }),
    ]);
    expect(links).toEqual([]);
  });

  it('keeps the desktop order, so the first is the pill\'s', () => {
    const links = openableIssues([issue({ display_id: '#2' }), issue({ display_id: '#1' })]);
    expect(links.map((link) => link.displayId)).toEqual(['#2', '#1']);
  });

  it('keeps at most the protocol limit of issues, in order', () => {
    const many = Array.from({ length: BOARD_TASK_ISSUE_LINKS_WIRE_MAX + 5 }, (_, index) =>
      issue({ url: `https://github.com/acme/app/issues/${index}`, display_id: `#${index}` }),
    );
    const links = openableIssues(many);
    expect(links).toHaveLength(BOARD_TASK_ISSUE_LINKS_WIRE_MAX);
    expect(links[BOARD_TASK_ISSUE_LINKS_WIRE_MAX - 1].displayId).toBe(`#${BOARD_TASK_ISSUE_LINKS_WIRE_MAX - 1}`);
  });

  // The desktop's pill reads `title || display_id`: no title yet, or a blank one.
  it('reads a missing or blank title as none', () => {
    const links = openableIssues([issue({ title: null }), issue({ title: '   ' }), issue({ title: '  Spaced  ' })]);
    expect(links.map((link) => link.title)).toEqual([null, null, 'Spaced']);
  });

  it('falls back to the host for a blank display id, so a pill is never empty', () => {
    expect(openableIssues([issue({ display_id: '  ', title: null })])[0].displayId).toBe('github.com');
  });

  it('caps the display id and the title', () => {
    const [link] = openableIssues([issue({ display_id: '#'.repeat(ISSUE_DISPLAY_ID_MAX_LENGTH + 10), title: 't'.repeat(ARTIFACT_NAME_MAX_LENGTH + 10) })]);
    expect(link.displayId).toHaveLength(ISSUE_DISPLAY_ID_MAX_LENGTH);
    expect(link.title).toHaveLength(ARTIFACT_NAME_MAX_LENGTH);
  });

  // A pull request in another repository rides as an issue link (kangentic
  // #1369), its id already in its site's own form. The phone never rebuilds it.
  it('draws a cross-repository pull request\'s id as the desktop formats it', () => {
    const links = openableIssues([
      issue({ url: 'https://gitlab.com/acme/app/-/merge_requests/12', tracker: 'gitlab', display_id: '!12', title: null }),
      issue({ url: 'https://dev.azure.com/acme/app/_git/app/pullrequest/12', tracker: 'azuredevops', display_id: '!12', title: null }),
      issue({ url: 'https://bitbucket.org/acme/app/pull-requests/12', tracker: 'bitbucket', display_id: '#12', title: null }),
      issue({ url: 'https://github.com/acme/other/pull/12', tracker: 'github', display_id: '#12', title: null }),
    ]);
    expect(links.map(issuePillLabel)).toEqual(['!12', '!12', '#12', '#12']);
  });

  // Decision A1: the tracker names the logo. Mutations seen failing: an `in`
  // check on a plain object let `constructor` and `__proto__` through, and so
  // does returning the tracker unchecked from trackerPlatformId.
  it('names each known tracker\'s platform, and none for any other value', () => {
    const links = openableIssues([
      issue({ tracker: 'github' }),
      issue({ tracker: 'linear' }),
      issue({ tracker: 'constructor' }),
      issue({ tracker: '__proto__' }),
      issue({ tracker: 'figmaa' }),
    ]);
    expect(links.map((link) => link.platformId)).toEqual(['github', 'linear', null, null, null]);
  });

  it('knows every tracker the protocol names, each a platform the phone ports', () => {
    expect([...ISSUE_TRACKER_IDS].sort()).toEqual(['azuredevops', 'bitbucket', 'github', 'gitlab', 'jira', 'linear', 'trello']);
    const platformIds = new Set(ARTIFACT_PLATFORMS.map((platform) => platform.id));
    for (const tracker of ISSUE_TRACKER_IDS) expect(platformIds.has(tracker), tracker).toBe(true);
  });
});

describe('issuePillLabel', () => {
  it('is the title, else the display id', () => {
    const [titled, untitled] = openableIssues([issue(), issue({ title: null })]);
    expect(issuePillLabel(titled)).toBe('Sign-in drops the return path');
    expect(issuePillLabel(untitled)).toBe('#212');
  });
});

describe('issueIdsCaption', () => {
  it('joins the display ids with a comma and space', () => {
    const links = openableIssues([issue(), issue({ url: 'https://linear.app/acme/issue/ENG-48/x', tracker: 'linear', display_id: 'ENG-48' })]);
    expect(issueIdsCaption(links)).toBe('#212, ENG-48');
  });
});
