/**
 * Reanimated's static feature flags in package.json are build-time native
 * configuration: they reach an APK or IPA only through prebuild, and nothing
 * at a JS tier ever reads them, so a wrong one ships silently.
 *
 * Two things are pinned here.
 *
 * - Every flag package.json sets is one the INSTALLED reanimated defines, so a
 *   misspelled key or one a release renamed or dropped fails here rather than
 *   being ignored by the native build.
 * - ENABLE_SHARED_ELEMENT_TRANSITIONS stays false. Reanimated 4.8.0 flipped its
 *   default to true, which turns on the shared-transition bookkeeping and the
 *   root-first Android stack removal (software-mansion/react-native-reanimated
 *   #11388) on code paths 4.7.2 never ran here, and nothing in the app tags a
 *   shared view (task #168). A screen that adopts one turns the flag on in the
 *   same change; with the flag off, a sharedTransitionTag would simply never
 *   animate, so the second test fails first to say so. The scan matches the
 *   name anywhere in a file, a comment included, on purpose: a tag it missed
 *   would fail silently on device, and a comment it catches only needs
 *   rewording.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

interface PackageManifest {
  reanimated?: { staticFeatureFlags?: Record<string, boolean> };
}

function configuredFlags(): Record<string, boolean> {
  const manifest = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as PackageManifest;
  return manifest.reanimated?.staticFeatureFlags ?? {};
}

function installedFlagNames(): string[] {
  const flagsPath = join(repositoryRoot, 'node_modules/react-native-reanimated/src/featureFlags/staticFlags.json');
  return Object.keys(JSON.parse(readFileSync(flagsPath, 'utf8')) as Record<string, unknown>);
}

/** Every .ts and .tsx file under a source directory, recursively. */
function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(entryPath));
    } else if (/\.tsx?$/.test(entry.name)) {
      files.push(entryPath);
    }
  }
  return files;
}

describe('reanimated static feature flags', () => {
  it('sets only flags the installed reanimated defines', () => {
    const installed = installedFlagNames();
    expect(installed.length, 'parsed no flags from the installed staticFlags.json').toBeGreaterThan(0);
    for (const flagName of Object.keys(configuredFlags())) {
      expect(installed, `package.json sets ${flagName}, which the installed reanimated does not define`).toContain(
        flagName,
      );
    }
  });

  it('keeps shared element transitions off while nothing tags a shared view', () => {
    expect(configuredFlags().ENABLE_SHARED_ELEMENT_TRANSITIONS).toBe(false);

    const sharedTransitionUsers = [join(repositoryRoot, 'src'), join(repositoryRoot, 'app')]
      .flatMap(sourceFiles)
      .filter((filePath) => /sharedTransitionTag|SharedTransition/.test(readFileSync(filePath, 'utf8')));
    expect(
      sharedTransitionUsers,
      'a source file names a shared transition. If it uses one, turn ENABLE_SHARED_ELEMENT_TRANSITIONS on in the same change and update this test; if only a comment names it, reword the comment',
    ).toEqual([]);
  });
});
