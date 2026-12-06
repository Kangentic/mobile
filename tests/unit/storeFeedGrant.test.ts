/**
 * reconcileSessionsFromBoards and the 'read-stream' grant (protocol 0.33.0).
 *
 * A phone without 'read-stream' must ask for no stream at all: each would be
 * refused, so the desired set handed to the subscription manager is EMPTY even
 * though the board lists live sessions. With the grant, the same board yields
 * the live session ids. The two arms share one board so the grant is the only
 * difference.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubscriptionManager } from '@/channel/subscriptionManager';
import { reconcileSessionsFromBoards } from '@/connection/storeFeed';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { boardSnapshotFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import type { CapabilityVerb } from '@kangentic/protocol';

const PROJECT_ID = 'project-grant';
const SESSION_IDS = ['sess-grant-a', 'sess-grant-b'];

describe('reconcileSessionsFromBoards asks for streams only with read-stream granted', () => {
  const setDesiredStreams = vi.fn();
  const subscriptions = { setDesiredStreams } as unknown as SubscriptionManager;

  const applyBoardWithGrant = (grantedCapabilities: CapabilityVerb[]): void => {
    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({
        projectId: PROJECT_ID,
        view: 'sessions',
        grantedCapabilities,
        tasks: SESSION_IDS.map((sessionId, index) => boardTaskFixture({ id: `task-grant-${index}`, session_id: sessionId })),
      }),
    );
  };

  const desiredStreams = (): Set<string> => {
    expect(setDesiredStreams).toHaveBeenCalledTimes(1);
    return new Set(setDesiredStreams.mock.calls[0][0] as Iterable<string>);
  };

  beforeEach(() => {
    setDesiredStreams.mockReset();
    useActivityStore.getState().reset();
    useBoardStore.getState().reset();
  });

  afterEach(() => {
    useActivityStore.getState().reset();
    useBoardStore.getState().reset();
  });

  it('hands over every live session id when read-stream is granted', () => {
    applyBoardWithGrant(['read-board', 'read-stream']);

    reconcileSessionsFromBoards(subscriptions);

    expect(desiredStreams()).toEqual(new Set(SESSION_IDS));
  });

  it('hands over an empty set when read-stream is not granted, though the board lists live sessions', () => {
    applyBoardWithGrant(['read-board']);
    expect(Object.keys(useBoardStore.getState().boardsByProjectId[PROJECT_ID].tasksById)).toHaveLength(SESSION_IDS.length);

    reconcileSessionsFromBoards(subscriptions);

    expect(desiredStreams().size).toBe(0);
  });
});
