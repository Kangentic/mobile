import { AppState, Platform, type AppStateStatus, type NativeEventSubscription } from 'react-native';
import { bytesToHex } from '@kangentic/protocol';
import {
  ChannelController,
  SubscriptionManager,
  isDialObservableTransport,
  isNotGrantedRefusal,
  isRedialableTransport,
  type VerbClient,
} from '@/channel';
import {
  foregroundKickEnabled,
  frameLivenessEnabled,
  isColdLaunch,
  keepaliveCeilingEnabled,
  markConnectionTraceForeground,
  traceConnection,
} from '@/devsupport/connectionTrace';
import { DeviceIdentityManager } from '@/pairing/deviceIdentity';
import { TrustAnchorStore } from '@/pairing/trustAnchor';
// Static, unlike the dev-only branches below, because this one ships: it is a
// pure predicate plus a 32-byte constant, and it has to be consulted on every
// open. The heavy half (mockDesktop and its fixtures) stays behind a dynamic
// import so it is not parsed on a launch that never reaches the demo.
import { DEMO_DESKTOP_STATIC, isDemoAnchor } from '@/demo/demoIdentity';
import { setActivePushIdentityPublicKey } from '@/notifications/pushIdentity';
import { notificationPermissionGranted, notificationPermissionStatus } from '@/notifications/permissionCache';
import { reportHandledError } from '@/observability/crashReporting';
import { selectBoardsOff, selectIsGranted, useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { isFullBoardWanted } from '@/state/fullBoardWants';
import { useSettingsStore } from '@/state/settingsStore';
import { isTerminalRetained } from '@/state/terminalFeed';
import { useTranscriptStore } from '@/state/transcriptStore';
import { bindFeedToStores, createSnapshotSinks, reconcileSessionsFromBoards } from './storeFeed';
import { runBootstrap } from './bootstrap';
import { watchGrant } from './grantReconcile';
import { refreshAllHeldEarlierConversations, refreshHeldEarlierConversations } from './commandTerminalEarlier';
import { NotConnectedError } from './connectionErrors';

// The notifee-backed notification modules (foreground service, local
// notifier, push registration, channels) load lazily: notifee throws at import
// time when its native module is absent (Jest component tests reach this file
// through actions.ts), and the lifecycle only needs them at established/
// background time anyway. pushIdentity and permissionCache stay static - both
// are pure TS, and the permission cache specifically MUST be readable
// synchronously on the background transition (see its own header).

/**
 * The app's one connection lifecycle owner, a module-level singleton
 * following the activePairing.ts pattern: a live ChannelController is a
 * stateful crypto object with a transport, not serializable UI state.
 * Screens read channelStore (which this feeds) and call actions.ts (which
 * reads the active connection from here).
 *
 * Lifecycle policy: connect while the app is foregrounded and paired.
 * On background it depends on settings: with backgroundNotificationsMode
 * 'foreground-service' (Android only), hydrated settings, an established
 * connection, and POST_NOTIFICATIONS not known-denied, the channel stays
 * alive under a notifee foreground service and the local notifier turns
 * activity transitions into notifications - for at most five minutes
 * (BACKGROUND_KEEPALIVE_MAX_MS), after which the service stops and the
 * channel is disposed, handing alerting over to remote push. In every other
 * case ('push-only', 'off', iOS, no established connection, settings not yet
 * hydrated, or a permission the user was asked for and refused) the
 * connection is disposed immediately as before (iOS suspends the socket
 * within seconds anyway, the desktop treats a vanished phone fine - relay
 * close tears its subscriptions down - and remote E2E push covers the
 * away-from-app case). iOS 'inactive' (app switcher, permission dialogs)
 * counts as still-active.
 *
 * This module composes pairing (trust anchor), channel, and stores, so it
 * lives in its own src/connection/ directory: src/channel/ stays a pure
 * protocol layer and src/pairing/ already imports channel, so parking the
 * composer in either would tangle the layering. It carries the same
 * accountless-core discipline as both (see .claude/rules/accountless-core.md).
 */

// Bootstrap retry backoff: 2s, 4s, 8s, ... capped at 30s, while the session
// stays established (see the retry comment inside openConnection).
const BOOTSTRAP_RETRY_BASE_MS = 2000;
const BOOTSTRAP_RETRY_MAX_MS = 30_000;
/** The board refresh's own debounce, for the same kind of burst: a desktop that sends `grant-changed` on every project at once. */
const GRANT_BOOTSTRAP_DEBOUNCE_MS = 300;

export interface ActiveConnection {
  controller: ChannelController;
  verbs: VerbClient;
  subscriptions: SubscriptionManager;
  /** The demo pairing's in-process desktop, which never registers for push (see `demoConnection` in performOpenConnection). */
  demoConnection: boolean;
}

/**
 * Why a connection is being torn down, expressed as what the desktop is TOLD
 * rather than as a cause - because the causes do not sort cleanly. Unpairing
 * is deliberate and permanent; backgrounding is equally deliberate but the
 * phone intends to come back, and announcing on every foreground/background
 * cycle would flap the desktop's badge. An app kill or a dead network never
 * gets here at all.
 *
 * 'stay-silent' is the default everywhere on purpose: a new call site that
 * forgets to think about this falls back to today's behaviour (the desktop
 * infers departure from the dropped socket), never to a spurious goodbye.
 */
export type ConnectionTeardownIntent = 'announce-departure' | 'stay-silent';

const deviceIdentityManager = new DeviceIdentityManager();
const trustAnchorStore = new TrustAnchorStore();

let appStateSubscription: NativeEventSubscription | null = null;
let activeConnection: ActiveConnection | null = null;
let teardownActiveConnection: ((intent: ConnectionTeardownIntent) => void) | null = null;
let connectGeneration = 0;

// Declared in the import-free connectionErrors.ts so the vitest-tier uploader
// can test it with instanceof; re-exported here for every existing importer.
export { NotConnectedError };

export function getActiveConnection(): ActiveConnection | null {
  return activeConnection;
}

/** For action call sites: throws a typed error the UI maps to "reconnect first". */
export function requireVerbClient(): VerbClient {
  if (!activeConnection || !activeConnection.controller.session.isEstablished) throw new NotConnectedError();
  return activeConnection.verbs;
}

export function requireSubscriptions(): SubscriptionManager {
  if (!activeConnection) throw new NotConnectedError();
  return activeConnection.subscriptions;
}

/**
 * Unpairing must leave the old desktop unable to push: send the unregister
 * request while the channel is still up (called from DevicesScreen BEFORE
 * the trust anchor is cleared and the connection torn down), then wipe the
 * local push key so a stale key can never open a future envelope. Lives
 * here (not in the screen) so its dynamic imports follow this module's own
 * lazy-load convention (notifee/expo-notifications throw at import time
 * without their native module, which the Jest component tier hits with no
 * dynamic-import support). Best-effort: a failure here must never block
 * the rest of unpairing.
 */
export async function revokePushRegistrationForUnpair(): Promise<void> {
  // Two independent try blocks on purpose: the local key wipe is the half
  // that actually secures THIS device, so it must not be reachable only
  // when the network unregister succeeds. Sharing one block would let a
  // throw from the import or the verb call skip the wipe entirely and
  // leave a usable push key behind on an unpaired phone.
  try {
    const { unregisterPushWithDesktop } = await import('@/notifications/pushRegistration');
    await unregisterPushWithDesktop(activeConnection?.verbs ?? null);
  } catch {
    // Best-effort; the desktop's own roster revocation is the backstop.
  }
  try {
    const { clearPushRegistration } = await import('@/notifications/pushKeys');
    await clearPushRegistration();
  } catch {
    // Best-effort; see the doc comment above.
  }
}

/**
 * A desktop-side revoke, delivered as the session's Final frame. Final is
 * only ever sent on deliberate unpair - never on quit, sleep, backgrounding,
 * or reconnect (see docs/security.md) - so it is a certain signal: clear the
 * pairing and land the UI on the unpaired home. The push unregister here is
 * LOCAL-only, unlike revokePushRegistrationForUnpair: the desktop that just
 * revoked us has already dropped this device's registration, and the channel
 * an unregister request would ride is being torn down under us.
 */
let remoteRevocationInFlight = false;

async function handleDesktopRevocation(controller: ChannelController): Promise<void> {
  // Two Finals back-to-back would interleave at the awaits without this.
  if (remoteRevocationInFlight) return;
  // A Final racing a local unpair or a background teardown belongs to a
  // connection whose fate was already decided.
  if (activeConnection?.controller !== controller) return;
  remoteRevocationInFlight = true;
  try {
    // Flip the UI first: closeConnection's store reset preserves pairedState,
    // and the reopen re-derives 'unpaired' from the cleared anchor.
    useChannelStore.getState().setPairedState('unpaired');
    try {
      const { clearPushRegistration } = await import('@/notifications/pushKeys');
      await clearPushRegistration();
    } catch {
      // Best-effort, same as revokePushRegistrationForUnpair's local half.
    }
    try {
      const { unpairLocally } = await import('./actions');
      await unpairLocally('stay-silent');
    } catch {
      // A failed Keychain delete leaves a stale anchor behind; the desktop
      // no longer answers it, and Devices still offers a manual unpair.
    }
    // Published rather than navigated. This used to call
    // `router.navigate('/')` here behind a try/catch whose comment read
    // "navigator not mounted (a background revoke)" - the one case it could
    // not actually handle, since a catch stops a throw but never performs the
    // navigation. See src/navigation/pendingNavigation.ts.
    const { publishPendingNavigation } = await import('@/navigation/pendingNavigation');
    publishPendingNavigation({ kind: 'reset-to-root' });
  } finally {
    remoteRevocationInFlight = false;
  }
}

/**
 * Re-sends the register-push payload after the user changes a category
 * toggle in Settings, so the desktop's filter reflects the new preference
 * immediately rather than waiting for the next reconnect. Fire-and-forget,
 * best-effort, and a no-op while disconnected (the next established
 * bootstrap already sends the current preference set). Lives here for the
 * same lazy-load reason as revokePushRegistrationForUnpair above.
 */
export async function resyncPushRegistrationCategories(): Promise<void> {
  try {
    const { registerPushWithDesktop } = await import('@/notifications/pushRegistration');
    await registerPushWithDesktop(activeConnection?.verbs ?? null);
  } catch {
    // Best-effort; the next established bootstrap retries.
  }
}

/**
 * Every call site invokes this as a bare `void openConnection()`, so a rejection
 * has nowhere to go. That is not merely untidy: `pairedState` starts at 'unknown'
 * and only leaves it inside openConnectionOrThrow, so a throw anywhere before that
 * point strands it at 'unknown' forever. TriageHomeScreen renders the pair CTA only
 * for 'unpaired', which means the user sits on "Connecting to your desktop..."
 * permanently with no error, no retry, and no route to pairing.
 *
 * Found on iOS by the CI simulator smoke test, where a fresh install never offered
 * to pair. Note the sibling bug task #14 fixed independently: a lost bootstrap
 * leaving a PAIRED app on the same screen. Two different paths, one dead end, which
 * is the real lesson - this screen has no state meaning "something failed, here is
 * how to recover".
 *
 * Falling back to 'unpaired' is deliberate over inventing an error state. It is
 * always recoverable (the pair CTA appears, and re-pairing overwrites the anchor),
 * and it is self-correcting: the next foreground calls this again, and a load that
 * now succeeds sets 'paired'. Only the stranded 'unknown' case is rescued; a failure
 * after 'paired' is already covered by the existing reconnect paths.
 */
async function openConnection(): Promise<void> {
  try {
    await openConnectionOrThrow();
  } catch (error: unknown) {
    // Reported in every branch, not only the stranded one: a failure after
    // 'paired' is just as real, and the error originates in src/pairing (a
    // Keychain read) but is CAUGHT here, which is what the door's site tag
    // records. The message never leaves; see reportHandledError.
    //
    // Not the handshake failure the rule forbids reporting: controller.connect()
    // swallows its own rejection below, so nothing from the dial or the KK
    // handshake can reach this catch - only pre-handshake setup.
    reportHandledError('connection-open', error);
    if (useChannelStore.getState().pairedState === 'unknown') {
      useChannelStore.getState().setPairedState('unpaired');
    }
    if (__DEV__) {
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`[connection] open failed before the trust anchor resolved (${reason}); showing the pairing CTA`);
    }
  }
}

/**
 * Serializes opens, between the swallowing wrapper above and the work below.
 * performOpenConnection awaits secure storage before it can even tell whether
 * it should proceed, so two callers arriving in that window (the lifecycle's
 * initial connect and an AppState 'active', say) both saw no active connection
 * and both built one. Whichever finished last became `activeConnection` and the
 * other was orphaned while still connected - reconnecting on its own backoff
 * forever and writing its transport state into the shared channel store, which
 * presented as a status flickering between connected and reconnecting on a
 * phone whose session was fine. Concurrent callers now join the attempt already
 * running.
 */
let openAttempt: Promise<void> | null = null;

/**
 * The desktop key pushRegistration's process-global idempotence cache was
 * built against. The unpair flow resets that cache explicitly, but a re-pair
 * that never passes through unpair does not, so a key change observed here
 * must drop it - or the new desktop never receives this device's push key
 * until the next app restart.
 */
let pushRegistrationDesktopKeyHex: string | null = null;

function openConnectionOrThrow(): Promise<void> {
  if (activeConnection) return Promise.resolve();
  if (openAttempt) return openAttempt;
  const attempt = performOpenConnection().finally(() => {
    // Only clear if this attempt is still the current one: closeConnection
    // abandons it deliberately, and a newer attempt may already have taken
    // its place.
    if (openAttempt === attempt) openAttempt = null;
  });
  openAttempt = attempt;
  return attempt;
}

async function performOpenConnection(): Promise<void> {
  if (activeConnection) return;
  const generation = connectGeneration;
  traceConnection('open-start', { cold: isColdLaunch() });

  // Dev-only mock desktop (the dev rig's mock mode sets
  // EXPO_PUBLIC_KANGENTIC_MOCK=1): the real channel stack runs against an
  // in-process fake desktop over a loopback transport - no relay, no
  // pairing, no trust anchor. Metro strips this branch and the dynamically
  // imported module from production bundles.
  let mockDesktop: import('./mockDesktop').MockDesktop | null = null;
  if (__DEV__ && process.env.EXPO_PUBLIC_KANGENTIC_MOCK === '1') {
    const { createMockDesktop } = await import('./mockDesktop');
    mockDesktop = createMockDesktop({ secondTerminalHasNoTranscript: true });
  }

  // Dev-only instant pairing (the dev rig's live mode): identity and the
  // pinned desktop key arrive via EXPO_PUBLIC_KANGENTIC_DEV_PAIRING and
  // the SecureStore trust anchor is bypassed entirely. See devPairing.ts.
  let devPairing: import('./devPairing').DevPairing | null = null;
  if (__DEV__ && !mockDesktop && process.env.EXPO_PUBLIC_KANGENTIC_DEV_PAIRING) {
    const { getDevPairing } = await import('./devPairing');
    devPairing = getDevPairing();
  }

  // Only the real (non-mock, non-dev-pairing) branch below does any native
  // work, so the timing is only meaningful - and only recorded - for it.
  // In a release build mockDesktop and devPairing are always null (their
  // whole setup above sits behind `__DEV__`, which Metro strips), so the
  // guard six lines down collapses to "always measure" on the trace build
  // this task cares about; it is kept so a dev-trace hybrid build never
  // mislabels a synchronous bypass as a real anchor load. Note the guard has
  // to re-read mockDesktop AFTER the load, not before: the demo-anchor branch
  // further down assigns it, and a single hoisted predicate would wrongly
  // emit identity-ready for a demo pairing.
  //
  // The Date.now() capture itself is deliberately NOT gated behind
  // connectionTraceEnabled(). Unlike the leaf module's module-scope guards,
  // this is one clock read on a path that runs once per connection open, and
  // a gate here would buy nothing measurable while splitting the timed region
  // across a branch. Same for hasCachedIdentity() below.
  const anchorLoadStartedAtMs = Date.now();
  const anchor: { desktopStaticPublicKey: Uint8Array; relayAddress: string } | null = mockDesktop
    ? { desktopStaticPublicKey: mockDesktop.desktopStaticPublicKey, relayAddress: 'loopback://mock-desktop' }
    : devPairing
      ? { desktopStaticPublicKey: devPairing.desktopStaticPublicKey, relayAddress: devPairing.relayAddress }
      : await trustAnchorStore.load();
  if (!mockDesktop && !devPairing) {
    traceConnection('anchor-loaded', { ms: Date.now() - anchorLoadStartedAtMs, paired: anchor !== null });
  }
  if (!anchor) {
    // Not paired (or a partial/legacy anchor): stay idle; the pairing flow
    // triggers a reconnect via reconnectNow() when it completes.
    useChannelStore.getState().setPairedState('unpaired');
    return;
  }

  // The reviewer/demo pairing, and the ONE path here that ships in production.
  //
  // It reaches this point with a real, persisted trust anchor written by a real
  // pairing ceremony, so everything above already treated it as paired - which
  // is the whole design: the demo IS a pairing, just to a peer that lives on
  // this device. All that remains is to route it to the in-process desktop
  // instead of dialing anchor.relayAddress, which is never a reachable relay.
  //
  // Ordered after the anchor load rather than beside the mock branch above
  // because the anchor is what identifies it; there is no env var and no build
  // flag involved. Unlike mock and dev-pairing modes, this branch is NOT
  // __DEV__-gated, so Metro keeps mockDesktop and its fixtures in the release
  // graph. That is deliberate and approved (see the demo module's header and
  // .github/scripts/capture-ios-screenshots.sh).
  //
  // Also published on the channel store with 'paired' below, in the same
  // update, so usage analytics can tell the demo from a real pairing before it
  // sends anything (src/analytics/analytics.ts). The mock and dev-pairing rigs
  // are never the demo.
  const demoPairing = !mockDesktop && !devPairing && isDemoAnchor(anchor);
  if (demoPairing) {
    const { createMockDesktop } = await import('./mockDesktop');
    mockDesktop = createMockDesktop({
      identity: await deviceIdentityManager.getIdentity(),
      desktopStatic: DEMO_DESKTOP_STATIC,
    });
  }

  const anchorDesktopKeyHex = bytesToHex(anchor.desktopStaticPublicKey);
  if (pushRegistrationDesktopKeyHex !== null && pushRegistrationDesktopKeyHex !== anchorDesktopKeyHex) {
    // Best-effort like every other pushRegistration import in this file: a
    // failure here must degrade to the stale-registration behavior the cache
    // exists to fix, never kill the whole open. Unguarded, it was the ONLY
    // dynamic import in the open path without a catch, and it did kill the
    // open under vitest, where the real import chain reaches expo-constants.
    try {
      const { resetPushRegistrationProcessState } = await import('@/notifications/pushRegistration');
      resetPushRegistrationProcessState();
    } catch {
      // The process cache clears on the next app restart anyway.
    }
  }
  pushRegistrationDesktopKeyHex = anchorDesktopKeyHex;

  useChannelStore.getState().setPairedState('paired', demoPairing);
  // Read BEFORE calling getIdentity(): the call itself populates the cache,
  // so checking after would always read true.
  const identityWasCached = deviceIdentityManager.hasCachedIdentity();
  const identityStartedAtMs = Date.now();
  const identity = mockDesktop ? mockDesktop.identity : devPairing ? devPairing.identity : await deviceIdentityManager.getIdentity();
  if (!mockDesktop && !devPairing) {
    traceConnection('identity-ready', { ms: Date.now() - identityStartedAtMs, cached: identityWasCached });
  }
  // The AAD every push envelope is sealed against - whichever identity
  // this connection actually pairs under (mock/dev identities included).
  setActivePushIdentityPublicKey(identity.publicKey);
  // A background/dispose (or a second open) raced our secure-store reads.
  if (generation !== connectGeneration || activeConnection) {
    mockDesktop?.dispose();
    return;
  }

  const controller = new ChannelController({
    identity,
    desktopStaticPublicKey: anchor.desktopStaticPublicKey,
    relayUrl: anchor.relayAddress,
    ...(mockDesktop ? { transport: mockDesktop.phoneTransport } : {}),
  });

  // The sinks need the manager back (board snapshots re-declare the stream
  // desired set), so hand them a lazy getter resolved after construction.
  let subscriptionsHolder: SubscriptionManager | null = null;
  const subscriptions: SubscriptionManager = new SubscriptionManager({
    session: controller.session,
    verbs: controller.verbs,
    sinks: createSnapshotSinks((): SubscriptionManager => {
      if (!subscriptionsHolder) throw new Error('SubscriptionManager sink resolved before construction completed');
      return subscriptionsHolder;
    }),
    // A mounted session screen's terminal retention, which outlives this
    // connection: a screen that stayed mounted across a rebuild (or opened
    // before any connection existed, as on a cold-launch notification tap)
    // is subscribed with live PTY bytes from this manager's first request.
    isTerminalWanted: isTerminalRetained,
    // Likewise the boards somebody opened: a Board that stayed mounted across
    // a rebuild is read in full by this manager's first request for it.
    isFullBoardWanted,
  });
  subscriptionsHolder = subscriptions;

  // Dev-only inspect loop: expose this connection's SubscriptionManager to
  // the state-dump bridge (dynamic import keeps it out of prod bundles).
  let inspectStateModule: typeof import('@/devsupport/inspectState') | null = null;
  if (__DEV__ && process.env.EXPO_PUBLIC_KANGENTIC_INSPECT === '1') {
    inspectStateModule = await import('@/devsupport/inspectState');
    inspectStateModule.setInspectSubscriptions(subscriptions);
  }

  // A `not-granted` refusal (protocol 0.33.0) drops its verb from the phone's
  // copy of the grant, whoever sent the request, so the control that made it
  // dims at once instead of waiting for the `grant-changed` re-read.
  const unsubscribeNotGranted = controller.verbs.onNotGranted((verb) => {
    useBoardStore.getState().markNotGranted(verb);
  });
  // A grant-changed burst (one event per project when the phone watches no
  // board) runs one bootstrap, not one each.
  let grantBootstrapTimer: ReturnType<typeof setTimeout> | null = null;
  const unbindFeed = bindFeedToStores(controller.feed, subscriptions, {
    // A held Earlier list (protocol 0.24.0) re-reads whenever a project's
    // terminals change, since that is when a conversation joins or leaves it.
    onCommandTerminalsChanged: (projectId) => void refreshHeldEarlierConversations(controller.verbs, projectId),
    // With Boards off no board is watched, so the board refresh has nothing to
    // re-read and the phone would never see Boards come back. The bootstrap's
    // project list is the read-board that tells it.
    onGrantChanged: () => {
      if (!selectBoardsOff(useBoardStore.getState()) || grantBootstrapTimer !== null) return;
      grantBootstrapTimer = setTimeout(() => {
        grantBootstrapTimer = null;
        if (controller.session.isEstablished) restartBootstrap();
      }, GRANT_BOOTSTRAP_DEBOUNCE_MS);
    },
  });
  // Fire-and-forget push registration (idempotent; re-hits the wire only on
  // first run or token rotation), on every established handshake and when the
  // grant gives Notifications back. Never fatal: registerPushWithDesktop
  // records a status instead. Not for the demo, which has no desktop behind it,
  // nor when the person turned notifications off.
  const registerPushBestEffort = (): void => {
    if (demoConnection || useSettingsStore.getState().backgroundNotificationsMode === 'off') return;
    void import('@/notifications/pushRegistration')
      .then(({ registerPushWithDesktop }) => registerPushWithDesktop(controller.verbs))
      .catch(() => {
        // Registration is best-effort; the status surface stays 'pending'.
      });
  };
  const unwatchGrant = watchGrant({
    reconcileStreams: () => reconcileSessionsFromBoards(subscriptions),
    registerPush: registerPushBestEffort,
    pushLost: () => {
      void import('@/notifications/pushRegistration')
        .then(({ markPushRegistrationNotGranted }) => markPushRegistrationNotGranted())
        .catch(() => {
          // Only the import can reject; the status keeps its last value.
        });
      retireKeepaliveWithoutNotifications();
    },
  });
  const unsubscribeTransportState = controller.transport.onStateChange((state) => {
    useChannelStore.getState().setTransportState(state);
    // The third non-Choreographer wake source, and the one that covers the most
    // likely shape of MOBILE-3: the desktop goes away (a closed laptop), the
    // transport drops and redials, and no rekey ever arrives again. Without this
    // the wall-clock ceiling check has nothing left driving it and the service
    // is back to relying on the timer alone.
    //
    // How often it fires is the relay's to decide. The redialed socket parks on
    // an empty slot, and the next state change is the relay closing it (4408)
    // after its PARK_TIMEOUT_MS. With the relay out of reach it does not fire
    // again until a dial opens. enforceKeepaliveCeiling below says what bounds
    // the service in each case.
    //
    // Deferred for the same reason the rekey listener is: this fires inside the
    // transport's own callback, and the teardown disposes that transport.
    queueMicrotask(onKeepaliveWakeSource);
  });
  // Each relay dial's id, into the store, from which
  // src/state/connectionBreadcrumbs.ts puts it on the crash report as the
  // `relay_dial_id` tag (this directory records nothing itself). Its own
  // listener rather than a read inside the state listener above, because most
  // redials of a failing retry loop raise no state change. Subscribed before
  // controller.connect() below, so the first dial is seen. The mock desktop's
  // in-process transport dials no relay and has no `onDial`.
  const unsubscribeDial = isDialObservableTransport(controller.transport)
    ? controller.transport.onDial((dialId) => {
        useChannelStore.getState().setRelayDialId(dialId);
      })
    : () => {};

  // Bootstrap must eventually succeed while the session stays established.
  // The first attempt can die silently - the request can be lost in the
  // pairing-to-session transition or time out mid-rekey - and a QUIET rekey
  // never re-fires onEstablished (only a transport drop does), so without
  // this retry one lost bootstrap leaves the app on "Connecting..." with a
  // healthy channel until a manual pull-to-refresh.
  let bootstrapRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let bootstrapGeneration = 0;
  let bootstrapInFlight = false;
  const runBootstrapWithRetry = (attempt: number, generation: number): void => {
    bootstrapInFlight = true;
    void runBootstrap(controller.verbs, subscriptions, { demoConnection })
      .then(() => {
        // A superseded bootstrap leaves the re-read to the newer one, which
        // runs it on its own completion.
        if (generation !== bootstrapGeneration) return;
        bootstrapInFlight = false;
        // Desktop content survives a reconnect, so a held Earlier list is
        // re-read once the boards (which carry the offer flag) are back: an
        // event missed while away would otherwise leave it stale.
        void refreshAllHeldEarlierConversations(controller.verbs);
      })
      .catch((bootstrapError: unknown) => {
        if (generation !== bootstrapGeneration) return;
        bootstrapInFlight = false;
        if (!controller.session.isEstablished) return;
        // Boards is off for this phone (protocol 0.33.0): an answer, which a
        // retry would only hear again. `grant-changed` runs it once Boards is
        // back (onGrantChanged above).
        if (isNotGrantedRefusal(bootstrapError)) return;
        const delayMs = Math.min(BOOTSTRAP_RETRY_MAX_MS, BOOTSTRAP_RETRY_BASE_MS * 2 ** attempt);
        if (__DEV__) {
          const reason = bootstrapError instanceof Error ? bootstrapError.message : String(bootstrapError);
          console.log(`[bootstrap] attempt ${attempt + 1} failed (${reason}); retrying in ${delayMs}ms`);
        }
        bootstrapRetryTimer = setTimeout(() => runBootstrapWithRetry(attempt + 1, generation), delayMs);
      });
  };
  const restartBootstrap = (): void => {
    if (bootstrapRetryTimer) clearTimeout(bootstrapRetryTimer);
    bootstrapGeneration += 1;
    runBootstrapWithRetry(0, bootstrapGeneration);
  };

  // The demo pairing must stay networkless: the App Review notes promise it
  // "requires no account, no desktop computer, and no network connection"
  // (docs/store-listing.md), and registerPushWithDesktop starts with
  // getExpoPushTokenAsync - an HTTPS call to Expo's push service - before its
  // request ever reaches the in-process peer. The permission prompt is skipped
  // with it: there is no real desktop behind the demo to push anything.
  const demoConnection = isDemoAnchor(anchor);

  const unsubscribeEstablished = controller.session.onEstablished(() => {
    traceConnection('established');
    establishedEpoch += 1;
    // Before the channel reads as up, so an open Chat sees both at once.
    useTranscriptStore.getState().markWindowsBehind();
    useChannelStore.getState().markEstablished();
    restartBootstrap();
    if (demoConnection) return;
    // Not on a phone the desktop already told it may not register (protocol
    // 0.33.0); before any snapshot the grant reads full, and a refusal says so.
    if (selectIsGranted(useBoardStore.getState(), 'register-push')) registerPushBestEffort();
    maybeRequestNotificationPermission();
  });

  // The only observable that a rekey happened. Streams and subscriptions
  // survive it untouched, so nothing else here reacts.
  //
  // It is also the one thing that reliably runs JS on a backgrounded phone: an
  // inbound relay frame arrives through the bridge's own queue, not through the
  // Choreographer callback every setTimeout depends on. That makes the desktop's
  // ~2 minute rekey the backstop for the keepalive ceiling (MOBILE-3).
  const unsubscribeRekey = controller.session.onRekey(() => {
    useChannelStore.getState().noteRekey();
    rekeyEpoch += 1;
    // A request in flight across a rekey could lose its RESPONSE. This
    // comment used to blame the request, and the direction was wrong: in-order
    // delivery puts the phone's msg2 ahead of anything it seals afterwards, so
    // the desktop always switches keys before reading the phone's next frame.
    // The loss is the other way. The phone switched the moment it wrote msg2,
    // while the desktop went on sealing under the old keys until msg2 reached
    // it, so its answer failed to open here and was dropped (task #109).
    // SessionManager now keeps the superseded receive streams for exactly that
    // window (ReceiveStreams), and the desktop from 0.45.0 also holds its
    // frames until msg2 arrives, so this restart is a backstop: for a frame
    // sealed under keys this phone no longer holds (past 180 s, or past 8
    // generations) and for the trace build's switch-off arm.
    //
    // Measured on a release build (task #70), the case it was written for: the
    // desktop, which had been probing an absent phone, sent two rekeys inside
    // 3.5 s of the handshake, the project list requested at +296 ms was never
    // answered, and the board painted at +12.3 s - the 10 s request timeout
    // plus the 2 s retry. Restarting an in-flight bootstrap the moment a rekey
    // lands turns that into one more round trip. A bootstrap that has already
    // settled, or is waiting on its retry timer, is left alone.
    if (bootstrapInFlight) {
      traceConnection('bootstrap-restart', { reason: 'rekey' });
      queueMicrotask(restartBootstrap);
    }
    // Deferred a microtask for the same reason onRemoteClosed below is: this
    // listener fires inside the session's own frame handling, and hitting the
    // ceiling tears that very session down.
    queueMicrotask(onKeepaliveWakeSource);
  });

  // An inbound heartbeat wakes JS on a backgrounded phone exactly as a rekey
  // does, so it is the same wake source. This is the phone half of letting the
  // desktop probe presence with a heartbeat instead of a full rekey: once it
  // does, a probe no longer forces new keys, an in-flight bootstrap restart,
  // and a board re-subscribe on the phone. No desktop sends one yet (desktop
  // 0.45.0 still probes with a rekey). Only the heartbeat, not every frame:
  // onKeepaliveWakeSource writes a trace line and does a dynamic import per
  // call. Deferred for the rekey listener's reason.
  const unsubscribeHeartbeat = controller.session.onMessage((message) => {
    if (message.type === 'heartbeat') queueMicrotask(onKeepaliveWakeSource);
  });

  // The desktop's revoke goodbye (see handleDesktopRevocation). Deferred a
  // microtask because this listener fires inside the session's own frame
  // handling, and the revocation handler tears that very session down.
  const unsubscribeRemoteClosed = controller.session.onRemoteClosed(() => {
    queueMicrotask(() => {
      void handleDesktopRevocation(controller);
    });
  });

  const teardownThisAttempt = (intent: ConnectionTeardownIntent): void => {
    inspectStateModule?.setInspectSubscriptions(null);
    bootstrapGeneration += 1;
    if (bootstrapRetryTimer) clearTimeout(bootstrapRetryTimer);
    if (grantBootstrapTimer) clearTimeout(grantBootstrapTimer);
    unsubscribeNotGranted();
    unwatchGrant();
    unsubscribeTransportState();
    unsubscribeDial();
    unsubscribeEstablished();
    unsubscribeRekey();
    unsubscribeHeartbeat();
    unsubscribeRemoteClosed();
    unbindFeed();
    subscriptions.dispose();
    controller.dispose({ sendFinalFrame: intent === 'announce-departure' });
    mockDesktop?.dispose();
  };

  // The generation check at the top of this function guards the awaits BEFORE
  // the controller exists. Everything built since then has to be re-checked
  // here, because there are awaits in between (the inspect module's dynamic
  // import) and a close or a second open can land inside one.
  //
  // Dropping an attempt without this teardown does not leave it inert: its
  // transport is already dialing and reconnects on its own backoff forever,
  // and its onStateChange listener keeps writing into the shared channel
  // store. Two connections then fight over one store - the live one writing
  // 'connected' while the orphan writes 'reconnecting' - which is exactly the
  // status that was seen flickering on a phone whose session was fine. The
  // orphan can never recover either: the relay slot already holds the desktop
  // and the winning connection, so it is refused and loops.
  if (generation !== connectGeneration || activeConnection) {
    // This attempt never reached controller.connect(), so it has no session
    // to say goodbye on - silent by construction, not merely by guard.
    teardownThisAttempt('stay-silent');
    return;
  }

  useChannelStore.getState().setRelayUrl(anchor.relayAddress);
  activeConnection = { controller, verbs: controller.verbs, subscriptions, demoConnection };
  teardownActiveConnection = teardownThisAttempt;

  await controller.connect().catch(() => {
    // The transport keeps retrying with backoff on its own; channelStore
    // already reflects the connecting/reconnecting state.
  });
  // The desktop always initiates the KK handshake; the in-process fake one
  // is no exception.
  await mockDesktop?.start();
}

function closeConnection(intent: ConnectionTeardownIntent = 'stay-silent'): void {
  connectGeneration += 1;
  // Abandon any attempt still in flight rather than letting the next
  // openConnection join it: that attempt is bound to the OLD generation and
  // will bail, so joining it would return a connection that never opens.
  // It still tears itself down on the generation check.
  openAttempt = null;
  teardownActiveConnection?.(intent);
  teardownActiveConnection = null;
  activeConnection = null;
  useChannelStore.getState().reset();
}

/**
 * Ask for the runtime notification permission once, the first time a session
 * actually establishes. BOTH platforms: Android's POST_NOTIFICATIONS and iOS's
 * UNUserNotificationCenter authorization.
 *
 * Establishment IS the paired signal, which is what makes this one rule cover
 * both populations: an install that has been paired for weeks prompts on its
 * first establishment after updating (nothing else would ever reach it again),
 * and a fresh install prompts the moment pairing first connects rather than on
 * a cold first launch before the user knows what the app is.
 *
 * The permission was never requested anywhere before this - the function
 * existed and was exported, but its only callers were tests - so every Android
 * install ran with notifications silently undeliverable. iOS was worse and for
 * longer: this function returned early there, so iOS was NEVER asked, and the
 * failure was invisible because registration still succeeded.
 * getDevicePushTokenAsync only calls registerForRemoteNotifications(), which
 * yields an APNs token with no user authorization whatsoever - so the phone got
 * a token, the desktop sent, APNs delivered, and iOS discarded every alert.
 *
 * onEstablished re-fires on every reconnect, so the persisted flag is what
 * makes this once-ever, and it has to be read from a HYDRATED store:
 * startConnectionLifecycle runs before hydrate() resolves, and an
 * establishment that beats hydration would re-prompt someone who already
 * answered. (A rekey does NOT re-fire it - SessionManager routes an
 * already-established re-handshake to onRekey instead, as the bootstrap-retry
 * comment above also notes.)
 */
let notificationPermissionPromptInFlight = false;

function maybeRequestNotificationPermission(): void {
  // A store-capture bundle never asks: the system alert would be photographed
  // into a listing frame. That bundle is `npm run dev:shots` (Android) or
  // build-ios.yml's capture job, the same flag that silences LogBox in
  // app/_layout.tsx. Maestro cannot pre-grant notifications on iOS (2.12.1
  // drops them from its applesimutils call, run 49386841293). The request
  // follows connection timing, so the alert came up a second after launch in
  // one run and four minutes in another, over 02-board (run 49366646649).
  // Not asking is the only thing that keeps it out of every frame.
  // `__DEV__` keeps the check out of production.
  if (__DEV__ && process.env.EXPO_PUBLIC_KANGENTIC_SHOTS === '1') return;
  // An open system dialog pauses the activity, which Android reports as a
  // background transition. In the modes where that transition closes the
  // channel ('push-only', or settings not yet hydrated) answering the prompt
  // reconnects and re-establishes, and that second onEstablished can land
  // before the persisted flag is written. This guard is what stops the user
  // being asked twice in a row. Under 'foreground-service' the keepalive holds
  // the channel open instead, so the race cannot arise there.
  if (notificationPermissionPromptInFlight) return;
  const settings = useSettingsStore.getState();
  if (!settings.hydrated) return;
  if (settings.backgroundNotificationsMode === 'off') return;
  // The persisted flag is the once-ever gate on Android, and the whole gate:
  // decided synchronously, nothing else to consult.
  //
  // On iOS the flag can OUTLIVE the authorization it describes. Keychain items
  // survive app deletion, so a reinstall starts with the flag still true while
  // iOS has reset authorization to NOT_DETERMINED - that install would never be
  // asked AND would be told in Settings that notifications are blocked. So iOS
  // falls through to ask the OS below instead of trusting the flag.
  const alreadyAsked = settings.hasRequestedNotificationPermission;
  if (alreadyAsked && Platform.OS !== 'ios') return;
  notificationPermissionPromptInFlight = true;
  void import('@/notifications/channels')
    .then(async ({ refreshNotificationPermission, requestNotificationPermission }) => {
      if (alreadyAsked) {
        // iOS only (Android returned above). READ THE OS, do not read the
        // cache: initializeNotifications seeds it fire-and-forget at bundle
        // entry, and nothing orders that against establishment, so a
        // synchronous read here can still be null - which would look like
        // "not not-determined" and silently skip the prompt on exactly the
        // reinstalled device this branch exists for. One extra native read per
        // establishment is the price, and it keeps the cache fresh besides.
        await refreshNotificationPermission();
        if (notificationPermissionStatus() !== 'not-determined') return;
      }
      // A denial resolves false rather than throwing, so the flag is still
      // written: neither platform re-shows the prompt after a refusal anyway
      // (Android stops after two dismissals, iOS asks exactly once ever), and
      // Settings carries the recovery route from there.
      await requestNotificationPermission();
      await useSettingsStore.getState().markNotificationPermissionRequested();
    })
    .catch(() => {
      // Leaving the flag unset retries on the next establishment, which is
      // the right side to fail on: a prompt that never appeared is worse
      // than one offered again.
    })
    .finally(() => {
      notificationPermissionPromptInFlight = false;
    });
}

/**
 * Hard ceiling on the background keepalive.
 *
 * Android 15+ gives a dataSync foreground service a 6h/24h budget
 * and kills the process with ForegroundServiceDidNotStopInTimeException when it
 * overruns; notifee 9.1.8 exposes no Service.onTimeout hook, so there is no
 * signal to react to.
 *
 * CORRECTION: this comment used to end "and this timer is the only bound in the
 * stack". It is not the only bound any more. Since MOBILE-3 recurred on 0.8.0+13,
 * foregroundService.ts also arms a native AlarmManager alarm at every service
 * start (modules/foreground-service-guard). If it fires, it stops the service
 * from native code at NATIVE_STOP_ALARM_DELAY_MS, whether or not JS is running.
 * This ceiling is still the PRIMARY bound: it fires first, and it is the only
 * one that also closes the channel. The alarm only stops the service.
 *
 * It also bounds process LIFETIME, which is how it bears on the REACT-NATIVE-5
 * OOM. Do not read that as "the background path leaks": four measured probes
 * say it does not (see the developer guide). What an unbounded service did was
 * hold the process resident for hours, so ordinary FOREGROUND accumulation - a
 * session screen leaking a WebView per open - was never reset by an OS kill.
 * The ceiling makes the process reapable again; fixing the unmount is the
 * actual repair.
 *
 * Five minutes covers the case the keepalive is actually for - switched apps
 * for a moment. Anything longer is remote push's job, and push covers the same
 * alert categories: the desktop suppresses its own push only while this phone's
 * channel is established, so tearing the channel down hands alerting over
 * rather than dropping it.
 *
 * CORRECTION (MOBILE-3, which recurred on a build that already had this bound).
 * This comment used to reassure that exhausting the budget "would take 72
 * separate background stretches, each running the full five minutes, inside one
 * 24h window". That arithmetic answers a question which cannot arise. Android
 * resets the 6h counter whenever the user brings the app to the foreground, and
 * startBackgroundKeepalive has exactly one caller - the 'background' transition,
 * gated on an established connection, which needs an openConnection from
 * 'active'. So every new window is preceded by a foreground visit that resets
 * the counter, and accumulation across stretches is unreachable.
 *
 * The real constraint is stricter and different: overrunning needs ONE unbroken
 * ~6 hour background stretch in which the service never stopped. Both crash
 * events are exactly that - backgrounded with no foreground afterwards, and the
 * process still alive 7h10m and 14h14m later. So what matters is not how many
 * windows are armed, it is that a single window's teardown always lands. Which
 * is why the ceiling is now enforced two ways in JS: this timer, and a wall-clock
 * check on wake sources that are not Choreographer-driven (see
 * enforceKeepaliveCeiling). Both need the JS thread to run, so there is a third,
 * native, bound under them: the stop alarm above.
 *
 * Why a crash can arrive 14 hours after backgrounding with a 6 hour budget. This
 * is read out of AOSP's ActiveServices.java, not measured. The dataSync runtime
 * accrues on SystemClock.uptimeMillis(), which stops during deep sleep, while
 * the 24h window runs on elapsedRealtime. So a phone that sleeps through the
 * night reaches 6h of service runtime after 7 to 14 hours of wall clock. The
 * long gaps in the crash events therefore need no late start. They fit a
 * service started at the background transition whose stop was never sent.
 */
const BACKGROUND_KEEPALIVE_MAX_MS = 5 * 60_000;

let stopLocalNotifier: (() => void) | null = null;
let backgroundKeepaliveActive = false;
let keepaliveGeneration = 0;
let keepaliveCeilingTimer: ReturnType<typeof setTimeout> | null = null;
let keepaliveStartedAtMs = 0;

/** Foreground service + local notifier while backgrounded with the channel alive (Android, mode 'foreground-service'). */
function startBackgroundKeepalive(): void {
  if (backgroundKeepaliveActive) return;
  backgroundKeepaliveActive = true;
  keepaliveGeneration += 1;
  keepaliveStartedAtMs = Date.now();
  const generation = keepaliveGeneration;
  // Off only in a trace build's MOBILE-3 probe, where it stands in for a JS
  // thread that never runs this timer (see connectionTrace.ts).
  if (keepaliveCeilingEnabled()) {
    keepaliveCeilingTimer = setTimeout(() => {
      keepaliveCeilingTimer = null;
      if (generation !== keepaliveGeneration) return;
      traceConnection('ceiling-timer', { elapsedMs: Date.now() - keepaliveStartedAtMs });
      enforceKeepaliveCeiling();
    }, BACKGROUND_KEEPALIVE_MAX_MS);
  }
  void import('@/notifications/foregroundService')
    .then(({ setConnectedForegroundServiceDesired }) => {
      // A foreground bounce can beat the import; never start a stale service.
      if (generation !== keepaliveGeneration) return;
      setConnectedForegroundServiceDesired(true);
    })
    .catch(() => {
      // Only the module import can reject here: the declaration itself is
      // synchronous and does not throw. A notification that fails to post
      // (permission denied) is caught and reasoned about inside the reconcile
      // loop, which is the only place that awaits the native call.
    });
  void import('@/notifications/localNotifier')
    .then(({ startLocalNotifier }) => {
      if (generation !== keepaliveGeneration) return;
      stopLocalNotifier = startLocalNotifier();
    })
    .catch(() => {
      // Without the notifier the channel still stays alive; store state
      // simply surfaces on the next foreground instead.
    });
}

function stopBackgroundKeepalive(): void {
  // Before the early return: a timer with no active keepalive behind it is
  // exactly the state worth clearing, not one worth skipping.
  if (keepaliveCeilingTimer) {
    clearTimeout(keepaliveCeilingTimer);
    keepaliveCeilingTimer = null;
  }
  if (!backgroundKeepaliveActive) return;
  backgroundKeepaliveActive = false;
  keepaliveGeneration += 1;
  stopLocalNotifier?.();
  stopLocalNotifier = null;
  void import('@/notifications/foregroundService')
    .then(({ setConnectedForegroundServiceDesired }) => setConnectedForegroundServiceDesired(false))
    .catch(() => {
      // Only the module import can reject here. The stop itself is retried by
      // the reconciler and stays owed until it lands - it is not swallowed,
      // which is how MOBILE-3 outlived this bound in the first place.
    });
}

/**
 * The desktop took Notifications from this phone (protocol 0.33.0) while the
 * keepalive may be holding the channel open in the background for exactly
 * that. Stop it now rather than at the next AppState change, which is the only
 * place the background gate is read. Stop THEN close, as the ceiling does, and
 * only when it was running: in the foreground there is nothing to close.
 */
function retireKeepaliveWithoutNotifications(): void {
  if (!backgroundKeepaliveActive) return;
  stopBackgroundKeepalive();
  closeConnection();
}

/**
 * The ceiling, checked against the wall clock instead of trusted to a timer.
 *
 * RN services every setTimeout from a Choreographer frame callback (INFERRED
 * from RN's JSTimers/Timing internals, not measured on a device), so a JS timer
 * is only as reliable as frame delivery. Rather than settle what that does on a
 * locked phone, the ceiling is enforced from the two wake sources that reach JS
 * by another route: an inbound relay frame (the desktop rekeys roughly every
 * two minutes) and a transport state change.
 *
 * How late this check can land, when the timer has not fired:
 * - Relay and desktop both there: one rekey interval past the ceiling at worst.
 * - Desktop gone: there is no rekey, and the next state change is the relay
 *   closing the parked socket after its PARK_TIMEOUT_MS. That is inside one
 *   rekey interval at the default 60 s. On a relay that parks for more than the
 *   two minutes between the ceiling and the native stop alarm in
 *   foregroundService.ts, the alarm can come first.
 * - Relay out of reach: after the drop itself, not until a dial opens. A redial
 *   that fails raises no new state (RelayTransport.setState dedupes), so the
 *   alarm is the bound.
 *
 * Partly settled since, and not in the direction the inference pointed. On an
 * API 36 emulator with the display verifiably off, the ceiling timer fired on
 * time (300022 ms; see the developer guide). That emulator never deep-slept,
 * so a dark, unplugged phone is still unmeasured. Deep sleep is an unlikely
 * culprit anyway (inferred): it pauses the uptime clock the dataSync budget
 * accrues on along with these timers, so a phone that reached 6h of budget had
 * hours of awake time for a 5-minute timer. Whatever kept JS from stopping the
 * service in MOBILE-3's field events is unknown, most likely JS not running the
 * stop at all. The native stop alarm in foregroundService.ts holds either way.
 *
 * Deliberately NOT an AppState transition, though onAppStateChange does drive
 * the other half of the recovery (reassertForegroundServiceState). A ceiling
 * check there would be dead code: the only transition that can arrive with the
 * keepalive still armed is 'active', and that branch already stops the
 * keepalive outright, ceiling or no ceiling. What the 'active' branch DOES
 * need, and stopping the keepalive does not give it, is a dial: see
 * kickTransportOnForeground.
 *
 * Order is load-bearing: stop THEN close. closeConnection() does not stop the
 * keepalive, so closing first would leave the foreground-service notification
 * posted with no channel behind it.
 */
function enforceKeepaliveCeiling(): void {
  if (!backgroundKeepaliveActive) return;
  if (!keepaliveCeilingEnabled()) return;
  if (Date.now() - keepaliveStartedAtMs < BACKGROUND_KEEPALIVE_MAX_MS) return;
  stopBackgroundKeepalive();
  closeConnection();
}

/**
 * Both halves of the recovery, for a wake source that is not a JS timer:
 * retire an expired keepalive, and re-issue a native stop the reconciler still
 * owes. The second is a no-op unless a previous stop failed outright.
 */
function onKeepaliveWakeSource(): void {
  traceConnection('wake-source', {
    keepaliveActive: backgroundKeepaliveActive,
    elapsedMs: backgroundKeepaliveActive ? Date.now() - keepaliveStartedAtMs : null,
  });
  enforceKeepaliveCeiling();
  reassertForegroundServiceState();
}

/**
 * The foreground kick. Under the Android keepalive the 'background' branch
 * keeps the connection, so `openConnection()` below finds `activeConnection`
 * and returns without dialing. If the socket died while the phone was away,
 * the transport is mid-backoff with its timer ratcheted towards the 15 s cap,
 * and without this the user waits out that remainder before the first dial
 * even starts. Acts on the connection that already exists: no second
 * connection is built, so the openAttempt / connectGeneration orphan hazard
 * documented above is not engaged. A healthy transport makes it a no-op.
 */
function kickTransportOnForeground(): void {
  const transport = activeConnection?.controller.transport;
  if (!transport || !isRedialableTransport(transport)) return;
  if (!foregroundKickEnabled()) {
    traceConnection('redial-now-skipped', { reason: 'ab-switch-off', state: transport.state });
    return;
  }
  transport.redialNow();
}

/**
 * How long the foreground probe waits for the desktop's answer before it
 * declares the socket dead. The project list answered in about 90 ms over
 * the hosted relay on the measurement run (task #70); 3 s is thirty times
 * that. The cost of a wrong verdict is one needless reconnect: about a second
 * of handshake plus bootstrap on that run, but about 8 s against a slow
 * desktop (task #107), which is why a desktop that speaks inside the window
 * is never torn down (see probeChannelOnForeground).
 */
const FOREGROUND_PROBE_TIMEOUT_MS = 3_000;
let foregroundProbeInFlight = false;
/** Bumped on every established handshake, so a probe verdict can tell whether the session it judged is still the current one. */
let establishedEpoch = 0;
/**
 * Bumped on every rekey, for the same reason `establishedEpoch` exists. A
 * rekey could lose the probe's ANSWER: the desktop sealed it under the old
 * keys after this phone had switched, so it failed to open here (task #109,
 * and the onRekey listener above; an earlier revision of this comment said
 * the desktop could not open the probe, which had the direction backwards).
 * The probe then times out exactly as a dead socket would, while the verdict
 * is the opposite: a rekey ARRIVED, so the socket is provably alive and the
 * one thing the probe must not do is tear it down.
 */
let rekeyEpoch = 0;

/**
 * The foreground liveness probe, for the failure the kick cannot see.
 *
 * Measured on the emulator release build against the hosted relay (task #70):
 * cut the network for 80 s while backgrounded under the keepalive, restore
 * it, foreground. The transport read 'connected' and the session
 * 'established' throughout - the OS never reported the stall - so the kick
 * was a no-op. The relay meanwhile had stopped hearing the phone, the desktop
 * had marked it absent and DROPPED its subscriptions (mobile-bridge-service's
 * peerAbsent), and the phone then sat established, silent and stale for the
 * whole 2.5 minutes it was watched: nothing sends on the Agents tab, and
 * nothing inbound can arrive on a subscription the desktop no longer holds.
 *
 * One cheap request settles it. On a healthy channel the project list answers
 * in milliseconds and nothing else happens. On a dead socket the send either
 * surfaces the failure at once (the OS refuses the write, the transport
 * closes, and the ordinary ladder takes over from the backoff the kick just
 * reset) or vanishes, and the deadline forces a fresh dial. The epoch guards
 * keep a late verdict from tearing down a session that re-established, or
 * rekeyed, in the meantime - a rekey could lose the probe's answer while
 * proving the socket alive (see rekeyEpoch), so without that guard a rekey
 * landing inside the 3 s window costs a needless teardown. The window this
 * branch exists to fix is the same one the desktop rekeys hardest in: it had
 * been probing an absent phone.
 */
function probeChannelOnForeground(): void {
  const connection = activeConnection;
  if (!connection || foregroundProbeInFlight) return;
  const { controller } = connection;
  const transport = controller.transport;
  if (!controller.session.isEstablished || transport.state !== 'connected' || !isRedialableTransport(transport)) return;
  if (!foregroundKickEnabled()) {
    traceConnection('probe-skipped', { reason: 'ab-switch-off' });
    return;
  }
  foregroundProbeInFlight = true;
  const epoch = establishedEpoch;
  const rekeyEpochAtStart = rekeyEpoch;
  const startedAtMs = Date.now();
  // Any event or capability-response the desktop sends while the probe waits
  // answers the same question the probe asks, so it counts. Measured on the
  // Pixel (task #107, 2026-10-07): a slow desktop pushed a board update 2.2 s
  // into the probe, the project list itself took longer than 3 s, and the
  // forced redial that followed cost about 8 s and left the terminal being
  // opened blank. A desktop HEARTBEAT never counts: it is the desktop's
  // presence probe, sent to a phone it suspects is gone, and it still flows
  // in the task #70 failure this probe exists for (the relay had stopped
  // hearing the phone, not the other way round). An event or a response means
  // the desktop still holds this phone as present. Messages arrive only
  // through the current session's streams, and the epoch checks below cover
  // a session that changed under the probe.
  let desktopSpoke = false;
  const unsubscribeDesktopSpoke = controller.session.onMessage((message) => {
    if (message.type === 'event' || message.type === 'capability-response') desktopSpoke = true;
  });
  traceConnection('probe-start');
  controller.capabilities
    .request('read-board', {}, { timeoutMs: FOREGROUND_PROBE_TIMEOUT_MS })
    .then(() => {
      traceConnection('probe-ok', { ms: Date.now() - startedAtMs });
    })
    .catch((error: unknown) => {
      // `timedOut` is recorded, not branched on, and that is deliberate: this
      // goes through `capabilities` rather than `verbs`, and CapabilityClient
      // RESOLVES on any capability-response, `ok: false` included. So a
      // desktop that refuses the verb (a narrowed device) answers the
      // liveness question in the affirmative and never reaches this handler.
      // What is left here is a timeout or a send that threw, and both mean
      // the socket is not carrying traffic - unless the desktop spoke anyway.
      const timedOut = error instanceof Error && /timed out/.test(error.message);
      const rekeyed = rekeyEpochAtStart !== rekeyEpoch;
      // `desktopSpoke` is recorded in both arms of the trace build's
      // frame-liveness switch and only acted on with it on, so the switch-off
      // arm's probe-failed lines with desktopSpoke=true that went on to redial
      // are exactly the needless teardowns it removes (task #109).
      const heardFromDesktop = frameLivenessEnabled() && desktopSpoke;
      const stale =
        activeConnection !== connection ||
        epoch !== establishedEpoch ||
        rekeyed ||
        heardFromDesktop ||
        transport.state !== 'connected';
      traceConnection('probe-failed', { ms: Date.now() - startedAtMs, timedOut, stale, rekeyed, desktopSpoke });
      if (stale) return;
      transport.redialNow({ force: true });
    })
    .finally(() => {
      unsubscribeDesktopSpoke();
      foregroundProbeInFlight = false;
    });
}

function traceAppStateTransition(status: AppStateStatus): void {
  const transport = activeConnection?.controller.transport ?? null;
  const relayCloseCode =
    transport && 'relayCloseCode' in transport && typeof transport.relayCloseCode === 'number' ? transport.relayCloseCode : null;
  traceConnection(`app-state-${status}`, {
    hasConnection: activeConnection !== null,
    transportState: transport?.state ?? null,
    relayCloseCode,
    established: activeConnection?.controller.session.isEstablished ?? false,
    keepaliveActive: backgroundKeepaliveActive,
  });
}

function reassertForegroundServiceState(): void {
  if (Platform.OS !== 'android') return;
  void import('@/notifications/foregroundService')
    .then(({ reassertConnectedForegroundService }) => reassertConnectedForegroundService())
    .catch(() => {
      // Nothing outstanding to retry, or the module is unavailable.
    });
}

function onAppStateChange(status: AppStateStatus): void {
  // Before the branches, and that order is load-bearing. A stop the reconciler
  // still owes has to be retried on every transition, and the 'active' branch
  // below cannot do it: stopBackgroundKeepalive returns early when the keepalive
  // is already inactive, which is exactly the state a failed stop leaves behind.
  reassertForegroundServiceState();
  if (status === 'active') {
    markConnectionTraceForeground();
    traceAppStateTransition(status);
    stopBackgroundKeepalive();
    // Three things, in this order: retire the keepalive; kick a transport the
    // keepalive kept alive through a dead socket (it is mid-backoff, nothing
    // else dials); probe a transport that still reads healthy (it may not be,
    // and nothing else would find out). openConnection() after that only does
    // work when there is no connection at all (every non-keepalive background
    // path closed it).
    kickTransportOnForeground();
    probeChannelOnForeground();
    void openConnection();
    // Keeps the permission cache current: the user can revoke the permission
    // from system settings at any time, and returning to the app is the only
    // moment we get to notice.
    //
    // CROSS-PLATFORM, deliberately. This was Android-only on the reasoning that
    // nothing on iOS read the cache and that refreshing there would drag notifee
    // into the iOS graph for nothing. Both halves stopped being true: the
    // Settings blocked-notice seeds itself from this cache synchronously on
    // mount on BOTH platforms, and initializeNotifications now seeds it on both
    // too, so notifee is already in the iOS graph. Leaving iOS out meant a
    // revoked authorization went unnoticed until the next establishment - and
    // never at all in 'off' mode, which returns before reaching any refresh -
    // so Settings could still show a stale "granted" and hide the very notice
    // that exists to explain the silence.
    void import('@/notifications/channels')
      .then(({ refreshNotificationPermission }) => refreshNotificationPermission())
      .catch(() => {
        // Cache keeps its previous value; the gate fails open either way.
      });
  } else if (status === 'background') {
    traceAppStateTransition(status);
    const settings = useSettingsStore.getState();
    const hasEstablishedConnection = activeConnection?.controller.session.isEstablished === true;
    // hydrated matters: startConnectionLifecycle runs before hydrate()
    // resolves, so an early background would otherwise read the in-memory
    // 'foreground-service' default and start a service a 'push-only' user
    // turned off. Unhydrated falls through to closeConnection, the safe side.
    //
    // A denied permission means the local notifier can display nothing, so the
    // service would burn the dataSync budget to deliver nothing at all.
    //
    // "Denied" has to mean ASKED AND REFUSED, which the cache alone cannot say:
    // Android has no NOT_DETERMINED status (notifee reports only DENIED or
    // AUTHORIZED there), so a permission nobody has requested yet reads exactly
    // like one the user refused. initializeNotifications seeds the cache at
    // boot, so on a never-granted install it holds `false` long before the
    // prompt fires - and gating on the cache alone would withdraw the keepalive
    // from every install that has not answered yet, which before this change
    // had it. The persisted flag is the only record of whether we ever asked.
    const notificationsKnownDenied =
      settings.hasRequestedNotificationPermission && notificationPermissionGranted() === false;
    // The desktop can take Notifications from this phone (protocol 0.33.0).
    // The keepalive exists to alert, so without the grant it would hold the
    // channel open to alert nobody. The saved mode is kept for when it returns.
    const wantsKeepalive =
      Platform.OS === 'android' &&
      settings.hydrated &&
      settings.backgroundNotificationsMode === 'foreground-service' &&
      hasEstablishedConnection &&
      !notificationsKnownDenied &&
      selectIsGranted(useBoardStore.getState(), 'register-push');
    if (wantsKeepalive) {
      startBackgroundKeepalive();
    } else {
      closeConnection();
    }
  }
  // 'inactive' (iOS app switcher / permission dialog) is still-active.
}

/** Idempotent; called once from the root layout. */
export function startConnectionLifecycle(): void {
  if (appStateSubscription) return;
  traceConnection('lifecycle-start');
  // Dev-only inspect loop: the bridge dials the local inspect server once
  // per app boot and survives connection churn (it reads stores, not the
  // connection). Dynamic import keeps it out of prod bundles.
  if (__DEV__ && process.env.EXPO_PUBLIC_KANGENTIC_INSPECT === '1') {
    void import('@/devsupport/inspectBridge').then(({ startInspectBridge }) => startInspectBridge());
  }
  appStateSubscription = AppState.addEventListener('change', onAppStateChange);
  if (AppState.currentState === 'active' || AppState.currentState === 'unknown') void openConnection();
}

export function stopConnectionLifecycle(): void {
  appStateSubscription?.remove();
  appStateSubscription = null;
  stopBackgroundKeepalive();
  closeConnection();
}

/**
 * For the pairing flow: pick up a freshly saved trust anchor without an app
 * restart. Callers reacting to a CHANGED trust context (unpair, a completed
 * pairing) must call actions.ts's wipeDesktopContent() first - this only
 * swaps the connection, it does not clear the previous desktop's content.
 *
 * The intent describes the CLOSE half only, not the reopen that always
 * follows - 'announce-departure' tells the OLD desktop this phone is
 * deliberately leaving it, which is exactly unpair's situation.
 */
export function reconnectNow(intent: ConnectionTeardownIntent = 'stay-silent'): void {
  // closeConnection() does not own the keepalive, so this has to. Without it a
  // ceiling timer armed by an earlier background would still be holding the OLD
  // generation, and would fire against the connection opened just below - a
  // teardown of a live foreground session five minutes later.
  //
  // This is load-bearing, not merely defensive, and the comment used to say
  // otherwise ("today's callers are all foreground taps"). They are not:
  // handleDesktopRevocation reaches here through unpairLocally, and a revoke
  // goodbye is an inbound relay frame - which is precisely the thing that DOES
  // run JS on a backgrounded phone, the same premise the keepalive ceiling's
  // rekey wake source rests on. So a revocation can arrive with the keepalive
  // live, and this line is what retires it.
  stopBackgroundKeepalive();
  closeConnection(intent);
  void openConnection();
}
