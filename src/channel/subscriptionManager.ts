import {
  RESPONSE_TOO_LARGE_ERROR_CODE,
  type DiffFileListWire,
  type ReadBoardSnapshotResponsePayload,
  type ReadBoardView,
  type ReadDiffScope,
  type ReadStreamResponsePayload,
  type Unsubscribe,
} from '@kangentic/protocol';
import { traceConnection } from '@/devsupport/connectionTrace';
import { createBoundedTaskQueue } from '../lib/boundedTaskQueue';
import type { SessionManager } from './sessionManager';
import { CapabilityError, isNotGrantedRefusal, type VerbClient } from './verbClient';

const BOARD_REFRESH_DEBOUNCE_MS = 300;
const DIFF_REFRESH_DEBOUNCE_MS = 500;
const STREAM_RETRY_DELAY_MS = 2000;
/**
 * Same shape as the stream retry, added 2026-09-18 after the Board tab sat on
 * its skeleton for two minutes: the project switch's full-board upgrade hit
 * CapabilityClient's 10 s timeout once, and nothing re-issued it until the tab
 * was left and re-entered, which then landed in four seconds. One retry,
 * queued, never for a rejection.
 *
 * A FULL board that has not landed is the exception (task #194): the Board
 * draws its skeleton until it does, so it is asked for until it lands, on the
 * same steps as the bootstrap (connectionManager's BOOTSTRAP_RETRY_*), this
 * delay doubling to FULL_BOARD_RETRY_MAX_MS. That goes for every board opened
 * since launch, on screen or not, since the want does not say which one is:
 * at worst one small request each every 30 s, until the board lands. See
 * nextBoardRetryDelayMs.
 */
const BOARD_RETRY_DELAY_MS = 2000;
const FULL_BOARD_RETRY_MAX_MS = 30_000;

/**
 * How many subscribe requests may be in flight at once.
 *
 * The cold-start fan-out is one `read-board` per project plus one `read-stream`
 * per live session, and it used to issue all of them at once: at the fleet size
 * that made Sentry MOBILE-8 plausible that is over fifty simultaneous requests,
 * each answered by a snapshot this process has to decode. Same shape as the
 * Agents feed's snippet pre-warm and the same fix, applied one layer up.
 *
 * Deliberately its OWN queue rather than one shared with the feed's pre-warm.
 * Sharing would mean a module in `src/channel/` reaching for screen state, and
 * these are not interchangeable: a subscribe is required work that must
 * eventually happen, a pre-warm is discretionary and gets dropped under memory
 * pressure. The combined worst case is the two caps added together, which is
 * still a constant rather than a function of fleet size.
 *
 * CHOSEN, not measured. The pre-warm's cap has the same status. Both are
 * provably constant in fleet size, which is the fix; the specific numbers want
 * the Android A/B described in `docs/developer-guide.md`.
 */
export const SUBSCRIBE_FAN_OUT_CONCURRENCY = 4;

export interface SubscriptionSnapshotSinks {
  onStreamSnapshot(sessionId: string, snapshot: ReadStreamResponsePayload): void;
  /**
   * A stream subscribe the desktop refused. NOT proof the session is gone: the
   * desktop answers any exception inside a handler with a codeless refusal, so
   * the id stays desired and is retried once, and the board decides whether
   * the session is dead. Never fired for `response-too-large`, which the
   * protocol says means the target still exists, or for `not-granted`, which
   * says nothing about the session at all.
   */
  onStreamRejected(sessionId: string, error: CapabilityError): void;
  onBoardSnapshot(snapshot: ReadBoardSnapshotResponsePayload): void;
  onDiffFileList(diffKey: string, fileList: DiffFileListWire): void;
  /** A diff fetch that failed, so the Changes pane can stop waiting and say so. */
  onDiffFetchFailed(diffKey: string, scope: ReadDiffScope): void;
}

/**
 * One wanted diff watch, keyed by the caller's diff key. `taskId` names the
 * task whose worktree to diff, or is null for the project folder itself
 * (protocol 0.20.0, a Command Terminal's Changes). Required, never optional:
 * a task watch that lost its id would silently diff the project folder and
 * show the main checkout's changes as the task's.
 */
interface DesiredDiff {
  taskId: string | null;
  projectId: string;
  scope: ReadDiffScope;
}

export interface SubscriptionManagerOptions {
  session: SessionManager;
  verbs: VerbClient;
  sinks: SubscriptionSnapshotSinks;
  /**
   * Whether a session's subscription must carry live PTY bytes: true while a
   * session screen holds the session's terminal. READ AT SUBSCRIBE TIME, never
   * stored here, because this manager is rebuilt on every connection and the
   * fact must outlive it: when it lived on the manager as a Set, a session
   * screen that stayed mounted across a reconnect (any iOS background, Android
   * push-only mode, the keepalive ceiling) was re-subscribed list-only, and its
   * terminal froze or went black until the screen remounted.
   *
   * Injected rather than imported so `src/channel/` stays free of screen
   * state, and REQUIRED rather than defaulted, so a wiring regression is a
   * type error instead of a silent repeat of that bug.
   */
  isTerminalWanted: (sessionId: string) => boolean;
  /**
   * Whether a project's board must be the full projection: true once the Board
   * tab or a workflow has opened it. Boards are otherwise read at 'sessions',
   * since the feed watches every project but only draws the tasks with an agent
   * on them. Read at subscribe time, injected and required for all the reasons
   * above: when it lived on the manager, a Board that stayed mounted across a
   * reconnect was re-subscribed at 'sessions' and sat on its skeleton.
   */
  isFullBoardWanted: (projectId: string) => boolean;
}

/**
 * A desired-state reconciler over the verb client: screens and the
 * bootstrap declare WHAT should be live (stream sessions, board projects,
 * at most a screenful of diff watches) and this owns WHEN to (re)issue the
 * subscribe requests.
 *
 * Key desktop facts this leans on:
 * - `SubscriptionRegistry.set` desktop-side replaces-and-tears-down a prior
 *   subscription under the same key, so re-issuing a subscribe is always
 *   safe and doubles as "refresh the snapshot".
 * - `SessionManager.onEstablished` fires only on the null-to-established
 *   transition: a routine ~2 minute desktop rekey does NOT reset streams
 *   (the desktop keeps its registry across rekeys), while a transport drop
 *   runs `ChannelController`'s `session.reset()`, so the next handshake
 *   fires it - exactly when the desktop may have torn subscriptions down
 *   and a fresh snapshot is wanted anyway. Resubscribe-on-established is
 *   both necessary and sufficient.
 *
 * Every subscribe result flows through the sinks, making first-subscribe
 * and resubscribe one code path: stores always get snapshots from sinks
 * and deltas from FeedRouter.
 */
export class SubscriptionManager {
  private readonly session: SessionManager;
  private readonly verbs: VerbClient;
  private readonly sinks: SubscriptionSnapshotSinks;
  private readonly isTerminalWanted: (sessionId: string) => boolean;
  private readonly isFullBoardWanted: (projectId: string) => boolean;
  private readonly unsubscribeEstablished: Unsubscribe;
  private readonly unsubscribeRekey: Unsubscribe;

  private desiredStreamIds = new Set<string>();
  private desiredBoardIds = new Set<string>();
  private readonly desiredDiffsByKey = new Map<string, DesiredDiff>();

  private readonly activeStreamIds = new Set<string>();
  private readonly activeBoardIds = new Set<string>();
  /**
   * The projection each board's last SUCCESSFUL subscribe actually returned,
   * as opposed to the one wanted (wantedBoardView). Kept apart so a failed
   * upgrade can be retried: reading the want as if it had landed would make
   * every later request a no-op, and the Board tab would wait on a snapshot
   * nobody was going to ask for again.
   */
  private readonly activeBoardViewByProjectId = new Map<string, ReadBoardView>();
  /**
   * Boards the desktop could not send in full (`response-too-large`), read at
   * 'sessions' here instead. The want outlives this connection, so without
   * this every later one would ask only for the board it cannot have, and the
   * project's rows on the Agents feed would never load. Opening the board
   * again tries the full one again (ensureFullBoard).
   */
  private readonly tooLargeFullBoardIds = new Set<string>();
  /**
   * Board subscribes issued and not yet answered, by project, with the view
   * they asked for. A re-establish issues one subscribe per desired board from
   * onEstablished, and connectionManager's own established listener then runs
   * the bootstrap, whose setDesiredBoards re-declares the same set. Before
   * this map, whether that second pass re-subscribed every board depended on
   * the desktop answering the project list before or after the N board reads:
   * `activeBoardIds` only fills as snapshots land, so a fast project list
   * meant 2N board reads, snapshots and store writes on every reconnect. An
   * identical request already in flight is the same request; only a request
   * that has settled (landed, failed, or timed out) can be re-issued, which
   * keeps ensureFullBoard's re-focus retry working for a request the
   * desktop actually lost.
   */
  private readonly pendingBoardViewByProjectId = new Map<string, ReadBoardView>();
  private readonly activeDiffKeys = new Set<string>();

  private readonly boardRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly diffRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly streamRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly boardRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly subscribeQueue = createBoundedTaskQueue(SUBSCRIBE_FAN_OUT_CONCURRENCY);
  /**
   * Which ids already have a subscribe SCHEDULED but not yet started.
   *
   * Without this the cap makes an existing tolerance into a real problem.
   * `activeStreamIds` is only written once a response lands, so during the
   * in-flight window the guard in `setDesiredStreams` is false and a second
   * reconcile re-issues - harmless today because the desktop's
   * `SubscriptionRegistry.set` replaces-and-tears-down, so a re-issue is just a
   * refresh. Behind a queue those duplicates stop being free: they occupy the
   * four slots that the sessions with no subscription at all are waiting for.
   *
   * The flag clears when the task STARTS, not when its response lands, so the
   * refresh-by-re-issue behaviour above is preserved for anything that asks
   * while the request is genuinely in flight.
   */
  private readonly queuedStreamIds = new Set<string>();
  private readonly queuedBoardIds = new Set<string>();
  /**
   * The NEWEST stream subscribe sent per session and not yet answered, by its
   * request sequence. Two jobs:
   *
   * - A reconcile that lands inside that window (a board snapshot re-listing
   *   the session the screen just opened) must not issue a second copy of a
   *   request the desktop is already answering. Measured on a release build:
   *   every column move seeded the successor's terminal twice, 30 to 45 ms
   *   apart, one from the reconcile's queue and one from the screen's open,
   *   and the page replayed a full ring for each.
   * - When two subscribes for one session overlap (a screen opening or
   *   closing while a reconcile's request is on the wire), only the newest
   *   answer counts. A Set could not tell them apart: the FIRST answer to land
   *   cleared it while the second was still on the wire.
   */
  private readonly inFlightStreamRequestBySessionId = new Map<string, number>();
  private nextStreamRequestSequence = 0;
  private disposed = false;

  constructor(options: SubscriptionManagerOptions) {
    this.session = options.session;
    this.verbs = options.verbs;
    this.sinks = options.sinks;
    this.isTerminalWanted = options.isTerminalWanted;
    this.isFullBoardWanted = options.isFullBoardWanted;
    this.unsubscribeEstablished = this.session.onEstablished(() => this.onEstablished());
    this.unsubscribeRekey = this.session.onRekey(() => this.onRekey());
  }

  setDesiredStreams(sessionIds: ReadonlySet<string>): void {
    const previousDesired = this.desiredStreamIds;
    this.desiredStreamIds = new Set(sessionIds);

    for (const sessionId of previousDesired) {
      if (!this.desiredStreamIds.has(sessionId)) this.dropStream(sessionId);
    }
    if (!this.session.isEstablished) return;
    for (const sessionId of this.desiredStreamIds) {
      if (
        !this.activeStreamIds.has(sessionId) &&
        !this.inFlightStreamRequestBySessionId.has(sessionId) &&
        !this.streamRetryTimers.has(sessionId)
      ) {
        this.enqueueStreamSubscribe(sessionId);
      }
    }
  }

  setDesiredBoards(projectIds: ReadonlySet<string>): void {
    const previousDesired = this.desiredBoardIds;
    this.desiredBoardIds = new Set(projectIds);

    for (const projectId of previousDesired) {
      if (!this.desiredBoardIds.has(projectId)) this.dropBoard(projectId);
    }
    if (!this.session.isEstablished) return;
    for (const projectId of this.desiredBoardIds) {
      if (!this.activeBoardIds.has(projectId)) this.enqueueBoardSubscribe(projectId);
    }
  }

  /**
   * Ask now for a full board that was just opened - the Board tab, which
   * renders every column and every card, not just the ones with an agent on
   * them. The caller records the want first (isFullBoardWanted), and every
   * later subscribe reads it, so this only saves waiting for the next one.
   *
   * Deduplicates on what LANDED and what is in flight, never on the want: the
   * want is already recorded by the time this runs, so it cannot say whether
   * the board was ever asked for.
   *
   * Safe to call repeatedly, and the Board tab does on every focus: while the
   * full board has not actually landed this asks at once instead of waiting
   * for the retry ladder's next step. A request still in flight is not lost,
   * and is not re-issued (pendingBoardViewByProjectId).
   */
  ensureFullBoard(projectId: string): void {
    if (this.activeBoardViewByProjectId.get(projectId) === 'full') return;
    if (!this.desiredBoardIds.has(projectId) || !this.session.isEstablished) return;
    this.tooLargeFullBoardIds.delete(projectId);
    this.clearBoardRetry(projectId);
    void this.subscribeBoard(projectId);
  }

  /** At most a screenful of these exist (the Changes tab sets one on focus, null on blur) - the desktop fs-watcher is the scarce resource. */
  setDesiredDiff(diffKey: string, input: DesiredDiff | null): void {
    if (input === null) {
      const previous = this.desiredDiffsByKey.get(diffKey);
      this.desiredDiffsByKey.delete(diffKey);
      if (this.activeDiffKeys.has(diffKey) && previous) this.dropDiff(diffKey, previous);
      return;
    }
    const previous = this.desiredDiffsByKey.get(diffKey);
    this.desiredDiffsByKey.set(diffKey, input);
    const scopeChanged =
      previous !== undefined &&
      (previous.scope !== input.scope || previous.projectId !== input.projectId || previous.taskId !== input.taskId);
    if (!this.session.isEstablished) return;
    // A scope change is a re-subscribe (the desktop keys the watch by task, or
    // by project for a project-folder diff, and replaces it); an unchanged
    // active watch needs nothing.
    if (!this.activeDiffKeys.has(diffKey) || scopeChanged) void this.subscribeDiff(diffKey, input);
  }

  /** Debounced re-subscribe: the BoardEvent delta carries ids only, so reconciliation is a fresh snapshot. */
  refreshBoard(projectId: string): void {
    if (!this.desiredBoardIds.has(projectId)) return;
    const existingTimer = this.boardRefreshTimers.get(projectId);
    if (existingTimer) return;
    this.boardRefreshTimers.set(
      projectId,
      setTimeout(() => {
        this.boardRefreshTimers.delete(projectId);
        if (this.session.isEstablished && this.desiredBoardIds.has(projectId)) void this.subscribeBoard(projectId, { force: true });
      }, BOARD_REFRESH_DEBOUNCE_MS),
    );
  }

  /**
   * Immediate re-subscribe for one stream, carrying whatever `isTerminalWanted`
   * says NOW. Two callers: a session screen opening (the fresh scrollback its
   * terminal seeds from, and the switch to live PTY bytes) and the last screen
   * on a session closing (the switch back to list-only).
   *
   * Deliberately NOT queued, and the same goes for `ensureFullBoard` and
   * `refreshBoard`. Those are one request each, caused by a user action, and
   * the screen is waiting on the answer; putting them behind the fan-out cap
   * would make opening a session screen wait on up to four background
   * subscribes. The cap exists for the storms, which are the reconciles that
   * issue one request PER project or PER session. A direct re-issue can
   * overlap a queued task for the same id, which is the refresh-by-re-issue
   * the desktop's replace-and-tear-down already makes safe.
   */
  refreshStream(sessionId: string): void {
    if (!this.desiredStreamIds.has(sessionId) || !this.session.isEstablished) return;
    // A reconcile's copy still waiting in the queue is superseded by this
    // direct one: it would read the same want when it started and answer the
    // same question a second time (the successor seeded twice per swap).
    this.queuedStreamIds.delete(sessionId);
    void this.subscribeStream(sessionId);
  }

  /** Debounced diff refetch after a DiffEvent (the event is a payload-less "re-fetch" signal). */
  refreshDiff(diffKey: string): void {
    if (!this.desiredDiffsByKey.has(diffKey)) return;
    if (this.diffRefreshTimers.has(diffKey)) return;
    this.diffRefreshTimers.set(
      diffKey,
      setTimeout(() => {
        this.diffRefreshTimers.delete(diffKey);
        const desired = this.desiredDiffsByKey.get(diffKey);
        if (desired && this.session.isEstablished) void this.subscribeDiff(diffKey, desired);
      }, DIFF_REFRESH_DEBOUNCE_MS),
    );
  }

  /** Read-only copies of the desired/active sets, for the dev inspect bridge. */
  debugSnapshot(): {
    desiredStreams: string[];
    activeStreams: string[];
    /** The desired streams this manager asks LIVE PTY bytes for - a lost terminal want shows here. */
    terminalStreams: string[];
    desiredBoards: string[];
    activeBoards: string[];
    /** The desired boards this manager asks for in full - a lost full-board want shows here. */
    fullBoards: string[];
    desiredDiffKeys: string[];
    activeDiffKeys: string[];
  } {
    return {
      desiredStreams: [...this.desiredStreamIds].sort(),
      activeStreams: [...this.activeStreamIds].sort(),
      terminalStreams: [...this.desiredStreamIds].filter((sessionId) => this.isTerminalWanted(sessionId)).sort(),
      desiredBoards: [...this.desiredBoardIds].sort(),
      activeBoards: [...this.activeBoardIds].sort(),
      fullBoards: [...this.desiredBoardIds].filter((projectId) => this.wantedBoardView(projectId) === 'full').sort(),
      desiredDiffKeys: [...this.desiredDiffsByKey.keys()].sort(),
      activeDiffKeys: [...this.activeDiffKeys].sort(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.subscribeQueue.clear();
    this.queuedStreamIds.clear();
    this.queuedBoardIds.clear();
    this.unsubscribeEstablished();
    this.unsubscribeRekey();
    for (const timer of this.boardRefreshTimers.values()) clearTimeout(timer);
    this.boardRefreshTimers.clear();
    for (const timer of this.diffRefreshTimers.values()) clearTimeout(timer);
    this.diffRefreshTimers.clear();
    for (const timer of this.streamRetryTimers.values()) clearTimeout(timer);
    this.streamRetryTimers.clear();
    for (const timer of this.boardRetryTimers.values()) clearTimeout(timer);
    this.boardRetryTimers.clear();
  }

  /**
   * Schedules a stream subscribe behind the fan-out cap.
   *
   * Every precondition is re-checked at DRAIN time rather than trusted from
   * the closure, because the gap between enqueue and start is now unbounded.
   * A session can be desired, dropped, and desired again while its task waits;
   * the transport can drop and re-handshake. Checking only at enqueue would
   * re-establish a stream nobody wants (the drop already ran, so nothing would
   * ever tear it down again) or fire a request at a dead session.
   *
   * Note the flag is NOT cleared by `dropStream`. A queued task that finds its
   * session no longer desired simply no-ops, and one whose session was
   * re-desired in the meantime does the work the re-add wanted, so the flag can
   * stay set across the whole drop-and-re-add cycle without either losing a
   * subscribe or issuing two.
   */
  private enqueueStreamSubscribe(sessionId: string, isRetry = false): void {
    if (this.disposed || this.queuedStreamIds.has(sessionId)) return;
    this.queuedStreamIds.add(sessionId);
    this.subscribeQueue.enqueue(async () => {
      // Superseded while waiting: a direct subscribe for this id (a session
      // screen opening or closing) already went out carrying the current want,
      // so this copy has nothing left to ask. `delete` doubles as the check.
      if (!this.queuedStreamIds.delete(sessionId)) return;
      // The isEstablished half is belt-and-braces: `SessionManager.send`
      // throws on a dead session anyway, so omitting it puts nothing on the
      // wire either. What it buys is that the task no-ops instead of throwing
      // into `subscribeStream`'s catch, which would arm a retry timer per
      // queued session for a connection that is already gone.
      if (this.disposed || !this.session.isEstablished || !this.desiredStreamIds.has(sessionId)) return;
      await this.subscribeStream(sessionId, isRetry);
    });
  }

  private enqueueBoardSubscribe(projectId: string, attempt = 0): void {
    if (this.disposed || this.queuedBoardIds.has(projectId)) return;
    this.queuedBoardIds.add(projectId);
    this.subscribeQueue.enqueue(async () => {
      this.queuedBoardIds.delete(projectId);
      if (this.disposed || !this.session.isEstablished || !this.desiredBoardIds.has(projectId)) return;
      await this.subscribeBoard(projectId, { attempt });
    });
  }

  private onEstablished(): void {
    // The previous connection's actives are meaningless on a fresh
    // handshake (the desktop tore its registry down on disconnect).
    this.activeStreamIds.clear();
    this.activeBoardIds.clear();
    this.activeBoardViewByProjectId.clear();
    this.activeDiffKeys.clear();
    // Anything still pending was issued on the previous session's keys; the
    // controller rejected it, and the catch below clears it as it settles. A
    // fresh handshake starts from nothing in flight, and every board is
    // re-issued below, so an armed retry would only duplicate that.
    this.pendingBoardViewByProjectId.clear();
    for (const timer of this.boardRetryTimers.values()) clearTimeout(timer);
    this.boardRetryTimers.clear();
    // The biggest fan-out there is: every board and every live session at
    // once, on a path that also runs after a transport drop, so it is exactly
    // the cold-start storm repeated on every reconnect. Hence the cap.
    //
    // The full-first ordering matters MORE behind that cap, not less. The
    // boards wanted in full are the ones a Board tab has shown, and the
    // desktop answers in issue order; unqueued, a feed-only project ahead of
    // them cost one round trip of latency, but with only
    // SUBSCRIBE_FAN_OUT_CONCURRENCY in flight it can cost several drains'
    // worth before the screen the user is looking at is even asked for.
    const boardsFullFirst = [...this.desiredBoardIds].sort(
      (left, right) => Number(this.wantedBoardView(right) === 'full') - Number(this.wantedBoardView(left) === 'full'),
    );
    for (const projectId of boardsFullFirst) this.enqueueBoardSubscribe(projectId);
    for (const sessionId of this.desiredStreamIds) this.enqueueStreamSubscribe(sessionId);
    for (const [diffKey, desired] of this.desiredDiffsByKey) void this.subscribeDiff(diffKey, desired);
  }

  /**
   * A board subscribe in flight across a rekey could lose its ANSWER the same
   * way the bootstrap could (see connectionManager's onRekey listener): the
   * desktop sealed the snapshot under the old keys after this phone had
   * switched, so it failed to open and the board it asked for stayed empty
   * until the next reconcile. (This comment used to say the subscribe itself
   * was sealed under keys the desktop had retired, which had the direction
   * backwards; see task #109.) SessionManager now keeps the superseded receive
   * streams for that window, so this re-issue is the backstop for an answer
   * sealed under keys the phone no longer holds. It costs one duplicate
   * snapshot in the case where the answer was merely late, which
   * applyBoardSnapshot absorbs; `force` is what lets it past the in-flight
   * dedupe. Streams and diffs are not re-issued here: a lost stream subscribe
   * is re-declared by the next board snapshot's reconcile, and a diff by its
   * own screen's focus.
   */
  private onRekey(): void {
    if (!this.session.isEstablished) return;
    for (const projectId of [...this.pendingBoardViewByProjectId.keys()]) {
      if (this.desiredBoardIds.has(projectId)) void this.subscribeBoard(projectId, { force: true });
    }
  }

  private async subscribeStream(sessionId: string, isRetry = false, isReask = false): Promise<void> {
    const wantsTerminal = this.isTerminalWanted(sessionId);
    this.nextStreamRequestSequence += 1;
    const requestSequence = this.nextStreamRequestSequence;
    this.inFlightStreamRequestBySessionId.set(sessionId, requestSequence);
    // Clears the in-flight entry only if it is still THIS request's: a newer
    // overlapping subscribe for the same session owns it now. Answers once
    // per request: when the snapshot sink throws after the success path
    // settled, the catch must see the same verdict (and arm the retry), not
    // re-read an entry that settling already removed.
    let settledAsNewest: boolean | null = null;
    const settle = (): boolean => {
      if (settledAsNewest === null) {
        settledAsNewest = this.inFlightStreamRequestBySessionId.get(sessionId) === requestSequence;
        if (settledAsNewest) this.inFlightStreamRequestBySessionId.delete(sessionId);
      }
      return settledAsNewest;
    };
    try {
      const snapshot = await this.verbs.readStreamSubscribe(sessionId, { terminal: wantsTerminal });
      const isNewest = settle();
      if (this.disposed || !this.desiredStreamIds.has(sessionId)) return;
      // Same staleness rule as subscribeBoard, by request rather than by flag.
      // Two subscribes for one session overlap whenever a screen opens or
      // closes while another request is on the wire, and the answers can land
      // in either order; only the newest one describes what was last asked.
      if (!isNewest) return;
      if (this.isTerminalWanted(sessionId) !== wantsTerminal) {
        // The want changed while this was in flight and nothing newer was
        // issued for it (the change landed when no direct subscribe could go
        // out). Dropping this answer silently used to strand the session
        // desired, inactive and on the wrong projection until the next board
        // snapshot happened to re-list it. Ask again with the current want -
        // ONCE per chain: a want that flips on every round trip must not turn
        // this into a request loop, and the next screen open, close or
        // reconcile asks again anyway.
        if (!isReask && this.session.isEstablished) void this.subscribeStream(sessionId, false, true);
        return;
      }
      this.activeStreamIds.add(sessionId);
      this.sinks.onStreamSnapshot(sessionId, snapshot);
    } catch (error) {
      const isNewest = settle();
      if (this.disposed || !this.desiredStreamIds.has(sessionId)) return;
      // A newer request is on the wire and decides; this failure is moot.
      if (!isNewest) return;
      if (error instanceof CapabilityError) {
        // A refusal is not proof of death, so the session stays DESIRED. The
        // desktop's capability router answers any exception thrown inside a
        // handler with a codeless `ok: false`, so a transient throw on a live
        // session looks exactly like "No such session". Pruning it here used
        // to make every re-ask a no-op (refreshStream gates on the desired
        // set) until a board snapshot happened to re-list it, and the session
        // screen showed a live session as ended meanwhile. The board decides
        // whether it is dead; see SessionScreen's signal 3.
        //
        // `response-too-large` is one refusal that is neither reported nor
        // retried: the protocol says the target still exists, and the same
        // request would be refused again.
        //
        // `not-granted` is the other (protocol 0.33.0): the person took Agent
        // output from this phone on the desktop. The session is as alive as
        // it was, so reporting it would end it on screen ("Session ended"),
        // and a retry would only be refused. The grant re-subscribes when it
        // comes back (grantReconcile).
        if (error.code === RESPONSE_TOO_LARGE_ERROR_CODE || isNotGrantedRefusal(error)) return;
        this.sinks.onStreamRejected(sessionId, error);
      }
      // A refusal, a timeout or a transient transport failure: retry once
      // after a beat, then leave it to the next re-ask (a screen opening, an
      // established, a board snapshot's reconcile).
      if (!isRetry && !this.streamRetryTimers.has(sessionId)) {
        this.streamRetryTimers.set(
          sessionId,
          setTimeout(() => {
            this.streamRetryTimers.delete(sessionId);
            // Queued, not direct: a transport hiccup fails the whole fan-out
            // at once, so every retry timer fires within the same tick and
            // the retry is a second storm in its own right.
            if (this.session.isEstablished && this.desiredStreamIds.has(sessionId)) this.enqueueStreamSubscribe(sessionId, true);
          }, STREAM_RETRY_DELAY_MS),
        );
      }
    }
  }

  /**
   * `force` is for refreshBoard only: a board event that lands while a
   * subscribe is still in flight means the snapshot about to arrive may
   * predate the change, so the refresh must go out regardless. Every
   * reconcile path (established, desired-set changes, the Board tab's
   * upgrade) asks for the same thing an in-flight request already asked for,
   * and is deduplicated. `attempt` counts the retries behind this request.
   */
  private async subscribeBoard(projectId: string, options: { force?: boolean; attempt?: number } = {}): Promise<void> {
    const view = this.wantedBoardView(projectId);
    if (!options.force && this.pendingBoardViewByProjectId.get(projectId) === view) return;
    this.pendingBoardViewByProjectId.set(projectId, view);
    const issuedAt = Date.now();
    try {
      const snapshot = await this.verbs.readBoardSubscribe(projectId, { view });
      if (this.pendingBoardViewByProjectId.get(projectId) === view) this.pendingBoardViewByProjectId.delete(projectId);
      if (this.disposed || !this.desiredBoardIds.has(projectId)) return;
      // A response that answers a view we no longer want is stale, and
      // applying it would UNDO a newer one. Two subscribes for the same
      // project are legitimately in flight together (bootstrap asks for
      // 'sessions', the Board tab focusing then asks for 'full'), and
      // responses can land out of issue order. Without this, a late
      // 'sessions' snapshot overwrites the landed 'full' one: applyBoardSnapshot
      // replaces tasksById wholesale, so every task without a live session
      // vanishes from the Board tab, any optimistic move over one of them has
      // nothing left to commit against, and the screen strands on its skeleton
      // until the tab is re-focused. Mirrors the check subscribeDiff makes.
      if (this.wantedBoardView(projectId) !== view) return;
      this.activeBoardIds.add(projectId);
      this.activeBoardViewByProjectId.set(projectId, view);
      // An overlapping request (a refocus, a board event) can land while a
      // retry is still armed, which would only read the same board again.
      this.clearBoardRetry(projectId);
      this.sinks.onBoardSnapshot(snapshot);
    } catch (error) {
      if (this.pendingBoardViewByProjectId.get(projectId) === view) this.pendingBoardViewByProjectId.delete(projectId);
      if (this.disposed || !this.desiredBoardIds.has(projectId)) return;
      const rejected = error instanceof CapabilityError;
      // Boards was taken from this phone (protocol 0.33.0's `not-granted`):
      // the desktop closed this board's feed as it did so, so it is no longer
      // active. Left marked active, the bootstrap that runs when Boards comes
      // back would declare the same set and re-read nothing.
      if (isNotGrantedRefusal(error)) {
        this.activeBoardIds.delete(projectId);
        this.activeBoardViewByProjectId.delete(projectId);
      }
      // Too big to send in full, which asking again would not change. A full
      // board that already landed here stays on screen as it was: reading
      // 'sessions' over it would put the Board back on its skeleton.
      if (view === 'full' && this.activeBoardViewByProjectId.get(projectId) !== 'full' && rejected && error.code === RESPONSE_TOO_LARGE_ERROR_CODE) {
        this.tooLargeFullBoardIds.add(projectId);
        this.enqueueBoardSubscribe(projectId);
      }
      const attempt = options.attempt ?? 0;
      const retryDelayMs = this.boardRetryTimers.has(projectId) ? null : this.nextBoardRetryDelayMs(projectId, error, attempt);
      traceConnection('board-subscribe', {
        outcome: rejected ? 'rejected' : 'failed',
        view,
        ms: Date.now() - issuedAt,
        retry: retryDelayMs !== null,
      });
      if (retryDelayMs === null) return;
      // Through the queue, so a mass timeout on the cold-start fan-out cannot
      // become a second uncapped storm, exactly as subscribeStream does.
      this.boardRetryTimers.set(
        projectId,
        setTimeout(() => {
          this.boardRetryTimers.delete(projectId);
          if (this.session.isEstablished && this.desiredBoardIds.has(projectId)) this.enqueueBoardSubscribe(projectId, attempt + 1);
        }, retryDelayMs),
      );
    }
  }

  private wantedBoardView(projectId: string): ReadBoardView {
    return this.isFullBoardWanted(projectId) && !this.tooLargeFullBoardIds.has(projectId) ? 'full' : 'sessions';
  }

  /**
   * How long to wait before asking for a failed board again, or null to leave
   * it to the other recoveries (established, refreshBoard, a desired-set
   * change, the Board tab re-focusing).
   *
   * A full board that is wanted and has not landed is asked for until it does,
   * a refusal included: the desktop's capability router answers any exception
   * inside a handler with a codeless refusal, so one is not proof that the
   * next will be refused too, and the screen waiting on it draws a skeleton
   * that nothing else ends. Two refusals are answers about the request itself
   * and are never repeated: `not-granted` (the board comes back with the grant)
   * and `response-too-large`, after which the board is no longer asked for in
   * full (tooLargeFullBoardIds).
   *
   * Any other board, which is a feed row or a refresh of a full board already
   * on screen: a refusal is an answer, and a timeout or a transport failure is
   * retried once.
   */
  private nextBoardRetryDelayMs(projectId: string, error: unknown, attempt: number): number | null {
    if (this.wantedBoardView(projectId) === 'full' && this.activeBoardViewByProjectId.get(projectId) !== 'full') {
      if (isNotGrantedRefusal(error)) return null;
      return Math.min(FULL_BOARD_RETRY_MAX_MS, BOARD_RETRY_DELAY_MS * 2 ** attempt);
    }
    if (error instanceof CapabilityError || attempt > 0) return null;
    return BOARD_RETRY_DELAY_MS;
  }

  private clearBoardRetry(projectId: string): void {
    const retryTimer = this.boardRetryTimers.get(projectId);
    if (retryTimer === undefined) return;
    clearTimeout(retryTimer);
    this.boardRetryTimers.delete(projectId);
  }

  private async subscribeDiff(diffKey: string, desired: DesiredDiff): Promise<void> {
    try {
      const fileList = await this.verbs.readDiffFileList({ taskId: desired.taskId, projectId: desired.projectId, scope: desired.scope });
      if (this.disposed || this.desiredDiffsByKey.get(diffKey) !== desired) return;
      this.activeDiffKeys.add(diffKey);
      this.sinks.onDiffFileList(diffKey, fileList);
    } catch (error) {
      // Screen-driven, and the Changes tab can re-trigger via setDesiredDiff -
      // but it can only show the failure if it is TOLD about it. Swallowing
      // here left `fileListStatus` on 'loading' forever, so a refused or
      // timed-out diff rendered as a skeleton that never resolved, and
      // DiffFetchStatus's 'error' member had no writer at all.
      //
      // Same staleness guard as the success path: a watch that has since been
      // dropped or re-scoped must not write over the current one's state.
      if (this.disposed || this.desiredDiffsByKey.get(diffKey) !== desired) return;
      // Except a `not-granted` refusal (protocol 0.33.0), which is not a
      // failure to show: the grant dims the Changes segment and moves the
      // session off it, so "Could not load changes" would only flash.
      if (isNotGrantedRefusal(error)) return;
      this.sinks.onDiffFetchFailed(diffKey, desired.scope);
    }
  }

  private dropStream(sessionId: string): void {
    const retryTimer = this.streamRetryTimers.get(sessionId);
    if (retryTimer) {
      clearTimeout(retryTimer);
      this.streamRetryTimers.delete(sessionId);
    }
    // The terminal want is not this manager's to clear: it is the screen's
    // terminal retention (isTerminalWanted), which lives outside every
    // connection. A stream can drop out of the desired set while its screen
    // stays mounted (the task gets archived desktop-side, say), and the re-add
    // must come back with live PTY bytes, not list-only.
    if (!this.activeStreamIds.has(sessionId)) return;
    this.activeStreamIds.delete(sessionId);
    if (this.session.isEstablished) void this.verbs.readStreamUnsubscribe(sessionId).catch(() => undefined);
  }

  private dropBoard(projectId: string): void {
    const refreshTimer = this.boardRefreshTimers.get(projectId);
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      this.boardRefreshTimers.delete(projectId);
    }
    this.clearBoardRetry(projectId);
    // The full-board want is not this manager's to clear, for dropStream's
    // reason: the Board can still be showing a project that leaves the list
    // and comes back, and the re-add must come back full. What LANDED does go,
    // or a stale 'full' would make ensureFullBoard a no-op after the re-add.
    this.activeBoardViewByProjectId.delete(projectId);
    this.tooLargeFullBoardIds.delete(projectId);
    if (!this.activeBoardIds.has(projectId)) return;
    this.activeBoardIds.delete(projectId);
    if (this.session.isEstablished) void this.verbs.readBoardUnsubscribe(projectId).catch(() => undefined);
  }

  private dropDiff(diffKey: string, desired: DesiredDiff): void {
    this.activeDiffKeys.delete(diffKey);
    if (this.session.isEstablished) {
      void this.verbs.readDiffUnsubscribe({ taskId: desired.taskId, projectId: desired.projectId }).catch(() => undefined);
    }
  }
}
