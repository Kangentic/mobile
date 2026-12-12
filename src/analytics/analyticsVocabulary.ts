import { PUSH_CATEGORIES, UPLOAD_IDS_PER_REQUEST_MAX, type PushCategory } from '@kangentic/protocol';
import type { AttachmentPickSource } from '@/attachments/attachmentRules';
import { isRandomUuid } from '@/lib/randomUuid';
import {
  isLensScreenName,
  type RouteScreenName,
  type ScreenLens,
  type ScreenName,
} from '@/observability/reportVocabulary';
import type { BackgroundNotificationsMode } from '@/state/settingsStore';

/**
 * Every value the app may send to our Umami server, as closed sets and pinned
 * formats (task #173, signed off 2026-12-04).
 *
 * WHY CLOSED SETS. The privacy policy promises that usage analytics never say
 * what you typed, what your agents did, or which task, project or desktop. A
 * door that passed strings through would keep that promise only while every
 * caller behaved. The door in `umamiClient.ts` checks every value here at
 * runtime instead, whatever the type system was told, and drops an event that
 * carries anything else. The same pattern holds the crash reporter's tags
 * (`src/observability/reportVocabulary.ts`, whose screen names this reuses).
 *
 * THE ONLY VALUES THAT ARE NOT A CLOSED SET are the six pinned below by
 * format: the app version, the build number, the OS version, the language,
 * the screen size and the analytics ID. Each is checked against its pattern
 * the way `isRelayDialId` pins the relay dial id, so a value carrying text
 * cannot ride one of them. `.claude/rules/usage-analytics-scope.md` lists
 * exactly these; adding one is a privacy-policy change.
 *
 * Pure: no React Native, no store at runtime (the settings import is a type).
 */

/**
 * Membership in a closed set: an OWN key of the record, never `in`, so a name
 * every object inherits (`constructor`) is not a member.
 */
function isOwnKey(record: object, candidate: unknown): boolean {
  return typeof candidate === 'string' && Object.prototype.hasOwnProperty.call(record, candidate);
}

// ---------------------------------------------------------------------------
// Pinned formats
// ---------------------------------------------------------------------------

/** `1.7.0`: the app version, sent as `appVersion` and as Umami's `tag`. */
const APP_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
/** `28`: the iOS build number or the Android versionCode. */
const BUILD_PATTERN = /^\d+$/;
/** `16`, `26.1`, `17.5.1`: the OS's own version string. */
const OS_VERSION_PATTERN = /^\d+(\.\d+){0,2}$/;
/** `en-US`, `pt-BR`, `zh-Hant-TW`: a BCP 47 tag with no extension subtags. */
const LANGUAGE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** `412x915`: the screen in points, short side first. */
const SCREEN_SIZE_PATTERN = /^\d{2,5}x\d{2,5}$/;

/** What a language tag that does not match the pattern is sent as. */
export const FALLBACK_LANGUAGE = 'en-US';

export function isAppVersion(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && APP_VERSION_PATTERN.test(candidate);
}

export function isBuildNumber(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && BUILD_PATTERN.test(candidate);
}

export function isOsVersion(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && OS_VERSION_PATTERN.test(candidate);
}

export function isLanguageTag(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && LANGUAGE_PATTERN.test(candidate);
}

export function isScreenSize(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && SCREEN_SIZE_PATTERN.test(candidate);
}

/**
 * The analytics ID: a lowercase version 4 UUID, exactly what `randomUuid()`
 * makes. The pattern lives beside the generator (src/lib/randomUuid.ts) so the
 * settings store can check a stored value without importing this module.
 */
export function isAnalyticsId(candidate: unknown): candidate is string {
  return isRandomUuid(candidate);
}

/**
 * A single-character subtag starts an extension (`-u-ca-buddhist`) or a
 * private-use part (`-x-...`). The device's locale can carry one, and only the
 * part before it is a language.
 */
const EXTENSION_START_PATTERN = /-[A-Za-z0-9](?=-|$)/;

/**
 * The language to send: the tag up to any extension when that has the pinned
 * shape (`th-TH-u-ca-buddhist` sends `th-TH`), `en-US` otherwise.
 */
export function analyticsLanguage(candidate: unknown): string {
  if (typeof candidate !== 'string') return FALLBACK_LANGUAGE;
  const extensionStart = candidate.search(EXTENSION_START_PATTERN);
  const language = extensionStart === -1 ? candidate : candidate.slice(0, extensionStart);
  return isLanguageTag(language) ? language : FALLBACK_LANGUAGE;
}

// ---------------------------------------------------------------------------
// Pages: one url and title per screen, and per lens on the three lens screens
// ---------------------------------------------------------------------------

export interface AnalyticsPage {
  url: string;
  title: string;
}

/**
 * The title of every route, from the signed-off table. A Record over the route
 * names, so a new route file is a compile error here until it has a title
 * (and `tests/unit/reportVocabulary.test.ts` already fails until it has a
 * route name).
 *
 * `url` is given only where it differs from the template. The one place it
 * does: the standalone Changes route (`app/task/[taskId]/changes.tsx`) would
 * otherwise share `/task/[taskId]/changes` with the session's Changes LENS and
 * merge with it in Umami's Pages view. Nothing navigates there today (the
 * session's lens replaced it), so the deviation from the signed-off table is
 * invisible to a person and only keeps the two apart if it comes back.
 */
const ROUTE_PAGES: Record<RouteScreenName, { title: string; url?: string }> = {
  '/': { title: 'Agents' },
  '/board': { title: 'Board' },
  '/task/[taskId]': { title: 'Session' },
  '/task/[taskId]/changes': { title: 'Changes', url: '/task/[taskId]/changes-screen' },
  '/command-terminal': { title: 'Command Terminal' },
  '/command-terminals': { title: 'Terminals' },
  '/command-terminal-actions': { title: 'Terminal actions' },
  '/completed-task': { title: 'Completed task' },
  '/create-task': { title: 'New task' },
  '/edit-task': { title: 'Edit task' },
  '/move-task': { title: 'Move task' },
  '/task-actions': { title: 'Task actions' },
  '/task-artifacts': { title: 'Artifacts' },
  '/task-issues': { title: 'Issues' },
  '/task-details': { title: 'Task details' },
  '/task-field': { title: 'Task field picker' },
  '/project-picker': { title: 'Projects' },
  '/attach-source': { title: 'Attach' },
  '/section-filter': { title: 'Show sections' },
  '/workflow': { title: 'Workflow' },
  '/workflows': { title: 'Workflows' },
  '/file-diff': { title: 'File diff' },
  '/pair': { title: 'Pair' },
  '/pair-confirm': { title: 'Confirm pairing' },
  '/settings': { title: 'Settings' },
  '/devices': { title: 'Paired desktop' },
  '/+not-found': { title: 'Not found' },
};

const LENS_TITLES: Record<Exclude<ScreenLens, 'none'>, string> = {
  terminal: 'Terminal',
  chat: 'Chat',
  changes: 'Changes',
  conversation: 'Conversation',
  summary: 'Summary',
  description: 'Description',
};

/**
 * The page a screen and its lens report as, or null for nothing to send.
 *
 * `none` (no screen rendered yet) and `unknown` (a screen outside the set,
 * which the route parity test keeps from shipping) send nothing. A lens screen
 * whose lens is `none` reports its bare template. The lens is appended to the
 * url and the title only on the three screens that own one: `/task/[taskId]/chat`,
 * "Session: Chat".
 */
export function pageFor(screen: ScreenName, lens: ScreenLens): AnalyticsPage | null {
  if (!isOwnKey(ROUTE_PAGES, screen)) return null;
  const route = ROUTE_PAGES[screen as RouteScreenName];
  const url = route.url ?? screen;
  if (lens === 'none' || !isLensScreenName(screen) || !isOwnKey(LENS_TITLES, lens)) {
    return { url, title: route.title };
  }
  return { url: `${url}/${lens}`, title: `${route.title}: ${LENS_TITLES[lens]}` };
}

// ---------------------------------------------------------------------------
// Events: nine names, each with its closed data
// ---------------------------------------------------------------------------

export type AnalyticsPairedTo = 'desktop' | 'none';
export type AnalyticsRelayKind = 'hosted' | 'self-hosted';
export type AnalyticsPromptKind = 'permission' | 'question';
/** The source sheet's rows, the same set the attachment store records, so a new row cannot ship uncounted. */
export type AnalyticsAttachmentSource = AttachmentPickSource;
export type AnalyticsAttachmentTarget = 'session' | 'task';

/** Each event's data, exactly. An event with no data takes an empty object. */
export interface AnalyticsEventDataByName {
  app_launch: {
    appVersion: string;
    build: string;
    osVersion: string;
    paired: AnalyticsPairedTo;
    notifications: BackgroundNotificationsMode;
  };
  /** Once per install, on its first launch (task #178): what the boards count as a new user. */
  first_launch: Record<string, never>;
  paired: { relay: AnalyticsRelayKind };
  notification_opened: { category?: PushCategory };
  prompt_answered: { kind: AnalyticsPromptKind };
  message_sent: { dictated: boolean; attachments: number };
  attachment_sent: { source: AnalyticsAttachmentSource; to: AnalyticsAttachmentTarget };
  task_created: Record<string, never>;
  task_moved: Record<string, never>;
}

export type AnalyticsEventName = keyof AnalyticsEventDataByName;

type ValueCheck = (candidate: unknown) => boolean;

function memberOf(record: object): ValueCheck {
  return (candidate) => isOwnKey(record, candidate);
}

function isBoolean(candidate: unknown): boolean {
  return typeof candidate === 'boolean';
}

/** A message carries at most the protocol's per-request upload cap. */
function isAttachmentCount(candidate: unknown): boolean {
  return Number.isInteger(candidate) && (candidate as number) >= 0 && (candidate as number) <= UPLOAD_IDS_PER_REQUEST_MAX;
}

const PAIRED_TO: Record<AnalyticsPairedTo, true> = { desktop: true, none: true };
const RELAY_KINDS: Record<AnalyticsRelayKind, true> = { hosted: true, 'self-hosted': true };
const PROMPT_KINDS: Record<AnalyticsPromptKind, true> = { permission: true, question: true };
const ATTACHMENT_SOURCES: Record<AnalyticsAttachmentSource, true> = { photos: true, camera: true, files: true };
const ATTACHMENT_TARGETS: Record<AnalyticsAttachmentTarget, true> = { session: true, task: true };
const NOTIFICATION_MODES: Record<BackgroundNotificationsMode, true> = {
  'foreground-service': true,
  'push-only': true,
  off: true,
};
const PUSH_CATEGORY_SET: Readonly<Record<string, true>> = Object.fromEntries(
  PUSH_CATEGORIES.map((category) => [category, true]),
);

interface FieldSpec {
  check: ValueCheck;
  optional?: true;
}

/**
 * The runtime half of `AnalyticsEventDataByName`. The `satisfies` clause makes
 * a field added to the type without a check here (or the reverse) a compile
 * error, so the two cannot drift.
 */
const EVENT_SPECS = {
  app_launch: {
    appVersion: { check: isAppVersion },
    build: { check: isBuildNumber },
    osVersion: { check: isOsVersion },
    paired: { check: memberOf(PAIRED_TO) },
    notifications: { check: memberOf(NOTIFICATION_MODES) },
  },
  first_launch: {},
  paired: { relay: { check: memberOf(RELAY_KINDS) } },
  notification_opened: { category: { check: memberOf(PUSH_CATEGORY_SET), optional: true } },
  prompt_answered: { kind: { check: memberOf(PROMPT_KINDS) } },
  message_sent: { dictated: { check: isBoolean }, attachments: { check: isAttachmentCount } },
  attachment_sent: { source: { check: memberOf(ATTACHMENT_SOURCES) }, to: { check: memberOf(ATTACHMENT_TARGETS) } },
  task_created: {},
  task_moved: {},
} as const satisfies { [Name in AnalyticsEventName]: { [Field in keyof AnalyticsEventDataByName[Name]]-?: FieldSpec } };

export const ANALYTICS_EVENT_NAME_LIST = Object.keys(EVENT_SPECS) as readonly AnalyticsEventName[];

export function isAnalyticsEventName(candidate: unknown): candidate is AnalyticsEventName {
  return isOwnKey(EVENT_SPECS, candidate);
}

/**
 * Whether `data` is exactly what `name` may carry: no field outside the spec,
 * every required field present, and every value inside its set or format.
 * Anything else and the door drops the event whole, rather than sending what
 * is left, because a caller that passed one wrong value has a bug that a
 * partial event would hide.
 */
export function isValidEventData(name: unknown, data: unknown): boolean {
  if (!isAnalyticsEventName(name)) return false;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false;
  const spec: Readonly<Record<string, FieldSpec>> = EVENT_SPECS[name];
  const values = data as Readonly<Record<string, unknown>>;
  for (const field of Object.keys(values)) {
    if (!isOwnKey(spec, field)) return false;
  }
  for (const [field, fieldSpec] of Object.entries(spec)) {
    const present = Object.prototype.hasOwnProperty.call(values, field) && values[field] !== undefined;
    if (!present) {
      if (fieldSpec.optional) continue;
      return false;
    }
    if (!fieldSpec.check(values[field])) return false;
  }
  return true;
}

/**
 * `wss://relay.kangentic.com`, optionally with its default port, followed by
 * the end or a path, query or fragment. Anchored at both ends of the host, so
 * `relay.kangentic.com.example.org` and `relay.kangentic.com@example.org` are
 * not ours.
 */
const HOSTED_RELAY_PATTERN = /^wss:\/\/relay\.kangentic\.com(?::443)?(?:[/?#]|$)/i;

/**
 * Whether a relay is ours. `hosted` only for exactly `relay.kangentic.com`;
 * every other host, including a lookalike and the demo's `demo.kangentic.com`,
 * is `self-hosted`. The address itself never leaves; only this two-value
 * answer does.
 *
 * A pattern rather than `new URL()`, for the reason `src/pairing/qr.ts` gives:
 * Hermes ships a partial URL implementation, and React Native's `hostname`
 * getter is itself a regex that does not lower-case.
 */
export function relayKindFor(relayAddress: string): AnalyticsRelayKind {
  return HOSTED_RELAY_PATTERN.test(relayAddress) ? 'hosted' : 'self-hosted';
}
