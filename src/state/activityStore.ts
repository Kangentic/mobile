import { create } from 'zustand';
import type {
  ActivityEvent,
  ActivityEventPayload,
  ActivityReasonWire,
  ActivityStateWire,
  ReadStreamResponsePayload,
  ReadStreamSessionStatusWire,
  SessionUsageWire,
} from '@kangentic/protocol';

export type TriageSection = 'needs-you' | 'working' | 'idle';

/**
 * How long a task whose session ended WITH a spawn-progress label keeps its
 * Home feed row and its board-card status glyph.
 *
 * Deliberately the same 20s as `SESSION_SWAP_GRACE_MS` in
 * `src/screens/task/SessionScreen.tsx`, so a user glancing between the feed and
 * the session screen sees one window rather than two. Kept as a second constant
 * agreeing by documented convention rather than moved: that one lives in the
 * file `tests/components/SessionScreen.session-swap.test.tsx` renders, and the
 * two rigs already couple their respawn gaps the same way (see
 * `scripts/stubDesktopPeer.mjs`'s STUB_RESPAWN_GAP_MS).
 * `tests/unit/sessionRespawnGapTiming.test.ts` pins the equality.
 *
 * The desktop's label is INTENT, not a guarantee that a successor is coming, so
 * this bound is not optional - without it a respawn that dies leaves a row
 * wearing the starting glyph forever.
 */
export const RESPAWN_ROW_GRACE_MS = 20_000;

/**
 * How long a task whose session ended WITHOUT a label keeps the same row and
 * glyph. Shorter than the labelled window, because at arrival the phone
 * cannot always tell this end apart from a genuine park: an older desktop's
 * column-move swap arrives unlabelled (the suspend-then-resume shape), and so
 * does a Stop. (A 0.16.0 desktop labels every respawn before it suspends, so
 * there an unlabelled end IS a park, and a paused task's row is then kept by
 * the board's `resumable` rather than by this window.) Retaining both for a
 * short span is what keeps the row from vanishing and reappearing on every
 * column move; the bound is what keeps a park from lingering. Equal to
 * `SESSION_SWAP_QUIET_MS` (the session screen's silent phase), pinned by
 * `tests/unit/sessionRespawnGapTiming.test.ts`, so a swap that goes quiet on
 * the session screen goes quiet on the list surfaces for the same span.
 */
export const ENDED_ROW_GRACE_MS = 8_000;

/**
 * One session end, in flight: the desktop's phase label when it sent one
 * (null for an unlabelled end), when the ending session reported it, and
 * WHICH session ended - so the successor's `registerSession` can find the
 * ghost entry and take over its place on the Home feed. Read through
 * `selectTaskRespawn`, which applies the window.
 */
export interface RespawnInFlight {
  label: string | null;
  reportedAt: number;
  endedSessionId: string;
}

/** The retention window a given end earns: a labelled one is explicit desktop intent, an unlabelled one is a bet. */
export function respawnGraceMs(respawn: Pick<RespawnInFlight, 'label'>): number {
  return respawn.label !== null ? RESPAWN_ROW_GRACE_MS : ENDED_ROW_GRACE_MS;
}

/**
 * The session the desktop named as an ended session's successor
 * (`session-ended.successorSessionId`, protocol 0.16.0), before any board
 * snapshot has caught up with it.
 *
 * A desktop resume never reuses the paused session's id: a feed held on a
 * paused row (the idle-timeout suspend and the startup placeholder leave
 * `task.session_id` on one) can only END, naming the new session. The
 * reconciler treats this as the task's session until the board names one
 * itself, so the successor is subscribed at once rather than a debounced board
 * round trip later. Read through `selectPendingSuccessor`, which applies the
 * window.
 *
 * Kept apart from `respawnByTaskId` on purpose: `registerSession` clears that
 * record the moment the successor registers, and the successor still needs
 * this fact after that, until the board lists it, or the next snapshot that
 * still says null would prune the successor and drop its stream.
 */
export interface PendingSuccessor {
  sessionId: string;
  endedSessionId: string;
  /** The ended session's project, when the phone held an entry for it; null otherwise (the reconciler looks the task up). */
  projectId: string | null;
  reportedAt: number;
}

/**
 * Who owns a session. A board task's agent, or a Command Terminal (protocol
 * 0.20.0): an agent the desktop runs at a project's root with no task.
 */
export type SessionOwnerKind = 'task' | 'command-terminal';

export interface SessionActivityEntry {
  sessionId: string;
  /**
   * The owning task's id, or '' for a Command Terminal, which belongs to no
   * task. The desktop stamps a terminal's stream events with a made-up task id
   * of its own; it is never recorded here, because the task-keyed machinery
   * below (the respawn retention, the successor hop) would then treat a
   * terminal's end as a task's session swap and keep its row on screen.
   */
  taskId: string;
  projectId: string;
  /**
   * Set once, at registration, and never inferred from `taskId`: everything
   * that must not touch a terminal (the swap retention, the respawn sweep, the
   * successor hop) branches on this.
   */
  kind: SessionOwnerKind;
  /**
   * True once the desktop has classified the session's activity at all: a
   * snapshot whose activity state is non-null, or any `activity` or prompt
   * push. A Command Terminal's input stays disabled until then, because in
   * the moment after spawn the agent has not started and the PTY is a bare
   * shell (the desktop's docs/integrations/mobile-bridge/capability-verbs.md
   * states this as the phone's half of
   * the "no shell reach" promise). `state` alone cannot say it: a snapshot
   * with a null state is recorded as 'idle'.
   */
  activityObserved: boolean;
  state: ActivityStateWire;
  reason: ActivityReasonWire | null;
  usage: SessionUsageWire | null;
  /** The live outstanding prompt id (permission prompts AND AskUserQuestion/ExitPlanMode pauses), or null. */
  awaitedPromptId: string | null;
  /** The prompt dialog's numbered option labels from the desktop's PTY probe (protocol 0.6.0), or null when unknown. */
  awaitedPromptOptions: string[] | null;
  /**
   * The agent's last message as a ready-to-render line, pushed by the desktop
   * (protocol 0.8.0+), or null when the desktop predates it. Null is what
   * keeps the Home feed's own transcript peek alive as the fallback, so this
   * must never be set to an empty string to mean "nothing to say".
   */
  messagePreview: string | null;
  /**
   * True while `messagePreview` is the GHOST's line, copied by successorEntry
   * so the Home row shows nothing new across a swap. The successor may be a
   * different conversation (an isolated column's session ending and the main
   * one resuming), so the line is only borrowed: the successor's first
   * snapshot drops it, which hands the row back to its own peek, and a
   * preview the successor pushes itself replaces it outright. Seen live: a
   * resumed session that stayed idle wore the dead review agent's sentence
   * for minutes.
   */
  inheritedPreview: boolean;
  /** Epoch ms of the last snapshot/event touching this session. */
  lastEventAt: number;
  /**
   * The DESKTOP's time (protocol 0.31.0 `ActivityEvent.at`) of the change that
   * put this entry in its current state: a state change, a new pending prompt,
   * or the session's end. Null when that change carried no time (an older
   * desktop) or came from a snapshot, which carries none.
   *
   * The local notifier stamps an alert it posts with this as the alert's
   * `sentAt`, so a sealed clear the desktop sends after the keepalive ends can
   * cover it (clearEntryCovers: `sentAt <= notifiedAt`, both on the desktop's
   * clock). Two rules keep that safe, and both err toward keeping an alert:
   * only the change that raises an alert moves it (a usage or preview push
   * arriving later must not carry the stamp past the desktop's record, which
   * would only lose the clear), and a change with no time, or a snapshot,
   * resets it to null rather than leaving an EARLIER change's time behind,
   * which would make a newer alert look old enough for a late clear to remove.
   */
  desktopTransitionAt: number | null;
  /**
   * Epoch ms of when this session ENTERED its current triage section. This
   * is the feed's ordering key, deliberately NOT lastEventAt: two agents
   * working at once each bump lastEventAt on every token, so ordering by it
   * made them trade places continuously while the user was trying to read
   * them. A row's position now only changes when its section does.
   */
  enteredSectionAt: number;
  /**
   * Epoch ms of the last EVENT-driven triage-section change (thinking to
   * idle, a prompt arriving), or null. Drives the feed's landing pulse so
   * the eye can track a row that just moved. Snapshot re-applies
   * (reconnect, pull-to-refresh) deliberately never set it: a mass
   * reshuffle should snap silently, not light up the whole feed.
   */
  sectionChangedAt: number | null;
  /** Session events since the last markRead (the triage unread badge). */
  unreadCount: number;
  /**
   * 'pending' until the first snapshot lands; 'rejected' when the desktop
   * refused the stream subscribe; 'ended' when the desktop pushed
   * `session-ended` for a session that WAS live and subscribed.
   *
   * 'rejected' and 'ended' are different events, not synonyms: 'rejected' is a
   * subscribe the desktop refused, while 'ended' is a session that died under
   * us. 'rejected' is NOT proof the session is gone: the desktop answers any
   * exception inside a handler with a codeless refusal, so the session screen
   * reads it as an end only when the board does not list the session, and the
   * next snapshot a re-ask lands puts it back to 'live'. Nothing but a refused
   * subscribe reaches 'rejected', so a live session that exits only ever
   * arrives here as 'ended'. 'ended' is TERMINAL - see markRejected.
   */
  feedStatus: 'pending' | 'live' | 'rejected' | 'ended';
  /**
   * Whether the end was deliberate (a desktop Stop, suspend or shutdown) as
   * opposed to a crash. Null until a `session-ended` event arrives. Kept
   * separate from feedStatus because only an UNINTENTIONAL end is worth a
   * notification - see localNotifier.
   */
  endedIntentionally: boolean | null;
  /**
   * The desktop's lifecycle status for this session AS OF THE LAST SNAPSHOT,
   * or null when no snapshot has landed yet.
   *
   * `null` and `'running'` are NOT synonyms. Null means this entry has only
   * been registered, never snapshotted (it is still `feedStatus: 'pending'`).
   * `'running'` means a snapshot DID land and either said so or omitted the
   * field, which is the fallback the protocol mandates for pre-0.5.0 desktops.
   *
   * NOT AN ENDEDNESS SIGNAL, and this is the load-bearing part. `feedStatus`
   * and `endedSessionIds` are the authority on whether a session is over; this
   * is a snapshot-time observation that goes stale between snapshots. An entry
   * that snapshots 'suspended' and then receives `session-ended` keeps the
   * stale 'suspended' - correct, not a bug to fix by writing 'exited' here,
   * which would give two fields authority over one fact.
   *
   * LIVE UPDATES. From protocol 0.16.0 the desktop pushes every later change
   * for the same session id as the `status` activity payload (queued ->
   * running, -> suspended, -> exited), so on such a desktop this field is
   * current rather than a snapshot-time observation. `storeFeed` holds a push
   * INTO 'suspended' back until the end or the respawn label that explains it
   * arrives (see `SUSPEND_PUSH_HOLD_MS`), because the desktop suspends before
   * every respawn and a bare 'suspended' would read "Paused" for the gap. On
   * such a desktop (`statusPushed`) only the push, or the agent visibly
   * working, retires 'queued' (`retiresQueued`); on an older one any payload
   * does.
   *
   * THE PRE-0.16 FALLBACK IS A RESUME, and it is a liveness correction rather
   * than an endedness one. `applyActivityEvent` clears a stale 'suspended' when
   * an `activity` event reports 'thinking', because a thinking session is by
   * definition not parked. Without that, staleness on an older desktop is
   * unbounded in the one direction that costs a notification: there,
   * `sessionStatus` is written only by `applySnapshot`, a snapshot lands only
   * on a fresh `read-stream` subscribe, and `setDesiredStreams` skips ids
   * already in `activeStreamIds` - so a session observed suspended and then
   * resumed on the same established channel would keep suppressing
   * `localNotifier`'s "Agent went idle" for the rest of that connection. Only
   * 'thinking' clears, and only from 'suspended': the settle arms on a
   * thinking -> idle edge, so that is exactly the reach of the gap and nothing
   * wider.
   *
   * Nothing on the session screen may read it as an END. `SessionScreen`'s
   * `sessionEnded` is balanced against the quiet swap window, and a fourth
   * input re-opens the mid-respawn flash that window exists to prevent.
   * Display-only reads through `cardSessionDisplay` (the Resume gate in
   * `useResumeOffer`, the header, the session screen's launch face) are fine:
   * none of them feeds `sessionEnded` or the quiet window. The same applies to
   * 'exited': the protocol calls it a snapshot racing teardown, so routing it
   * into `endedSessionIds` would end the session on the phone in exactly the
   * gap the window covers. The `session-ended` PUSH stays the sole authority,
   * because it carries `intentional`, which a snapshot cannot.
   */
  sessionStatus: ReadStreamSessionStatusWire | null;
  /**
   * True when the desktop spawned this session as a resume of an earlier
   * conversation (protocol 0.16.0, the snapshot and the `status` payload). The
   * card's footer then reads "Resuming agent..." where it would read "Starting
   * agent...", for as long as the running session has reported no model. Fixed
   * for the life of a session id on the desktop; false against an older desktop,
   * which sends no such field.
   */
  resuming: boolean;
  /**
   * The STREAM's copy of whether the desktop offers Resume for this paused
   * session (protocol 0.16.0, the read-stream snapshot and the `status`
   * payload). True only when `start-session` will resume the session exactly
   * as the desktop's own Resume button does, with no on-enter automations and
   * no column message.
   *
   * NOT the gate. `useResumeOffer` gates every Resume surface on the BOARD
   * ROW's `BoardTaskWire.resumable`: a desktop pause clears the task's
   * `session_id`, so once the board refreshes the phone holds no stream on a
   * paused session, and a move to Done or an archive is no lifecycle edge of
   * the session, so this copy can stay true after the board row's has turned
   * false. It counts only while the board row still names this session, which
   * is what keeps a session screen open through the suspend itself current
   * until the board catches up.
   *
   * False against every older desktop, and that is the point: those answer
   * `start-session` on a paused task the way a move into the column does,
   * re-running the column's automations, so Resume stays hidden there rather
   * than meaning something different from the desktop's.
   */
  resumable: boolean;
  /**
   * Whether this session's desktop pushes its lifecycle edges as the `status`
   * activity payload (protocol 0.16.0+, desktop fd8c72acc). Set by a snapshot
   * that carries `resuming` or `resumable` (both arrived with the push, and
   * the protocol parser keeps them absent when a desktop sends neither), or by
   * a `status` payload itself. False on a desktop from 0.12.0 (handshake v3,
   * the oldest that still pairs) through 0.15.x, which pushes no status at all.
   *
   * It decides how a 'queued' status retires (see `applyActivityEvent`): on
   * such a desktop the push is the authority, and only that or positive proof
   * of work moves the entry on. Never read for anything else.
   */
  statusPushed: boolean;
}

interface ActivityStoreState {
  bySessionId: Record<string, SessionActivityEntry>;
  /**
   * Every sessionId the desktop has reported `session-ended` for, kept
   * SEPARATELY from bySessionId because that map is pruned and this fact must
   * outlive the pruning.
   *
   * A session that ends leaves every board in the very next snapshot (its
   * task's session_id goes null, and before protocol 0.16.0 the `'sessions'`
   * projection dropped the task outright; from 0.16.0 it keeps a paused or
   * labelled task, still with no session_id), and reconcileSessionsFromBoards
   * then deletes the activity entry for any session no board claims - taking
   * `feedStatus: 'ended'` with it, at the latest once its retention ends. A screen bound to that
   * session would see the ended state appear and vanish, which is what the
   * session-ended-state E2E flow caught. Pruning the entry is right (the feed
   * must not keep listing a dead session); losing the fact is not.
   *
   * Grows by one short string per session ended in an app run, in memory only.
   */
  endedSessionIds: Record<string, true>;
  /**
   * The desktop's in-flight spawn-progress label from a `session-ended` push
   * (e.g. "Switching model..."), keyed by the session that ended. Kept
   * SEPARATELY from `bySessionId` for the same reason `endedSessionIds` is:
   * the entry is pruned a few hundred milliseconds after the session ends
   * (reconcileSessionsFromBoards, once the board drops the sessionless task),
   * and this fact must outlive that pruning just as long as `endedSessionIds`
   * does - a screen reading it after the prune is exactly the case this
   * field exists for.
   *
   * Presence means the desktop expects a successor session to land and is
   * naming the phase it is in; absence means either a genuine park, a
   * desktop that predates the field (protocol 0.14.0, kangentic board task
   * #639), or the desktop's own column-move swap, which suspends and resumes
   * without a label. Per that field's own contract, this is INTENT, not a
   * guarantee: a consumer must keep whatever timeout already bounds its own
   * wait for a successor and use presence only to skip a redundant one, never
   * as proof one is coming. Nothing renders THIS map (the session screen
   * reads it for the connection trace alone; the cards draw the same label
   * from the task-keyed `respawnByTaskId` below), and nothing reads absence as
   * "no successor".
   *
   * Grows by one short string per respawn in an app run, in memory only -
   * same bound as `endedSessionIds`.
   */
  spawnProgressLabelBySessionId: Record<string, string>;
  /**
   * The END fact, keyed by TASK rather than by the session that ended, and
   * written on EVERY `session-ended`, label or not. Both keyings are needed
   * and neither is redundant:
   *
   * - `SessionScreen` holds `lastBoundSessionId`, so the session-keyed maps
   *   above are the only ones it can reach once the board drops the task.
   * - The Home feed row and the board card are TASK-keyed. During the gap the
   *   task has no session_id at all (`BoardScreen` reads
   *   `state.bySessionId[task.session_id]`, which is null), so they have no
   *   session id to look anything up with. Without this map the row simply
   *   vanishes for the whole swap, which is the bug this exists to fix - and
   *   an older desktop's column-move swap arrives UNLABELLED, indistinguishable
   *   from a park at arrival, so both are retained and the window
   *   (`respawnGraceMs`) is what tells them apart.
   *
   * Unlike its two siblings this map is CLEARED rather than grown forever:
   * `registerSession` drops the entry when the successor lands, so a
   * completed swap leaves nothing behind. An end with no successor leaks one
   * small object, bounded exactly like `endedSessionIds`; the grace window in
   * `selectTaskRespawn` is what stops it being DISPLAYED, so read this map
   * through that selector and never directly.
   */
  respawnByTaskId: Record<string, RespawnInFlight>;
  /**
   * The successor the desktop named for a task's ended session, keyed by
   * task, until a board names a session for that task itself. Read through
   * `selectPendingSuccessor`. Cleared by `releasePendingSuccessor` when the
   * board catches up; an entry the board never confirms is ignored once its
   * window passes and dropped by the next release.
   */
  pendingSuccessorByTaskId: Record<string, PendingSuccessor>;
  /**
   * Every session ever registered as a Command Terminal, kept SEPARATELY from
   * `bySessionId` for the reason `endedSessionIds` is: the entry is pruned the
   * moment a board stops listing the terminal, and a `session-ended` push can
   * land after that. Without this fact such an end, carrying the desktop's
   * made-up task id, was read as a task's and armed a respawn record and sweep
   * for a task that does not exist. Grows by one short string per terminal in
   * an app run, in memory only.
   */
  commandTerminalSessionIds: Record<string, true>;
  registerSession: (sessionId: string, taskId: string, projectId: string) => void;
  /**
   * Registers a Command Terminal's session (protocol 0.20.0): an entry with no
   * task, which the Agents feed draws as a terminal card. Idempotent, like
   * registerSession; an existing task entry for the same id is never relabelled.
   */
  registerCommandTerminal: (sessionId: string, projectId: string) => void;
  applySnapshot: (sessionId: string, taskId: string, projectId: string, snapshot: ReadStreamResponsePayload) => void;
  applyActivityEvent: (event: ActivityEvent) => void;
  markRejected: (sessionId: string) => void;
  removeSession: (sessionId: string) => void;
  /**
   * Drops a task's respawn record once its window has passed. The record is
   * otherwise only ever cleared by a successor registering; the reconciler
   * calls this for a ghost the board still vouches for past the window, so the
   * store write re-renders a row whose display just changed with the clock.
   */
  expireTaskRespawn: (taskId: string) => void;
  /** Drops a task's pending successor (the board named a session for the task, or the window passed). */
  releasePendingSuccessor: (taskId: string) => void;
  markRead: (sessionId: string) => void;
  reset: () => void;
}

function emptyEntry(sessionId: string, taskId: string, projectId: string, kind: SessionOwnerKind = 'task'): SessionActivityEntry {
  return {
    sessionId,
    taskId,
    projectId,
    kind,
    activityObserved: false,
    state: 'idle',
    reason: null,
    usage: null,
    awaitedPromptId: null,
    // Populated from protocol 0.6.0's awaitedPromptOptions (snapshot) and
    // permission-event options once the bumped package links; until then
    // the 0.5.x parsers strip the fields and this stays null.
    awaitedPromptOptions: null,
    // Filled by the desktop's message-preview push (protocol 0.8.0+); stays
    // null against an older desktop, which is what keeps the Home feed's own
    // transcript peek as the fallback.
    messagePreview: null,
    inheritedPreview: false,
    lastEventAt: Date.now(),
    desktopTransitionAt: null,
    enteredSectionAt: Date.now(),
    sectionChangedAt: null,
    unreadCount: 0,
    feedStatus: 'pending',
    endedIntentionally: null,
    // Null, never 'running': no snapshot has landed for a freshly registered
    // session, and the two must stay distinguishable - see the field's docs.
    sessionStatus: null,
    resuming: false,
    resumable: false,
    // Unknown until a snapshot or a status push says so.
    statusPushed: false,
  };
}

/**
 * The desktop's time on an activity event (protocol 0.31.0), or null when it
 * sent none. The feed router's `isBridgeEvent` already refuses a value that is
 * not a finite number; a non-positive one is read here as no time at all.
 */
function desktopTimeOf(event: ActivityEvent): number | null {
  return event.at !== undefined && event.at > 0 ? event.at : null;
}

/**
 * The entry a freshly registered session starts from. Ordinarily `emptyEntry`;
 * for a SUCCESSOR (a session registering for a task whose previous session
 * just ended, and whose ghost entry is still retained) it takes over the
 * ghost's place on the Home feed instead of starting from nothing.
 *
 * Why: the feed's FlashList is keyed on the session id and ordered by
 * `enteredSectionAt`, so a successor built from `emptyEntry` is a NEW row
 * that lands at the top of Idle with the task description as its body, then
 * jumps to the top of Working a round trip later when its snapshot says it is
 * thinking - two position changes and a body change inside the swap, on the
 * row that is supposed to show nothing new. Inheriting the ghost's section,
 * ordering key, preview, usage and unread badge makes the bind a same-slot
 * remount with the same body; `applySnapshot` then leaves `enteredSectionAt`
 * alone when the section it reports matches.
 *
 * What is NOT inherited, and why: a pending prompt (`'permission'` maps to
 * `'idle'`, `awaitedPromptId` stays null) belongs to the agent that died and
 * can never be answered - and `localNotifier` treats a NEW entry in
 * 'permission' as a fresh prompt, so inheriting it verbatim would push
 * "Agent needs your input" for a dead question. `reason`, `feedStatus`,
 * `sessionStatus`, `resuming` and `resumable` are the successor's own
 * liveness and stay fresh: a ghost that was paused and resumable must never
 * lend the successor a Resume offer, and whether the successor is a resume is
 * its own snapshot's to say. One
 * consequence to know: a successor inherited as 'thinking' whose snapshot
 * then reports 'idle' is a thinking-to-idle edge, which arms the notifier's
 * 45s idle settle where a fresh entry armed nothing. That is the agent going
 * idle after work the user was watching, so it is the honest reading.
 *
 * Nothing seeds when the successor id equals the ended id (the desktop never
 * reuses one across a swap; a queue promotion does, but that never ends) or
 * when the ghost has already been pruned.
 */
function successorEntry(
  sessionId: string,
  taskId: string,
  projectId: string,
  state: Pick<ActivityStoreState, 'bySessionId'>,
  respawnInFlight: RespawnInFlight | undefined,
): SessionActivityEntry {
  const fresh = emptyEntry(sessionId, taskId, projectId);
  if (respawnInFlight === undefined || respawnInFlight.endedSessionId === sessionId) return fresh;
  const ghost = state.bySessionId[respawnInFlight.endedSessionId];
  if (ghost === undefined || ghost.taskId !== taskId) return fresh;
  return {
    ...fresh,
    state: ghost.state === 'permission' ? 'idle' : ghost.state,
    enteredSectionAt: ghost.enteredSectionAt,
    messagePreview: ghost.messagePreview,
    inheritedPreview: ghost.messagePreview !== null,
    usage: ghost.usage,
    unreadCount: ghost.unreadCount,
  };
}

/**
 * Whether a payload reaching a 'queued' entry means the queue promoted it to
 * running. `status` itself never does here: it is the desktop SAYING what the
 * status is, so its own case applies it rather than this inference. Nor does
 * `session-ended`: a session cancelled out of the queue ends without ever
 * running, and calling that 'running' would be a lie the ended-state handling
 * then has to work around.
 *
 * WHY AN INFERENCE AT ALL. No later snapshot corrects a stale status:
 * `setDesiredStreams` skips a session that already has a stream, so a live
 * channel re-snapshots nothing. A promotion keeps the placeholder's session id
 * (desktop session-spawn-flow.ts: "For queue promotions, the ID was set on the
 * input when the placeholder was created"), so a stale 'queued' would outlive
 * the queue and badge a running agent as waiting for the whole connection.
 *
 * A desktop from 0.12.0 (the oldest that still pairs) through 0.15.x pushes no
 * status, so there ANY payload stays the proof, the rule this was written
 * with: a queued placeholder has `pty: null` (session-manager.ts's shouldQueue
 * branch), so its agent can emit nothing before promotion. With no push to
 * wait for, a rare early promotion there is the lesser error than a running
 * agent badged Queued. Scoping it to `activity` once left a promoted session
 * whose first push was a 'permission' hidden behind "Queued..." with its
 * prompt unshown.
 *
 * A 0.16.0+ desktop (`statusPushed`) breaks that premise and makes it
 * unnecessary. Since desktop d0aff06d4 (2026-11-01) a running agent moved into
 * a full column pauses and queues a RESUME of the same conversation, and the
 * subscribe pushes a `message-preview` for any session with a transcript
 * (read-stream.ts: "The list's one line, delivered at subscribe"). Under the
 * wide rule that preview promoted the card to "Resuming agent..." while the
 * desktop said Queued. And that desktop pushes `status` on promotion. So there
 * the push is the authority, and only positive proof of WORK stands in for it:
 * the agent thinking, or asking. A placeholder with no PTY can do neither. The
 * proof is kept, rather than trusting the push alone, because a response
 * resolves a promise while an event dispatches at once (capabilityClient.ts),
 * so a `status: 'running'` landing beside its snapshot can be applied first
 * and then overwritten by the older 'queued'. Work heals that; a preview, a
 * usage report, an event or an idle `activity` never promotes. The cost, taken
 * knowingly: a resumed agent that loses that race and then sits idle reads
 * Queued until its next snapshot (a reconnect or a pull to refresh). Retiring
 * on a usage report too would close it, but only if a desktop never serves one
 * to a placeholder.
 */
function retiresQueued(entry: SessionActivityEntry, payload: ActivityEventPayload): boolean {
  if (payload.type === 'session-ended' || payload.type === 'status') return false;
  if (!entry.statusPushed) return true;
  if (payload.type === 'activity') return payload.state === 'thinking' || payload.state === 'permission';
  if (payload.type === 'permission') return payload.pending;
  return false;
}

/**
 * Reads a `session-ended` payload's optional `spawnProgressLabel` field
 * (protocol 0.14.0+), normalising "absent" to null so callers have one empty
 * case rather than two. Absent from a pre-0.14.0 desktop, and never sent as
 * null, so the two are the same fact here: no respawn was in flight.
 *
 * The `typeof` check is kept now that the field is DECLARED, and is not
 * redundant with the type. It is the runtime floor under the store's own
 * reads: a non-string recorded here would count as "the desktop said a
 * successor is coming" and lengthen a row's retention on garbage (the label
 * is no longer rendered anywhere, so a render crash is not the risk it once
 * was). The wire path cannot deliver one today
 * (`feedRouter` gates on `isBridgeEvent`, which validates through
 * `parseActivityEventPayload` and drops the whole event on a non-string), so
 * this guards against a future producer that skips that gate, not against the
 * desktop.
 *
 * Exported only so the rig tests that assert on a produced `session-ended`
 * read it through the SAME guard the store applies, instead of hand-copying
 * these two lines and calling the copy "kept in step" when nothing keeps it so.
 */
export function extractSpawnProgressLabel(payload: ActivityEventPayload): string | null {
  if (payload.type !== 'session-ended') return null;
  return typeof payload.spawnProgressLabel === 'string' ? payload.spawnProgressLabel : null;
}

/**
 * Reads a `session-ended` payload's optional `successorSessionId` (protocol
 * 0.16.0), normalising "absent" to null. Absent from an older desktop, and
 * from an end with no successor (a removed paused row, or a successor whose own
 * spawn failed). An empty string, or the ended id itself, names no successor:
 * the desktop never reuses an id across a resume, so honouring either would
 * only re-subscribe the session that just ended.
 */
export function extractSuccessorSessionId(event: Pick<ActivityEvent, 'sessionId' | 'payload'>): string | null {
  const payload = event.payload;
  if (payload.type !== 'session-ended') return null;
  const successorSessionId = payload.successorSessionId;
  if (typeof successorSessionId !== 'string' || successorSessionId.length === 0) return null;
  return successorSessionId === event.sessionId ? null : successorSessionId;
}

/**
 * Drops a task's respawn-in-flight fact, preserving referential identity when
 * there was nothing to drop. That matters: `registerSession` runs once per live
 * task on EVERY board snapshot, so returning a fresh map each time would churn
 * every subscriber of this field on every snapshot.
 */
function clearTaskRespawn(
  respawnByTaskId: Record<string, RespawnInFlight>,
  taskId: string,
): Record<string, RespawnInFlight> {
  if (respawnByTaskId[taskId] === undefined) return respawnByTaskId;
  const next = { ...respawnByTaskId };
  delete next[taskId];
  return next;
}

export const useActivityStore = create<ActivityStoreState>((set) => ({
  bySessionId: {},
  endedSessionIds: {},
  spawnProgressLabelBySessionId: {},
  respawnByTaskId: {},
  pendingSuccessorByTaskId: {},
  commandTerminalSessionIds: {},

  registerSession: (sessionId, taskId, projectId) =>
    set((state) => {
      // A session registering for this task IS the successor landing, so the
      // respawn-in-flight fact is spent. Cleared HERE rather than on a later
      // pass so that the single board snapshot which installs the successor
      // also releases the retained ghost entry: reconcileSessionsFromBoards
      // registers every live session before it prunes, so by the time the
      // prune loop asks "is a respawn in flight for this task?" the answer is
      // already no. One snapshot, no double row, no flicker.
      //
      // The ENDED session registering again is not a successor landing, and
      // leaves the fact alone: a board snapshot that still names it (one
      // already in flight when the end arrived, or a paused row's task before
      // the board catches up with a resume) would otherwise spend the
      // retention a moment after it was recorded.
      const respawnInFlight = state.respawnByTaskId[taskId];
      const respawnByTaskId =
        respawnInFlight !== undefined && respawnInFlight.endedSessionId === sessionId
          ? state.respawnByTaskId
          : clearTaskRespawn(state.respawnByTaskId, taskId);
      const respawnChanged = respawnByTaskId !== state.respawnByTaskId;
      const existing = state.bySessionId[sessionId];
      if (existing) {
        if (existing.taskId === taskId && existing.projectId === projectId) {
          return respawnChanged ? { respawnByTaskId } : state;
        }
        return {
          bySessionId: { ...state.bySessionId, [sessionId]: { ...existing, taskId, projectId } },
          respawnByTaskId,
        };
      }
      return {
        bySessionId: { ...state.bySessionId, [sessionId]: successorEntry(sessionId, taskId, projectId, state, respawnInFlight) },
        respawnByTaskId,
      };
    }),

  // No respawn bookkeeping at all: a terminal has no task, so nothing is
  // anyone's successor, and an end is just an end (the desktop ends a terminal
  // with its agent, and the board drops it in the same edge).
  registerCommandTerminal: (sessionId, projectId) =>
    set((state) => {
      const existing = state.bySessionId[sessionId];
      const commandTerminalSessionIds =
        state.commandTerminalSessionIds[sessionId] === true
          ? state.commandTerminalSessionIds
          : { ...state.commandTerminalSessionIds, [sessionId]: true as const };
      if (existing) {
        if (existing.kind !== 'command-terminal') return state;
        if (existing.projectId === projectId) {
          return commandTerminalSessionIds === state.commandTerminalSessionIds ? state : { commandTerminalSessionIds };
        }
        return { bySessionId: { ...state.bySessionId, [sessionId]: { ...existing, projectId } }, commandTerminalSessionIds };
      }
      return {
        bySessionId: { ...state.bySessionId, [sessionId]: emptyEntry(sessionId, '', projectId, 'command-terminal') },
        commandTerminalSessionIds,
      };
    }),

  applySnapshot: (sessionId, taskId, projectId, snapshot) =>
    set((state) => {
      const existing = state.bySessionId[sessionId] ?? emptyEntry(sessionId, taskId, projectId);
      const next: SessionActivityEntry = {
        ...existing,
        // A Command Terminal keeps its empty task id: the caller hands in the
        // owner it resolved, and a terminal's owner has no task.
        taskId: existing.kind === 'command-terminal' ? '' : taskId,
        projectId,
        // Latched: a later snapshot taken while the engine reclassifies (a
        // re-subscribe) must not lock input that was already open.
        activityObserved: existing.activityObserved || snapshot.activity.state !== null,
        state: snapshot.activity.state ?? 'idle',
        reason: snapshot.activity.reason,
        usage: snapshot.usage,
        awaitedPromptId: snapshot.awaitedPromptId,
        awaitedPromptOptions: snapshot.awaitedPromptOptions ?? null,
        // 'running' is the protocol's own stated fallback for a desktop that
        // predates the field (pre-0.5.0), not a guess.
        sessionStatus: snapshot.sessionStatus ?? 'running',
        // Both absent from a pre-0.16.0 desktop, which the protocol says to
        // read as false: no "Resuming agent...", and no Resume.
        resuming: snapshot.resuming ?? false,
        resumable: snapshot.resumable ?? false,
        // Read before the two lines above collapse "absent" into false: a
        // 0.16.0+ desktop sends both on every snapshot, an older one neither.
        statusPushed: existing.statusPushed || snapshot.resuming !== undefined || snapshot.resumable !== undefined,
        lastEventAt: Date.now(),
        // A snapshot carries no desktop time, and an alert it raises (a
        // reconnect that reveals a prompt) must not inherit an earlier change's
        // time: see the field.
        desktopTransitionAt: null,
        // The successor's own snapshot is where a borrowed preview is handed
        // back: null re-arms the Home row's peek of THIS session's transcript.
        messagePreview: existing.inheritedPreview ? null : existing.messagePreview,
        inheritedPreview: false,
        // 'ended' is TERMINAL, the same invariant markRejected enforces. The
        // desktop pushes session-ended just BEFORE it tears the read-stream
        // registry entry down, so a subscribe already in flight can still
        // succeed inside that window and land here; without this guard it
        // would resurrect a dead session as 'live', and a later refusal would
        // then downgrade it to 'rejected' (markRejected's own guard reads the
        // status this one just corrupted) instead of leaving the real cause
        // of death in place.
        feedStatus: existing.feedStatus === 'ended' ? 'ended' : 'live',
      };
      // Re-subscribes (reconnect, pull-to-refresh) re-deliver a snapshot for
      // every live session at once. Only advance the ordering key when the
      // section actually changed, or the whole feed would reshuffle into
      // snapshot-arrival order on every reconnect.
      if (sectionForEntry(next) !== sectionForEntry(existing)) {
        next.enteredSectionAt = Date.now();
      }
      return { bySessionId: { ...state.bySessionId, [sessionId]: next } };
    }),

  applyActivityEvent: (event) =>
    set((state) => {
      const existing = state.bySessionId[event.sessionId];
      const payload = event.payload;
      // Recorded BEFORE the no-entry bail: a session-ended for a session this
      // phone never registered still tells a screen bound to it (by deep link
      // or push tap) that it is over.
      const endedSessionIds: Record<string, true> =
        payload.type === 'session-ended' ? { ...state.endedSessionIds, [event.sessionId]: true } : state.endedSessionIds;
      // Same reasoning, same timing: a deep-linked or push-tapped screen with
      // no local entry must still learn the desktop's spawn-progress label,
      // not just that the session ended.
      const spawnProgressLabel = extractSpawnProgressLabel(payload);
      const spawnProgressLabelBySessionId: Record<string, string> =
        spawnProgressLabel !== null
          ? { ...state.spawnProgressLabelBySessionId, [event.sessionId]: spawnProgressLabel }
          : state.spawnProgressLabelBySessionId;
      // The end, keyed by task, for the two surfaces that have no session id
      // during the gap - EVERY end, label or not, since the desktop's own
      // column-move swap arrives unlabelled. Written from the SAME extracted
      // label, so the two maps cannot disagree about what the desktop said.
      //
      // Never for a Command Terminal: it has no task, and the desktop stamps
      // its events with a made-up task id that names no board row. Recording
      // its end here would arm a retention for a task that does not exist.
      // Asked of the remembered fact as well as the entry: the end can land
      // after the entry was pruned (see `commandTerminalSessionIds`).
      const ownedByTask = existing?.kind !== 'command-terminal' && state.commandTerminalSessionIds[event.sessionId] !== true;
      const respawnByTaskId: Record<string, RespawnInFlight> =
        payload.type === 'session-ended' && ownedByTask
          ? {
              ...state.respawnByTaskId,
              [event.taskId]: { label: spawnProgressLabel, reportedAt: Date.now(), endedSessionId: event.sessionId },
            }
          : state.respawnByTaskId;
      // The successor the desktop named, kept for the reconciler until a board
      // names a session for the task (see PendingSuccessor). Recorded without
      // an entry too, for the same reason as the facts above.
      const successorSessionId = extractSuccessorSessionId(event);
      const pendingSuccessorByTaskId: Record<string, PendingSuccessor> =
        successorSessionId !== null && ownedByTask
          ? {
              ...state.pendingSuccessorByTaskId,
              [event.taskId]: {
                sessionId: successorSessionId,
                endedSessionId: event.sessionId,
                projectId: existing?.projectId || null,
                reportedAt: Date.now(),
              },
            }
          : state.pendingSuccessorByTaskId;
      if (!existing) {
        if (
          endedSessionIds === state.endedSessionIds &&
          spawnProgressLabelBySessionId === state.spawnProgressLabelBySessionId &&
          respawnByTaskId === state.respawnByTaskId &&
          pendingSuccessorByTaskId === state.pendingSuccessorByTaskId
        ) {
          return state;
        }
        return { endedSessionIds, spawnProgressLabelBySessionId, respawnByTaskId, pendingSuccessorByTaskId };
      }
      const updated: SessionActivityEntry = { ...existing, lastEventAt: Date.now() };
      if (existing.sessionStatus === 'queued' && retiresQueued(existing, payload)) {
        updated.sessionStatus = 'running';
      }
      switch (payload.type) {
        case 'activity':
          updated.activityObserved = true;
          if (payload.state !== existing.state) updated.desktopTransitionAt = desktopTimeOf(event);
          updated.state = payload.state;
          updated.reason = payload.reason;
          // The 'suspended' retirement, and deliberately NARROWER than the
          // pre-0.16 'queued' one in `retiresQueued`: a parked session's entry
          // can legitimately carry a stale 'idle', so only positive proof of
          // WORK retires it, where on a desktop that pushes no status a queued
          // placeholder's silence makes any payload proof enough.
          // 'exited' and the null "never snapshotted" case are left exactly as
          // they were, and the snapshot stays the authority on everything else.
          if (payload.state === 'thinking' && existing.sessionStatus === 'suspended') {
            updated.sessionStatus = 'running';
          }
          // The engine leaving 'permission' means the prompt resolved; the
          // dedicated permission event usually races ahead of this, but a
          // missed one must not leave a stale answerable prompt behind.
          if (payload.state !== 'permission') {
            updated.awaitedPromptId = null;
            updated.awaitedPromptOptions = null;
          }
          break;
        case 'usage':
          updated.usage = payload.usage;
          break;
        case 'event':
          updated.unreadCount = existing.unreadCount + 1;
          break;
        case 'permission':
          // A prompt is the agent asking something, so the agent is up.
          updated.activityObserved = true;
          if (payload.pending && payload.promptId !== existing.awaitedPromptId) updated.desktopTransitionAt = desktopTimeOf(event);
          updated.awaitedPromptId = payload.pending ? payload.promptId : null;
          // Options belong to THIS prompt: replaced on a new pending prompt
          // (absent = desktop probed nothing), cleared when it resolves.
          updated.awaitedPromptOptions = payload.pending ? (payload.options ?? null) : null;
          if (payload.pending) updated.state = 'permission';
          break;
        // The agent's last message, already collapsed desktop-side (protocol
        // 0.8.0+). It arrives on a feed the app receives anyway, replacing a
        // per-session transcript fetch that cost 2.3-34.6 KB and up to 3.8s
        // to produce this same one line. A pre-0.8.0 desktop sends none, and
        // the Home feed's own peek stays as the fallback.
        case 'message-preview':
          updated.messagePreview = payload.text;
          updated.inheritedPreview = false;
          break;
        // The desktop pushes this immediately before tearing the read-stream
        // subscription down. It was parsed and forwarded but had no case here,
        // so it fell through, bumped lastEventAt and vanished - which is why
        // the 'session-failed' notification could never fire (localNotifier
        // keys on exactly this status) and why the session screen never showed
        // its ended state for a session that died while subscribed.
        case 'session-ended':
          updated.feedStatus = 'ended';
          updated.endedIntentionally = payload.intentional;
          updated.desktopTransitionAt = desktopTimeOf(event);
          break;
        // The session's lifecycle status changed after its snapshot (protocol
        // 0.16.0): queued -> running, -> suspended, -> exited, for this same
        // session id. The payload repeats `resuming` and `resumable` so it is
        // complete on its own. 'exited' is recorded as the status and nothing
        // more: the `session-ended` push stays the one authority on whether a
        // session is over, because it carries `intentional` (see the
        // `sessionStatus` field). storeFeed delays the edge INTO 'suspended'
        // until its end or its respawn label arrives; this case applies
        // whatever it is handed.
        case 'status':
          updated.sessionStatus = payload.status;
          updated.resuming = payload.resuming;
          updated.resumable = payload.resumable;
          updated.statusPushed = true;
          break;
        default: {
          // Exhaustiveness guard. `session-ended` survived two protocol bumps
          // precisely because a silent fall-through was possible here; a new
          // payload type must now fail the build rather than be dropped.
          const unhandled: never = payload;
          void unhandled;
          break;
        }
      }
      if (sectionForEntry(updated) !== sectionForEntry(existing)) {
        updated.sectionChangedAt = Date.now();
        updated.enteredSectionAt = Date.now();
      }
      return {
        bySessionId: { ...state.bySessionId, [event.sessionId]: updated },
        endedSessionIds,
        spawnProgressLabelBySessionId,
        respawnByTaskId,
        pendingSuccessorByTaskId,
      };
    }),

  markRejected: (sessionId) =>
    set((state) => {
      const existing = state.bySessionId[sessionId];
      if (!existing) return state;
      // 'ended' is terminal and outranks 'rejected'. A session that died while
      // subscribed keeps being re-subscribed by the reconciler until a board
      // snapshot drops it, and the desktop refuses each attempt - so without
      // this guard the first refusal would overwrite the real cause of death
      // with the consequence of it.
      if (existing.feedStatus === 'ended') return state;
      return { bySessionId: { ...state.bySessionId, [sessionId]: { ...existing, feedStatus: 'rejected' } } };
    }),

  removeSession: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.bySessionId)) return state;
      const bySessionId = { ...state.bySessionId };
      delete bySessionId[sessionId];
      return { bySessionId };
    }),

  expireTaskRespawn: (taskId) =>
    set((state) => {
      const respawn = state.respawnByTaskId[taskId];
      if (respawn === undefined || Date.now() - respawn.reportedAt < respawnGraceMs(respawn)) return state;
      return { respawnByTaskId: clearTaskRespawn(state.respawnByTaskId, taskId) };
    }),

  releasePendingSuccessor: (taskId) =>
    set((state) => {
      if (state.pendingSuccessorByTaskId[taskId] === undefined) return state;
      const pendingSuccessorByTaskId = { ...state.pendingSuccessorByTaskId };
      delete pendingSuccessorByTaskId[taskId];
      return { pendingSuccessorByTaskId };
    }),

  markRead: (sessionId) =>
    set((state) => {
      const existing = state.bySessionId[sessionId];
      if (!existing || existing.unreadCount === 0) return state;
      return { bySessionId: { ...state.bySessionId, [sessionId]: { ...existing, unreadCount: 0 } } };
    }),

  reset: () =>
    set({
      bySessionId: {},
      endedSessionIds: {},
      spawnProgressLabelBySessionId: {},
      respawnByTaskId: {},
      pendingSuccessorByTaskId: {},
      commandTerminalSessionIds: {},
    }),
}));

/**
 * Whether the desktop has reported this session as over. Survives the activity
 * entry's pruning, so a screen bound to the session keeps its ended state
 * after the board projection drops the task. See `endedSessionIds`.
 */
export function selectSessionEnded(state: { endedSessionIds: Record<string, true> }, sessionId: string | null): boolean {
  return sessionId !== null && state.endedSessionIds[sessionId] === true;
}

/**
 * The desktop's in-flight spawn-progress label for a session that just
 * ended, or null if the desktop sent none (a genuine park, or a desktop
 * that predates the field). Survives the activity entry's pruning the same
 * way `selectSessionEnded` does - see `spawnProgressLabelBySessionId`.
 */
export function selectSessionSpawnProgressLabel(
  state: { spawnProgressLabelBySessionId: Record<string, string> },
  sessionId: string | null,
): string | null {
  if (sessionId === null) return null;
  return state.spawnProgressLabelBySessionId[sessionId] ?? null;
}

/**
 * The end in flight for a TASK (its label, if the desktop sent one), or null
 * when none is - or when the one there was has outlived its window. The Home
 * feed row, the board card and `TaskHeader` read this;
 * `selectSessionSpawnProgressLabel` above serves the session screen, which has
 * a session id to key on and this does not require.
 *
 * The window is applied HERE rather than at each call site so that the three
 * surfaces and `reconcileSessionsFromBoards` - which uses this to decide
 * whether to keep a sessionless task's row alive - can never disagree about
 * whether an end is still in flight. A row retained by one rule and badged by
 * another would be the worst of both. The window depends on the label
 * (`respawnGraceMs`): 20s when the desktop said a successor is coming, the
 * short `ENDED_ROW_GRACE_MS` when it said nothing.
 *
 * Returns the record rather than a boolean because `cardSessionDisplay` needs
 * the label (a labelled end draws it as the card's preparing footer, the
 * desktop's own step text) and the ended id, and both must come through the
 * same windowed read, never a second selector.
 *
 * Reads the clock, so this is not a pure function of the state: the same state
 * answers differently once the window passes. That is intended and is what
 * bounds an end with no successor. The storeFeed timer re-runs the prune at
 * the same deadline, so the row and the glyph expire together rather than
 * leaving a glyph-less ghost behind.
 *
 * "Together" is to the same deadline, not to the same instant, and the
 * difference is worth knowing rather than discovering: nothing re-renders a
 * subscriber merely because the clock crossed the boundary (Zustand compares on
 * store WRITES), so between the window closing and the sweep's
 * `reconcileSessionsFromBoards` landing, an already-rendered row can still be
 * wearing a glyph from a window that has just closed. Both are driven off the
 * same constants, so the two deadlines coincide by construction - but the gap
 * between them is whatever `setTimeout` latency the JS thread is under, which
 * is unbounded above and NOT measured here (read out of the source, not a
 * timing claim). Deliberately not engineered against: the worst case is a
 * glyph outliving its window on an already-drawn row until the sweep lands.
 */
export function selectTaskRespawn(
  state: { respawnByTaskId: Record<string, RespawnInFlight> },
  taskId: string,
): RespawnInFlight | null {
  const respawn = state.respawnByTaskId[taskId];
  if (respawn === undefined) return null;
  if (Date.now() - respawn.reportedAt >= respawnGraceMs(respawn)) return null;
  return respawn;
}

/**
 * The successor the desktop named for this task's ended session, or null when
 * none is pending or the one there was has outlived `RESPAWN_ROW_GRACE_MS`
 * (the same bound a labelled end earns: the desktop said who is coming, which
 * is at least as strong as saying that someone is). Reads the clock, like
 * `selectTaskRespawn`; the storeFeed sweep re-runs the reconcile at the same
 * deadline.
 */
export function selectPendingSuccessor(
  state: { pendingSuccessorByTaskId: Record<string, PendingSuccessor> },
  taskId: string,
): PendingSuccessor | null {
  const pending = state.pendingSuccessorByTaskId[taskId];
  if (pending === undefined) return null;
  if (Date.now() - pending.reportedAt >= RESPAWN_ROW_GRACE_MS) return null;
  return pending;
}


/**
 * The triage bucketing: 'permission' needs the user (covers permission
 * prompts and AskUserQuestion/ExitPlanMode pauses), 'thinking' is working,
 * 'idle' is idle. An idle-after-work promotion into needs-you is
 * deliberately NOT encoded here yet; it is expressible later as
 * `state === 'idle' && unreadCount > 0` without a store change.
 */
export function sectionForEntry(entry: SessionActivityEntry): TriageSection {
  switch (entry.state) {
    case 'permission':
      return 'needs-you';
    case 'thinking':
      return 'working';
    case 'idle':
      return 'idle';
  }
}

/**
 * When this session first needed the user, as epoch ms, or null if it is not
 * waiting on one. The Home feed's "how long has this been sitting" label.
 *
 * Three things here are load-bearing and each has bitten, or would have:
 *
 * 1. WHETHER to show is gated on `sectionForEntry`, never on `reason.kind`.
 *    `applyActivityEvent`'s 'permission' branch sets `state` without writing
 *    `reason`, so a session that genuinely needs the user can be carrying a
 *    stale `{kind:'turn-active'}` reason from the turn that led into it.
 *
 * 2. `feedStatus` must be 'live', not merely 'not ended'. `registerSession`
 *    stamps `enteredSectionAt` when the board first names a session, BEFORE
 *    any snapshot lands, and `applySnapshot` defaults to `state ?? 'idle'`.
 *    So a 'pending' (subscribe in flight) or 'rejected' entry sits at
 *    `state: 'idle'` with a running clock, and would claim "1m" a minute into
 *    a cold start for a session this phone never actually subscribed to.
 *
 * 3. `reason.since` is the real answer and `enteredSectionAt` only a fallback
 *    for a desktop that sends none. The fallback UNDER-REPORTS, in two ways
 *    that matter: it re-stamps on the permission <-> idle crossing (the exact
 *    crossing `since` exists to span without resetting), and again on every
 *    `registerSession` after a reconnect, so a four-hour wait reads 0m on a
 *    cold launch. It is a degradation, not a simplification of the primary.
 */
export function selectWaitingSince(entry: SessionActivityEntry): number | null {
  if (entry.feedStatus !== 'live') return null;
  if (sectionForEntry(entry) === 'working') return null;
  const reason = entry.reason;
  // A turn the BOARD has stopped (protocol 0.28.0's `stopped`) shows no
  // elapsed time: the desktop draws its pennant with no tip and stops the
  // clock (`TitleRowActivityMark`), and this wait time is the phone's stand-in
  // for that tip. The pennant alone says the card waits on a person.
  if (reason !== null && reason.kind === 'idle' && reason.stopped === true) return null;
  if (reason !== null && (reason.kind === 'idle' || reason.kind === 'permission') && typeof reason.since === 'number') {
    return reason.since;
  }
  return entry.enteredSectionAt;
}
