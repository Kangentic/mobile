import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';
import Constants from 'expo-constants';
import type { LensScreenName, ScreenLens } from '@/observability/reportVocabulary';
import { useChannelStore } from '@/state/channelStore';
import { effectiveNotificationsMode, useSettingsStore } from '@/state/settingsStore';
import type { AnalyticsEventDataByName, AnalyticsEventName } from './analyticsVocabulary';
import { UmamiClient, type AnalyticsPairing } from './umamiClient';
import { buildUmamiUserAgent, resolveUmamiUrl, screenSizeFor, type UmamiDeviceKind, type UmamiSendBody } from './umamiPayload';

/**
 * Usage analytics: THE ONE DOOR (task #173, signed off 2026-12-04).
 *
 * Every page view and named event the app sends to Kangentic's own Umami
 * server goes through the exports below, and nothing else in the app may post
 * to it. Screens call `trackAnalyticsEvent`; the screen tracker calls the
 * three page wrappers; the root layout calls `startAnalytics` once settings
 * are read. What may leave is decided by `analyticsVocabulary.ts` and checked
 * in `umamiClient.ts`; this file only reads the platform and the stores and
 * posts.
 *
 * STORE BUILDS ONLY. `EXPO_PUBLIC_KANGENTIC_ANALYTICS=1` is exported by CI for
 * the Android production profile and the iOS device build alone, never for a
 * build from source, a dev client, the mock rig, a store capture, a crash-test
 * or NSE-probe run, or any emulator or simulator in CI; and `__DEV__` keeps it
 * off a dev client even then. Without it every export here returns at once and
 * no client is ever made. This is the same rule as Sentry's DSN: a fork that
 * builds the app collects nothing.
 *
 * SEPARATE FROM CRASH REPORTING, deliberately. The Usage analytics switch
 * stops this and only this; crash reports have no switch and never go here.
 * `src/pairing/`, `src/channel/`, `src/notifications/`, `src/demo/`,
 * `src/devsupport/` and `app/+native-intent.ts` may not import this module
 * (eslint.config.mjs), for the reason they may not import Sentry's: their
 * values can carry key material or attacker-controlled bytes. They pass plain
 * data out to a screen, which decides.
 *
 * FIRE AND FORGET. One HTTPS POST per payload, a ten second ceiling, and a
 * failure is dropped: nothing is retried, nothing is written to disk, and a
 * failure is never reported to Sentry.
 *
 * See .claude/rules/usage-analytics-scope.md and docs/privacy-policy.md.
 */

/** Long enough for a slow mobile network, short enough that a dead server holds nothing for long. */
const POST_TIMEOUT_MS = 10_000;

/**
 * Whether this build sends usage analytics at all. Literal
 * `process.env.EXPO_PUBLIC_*` access, so Metro inlines the value and a build
 * without it carries a constant `false`.
 */
export function analyticsCompiledIn(): boolean {
  return process.env.EXPO_PUBLIC_KANGENTIC_ANALYTICS === '1' && !__DEV__;
}

/**
 * 'inactive' (the iOS app switcher, a permission dialog) is still the app, as
 * connectionManager treats it, and so is a state not reported yet.
 */
function isForeground(status: AppStateStatus | string | null | undefined): boolean {
  return status !== 'background';
}

function deviceKind(): UmamiDeviceKind {
  if (Platform.OS === 'ios') return Platform.isPad ? 'ipad' : 'iphone';
  return 'android';
}

/** The device's language tag, or undefined; the client falls back to `en-US` for anything outside the pinned shape. */
function readLanguage(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

/** The OS's own version string: `16` on Android, `26.1` on iOS. */
function readOsVersion(): string {
  if (Platform.OS === 'android') {
    const release: unknown = (Platform.constants as { Release?: unknown }).Release;
    return typeof release === 'string' ? release : '';
  }
  return String(Platform.Version);
}

/** The iOS build number or the Android versionCode, from the embedded app config. */
function readBuildNumber(): string {
  if (Platform.OS === 'ios') return Constants.expoConfig?.ios?.buildNumber ?? '';
  const versionCode = Constants.expoConfig?.android?.versionCode;
  return versionCode === undefined ? '' : String(versionCode);
}

function readAppVersion(): string {
  return Constants.expoConfig?.version ?? '';
}

function pairingFrom(pairedState: 'unknown' | 'unpaired' | 'paired', demoPairing: boolean): AnalyticsPairing | null {
  if (pairedState === 'unknown') return null;
  if (pairedState === 'unpaired') return 'none';
  return demoPairing ? 'demo' : 'desktop';
}

/**
 * POSTs one body. Never throws and never rejects: a refused, failed or timed
 * out request is a dropped analytics event, which must never disturb the app.
 * The User-Agent is set explicitly, and React Native's networking sends it in
 * place of its own on both platforms: measured on the wire for task #173, an
 * Android release build and an iOS Release simulator build each delivered it
 * byte for byte (docs/developer-guide.md, "Usage analytics (Umami)").
 */
function postToUmami(serverUrl: string, userAgent: string, body: UmamiSendBody): void {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
  try {
    fetch(`${serverUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': userAgent },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
      .catch(() => undefined)
      .finally(() => clearTimeout(timeout));
  } catch {
    clearTimeout(timeout);
  }
}

let client: UmamiClient | null = null;
let started = false;
let launchTracked = false;

/**
 * The one client, made on first use so that screens reported before settings
 * are read are not lost (they wait in its queue). Null when the build does not
 * send analytics.
 */
function activeClient(): UmamiClient | null {
  if (!analyticsCompiledIn()) return null;
  if (client === null) {
    const serverUrl = resolveUmamiUrl(process.env.EXPO_PUBLIC_KANGENTIC_UMAMI_URL);
    const userAgent = buildUmamiUserAgent(deviceKind());
    client = new UmamiClient({ send: (body) => postToUmami(serverUrl, userAgent, body) });
    client.setForeground(isForeground(AppState.currentState));
  }
  return client;
}

/**
 * `app_launch`, once per process, when the pairing is first known: what it
 * says about the pairing has to be true, and a demo launch sends nothing.
 *
 * The once is spent even when the Usage analytics switch is off and the client
 * drops the event, deliberately: a launch made while the person had said no is
 * not sent later because they said yes afterwards. Turning the switch on sends
 * the current page instead (`UmamiClient.setEnabled`), which is what counts the
 * day.
 *
 * Its once-per-INSTALL sibling, `first_launch`, is tracked by `startAnalytics`
 * and spent the same way: dropped for good if the switch is off at that launch
 * or the pairing turns out to be the demo.
 */
function trackLaunchOnce(activeClientInstance: UmamiClient, pairing: AnalyticsPairing): void {
  if (launchTracked) return;
  launchTracked = true;
  if (pairing === 'demo') return;
  activeClientInstance.track('app_launch', {
    appVersion: readAppVersion(),
    build: readBuildNumber(),
    osVersion: readOsVersion(),
    paired: pairing,
    notifications: effectiveNotificationsMode(useSettingsStore.getState().backgroundNotificationsMode, Platform.OS),
  });
}

function applyPairing(activeClientInstance: UmamiClient): void {
  const { pairedState, demoPairing } = useChannelStore.getState();
  const pairing = pairingFrom(pairedState, demoPairing);
  if (pairing === null) return;
  activeClientInstance.setPairing(pairing);
  trackLaunchOnce(activeClientInstance, pairing);
}

/**
 * Starts sending. Called by the root layout once settings have hydrated, which
 * `runWhenFirstActive` already defers past an iOS background launch; an
 * Android headless launch (a push waking a killed app) never mounts React, so
 * it never gets here and sends nothing.
 *
 * Once per process. Without an analytics ID (a Keychain that would not read or
 * write one) the client never starts, so nothing waiting ever leaves: a
 * payload without an `id` would count a made-up visitor.
 */
export function startAnalytics(): void {
  const activeClientInstance = activeClient();
  if (activeClientInstance === null || started) return;
  started = true;
  const settings = useSettingsStore.getState();
  if (settings.analyticsId === null) return;
  const { width, height } = Dimensions.get('screen');
  const didStart = activeClientInstance.start(
    {
      analyticsId: settings.analyticsId,
      appVersion: readAppVersion(),
      language: readLanguage() ?? '',
      screen: screenSizeFor(width, height),
    },
    settings.usageAnalyticsEnabled,
  );
  if (!didStart) return;
  // The install's first launch (task #178), sent once: this function runs once
  // per process, and the next launch reads the stored ID back, so hydrate never
  // marks it again. The client holds it for the first page and the pairing, and
  // drops it for good with the switch off or the demo paired, as app_launch.
  if (settings.isFirstLaunch) activeClientInstance.track('first_launch', {});
  activeClientInstance.setForeground(isForeground(AppState.currentState));
  useSettingsStore.subscribe((state) => activeClientInstance.setEnabled(state.usageAnalyticsEnabled));
  useChannelStore.subscribe(() => applyPairing(activeClientInstance));
  AppState.addEventListener('change', (status) => activeClientInstance.setForeground(isForeground(status)));
  applyPairing(activeClientInstance);
}

/** The screen now showing, from expo-router's `useSegments()` (never the pathname). */
export function reportAnalyticsScreen(segments: readonly string[]): void {
  activeClient()?.reportScreen(segments);
}

/** The lens a lens screen instance is on; `owner` is its `useId()`. */
export function reportAnalyticsLens(screen: LensScreenName, lens: Exclude<ScreenLens, 'none'>, owner: string): void {
  activeClient()?.reportLens(screen, lens, owner);
}

export function clearAnalyticsLens(screen: LensScreenName, owner: string): void {
  activeClient()?.clearLens(screen, owner);
}

/**
 * One named event, on the screen it happened on. The data is typed per event
 * and checked again at runtime; anything outside the vocabulary drops the
 * event whole.
 */
export function trackAnalyticsEvent<Name extends AnalyticsEventName>(name: Name, data: AnalyticsEventDataByName[Name]): void {
  activeClient()?.track(name, data);
}
