/**
 * The tools Kangentic recognises a link as living in (kangentic #1056), so a
 * card, the Artifacts sheet and the card's menu can draw the tool's logo where
 * they would draw a plain link icon (task #184, decision A1). A port of the
 * desktop's `src/shared/artifacts/artifact-platforms.ts`, which is the source
 * of truth: a platform is added there first and copied here, never invented
 * here, and each pattern below is the desktop's own, character for character.
 *
 * What a logo needs comes over: each platform's id (the key of its mark in
 * `artifactPlatformMarks.ts`) and its link patterns. Each platform's name comes
 * too, though nothing on the phone reads it yet, so an entry here reads as the
 * desktop's does, less the fields left behind below. The desktop already sends
 * each artifact's name, so its name readers stay behind, and the phone detects
 * nothing, so its detection rules do too. The trackers come over whole, because
 * a task's issue links name their tracker by these same ids.
 *
 * Matching reads the link by string, never with `new URL()`: Hermes ships a
 * partial URL implementation, which is why `httpsUrlOrNull` compares a prefix
 * and `httpsLinkParts` below splits the link itself.
 */

export interface ArtifactLinkPattern {
  /** The host, without `www.`. A leading `*.` matches any subdomain (and not the bare domain). */
  host: string;
  /** Tested against the link's path. Absent: any path. */
  path?: RegExp;
  /** Tested against the link's fragment, `#` included. Absent: any fragment. */
  hash?: RegExp;
}

export interface ArtifactPlatform {
  /** Stable id, the desktop's. Also the key of the platform's logo. */
  id: string;
  /** The product's name, as its maker writes it. */
  name: string;
  patterns: readonly ArtifactLinkPattern[];
}

/** A YouTube video, Short, live stream, embed or playlist, on the desktop and the mobile host alike. */
const YOUTUBE_PATH = /^\/(watch$|playlist$|(shorts|live|embed)\/[\w-]+)/;

export const ARTIFACT_PLATFORMS: readonly ArtifactPlatform[] = [
  // Design and prototyping
  {
    id: 'figma',
    name: 'Figma',
    // Any path word followed by a file key. A key holds a capital or a digit; a
    // second word of plain lowercase letters is one of Figma's own pages.
    patterns: [{ host: 'figma.com', path: /^\/[a-z]+\/(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{6,}/ }, { host: '*.figma.site' }],
  },
  { id: 'penpot', name: 'Penpot', patterns: [{ host: 'design.penpot.app', hash: /^#\/(view|workspace)/ }] },
  { id: 'sketch', name: 'Sketch', patterns: [{ host: 'sketch.com', path: /^\/(s|preview)\// }] },
  {
    id: 'framer',
    name: 'Framer',
    patterns: [{ host: 'framer.com', path: /^\/(projects|share)\// }, { host: '*.framer.app' }, { host: '*.framer.website' }],
  },
  {
    id: 'zeplin',
    name: 'Zeplin',
    patterns: [{ host: 'app.zeplin.io', path: /^\/(project|styleguide)\// }, { host: 'zpl.io', path: /^\/\w+/ }],
  },
  {
    id: 'canva',
    name: 'Canva',
    patterns: [{ host: 'canva.com', path: /^\/design\/[^/]+/ }, { host: 'canva.link', path: /^\/\w+/ }],
  },
  { id: 'uxpin', name: 'UXPin', patterns: [{ host: 'preview.uxpin.com', path: /^\/\w+/ }] },
  { id: 'axure', name: 'Axure', patterns: [{ host: '*.axshare.com' }, { host: 'app.axure.cloud', path: /^\/\w+/ }] },
  { id: 'protopie', name: 'ProtoPie', patterns: [{ host: 'cloud.protopie.io', path: /^\/p\// }] },
  { id: 'balsamiq', name: 'Balsamiq', patterns: [{ host: 'balsamiq.cloud', path: /^\/\w+/ }] },
  { id: 'uizard', name: 'Uizard', patterns: [{ host: 'app.uizard.io', path: /^\/p\// }] },
  { id: 'stitch', name: 'Stitch', patterns: [{ host: 'stitch.withgoogle.com', path: /^\/(projects|preview)\// }] },
  { id: 'adobexd', name: 'Adobe XD', patterns: [{ host: 'xd.adobe.com', path: /^\/view\// }] },

  // Made by an AI tool
  {
    id: 'claude',
    name: 'Claude',
    patterns: [
      { host: 'claude.ai', path: /^\/(artifact|public\/artifacts|code\/artifact)\// },
      // The old artifact host. It redirects, and links to it are still around.
      { host: 'claude.site', path: /^\/artifacts\// },
    ],
  },
  { id: 'chatgpt', name: 'ChatGPT', patterns: [{ host: 'chatgpt.com', path: /^\/canvas\/shared\// }] },
  {
    id: 'gemini',
    name: 'Gemini',
    patterns: [{ host: 'g.co', path: /^\/gemini\/share\// }, { host: 'gemini.google.com', path: /^\/share\// }],
  },
  { id: 'v0', name: 'v0', patterns: [{ host: 'v0.app', path: /^\/chat\// }, { host: 'v0.dev', path: /^\/(chat|t)\// }] },
  { id: 'lovable', name: 'Lovable', patterns: [{ host: 'lovable.dev', path: /^\/projects\// }, { host: '*.lovable.app' }] },
  { id: 'bolt', name: 'Bolt', patterns: [{ host: 'bolt.new', path: /^\/~\// }, { host: '*.bolt.host' }] },

  // Whiteboards and diagrams
  { id: 'miro', name: 'Miro', patterns: [{ host: 'miro.com', path: /^\/app\/(board|live-embed)\// }] },
  {
    id: 'excalidraw',
    name: 'Excalidraw',
    // The drawing, or its key, is in the fragment.
    patterns: [{ host: 'excalidraw.com', hash: /^#(json|room)=/ }, { host: 'link.excalidraw.com', path: /^\/p\/readonly\// }],
  },
  { id: 'tldraw', name: 'tldraw', patterns: [{ host: 'tldraw.com', path: /^\/(f|p|r|ro|v|s)\// }] },
  { id: 'whimsical', name: 'Whimsical', patterns: [{ host: 'whimsical.com', path: /-[A-Za-z0-9]{22}$/ }] },
  {
    id: 'lucid',
    name: 'Lucid',
    patterns: [
      { host: 'lucid.app', path: /^\/(lucidchart|publicSegments)\// },
      { host: 'lucidchart.com', path: /^\/(documents|lucidchart|publicSegments)\// },
    ],
  },
  {
    id: 'drawio',
    name: 'draw.io',
    // The fragment names where the diagram lives (Google Drive, OneDrive, GitHub, a URL, ...).
    patterns: [{ host: 'app.diagrams.net', hash: /^#[GWHAUR]/ }, { host: 'app.draw.io', hash: /^#[GWHAUR]/ }, { host: 'viewer.diagrams.net' }],
  },
  { id: 'mermaid', name: 'Mermaid', patterns: [{ host: 'mermaid.live', path: /^\/(edit|view)/, hash: /^#(pako|base64):/ }] },

  // Documents and wikis
  { id: 'googledocs', name: 'Google Docs', patterns: [{ host: 'docs.google.com', path: /^\/document\/d\// }] },
  { id: 'googleslides', name: 'Google Slides', patterns: [{ host: 'docs.google.com', path: /^\/presentation\/d\// }] },
  { id: 'googlesheets', name: 'Google Sheets', patterns: [{ host: 'docs.google.com', path: /^\/spreadsheets\/d\// }] },
  { id: 'googleforms', name: 'Google Forms', patterns: [{ host: 'docs.google.com', path: /^\/forms\/d\// }] },
  { id: 'googledrive', name: 'Google Drive', patterns: [{ host: 'drive.google.com', path: /^\/file\/d\// }] },
  {
    id: 'notion',
    name: 'Notion',
    patterns: [{ host: 'app.notion.com', path: /^\/p\// }, { host: 'notion.so', path: /^\/.+/ }, { host: '*.notion.site', path: /^\/.+/ }],
  },
  { id: 'confluence', name: 'Confluence', patterns: [{ host: '*.atlassian.net', path: /^\/wiki\// }] },
  {
    id: 'outline',
    name: 'Outline',
    patterns: [
      { host: '*.getoutline.com', path: /^\/doc\/[^/]*-[A-Za-z0-9]{10}(?:\/|$)/ },
      { host: '*.getoutline.com', path: /^\/s\/[^/]+/ },
    ],
  },
  {
    id: 'microsoft365',
    name: 'Microsoft 365',
    // Word, Excel, PowerPoint, PDF and folder share links.
    patterns: [{ host: '*.sharepoint.com', path: /^\/:[wxpbf]:\// }, { host: '1drv.ms', path: /^\/\w/ }],
  },
  { id: 'loom', name: 'Loom', patterns: [{ host: 'loom.com', path: /^\/(share|embed)\// }] },
  {
    id: 'youtube',
    name: 'YouTube',
    patterns: [
      { host: 'youtube.com', path: YOUTUBE_PATH },
      { host: 'm.youtube.com', path: YOUTUBE_PATH },
      { host: 'youtu.be', path: /^\/[\w-]{6,}/ },
    ],
  },
  { id: 'coda', name: 'Coda', patterns: [{ host: 'coda.io', path: /^\/d\// }, { host: 'docs.superhuman.com', path: /^\/d\// }] },
  { id: 'obsidian', name: 'Obsidian', patterns: [{ host: 'publish.obsidian.md', path: /^\/[^/]+/ }] },
  {
    id: 'substack',
    name: 'Substack',
    patterns: [{ host: 'open.substack.com', path: /^\/pub\/[^/]+\/p\/[^/]+/ }, { host: '*.substack.com', path: /^\/p\/[^/]+/ }],
  },

  // Design systems
  { id: 'storybook', name: 'Storybook', patterns: [{ host: '*.chromatic.com' }] },
  {
    id: 'zeroheight',
    name: 'zeroheight',
    patterns: [{ host: 'zeroheight.com', path: /^\/\w+\/(v|p)\// }, { host: '*.zeroheight.com', path: /^\/\w+\/(v|p)\// }],
  },

  // Trackers and boards
  {
    id: 'github',
    name: 'GitHub',
    // A bare repository root is left out: its shape is also every GitHub page
    // like `/features/actions`.
    patterns: [
      { host: 'github.com', path: /^\/[^/]+\/[^/]+\/(issues|pull|discussions)\/\d+/ },
      { host: 'github.com', path: /^\/[^/]+\/[^/]+\/(blob|tree)\// },
      { host: 'github.com', path: /^\/[^/]+\/[^/]+\/wiki(\/|$)/ },
      { host: 'github.com', path: /^\/[^/]+\/[^/]+\/releases\/(tag\/[^/]+|latest)/ },
      { host: 'github.com', path: /^\/(orgs|users)\/[^/]+\/projects\/\d+/ },
      { host: 'gist.github.com', path: /^\/([^/]+\/)?[0-9a-f]{20,}/ },
      { host: '*.github.io' },
    ],
  },
  { id: 'azuredevops', name: 'Azure DevOps', patterns: [{ host: 'dev.azure.com', path: /\/_(workitems|boards|wiki)\// }] },
  { id: 'jira', name: 'Jira', patterns: [{ host: '*.atlassian.net', path: /^\/browse\/[A-Z][A-Z0-9]*-\d+/ }] },
  { id: 'linear', name: 'Linear', patterns: [{ host: 'linear.app', path: /^\/[^/]+\/(issue|project)\// }] },
  { id: 'trello', name: 'Trello', patterns: [{ host: 'trello.com', path: /^\/[bc]\// }] },
  { id: 'gitlab', name: 'GitLab', patterns: [{ host: 'gitlab.com', path: /^\/.+\/-\/(issues|work_items|boards|merge_requests)\/\d+/ }] },
  { id: 'bitbucket', name: 'Bitbucket', patterns: [{ host: 'bitbucket.org', path: /^\/[^/]+\/[^/]+\/pull-requests\/\d+/ }] },
];

/** An https link's parts, read by string: what `URL`'s `hostname`, `pathname` and `hash` give on the desktop. */
export interface HttpsLinkParts {
  /** Lowercase, with no port and no leading `www.`. */
  host: string;
  /** From the first `/` up to `?` or `#`; `/` when the link has none, as `URL.pathname` reads it. */
  path: string;
  /** From `#` on, the `#` included; empty when there is no fragment, or only a bare `#`. */
  hash: string;
}

const HTTPS_SCHEME_LENGTH = 'https://'.length;

/**
 * Whether an authority holds a character the OS openers disagree on: a `user@`
 * part, a backslash (the WHATWG parser behind Chrome reads it as `/`, Android's
 * `Uri` and a string split do not), or whitespace and control characters. For
 * `https://evil.example\@trusted.example` a split reads trusted.example while
 * Chrome opens evil.example, so a caption or a logo drawn from it would name a
 * site the tap does not go to.
 */
function isAmbiguousAuthority(authority: string): boolean {
  for (const character of authority) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x20 || codePoint === 0x7f || character === '@' || character === '\\') return true;
  }
  return /\s/.test(authority);
}

/**
 * The parts of a link that already passed `httpsUrlOrNull`. Null when there is
 * no host to show, or the authority is one an opener could read as a different
 * host (`isAmbiguousAuthority`): the host is what the phone shows and matches
 * on, and a person taps on the strength of it.
 */
export function httpsLinkParts(httpsUrl: string): HttpsLinkParts | null {
  const afterScheme = httpsUrl.slice(HTTPS_SCHEME_LENGTH);
  const authority = afterScheme.split(/[/?#]/, 1)[0] ?? '';
  if (isAmbiguousAuthority(authority)) return null;
  const host = authority.replace(/:\d+$/, '').toLowerCase().replace(/^www\./, '');
  if (host.length === 0) return null;
  const rest = afterScheme.slice(authority.length);
  const hashStart = rest.indexOf('#');
  const beforeHash = hashStart === -1 ? rest : rest.slice(0, hashStart);
  const fragment = hashStart === -1 ? '' : rest.slice(hashStart);
  const queryStart = beforeHash.indexOf('?');
  const path = queryStart === -1 ? beforeHash : beforeHash.slice(0, queryStart);
  return { host, path: path === '' ? '/' : path, hash: fragment === '#' ? '' : fragment };
}

/** `host` is already lowercase with no leading `www.`. The desktop's own rule. */
function hostMatches(pattern: string, host: string): boolean {
  if (pattern.startsWith('*.')) return host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1;
  return host === pattern;
}

/**
 * A host made only of what a DNS name holds. The desktop matches on `URL`'s
 * hostname, and `new URL()` refuses an authority holding anything else
 * (`evil.example:1.figma.site` has an invalid port, a `%2f` decodes to a
 * forbidden `/`), so a link like that wears no logo there. A string split
 * keeps such text in the host, where `*.figma.site` would match it. A Unicode
 * host, which `URL` turns into punycode, wears none here either: a missing
 * logo, never a wrong one.
 */
const PLAIN_HOST = /^[a-z0-9._-]+$/;

/**
 * The platform a link's parts belong to: the desktop's `artifactPlatformOf`.
 * Null for a link to anywhere else, and for a host that is not a plain DNS
 * name (`PLAIN_HOST`). The link itself still shows, with the plain link icon.
 */
export function artifactPlatformOfParts(parts: HttpsLinkParts): ArtifactPlatform | null {
  if (!PLAIN_HOST.test(parts.host)) return null;
  for (const platform of ARTIFACT_PLATFORMS) {
    for (const pattern of platform.patterns) {
      if (!hostMatches(pattern.host, parts.host)) continue;
      if (pattern.path && !pattern.path.test(parts.path)) continue;
      if (pattern.hash && !pattern.hash.test(parts.hash)) continue;
      return platform;
    }
  }
  return null;
}
