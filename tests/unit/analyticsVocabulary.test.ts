/**
 * Every value usage analytics may send (src/analytics/analyticsVocabulary.ts,
 * task #173): the closed event data, the six format-pinned values, the page
 * for every route, and the hosted-relay test. The privacy policy's promise
 * that analytics never carry content is held here, at runtime, so each guard
 * is tested with the value a careless caller would hand it.
 */
import { describe, expect, it } from 'vitest';
import { PUSH_CATEGORIES, UPLOAD_IDS_PER_REQUEST_MAX } from '@kangentic/protocol';
import {
  ANALYTICS_EVENT_NAME_LIST,
  FALLBACK_LANGUAGE,
  analyticsLanguage,
  isAnalyticsEventName,
  isAnalyticsId,
  isAppVersion,
  isBuildNumber,
  isLanguageTag,
  isOsVersion,
  isScreenSize,
  isValidEventData,
  pageFor,
  relayKindFor,
} from '@/analytics/analyticsVocabulary';
import { ROUTE_SCREEN_NAME_LIST, isLensScreenName, screenNameFromSegments } from '@/observability/reportVocabulary';

describe('the nine events', () => {
  it('names exactly the signed-off events', () => {
    expect([...ANALYTICS_EVENT_NAME_LIST].sort()).toEqual(
      [
        'app_launch',
        'first_launch',
        'paired',
        'notification_opened',
        'prompt_answered',
        'message_sent',
        'attachment_sent',
        'task_created',
        'task_moved',
      ].sort(),
    );
    expect(isAnalyticsEventName('screen_viewed')).toBe(false);
    expect(isAnalyticsEventName('constructor')).toBe(false);
  });

  it('accepts each event with exactly its data', () => {
    expect(
      isValidEventData('app_launch', { appVersion: '1.7.0', build: '28', osVersion: '26.1', paired: 'desktop', notifications: 'push-only' }),
    ).toBe(true);
    expect(isValidEventData('first_launch', {})).toBe(true);
    expect(isValidEventData('paired', { relay: 'hosted' })).toBe(true);
    expect(isValidEventData('notification_opened', {})).toBe(true);
    expect(isValidEventData('notification_opened', { category: PUSH_CATEGORIES[0] })).toBe(true);
    expect(isValidEventData('prompt_answered', { kind: 'question' })).toBe(true);
    expect(isValidEventData('message_sent', { dictated: true, attachments: 0 })).toBe(true);
    expect(isValidEventData('attachment_sent', { source: 'camera', to: 'task' })).toBe(true);
    expect(isValidEventData('task_created', {})).toBe(true);
    expect(isValidEventData('task_moved', {})).toBe(true);
  });

  it('drops an event that carries a field outside its spec, such as a task id or typed text', () => {
    expect(isValidEventData('task_created', { taskId: 'a81f0c2e' })).toBe(false);
    expect(isValidEventData('message_sent', { dictated: false, attachments: 0, text: 'fix the login bug' })).toBe(false);
    expect(isValidEventData('task_moved', { column: 'Code Review' })).toBe(false);
    // first_launch carries nothing at all: not even a version, which app_launch already sends.
    expect(isValidEventData('first_launch', { appVersion: '1.9.0' })).toBe(false);
  });

  it('drops an event whose value is outside its closed set, whatever the caller cast it to', () => {
    expect(isValidEventData('paired', { relay: 'wss://relay.example.org' })).toBe(false);
    expect(isValidEventData('prompt_answered', { kind: 'Allow Bash(rm -rf)' })).toBe(false);
    expect(isValidEventData('attachment_sent', { source: 'report.pdf', to: 'session' })).toBe(false);
    expect(isValidEventData('notification_opened', { category: 'Agent finished: fix the login bug' })).toBe(false);
    expect(isValidEventData('app_launch', { appVersion: '1.7.0', build: '28', osVersion: '26.1', paired: 'demo', notifications: 'off' })).toBe(
      false,
    );
  });

  it('drops an event missing a required field, or not an object at all', () => {
    expect(isValidEventData('paired', {})).toBe(false);
    expect(isValidEventData('message_sent', { dictated: true })).toBe(false);
    expect(isValidEventData('task_created', null)).toBe(false);
    expect(isValidEventData('task_created', [])).toBe(false);
    expect(isValidEventData('task_created', 'created')).toBe(false);
    expect(isValidEventData('not_an_event', {})).toBe(false);
  });

  it('counts attachments only as a whole number within the protocol cap', () => {
    expect(isValidEventData('message_sent', { dictated: false, attachments: UPLOAD_IDS_PER_REQUEST_MAX })).toBe(true);
    expect(isValidEventData('message_sent', { dictated: false, attachments: UPLOAD_IDS_PER_REQUEST_MAX + 1 })).toBe(false);
    expect(isValidEventData('message_sent', { dictated: false, attachments: -1 })).toBe(false);
    expect(isValidEventData('message_sent', { dictated: false, attachments: 1.5 })).toBe(false);
    expect(isValidEventData('message_sent', { dictated: 'yes', attachments: 1 })).toBe(false);
  });

  it('checks the format-pinned values inside app_launch, so text cannot ride one', () => {
    const valid = { appVersion: '1.7.0', build: '28', osVersion: '16', paired: 'none', notifications: 'foreground-service' };
    expect(isValidEventData('app_launch', valid)).toBe(true);
    expect(isValidEventData('app_launch', { ...valid, appVersion: '1.7.0 (my build)' })).toBe(false);
    expect(isValidEventData('app_launch', { ...valid, build: 'build 28' })).toBe(false);
    expect(isValidEventData('app_launch', { ...valid, osVersion: 'Pixel 11 Pro' })).toBe(false);
  });
});

describe('the format-pinned values', () => {
  it('pins each to its shape', () => {
    expect(isAppVersion('1.7.0')).toBe(true);
    expect(isAppVersion('1.7')).toBe(false);
    expect(isBuildNumber('25')).toBe(true);
    expect(isBuildNumber('25a')).toBe(false);
    expect(isOsVersion('16')).toBe(true);
    expect(isOsVersion('26.1')).toBe(true);
    expect(isOsVersion('17.5.1')).toBe(true);
    expect(isOsVersion('17.5.1.2')).toBe(false);
    expect(isScreenSize('412x915')).toBe(true);
    expect(isScreenSize('412 x 915')).toBe(false);
    expect(isLanguageTag('en-US')).toBe(true);
    expect(isLanguageTag('zh-Hant-TW')).toBe(true);
    // An extension is not part of the pinned shape; analyticsLanguage cuts it off first.
    expect(isLanguageTag('en-US-u-ca-gregory')).toBe(false);
    expect(isLanguageTag('EN')).toBe(false);
    expect(isAnalyticsId('3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c')).toBe(true);
    expect(isAnalyticsId('3F2B8C4E-9A1D-4E7F-B2C5-6D8E0F1A2B3C')).toBe(false);
    expect(isAnalyticsId('3f2b8c4e-9a1d-1e7f-b2c5-6d8e0f1a2b3c')).toBe(false);
  });

  it('sends en-US for a language outside the pinned shape', () => {
    expect(analyticsLanguage('pt-BR')).toBe('pt-BR');
    expect(analyticsLanguage('not a language')).toBe(FALLBACK_LANGUAGE);
    expect(analyticsLanguage(undefined)).toBe(FALLBACK_LANGUAGE);
  });

  it('keeps the language of a locale that carries an extension, and drops the extension', () => {
    expect(analyticsLanguage('th-TH-u-ca-buddhist')).toBe('th-TH');
    expect(analyticsLanguage('ar-EG-u-nu-arab')).toBe('ar-EG');
    expect(analyticsLanguage('en-US-x-private')).toBe('en-US');
    expect(analyticsLanguage('zh-Hant-TW')).toBe('zh-Hant-TW');
  });
});

describe('pages', () => {
  it('gives every route a page, and a distinct url', () => {
    const urls = new Set<string>();
    for (const screen of ROUTE_SCREEN_NAME_LIST) {
      const page = pageFor(screen, 'none');
      expect(page, `${screen} has no page`).not.toBeNull();
      expect(page?.title.length).toBeGreaterThan(0);
      urls.add(page?.url ?? '');
    }
    expect(urls.size).toBe(ROUTE_SCREEN_NAME_LIST.length);
  });

  it('sends the route template and the signed-off title, never a resolved path', () => {
    expect(pageFor('/', 'none')).toEqual({ url: '/', title: 'Agents' });
    expect(pageFor('/settings', 'none')).toEqual({ url: '/settings', title: 'Settings' });
    expect(pageFor('/pair', 'none')).toEqual({ url: '/pair', title: 'Pair' });
    // A resolved path is not a screen name, so it has no page and nothing is sent.
    expect(pageFor(screenNameFromSegments(['task', 'a81f0c2e-7d14-4c9b-9f6e-2b5d3c1a0e77']), 'none')).toBeNull();
    expect(pageFor('unknown', 'none')).toBeNull();
    expect(pageFor('none', 'none')).toBeNull();
  });

  it('appends the lens on the three lens screens only', () => {
    expect(pageFor('/task/[taskId]', 'chat')).toEqual({ url: '/task/[taskId]/chat', title: 'Session: Chat' });
    expect(pageFor('/command-terminal', 'terminal')).toEqual({ url: '/command-terminal/terminal', title: 'Command Terminal: Terminal' });
    expect(pageFor('/completed-task', 'summary')).toEqual({ url: '/completed-task/summary', title: 'Completed task: Summary' });
    expect(pageFor('/task/[taskId]', 'none')).toEqual({ url: '/task/[taskId]', title: 'Session' });
    expect(isLensScreenName('/settings')).toBe(false);
    expect(pageFor('/settings', 'chat')).toEqual({ url: '/settings', title: 'Settings' });
  });

  it('keeps the standalone Changes route apart from the session Changes lens', () => {
    expect(pageFor('/task/[taskId]/changes', 'none')?.url).toBe('/task/[taskId]/changes-screen');
    expect(pageFor('/task/[taskId]', 'changes')?.url).toBe('/task/[taskId]/changes');
  });
});

describe('relayKindFor', () => {
  it('calls only our relay hosted', () => {
    expect(relayKindFor('wss://relay.kangentic.com')).toBe('hosted');
    expect(relayKindFor('wss://relay.kangentic.com/')).toBe('hosted');
    expect(relayKindFor('wss://relay.kangentic.com:443/v1')).toBe('hosted');
    expect(relayKindFor('WSS://RELAY.KANGENTIC.COM')).toBe('hosted');
  });

  it('calls every other relay self-hosted, the demo and lookalikes included', () => {
    expect(relayKindFor('wss://demo.kangentic.com')).toBe('self-hosted');
    expect(relayKindFor('wss://relay.kangentic.com.example.org')).toBe('self-hosted');
    expect(relayKindFor('wss://relay.kangentic.com@example.org')).toBe('self-hosted');
    expect(relayKindFor('ws://relay.kangentic.com')).toBe('self-hosted');
    expect(relayKindFor('wss://relay.kangentic.com:8443')).toBe('self-hosted');
    expect(relayKindFor('ws://192.168.1.20:8787')).toBe('self-hosted');
  });
});
