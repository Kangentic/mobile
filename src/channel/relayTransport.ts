import { bytesToHex, randomBytes, type Transport, type TransportState, type Unsubscribe } from '@kangentic/protocol';
import { traceConnection } from '@/devsupport/connectionTrace';

/**
 * Bytes of CSPRNG output in one dial id. Eight bytes hex-encode to the 16
 * lowercase characters the wire contract pins (`/^[0-9a-f]{16}$/`); see the
 * `dial` paragraph on RelayTransport below. The same format is checked again,
 * independently, by `isRelayDialId` in src/observability/reportVocabulary.ts,
 * which this directory may not import (crash-reporting-scope.md), so a test
 * cross-checks the two rather than one importing the other.
 */
const DIAL_ID_BYTES = 8;

const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 15_000;
const BACKOFF_MULTIPLIER = 2;

/**
 * relay close codes (see the relay repo's src/closeCodes.ts).
 * PARK_TIMEOUT means "the desktop peer never showed up on this slot" - from
 * the phone's perspective indistinguishable from the desktop being offline,
 * so it gets a slower retry rather than a fast loop against an empty slot.
 * It arrives once per park, and the length of a park is the relay's own
 * PARK_TIMEOUT_MS (60 s by default, and an operator can raise it). The floor
 * does not depend on that length: the open that began the park reset the
 * ladder, so each one is followed by the same 5 s and the wait never ratchets.
 * SLOT_BUSY used to share that floor, but on a slot this phone itself just
 * occupied it means something else: the relay is pinging the phone's own
 * zombie socket (rendezvous.ts probePairedSlot) and will terminate it when
 * the probe window closes, so the right retry is just past that window.
 */
const RELAY_CLOSE_CODE = {
  peerClosed: 4000,
  parkTimeout: 4408,
  badSlot: 4400,
  slotBusy: 4409,
  idleTimeout: 4410,
  backpressure: 4431,
  sessionByteCap: 4432,
  sessionConnectionCap: 4433,
  shuttingDown: 4503,
} as const;

const SLOW_RETRY_BACKOFF_MS = 5_000;
/**
 * Just past the relay's contention probe (CONTENTION_PROBE_TIMEOUT_MS, 2 s in
 * the relay repo's config.ts). A newcomer on a paired slot is rejected with
 * 4409 at once while both incumbents are pinged; whichever stays silent for
 * the window is terminated, which also closes its peer with PEER_CLOSED so
 * the desktop re-parks within its own 500 ms. The phone that re-dials at
 * 2.5 s therefore finds the slot free. The 5 s it used to wait was the
 * PARK_TIMEOUT floor applied to a code that does not mean "nobody home".
 */
const SLOT_BUSY_RETRY_BACKOFF_MS = 2_500;

export interface RelayTransportOptions {
  relayUrl: string;
  slotId: string;
}

export interface RedialOptions {
  /**
   * Abandon a socket that exists, open or mid-dial, and dial afresh. For a
   * caller that has PROVEN the socket dead: the foreground liveness probe in
   * connectionManager, which sends one request and gets nothing back. A
   * socket can read open and carry nothing indefinitely (a network stall the
   * OS never reports), and only the application layer can tell.
   */
  force?: boolean;
}

/**
 * A Transport that can be told to abandon its reconnect backoff and dial at
 * once. Deliberately an extension local to this app rather than a member of
 * the protocol package's Transport: the one caller is the AppState 'active'
 * transition, which the desktop has no analogue for. Extending by
 * composition is what protocol-types-from-package.md allows, and it keeps a
 * cross-repo protocol release out of a mobile-only fix. The precedent for a
 * RelayTransport-only member the interface lacks is `relayCloseCode`.
 */
export interface RedialableTransport extends Transport {
  redialNow(options?: RedialOptions): void;
}

export function isRedialableTransport(transport: Transport): transport is RedialableTransport {
  return typeof (transport as Partial<RedialableTransport>).redialNow === 'function';
}

/**
 * A Transport that names each relay dial attempt, so a crash report can be
 * joined to the relay's own record of that dial. Local to this app for the
 * reason RedialableTransport is: it is a relay-socket concern, not part of the
 * protocol's Transport seam (an in-process loopback or a future data channel
 * has no dial to name).
 *
 * A dedicated listener rather than a value read off `onStateChange`, because
 * most redials raise no state event at all: in a failing retry loop
 * scheduleReconnect has already set 'reconnecting', so the next dial()'s
 * setState('reconnecting') is a no-op, and those failing dials are exactly
 * the ones worth joining.
 *
 * The one subscriber is connectionManager, for the SESSION connection. The
 * pairing ceremony's transport dials with an id like every dial, and nothing
 * reads it, which is what keeps a ceremony's timing out of Sentry
 * (crash-reporting-scope.md's pairing bullet). A source scan in
 * tests/unit/crashReportingConfinement.test.ts holds that to one call site.
 */
export interface DialObservableTransport extends Transport {
  /** The id the most recent dial carried, or null before the first dial. */
  readonly relayDialId: string | null;
  /**
   * Called with each dial's id, before that dial's state change and before its
   * socket is constructed. A listener that throws is ignored: the dial goes on.
   */
  onDial(listener: (dialId: string) => void): Unsubscribe;
}

export function isDialObservableTransport(transport: Transport): transport is DialObservableTransport {
  return typeof (transport as Partial<DialObservableTransport>).onDial === 'function';
}

/**
 * The relay WebSocket client, implementing the protocol's Transport
 * interface (@kangentic/protocol) so a future WebRTC data channel can slot
 * in behind the exact same seam (Phase 4). Dials
 * `${relayUrl}?slot=<slotId>&role=mobile&dial=<16 hex>` and reconnects with capped
 * exponential backoff; the desktop's RelayClient
 * (src/main/mobile-bridge/transport/relay-client.ts, which dials the same
 * shape with `role=desktop`) is the wire contract this mirrors.
 *
 * `role` is a metrics hint: the relay attributes its waiting-peer gauge by
 * it, so a dashboard can tell a phone's parked socket from a desktop's. It is
 * authenticated by nothing, can never cause a rejection (absent, misspelled
 * and oversized all collapse to 'unknown'), and nothing in pairing, routing,
 * caps or rate limiting reads it (kangentic-relay's src/guards/peerRole.ts).
 * Every dial carries it because every dial goes through dial() below.
 *
 * `dial` is the third parameter: 16 lowercase hex characters minted from the
 * CSPRNG at EVERY dial attempt (first dial, each reconnect rung, the
 * foreground kick), never per install, pairing or session, so the relay's logs
 * cannot link one phone's connections over time. It exists because nothing
 * else can join a crash report to the relay's record of the same connection:
 * React Native's WebSocket hands JavaScript no handshake response header (read
 * at react-native 0.88.1: `websocketOpen` carries only `id` and `protocol` on
 * both platforms, and Android sends the response headers to the dev Inspector
 * alone), so CF-Ray is unreachable, a failed dial has no response at all, and
 * the relay logs no slot in any form. The id is not derived from the slot,
 * grants nothing, and the relay treats it as an advisory hint it cannot
 * reject on. It reaches Sentry only as the session connection's
 * `relay_dial_id` tag (see DialObservableTransport above). The wire contract
 * is owned by the desktop repo's docs/integrations/mobile-bridge/relay-transport.md,
 * which the desktop's RelayClient follows with the same parameter.
 */
export class RelayTransport implements RedialableTransport, DialObservableTransport {
  private readonly relayUrl: string;
  private readonly slotId: string;

  private socket: WebSocket | null = null;
  private currentState: TransportState = 'idle';
  private reconnectBackoffMs = INITIAL_BACKOFF_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private explicitlyClosed = false;
  private pendingDialReject: ((error: Error) => void) | null = null;
  /**
   * The last close code the relay sent, for diagnosis. A dropped socket is
   * reported to callers as a bare state change, which cannot distinguish
   * "the peer left" (4000) from "this slot already has two peers" (4409) or
   * "nobody joined in time" (4408) - and those have completely different
   * causes. See RELAY_CLOSE_CODE above.
   */
  private lastRelayCloseCode: number | null = null;
  /** The id the most recent dial carried; see the `dial` paragraph above. */
  private currentDialId: string | null = null;

  private readonly frameListeners = new Set<(frame: Uint8Array) => void>();
  private readonly stateListeners = new Set<(state: TransportState) => void>();
  private readonly dialListeners = new Set<(dialId: string) => void>();

  constructor(options: RelayTransportOptions) {
    this.relayUrl = options.relayUrl;
    this.slotId = options.slotId;
  }

  get state(): TransportState {
    return this.currentState;
  }

  /** The relay's last close code, or null if the socket has never closed. */
  get relayCloseCode(): number | null {
    return this.lastRelayCloseCode;
  }

  /** The id the most recent dial carried, or null before the first dial. */
  get relayDialId(): string | null {
    return this.currentDialId;
  }

  async connect(): Promise<void> {
    this.explicitlyClosed = false;
    return this.dial();
  }

  /**
   * The foreground kick. A phone that dozed with its socket dead comes back
   * with `reconnectBackoffMs` ratcheted to the cap and a reconnect timer
   * armed for up to fifteen seconds, and nothing else in the app dials:
   * connectionManager's 'active' branch keeps the connection it already has.
   * This abandons that wait: clear the armed timer, reset the ladder, dial.
   *
   * No-op when a socket exists, open or mid-dial. `this.socket` is assigned
   * right after construction and nulled only by `onclose` and `detachSocket()`
   * (which `close()` and the forced redial both go through), so
   * non-null means exactly "a dial is in flight or the socket is open", and a
   * second dial on top of it is the two-live-sockets hazard `connect()` has
   * (the loser's onclose nulls the winner). A dial hung in CONNECTING is
   * therefore not rescued, on purpose: the OS connect timeout bounds it, and
   * the backoff reset below makes its failure retry at the floor rather than
   * the cap.
   *
   * Must not be called from inside an onStateChange listener: scheduleReconnect
   * arms its timer before notifying, so a synchronous re-entrant kick is safe
   * there today, but the AppState transition is a macrotask and that is the
   * contract this method is written for.
   */
  redialNow(options: RedialOptions = {}): void {
    if (this.explicitlyClosed || this.currentState === 'idle') return;
    this.reconnectBackoffMs = INITIAL_BACKOFF_MS;
    if (this.socket !== null) {
      if (!options.force) {
        traceConnection('redial-now', { state: this.currentState, dialed: false });
        return;
      }
      this.abandonSocket();
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    traceConnection('redial-now', { state: this.currentState, dialed: true, forced: options.force === true });
    this.dial().catch(() => {
      // dial() already scheduled the next attempt on failure.
    });
  }

  /**
   * Drops the current socket without letting it schedule anything: the
   * handlers come off FIRST, so the abandoned socket's own late onclose can
   * neither null the socket the forced dial is about to install nor arm a
   * reconnect on top of it. Its dial promise, if still pending, is rejected
   * the way close() rejects one.
   */
  private abandonSocket(): void {
    if (!this.socket) return;
    this.detachSocket();
    this.rejectPendingDial('Relay connection abandoned by a forced redial');
  }

  /**
   * Takes the current socket's handlers off FIRST and only then closes it.
   * A WebSocket's close handshake is asynchronous, so a socket closed with its
   * handlers still attached can go on firing after this returns: a late
   * onmessage hands its frames to whoever listens to this transport NOW, a
   * late onopen moves a transport its caller closed to 'connected', and a
   * late onclose nulls the socket the next dial installs and arms a
   * reconnect on top of it (the two-live-sockets case redialNow describes).
   * Both close() and the forced redial come through here, and each then
   * rejects its pending dial with its own message (rejectPendingDial).
   */
  private detachSocket(): void {
    const detached = this.socket;
    if (!detached) return;
    detached.onopen = null;
    detached.onmessage = null;
    detached.onerror = null;
    detached.onclose = null;
    try {
      detached.close();
    } catch {
      // best-effort
    }
    this.socket = null;
  }

  /**
   * Rejects the promise of a dial that has not opened yet. A no-op when no
   * dial is pending (it opened, or it has already settled).
   */
  private rejectPendingDial(message: string): void {
    const rejectPending = this.pendingDialReject;
    if (!rejectPending) return;
    this.pendingDialReject = null;
    rejectPending(new Error(message));
  }

  private dial(): Promise<void> {
    // Minted and announced FIRST: before the state change, so a listener that
    // reads the store on 'connecting' already sees this dial's id, and before
    // the socket is constructed, so a dial whose constructor throws is still a
    // named attempt. Kept in this closure as well as on the instance, so the
    // open and close lines below name THEIR socket even after a later dial has
    // replaced `currentDialId`. close() and the forced redial detach a socket
    // before a newer dial can start, so the one way left for a socket to report
    // after one is connect() called over a live socket.
    //
    // Each listener is isolated: dial() is not async, so a throw here would
    // escape synchronously before any `.catch` is attached, and on the
    // reconnect timer that is an uncaught error that leaves no socket and no
    // re-armed timer, ending the retry ladder. A dial listener only observes,
    // so its failure must never cost the dial. Swallowed without a report,
    // because this directory may not touch the crash-reporting door.
    const dialId = bytesToHex(randomBytes(DIAL_ID_BYTES));
    this.currentDialId = dialId;
    for (const listener of this.dialListeners) {
      try {
        listener(dialId);
      } catch {
        // See above: observation only, never at the dial's expense.
      }
    }
    traceConnection('dial', { stateBefore: this.currentState, dial: dialId });
    this.setState(this.currentState === 'idle' ? 'connecting' : 'reconnecting');
    const separator = this.relayUrl.includes('?') ? '&' : '?';
    // `slot` is always present, so `role` and `dial` always join with '&'.
    // String concatenation rather than URL.searchParams on purpose: this runs
    // on Hermes, not the desktop's Node, and the relay reads each parameter
    // independently (url.searchParams.get) so the spelling is all that matters.
    // The id is already URL-safe hex, so it needs no encoding.
    const url = `${this.relayUrl}${separator}slot=${encodeURIComponent(this.slotId)}&role=mobile&dial=${dialId}`;

    return new Promise<void>((resolve, reject) => {
      const settle = () => {
        this.pendingDialReject = null;
      };
      const resolveOnce = () => {
        settle();
        resolve();
      };
      const rejectOnce = (error: Error) => {
        settle();
        reject(error);
      };
      this.pendingDialReject = rejectOnce;

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch (error) {
        this.scheduleReconnect(INITIAL_BACKOFF_MS);
        rejectOnce(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      // RN WebSocket defaults binaryType to 'blob' on some platforms; the
      // whole protocol assumes raw bytes.
      socket.binaryType = 'arraybuffer';
      this.socket = socket;

      socket.onopen = () => {
        traceConnection('open', { dial: dialId });
        this.reconnectBackoffMs = INITIAL_BACKOFF_MS;
        this.setState('connected');
        resolveOnce();
      };

      socket.onmessage = (event: WebSocketMessageEvent) => {
        const frame = toUint8Array(event.data);
        if (frame) for (const listener of this.frameListeners) listener(frame);
      };

      socket.onerror = () => {
        // The corresponding onclose fires right after in every
        // browser-compatible WebSocket implementation; reconnect logic
        // lives there, not here.
      };

      socket.onclose = (event: WebSocketCloseEvent) => {
        traceConnection('close', { code: event.code ?? null, stateBefore: this.currentState, dial: dialId });
        this.socket = null;
        this.lastRelayCloseCode = event.code ?? null;
        // Never runs for a socket close() closed: close() takes its handlers
        // off first. It is still reachable for a socket close() never saw (one
        // left attached by connect() called over a live socket), and it costs
        // nothing there: setState dedupes, so it never sent a second 'closed'.
        if (this.explicitlyClosed) {
          this.setState('closed');
          rejectOnce(new Error('Relay connection closed before it opened'));
          return;
        }
        this.scheduleReconnect(backoffForCloseCode(event.code ?? 0));
        if (this.currentState !== 'connected') {
          rejectOnce(new Error(`Relay connection closed before it opened (code ${event.code})`));
        }
      };
    });
  }

  private scheduleReconnect(minimumBackoffMs: number): void {
    if (this.explicitlyClosed) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const backoffMs = Math.max(this.reconnectBackoffMs, minimumBackoffMs);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.dial().catch(() => {
        // dial() already scheduled the next attempt on failure.
      });
    }, backoffMs);
    this.reconnectBackoffMs = Math.min(this.reconnectBackoffMs * BACKOFF_MULTIPLIER, MAX_BACKOFF_MS);
    traceConnection('schedule-reconnect', { delayMs: backoffMs, nextBackoffMs: this.reconnectBackoffMs });
    // Notify AFTER the timer is armed. A listener that reacts by calling
    // redialNow() then clears this timer instead of racing it, which is what
    // keeps a re-entrant kick from ending up with two live sockets.
    this.setState('reconnecting');
  }

  send(frame: Uint8Array): void {
    if (!this.socket || this.currentState !== 'connected') {
      throw new Error('RelayTransport.send() called while not connected');
    }
    // Copy out just this view's bytes: a Uint8Array with a non-zero
    // byteOffset shares its underlying buffer with neighboring data, which
    // WebSocket.send() would otherwise ship in full.
    this.socket.send(frame.slice().buffer);
  }

  /**
   * Closes the transport and stops its reconnects until a later connect().
   * The socket's handlers come off before it is closed (detachSocket), so
   * nothing it fires during its asynchronous close handshake reaches this
   * instance: not a late frame, not a late open, and not a late onclose that
   * would null the socket a following connect() installs and arm a
   * reconnect beside it.
   */
  close(): void {
    this.explicitlyClosed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.detachSocket();
    this.setState('closed');
    this.rejectPendingDial('Relay connection closed before it opened');
  }

  onFrame(listener: (frame: Uint8Array) => void): Unsubscribe {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onStateChange(listener: (state: TransportState) => void): Unsubscribe {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onDial(listener: (dialId: string) => void): Unsubscribe {
    this.dialListeners.add(listener);
    return () => this.dialListeners.delete(listener);
  }

  private setState(state: TransportState): void {
    if (this.currentState === state) return;
    this.currentState = state;
    for (const listener of this.stateListeners) listener(state);
  }
}

function backoffForCloseCode(code: number): number {
  switch (code) {
    case RELAY_CLOSE_CODE.slotBusy:
      return SLOT_BUSY_RETRY_BACKOFF_MS;
    case RELAY_CLOSE_CODE.parkTimeout:
      // The desktop peer never showed up on this slot for a whole park -
      // retry slower rather than hammering an empty rendezvous.
      return SLOW_RETRY_BACKOFF_MS;
    default:
      return INITIAL_BACKOFF_MS;
  }
}

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}
