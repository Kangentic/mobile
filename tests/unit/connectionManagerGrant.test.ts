/**
 * connectionManager's wiring of the per-phone capability grant (protocol
 * 0.33.0), which tests/unit/grantReconcile.test.ts cannot reach because it
 * drives watchGrant with fake effects. Here the REAL connection opens over the
 * loopback transport (the harness of connectionManagerKeepalive.test.ts and
 * connectionManagerBootstrapRetry.test.ts) and the grant moves through the real
 * board store, so what is pinned is connectionManager's own effects:
 *
 * - the push registration on an established handshake is gated on 'register-push';
 * - watchGrant's three effects (registerPush, pushLost, and the unwatch on teardown);
 * - losing 'register-push' retires an ACTIVE background keepalive, and only that;
 * - the background gate (wantsKeepalive) reads the grant;
 * - a `not-granted` refusal through the live controller reaches the store;
 * - tearing down before the grant-changed debounce fires runs no bootstrap.
 *
 * Every test is two-armed (granted vs not granted, or active vs inactive), so
 * reverting the gate it pins fails one arm. All timers are real: the
 * handshake and the dynamic imports resolve the ordinary way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppState, type AppStateStatus } from 'react-native';
import { NOT_GRANTED_ERROR_CODE, type CapabilityRequestMessage, type CapabilityResponseMessage, type CapabilityVerb } from '@kangentic/protocol';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';
import type { StubSessionInitiator } from '@/devsupport/stubDesktopPeer';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useSettingsStore } from '@/state/settingsStore';
import { setNotificationPermissionStatus } from '@/notifications/permissionCache';
import { waitUntil } from '../helpers/async';

const mockRunBootstrap = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock('@/connection/bootstrap', () => ({ runBootstrap: mockRunBootstrap }));

const pushRegistrationMocks = vi.hoisted(() => ({
  registerPushWithDesktop: vi.fn(async () => undefined),
  unregisterPushWithDesktop: vi.fn(async () => undefined),
  resetPushRegistrationProcessState: vi.fn(),
  markPushRegistrationNotGranted: vi.fn(),
}));
vi.mock('@/notifications/pushRegistration', () => pushRegistrationMocks);

const notifeeMocks = vi.hoisted(() => ({
  displayNotification: vi.fn(async () => 'notification-id'),
  registerForegroundService: vi.fn(),
  stopForegroundService: vi.fn(async () => undefined),
  createChannels: vi.fn(async () => undefined),
  requestPermission: vi.fn(async () => ({ authorizationStatus: 1 })),
  getNotificationSettings: vi.fn(async () => ({ authorizationStatus: 1 })),
  openNotificationSettings: vi.fn(async () => undefined),
}));
vi.mock('@notifee/react-native', () => ({
  default: notifeeMocks,
  AndroidForegroundServiceType: { FOREGROUND_SERVICE_TYPE_DATA_SYNC: 1 },
  AndroidImportance: { NONE: 0, MIN: 1, LOW: 2, DEFAULT: 3, HIGH: 4 },
  AuthorizationStatus: { NOT_DETERMINED: -1, DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2 },
}));

vi.mock('../../modules/foreground-service-guard', () => ({
  armForegroundServiceStopAlarm: vi.fn(),
  disarmForegroundServiceStopAlarm: vi.fn(),
  awaitForegroundServiceStopped: vi.fn(async () => true),
}));

const mockDesktopSeam = vi.hoisted(() => ({ stub: null as unknown }));

vi.mock('@/connection/mockDesktop', async () => {
  const { createLoopbackPair } = await import('@/devsupport/loopbackTransport');
  const { StubSessionInitiator: RealStubSessionInitiator } = await import('@/devsupport/stubDesktopPeer');
  const { generateX25519KeyPair } = await import('@kangentic/protocol');
  return {
    createMockDesktop: () => {
      const [phoneTransport, desktopTransport] = createLoopbackPair();
      const identity = generateX25519KeyPair();
      const desktopStatic = generateX25519KeyPair();
      const stub = new RealStubSessionInitiator(desktopTransport, {
        desktopStatic,
        phoneStaticPublicKey: identity.publicKey,
      });
      mockDesktopSeam.stub = stub;
      return {
        identity,
        desktopStaticPublicKey: desktopStatic.publicKey,
        phoneTransport,
        async start(): Promise<void> {
          await desktopTransport.connect();
          stub.beginHandshake();
        },
        dispose(): void {
          stub.dispose();
          desktopTransport.close();
        },
      };
    },
  };
});

vi.mock('@/observability/crashReporting', () => ({ reportHandledError: vi.fn() }));

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  Platform: { OS: 'android' },
}));

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
  deleteItemAsync: vi.fn(async () => undefined),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
}));

const WITH_PUSH: CapabilityVerb[] = ['read-board', 'read-stream', 'register-push'];
const WITHOUT_PUSH: CapabilityVerb[] = ['read-board', 'read-stream'];

function snapshotGranting(grantedCapabilities: CapabilityVerb[]) {
  return boardSnapshotFixture({ projectId: 'project-grant', grantedCapabilities });
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Opens a real established connection; returns the AppState handler this lifecycle registered. */
async function establish(): Promise<(status: AppStateStatus) => void> {
  const { startConnectionLifecycle } = await import('@/connection/connectionManager');
  startConnectionLifecycle();
  await waitUntil(() => useChannelStore.getState().established, { label: 'session established' });
  await waitUntil(() => mockRunBootstrap.mock.calls.length >= 1, { label: 'bootstrap ran' });
  // The dynamic imports the background path reaches, warmed on real timers.
  await import('@/notifications/foregroundService');
  await import('@/notifications/localNotifier');
  const onAppStateChange = vi.mocked(AppState.addEventListener).mock.calls.at(-1)?.[1];
  if (!onAppStateChange) throw new Error('expected an AppState change handler to be registered');
  return onAppStateChange;
}

describe('connectionManager grant wiring: push registration and keepalive', () => {
  beforeEach(() => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    process.env.EXPO_PUBLIC_KANGENTIC_MOCK = '1';
    useSettingsStore.setState({
      backgroundNotificationsMode: 'foreground-service',
      hasRequestedNotificationPermission: true,
      hydrated: true,
    });
    setNotificationPermissionStatus('granted');
    mockRunBootstrap.mockReset();
    mockRunBootstrap.mockResolvedValue(undefined);
    mockDesktopSeam.stub = null;
    pushRegistrationMocks.registerPushWithDesktop.mockClear();
    pushRegistrationMocks.markPushRegistrationNotGranted.mockClear();
    notifeeMocks.displayNotification.mockClear();
    notifeeMocks.stopForegroundService.mockClear();
    useBoardStore.getState().reset();
  });

  afterEach(async () => {
    const { stopConnectionLifecycle } = await import('@/connection/connectionManager');
    stopConnectionLifecycle();
    delete (globalThis as { __DEV__?: boolean }).__DEV__;
    delete process.env.EXPO_PUBLIC_KANGENTIC_MOCK;
    useSettingsStore.setState({
      backgroundNotificationsMode: 'off',
      hasRequestedNotificationPermission: false,
      hydrated: false,
    });
    useChannelStore.getState().reset();
    useBoardStore.getState().reset();
  });

  /**
   * Revert of the `selectIsGranted(..., 'register-push')` gate in onEstablished
   * fails the not-granted arm (registerPushWithDesktop IS called). Dropping
   * registerPushBestEffort from the granted path fails the control arm.
   */
  it('registers push on an established handshake only when register-push is granted', async () => {
    useBoardStore.setState({ grantedCapabilities: WITHOUT_PUSH });
    await establish();
    await pause(80);
    expect(pushRegistrationMocks.registerPushWithDesktop).not.toHaveBeenCalled();

    const { stopConnectionLifecycle } = await import('@/connection/connectionManager');
    stopConnectionLifecycle();
    useChannelStore.getState().reset();
    useBoardStore.setState({ grantedCapabilities: WITH_PUSH });
    await establish();
    await waitUntil(() => pushRegistrationMocks.registerPushWithDesktop.mock.calls.length === 1, {
      label: 'push registered when granted',
    });
  });

  /**
   * pushLost effect: the not-granted mark runs when register-push leaves the
   * grant. Reverting the pushLost wiring (or the watchGrant call) fails the
   * first arm; the control arm (an unrelated verb leaving) pins that the mark
   * is not made for every grant change.
   */
  it('marks push registration not granted when a snapshot drops register-push, and not for another verb', async () => {
    useBoardStore.setState({ grantedCapabilities: WITH_PUSH });
    await establish();
    await waitUntil(() => pushRegistrationMocks.registerPushWithDesktop.mock.calls.length === 1, { label: 'registered' });

    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(['read-board', 'register-push']));
    await pause(80);
    expect(pushRegistrationMocks.markPushRegistrationNotGranted).not.toHaveBeenCalled();

    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(['read-board']));
    await waitUntil(() => pushRegistrationMocks.markPushRegistrationNotGranted.mock.calls.length === 1, {
      label: 'push marked not granted',
    });
  });

  /**
   * registerPush effect on a regrant. Arm 1 (mode on): the regrant registers,
   * which fails if the effect is not wired to registerPushWithDesktop. Arm 2
   * (mode 'off'): nothing registers, which fails if registerPushBestEffort
   * loses its mode 'off' skip.
   */
  it('re-registers push on a regrant, except when notifications are turned off', async () => {
    useBoardStore.setState({ grantedCapabilities: WITHOUT_PUSH });
    await establish();
    await pause(50);
    expect(pushRegistrationMocks.registerPushWithDesktop).not.toHaveBeenCalled();

    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(WITH_PUSH));
    await waitUntil(() => pushRegistrationMocks.registerPushWithDesktop.mock.calls.length === 1, {
      label: 'registered after regrant',
    });

    const { stopConnectionLifecycle } = await import('@/connection/connectionManager');
    stopConnectionLifecycle();
    useChannelStore.getState().reset();
    pushRegistrationMocks.registerPushWithDesktop.mockClear();
    useBoardStore.getState().reset();
    useSettingsStore.setState({ backgroundNotificationsMode: 'off' });
    useBoardStore.setState({ grantedCapabilities: WITHOUT_PUSH });
    await establish();
    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(WITH_PUSH));
    await pause(80);
    expect(pushRegistrationMocks.registerPushWithDesktop).not.toHaveBeenCalled();
  });

  /**
   * Reverting `unwatchGrant()` in teardownThisAttempt fails the second arm: a
   * stopped connection would still mark the registration not granted. The
   * first arm (live connection marks) makes the second non-vacuous.
   */
  it('stops reacting to the grant once the connection is stopped', async () => {
    useBoardStore.setState({ grantedCapabilities: WITH_PUSH });
    await establish();
    const { stopConnectionLifecycle } = await import('@/connection/connectionManager');

    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(WITHOUT_PUSH));
    await waitUntil(() => pushRegistrationMocks.markPushRegistrationNotGranted.mock.calls.length === 1, {
      label: 'live connection reacts',
    });

    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(WITH_PUSH));
    await pause(30);
    pushRegistrationMocks.registerPushWithDesktop.mockClear();
    stopConnectionLifecycle();
    pushRegistrationMocks.markPushRegistrationNotGranted.mockClear();

    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(WITHOUT_PUSH));
    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(WITH_PUSH));
    await pause(80);
    expect(pushRegistrationMocks.markPushRegistrationNotGranted).not.toHaveBeenCalled();
    expect(pushRegistrationMocks.registerPushWithDesktop).not.toHaveBeenCalled();
  });

  /**
   * retireKeepaliveWithoutNotifications. Active arm: the keepalive runs in the
   * background, losing register-push stops the service and closes the
   * connection (fails if the `!backgroundKeepaliveActive` guard or the
   * stop/close calls are removed). Inactive arm: in the foreground the same
   * loss closes nothing (fails if the guard is dropped, since closeConnection
   * would then run).
   */
  it('retires an active keepalive when register-push is lost, and leaves a foreground connection alone', async () => {
    const { getActiveConnection } = await import('@/connection/connectionManager');
    useBoardStore.setState({ grantedCapabilities: WITH_PUSH });
    const onAppStateChange = await establish();

    onAppStateChange('background');
    await waitUntil(() => notifeeMocks.displayNotification.mock.calls.length === 1, { label: 'keepalive service posted' });
    expect(getActiveConnection()).not.toBeNull();
    expect(notifeeMocks.stopForegroundService).not.toHaveBeenCalled();

    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(WITHOUT_PUSH));
    await waitUntil(() => getActiveConnection() === null, { label: 'connection closed' });
    await waitUntil(() => notifeeMocks.stopForegroundService.mock.calls.length >= 1, { label: 'service stopped' });

    // Inactive arm: a foreground connection with no keepalive running.
    const { stopConnectionLifecycle } = await import('@/connection/connectionManager');
    stopConnectionLifecycle();
    useChannelStore.getState().reset();
    notifeeMocks.stopForegroundService.mockClear();
    useBoardStore.getState().reset();
    useBoardStore.setState({ grantedCapabilities: WITH_PUSH });
    await establish();
    useBoardStore.getState().applyBoardSnapshot(snapshotGranting(WITHOUT_PUSH));
    await waitUntil(() => pushRegistrationMocks.markPushRegistrationNotGranted.mock.calls.length >= 1, {
      label: 'push lost seen',
    });
    await pause(50);
    expect(getActiveConnection()).not.toBeNull();
    expect(notifeeMocks.stopForegroundService).not.toHaveBeenCalled();
  });

  /**
   * The wantsKeepalive gate: foreground-service mode on Android keeps the
   * channel in the background only with register-push. Reverting the
   * `selectIsGranted` term fails the not-granted arm (a service is posted);
   * the granted arm is the control that the harness does start one.
   */
  it('does not start the background keepalive without register-push, and does with it', async () => {
    const { getActiveConnection, stopConnectionLifecycle } = await import('@/connection/connectionManager');
    useBoardStore.setState({ grantedCapabilities: WITHOUT_PUSH });
    const onAppStateChangeWithout = await establish();
    onAppStateChangeWithout('background');
    await pause(80);
    expect(notifeeMocks.displayNotification).not.toHaveBeenCalled();
    expect(getActiveConnection()).toBeNull();

    stopConnectionLifecycle();
    useChannelStore.getState().reset();
    useBoardStore.getState().reset();
    useBoardStore.setState({ grantedCapabilities: WITH_PUSH });
    const onAppStateChangeWith = await establish();
    onAppStateChangeWith('background');
    await waitUntil(() => notifeeMocks.displayNotification.mock.calls.length === 1, { label: 'keepalive started' });
    expect(getActiveConnection()).not.toBeNull();
  });
});

describe('connectionManager grant wiring: refusals and the grant-changed debounce', () => {
  beforeEach(() => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    process.env.EXPO_PUBLIC_KANGENTIC_MOCK = '1';
    useSettingsStore.setState({ backgroundNotificationsMode: 'off' });
    mockRunBootstrap.mockReset();
    mockRunBootstrap.mockResolvedValue(undefined);
    mockDesktopSeam.stub = null;
    useBoardStore.getState().reset();
  });

  afterEach(async () => {
    const { stopConnectionLifecycle } = await import('@/connection/connectionManager');
    stopConnectionLifecycle();
    delete (globalThis as { __DEV__?: boolean }).__DEV__;
    delete process.env.EXPO_PUBLIC_KANGENTIC_MOCK;
    useChannelStore.getState().reset();
    useBoardStore.getState().reset();
  });

  /**
   * Reverting the `onNotGranted -> markNotGranted` wiring fails the first arm
   * (the verb never reaches refusedCapabilities). The second arm (a refusal
   * with another error code) fails if the mark were made for any rejection.
   */
  it('puts a verb refused not-granted through the live controller into refusedCapabilities', async () => {
    const { getActiveConnection } = await import('@/connection/connectionManager');
    await establish();
    const stub = mockDesktopSeam.stub as StubSessionInitiator;
    const connection = getActiveConnection();
    if (!connection) throw new Error('expected an active connection');

    stub.setRequestHandler((request: CapabilityRequestMessage): CapabilityResponseMessage => ({
      type: 'capability-response',
      requestId: request.requestId,
      ok: false,
      error: 'Some other failure',
    }));
    await expect(connection.controller.verbs.readProjectList()).rejects.toThrow();
    expect(useBoardStore.getState().refusedCapabilities.has('read-board')).toBe(false);

    stub.setRequestHandler((request: CapabilityRequestMessage): CapabilityResponseMessage => ({
      type: 'capability-response',
      requestId: request.requestId,
      ok: false,
      error: 'Device is not authorized for verb: read-board',
      code: NOT_GRANTED_ERROR_CODE,
    }));
    await expect(connection.controller.verbs.readProjectList()).rejects.toThrow();
    expect(useBoardStore.getState().refusedCapabilities.has('read-board')).toBe(true);
    stub.setRequestHandler(null);
  });

  /**
   * With Boards off, a grant-changed event arms the 300 ms debounce. Tearing
   * down inside it must run no bootstrap. NOTE: the timer's callback also
   * checks `controller.session.isEstablished`, which a torn-down session fails,
   * so the clearTimeout in teardownThisAttempt is defence in depth that this
   * test cannot isolate on its own; it pins the observable behaviour. The
   * control arm (no teardown) shows the debounce does run the bootstrap, which
   * makes the teardown arm non-vacuous.
   */
  it('runs no bootstrap for a grant-changed whose debounce is cut off by a teardown', async () => {
    const { stopConnectionLifecycle } = await import('@/connection/connectionManager');
    useBoardStore.setState({ grantedCapabilities: ['read-stream'] });
    await establish();
    const stub = mockDesktopSeam.stub as StubSessionInitiator;

    stub.emitEvent({ kind: 'board', projectId: 'project-one', payload: { change: 'grant-changed', ids: [] } });
    await waitUntil(() => mockRunBootstrap.mock.calls.length === 2, { label: 'control: debounce runs the bootstrap', timeoutMs: 2000 });

    stopConnectionLifecycle();
    useChannelStore.getState().reset();
    mockRunBootstrap.mockClear();
    useBoardStore.getState().reset();
    useBoardStore.setState({ grantedCapabilities: ['read-stream'] });
    await establish();
    const secondStub = mockDesktopSeam.stub as StubSessionInitiator;
    expect(mockRunBootstrap).toHaveBeenCalledTimes(1);

    secondStub.emitEvent({ kind: 'board', projectId: 'project-one', payload: { change: 'grant-changed', ids: [] } });
    // The event has landed and the 300 ms timer is pending.
    await pause(30);
    stopConnectionLifecycle();
    await pause(450);
    expect(mockRunBootstrap).toHaveBeenCalledTimes(1);
  });
});
