/**
 * The Board stuck on its skeleton, end to end through the real lifecycle
 * (task #194).
 *
 * The Board tab asks for a project's FULL board, and draws nothing else. That
 * "want" used to live as a Map on the connection's SubscriptionManager, and
 * the manager is rebuilt on every connection, so:
 *
 * - a Board that stayed MOUNTED across a teardown and rebuild (every iOS
 *   background, Android push-only or off mode, the five-minute keepalive
 *   ceiling) was re-subscribed at the feed projection by the new manager. That
 *   snapshot replaced the full board in the store, and the tab sat on its
 *   skeleton until the person left it and came back;
 * - a Board opened BEFORE any connection existed recorded nothing at all,
 *   through `getActiveConnection()?.`.
 *
 * The want now lives in src/state/fullBoardWants.ts, outside every connection,
 * and each manager reads it at subscribe time. Both cases below were red on
 * the unfixed code with no mutation: the read-board subscribe carried
 * `view: 'sessions'`. Mutation that reddens them now: wire
 * `isFullBoardWanted: () => false` in connectionManager.
 *
 * Harness lifted from connectionManagerTerminalWant.test.ts, the same bug one
 * verb over: a REAL Noise KK handshake over the loopback transport against
 * StubSessionInitiator, through the mock-desktop seam. runBootstrap is mocked,
 * so nothing declares the desired board set; the test does that by hand after
 * each establish, which is what the bootstrap's project list would do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppState, type AppStateStatus } from 'react-native';
import type { CapabilityRequestMessage, CapabilityResponseMessage, JsonValue, ReadBoardView } from '@kangentic/protocol';
import type { StubSessionInitiator } from '@/devsupport/stubDesktopPeer';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';
import { useSettingsStore } from '@/state/settingsStore';
import { useChannelStore } from '@/state/channelStore';
import { useBoardStore } from '@/state/boardStore';
import { waitUntil } from '../helpers/async';

const mockRunBootstrap = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock('@/connection/bootstrap', () => ({ runBootstrap: mockRunBootstrap }));

const pushRegistrationMocks = vi.hoisted(() => ({
  registerPushWithDesktop: vi.fn(async () => undefined),
  unregisterPushWithDesktop: vi.fn(async () => undefined),
  resetPushRegistrationProcessState: vi.fn(),
}));
vi.mock('@/notifications/pushRegistration', () => pushRegistrationMocks);

vi.mock('@notifee/react-native', () => ({
  default: {
    displayNotification: vi.fn(async () => 'notification-id'),
    registerForegroundService: vi.fn(),
    stopForegroundService: vi.fn(async () => undefined),
    createChannels: vi.fn(async () => undefined),
    requestPermission: vi.fn(async () => ({ authorizationStatus: 1 })),
    getNotificationSettings: vi.fn(async () => ({ authorizationStatus: 1 })),
    openNotificationSettings: vi.fn(async () => undefined),
  },
  AndroidForegroundServiceType: { FOREGROUND_SERVICE_TYPE_DATA_SYNC: 1 },
  AndroidImportance: { NONE: 0, MIN: 1, LOW: 2, DEFAULT: 3, HIGH: 4 },
  AuthorizationStatus: { NOT_DETERMINED: -1, DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2 },
}));

// See connectionManagerTerminalWant.test.ts: unmocked, the keepalive's dynamic
// import of foregroundService fails and that failure is swallowed on purpose.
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

const OPEN_PROJECT_ID = 'project-open';
const FEED_ONLY_PROJECT_ID = 'project-feed-only';

/**
 * Records every request the CURRENT stub desktop receives and answers a
 * read-board subscribe with a snapshot echoing the view it was asked for, as a
 * 0.9.0 desktop does. Anything else is refused, which the app treats as a
 * best-effort failure.
 */
function recordRequests(stub: StubSessionInitiator): CapabilityRequestMessage[] {
  const requests: CapabilityRequestMessage[] = [];
  stub.setRequestHandler((request): CapabilityResponseMessage => {
    requests.push(request);
    const payload = request.payload as { projectId?: string; action?: string; view?: ReadBoardView };
    if (request.verb === 'read-board' && payload.projectId !== undefined && payload.action !== 'unsubscribe') {
      return {
        type: 'capability-response',
        requestId: request.requestId,
        ok: true,
        payload: boardSnapshotFixture({
          projectId: payload.projectId,
          ...(payload.view !== undefined ? { view: payload.view } : {}),
        }) as unknown as JsonValue,
      };
    }
    return { type: 'capability-response', requestId: request.requestId, ok: false, error: 'not part of this test' };
  });
  return requests;
}

/** The views asked for, in order, by every subscribe of one project's board. */
function boardViewsAskedFor(requests: CapabilityRequestMessage[], projectId: string): (ReadBoardView | undefined)[] {
  return requests
    .filter((request) => request.verb === 'read-board')
    .map((request) => request.payload as { projectId?: string; action?: string; view?: ReadBoardView })
    .filter((payload) => payload.projectId === projectId && payload.action !== 'unsubscribe')
    .map((payload) => payload.view);
}

function currentStub(): StubSessionInitiator {
  const stub = mockDesktopSeam.stub as StubSessionInitiator | null;
  if (!stub) throw new Error('expected the mock desktop to have built a stub');
  return stub;
}

async function startAndEstablish(): Promise<(status: AppStateStatus) => void> {
  const { startConnectionLifecycle } = await import('@/connection/connectionManager');
  startConnectionLifecycle();
  await waitUntil(() => useChannelStore.getState().established, { label: 'session established' });
  const onAppStateChange = vi.mocked(AppState.addEventListener).mock.calls.at(-1)?.[1];
  if (!onAppStateChange) throw new Error('expected an AppState change handler to be registered');
  return onAppStateChange;
}

/** What the bootstrap's project list does: declare every project's board desired. */
async function desireBothBoards(): Promise<void> {
  const { getActiveConnection } = await import('@/connection/connectionManager');
  const connection = getActiveConnection();
  if (!connection) throw new Error('expected an active connection');
  connection.subscriptions.setDesiredBoards(new Set([FEED_ONLY_PROJECT_ID, OPEN_PROJECT_ID]));
}

function heldView(projectId: string): ReadBoardView | undefined {
  return useBoardStore.getState().boardsByProjectId[projectId]?.view;
}

describe('an open Board across a connection rebuild', () => {
  beforeEach(async () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    process.env.EXPO_PUBLIC_KANGENTIC_MOCK = '1';
    // 'off' takes the closeConnection() branch on background: the teardown
    // and rebuild this regression lives on.
    useSettingsStore.setState({ backgroundNotificationsMode: 'off', hasRequestedNotificationPermission: true, hydrated: true });
    mockRunBootstrap.mockReset();
    mockRunBootstrap.mockResolvedValue(undefined);
    mockDesktopSeam.stub = null;
    // Clears the board store and, with it, any want an earlier test recorded.
    const { wipeDesktopContent } = await import('@/connection/actions');
    wipeDesktopContent();
  });

  afterEach(async () => {
    const { stopConnectionLifecycle } = await import('@/connection/connectionManager');
    stopConnectionLifecycle();
    const { wipeDesktopContent } = await import('@/connection/actions');
    wipeDesktopContent();
    delete (globalThis as { __DEV__?: boolean }).__DEV__;
    delete process.env.EXPO_PUBLIC_KANGENTIC_MOCK;
    useSettingsStore.setState({ backgroundNotificationsMode: 'off', hasRequestedNotificationPermission: false, hydrated: false });
    useChannelStore.getState().reset();
  });

  it('keeps asking for the full board after the connection is torn down and rebuilt', async () => {
    const { getActiveConnection } = await import('@/connection/connectionManager');
    const { openProjectBoard } = await import('@/connection/actions');
    const onAppStateChange = await startAndEstablish();
    recordRequests(currentStub());
    await desireBothBoards();
    openProjectBoard(OPEN_PROJECT_ID);
    await waitUntil(() => heldView(OPEN_PROJECT_ID) === 'full', { label: 'the full board landed' });

    // Background in 'off' mode: the connection, and its manager, are gone.
    const firstStub = currentStub();
    onAppStateChange('background');
    expect(getActiveConnection()).toBeNull();

    // Foreground: a NEW connection and a NEW manager. The Board never lost
    // focus, so nothing re-ran openProjectBoard.
    onAppStateChange('active');
    await waitUntil(() => useChannelStore.getState().established && mockDesktopSeam.stub !== firstStub, {
      label: 'the rebuilt session established',
    });
    const rebuiltRequests = recordRequests(currentStub());
    await desireBothBoards();
    await waitUntil(
      () =>
        boardViewsAskedFor(rebuiltRequests, OPEN_PROJECT_ID).length > 0 &&
        boardViewsAskedFor(rebuiltRequests, FEED_ONLY_PROJECT_ID).length > 0,
      { label: 'both boards re-subscribed' },
    );

    expect(boardViewsAskedFor(rebuiltRequests, OPEN_PROJECT_ID)).toEqual(['full']);
    // Only the board somebody opened: the feed's boards stay on the small projection.
    expect(boardViewsAskedFor(rebuiltRequests, FEED_ONLY_PROJECT_ID)).toEqual(['sessions']);
    // What the person sees: BoardScreen draws its skeleton for anything but 'full'.
    await waitUntil(() => heldView(FEED_ONLY_PROJECT_ID) === 'sessions', { label: 'the rebuilt snapshots landed' });
    expect(heldView(OPEN_PROJECT_ID)).toBe('full');
  });

  it('asks for the full board for a Board opened before any connection existed', async () => {
    const { getActiveConnection } = await import('@/connection/connectionManager');
    const { openProjectBoard } = await import('@/connection/actions');
    expect(getActiveConnection()).toBeNull();
    openProjectBoard(OPEN_PROJECT_ID);

    await startAndEstablish();
    const requests = recordRequests(currentStub());
    await desireBothBoards();
    await waitUntil(() => boardViewsAskedFor(requests, OPEN_PROJECT_ID).length > 0, { label: 'first subscribe' });

    expect(boardViewsAskedFor(requests, OPEN_PROJECT_ID)).toEqual(['full']);
  });

  it('forgets every wanted board when the desktop content is wiped', async () => {
    const { openProjectBoard, wipeDesktopContent } = await import('@/connection/actions');
    openProjectBoard(OPEN_PROJECT_ID);
    wipeDesktopContent();

    await startAndEstablish();
    const requests = recordRequests(currentStub());
    await desireBothBoards();
    await waitUntil(() => boardViewsAskedFor(requests, OPEN_PROJECT_ID).length > 0, { label: 'first subscribe' });

    expect(boardViewsAskedFor(requests, OPEN_PROJECT_ID)).toEqual(['sessions']);
  });
});
