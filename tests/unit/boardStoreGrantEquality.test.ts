/**
 * The board store keeps its stored grant array when a snapshot carries the
 * same verbs, so a subscriber to it does not re-run on every board refresh
 * (protocol 0.33.0). That reuse must compare SETS: the protocol's parser drops
 * unknown verbs but never de-duplicates, so a grant read `['a', 'a']` and then
 * `['a', 'b']` has the same length and every earlier verb in the later one,
 * yet `b` was just granted. A length-plus-one-way check kept the old array and
 * left `b` dimmed until the next real change.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { selectIsGranted, useBoardStore } from '@/state/boardStore';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';

const PROJECT_ID = 'project-grant-equality';

describe('applyBoardSnapshot grant reuse', () => {
  beforeEach(() => {
    useBoardStore.getState().reset();
  });

  it('takes a grant that gained a verb even when the earlier one repeated a verb to the same length', () => {
    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({ projectId: PROJECT_ID, grantedCapabilities: ['read-board', 'read-board'] }),
    );
    expect(selectIsGranted(useBoardStore.getState(), 'read-stream')).toBe(false);

    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({ projectId: PROJECT_ID, grantedCapabilities: ['read-board', 'read-stream'] }),
    );

    expect(selectIsGranted(useBoardStore.getState(), 'read-stream')).toBe(true);
  });

  it('takes a grant that lost a verb even when the later one repeats a verb to the same length', () => {
    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({ projectId: PROJECT_ID, grantedCapabilities: ['read-board', 'read-stream'] }),
    );

    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({ projectId: PROJECT_ID, grantedCapabilities: ['read-board', 'read-board'] }),
    );

    expect(selectIsGranted(useBoardStore.getState(), 'read-stream')).toBe(false);
  });

  it('keeps the stored array for the same verbs in another order, so a subscriber does not re-run', () => {
    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({ projectId: PROJECT_ID, grantedCapabilities: ['read-board', 'read-stream'] }),
    );
    const stored = useBoardStore.getState().grantedCapabilities;

    useBoardStore.getState().applyBoardSnapshot(
      boardSnapshotFixture({ projectId: PROJECT_ID, grantedCapabilities: ['read-stream', 'read-board'] }),
    );

    expect(useBoardStore.getState().grantedCapabilities).toBe(stored);
  });
});
