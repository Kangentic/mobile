import React from 'react';
import { AppState, Platform, StyleSheet, type AppStateStatus, type NativeEventSubscription, type StyleProp, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import type { BackgroundPushTaskStatus, PushRegistrationStatus } from '@/notifications';
import { SettingsScreen } from '@/screens/SettingsScreen';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useSettingsStore } from '@/state/settingsStore';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), push: mockPush }),
}));

// Drives the AppState 'active' transition NotificationPermissionNotice listens
// for. Spied on the real AppState (registered in beforeEach) rather than
// mocked as a module: react-native re-exports it lazily, so replacing the
// module leaves the component with an undefined AppState.
const appStateListeners = new Set<(nextStatus: AppStateStatus) => void>();

function emitAppState(nextStatus: AppStateStatus): void {
  for (const listener of appStateListeners) listener(nextStatus);
}

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}));

// The notifications barrel statically pulls notifee, which throws at import
// time without its native module; the screen only reads the status snapshot.
const mockOpenSystemNotificationSettings = jest.fn().mockResolvedValue(undefined);
const mockRefreshNotificationPermission = jest.fn().mockResolvedValue(true);
const mockNotificationPermissionStatus = jest
  .fn<'granted' | 'denied' | 'not-determined' | null, []>()
  .mockReturnValue('granted');
// Typed from the real exports rather than re-spelled unions: a renamed status
// should break this mock, not quietly drift from the code under test. Type-only
// imports are erased, so this does not defeat the jest.mock below.
const mockGetPushRegistrationStatus = jest.fn<PushRegistrationStatus, []>().mockReturnValue('not-connected');
const mockGetBackgroundPushTaskStatus = jest.fn<BackgroundPushTaskStatus, []>().mockReturnValue('registered');
jest.mock('@/notifications', () => ({
  getPushRegistrationStatus: () => mockGetPushRegistrationStatus(),
  // The status line observes the registration (protocol 0.33.0); a test that
  // changes the mocked status re-renders the screen itself.
  subscribePushRegistrationStatus: () => () => undefined,
  getBackgroundPushTaskStatus: () => mockGetBackgroundPushTaskStatus(),
  notificationPermissionStatus: () => mockNotificationPermissionStatus(),
  openSystemNotificationSettings: () => mockOpenSystemNotificationSettings(),
  refreshNotificationPermission: () => mockRefreshNotificationPermission(),
}));

const mockResyncPushRegistrationCategories = jest.fn().mockResolvedValue(undefined);
jest.mock('@/connection/connectionManager', () => ({
  resyncPushRegistrationCategories: () => mockResyncPushRegistrationCategories(),
}));

// Only the two crash triggers are stubbed; `crashTestEnabled` stays real so
// the visibility tests below still exercise the actual env gating. Stubbing
// matters here beyond assertion convenience: the real `crashNatively` calls
// `Sentry.nativeCrash()`, and the real `throwTestError` schedules a throw on
// a timer that would surface as an unhandled error in a later test.
// The NSE probe module reaches notifee and the push-key store, so it is stubbed
// whole; its own behaviour is covered in tests/unit/nseProbe.test.ts and
// pushKeys.test.ts. The flag is a mock rather than an env var because the
// module, not the screen, owns the env read.
const mockNseProbeEnabled = jest.fn().mockReturnValue(false);
const mockSeedNseProbe = jest.fn().mockResolvedValue({ permissionGranted: true });
const mockReadNseProbeResult = jest.fn().mockResolvedValue('Agent needs your input | NSE probe - decrypted on device');
jest.mock('@/devsupport/nseProbe', () => ({
  nseProbeEnabled: () => mockNseProbeEnabled(),
  seedNseProbe: () => mockSeedNseProbe(),
  readNseProbeResult: () => mockReadNseProbeResult(),
}));

// The connection-trace row is a measurement instrument (board task #70): it
// exists so the foreground-reconnect fix can be A/B'd in one process on one
// install, per performance-claims-are-measured.md. If its switch were wired
// to nothing, both arms of that A/B would run the identical code path and
// the run would report "no difference" - a wrong number with no visible
// symptom, since the switch still renders and animates either way. Stubbed
// whole, like nseProbe above: the module's own gating logic is covered by
// tests/unit/connectionTrace.test.ts (the OFF path every shipped build ships
// in), and unlike that module's `traceEnabled` const, jest.mock here needs no
// vi.resetModules() gymnastics.
const mockConnectionTraceEnabled = jest.fn().mockReturnValue(false);
const mockForegroundKickEnabled = jest.fn().mockReturnValue(true);
const mockSetForegroundKickEnabled = jest.fn();
const mockSubscribeForegroundKick = jest.fn((_listener: () => void) => () => undefined);
const mockKeepaliveCeilingEnabled = jest.fn().mockReturnValue(true);
const mockSetKeepaliveCeilingEnabled = jest.fn();
const mockNativeStopAlarmEnabled = jest.fn().mockReturnValue(true);
const mockSetNativeStopAlarmEnabled = jest.fn();
const mockStopSettleWaitEnabled = jest.fn().mockReturnValue(true);
const mockSetStopSettleWaitEnabled = jest.fn();
// Captures what useSyncExternalStore hands the keepalive probe subscription, so
// a test can fire the store's change notification by hand. Without it the
// subscribe stub swallowed the listener, and a switch that never re-rendered on
// a change was indistinguishable from one that did.
const mockKeepaliveProbeListeners = new Set<() => void>();
const mockSubscribeKeepaliveProbe = jest.fn((listener: () => void) => {
  mockKeepaliveProbeListeners.add(listener);
  return () => {
    mockKeepaliveProbeListeners.delete(listener);
  };
});
// The bridge-latency pair (task #109), with its listener captured for the same
// re-render check the keepalive pair gets.
const mockRetiredReceiveStreamsEnabled = jest.fn().mockReturnValue(true);
const mockSetRetiredReceiveStreamsEnabled = jest.fn();
const mockFrameLivenessEnabled = jest.fn().mockReturnValue(true);
const mockSetFrameLivenessEnabled = jest.fn();
const mockBridgeLatencyProbeListeners = new Set<() => void>();
const mockSubscribeBridgeLatencyProbe = jest.fn((listener: () => void) => {
  mockBridgeLatencyProbeListeners.add(listener);
  return () => {
    mockBridgeLatencyProbeListeners.delete(listener);
  };
});
jest.mock('@/devsupport/connectionTrace', () => ({
  connectionTraceEnabled: () => mockConnectionTraceEnabled(),
  foregroundKickEnabled: () => mockForegroundKickEnabled(),
  setForegroundKickEnabled: (enabled: boolean) => mockSetForegroundKickEnabled(enabled),
  subscribeForegroundKick: (listener: () => void) => mockSubscribeForegroundKick(listener),
  keepaliveCeilingEnabled: () => mockKeepaliveCeilingEnabled(),
  setKeepaliveCeilingEnabled: (enabled: boolean) => mockSetKeepaliveCeilingEnabled(enabled),
  nativeStopAlarmEnabled: () => mockNativeStopAlarmEnabled(),
  setNativeStopAlarmEnabled: (enabled: boolean) => mockSetNativeStopAlarmEnabled(enabled),
  stopSettleWaitEnabled: () => mockStopSettleWaitEnabled(),
  setStopSettleWaitEnabled: (enabled: boolean) => mockSetStopSettleWaitEnabled(enabled),
  subscribeKeepaliveProbe: (listener: () => void) => mockSubscribeKeepaliveProbe(listener),
  retiredReceiveStreamsEnabled: () => mockRetiredReceiveStreamsEnabled(),
  setRetiredReceiveStreamsEnabled: (enabled: boolean) => mockSetRetiredReceiveStreamsEnabled(enabled),
  frameLivenessEnabled: () => mockFrameLivenessEnabled(),
  setFrameLivenessEnabled: (enabled: boolean) => mockSetFrameLivenessEnabled(enabled),
  subscribeBridgeLatencyProbe: (listener: () => void) => mockSubscribeBridgeLatencyProbe(listener),
}));

// The Privacy section's policy link (task #173).
const mockOpenURL = jest.fn<Promise<true>, [string]>().mockResolvedValue(true);
jest.mock('expo-linking', () => ({
  openURL: (url: string) => mockOpenURL(url),
}));

const mockThrowTestError = jest.fn();
const mockCrashNatively = jest.fn();
const mockReportHandledTestError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  ...jest.requireActual('@/observability/crashReporting'),
  throwTestError: () => mockThrowTestError(),
  crashNatively: () => mockCrashNatively(),
  reportHandledTestError: () => mockReportHandledTestError(),
}));

async function renderSettings(): Promise<void> {
  await render(
    <ThemeProvider>
      <SettingsScreen />
    </ThemeProvider>,
  );
}

function setCrashTestFlag(value: string | undefined): void {
  if (value === undefined) delete process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST;
  else process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST = value;
}

describe('SettingsScreen', () => {
  const originalCrashTestFlag = process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST;

  beforeEach(() => {
    mockPush.mockClear();
    useSettingsStore.setState({
      dictationMode: 'auto-send',
      hapticsEnabled: true,
      backgroundNotificationsMode: 'foreground-service',
      // The real defaults, spawn-stalled included: "slow starts" is off unless
      // the user asks for it, and the rows below assert that shows in the UI.
      pushCategoriesEnabled: {
        'input-required': true,
        'turn-complete': true,
        'session-failed': true,
        'plan-complete': true,
        'spawn-stalled': false,
        'workflow-complete': true,
      },
      // The steady state for these tests: the app has already asked for
      // POST_NOTIFICATIONS at some point. The never-asked case is a distinct
      // branch of the blocked notice and has its own test below.
      hasRequestedNotificationPermission: true,
      usageAnalyticsEnabled: true,
      analyticsId: '3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c',
      hydrated: true,
    });
    mockOpenURL.mockClear();
    mockOpenURL.mockResolvedValue(true);
    useChannelStore.setState({ pairedState: 'paired', transportState: 'connected', established: true, relayUrl: 'ws://127.0.0.1:8080' });
    setCrashTestFlag(undefined);
    // Reset HERE, not at the end of each probe test: a failing assertion would
    // skip a trailing reset and leave the NSE section rendering for every
    // later test in the file.
    mockNseProbeEnabled.mockReturnValue(false);
    mockSeedNseProbe.mockClear();
    mockSeedNseProbe.mockResolvedValue({ permissionGranted: true });
    mockReadNseProbeResult.mockClear();
    // Same reset-in-beforeEach reasoning as mockNseProbeEnabled above: a
    // failing assertion mid-test must not leave the section rendering for
    // every later test in the file.
    mockConnectionTraceEnabled.mockReturnValue(false);
    mockForegroundKickEnabled.mockReturnValue(true);
    mockSetForegroundKickEnabled.mockClear();
    mockSubscribeForegroundKick.mockClear();
    mockKeepaliveCeilingEnabled.mockReturnValue(true);
    mockSetKeepaliveCeilingEnabled.mockClear();
    mockNativeStopAlarmEnabled.mockReturnValue(true);
    mockSetNativeStopAlarmEnabled.mockClear();
    mockStopSettleWaitEnabled.mockReturnValue(true);
    mockSetStopSettleWaitEnabled.mockClear();
    mockSubscribeKeepaliveProbe.mockClear();
    mockKeepaliveProbeListeners.clear();
    mockRetiredReceiveStreamsEnabled.mockReturnValue(true);
    mockSetRetiredReceiveStreamsEnabled.mockClear();
    mockFrameLivenessEnabled.mockReturnValue(true);
    mockSetFrameLivenessEnabled.mockClear();
    mockSubscribeBridgeLatencyProbe.mockClear();
    mockBridgeLatencyProbeListeners.clear();
    mockThrowTestError.mockClear();
    mockCrashNatively.mockClear();
    mockOpenSystemNotificationSettings.mockClear();
    mockRefreshNotificationPermission.mockClear();
    mockRefreshNotificationPermission.mockResolvedValue(true);
    mockNotificationPermissionStatus.mockReturnValue('granted');
    mockGetPushRegistrationStatus.mockReturnValue('not-connected');
    mockGetBackgroundPushTaskStatus.mockReturnValue('registered');
    appStateListeners.clear();
    // Re-installed fresh every test (idempotent over jest.spyOn), never
    // restored in afterEach: restoring here would strip every OTHER mock in
    // this file too (jest.restoreAllMocks() is global, not scoped to this
    // one spy), which the next test's own beforeEach reconfiguration would
    // mask today but is exactly the kind of setup a later test could rely on
    // without re-declaring.
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener): NativeEventSubscription => {
      const appStateListener = listener as (nextStatus: AppStateStatus) => void;
      appStateListeners.add(appStateListener);
      return { remove: () => appStateListeners.delete(appStateListener) } as unknown as NativeEventSubscription;
    });
  });

  afterEach(() => {
    setCrashTestFlag(originalCrashTestFlag);
  });

  it('renders the connection section with live status and relay', async () => {
    await renderSettings();
    expect(screen.getByTestId('settings-connection-label').props.children).toBe('Connected');
    expect(screen.getByTestId('settings-relay-url')).toBeTruthy();
  });

  it('navigates to the devices screen from the paired-devices row', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByTestId('settings-devices-row'));
    expect(mockPush).toHaveBeenCalledWith('/devices');
  });

  it('persists the background notifications mode selection', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByTestId('settings-notifications-push-only'));
    expect(useSettingsStore.getState().backgroundNotificationsMode).toBe('push-only');
  });

  /**
   * The notice is the only recovery path once the OS has stopped showing the
   * runtime prompt, so it must appear on a denial and stay out of the way
   * otherwise - a permanently-visible warning would train the user past it.
   *
   * Cross-platform NOW, which is the fix: it used to bail on
   * `Platform.OS !== 'android'`, so an iOS user whose authorization was denied
   * saw a screen full of enabled-looking toggles and nothing else. That is
   * exactly the state the bug reporter was in.
   */
  it('offers a route to system settings when the notification permission is denied', async () => {
    mockNotificationPermissionStatus.mockReturnValue('denied');
    await renderSettings();

    await fireEvent.press(screen.getByTestId('settings-open-notification-settings'));
    expect(mockOpenSystemNotificationSettings).toHaveBeenCalledTimes(1);
  });

  /**
   * The cache is seeded once at mount and otherwise never updates on its own,
   * so returning from the system settings screen (which fires AppState
   * 'active') is the only moment a grant made outside the app becomes visible
   * here. Without this listener, a user who grants the permission from system
   * settings and comes back would see "Notifications are blocked" forever,
   * with nothing left to re-check and clear it. The listener registration used
   * to be Android-gated too, so on iOS the notice could never clear.
   */
  it('clears the blocked notice once the permission reads back granted after returning to the app', async () => {
    mockNotificationPermissionStatus.mockReturnValue('denied');
    await renderSettings();

    expect(screen.getByTestId('settings-open-notification-settings')).toBeTruthy();

    mockRefreshNotificationPermission.mockResolvedValue(true);
    mockNotificationPermissionStatus.mockReturnValue('granted');
    await act(() => {
      emitAppState('active');
    });

    await waitFor(() => expect(screen.queryByTestId('settings-open-notification-settings')).toBeNull());
    expect(mockRefreshNotificationPermission).toHaveBeenCalledTimes(1);
  });

  /**
   * The notice's two conditions are asymmetric ON PURPOSE:
   * `if (status !== 'denied') return null;` then
   * `if (Platform.OS === 'android' && !hasRequestedNotificationPermission) return null;`.
   * On iOS, a denial shows the notice REGARDLESS of the persisted flag - only
   * Android additionally requires it. Every denied-status test above leaves
   * hasRequestedNotificationPermission at its beforeEach default of true, so
   * iOS's independence from that flag was never actually exercised: a
   * regression that added the flag check to iOS too would pass every existing
   * test in this file.
   */
  it('shows the blocked notice on iOS independent of the persisted flag, but keeps it hidden on Android', async () => {
    mockNotificationPermissionStatus.mockReturnValue('denied');
    useSettingsStore.setState({ hasRequestedNotificationPermission: false });
    await renderSettings();

    if (Platform.OS === 'ios') {
      expect(screen.getByTestId('settings-open-notification-settings')).toBeTruthy();
    } else {
      expect(screen.queryByTestId('settings-open-notification-settings')).toBeNull();
    }
  });

  it('hides the blocked-notifications notice when the permission is granted or unknown', async () => {
    await renderSettings();
    expect(screen.queryByTestId('settings-open-notification-settings')).toBeNull();

    // null is "nothing has looked yet", which must read as unknown rather than
    // as a denial - otherwise every cold start flashes a blocked warning.
    mockNotificationPermissionStatus.mockReturnValue(null);
    await renderSettings();
    expect(screen.queryByTestId('settings-open-notification-settings')).toBeNull();
  });

  /**
   * How each platform answers "have we asked yet?", and why the notice needs
   * two conditions rather than one. Branches on the platform because
   * jest.config.js runs this file under BOTH the ios and android projects.
   *
   * Android has no NOT_DETERMINED status - notifee reports plain DENIED, and
   * initializeNotifications seeds the cache at boot - so a never-asked install
   * looks identical to a refused one, and only the persisted flag separates
   * them. Keying the notice on the cache alone therefore told a brand-new user
   * "Notifications are blocked" before the app had ever asked them.
   *
   * iOS says so directly, which is the more trustworthy source there: Keychain
   * items survive app deletion, so the persisted flag can outlive the
   * authorization it describes.
   */
  it('does not claim notifications are blocked before the app has ever asked', async () => {
    if (Platform.OS === 'android') {
      mockNotificationPermissionStatus.mockReturnValue('denied');
      useSettingsStore.setState({ hasRequestedNotificationPermission: false });
    } else {
      mockNotificationPermissionStatus.mockReturnValue('not-determined');
      // Deliberately left TRUE: on iOS a stale flag must not be what decides
      // this, or a reinstall shows a blocked notice it has no business showing.
      useSettingsStore.setState({ hasRequestedNotificationPermission: true });
    }
    await renderSettings();

    expect(screen.queryByTestId('settings-open-notification-settings')).toBeNull();
  });

  /**
   * "Stay connected" is the Android background keepalive, and the gate that
   * starts it requires Platform.OS === 'android' - so on iOS the option is
   * inert and offering it misdescribes what the app will do.
   */
  it('offers the background-keepalive mode on Android only', async () => {
    await renderSettings();

    if (Platform.OS === 'android') {
      expect(screen.getByTestId('settings-notifications-foreground-service')).toBeTruthy();
      return;
    }

    expect(screen.queryByTestId('settings-notifications-foreground-service')).toBeNull();
    // The stored value is 'foreground-service' (set in beforeEach) and is left
    // alone; it simply reads as push-only here, which is what actually happens.
    expect(screen.getByTestId('settings-notifications-push-only').props.accessibilityState.selected).toBe(true);
    expect(useSettingsStore.getState().backgroundNotificationsMode).toBe('foreground-service');
  });

  it('flips the haptics toggle', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByTestId('settings-haptics-toggle'));
    expect(useSettingsStore.getState().hapticsEnabled).toBe(false);
  });

  /**
   * Usage analytics (task #173, signed off 2026-12-04): the switch with its
   * signed-off copy, the ID as selectable text with no button beside it (the
   * owner chose no Copy and no delete control), and the policy link.
   */
  describe('Privacy section', () => {
    it('shows the switch on by default with its signed-off label and description', async () => {
      await renderSettings();
      expect(screen.getByTestId('settings-section-privacy')).toBeTruthy();
      expect(screen.getByText('Usage analytics')).toBeTruthy();
      expect(screen.getByText("Which screens you use, never what's on them")).toBeTruthy();
      expect(screen.getByTestId('settings-usage-analytics-toggle').props.accessibilityState).toEqual(
        expect.objectContaining({ checked: true }),
      );
    });

    it('switches usage analytics off and on through the store', async () => {
      await renderSettings();
      await fireEvent.press(screen.getByTestId('settings-usage-analytics-toggle'));
      expect(useSettingsStore.getState().usageAnalyticsEnabled).toBe(false);
      await fireEvent.press(screen.getByTestId('settings-usage-analytics-toggle'));
      expect(useSettingsStore.getState().usageAnalyticsEnabled).toBe(true);
    });

    it('shows the analytics ID as selectable text under its caption, and nothing to press', async () => {
      await renderSettings();
      expect(screen.getByText('Analytics ID')).toBeTruthy();
      const idText = screen.getByTestId('settings-analytics-id');
      expect(idText.props.children).toBe('3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c');
      expect(idText.props.selectable).toBe(true);
      // Signed off as selectable text alone: no Copy button and no delete row.
      expect(screen.queryByText(/copy/i)).toBeNull();
      expect(screen.queryByText(/delete my data/i)).toBeNull();
    });

    it('hides the ID row while there is no ID', async () => {
      useSettingsStore.setState({ analyticsId: null });
      await renderSettings();
      expect(screen.queryByTestId('settings-analytics-id')).toBeNull();
      expect(screen.queryByText('Analytics ID')).toBeNull();
      expect(screen.getByTestId('settings-usage-analytics-toggle')).toBeTruthy();
    });

    it('opens the privacy policy', async () => {
      await renderSettings();
      await fireEvent.press(screen.getByTestId('settings-privacy-policy-row'));
      expect(mockOpenURL).toHaveBeenCalledWith('https://kangentic.com/privacy');
      expect(screen.queryByTestId('settings-privacy-policy-error')).toBeNull();
    });

    it('says so when the policy cannot be opened', async () => {
      mockOpenURL.mockRejectedValueOnce(new Error('no browser'));
      await renderSettings();
      await fireEvent.press(screen.getByTestId('settings-privacy-policy-row'));
      await waitFor(() => expect(screen.getByTestId('settings-privacy-policy-error')).toBeTruthy());
    });
  });

  /**
   * STRUCTURAL guard only, not proof of the native touch fix. RNTL renders
   * against Test Renderer, never a real Android SwitchCompat, so it
   * cannot reproduce the touch-swallowing this change fixes (see the comment
   * on `pointerEvents="none"` in SwitchRow) - that is on-device only. What
   * this pins is the structure the fix depends on: `pointerEvents="none"`
   * sits on the View WRAPPING the Switch, never on the Switch itself, because
   * RN does not forward the prop to the native SwitchCompat view. Reverting
   * to `pointerEvents="none"` directly on the Switch reintroduces the
   * swallowed-tap bug invisibly to every tier except a real device.
   */
  it('keeps pointerEvents="none" on the View wrapping the Switch, never on the Switch itself', async () => {
    await renderSettings();
    const row = screen.getByTestId('settings-haptics-toggle');
    // RNTL 14 has no composite-type query (UNSAFE_getByType is gone), so the
    // inner Switch is found as its native HOST, which jest-expo names per
    // platform. A role query cannot reach it on Android: its host is not an
    // accessibility element there, and SwitchRow hides it on purpose anyway.
    const switchHostType = Platform.OS === 'android' ? 'AndroidSwitch' : 'RCTSwitch';
    const [switchElement] = row.queryAll((node) => node.type === switchHostType);
    if (switchElement === undefined) {
      throw new Error(`expected a ${switchHostType} host inside the settings-haptics-toggle row`);
    }
    expect(switchElement.props.pointerEvents).toBeUndefined();

    const wrappingView = switchElement.parent;
    expect(wrappingView).not.toBeNull();
    expect(wrappingView?.type).toBe('View');
    expect(wrappingView?.props.pointerEvents).toBe('none');
  });

  it('keeps the dictation radios working', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByTestId('settings-dictation-off'));
    expect(useSettingsStore.getState().dictationMode).toBe('off');
  });

  it('toggles a push category without disturbing the others', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByTestId('settings-category-turn-complete'));
    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual({
      'input-required': true,
      'turn-complete': false,
      'session-failed': true,
      'plan-complete': true,
      'spawn-stalled': false,
      'workflow-complete': true,
    });
  });

  /** The default lands in the UI, not just the store: the row reads as off. */
  it('shows the slow-starts category switched off by default', async () => {
    await renderSettings();
    expect(screen.getByTestId('settings-category-spawn-stalled').props.accessibilityState.checked).toBe(false);
  });

  /**
   * Protocol 0.21.0's category gets its own row under "Alert me for", on by
   * default, and its switch writes the store like every other row.
   */
  it('shows a Workflow complete row, on by default, that switches the category off', async () => {
    await renderSettings();
    const row = screen.getByTestId('settings-category-workflow-complete');
    expect(row.props.accessibilityState.checked).toBe(true);
    expect(screen.getByText('Workflow complete')).toBeTruthy();
    expect(screen.getByText('When every task in a workflow reaches Done')).toBeTruthy();

    await fireEvent.press(row);
    expect(useSettingsStore.getState().pushCategoriesEnabled['workflow-complete']).toBe(false);
    expect(screen.getByTestId('settings-category-workflow-complete').props.accessibilityState.checked).toBe(false);
  });

  it('resyncs the desktop registration when a category toggle changes', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByTestId('settings-category-spawn-stalled'));
    // waitFor, not a bare `await fireEvent.press`: the resync fires after
    // setPushCategoryEnabled's awaited SecureStore write resolves, so a
    // single-microtask await couples this assertion to the exact number of
    // promise hops in the implementation and goes red on a harmless refactor.
    await waitFor(() => expect(mockResyncPushRegistrationCategories).toHaveBeenCalled());
  });

  it('round-trips a category switch off then on, on both the store and the row accessibilityState', async () => {
    await renderSettings();
    // SwitchRow's inner native Switch is presentational (pointerEvents="none",
    // hidden from the a11y tree); the wrapping Pressable owns the switch
    // role AND accessibilityState, so assert against the element carrying
    // the testID, not a nested Switch node.
    const row = screen.getByTestId('settings-category-spawn-stalled');
    expect(row.props.accessibilityState.checked).toBe(false);

    await fireEvent.press(row);
    expect(useSettingsStore.getState().pushCategoriesEnabled['spawn-stalled']).toBe(true);
    expect(screen.getByTestId('settings-category-spawn-stalled').props.accessibilityState.checked).toBe(true);

    await fireEvent.press(screen.getByTestId('settings-category-spawn-stalled'));
    expect(useSettingsStore.getState().pushCategoriesEnabled['spawn-stalled']).toBe(false);
    expect(screen.getByTestId('settings-category-spawn-stalled').props.accessibilityState.checked).toBe(false);
  });

  /**
   * Design E1 (protocol 0.33.0): without `register-push` the notification
   * controls stay in place, dimmed and inert, and the saved choice is kept (a
   * regrant restores it, and the switches read as they were saved).
   */
  describe('on a phone without register-push', () => {
    afterEach(async () => {
      await act(async () => {
        useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
      });
    });

    function opacityOf(testID: string): number | undefined {
      return (StyleSheet.flatten(screen.getByTestId(testID).props.style as StyleProp<ViewStyle>) as ViewStyle).opacity;
    }

    it('dims every mode radio, keeps the saved mode selected, and ignores a press', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream'] });
      await renderSettings();

      const selectedTestID = Platform.OS === 'android' ? 'settings-notifications-foreground-service' : 'settings-notifications-push-only';
      expect(screen.getByTestId(selectedTestID).props.accessibilityState).toEqual(expect.objectContaining({ selected: true, disabled: true }));
      expect(opacityOf(selectedTestID)).toBe(0.4);
      expect(opacityOf('settings-notifications-push-only')).toBe(0.4);

      await fireEvent.press(screen.getByTestId('settings-notifications-push-only'));
      expect(useSettingsStore.getState().backgroundNotificationsMode).toBe('foreground-service');
    });

    it('dims the Alert me for switches, keeps them as saved, and ignores a press', async () => {
      mockResyncPushRegistrationCategories.mockClear();
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream'] });
      await renderSettings();

      const stalled = screen.getByTestId('settings-category-spawn-stalled');
      expect(stalled.props.accessibilityState).toEqual(expect.objectContaining({ checked: false, disabled: true }));
      expect(opacityOf('settings-category-spawn-stalled')).toBe(0.4);
      expect(screen.getByTestId('settings-category-workflow-complete').props.accessibilityState).toEqual(
        expect.objectContaining({ checked: true, disabled: true }),
      );

      await fireEvent.press(stalled);
      expect(useSettingsStore.getState().pushCategoriesEnabled['spawn-stalled']).toBe(false);
      expect(mockResyncPushRegistrationCategories).not.toHaveBeenCalled();
    });

    it('leaves them live with register-push granted', async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'register-push'] });
      await renderSettings();

      expect(screen.getByTestId('settings-category-spawn-stalled').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
      expect(screen.getByTestId('settings-notifications-push-only').props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    });
  });

  it('hides the crash-test section by default', async () => {
    await renderSettings();
    expect(screen.queryByTestId('settings-section-crash-test')).toBeNull();
    expect(screen.queryByTestId('settings-crash-test-js')).toBeNull();
    expect(screen.queryByTestId('settings-crash-test-native')).toBeNull();
    expect(screen.queryByTestId('settings-crash-test-handled')).toBeNull();
  });

  it('reveals the crash-test rows only when EXPO_PUBLIC_KANGENTIC_CRASHTEST is "1"', async () => {
    setCrashTestFlag('1');
    await renderSettings();
    expect(screen.getByTestId('settings-section-crash-test')).toBeTruthy();
    expect(screen.getByTestId('settings-crash-test-js')).toBeTruthy();
    expect(screen.getByTestId('settings-crash-test-native')).toBeTruthy();
    expect(screen.getByTestId('settings-crash-test-handled')).toBeTruthy();
  });

  // Visibility alone would still pass with the handlers swapped, which is the
  // one mistake that makes the whole affordance lie: the row labelled "Crash
  // natively" is the only way to exercise the path a JS `beforeSend` cannot
  // filter, so wiring it to the JS throw would silently verify nothing, and
  // the handled-error row is the only way to verify the door's redaction
  // against a delivered payload.
  it('wires each crash-test row to its own trigger', async () => {
    setCrashTestFlag('1');
    await renderSettings();

    await fireEvent.press(screen.getByTestId('settings-crash-test-js'));
    expect(mockThrowTestError).toHaveBeenCalledTimes(1);
    expect(mockCrashNatively).not.toHaveBeenCalled();
    expect(mockReportHandledTestError).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('settings-crash-test-native'));
    expect(mockCrashNatively).toHaveBeenCalledTimes(1);
    expect(mockThrowTestError).toHaveBeenCalledTimes(1);
    expect(mockReportHandledTestError).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('settings-crash-test-handled'));
    expect(mockReportHandledTestError).toHaveBeenCalledTimes(1);
    expect(mockThrowTestError).toHaveBeenCalledTimes(1);
    expect(mockCrashNatively).toHaveBeenCalledTimes(1);
  });

  it('hides the NSE probe section by default', async () => {
    await renderSettings();
    expect(screen.queryByTestId('settings-section-nse-probe')).toBeNull();
    expect(screen.queryByTestId('settings-nse-probe-seed')).toBeNull();
    expect(screen.queryByTestId('settings-nse-probe-read')).toBeNull();
  });

  it('reveals the NSE probe rows only when the probe flag is on', async () => {
    mockNseProbeEnabled.mockReturnValueOnce(true);
    await renderSettings();
    expect(screen.getByTestId('settings-section-nse-probe')).toBeTruthy();
    expect(screen.getByTestId('settings-nse-probe-seed')).toBeTruthy();
    expect(screen.getByTestId('settings-nse-probe-read')).toBeTruthy();
  });

  it('seeds the probe keys and shows the outcome, including the permission answer', async () => {
    mockNseProbeEnabled.mockReturnValue(true);
    await renderSettings();

    await fireEvent.press(screen.getByTestId('settings-nse-probe-seed'));

    expect(await screen.findByTestId('settings-nse-probe-seeded')).toBeTruthy();
    expect(screen.getByText(/permission granted/)).toBeTruthy();
    expect(mockSeedNseProbe).toHaveBeenCalledTimes(1);
  });

  it('ignores a second tap while a seed is in flight, so a double tap cannot clear the seeded marker the flow waits on', async () => {
    mockNseProbeEnabled.mockReturnValue(true);
    let resolveSeed: (outcome: { permissionGranted: boolean }) => void = () => undefined;
    mockSeedNseProbe.mockImplementationOnce(
      () => new Promise<{ permissionGranted: boolean }>((resolve) => { resolveSeed = resolve; }),
    );
    await renderSettings();

    await fireEvent.press(screen.getByTestId('settings-nse-probe-seed'));
    await fireEvent.press(screen.getByTestId('settings-nse-probe-seed'));
    expect(mockSeedNseProbe).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSeed({ permissionGranted: true });
    });
    expect(await screen.findByTestId('settings-nse-probe-seeded')).toBeTruthy();

    // Released once the first seed settles: a deliberate re-seed still works.
    await act(async () => {
      await fireEvent.press(screen.getByTestId('settings-nse-probe-seed'));
    });
    expect(mockSeedNseProbe).toHaveBeenCalledTimes(2);
  });

  it('shows a seed failure by its message, so an entitlement error is readable on the screenshot', async () => {
    // The Maestro flow waits for the seeded id, so a failure is a timeout plus
    // this text in the failure screenshot: errSecMissingEntitlement reads
    // differently from a decrypt failure, which is the point.
    mockNseProbeEnabled.mockReturnValue(true);
    mockSeedNseProbe.mockRejectedValueOnce(new Error('A required entitlement is not present (errSecMissingEntitlement)'));
    await renderSettings();

    await fireEvent.press(screen.getByTestId('settings-nse-probe-seed'));

    expect(await screen.findByTestId('settings-nse-probe-seed-error')).toBeTruthy();
    expect(screen.getByText(/errSecMissingEntitlement/)).toBeTruthy();
    expect(screen.queryByTestId('settings-nse-probe-seeded')).toBeNull();
  });

  it('reads the delivered notification into the result row', async () => {
    mockNseProbeEnabled.mockReturnValue(true);
    await renderSettings();

    await fireEvent.press(screen.getByTestId('settings-nse-probe-read'));

    expect(await screen.findByTestId('settings-nse-probe-result')).toBeTruthy();
    expect(screen.getByText('Agent needs your input | NSE probe - decrypted on device')).toBeTruthy();
  });

  /**
   * Board task #70. Same gating shape as the NSE probe section above (a
   * build-time flag hides dev-only instrumentation from every shipped
   * build), pinned separately because it is a different flag with a
   * different failure mode: this one hides an A/B switch, not a diagnostic
   * button.
   *
   * Mutation seen failing: replacing the
   * `{connectionTraceEnabled() ? (...) : null}` guard around the section with
   * an unconditional render - "expected element with testID
   * settings-section-connection-trace to not exist" (it existed).
   */
  it('hides the connection-trace section by default', async () => {
    await renderSettings();
    expect(screen.queryByTestId('settings-section-connection-trace')).toBeNull();
    expect(screen.queryByTestId('settings-connection-trace-foreground-kick')).toBeNull();
    expect(screen.queryByTestId('settings-connection-trace-keepalive-ceiling')).toBeNull();
    expect(screen.queryByTestId('settings-connection-trace-native-stop-alarm')).toBeNull();
    expect(screen.queryByTestId('settings-connection-trace-stop-settle-wait')).toBeNull();
    expect(screen.queryByTestId('settings-connection-trace-retired-keys')).toBeNull();
    expect(screen.queryByTestId('settings-connection-trace-frame-liveness')).toBeNull();
  });

  /**
   * Task #109's two A/B switches: "Previous keys" (SessionManager keeps the
   * receive streams a rekey superseded) and "Frame liveness" (the foreground
   * probe counts any opened frame as proof the socket is alive). Each is the
   * only control that flips its fix's measured arm, so each must reach its
   * own setter, and each must re-render from its own getter when the store
   * notifies (the keepalive pair's re-render test below has the reasoning).
   *
   * Mutations seen failing: replacing `onValueChange={setFrameLivenessEnabled}`
   * with `onValueChange={() => {}}`, and handing the retired-keys
   * useSyncExternalStore `() => () => undefined` as its subscribe.
   */
  it('reveals the bridge-latency switches when the trace flag is on, wires each to its setter, and re-renders each from its own getter', async () => {
    mockConnectionTraceEnabled.mockReturnValue(true);
    await renderSettings();
    const readChecked = (testID: string): boolean => screen.getByTestId(testID).props.accessibilityState.checked;
    expect(readChecked('settings-connection-trace-retired-keys')).toBe(true);
    expect(readChecked('settings-connection-trace-frame-liveness')).toBe(true);

    await fireEvent.press(screen.getByTestId('settings-connection-trace-retired-keys'));
    await fireEvent.press(screen.getByTestId('settings-connection-trace-frame-liveness'));
    expect(mockSetRetiredReceiveStreamsEnabled).toHaveBeenCalledWith(false);
    expect(mockSetFrameLivenessEnabled).toHaveBeenCalledWith(false);

    const notifyListeners = async (): Promise<void> => {
      await act(() => {
        for (const listener of [...mockBridgeLatencyProbeListeners]) listener();
      });
    };
    mockRetiredReceiveStreamsEnabled.mockReturnValue(false);
    await notifyListeners();
    expect(readChecked('settings-connection-trace-retired-keys')).toBe(false);
    expect(readChecked('settings-connection-trace-frame-liveness')).toBe(true);

    mockFrameLivenessEnabled.mockReturnValue(false);
    await notifyListeners();
    expect(readChecked('settings-connection-trace-retired-keys')).toBe(false);
    expect(readChecked('settings-connection-trace-frame-liveness')).toBe(false);
  });

  /**
   * The MOBILE-3 probe switches, which set up the device A/B for the native
   * stop alarm: the JS ceiling off so only the alarm can stop the service, and
   * the alarm off for the control arm. Both are only useful if they reach their
   * setters. A switch wired to nothing still renders and animates, so only the
   * setter calls can catch that break.
   *
   * Mutation seen failing: replacing `onValueChange={setNativeStopAlarmEnabled}`
   * with `onValueChange={() => {}}` - "Expected: false / Number of calls: 0".
   */
  it('reveals the keepalive probe switches when the trace flag is on, and wires each to its setter', async () => {
    mockConnectionTraceEnabled.mockReturnValue(true);
    await renderSettings();

    const ceilingRow = screen.getByTestId('settings-connection-trace-keepalive-ceiling');
    const alarmRow = screen.getByTestId('settings-connection-trace-native-stop-alarm');
    expect(ceilingRow.props.accessibilityState.checked).toBe(true);
    expect(alarmRow.props.accessibilityState.checked).toBe(true);

    await fireEvent.press(ceilingRow);
    await fireEvent.press(alarmRow);

    expect(mockSetKeepaliveCeilingEnabled).toHaveBeenCalledWith(false);
    expect(mockSetNativeStopAlarmEnabled).toHaveBeenCalledWith(false);
  });

  /**
   * The MOBILE-J switch: the control arm of the device A/B (the developer
   * guide's resume-and-pause burst). With it off a keepalive start goes out
   * behind a STOP that has not run, which reproduced the crash on demand. It
   * has to reach its setter and re-render from its own getter (the test below
   * has the reasoning for the re-render half).
   *
   * Mutation seen failing: replacing `onValueChange={setStopSettleWaitEnabled}`
   * with `onValueChange={() => {}}` fails with "Expected: false / Number of
   * calls: 0" in both platform projects.
   */
  it('reveals the MOBILE-J switch, wires it to its setter, and re-renders it from its own getter', async () => {
    mockConnectionTraceEnabled.mockReturnValue(true);
    await renderSettings();
    const readChecked = (testID: string): boolean => screen.getByTestId(testID).props.accessibilityState.checked;
    expect(readChecked('settings-connection-trace-stop-settle-wait')).toBe(true);

    await fireEvent.press(screen.getByTestId('settings-connection-trace-stop-settle-wait'));
    expect(mockSetStopSettleWaitEnabled).toHaveBeenCalledWith(false);

    mockStopSettleWaitEnabled.mockReturnValue(false);
    await act(() => {
      for (const listener of [...mockKeepaliveProbeListeners]) listener();
    });
    expect(readChecked('settings-connection-trace-stop-settle-wait')).toBe(false);
    expect(readChecked('settings-connection-trace-native-stop-alarm')).toBe(true);
  });

  /**
   * The wiring the setter test above cannot see: that each switch RE-RENDERS
   * when the store changes. The getters are mocks held constant everywhere
   * else, so a row whose useSyncExternalStore was handed a subscribe that never
   * registers its listener still reads the right value on first paint and
   * passes every other test here. In a trace build that is a switch that flips
   * the underlying flag and stays visually where it was, which on a device
   * reads as "the switch did nothing" in the middle of an A/B.
   *
   * One getter changes at a time, and EVERY captured listener is fired inside
   * act. React runs a listener's re-render only when ITS OWN hook's snapshot
   * changed, so this pins each row to its own subscription: with the ceiling
   * row's subscribe dead, the alarm's live listener sees an unchanged snapshot
   * and schedules nothing, and the ceiling row stays stale. It also pins each
   * row to its own getter, since the other row must not move.
   *
   * Mutations seen failing, in SettingsScreen.tsx: handing both
   * useSyncExternalStore calls `() => () => undefined` in place of
   * subscribeKeepaliveProbe left the ceiling row on its first paint -
   * "expect(received).toBe(expected) // Object.is equality", Expected: false,
   * Received: true, at the first `keepalive-ceiling` assertion after the first
   * notify. Doing it to the alarm call alone passed that step and failed the
   * last assertion the same way (Expected: false, Received: true on
   * `native-stop-alarm`); doing it to the ceiling call alone failed at the
   * first step again. Both platform projects failed identically wherever both
   * were run.
   */
  it('re-renders each keepalive probe switch when the probe store notifies, reading its own getter', async () => {
    mockConnectionTraceEnabled.mockReturnValue(true);
    await renderSettings();
    const readChecked = (testID: string): boolean => screen.getByTestId(testID).props.accessibilityState.checked;
    const notifyProbeListeners = async (): Promise<void> => {
      await act(() => {
        for (const listener of [...mockKeepaliveProbeListeners]) listener();
      });
    };
    expect(readChecked('settings-connection-trace-keepalive-ceiling')).toBe(true);
    expect(readChecked('settings-connection-trace-native-stop-alarm')).toBe(true);

    mockKeepaliveCeilingEnabled.mockReturnValue(false);
    await notifyProbeListeners();

    expect(readChecked('settings-connection-trace-keepalive-ceiling')).toBe(false);
    expect(readChecked('settings-connection-trace-native-stop-alarm')).toBe(true);

    mockNativeStopAlarmEnabled.mockReturnValue(false);
    await notifyProbeListeners();

    expect(readChecked('settings-connection-trace-keepalive-ceiling')).toBe(false);
    expect(readChecked('settings-connection-trace-native-stop-alarm')).toBe(false);
  });

  /**
   * Board task #70. The switch is the only control that flips the A/B arm
   * performance-claims-are-measured.md requires for the foreground-reconnect
   * fix (RelayTransport.redialNow / connectionManager's kick and probe). If
   * `onValueChange` were wired to nothing, the switch would still render and
   * still animate on tap - `checked` comes from `foregroundKickEnabled()`,
   * a function this test holds constant - so a rendered-output assertion
   * cannot catch the break; only asserting the setter call can.
   *
   * Mutation seen failing: replacing `onValueChange={setForegroundKickEnabled}`
   * with `onValueChange={() => {}}` - "Expected: false / Number of calls: 0"
   * against `expect(mockSetForegroundKickEnabled).toHaveBeenCalledWith(false)`.
   */
  it('reveals the foreground-recovery switch when the trace flag is on, and wires it to setForegroundKickEnabled', async () => {
    mockConnectionTraceEnabled.mockReturnValue(true);
    mockForegroundKickEnabled.mockReturnValue(true);
    await renderSettings();

    expect(screen.getByTestId('settings-section-connection-trace')).toBeTruthy();
    const row = screen.getByTestId('settings-connection-trace-foreground-kick');
    expect(row.props.accessibilityState.checked).toBe(true);

    await fireEvent.press(row);

    expect(mockSetForegroundKickEnabled).toHaveBeenCalledWith(false);
  });

  /**
   * This surface was rendered but asserted NOWHERE in any tier, so a dropped
   * label or a stopped render was invisible. It is the only place the app tells
   * a user whether remote push actually works.
   */
  describe('remote push status', () => {
    it('reports the registration status while the receive task is healthy', async () => {
      mockGetPushRegistrationStatus.mockReturnValue('registered');
      mockGetBackgroundPushTaskStatus.mockReturnValue('registered');
      await renderSettings();

      expect(screen.getByTestId('settings-push-status')).toBeTruthy();
      expect(screen.getByText('Remote push: registered')).toBeTruthy();
    });

    /**
     * The two halves fail independently: the token can register with the
     * desktop perfectly while the headless task that would DISPLAY the result
     * never registered, so pushes are sent, delivered, and silently never seen.
     * "Remote push: registered" is the one label that is actively wrong there,
     * so the task status has to outrank it.
     */
    it('overrides a registered status when the receive task never registered', async () => {
      mockGetPushRegistrationStatus.mockReturnValue('registered');
      mockGetBackgroundPushTaskStatus.mockReturnValue('unavailable');
      await renderSettings();

      expect(screen.getByText('Remote push: unavailable on this device')).toBeTruthy();
      expect(screen.queryByText('Remote push: registered')).toBeNull();
    });

    /**
     * THE PAIRING THAT ACTUALLY HAPPENS. A build with no google-services.json
     * fails the token fetch AND the task registration, so these two land
     * together. The no-FCM label must survive: it names the consequence (with
     * no push, alerting genuinely stops when the background keepalive hits its
     * five-minute ceiling rather than handing off), which a generic
     * "unavailable" line does not. An unconditional override would replace the
     * good copy with the vague copy in exactly the case the good copy is for.
     */
    it('keeps the no-FCM label when both halves fail together', async () => {
      mockGetPushRegistrationStatus.mockReturnValue('unavailable-no-fcm');
      mockGetBackgroundPushTaskStatus.mockReturnValue('unavailable');
      await renderSettings();

      expect(screen.getByText('Remote push: off on this build - brief background alerts only')).toBeTruthy();
      expect(screen.queryByText('Remote push: unavailable on this device')).toBeNull();
    });

    /**
     * iOS registers the task for sealed clears only and never moves its status
     * off 'pending', so 'pending' must read as "nothing to report", not as a
     * failure.
     */
    it('leaves the registration status alone while the task status is pending', async () => {
      mockGetPushRegistrationStatus.mockReturnValue('capability-denied');
      mockGetBackgroundPushTaskStatus.mockReturnValue('pending');
      await renderSettings();

      expect(screen.getByText('Remote push: not granted by your desktop')).toBeTruthy();
    });

    /**
     * THE STEADY STATE OF EVERY WORKING iOS INSTALL, and the case that pins the
     * override's PRECISION rather than its existence. Registration succeeds
     * while the receive task stays 'pending' forever, because its status only
     * ever moves on Android.
     *
     * The case above cannot catch this: it pairs 'pending' with a registration
     * status that already fails the second half of the guard, so it passes even
     * if the task status were ignored entirely. Loosen the guard from
     * `=== 'unavailable'` to `!== 'registered'` - the obvious simplification -
     * and every other test here still passes while every working iOS user is
     * told push is broken.
     */
    it('reports a registered status on iOS, where the task stays pending forever', async () => {
      mockGetPushRegistrationStatus.mockReturnValue('registered');
      mockGetBackgroundPushTaskStatus.mockReturnValue('pending');
      await renderSettings();

      expect(screen.getByText('Remote push: registered')).toBeTruthy();
      expect(screen.queryByText('Remote push: unavailable on this device')).toBeNull();
    });
  });
});
