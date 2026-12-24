/**
 * The mock desktop's prompt wait kinds and its pause behaviour, driven through a
 * REAL ChannelController over the loopback - the exact stack the shipped demo
 * pairing and `dev:mock` run.
 *
 * Two holes these close, both invisible in every other test:
 *
 *  - Protocol 0.26.0 wait kind. A real desktop reports an AskUserQuestion wait as
 *    a `question` and a permission wait as an `approval`, on the live activity
 *    event AND on a read-stream snapshot. If the mock stops stamping either, the
 *    demo silently draws one wait mark where the app has two (the bubble and the
 *    shield), and nothing else fails.
 *  - Pause. Pausing a task takes its pending prompt with it, so the desktop's
 *    read-stream reports that prompt as `permission` pending:false (without it the
 *    paused agent's prompt card stayed answerable on the phone). And pausing a
 *    STATIC task (any live card but the streaming one) holds a later message for
 *    the task's next agent exactly as the streaming task does (protocol 0.26.0:
 *    held and answered delivered, never delivered to the dying session, never
 *    refused as unknown).
 *
 * The mock schedules its beats on `setTimeout`: the permission prompt raises at
 * the 20th second of the feed and the question prompt ten seconds after the first
 * is answered, so the clock is faked AFTER the session establishes (the handshake
 * resolves on microtasks and real timers, and must not fight a fake clock it was
 * never meant to interact with, see tests/helpers/async.ts). Loopback frames
 * deliver on `queueMicrotask`, which the fake clock leaves alone, so awaiting a
 * verb needs no timer advance. Same harness as mockDesktopCommandTerminals.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BridgeEvent } from '@kangentic/protocol';
import { ChannelController } from '@/channel';
import {
  createMockDesktop,
  MOCK_IDLE_STATIC_SESSION,
  staticSessionSeedTranscriptForTest,
  type MockDesktop,
} from '@/connection/mockDesktop';
import { questionRoundKeystrokes } from '@/conversation/promptKeystrokes';
import { waitUntil } from '../helpers/async';

/** The streaming task and session ids - not exported by mockDesktop.ts, so named here the same way the routing test names them. */
const MOCK_STREAMING_SESSION_ID = 'mock-session-1';
const MOCK_STREAMING_TASK_ID = 'mock-task-1';
const MOCK_PROJECT_IDS = ['mock-project', 'mock-project-relay'] as const;

/**
 * The mock raises its Bash permission prompt on the 20th feed tick (a one second
 * interval), so this clears it by half a tick. Held as a literal on purpose:
 * importing the mock's own cadence would make the case track whatever the mock says.
 */
const PERMISSION_PROMPT_RAISED_AFTER_MS = 20_500;
/** The question raises ten seconds after the permission answer lands (plus the 50 ms the clear takes). */
const QUESTION_PROMPT_RAISED_AFTER_MS = 10_500;
/** Longer than the mock's agent shutdown after a pause (1.2 s), so the session has ended. */
const PAUSE_SHUTDOWN_DONE_AFTER_MS = 1_500;

let mockDesktop: MockDesktop;
let controller: ChannelController;
let feedEvents: BridgeEvent[];

async function connectToNewMock(): Promise<void> {
  feedEvents = [];
  mockDesktop = createMockDesktop();
  controller = new ChannelController({
    identity: mockDesktop.identity,
    desktopStaticPublicKey: mockDesktop.desktopStaticPublicKey,
    relayUrl: 'loopback://prompts-and-pause-test',
    transport: mockDesktop.phoneTransport,
  });
  for (const kind of ['terminal', 'transcript', 'activity', 'board'] as const) {
    controller.feed.on(kind, (event) => feedEvents.push(event));
  }
  await controller.connect();
  await mockDesktop.start();
  await waitUntil(() => controller.session.isEstablished, { label: 'loopback session establishes' });
  vi.useFakeTimers();
}

function disconnect(): void {
  // Real timers FIRST: the controller's own timers were created on the real
  // clock before the fake one was installed, and a fake clearTimeout cannot
  // clear a native timer. The mock's fake timers die with the fake clock.
  vi.useRealTimers();
  controller.dispose();
  mockDesktop.dispose();
}

beforeEach(connectToNewMock);
afterEach(disconnect);

function eventsFor(kind: BridgeEvent['kind'], sessionId: string): BridgeEvent[] {
  return feedEvents.filter((event) => event.kind === kind && 'sessionId' in event && event.sessionId === sessionId);
}

/** The prompt ids the session raised (`pending` true) or cleared (`pending` false), in order. */
function permissionPromptIds(sessionId: string, pending: boolean): string[] {
  return eventsFor('activity', sessionId).flatMap((event) =>
    event.kind === 'activity' && event.payload.type === 'permission' && event.payload.pending === pending ? [event.payload.promptId] : [],
  );
}

/** The `reason` of every activity event that put the session in the `permission` state, in order. */
function permissionWaitReasons(sessionId: string) {
  return eventsFor('activity', sessionId).flatMap((event) =>
    event.kind === 'activity' && event.payload.type === 'activity' && event.payload.state === 'permission' && event.payload.reason
      ? [event.payload.reason]
      : [],
  );
}

/**
 * Which tool the streaming transcript says a prompt is waiting on. A prompt id is
 * `<sessionId>:<toolUseId>` (the wire convention), so this ties each id to the
 * card the user sees (a Bash permission, an AskUserQuestion) without reading the
 * mock's own prompt constants back.
 */
async function toolNameAwaitedBy(promptId: string): Promise<string | undefined> {
  const window = await controller.verbs.readTranscriptWindow(MOCK_STREAMING_SESSION_ID);
  for (const entry of window.entries) {
    if (entry.kind !== 'assistant') continue;
    for (const block of entry.blocks) {
      if (block.type === 'tool_use' && `${MOCK_STREAMING_SESSION_ID}:${block.id}` === promptId) return block.name;
    }
  }
  return undefined;
}

/** Subscribes the streaming session (which starts the mock's feed) and lets the clock reach the permission prompt. */
async function raisePermissionPrompt(): Promise<string> {
  await controller.verbs.readStreamSubscribe(MOCK_STREAMING_SESSION_ID, { terminal: false });
  await vi.advanceTimersByTimeAsync(PERMISSION_PROMPT_RAISED_AFTER_MS);
  const raisedPromptIds = permissionPromptIds(MOCK_STREAMING_SESSION_ID, true);
  expect(raisedPromptIds, 'the mock raised exactly one prompt by now').toHaveLength(1);
  return raisedPromptIds[0];
}

/** Answers the permission prompt and lets the clock reach the AskUserQuestion that follows it. */
async function raiseQuestionPrompt(permissionPromptId: string): Promise<string> {
  await controller.verbs.answerPermissionPrompt({
    sessionId: MOCK_STREAMING_SESSION_ID,
    promptId: permissionPromptId,
    keystrokes: '1\r',
  });
  await vi.advanceTimersByTimeAsync(QUESTION_PROMPT_RAISED_AFTER_MS);
  const raisedPromptIds = permissionPromptIds(MOCK_STREAMING_SESSION_ID, true);
  expect(raisedPromptIds, 'the question followed the answered permission prompt').toHaveLength(2);
  return raisedPromptIds[1];
}

describe('prompt wait kind (protocol 0.26.0)', () => {
  it('reports the Bash permission prompt as an approval wait, on the live event and on a snapshot', async () => {
    const permissionPromptId = await raisePermissionPrompt();
    // Non-vacuity: the prompt under test IS the Bash permission card.
    await expect(toolNameAwaitedBy(permissionPromptId)).resolves.toBe('Bash');

    expect(permissionWaitReasons(MOCK_STREAMING_SESSION_ID)).toEqual([
      { kind: 'permission', since: expect.any(Number), waitKind: 'approval' },
    ]);

    // A re-subscribe taken while the prompt is pending carries the same kind.
    const snapshot = await controller.verbs.readStreamSubscribe(MOCK_STREAMING_SESSION_ID, { terminal: false });
    expect(snapshot.awaitedPromptId).toBe(permissionPromptId);
    expect(snapshot.activity.state).toBe('permission');
    expect(snapshot.activity.reason).toEqual({ kind: 'permission', since: expect.any(Number), waitKind: 'approval' });
  });

  it('reports the AskUserQuestion prompt as a question wait, on the live event and on a snapshot', async () => {
    const permissionPromptId = await raisePermissionPrompt();
    const questionPromptId = await raiseQuestionPrompt(permissionPromptId);
    // Non-vacuity: the second prompt IS the AskUserQuestion card, not another permission.
    await expect(toolNameAwaitedBy(questionPromptId)).resolves.toBe('AskUserQuestion');

    // Both waits, in order: the approval first, then the question.
    expect(permissionWaitReasons(MOCK_STREAMING_SESSION_ID)).toEqual([
      { kind: 'permission', since: expect.any(Number), waitKind: 'approval' },
      { kind: 'permission', since: expect.any(Number), waitKind: 'question' },
    ]);

    const snapshot = await controller.verbs.readStreamSubscribe(MOCK_STREAMING_SESSION_ID, { terminal: false });
    expect(snapshot.awaitedPromptId).toBe(questionPromptId);
    expect(snapshot.activity.state).toBe('permission');
    expect(snapshot.activity.reason).toEqual({ kind: 'permission', since: expect.any(Number), waitKind: 'question' });
  });
});

/**
 * A real tool call never repeats an id, and its result names it. The phone keeps
 * an answered question by its prompt id, so a repeated id would open the next
 * one as Sent, and a result under another id would leave this one unanswered in
 * the transcript. A mock asks its single question once, so two of them take two
 * mocks, as a reconnect does.
 */
describe('the single question', () => {
  async function raiseSingleQuestion(): Promise<string> {
    return raiseQuestionPrompt(await raisePermissionPrompt());
  }

  /** Mutation seen failing: a fixed tool id in raiseQuestionPrompt ("expected 'mock-session-1:mock-question-1'
   * not to be 'mock-session-1:mock-question-1'"). */
  it('never repeats its prompt id, across reconnects', async () => {
    const first = await raiseSingleQuestion();
    disconnect();
    await connectToNewMock();
    const second = await raiseSingleQuestion();

    expect(second).not.toBe(first);
  });

  /** Mutation seen failing: toolUseId 'mock-tool-3' on the question's tool_result. */
  it('answers under the id it asked with', async () => {
    const promptId = await raiseSingleQuestion();
    await controller.verbs.answerPermissionPrompt({ sessionId: MOCK_STREAMING_SESSION_ID, promptId, keystrokes: '2' });
    await vi.advanceTimersByTimeAsync(1_000);

    const window = await controller.verbs.readTranscriptWindow(MOCK_STREAMING_SESSION_ID);
    const answeredToolIds = window.entries.flatMap((entry) =>
      entry.kind === 'tool_result' && entry.content === 'User selected option 2.' ? [entry.toolUseId] : [],
    );
    expect(answeredToolIds.map((toolUseId) => `${MOCK_STREAMING_SESSION_ID}:${toolUseId}`)).toEqual([promptId]);
  });
});

/** Task #194: several questions in one call, on the same kind of dialog a real desktop types the keys into. */
describe('the /questions command', () => {
  const PICKS = [[0], [1], [0, 2], [3]];

  async function raiseRound(): Promise<string> {
    await controller.verbs.readStreamSubscribe(MOCK_STREAMING_SESSION_ID, { terminal: false });
    await controller.verbs.sendUserMessage(MOCK_STREAMING_SESSION_ID, '/questions');
    await vi.advanceTimersByTimeAsync(10);
    const promptId = permissionPromptIds(MOCK_STREAMING_SESSION_ID, true).at(-1);
    if (promptId === undefined) throw new Error('the mock raised no question');
    return promptId;
  }

  async function questionsAskedBy(promptId: string): Promise<{ multiSelect: boolean }[]> {
    const window = await controller.verbs.readTranscriptWindow(MOCK_STREAMING_SESSION_ID);
    for (const entry of window.entries) {
      if (entry.kind !== 'assistant') continue;
      for (const block of entry.blocks) {
        if (block.type !== 'tool_use' || `${MOCK_STREAMING_SESSION_ID}:${block.id}` !== promptId) continue;
        return (block.input as unknown as { questions: { multiSelect: boolean }[] }).questions;
      }
    }
    throw new Error(`no question behind ${promptId}`);
  }

  it('keeps the prompt pending until the last key, then reports every pick', async () => {
    const promptId = await raiseRound();
    const questions = await questionsAskedBy(promptId);
    expect(questions.map((question) => question.multiSelect)).toEqual([false, false, true, false]);
    expect(permissionWaitReasons(MOCK_STREAMING_SESSION_ID).at(-1)).toEqual({ kind: 'permission', since: expect.any(Number), waitKind: 'question' });

    const keystrokes = questionRoundKeystrokes(questions, PICKS);
    for (const [keyIndex, key] of keystrokes.entries()) {
      expect(permissionPromptIds(MOCK_STREAMING_SESSION_ID, false), `before key ${keyIndex}`).toEqual([]);
      await controller.verbs.answerPermissionPrompt({ sessionId: MOCK_STREAMING_SESSION_ID, promptId, keystrokes: key });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(permissionPromptIds(MOCK_STREAMING_SESSION_ID, false)).toEqual([promptId]);

    await vi.advanceTimersByTimeAsync(1_000);
    const window = await controller.verbs.readTranscriptWindow(MOCK_STREAMING_SESSION_ID);
    const results = window.entries.flatMap((entry) => (entry.kind === 'tool_result' ? [entry.content] : []));
    expect(results.at(-1)).toContain('"Unit (vitest)"');
    expect(results.at(-1)).toContain('"Account home"');
    expect(results.at(-1)).toContain('"Chrome, Firefox"');
    expect(results.at(-1)).toContain('"Hold it"');
  });

  /**
   * The phone keeps an answered question by its prompt id, and a reconnect
   * builds a new mock. With a repeated id the new question would open as Sent.
   */
  it('never repeats a question id, across reconnects either', async () => {
    const first = await raiseRound();
    const second = await raiseRound();
    disconnect();
    await connectToNewMock();
    const afterReconnect = await raiseRound();
    expect(new Set([first, second, afterReconnect]).size).toBe(3);
  });
});

describe('pausing the streaming task with a prompt pending', () => {
  it('clears the pending prompt on the stream, so the paused agent\'s card is no longer answerable', async () => {
    const permissionPromptId = await raisePermissionPrompt();
    // Non-vacuity: nothing has cleared it yet, and no answer was sent, so the
    // clear below can only be the pause's doing.
    expect(permissionPromptIds(MOCK_STREAMING_SESSION_ID, false)).toEqual([]);

    await expect(controller.verbs.pauseSession({ taskId: MOCK_STREAMING_TASK_ID, projectId: 'mock-project' })).resolves.toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(10);

    expect(permissionPromptIds(MOCK_STREAMING_SESSION_ID, false)).toEqual([permissionPromptId]);
  });
});

describe('pausing a static task', () => {
  const STATIC_SESSION_ID = MOCK_IDLE_STATIC_SESSION.sessionId;
  const STATIC_TASK_ID = MOCK_IDLE_STATIC_SESSION.taskId;

  async function projectHolding(taskId: string): Promise<string> {
    for (const projectId of MOCK_PROJECT_IDS) {
      const snapshot = await controller.verbs.readBoardSubscribe(projectId, { view: 'full' });
      if (snapshot.tasks.some((task) => task.id === taskId)) return projectId;
    }
    throw new Error(`no board holds ${taskId}`);
  }

  async function pauseStaticTask(): Promise<void> {
    const projectId = await projectHolding(STATIC_TASK_ID);
    await expect(controller.verbs.pauseSession({ taskId: STATIC_TASK_ID, projectId })).resolves.toEqual({ ok: true });
  }

  it('holds a message sent while its agent is shutting down, rather than delivering it to the dying session', async () => {
    const seedLength = staticSessionSeedTranscriptForTest(MOCK_IDLE_STATIC_SESSION).length;
    const windowBeforePause = await controller.verbs.readTranscriptWindow(STATIC_SESSION_ID);
    expect(windowBeforePause.totalEntries).toBe(seedLength);

    await pauseStaticTask();
    // The agent is still shutting down: its session has not ended, and the mock
    // still holds the live conversation. Only the held-message check stands
    // between this send and that transcript.
    expect(eventsFor('activity', STATIC_SESSION_ID).some((event) => event.kind === 'activity' && event.payload.type === 'session-ended')).toBe(false);

    await expect(controller.verbs.sendUserMessage(STATIC_SESSION_ID, 'Lower the cap to 3.')).resolves.toEqual({ delivered: true });
    await vi.advanceTimersByTimeAsync(10);

    // Held, not delivered: the conversation gained nothing, on the window and on the feed.
    const windowAfterSend = await controller.verbs.readTranscriptWindow(STATIC_SESSION_ID);
    expect(windowAfterSend.totalEntries).toBe(windowBeforePause.totalEntries);
    expect(windowAfterSend.revision).toBe(windowBeforePause.revision);
    expect(eventsFor('transcript', STATIC_SESSION_ID)).toHaveLength(0);
  });

  it('still holds a message once the session has ended, rather than refusing it as an unknown session', async () => {
    await pauseStaticTask();
    await vi.advanceTimersByTimeAsync(PAUSE_SHUTDOWN_DONE_AFTER_MS);

    // Non-vacuity: the live row is really gone, so the answer below is the
    // hold and not the static session routing it used to take.
    expect(eventsFor('activity', STATIC_SESSION_ID).some((event) => event.kind === 'activity' && event.payload.type === 'session-ended')).toBe(true);
    await expect(controller.verbs.readStreamSubscribe(STATIC_SESSION_ID, { terminal: false })).rejects.toThrow(/No such session/);

    await expect(controller.verbs.sendUserMessage(STATIC_SESSION_ID, 'Lower the cap to 3.')).resolves.toEqual({ delivered: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(eventsFor('transcript', STATIC_SESSION_ID)).toHaveLength(0);
  });
});

/**
 * Protocol 0.29.0, as the mock sends it (task #161, decisions A1 and B1): who
 * paused each paused row, and the desktop's card Priority and Labels switches
 * at their default. Read back through a real board snapshot, so the parse the
 * app runs is the one under test.
 *
 * On the resume on open: the mock now keys it on `paused_by === 'idle'`, where
 * it used to key on the row's shape (a parked row still names its session).
 * The two rules agree on every row the mock can reach today, so these cases
 * pin the outcomes, not which rule produced them.
 */
describe('who paused a task, and the card switches (protocol 0.29.0)', () => {
  const MOCK_PAUSED_TASK_ID = 'mock-task-paused';
  const STATIC_TASK_ID = MOCK_IDLE_STATIC_SESSION.taskId;
  /** Longer than the mock's resume gap (2.5 s), so the successor has bound. */
  const RESUME_SETTLED_AFTER_MS = 3_000;

  async function projectHolding(taskId: string): Promise<string> {
    for (const projectId of MOCK_PROJECT_IDS) {
      const snapshot = await controller.verbs.readBoardSubscribe(projectId, { view: 'full' });
      if (snapshot.tasks.some((task) => task.id === taskId)) return projectId;
    }
    throw new Error(`no board holds ${taskId}`);
  }

  async function boardRow(taskId: string) {
    const projectId = await projectHolding(taskId);
    const snapshot = await controller.verbs.readBoardSubscribe(projectId, { view: 'full' });
    const row = snapshot.tasks.find((task) => task.id === taskId);
    if (row === undefined) throw new Error(`the board lost ${taskId}`);
    return { projectId, row };
  }

  it('sends every card switch on, in both projects', async () => {
    for (const projectId of MOCK_PROJECT_IDS) {
      const snapshot = await controller.verbs.readBoardSubscribe(projectId, { view: 'full' });
      expect(snapshot.showTaskPriority, projectId).toBe(true);
      expect(snapshot.showTaskLabels, projectId).toBe(true);
      expect(snapshot.showTaskPullRequests, projectId).toBe(true);
      expect(snapshot.showTaskArtifacts, projectId).toBe(true);
    }
  });

  it('says the idle timeout paused the parked card, and resumes it on an open', async () => {
    const { projectId, row } = await boardRow(MOCK_PAUSED_TASK_ID);
    expect(row.paused).toBe(true);
    expect(row.paused_by).toBe('idle');

    await expect(controller.verbs.startSession({ taskId: MOCK_PAUSED_TASK_ID, projectId, trigger: 'open' })).resolves.toEqual({
      ok: true,
      outcome: 'starting',
    });
  });

  it('says a person paused a task, declines an open of it, and clears who paused it on a Resume', async () => {
    const { projectId } = await boardRow(STATIC_TASK_ID);
    await expect(controller.verbs.pauseSession({ taskId: STATIC_TASK_ID, projectId })).resolves.toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(PAUSE_SHUTDOWN_DONE_AFTER_MS);

    const paused = (await boardRow(STATIC_TASK_ID)).row;
    expect(paused.paused).toBe(true);
    expect(paused.paused_by).toBe('held');

    // A person's pause is never lifted by an open.
    await expect(controller.verbs.startSession({ taskId: STATIC_TASK_ID, projectId, trigger: 'open' })).resolves.toEqual({
      ok: true,
      outcome: 'not-eligible',
    });

    // The Resume button's start lifts it, and who paused it follows `paused`.
    await expect(controller.verbs.startSession({ taskId: STATIC_TASK_ID, projectId })).resolves.toEqual({ ok: true, outcome: 'starting' });
    await vi.advanceTimersByTimeAsync(RESUME_SETTLED_AFTER_MS);
    const resumed = (await boardRow(STATIC_TASK_ID)).row;
    expect(resumed.paused).toBe(false);
    expect(resumed.paused_by).toBeNull();
  });

  it('reads nobody on a row nothing paused', async () => {
    const { row } = await boardRow(STATIC_TASK_ID);
    expect(row.paused).toBe(false);
    expect(row.paused_by).toBeNull();
  });
});
