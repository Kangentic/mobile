/**
 * Pins the one fix `patches/expo-task-manager+<version>.patch` still carries in TaskService.java,
 * and the two upstream releases that made its other fixes unnecessary.
 *
 * 1. The null `HeadlessAppLoader` guard in `executeTask` (a push to a KILLED app). Upstream ships
 *    it as expo/expo#54355 since 58.0.15, so its hunk was dropped on 2026-12-04.
 * 2. The `synchronized (sEvents)` lock (Sentry MOBILE-M: a push to a backgrounded but WARM app).
 *    `executeTask` read `sEvents` twice on a Firebase worker while the finish could unmap the list
 *    between those reads, and `appEvents.add()` threw a NullPointerException that killed the
 *    process. Upstream ships the lock as expo/expo#45029 since 58.0.16, so those hunks were dropped
 *    on 2026-12-30.
 * 3. STILL OURS: the finish runnable in `maybeFinishHeadlessTask` re-reads `sEvents` and leaves the
 *    keepalive alone when a new batch went live after the finish was posted. Upstream 58.0.17 ends
 *    the keepalive without looking (read from source, not reproduced).
 *
 * Nothing else would notice any of the three going missing. Prebuild and every JS tier pass without
 * them, the APK builds, and the failure only shows on a real device under real pushes. For 1 and 2
 * the way to lose them is an OLDER package: the one small hunk left could still apply to a release
 * without the lock, and MOBILE-M would come back with every check green. So the lockfile's version is
 * held to both floors (the last block below).
 *
 * Semver alone is not enough past SDK 58: 59.0.0 lacks the lock and 59.0.1 added it. So the lock's
 * check refuses every other major until someone reads that SDK's TaskService.java.
 *
 * This reads the committed patch, not node_modules (which a worktree may share with a checkout whose
 * patch is older), and checks the patched code the hunk produces. Seen failing first, per
 * regression-tests-fail-first.md: with only the finish runnable's early return deleted, with the
 * lock's floor set above the locked version, and (59.0.0) with the lock's check comparing versions only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = path.resolve(__dirname, '../..');
const PATCHES_DIRECTORY = path.join(REPOSITORY_ROOT, 'patches');
const TASK_SERVICE_PATH =
  'node_modules/expo-task-manager/android/src/main/java/expo/modules/taskmanager/TaskService.java';

/** The lock every guarded access must sit inside. */
const LOCK_OPENER_SOURCE = String.raw`synchronized\s*\(\s*sEvents\s*\)\s*\{`;
/** An access to one of the two maps the lock guards. */
const GUARDED_ACCESS = /\b(?:sEvents|sTaskCallbacks)\./;

interface PatchHunk {
  header: string;
  /** Context and added lines: the patched source this hunk covers. */
  newSide: string[];
}

interface ProbeMatch {
  line: string;
  /** Which `synchronized (sEvents)` block (numbered from 0) the match sits in, or null when outside. */
  lockBlock: number | null;
}

function readTaskManagerPatch(): string {
  const patchFiles = fs
    .readdirSync(PATCHES_DIRECTORY)
    .filter((fileName) => /^expo-task-manager\+[^+]+\.patch$/.test(fileName));
  if (patchFiles.length !== 1) {
    throw new Error(
      `expected exactly one patches/expo-task-manager+<version>.patch, found ${patchFiles.length}. ` +
        'It carries the keepalive guard in maybeFinishHeadlessTask, which upstream does not have, so it must ' +
        'not be deleted even though the sEvents lock (58.0.16) and the null-loader guard (58.0.15) are upstream.'
    );
  }
  return fs.readFileSync(path.join(PATCHES_DIRECTORY, patchFiles[0]), 'utf8');
}

/**
 * The hunks for TaskService.java, consumed by the counts in each `@@` header, so a hand-edited hunk
 * whose counts are wrong fails here as it would in patch-package.
 */
function taskServiceHunks(patchText: string): PatchHunk[] {
  const lines = patchText.split('\n');
  const hunks: PatchHunk[] = [];
  let currentFile: string | null = null;
  let lineIndex = 0;
  while (lineIndex < lines.length) {
    const line = lines[lineIndex];
    const fileHeader = /^diff --git a\/(\S+) b\//.exec(line);
    if (fileHeader) {
      currentFile = fileHeader[1];
      lineIndex += 1;
      continue;
    }
    const hunkHeader = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (!hunkHeader) {
      lineIndex += 1;
      continue;
    }
    let oldRemaining = hunkHeader[1] === undefined ? 1 : Number(hunkHeader[1]);
    let newRemaining = hunkHeader[2] === undefined ? 1 : Number(hunkHeader[2]);
    const hunk: PatchHunk = { header: line, newSide: [] };
    lineIndex += 1;
    while (oldRemaining > 0 || newRemaining > 0) {
      const body = lines[lineIndex];
      if (body === undefined) throw new Error(`hunk ${line} ends before its header's line counts`);
      lineIndex += 1;
      if (body.startsWith('\\')) continue;
      const marker = body[0];
      const source = body.slice(1);
      if (marker === ' ') {
        hunk.newSide.push(source);
        oldRemaining -= 1;
        newRemaining -= 1;
      } else if (marker === '-') {
        oldRemaining -= 1;
      } else if (marker === '+') {
        hunk.newSide.push(source);
        newRemaining -= 1;
      } else {
        throw new Error(`hunk ${line} has a line its header's counts do not cover: ${JSON.stringify(body)}`);
      }
    }
    if (oldRemaining !== 0 || newRemaining !== 0) {
      throw new Error(`hunk ${line} has more lines than its header's counts`);
    }
    if (currentFile === TASK_SERVICE_PATH) hunks.push(hunk);
  }
  return hunks;
}

/** The Java code on a line: string literals emptied, comments dropped. */
function javaCode(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith('*') || trimmed.startsWith('/*')) return '';
  return line.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/\/\/.*$/, '');
}

/**
 * Every match of `probe` in `sourceLines`, with the `synchronized (sEvents)` block it sits in.
 * Braces are tracked from the first line, so a hunk that starts inside a method still nests
 * correctly relative to itself.
 */
function probeLockState(sourceLines: string[], probe: RegExp): ProbeMatch[] {
  const tokenPattern = new RegExp(
    `(?<lock>${LOCK_OPENER_SOURCE})|(?<open>\\{)|(?<close>\\})|(?<probe>${probe.source})`,
    'g'
  );
  const openLocks: { depth: number; block: number }[] = [];
  const matches: ProbeMatch[] = [];
  let depth = 0;
  let nextBlock = 0;
  for (const line of sourceLines) {
    for (const token of javaCode(line).matchAll(tokenPattern)) {
      const groups = token.groups ?? {};
      if (groups.lock !== undefined) {
        depth += 1;
        openLocks.push({ depth, block: nextBlock });
        nextBlock += 1;
      } else if (groups.open !== undefined) {
        depth += 1;
      } else if (groups.close !== undefined) {
        if (openLocks.length > 0 && openLocks[openLocks.length - 1].depth === depth) openLocks.pop();
        depth -= 1;
      } else {
        const innermost = openLocks[openLocks.length - 1];
        matches.push({ line: line.trim(), lockBlock: innermost === undefined ? null : innermost.block });
      }
    }
  }
  return matches;
}

function findHunk(hunks: PatchHunk[], description: string, predicate: (hunk: PatchHunk) => boolean): PatchHunk {
  const hunk = hunks.find(predicate);
  if (hunk === undefined) throw new Error(`no TaskService.java hunk ${description}`);
  return hunk;
}

function loadHunks(): PatchHunk[] {
  return taskServiceHunks(readTaskManagerPatch());
}

describe('probeLockState (the scanner the patch checks rely on)', () => {
  it('tells an access inside the lock from one before or after it', () => {
    const source = [
      'List<String> before = sEvents.get(key);',
      'synchronized (sEvents) {',
      '  if (sTaskCallbacks.isEmpty()) {',
      '    sEvents.put(key, list); // sEvents.remove(key) in a comment is not an access',
      '  }',
      '}',
      'Log.i(TAG, "sEvents.get(key) in a string is not an access");',
      'sEvents.remove(key);',
    ];
    expect(probeLockState(source, GUARDED_ACCESS).map((match) => match.lockBlock)).toEqual([null, 0, 0, null]);
  });
});

describe('expo-task-manager patch: the keepalive finish leaves a live batch alone', () => {
  it('leaves the keepalive running when a new batch is live by the time the finish runnable runs', () => {
    const hunk = findHunk(loadHunks(), 'in maybeFinishHeadlessTask\'s runnable', (candidate) =>
      candidate.newSide.some((line) => line.includes('sHeadlessTaskIds.remove(appScopeKey)'))
    );
    const firstKeepaliveAccess = hunk.newSide.findIndex((line) => javaCode(line).includes('sHeadlessTaskIds'));
    // -1 would make the slice below take almost the whole hunk, so the checks would read the wrong region.
    expect(firstKeepaliveAccess, 'the hunk touches sHeadlessTaskIds in code').toBeGreaterThanOrEqual(0);
    const beforeKeepalive = hunk.newSide.slice(0, firstKeepaliveAccess);

    const liveReads = probeLockState(beforeKeepalive, /\bsEvents\.containsKey\(appScopeKey\)/);
    expect(liveReads, 're-read sEvents before touching sHeadlessTaskIds').toHaveLength(1);
    expect(liveReads[0].lockBlock, 'and read it under synchronized (sEvents)').not.toBeNull();

    const assignment = beforeKeepalive
      .map(javaCode)
      .join(' ')
      .match(/(\w+)\s*=\s*sEvents\.containsKey\(appScopeKey\)/);
    expect(assignment, 'the live check is stored in a variable').not.toBeNull();
    const liveVariable = assignment?.[1] ?? '';
    // Order-independence: a finish posted for batch N can run AFTER batch N+1 has
    // started, and ending the keepalive then would leave N+1 with none.
    expect(beforeKeepalive.map(javaCode).join(' ')).toMatch(
      new RegExp(String.raw`if\s*\(\s*${liveVariable}\s*\)\s*\{?\s*return\s*;`)
    );
  });

  it('calls nothing that leaves the class while holding the lock (no lock cycle)', () => {
    // A denylist, not an allowlist: the lock body is tiny, and an allowlist of Java map and list
    // operations would fail on every harmless local-variable edit. A denylist only fails on a call
    // out of the class under the lock, which could join a lock cycle.
    const leavesTheClass =
      /\b(?:Log\.|maybeFinishHeadlessTask\(|maybeStartHeadlessTask\(|invalidateAppRecord\(|loadApp\(|onFinished\(|postDelayed\(|runOnUiThread\(|new Handler\(|mTasksAndEventsRepository\.|executeTaskWithBody\()/;
    const calledUnderLock = loadHunks().flatMap((hunk) =>
      probeLockState(hunk.newSide, leavesTheClass)
        .filter((match) => match.lockBlock !== null)
        .map((match) => `${hunk.header.split(' @@')[0]}: ${match.line}`)
    );
    expect(calledUnderLock, 'nothing that leaves the class may be called inside synchronized (sEvents)').toEqual([]);

    // Guard the denylist itself: it must see these calls where they sit outside a lock.
    const outside = loadHunks().flatMap((hunk) => probeLockState(hunk.newSide, leavesTheClass));
    expect(outside.length).toBeGreaterThan(0);
  });

  it('puts every sEvents and sTaskCallbacks access the hunks touch inside the lock', () => {
    const unlocked = loadHunks().flatMap((hunk) =>
      probeLockState(hunk.newSide, GUARDED_ACCESS)
        .filter((match) => match.lockBlock === null)
        .map((match) => `${hunk.header.split(' @@')[0]}: ${match.line}`)
    );
    expect(unlocked).toEqual([]);
  });
});

/** The first expo-task-manager release that guards a null app loader itself (expo/expo#54355). */
const FIRST_VERSION_WITH_UPSTREAM_GUARD: readonly [number, number, number] = [58, 0, 15];
/** The first SDK 58 release that puts every sEvents access under a lock itself (expo/expo#45029). */
const FIRST_VERSION_WITH_UPSTREAM_LOCK: readonly [number, number, number] = [58, 0, 16];

function lockedTaskManagerVersion(): string {
  const lockfile = JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, 'package-lock.json'), 'utf8')) as {
    packages?: Record<string, { version?: string }>;
  };
  const version = lockfile.packages?.['node_modules/expo-task-manager']?.version;
  if (version === undefined) throw new Error('package-lock.json installs no expo-task-manager');
  return version;
}

/**
 * Compares major.minor.patch, so a canary of a later version counts as that version. A prerelease
 * of the minimum itself sorts below it, as semver orders it: it was cut before the release.
 */
function isAtLeast(version: string, minimum: readonly [number, number, number]): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(-.+)?/.exec(version);
  if (match === null) throw new Error(`not a semver version: ${version}`);
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  for (let index = 0; index < minimum.length; index += 1) {
    if (parts[index] !== minimum[index]) return parts[index] > minimum[index];
  }
  return match[4] === undefined;
}

/**
 * Whether upstream's own lock is known to be in a version. The fix did not reach the majors in version
 * order (59.0.0 lacks it, 59.0.1 has it), so only the 58 line is accepted. Moving to another SDK means
 * reading its TaskService.java, then adding that line here.
 */
function carriesUpstreamLock(version: string): boolean {
  return version.startsWith('58.') && isAtLeast(version, FIRST_VERSION_WITH_UPSTREAM_LOCK);
}

describe('expo-task-manager: the null HeadlessAppLoader guard comes from upstream', () => {
  // The patch carried this guard (a push to a KILLED app) until 58.0.15, which ships it as
  // expo/expo#54355, so the hunk was dropped on 2026-12-04. That is safe only while the lockfile
  // installs 58.0.15 or later. On an older version the hunk that is left could still apply cleanly,
  // and the killed-app crash would come back with every check green.
  it('compares versions by major, minor and patch', () => {
    expect(isAtLeast('58.0.14', FIRST_VERSION_WITH_UPSTREAM_GUARD)).toBe(false);
    expect(isAtLeast('57.9.99', FIRST_VERSION_WITH_UPSTREAM_GUARD)).toBe(false);
    expect(isAtLeast('58.0.15', FIRST_VERSION_WITH_UPSTREAM_GUARD)).toBe(true);
    expect(isAtLeast('58.1.0', FIRST_VERSION_WITH_UPSTREAM_GUARD)).toBe(true);
    expect(isAtLeast('59.0.0-canary-20261202212253-0a54c1b', FIRST_VERSION_WITH_UPSTREAM_GUARD)).toBe(true);
  });

  it('orders a prerelease of the minimum itself below it, as semver does', () => {
    // A 58.0.15 canary was cut before 58.0.15 shipped, so it need not carry #54355.
    expect(isAtLeast('58.0.15-canary-20261120000000-0000000', FIRST_VERSION_WITH_UPSTREAM_GUARD)).toBe(false);
    expect(isAtLeast('58.0.16-canary-20261202212253-0a54c1b', FIRST_VERSION_WITH_UPSTREAM_GUARD)).toBe(true);
  });

  it('locks a version that carries the guard, so the patch need not', () => {
    const version = lockedTaskManagerVersion();
    expect(
      isAtLeast(version, FIRST_VERSION_WITH_UPSTREAM_GUARD),
      `package-lock.json installs expo-task-manager ${version}, older than the first release with expo/expo#54355`
    ).toBe(true);
  });
});

describe('expo-task-manager: the sEvents lock (Sentry MOBILE-M) comes from upstream', () => {
  // The patch carried this lock (two close pushes to a WARM app) until 58.0.16, which ships it as
  // expo/expo#45029, so those hunks were dropped on 2026-12-30. The hunk that is left applies to an
  // unlocked version just as well, so only this check stops the crash returning unseen.
  it('refuses a version without the lock, and an SDK whose TaskService.java nobody has read', () => {
    expect(carriesUpstreamLock('58.0.15')).toBe(false);
    expect(carriesUpstreamLock('58.0.16')).toBe(true);
    expect(carriesUpstreamLock('58.1.0')).toBe(true);
    // Sorts above the floor, and its published TaskService.java has no lock at all.
    expect(carriesUpstreamLock('59.0.0')).toBe(false);
  });

  it('locks a version that carries the lock, so the patch need not', () => {
    const version = lockedTaskManagerVersion();
    expect(
      carriesUpstreamLock(version),
      `package-lock.json installs expo-task-manager ${version}, which is not known to carry expo/expo#45029: ` +
        'read every sEvents access in its TaskService.java before accepting it here'
    ).toBe(true);
  });
});
