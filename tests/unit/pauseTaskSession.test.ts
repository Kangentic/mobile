/**
 * pauseTaskSession: one `pause-session` per tap (protocol 0.18.0), and the
 * three outcomes the long-press sheet acts on. The desktop answers on ACCEPT,
 * so none of them is "paused": the sheet settles on the board row. What this
 * pins is the split between a refusal (fail, re-read the board) and a timeout
 * (keep waiting, re-read the board), because the desktop said a timed-out
 * pause can still apply: the verb waits for the task lock.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapabilityTimeoutError } from '@/channel/capabilityClient';
import { CapabilityError, UnreadableReplyError } from '@/channel/verbClient';
import { pauseTaskSession } from '@/connection/actions';

const { pauseSession, getActiveConnection, requireSubscriptions, runBootstrap } = vi.hoisted(() => ({
  pauseSession: vi.fn(),
  getActiveConnection: vi.fn(),
  requireSubscriptions: vi.fn(),
  runBootstrap: vi.fn(),
}));

// `refreshSnapshots` is the real one (see resumeTaskSession.test.ts): its one
// outward effect is `runBootstrap`, which is what the refresh tests observe.
vi.mock('@/connection/connectionManager', () => ({
  getActiveConnection,
  reconnectNow: vi.fn(),
  requireSubscriptions,
  requireVerbClient: () => ({ pauseSession }),
}));
vi.mock('@/connection/bootstrap', () => ({ runBootstrap }));
// actions.ts reaches the crash-reporting door, whose Sentry import reads native modules at load.
vi.mock('@/observability/crashReporting', () => ({ reportHandledError: vi.fn() }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
}));

/** An established connection, so `refreshSnapshots` actually re-reads. */
function establishedConnection(): void {
  getActiveConnection.mockReturnValue({ controller: { session: { isEstablished: true } }, verbs: {} });
  requireSubscriptions.mockReturnValue({});
  runBootstrap.mockResolvedValue(undefined);
}

afterEach(() => {
  pauseSession.mockReset();
  getActiveConnection.mockReset();
  requireSubscriptions.mockReset();
  runBootstrap.mockReset();
});

describe('pauseTaskSession', () => {
  it('sends pause-session for the task and reports the accept without re-reading the board', async () => {
    establishedConnection();
    pauseSession.mockResolvedValue({ ok: true });

    await expect(pauseTaskSession('task-1', 'project-1')).resolves.toEqual({ kind: 'accepted' });

    expect(pauseSession).toHaveBeenCalledWith({ taskId: 'task-1', projectId: 'project-1' });
    // The paused row arrives as a board event; an accept needs no re-read.
    expect(runBootstrap).not.toHaveBeenCalled();
  });

  /**
   * The desktop's usual refusal means the phone's view was stale: the session
   * ended or paused since the card drew. The re-read is what takes the Pause
   * away from a row that should not have offered it.
   *
   * Mutation seen failing: dropping the refreshSnapshots call from the
   * CapabilityError branch ("expected spy to be called at least once").
   */
  it('refuses with the desktop\'s own text and re-reads the board', async () => {
    establishedConnection();
    pauseSession.mockRejectedValue(new CapabilityError('pause-session', 'This task has no running session to pause.'));

    await expect(pauseTaskSession('task-1', 'project-1')).resolves.toEqual({
      kind: 'refused',
      message: 'This task has no running session to pause.',
    });
    expect(runBootstrap).toHaveBeenCalled();
  });

  /**
   * The refusal text is peer-supplied display text, so it is trimmed and capped
   * at 160 characters before it reaches the sheet. Whitespace in front pins the
   * trim running before the cap (a cap-then-trim would lose characters).
   *
   * Mutation seen failing: dropping the .slice on the pause path (the message
   * came back 400 characters long).
   */
  it('trims and caps a long desktop refusal at 160 characters', async () => {
    establishedConnection();
    pauseSession.mockRejectedValue(new CapabilityError('pause-session', `   ${'x'.repeat(400)}   `));

    const outcome = await pauseTaskSession('task-1', 'project-1');

    expect(outcome.kind).toBe('refused');
    if (outcome.kind !== 'refused') return;
    expect(outcome.message).toHaveLength(160);
    expect(outcome.message).toBe('x'.repeat(160));
  });

  it('refuses with no text of its own when the desktop\'s refusal is blank', async () => {
    establishedConnection();
    pauseSession.mockRejectedValue(new CapabilityError('pause-session', '   '));

    await expect(pauseTaskSession('task-1', 'project-1')).resolves.toEqual({ kind: 'refused', message: null });
  });

  /**
   * Task #197: the desktop took the pause and only its reply was unreadable, so
   * the board is re-read and the log text stays off the sheet.
   *
   * Mutations seen failing: the inner `isDesktopRefusal` as `instanceof
   * CapabilityError` (the log text shown), and the outer `instanceof
   * CapabilityError` as `isDesktopRefusal` (no re-read).
   */
  it('refuses with no text and re-reads the board when the reply cannot be read', async () => {
    establishedConnection();
    pauseSession.mockRejectedValue(new UnreadableReplyError('pause-session', 'pause-session response is missing "ok"'));

    await expect(pauseTaskSession('task-1', 'project-1')).resolves.toEqual({ kind: 'refused', message: null });
    expect(runBootstrap).toHaveBeenCalledTimes(1);
  });

  /**
   * A timeout is not a failure. The desktop takes the task lock before it
   * pauses, and a long move can hold it past the phone's 10 s, so the pause
   * may land after the phone gave up on the answer. The board is re-read and
   * the caller keeps waiting on the row.
   *
   * Mutation seen failing: removing the CapabilityTimeoutError branch, so the
   * timeout fell through to the generic refusal ("expected { kind: 'refused'
   * ... } to deeply equal { kind: 'unconfirmed' }").
   */
  it('reports a timed-out pause as unconfirmed and re-reads the board, never as a failure', async () => {
    establishedConnection();
    pauseSession.mockRejectedValue(new CapabilityTimeoutError('pause-session'));

    await expect(pauseTaskSession('task-1', 'project-1')).resolves.toEqual({ kind: 'unconfirmed' });
    expect(runBootstrap).toHaveBeenCalled();
  });

  /**
   * The re-read is best-effort and fire-and-forget (the same contract as
   * resumeTaskSession's). If its rejection were left unhandled it would surface
   * as an unhandled promise rejection, and if it were awaited inside the
   * request's catch, its failure would replace the outcome the desktop gave.
   *
   * Mutation seen failing, on each branch in turn: dropping
   * `.catch(() => undefined)` from the refresh (an unhandled rejection was
   * recorded with 'bootstrap failed').
   */
  it.each([
    ['a timeout', () => new CapabilityTimeoutError('pause-session'), { kind: 'unconfirmed' }],
    ['a refusal', () => new CapabilityError('pause-session', 'No.'), { kind: 'refused', message: 'No.' }],
  ])('keeps the outcome of %s, with no unhandled rejection, when the board re-read itself rejects', async (_description, makeError, expectedOutcome) => {
    establishedConnection();
    runBootstrap.mockRejectedValue(new Error('bootstrap failed'));
    pauseSession.mockRejectedValue(makeError());
    const unhandledReasons: unknown[] = [];
    const recordUnhandled = (reason: unknown): void => {
      unhandledReasons.push(reason);
    };
    process.on('unhandledRejection', recordUnhandled);

    try {
      const outcome = await pauseTaskSession('task-1', 'project-1');
      // Lets the rejected re-read settle, and Node's end-of-turn unhandled
      // rejection check run, before anything is asserted.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(runBootstrap).toHaveBeenCalledTimes(1);
      expect(outcome).toEqual(expectedOutcome);
      expect(unhandledReasons).toEqual([]);
    } finally {
      process.off('unhandledRejection', recordUnhandled);
    }
  });

  /**
   * Narrowed a moment before the tap (protocol 0.33.0): the row dims and nothing
   * is said, and the board is NOT re-read (the phone's view was not stale, its
   * grant was). Without the branch it would come back as a `refused` with the
   * desktop's text, plus a re-read.
   *
   * Mutation: removing the `isNotGrantedRefusal` line.
   */
  it('reports a not-granted refusal as its own outcome and does not re-read the board', async () => {
    establishedConnection();
    pauseSession.mockRejectedValue(new CapabilityError('pause-session', 'Not granted', 'not-granted'));

    await expect(pauseTaskSession('task-1', 'project-1')).resolves.toEqual({ kind: 'not-granted' });
    expect(runBootstrap).not.toHaveBeenCalled();
  });

  it('fails outright, with no text of its own, when the request never reached the desktop', async () => {
    pauseSession.mockRejectedValue(new Error('Not connected to the desktop'));

    await expect(pauseTaskSession('task-1', 'project-1')).resolves.toEqual({ kind: 'refused', message: null });
  });
});
