/**
 * Usage analytics (task #173) go through one door, `src/analytics/`, and never
 * from the directories whose values can carry key material or peer bytes
 * (`.claude/rules/usage-analytics-scope.md`).
 *
 * WHY A SCAN BESIDE THE LINT ZONE. `eslint.config.mjs` bans the static import,
 * but `no-restricted-imports` matches import SYNTAX only, never `require()` or
 * a dynamic `import()`; `tests/unit/crashReportingConfinement.test.ts` closes
 * the same hole for Sentry. This also holds the two properties lint cannot
 * express at all: only the door knows where the Umami server is, and the door
 * itself never reports to Sentry (a failed POST is dropped, never reported).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const ANALYTICS_DOOR = 'src/analytics/';

/** Keep in step with the directory entry in eslint.config.mjs and crashReportingConfinement.test.ts. */
const BANNED_PREFIXES = ['src/pairing/', 'src/channel/', 'src/demo/', 'src/devsupport/', 'src/notifications/', 'app/+native-intent.ts'];

/** Every route to the door: static, require(), or dynamic import(), by alias or relative path. */
const ANY_ANALYTICS_ROUTE = [
  /from\s*['"]@\/analytics\//,
  /from\s*['"][^'"]*\/analytics\//,
  /require\(\s*['"][^'"]*analytics\//,
  /import\(\s*['"][^'"]*analytics\//,
];

/** What only the door may know: the endpoint, the server and the website. */
const UMAMI_MARKERS = [/\/api\/send/, /analytics\.kangentic\.com/, /e19c12ef-3990-42d6-b835-98ea37a5fdec/, /EXPO_PUBLIC_KANGENTIC_UMAMI_URL/];

/** The crash reporter's routes, which the door must not take. */
const ANY_SENTRY_ROUTE = [/['"]@sentry\//, /['"]@\/observability\/crashReporting['"]/, /['"][^'"]*\/observability\/crashReporting['"]/];

function collectSourceFiles(directory: string, collected: string[]): void {
  for (const entry of readdirSync(path.join(repoRoot, directory), { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const relativePath = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      collectSourceFiles(relativePath, collected);
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      collected.push(relativePath);
    }
  }
}

function sourceFiles(): string[] {
  const collected: string[] = [];
  collectSourceFiles('src', collected);
  collectSourceFiles('app', collected);
  return collected.map((relativePath) => relativePath.split(path.sep).join('/'));
}

function readSource(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

/** Comments stripped, so prose naming a marker is not a use of it. Crude, and can only make the scan see less. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

describe('usage analytics confinement', () => {
  it('finds source files to scan, including the door itself', () => {
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((relativePath) => relativePath.startsWith(ANALYTICS_DOOR)).length).toBeGreaterThanOrEqual(4);
  });

  it('never reaches the analytics door from the banned directories by any route', () => {
    const offenders = sourceFiles()
      .filter((relativePath) => BANNED_PREFIXES.some((prefix) => relativePath.startsWith(prefix)))
      .filter((relativePath) => ANY_ANALYTICS_ROUTE.some((pattern) => pattern.test(readSource(relativePath))));
    expect(offenders).toEqual([]);
  });

  it('keeps the Umami endpoint, server and website inside the door', () => {
    const outside = sourceFiles()
      .filter((relativePath) => !relativePath.startsWith(ANALYTICS_DOOR))
      .filter((relativePath) => UMAMI_MARKERS.some((pattern) => pattern.test(withoutComments(readSource(relativePath)))));
    expect(outside).toEqual([]);
    const inside = sourceFiles()
      .filter((relativePath) => relativePath.startsWith(ANALYTICS_DOOR))
      .filter((relativePath) => /\/api\/send/.test(withoutComments(readSource(relativePath))));
    expect(inside, 'the door still names the endpoint, so the scan above is not vacuous').toEqual(['src/analytics/analytics.ts']);
  });

  it('never reports to Sentry from the door: a failed POST is dropped', () => {
    const offenders = sourceFiles()
      .filter((relativePath) => relativePath.startsWith(ANALYTICS_DOOR))
      .filter((relativePath) => ANY_SENTRY_ROUTE.some((pattern) => pattern.test(readSource(relativePath))));
    expect(offenders).toEqual([]);
  });
});
