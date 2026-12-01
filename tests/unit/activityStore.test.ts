/**
 * activityStore: snapshot application, each ActivityEvent payload type,
 * permission set/clear, and the triage section mapping/sort.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityEvent, ActivityEventPayload } from '@kangentic/protocol';
import {
  ENDED_ROW_GRACE_MS,
  RESPAWN_ROW_GRACE_MS,
  sectionForEntry,
  selectPendingSuccessor,
  selectSessionEnded,
  selectSessionSpawnProgressLabel,
  selectTaskRespawn,
  selectWaitingSince,
  useActivityStore,
} from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { feedRowKey, selectFeedSections, type FeedSection } from '@/screens/home/feedSections';
import { streamSnapshotFixture, usageFixture } from '@/devsupport/desktopFixtures';

/**
 * The Agents feed's rows in one section, as the feed orders them: the key of
 * each row (a session row's session id, a task row's `task-<id>`), read from the
 * stores' current state exactly the way the screen assembles its sources.
 * Looked up by section NAME, never by index, because `selectFeedSections`
 * always returns every section, empty ones included.
 */
function feedRowKeysIn(section: FeedSection): string[] {
  const activityState = useActivityStore.getState();
  const found = selectFeedSections({
    bySessionId: activityState.bySessionId,
    respawnByTaskId: activityState.respawnByTaskId,
    spawnProgressLabelBySessionId: activityState.spawnProgressLabelBySessionId,
    boardsByProjectId: useBoardStore.getState().boardsByProjectId,
  }).find((candidate) => candidate.section === section);
  if (found === undefined) throw new Error(`selectFeedSections returned no "${section}" section`);
  return found.rows.map(feedRowKey);
}

/**
 * `taskId` defaults to the 'task-1' every other test in this file registers
 * against, and is a parameter only for the respawn-map block below: that map is
 * keyed by TASK, so proving it is keyed correctly needs an event whose task and
 * session ids cannot be confused for one another.
 */
function activityEvent(sessionId: string, payload: ActivityEventPayload, taskId = 'task-1'): ActivityEvent {
  return { kind: 'activity', sessionId, taskId, payload };
}

/** A `session-ended` payload carrying the desktop's `spawnProgressLabel` (protocol 0.14.0+). */
function sessionEndedWithLabel(intentional: boolean, spawnProgressLabel: string): ActivityEventPayload {
  return { type: 'session-ended', intentional, spawnProgressLabel };
}

/**
 * A `session-ended` payload whose `spawnProgressLabel` is NOT a string. The
 * protocol declares it `string | undefined` and `parseActivityEventPayload`
 * rejects anything else, so this cannot arrive from a validated wire event; it
 * exists to prove the store does not record a non-string as a label, which
 * would count as "a successor is coming" and lengthen a row's retention on
 * garbage.
 *
 * Built by INTERSECTION, not `as unknown as ActivityEventPayload`: a blanket
 * cast would accept any object shape at all, while this keeps the base payload
 * fully checked (a typo in `type`, a missing `intentional`) and widens only the
 * one field under test. That is the one local extension
 * protocol-types-from-package.md permits.
 *
 * The `Omit<Extract<...>>` is REQUIRED, not ceremony, and the flat
 * `ActivityEventPayload & { spawnProgressLabel?: number | ... }` this replaced
 * no longer compiles: 0.14.0 declares the field as `string`, so intersecting it
 * with `number` collapses the property to `string & number`. Omitting it from
 * the extracted member before re-adding it is what leaves a hole to widen.
 */
function sessionEndedWithNonStringLabel(spawnProgressLabel: number | Record<string, unknown>): ActivityEventPayload {
  const payload: Omit<Extract<ActivityEventPayload, { type: 'session-ended' }>, 'spawnProgressLabel'> & {
    spawnProgressLabel?: number | Record<string, unknown>;
  } = {
    type: 'session-ended',
    intentional: true,
    spawnProgressLabel,
  };
  return payload as ActivityEventPayload;
}

/**
 * A payload of a DIFFERENT type carrying a stray `spawnProgressLabel` field -
 * exercises `extractSpawnProgressLabel`'s `payload.type !== 'session-ended'`
 * early return, which a real desktop would never trigger (the field is
 * documented as riding only on `session-ended`) but the guard still has to
 * hold.
 */
function activityPayloadWithStraySpawnLabel(spawnProgressLabel: string): ActivityEventPayload {
  const payload: ActivityEventPayload & { spawnProgressLabel?: string } = {
    type: 'activity',
    state: 'thinking',
    reason: { kind: 'turn-active' },
    spawnProgressLabel,
  };
  return payload;
}

describe('activityStore', () => {
  beforeEach(() => {
    useActivityStore.getState().reset();
    // The feed ordering tests below read the boards too (sessionless task rows).
    useBoardStore.getState().reset();
  });

  it('registerSession creates a pending entry; applySnapshot makes it live', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    expect(useActivityStore.getState().bySessionId['sess-1'].feedStatus).toBe('pending');

    useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());
    const entry = useActivityStore.getState().bySessionId['sess-1'];
    expect(entry.feedStatus).toBe('live');
    expect(entry.state).toBe('thinking');
    expect(entry.usage).not.toBeNull();
  });

  /**
   * The desktop pushes session-ended just before tearing the read-stream
   * subscription down. It had no case in the switch, so it fell through and
   * was discarded - taking the session-failed notification and the session
   * screen's ended state with it.
   */
  it('session-ended marks the feed ended and records whether it was deliberate', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());

    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: false }));

    const entry = useActivityStore.getState().bySessionId['sess-1'];
    expect(entry.feedStatus).toBe('ended');
    expect(entry.endedIntentionally).toBe(false);
  });

  /**
   * A dead session keeps being re-subscribed by the reconciler until a board
   * snapshot drops it, and the desktop refuses every attempt. Without this
   * guard the first refusal overwrites the real cause of death with a
   * consequence of it, and the screen shows the wrong terminal state.
   */
  it('a later refused subscribe cannot downgrade an ended session back to rejected', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: true }));

    useActivityStore.getState().markRejected('sess-1');

    const entry = useActivityStore.getState().bySessionId['sess-1'];
    expect(entry.feedStatus).toBe('ended');
    expect(entry.endedIntentionally).toBe(true);
  });

  /**
   * A refused subscribe is not proof the session is gone: the desktop answers
   * any exception inside a handler with a codeless refusal, and the
   * subscription manager keeps the session desired and asks again. The session
   * screen's gate on a refusal relies on the answer to that re-ask putting the
   * feed back to 'live', so a refusal is a state the feed leaves, not a verdict.
   *
   * Mutation seen failing: applySnapshot's feedStatus line changed to also keep
   * 'rejected' (`existing.feedStatus === 'ended' || existing.feedStatus ===
   * 'rejected' ? existing.feedStatus : 'live'`) - "expected 'rejected' to be
   * 'live'".
   */
  it('a snapshot that answers a refused subscribe puts the feed back to live', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore.getState().markRejected('sess-1');
    expect(useActivityStore.getState().bySessionId['sess-1'].feedStatus).toBe('rejected');

    useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());

    expect(useActivityStore.getState().bySessionId['sess-1'].feedStatus).toBe('live');
  });

  /**
   * Caught by the session-ended-state E2E flow. A session that ends leaves the
   * board's `view: 'sessions'` projection in the very next snapshot (its task
   * no longer has a session_id, so the projection drops the task), and
   * reconcileSessionsFromBoards then prunes the activity entry for any session
   * no board claims - deleting `feedStatus: 'ended'` a few hundred
   * milliseconds after it was set. The session screen read only that field, so
   * its ended state appeared and vanished. Pruning the entry is right; the
   * fact that the session ended has to outlive it.
   */
  it('records an ended session id that survives the entry being pruned', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: true }));
    expect(selectSessionEnded(useActivityStore.getState(), 'sess-1')).toBe(true);

    // What the board reconciler does once the task leaves the projection.
    useActivityStore.getState().removeSession('sess-1');

    expect(useActivityStore.getState().bySessionId['sess-1']).toBeUndefined();
    expect(selectSessionEnded(useActivityStore.getState(), 'sess-1')).toBe(true);
    expect(selectSessionEnded(useActivityStore.getState(), 'sess-other')).toBe(false);
    expect(selectSessionEnded(useActivityStore.getState(), null)).toBe(false);
  });

  /**
   * The other half of the terminal-'ended' invariant markRejected enforces.
   * The desktop pushes session-ended just BEFORE it tears the read-stream
   * registry entry down, so a subscribe already in flight can still succeed
   * inside that window and deliver a snapshot afterwards. Resurrecting the
   * session as 'live' would also disarm markRejected's guard, so the next
   * refusal would record 'rejected' - the consequence of the death - in place
   * of its actual cause.
   */
  it('a snapshot landing after session-ended cannot resurrect it as live', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: false }));

    useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());

    const entry = useActivityStore.getState().bySessionId['sess-1'];
    expect(entry.feedStatus).toBe('ended');
    expect(entry.endedIntentionally).toBe(false);

    // And the guard still holds for the refusal that follows.
    useActivityStore.getState().markRejected('sess-1');
    expect(useActivityStore.getState().bySessionId['sess-1'].feedStatus).toBe('ended');
  });

  /** A deep link or push tap can land on a session this phone never registered. */
  it('records an ended session id even with no entry to update', () => {
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-ghost', { type: 'session-ended', intentional: false }));
    expect(useActivityStore.getState().bySessionId['sess-ghost']).toBeUndefined();
    expect(selectSessionEnded(useActivityStore.getState(), 'sess-ghost')).toBe(true);
  });

  /**
   * The mid-handoff respawn signal (kangentic board #639): a session-ended
   * push can carry the desktop's in-flight spawn-progress label, meaning a
   * successor is expected rather than this being a genuine park.
   */
  describe('spawnProgressLabel on session-ended', () => {
    it('is absent when the desktop sends no label (a genuine park, or a pre-field desktop)', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: true }));
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-1')).toBeNull();
    });

    it('is recorded when the desktop sends one', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', sessionEndedWithLabel(true, 'Switching model...')));
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-1')).toBe('Switching model...');
    });

    /**
     * A deep link or push tap can land on a session this phone never
     * registered - the same case `endedSessionIds` covers for the ended fact
     * itself.
     */
    it('is recorded even with no entry to update', () => {
      useActivityStore.getState().applyActivityEvent(activityEvent('sess-ghost', sessionEndedWithLabel(true, 'Applying new settings...')));
      expect(useActivityStore.getState().bySessionId['sess-ghost']).toBeUndefined();
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-ghost')).toBe('Applying new settings...');
    });

    /**
     * The same pruning `endedSessionIds` survives (reconcileSessionsFromBoards
     * deletes the entry a few hundred ms after the session ends, once the
     * board drops the now-sessionless task). A label on SessionActivityEntry
     * itself would be pruned with it - this is why the label lives in its own
     * sibling map instead.
     */
    it('survives the entry being pruned', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', sessionEndedWithLabel(true, 'Switching agent...')));

      useActivityStore.getState().removeSession('sess-1');

      expect(useActivityStore.getState().bySessionId['sess-1']).toBeUndefined();
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-1')).toBe('Switching agent...');
    });

    it('clears on reset', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', sessionEndedWithLabel(true, 'Starting new session...')));
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-1')).toBe('Starting new session...');

      useActivityStore.getState().reset();

      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-1')).toBeNull();
    });

    it('selectSessionSpawnProgressLabel returns null for a null sessionId', () => {
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), null)).toBeNull();
    });

    /**
     * The runtime guard's `typeof` half. Without it a non-string label would
     * be recorded as a label and lengthen the row's retention window.
     */
    it('rejects a non-string spawnProgressLabel (a number), leaving the selector null', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', sessionEndedWithNonStringLabel(42)));
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-1')).toBeNull();
    });

    it('rejects a non-string spawnProgressLabel (an object), leaving the selector null', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-1', sessionEndedWithNonStringLabel({ phase: 'switching' })));
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-1')).toBeNull();
    });

    /** The `payload.type !== 'session-ended'` early return's own coverage. */
    it('ignores a spawnProgressLabel riding a payload type other than session-ended', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-1', activityPayloadWithStraySpawnLabel('Switching model...')));
      expect(selectSessionSpawnProgressLabel(useActivityStore.getState(), 'sess-1')).toBeNull();
    });

    /**
     * Identity matters here the same way it does elsewhere in this store: a
     * screen selecting `spawnProgressLabelBySessionId` re-renders on every
     * object identity change, so an event that carries no label must not
     * manufacture a new (value-equal) map on every activity tick.
     */
    it('leaves spawnProgressLabelBySessionId referentially unchanged when session-ended carries no label', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      const before = useActivityStore.getState().spawnProgressLabelBySessionId;

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: true }));

      expect(useActivityStore.getState().spawnProgressLabelBySessionId).toBe(before);
    });
  });

  /**
   * `sessionStatus` crossed the wire from protocol 0.5.0 onward and was dropped
   * on the floor by applySnapshot, so a snapshot that said 'suspended' or
   * 'queued' was recorded as an ordinary live session.
   */
  describe('sessionStatus from the read-stream snapshot', () => {
    it('records the desktop-reported status', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');

      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'suspended' }));

      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('suspended');
    });

    /**
     * The protocol's own stated fallback for a pre-0.5.0 desktop, which omits
     * the field entirely - streamSnapshotFixture() omits it by default.
     */
    it('assumes running when the desktop omits the field', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');

      useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());

      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('running');
    });

    /**
     * Null and 'running' are not synonyms: null is "no snapshot has landed",
     * 'running' is "one landed and said so (or omitted the field)". A registered
     * session that has never been snapshotted must stay distinguishable from a
     * running one, or a caller cannot tell "unknown" from "fine".
     */
    it('leaves a registered-but-unsnapshotted session null, not running', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');

      const entry = useActivityStore.getState().bySessionId['sess-1'];
      expect(entry.sessionStatus).toBeNull();
      expect(entry.feedStatus).toBe('pending');
    });

    /**
     * THE CONSTRAINT GUARD, and the assertion in this block worth the most.
     *
     * `sessionStatus` is a snapshot-time observation, never an endedness
     * signal. Routing 'suspended' (or 'exited', a snapshot racing teardown)
     * into `endedSessionIds` or into the triage sections would re-open the
     * mid-respawn flash that SessionScreen's quiet swap window exists to
     * prevent, since `selectSessionEnded` is one of that derivation's inputs.
     * This fails loudly if anyone later wires it there.
     */
    it('never leaks a suspended or exited status into triage or endedness', () => {
      for (const status of ['suspended', 'exited'] as const) {
        useActivityStore.getState().reset();
        useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
        useActivityStore
          .getState()
          .applySnapshot(
            'sess-1',
            'task-1',
            'project-1',
            streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: status }),
          );

        const entry = useActivityStore.getState().bySessionId['sess-1'];
        expect(entry.sessionStatus).toBe(status);
        expect(sectionForEntry(entry)).toBe('idle');
        expect(entry.feedStatus).toBe('live');
        expect(selectSessionEnded(useActivityStore.getState(), 'sess-1')).toBe(false);
      }
    });

    /**
     * The field deliberately goes stale rather than being re-derived: the
     * `session-ended` PUSH is the sole authority on endedness (it carries
     * `intentional`, which a snapshot cannot), so applyActivityEvent must not
     * write 'exited' here and give two fields authority over one fact.
     */
    it('is left stale by session-ended rather than re-derived', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'suspended' }));

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: true }));

      const entry = useActivityStore.getState().bySessionId['sess-1'];
      expect(entry.sessionStatus).toBe('suspended');
      expect(entry.feedStatus).toBe('ended');
    });

    /**
     * THE RESUME, and the one place staleness is NOT allowed to stand.
     *
     * The field is written only by applySnapshot, a snapshot lands only on a
     * fresh read-stream subscribe, and subscriptionManager's setDesiredStreams
     * skips a session that already has one. So on a live channel nothing ever
     * re-snapshots a resumed session, and without this a 'suspended' recorded
     * once would suppress localNotifier's "Agent went idle" for the rest of
     * the connection. A 'thinking' event is proof the session is not parked.
     */
    it('retires a stale suspended when an activity event reports thinking', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'suspended' }));

      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-1', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));

      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('running');
    });

    /**
     * The narrowing guard for the retirement above: it is a LIVENESS
     * correction, so it may only ever overwrite 'suspended'. 'exited' must
     * survive (the `session-ended` push is the authority on endedness, and a
     * snapshot racing teardown is not a resume), and null must stay null
     * rather than becoming a snapshot-derived 'running' no snapshot reported.
     */
    it.each([
      { before: 'exited' as const, expected: 'exited' },
      { before: null, expected: null },
    ])('leaves $before alone when an activity event reports thinking', ({ before, expected }) => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      if (before !== null) {
        useActivityStore
          .getState()
          .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: before }));
      }

      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-1', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));

      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe(expected);
    });

    /**
     * And the other half of the narrowing: only 'thinking' retires. An 'idle'
     * event carries no proof of a resume - the desktop can report idle for a
     * session it is about to park - so the park must survive one.
     */
    it('keeps a suspended status when an activity event reports idle', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'suspended' }));

      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-1', { type: 'activity', state: 'idle', reason: { kind: 'idle' } }));

      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('suspended');
    });

    /**
     * The QUEUED retirement on a PRE-0.16.0 desktop, which is deliberately
     * WIDER than the 'suspended' one above and must stay that way there.
     * `streamSnapshotFixture` sends neither `resuming` nor `resumable`, which is
     * exactly the snapshot such a desktop serves; the 0.16.0+ rule, where only
     * the `status` push or visible work retires 'queued', is pinned in the
     * protocol 0.16.0 block below.
     *
     * A queued placeholder has `pty: null` (the desktop's shouldQueue branch),
     * so it can emit nothing at all - which makes ANY payload but a
     * 'session-ended' proof the queue promoted it, whatever it says. The
     * narrower
     * 'thinking'-only rule would leave a promoted session that happens to
     * report idle first drawn as "Queued..." forever, because the
     * promotion REUSES the same session id and setDesiredStreams never
     * re-subscribes a session that already has a stream, so no snapshot would
     * ever correct it.
     *
     * 'idle' is the case that matters here: it is the one the 'suspended'
     * clause explicitly refuses, so a test that only passed 'thinking' would
     * still pass with the two clauses merged into one.
     */
    it.each([
      { state: 'idle' as const, reason: { kind: 'idle' as const } },
      { state: 'thinking' as const, reason: { kind: 'turn-active' as const } },
    ])('retires a stale queued when an activity event reports $state', ({ state, reason }) => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'queued' }));
      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('queued');

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'activity', state, reason }));

      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('running');
    });

    /**
     * The NON-activity payloads, which is where scoping the retirement to
     * `case 'activity'` actually bit. A queued placeholder emits nothing at
     * all, so any of these arriving is equally proof of promotion - and
     * 'permission' is the one with teeth: a card that is not running shows only
     * the task's description, so a promoted session whose first push was a
     * prompt would have stayed "Queued..." with the decision it wants from the
     * user hidden, and the row's peek effect skipped so nothing would fetch it
     * either.
     *
     * These fail against a retirement that lives inside the switch's
     * `case 'activity'`, which is the whole point of listing them separately
     * from the it.each above.
     */
    it.each([
      {
        label: 'a permission prompt',
        payload: { type: 'permission' as const, promptId: 'prompt-1', pending: true },
      },
      { label: 'a usage report', payload: { type: 'usage' as const, usage: usageFixture() } },
      { label: 'a message preview', payload: { type: 'message-preview' as const, text: 'Reading the warehouse feed.' } },
    ])('retires a stale queued when the first payload after promotion is $label', ({ payload }) => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'queued' }));
      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('queued');

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', payload));

      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('running');
    });

    /**
     * The exclusion, and the control that stops the widening above from being
     * "retire on literally everything". A session cancelled OUT of the queue
     * ends without ever running, so calling it 'running' would be a lie the
     * ended-state handling then has to work around.
     */
    it('leaves a queued status alone when the session ends without running', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'queued' }));

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: true }));

      expect(useActivityStore.getState().bySessionId['sess-1'].sessionStatus).toBe('queued');
      expect(useActivityStore.getState().bySessionId['sess-1'].feedStatus).toBe('ended');
    });

    /**
     * The queued sibling of the constraint guard above. 'queued' is now
     * RENDERED (the Home feed row and the board card badge it), which is
     * exactly the pressure that would tempt someone to route it somewhere
     * load-bearing. It must stay a display-only observation: a queued session
     * is idle in triage terms and is emphatically not ended - it has not even
     * started.
     */
    it('never leaks a queued status into triage or endedness', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      useActivityStore
        .getState()
        .applySnapshot(
          'sess-1',
          'task-1',
          'project-1',
          streamSnapshotFixture({ activity: { state: 'idle', reason: null }, sessionStatus: 'queued' }),
        );

      const entry = useActivityStore.getState().bySessionId['sess-1'];
      expect(entry.sessionStatus).toBe('queued');
      expect(sectionForEntry(entry)).toBe('idle');
      expect(entry.feedStatus).toBe('live');
      expect(selectSessionEnded(useActivityStore.getState(), 'sess-1')).toBe(false);
    });
  });

  /**
   * The TASK-keyed end map, which exists because the session-keyed one above
   * cannot serve the list surfaces. During a swap the task's session_id is
   * null, so the Home feed row and the board card have no session id to look
   * anything up with - and the feed's rows come only from `bySessionId`, which
   * the reconciler prunes, so without this the row vanishes for the whole gap
   * and then reappears.
   */
  describe('respawnByTaskId (the task-keyed end signal)', () => {
    /**
     * Keyed by the event's TASK, never its session. A session-keyed write
     * would pass any test that used the same string for both, which is why the
     * ids here are deliberately unalike: the assertion fails on a
     * `[event.sessionId]` mutation instead of silently agreeing with it.
     */
    it('records a respawn against the task, not the ended session', () => {
      useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');

      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-old', sessionEndedWithLabel(true, 'Switching model...'), 'task-7'));

      expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')?.label).toBe('Switching model...');
      expect(selectTaskRespawn(useActivityStore.getState(), 'sess-old')).toBeNull();
    });

    /**
     * An UNLABELLED end is recorded too. The desktop's own column-move swap
     * arrives with no label, indistinguishable from a park when it lands, so
     * the list surfaces retain both and the window is what separates them.
     */
    it('records an unlabelled end against the task, with a null label', () => {
      useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-old', { type: 'session-ended', intentional: true }, 'task-7'));

      const respawn = selectTaskRespawn(useActivityStore.getState(), 'task-7');
      expect(respawn).not.toBeNull();
      expect(respawn?.label).toBeNull();
    });

    /**
     * The two windows. An unlabelled end is a bet (it might be a park), so it
     * expires on the short grace; a labelled one is explicit desktop intent
     * and keeps the full window. Each direction has its own mutation: a single
     * window in either direction fails exactly one of these.
     */
    it('stops reporting an unlabelled end at the short grace, before a labelled one would', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000_000);
        useActivityStore.getState().applyActivityEvent(activityEvent('sess-old', { type: 'session-ended', intentional: true }, 'task-7'));

        vi.setSystemTime(1_000_000 + ENDED_ROW_GRACE_MS - 1);
        expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')).not.toBeNull();

        vi.setSystemTime(1_000_000 + ENDED_ROW_GRACE_MS);
        expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps reporting a labelled end past the short grace', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000_000);
        useActivityStore
          .getState()
          .applyActivityEvent(activityEvent('sess-old', sessionEndedWithLabel(true, 'Switching model...'), 'task-7'));

        vi.setSystemTime(1_000_000 + ENDED_ROW_GRACE_MS);
        expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')?.label).toBe('Switching model...');
      } finally {
        vi.useRealTimers();
      }
    });

    /**
     * The successor landing is what spends the fact, and `registerSession` is
     * where the reconciler announces it. The clear has to happen THERE rather
     * than on a later pass: the reconciler registers every live session before
     * it prunes, so this is what lets the single board snapshot that installs
     * the successor also release the retained ghost - one snapshot, never two
     * rows for one task.
     */
    it('clears the respawn when a successor session registers for the task', () => {
      useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');
      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-old', sessionEndedWithLabel(true, 'Switching model...'), 'task-7'));

      useActivityStore.getState().registerSession('sess-new', 'task-7', 'project-1');

      expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')).toBeNull();
    });

    /** A different task's successor must not spend this task's respawn. */
    it('leaves the respawn alone when an unrelated task registers a session', () => {
      useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');
      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-old', sessionEndedWithLabel(true, 'Switching model...'), 'task-7'));

      useActivityStore.getState().registerSession('sess-other', 'task-9', 'project-1');

      expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')?.label).toBe('Switching model...');
    });

    /**
     * The desktop's label is INTENT, not a guarantee that a successor is
     * coming, so an unbounded map would leave a row claiming "Switching
     * model..." forever when a respawn dies. The selector is where that bound
     * lives, so the two cards and the reconciler's retention rule cannot
     * disagree about whether a respawn is still in flight.
     */
    it('stops reporting a respawn once the grace window has passed', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000_000);
        useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');
        useActivityStore
          .getState()
          .applyActivityEvent(activityEvent('sess-old', sessionEndedWithLabel(true, 'Switching model...'), 'task-7'));

        vi.setSystemTime(1_000_000 + RESPAWN_ROW_GRACE_MS - 1);
        expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')?.label).toBe('Switching model...');

        vi.setSystemTime(1_000_000 + RESPAWN_ROW_GRACE_MS);
        expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    /**
     * Same reasoning as `endedSessionIds` recording before the no-entry bail:
     * a phone that never registered the outgoing session (a deep link, a push
     * tap) still has to learn a respawn is in flight for the task.
     */
    it('records a respawn even with no entry to update', () => {
      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-unknown', sessionEndedWithLabel(true, 'Switching agent...'), 'task-7'));

      expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')?.label).toBe('Switching agent...');
    });

    it('clears on reset', () => {
      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-old', sessionEndedWithLabel(true, 'Switching model...'), 'task-7'));

      useActivityStore.getState().reset();

      expect(selectTaskRespawn(useActivityStore.getState(), 'task-7')).toBeNull();
    });

    /**
     * `registerSession` runs once per live task on EVERY board snapshot, so a
     * clear that rebuilt the map unconditionally would hand every subscriber a
     * new object on every snapshot - re-rendering each board card and feed row
     * for a fact that did not change.
     */
    it('leaves the map referentially unchanged when a registering task has no respawn', () => {
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      const before = useActivityStore.getState().respawnByTaskId;

      useActivityStore.getState().registerSession('sess-2', 'task-2', 'project-1');

      expect(useActivityStore.getState().respawnByTaskId).toBe(before);
    });

    /**
     * THE SUCCESSOR TAKES THE GHOST'S PLACE. The feed is keyed on the session
     * id and ordered by `enteredSectionAt`, so a successor built from scratch
     * is a new row at the top of Idle with a fresh body, then a second jump
     * to Working when its snapshot lands: two moves and a body change inside
     * the swap. Inheriting the ghost's section, ordering key, preview, usage
     * and unread badge makes the bind a same-slot remount with the same body.
     * A plain `emptyEntry` fails every inherited field here.
     */
    describe('the successor inherits the ghost row', () => {
      it("inherits the ghost's section, ordering key, preview, usage and unread count, with fresh liveness", () => {
        vi.useFakeTimers();
        try {
          vi.setSystemTime(1_000);
          useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');
          useActivityStore.getState().applySnapshot(
            'sess-old',
            'task-7',
            'project-1',
            streamSnapshotFixture({ activity: { state: 'thinking', reason: null } }),
          );
          useActivityStore
            .getState()
            .applyActivityEvent(activityEvent('sess-old', { type: 'message-preview', text: 'Halfway through the refactor.' }, 'task-7'));
          useActivityStore
            .getState()
            .applyActivityEvent(activityEvent('sess-old', { type: 'event', event: { ts: 1, type: 'tool_start' } }, 'task-7'));
          useActivityStore
            .getState()
            .applyActivityEvent(activityEvent('sess-old', { type: 'event', event: { ts: 2, type: 'tool_start' } }, 'task-7'));
          useActivityStore.getState().applyActivityEvent(activityEvent('sess-old', { type: 'session-ended', intentional: true }, 'task-7'));

          vi.setSystemTime(5_000);
          useActivityStore.getState().registerSession('sess-new', 'task-7', 'project-1');

          const successor = useActivityStore.getState().bySessionId['sess-new'];
          const ghost = useActivityStore.getState().bySessionId['sess-old'];
          expect(successor.state).toBe('thinking');
          expect(successor.enteredSectionAt).toBe(ghost.enteredSectionAt);
          expect(successor.enteredSectionAt).toBeLessThan(5_000);
          expect(successor.messagePreview).toBe('Halfway through the refactor.');
          expect(successor.usage).toEqual(ghost.usage);
          expect(successor.unreadCount).toBe(2);
          // Liveness is the successor's own.
          expect(successor.feedStatus).toBe('pending');
          expect(successor.sessionStatus).toBeNull();
          expect(successor.endedIntentionally).toBeNull();
        } finally {
          vi.useRealTimers();
        }
      });

      /**
       * A pending prompt belongs to the agent that died and can never be
       * answered; inherited verbatim it would also read to localNotifier as a
       * brand-new prompt on a brand-new entry, and push "Agent needs your
       * input" for a dead question. Copying `state` unchanged fails this.
       */
      /**
       * The borrowed line is only for the gap. The successor may be a different
       * conversation (an isolated column's session ending, the main one
       * resuming), so its first snapshot hands the preview back - null re-arms
       * the Home row's peek of the successor's OWN transcript - while a preview
       * the successor pushes itself is its own and survives the snapshot.
       * Seen live: a resumed session that stayed idle wore the dead review
       * agent's sentence for minutes.
       */
      it("hands a borrowed preview back on the successor's first snapshot", () => {
        useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');
        useActivityStore
          .getState()
          .applyActivityEvent(activityEvent('sess-old', { type: 'message-preview', text: 'The review agent said this.' }, 'task-7'));
        useActivityStore.getState().applyActivityEvent(activityEvent('sess-old', { type: 'session-ended', intentional: true }, 'task-7'));
        useActivityStore.getState().registerSession('sess-new', 'task-7', 'project-1');
        expect(useActivityStore.getState().bySessionId['sess-new'].messagePreview).toBe('The review agent said this.');

        useActivityStore.getState().applySnapshot('sess-new', 'task-7', 'project-1', streamSnapshotFixture());

        expect(useActivityStore.getState().bySessionId['sess-new'].messagePreview).toBeNull();
      });

      it('keeps a preview the successor pushed itself through its snapshot', () => {
        useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');
        useActivityStore
          .getState()
          .applyActivityEvent(activityEvent('sess-old', { type: 'message-preview', text: 'The review agent said this.' }, 'task-7'));
        useActivityStore.getState().applyActivityEvent(activityEvent('sess-old', { type: 'session-ended', intentional: true }, 'task-7'));
        useActivityStore.getState().registerSession('sess-new', 'task-7', 'project-1');
        useActivityStore
          .getState()
          .applyActivityEvent(activityEvent('sess-new', { type: 'message-preview', text: 'The successor said this.' }, 'task-7'));

        useActivityStore.getState().applySnapshot('sess-new', 'task-7', 'project-1', streamSnapshotFixture());

        expect(useActivityStore.getState().bySessionId['sess-new'].messagePreview).toBe('The successor said this.');
      });

      it('never inherits a dead prompt: permission becomes idle with no awaited prompt', () => {
        useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');
        useActivityStore
          .getState()
          .applyActivityEvent(activityEvent('sess-old', { type: 'permission', promptId: 'sess-old:tool-1', pending: true }, 'task-7'));
        useActivityStore.getState().applyActivityEvent(activityEvent('sess-old', { type: 'session-ended', intentional: true }, 'task-7'));

        useActivityStore.getState().registerSession('sess-new', 'task-7', 'project-1');

        const successor = useActivityStore.getState().bySessionId['sess-new'];
        expect(successor.state).toBe('idle');
        expect(successor.awaitedPromptId).toBeNull();
        expect(successor.awaitedPromptOptions).toBeNull();
      });

      /**
       * The control: a session registering for a task with NO end in flight
       * is an ordinary fresh entry, even when another entry for that task
       * happens to exist. Seeding off "any same-task entry" would pass the
       * tests above and fail this one.
       */
      it('registers a fresh entry when no end is in flight for the task', () => {
        vi.useFakeTimers();
        try {
          vi.setSystemTime(1_000);
          useActivityStore.getState().registerSession('sess-old', 'task-7', 'project-1');
          useActivityStore.getState().applySnapshot(
            'sess-old',
            'task-7',
            'project-1',
            streamSnapshotFixture({ activity: { state: 'thinking', reason: null } }),
          );

          vi.setSystemTime(5_000);
          useActivityStore.getState().registerSession('sess-new', 'task-7', 'project-1');

          const successor = useActivityStore.getState().bySessionId['sess-new'];
          expect(successor.state).toBe('idle');
          expect(successor.enteredSectionAt).toBe(5_000);
          expect(successor.messagePreview).toBeNull();
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });

  it('applyActivityEvent dispatches on payload type', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');

    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    expect(useActivityStore.getState().bySessionId['sess-1'].state).toBe('thinking');

    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'usage', usage: usageFixture() }));
    expect(useActivityStore.getState().bySessionId['sess-1'].usage?.model.id).toBe('claude-opus-4-8');

    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'event', event: { ts: 1, type: 'tool_start', tool: 'Bash' } }));
    expect(useActivityStore.getState().bySessionId['sess-1'].unreadCount).toBe(1);
  });

  /**
   * Protocol 0.8.0+'s message-preview push replaces a per-session transcript
   * fetch that cost 2.3-34.6 KB and up to 3.8s to produce this same one line.
   * A desktop that predates it sends none, so the entry stays null and the
   * Home feed's own peek is the fallback - that null default is pinned in
   * emptyEntry, and this only exercises the event handler that populates it.
   */
  it('a message-preview event stores the desktop-pushed line', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    expect(useActivityStore.getState().bySessionId['sess-1'].messagePreview).toBeNull();

    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'message-preview', text: 'Fixed the redirect loop.' }));
    expect(useActivityStore.getState().bySessionId['sess-1'].messagePreview).toBe('Fixed the redirect loop.');

    // A later push REPLACES it, rather than merging or appending.
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'message-preview', text: 'Now running the test suite.' }));
    expect(useActivityStore.getState().bySessionId['sess-1'].messagePreview).toBe('Now running the test suite.');
  });

  it('permission events set and clear the awaited prompt (and force the permission state)', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');

    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'permission', promptId: 'sess-1:tool-9', pending: true }));
    let entry = useActivityStore.getState().bySessionId['sess-1'];
    expect(entry.awaitedPromptId).toBe('sess-1:tool-9');
    expect(entry.state).toBe('permission');
    expect(sectionForEntry(entry)).toBe('needs-you');

    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'permission', promptId: 'sess-1:tool-9', pending: false }));
    entry = useActivityStore.getState().bySessionId['sess-1'];
    expect(entry.awaitedPromptId).toBeNull();
  });

  it('permission events carry, replace, and clear the probed option labels', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');

    const optionLabels = ['Yes', "Yes, and don't ask again for this command", 'No, and tell Claude what to do differently'];
    useActivityStore
      .getState()
      .applyActivityEvent(activityEvent('sess-1', { type: 'permission', promptId: 'sess-1:tool-9', pending: true, options: optionLabels }));
    expect(useActivityStore.getState().bySessionId['sess-1'].awaitedPromptOptions).toEqual(optionLabels);

    // A new prompt WITHOUT probed options must not inherit the old labels.
    useActivityStore
      .getState()
      .applyActivityEvent(activityEvent('sess-1', { type: 'permission', promptId: 'sess-1:tool-10', pending: true }));
    expect(useActivityStore.getState().bySessionId['sess-1'].awaitedPromptOptions).toBeNull();

    useActivityStore
      .getState()
      .applyActivityEvent(activityEvent('sess-1', { type: 'permission', promptId: 'sess-1:tool-10', pending: false }));
    expect(useActivityStore.getState().bySessionId['sess-1'].awaitedPromptOptions).toBeNull();
  });

  it('an activity state leaving permission clears a stale awaited prompt', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'permission', promptId: 'sess-1:tool-9', pending: true }));

    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    expect(useActivityStore.getState().bySessionId['sess-1'].awaitedPromptId).toBeNull();
  });

  it('events for unknown sessions are dropped', () => {
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-ghost', { type: 'usage', usage: usageFixture() }));
    expect(useActivityStore.getState().bySessionId['sess-ghost']).toBeUndefined();
  });

  it('markRead zeroes the unread counter', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'event', event: { ts: 1, type: 'tool_start' } }));
    useActivityStore.getState().markRead('sess-1');
    expect(useActivityStore.getState().bySessionId['sess-1'].unreadCount).toBe(0);
  });

  it('marks sectionChangedAt only when an event actually changes the triage section', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    expect(useActivityStore.getState().bySessionId['sess-1'].sectionChangedAt).toBeNull();

    // idle -> working: a section change.
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    const changedAt = useActivityStore.getState().bySessionId['sess-1'].sectionChangedAt;
    expect(changedAt).not.toBeNull();

    // Still working: unread bumps and usage updates keep the section.
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'event', event: { ts: 1, type: 'tool_start' } }));
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'usage', usage: usageFixture() }));
    expect(useActivityStore.getState().bySessionId['sess-1'].sectionChangedAt).toBe(changedAt);
  });

  it('applySnapshot never marks a section change (mass refreshes stay silent)', () => {
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    // The fixture snapshot reports 'thinking': a section change relative to
    // the idle default, but snapshot-driven, so no pulse marker.
    useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());
    const entry = useActivityStore.getState().bySessionId['sess-1'];
    expect(entry.state).toBe('thinking');
    expect(entry.sectionChangedAt).toBeNull();
  });

  /**
   * A re-delivered snapshot (reconnect, pull-to-refresh) fires for every live
   * session at once. If the section it reports is unchanged, the ordering key
   * must stay put - otherwise every reconnect reshuffles the whole feed into
   * snapshot-arrival order, exactly the churn enteredSectionAt exists to stop.
   */
  it('applySnapshot leaves enteredSectionAt untouched when the section is unchanged', () => {
    vi.useFakeTimers();
    try {
      // Fake time (rather than two real-clock reads) so a same-millisecond
      // coincidence can never make an always-bump implementation pass this
      // by accident: the clock genuinely moves between the two calls.
      vi.setSystemTime(1_000);
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      const enteredSectionAtOnRegister = useActivityStore.getState().bySessionId['sess-1'].enteredSectionAt;
      expect(sectionForEntry(useActivityStore.getState().bySessionId['sess-1'])).toBe('idle');
      expect(enteredSectionAtOnRegister).toBe(1_000);

      vi.setSystemTime(5_000);
      // Idle -> idle: the re-delivered snapshot reports the same section.
      useActivityStore
        .getState()
        .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'idle', reason: null } }));

      const entry = useActivityStore.getState().bySessionId['sess-1'];
      expect(sectionForEntry(entry)).toBe('idle');
      expect(entry.enteredSectionAt).toBe(enteredSectionAtOnRegister);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The companion case: a snapshot that genuinely moves a session to a new
   * section must still advance enteredSectionAt, or newly-arrived agents
   * would never rank above sessions that have been sitting in a section for
   * a while (and the unchanged-section test above would pass vacuously for
   * an implementation that stopped updating enteredSectionAt altogether).
   */
  it('applySnapshot bumps enteredSectionAt when the section genuinely changed', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
      const enteredSectionAtOnRegister = useActivityStore.getState().bySessionId['sess-1'].enteredSectionAt;
      expect(sectionForEntry(useActivityStore.getState().bySessionId['sess-1'])).toBe('idle');

      vi.setSystemTime(5_000);
      // The default fixture reports 'thinking': idle -> working IS a section change.
      useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());

      const entry = useActivityStore.getState().bySessionId['sess-1'];
      expect(sectionForEntry(entry)).toBe('working');
      expect(entry.enteredSectionAt).toBe(5_000);
      expect(entry.enteredSectionAt).not.toBe(enteredSectionAtOnRegister);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('selectWaitingSince', () => {
    function liveEntry(sessionId: string, snapshot: Parameters<typeof streamSnapshotFixture>[0]): void {
      useActivityStore.getState().registerSession(sessionId, 'task-1', 'project-1');
      useActivityStore.getState().applySnapshot(sessionId, 'task-1', 'project-1', streamSnapshotFixture(snapshot));
    }

    /**
     * THE test for this selector. `since` and `enteredSectionAt` normally agree
     * closely enough that a fallback-only implementation passes every other
     * assertion in this block, so they are forced far apart here: only a
     * selector that genuinely reads `reason.since` can return 111_000.
     */
    it('prefers reason.since over enteredSectionAt when the two disagree', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(999_000);
        liveEntry('sess-1', { activity: { state: 'idle', reason: { kind: 'idle', since: 111_000 } } });
        expect(useActivityStore.getState().bySessionId['sess-1'].enteredSectionAt).toBe(999_000);
        expect(selectWaitingSince(useActivityStore.getState().bySessionId['sess-1'])).toBe(111_000);
      } finally {
        vi.useRealTimers();
      }
    });

    /**
     * The sibling of the 'idle' case above, for the OTHER reason kind the
     * selector's condition names. `applyActivityEvent`'s 'permission' branch
     * never writes `reason` (see this function's docstring point 1), so the
     * only way a live entry actually carries `reason.kind === 'permission'`
     * is a snapshot landing while a prompt is already outstanding - exactly
     * what a cold-launch subscribe into a pending prompt looks like, and what
     * both `mockDesktop.ts`'s `emitActivity('permission')` and
     * `stubDesktopPeer.mjs` actually send. Without this, deleting
     * `|| reason.kind === 'permission'` from the selector's condition leaves
     * every other test in this block green.
     */
    it('prefers reason.since over enteredSectionAt for a permission reason too', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(999_000);
        liveEntry('sess-1', { activity: { state: 'permission', reason: { kind: 'permission', since: 111_000 } } });
        const entry = useActivityStore.getState().bySessionId['sess-1'];
        expect(entry.feedStatus).toBe('live');
        expect(sectionForEntry(entry)).not.toBe('working');
        expect(entry.enteredSectionAt).toBe(999_000);
        expect(selectWaitingSince(entry)).toBe(111_000);
      } finally {
        vi.useRealTimers();
      }
    });

    it('falls back to enteredSectionAt when the desktop sends no since', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(4_000);
        liveEntry('sess-1', { activity: { state: 'idle', reason: { kind: 'idle' } } });
        expect(selectWaitingSince(useActivityStore.getState().bySessionId['sess-1'])).toBe(4_000);
      } finally {
        vi.useRealTimers();
      }
    });

    /** A turn the board has stopped (protocol 0.28.0) shows no elapsed time; a plain idle one still does. */
    it('returns null for an idle entry whose reason is stopped, and still returns since for a plain idle one', () => {
      liveEntry('sess-stopped', { activity: { state: 'idle', reason: { kind: 'idle', since: 111_000, stopped: true } } });
      liveEntry('sess-plain', { activity: { state: 'idle', reason: { kind: 'idle', since: 111_000 } } });

      expect(selectWaitingSince(useActivityStore.getState().bySessionId['sess-stopped'])).toBeNull();
      expect(selectWaitingSince(useActivityStore.getState().bySessionId['sess-plain'])).toBe(111_000);
    });

    it('returns null while the agent is working', () => {
      liveEntry('sess-1', { activity: { state: 'thinking', reason: { kind: 'turn-active' } } });
      expect(selectWaitingSince(useActivityStore.getState().bySessionId['sess-1'])).toBeNull();
    });

    /**
     * applyActivityEvent's 'permission' branch sets `state` but never writes
     * `reason`, so a session that genuinely needs the user can still be
     * carrying the previous turn's `turn-active`. A selector gated on
     * `reason.kind` returns null here and the label silently never appears for
     * a pending prompt - the single most important row to show it on.
     */
    it('still reports a time when a pending prompt leaves a stale turn-active reason', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(2_000);
        liveEntry('sess-1', { activity: { state: 'thinking', reason: { kind: 'turn-active' } } });
        vi.setSystemTime(7_000);
        useActivityStore
          .getState()
          .applyActivityEvent(activityEvent('sess-1', { type: 'permission', promptId: 'sess-1:tool-1', pending: true }));

        const entry = useActivityStore.getState().bySessionId['sess-1'];
        expect(entry.state).toBe('permission');
        expect(entry.reason).toEqual({ kind: 'turn-active' });
        expect(selectWaitingSince(entry)).toBe(7_000);
      } finally {
        vi.useRealTimers();
      }
    });

    /**
     * registerSession stamps enteredSectionAt before any snapshot lands, and an
     * un-snapshotted entry sits at state 'idle'. Without the feedStatus gate a
     * session this phone never actually subscribed to would claim "1m" a minute
     * into a cold start.
     */
    it('returns null for a pending or rejected feed, despite its idle state', () => {
      useActivityStore.getState().registerSession('sess-pending', 'task-1', 'project-1');
      const pending = useActivityStore.getState().bySessionId['sess-pending'];
      expect(pending.feedStatus).toBe('pending');
      expect(sectionForEntry(pending)).toBe('idle');
      expect(selectWaitingSince(pending)).toBeNull();

      useActivityStore.getState().markRejected('sess-pending');
      expect(selectWaitingSince(useActivityStore.getState().bySessionId['sess-pending'])).toBeNull();
    });

    it('returns null once the session has ended', () => {
      liveEntry('sess-1', { activity: { state: 'idle', reason: { kind: 'idle', since: 111_000 } } });
      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: true }));
      expect(selectWaitingSince(useActivityStore.getState().bySessionId['sess-1'])).toBeNull();
    });
  });

  /**
   * The ids are chosen so the feed's ascending-id TIEBREAK would hand back the
   * OLDER session first ('-early' sorts before '-late'). Only the recency sort
   * puts the newest arrival on top, so a feed that stopped ranking by arrival
   * (leaving the tiebreak to decide) cannot pass this by accident.
   */
  it('selectFeedSections buckets by state and sorts each section newest arrival first', () => {
    const { registerSession, applyActivityEvent } = useActivityStore.getState();
    registerSession('sess-idle', 'task-a', 'project-1');
    registerSession('sess-working-early', 'task-b', 'project-1');
    registerSession('sess-working-late', 'task-c', 'project-1');
    registerSession('sess-permission', 'task-d', 'project-1');

    applyActivityEvent(activityEvent('sess-working-early', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    applyActivityEvent(activityEvent('sess-working-late', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    applyActivityEvent(activityEvent('sess-permission', { type: 'permission', promptId: 'sess-permission:tool-1', pending: true }));

    // Force distinct arrival ordering (newest into the section on top).
    useActivityStore.setState((state) => ({
      bySessionId: {
        ...state.bySessionId,
        'sess-working-early': { ...state.bySessionId['sess-working-early'], enteredSectionAt: 1000 },
        'sess-working-late': { ...state.bySessionId['sess-working-late'], enteredSectionAt: 2000 },
      },
    }));

    expect(feedRowKeysIn('needs-you')).toEqual(['sess-permission']);
    expect(feedRowKeysIn('working')).toEqual(['sess-working-late', 'sess-working-early']);
    expect(feedRowKeysIn('idle')).toEqual(['sess-idle']);
    // No session here is queued or suspended, so neither non-running section holds a row.
    expect(feedRowKeysIn('queued')).toEqual([]);
    expect(feedRowKeysIn('paused')).toEqual([]);
  });

  /**
   * Reported live: two agents working at once traded places in the feed
   * continuously, because every streamed engine event bumped lastEventAt and
   * the section re-sorted on it. A row's position must only move when the
   * row moves sections.
   */
  it('keeps concurrently working sessions in a stable order as events stream (no ping-pong)', () => {
    const { registerSession, applyActivityEvent } = useActivityStore.getState();
    registerSession('sess-a', 'task-a', 'project-1');
    registerSession('sess-b', 'task-b', 'project-1');
    applyActivityEvent(activityEvent('sess-a', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    applyActivityEvent(activityEvent('sess-b', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    // `lastEventAt` is pinned alongside `enteredSectionAt`, in the same order
    // (b newer than a), so the starting order is the same whichever key the feed
    // ranks by. Left to the wall clock the two setup events can land in one
    // millisecond, and the ascending-id tiebreak would then decide the start.
    useActivityStore.setState((state) => ({
      bySessionId: {
        ...state.bySessionId,
        'sess-a': { ...state.bySessionId['sess-a'], enteredSectionAt: 1000, lastEventAt: 1000 },
        'sess-b': { ...state.bySessionId['sess-b'], enteredSectionAt: 2000, lastEventAt: 2000 },
      },
    }));
    const initialOrder = feedRowKeysIn('working');
    expect(initialOrder).toEqual(['sess-b', 'sess-a']);

    // The OLDER session now emits a flurry of events (tokens, usage ticks).
    // Pre-fix this jumped it to the top on the first one.
    for (let index = 0; index < 5; index += 1) {
      applyActivityEvent(activityEvent('sess-a', { type: 'usage', usage: usageFixture() }));
      applyActivityEvent(activityEvent('sess-a', { type: 'event', event: { ts: index, type: 'tool_start', tool: 'Bash' } }));
    }

    // The flurry stamped sess-a's `lastEventAt` with the real clock, far past
    // sess-b's pinned 2000: a feed ranked by it would put sess-a on top now.
    expect(useActivityStore.getState().bySessionId['sess-a'].lastEventAt).toBeGreaterThan(2000);
    expect(feedRowKeysIn('working')).toEqual(initialOrder);
  });

  it('re-ranks a session only when it changes section', () => {
    const { registerSession, applyActivityEvent } = useActivityStore.getState();
    registerSession('sess-a', 'task-a', 'project-1');
    applyActivityEvent(activityEvent('sess-a', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    const whileWorking = useActivityStore.getState().bySessionId['sess-a'].enteredSectionAt;

    // Same section: the ordering key must hold.
    applyActivityEvent(activityEvent('sess-a', { type: 'event', event: { ts: 1, type: 'tool_start', tool: 'Bash' } }));
    expect(useActivityStore.getState().bySessionId['sess-a'].enteredSectionAt).toBe(whileWorking);

    // Moving to needs-you IS a re-rank.
    applyActivityEvent(activityEvent('sess-a', { type: 'permission', promptId: 'sess-a:tool-1', pending: true }));
    expect(useActivityStore.getState().bySessionId['sess-a'].enteredSectionAt).toBeGreaterThanOrEqual(whileWorking);
    expect(sectionForEntry(useActivityStore.getState().bySessionId['sess-a'])).toBe('needs-you');
  });
});

/**
 * Protocol 0.31.0: the desktop's own time on an activity event (`at`), kept for
 * the change that put the entry in its current state. The local notifier stamps
 * the alert that change raises with it, so the desktop's sealed clear can cover
 * the alert on the desktop's clock (clearEntryCovers: `sentAt <= notifiedAt`).
 * Every rule here errs toward KEEPING an alert: a stamp that is too late only
 * loses a clear, a stamp that is too early lets a late clear remove a newer one.
 */
describe('activityStore - protocol 0.31.0 desktop time', () => {
  beforeEach(() => {
    useActivityStore.getState().reset();
    useActivityStore.getState().registerSession('sess-1', 'task-1', 'project-1');
    // The fixture's snapshot says 'thinking'.
    useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());
  });

  const stamp = (): number | null => useActivityStore.getState().bySessionId['sess-1'].desktopTransitionAt;
  const at = (desktopTime: number, payload: ActivityEventPayload): ActivityEvent => ({ ...activityEvent('sess-1', payload), at: desktopTime });

  it('records the desktop time of a state change, a new pending prompt and the end', () => {
    useActivityStore.getState().applyActivityEvent(at(1_000, { type: 'activity', state: 'idle', reason: { kind: 'idle' } }));
    expect(stamp()).toBe(1_000);

    useActivityStore.getState().applyActivityEvent(at(2_000, { type: 'permission', promptId: 'prompt-1', pending: true }));
    expect(stamp()).toBe(2_000);

    useActivityStore.getState().applyActivityEvent(at(3_000, { type: 'session-ended', intentional: false }));
    expect(stamp()).toBe(3_000);
  });

  /**
   * A turn-complete alert fires 45 s after the idle edge, with whatever the
   * entry holds by then. A preview or usage push in that window carries a
   * LATER desktop time than the desktop's own record of the notification.
   *
   * Mutation seen failing: setting the stamp on every applied event.
   */
  it('keeps the stamp of the change that raised an alert, whatever arrives after it', () => {
    useActivityStore.getState().applyActivityEvent(at(1_000, { type: 'activity', state: 'idle', reason: { kind: 'idle' } }));

    useActivityStore.getState().applyActivityEvent(at(5_000, { type: 'usage', usage: usageFixture() }));
    useActivityStore.getState().applyActivityEvent(at(6_000, { type: 'message-preview', text: 'Done.' }));
    useActivityStore.getState().applyActivityEvent(at(7_000, { type: 'activity', state: 'idle', reason: { kind: 'idle' } }));
    expect(stamp()).toBe(1_000);

    useActivityStore.getState().applyActivityEvent(at(8_000, { type: 'permission', promptId: 'prompt-1', pending: true }));
    useActivityStore.getState().applyActivityEvent(at(9_000, { type: 'permission', promptId: 'prompt-1', pending: true }));
    expect(stamp()).toBe(8_000);
  });

  /**
   * An earlier change's time left behind would make a NEWER alert look old
   * enough for a late clear about the earlier one to remove it.
   *
   * Mutations seen failing: keeping the old stamp when `at` is absent; leaving
   * the stamp untouched by applySnapshot.
   */
  it('resets to null on a change with no desktop time and on a snapshot, never keeping an earlier time', () => {
    useActivityStore.getState().applyActivityEvent(at(1_000, { type: 'activity', state: 'idle', reason: { kind: 'idle' } }));
    useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'activity', state: 'thinking', reason: { kind: 'turn-active' } }));
    expect(stamp()).toBeNull();

    useActivityStore.getState().applyActivityEvent(at(2_000, { type: 'activity', state: 'idle', reason: { kind: 'idle' } }));
    expect(stamp()).toBe(2_000);
    useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());
    expect(stamp()).toBeNull();
  });

  it('reads a non-positive desktop time as none', () => {
    useActivityStore.getState().applyActivityEvent(at(0, { type: 'activity', state: 'idle', reason: { kind: 'idle' } }));
    expect(stamp()).toBeNull();
  });

  /**
   * A permission RESOLVE is not a change that raises an alert, so it never moves
   * the stamp. The sequence makes the prompt id differ from the awaited one
   * (null after the first resolve), so only the `pending` half of the guard
   * protects the stamp.
   *
   * Mutation seen failing: dropping `payload.pending &&` from the permission
   * case's guard.
   */
  it('never moves the stamp on a permission resolve', () => {
    useActivityStore.getState().applyActivityEvent(at(2_000, { type: 'permission', promptId: 'prompt-1', pending: true }));
    useActivityStore.getState().applyActivityEvent(at(4_000, { type: 'permission', promptId: 'prompt-1', pending: false }));
    expect(stamp()).toBe(2_000);

    useActivityStore.getState().applyActivityEvent(at(5_000, { type: 'permission', promptId: 'prompt-1', pending: false }));
    expect(stamp()).toBe(2_000);
  });
});

/**
 * Protocol 0.16.0: the snapshot's `resuming` / `resumable`, the live `status`
 * payload, and the successor a resume's `session-ended` names.
 */
describe('activityStore - protocol 0.16.0', () => {
  beforeEach(() => {
    useActivityStore.getState().reset();
  });

  const entry = (sessionId: string) => useActivityStore.getState().bySessionId[sessionId];

  it('reads an absent resuming and resumable (a pre-0.16.0 snapshot) as false', () => {
    useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture());

    expect(entry('sess-1').resuming).toBe(false);
    expect(entry('sess-1').resumable).toBe(false);
  });

  it('copies the snapshot\'s resuming and resumable', () => {
    useActivityStore
      .getState()
      .applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'suspended', resuming: true, resumable: true }));

    expect(entry('sess-1').resuming).toBe(true);
    expect(entry('sess-1').resumable).toBe(true);
  });

  it('applies a status push: the status, resuming and resumable together', () => {
    const { applySnapshot, applyActivityEvent } = useActivityStore.getState();
    applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'queued' }));

    applyActivityEvent(activityEvent('sess-1', { type: 'status', status: 'running', resuming: true, resumable: false }));
    expect(entry('sess-1')).toMatchObject({ sessionStatus: 'running', resuming: true, resumable: false });

    applyActivityEvent(activityEvent('sess-1', { type: 'status', status: 'suspended', resuming: true, resumable: true }));
    expect(entry('sess-1')).toMatchObject({ sessionStatus: 'suspended', resumable: true });
  });

  /**
   * The queued retirement on a desktop that pushes `status` (task #141). Since
   * desktop d0aff06d4 a running agent moved into a full column queues a RESUME
   * of the same conversation, and the subscribe pushes that conversation's
   * `message-preview` right behind the snapshot. The pre-0.16 rule read the
   * preview as proof of promotion and drew the queued card "Resuming
   * agent..." in Idle. Here only the push, or the agent visibly working, moves
   * it on.
   *
   * Seen failing against the unfixed rule (any payload but `session-ended` or
   * `status` retires 'queued'): every "stays queued" case below read
   * "expected 'running' to be 'queued'".
   */
  describe('a queued session on a desktop that pushes status', () => {
    const queuedResumeSnapshot = streamSnapshotFixture({
      activity: { state: 'idle', reason: { kind: 'idle' } },
      usage: null,
      sessionStatus: 'queued',
      resuming: true,
      resumable: false,
    });

    function subscribeQueuedResume(): void {
      const { registerSession, applySnapshot } = useActivityStore.getState();
      registerSession('sess-1', 'task-1', 'project-1');
      applySnapshot('sess-1', 'task-1', 'project-1', queuedResumeSnapshot);
      expect(entry('sess-1')).toMatchObject({ sessionStatus: 'queued', statusPushed: true });
    }

    it.each([
      { label: 'the subscribe\'s message preview', payload: { type: 'message-preview' as const, text: 'PR #782 is green and flake-free.' } },
      { label: 'a usage report', payload: { type: 'usage' as const, usage: usageFixture() } },
      { label: 'a session event', payload: { type: 'event' as const, event: { ts: 1, type: 'tool_start' as const } } },
      { label: 'an idle activity', payload: { type: 'activity' as const, state: 'idle' as const, reason: { kind: 'idle' as const } } },
      { label: 'a resolved permission', payload: { type: 'permission' as const, promptId: 'prompt-1', pending: false } },
    ])('stays queued through $label', ({ payload }) => {
      subscribeQueuedResume();

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', payload));

      expect(entry('sess-1').sessionStatus).toBe('queued');
    });

    it('is promoted by the desktop\'s status push', () => {
      subscribeQueuedResume();
      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'message-preview', text: 'PR #782 is green.' }));

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'status', status: 'running', resuming: true, resumable: false }));

      expect(entry('sess-1')).toMatchObject({ sessionStatus: 'running', resuming: true });
    });

    /**
     * The fallback for a push applied BEFORE its snapshot (an event dispatches
     * at once while a response resolves a promise), which the older 'queued'
     * snapshot then overwrites. A placeholder with no PTY can neither think nor
     * ask, so either is proof the queue let it go.
     */
    it.each([
      { label: 'a thinking activity', payload: { type: 'activity' as const, state: 'thinking' as const, reason: { kind: 'turn-active' as const } } },
      { label: 'a permission activity', payload: { type: 'activity' as const, state: 'permission' as const, reason: { kind: 'permission' as const } } },
      { label: 'a pending permission prompt', payload: { type: 'permission' as const, promptId: 'prompt-1', pending: true } },
    ])('is promoted by $label, the agent visibly working', ({ payload }) => {
      subscribeQueuedResume();

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', payload));

      expect(entry('sess-1').sessionStatus).toBe('running');
    });

    it('learns the desktop pushes status from the push itself, with no marker on the snapshot', () => {
      const { registerSession, applySnapshot, applyActivityEvent } = useActivityStore.getState();
      registerSession('sess-1', 'task-1', 'project-1');
      applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'running' }));
      expect(entry('sess-1').statusPushed).toBe(false);

      applyActivityEvent(activityEvent('sess-1', { type: 'status', status: 'queued', resuming: true, resumable: false }));
      applyActivityEvent(activityEvent('sess-1', { type: 'message-preview', text: 'PR #782 is green.' }));

      expect(entry('sess-1')).toMatchObject({ sessionStatus: 'queued', statusPushed: true });
    });

    it('keeps the marker through a later snapshot', () => {
      subscribeQueuedResume();

      useActivityStore.getState().applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'queued' }));

      expect(entry('sess-1').statusPushed).toBe(true);
    });

    /**
     * The marker is a PRESENCE check, not truthiness: a 0.16.0+ desktop sends
     * both fields on every snapshot, so `false`/`false` still means it pushes
     * status. The fixture only sets the keys a row names, so "alone" means the
     * other key is absent from the object, as the pre-0.16 wire leaves it.
     *
     * Mutation seen failing: statusPushed read as
     * `snapshot.resuming === true || snapshot.resumable === true`, so the
     * false/false row read "expected false to be true".
     */
    it.each([
      { label: 'resuming false and resumable false', fields: { resuming: false, resumable: false }, expected: true },
      { label: 'resuming true alone', fields: { resuming: true }, expected: true },
      { label: 'resumable true alone', fields: { resumable: true }, expected: true },
      { label: 'neither field', fields: {}, expected: false },
    ])('marks statusPushed $expected for a queued snapshot with $label', ({ fields, expected }) => {
      const { registerSession, applySnapshot } = useActivityStore.getState();
      registerSession('sess-1', 'task-1', 'project-1');

      applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'queued', ...fields }));

      expect(entry('sess-1').statusPushed).toBe(expected);
    });

    it('keeps a false/false snapshot queued through the subscribe\'s message preview', () => {
      const { registerSession, applySnapshot, applyActivityEvent } = useActivityStore.getState();
      registerSession('sess-1', 'task-1', 'project-1');
      applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'queued', resuming: false, resumable: false }));

      applyActivityEvent(activityEvent('sess-1', { type: 'message-preview', text: 'PR #782 is green.' }));

      expect(entry('sess-1').sessionStatus).toBe('queued');
    });

    /**
     * A session ending never proves the queue let a placeholder go. The feed
     * ends, the status stays. With statusPushed true two lines of retiresQueued
     * each cover it (the explicit session-ended exclusion and the trailing
     * `return false`), so neither mutation alone can fail this.
     *
     * Mutation seen failing: BOTH `payload.type === 'session-ended' ||` dropped
     * and the trailing `return false` made `return true`; this read
     * "expected 'running' to be 'queued'" (feedStatus still 'ended').
     */
    it('stays queued through a session ending, while the feed ends', () => {
      subscribeQueuedResume();

      useActivityStore.getState().applyActivityEvent(activityEvent('sess-1', { type: 'session-ended', intentional: false }));

      expect(entry('sess-1')).toMatchObject({ sessionStatus: 'queued', feedStatus: 'ended' });
    });
  });

  it('records a pushed exited as the status only, never as the session ending', () => {
    const { applySnapshot, applyActivityEvent } = useActivityStore.getState();
    applySnapshot('sess-1', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'running' }));

    applyActivityEvent(activityEvent('sess-1', { type: 'status', status: 'exited', resuming: false, resumable: false }));

    expect(entry('sess-1').sessionStatus).toBe('exited');
    expect(entry('sess-1').feedStatus).toBe('live');
    expect(selectSessionEnded(useActivityStore.getState(), 'sess-1')).toBe(false);
  });

  it('never lends a successor the ghost\'s resuming or resumable', () => {
    const { registerSession, applySnapshot, applyActivityEvent } = useActivityStore.getState();
    registerSession('sess-ghost', 'task-1', 'project-1');
    applySnapshot('sess-ghost', 'task-1', 'project-1', streamSnapshotFixture({ sessionStatus: 'suspended', resuming: true, resumable: true }));
    applyActivityEvent(activityEvent('sess-ghost', sessionEndedWithLabel(true, 'Resuming session...')));

    useActivityStore.getState().registerSession('sess-successor', 'task-1', 'project-1');

    expect(entry('sess-successor').resuming).toBe(false);
    expect(entry('sess-successor').resumable).toBe(false);
  });

  it('records the successor a session-ended names, with the ended session\'s project', () => {
    const { registerSession, applyActivityEvent } = useActivityStore.getState();
    registerSession('sess-paused', 'task-1', 'project-1');

    applyActivityEvent(activityEvent('sess-paused', { type: 'session-ended', intentional: true, successorSessionId: 'sess-next' }));

    expect(selectPendingSuccessor(useActivityStore.getState(), 'task-1')).toMatchObject({
      sessionId: 'sess-next',
      endedSessionId: 'sess-paused',
      projectId: 'project-1',
    });
  });

  /**
   * Three different non-successors, each on its own task so one cannot overwrite
   * another's record: no field at all, the ended id itself (a resume never reuses
   * an id), and an empty string (a blank field from a desktop that has none to
   * name, which would otherwise subscribe a stream called '').
   */
  it('records no successor for an end that names none, names the ended session itself, or names an empty id', () => {
    const { registerSession, applyActivityEvent } = useActivityStore.getState();
    registerSession('sess-a', 'task-1', 'project-1');
    applyActivityEvent(activityEvent('sess-a', { type: 'session-ended', intentional: true }));
    registerSession('sess-b', 'task-2', 'project-1');
    applyActivityEvent(activityEvent('sess-b', { type: 'session-ended', intentional: true, successorSessionId: 'sess-b' }, 'task-2'));
    registerSession('sess-c', 'task-3', 'project-1');
    applyActivityEvent(activityEvent('sess-c', { type: 'session-ended', intentional: true, successorSessionId: '' }, 'task-3'));

    expect(useActivityStore.getState().pendingSuccessorByTaskId).toEqual({});
  });

  /**
   * Recorded BEFORE the no-entry bail, like the end itself: the desktop can name
   * a successor for a session this phone never held a feed on (a paused row's
   * stream is dropped at the pause), and the reconciler still has to subscribe
   * it. With no entry there is no project to copy, so the record carries none
   * and the successor's own snapshot finds its owner from the board.
   */
  it('records the successor of a session the phone holds no entry for, with no project', () => {
    useActivityStore
      .getState()
      .applyActivityEvent(activityEvent('sess-unheld', { type: 'session-ended', intentional: true, successorSessionId: 'sess-next' }));

    expect(entry('sess-unheld')).toBeUndefined();
    expect(selectPendingSuccessor(useActivityStore.getState(), 'task-1')).toEqual({
      sessionId: 'sess-next',
      endedSessionId: 'sess-unheld',
      projectId: null,
      reportedAt: expect.any(Number),
    });
  });

  it('stops reporting a pending successor once its window passes', () => {
    vi.useFakeTimers();
    try {
      useActivityStore
        .getState()
        .applyActivityEvent(activityEvent('sess-paused', { type: 'session-ended', intentional: true, successorSessionId: 'sess-next' }));
      vi.advanceTimersByTime(RESPAWN_ROW_GRACE_MS - 1);
      expect(selectPendingSuccessor(useActivityStore.getState(), 'task-1')).not.toBeNull();

      vi.advanceTimersByTime(2);
      expect(selectPendingSuccessor(useActivityStore.getState(), 'task-1')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * A board snapshot that still names the ENDED session (already in flight when
   * the end arrived, or a paused row's task before the board catches up with a
   * resume) re-registers it. That is not a successor landing, and spending the
   * end's retention on it pruned the row a moment after it was recorded.
   */
  it('keeps a task\'s end in flight when the ended session itself registers again', () => {
    const { registerSession, applyActivityEvent } = useActivityStore.getState();
    registerSession('sess-ended', 'task-1', 'project-1');
    applyActivityEvent(activityEvent('sess-ended', { type: 'session-ended', intentional: true }));

    useActivityStore.getState().registerSession('sess-ended', 'task-1', 'project-1');

    expect(selectTaskRespawn(useActivityStore.getState(), 'task-1')).not.toBeNull();
  });
});
