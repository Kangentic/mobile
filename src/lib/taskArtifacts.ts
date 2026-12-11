import { BOARD_TASK_ARTIFACTS_WIRE_MAX, type BoardTaskArtifactWire } from '@kangentic/protocol';
import { artifactPlatformOfParts, httpsLinkParts } from './artifactPlatforms';
import { httpsUrlOrNull } from './httpsUrl';

/**
 * The longest artifact name drawn. The name is peer-supplied display text (the
 * desktop resolves it from the stored name or the link itself), so it is capped
 * here and the row's single line truncates what is left.
 */
export const ARTIFACT_NAME_MAX_LENGTH = 120;

/** One of a task's links as the phone draws it: an https link, its name, the site it lives on, and the tool that site is. */
export interface TaskArtifactLink {
  url: string;
  name: string;
  /** The link's host, without `www.`, the line under the name in the Artifacts sheet (figma.com, claude.ai). */
  host: string;
  /**
   * The tool the link lives in, as the desktop works it out from the link alone
   * (`artifactPlatforms.ts`), so its logo is drawn where a plain link icon would
   * be (task #184, decision A1). Null for a link to any other site.
   */
  platformId: string | null;
}

/**
 * A task's links that the phone may open (protocol 0.28.0), in the desktop's
 * order. Only https ones: the link is untrusted task text, and only an https
 * link is handed to the OS opener, as Chat's links are (`httpsUrlOrNull`). A
 * link that is not https, or whose host cannot be shown truthfully
 * (`httpsLinkParts`), is left out rather than drawn as a row that refuses or
 * misleads. At most the protocol's `BOARD_TASK_ARTIFACTS_WIRE_MAX`, which the
 * parser does not enforce itself, so the Artifacts sheet's list stays as short
 * as its comment says. Null or absent on the row (an older desktop) reads as
 * none.
 */
export function openableArtifacts(artifacts: readonly BoardTaskArtifactWire[] | null | undefined): TaskArtifactLink[] {
  if (!artifacts) return [];
  return artifacts.slice(0, BOARD_TASK_ARTIFACTS_WIRE_MAX).flatMap((artifact): TaskArtifactLink[] => {
    const url = httpsUrlOrNull(artifact.url);
    if (url === null) return [];
    const parts = httpsLinkParts(url);
    if (parts === null) return [];
    const trimmedName = artifact.name.trim();
    const name = (trimmedName.length > 0 ? trimmedName : parts.host).slice(0, ARTIFACT_NAME_MAX_LENGTH);
    return [{ url, name, host: parts.host, platformId: artifactPlatformOfParts(parts)?.id ?? null }];
  });
}

/** The several-links row's caption: every name, comma separated, for its one truncating line. */
export function artifactNamesCaption(links: readonly TaskArtifactLink[]): string {
  return links.map((link) => link.name).join(', ');
}
