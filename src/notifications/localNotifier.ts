import { AppState, type NativeEventSubscription } from 'react-native';
import notifee from '@notifee/react-native';
import type { PushCategory, PushSessionKind } from '@kangentic/protocol';
import { useActivityStore, type SessionActivityEntry } from '@/state/activityStore';
import { COMMAND_TERMINAL_FALLBACK_NAME, selectCommandTerminal, useBoardStore } from '@/state/boardStore';
import { useSettingsStore } from '@/state/settingsStore';
import { agentWaitKind } from '@/lib/agentWait';
import { channelIdForCategory, titleForAlert } from './categoryCopy';
import { ANDROID_NOTIFICATION_PRESENTATION } from './channels';
import { SENT_AT_DATA_KEY, stampPosting } from './notificationRouting';
import { noteNotificationDisplayed, subscribeToNotificationDismissals } from './notificationSignals';

/**
 * The foreground-service mode's local alerting: while the app is
 * BACKGROUNDED with the secure channel still alive, activity-store
 * transitions become notifee notifications, giving instant local alerts
 * without any push infrastructure. Subscribing to the store (not the wire)
 * means mock, stub, and live modes all behave identically. Fully
 * suppressed while the app is foregrounded - the in-app UI is the surface
 * there - and the desktop suppresses its remote push while this phone's
 * channel is established, so local and remote never double-fire.
 *
 * Reuses the PushCategory vocabulary (titleForCategory / channelIdForCategory
 * from categoryCopy.ts, re-exported by channels.ts for its notifee-backed
 * callers) rather than a separate local kind set, so a remote push
 * and a local alert for the same event class always agree on copy and
 * channel. Only three categories have an activity-store signal to fire
 * from; plan-complete, spawn-stalled and workflow-complete are push-only.
 */

/** Matches the desktop's own per-(session, category) push cooldown. */
const LOCAL_NOTIFICATION_COOLDOWN_MS = 30_000;

function cooldownKeyFor(sessionId: string, category: PushCategory): string {
  return `${sessionId}:${category}`;
}

/**
 * How long a session must stay idle before 'turn-complete' fires.
 *
 * WITHOUT THIS, a conversation is one alert per reply. The category fires on a
 * thinking -> idle transition and every exchange ends in idle, so each reply is
 * its own notification. The 30s cooldown above only collapses replies that land
 * within 30s of each other, which real turns rarely do - a single trivial task
 * was producing 20+ alerts, and several tasks in flight multiplied it.
 *
 * This is also NOT redundant with the desktop's identical debounce. The desktop
 * suppresses remote push for any device with a live bridge session, so while
 * the five-minute background keepalive holds the channel open, THIS notifier is
 * the only thing firing. Fixing one side alone leaves the flood intact for
 * exactly the case that was reported.
 *
 * 45s is a starting value, tuned live: long enough to swallow a
 * question-and-answer exchange, short enough that a genuinely finished session
 * still alerts promptly.
 */
const IDLE_SETTLE_MS = 45_000;

/**
 * Whether a session is quiet in the sense 'turn-complete' means: still running,
 * and not doing anything.
 *
 * ALL THREE FIELDS ARE LOAD-BEARING. `session-ended` sets `feedStatus` and
 * leaves `state` untouched (activityStore.ts), so a session that crashes or is
 * stopped while sitting idle stays `state: 'idle'` forever. Checking `state`
 * alone would let a pending settle survive the end and fire "Agent went idle"
 * 45s after the session was already reported as failed - or, worse, fire it for
 * a deliberate stop, which notifies nothing at all by design.
 *
 * `sessionStatus` is the third for the same reason applied to a PARK rather
 * than an end. A suspended session produces no `session-ended` on the path that
 * matters here, so `feedStatus` does not catch it, and the 45s settle is long
 * enough for a timer armed before the park to fire well after it:
 * `scheduleIdleSettle` re-reads the store at fire time, so the entry it finds
 * is the parked one. Without this clause the user gets "Agent went idle" pushed
 * for an agent the desktop has already put down.
 *
 * The suppression is not permanent, and that half lives in the store rather
 * than here: `applyActivityEvent` retires a stale 'suspended' the moment an
 * `activity` event reports 'thinking', so a resumed session alerts normally on
 * its next turn. It has to be retired somewhere, because nothing re-snapshots
 * an already-subscribed stream on a live channel - see the field's docs in
 * activityStore.ts.
 *
 * Only 'suspended' is excluded, and the other two are deliberate keeps.
 * 'queued' cannot reach this predicate anyway: the settle arms only on a
 * thinking -> idle edge, and a queued placeholder has no PTY and a fresh
 * session id, so its entry is created idle (emptyEntry) and never reports
 * thinking. Excluding it would be dead code wearing the clothes of a
 * considered decision. 'exited' is a snapshot racing teardown, and the
 * `session-ended` push is the authority on that (it carries `intentional`,
 * which a snapshot cannot) - see the field's docs in activityStore.ts.
 */
function isSettledIdle(entry: SessionActivityEntry): boolean {
  return entry.state === 'idle' && entry.feedStatus !== 'ended' && entry.sessionStatus !== 'suspended';
}

function resolveTaskTitle(entry: SessionActivityEntry): string {
  // A Command Terminal is named by its board listing (protocol 0.20.0), never
  // by a task: it has none.
  if (entry.kind === 'command-terminal') {
    return selectCommandTerminal(useBoardStore.getState(), entry.sessionId)?.name ?? COMMAND_TERMINAL_FALLBACK_NAME;
  }
  const boardTask = useBoardStore.getState().boardsByProjectId[entry.projectId]?.tasksById[entry.taskId];
  return boardTask && boardTask.title.length > 0 ? boardTask.title : 'Agent session';
}

/**
 * What a tap on this alert routes by (see tapRouter). A Command Terminal's
 * carries `sessionKind` so the tap opens the terminal by its session rather
 * than an empty task id as a task. The category rides along as a decrypted
 * push's does, so the stale-notification reconciler can tell what this alert
 * claims and when that stops being true.
 */
function routingDataFor(category: PushCategory, entry: SessionActivityEntry): Record<string, string> {
  const routing = { category, taskId: entry.taskId, projectId: entry.projectId, sessionId: entry.sessionId };
  return entry.kind === 'command-terminal' ? { ...routing, sessionKind: 'command-terminal' satisfies PushSessionKind } : routing;
}

/**
 * The categories that fire IMMEDIATELY on a transition. 'turn-complete' is
 * deliberately absent: it is settle-debounced instead, see IDLE_SETTLE_MS and
 * the timer handling in startLocalNotifier.
 */
function categoriesForTransition(entry: SessionActivityEntry, previousEntry: SessionActivityEntry | undefined): PushCategory[] {
  const categories: PushCategory[] = [];
  const enteredPermission = entry.state === 'permission' && previousEntry?.state !== 'permission';
  const promptChanged =
    entry.state === 'permission' && entry.awaitedPromptId !== null && previousEntry?.awaitedPromptId !== entry.awaitedPromptId;
  if (enteredPermission || promptChanged) categories.push('input-required');
  // Only an UNINTENTIONAL end is worth waking someone for. A deliberate Stop,
  // suspend or shutdown is the user's own action taken at the desktop they are
  // sitting at, and this category is 'session-failed', not 'session-stopped'.
  // (The "Session stopped" copy in categoryCopy.ts stays as-is: it describes a
  // crash accurately, and docs/architecture.md enumerates it.)
  const endedUnintentionally = entry.feedStatus === 'ended' && entry.endedIntentionally === false;
  if (endedUnintentionally && previousEntry?.feedStatus !== 'ended') categories.push('session-failed');
  return categories;
}

/**
 * Starts watching the activity store; returns the stop function. The
 * connection manager starts this when it keeps the channel alive on
 * background (foreground-service mode) and stops it on foreground.
 */
export function startLocalNotifier(): () => void {
  const lastFiredAtByKey = new Map<string, number>();
  let appStateStatus: typeof AppState.currentState = AppState.currentState;
  const appStateSubscription: NativeEventSubscription = AppState.addEventListener('change', (status) => {
    appStateStatus = status;
  });

  const fire = (category: PushCategory, entry: SessionActivityEntry): void => {
    // The same per-category toggle that filters remote push must also gate
    // the local alert - otherwise disabling a category in Settings still
    // fires it locally in foreground-service mode.
    if (useSettingsStore.getState().pushCategoriesEnabled[category] === false) return;
    const cooldownKey = cooldownKeyFor(entry.sessionId, category);
    const now = Date.now();
    const lastFiredAt = lastFiredAtByKey.get(cooldownKey);
    if (lastFiredAt !== undefined && now - lastFiredAt < LOCAL_NOTIFICATION_COOLDOWN_MS) return;
    lastFiredAtByKey.set(cooldownKey, now);
    // The same stable id a remote push for this session and category gets, so
    // a repeat (local or remote) REPLACES this alert instead of stacking.
    //
    // Stamped with the DESKTOP's time of the change that raised it (protocol
    // 0.31.0), stored where a decrypted push keeps its own sentAt. The desktop
    // sends no push while this channel is up, so this alert is the only one,
    // and the stamp is what lets the sealed clear it sends after the keepalive
    // ends remove it (clearEntryCovers, read back by the reconciler). No stamp
    // (an older desktop, a snapshot) leaves the alert unclearable, as before.
    const routingData = routingDataFor(category, entry);
    const stampedData =
      entry.desktopTransitionAt === null ? routingData : { ...routingData, [SENT_AT_DATA_KEY]: String(entry.desktopTransitionAt) };
    const posting = stampPosting(stampedData, now);
    // The prompt this alert is about. The reconciler cancels the alert once
    // that prompt resolves with none after it, or the session leaves
    // permission: the question was answered.
    const promptIdAtPost = category === 'input-required' ? entry.awaitedPromptId : null;
    // The wait's kind titles an input-required alert as the desktop's push
    // titles it (protocol 0.26.0). The desktop sends the activity event that
    // carries the reason before the prompt event, so the entry entering
    // permission already holds it; an unknown kind keeps the category's title.
    const waitKind = agentWaitKind(entry.state, entry.reason);
    void notifee
      .displayNotification({
        ...posting.idField,
        title: titleForAlert(category, waitKind === 'unknown' ? null : waitKind),
        body: resolveTaskTitle(entry),
        data: posting.data,
        android: {
          ...ANDROID_NOTIFICATION_PRESENTATION,
          channelId: channelIdForCategory(category),
          pressAction: { id: 'default', launchActivity: 'default' },
          // The age Android shows after the title: when this alert was posted.
          // For a turn-complete that is the end of the idle settle, not the
          // moment the agent went idle.
          timestamp: now,
          showTimestamp: true,
        },
      })
      .then((platformId) => {
        noteNotificationDisplayed({ platformId, routing: posting.routing, postedAt: now, promptIdAtPost });
      })
      .catch(() => {
        // Display failures (channel blocked, permission revoked) are the
        // user's choice; nothing to do.
      });
  };

  // A DISMISSED ALERT RELEASES ITS COOLDOWN. The reconciler cancels an alert the
  // moment it stops being true (an answer at the desk, the session working
  // again), and without this the cooldown it left behind would then swallow the
  // NEXT alert for the same session: a second prompt inside 30s of the first
  // would leave the phone showing nothing at all, where before this change the
  // stale first alert would at least have remained. The cooldown exists to stop
  // alerts stacking, and an alert that is no longer on screen stacks nothing.
  const unsubscribeDismissals = subscribeToNotificationDismissals((routing) => {
    if (routing.category === null) return;
    lastFiredAtByKey.delete(cooldownKeyFor(routing.sessionId, routing.category));
  });

  const idleSettleTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const cancelIdleSettle = (sessionId: string): void => {
    const pendingTimer = idleSettleTimers.get(sessionId);
    if (pendingTimer === undefined) return;
    clearTimeout(pendingTimer);
    idleSettleTimers.delete(sessionId);
  };

  const scheduleIdleSettle = (entry: SessionActivityEntry): void => {
    // RESTARTING THE CLOCK ON EVERY BOUNCE IS THE DEBOUNCE. Arming only
    // happens on a thinking -> idle edge, and any entry that is not settled-idle
    // cancels first (see the subscriber), so a session that goes back to work
    // loses its pending timer and the next settled idle starts a fresh full
    // window rather than inheriting the old deadline. Only an idle that STICKS
    // for IDLE_SETTLE_MS alerts.
    //
    // That leaves this guard unreachable today: re-arming would need two
    // consecutive store updates both showing a thinking -> idle edge, and the
    // subscriber advances its previous snapshot on every change. It stays as
    // cheap insurance against a future caller that arms twice.
    if (idleSettleTimers.has(entry.sessionId)) return;
    idleSettleTimers.set(
      entry.sessionId,
      setTimeout(() => {
        idleSettleTimers.delete(entry.sessionId);
        // Re-read at FIRE time rather than trusting the entry captured a window
        // ago. The hazard is narrower than "the session changed without telling
        // us": this is a store SUBSCRIPTION, so every transition is observed and
        // the subscriber above has already cancelled on any of them. What the
        // re-read catches is the entry no longer being there - pruned for a
        // session no board claims, or cleared by a store reset on unpair - after
        // which the pending "went idle" is correctly dropped.
        const currentEntry = useActivityStore.getState().bySessionId[entry.sessionId];
        if (!currentEntry || !isSettledIdle(currentEntry)) return;
        // The background check belongs HERE, not only at arm time: the app can
        // come forward inside the settle window, and nothing may post over the
        // in-app UI. (stopLocalNotifier also clears these on foreground, so
        // this is the belt to that braces.)
        if (appStateStatus !== 'background') return;
        fire('turn-complete', currentEntry);
      }, IDLE_SETTLE_MS),
    );
  };

  let previousBySessionId = useActivityStore.getState().bySessionId;
  const unsubscribeStore = useActivityStore.subscribe((state) => {
    const currentBySessionId = state.bySessionId;
    if (currentBySessionId === previousBySessionId) return;
    const previous = previousBySessionId;
    previousBySessionId = currentBySessionId;
    for (const entry of Object.values(currentBySessionId)) {
      const previousEntry = previous[entry.sessionId];
      // Arm and cancel on EVERY transition, before the background gate below.
      // A missed cancel is worse than a missed arm: it fires an alert for a
      // session that went straight back to work.
      if (!isSettledIdle(entry)) {
        cancelIdleSettle(entry.sessionId);
      } else if (previousEntry?.state === 'thinking') {
        scheduleIdleSettle(entry);
      }
      // Track transitions even while foregrounded, but only notify while
      // backgrounded: the in-app UI is the foreground surface.
      if (appStateStatus !== 'background') continue;
      for (const category of categoriesForTransition(entry, previousEntry)) fire(category, entry);
    }
  });

  return () => {
    appStateSubscription.remove();
    unsubscribeStore();
    unsubscribeDismissals();
    for (const pendingTimer of idleSettleTimers.values()) clearTimeout(pendingTimer);
    idleSettleTimers.clear();
    lastFiredAtByKey.clear();
  };
}
