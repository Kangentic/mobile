/**
 * The workflow rules the phone ports from the desktop (protocol 0.21.0, task
 * #116). Expectations come from the desktop's own sources, not from the port:
 * workflow-lock.ts (who may move a card), board-workflow.ts (Archive),
 * workflow-waiting.ts (the waiting footer's words), workflow-graph.ts (the
 * color clamp), workflow-service.ts (the get_workflow shape) and
 * workflow-layout.ts (layers by longest path).
 */
import { describe, expect, it } from 'vitest';
import type { BoardTaskWire, BoardTaskWorkflowWire, JsonValue } from '@kangentic/protocol';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import { workflowAllowsMove, workflowBlocksArchive, workflowMoveTargetIds } from '@/workflow/workflowMove';
import {
  normalizeWorkflowState,
  workflowCountLabel,
  workflowSlotNumber,
  workflowStateLabel,
  workflowStripLabel,
} from '@/workflow/workflowState';
import { workflowWaitingFooter } from '@/workflow/workflowWaiting';
import {
  WORKFLOW_DONE_SECTION_KEY,
  groupWorkflowMembers,
  parseWorkflowDetail,
  parseWorkflowList,
  workflowDoneCount,
  workflowRunDepths,
  type WorkflowDetail,
  type WorkflowMember,
} from '@/workflow/workflowView';

function workflowFixture(overrides: Partial<BoardTaskWorkflowWire> = {}): BoardTaskWorkflowWire {
  return {
    id: 'workflow-1',
    title: 'Checkout hardening',
    project_id: 'project-1',
    state: 'running',
    color_slot: 5,
    route: ['lane-doing', 'lane-review'],
    waiting_for: [],
    lock_reason: '#14 is locked while Checkout hardening runs.',
    gate_target_id: null,
    ...overrides,
  };
}

function memberFixture(overrides: Partial<WorkflowMember> = {}): WorkflowMember {
  return {
    key: '#1',
    taskId: 'task-1',
    displayId: 1,
    projectId: 'project-1',
    board: null,
    title: 'A task',
    columnName: 'Doing',
    place: 'working',
    waitsFor: [],
    ...overrides,
  };
}

describe('normalizeWorkflowState', () => {
  it('keeps the four states the desktop sends', () => {
    expect(['running', 'paused', 'draft', 'done'].map(normalizeWorkflowState)).toEqual(['running', 'paused', 'draft', 'done']);
  });

  it('reads a state it does not know as running, the strictest reading for a move', () => {
    expect(normalizeWorkflowState('archived')).toBe('running');
    expect(normalizeWorkflowState('')).toBe('running');
  });

  it("words each state as the desktop's chip does", () => {
    expect(['running', 'paused', 'draft', 'done'].map((state) => workflowStateLabel(normalizeWorkflowState(state)))).toEqual([
      'Running',
      'Paused',
      'Draft',
      'Finished',
    ]);
  });
});

describe('workflowSlotNumber', () => {
  it('clamps to 1-6 and reads anything unreadable as 1, as workflowColor does', () => {
    expect(workflowSlotNumber(3)).toBe(3);
    expect(workflowSlotNumber(0)).toBe(1);
    expect(workflowSlotNumber(9)).toBe(6);
    expect(workflowSlotNumber(-2)).toBe(1);
    expect(workflowSlotNumber(Number.NaN)).toBe(1);
    expect(workflowSlotNumber(4.6)).toBe(5);
  });
});

describe('workflowCountLabel', () => {
  it('counts done of all once started, and tasks before', () => {
    expect(workflowCountLabel('running', 1, 6)).toBe('1 of 6');
    expect(workflowCountLabel('paused', 0, 4)).toBe('0 of 4');
    expect(workflowCountLabel('draft', 0, 5)).toBe('5 tasks');
    expect(workflowCountLabel('draft', 0, 1)).toBe('1 task');
  });
});

describe('workflowStripLabel', () => {
  it('names the workflow and says whether it is paused', () => {
    expect(workflowStripLabel(workflowFixture({ state: 'paused' }))).toEqual({ title: 'Checkout hardening', colorSlot: 5, paused: true });
    expect(workflowStripLabel(workflowFixture())?.paused).toBe(false);
    expect(workflowStripLabel(null)).toBeNull();
  });
});

describe('workflowAllowsMove (the desktop lock, mobile origin)', () => {
  const move = (workflow: BoardTaskWorkflowWire | null, toColumnId: string, toRole: string | null = null, held = false) =>
    workflowAllowsMove({ workflow, fromColumnId: 'lane-doing', toColumnId, toRole, held });

  it('lets an ordinary task go anywhere', () => {
    expect(move(null, 'lane-todo', 'todo')).toBe(true);
    expect(move(null, 'lane-review')).toBe(true);
  });

  it('always allows a move within the same column', () => {
    expect(move(workflowFixture(), 'lane-doing')).toBe(true);
  });

  /** Task #180 item 4. Mutation seen failing: the To Do check ahead of the paused one. */
  it('lets a paused workflow card go anywhere, To Do included', () => {
    const paused = workflowFixture({ state: 'paused', lock_reason: null });
    expect(move(paused, 'lane-review')).toBe(true);
    expect(move(paused, 'lane-done', 'done')).toBe(true);
    expect(move(paused, 'lane-todo', 'todo')).toBe(true);
  });

  it('lets a draft or finished workflow card go anywhere, To Do included', () => {
    expect(move(workflowFixture({ state: 'done', lock_reason: null }), 'lane-todo', 'todo')).toBe(true);
    expect(move(workflowFixture({ state: 'draft', lock_reason: null }), 'lane-todo', 'todo')).toBe(true);
  });

  it('treats an unknown state as running, so a new desktop state never unlocks a card', () => {
    expect(move(workflowFixture({ state: 'archived', lock_reason: null }), 'lane-review')).toBe(false);
  });

  it('lets a held card of a draft or finished workflow go free, To Do included', () => {
    expect(move(workflowFixture({ state: 'done', lock_reason: null }), 'lane-todo', 'todo', true)).toBe(true);
  });

  /**
   * Desktop v0.55.0 (ec403ad81, workflow-lock.ts): in motion, locked; stopped,
   * the owner's. The desktop says a running card has stopped with a null
   * `lock_reason`, and `gate_target_id` only names the likeliest next column.
   * Its rows say `automations_pausable: false` on a running workflow (7aff391f1,
   * the same release), which is how the phone knows this desktop.
   */
  describe('on a desktop that moves stopped cards (v0.55.0)', () => {
    const current = (overrides: Partial<BoardTaskWorkflowWire> = {}): BoardTaskWorkflowWire =>
      workflowFixture({ automations_pausable: false, ...overrides });

    /**
     * Mutation seen failing: deleting the stopped-card branch in
     * workflowAllowsMove, so only the named column opened: Merge and Done
     * came back refused.
     */
    it('lets a stopped card go to any column but To Do, not just the one it names', () => {
      const stopped = current({ lock_reason: null, gate_target_id: 'lane-review' });
      expect(move(stopped, 'lane-review')).toBe(true);
      expect(move(stopped, 'lane-merge')).toBe(true);
      expect(move(stopped, 'lane-done', 'done')).toBe(true);
      expect(move(stopped, 'lane-todo', 'todo')).toBe(false);
    });

    it('lets a stopped card move when the desktop names no next column', () => {
      const stopped = current({ lock_reason: null, gate_target_id: null });
      expect(move(stopped, 'lane-review')).toBe(true);
      expect(move(stopped, 'lane-todo', 'todo')).toBe(false);
    });

    it('refuses every column for a card in motion, To Do included', () => {
      const inMotion = current();
      expect(move(inMotion, 'lane-review')).toBe(false);
      expect(move(inMotion, 'lane-done', 'done')).toBe(false);
      expect(move(inMotion, 'lane-todo', 'todo')).toBe(false);
    });

    /**
     * This desktop has no hold in its lock, and a hold can outlive its
     * migration in Done, where the card stays locked. Mutation seen failing:
     * moving `if (check.held) return true` above the stopped-card branch
     * opened the locked card.
     */
    it('does not let a leftover hold open a locked card', () => {
      expect(move(current(), 'lane-review', null, true)).toBe(false);
    });

    /**
     * Mutation seen failing: dropping the raw `workflow.state === 'running'`
     * guard from the stopped-card branch, so a state this app does not know
     * (normalized to running), with no lock, opened every column.
     */
    it('keeps a card of an unknown workflow state locked, even with no lock', () => {
      expect(move(current({ state: 'archived', lock_reason: null }), 'lane-review')).toBe(false);
    });

    it('keeps the paused, draft and finished rules', () => {
      expect(move(current({ state: 'paused', lock_reason: null }), 'lane-review')).toBe(true);
      expect(move(current({ state: 'paused', lock_reason: null }), 'lane-todo', 'todo')).toBe(true);
      expect(move(workflowFixture({ state: 'done', lock_reason: null, automations_pausable: true }), 'lane-todo', 'todo')).toBe(true);
    });
  });

  /**
   * A desktop before v0.55.0: `automations_pausable` is true on every workflow
   * row (v0.51.0 to v0.54.0) or absent (before protocol 0.25.0), and a null
   * lock on a running card meant held or in a human gate. Each case runs for
   * both, since both refuse every column but the gate's target.
   */
  describe.each([
    ['true (v0.51.0 to v0.54.0)', { automations_pausable: true }],
    ['absent (before protocol 0.25.0)', {}],
  ] as const)('on an older desktop, automations_pausable %s', (_label, pausable: Partial<BoardTaskWorkflowWire>) => {
    const older = (overrides: Partial<BoardTaskWorkflowWire> = {}): BoardTaskWorkflowWire => workflowFixture({ ...pausable, ...overrides });

    /**
     * Mutation seen failing: reading the desktop as `automations_pausable !==
     * true`, so the absent case took the stopped-card branch and opened Merge.
     */
    it('opens only the gate target to a running card in a human gate', () => {
      const gated = older({ lock_reason: null, gate_target_id: 'lane-review' });
      expect(move(gated, 'lane-review')).toBe(true);
      expect(move(gated, 'lane-merge')).toBe(false);
      expect(move(gated, 'lane-todo', 'todo')).toBe(false);
    });

    it('refuses every column for a locked running card', () => {
      expect(move(older(), 'lane-review')).toBe(false);
      expect(move(older(), 'lane-done', 'done')).toBe(false);
      expect(move(older(), 'lane-todo', 'todo')).toBe(false);
    });

    /**
     * Kangentic #923 (protocol 0.25.0): a card whose own automations are paused
     * moves by hand like a paused workflow's card while the rest of its workflow
     * runs (the desktop's `byHand && taskHeld` before v0.55.0). Mutation seen
     * failing: dropping `if (check.held) return true` left every one refused.
     */
    it('lets a held card of a running workflow go anywhere but To Do', () => {
      const running = older({ lock_reason: null });
      expect(move(running, 'lane-review', null, true)).toBe(true);
      expect(move(running, 'lane-done', 'done', true)).toBe(true);
      expect(move(running, 'lane-todo', 'todo', true)).toBe(false);
    });

    // The hold is checked before the gate, as that desktop did, so a stale gate
    // (the optimistic flip lands before the snapshot that drops it) cannot pin it.
    it('does not limit a held card to a human gate it still carries', () => {
      const gated = older({ lock_reason: null, gate_target_id: 'lane-review' });
      expect(move(gated, 'lane-merge', null, true)).toBe(true);
      expect(move(gated, 'lane-merge')).toBe(false);
    });
  });
});

describe('workflowMoveTargetIds (the columns the Move sheet and the long-press hub offer)', () => {
  const columns = [
    boardColumnFixture({ id: 'lane-todo', name: 'To Do', role: 'todo', position: 0 }),
    boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, position: 1 }),
    boardColumnFixture({ id: 'lane-review', name: 'Review', role: null, position: 2 }),
    boardColumnFixture({ id: 'lane-merge', name: 'Merge', role: null, position: 3 }),
    boardColumnFixture({ id: 'lane-done', name: 'Done', role: 'done', position: 4 }),
  ];
  // The card sits in Doing in every case below, on a desktop that asks before a
  // move deletes work, except where a case says otherwise.
  const targetIds = (workflow: BoardTaskWorkflowWire | null): string[] =>
    [...workflowMoveTargetIds(boardTaskFixture({ swimlane_id: 'lane-doing', workflow }), columns, true)].sort();

  it('offers an ordinary task every column but its own', () => {
    expect(targetIds(null)).toEqual(['lane-done', 'lane-merge', 'lane-review', 'lane-todo']);
  });

  it("offers a running card in a human gate only the gate's target, on a desktop before v0.55.0", () => {
    expect(targetIds(workflowFixture({ lock_reason: null, gate_target_id: 'lane-review' }))).toEqual(['lane-review']);
  });

  it('offers a stopped card every other column but To Do, and a card in motion nothing, on a v0.55.0 desktop', () => {
    expect(targetIds(workflowFixture({ lock_reason: null, gate_target_id: 'lane-review', automations_pausable: false }))).toEqual([
      'lane-done',
      'lane-merge',
      'lane-review',
    ]);
    expect(targetIds(workflowFixture({ automations_pausable: false }))).toEqual([]);
  });

  it('offers a running card outside a gate nothing, so the hub can disable Move', () => {
    expect(targetIds(workflowFixture())).toEqual([]);
  });

  it('offers a draft, paused or finished workflow card every other column, To Do included', () => {
    for (const state of ['draft', 'paused', 'done']) {
      expect(targetIds(workflowFixture({ state, lock_reason: null }))).toEqual(['lane-done', 'lane-merge', 'lane-review', 'lane-todo']);
    }
  });

  // The hold comes from the row's own `automations_disabled`, so the hub's Move
  // and the Move sheet open for a held card without any caller passing it.
  it('offers a held running card every other column but To Do, read from the row', () => {
    const heldTask = boardTaskFixture({ swimlane_id: 'lane-doing', workflow: workflowFixture({ lock_reason: null }), automations_disabled: true });
    expect([...workflowMoveTargetIds(heldTask, columns, true)].sort()).toEqual(['lane-done', 'lane-merge', 'lane-review']);
  });

  /**
   * Task #182. A move into To Do deletes the task's work, and only a desktop
   * with protocol 0.34.0 refuses it until the person has been asked. v1.9.0
   * refused these two cards itself, so on an older desktop the phone still does.
   */
  describe('To Do, on a desktop that cannot ask before a move deletes work', () => {
    const EVERY_OTHER_COLUMN = ['lane-done', 'lane-merge', 'lane-review', 'lane-todo'];
    const ARCHIVED_AT = '2026-12-01T10:00:00.000Z';
    const targetsOf = (task: Partial<BoardTaskWire>, desktopAsksFirst: boolean): string[] =>
      [...workflowMoveTargetIds(boardTaskFixture({ swimlane_id: 'lane-doing', ...task }), columns, desktopAsksFirst)].sort();

    /**
     * Mutations seen failing: dropping the `archived_at` clause (both finished
     * cards were offered "lane-todo"), and dropping the paused one (both paused
     * cards were).
     */
    it.each([
      ['a finished card', { swimlane_id: 'lane-done', archived_at: ARCHIVED_AT }, ['lane-doing', 'lane-merge', 'lane-review']],
      [
        'a finished card of a finished workflow',
        { swimlane_id: 'lane-done', archived_at: ARCHIVED_AT, workflow: workflowFixture({ state: 'done', lock_reason: null }) },
        ['lane-doing', 'lane-merge', 'lane-review'],
      ],
      ["a paused workflow's card", { workflow: workflowFixture({ state: 'paused', lock_reason: null }) }, ['lane-done', 'lane-merge', 'lane-review']],
      [
        'a held card of a paused workflow',
        { workflow: workflowFixture({ state: 'paused', lock_reason: null }), automations_disabled: true },
        ['lane-done', 'lane-merge', 'lane-review'],
      ],
    ])('is not offered to %s, which keeps every other column', (_label, task, expected) => {
      expect(targetsOf(task, false)).toEqual(expected);
      // A desktop that asks leaves it open, To Do included.
      expect(targetsOf(task, true)).toEqual([...expected, 'lane-todo']);
    });

    // The controls: v1.9.0 offered these To Do on every desktop, so they stay.
    it.each([
      ['an ordinary card', {}],
      ["a draft workflow's card", { workflow: workflowFixture({ state: 'draft', lock_reason: null }) }],
      ["a finished workflow's card still on the board", { workflow: workflowFixture({ state: 'done', lock_reason: null }) }],
    ])('is still offered to %s', (_label, task) => {
      expect(targetsOf(task, false)).toEqual(EVERY_OTHER_COLUMN);
      expect(targetsOf(task, true)).toEqual(EVERY_OTHER_COLUMN);
    });
  });

  /**
   * Mutation seen failing: removing `if (column.id === task.swimlane_id) continue;`.
   * `workflowAllowsMove` accepts a move within the card's own column for every
   * state ("always allows a move within the same column"), so without that line
   * the card's own column joins every set above: "lane-doing" shows up in the
   * ordinary, paused, draft and done sets, and a running card outside a gate
   * is offered ['lane-doing'] instead of nothing.
   */
  it("never offers the task's own column, whatever its workflow", () => {
    const workflows: (BoardTaskWorkflowWire | null)[] = [
      null,
      workflowFixture(),
      workflowFixture({ lock_reason: null, gate_target_id: 'lane-review' }),
      workflowFixture({ state: 'paused', lock_reason: null }),
      workflowFixture({ state: 'draft', lock_reason: null }),
      workflowFixture({ state: 'done', lock_reason: null }),
    ];
    for (const workflow of workflows) {
      expect(targetIds(workflow)).not.toContain('lane-doing');
    }
  });
});

describe('workflowBlocksArchive', () => {
  it('refuses Archive for every workflow task in every state, as sendAwayRefusal does', () => {
    for (const state of ['running', 'paused', 'draft', 'done']) expect(workflowBlocksArchive(workflowFixture({ state }))).toBe(true);
    expect(workflowBlocksArchive(null)).toBe(false);
    expect(workflowBlocksArchive(undefined)).toBe(false);
  });
});

describe('workflowWaitingFooter (the desktop waitingLabel)', () => {
  it('names one blocker, counts several, and lets a blocker win over the pause', () => {
    expect(workflowWaitingFooter(workflowFixture({ waiting_for: ['#14'] }), 'todo', false)).toEqual({ label: 'Blocked by #14...', paused: false });
    expect(workflowWaitingFooter(workflowFixture({ waiting_for: ['#14', '#15'] }), 'todo', false)).toEqual({ label: 'Blocked by 2 tasks...', paused: false });
    expect(workflowWaitingFooter(workflowFixture({ state: 'paused', waiting_for: ['#14'] }), 'todo', false)).toEqual({ label: 'Blocked by #14...', paused: false });
  });

  it('says Paused or Queued when nothing blocks it', () => {
    expect(workflowWaitingFooter(workflowFixture({ state: 'paused' }), 'todo', false)).toEqual({ label: 'Paused', paused: true });
    expect(workflowWaitingFooter(workflowFixture(), 'todo', false)).toEqual({ label: 'Queued...', paused: false });
  });

  /**
   * Kangentic #923: the engine starts no held task, so a held card in a
   * running workflow reads Paused rather than Queued. Mutation seen failing:
   * dropping `|| held` turned the first expectation back into "Queued...".
   */
  it('says Paused for a held task in a running workflow, while a blocker still wins', () => {
    expect(workflowWaitingFooter(workflowFixture(), 'todo', true)).toEqual({ label: 'Paused', paused: true });
    expect(workflowWaitingFooter(workflowFixture({ waiting_for: ['#6'] }), 'todo', true)).toEqual({ label: 'Blocked by #6...', paused: false });
  });

  it('says nothing outside To Do, for a draft or done workflow, or an ordinary task', () => {
    expect(workflowWaitingFooter(workflowFixture(), null, false)).toBeNull();
    expect(workflowWaitingFooter(workflowFixture({ state: 'done' }), 'todo', false)).toBeNull();
    expect(workflowWaitingFooter(workflowFixture({ state: 'draft' }), 'todo', false)).toBeNull();
    expect(workflowWaitingFooter(null, 'todo', false)).toBeNull();
    expect(workflowWaitingFooter(workflowFixture(), null, true)).toBeNull();
    expect(workflowWaitingFooter(workflowFixture({ state: 'draft' }), 'todo', true)).toBeNull();
  });
});

describe('parseWorkflowList', () => {
  it('reads the list and skips rows it cannot', () => {
    const value: JsonValue = [
      { id: 'workflow-1', title: 'Checkout hardening', state: 'running' },
      { id: 'workflow-2', title: 'Pricing', state: 'mystery' },
      { title: 'No id' },
      'not a row',
    ];
    expect(parseWorkflowList(value)).toEqual([
      { id: 'workflow-1', title: 'Checkout hardening', state: 'running', shownState: 'running' },
      { id: 'workflow-2', title: 'Pricing', state: 'running', shownState: 'running' },
    ]);
  });

  /** The desktop's `shownState`: a running workflow whose every working task has a paused agent is shown as paused. */
  it('keeps the stored state and reads the shown one beside it', () => {
    expect(parseWorkflowList([{ id: 'workflow-1', title: 'Checkout hardening', state: 'running', shownState: 'paused' }])).toEqual([
      { id: 'workflow-1', title: 'Checkout hardening', state: 'running', shownState: 'paused' },
    ]);
  });

  it('reads anything but an array as no workflows', () => {
    expect(parseWorkflowList({ note: 'list_workflows completed.' })).toEqual([]);
  });
});

describe('parseWorkflowDetail', () => {
  it("reads the workflow, its home and its tasks, skipping a task it cannot read", () => {
    const value: JsonValue = {
      workflow: { id: 'workflow-1', title: 'Checkout hardening', state: 'paused', color_slot: 5, brief: 'unused' },
      homeProjectId: 'project-home',
      tasks: [
        { key: '#13', taskId: 'task-13', displayId: 13, projectId: 'project-home', board: null, title: 'Done one', column: 'Done', place: 'done', route: [], waitsFor: [] },
        { key: '#7', taskId: 'task-7', displayId: 7, projectId: 'project-other', board: 'storefront', title: 'Elsewhere', column: 'Doing', place: 'working', route: ['Doing'], waitsFor: ['#13'] },
        { key: '#8', title: 'No project' },
      ],
    };
    const detail = parseWorkflowDetail(value, 'project-asked');
    expect(detail?.state).toBe('paused');
    expect(detail?.shownState).toBe('paused');
    expect(detail?.homeProjectId).toBe('project-home');
    expect(detail?.members.map((member) => member.key)).toEqual(['#13', '#7']);
    expect(detail?.members[1]?.board).toBe('storefront');
    expect(detail ? workflowDoneCount(detail) : null).toBe(1);
  });

  it("reads the shown state from beside the workflow, and leaves the stored one alone", () => {
    const value: JsonValue = { workflow: { id: 'workflow-1', title: 'T', state: 'running' }, shownState: 'paused', tasks: [] };
    const detail = parseWorkflowDetail(value, 'project-asked');
    expect(detail?.state).toBe('running');
    expect(detail?.shownState).toBe('paused');
  });

  it('falls back to the asked project and slot 1, and is null without a readable workflow', () => {
    const detail = parseWorkflowDetail({ workflow: { id: 'workflow-1', title: 'T' }, tasks: [] }, 'project-asked');
    expect(detail?.homeProjectId).toBe('project-asked');
    expect(detail?.colorSlot).toBe(1);
    expect(detail?.state).toBe('running');
    expect(parseWorkflowDetail({ tasks: [] }, 'project-asked')).toBeNull();
    expect(parseWorkflowDetail({ note: 'get_workflow completed.' }, 'project-asked')).toBeNull();
  });
});

describe('workflowRunDepths (layers by longest path)', () => {
  it('puts each task one past the furthest task it waits for', () => {
    const members = [
      memberFixture({ key: '#13', place: 'done' }),
      memberFixture({ key: '#14', waitsFor: ['#13'] }),
      memberFixture({ key: '#15', waitsFor: ['#13'] }),
      memberFixture({ key: '#16', waitsFor: ['#14'] }),
      memberFixture({ key: '#17', waitsFor: ['#14', '#15', '#16'] }),
      memberFixture({ key: '#18' }),
    ];
    const depths = workflowRunDepths(members);
    expect(members.map((member) => depths.get(member))).toEqual([0, 1, 1, 2, 3, 0]);
  });

  it('matches a task on another board by its board-named key, and ignores a key it cannot find', () => {
    const other = memberFixture({ key: '#7', board: 'storefront', projectId: 'project-other' });
    const waiting = memberFixture({ key: '#9', waitsFor: ['#7 on "storefront"', 'a task on "gone" that could not be read'] });
    const depths = workflowRunDepths([other, waiting]);
    expect(depths.get(waiting)).toBe(1);
  });

  it('does not loop on a cycle', () => {
    const first = memberFixture({ key: '#1', waitsFor: ['#2'] });
    const second = memberFixture({ key: '#2', waitsFor: ['#1'] });
    const depths = workflowRunDepths([first, second]);
    expect(depths.size).toBe(2);
  });
});

describe('groupWorkflowMembers (design V6)', () => {
  const columns = [
    boardColumnFixture({ id: 'lane-todo', name: 'To Do', role: 'todo', position: 0 }),
    boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, position: 1 }),
    boardColumnFixture({ id: 'lane-review', name: 'Review', role: null, position: 2 }),
    boardColumnFixture({ id: 'lane-done', name: 'Done', role: 'done', position: 3 }),
  ];

  function detailOf(members: WorkflowMember[], state: WorkflowDetail['state'] = 'running'): WorkflowDetail {
    return { id: 'workflow-1', title: 'Checkout hardening', state, shownState: state, colorSlot: 5, homeProjectId: 'project-1', members };
  }

  it('groups by board column in board order, only the columns holding a task, Done last', () => {
    const members = [
      memberFixture({ key: '#13', taskId: 'task-13', displayId: 13, place: 'done', columnName: 'Done' }),
      memberFixture({ key: '#15', taskId: 'task-15', displayId: 15, columnName: 'Review' }),
      memberFixture({ key: '#16', taskId: 'task-16', displayId: 16, place: 'todo', columnName: 'To Do', waitsFor: ['#15'] }),
      memberFixture({ key: '#18', taskId: 'task-18', displayId: 18, place: 'todo', columnName: 'To Do' }),
    ];
    const sections = groupWorkflowMembers({ detail: detailOf(members), columnsByProjectId: { 'project-1': columns }, rowFor: () => null });
    expect(sections.map((section) => section.name)).toEqual(['To Do', 'Review', 'Done']);
    // Inside To Do, the task that can start next comes first.
    expect(sections[0]?.members.map((member) => member.key)).toEqual(['#18', '#16']);
  });

  it("takes a loaded task's column from its live row over the workflow's older read", () => {
    const members = [memberFixture({ key: '#15', taskId: 'task-15', columnName: 'Doing' })];
    const liveRow = boardTaskFixture({ id: 'task-15', swimlane_id: 'lane-review' });
    const sections = groupWorkflowMembers({
      detail: detailOf(members),
      columnsByProjectId: { 'project-1': columns },
      rowFor: (member) => (member.taskId === 'task-15' ? liveRow : null),
    });
    expect(sections.map((section) => section.name)).toEqual(['Review']);
  });

  it("puts a planned task in To Do and a task on another board's To Do in the same section", () => {
    const otherColumns = [boardColumnFixture({ id: 'other-backlog', name: 'Backlog', role: 'todo', position: 0 })];
    const members = [
      memberFixture({ key: 'plan-1', taskId: null, displayId: null, place: 'planned', columnName: 'To Do (created at Start)' }),
      memberFixture({ key: '#3', taskId: 'other-3', projectId: 'project-other', board: 'storefront', place: 'todo', columnName: 'Backlog' }),
    ];
    const sections = groupWorkflowMembers({
      detail: detailOf(members, 'draft'),
      columnsByProjectId: { 'project-1': columns, 'project-other': otherColumns },
      rowFor: () => null,
    });
    expect(sections.map((section) => section.name)).toEqual(['To Do']);
    expect(sections[0]?.members).toHaveLength(2);
  });

  it("files a task whose live row sits in a Done column under Done, whatever the workflow's older read said", () => {
    const members = [
      memberFixture({ key: '#15', taskId: 'task-15', columnName: 'Doing', place: 'working' }),
      memberFixture({ key: '#16', taskId: 'task-16', columnName: 'Doing', place: 'working' }),
    ];
    const liveRow = boardTaskFixture({ id: 'task-15', swimlane_id: 'lane-done' });
    const sections = groupWorkflowMembers({
      detail: detailOf(members),
      columnsByProjectId: { 'project-1': columns },
      rowFor: (member) => (member.taskId === 'task-15' ? liveRow : null),
    });
    expect(sections.map((section) => section.name)).toEqual(['Doing', 'Done']);
    expect(sections[1]?.key).toBe(WORKFLOW_DONE_SECTION_KEY);
    expect(sections[1]?.members.map((member) => member.key)).toEqual(['#15']);
  });

  it('files an archived task under Done even though its live row still names a working column', () => {
    const members = [memberFixture({ key: '#15', taskId: 'task-15', columnName: 'Doing', place: 'working' })];
    const archivedRow = boardTaskFixture({ id: 'task-15', swimlane_id: 'lane-doing', archived_at: '2026-10-16T12:00:00.000Z' });
    const sections = groupWorkflowMembers({ detail: detailOf(members), columnsByProjectId: { 'project-1': columns }, rowFor: () => archivedRow });
    expect(sections.map((section) => section.key)).toEqual([WORKFLOW_DONE_SECTION_KEY]);
  });

  it("puts a column only another board has after the home board's columns, and Done last of all", () => {
    const otherColumns = [
      boardColumnFixture({ id: 'other-qa', name: 'QA', role: null, position: 0 }),
      boardColumnFixture({ id: 'other-done', name: 'Shipped', role: 'done', position: 1 }),
    ];
    const members = [
      memberFixture({ key: '#2', displayId: 2, taskId: 'task-2', projectId: 'project-other', board: 'storefront', columnName: 'QA' }),
      memberFixture({ key: '#3', displayId: 3, taskId: 'task-3', projectId: 'project-other', board: 'storefront', columnName: 'Shipped', place: 'done' }),
      memberFixture({ key: '#15', displayId: 15, taskId: 'task-15', columnName: 'Review' }),
    ];
    const sections = groupWorkflowMembers({
      detail: detailOf(members),
      columnsByProjectId: { 'project-1': columns, 'project-other': otherColumns },
      rowFor: () => null,
    });
    // Home order puts Review first, the foreign QA column follows, and Done closes even
    // though the home board's own Done column (index 3) would otherwise rank before QA.
    expect(sections.map((section) => section.name)).toEqual(['Review', 'QA', 'Done']);
    // The Done heading takes the HOME board's Done column, not the other board's name for it.
    expect(sections[2]?.column?.id).toBe('lane-done');
  });

  it('merges a working column of the same name across boards into one section', () => {
    const otherColumns = [boardColumnFixture({ id: 'other-doing', name: 'Doing', role: null, position: 0 })];
    const members = [
      memberFixture({ key: '#15', displayId: 15, taskId: 'task-15', columnName: 'Doing' }),
      memberFixture({ key: '#2', displayId: 2, taskId: 'task-2', projectId: 'project-other', board: 'storefront', columnName: 'Doing' }),
    ];
    const sections = groupWorkflowMembers({
      detail: detailOf(members),
      columnsByProjectId: { 'project-1': columns, 'project-other': otherColumns },
      rowFor: () => null,
    });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.members.map((member) => member.key)).toEqual(['#2', '#15']);
  });

  it('orders equal-depth tasks by number, an unnumbered task last, then by title', () => {
    const members = [
      memberFixture({ key: 'plan-b', taskId: null, displayId: null, place: 'planned', title: 'Bravo', columnName: 'To Do (created at Start)' }),
      memberFixture({ key: 'plan-a', taskId: null, displayId: null, place: 'planned', title: 'Alpha', columnName: 'To Do (created at Start)' }),
      memberFixture({ key: '#9', displayId: 9, taskId: 'task-9', place: 'todo', title: 'Zulu', columnName: 'To Do' }),
    ];
    const sections = groupWorkflowMembers({ detail: detailOf(members, 'draft'), columnsByProjectId: { 'project-1': columns }, rowFor: () => null });
    expect(sections[0]?.members.map((member) => member.key)).toEqual(['#9', 'plan-a', 'plan-b']);
  });
});
