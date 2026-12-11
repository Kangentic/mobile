/**
 * The mock desktop's `paused_by` (protocol 0.29.0) on a move into Done, driven
 * through a REAL ChannelController over the loopback, the stack the shipped demo
 * pairing and `dev:mock` run.
 *
 * Moving a task into Done suspends a live agent and archives the row. Who paused
 * it must survive that move:
 *
 *  - an idle-paused task keeps `idle` (a suspend that names nobody keeps who
 *    paused first), and
 *  - a task with a live agent reads `system`, the desktop's own pause.
 *
 * The archived row leaves the board snapshot, so it is read back through the
 * `archived` read-board action.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChannelController, unsavedWorkRefusal } from '@/channel';
import { createMockDesktop, MOCK_IDLE_STATIC_SESSION, type MockDesktop } from '@/connection/mockDesktop';
import { waitUntil } from '../helpers/async';

const MOCK_PROJECT_ID = 'mock-project';
const MOCK_PROJECT_2_ID = 'mock-project-relay';
const IDLE_PAUSED_TASK_ID = 'mock-task-paused';
const MOCK_PROJECT_DONE_COLUMN_ID = 'lane-done';
const MOCK_PROJECT_2_DONE_COLUMN_ID = 'lane2-shipped';

let mockDesktop: MockDesktop;
let controller: ChannelController;

beforeEach(async () => {
  mockDesktop = createMockDesktop();
  controller = new ChannelController({
    identity: mockDesktop.identity,
    desktopStaticPublicKey: mockDesktop.desktopStaticPublicKey,
    relayUrl: 'loopback://paused-by-done-move-test',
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

/** The demo App Review uses runs on this mock, so a finished card's Move and Delete have to work in it. */
describe('a finished task in the mock desktop', () => {
  const FINISHED_TASK_ID = `${MOCK_PROJECT_ID}-archived-1`;

  async function archivedIds(): Promise<string[]> {
    const page = await controller.verbs.readBoardArchived(MOCK_PROJECT_ID, {});
    return page.archivedTasks.map((task) => task.id);
  }

  it('moves back out of Done onto the board', async () => {
    expect(await archivedIds()).toContain(FINISHED_TASK_ID);

    await controller.verbs.moveTask({
      projectId: MOCK_PROJECT_ID,
      taskId: FINISHED_TASK_ID,
      targetSwimlaneId: 'lane-executing',
      targetPosition: 0,
    });

    expect(await archivedIds()).not.toContain(FINISHED_TASK_ID);
    const board = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });
    expect(board.tasks.find((task) => task.id === FINISHED_TASK_ID)).toMatchObject({
      swimlane_id: 'lane-executing',
      archived_at: null,
      paused: true,
      resumable: true,
    });
  });

  it('is reset by a move to To Do', async () => {
    await controller.verbs.moveTask({ projectId: MOCK_PROJECT_ID, taskId: FINISHED_TASK_ID, targetSwimlaneId: 'lane-todo', targetPosition: 0 });

    const board = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });
    expect(board.tasks.find((task) => task.id === FINISHED_TASK_ID)).toMatchObject({ archived_at: null, paused: false, resumable: false });
  });

  it('is deleted', async () => {
    await controller.verbs.boardToolWrite('delete_task', { project: MOCK_PROJECT_ID, taskId: FINISHED_TASK_ID });

    expect(await archivedIds()).not.toContain(FINISHED_TASK_ID);
  });
});

/** Protocol 0.34.0's question, which the demo asks too: a task whose Changes lens lists files loses them. */
describe('a mock move that would delete work', () => {
  const LIVE_TASK_ID = 'mock-task-1';

  async function refusedMove(taskId: string, targetSwimlaneId: string): Promise<unknown> {
    return controller.verbs.moveTask({ projectId: MOCK_PROJECT_ID, taskId, targetSwimlaneId, targetPosition: 0 }).then(
      () => null,
      (error: unknown) => unsavedWorkRefusal(error),
    );
  }

  it.each(['lane-todo', MOCK_PROJECT_DONE_COLUMN_ID])('is refused into %s with the counts, and leaves the card alone', async (columnId) => {
    const refusal = await refusedMove(LIVE_TASK_ID, columnId);
    expect(refusal).toEqual({ uncommittedFileCount: expect.any(Number) as number, unpushedCommitCount: 2 });

    const board = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });
    const task = board.tasks.find((candidate) => candidate.id === LIVE_TASK_ID);
    expect(task?.swimlane_id).toBe('lane-executing');
    expect(task?.session_id).not.toBeNull();
  });

  it('goes through to any other column, and once agreed to', async () => {
    expect(await refusedMove(LIVE_TASK_ID, 'lane-code-review')).toBeNull();

    await controller.verbs.moveTask({
      projectId: MOCK_PROJECT_ID,
      taskId: LIVE_TASK_ID,
      targetSwimlaneId: MOCK_PROJECT_DONE_COLUMN_ID,
      targetPosition: 0,
      confirmUnsavedWork: true,
    });
    const archivedPage = await controller.verbs.readBoardArchived(MOCK_PROJECT_ID, {});
    expect(archivedPage.archivedTasks.map((task) => task.id)).toContain(LIVE_TASK_ID);

    // In Done its branch is all it has left, and only To Do deletes that.
    expect(await refusedMove(LIVE_TASK_ID, 'lane-executing')).toBeNull();
  });

  it('counts only the commits for a finished task going back to To Do', async () => {
    await controller.verbs.moveTask({
      projectId: MOCK_PROJECT_ID,
      taskId: LIVE_TASK_ID,
      targetSwimlaneId: MOCK_PROJECT_DONE_COLUMN_ID,
      targetPosition: 0,
      confirmUnsavedWork: true,
    });
    expect(await refusedMove(LIVE_TASK_ID, 'lane-todo')).toEqual({ uncommittedFileCount: 0, unpushedCommitCount: 2 });
  });
});

describe('mock desktop paused_by on a move into Done', () => {
  it('keeps `idle` on an idle-paused task moved into Done', async () => {
    const board = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });
    const pausedTask = board.tasks.find((task) => task.id === IDLE_PAUSED_TASK_ID);
    // Non-vacuity: the row starts idle-paused, so `idle` below is what the move preserved.
    expect(pausedTask?.paused_by).toBe('idle');

    const moved = await controller.verbs.moveTask({
      projectId: MOCK_PROJECT_ID,
      taskId: IDLE_PAUSED_TASK_ID,
      targetSwimlaneId: MOCK_PROJECT_DONE_COLUMN_ID,
      targetPosition: 0,
      confirmUnsavedWork: true,
    });
    expect(moved.ok).toBe(true);

    const archivedPage = await controller.verbs.readBoardArchived(MOCK_PROJECT_ID, {});
    const archivedTask = archivedPage.archivedTasks.find((task) => task.id === IDLE_PAUSED_TASK_ID);
    expect(archivedTask?.paused_by).toBe('idle');
  });

  it('reads `system` on a task with a live agent moved into Done', async () => {
    const liveTaskId = MOCK_IDLE_STATIC_SESSION.taskId;
    const board = await controller.verbs.readBoardSubscribe(MOCK_PROJECT_2_ID, { view: 'full' });
    const liveTask = board.tasks.find((task) => task.id === liveTaskId);
    // Non-vacuity: a live agent and nobody named as the pauser, so `system` below is the move's doing.
    expect(liveTask?.session_id).not.toBeNull();
    expect(liveTask?.paused_by ?? null).toBeNull();

    const moved = await controller.verbs.moveTask({
      projectId: MOCK_PROJECT_2_ID,
      taskId: liveTaskId,
      targetSwimlaneId: MOCK_PROJECT_2_DONE_COLUMN_ID,
      targetPosition: 0,
      confirmUnsavedWork: true,
    });
    expect(moved.ok).toBe(true);

    const archivedPage = await controller.verbs.readBoardArchived(MOCK_PROJECT_2_ID, {});
    const archivedTask = archivedPage.archivedTasks.find((task) => task.id === liveTaskId);
    expect(archivedTask?.paused_by).toBe('system');
  });
});
