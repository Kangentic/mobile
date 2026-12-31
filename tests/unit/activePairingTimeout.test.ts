/**
 * How long pairing waits for a desktop that never arrives, and what ends the
 * wait: the phone's own 20 s timer, not the relay.
 *
 * The relay closes a socket nobody joined with 4408 once its PARK_TIMEOUT_MS
 * has passed. That is 60 s by default and an operator can raise it, so a phone
 * that waited for 4408 would leave the person on "Connecting to the desktop..."
 * for as long as the relay liked (task #198, checked ahead of the hosted
 * relay's planned raise to 10 minutes). pairingMachine.test.ts covers the timer
 * itself, but with its own `timeoutMs: 50`, so it says nothing about the 20 s
 * default or about whether beginPairing(), the one production caller, leaves
 * that default alone.
 *
 * So this file runs the real beginPairing() over the real RelayTransport. Only
 * the global WebSocket is replaced, by a fake standing in for a relay that
 * parks every socket: it accepts the dial, delivers nothing, and closes with
 * 4408 when the park runs out.
 *
 * Also run once against a real relay (0.5.2 at 570e5fd, PARK_TIMEOUT_MS=600000,
 * 2026-12-30), with this code in Node over loopback and a stub desktop, not on a
 * device. Pairing with no desktop failed at 20,058 ms. A session socket parked
 * alone was closed with 4408 at 600,007 ms and was connected again 5,016 ms
 * later. A phone joining a desktop parked for 570 s was established in 28 ms.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateX25519KeyPair, PROTOCOL_VERSION, randomBytes, type PairingQrPayload } from '@kangentic/protocol';
import { beginPairing, rejectActivePairing, resetActivePairing } from '@/pairing/activePairing';
import { usePairingStore } from '@/state/pairingStore';

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
  deleteItemAsync: vi.fn(async () => undefined),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
}));

/** Held as a literal, so changing the timeout is a deliberate edit here too. */
const EXPECTED_PAIRING_TIMEOUT_MS = 20_000;
const RELAY_PARK_TIMEOUT_CODE = 4408;
/** Past RelayTransport's 5 s floor after a 4408 and its 15 s backoff cap, so a redial would have happened. */
const PAST_ANY_REDIAL_MS = 20_000;

class ParkingWebSocket {
  static instances: ParkingWebSocket[] = [];
  static parkTimeoutMs = 0;

  binaryType = 'blob';
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code?: number }) => void) | null = null;
  closeCalls = 0;
  sendCalls = 0;

  constructor() {
    ParkingWebSocket.instances.push(this);
  }

  /**
   * The relay accepted the dial and parked the socket. The park timer is not
   * cancelled by close(), on purpose: a phone that failed the ceremony but left
   * its transport running would then hear the 4408 and dial again, which is
   * what the "never dials again" assertion has to be able to see.
   */
  acceptAndPark(): void {
    this.onopen?.();
    setTimeout(() => this.onclose?.({ code: RELAY_PARK_TIMEOUT_CODE }), ParkingWebSocket.parkTimeoutMs);
  }

  send(): void {
    this.sendCalls += 1;
  }

  close(): void {
    this.closeCalls += 1;
  }
}

function buildPayload(): PairingQrPayload {
  return {
    desktopStaticPublicKey: generateX25519KeyPair().publicKey,
    pairingToken: randomBytes(32),
    relayAddress: 'wss://relay.example.test',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    protocolVersion: PROTOCOL_VERSION,
  };
}

/** Starts a real ceremony against a relay with this park timeout, and gets it as far as waiting for the desktop. */
async function beginPairingWithAbsentDesktop(parkTimeoutMs: number): Promise<ParkingWebSocket> {
  ParkingWebSocket.parkTimeoutMs = parkTimeoutMs;
  const pairing = beginPairing(buildPayload(), 'Test Device');
  // beginPairing reads the device identity before it dials, so the socket only
  // exists once those promises have run. No time passes.
  await vi.advanceTimersByTimeAsync(0);
  const socket = ParkingWebSocket.instances.at(-1);
  if (!socket) throw new Error('beginPairing never dialed the relay');
  socket.acceptAndPark();
  await pairing;
  // The phone is connected, has sent message 1 into the empty slot and is
  // waiting for a reply: the state a person sees as "Connecting to the desktop...".
  expect(socket.sendCalls).toBe(1);
  expect(usePairingStore.getState().machineState).toEqual({ status: 'handshaking' });
  return socket;
}

describe('pairing with a desktop that never arrives', () => {
  beforeEach(() => {
    ParkingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', ParkingWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    rejectActivePairing();
    resetActivePairing();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /**
   * Seen failing against three mutations. The state at 20 s stays `handshaking`
   * with armTimeout() removed from PairingMachine.start(), and again with a
   * `timeoutMs: 60_000` passed by beginPairing(). With transport.close() removed
   * from teardown(), the socket is never closed, and with that assertion skipped
   * the 4408 leads to a second dial.
   */
  it('fails at 20 s on its own timer when the relay parks for 10 minutes, and never dials again', async () => {
    const parkTimeoutMs = 600_000;
    const socket = await beginPairingWithAbsentDesktop(parkTimeoutMs);

    await vi.advanceTimersByTimeAsync(EXPECTED_PAIRING_TIMEOUT_MS - 1);
    expect(usePairingStore.getState().machineState).toEqual({ status: 'handshaking' });

    await vi.advanceTimersByTimeAsync(1);
    const failedState = usePairingStore.getState().machineState;
    expect(failedState).toMatchObject({ status: 'error', errorKind: 'timeout' });
    expect(socket.closeCalls).toBe(1);

    // On past the relay's own 4408 and any retry it could have led to.
    await vi.advanceTimersByTimeAsync(parkTimeoutMs + PAST_ANY_REDIAL_MS);
    expect(ParkingWebSocket.instances).toHaveLength(1);
    expect(usePairingStore.getState().machineState).toBe(failedState);
  });

  /**
   * The control for the test above: the fake relay does close a parked socket
   * and the machine does hear it, so the 10-minute case is not passing because
   * no 4408 could ever arrive. It is also the one way pairing still sees a
   * 4408, a relay whose park is shorter than the phone's own timer.
   */
  it('reports the relay code when a relay parks for less than 20 s', async () => {
    const parkTimeoutMs = 10_000;
    await beginPairingWithAbsentDesktop(parkTimeoutMs);

    await vi.advanceTimersByTimeAsync(parkTimeoutMs - 1);
    expect(usePairingStore.getState().machineState).toEqual({ status: 'handshaking' });

    await vi.advanceTimersByTimeAsync(1);
    expect(usePairingStore.getState().machineState).toMatchObject({
      status: 'error',
      errorKind: 'desktop-absent',
      message: expect.stringContaining(`relay code ${RELAY_PARK_TIMEOUT_CODE}`),
    });
  });
});
