/**
 * Android channel definitions: created exactly once per boot, with the
 * importance levels the categories demand, and the category-to-channel
 * mapping the decrypt and local-notify paths share.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AndroidChannel } from '@notifee/react-native';
import { titleForAlert, titleForWaitKind } from '@/notifications/categoryCopy';
import { flushMicrotasks } from '../helpers/async';

const notifeeState = vi.hoisted(() => ({
  createChannels: vi.fn(async (_channels: unknown) => undefined),
  requestPermission: vi.fn(async () => ({ authorizationStatus: 1 })),
  getNotificationSettings: vi.fn(async () => ({ authorizationStatus: 1 })),
  openNotificationSettings: vi.fn(async () => undefined),
}));

vi.mock('@notifee/react-native', () => ({
  default: {
    createChannels: notifeeState.createChannels,
    requestPermission: notifeeState.requestPermission,
    getNotificationSettings: notifeeState.getNotificationSettings,
    openNotificationSettings: notifeeState.openNotificationSettings,
  },
  AndroidImportance: { NONE: 0, MIN: 1, LOW: 2, DEFAULT: 3, HIGH: 4 },
  AuthorizationStatus: { NOT_DETERMINED: -1, DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2 },
}));

type ChannelsModule = typeof import('@/notifications/channels');
type PermissionCacheModule = typeof import('@/notifications/permissionCache');

async function loadChannels(): Promise<ChannelsModule> {
  return import('@/notifications/channels');
}

/**
 * Must be loaded through the same resetModules generation as channels.ts, or
 * the cache read here is a different module instance from the one written to.
 */
async function loadPermissionCache(): Promise<PermissionCacheModule> {
  return import('@/notifications/permissionCache');
}

describe('notification channels', () => {
  beforeEach(() => {
    vi.resetModules();
    notifeeState.createChannels.mockClear();
    notifeeState.requestPermission.mockReset();
    notifeeState.getNotificationSettings.mockReset();
    notifeeState.openNotificationSettings.mockClear();
  });

  it('creates the five channels once, with the right importance levels', async () => {
    const channels = await loadChannels();
    await channels.createNotificationChannels();
    await channels.createNotificationChannels();

    expect(notifeeState.createChannels).toHaveBeenCalledTimes(1);
    const createdChannels = notifeeState.createChannels.mock.calls[0][0] as AndroidChannel[];
    const importanceById = Object.fromEntries(createdChannels.map((channel) => [channel.id, channel.importance]));
    expect(importanceById).toEqual({
      'needs-attention': 4,
      completions: 3,
      failures: 4,
      stalls: 3,
      connection: 2,
    });
  });

  /**
   * The keepalive's channel is what Android's notification settings list, so it
   * carries the Settings option's own name. Signed off 2026-12-01 (task #170).
   */
  it('names the keepalive channel after the Stay connected option, and says what it is for', async () => {
    const channels = await loadChannels();
    await channels.createNotificationChannels();

    const createdChannels = notifeeState.createChannels.mock.calls[0][0] as AndroidChannel[];
    const connection = createdChannels.find((channel) => channel.id === 'connection');
    expect(connection?.name).toBe('Stay connected');
    expect(connection?.description).toBe('Shown for a few minutes after you leave Kangentic, so alerts arrive right away.');
  });

  /**
   * createNotificationChannels() memoizes the IN-FLIGHT PROMISE, not a boolean
   * flipped before its own await. A boolean latch lets a second concurrent
   * caller return immediately while the real notifee.createChannels() call is
   * still running, which is exactly what backgroundPushTask.ts depends on not
   * happening (see channels.ts's createNotificationChannels doc comment).
   * Pinned here directly against the exported function, rather than only
   * through backgroundPushTask.test.ts's task-executor plumbing, so this
   * module's own tests still catch a regression to a boolean latch.
   */
  it('shares one in-flight creation across concurrent callers, and neither resolves before the real call does', async () => {
    const channels = await loadChannels();
    let releaseCreation: () => void = () => {};
    notifeeState.createChannels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseCreation = () => resolve(undefined);
        }),
    );

    let firstCallerResolved = false;
    let secondCallerResolved = false;
    const firstCaller = channels.createNotificationChannels().then(() => {
      firstCallerResolved = true;
    });
    const secondCaller = channels.createNotificationChannels().then(() => {
      secondCallerResolved = true;
    });

    await flushMicrotasks();
    expect(notifeeState.createChannels).toHaveBeenCalledTimes(1);
    expect(firstCallerResolved).toBe(false);
    expect(secondCallerResolved).toBe(false);

    releaseCreation();
    await Promise.all([firstCaller, secondCaller]);
    expect(firstCallerResolved).toBe(true);
    expect(secondCallerResolved).toBe(true);
  });

  /**
   * A REJECTED creation must clear the memo rather than latch failure for the
   * life of the process. A boolean flag that never resets on rejection turns
   * one transient notifee failure into permanent silence: the channels never
   * exist OS-side, and every later caller returns immediately believing they
   * do.
   */
  it('a rejected creation clears the memo, so a later call retries instead of failing forever', async () => {
    const channels = await loadChannels();
    notifeeState.createChannels.mockRejectedValueOnce(new Error('notifee unavailable'));

    await expect(channels.createNotificationChannels()).rejects.toThrow('notifee unavailable');
    expect(notifeeState.createChannels).toHaveBeenCalledTimes(1);

    await channels.createNotificationChannels();
    expect(notifeeState.createChannels).toHaveBeenCalledTimes(2);
  });

  it('maps push categories onto the channels', async () => {
    const channels = await loadChannels();
    expect(channels.channelIdForCategory('input-required')).toBe('needs-attention');
    expect(channels.channelIdForCategory('turn-complete')).toBe('completions');
    expect(channels.channelIdForCategory('session-failed')).toBe('failures');
    expect(channels.channelIdForCategory('plan-complete')).toBe('completions');
    expect(channels.channelIdForCategory('spawn-stalled')).toBe('stalls');
    // A completion like the other two, so no sixth channel.
    expect(channels.channelIdForCategory('workflow-complete')).toBe('completions');
  });

  it('titleForCategory names each category, shared with the local notifier', async () => {
    const channels = await loadChannels();
    expect(channels.titleForCategory('input-required')).toBe('Agent needs your input');
    // Not "Turn complete" any more: both producers settle-debounce this, so it
    // marks a session going quiet rather than each turn ending.
    expect(channels.titleForCategory('turn-complete')).toBe('Agent went idle');
    expect(channels.titleForCategory('session-failed')).toBe('Session stopped');
    expect(channels.titleForCategory('plan-complete')).toBe('Plan complete');
    expect(channels.titleForCategory('spawn-stalled')).toBe('Still preparing');
    expect(channels.titleForCategory('workflow-complete')).toBe('Workflow complete');
  });

  /**
   * Protocol 0.26.0: a wait the desktop names titles its own alert, as the
   * desktop's notification does; with no kind the category's title is the
   * fallback, and the kind never retitles any other category.
   */
  it('titles an input-required wait by its kind, and keeps the category title otherwise', () => {
    expect(titleForWaitKind('question')).toBe('Agent has a question');
    expect(titleForWaitKind('approval')).toBe('Agent needs your approval');
    expect(titleForAlert('input-required', 'question')).toBe('Agent has a question');
    expect(titleForAlert('input-required', 'approval')).toBe('Agent needs your approval');
    expect(titleForAlert('input-required', undefined)).toBe('Agent needs your input');
    expect(titleForAlert('input-required', null)).toBe('Agent needs your input');
    expect(titleForAlert('turn-complete', 'question')).toBe('Agent went idle');
  });

  it('requestNotificationPermission maps the notifee authorization status to a boolean', async () => {
    const channels = await loadChannels();
    notifeeState.requestPermission.mockResolvedValue({ authorizationStatus: 1 });
    expect(await channels.requestNotificationPermission()).toBe(true);
    notifeeState.requestPermission.mockResolvedValue({ authorizationStatus: 0 });
    expect(await channels.requestNotificationPermission()).toBe(false);
    // PROVISIONAL is iOS-only but channels.ts accepts it, so pin it rather
    // than leave the third branch of statusFromAuthorization uncovered.
    notifeeState.requestPermission.mockResolvedValue({ authorizationStatus: 2 });
    expect(await channels.requestNotificationPermission()).toBe(true);
  });

  /**
   * The cache is what the background-keepalive gate reads, and it must be read
   * SYNCHRONOUSLY: an awaited permission check in front of the foreground
   * service start is what causes ForegroundServiceDidNotStartInTimeException.
   */
  it('starts unknown, then records what the OS reported', async () => {
    const channels = await loadChannels();
    const cache = await loadPermissionCache();

    // null, not false: nothing has looked yet, and the gate must not read an
    // unread cache as a denial.
    expect(cache.notificationPermissionGranted()).toBeNull();

    notifeeState.getNotificationSettings.mockResolvedValue({ authorizationStatus: 0 });
    expect(await channels.refreshNotificationPermission()).toBe(false);
    expect(cache.notificationPermissionGranted()).toBe(false);

    notifeeState.getNotificationSettings.mockResolvedValue({ authorizationStatus: 1 });
    await channels.refreshNotificationPermission();
    expect(cache.notificationPermissionGranted()).toBe(true);
  });

  /**
   * The only recovery path once Android has stopped showing the runtime
   * prompt (after two dismissals): Settings must be able to hand the user
   * off to the OS notification settings screen for this app.
   */
  it('openSystemNotificationSettings opens the OS settings screen for this app', async () => {
    const channels = await loadChannels();

    await channels.openSystemNotificationSettings();

    expect(notifeeState.openNotificationSettings).toHaveBeenCalledTimes(1);
  });

  it('a granted request updates the cache too, not just the refresh path', async () => {
    const channels = await loadChannels();
    const cache = await loadPermissionCache();

    notifeeState.requestPermission.mockResolvedValue({ authorizationStatus: 0 });
    await channels.requestNotificationPermission();
    expect(cache.notificationPermissionGranted()).toBe(false);

    notifeeState.requestPermission.mockResolvedValue({ authorizationStatus: 1 });
    await channels.requestNotificationPermission();
    expect(cache.notificationPermissionGranted()).toBe(true);
  });

  /**
   * NOT_DETERMINED has to survive as its own state rather than collapsing into
   * denied. It is iOS-only (Android reports plain DENIED for a permission
   * nobody has requested), and two callers depend on telling them apart: the
   * prompt gate, which asks again when the OS says nobody has been asked even
   * though the persisted flag survived a reinstall, and the Settings notice,
   * which must not tell a fresh iOS user they are blocked.
   */
  it('distinguishes not-determined from denied, while both read back as not-granted', async () => {
    const channels = await loadChannels();
    const cache = await loadPermissionCache();

    notifeeState.getNotificationSettings.mockResolvedValue({ authorizationStatus: -1 });
    expect(await channels.refreshNotificationPermission()).toBe(false);
    expect(cache.notificationPermissionStatus()).toBe('not-determined');
    expect(cache.notificationPermissionGranted()).toBe(false);

    notifeeState.getNotificationSettings.mockResolvedValue({ authorizationStatus: 0 });
    await channels.refreshNotificationPermission();
    expect(cache.notificationPermissionStatus()).toBe('denied');

    // PROVISIONAL (iOS quiet delivery) is granted: notifications do arrive.
    notifeeState.getNotificationSettings.mockResolvedValue({ authorizationStatus: 2 });
    await channels.refreshNotificationPermission();
    expect(cache.notificationPermissionStatus()).toBe('granted');
  });
});
