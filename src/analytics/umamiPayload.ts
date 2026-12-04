import type { AnalyticsPage } from './analyticsVocabulary';

/**
 * The `/api/send` body for Kangentic's own Umami server, ported from the
 * desktop's client (kangentic `src/main/analytics/umami.ts`, #1310) and
 * changed only where a phone is not a desktop.
 *
 * Umami is a web analytics platform, so the phone describes itself the way a
 * page would: a fixed hostname, the screen's route template as the path, a
 * browser-shaped User-Agent Umami reads the OS from, the screen size in the
 * units a browser reports, and the analytics ID as Umami's distinct `id`,
 * which is what makes Umami's visitor an install. Where the desktop puts its
 * version in the url, the phone's url is the screen, so the version rides as
 * `tag` and any panel can filter by it.
 *
 * Pure: no React Native, so the vitest tier holds the exact body.
 */

/** The Mobile app on our Umami server (kangentic-relay #26). */
export const UMAMI_MOBILE_WEBSITE_ID = 'e19c12ef-3990-42d6-b835-98ea37a5fdec';

/** The hostname every mobile payload carries; Umami keys its hostname view on it. */
export const UMAMI_MOBILE_HOSTNAME = 'mobile.kangentic.com';

export const UMAMI_DEFAULT_URL = 'https://analytics.kangentic.com';

/**
 * Payloads made before the client may send wait here, at most this many, as
 * the desktop's do. A cold start makes two or three; anything past the cap is
 * a runaway and is dropped rather than held.
 */
export const UMAMI_QUEUE_LIMIT = 50;

export type UmamiData = Readonly<Record<string, string | number | boolean>>;

export interface UmamiPayload {
  website: string;
  hostname: string;
  url: string;
  title: string;
  language: string;
  screen: string;
  tag: string;
  id: string;
  name?: string;
  data?: UmamiData;
}

export interface UmamiSendBody {
  type: 'event';
  payload: UmamiPayload;
}

/** What every payload needs and the app knows only once settings are read. */
export interface UmamiContext {
  analyticsId: string;
  appVersion: string;
  language: string;
  screen: string;
}

/**
 * The server to post to. `EXPO_PUBLIC_KANGENTIC_UMAMI_URL` replaces it so a
 * verification build can point at a local sink instead of production, as the
 * desktop's `KANGENTIC_UMAMI_URL` does (docs/developer-guide.md, "Usage
 * analytics (Umami)").
 */
export function resolveUmamiUrl(override: string | undefined): string {
  const trimmed = override?.trim();
  return (trimmed ? trimmed : UMAMI_DEFAULT_URL).replace(/\/+$/, '');
}

export type UmamiDeviceKind = 'android' | 'iphone' | 'ipad';

/**
 * A browser-shaped User-Agent, FROZEN. Umami takes the OS from the User-Agent
 * and drops one it reads as a bot, and React Native's own (okhttp on Android,
 * CFNetwork on iOS) names no OS Umami knows. Nothing in these strings moves
 * with an app or OS update, because Umami's visitor hash includes the
 * User-Agent and a string that changed with every update would count a new
 * visitor each time (the relay note on #26). The real OS version rides
 * `app_launch` instead.
 *
 * The Android one is Chrome's reduced User-Agent, whose device model is the
 * fixed `K` and whose Android version is frozen at 10. The iOS ones are
 * Safari's with the OS frozen at 18.6. Umami reads all three as the right OS,
 * and Device comes from the OS plus `screen`.
 */
const USER_AGENTS: Record<UmamiDeviceKind, string> = {
  android:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
};

export function buildUmamiUserAgent(device: UmamiDeviceKind): string {
  return USER_AGENTS[device];
}

/**
 * The screen as a browser reports it (`412x915`, in points), short side first
 * so that turning the phone does not change it.
 */
export function screenSizeFor(width: number, height: number): string {
  const shortSide = Math.round(Math.min(width, height));
  const longSide = Math.round(Math.max(width, height));
  return `${shortSide}x${longSide}`;
}

/**
 * One `/api/send` payload: a page view when `name` is absent, an event on that
 * page otherwise. The analytics ID rides as `id` and only there, which is what
 * lets the server's 13-month id swap leave no copy behind; empty data is
 * omitted rather than sent as `{}`.
 */
export function buildUmamiPayload(context: UmamiContext, page: AnalyticsPage, name?: string, data?: UmamiData): UmamiPayload {
  const payload: UmamiPayload = {
    website: UMAMI_MOBILE_WEBSITE_ID,
    hostname: UMAMI_MOBILE_HOSTNAME,
    url: page.url,
    title: page.title,
    language: context.language,
    screen: context.screen,
    tag: context.appVersion,
    id: context.analyticsId,
  };
  if (name === undefined) return payload;
  payload.name = name;
  if (data !== undefined && Object.keys(data).length > 0) payload.data = data;
  return payload;
}
