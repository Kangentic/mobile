import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { ArtifactPlatformLogo } from '@/components/ArtifactPlatformLogo';
import { ARTIFACT_PLATFORMS } from '@/lib/artifactPlatforms';
import { ARTIFACT_PLATFORM_MARKS } from '@/lib/artifactPlatformMarks';

const LOGO_TEST_ID = 'logo';
/** react-native-svg's path host carries the fill rule as a number: 0 is evenodd, 1 is nonzero. */
const EVENODD = 0;

/** The path hosts react-native-svg draws inside the mark wrapper (unmocked here, its path host carries `d`). */
function drawnPaths() {
  return screen.getByTestId(`${LOGO_TEST_ID}-mark`).queryAll((node) => typeof node.props.d === 'string');
}

async function renderLogo(platformId: string | null): Promise<void> {
  await render(<ArtifactPlatformLogo platformId={platformId} size={16} color="#ffffff" testID={LOGO_TEST_ID} />);
}

describe('ArtifactPlatformLogo', () => {
  const platformIdsWithoutMark = ARTIFACT_PLATFORMS.map((platform) => platform.id).filter(
    (platformId) => ARTIFACT_PLATFORM_MARKS[platformId] === undefined,
  );

  it('has platforms without a mark to test against', () => {
    expect(platformIdsWithoutMark.length).toBeGreaterThan(0);
  });

  /**
   * Mutation seen failing: drawing the mark branch whenever platformId is not
   * null crashed on the missing mark instead of falling back to the link icon.
   */
  it.each(platformIdsWithoutMark)('draws the plain link icon for %s, a platform with no mark', async (platformId) => {
    await renderLogo(platformId);

    expect(screen.getByTestId(`${LOGO_TEST_ID}-link`)).toBeTruthy();
    expect(screen.queryByTestId(`${LOGO_TEST_ID}-mark`)).toBeNull();
  });

  it('draws the plain link icon for a site that is no known platform', async () => {
    await renderLogo(null);

    expect(screen.getByTestId(`${LOGO_TEST_ID}-link`)).toBeTruthy();
    expect(screen.queryByTestId(`${LOGO_TEST_ID}-mark`)).toBeNull();
  });

  /**
   * An id the table does not own, such as a name every object inherits, is no
   * mark (task #185: an issue's tracker arrives from the desktop). Mutation
   * seen failing: a bare `ARTIFACT_PLATFORM_MARKS[platformId]` lookup found
   * `Object.prototype.constructor` and threw on its `paths`.
   */
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('draws the plain link icon for %s, a name the table only inherits', async (platformId) => {
    await renderLogo(platformId);

    expect(screen.getByTestId(`${LOGO_TEST_ID}-link`)).toBeTruthy();
    expect(screen.queryByTestId(`${LOGO_TEST_ID}-mark`)).toBeNull();
  });

  it('draws one path per entry of a multi-path mark', async () => {
    await renderLogo('microsoft365');

    expect(screen.queryByTestId(`${LOGO_TEST_ID}-link`)).toBeNull();
    expect(drawnPaths().map((node) => node.props.d)).toEqual(
      ARTIFACT_PLATFORM_MARKS.microsoft365.paths.map((path) => path.d),
    );
    expect(drawnPaths()).toHaveLength(4);
  });

  /**
   * Mutation seen failing: `fillRule={mark.fillRule}` with `clipRule` dropped
   * lost the path's own rules.
   */
  it("passes a path's own clipRule through, and the mark's fillRule down to a path with none", async () => {
    await renderLogo('lovable');
    const [lovablePath] = drawnPaths();
    expect(lovablePath.props.fillRule).toBe(EVENODD);
    expect(lovablePath.props.clipRule).toBe(EVENODD);
  });

  it("gives every path the mark's fillRule when the path states none", async () => {
    await renderLogo('adobexd');

    const paths = drawnPaths();
    expect(paths).toHaveLength(ARTIFACT_PLATFORM_MARKS.adobexd.paths.length);
    for (const path of paths) {
      expect(path.props.fillRule).toBe(EVENODD);
    }
  });

  it('does not draw evenodd for a mark that states none', async () => {
    await renderLogo('figma');

    expect(drawnPaths()[0].props.fillRule).not.toBe(EVENODD);
  });
});
