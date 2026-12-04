import {
  isLensScreenName,
  isScreenLens,
  screenNameFromSegments,
  type LensScreenName,
  type ScreenLens,
  type ScreenName,
} from '@/observability/reportVocabulary';
import {
  analyticsLanguage,
  isAnalyticsId,
  isAppVersion,
  isScreenSize,
  isValidEventData,
  pageFor,
  type AnalyticsEventDataByName,
  type AnalyticsEventName,
  type AnalyticsPage,
} from './analyticsVocabulary';
import { buildUmamiPayload, UMAMI_QUEUE_LIMIT, type UmamiContext, type UmamiData, type UmamiSendBody } from './umamiPayload';

/**
 * Who the phone is paired with, as far as sending goes. `demo` is the reviewer
 * pairing (App Review's code, src/demo/), which is not a user, so nothing is
 * sent while it is the pairing. `none` is an unpaired phone, which is a user
 * and is counted.
 */
export type AnalyticsPairing = 'desktop' | 'none' | 'demo';

interface QueuedPayload {
  page: AnalyticsPage;
  name?: AnalyticsEventName;
  data?: UmamiData;
}

interface PagelessEvent {
  name: AnalyticsEventName;
  data: UmamiData;
}

export interface UmamiClientDependencies {
  send: (body: UmamiSendBody) => void;
  queueLimit?: number;
}

function samePage(first: AnalyticsPage | null, second: AnalyticsPage | null): boolean {
  return first !== null && second !== null && first.url === second.url && first.title === second.title;
}

/**
 * Turns screens and events into `/api/send` bodies: a page view each time the
 * screen or its lens changes (and again on returning to the foreground), and
 * each named event as it happens, on the page it happened on. A port of the
 * desktop's `UmamiClient` (kangentic `src/main/analytics/umami.ts`), with the
 * hourly page view replaced by real page views.
 *
 * IT SENDS NOTHING UNTIL ALL THREE ARE KNOWN: the context (`start`: the
 * analytics ID and the switch have been read), the pairing (`setPairing`: the
 * trust anchor has been loaded, so a demo pairing is known before anything
 * leaves), and a first page. Until then up to fifty payloads wait in order. An
 * event tracked before the first page view waits apart from them and follows
 * that view out, so every event carries a real page and a launch's first view
 * goes out ahead of its `app_launch`.
 *
 * Switched off, or paired to the demo, it drops everything waiting and sends
 * nothing; switched back on or paired elsewhere, it re-sends the current page.
 *
 * THE SCREEN AND ITS LENS ARRIVE IN NO GUARANTEED ORDER, from two reporters
 * (`src/navigation/screenTracking.tsx`), exactly as at the crash reporter's
 * door (`src/observability/reportContext.ts`, whose rules this follows): a
 * lens belongs to the screen instance that reported it and only that instance
 * clears it, and arriving on a lens screen before its lens holds that view
 * until the lens arrives or the app moves on. So either order sends one view
 * carrying the real pair.
 *
 * Every value is checked here, at runtime: event data against the closed sets
 * in `analyticsVocabulary.ts`, and the context against its pinned formats. An
 * event outside them is dropped; a context outside them stops the client for
 * the launch, because a payload without a valid `id` would count a made-up
 * visitor.
 *
 * Pure: `send` is injected, so the vitest tier holds the whole contract.
 */
export class UmamiClient {
  private context: UmamiContext | null = null;
  /** `start` was handed a context outside its formats: nothing is ever sent this launch. */
  private refused = false;
  /** The switch. Assumed on until `start` reads it, so what happens before then can wait. */
  private enabled = true;
  private pairing: AnalyticsPairing | null = null;
  private foreground = true;
  private pending: QueuedPayload[] = [];
  private pageless: PagelessEvent[] = [];
  private currentScreen: ScreenName = 'none';
  private readonly lensByScreen = new Map<LensScreenName, { lens: ScreenLens; owner: string }>();
  /** Arrived on a lens screen and still waiting for its lens. */
  private viewHeld = false;
  /** The last page a view was made for, so an unchanged page sends nothing. */
  private viewedPage: AnalyticsPage | null = null;
  private readonly queueLimit: number;

  constructor(private readonly dependencies: UmamiClientDependencies) {
    this.queueLimit = dependencies.queueLimit ?? UMAMI_QUEUE_LIMIT;
  }

  /**
   * Starts sending, with what every payload needs and the switch's setting,
   * and sends what waited. Once per launch: a second call changes nothing.
   * Returns whether the client started.
   */
  start(context: UmamiContext, enabled: boolean): boolean {
    if (this.context !== null) return true;
    if (this.refused) return false;
    if (!isAnalyticsId(context.analyticsId) || !isAppVersion(context.appVersion) || !isScreenSize(context.screen)) {
      this.refused = true;
      this.dropWaiting();
      return false;
    }
    this.context = { ...context, language: analyticsLanguage(context.language) };
    this.enabled = enabled;
    if (!enabled) this.dropWaiting();
    this.flush();
    return true;
  }

  /** The Usage analytics switch. Off drops everything waiting at once. */
  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.dropWaiting();
      return;
    }
    this.resume();
  }

  setPairing(pairing: AnalyticsPairing): void {
    if (pairing === this.pairing) return;
    const leavingDemo = this.pairing === 'demo';
    this.pairing = pairing;
    if (pairing === 'demo') {
      this.dropWaiting();
      return;
    }
    if (leavingDemo) this.resume();
    else this.flush();
  }

  /**
   * Views are made only in the foreground, and coming back re-sends the
   * current one: Umami counts a day's users from that day's page views, so a
   * day the app is opened straight back where it was left still counts.
   */
  setForeground(foreground: boolean): void {
    if (foreground === this.foreground) return;
    this.foreground = foreground;
    if (foreground && !this.viewHeld) this.emitView(this.currentPage(), true);
  }

  /** The screen now showing, from expo-router's `useSegments()`; a resolved path is not a member and sends nothing. */
  reportScreen(segments: readonly string[]): void {
    const nextScreen = screenNameFromSegments(segments);
    if (nextScreen === this.currentScreen) return;
    if (this.viewHeld) {
      // Leaving a lens screen that never said which lens it was on. Its
      // arrival still counts, so it goes out now, as it stood.
      this.viewHeld = false;
      this.emitView(pageFor(this.currentScreen, 'none'), false);
    }
    this.currentScreen = nextScreen;
    if (isLensScreenName(nextScreen) && !this.lensByScreen.has(nextScreen)) {
      this.viewHeld = true;
      return;
    }
    this.applyPage();
  }

  /** The lens a lens screen instance (`owner`, a `useId()` value) is on. */
  reportLens(screen: LensScreenName, lens: Exclude<ScreenLens, 'none'>, owner: string): void {
    // Checked at runtime whatever the type says: a cast cannot widen what leaves.
    const reportedLens: unknown = lens;
    if (!isLensScreenName(screen) || !isScreenLens(reportedLens) || reportedLens === 'none') return;
    this.lensByScreen.set(screen, { lens, owner });
    if (screen !== this.currentScreen) return;
    this.applyPage();
  }

  /**
   * Forgets a lens when the instance that reported it blurs. Only forgets: a
   * blur is not a place, and the screen that takes over reports itself.
   */
  clearLens(screen: LensScreenName, owner: string): void {
    if (this.lensByScreen.get(screen)?.owner === owner) this.lensByScreen.delete(screen);
  }

  /**
   * One named event, on the current page. Dropped whole when its data is not
   * exactly what the vocabulary allows. Before the first page view (or while a
   * lens screen's view is held) it waits for that view and follows it out.
   */
  track<Name extends AnalyticsEventName>(name: Name, data: AnalyticsEventDataByName[Name]): void {
    if (!isValidEventData(name, data)) return;
    if (this.blocked()) return;
    const cleanData: Record<string, string | number | boolean> = {};
    for (const [field, value] of Object.entries(data as Record<string, unknown>)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') cleanData[field] = value;
    }
    const page = this.viewHeld || this.viewedPage === null ? null : this.currentPage();
    if (page === null) {
      if (this.waitingCount() < this.queueLimit) this.pageless.push({ name, data: cleanData });
      return;
    }
    this.enqueue({ page, name, data: cleanData });
  }

  private effectiveLens(): ScreenLens {
    return isLensScreenName(this.currentScreen) ? (this.lensByScreen.get(this.currentScreen)?.lens ?? 'none') : 'none';
  }

  private currentPage(): AnalyticsPage | null {
    return pageFor(this.currentScreen, this.effectiveLens());
  }

  private applyPage(): void {
    this.viewHeld = false;
    this.emitView(this.currentPage(), false);
  }

  /**
   * Makes a page view, unless the page is unchanged (`force` aside, for a
   * return to the foreground or a resume), and lets any event that was waiting
   * for a page follow it.
   */
  private emitView(page: AnalyticsPage | null, force: boolean): void {
    if (page === null || !this.foreground) return;
    if (!force && samePage(page, this.viewedPage)) return;
    this.viewedPage = page;
    this.enqueue({ page });
    const waiting = this.pageless;
    this.pageless = [];
    for (const event of waiting) this.enqueue({ page, name: event.name, data: event.data });
  }

  private resume(): void {
    if (this.foreground && !this.viewHeld) this.emitView(this.currentPage(), true);
    this.flush();
  }

  /** Switched off, paired to the demo, or refused: whatever is made is dropped. */
  private blocked(): boolean {
    return this.refused || !this.enabled || this.pairing === 'demo';
  }

  private waitingCount(): number {
    return this.pending.length + this.pageless.length;
  }

  private enqueue(item: QueuedPayload): void {
    if (this.blocked()) return;
    const context = this.context;
    if (context !== null && this.pairing !== null) {
      this.sendItem(context, item);
      return;
    }
    if (this.waitingCount() < this.queueLimit) this.pending.push(item);
  }

  private flush(): void {
    const context = this.context;
    if (context === null || this.pairing === null || this.blocked()) return;
    const waiting = this.pending;
    this.pending = [];
    for (const item of waiting) this.sendItem(context, item);
  }

  private sendItem(context: UmamiContext, item: QueuedPayload): void {
    this.dependencies.send({ type: 'event', payload: buildUmamiPayload(context, item.page, item.name, item.data) });
  }

  private dropWaiting(): void {
    this.pending = [];
    this.pageless = [];
  }
}
