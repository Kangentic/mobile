import { useActivityStore } from '@/state/activityStore';
import { hasSpawnLabel, useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useDiffStore } from '@/state/diffStore';
import { usePairingStore } from '@/state/pairingStore';
import { useTranscriptStore } from '@/state/transcriptStore';
import { getTerminalFeedStats, getUnbufferedListenerSessionIds } from '@/state/terminalFeed';
import {
  decodeInspectRequest,
  encodeInspectHello,
  encodeInspectResponse,
  INSPECT_PORT,
  type InspectRequest,
} from './inspectProtocol';
import { getInspectRoute, getInspectSubscriptions, getInspectTerminal } from './inspectState';

/**
 * The dev-only in-app half of the mobile inspect loop: dials OUT to the
 * local inspect server (scripts/mobileInspect.mjs) on 127.0.0.1:8791 via
 * `adb reverse`, and answers state-dump requests with STORE SUMMARIES
 * (counts and status fields, never full transcript/diff payloads).
 *
 * Ships in no production build, three ways: the boot call site is gated on
 * __DEV__ plus EXPO_PUBLIC_KANGENTIC_INSPECT === '1', the module loads only
 * through a dynamic import behind that gate (Metro strips it), and the
 * endpoint is hard-coded loopback (unreachable except through adb).
 */

const RETRY_DELAY_MS = 5000;

/**
 * The terminal's own numbers, gathered from the two places they live: the
 * WebView (geometry, buffer, mouse modes, last gesture) and RN (whether the
 * writes those gestures produce actually reached the PTY).
 *
 * `buildIdMatches` is the one field to read first. xterm.html is a Metro asset
 * cached by content hash and untouched by Fast Refresh, so the device can be
 * running a stale page against a fresh bundle - which looks identical to a fix
 * that did not work, and cost this investigation three false negatives.
 */
async function buildTerminalPayload(): Promise<unknown> {
  const terminal = getInspectTerminal();
  if (!terminal) throw new Error('No terminal pane mounted (open a task and select the Terminal tab)');
  const page = await terminal.evaluate('window.__kangenticTerminal.probe()');
  const loadedBuildId =
    typeof page === 'object' && page !== null ? (page as Record<string, unknown>).buildId : undefined;
  return {
    sessionId: terminal.sessionId,
    expectedBuildId: terminal.expectedBuildId,
    loadedBuildId: loadedBuildId ?? null,
    buildIdMatches: loadedBuildId === terminal.expectedBuildId,
    writes: terminal.writeStats(),
    page,
  };
}

/** Exported for the unit tests; the bridge below is its only app consumer. */
export async function buildInspectPayload(request: Pick<InspectRequest, 'kind' | 'argument'>): Promise<unknown> {
  switch (request.kind) {
    case 'terminal':
      return buildTerminalPayload();
    case 'terminal-eval': {
      const terminal = getInspectTerminal();
      if (!terminal) throw new Error('No terminal pane mounted (open a task and select the Terminal tab)');
      if (!request.argument) throw new Error('terminal-eval needs an expression');
      return terminal.evaluate(request.argument);
    }
    case 'connection': {
      const channel = useChannelStore.getState();
      return {
        transportState: channel.transportState,
        established: channel.established,
        rekeyCount: channel.rekeyCount,
        relayUrl: channel.relayUrl,
        pairedState: channel.pairedState,
      };
    }
    // The pairing ceremony runs on its OWN transport, so `connection` reports
    // 'idle' throughout it and says nothing about why a ceremony failed. This
    // is the only window into which leg stalled: 'connecting' means the relay
    // socket, 'handshaking' means message 2 never came back from the desktop,
    // and 'awaiting-sas' means the crypto finished and only the taps are left.
    case 'pairing': {
      const machineState = usePairingStore.getState().machineState;
      if (!machineState) return { status: null };
      return {
        status: machineState.status,
        // Never the SAS itself, nor the token: presence is what diagnoses,
        // and both screens already show the digits to the person comparing.
        hasSas: machineState.status === 'awaiting-sas',
        errorKind: machineState.status === 'error' ? machineState.errorKind : null,
        errorMessage: machineState.status === 'error' ? machineState.message : null,
      };
    }
    case 'stores': {
      const boards = useBoardStore.getState();
      const activity = useActivityStore.getState();
      const transcripts = useTranscriptStore.getState();
      const diffs = useDiffStore.getState();
      return {
        board: {
          projects: boards.projects.map((project) => project.id),
          pendingMoves: boards.pendingMoves.length,
          // This phone's grant (protocol 0.33.0): the last snapshot's set,
          // null for a desktop that sends none (every verb granted), and the
          // verbs refused `not-granted` since, which is how a phone with
          // Boards off learns what else it lost.
          grantedCapabilities: boards.grantedCapabilities ?? null,
          refusedCapabilities: [...boards.refusedCapabilities],
          tasksByProject: Object.fromEntries(
            Object.entries(boards.boardsByProjectId).map(([projectId, board]) => [
              projectId,
              { columns: board.columns.length, tasks: Object.keys(board.tasksById).length },
            ]),
          ),
          // The board row's lifecycle fields, for every task that carries
          // any: the preparing label and the Resume gate (protocol 0.16.0),
          // the paused fact (0.17.0), which a paused task in Done carries
          // without the gate, the session it names for held chat (0.27.0), and
          // the Pause gate (0.18.0). A task the desktop keeps sessionless for
          // one of them shows here with a null sessionId.
          inFlightTasks: Object.values(boards.boardsByProjectId).flatMap((board) =>
            Object.values(board.tasksById)
              .filter((task) => hasSpawnLabel(task) || task.resumable === true || task.paused === true || task.pausable === true)
              .map((task) => ({
                taskId: task.id,
                sessionId: task.session_id,
                spawnProgress: task.spawn_progress ?? null,
                resumable: task.resumable ?? null,
                paused: task.paused ?? null,
                pausedSessionId: task.paused_session_id ?? null,
                pausable: task.pausable ?? null,
              })),
          ),
        },
        activity: Object.values(activity.bySessionId).map((entry) => ({
          sessionId: entry.sessionId,
          taskId: entry.taskId,
          state: entry.state,
          feedStatus: entry.feedStatus,
          // The desktop's lifecycle status (live from protocol 0.16.0's
          // `status` pushes). Distinct from feedStatus, and worth seeing next
          // to it: a parked session reads 'suspended' here while feedStatus
          // is still 'live'.
          sessionStatus: entry.sessionStatus,
          resuming: entry.resuming,
          resumable: entry.resumable,
          awaitedPromptId: entry.awaitedPromptId,
          unreadCount: entry.unreadCount,
        })),
        pendingSuccessors: Object.entries(activity.pendingSuccessorByTaskId).map(([taskId, pending]) => ({
          taskId,
          sessionId: pending.sessionId,
          endedSessionId: pending.endedSessionId,
        })),
        transcript: Object.entries(transcripts.bySessionId).map(([sessionId, window]) => ({
          sessionId,
          startIndex: window.startIndex,
          entries: window.entries.length,
          totalEntries: window.totalEntries,
          revision: window.revision,
          needsTailFetch: window.needsTailFetch,
        })),
        diff: Object.entries(diffs.byKey).map(([diffKey, diffState]) => ({
          diffKey,
          scope: diffState.scope,
          files: diffState.fileList?.files.length ?? 0,
          status: diffState.fileListStatus,
          stale: diffState.stale,
        })),
      };
    }
    case 'subscriptions': {
      const subscriptions = getInspectSubscriptions();
      if (!subscriptions) throw new Error('No active connection (SubscriptionManager not registered)');
      return subscriptions.debugSnapshot();
    }
    case 'feed-stats':
      // `unbufferedListeners` is the diagnostic half: a consumer attached to a
      // session with no ring. Brief and normal mid-swap (the pane has rebound
      // to the successor, the screen has not retained it yet); a persistent
      // entry is a leaked subscription.
      return { rings: getTerminalFeedStats(), unbufferedListeners: getUnbufferedListenerSessionIds() };
    case 'route': {
      const route = getInspectRoute();
      if (!route) throw new Error('Route probe not mounted (is the app UI up?)');
      return route;
    }
  }
}

export function startInspectBridge(): () => void {
  let stopped = false;
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  function scheduleRetry(): void {
    if (stopped || retryTimer !== null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, RETRY_DELAY_MS);
  }

  function connect(): void {
    if (stopped) return;
    const nextSocket = new WebSocket(`ws://127.0.0.1:${INSPECT_PORT}`);
    socket = nextSocket;
    nextSocket.onopen = () => {
      nextSocket.send(encodeInspectHello());
    };
    nextSocket.onmessage = (event: { data: unknown }) => {
      const request = decodeInspectRequest(event.data);
      if (request === null) return;
      // Awaited: the terminal kinds round-trip through the WebView, so a payload
      // is not always available synchronously.
      buildInspectPayload(request)
        .then((payload) => {
          nextSocket.send(encodeInspectResponse({ type: 'response', id: request.id, ok: true, payload }));
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'inspect request failed';
          nextSocket.send(encodeInspectResponse({ type: 'response', id: request.id, ok: false, error: message }));
        });
    };
    nextSocket.onerror = () => {
      // onclose follows; the retry is scheduled there.
    };
    nextSocket.onclose = () => {
      if (socket === nextSocket) socket = null;
      scheduleRetry();
    };
  }

  connect();

  return () => {
    stopped = true;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    socket?.close();
    socket = null;
  };
}
