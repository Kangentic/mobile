/**
 * boardStore's protocol 0.28.0 share: whether the desktop offers the resume on
 * open, and the project's priority scale.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { CapabilityVerb, PriorityLevelWire } from '@kangentic/protocol';
import {
  desktopAsksBeforeDeletingWork,
  selectAttachmentsOffered,
  selectPriorityScale,
  selectPullRequestChecksOffered,
  selectResumeOnOpenOffered,
  useBoardStore,
} from '@/state/boardStore';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';

const SCALE: PriorityLevelWire[] = [
  { label: 'None', color: '#888888' },
  { label: 'Low', color: '#22aa44' },
  { label: 'Urgent', color: '#ff0000' },
];

function applyFlags(projectId: string, fields: { resumeOnOpenOffered?: boolean; priorities?: PriorityLevelWire[] }): void {
  useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId, tasks: [], ...fields }));
}

describe('boardStore and the 0.28.0 board fields', () => {
  beforeEach(() => {
    useBoardStore.getState().reset();
  });

  describe('resumeOnOpenOffered', () => {
    it.each([
      ['true', true, true],
      ['false', false, false],
      ['absent', undefined, false],
    ])('stores %s as %s', (_label, wireValue, expected) => {
      applyFlags('project-1', wireValue === undefined ? {} : { resumeOnOpenOffered: wireValue });

      expect(useBoardStore.getState().boardsByProjectId['project-1'].resumeOnOpenOffered).toBe(expected);
    });

    it('is selected false for no project and an unknown project, true once a snapshot offers it', () => {
      expect(selectResumeOnOpenOffered(useBoardStore.getState(), null)).toBe(false);
      expect(selectResumeOnOpenOffered(useBoardStore.getState(), 'project-1')).toBe(false);

      applyFlags('project-1', { resumeOnOpenOffered: true });
      expect(selectResumeOnOpenOffered(useBoardStore.getState(), 'project-1')).toBe(true);
      expect(selectResumeOnOpenOffered(useBoardStore.getState(), 'project-2')).toBe(false);
    });
  });

  describe('pullRequestChecksOffered (protocol 0.34.0)', () => {
    function applyChecksOffered(wireValue: boolean | undefined, grantedCapabilities?: CapabilityVerb[]): void {
      useBoardStore.getState().applyBoardSnapshot(
        boardSnapshotFixture({
          projectId: 'project-1',
          tasks: [],
          ...(wireValue === undefined ? {} : { pullRequestChecksOffered: wireValue }),
          ...(grantedCapabilities === undefined ? {} : { grantedCapabilities }),
        }),
      );
    }

    it.each([
      ['true', true, true],
      ['false', false, false],
      ['absent', undefined, false],
    ])('reads %s as %s', (_label, wireValue, expected) => {
      applyChecksOffered(wireValue);

      expect(selectPullRequestChecksOffered(useBoardStore.getState(), 'project-1')).toBe(expected);
      expect(selectPullRequestChecksOffered(useBoardStore.getState(), 'project-2')).toBe(false);
      expect(selectPullRequestChecksOffered(useBoardStore.getState(), null)).toBe(false);
    });

    /** The flag says what the desktop serves, whatever this phone holds, so the grant is checked here. */
    it('is off without read-diff, which reads the checks', () => {
      applyChecksOffered(true, ['read-board', 'send-user-message']);
      expect(selectPullRequestChecksOffered(useBoardStore.getState(), 'project-1')).toBe(false);

      applyChecksOffered(true, ['read-board', 'read-diff']);
      expect(selectPullRequestChecksOffered(useBoardStore.getState(), 'project-1')).toBe(true);
    });

    /**
     * Task #182: the same flag, as "this desktop refuses a move that would
     * delete work until the person has been asked". Mutations seen failing:
     * returning `true` whatever the board says, and weighing the `read-diff`
     * grant as the checks' own selector does.
     */
    describe('as the sign of a desktop that asks before it deletes work', () => {
      it.each([
        ['true', true, true],
        ['false', false, false],
        ['absent', undefined, false],
      ])('reads %s as %s', (_label, wireValue, expected) => {
        applyChecksOffered(wireValue);

        expect(desktopAsksBeforeDeletingWork(useBoardStore.getState().boardsByProjectId['project-1'])).toBe(expected);
      });

      it('reads a board that is not loaded as a desktop that cannot ask', () => {
        expect(desktopAsksBeforeDeletingWork(null)).toBe(false);
      });

      it('does not look at the grant, unlike the checks', () => {
        applyChecksOffered(true, ['read-board', 'move-task']);

        expect(selectPullRequestChecksOffered(useBoardStore.getState(), 'project-1')).toBe(false);
        expect(desktopAsksBeforeDeletingWork(useBoardStore.getState().boardsByProjectId['project-1'])).toBe(true);
      });
    });
  });

  describe('attachmentsOffered (protocol 0.32.0)', () => {
    function applyAttachmentsOffered(projectId: string, wireValue: boolean | undefined): void {
      useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId, tasks: [], ...(wireValue === undefined ? {} : { attachmentsOffered: wireValue }) }));
    }

    it.each([
      ['true', true, true],
      ['false', false, false],
      ['absent', undefined, false],
    ])('stores %s as %s', (_label, wireValue, expected) => {
      applyAttachmentsOffered('project-1', wireValue);

      expect(useBoardStore.getState().boardsByProjectId['project-1'].attachmentsOffered).toBe(expected);
    });

    it('is selected false for no project and an unknown project, true once a snapshot offers it', () => {
      expect(selectAttachmentsOffered(useBoardStore.getState(), null)).toBe(false);
      expect(selectAttachmentsOffered(useBoardStore.getState(), 'project-1')).toBe(false);

      applyAttachmentsOffered('project-1', true);
      expect(selectAttachmentsOffered(useBoardStore.getState(), 'project-1')).toBe(true);
      expect(selectAttachmentsOffered(useBoardStore.getState(), 'project-2')).toBe(false);
    });
  });

  describe('priorities', () => {
    it('keeps the scale the snapshot carried', () => {
      applyFlags('project-1', { priorities: SCALE });

      expect(useBoardStore.getState().boardsByProjectId['project-1'].priorities).toEqual(SCALE);
    });

    it('stores null when the snapshot carries none (an older desktop)', () => {
      applyFlags('project-1', {});

      expect(useBoardStore.getState().boardsByProjectId['project-1'].priorities).toBeNull();
    });

    it('is selected null for no project and an unknown project, and the stored array once a snapshot carries one', () => {
      expect(selectPriorityScale(useBoardStore.getState(), null)).toBeNull();
      expect(selectPriorityScale(useBoardStore.getState(), 'project-1')).toBeNull();

      applyFlags('project-1', { priorities: SCALE });
      const state = useBoardStore.getState();
      expect(selectPriorityScale(state, 'project-1')).toBe(state.boardsByProjectId['project-1'].priorities);
      expect(selectPriorityScale(state, 'project-2')).toBeNull();
    });
  });
});
