/**
 * The usage analytics door (src/analytics/analytics.ts), driven for real: the
 * real UmamiClient, payload builder and stores, with only `fetch`, React
 * Native and the native modules stubbed. Every other test mocks the door, so
 * this file is the only thing that holds what it wires together: the build
 * gate, the once-per-process start, the demo and switch gates reaching the
 * client, and a failed post never disturbing the app.
 *
 * Module state (`client`, `started`, `launchTracked`) is process-wide, so each
 * case resets the module graph and imports the door and the stores together,
 * so both sides see the same store instances.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildUmamiUserAgent } from '@/analytics/umamiPayload';

const nativeMocks = vi.hoisted(() => ({
  addEventListener: vi.fn(() => ({ remove: vi.fn() })),
}));

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: nativeMocks.addEventListener },
  Dimensions: { get: () => ({ width: 412, height: 915 }) },
  Platform: { OS: 'android', Version: 36, constants: { Release: '16' } },
}));
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '1.7.0', android: { versionCode: 25 } } },
}));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'test-when-unlocked-this-device-only',
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
}));

const ANALYTICS_ID = '3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c';
const SEND_URL = 'https://analytics.kangentic.com/api/send';

type FetchCall = [string, RequestInit];

const fetchMock = vi.fn();

function sentBodies(): { type: string; payload: Record<string, unknown> }[] {
  return (fetchMock.mock.calls as FetchCall[]).map(([, init]) => JSON.parse(String(init.body)));
}

/** A fresh module graph, with the build flags set the way a store build sets them. */
async function loadDoor(options: { flag?: boolean; dev?: boolean } = {}) {
  const { flag = true, dev = false } = options;
  vi.stubEnv('EXPO_PUBLIC_KANGENTIC_ANALYTICS', flag ? '1' : undefined);
  vi.stubGlobal('__DEV__', dev);
  vi.resetModules();
  const door = await import('@/analytics/analytics');
  const { useSettingsStore } = await import('@/state/settingsStore');
  const { useChannelStore } = await import('@/state/channelStore');
  return { door, useSettingsStore, useChannelStore };
}

type Loaded = Awaited<ReturnType<typeof loadDoor>>;

interface SeededState {
  analyticsId?: string | null;
  demo?: boolean;
  paired?: boolean;
  /** hydrate made the ID this launch on an install with nothing saved (task #178). */
  firstLaunch?: boolean;
  /** The Usage analytics switch as hydrate read it. */
  enabled?: boolean;
}

/** Settings as hydrate leaves them, and the pairing as the trust anchor check leaves it. */
function seedState(loaded: Loaded, state: SeededState = {}): void {
  const { analyticsId = ANALYTICS_ID, demo = false, paired = true, firstLaunch = false, enabled = true } = state;
  loaded.useSettingsStore.setState({ hydrated: true, analyticsId, usageAnalyticsEnabled: enabled, isFirstLaunch: firstLaunch });
  loaded.useChannelStore.getState().setPairedState(paired ? 'paired' : 'unpaired', demo);
}

function sentEventNames(): (string | undefined)[] {
  return sentBodies().map((body) => body.payload.name as string | undefined);
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true });
  nativeMocks.addEventListener.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the build gate', () => {
  it('is compiled out, and posts nothing, when the store-build flag is unset', async () => {
    const loaded = await loadDoor({ flag: false });
    seedState(loaded);

    expect(loaded.door.analyticsCompiledIn()).toBe(false);
    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    loaded.door.trackAnalyticsEvent('task_created', {});

    expect(fetchMock).not.toHaveBeenCalled();
    expect(nativeMocks.addEventListener).not.toHaveBeenCalled();
  });

  it('is compiled out on a dev client even with the flag set', async () => {
    const loaded = await loadDoor({ flag: true, dev: true });
    seedState(loaded);

    expect(loaded.door.analyticsCompiledIn()).toBe(false);
    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    loaded.door.trackAnalyticsEvent('task_created', {});

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is compiled in for the flag on a release build', async () => {
    const loaded = await loadDoor();

    expect(loaded.door.analyticsCompiledIn()).toBe(true);
  });
});

describe('a started door', () => {
  it('posts the page view and then app_launch, once, with the frozen User-Agent and the ID as Umami id', async () => {
    const loaded = await loadDoor();
    seedState(loaded);

    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = (fetchMock.mock.calls as FetchCall[])[0];
    expect(url).toBe(SEND_URL);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'User-Agent': buildUmamiUserAgent('android'),
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);

    const [pageView, launch] = sentBodies();
    expect(pageView.type).toBe('event');
    expect(pageView.payload).toMatchObject({ id: ANALYTICS_ID, url: '/', title: 'Agents', tag: '1.7.0', screen: '412x915' });
    expect(pageView.payload.name).toBeUndefined();
    expect(launch.payload).toMatchObject({
      id: ANALYTICS_ID,
      name: 'app_launch',
      data: { appVersion: '1.7.0', build: '25', osVersion: '16', paired: 'desktop', notifications: 'foreground-service' },
    });
    // The ID rides only as `id`, never inside data.
    expect(JSON.stringify(launch.payload.data)).not.toContain(ANALYTICS_ID);
  });

  it('sends app_launch once per process, however the pairing moves afterwards', async () => {
    const loaded = await loadDoor();
    seedState(loaded);
    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);

    loaded.useChannelStore.getState().setPairedState('unpaired');
    loaded.useChannelStore.getState().setPairedState('paired');
    loaded.door.reportAnalyticsScreen(['board']);

    const launches = sentBodies().filter((body) => body.payload.name === 'app_launch');
    expect(launches).toHaveLength(1);
  });

  it('adds no second set of subscriptions when started twice', async () => {
    const loaded = await loadDoor();
    seedState(loaded);

    loaded.door.startAnalytics();
    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    loaded.door.startAnalytics();

    expect(nativeMocks.addEventListener).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never posts without an analytics ID, even after screens and events', async () => {
    const loaded = await loadDoor();
    seedState(loaded, { analyticsId: null });

    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    loaded.door.trackAnalyticsEvent('task_created', {});
    loaded.useChannelStore.getState().setPairedState('paired');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(nativeMocks.addEventListener).not.toHaveBeenCalled();
  });

  it('posts nothing and sends no app_launch while the pairing is the demo', async () => {
    const loaded = await loadDoor();
    seedState(loaded, { demo: true });

    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    loaded.door.trackAnalyticsEvent('task_created', {});

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('counts an unpaired phone, which is a user', async () => {
    const loaded = await loadDoor();
    seedState(loaded, { paired: false });

    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);

    const launch = sentBodies().find((body) => body.payload.name === 'app_launch');
    expect(launch?.payload.data).toMatchObject({ paired: 'none' });
  });

  it('stops posting when the Usage analytics switch goes off, and resumes when it goes back on', async () => {
    const loaded = await loadDoor();
    seedState(loaded);
    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    loaded.useSettingsStore.setState({ usageAnalyticsEnabled: false });
    loaded.door.trackAnalyticsEvent('task_created', {});
    loaded.door.reportAnalyticsScreen(['board']);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    loaded.useSettingsStore.setState({ usageAnalyticsEnabled: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sentBodies()[2].payload).toMatchObject({ url: '/board', title: 'Board' });
  });
});

/**
 * `first_launch` (task #178): once per install, the event the boards count new
 * users by. Its once has to hold whatever the launch does next, or a Goal on it
 * would count one install twice.
 */
describe('the install\'s first launch', () => {
  it('sends first_launch once, with no data, after the first view and ahead of app_launch', async () => {
    const loaded = await loadDoor();
    seedState(loaded, { firstLaunch: true });

    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    loaded.useChannelStore.getState().setPairedState('unpaired');
    loaded.useChannelStore.getState().setPairedState('paired');
    loaded.door.reportAnalyticsScreen(['board']);
    loaded.useSettingsStore.setState({ usageAnalyticsEnabled: false });
    loaded.useSettingsStore.setState({ usageAnalyticsEnabled: true });

    expect(sentEventNames().slice(0, 3)).toEqual([undefined, 'first_launch', 'app_launch']);
    const firstLaunches = sentBodies().filter((body) => body.payload.name === 'first_launch');
    expect(firstLaunches).toHaveLength(1);
    expect(firstLaunches[0].payload).toMatchObject({ id: ANALYTICS_ID, url: '/', title: 'Agents' });
    expect(firstLaunches[0].payload.data).toBeUndefined();
  });

  it('holds first_launch for a pairing still unknown at start, then sends it once the phone reads as unpaired', async () => {
    const loaded = await loadDoor();
    // No seedState: the channel store is still 'unknown', as it is while the trust anchor loads.
    loaded.useSettingsStore.setState({ hydrated: true, analyticsId: ANALYTICS_ID, usageAnalyticsEnabled: true, isFirstLaunch: true });

    // The screen tracker reports before settings hydrate, so before start.
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    loaded.door.startAnalytics();
    expect(fetchMock).not.toHaveBeenCalled();

    loaded.useChannelStore.getState().setPairedState('unpaired');

    expect(sentEventNames()).toEqual([undefined, 'first_launch', 'app_launch']);
  });

  it('never sends first_launch on a launch that read its ID back', async () => {
    const loaded = await loadDoor();
    seedState(loaded, { firstLaunch: false });

    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);

    expect(sentEventNames()).toEqual([undefined, 'app_launch']);
  });

  it('drops first_launch for good when the switch is off at that launch, and turning it on does not send it', async () => {
    const loaded = await loadDoor();
    seedState(loaded, { firstLaunch: true, enabled: false });

    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    expect(fetchMock).not.toHaveBeenCalled();

    loaded.useSettingsStore.setState({ usageAnalyticsEnabled: true });
    loaded.door.reportAnalyticsScreen(['board']);

    // The switch coming on re-sends the current page, and that is all: the launch it missed stays missed.
    expect(sentEventNames()).toEqual([undefined, undefined]);
    expect(sentBodies().map((body) => body.payload.url)).toEqual(['/', '/board']);
  });

  it('sends no first_launch while the pairing is the demo, nor once it leaves the demo', async () => {
    const loaded = await loadDoor();
    seedState(loaded, { firstLaunch: true, demo: true });

    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    expect(fetchMock).not.toHaveBeenCalled();

    loaded.useChannelStore.getState().setPairedState('unpaired');

    expect(sentEventNames()).not.toContain('first_launch');
  });
});

describe('a post that fails', () => {
  async function startedDoor(): Promise<Loaded> {
    const loaded = await loadDoor();
    seedState(loaded);
    loaded.door.startAnalytics();
    loaded.door.reportAnalyticsScreen(['(tabs)']);
    return loaded;
  }

  it('is swallowed when fetch rejects, and the ten second abort timer is cleared', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new Error('network down'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const loaded = await startedDoor();
      expect(() => loaded.door.trackAnalyticsEvent('task_created', {})).not.toThrow();
      await vi.advanceTimersByTimeAsync(0);

      expect(fetchMock).toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('is swallowed when fetch throws synchronously, and the abort timer is cleared', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => {
      throw new Error('fetch is not available');
    });

    const loaded = await startedDoor();
    expect(() => loaded.door.trackAnalyticsEvent('task_created', {})).not.toThrow();
    expect(() => loaded.door.reportAnalyticsScreen(['board'])).not.toThrow();

    expect(fetchMock).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a request still pending after ten seconds', async () => {
    vi.useFakeTimers();
    fetchMock.mockReturnValue(new Promise(() => undefined));

    await startedDoor();
    const [, init] = (fetchMock.mock.calls as FetchCall[])[0];
    expect(init.signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(init.signal?.aborted).toBe(true);
  });
});
