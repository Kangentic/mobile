/**
 * The mock desktop's pull request checks (protocol 0.34.0), through a REAL
 * ChannelController over the loopback: what the demo App Review uses draws.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BridgeEvent } from '@kangentic/protocol';
import { CapabilityError, ChannelController } from '@/channel';
import { createMockDesktop, MOCK_CODEX_STATIC_SESSION, type MockDesktop } from '@/connection/mockDesktop';
import { pullRequestProblemCount } from '@/lib/pullRequestChecks';
import { waitUntil } from '../helpers/async';

const MOCK_PROJECT_ID = 'mock-project';
const MOCK_PROJECT_2_ID = 'mock-project-relay';

let mockDesktop: MockDesktop;
let controller: ChannelController;

beforeEach(async () => {
  mockDesktop = createMockDesktop();
  controller = new ChannelController({
    identity: mockDesktop.identity,
    desktopStaticPublicKey: mockDesktop.desktopStaticPublicKey,
    relayUrl: 'loopback://pull-request-checks-test',
    transport: mockDesktop.phoneTransport,
  });
  await controller.connect();
  await mockDesktop.start();
  await waitUntil(() => controller.session.isEstablished, { label: 'loopback session establishes' });
});

afterEach(() => {
  controller.dispose();
  mockDesktop.dispose();
});

/**
 * A card's icon comes from the row's own verdict and the section from the
 * checks, so the two have to say the same thing.
 */
it.each([MOCK_PROJECT_ID, MOCK_PROJECT_2_ID])('lists checks that agree with every card\'s own verdict (%s)', async (projectId) => {
  const board = await controller.verbs.readBoardSubscribe(projectId, { view: 'full' });
  expect(board.pullRequestChecksOffered).toBe(true);
  const linked = board.tasks.filter((task) => task.pr_url !== null);
  expect(linked.length).toBeGreaterThan(0);

  for (const task of linked) {
    const checks = await controller.verbs.readPullRequestChecks({ taskId: task.id, projectId });
    if (task.pr_state === 'merged') {
      expect(checks).toBeNull();
      continue;
    }
    const statuses = checks?.checks.map((check) => check.status) ?? [];
    expect(statuses.includes('failed')).toBe(task.pr_merge_readiness === 'failing' || task.pr_merge_readiness === 'conflicting');
    if (task.pr_merge_readiness === 'ready') expect(statuses.every((status) => status === 'passed')).toBe(true);
    if (task.pr_merge_readiness === 'running' || task.pr_merge_readiness === 'queued') expect(statuses).toContain('pending');
  }
});

describe('Send to agent', () => {
  it('reaches the task\'s own session, with a message the desktop wrote', async () => {
    const transcript: BridgeEvent[] = [];
    controller.feed.on('transcript', (event: BridgeEvent) => transcript.push(event));
    const board = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });
    const task = board.tasks.find((candidate) => candidate.id === MOCK_CODEX_STATIC_SESSION.taskId);
    if (task === undefined) throw new Error('the codex card is gone');
    // Non-vacuity: this is the mock's conflicting pull request.
    expect(task.pr_merge_readiness).toBe('conflicting');
    await controller.verbs.readStreamSubscribe(MOCK_CODEX_STATIC_SESSION.sessionId);
    const checks = await controller.verbs.readPullRequestChecks({ taskId: task.id, projectId: MOCK_PROJECT_ID });

    const answer = await controller.verbs.sendPullRequestProblems({ taskId: task.id, projectId: MOCK_PROJECT_ID });

    expect(answer).toEqual({ outcome: 'sent', count: pullRequestProblemCount(task, checks) });
    await waitUntil(() => transcript.some((event) => JSON.stringify(event).includes('problems to fix')), { label: 'the message lands in the chat' });
  });

  it('is held for a task with no agent running, and refused where nothing needs fixing', async () => {
    const board = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_2_ID, { view: 'full' });
    const failing = board.tasks.find((task) => task.pr_merge_readiness === 'failing');
    if (failing === undefined) throw new Error('the failing pull request is gone');
    await expect(controller.verbs.sendPullRequestProblems({ taskId: failing.id, projectId: MOCK_PROJECT_2_ID })).resolves.toEqual({
      outcome: 'held',
      count: 1,
    });

    await expect(
      controller.verbs.sendPullRequestProblems({ taskId: 'mock-task-1', projectId: MOCK_PROJECT_ID }),
    ).rejects.toBeInstanceOf(CapabilityError);
  });
});
