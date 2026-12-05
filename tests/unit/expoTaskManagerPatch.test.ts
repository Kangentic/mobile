/**
 * Pins the fix `patches/expo-task-manager+<version>.patch` carries in TaskService.java, and the
 * upstream release that made its other fix unnecessary.
 *
 * 1. The null `HeadlessAppLoader` guard in `executeTask` (a push to a KILLED app). Upstream ships
 *    it as expo/expo#54355 since 58.0.15, so its hunk was dropped on 2026-12-04. What is pinned now
 *    is that the lockfile installs 58.0.15 or later (the last block below).
 * 2. The `synchronized (sEvents)` lock (Sentry MOBILE-M: a push to a backgrounded but WARM app).
 *    `executeTask` ran on a Firebase worker and read `sEvents` twice, `notifyTaskFinished` ran on
 *    the expo-modules AsyncFunction queue and could empty and unmap the list between those reads,
 *    and `appEvents.add()` then threw a NullPointerException that killed the process. This fix
 *    has NO upstream equivalent, so the patch file outlived hunk 1.
 *
 * Nothing else would notice either fix going missing. Prebuild and every JS tier pass without
 * them, the APK builds, and the crash only comes back on a real device under real pushes. The
 * likeliest way to lose fix 2 is a well-meant cleanup: 58.0.15 carrying #54355 makes the patch
 * LOOK obsolete, and deleting the file takes the lock with it.
 *
 * So this reads the committed patch, not node_modules (which a worktree may share with a checkout
 * whose patch is older), and checks the patched code each hunk produces: the single read, the one
 * critical section per check-then-act, the keepalive finish that leaves a live batch alone, and
 * that every `sEvents` / `sTaskCallbacks` access is inside the lock. A hand-regenerated hunk that
 * drops any of those fails here by name. Seen failing first, per regression-tests-fail-first.md:
 * against the hunk-1-only patch, with the double read restored inside the lock, and with only the
 * finish runnable's early return deleted.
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

/**
 * Guarded accesses in the PRISTINE TaskService.java of the patched version, counted by hand:
 * sEvents at notifyTaskFinished's get, remove and delayed containsKey, executeTask's two gets and
 * put, the loadApp failure remove, and invokeStartHeadlessTask's containsKey; sTaskCallbacks at
 * executeTask's put and notifyTaskFinished's remove. If a re-pin moves to a version with more, recount and widen the hunks: an
 * access outside every hunk is one this file cannot see.
 */
const PRISTINE_SEVENTS_ACCESSES = 8;
const PRISTINE_STASKCALLBACKS_ACCESSES = 2;

interface PatchHunk {
  header: string;
  /** Context and removed lines: the pristine source this hunk covers. */
  oldSide: string[];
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
        'Its sEvents lock (Sentry MOBILE-M) has no upstream fix, so the patch must not be deleted ' +
        'even though the null-loader guard is upstream since 58.0.15.'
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
    const hunk: PatchHunk = { header: line, oldSide: [], newSide: [] };
    lineIndex += 1;
    while (oldRemaining > 0 || newRemaining > 0) {
      const body = lines[lineIndex];
      if (body === undefined) throw new Error(`hunk ${line} ends before its header's line counts`);
      lineIndex += 1;
      if (body.startsWith('\\')) continue;
      const marker = body[0];
      const source = body.slice(1);
      if (marker === ' ') {
        hunk.oldSide.push(source);
        hunk.newSide.push(source);
        oldRemaining -= 1;
        newRemaining -= 1;
      } else if (marker === '-') {
        hunk.oldSide.push(source);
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

function countMatches(sourceLines: string[], probe: RegExp): number {
  return probeLockState(sourceLines, probe).length;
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

describe('expo-task-manager patch: the sEvents lock (Sentry MOBILE-M)', () => {
  it('reads sEvents once in executeTask, and creates, puts and adds in that one critical section', () => {
    const hunk = findHunk(loadHunks(), 'rewrites executeTask\'s sEvents block', (candidate) =>
      candidate.oldSide.some((line) => line.includes('isFirstEvent'))
    );
    const singleRead = /\bsEvents\.get\(appScopeKey\)/;
    // The pristine block read the map twice; that second read is what returned null.
    expect(countMatches(hunk.oldSide, singleRead)).toBe(2);

    const reads = probeLockState(hunk.newSide, singleRead);
    expect(reads, 'executeTask must read sEvents exactly once').toHaveLength(1);
    const lockBlock = reads[0].lockBlock;
    expect(lockBlock, 'the read must be inside synchronized (sEvents)').not.toBeNull();
    for (const step of [/\bsEvents\.put\(appScopeKey/, /\bappEvents\.add\(eventId\)/, /\bsTaskCallbacks\.put\(/]) {
      expect(
        probeLockState(hunk.newSide, step).map((match) => match.lockBlock),
        `${step.source} must be in the same critical section as the read`
      ).toEqual([lockBlock]);
    }
    // Every event is tracked, not only a batch's first: inside the if, a later event would be
    // missing from the list, and an earlier finish would end the keepalive under it.
    expect(
      hunk.newSide.map(javaCode).join(' '),
      'appEvents.add must follow the if (isFirstEvent) block, not sit inside it'
    ).toMatch(/if\s*\(\s*isFirstEvent\s*\)\s*\{[^{}]*\}\s*appEvents\.add\(eventId\)\s*;/);
  });

  it('runs notifyTaskFinished\'s get, empty check and unmap as one critical section', () => {
    const hunk = findHunk(loadHunks(), 'rewrites notifyTaskFinished', (candidate) =>
      candidate.newSide.some((line) => line.includes('public void notifyTaskFinished('))
    );
    const reads = probeLockState(hunk.newSide, /\bsEvents\.get\(appScopeKey\)/);
    expect(reads).toHaveLength(1);
    const lockBlock = reads[0].lockBlock;
    expect(lockBlock).not.toBeNull();
    for (const step of [/\bappEvents\.isEmpty\(\)/, /\bsEvents\.remove\(appScopeKey\)/, /\bsTaskCallbacks\.remove\(eventId\)/]) {
      expect(
        probeLockState(hunk.newSide, step).map((match) => match.lockBlock),
        `${step.source} must be in the same critical section as the read`
      ).toEqual([lockBlock]);
    }
  });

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
    // Order-independence (property c): a finish posted for batch N can run AFTER batch N+1 has
    // started, and ending the keepalive then would leave N+1 with none.
    expect(beforeKeepalive.map(javaCode).join(' ')).toMatch(
      new RegExp(String.raw`if\s*\(\s*${liveVariable}\s*\)\s*\{?\s*return\s*;`)
    );
  });

  it('sets notifyTaskFinished\'s batchFinished beside the unmap and finishes the keepalive after the lock', () => {
    const hunk = findHunk(loadHunks(), 'rewrites notifyTaskFinished', (candidate) =>
      candidate.newSide.some((line) => line.includes('public void notifyTaskFinished('))
    );
    const unmaps = probeLockState(hunk.newSide, /\bsEvents\.remove\(appScopeKey\)/);
    expect(unmaps).toHaveLength(1);
    expect(unmaps[0].lockBlock).not.toBeNull();
    expect(
      probeLockState(hunk.newSide, /\bbatchFinished\s*=\s*true\s*;/).map((match) => match.lockBlock),
      'batchFinished = true must be set in the same critical section as the unmap'
    ).toEqual([unmaps[0].lockBlock]);

    const gate = probeLockState(hunk.newSide, /\bif\s*\(\s*batchFinished\s*\)/);
    expect(gate, 'the finish must be gated on if (batchFinished), not its negation').toHaveLength(1);
    expect(gate[0].lockBlock, 'the batchFinished gate runs after the lock is released').toBeNull();
    // The gated block is what ends the JS-timer keepalive and invalidates the app record.
    expect(hunk.newSide.map(javaCode).join(' ')).toMatch(
      /if\s*\(\s*batchFinished\s*\)\s*\{\s*maybeFinishHeadlessTask\(appScopeKey\)/
    );
    for (const call of [/\bmaybeFinishHeadlessTask\(/, /\bhandler\.postDelayed\(/]) {
      const calls = probeLockState(hunk.newSide, call);
      expect(calls, `${call.source} is called`).not.toHaveLength(0);
      expect(
        calls.map((match) => match.lockBlock),
        `${call.source} must run outside every lock block`
      ).toEqual(calls.map(() => null));
    }
  });

  it('derives executeTask\'s isFirstEvent from the one read, inside that read\'s critical section', () => {
    const hunk = findHunk(loadHunks(), 'rewrites executeTask\'s sEvents block', (candidate) =>
      candidate.oldSide.some((line) => line.includes('isFirstEvent'))
    );
    const reads = probeLockState(hunk.newSide, /\bsEvents\.get\(appScopeKey\)/);
    expect(reads).toHaveLength(1);
    expect(reads[0].lockBlock).not.toBeNull();
    expect(
      probeLockState(hunk.newSide, /\bisFirstEvent\s*=\s*appEvents\s*==\s*null\s*;/).map((match) => match.lockBlock),
      'isFirstEvent must be computed from the same read, in the same critical section'
    ).toEqual([reads[0].lockBlock]);
    // This hunk ends at the lock's closing brace, so the `if (isFirstEvent)` that guards
    // maybeStartHeadlessTask is unchanged context outside every hunk and cannot be seen here.
    expect(
      probeLockState(hunk.newSide, /\bmaybeStartHeadlessTask\(/).filter((match) => match.lockBlock !== null),
      'a headless start must never run inside the lock'
    ).toEqual([]);
  });

  it('calls nothing that leaves the class while holding the lock (no lock cycle)', () => {
    // A denylist, not an allowlist: the lock bodies are tiny, and an allowlist of Java map and
    // list operations would fail on every harmless local-variable edit. A denylist only fails on
    // the thing the comment at sEvents promises never happens.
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

  it('finds in its hunks all the guarded accesses hand-counted in the pinned pristine file', () => {
    const oldSide = loadHunks().flatMap((hunk) => hunk.oldSide);
    expect(countMatches(oldSide, /\bsEvents\./)).toBe(PRISTINE_SEVENTS_ACCESSES);
    expect(countMatches(oldSide, /\bsTaskCallbacks\./)).toBe(PRISTINE_STASKCALLBACKS_ACCESSES);
  });
});

/** The first expo-task-manager release that guards a null app loader itself (expo/expo#54355). */
const FIRST_VERSION_WITH_UPSTREAM_GUARD: readonly [number, number, number] = [58, 0, 15];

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

describe('expo-task-manager: the null HeadlessAppLoader guard comes from upstream', () => {
  // The patch carried this guard (a push to a KILLED app) until 58.0.15, which ships it as
  // expo/expo#54355, so the hunk was dropped on 2026-12-04. That is safe only while the lockfile
  // installs 58.0.15 or later. On an older version the lock hunks could still apply cleanly, and
  // the killed-app crash would come back with every check green.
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
