/**
 * The phone's port of the desktop's artifact platform rule (kangentic #1056),
 * which picks the logo a link wears (task #184, decision A1). The samples and
 * the near misses are the desktop's own `tests/unit/artifact-platforms.test.ts`,
 * so a platform added to the table without a real-shaped link fails here as it
 * fails there.
 *
 * The phone reads a link by string, never with `new URL()`, because Hermes
 * ships a partial URL implementation. Vitest runs on Node's full one, so the
 * last block takes `URL` away to prove the rule never reaches for it.
 *
 * Every link goes through `openableArtifacts`, the path the app runs: the https
 * gate and the host read first, then the platform rule.
 *
 * Mutations seen failing: the Figma path pattern loosened to any path (the
 * pricing near miss), the `*.` rule matching the bare domain (the framer.app
 * near miss), the `*.` rule dropping its dot (the evilframer.app near miss),
 * the plain-host guard removed (the invalid-port host), and `httpsLinkParts`
 * rewritten on `new URL` (the Hermes block).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardTaskArtifactWire } from '@kangentic/protocol';
import { ARTIFACT_PLATFORMS, httpsLinkParts } from '../../src/lib/artifactPlatforms';
import { ARTIFACT_PLATFORM_MARKS } from '../../src/lib/artifactPlatformMarks';
import { openableArtifacts } from '../../src/lib/taskArtifacts';

/** The platform a task's one link wears, or null when it wears none or is not shown at all. */
function platformIdOf(link: string): string | null {
  const artifact: BoardTaskArtifactWire = { url: link, name: 'Link' };
  return openableArtifacts([artifact])[0]?.platformId ?? null;
}

const NOTION_ID = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d';
const WHIMSICAL_ID = 'Ab12Cd34Ef56Gh78Ij90Kl';

/** One real-shaped link per platform id, the desktop's samples. */
const SAMPLE_LINKS: Record<string, string> = {
  figma: 'https://www.figma.com/design/AbC123xyz/My-File?node-id=1-2',
  penpot: 'https://design.penpot.app/#/view?file-id=abc',
  sketch: 'https://sketch.com/s/abc-123',
  framer: 'https://framer.com/projects/Site--abc123',
  zeplin: 'https://app.zeplin.io/project/abc123',
  canva: 'https://www.canva.com/design/DAF123abc/view',
  uxpin: 'https://preview.uxpin.com/abc123',
  axure: 'https://abc123.axshare.com/',
  protopie: 'https://cloud.protopie.io/p/abc123',
  balsamiq: 'https://balsamiq.cloud/abc/def',
  uizard: 'https://app.uizard.io/p/abc123',
  stitch: 'https://stitch.withgoogle.com/projects/123456',
  adobexd: 'https://xd.adobe.com/view/abc-123/',
  claude: 'https://claude.ai/public/artifacts/abc-123',
  chatgpt: 'https://chatgpt.com/canvas/shared/abc123',
  gemini: 'https://gemini.google.com/share/abc123',
  v0: 'https://v0.app/chat/abc123',
  lovable: 'https://lovable.dev/projects/abc-123',
  bolt: 'https://bolt.new/~/abc-123',
  miro: 'https://miro.com/app/board/uXjVabc123=/',
  excalidraw: 'https://excalidraw.com/#json=abc123,def456',
  tldraw: 'https://www.tldraw.com/s/v2_abc123',
  whimsical: `https://whimsical.com/launch-flow-${WHIMSICAL_ID}`,
  lucid: 'https://lucid.app/lucidchart/abc-123/edit',
  drawio: 'https://app.diagrams.net/#Gabc123',
  mermaid: 'https://mermaid.live/edit#pako:abc123',
  googledocs: 'https://docs.google.com/document/d/1xR4abc/edit',
  googleslides: 'https://docs.google.com/presentation/d/1xR4abc/edit',
  googlesheets: 'https://docs.google.com/spreadsheets/d/1xR4abc/edit',
  googleforms: 'https://docs.google.com/forms/d/1xR4abc/edit',
  googledrive: 'https://drive.google.com/file/d/1xR4abc/view',
  notion: `https://www.notion.so/Launch-plan-${NOTION_ID}`,
  confluence: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/123456',
  outline: 'https://acme.getoutline.com/doc/launch-plan-CB6Ipl9Cdc',
  microsoft365: 'https://contoso.sharepoint.com/:w:/s/team/abc123',
  loom: 'https://www.loom.com/share/abc123',
  youtube: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  substack: 'https://on.substack.com/p/substack-seo-guide',
  coda: 'https://coda.io/d/My-Doc_dabc123',
  obsidian: 'https://publish.obsidian.md/team-notes/Launch+plan',
  storybook: 'https://main--abc123.chromatic.com/',
  zeroheight: 'https://zeroheight.com/abc123/v/1',
  github: 'https://github.com/owner/repo/issues/3',
  azuredevops: 'https://dev.azure.com/org/project/_workitems/edit/12',
  jira: 'https://acme.atlassian.net/browse/ENG-12',
  linear: 'https://linear.app/acme/issue/ENG-1',
  trello: 'https://trello.com/c/Xk92LmQa/138-invite-emails',
  gitlab: 'https://gitlab.com/acme/web/-/work_items/214',
  bitbucket: 'https://bitbucket.org/acme/web/pull-requests/12',
};

describe('the platform a link wears', () => {
  it('has a sample link for every platform, and none for a platform that is gone', () => {
    const ids = ARTIFACT_PLATFORMS.map((platform) => platform.id).sort();
    expect(Object.keys(SAMPLE_LINKS).sort()).toEqual(ids);
  });

  it.each(Object.entries(SAMPLE_LINKS))('recognises a %s link as that platform', (id, link) => {
    expect(platformIdOf(link)).toBe(id);
  });

  it.each([
    ['a Figma marketing page', 'https://www.figma.com/pricing'],
    ['a Figma pricing sub-page', 'https://www.figma.com/pricing/enterprise'],
    ['a Figma community plugin', 'https://www.figma.com/community/plugin/123456/Name'],
    ['the Google Docs root', 'https://docs.google.com/'],
    ['a YouTube channel handle', 'https://www.youtube.com/@acme'],
    ['a YouTube channel id', 'https://www.youtube.com/channel/UCabc123'],
    ['a path that only starts like a YouTube watch page', 'https://www.youtube.com/watchlist'],
    ['a YouTube search', 'https://www.youtube.com/results?search_query=kanban'],
    ['a youtu.be link with a too-short video id', 'https://youtu.be/abc'],
    ['a GitHub release list, not a tag', 'https://github.com/owner/repo/releases'],
    ['a bare GitHub repository root', 'https://github.com/owner/repo'],
    ['a GitHub marketing page', 'https://github.com/features/actions'],
    ['the bare GitHub Pages domain', 'https://github.io/'],
    ['a Substack publication home page', 'https://acme.substack.com/'],
    ['an Outline doc path with no 10-character id', 'https://acme.getoutline.com/doc/launch-plan-abc'],
    ['Excalidraw with no drawing in the fragment', 'https://excalidraw.com/'],
    ['a host that only ends like Figma', 'https://notfigma.com/design/abc123/x'],
    ['the bare domain of a wildcard pattern', 'https://framer.app/'],
    ['a host that only ends like a wildcard domain', 'https://evilframer.app/'],
    ['a host that only ends like GitHub Pages', 'https://notgithub.io/x'],
    ['a non-http link', 'ftp://www.figma.com/design/AbC123xyz/x'],
    ['not a link', 'figma design file'],
    // The desktop recognises http too; the phone opens only https, so it draws no logo for one.
    ['an http link', 'http://www.figma.com/design/AbC123xyz/x'],
  ])('does not recognise %s', (_label, link) => {
    expect(platformIdOf(link)).toBeNull();
  });

  it.each([
    ['youtube', 'a share link', 'https://youtu.be/dQw4w9WgXcQ'],
    ['youtube', 'a playlist', 'https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI'],
    ['substack', 'an app share link', 'https://open.substack.com/pub/on/p/substack-seo-guide'],
    ['outline', 'a document being edited', 'https://acme.getoutline.com/doc/launch-plan-CB6Ipl9Cdc/edit'],
    ['github', 'a pull request', 'https://github.com/owner/repo/pull/3'],
    ['github', 'a file', 'https://github.com/github/codeql/blob/main/README.md'],
    ['github', 'a gist', 'https://gist.github.com/octocat/6cad326836d38bd3a7ae'],
    ['github', 'a Pages site', 'https://acme.github.io/docs/'],
    ['claude', 'an artifact', 'https://claude.ai/artifact/0f3c2a'],
  ])('recognises a %s link: %s', (id, _shape, link) => {
    expect(platformIdOf(link)).toBe(id);
  });

  it('matches a wildcard pattern on a real subdomain', () => {
    expect(platformIdOf('https://my-site.framer.app/')).toBe('framer');
  });

  it('ignores host case, www and a port', () => {
    expect(platformIdOf('https://WWW.Figma.com/design/AbC123xyz/x')).toBe('figma');
    expect(platformIdOf('https://www.figma.com:443/design/AbC123xyz/x')).toBe('figma');
  });

  // The logo is drawn on the strength of the host, so a link an opener could
  // send somewhere else draws none (WHATWG reads `\` as `/`: Chrome opens
  // evil.example while a string split reads figma.com).
  it('draws no logo for a link whose authority an opener could read as another host', () => {
    expect(platformIdOf('https://evil.example\\@www.figma.com/design/AbC123xyz/x')).toBeNull();
    expect(platformIdOf('https://user@www.figma.com/design/AbC123xyz/x')).toBeNull();
  });

  // The desktop's `new URL()` refuses these (an invalid port, a `%2f` that
  // decodes to a forbidden `/`), so its card draws no logo; a string split
  // keeps the text in the host, where `*.figma.site` would match it. The link
  // itself still shows, with the plain link icon.
  it('draws no logo for a host the desktop would refuse, and still shows the link', () => {
    const [link] = openableArtifacts([{ url: 'https://evil.example:1.figma.site/x', name: 'Design' }]);
    expect(link?.host).toBe('evil.example:1.figma.site');
    expect(link?.platformId).toBeNull();
    expect(platformIdOf('https://evil%2f.figma.site/x')).toBeNull();
  });
});

describe('httpsLinkParts', () => {
  it('reads the host, the path and the fragment as URL does', () => {
    expect(httpsLinkParts('https://WWW.Example.com:8443/a/b?q=1#frag')).toEqual({ host: 'example.com', path: '/a/b', hash: '#frag' });
    expect(httpsLinkParts('https://example.com')).toEqual({ host: 'example.com', path: '/', hash: '' });
    expect(httpsLinkParts('https://example.com?q=1')).toEqual({ host: 'example.com', path: '/', hash: '' });
    expect(httpsLinkParts('https://example.com/#')).toEqual({ host: 'example.com', path: '/', hash: '' });
    expect(httpsLinkParts('https://excalidraw.com/#json=a?b')).toEqual({ host: 'excalidraw.com', path: '/', hash: '#json=a?b' });
  });

  it('gives nothing for a link with no host', () => {
    expect(httpsLinkParts('https:///path')).toBeNull();
    expect(httpsLinkParts('https://:8443/x')).toBeNull();
  });
});

describe('the logos', () => {
  it('has a logo only for a platform in the table', () => {
    const ids = new Set(ARTIFACT_PLATFORMS.map((platform) => platform.id));
    expect(Object.keys(ARTIFACT_PLATFORM_MARKS).filter((id) => !ids.has(id))).toEqual([]);
  });

  it('gives every logo a view box and at least one path', () => {
    for (const mark of Object.values(ARTIFACT_PLATFORM_MARKS)) {
      expect(mark.viewBox).toMatch(/^\d+ \d+ \d+ \d+$/);
      expect(mark.paths.length).toBeGreaterThan(0);
    }
  });
});

/**
 * Hermes' URL is partial, and Node's is whole, so a rule that called
 * `new URL()` would pass every test above and fail on a phone. This takes URL
 * away for the length of the block.
 */
describe('without URL, as on Hermes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('still recognises a link by its path and by its fragment', () => {
    vi.stubGlobal(
      'URL',
      class {
        constructor() {
          throw new Error('URL is not available on Hermes');
        }
      },
    );
    expect(platformIdOf(SAMPLE_LINKS.figma)).toBe('figma');
    expect(platformIdOf(SAMPLE_LINKS.excalidraw)).toBe('excalidraw');
    expect(httpsLinkParts('https://example.com/a#b')).toEqual({ host: 'example.com', path: '/a', hash: '#b' });
  });
});
