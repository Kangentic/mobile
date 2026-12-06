/**
 * The mock desktop as a desktop that narrowed this phone (protocol 0.33.0, task
 * #177): without 'read-stream' it closes the stream feed, so the activity and
 * transcript events of a live session never reach the phone. The board half of
 * that gate is pinned in mockDesktopGrant.test.ts; this file pins the stream half
 * (`grantCarriesEvent`'s transcript / terminal / terminal-resize / activity arm).
 *
 * Both tests are two-armed. A message sent to the live session makes the mock
 * emit an activity event ('thinking') and a transcript delta (the user's entry)
 * at once, so the same send is the stimulus in each arm:
 *
 *  - The control arm (granted read-stream) must deliver both. It proves the
 *    stimulus produces events at all, so the quiet arm cannot pass vacuously.
 *  - The gate arm (read-stream withheld) must deliver neither. Mutation that
 *    reddens it: drop the `case 'activity'` / `case 'transcript'` read-stream
 *    check in `grantCarriesEvent` (or make it return true), and the gate arm
 *    receives the events. The control arm stays green under that mutation, and
 *    goes red if the mock stops emitting, which is why both exist.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { BridgeEvent, CapabilityVerb } from '@kangentic/protocol';
import { ChannelController } from '@/channel';
import { createMockDesktop, resetMockGrantOverrideForTest, type MockDesktop } from '@/connection/mockDesktop';
import { waitUntil } from '../helpers/async';

const LIVE_SESSION_ID = 'mock-session-1';

interface Rig {
  controller: ChannelController;
  mockDesktop: MockDesktop;
  activityEvents: BridgeEvent[];
  transcriptEvents: BridgeEvent[];
}

let activeRig: Rig | null = null;

async function connectRig(grantedCapabilities: readonly CapabilityVerb[]): Promise<Rig> {
  const mockDesktop = createMockDesktop({ grantedCapabilities });
  const controller = new ChannelController({
    identity: mockDesktop.identity,
    desktopStaticPublicKey: mockDesktop.desktopStaticPublicKey,
    relayUrl: 'loopback://grant-streams-test',
    transport: mockDesktop.phoneTransport,
  });
  const activityEvents: BridgeEvent[] = [];
  const transcriptEvents: BridgeEvent[] = [];
  controller.feed.on('activity', (event: BridgeEvent) => {
    activityEvents.push(event);
  });
  controller.feed.on('transcript', (event: BridgeEvent) => {
    transcriptEvents.push(event);
  });
  await controller.connect();
  await mockDesktop.start();
  await waitUntil(() => controller.session.isEstablished, { label: 'loopback session establishes' });
  activeRig = { controller, mockDesktop, activityEvents, transcriptEvents };
  return activeRig;
}

afterEach(() => {
  activeRig?.controller.dispose();
  activeRig?.mockDesktop.dispose();
  activeRig = null;
  resetMockGrantOverrideForTest();
});

describe('a grant and the stream feed', () => {
  it('delivers activity and transcript events when read-stream is granted (control arm)', async () => {
    const rig = await connectRig(['send-user-message', 'read-stream']);

    await rig.controller.verbs.sendUserMessage(LIVE_SESSION_ID, 'hello');

    await waitUntil(() => rig.activityEvents.length > 0 && rig.transcriptEvents.length > 0, {
      label: 'activity and transcript events reach a phone granted read-stream',
    });
  });

  it('delivers no activity or transcript event once read-stream is withheld (gate arm)', async () => {
    const rig = await connectRig(['send-user-message']);

    await expect(rig.controller.verbs.sendUserMessage(LIVE_SESSION_ID, 'hello')).resolves.toEqual({ delivered: true });
    // The mock emits both events synchronously while handling the send, so a
    // leak would already be on the wire; the pause lets it cross the loopback.
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(rig.activityEvents).toEqual([]);
    expect(rig.transcriptEvents).toEqual([]);
  });
});
