/**
 * The mock desktop as a desktop that narrowed this phone (protocol 0.33.0,
 * task #177), driven through a REAL ChannelController over the loopback:
 *
 *  - Without a grant it sends none, as the shipped demo always has, so the
 *    phone treats every verb as granted.
 *  - With one (a test's option, or a dev rig's `/grant`) the snapshot carries
 *    it with the four offered flags set from it, every other verb is refused
 *    `not-granted`, a lost verb's feed goes quiet, and `grant-changed` still
 *    reaches a phone with no board feed left.
 *  - `/grant` is honoured in dev builds only: in the demo it is a message.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOT_GRANTED_ERROR_CODE, type BridgeEvent, type CapabilityVerb } from '@kangentic/protocol';
import { CapabilityError, ChannelController } from '@/channel';
import { createMockDesktop, resetMockGrantOverrideForTest, type MockDesktop } from '@/connection/mockDesktop';
import { waitUntil } from '../helpers/async';

const MOCK_PROJECT_ID = 'mock-project';
const MOCK_PROJECT_2_ID = 'mock-project-relay';
const LIVE_SESSION_ID = 'mock-session-1';

interface Rig {
  controller: ChannelController;
  mockDesktop: MockDesktop;
  boardEvents: BridgeEvent[];
}

let activeRig: Rig | null = null;

async function connectRig(grantedCapabilities?: readonly CapabilityVerb[]): Promise<Rig> {
  const mockDesktop = createMockDesktop(grantedCapabilities === undefined ? {} : { grantedCapabilities });
  const controller = new ChannelController({
    identity: mockDesktop.identity,
    desktopStaticPublicKey: mockDesktop.desktopStaticPublicKey,
    relayUrl: 'loopback://grant-test',
    transport: mockDesktop.phoneTransport,
  });
  const boardEvents: BridgeEvent[] = [];
  controller.feed.on('board', (event: BridgeEvent) => {
    boardEvents.push(event);
  });
  await controller.connect();
  await mockDesktop.start();
  await waitUntil(() => controller.session.isEstablished, { label: 'loopback session establishes' });
  activeRig = { controller, mockDesktop, boardEvents };
  return activeRig;
}

afterEach(() => {
  activeRig?.controller.dispose();
  activeRig?.mockDesktop.dispose();
  activeRig = null;
  resetMockGrantOverrideForTest();
  vi.unstubAllGlobals();
});

async function refusalOf(request: Promise<unknown>): Promise<CapabilityError> {
  try {
    await request;
  } catch (error) {
    if (error instanceof CapabilityError) return error;
    throw error;
  }
  throw new Error('expected the desktop to refuse');
}

function grantChangedProjects(events: readonly BridgeEvent[]): string[] {
  return events.flatMap((event) => (event.kind === 'board' && event.payload.change === 'grant-changed' ? [event.projectId] : []));
}

describe('with no grant (the shipped demo)', () => {
  it('sends no grant and leaves the offered flags as they were', async () => {
    const rig = await connectRig();

    const snapshot = await rig.controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });

    expect(snapshot).not.toHaveProperty('grantedCapabilities');
    expect(snapshot.commandTerminalsOffered).toBe(true);
    expect(snapshot.attachmentsOffered).toBe(true);
  });
});

describe('with a grant', () => {
  it('carries it on the snapshot with the offered flags set from it, as the desktop does', async () => {
    const rig = await connectRig(['read-board', 'read-stream', 'start-session']);

    const snapshot = await rig.controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });

    expect(snapshot.grantedCapabilities).toEqual(['read-board', 'read-stream', 'start-session']);
    expect(snapshot.commandTerminalsOffered).toBe(false);
    expect(snapshot.earlierConversationsOffered).toBe(false);
    expect(snapshot.resumeOnOpenOffered).toBe(true);
    expect(snapshot.attachmentsOffered).toBe(false);
  });

  it('refuses every verb outside it with not-granted', async () => {
    const rig = await connectRig(['read-board']);

    const refusal = await refusalOf(rig.controller.verbs.sendUserMessage(LIVE_SESSION_ID, 'hello'));

    expect(refusal.code).toBe(NOT_GRANTED_ERROR_CODE);
    expect(refusal.verb).toBe('send-user-message');
  });

  it('refuses the project list itself without read-board, the bootstrap read that turns Boards off', async () => {
    const rig = await connectRig(['read-stream']);

    expect((await refusalOf(rig.controller.verbs.readProjectList())).code).toBe(NOT_GRANTED_ERROR_CODE);
  });

  /**
   * Mutation that reddens this: drop the `grantCarriesEvent` check from the
   * mock's emit, so a board change reaches a phone that lost Boards.
   */
  it('sends no board change once read-board is gone', async () => {
    const rig = await connectRig(['board-tool-write']);

    await rig.controller.verbs.boardToolWrite('create_task', { project: MOCK_PROJECT_ID, title: 'Quiet', description: '', column: 'To Do' });
    // The mock announces a created task 50 ms after it answers.
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(rig.boardEvents).toEqual([]);
  });
});

describe('the /grant command', () => {
  it('narrows the phone in a dev build: the next snapshot carries the grant, and grant-changed reaches both projects', async () => {
    vi.stubGlobal('__DEV__', true);
    const rig = await connectRig();

    await rig.controller.verbs.sendUserMessage(LIVE_SESSION_ID, '/grant view');
    await waitUntil(() => grantChangedProjects(rig.boardEvents).length === 2, { label: 'grant-changed reaches both projects' });

    expect(grantChangedProjects(rig.boardEvents).sort()).toEqual([MOCK_PROJECT_ID, MOCK_PROJECT_2_ID].sort());
    const snapshot = await rig.controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });
    expect(snapshot.grantedCapabilities).toEqual(['read-stream', 'read-board', 'read-diff', 'board-tool-read', 'register-push']);
    // View only has no Messages, so the composer's next send is refused.
    expect((await refusalOf(rig.controller.verbs.sendUserMessage(LIVE_SESSION_ID, 'hello'))).code).toBe(NOT_GRANTED_ERROR_CODE);
  });

  it('still announces grant-changed to a phone it just took Boards from', async () => {
    vi.stubGlobal('__DEV__', true);
    const rig = await connectRig();

    await rig.controller.verbs.sendUserMessage(LIVE_SESSION_ID, '/grant custom:send-user-message');

    await waitUntil(() => grantChangedProjects(rig.boardEvents).length === 2, { label: 'grant-changed reaches both projects' });
  });

  it('outlives a reconnect, as a desktop saved grant does', async () => {
    vi.stubGlobal('__DEV__', true);
    const first = await connectRig();
    await first.controller.verbs.sendUserMessage(LIVE_SESSION_ID, '/grant custom:read-board,send-user-message');
    first.controller.dispose();
    first.mockDesktop.dispose();
    activeRig = null;

    const second = await connectRig();
    const snapshot = await second.controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });

    expect(snapshot.grantedCapabilities).toEqual(['read-board', 'send-user-message']);
  });

  /**
   * Mutation that reddens this: drop `&& __DEV__` from the command, so the
   * shipped demo narrows itself on a typed message.
   */
  it('is an ordinary message in a release build, the shipped demo included', async () => {
    vi.stubGlobal('__DEV__', false);
    const rig = await connectRig();

    await expect(rig.controller.verbs.sendUserMessage(LIVE_SESSION_ID, '/grant view')).resolves.toEqual({ delivered: true });
    const snapshot = await rig.controller.verbs.readBoardSubscribe(MOCK_PROJECT_ID, { view: 'full' });

    expect(snapshot).not.toHaveProperty('grantedCapabilities');
    expect(grantChangedProjects(rig.boardEvents)).toEqual([]);
  });
});
