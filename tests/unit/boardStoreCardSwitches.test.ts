/**
 * boardStore's share of the desktop's Settings > Task > Cards switches, from
 * the board snapshot: Priority and Labels (protocol 0.29.0), then Pull
 * requests, Artifacts and Issues (0.33.0).
 *
 * Mutations seen failing: the ingest's `?? true` turned into `=== true` (the
 * absent case stored false), and either selector's fallback turned to false
 * (the no-board cases). For Issues (task #185): the ingest storing a constant
 * true, and `selectShowTaskIssues` reading `showTaskArtifacts`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  selectShowTaskArtifacts,
  selectShowTaskIssues,
  selectShowTaskLabels,
  selectShowTaskPriority,
  selectShowTaskPullRequests,
  useBoardStore,
} from '@/state/boardStore';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';

interface CardSwitches {
  showTaskPriority?: boolean;
  showTaskLabels?: boolean;
  showTaskPullRequests?: boolean;
  showTaskArtifacts?: boolean;
  showTaskIssues?: boolean;
}

function applySwitches(projectId: string, fields: CardSwitches): void {
  useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId, tasks: [], ...fields }));
}

describe('boardStore and the card switches', () => {
  beforeEach(() => {
    useBoardStore.getState().reset();
  });

  describe.each([
    ['showTaskPriority', selectShowTaskPriority],
    ['showTaskLabels', selectShowTaskLabels],
    ['showTaskPullRequests', selectShowTaskPullRequests],
    ['showTaskArtifacts', selectShowTaskArtifacts],
    ['showTaskIssues', selectShowTaskIssues],
  ] as const)('%s', (field, select) => {
    it.each([
      ['true as true', true, true],
      ['false as false', false, false],
      ['absent (an older desktop) as true', undefined, true],
    ])('stores %s', (_label, wireValue, expected) => {
      applySwitches('project-1', wireValue === undefined ? {} : { [field]: wireValue });

      expect(useBoardStore.getState().boardsByProjectId['project-1'][field]).toBe(expected);
    });

    it('is selected true for no project and a project with no board yet, so nothing blinks out while a board loads', () => {
      expect(select(useBoardStore.getState(), null)).toBe(true);
      expect(select(useBoardStore.getState(), 'project-1')).toBe(true);
    });

    it('is selected as the snapshot set it, for that project only', () => {
      applySwitches('project-1', { [field]: false });

      expect(select(useBoardStore.getState(), 'project-1')).toBe(false);
      expect(select(useBoardStore.getState(), 'project-2')).toBe(true);
    });

    it('follows the next snapshot, since the desktop raises no event for its settings', () => {
      applySwitches('project-1', { [field]: false });
      applySwitches('project-1', { [field]: true });

      expect(select(useBoardStore.getState(), 'project-1')).toBe(true);
    });
  });
});
