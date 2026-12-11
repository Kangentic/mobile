/** What a pull request needs, as Changes' Pull request section reads it (task #180 item 21). */
import { describe, expect, it } from 'vitest';
import type { PullRequestChecksWire, PullRequestCheckStatusWire } from '@kangentic/protocol';
import { boardTaskFixture } from '@/devsupport/desktopFixtures';
import { checksProgress, hasCheckablePullRequest, pullRequestConflicts, pullRequestProblemCount } from '@/lib/pullRequestChecks';

const OPEN = boardTaskFixture({ pr_number: 7, pr_url: 'https://github.com/acme/app/pull/7', pr_state: 'open' });

function checksOf(...statuses: PullRequestCheckStatusWire[]): PullRequestChecksWire {
  return {
    checks: statuses.map((status, index) => ({ id: `check-${index}`, name: `Check ${index}`, group: null, url: '', status })),
    checksPageUrl: null,
  };
}

describe('hasCheckablePullRequest', () => {
  it.each([
    ['open', {}, true],
    ['a draft', { pr_state: 'draft' as const }, true],
    ['merged', { pr_state: 'merged' as const }, false],
    ['closed', { pr_state: 'closed' as const }, false],
    ['of no known state', { pr_state: null }, false],
    ['with no number', { pr_number: null }, false],
    ['with no link', { pr_url: null }, false],
  ])('for one that is %s', (_label, overrides, expected) => {
    expect(hasCheckablePullRequest({ ...OPEN, ...overrides })).toBe(expected);
  });
});

describe('pullRequestProblemCount', () => {
  it('counts each failed check, and a conflict as one more', () => {
    expect(pullRequestProblemCount(OPEN, checksOf('failed', 'passed', 'failed', 'pending', 'skipped'))).toBe(2);
    expect(pullRequestProblemCount({ ...OPEN, pr_merge_readiness: 'conflicting' }, checksOf('failed'))).toBe(2);
    expect(pullRequestProblemCount({ ...OPEN, pr_merge_readiness: 'conflicting' }, null)).toBe(1);
    expect(pullRequestProblemCount(OPEN, null)).toBe(0);
  });

  it('is nothing for one that has merged, whatever its last verdict was', () => {
    const merged = { ...OPEN, pr_state: 'merged' as const, pr_merge_readiness: 'conflicting' as const };
    expect(pullRequestProblemCount(merged, checksOf('failed'))).toBe(0);
    expect(pullRequestConflicts(merged)).toBe(false);
  });
});

describe('checksProgress', () => {
  it('counts every check but the skipped ones', () => {
    expect(checksProgress(checksOf('passed', 'passed', 'skipped', 'pending'))).toEqual({ passed: 2, total: 3, pending: true });
    expect(checksProgress(checksOf('passed', 'passed'))).toEqual({ passed: 2, total: 2, pending: false });
  });

  it('is nothing before a read, and when nothing is left to count', () => {
    expect(checksProgress(null)).toBeNull();
    expect(checksProgress(checksOf())).toBeNull();
    expect(checksProgress(checksOf('skipped'))).toBeNull();
  });
});
