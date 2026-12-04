/**
 * The `/api/send` body (src/analytics/umamiPayload.ts, task #173): the exact
 * payload, the analytics ID only as `id`, the three frozen User-Agents and the
 * server override. A User-Agent that moved with an update would count every
 * install as a new visitor, so the strings are pinned verbatim.
 */
import { describe, expect, it } from 'vitest';
import {
  UMAMI_DEFAULT_URL,
  UMAMI_MOBILE_HOSTNAME,
  UMAMI_MOBILE_WEBSITE_ID,
  buildUmamiPayload,
  buildUmamiUserAgent,
  resolveUmamiUrl,
  screenSizeFor,
} from '@/analytics/umamiPayload';

const CONTEXT = {
  analyticsId: '3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c',
  appVersion: '1.7.0',
  language: 'en-US',
  screen: '412x915',
};

describe('buildUmamiPayload', () => {
  it('builds a page view with the website, hostname, page, context and id', () => {
    expect(buildUmamiPayload(CONTEXT, { url: '/board', title: 'Board' })).toEqual({
      website: 'e19c12ef-3990-42d6-b835-98ea37a5fdec',
      hostname: 'mobile.kangentic.com',
      url: '/board',
      title: 'Board',
      language: 'en-US',
      screen: '412x915',
      tag: '1.7.0',
      id: '3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c',
    });
    expect(UMAMI_MOBILE_WEBSITE_ID).toBe('e19c12ef-3990-42d6-b835-98ea37a5fdec');
    expect(UMAMI_MOBILE_HOSTNAME).toBe('mobile.kangentic.com');
  });

  it('adds the event name and its data on the page it happened on, and never the id inside data', () => {
    const payload = buildUmamiPayload(CONTEXT, { url: '/task/[taskId]/chat', title: 'Session: Chat' }, 'message_sent', {
      dictated: true,
      attachments: 2,
    });
    expect(payload.name).toBe('message_sent');
    expect(payload.data).toEqual({ dictated: true, attachments: 2 });
    expect(payload.url).toBe('/task/[taskId]/chat');
    expect(JSON.stringify(payload.data)).not.toContain(CONTEXT.analyticsId);
  });

  it('omits empty data rather than sending an empty object', () => {
    const payload = buildUmamiPayload(CONTEXT, { url: '/create-task', title: 'New task' }, 'task_created', {});
    expect(payload.name).toBe('task_created');
    expect('data' in payload).toBe(false);
  });
});

describe('buildUmamiUserAgent', () => {
  it('returns the three frozen strings verbatim', () => {
    expect(buildUmamiUserAgent('android')).toBe(
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    );
    expect(buildUmamiUserAgent('iphone')).toBe(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    );
    expect(buildUmamiUserAgent('ipad')).toBe(
      'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    );
  });
});

describe('screenSizeFor', () => {
  it('rounds to whole points, short side first, so turning the phone changes nothing', () => {
    expect(screenSizeFor(411.6, 914.6)).toBe('412x915');
    expect(screenSizeFor(914.6, 411.6)).toBe('412x915');
  });
});

describe('resolveUmamiUrl', () => {
  it('defaults to our server and takes a trimmed override without its trailing slashes', () => {
    expect(resolveUmamiUrl(undefined)).toBe(UMAMI_DEFAULT_URL);
    expect(UMAMI_DEFAULT_URL).toBe('https://analytics.kangentic.com');
    expect(resolveUmamiUrl('   ')).toBe(UMAMI_DEFAULT_URL);
    expect(resolveUmamiUrl(' http://localhost:3999// ')).toBe('http://localhost:3999');
  });
});
