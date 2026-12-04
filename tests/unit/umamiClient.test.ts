/**
 * When usage analytics send, and what (src/analytics/umamiClient.ts, task
 * #173). The client is pure with `send` injected, so the whole contract is held
 * here: nothing leaves before the context, the pairing and a first page are
 * all known; the switch and the demo pairing drop everything; the screen and
 * its lens arrive in either order and make one view; views stop in the
 * background and come back on return; a context outside its formats stops the
 * client for the launch.
 */
import { describe, expect, it } from 'vitest';
import { UmamiClient } from '@/analytics/umamiClient';
import type { UmamiSendBody } from '@/analytics/umamiPayload';

const CONTEXT = {
  analyticsId: '3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c',
  appVersion: '1.7.0',
  language: 'en-US',
  screen: '412x915',
};

const AGENTS = ['(tabs)'];
const BOARD = ['(tabs)', 'board'];
const SETTINGS = ['settings'];
const SESSION = ['task', '[taskId]'];

function harness(queueLimit?: number) {
  const sent: UmamiSendBody[] = [];
  const client = new UmamiClient({ send: (body) => sent.push(body), queueLimit });
  /** Each send as `view <url>` or `<event name> <url>`, in order. */
  const summary = () => sent.map(({ payload }) => `${payload.name ?? 'view'} ${payload.url}`);
  return { client, sent, summary };
}

/** A client that may send: started, switched on and paired to a real desktop. */
function readyHarness() {
  const built = harness();
  built.client.start(CONTEXT, true);
  built.client.setPairing('desktop');
  return built;
}

describe('UmamiClient: nothing leaves until it may', () => {
  it('holds a screen reported before start and the pairing, and sends it once both are known', () => {
    const { client, summary } = harness();
    client.reportScreen(AGENTS);
    expect(summary()).toEqual([]);
    client.start(CONTEXT, true);
    expect(summary()).toEqual([]);
    client.setPairing('none');
    expect(summary()).toEqual(['view /']);
  });

  it('sends the same once the pairing is known first and start comes last', () => {
    const { client, summary } = harness();
    client.reportScreen(AGENTS);
    client.setPairing('desktop');
    expect(summary()).toEqual([]);
    client.start(CONTEXT, true);
    expect(summary()).toEqual(['view /']);
  });

  it('lets an event tracked before the first view wait for it and follow it out', () => {
    const { client, summary } = harness();
    client.start(CONTEXT, true);
    client.setPairing('none');
    client.track('app_launch', { appVersion: '1.7.0', build: '28', osVersion: '16', paired: 'none', notifications: 'push-only' });
    expect(summary()).toEqual([]);
    client.reportScreen(AGENTS);
    expect(summary()).toEqual(['view /', 'app_launch /']);
  });

  it('puts the whole context on every payload, and the analytics id only as id', () => {
    const { client, sent } = readyHarness();
    client.reportScreen(BOARD);
    client.track('task_moved', {});
    expect(sent[1].payload).toEqual({
      website: 'e19c12ef-3990-42d6-b835-98ea37a5fdec',
      hostname: 'mobile.kangentic.com',
      url: '/board',
      title: 'Board',
      language: 'en-US',
      screen: '412x915',
      tag: '1.7.0',
      id: CONTEXT.analyticsId,
      name: 'task_moved',
    });
  });

  it('holds at most the queue limit while it waits, and drops the rest', () => {
    const { client, sent } = harness(3);
    client.reportScreen(AGENTS);
    client.reportScreen(BOARD);
    client.reportScreen(SETTINGS);
    client.reportScreen(AGENTS);
    client.reportScreen(BOARD);
    client.start(CONTEXT, true);
    client.setPairing('desktop');
    expect(sent.map(({ payload }) => payload.url)).toEqual(['/', '/board', '/settings']);
  });

  it('never sends with a context outside its formats, for the rest of the launch', () => {
    const { client, sent } = harness();
    client.reportScreen(AGENTS);
    expect(client.start({ ...CONTEXT, analyticsId: 'not-a-uuid' }, true)).toBe(false);
    client.setPairing('desktop');
    client.reportScreen(BOARD);
    client.track('task_created', {});
    expect(client.start(CONTEXT, true)).toBe(false);
    expect(sent).toEqual([]);
  });

  it('refuses a version or a screen outside its format too', () => {
    expect(harness().client.start({ ...CONTEXT, appVersion: '1.7.0-beta' }, true)).toBe(false);
    expect(harness().client.start({ ...CONTEXT, screen: 'tablet' }, true)).toBe(false);
  });

  it('sends a language outside its shape as en-US rather than as given', () => {
    const { client, sent } = harness();
    client.start({ ...CONTEXT, language: 'free text' }, true);
    client.setPairing('desktop');
    client.reportScreen(AGENTS);
    expect(sent[0].payload.language).toBe('en-US');
  });
});

describe('UmamiClient: the switch', () => {
  it('sends nothing when it starts switched off, and drops what waited', () => {
    const { client, sent } = harness();
    client.reportScreen(AGENTS);
    client.track('task_created', {});
    client.start(CONTEXT, false);
    client.setPairing('desktop');
    client.reportScreen(BOARD);
    client.track('task_moved', {});
    expect(sent).toEqual([]);
  });

  it('stops at once when switched off, and re-sends the current page when switched back on', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(SETTINGS);
    client.setEnabled(false);
    client.track('task_created', {});
    client.reportScreen(BOARD);
    expect(summary()).toEqual(['view /settings']);
    client.setEnabled(true);
    expect(summary()).toEqual(['view /settings', 'view /board']);
  });
});

describe('UmamiClient: the demo pairing', () => {
  it('sends nothing at all when the pairing is the demo, the first view included', () => {
    const { client, sent } = harness();
    client.reportScreen(AGENTS);
    client.start(CONTEXT, true);
    client.setPairing('demo');
    client.reportScreen(BOARD);
    client.track('task_created', {});
    expect(sent).toEqual([]);
  });

  it('drops what waited when the demo is known only after start, so pairing away later cannot leak it', () => {
    const { client, summary } = harness();
    client.start(CONTEXT, true);
    client.reportScreen(AGENTS);
    client.track('task_moved', {});
    client.setPairing('demo');
    expect(summary()).toEqual([]);
    // Paired to a real desktop afterwards: only the page now showing goes out,
    // never the view and event made while the demo was the pairing.
    client.setPairing('desktop');
    expect(summary()).toEqual(['view /']);
  });

  it('starts sending, from the current page, once the phone is paired elsewhere', () => {
    const { client, summary } = harness();
    client.start(CONTEXT, true);
    client.setPairing('demo');
    client.reportScreen(['pair']);
    client.setPairing('none');
    expect(summary()).toEqual(['view /pair']);
  });
});

describe('UmamiClient: screens and lenses, in either order', () => {
  it('makes one view per change of page, and none for the same page again', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(AGENTS);
    client.reportScreen(AGENTS);
    client.reportScreen(BOARD);
    expect(summary()).toEqual(['view /', 'view /board']);
  });

  it('sends nothing for a resolved path, which is not a screen', () => {
    const { client, sent } = readyHarness();
    client.reportScreen(['task', 'a81f0c2e-7d14-4c9b-9f6e-2b5d3c1a0e77']);
    expect(sent).toEqual([]);
  });

  it('holds a lens screen until its lens arrives, then sends one view with both', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(SESSION);
    expect(summary()).toEqual([]);
    client.reportLens('/task/[taskId]', 'chat', 'owner-1');
    expect(summary()).toEqual(['view /task/[taskId]/chat']);
  });

  it('sends one view with both when the lens arrives before its screen', () => {
    const { client, summary, sent } = readyHarness();
    client.reportLens('/task/[taskId]', 'terminal', 'owner-1');
    expect(summary()).toEqual([]);
    client.reportScreen(SESSION);
    expect(summary()).toEqual(['view /task/[taskId]/terminal']);
    expect(sent[0].payload.title).toBe('Session: Terminal');
  });

  it('sends a view per lens switch', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(SESSION);
    client.reportLens('/task/[taskId]', 'terminal', 'owner-1');
    client.reportLens('/task/[taskId]', 'changes', 'owner-1');
    expect(summary()).toEqual(['view /task/[taskId]/terminal', 'view /task/[taskId]/changes']);
  });

  it('sends a held view as it stood when the app moves on before the lens arrives', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(SESSION);
    client.reportScreen(SETTINGS);
    expect(summary()).toEqual(['view /task/[taskId]', 'view /settings']);
  });

  it('lets an event on a held view wait for that view', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(SESSION);
    client.track('prompt_answered', { kind: 'permission' });
    client.reportLens('/task/[taskId]', 'chat', 'owner-1');
    expect(summary()).toEqual(['view /task/[taskId]/chat', 'prompt_answered /task/[taskId]/chat']);
  });

  it('forgets a lens only for the instance that set it', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(SESSION);
    client.reportLens('/task/[taskId]', 'chat', 'owner-1');
    client.clearLens('/task/[taskId]', 'owner-2');
    client.reportScreen(SETTINGS);
    client.reportScreen(SESSION);
    // owner-1's lens survived another instance's clear, so the return is not held.
    expect(summary()).toEqual(['view /task/[taskId]/chat', 'view /settings', 'view /task/[taskId]/chat']);
    client.clearLens('/task/[taskId]', 'owner-1');
    client.reportScreen(SETTINGS);
    client.reportScreen(SESSION);
    expect(summary().at(-1)).toBe('view /settings');
  });

  it('refuses a lens outside the closed set, whatever the caller cast it to', () => {
    const { client, sent } = readyHarness();
    client.reportScreen(SESSION);
    const castLens = 'a81f0c2e' as 'chat';
    client.reportLens('/task/[taskId]', castLens, 'owner-1');
    expect(sent).toEqual([]);
  });
});

describe('UmamiClient: foreground and background', () => {
  it('makes no view in the background, and sends the current page on return', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(AGENTS);
    client.setForeground(false);
    client.reportScreen(SETTINGS);
    expect(summary()).toEqual(['view /']);
    client.setForeground(true);
    expect(summary()).toEqual(['view /', 'view /settings']);
  });

  it('re-sends an unchanged page on return, so a day the app is reopened where it was left still counts', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(BOARD);
    client.setForeground(false);
    client.setForeground(true);
    expect(summary()).toEqual(['view /board', 'view /board']);
  });

  it('carries the current page on an event tracked in the background', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(BOARD);
    client.setForeground(false);
    client.track('attachment_sent', { source: 'files', to: 'session' });
    expect(summary()).toEqual(['view /board', 'attachment_sent /board']);
  });
});

/**
 * The door re-applies all three on every store write and AppState change
 * (`startAnalytics` subscribes to the whole settings and channel stores, and
 * iOS goes inactive -> active on every app-switcher peek), so a repeat of the
 * value already held must send nothing, or every lens switch, connection tick
 * and peek would count an extra view.
 */
describe('UmamiClient: a value it already holds changes nothing', () => {
  it('sends nothing when switched on again while on', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(BOARD);
    client.setEnabled(true);
    client.setEnabled(true);
    expect(summary()).toEqual(['view /board']);
  });

  it('sends nothing when told the same pairing again', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(BOARD);
    client.setPairing('desktop');
    client.setPairing('desktop');
    expect(summary()).toEqual(['view /board']);
  });

  it('sends nothing when told it is in the foreground while it already is', () => {
    const { client, summary } = readyHarness();
    client.reportScreen(BOARD);
    client.setForeground(true);
    client.setForeground(true);
    expect(summary()).toEqual(['view /board']);
  });
});

describe('UmamiClient: events', () => {
  it('drops an event whose data is outside the vocabulary, and sends the next valid one', () => {
    const { client, summary, sent } = readyHarness();
    client.reportScreen(BOARD);
    // A careless caller's cast: the type says empty, the runtime value is not.
    const castData = { taskId: 'a81f0c2e' } as unknown as Record<string, never>;
    client.track('task_created', castData);
    client.track('paired', { relay: 'hosted' });
    expect(summary()).toEqual(['view /board', 'paired /board']);
    expect(sent[1].payload.data).toEqual({ relay: 'hosted' });
  });
});
