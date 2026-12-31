# Architecture

Kangentic Mobile is a companion app that remote-controls agent sessions running in the desktop
[Kangentic](https://github.com/Kangentic/kangentic) app. This document describes the
architecture as of App Phase 2 (the core remote-control experience); see `CLAUDE.md`'s Project
Structure for the current layout. The durable research behind these decisions lives in the desktop repo's
[`docs/research/mobile-companion-app.md`](https://github.com/Kangentic/kangentic/blob/main/docs/research/mobile-companion-app.md);
this document is the implementation-facing summary and is authoritative where the two disagree
(notably the pairing ceremony, see below).

## Overview

```
  Desktop (Kangentic)                            Phone (Kangentic Mobile)
  mobile-bridge module                           Expo / React Native app
  - device identity + roster    QR pairing       - device identity (Keychain/
  - capability router          <=============>     Keystore)
  - session/board/diff feeds    (token-PSK + SAS) - board + conversation UI
        |                                                |
        |  outbound WSS                    outbound WSS  |
        +-----------> [ blind relay ] <------------------+
        |             (ciphertext only,                  |
        |              self-hostable: relay)              |
        +===== Noise KK secure channel (E2E) =============+
        +---- Expo Push (E2E-encrypted blob -> NSE / Notifee handler) -->+
```

A later phase adds a WebRTC data channel upgrade for direct P2P; the relay remains the permanent
fallback for the networks that cannot punch through.

## Repos and boundaries

- **`kangentic`** (desktop, this app's counterpart): hosts a `mobile-bridge` module that exposes
  session, board, diff, and activity feeds to paired devices, and is the source of truth for the
  `@kangentic/protocol` npm package.
- **`@kangentic/protocol`**: the wire schema, the shared Noise KK implementation, capability
  verbs, and transcript/board/activity event types. Published from the desktop repo; this app
  never forks or redeclares these types (see `.claude/rules/protocol-types-from-package.md`).
- **`relay`** (separate, open-source repo): a stateless, self-hostable blind
  byte-forwarder. It authenticates nothing and reads nothing beyond ciphertext framing.
- **`mobile`** (this repo): the Expo/React Native client.

The pairing, transport, and capability layer is **accountless** by design: it works identically
self-hosted or on a Kangentic-hosted relay, and a Kangentic account is only ever relevant to
using the hosted relay past a free cap. See `.claude/rules/accountless-core.md`.

## Pairing

The desktop displays a QR code; the phone scans it. The desktop is the trust root. The QR
carries, and nothing more:

1. The desktop's static X25519 public key.
2. A short-lived (~10 minute), single-use, high-entropy (>=128-bit) pairing token.
3. The relay address.
4. The protocol version.

It never carries a long-lived secret. The token is mixed into the Noise handshake as a
**pre-shared key (PSK)**; see `docs/security.md` for why this is deliberately not a PAKE. The
token stays in the QR and goes nowhere else: the relay slot both peers dial is *derived* from
it (`derivePairingSlotId`), never the token itself, because the slot travels in cleartext in
the relay URL. After the handshake, both sides derive a **Short Authentication String (SAS)**
from the transcript hash and display it on both screens; the user confirms the two match before
the pairing completes. On success, the desktop signs the phone's public key into a device roster with a
per-device capability set. The roster, not the relay, is the source of truth for who is paired.

## Secure channel

Every session runs a **Noise KK** handshake (`Noise_KK_25519_ChaChaPoly_BLAKE2s`): both static
keys are pre-messages from pairing, so there is no trust-on-first-use and neither identity ever
travels on the wire in the clear. The desktop always initiates the handshake and owns the ~2
minute rekey timer; the phone is the responder, reacting identically to the very first handshake
and to every later peer-initiated rekey.

- Version negotiation is bound into the Noise prologue; a differing prologue fails the handshake
  outright, closing downgrade attacks.
- No state-changing command may ride the first Noise message (it is replayable pre-ephemeral).
- Sessions rekey roughly every 2 minutes (WireGuard's `REKEY_AFTER_TIME`) for bounded
  post-compromise security.
- The two directions switch keys at different moments across a rekey. The phone SENDS under the
  new keys from the moment it writes msg2: delivery is in order, so the desktop has always read
  msg2 before anything sealed after it. But the desktop keeps sealing under the old keys until
  msg2 reaches it, so the phone also keeps its superseded RECEIVE streams
  (`src/channel/receiveStreams.ts`): up to 8 generations, each for at most 180 s after it was
  superseded, all dropped the moment a frame opens under a newer one, and cleared on every
  reset. Before task #109 the phone dropped every desktop frame sent in that window, which lost
  responses (a full request timeout) and terminal deltas. This is WireGuard's responder rule: wait
  for a packet under the new keys before giving up the previous ones.
- Per-direction 64-bit counter nonces are implicit and strictly sequential: a frame opens only
  under the exact counter the receiver expects next, so a replayed, reordered, or skipped frame
  fails to authenticate and is dropped. A sealed frame that never leaves the phone therefore
  desyncs that direction until the next handshake, which is why `SessionManager.sendBestEffort`
  refuses to seal when the transport cannot carry the frame.
- The desktop may send a `heartbeat` message on an established session; the phone answers it
  with a `heartbeat` of its own, sealed best-effort inside the frame handler under the current
  send stream (`SessionManager.handleApplicationFrame`). That is the cheap liveness probe a
  rekey is not: one frame each way, no verb dispatch, and no new keys for anything in flight to
  cross. An inbound heartbeat is also a keepalive wake source on a backgrounded phone, as a
  rekey is (`connectionManager`), which is what lets the desktop probe presence with one. No
  desktop sends one yet (0.45.0 still probes with a rekey), so this is the phone half, ready
  ahead of it. The phone answers and never originates one, which is what rules out an echo loop
  between the two peers.
- A **deliberate** teardown (unpairing, on either side) seals an empty `FrameTag.Final` frame
  before the socket closes, and receiving one is acted on as revocation: the desktop drops the
  phone from its roster immediately, and the phone clears its pairing and returns to the
  unpaired home (`connectionManager`'s remote-close handler). Backgrounding and reconnects stay
  silent on purpose - the phone intends to return - and an involuntary teardown (killed app,
  dead network) cannot announce anything at all.
- Crypto library: `@kangentic/protocol` is pure TypeScript on `@noble/curves`/`@noble/hashes`/
  `@noble/ciphers` - no native crypto module. The exact same handshake and `secretstream`-style
  AEAD framing code runs on Node (the desktop) and on Hermes (this app), tested once against
  official Noise test vectors. The app adds only `react-native-get-random-values` (Hermes has no
  built-in `crypto.getRandomValues`, which the protocol's key generation needs) and
  `@bacons/text-decoder` (Hermes has `TextEncoder` but not `TextDecoder`).

## Capability allowlist

The encrypted channel proves *which* device is connected; a separate, desktop-enforced layer
decides *what* it may do:

| Verb | Purpose |
|------|---------|
| `read-stream` | Subscribe one session's live feeds: raw PTY tail, activity/usage/permission telemetry, and chunked transcript deltas; its `transcript-window` action serves byte-budgeted history pages (the subscribe response carries the scrollback snapshot and the outstanding `awaitedPromptId`). `transcript-window` alone needs no LIVE session (protocol 0.10.0): it reads session records plus their on-disk JSONL, which is what lets a completed task's conversation be read after its agent is gone. Every other action still requires one. |
| `read-board` | Project list (no `projectId`, carrying the desktop's project groups since 0.11.0), a board snapshot + live board-change subscription, or - via the `archived` action (0.10.0) - a one-shot page of COMPLETED tasks with each one's lifetime session summary. Archived tasks are deliberately not in the snapshot: a board subscription re-snapshots on every change, and the archive only grows. |
| `read-diff` | A task's diff file list (+ a live change-signal watch) or one file's old/new content. With no `taskId` (protocol 0.20.0) it diffs the PROJECT FOLDER against the project's default base branch, a Command Terminal's Changes, and its pings carry `projectId` instead. Its `pull-request-checks` action (protocol 0.34.0) names a task and answers the checks on its pull request, read by the desktop from the host, or null |
| `send-user-message` | Send a composed message into an agent session (bracketed paste desktop-side). Since protocol 0.32.0 it may carry `uploadIds`, finished `upload-attachment` uploads pasted ahead of the text (which may then be empty), refused for a held session with `upload-needs-live-session`. Its `pull-request-problems` action (protocol 0.34.0) names a task and carries no text: the desktop writes the message from the pull request's conflict and failed checks, and answers `sent`, or `held` for the task's next agent |
| `move-task` | Move a task between board columns. Since protocol 0.34.0 a move into To Do or Done that would delete work is refused `unsaved-work` with the counts, until it carries `confirmUnsavedWork` (see Moving to To Do or Done below) |
| `answer-permission-prompt` | Respond to an outstanding agent permission prompt |
| `interactive-terminal` | Raw keystroke write to the session PTY (full terminal parity) |
| `board-tool-read` | The allowlisted read half of the desktop's task/backlog command registry (search, stats, transcripts, ...). A completed task's Summary reads `get_task_report` (protocol 0.24.0: its route, span, commits and per-file changes) and falls back to `find_task` when an older desktop refuses it |
| `board-tool-write` | The allowlisted mutate half (create/update/delete task, backlog CRUD, link PR, ...). Since protocol 0.32.0 `create_task` and `update_task` take `uploadIds` (finished uploads, stored as the task's attachments and consumed), and the desktop refuses desktop-path `attachments` from a phone |
| `register-push` | Register/unregister this device's Expo push token plus its 32-byte notification-decrypt key with the desktop's push notifier (it only lets the desktop send the device ciphertext) |
| `start-session` | Ask the desktop to start or resume a task's agent session (protocol 0.15.0). The desktop answers when the start is ACCEPTED, `outcome: 'starting'` or `'live'`, not when the agent is up; the successor then arrives as the same board and stream events a column move produces. The phone sends it for Resume on a paused task, gated on the board row's `resumable` flag (protocol 0.16.0, see Resume below), so no earlier desktop ever receives it, and with `trigger: 'open'` for the resume on open, gated on the snapshot's `resumeOnOpenOffered` (protocol 0.28.0, answered `not-eligible` when the desktop does nothing; see Resume on open below). The session screen's "Start again" for an ended session is a follow-up (a button on the swap veil during the waiting phase) |
| `pause-session` | Ask the desktop to pause a task's LIVE session exactly as its Pause button does (protocol 0.18.0): keyed by task, the conversation kept for a later Resume, and the pause sticks on an auto-spawn column. The desktop answers `{ ok }` when the pause is ACCEPTED (recorded), while the agent shuts down behind it; the paused row then arrives as a board event. The phone sends it only from the long-press hub's Pause, gated on the board row's `pausable` (see Pause below) |
| `command-terminal` | Start or stop a Command Terminal (protocol 0.20.0): the AGENT CLI the desktop's Ctrl+Shift+P layer runs at a project's root, with no task. `start` names only the project (no command, branch, model or effort); the desktop runs its own New terminal path unattended and answers `{ ok, sessionId, slot, name }` once the session exists. `stop` names the session and ends only a Command Terminal. Protocol 0.24.0 adds `list-earlier`, which names the project and answers the desktop panel's Earlier list (ended conversations that can still be resumed, newest first, none a live terminal holds), and `resume`, which names the project and an `agentSessionId` from that list and is answered as a start, with the conversation's own name. Refusals carry typed codes (`command-terminal-limit`, `unknown-project`, `agent-unavailable`, `command-terminal-start-failed`, `not-command-terminal`, `unknown-session`, and for a resume `conversation-gone` and `conversation-open`). The phone shows Terminals only where a snapshot's `commandTerminalsOffered` says the desktop serves it AND this device holds it, and sends the two 0.24.0 actions only where `earlierConversationsOffered` says so (see Command Terminals below) |
| `upload-attachment` | Send a picked file to the desktop (protocol 0.32.0, task #172). Bytes go IN, in pieces, into a folder the desktop chooses: `begin` names the project, a file name, a type hint and the size and is answered with an upload id and the piece size; `piece` carries base64url data from the bytes the desktop holds (the last piece again is a no-op); `status` says how many arrived, which is how a send resumes after a reconnect; `finish` closes it; `discard` drops one; `paste` pastes finished uploads into a live session's input as a desktop drop does, with no Enter. At most 10 MiB an upload. Every upload is bound to the device and the project. The phone never names a path and nothing is read back. Refusals carry typed codes (`attachment-too-large`, `upload-out-of-order`, `unknown-upload`, `upload-incomplete`, `upload-limit`, `upload-needs-live-session`, `upload-not-on-host`). The paperclip is live only where a snapshot's `attachmentsOffered` says so (see Attachments from the phone below) |

**There is no shell, file-read, or arbitrary-command verb in the protocol.** It is absent, not
filtered. `answer-permission-prompt` is the most sensitive verb: the phone renders exactly what
is being approved, and the desktop enforces that the response binds to a specific outstanding
prompt id (`${sessionId}:${toolUseId}`, also covering `AskUserQuestion`/`ExitPlanMode` pauses,
which ride the same permission machinery). `command-terminal` is the one verb whose name
reads like a command channel, and is not one: it starts the project's agent CLI, never a shell,
the phone names no command, and the desktop ends a terminal the moment its agent exits, so no
bare shell is ever left for `interactive-terminal` to type into (the phone's half of that
promise is under Command Terminals below). `upload-attachment` is not a file verb in that sense
either: it carries bytes IN to a folder the desktop picks and caps, the phone names no path, and
nothing on the desktop is ever read back to the phone. The default pairing grant is ALL FOURTEEN verbs
(`DEFAULT_PAIRING_CAPABILITIES` in the desktop's `pairing-service.ts`): pairing proves
possession of both devices, so pairing is the approval, and the desktop's Mobile Devices
settings narrow a device after the fact to View only (`read-stream`, `read-board`,
`read-diff`, `board-tool-read`, `register-push`), Full control (every verb, including any a
later protocol adds) or a Custom set. The level rules live in the protocol package
(`MOBILE_VIEW_VERBS`, `MOBILE_CONTROL_VERBS`, `levelForCapabilities`, protocol 0.33.0), so the
desktop dialog and the phone's Devices screen read the same partition. What the phone does with
a narrowed grant is under A narrowed phone below. The `board-tool-*` surface is NOT
MCP: the `tool` name is the desktop's internal command-registry key, dispatched as a direct
function call against a hand-classified allowlist (raw-SQL and code-execution tools are
excluded desktop-side, and the protocol package's `BOARD_TOOL_READ_NAMES`/
`BOARD_TOOL_WRITE_NAMES` tuples keep both sides in lockstep).

### A narrowed phone (protocol 0.33.0, task #177)

The desktop's router refuses an ungranted verb whatever the phone shows, so this is about drawing
honest controls, not enforcement. Three things tell the phone its grant:

- **`grantedCapabilities`** on every read-board snapshot. An older desktop sends none, and the
  phone then treats every verb as granted. On a desktop that sends it, the four `*Offered` flags
  equal the grant (its `read-board.ts`), so once the grant is known a false flag means "not
  granted" and the control dims instead of hiding. Protocol 0.34.0's `pullRequestChecksOffered` is
  not one of the four: it says what the desktop serves, whatever this phone holds, so absent draws
  nothing and the phone checks `read-diff` itself. It also marks a desktop that refuses a move over
  unsaved work (see Moving to To Do or Done below), and is read for that without the grant.
- **`grant-changed`**, a board change that asks the phone to re-read. The desktop sends it to
  every project when the phone watches no board, so a phone with Boards off still hears Boards
  come back; the phone then re-runs the bootstrap (`connectionManager`'s `onGrantChanged`).
- **`not-granted`**, the refusal code. `VerbClient.onNotGranted` drops the verb from the phone's
  copy (`boardStore.markNotGranted`) until the next snapshot, so a tap that raced a narrowing dims
  its control at once.

The grant is device-wide state in `boardStore` (`grantedCapabilities`, `refusedCapabilities`,
`selectIsGranted`, `useGranted`), kept across a reconnect so controls do not flash live, and
cleared on unpair.

**What the phone draws (the signed-off design, 2026-12-06).** A control the phone may not use stays
in place, dimmed to `theme.dimmedOpacity` (0.4), with an inert press and
`accessibilityState.disabled`, and nothing says why: a dimmed control still shows what the app can
do. The one exception is the message composer, which is not drawn without `send-user-message`.
Beyond that:

- **Session lenses.** Terminal and Chat need `read-stream`, Changes `read-diff`. The lens shown is
  derived (`grantedSessionMode` in `src/screens/task/sessionModes.ts`, `completedModeShown` in
  `src/screens/completed/completedModes.ts` for a completed task) and never written into the person's choice, so a regrant puts them back where
  they were. With every lens off the pane reads "Agent output is off for this phone".
- **Boards off.** The Agents feed and the Board read "Boards are off for this phone", ahead of the
  Connecting state, since the bootstrap's project list is itself a `read-board`.
- **Notifications off.** Settings' mode and categories dim and keep what was saved, the status line
  reads the registration as it moves, and the background keepalive stops.
- **Edit task** still opens from a sessionless card, read-only.
- **Devices** shows a Permissions row: the level and what is on, in the desktop dialog's own words
  (`src/lib/mobilePermissions.ts`, copied from its `mobile-permission-labels.ts`).

**Requests are gated at the source, not only the UI:** no snippet peeks or pre-warm without
`read-stream`, no diff watch without `read-diff`, no archive read with Boards off, no completed
task transcript without `read-stream`, no Earlier list without `command-terminal`. A `not-granted`
stream refusal is never read as the session ending: `SubscriptionManager` does not report it to
`onStreamRejected`, and `SessionScreen`'s refused-feed signal also needs `read-stream`. A refusal
that raced a narrowing shows no error line at any site, and the crash door drops it. The one
caption that stays is a file's "Upload failed": it says the file did not go, never why, and a
chip without it would look sent.
`src/connection/grantReconcile.ts` acts on the two verbs whose change needs the connection:
`read-stream` re-declares the streams, and `register-push` registers again or marks the status
`capability-denied` and stops the keepalive.

**With Boards off the phone knows little else.** No snapshot can arrive, so the rest of the grant
stays frozen at its last value, and the other controls look live until a tap is refused
`not-granted`, which dims that one control. The same holds for Notifications: taken together with
Boards, the desktop drops the registration while the phone's status still reads registered. When
both come back, nothing `grantReconcile` compares has changed for `register-push`, and the
bootstrap that `grant-changed` re-runs repairs it instead: its project list reports
`pushRegistered: false` and the phone registers again (`runBootstrap`'s push repair, protocol
0.30.0).

## App structure

```
app/              # expo-router route wrappers (thin - render the src/screens/ implementation)
  task/[taskId]/  # index = the Session view (terminal/chat lenses; the header's column chip
                  #   opens the move-task sheet, its title the task-details sheet)
  file-diff.tsx   # the per-file diff, pushed over the session's Changes
  command-terminal.tsx  # an open Command Terminal (its own screen); command-terminals.tsx and
                  #   command-terminal-actions.tsx are its two form sheets
  workflow.tsx    # one workflow's view (its own screen); workflows.tsx is the form sheet
                  #   listing a project's workflows (protocol 0.21.0)
src/
  screens/        # TriageHome (+ home/ empty states), Board, task/ (SessionScreen + lenses),
                  #   board/ (the Board's card connector and its Workflows button),
                  #   workflow/ (the workflow view), terminals/ (the Command Terminal screen,
                  #   the Board's Terminals button; its two sheets sit with the other sheet
                  #   screens), completed/ (a completed task's Summary header strip and report
                  #   cards, and its Description), FileDiff, Pairing (Scan/Confirm), Settings,
                  #   Devices
  components/      # Design system + conversation/ cells and prompt cards, terminal/ pane +
                  #   quick keys, board/ sheets, composer/, diff/ line cells
  pairing/         # QR validation, device identity, the IKpsk0 pairing state machine, trust anchor storage
  channel/         # Relay WebSocket transport, KK session manager (responder), slot derivation,
                  #   capability client, typed verb client, feed router, subscription manager
  connection/      # The lifecycle composer: AppState-driven connect/dispose, bootstrap,
                  #   store feed glue, the actions API screens call
  conversation/    # Pure transcript-cell flattener, prompt keystrokes, pending-prompt summary
  terminal/        # Pure liveTail PTY cleaner, key sequences, WebView bridge protocol,
                  #   the generated self-contained xterm.html asset
  diff/            # Pure unified-diff line computation (jsdiff) + path display helpers
  workflow/        # Pure workflow rules ported from the desktop: state and color, who may move
                  #   a card, the waiting footer, the get_workflow/list_workflows readers and
                  #   the workflow view's sections
  taskReport/      # Pure completed-task Summary rules ported from the desktop's completed view:
                  #   its formats, the header strip, the find_task fallback reader, and the
                  #   Summary list's rows
  notifications/   # Push registration, E2E blob decrypt, notifee channels, local notifier,
                  #   foreground service, background push task, tap routing (tap routing
                  #   and rich display are cross-platform; the iOS half decrypts in
                  #   the Notification Service Extension under targets/nse/). tapRouter
                  #   publishes a pending navigation and never navigates itself
  navigation/      # The pending-navigation slot + PendingNavigationRunner: the only code that
                  #   performs a navigation published from outside React. Exists because
                  #   expo-router's imperative router throws until the navigation container
                  #   commits and only enqueues after that, so a call from outside React
                  #   fails or is lost (fatal through SDK 57: the iOS 0.6.3 build 13
                  #   cold-start crash). Also screenTracking: the root layout's ScreenTracker
                  #   and the lens hook, which tell the crash reporter and usage analytics
                  #   which screen is showing. The runner also counts a notification tap
                  #   (notification_opened) once it has performed it
  state/           # Zustand stores (activity/board/transcript/diff/channel/settings/readingView/
                  #   resume/commandTerminal/workflow/questionRound) + the non-Zustand
                  #   terminalFeed PTY ring buffers + fullBoardWants, the boards opened in
                  #   full, which every connection reads + connectionBreadcrumbs, which
                  #   watches the channel and board stores and puts the connection's life on
                  #   the crash-report trail
  voice/           # Dictation hook over the OS speech engines
  observability/   # Sentry crash reporting: the ONLY module allowed to import the SDK, plus
                  #   the pure event/breadcrumb scrubber (lint-enforced, crash-reporting-scope.md),
                  #   reportContext (the screen and lens tags, the relay_dial_id tag and the
                  #   app's two breadcrumb trails) and reportVocabulary (the closed sets those
                  #   values come from, and the dial id's pinned format)
  analytics/       # Usage analytics to Kangentic's own Umami (task #173). analytics.ts is the
                  #   one door call sites import and the only code that posts; umamiClient
                  #   (pure: when a payload may leave), umamiPayload (pure: the body and the
                  #   frozen User-Agents) and analyticsVocabulary (pure: the nine events, their
                  #   closed data, the format pins and the page for each screen and lens).
                  #   Banned from the same directories as Sentry (usage-analytics-scope.md)
  lib/             # Shared pure utilities (crypto polyfills, randomUuid)
```

**Usage analytics (task #173).** Store builds send a page view per screen and nine named
events to `https://analytics.kangentic.com/api/send`, Umami's web payload with a random
analytics ID as its `id`. The client sends nothing until the ID and the Settings switch are read,
the pairing is known (nothing at all while it is the reviewer demo) and a first page exists; up
to fifty payloads wait until then. A page is the route template from `useSegments()` plus the
lens, so a task ID never reaches a URL, and a lens screen's view waits for its lens so one view
carries both. Views stop in the background and the current one is re-sent on every return to the
foreground, because Umami counts a day's users from that day's views. Each event is counted where
the action succeeded: `message_sent` and `prompt_answered` once the desktop accepted them (a
message the desktop never answered for counts once the chat shows it, task #188),
`attachment_sent` once the file was delivered (pasted into a session, or carried by the task it
rode), `task_created` and `task_moved` in their sheets' success paths, `paired` on the confirm
screen, `notification_opened` in the pending-navigation runner, and `app_launch` queued by
`startAnalytics()` after the settings hydrate. `first_launch` (task #178) is queued there too, on
the install's first launch only: the settings store marks it when hydrate makes and stores a new
analytics ID and finds no other saved setting, and the boards count new users by it. The
directories banned from the crash reporter are banned from this door too, so they pass plain data
out instead. Full detail: the Usage analytics section of [docs/security.md](security.md) and
`.claude/rules/usage-analytics-scope.md`.

Route files under `app/` are thin wrappers that render the matching `src/screens/` implementation
(e.g. `app/pair.tsx` renders `PairingScanScreen`); this keeps the documented `src/` layout as the
place screen logic actually lives while still getting expo-router's file-based routing. In Phase 1
the pairing on-ramp is the in-app camera scan (or the paste-link fallback) inside
`PairingScanScreen`. OS-level deep-link routing of a REAL `kangentic-pair://` URI is still not
wired. The pairing payload is a base64url blob in the URI authority (not a `/pair` path), so
routing it needs a handler that feeds the captured URL through the same `validateScannedQr` then
`beginPairing` path; that lands in a later phase, and deliberately so - a real payload carries an
attacker-chosen desktop key and relay address, both of which pairing pins for every later session,
so honouring one from an arbitrary web page or message is a capability that needs its own threat
model rather than a few lines of plumbing.

`app/+native-intent.ts` DOES exist and handles exactly one URL: the reviewer/demo code
`kangentic-pair://demo`, which it rewrites to `/pair?demo=1`. That is safe under the paragraph
above precisely because it carries no attacker-controlled data - it is a compile-time constant,
it is refused when the phone is already paired, and it can only ever show on-device fixture
content. See `src/demo/demoIdentity.ts`.

Navigation: an activity-triage home (Needs you / Working / Idle) plus a swipeable Board tab,
both live off the channel feeds. Opening a task is full-screen with a bottom tab bar
(Conversation-terminal / Terminal / Changes) and the active tab's input pinned at the bottom
(the composer on Conversation, the quick-key bar + terminal input row on Terminal). All three
tab pages stay mounted as absolutely-positioned siblings, only the active one visible, so the
terminal WebView never reloads and the conversation keeps scroll position; tab switching is
tap-only. This replaced a `PagerView` that was configured `scrollEnabled={false}` and so
contributed no scrolling at all, only page management that the screen's `mode` state already
does. Visibility is opacity plus zIndex rather than `display: 'none'`, which would drop the
WebView's surface and force the terminal to re-create its GL context on every lens switch, and
each hidden pane is taken out of the accessibility tree explicitly.

The connection lifecycle (`src/connection/connectionManager.ts`) connects while the app is
foregrounded and paired, and disposes on background: iOS suspends sockets within seconds
anyway, and remote E2E push covers the away-from-app case. The one exception is Android with
`backgroundNotificationsMode: 'foreground-service'` (the default): with an established
connection, backgrounding keeps the channel alive under a notifee foreground service and starts
the local notifier instead of disposing.

**That keepalive is bounded to five minutes** (`BACKGROUND_KEEPALIVE_MAX_MS`), after which it
stops the service and disposes the channel, handing alerting to remote push. Three reasons, and
the bound is not tunable upward without revisiting all three. Android 15+ gives a `dataSync`
foreground service a 6h/24h budget and kills the process on overrun; notifee 9.1.8
exposes no `Service.onTimeout` hook, so there is no signal to react to (this sentence used to go on
"and a JS timer is the only bound available", which stopped being true when the native stop alarm
below was built); and an unbounded service held the process resident for hours at a time, which is
how it bears on the REACT-NATIVE-5 OOM. Note what that third reason is NOT: the background path
does not leak, and four measured probes in the developer guide say so. The leak is in the
FOREGROUND path (a session screen retains its native view subtree per open), and an
always-resident process is simply what stopped an OS kill from ever resetting that accumulation.
The ceiling makes the process reapable again.

**The bound is enforced twice in JS, because once was not enough** (and, since 0.8.0+13 showed
twice was not enough either, once natively; see the stop alarm below). MOBILE-3 recurred on a build that
already had the timer above (it has shipped since versionCode 5), and the two crash events say
plainly what happened: the app went to background, never returned, and the process was still alive
7h10m and 14h14m later with the service running. RN services every `setTimeout` from a
Choreographer frame callback (**inferred** from RN's timer internals, not measured on a device), so
the ceiling timer is only ever as reliable as frame delivery to a
backgrounded app. **Measured since, and it did not hold up the way the inference suggested.**
On an API 36 emulator (2026-10-06, trace release build) the ceiling timer fired on time, at 300022
ms, with the display verifiably off (`mWakefulness=Asleep`, `Display State=OFF`), just as it did
with the display on (300007 ms). So "no display, so no frames" does not stall it. That emulator
was plugged in and never deep-slept, so deep sleep on a real phone is still unmeasured. It is
also an unlikely culprit (inferred): deep sleep pauses the uptime clock the dataSync budget
accrues on along with the JS timers, so a phone that reached 6h of budget had hours of awake time
for a 5-minute timer. What actually kept JS from stopping the service in the field is still
unknown. The likelier shape is a JS thread that never ran the stop at all, which is part of why
the native stop alarm below exists. The ceiling is also checked against the **wall clock**
(`enforceKeepaliveCeiling`) from the two wake sources that reach JS by another route: the desktop's
~2 minute rekey, which arrives as an inbound relay frame, and a transport state change (the shape a
closed laptop takes, where the socket drops, redials and parks on an empty slot, and no rekey ever
arrives again). How late that check can land, when the timer has not fired, depends on who is still
there (read from source, task #198). While the phone can reach the relay and the desktop is there,
it is one rekey interval past the ceiling at worst, rather than never. Once the desktop is gone,
the next state change is the relay closing the parked socket (4408), so the check waits on that
relay's `PARK_TIMEOUT_MS`: inside one rekey interval at the default 60 s, but possibly after the
native stop alarm below on a relay that parks for more than the two minutes between the ceiling and
that alarm. With the relay out of reach the check does not run again after the drop until a dial
opens, because a failed redial raises no new state. In those last two cases the alarm is the bound
that holds. Returning to the foreground needs no ceiling check of its own: the `'active'` transition
stops the keepalive outright. What it does need is a **dial**: a keepalive that survived the stretch
leaves `activeConnection` in place, so `openConnection()` has nothing to open, and if the socket
died while the phone was away the transport is mid-backoff with its retry timer ratcheted towards
`RelayTransport`'s 15 s cap. The `'active'` branch therefore also calls the transport's
`redialNow()` (a `RedialableTransport`, a mobile-local extension of the protocol's `Transport`),
which clears the armed timer, resets the ladder and dials at once; on a healthy socket it is a
no-op. Before that kick existed the app waited out the backoff remainder on every foreground
after a dead-socket stretch (board task #70). The kick cannot see the other shape a dead socket
takes, and it is the one measured on a release build: a network stall the OS never reports leaves
the transport reading `connected` and the session `established` while the relay has stopped
hearing the phone and the desktop has marked it absent and dropped its subscriptions. So the
`'active'` branch also sends one cheap request (the project list) with a 3 s deadline, and a
request nobody answers forces a fresh dial (`redialNow({ force: true })`, which abandons the
open socket). Read "nobody answers" strictly. A desktop that REFUSES the verb has answered, and
the probe is deliberately issued through `capabilities` rather than `verbs` so that a narrowed
device's `ok: false` resolves rather than throws. A rekey landing inside the 3 s window is the
other one: it could lose the probe's ANSWER, sealed by the desktop under the old keys after the
phone had switched, exactly as a dead socket would, while proving the socket is alive (the phone
received the frame). So the probe carries a rekey epoch alongside the established epoch and
treats that verdict as stale. (This used to say the rekey lost the probe itself, which had the
direction backwards; since task #109 the phone keeps the superseded receive streams, so the
answer now opens and the guard is a backstop.) A slow desktop is the third: any event or
capability-response that arrives while the probe waits answers its question, so the deadline
leaves the socket alone. Measured on the Pixel (task #107): a board update arrived 2.2 s into a
probe whose own answer took longer than 3 s, and the forced redial that followed cost about 8 s.
A desktop heartbeat does not count. It is the desktop's presence probe, sent to a phone it
suspects is gone, and it keeps arriving in exactly the stall above, where the relay has stopped
hearing the phone. All three guards only ever SUPPRESS a teardown; none can add one. The
measurement recipe and the numbers are in the developer guide's "Measuring the
background-to-foreground reconnect".

Every one of those dials, the kick and the forced redial included, carries a fresh `&dial=<16
hex>` id that `RelayTransport` mints from the CSPRNG for that attempt alone, beside `slot` and
`role`. It exists so that a crash report can be joined to the relay's own record of the same dial
(why an upgrade was rejected, when and how a socket closed), which nothing the phone receives can
say: React Native's WebSocket passes JavaScript no handshake response header. The transport
announces each id through `onDial` (a `DialObservableTransport`, the second mobile-local
extension of `Transport`) before that dial's state change; `connectionManager` writes it to the
channel store, and `src/state/connectionBreadcrumbs.ts` puts it on the report as the
`relay_dial_id` tag, because `src/channel/` may not touch the crash-reporting door. Its own hook
rather than a read on the state listener, because most redials of a failing retry loop raise no
state change at all. What the id is and is not, and why it cannot track anyone, is in
`docs/security.md`'s Relay slots; the wire contract is the desktop repo's
`docs/integrations/mobile-bridge/relay-transport.md`.

**Correction, same issue: the budget does not accumulate across background stretches.** This
section and `connectionManager.ts` both used to reason about exhausting the 6h budget over many
short stretches ("72 separate background stretches"). Android resets that counter whenever the user
brings the app to the foreground, and `startBackgroundKeepalive` has exactly one caller - the
`'background'` transition, gated on an established connection, which needs an `openConnection()`
from `'active'`. Every window is preceded by a foreground visit that resets the counter, so
accumulation is unreachable. The real constraint is stricter: overrunning needs ONE unbroken ~6
hour background stretch in which the service never stopped. What matters is not how many windows
are armed, it is that a single window's teardown always lands - which is why
`src/notifications/foregroundService.ts` owns the native state behind one serialized reconcile
loop, retries a stop rather than swallowing it, and issues an unconditional stop at process start
for a service Android restarted with nothing in JS tracking it. Two ordering details there are
load-bearing rather than incidental: `onAppStateChange` reasserts BEFORE its branches, because the
`'active'` branch's `stopBackgroundKeepalive` returns early exactly when a stop is already owed;
and the notifee runner releases a previously parked resolver before parking a new one, since RN
services timers only while a headless task is active and a stranded one changes timer behaviour
app-wide.

**What that repair could not close, and the native stop alarm that now does.** A stop that fails
every attempt stays owed rather than being swallowed, but "owed" is only worth what the next wake
source is worth - and in the MOBILE-3 shape they vanish together. Hitting the ceiling closes the
channel, so there is no rekey; the phone never returns to the foreground, so there is no AppState
transition; the process never dies, so the boot sweep never runs. This paragraph used to end by
calling the fix "deliberately not built" until the field showed it was needed. It did:
MOBILE-3 recurred on 0.8.0+13 (2026-10-06, a Samsung on Android 16, backgrounded with no foreground
afterwards for 14h12m), a build carrying every JS-side repair above.

So every service start now arms a native **stop alarm** first (`modules/foreground-service-guard`,
a local Expo module):

- `startConnectedForegroundService` arms it synchronously, before `displayNotification` can create
  the service. It is an inexact `setAndAllowWhileIdle` `ELAPSED_REALTIME_WAKEUP` alarm 7 minutes
  out: the 5-minute ceiling plus one ~2-minute rekey interval, the latest the JS wall-clock check
  can land while the relay and the desktop are both there, so the orderly JS teardown gets first
  chance. If the ceiling timer has not fired, the alarm can be first when the relay is out of
  reach, or when the desktop is gone and the relay parks for more than two minutes. It needs no
  exact-alarm permission (denied by default from Android 14), fires in Doze, and can land late but
  never early.
  **Measured** in `dumpsys alarm` on an API 36 emulator, 2026-10-06, at the original 10-minute
  setting: a +7m30s batching window, 75% of the delay, and it fired at the very end of it, 17m29s
  in. That is why the delay was cut to 7 minutes. With JS frozen, the Stay connected
  notification stays up until the alarm, and 75% of 7 minutes puts the latest at about 12m15s.
  A 7-minute reading confirmed it: window +5m15s, latest +12m11s from the arm.
- A stop cancels it only once `notifee.stopForegroundService()` has resolved. The boot sweep goes
  through the same stop, so it also clears an alarm a previous process left armed.
- If it fires, a non-exported `BroadcastReceiver` stops the service on the main thread with no JS
  involvement. It sends notifee's own `app.notifee.core.ForegroundService.STOP` action through
  `startService`, falling back to `stopService` when a background start is refused. **Not a bare
  `stopService`.** Read from the 9.1.8 bytecode, `onStartCommand` keeps the current notification
  id in a static and skips `startForeground` while it is set. Only the STOP branch, or notifee's
  completion callback when the JS runner resolves, clears that static. A bare `stopService` would
  leave it set until JS next ran a stop, and a start arriving first would never call
  `startForeground`, which is a crash of its own. This used to say "the app's flow puts a JS stop
  before every start, so this is a path avoided rather than one observed". What the flow put
  first was the stop's SEND, and MOBILE-J (below) is what the gap between a STOP's send and its
  running costs. Since that fix every start waits for the STOP to have run, which also enforces
  the ordering this path relied on. It is still a path avoided, not one observed: MOBILE-J's
  timing rules it out (below). The STOP intent makes the receiver correct without relying on any
  of that.

That is a single start path to guard, and it is the only one: `asForegroundService` appears in
`foregroundService.ts` and nowhere else (`tests/unit/foregroundServiceStartConfinement.test.ts`
fails if a second appears). The headless push task posts without it, and a sticky restart is not a
start path either, because notifee returns `START_NOT_STICKY` after a start. Three more findings
from the same investigation change how the earlier paragraphs should be read:

- **notifee's stop always resolves.** `Notifee.stopForegroundService` completes with no error even
  after logging "Unable to stop", so the reconcile loop's "every attempt failed" branch defends
  against a bridge failure, not a native one. The field failure is a stop that was never SENT,
  because JS did not run it. Read from the bytecode, not observed failing on a device.
- **Why the crashes land 7 to 14 hours after backgrounding when the budget is 6.** This is **read**
  from AOSP's `ActiveServices.java` through a summarizing fetch, **not measured**. dataSync
  runtime accrues on `SystemClock.uptimeMillis()`, which stops during deep sleep, while the 24h
  window runs on `elapsedRealtime`. A phone asleep for much of the night therefore reaches 6h of
  runtime long after 6h of wall clock. The gaps need no late start: they fit a service started at
  the background transition and never stopped.
- **No newer notifee changes this.** npm `latest` is still 9.1.8, and upstream `main`'s
  `ForegroundService` has no `onTimeout` either. `tests/unit/foregroundServiceGuard.test.ts` pins
  the version and lists what to re-verify on a bump.

The JS ceiling stays the primary bound. It fires first, and it is the only one that also closes
the channel. The alarm only stops the service, so a channel JS never got to close lingers until
the next wake source or until the OS reclaims the process. **Measured** on an API 36 emulator with
the JS ceiling switched off and Android's budget shortened to 20 minutes, at the original
10-minute alarm setting: the alarm stopped the service at 17m29s and the budget passed with no
crash, while the control arm (alarm off too) died at 20m10s with the exact MOBILE-3 exception. The
procedure and the readings are in the developer guide's "Checking the foreground service directly".

**MOBILE-J: a start that reached the system behind a STOP that had not run yet.** MOBILE-3 was a
stop that never came. MOBILE-J (1.5.1+22, one event on one install, a Samsung on Android 17) is
the other half of notifee's contract, `ForegroundServiceDidNotStartInTimeException`: a
`startForegroundService` that was never followed by `startForeground`. The task that took it on
offered two leads, and the event picked one.

- **What the event shows** (its breadcrumbs, UTC). The app went to the background at 09:26:29
  with the screen turning off, so the keepalive started. Two minutes later, starting at
  09:28:31.769, MainActivity resumed and paused twice in about 80 ms around notifee's
  notification-tap trampoline (`NotificationReceiverActivity`), so JS saw `active`,
  `background`, `active`, `background`. The crash came at .851, 4 ms after the last lifecycle
  crumb, with `screen` `/task/[taskId]` and `lens` `terminal`.
- **Ruled out by that timing.** Three causes do not fit:
  - **The start deadline.** An unanswered start fails "a few seconds" after it is sent (the FGS
    troubleshooting page; no default was found in `ActiveServices.java`), and the last start
    before the burst was two minutes earlier.
  - **The native stop alarm.** It was armed at 09:26:30 and cannot fire before about 09:33.
  - **The stale notifee static described above.** It skips `startForeground`, so it too would
    fail at the deadline, not inside an 80 ms burst.
- **Read from the notifee 9.1.8 bytecode.**
  - `onStartCommand` calls `startForeground` synchronously.
  - The STOP branch calls `stopSelf()` with no start id.
  - `displayNotification` resolves after `startForegroundService()` returns.
  - `stopForegroundService` resolves once `startService(STOP)` returns. "Resolved" means the STOP
    was sent, not that it ran.
- **Read from AOSP's `ActiveServices.java`** (main, through a fetch).
  - `stopServiceTokenLocked` skips its last-start-id check for the -1 that `stopSelf()` passes.
  - `bringDownServiceLocked` posts this exact crash when it brings down a service whose start is
    still owed (`fgRequired`). The deadline path reaches the same place through
    `stopServiceLocked`.
  - `sendServiceArgsLocked` waives the obligation for a service that is already foreground.
  - `startServiceInnerLocked` assigns `fgRequired` on every start, so a plain `startService`,
    which is what the STOP is, clears an owed start.
- **Read from the Android 17 behavior-change pages.** `behavior-changes-all`,
  `behavior-changes-17`, the FGS `changes` page and the FGS `troubleshooting` page list nothing
  about foreground services, start deadlines or background-start limits. Android 17 is not the
  cause.
- **The mechanism**, inferred from the reads above and reproduced on an emulator below.
  - The reconcile loop serialized the SENDS of start and stop, not their running.
  - A start declared straight after a stop therefore reached AMS while the STOP was still queued
    on the main thread.
  - The service was not foreground at that moment, for one of two reasons. Our stop releases
    notifee's runner first, and its completion calls `stopForeground(true)`. Or a STOP delivered
    to a stopped service creates an instance only to stop it.
  - So AMS kept the start owed, the STOP's `stopSelf()` brought the service down, and the crash
    was immediate.
  - Had the service still been foreground, AMS would have waived the start, and the STOP would
    have killed the keepalive silently instead.
  - The reverse order is safe. A STOP sent after a start runs behind it on the same thread, and
    its `startService` clears the start's obligation besides.
- **The fix.** `foregroundService.ts` records every stop it issues, the boot sweep and the
  reassert retry included. Before the next start it waits, natively, until notifee's service has
  no record left: `awaitServiceStopped` in `modules/foreground-service-guard`, which polls
  `getRunningServices` for the app's own record.
  - **Why the record works as the signal.** `bringDownServiceLocked` removes it, so "absent"
    means the STOP has run.
  - **Why the wait is native.** RN stops servicing JS timers while the activity is paused unless
    a headless task is running (inferred from RN's `JavaTimerManager`, not measured), which is
    exactly the moment a keepalive starts.
  - **If the bound (2 s) passes**, the start is skipped and the alarm is armed anyway. Sending the
    start there is the crash. The keepalive degrades to a plain background socket, as it does when
    the notification cannot post.
  - **A declaration that lands while the start is waiting supersedes it**, so a burst that ends
    in the foreground sends no start at all.
  - `tests/unit/foregroundService.test.ts` ("the stop-settle wait") pins the ordering.
- **Measured** on emulators (2026-11-21), with a trace release build of the fix and the demo
  pairing. A trace-build Settings switch, **Stop-settle wait**, turns the wait off for the
  control arm. The trigger was a burst of resume-and-pause pairs: `am start` of the app, then of
  the launcher, sent back to back on the device.
  - **API 36** (`default` image, the Settings screen):
    - **Wait off:** the crash in 3 of 3 runs, each within the first few of 20 pairs, every one
      preceded by ActivityManager's "Bringing down service while still waiting for start
      foreground".
    - **Wait on:** no crash over 60 pairs in one process, and the keepalive was foreground
      afterwards.
  - **Android 17** (API 37, `default` image):
    - **The Settings screen:** 60 pairs did not crash with the wait off. Every STOP ran before the
      next start arrived.
    - **A task's terminal lens**, the screen the field event names: wait off crashed in 3 of 3
      runs. The stack carries the field event's own frames (`Handler.dispatchMessageImpl:142`,
      `dispatchMessage:125`). With the wait on, 80 pairs did not crash.
  - **The waits.** Every wait settled. On API 36 they took 0 to 81 ms (median about 8). On the
    Android 17 terminal lens they took 1 to 498 ms (median about 35). The 2 s bound is four times
    the worst wait seen.
  - **An idle app does not crash this way.** A stop and a start declared back to back with
    nothing else going on did not crash with the wait off: the STOP ran first. The race needs
    main-thread work queued ahead of the STOP, which is what a resume-and-pause burst supplies.
  - **A crash can repeat itself.** After one control crash, Android restarted the crashed service
    carrying the dead process's owed start and its STOP. It brought the service down again 0.4 s
    into the new process, before any JS ran: a second identical crash, from a single burst.
  - The procedure is in the developer guide's "Reproducing MOBILE-J".

**That lingering channel does not hold remote push back for long.** This is read from the desktop
and relay source, not measured. The desktop suppresses a push only while the phone's bridge
session reports `connected`, and that requires the phone to answer a Noise KK handshake, which is
JS work. The desktop re-handshakes every 2 minutes and marks the phone absent after two unanswered
5-second probes (`PEER_PRESENCE_FAILURES_BEFORE_ABSENT`, `bridge-session.ts`), at which point
pushes resume. Separately, the relay pings every 30 s and reaps a socket that missed the previous
pong. Once the service is gone and Android freezes the process, the WebSocket should stop
answering those pings too, though that half is inferred, not read or observed. The desktop's
presence probe does not depend on it: a phone whose JS cannot run fails the handshake either way,
so it is treated as gone within about two minutes even if its socket stays up.

**Not "fixing the unmount": React unmounts correctly.** This sentence used to end "fixing the
unmount is the real repair", which named the wrong cause. Measured on 2026-08-29, six pops produce
six clean React unmounts and the native views are retained anyway - by Fabric's mount-item
machinery, not by `TerminalPane`, the WebView, `PagerView`, or `react-native-screens`, each of
which is eliminated by experiment. The WebView is the expensive passenger, not the cause: the
subtree still leaks with no WebView in the tree. See the REACT-NATIVE-5 section of
[docs/developer-guide.md](developer-guide.md) for the measurements.
Nothing is lost by the handover on a build that HAS remote push: the desktop suppresses its own
push only while this phone's channel is established, so the same alert categories keep firing
through push instead.

**Known consequence for builds without FCM.** A build with no `google-services.json` reports
`unavailable-no-fcm` (`pushRegistration.ts`) and has no remote push at all, so for those installs
- self-hosted, built from source - background alerting now ends with the keepalive rather than
continuing indefinitely. The ceiling is deliberately NOT relaxed for them: Android enforces its
own, harder cap on the same service regardless of whether push exists, so an exemption would hand
the least-supported configuration the one most likely to be killed mid-use. The honest summary is
that an unbounded foreground service was never a supported alerting channel, it just had not been
stopped yet.

The keepalive also does not start unless settings have **hydrated** (an early background would
otherwise read the in-memory `'foreground-service'` default over a persisted `'push-only'`) and
`POST_NOTIFICATIONS` is not known-denied - with the permission denied the local notifier can
display nothing, so the service would spend the budget to deliver nothing. "Known-denied" means
asked AND refused, and needs both the cache and the persisted
`hasRequestedNotificationPermission` flag to establish: Android has no `NOT_DETERMINED`
authorization status, so a permission never requested reads back exactly like one the user
turned down. Reconnects re-subscribe
and
re-snapshot everything (the wire has no cursors by design); the triage home follows board
snapshots - every task with a non-null `session_id` gets a `read-stream` subscription, and
terminal bytes for sessions not open on screen are dropped at the phone's buffer boundary.

Each board is read in one of two projections: `'sessions'`, the feed's, holding only the tasks an
agent is on, and `'full'`, which the Board tab and the workflow view need. The Board draws only a
full one and shows its skeleton for anything else, so two rules keep it off the skeleton
(task #194):

- **Which boards are wanted in full outlives the connection.** Opening one records its project in
  `src/state/fullBoardWants.ts`, and every `SubscriptionManager` reads that at subscribe time
  (`isFullBoardWanted`, the same shape as `isTerminalWanted`). The record used to live on the
  manager, which is rebuilt per connection, so returning to the app after a reconnect read the open
  board at `'sessions'` and left the tab on its skeleton until it was refocused. Nothing releases a
  want but an unpair, so each board opened since launch is read in full on every reconnect.
- **A wanted full board that has not landed is asked for until it does**, 2 s doubling to 30 s,
  after a refusal as well as a timeout, whether or not its Board is on screen. `not-granted` and
  `response-too-large` are never repeated. After `response-too-large` the board is read at
  `'sessions'`, so the feed keeps its rows, until it is opened again. Every other board read keeps
  one retry after a timeout and none after a refusal.

## Rendering

The primary session view renders the **transcript styled as a terminal**: it reflows to phone
width (a client-side re-layout of the parsed transcript text, independent of the PTY grid),
streams the in-progress turn token-by-token, and renders `AskUserQuestion`/permission prompts as
tappable cards. It is
built on FlashList v2 block cells (see `.claude/rules/ui-conventions.md`): the phone holds a
contiguous transcript WINDOW, never the whole conversation - the newest page loads on screen
open via the `transcript-window` action, older pages load on scroll-up, and settled content
streams in as indexed delta upserts (protocol v2: changed/new entries only, chunked under a
byte budget and deflate-compressed on the wire, merged identity-preservingly so unchanged rows
never re-render). The live in-progress turn is a cleaned tail of the raw PTY stream
(`src/terminal/liveTail.ts` interprets only line-identity control bytes, filters spinner/frame
chrome, and resets on full-screen redraws), shown while the session is thinking and replaced
when settled entries land at the window's end. Markdown renders through the `MarkdownBlock`
adapter (react-native-enriched-markdown, swappable in one file). The library never opens a URL
itself, so the adapter does: a tapped link goes to the OS handler only when it is https
(`src/lib/httpsUrl.ts`), and any other scheme is ignored, because link URLs are agent-authored and
a `kangentic-pair://` link must never reach the app's own deep-link router.

**The newest page is fetched again whenever the store has none it can use** (`useTranscriptTail`,
task #195): after a first fetch that failed, a `reset` (the agent's conversation started over, as
`/clear` does), a gap in the deltas, or a window dropped under memory pressure. The hook is called by
`ChatPane` and `CompletedTaskScreen`, never by the feed. It lived in the feed once, and a `reset`
then never recovered: with no window the lens draws "Loading conversation...", the feed unmounts, and
the fetch that would have ended the loading state went with it. It tries again after 2, 5 and 10
seconds while the channel is up, then waits for the next reconnect.

**A reconnect is one of those times** (task #195). The desktop counts a transcript as known when a
phone subscribes and sends only what changes after, so a turn that ended while the phone was away, or
the app in the background, was missing from Chat until the next one. Every new session with the
desktop therefore flags each window the phone still holds (`markWindowsBehind`, called from
`connectionManager` just before the channel reads as up). The conversation stays on screen while the
newest page is read, and older pages above it stay loaded when the two meet on the same entry
(`applyWindow`), so someone who had scrolled back keeps their place. A page of history has its own
way in (`applyOlderPage`): it goes above the held window or is dropped, and never counts as the
newest page, whatever revision it was read at. One gap is left on purpose: a
change that lands after that read and before the desktop has the phone subscribed again shows up with
the next one.

**A question is answered whole, in Chat** (task #194). One `AskUserQuestion` call can hold several
questions, and one prompt ID covers them all, so `AskUserQuestionCard` shows them one at a time with
Back and Next and sends nothing until Send. A lone question with one answer still sends on the tap.
The picks live in `src/state/questionRoundStore.ts` by prompt ID, so leaving the session and coming
back returns to the same question, and the send runs in `src/connection/questionActions.ts`, so
neither stops it nor starts a second one. It types one key at a time, each a separate
`answer-permission-prompt` and each sent only once the last was accepted
(`questionRoundKeystrokes`, probed against a real Claude Code dialog). Only an agent on the tested
list (`hasTestedQuestionKeys`, by the `agentName` on the transcript entry) is typed to. Kimi Code
also calls its tool `AskUserQuestion`, and its dialog takes the same keys differently, so its
question is shown in Chat and answered in the Terminal. A question whose input the phone cannot read
gets the permission card instead, whose Approve and Deny are typed for any agent, as on every other
prompt. The desktop does not report what its dialog holds, which sets two rules:

- **A send that stopped part-way is repeated only when that is safe.** One-pick answers are
  overwritten, so they are. A several-picks question keeps its toggles, so a second send would turn
  them back off: once any key may have gone out, the card says "Only part of it was sent." and
  offers the Terminal.
- **The Terminal takes over for good.** "Type your own answer..." or anything this phone types into
  the session while the question waits stops a send in progress and turns Send into "Finish in
  terminal". That is the quick keys, the soft keyboard, a hardware keyboard in the terminal page
  (its `input` messages say whether a person typed them), and a chat message or a diff comment,
  which the desktop pastes into the same terminal with an Enter. A message with files does not
  count, since the desktop refuses it while a prompt is open. A lone question with one answer is the
  exception: one key answers it, so it stays answerable in Chat.

Both marks are in memory only, so they are lost if the OS kills the app, and what someone does at
the desktop itself is not seen at all. In either case an option already toggled in the dialog is
toggled back by a send from the phone.

**Reading and searching Chat** (task #180). Everything in the feed is selectable text, so the
phone's own long-press selects and copies; the app adds no menu. The reading view, the fallback for a
session with no transcript, is copied the same way (task #195). A selection cannot cross two native
text views, so the view draws its lines in blocks of 40 rather than one row each, cut by line number
so that a block's text does not change as the 500-line cap drops lines off the front. A full-screen
agent replaces every line several times a second, which would drop the selection, so a press of 250 ms
holds the shown text still until the next tap or drag, until the keyboard opens or a message is sent,
or for 30 seconds (`useHeldWhileSelecting`). A press that lifts before the platform's own long press
(400 ms on Android, 500 on iOS) holds nothing. Its text comes from the terminal's page, which paints nothing while Chat is
on screen, so the pane sends the output to the page's parser alone (`clean-write`, driven by
`TerminalPane`'s `readingViewShown`); before task #195 the view stood still until the lens was
switched. Android copies the range that was selected; on iOS a long press offers Copy for the whole
block (read from React Native's source at 0.88, not run on a device). A tool result that folds keeps its
tap on the header row once it is open ("Output"), so a press on the text under it selects rather
than folding. An agent's replies name their model as the desktop does (`humanizeModelId`:
`claude-opus-5-5` reads "Opus 5.5"). The bar over the feed is the desktop's search
(`ConversationSearchBar`, `findConversationMatches`): it finds the typed text in the loaded window,
one match an entry, 200 at most, and steps through them. Going to a match aims with `scrollToOffset`
over several frames, because FlashList only knows a far row's place once it has drawn the rows before
it, and takes the feed over from following the newest entry. It never calls `scrollToIndex` or
`scrollToEnd`, whose nested updates crashed the feed (Sentry MOBILE-F).

**Changes** opens, for a task, with the branch the diff is on: the branch, its base when the task
names one, and "Project folder" when the task has no worktree. It reads the board row, where the
desktop reads live git.

Under it, for a task with a pull request on a desktop that serves its checks (protocol 0.34.0's
`pullRequestChecksOffered`), is the desktop's **Pull request section** (`PullRequestSection`, task
#180): a conflict, the failed checks, Send to agent, the running checks and how many passed, in the
desktop's order. It is one line when nothing needs fixing and opens by itself when something does;
closing it lasts until the problems are gone. A merged or closed pull request is the header and its
link alone. The conflict is the board row's own verdict, as on the desktop, so it needs no read. The
checks are read while the lens shows (`usePullRequestChecks`): when the row says something new, and
every 30 seconds while one is running, each read waiting up to a minute because the desktop asks the
pull request's host. Send to agent carries no words of the phone's: the desktop writes the message.
It dims without `send-user-message`, and a send the desktop could not deliver reads "Held for the
next agent". A check's row opens its page, and only an https one. Two differences are forced: the
row opens the phone's browser where the desktop opens its own pane, and what the desktop says in a
toast is a line under the button.

In a file's diff a tap picks a line and a second tap the rest of a range, which never crosses into
another hunk; the bar that comes up names the lines, moves the last one by a line (the rows are a
line tall, under the 44 pt floor, so that a diff stays readable), and sends the agent a comment on
them. The message is the desktop's own (`src/diff/diffComment.ts`, after its
`comment-payload.ts`): the comment, then the branch, the view and the picked lines as an escaped
`<changes_context>` block. It goes by `send-user-message` to the task's session, or to the one a
paused task's messages are held for, so a task with no agent picks nothing, and neither does a
Command Terminal's project folder. One difference is forced: the desktop writes a long diff to a
file beside the agent, and the phone, which can write none, cuts it to the 20,000 characters the
desktop holds.

The raw interactive terminal is the full-fidelity view: xterm.js bundled offline in a WebView
(`src/terminal/xterm.html`, assembled by `scripts/buildXtermHtml.mjs` from the page fragments
under `scripts/xterm-page/`, CSP-locked to
inline-only), fed the scrollback snapshot plus live PTY chunks over a small postMessage bridge
(`src/terminal/terminalBridge.ts`). The desktop reports its PTY grid (`ptyDimensions` on the
snapshot, `terminal-resize` events on change), so the phone renders at the exact grid the bytes
were laid out for instead of inferring a width. It is a **faithful read-only mirror**: it renders
that grid 1:1 with horizontal pan, follow-the-cursor and pinch-zoom, in ONE REFERENCE CELL: the
cell at which the desktop's resting grid (210x48, `REFERENCE_GRID_COLS`/`ROWS` in
`scripts/xterm-page/state.js`) fills the Terminal lens's height. Every grid of 48 rows or fewer
renders in that cell, PINNED TO THE TOP-LEFT, so row 0 and column 0 sit at the same spot on every
task and every open: a 210x48 grid fills the pane, and a shorter one (a 120x30 spawn default)
occupies the same frame from the top with the terminal's own background below its last row. Only
two things render smaller: a grid taller than 48 rows (it fits its own rows, so no row is
clipped) and a grid too wide for the GPU texture limit (a hardware ceiling; the cap is taken for
the reference width too, so a narrow grid never lands a step bigger than a capped resting grid).
The fit is a pure function of the grid and the pane, computed identically by every init and every
refit, so no event history can produce a second answer and NOTHING is remembered across opens
(the old per-desktop `terminalFitFontPx` is gone; its stored key is left as dead data). The height
it fits against is the WebView's own layout height, the LATEST one `TerminalPane` measures while
the footer shows its input row and the soft keyboard is down, sent on the init (`fitHeightPx`) and
again on any change, so the first frame is already final and neither the Changes pane nor the
keyboard can change it. A layout taken while another lens shows is provisional: Chat's footer is
Terminal's height, so a switch from Chat fires no layout event, and a pane mounted under Chat
(a push tap onto a remembered Chat lens) would otherwise never learn a height. A Terminal-lens
value overrides it and is not moved by another lens at the same width. (Not a running maximum:
that locked in a transiently taller layout and clipped the last row, measured on a release build
2026-10-03.) Because that height ignores the keyboard, a viewport change that leaves the fit
inputs where they were (the keyboard opening or closing) runs no fit at all: the page's window
`resize` listener and ResizeObserver both go through `onViewportChange`
(`scripts/xterm-page/refit.js`), which only re-pins column 0 and keeps the cursor in view unless
the fit key moved (a new fit height, which is how a rotation arrives, or a grid not yet
converged). One keyboard open used to run three complete fit
chains (measured on a release build), and the shipped build reset the line height to 1 at the
start of each, collapsing and re-stretching the grid three times per keyboard open. The page memoises the converged
cell per fit key, so a repeat fit applies it directly instead of snapping short and re-stretching.

**The fit is computed, not converged (`scripts/xterm-page/cellFit.js`).** Every write of the
font size or line height makes xterm's WebGL renderer resize its canvas, and resizing a canvas
CLEARS it. The older chain (`heightFit.js`, kept as the fallback and as the probe's control arm)
stretched the line height a frame at a time and re-measured, so one fit was five or six canvas
resizes with the pane cleared in between: the "terminal goes black after a tap" report. The
computed fit reproduces the renderer's own cell arithmetic (`ceil(char height x dpr)` times the
line height, floored to device pixels) from the font's `measureText` metrics in the same font
family the terminal uses, picks the tallest device cell whose 48-row grid fits the pane, and
writes it ONCE, from a timer task rather than inside a frame callback (a write inside a frame is
presented cleared for a frame first). A fit whose cell is already showing writes nothing at all.
The next frame confirms it: the drawn grid must be the height that cell produces at the grid's
OWN rows (comparing a rounded height scaled to 48 rows amplified half a pixel of rounding past the
tolerance on a short grid), and the cell recovered from the drawn grid must still fit. Either
check failing labels the chain `computed-miss` and hands over to the measured chain, so a renderer
that measures the font differently costs the old chain, never a wrong fit. Measured 2026-10-07 on
a release build, Pixel 11 Pro, one process, the same 210x48 session, five fit-button presses per
arm (retention probe `measured-fit` as the control): the old chain made 6 canvas writes per press,
blocked 337-385 ms in them and took 562-590 ms, and a screen recording showed the pane blank for
425-442 ms on every press; the computed fit made 0 writes, took 1-9 ms, and the pane was never
blank. Five keyboard open-and-close cycles showed no blank frame in either arm, which matches the
keyboard running no fit at all (above). (An open still shows no frame until the desktop's
stream seed arrives, about a second in both arms; that is the seed, not the fit, and the pane
shows the wait cursor meanwhile, below.) The `terminal-fit` trace line carries `fitStrategy`,
`chainMs`, `cellWrites`, `cellWriteMs` and `maxCellWriteMs`, which is how it is checked.
A pinch is a page-local override: it survives a lens switch back, a foreground and a same-session
re-seed (`preservePinch` on the bridge's `init`) and is cleared by the fit button, another session
or another grid. The fit button always returns to the reference view. It
**never resizes the desktop PTY** - a shared session must not be reshaped by the phone, so the
only thing sent upstream is typed input. The protocol carries `resize` and `release-size` actions
on the `interactive-terminal` verb, but they exist for the desktop: `src/channel/verbClient.ts`
exposes `write` alone, and nothing in `src/` sends the other two. (A phone-requested grid for
desktop-parked sessions was built, verified live end to end, and removed the same day: the
phone-fitted narrow grid read WORSE than the desktop's own layout, whose rules and boxes are
drawn for a wide frame - `docs/terminal-ownership-design.md` records the full arc. The durable
fix is desktop-side: a session a phone streams with `terminal: true`, and no desktop surface
holds, is parked at a detail-shaped 210x48 grid, so the mirror is identical whether a desktop
surface shows the session or not. The park is a mobile feature, not a desktop one: a session no
phone streams keeps whatever grid the last desktop surface left.) A pre-0.4.0 desktop that reports
no grid falls back to inferring the column count from the scrollback. Arrow keys track the
terminal's DECCKM mode (CSI vs SS3). The quick-key bar and the direct key field (`DirectKeyInput`,
which takes the soft keyboard's typing once you tap the terminal) write through
`interactive-terminal`. The bar is seven keys: a paperclip (dimmed and inert until the desktop can
take files from the phone), Esc, Tab, Shift, an arrows key, Enter and Ctrl+C. The arrows key swaps
the first four for ← ↑ ↓ → in place, so the arrows key, Enter and Ctrl+C never move (task #169,
decision E2). Shift (decision F2) applies to the next Tab or arrow, or stays on after a double
tap, and sends xterm's own modifier forms: back-tab `ESC [ Z` and `ESC [ 1 ; 2 A`, which DECCKM
does not change.

**A long-press on the terminal raises no menu and no keyboard.** A long-press is a
`contextmenu` event, and xterm's own listener for it (its desktop right-click paste,
`CoreBrowserTerminal`) moves the hidden textarea under the finger, raises it to z-index 1000 and
focuses it, which raises the WebView's keyboard on the field `DirectKeyInput` exists to keep typing
away from. Left uncancelled, Android's WebView then draws its floating text menu over that
textarea, and with an autofill service set and nothing to paste the menu is a lone "Autofill"
pill. The page cancels the event in the CAPTURE phase on `window` and stops it there
(`scripts/xterm-page/bootstrap.js`), so xterm's listener never runs. A bubble-phase cancel at the
document was tried first and is not enough: it hid the pill but xterm had already focused its
textarea, so a long-press raised the keyboard on it. One path does not go through `contextmenu`:
xterm parks the textarea on the cursor cell (for IME placement), and a long-press landing exactly
there placed Chromium's caret and insertion handle in it, one tap from the same menu. So under the
same guard the page takes the textarea out of hit testing (`pointer-events: none` on a body class
the init sets); focus is always `terminal.focus()`, never a touch. Checked 2026-10-07 on a
release build, Pixel 11 Pro with 1Password as the autofill service: with the guard, long-presses on
the cursor cell and mid-text raised nothing and a tap still raised the keyboard on the native
field; under the retention probe's `autofillable-terminal-input` arm the same mid-text long-press
raised the pill and the WebView keyboard. The pill is not on every unguarded long-press (one of
two showed it), which matches "sometimes" in the report. The native typing
field (`DirectKeyInput`) is not the source: focusing it started no autofill session
(`dumpsys autofill`, both with and without a two-line minimum that AOSP's heuristic reads), so
that field is unchanged.

**A printed https link is underlined, and a tap opens it (task #144).** Agents print links a
person has to open (a design review page, a pull request, a CI run), so the mirror finds them the
way the desktop does since 44ea91522: in the SCREEN TEXT, never in an escape sequence. The desktop
strips OSC 8 from the phone's feed and keeps the labels, so a link counts only when its URL is
printed. `scripts/xterm-page/links.js` is a port of the desktop's `parse-links.ts` and
`buffer-line-text.ts`, including the join of a URL a TUI wrapped across indented rows itself (the
row runs to its edge, its last word holds a separator, and the next row's first word could not
have fit in the gap), with three forced deviations: **https only** (the app's one opener rule,
`src/lib/httpsUrl.ts`, which the Chat lens's links use too; an http link an agent prints is
nearly always a dev server on the desktop's own localhost, which on the phone is the phone),
**no file paths** (they name files on the other machine), and **no hover or modifier** (a tap on
a link writes nothing to the PTY, because its touchend is cancelled, so a plain tap is free; a tap
off a link is the plain tap it always was). One finder feeds two consumers, so
what is underlined is exactly what a tap opens:

- **The underline** is a hairline in the link text's own colour, drawn in a layer inside xterm's
  screen element and sized in percent of the grid, so a pan, the vertical follow and a pinch move
  it with the text and redraw nothing. It is rescanned from xterm's `onRender`, at most once a
  frame (read from xterm's `RenderDebouncer`, which batches every refresh into one
  `requestAnimationFrame`), and a frame whose links did not change touches no DOM. When links do
  move, as every one does on every write of a scrolling stream, each underline keeps its element:
  a box one cell wide and one row tall with its own compositor layer, placed by a `translate` in
  cells and rows and stretched across its segment by a `scaleX`. A move sets the box's style
  string again, and the transform is the only declaration in it that differs, which (inferred
  from how compositing works; the thread sample below is the measurement) the GPU applies with
  nothing repainted. Rebuilding the elements on every change, as the overlay first
  shipped, was measured costing the WebView's GPU thread in the app process (task #147, below);
  the retention probe's `rebuilt-link-overlay` arm keeps that path for the A/B. It sits under
  the frame hold, so a swap never shows the old grid's underlines on the new one. Not
  `registerDecoration`, which returns nothing while the alternate buffer is active.
- **The tap** is the page's own clean-tap detection (`bootstrap.js`), not xterm's link provider,
  which activates from compatibility mouse events that need a hover and arrive after the tap was
  already reported. A finger landing within 12 px above or below a link, or one cell either side
  (a row is about 13 px at the reference cell), tints it in the accent; a drag, a second finger,
  a pinch or a cancel clears the tint and opens nothing. On a clean release the page posts
  `open-link` INSTEAD of `tapped` and cancels the touchend, so no compatibility mouse event follows
  it into xterm's mouse reporting or the container's focus click. Two links close together split
  the space between them, nearest first.
- **The host** (`TerminalPane`) opens the URL through `httpsUrlOrNull` and `Linking.openURL`, the
  same path and the same dropped refusal as Chat's markdown links. That check is the boundary,
  since the URL is agent-printed text; the page applies the same rule only so it underlines
  nothing a tap would refuse. It runs ahead of the input gate: opening a link writes nothing, so
  a Command Terminal whose agent is not classified yet still opens one.

An OSC 8 link that does reach the page (an older desktop, or a seed) does nothing: the Terminal
gets a no-op `linkHandler`, because xterm's default would `confirm()` and then `window.open` the
URI inside the WebView, past the host's check and to a destination its label need not show.
Checked 2026-11-11 on the mock rig (emulator, dev client): the underline lands under the https
URL and not under an http one beside it, a tap on the row and a tap 10 px above it each sent a
VIEW intent for exactly that URL, a horizontal drag starting on the link panned and opened
nothing, and the pane's PTY write counter stayed at zero throughout.

**What the scan costs, measured 2026-11-11** on a release build with the retention probe compiled
in, on the demo-paired `kangentic_profile` AVD, all in ONE process. The terminal was the demo's
active opencode session, whose TUI repaints every couple of seconds, with no link on screen. The
probe's `no-terminal-links` arm turns the scan, the underline and the tap off together, and the
arms alternated on, off, on, off, on, each a fresh terminal init after a 13 s settle, with gfxinfo
reset and then 20 `top` samples over 40 s on the app AND the WebView renderer process (the page's
JavaScript, and so the scan, runs in the renderer, never the app):

| Arm | Renderer CPU | App CPU, median (range) | Frames / 40 s |
|---|---|---|---|
| links on | 0-1.5% | 100% (96.5-103) | 2268 |
| links off | 0-1.5% | 86.75% (84-100) | 2273 |
| links on | 0-2.5% | 102% (90-108) | 2244 |
| links off | 0-2% | 92% (87.5-95) | 2273 |
| links on | 0-2% | 92% (86-103) | 2265 |

The renderer, where the scan runs, never left 0-2.5% in either arm. The app process carries the
demo's own load (spinners, streaming). Its medians read on 100, 102 and 92 against off 86.75 and 92:
the on arm sat higher in three of the four adjacent pairs and level in the fourth, and the two arms'
ranges of medians touch at 92. Those gaps (0-15 points) are no larger than the wider windows' own
ranges (16-18 points), so this run resolves no difference; it does not show that there is none.
Read out of `renderLinkOverlay`: with no link on screen the overlay is never created. **Retracted:**
this paragraph used to add, inferred and unmeasured, that the arm could not reach the app process at
all because the scan runs in the renderer. The streaming run below refutes it. Android WebView runs
its GPU thread (`Chrome_InProcGpu`) inside the APP process, and that is where an underline rebuild
lands. The frame counts (2244-2273) agree that the WebView drew the same frames. This run did not
cover a terminal streaming at full rate with links on screen, which the mock could not produce
then; the next one does.

**What the scan costs while a terminal streams with links on screen, measured 2026-11-12** (task
#147), on the same demo-paired `kangentic_profile` AVD, cold-booted (API 36, x86_64). Its GPU work
is translated to the host's, so the absolute size of a GPU cost is specific to the emulator; the
A/B between arms on the one AVD is what holds. The build was a release build with the retention
probe and the connection trace compiled in, and every arm ran in ONE process. The stream is the
mock's `/link-stream` command (`src/devsupport/terminalLinkStream.ts`), which replaces the codex
session's terminal with a write every 16 ms, faster than the pane's 32 ms chunk batch
(`CHUNK_BATCH_INTERVAL_MS`), so every batch carries a write. That batch would allow about 31 renders
a second. **Measured, the page drew about 20** (191-200 renders per 10 s window in `still`, with
links on and off alike); inferred, not measured, the batch's React Native timer fires late enough
to stretch its period to about 50 ms. Two scenarios, because they cost the page different things:

- **still**: eight links in every shape the finder joins: hard rows, a URL longer than the row, a
  URL a TUI wrapped over three indented rows whose middle row holds no separator, and a block of
  full-width rows joined by autowrap. Only the bottom three rows repaint. Every render rescans,
  the overlay signature never changes, and no DOM is written.
- **scroll**: lines stream in at the bottom, one in four carrying a link in the same shapes, so
  every link moves on every write. Every render rescans AND rebuilds the underlines
  (`overlayWrites` equalled `scans` in every links-on window).

Each arm was a fresh terminal init: back to the Board, the probe arm picked in Settings, the task
reopened. Each then had a 21 s settle, a gfxinfo reset, and 20 `top` samples over 40 s on the app
process and the WebView renderer (a new renderer process per open). The arms alternated links on,
off, on, off, on. The page's own numbers are the `terminal-link-stats` trace lines (10 s windows,
counts only); "warm" leaves out each init's first window. The verdict rule was written down before
the runs. The scan is HOT if, in either scenario, any of these holds:

1. The renderer CPU medians separate: the three links-on medians and the two links-off medians do
   not overlap, by more than each arm's own spread of medians and by at least 5 points of a core.
2. Frames or renders drop in the links-on arms by more than the links-off arms' spread.
3. Warm scans average 2 ms or more (about 6% of a core at 31 a second), or a warm window's longest
   scan reaches 16 ms in more than one window.

| still | Renderer, median (range) | App, median (range) | Frames / 40 s | Janky | Warm scan, mean (window max) |
|---|---|---|---|---|---|
| links on | 12.75% (12-13.5) | 102% (94.5-115) | 2287 | 0.83% | 0.31-0.36 ms (0.9-1.4) |
| links off | 11.5% (11-16) | 107% (103-136) | 2287 | 0.79% | (no scan) |
| links on | 13% (12-15) | 108% (100-121) | 2272 | 1.54% | 0.35-0.40 ms (1.1-3.9) |
| links off | 12% (11-16) | 108% (106-120) | 2287 | 0.79% | (no scan) |
| links on | 14% (12-15) | 111% (104-118) | 2284 | 0.92% | 0.38-0.41 ms (1.3-1.9) |

| scroll | Renderer, median (range) | App, median (range) | Frames / 40 s | Janky | Warm scan, mean (window max) |
|---|---|---|---|---|---|
| links on | 17.5% (12-19.5) | 132% (125-138) | 2269 | 1.50% | 0.59-0.62 ms (1.9-6.3) |
| links off | 13% (12-14.5) | 110% (106-124) | 2291 | 0.74% | (no scan) |
| links on | 17.75% (15.5-20) | 132.5% (125-140) | 2260 | 1.95% | 0.59-0.68 ms (2.0-5.1) |
| links off | 14% (12-16.5) | 117.5% (112-123) | 2285 | 1.01% | (no scan) |
| links on | 17% (16-21) | 135.5% (125-139) | 2239 | 3.89% | 0.56-0.65 ms (1.4-4.4) |

**still is cold.** The renderer medians do separate (links on 12.75-14, off 11.5-12), but by 0.75
points, less than the on arms' own 1.25-point spread and far under the 5-point floor. The frame
counts overlap (2272-2287 against 2287), and the app medians overlap (102-111 against 107-108).
Warm scans averaged 0.31-0.41 ms, about 0.7% of a core at 20 a second, and no warm window's
longest scan passed 3.9 ms. Each init's first window carried one longer scan (4.6-11.5 ms). Both
tables were measured on the overlay as it first shipped (rebuilt on every change), and `still` was
not re-run with the slots below. Inferred, not measured: in `still` the overlay is written once
per init and never again, so the slots change nothing there except giving its eight boxes their
own compositor layers.

**scroll is HOT, by the second criterion.** Every links-on frame count (2239-2269) sits below every
links-off count (2285-2291), by more than the off arms' spread of 6, and warm renders dipped to
175-201 a window against 196-200. The app medians separate the same way: 132-135.5% against
110-117.5%, a gap of at least 14.5 points against spreads of 3.5 and 7.5. The renderer gap (3
points) stays under the floor. But **the scan itself is not the cost**: by the page's clock, warm
scans averaged 0.56-0.68 ms, about 1.2% of a core. One diagnostic pair of thread samples (`top
-H` on the app, 6 samples over 12 s per arm, not a headline number) placed the difference in
`Chrome_InProcGpu`, the WebView's GPU thread, which runs in the app process: 15-19% with links on
against 2-4% off. RenderThread (82-90%), the JS thread (9-15%) and the main thread (8-12%) read
the same in both. So the cost of a moving link is rebuilding its underline, and the GPU work that
rebuild sends to the app process. The per-logical-line scan cache this measurement was meant to
justify would speed up the part that is already cheap, so it was not built. The rebuild was
replaced instead.

**The fix, measured the same day** on a second build with the same flags, the same AVD and the
same procedure. Each underline now keeps its element and moves by a transform (the underline
bullet above), and the old rebuild stays behind the retention probe's `rebuilt-link-overlay` arm,
so all three ran in ONE process on the `scroll` stream: slots (as shipped), the old rebuild, and
`no-terminal-links`, alternating.

| scroll | Renderer, median (range) | App, median (range) | Frames / 40 s | Janky |
|---|---|---|---|---|
| slots | 17% (16-20) | 125% (122-129) | 2253 | 2.26% |
| old rebuild | 16% (13-20) | 134.5% (116-148) | 2203 | 3.81% |
| no links | 13.5% (8-16) | 112.5% (103-121) | 2276 | 1.32% |
| slots | 16% (12-18.5) | 118.5% (108-124) | 2272 | 1.45% |
| old rebuild | 16.25% (15.5-18) | 133% (122-143) | 2267 | 1.68% |
| no links | 12.5% (11-16) | 107% (100-119) | 2283 | 0.92% |
| slots | 16% (15-19) | 115% (100-127) | 2273 | 1.45% |

The old rebuild reproduced the first run: app medians 133-134.5% against no links' 107-112.5%,
and the lowest frame count of the session (2203). The slots took the app medians down to
115-125%, below every rebuild arm. The thread sample, taken the same way as before (one
diagnostic pair, 6 samples each, not a headline number), read `Chrome_InProcGpu` at 4-5% with
the slots, back to the no-links level: one pair says the slots took away the GPU work the
rebuild sent to the app process, and a second pair would confirm it. Against no links, by the
same rule, **scroll with the slots is not resolved: one slots arm met the second criterion, and
this run did not clear it**:

- The renderer medians still separate, by 2.5 points (slots 16-17 against 12.5-13.5), more than
  either arm's 1-point spread but under the 5-point floor. Inferred, not measured: that is the
  scan (about 1% of a core by the page's clock) and the style work of moving ten transforms a
  render.
- The frame counts sit 3-30 below no links (2253-2273 against 2276-2283). The second criterion
  holds for one arm: 2253 is beyond the no-links spread of 7, and its warm windows also drew the
  session's fewest renders (172-195 a window against 191-201 in the other slots arms). The other
  two slots arms (2272, 2273) sit 3-4 below the lowest no-links count, less than that spread, so
  the slots arms do not all drop frames as the first run's rebuild arms did, every one of them
  below every links-off count. That 2253 was the first arm of a freshly launched process is a
  candidate cause, inferred and not tested: the arm was not re-run once the process had warmed.
- The app medians (115-125 against 107-112.5) separate by 2.5 points at the closest. The slots
  arms' own medians spread 10 points, so this resolves no difference, and it does not show there
  is none.

Warm scans read 0.46-0.57 ms with the slots against 0.52-0.60 ms with the rebuild; the page's
clock times the scan and the overlay's DOM writes, not what the browser does afterwards.

**An open waits visibly (`TerminalWaitOverlay`).** From opening a session until the desktop's
answer is on screen, the pane shows the swap veil's wait cursor at the grid's origin instead of a
bare black pane, which read as a broken phone while the desktop was slow (task #107; the
slowness itself is the desktop's relay path, desktop task #774). The wait is per PAGE, not per
session: it ends on the first NON-BLANK paint report only, and it starts again when the renderer
is replaced. Not on a blank report once the seed is in: measured on the Pixel (release build), a
seed's own flush parsed to a blank viewport at +99 ms and the frame came with the next live write
at +494 ms, and a first revision that ended the wait on that blank report showed the bare black
pane for the 395 ms between (screen recording). The overlay is opaque in the terminal's own
background, since the grid under it is blank while it waits, so xterm's own cursor (which a seed
parked halfway down the pane in that recording) never shows beside the wait cursor. A swap never
shows it, because the held frame stays on screen and the veil owns that wait. After 3 s, and only
while the seed is still missing, one muted line says "Waiting for desktop". Touches pass through,
so the keys, the switcher and the pane's buttons stay live, and the blank-recovery retries
underneath are unchanged. The cursor blinks like the
veil's (`BlinkingBlock`, `waitCursorBlink`), but unlike the veil's it is bounded
(`terminalWaitCursor.holdAfterMs`, 30 s, past the two recovery attempts), and it holds still while
the pane is not the visible lens, under reduced motion, or under a pushed route.

## Composer and voice dictation

The conversation composer sends through `send-user-message` (the desktop injects it as a
bracketed paste, exactly like its own Send box). Dictation uses the OS speech engines via
`expo-speech-recognition` (iOS `SFSpeechRecognizer`, Android `SpeechRecognizer` - free, no
per-message cost), isolated in `src/voice/useDictation.ts`. Partial results stream into the
composer; on a final result the default mode **auto-sends**, configurable in Settings to
review-before-sending or off (`src/state/settingsStore.ts`, key `settings.dictationMode`).

Since task #172 (design G2) the composer is a bordered box in two rows: the multiline field
full width on top, and under it the paperclip and the mic on the left with Send at the right.
Chat's footer is therefore taller than the Terminal lens's quick-key row. The Terminal lens
keeps its own fit while Chat shows: `TerminalPane` ignores a layout taken while its lens is not
showing once the Terminal lens has a height of its own (pinned in `TerminalPane.test.tsx`).

## New task and Edit task

Since task #180 both are full screens with their own header (an X and the title), so the
description gets all the room there is (`src/screens/taskForm/TaskFormPage.tsx`). Under it sit a
row each for Column (New task only: Move does that on an existing task), Priority and Labels,
then the files and the confirm row.

- **A row opens a sheet** (`/task-field`, `TaskFieldScreen`). Column and Priority take one pick
  and close; Labels takes several and adds new ones. A route cannot hand a pick back to the
  screen under it, so picks land in `src/state/taskFieldStore.ts` under the form's attachment
  draft key, and go when the form closes. Only what was picked is held: an untouched field
  follows the board, so Save never sends back a value the desktop has since changed.
- **Priority** is the project's own scale, so a desktop that sends none gets no row. **Labels**
  are the ones on the board's cards and on the task itself; the phone is not sent the labels used
  only in the Backlog or Done.
- **The keyboard lies over the rows**, so nothing moves when it opens. The description alone
  gives up the part of itself the keyboard would cover (`coveredDescriptionHeight`), so the line
  being typed stays in view, and a tap outside the text puts the keyboard away.
- Both go as `create_task` and `update_task`'s `priority` (an index into the scale) and `labels`
  (the whole list, so an empty one clears them).

## Attachments from the phone

Protocol 0.32.0's `upload-attachment` (task #172, design #169) sends a photo or file from the
phone to the desktop, then into a running agent or onto a task.

- **Where the paperclip is.** In the session footer of both lenses (a Command Terminal's
  included) and beside the confirm button on New task and Edit task. It is ALWAYS shown, and
  dimmed and inert where it cannot send: a snapshot without `attachmentsOffered`, a paused task's
  held composer (files go only to a running session), and Edit task for a workflow task (as on
  the desktop). It opens the `attach-source` form sheet (Photos, Camera, Files), titled "Send to
  the agent" in a session and "Attach to the task" on New task and Edit task. No sheet opens over
  another now that those two are full screens. (When they were sheets, it did: an Android release
  build kept the one underneath drawn, and the iOS simulator hid it but kept it, build-ios.yml run
  46619364821, 2026-12-01.)
- **What happens to a file.** A photo from Photos or Camera is decoded at a 2048 px long edge and
  saved as JPEG at 0.8 (`src/attachments/attachmentPicker.ts`): it shrinks, loses its EXIF and
  location, and HEIC becomes JPEG, under a name ending `.jpg` because the desktop types a stored
  file by its extension. A photo Android names only by an id (the system photo picker hands over
  its media id, `18.jpg`; the camera a UUID; seen 2026-12-01) goes as `photo-<date>-<time>.jpg`
  instead (`photoAttachmentName`), the name a photo with no name gets anyway. A photo whose type
  the picker did not report is still a picture (both pickers ask for pictures only), so it is
  re-encoded too rather than sent with its EXIF. A GIF or WebP under the cap is kept as it is
  (an animation would stop), and keeps whatever metadata it carries.
  A file from Files goes as it is, except HEIC and HEIF, which agents cannot attach. Anything
  over 10 MiB reads "Over 10 MB" before the desktop is asked.
- **Where it goes.** The Terminal lens pastes each file into the agent's input as soon as it
  arrives, exactly as a desktop drop does, with no Enter, and shows no preview: the paperclip
  spins while a file travels. Chat holds it as a chip above the composer until Send, which
  carries the ready ones as `send-user-message`'s `uploadIds` and may go with no text. A send
  clears only the files it carried, so one picked while it was in flight waits for the next. A
  chip left in the draft after the paperclip dims (the desktop stopped offering files, or the
  task paused and the composer now holds its message for the next agent) neither rides Send nor
  holds it. New task
  and Edit task stage the files first, and Create or Save passes them to `create_task` or
  `update_task`, which store them on the task; they reach its agent in its first message. Edit
  task says how many files the task already has, from the board row's `attachment_count`.
- **How it is sent** (`src/connection/attachmentUpload.ts`). One file at a time, first picked
  first: `begin`, the pieces in order from the bytes the desktop holds, `finish`, then for the
  Terminal lens `paste`. A dropped connection is NOT a failure: the file stays sending, its
  spinner keeps turning, and once the channel is established again it asks `status` and carries
  on from there; a request timeout is handled the same way, three in a row at most with no
  progress between them (an upload begun or a piece taken; a `status` answer is not progress, or
  a desktop that answers it but never takes a piece would keep a file sending forever). An
  upload the desktop forgot (`unknown-upload`: it restarted, or the file sat unused past its day)
  is sent again once from `begin`, which is why the picked file is kept until the item is sent or
  removed. Once an item leaves its draft by any path, the working copies in the app's cache (the
  picker's copy, a re-encode's JPEG) are deleted (`attachmentActions.ts`). Only a refusal a retry
  cannot fix ends failed, and the surface says why in a few words (`failureCopyForCode`, task #180:
  "Agent not running", "Host not reachable", "Too many files", "Over 10 MB", "Update the desktop",
  else "Upload failed"), the same words on a chip, on the Terminal lens's notice line, and for a
  message, Create or Save refused over the files it carried. A paste is never repeated blindly,
  since a paste whose answer was lost may already be in the agent's input: a failed one shows its
  reason on that notice line and the paperclip pastes the held upload again. New task or Edit task
  closed without a Create or Save that landed discards its uploads, so none
  sit against the device's cap of eight unused uploads; files riding a Create or Save still in
  flight are left to its outcome, and a form closed mid-request does not pop the screen
  beneath it when the answer lands (`useTaskSheetAttachments`). The desktop refuses a paste only while the agent has
  turned bracketed paste OFF (its `paste-uploads.ts`), which is how an agent marks a prompt or
  dialog as open. Seen 2026-12-01 with Claude Code 2.1.333: a paste sent while its permission
  dialog was open was answered `pasted` (the desktop did not see bracketed paste turned off), the
  dialog swallowed it, and the input was empty once the dialog closed. A file dropped on the
  desktop's own terminal takes the same path, so the phone is left matching it and the fix
  belongs in the desktop's paste rule, which also knows the session's activity state.
- **Where it is held.** `src/state/attachmentStore.ts`, in memory only, keyed by draft (a
  session id, `create:<projectId>`, `edit:<taskId>`), and wiped with the rest of the desktop's
  content on unpair.

## Workflows

A workflow is the desktop's set of linked tasks that runs through its boards by itself (protocol
0.21.0, task #116; the design was signed off on 2026-10-17). The phone reads them and pauses or
resumes them. Planning, starting and deleting a workflow stay on the desktop.

- **What the board rows say.** `BoardTaskWire.workflow` names the workflow (id, title, home
  project, state, color slot), the task's route, the unfinished tasks it waits for, the desktop's
  lock sentence while only the workflow may move it, and `gate_target_id`. On a desktop from
  v0.55.0 the lock means the card is in motion (its agent working or at a prompt, a turn-end pass
  or a message under way, or starting), and `gate_target_id` names a stopped card's next column on
  its route. Before v0.55.0 it named a human gate's one open column. The
  rules over those fields are ported in `src/workflow/` and pinned to the desktop's own sources:
  `workflowAllowsMove` is `workflow-lock.ts` for its `mobile` origin, `workflowWaitingFooter` is
  `workflow-waiting.ts`, and an unknown state reads as running, so a state a newer desktop adds
  can never unlock a card.
- **Board and Agents cards.** A workflow task's card draws the desktop's workflow strip: the
  workflow's glyph in its color (the desktop's six dark chart colors, `theme.workflowSlots`),
  its name, and the task's route as the step track. An Agents card draws two strips (task #184,
  decision C3): the project and the wait time, then the workflow with its track, as the desktop's
  board card pairs them, so neither name is cut to fit beside the other on a phone card. The split
  is the surface's (`ColumnStrip`'s `splitWorkflow`), never worked out from which data has landed,
  because the project name and the workflow arrive from different sources and the card must not
  grow when the second one does. A held Agents workflow card stacks three strips under the
  automations strip. A paused workflow draws no pause glyph, as
  the desktop's strips draw none since kangentic #877 (at 11 px it read as stray bars); the
  band's spoken label still says "paused". A workflow task waiting in To Do gets the desktop's
  footer ("Blocked by #14...", "Queued...", "Paused"). On a desktop before v0.55.0, a task held
  by its own automations switch (see below) reads "Paused" there too, since that engine starts no
  held task; a blocker still wins.
- **Moves.** The Move sheet lists every column and disables the ones a hand may not take the
  task to, with no reason, as the desktop's menu keeps them. A locked card's Move and every
  workflow task's Archive are disabled in the long-press sheet. Archive is disabled by the
  phone itself, because the desktop would accept a paused workflow's archive as a plain move
  into Done. A draft, paused or finished workflow's card moves anywhere, To Do included (task
  #180), and asks first where work would be lost. A paused one's To Do needs a desktop that can
  ask (task #182, Moving to To Do or Done below). A running workflow's card follows the desktop's
  "in motion, locked; stopped, the owner's" (kangentic v0.55.0): a stopped card (no lock) moves by
  hand to any column but To Do, and the Move sheet chooses its next column for it in advance.
  A card in To Do or Done is never stopped. No protocol field marks that desktop, so
  `workflowMove.ts` reads the field that changed in the same release: its running and paused
  rows send `automations_pausable: false`, where v0.51.0 to v0.54.0 send `true` on every
  workflow row and older desktops omit it. On those older desktops the phone keeps their rule,
  because they refuse anything more: a running card moves by hand only out of a human gate into
  its target, or while held (its own automations paused, protocol 0.25.0) to any column but To
  Do. A held card is not limited to a gate's target, and the Move sheet chooses no column for
  it (task #143 recorded that decision).
- **Pause and Resume** live only in the workflow view, and act at once, as the desktop's header
  does. They are the board-tool writes `pause_workflow` and `resume_workflow`, asked of the
  workflow's home project. Both answer with no data, which the bridge forwards as `{}`, so
  `verbClient.boardToolWrite` accepts a missing `result` for those two tools only. A paused
  workflow's task offers View workflow where the desktop would refuse its Resume. The one
  exception is a held task (its own automations paused) on a desktop before v0.55.0: there the
  workflow's Pause and Resume leave a held task's agent alone (kangentic #923), so it keeps its
  own Resume session. A current desktop can still carry a hold on a workflow task (see
  Automations switch), and the phone keeps that card's Resume session too.
- **Reading.** `list_workflows` (the Board header's Workflows button and sheet) and
  `get_workflow` (the workflow view) are board-tool reads asked of the workflow's HOME project,
  held in `useWorkflowStore` and re-read when a member task's row moves or changes state.
  `src/workflow/workflowView.ts` reads both leniently: the protocol types every board-tool result
  as `JsonValue`, so these narrow JSON rather than redeclare a type. Both carry the desktop's
  `shownState`, which reads `paused` for a running workflow whose agents are all paused: the sheet,
  the header's word and its Pause or Resume follow it, while what a card may do follows the stored
  `state` alone, as on the desktop. The view groups the
  workflow's tasks by board column in board order (the desktop canvas's cards, read like the
  board), ordered inside a column by dependency depth, the canvas's own layering.

## Automations switch

The desktop can hold one task's column automations: no On task enter, On agent turn end or On
task exit row runs for it, and a move types no column message (protocol 0.22.0, task #119; the
design was signed off on 2026-10-18). On a workflow task the same switch holds that one task out
of its workflow while the rest runs: the workflow neither judges, moves nor starts it (protocol
0.25.0, task #133, mirroring kangentic #923; the design was signed off on 2026-10-27). Desktop
v0.55.0 took that back (7aff391f1): a running or paused workflow's task refuses a pause, a
resume is always taken, and a migration cleared every hold on a workflow task outside Done. Its
rows say so with `automations_pausable: false`, so the phone offers no Pause there. A card that
is still held keeps Resume automations, as the desktop's own menu does (task #146). The phone
shows the switch and flips it. Editing a column's automations stays on the desktop
(`set_automations` is not on the board-tool allowlist).

- **What the board rows say.** `BoardTaskWire.automations_disabled` is a nullable boolean. Null
  or absent means a desktop older than the field, which the phone treats as "cannot tell", not
  as "on": the strip draws only on `true`, and the menu row is left out. Every change, from any hand (the desktop card or Agent Monitor menu, MCP, the phone,
  or the desktop's own clears when a task leaves Done, is restored, or joins a workflow), reaches
  the phone as a `task-updated` board event, so a subscribed board re-reads it with no extra
  wiring.
- **The strip.** A held task's card draws the desktop's "Automations paused" strip
  (`AutomationsDisabledStrip`, which keeps the switch's old name as the desktop's component
  does) across its top, in the same shell as the column strip
  (`src/components/board/CardStrip.tsx`, the desktop's `CardStrip`). It has no hue. On an
  ordinary Board card it is the card's only strip. Over a band it stacks on top: the Agents
  feed's column strip, as the desktop's Agent Monitor card stacks it above its project strip
  (kangentic #877), and a workflow card's workflow strip, as the desktop's held workflow card
  does (#923), so a held card is one strip taller than its neighbours. One `CardStripBleed`
  wraps a card's strips (the desktop's `cardStripBleedClass`), so a stack meets the card's
  corners as one piece. The flag alone decides, as on the desktop. A screen reader hears the
  desktop's tooltip, whose workflow variant adds that the workflow does not move the task.
- **The menu row.** The long-press hub (`TaskActionsScreen`, reached from the Board, the Agents
  feed and the session header) offers Pause automations (`Ban`) or Resume automations
  (`Columns3Cog`), directly above View workflow, as the desktop's menu puts it before Open
  workflow. The row is LEFT OUT, not disabled, for a row whose field is not a boolean, and for an
  un-held workflow task unless its `workflow.automations_pausable` is `true`: a desktop older
  than protocol 0.25.0 refuses `true` for a workflow task, and one from v0.55.0 refuses it for a
  running or paused workflow's task. A HELD workflow task always keeps the row, which then reads
  Resume automations. That is the desktop menu's rule (`offersAutomationsSwitch`: held, or not in
  a running or paused workflow), and no desktop refuses a resume. On v0.55.0 a card can still be
  held: one that sat in Done when the migration ran, or one held while its workflow was a draft
  (joining a workflow clears a hold, and starting one does not, read from the desktop's
  `task-repository.ts` and its migration). The tap releases the hold on the phone at once, and
  that takes such a card out of the rule, so the row stays, disabled and with its label, until
  the desktop answers. The Pause session row does the same while a pause is pending. Resume
  session, which a paused workflow's task offers only while held, keeps the place it had at the
  tap for the same wait. There is no Pause workflow row on a task: the sheet acts on one task,
  and the workflow's own Pause stays in the workflow view.
- **The write.** There is no verb: it is the existing `board-tool-write` `update_task` with the
  camelCase `automationsDisabled` param (the desktop ignores the row's snake_case spelling as an
  unknown key). It never restarts the session. `updateTaskFields` applies it optimistically
  through the board store's pending edits, which a racing snapshot re-applies and a refusal
  rolls back, touching only the fields the edit named. The sheet closes once the desktop
  accepts; a refusal stays in the sheet with the desktop's sentence, since the phone has no
  toasts. Any other failure (a lost connection, a reply the phone cannot read) names its direction
  in the desktop's toast words ("Couldn't pause automations" / "Couldn't resume automations", plus
  the phone's "- check the connection"). No answer at all is not a failure (task #197): the desktop
  writes the row before it answers, so the switch stays flipped, the sheet closes, and the board is
  read again and decides.

## Notification pipeline

1. The desktop POSTs directly to Expo's push API (no maintainer server in the data path). FCM
   and APNs credentials live only in the maintainer's EAS account.
2. The phone's `ExponentPushToken` is exchanged over the paired E2E channel and treated as a
   per-device bearer secret.
3. The payload is ciphertext plus a generic placeholder (see `.claude/rules/e2e-notification-privacy.md`).
   On iOS, a Notification Service Extension (`targets/nse/`, injected at prebuild by
   `plugins/withIosNotificationServiceExtension.ts`, no eject) decrypts and rewrites the
   notification on-device. On Android, a high-priority data-only FCM message is received
   by a headless `expo-task-manager` task (registered through `Notifications.registerTaskAsync`),
   which decrypts it and hands the rich local notification to Notifee to display. Notifee owns
   display and press events, not receipt.
   **The placeholder `title`/`body` are sent to iOS devices only.** The desktop branches on the
   registration's `platform`: Android gets a data-only message, because expo-notifications
   presents any push carrying a title or body itself, natively, ON TOP of the decrypted one the
   background task posts - which showed every Android alert twice. Omitting both suppresses the
   native render while the task still runs. That is only half of it since expo-notifications 58:
   the handler it installs on import asks to show everything, and the empty-content check sits on
   its background path alone, so with the app open it would post a blank notification for every
   push. `foregroundPresentation.ts` removes that handler on Android
   (`setNotificationHandler(null)`). **iOS keeps them, and that is now load bearing rather
   than a fallback:** APNs invokes a service extension only for a push carrying
   `mutable-content: 1` AND an alert, so making iOS data-only to match Android would silently
   stop the extension running and leave iOS permanently on the placeholder.

   **`channelId` counts as visible content and must be omitted too**, which is the sharp edge of
   the rule above. Expo attaches an FCM `android.notification` block to any message carrying it,
   and that block is what decides who renders: with one present, and the app BACKGROUNDED OR
   KILLED (the case this pipeline exists for), the FCM SDK draws the tray item ITSELF and does not
   call `onMessageReceived`, so the background task never runs. Sending `channelId` with no title
   or body therefore produces the worst of both - a blank OS-drawn row (SystemUI substitutes
   "Expand to view" for a notification with no renderable content) and a silently dropped payload.
   Nothing is lost by omitting it: the channel is chosen on the phone by
   `channelIdForCategory(decrypted.category)` after decryption, which is strictly better because
   only the phone knows the category. The desktop sent it until 2026-08-20, which is how this was
   found: every Android push rendered as a blank tray row and its payload was dropped in silence.
   Fixed on the desktop send path (`mobile-bridge/push/push-notifier.ts`), which no longer sends
   `channelId` at all.

   Two halves of that claim have different evidence, which is worth stating because the whole
   section and the debugging recipe in [developer-guide.md](developer-guide.md) rest on it. The
   CLIENT-side half (an `android.notification` block moves rendering to the FCM SDK for a
   backgrounded or killed app) is documented FCM behaviour. A foregrounded app is the exception -
   FCM calls `onMessageReceived` there whatever the payload shape - which does not change the
   conclusion, since a foregrounded phone is separately suppressed by presence logic. The
   SERVER-side half (that Expo attaches that block for any message carrying `channelId`) happens
   at `exp.host`, outside this repo, and has NOT been verified against Expo's push-service source;
   it is consistent with community reports and with `expo-notifications` modelling `channelId`
   under `FirebaseRemoteMessageNotification` rather than the data object.
4. Presence suppression: when the app is foregrounded with the channel up, the desktop notifies
   over the socket and skips the push. The phone re-checks this on receipt too, gating on app
   state AND channel state together, each with a deliberately different polarity. App state
   suppresses only when provably `'active'` (never "not background": a killed-app launch has no
   resumed Activity, and reports whatever the native module gives a paused context - most likely
   `'background'`, possibly `null`/`'unknown'` - so the gate deliberately treats every non-`'active'`
   value alike rather than testing for one). Channel state suppresses unless the channel is
   provably DOWN - `transportState` of `'idle'` or `'closed'` with nothing established. A bare
   `established` read would be wrong, because it drops on every transport blip, so a momentary
   reconnect would fire a notification over the top of the UI.

   Be precise about how much that second half actually lets through. `RelayTransport` only reaches
   `'closed'` on an explicit `close()`, and only sits at `'idle'` before its first dial; a
   foreground outage retries forever, cycling `'connecting'`/`'reconnecting'`. So a foregrounded
   phone in a dead zone still reads as watching, and the let-through case is really
   before-first-connect or after-a-deliberate-teardown, not foregrounded-but-disconnected in
   general. Separating a blip from a sustained outage would need a time-in-state the store does not
   carry, and a foregrounded user already has the connection banner telling them the link is down,
   so this is accepted rather than fixed.

Phone side (`src/notifications/`; rich display, registration, the permission request, tap
routing, and the permission-state surface in Settings are all cross-platform now that the iOS
Notification Service Extension has shipped, though the two platforms decrypt in different
processes - Notifee's background handler on Android, a separate extension process on iOS): the
32-byte push key is
generated on-device and exchanged via the `register-push` verb on every established bootstrap,
alongside the device's enabled `categories` (`pushRegistration.ts` - idempotent, re-sent on Expo
token rotation or a category-preference change, and non-fatal without FCM credentials or against
an older desktop; `getPushRegistrationStatus()` feeds the Settings UI). It is also re-sent,
although this process already registered, when the bootstrap's project list says the desktop
holds no registration for this phone (`pushRegistered: false`, protocol 0.30.0: the desktop set a
corrupt registrations file aside and started empty, Sentry DESKTOP-5H). Only an explicit false
counts, since an older desktop omits the field, and nothing is sent for the demo pairing or with
notifications off. Registrations run one at a time, so a re-send while the established
handshake's own registration is still in flight reaches the desktop once, not twice; a
registration still pending after 30 seconds (the Expo token fetch has no timeout of its own) stops
holding back the next one. An unpair's unregister cancels every registration queued before it, so
none of them can re-register the device afterwards.

Preferences are enforced **desktop-side**: the desktop filters outgoing notifications to the
device's registered set before sealing, so the iOS Notification Service Extension never needs to
know about them.
`pushDecrypt.ts` opens envelopes with the phone's static public key as the AAD and maps the six
categories (`categoryCopy.ts` - `input-required` / `turn-complete` / `session-failed` /
`plan-complete` / `spawn-stalled` / `workflow-complete`, named for cross-vendor task-lifecycle
vocabulary rather than any one agent's terms) onto four notifee channels (needs-attention /
completions / failures / stalls); any failure degrades to the generic placeholder.
`workflow-complete` (protocol 0.21.0) is the one category about no single task: every task of a
workflow reached Done, the envelope's `taskTitle` is the workflow's name, its `projectId` is the
workflow's HOME project, and its task and session ids are empty. It rides the `completions`
channel, and a tap opens that project on the Board tab (`open-project-board`, below) rather than a
task. `channels.ts` creates a fifth,
`connection` (LOW importance, listed in Android's settings as "Stay connected"), which no category
maps to: it carries only the background keepalive's ongoing foreground-service notification,
"Kangentic is running in the background" / "Agent updates arrive in real time." It is posted once
and never updated, so its words claim nothing about the connection, which can drop and come back
while it stays up. Every alert sets `showTimestamp` so Android shows its age after the title (a
decrypted push shows its desktop `sentAt`, clamped to the posting time; a local alert and the
placeholder show their posting time); the keepalive's notification does not.

**What "degrades to the placeholder" does and does not promise.** It is a statement about what is
RENDERED: a decrypt that fails for any reason (missing key, wrong key, wrong recipient AAD, tamper,
malformed, stale `sentAt`), or a rich notification that fails to post, still shows the generic
"Kangentic / Agent needs attention" rather than ciphertext or plaintext. It is not a delivery
guarantee, and since the Android message became data-only it cannot be read as one: there is no
OS-drawn notification behind the task any more, so anything that stops the headless JS from running
at all produces silence rather than a placeholder. The receive path therefore degrades at each step
it can reach - a failed rich display falls through to the placeholder instead of escaping,
`createNotificationChannels()` is awaited so a cold launch cannot outrun it, and a failed
`registerTaskAsync` is recorded and surfaced in Settings rather than swallowed. **Doze and
app-standby throttling of a headless launch remain outside what JS can address**, and are accepted
residual risk rather than a covered case.

| Category | Title (`titleForCategory`) | Default |
|----------|----------------------------|---------|
| `input-required` | "Agent needs your input" | on |
| `turn-complete` | "Agent went idle" | on |
| `session-failed` | "Session stopped" | on |
| `plan-complete` | "Plan complete" | on |
| `spawn-stalled` | "Still preparing" | **off** |
| `workflow-complete` | "Workflow complete" | on |

An `input-required` push whose envelope carries a `waitKind` (protocol 0.26.0) is titled by it:
"Agent has a question" for `question`, "Agent needs your approval" for `approval`
(`titleForWaitKind`). Absent, or a kind this build does not know, keeps "Agent needs your
input". The body is unchanged, and the local notifier titles from the activity reason's own
`waitKind` the same way, so a local and a remote alert for one wait agree. The iOS extension
duplicates both strings in `CategoryCopy.swift`, pinned by `nseConstantsParity.test.ts`.

A **Notify me** push (protocol 0.26.0) is an `input-required` envelope carrying an automation
row's own `title` and `body`, with an empty `sessionId`, which the desktop sends to every paired
phone whatever its registered categories, connected or not. Both platforms show the Title over the
Body as written, and a tap opens the task (the session screen resolves the session from the
board). It is marked `authored` in the alert's on-device routing data, and that flag changes two
things. The stale-notification reconciler judges it by clear-on-open alone, because the desktop
never clears it and every board or session rule would misread an alert that names no session.
And it shows while the app is open: Android lets it past the headless task's in-app drop
(`watchingAlready()`), and iOS presents it through a foreground handler
(`foregroundPresentation.ts`) that keeps every other push hidden there, as before. A workflow
task's notice has the same shape without the Title and Body, and keeps the existing rules.

`spawn-stalled` ("slow starts") is the one default-off category. It stays in the protocol, the
Settings list, and the `stalls` channel - defaulted off, not removed, so re-enabling it sticks.
The defaults live in `PUSH_CATEGORY_DEFAULTS` (`src/state/settingsStore.ts`) as a
`Record<PushCategory, boolean>` literal, so a category added to the protocol is a compile error
rather than a silent default. Because `setPushCategoryEnabled` persists the whole map, a bare
default change could not reach installs that had ever touched a toggle; the store therefore reads
a `settings.pushCategoriesEnabled.v2` key and, when it is absent, migrates the v1 map by forcing
`spawn-stalled` false and copying every other category through unchanged.

`turn-complete` is **settle-debounced on both sides**, and its name is now historical: it reports
a session going quiet, not a turn ending. Every exchange in a conversation ends in idle, so firing
on each `thinking -> idle` transition produced one alert per reply (20+ for a single trivial
task). Both producers now arm a ~45s timer on reaching idle, cancel it if the session returns to
`thinking` or `permission` (or exits), and re-check the live state when it fires: the desktop in
`push-notifier.ts` (mirroring its 2s permission debounce) and the phone in `localNotifier.ts`.
Both producers are needed - the desktop suppresses remote push for any device with a live bridge
session, so during the five-minute background keepalive the local notifier is the only thing
firing.

On the phone, "still idle" means `state === 'idle'`, **and** `feedStatus !== 'ended'`, **and**
`sessionStatus !== 'suspended'`. Each clause catches a different way the session can stop deserving
the alert:

- `feedStatus` catches an END. A `session-ended` event sets it and leaves `state` untouched, so
  checking `state` alone would let a pending settle outlive the session and fire "Agent went idle"
  45s after `session-failed` - or, for a deliberate stop, fire an alert where the design is to send
  none.
- `sessionStatus` catches a PARK, which reaches the phone by a different route entirely: the
  desktop answers a read-stream subscribe for a suspended session with `sessionStatus: 'suspended'`
  rather than pushing `session-ended`, so `feedStatus` stays `live` and only this clause stops the
  alert.

From protocol 0.16.0 the desktop pushes every later change of a session's status itself, as the
`status` activity payload (queued -> running, -> suspended, -> exited, for the same session id, with
the session's `resuming` and `resumable` alongside), so on such a desktop `sessionStatus` is current
rather than a snapshot-time observation. `storeFeed` holds a push INTO `'suspended'` back until the
`session-ended` that explains it (or `SUSPEND_PUSH_HOLD_MS`, 3.5 s, just past the desktop's own
shutdown bound): the desktop's `suspend()` announces the status before it shuts the PTY down, and
suspends ahead of every model, agent, effort and column-move respawn, while the respawn's label
reaches the phone only through a board event and the refresh debounce. Applied at once, every
respawn read "Paused" for its gap. A pushed `'exited'` is recorded as the status and nothing more;
`session-ended` stays the authority on endedness.

A park is not a one-way door, and against an OLDER desktop the exit is in the store rather than
the predicate. There `sessionStatus` is written only by `applySnapshot`, a snapshot lands only on a
fresh `read-stream` subscribe, and `setDesiredStreams` skips a session that already has one - so on
a live channel a resumed session would never be re-snapshotted, and the clause above would go on
suppressing its alerts indefinitely. `applyActivityEvent` therefore retires a stale `'suspended'`
the moment an `activity` event reports `'thinking'`, which is proof the session is not parked. That
is a liveness correction, not an endedness one: only `'suspended'` is overwritten, so
`session-ended` keeps sole authority over whether a session is over. (A 0.16.0 desktop never
resumes a session under the same id at all; see the successor hop below.)

Only `'suspended'` is excluded, and the other two statuses are deliberate keeps rather than
oversights. `'queued'` is not excluded because a queued session cannot reach this predicate in the
first place: the settle only arms on a `thinking -> idle` edge, and a queued placeholder has no PTY,
so its entry is created idle and never reports `thinking` while it stays queued. Excluding it
would be dead code that reads as a considered decision. `'exited'` is a snapshot racing teardown,
and the `session-ended` push stays the authority there because it carries `intentional`, which a
snapshot cannot.

**Correction (2026-09-13):** the paragraph above used to add "and a fresh session id" to that
reasoning. That half was wrong, and it mattered once `'queued'` started being RENDERED. A queue
promotion reuses the SAME session id - the desktop's `session-spawn-flow.ts` says so outright
("For queue promotions, the ID was set on the input when the placeholder was created in
`spawn()`") - so a promoted session goes on reporting activity under the id the phone already
holds. Since `sessionStatus` is written only by `applySnapshot` and `setDesiredStreams` never
re-subscribes a session that already has a stream, nothing would ever correct the stale
`'queued'`, and a running agent would stay badged as waiting for the life of the connection.
`applyActivityEvent` therefore retires `'queued'` on ANY payload but `'session-ended'`, not just a
`'thinking'` one and not only on an `'activity'` payload: a placeholder with no PTY emits nothing at
all, so any payload arriving is itself the proof of promotion. The retirement sits ABOVE the switch
for exactly that reason - its justification is the payload ARRIVING, not what the payload says.
Scoping it to the `'activity'` case would have left a session whose first push after promotion
happened to be a `'permission'` still drawn as "Queued..." with its prompt hidden, because a card
that is not running shows only its description. `'session-ended'` is
the one exclusion: a session cancelled OUT of the queue never ran, so calling it `'running'` would
be a lie. All of that is wider than the `'suspended'` clause above on purpose - a parked session's
entry can legitimately carry a stale `'idle'`, so only positive proof of work retires that one.

**Narrowed on a 0.16.0+ desktop (task #141, 2026-11-11).** The wide rule above now holds only for
a desktop that pushes no `status` (0.12.0, the oldest that still pairs, through 0.15.x). Since
desktop d0aff06d4 a running agent moved into a full column pauses and queues a RESUME of the same
conversation, and the subscribe pushes that conversation's `message-preview` right behind the
snapshot. Read as proof of promotion, it drew the queued card "Resuming agent..." in Idle. A
desktop that pushes `status` (the entry's `statusPushed`, set from a snapshot carrying `resuming`
or `resumable`) is the authority on promotion, and only positive proof of work stands in for its
push: an `activity` reporting `thinking` or `permission`, or a pending `permission`. That fallback
stays because an event dispatches at once while a response resolves a promise, so a `status:
'running'` landing beside its snapshot can be applied first and overwritten by the older
`'queued'`. A preview, a usage report, an event or an idle `activity` never promotes there
(`retiresQueued` in `src/state/activityStore.ts`), so a resumed agent that loses that race and then
sits idle reads Queued until its next snapshot, on a reconnect or a pull to refresh.

### Transitional states: the session swap and the queued session

On most column moves the desktop suspends the task's session and spawns or resumes a successor: a
fresh isolated spawn (Executing to Code Review), a `--resume` of the main session (Code Review to
Testing), or the same session restarted in place. On the wire every one is a **session swap**: a
`session-ended` push for the old session (carrying a spawn-progress label; an older desktop sent
NO label for its own column-move suspend-then-resume, while a 0.16.0 desktop labels every respawn
before it suspends, so there an unlabelled end is a park), the task sessionless for one to four
seconds, then a board snapshot with the successor's id, and a round trip later its first frame.
From protocol 0.16.0 the board row carries the same label through the gap
(`BoardTaskWire.spawn_progress`, one `task-updated` board event per change, at most about one a
second), and the `'sessions'` projection keeps the sessionless task while it does. The phone
presents every swap kind the same way. The session screen shows nothing new to read while it is in
flight; the task cards show the desktop's own step in their footer, as the desktop's card does
(below).

**The successor hop** (protocol 0.16.0). A desktop resume never turns a paused session back into
running: it spawns a NEW session id and drops the paused row. A feed the phone holds on a paused
row (the idle-timeout suspend and the startup placeholder leave `session_id` on one) therefore
ends with `session-ended { intentional: true, spawnProgressLabel, successorSessionId }`.
`reconcileSessionsFromBoards` treats the named successor (`pendingSuccessorByTaskId`, windowed by
`RESPAWN_ROW_GRACE_MS`) as the task's session until a board names one itself: the ended id leaves
the desired stream set and the successor joins it at once, without waiting for the debounced board
refresh. It is registered only when its own snapshot lands (`onStreamSnapshot`), from the ghost,
so the card goes straight from "Resuming session..." to the successor's own "Resuming agent..."
instead of borrowing the ghost's usage bar for a round trip, and that same pass releases the ghost.
A session re-registering under its OWN ended id (a board snapshot still naming it) is not a
successor landing, so `registerSession` leaves the task's end in flight alone for it.

**The session screen** shows one silent surface, `SessionSwapVeil`: the last terminal frame under a
scrim that breathes slowly, with no title, caption or button. It opens on the column move itself,
the moment the column latch opens on the live session, because the board reports a move seconds
before the desktop has interrupted the agent and suspended it (eight seconds once, measured, while
a typecheck finished), and the screen used to show that interruption. It also opens on ANY end of
the bound session (a labelled or unlabelled `session-ended`, the full-projection board reporting
the task sessionless, a refused feed past its grace for a session the board does not list; a
refusal alone is not proof of death, so while the board lists the session the screen keeps its
normal wait and re-asks), keyed on the session in the same
id-not-boolean shape as the two older latches; an end inside a move-opened window keeps that window
and restarts its deadline from the end, and a move whose end never comes drops the veil at the
deadline without spending the window. It is NOT reset by the successor's bind. The bind is a board
fact that lands before the successor's frame exists, and letting go there is what showed the old
frame, an empty grid and the new frame in sequence. Under the scrim the page keeps a text copy of
the old frame over the grid from the successor's re-init until its first non-blank paint
(`holdFrameSnapshot` in `scripts/xterm-page/lifecycle.js`), so a resume whose snapshot parses
blank never shows a black grid through the veil's floor. The window closes silently once the
successor has **settled**: in terminal mode when the WebView reports a non-blank paint for it
(the page's `painted` bridge message, attributed to the init it answers by a host `seq`; the pane's
own hold rule never posts an init that would replace a painted frame with a blank grid, nor one
built from live chunks the successor's seed has yet to replace, so an escape-only first seed waits
for the first chunk with glyphs and an early chunk waits for the seed - the chunk-built frame used
to paint, release the veil, and then be reset and replayed by the seed's own init, a black grid for
about a second in the open, measured on the release build 2026-09-18), in chat mode when its
transcript window lands, and never in changes mode, where the veil merely yields. The init that
finally paints the successor holds the predecessor's frame across its reset (`holdFrame` on the
bridge's `init`, sent whenever a frame is displayed), and comes up in the same reference cell as
every other grid, pinned top-left, so a shorter successor is the same text in the same place rather
than zoomed to fill the height. Past
`SESSION_SWAP_QUIET_MS` with the dead session still bound, NOTHING is revealed: the window enters
its waiting phase and stays there for as long as it takes, the way the desktop's own launch
overlay (a muted spinner over a blank terminal area while a session spawns) does. The deadline is
a phase change inside the same wait: the pane under the scrim clears from the dead session's last
frame to the empty terminal (the veil's `waiting` layer, the terminal's own background), the
footer drops to the switcher alone with the composer and quick keys hidden (`switcherOnly` on
`SessionInputBar`), Chat and Changes become reachable (the veil yields to both once cleared, so
the dead session's transcript and diff are one tap away), and a screen reader hears "Waiting for
the desktop to report a session" once. The header's column chip is the move affordance, as
always. A successor that binds out of the waiting phase paints under the cleared pane (the empty
layer stays for the life of the window, so the dead frame never reappears) and the scrim lifts on
its first non-blank paint; a bound successor that never paints is uncovered by a fresh deadline
counted from the bind. The cursor blinks for as long as the wait lasts, which motion-conventions.md
records as its one sanctioned perpetual motion, and it is allowed only because it is a two-state
toggle on a JS interval (`BlinkingBlock`) that draws two frames a second, not a tween: measured on
the release build (emulator, every arm in one process, 2026-09-18), a breathing cursor on the same
cell-sized view drew 57 frames a second at 24-28% of a core, no cheaper than the full-screen scrim
breath, while the veil held still drew 0 frames at 1.5-4%. The pane under the cleared veil stays
drawn: a dead session's page draws nothing on its own (bare, 18 frames in 45 s) and nothing under a
veil held still (12 in 49 s), so there is nothing to hide from. A claim that it kept the WebView
painting at 60 fps stood for a few hours on 2026-09-18 and rested on an arm whose "static" veil was
still breathing, because Reanimated reads the OS transition scale as reduced motion and the arm
had zeroed the animator scale; the developer guide's measurement table records the retraction.
The route's `ScreenMotionProvider` and OS reduced motion still gate the blink.

This replaced, in two steps on 2026-09-18, the two text surfaces ("Switching session" with the
desktop's label when a column or label latch promised a successor, "Session ended" otherwise) with
the 20 s fallback between them, and then the one-line "Waiting for the desktop" card that briefly
stood in for them: a card the desktop never shows, with buttons for things the screen already
offers. From here the phone cannot tell a stalled spawn from a park or from its own updates not
arriving, and the last is the likeliest on a phone, so it says nothing. The label latch went with
the text, and the label is rendered nowhere; the column latch stays for the move opener, still
bounded by `SESSION_SWAP_GRACE_MS`. The veil leaves by the same 220 ms crossfade it arrives by.
Every normal move never reaches the waiting phase. A move to To Do or Done leaves the screen
instead, back to wherever the task was opened from (on the column role the instant the desktop
takes a move made on the phone, or on the archive page for a desktop-made move under the sessions
projection): neither promises a successor, so waiting would be waiting for nothing, and the old
completed-task redirect pushed a screen at a user who had just confirmed a move. An end handled
that way is marked spent at once, or a reset task dropped by the sessions projection would get a
veil over its own exit. One known gap: a desktop-side move to To Do seen from the Agents tab
cannot see the column, so it waits rather than leaves.

Nothing else on that screen changes during the window. The panes and the footer are fed
`sessionId ?? lastBoundSessionId`, so neither board projection unmounts the xterm WebView or flashes
the chat empty state; the footer stays mounted and inert (pointer events off, hidden from
assistive technology, no dimming) while it points at the dead session and is live again at the
bind; the header holds its last located title and number while the task is off the board. The
veil carries no text, so one `announceForAccessibility` per window ("Switching session, please
wait") and one on the settle ("Session ready", never at the deadline) are its whole accessibility
story. The pulse is the one looping animation on the screen and is allowed because it is bounded
by the quiet threshold, gated by the session route's `ScreenMotionProvider`, and registers one
Reanimated mapper only while mounted (`PulsingBlock`, shared with the loading Skeleton; the static
branch under reduced motion registers none). Past the deadline the scrim is static and the wait
cursor's blink registers no mapper at all (`BlinkingBlock`, a JS interval).

**The Home feed row, the board card and `TaskHeader`** keep their place through the gap.
`reconcileSessionsFromBoards` used to prune the activity entry for any session no board claims, so
the row vanished for the gap and reappeared under the successor's id. Now `respawnByTaskId` is written on
EVERY `session-ended` (label nullable, plus the ended session's id), `selectTaskRespawn` applies a
per-record window (`RESPAWN_ROW_GRACE_MS`, 20 s, when the desktop said a successor is coming;
`ENDED_ROW_GRACE_MS`, equal to the session screen's quiet window, when it said nothing, since an
unlabelled end cannot be told from a park when it lands and the window is what keeps a park from
lingering), the reconciler retains on that selector, and the clock sweep in `storeFeed` arms on
every end with the matching deadline. `registerSession` clears the fact, so the single snapshot
that installs the successor also releases the ghost, in that order; and the successor entry is
seeded from the ghost (its section, ordering key, message preview, usage and unread badge, never a
dead prompt, which maps to idle), so the bind is a same-slot remount rather than a new row at the
top of Idle. The preview is only borrowed: the successor may be a different conversation (an
isolated column's session ending, the main one resuming), so its first snapshot hands the line back
(`inheritedPreview`) and the row peeks the successor's own transcript, while a preview the successor
pushes itself is its own. The one consequence worth knowing: a successor inherited as thinking whose snapshot
reports idle is a thinking-to-idle edge, which arms the notifier's 45 s idle settle where a fresh
entry armed nothing. The desktop's phase label lengthens the row's retention window, marks the
connection trace, and is the step a task card's footer shows through the gap (below). The
elapsed-wait label goes at the end, since only a running session carries one. `tests/unit/sessionRespawnGapTiming.test.ts` pins the two list
windows to the two session-screen windows and both rigs' respawn gap inside the quiet one.

From protocol 0.16.0 the board can hold a row in place for longer than either window. A desktop
pause clears `session_id` but keeps the task in the `'sessions'` projection with `resumable: true`,
and a long respawn keeps it there with its label, so the reconciler also retains an ENDED entry
whose task's board row still vouches for it (`sessionlessTaskStatus`): the Paused card after a pause
is the session's own row, same key, slot and ordering, for as long as the board says so. Only an
entry the desktop actually ended is held this way; a live-looking entry whose end the phone missed
is pruned, and the feed's task row (below) draws the truth instead. Past its window the task's
respawn record is dropped at the sweep (`expireTaskRespawn`), a store write that re-renders the
held row. Either retention yields the moment another entry claims the task, so a task never draws
two rows.

A **queued** session is the durable transitional state. The desktop's placeholder has no PTY, so
it never reports thinking and its entry sits at `state: 'idle'` - indistinguishable from an agent
that finished its work, which is exactly why it was invisible.

**The task cards** (the Home feed row and the board card, one shared `TaskCard`) draw every
in-between state exactly as the desktop's card does. `cardSessionDisplay` ports the desktop's
`getTaskProgress` precedence: a step label wins over a session that is gone or SUSPENDED (the
desktop suspends before every respawn) and never over a running or queued one, then the session's
status decides (`queued`, `suspended`, `exited`, else running). The phone has two label sources
where the desktop has one: the board row's `spawn_progress` (protocol 0.16.0, the fresher) and the
`session-ended` push's label. An unlabelled end reads Paused when the board row (once it has moved
past the ended id) says the task is paused, or before that refresh when the session's own pushed
status is `suspended`; otherwise it is simply ended. With no live session at all, the board row is
the only sign of a paused task, since a desktop pause clears `session_id`. From protocol 0.17.0 the
row carries the fact itself, `paused` (a paused session and no live one, whatever the column), apart
from the Resume gate `resumable`; a 0.16.0 row has only `resumable` to say it with, and is read
that way (`boardRowPaused`). Only a RUNNING card
draws a status icon, the agent's message as its body, and a wait time. Every other state draws no
icon, shows the task's description, and names itself in the footer (`CardStatusFooter`, a port of
the desktop card's bottom-bar switch, strings verbatim): a still clock and "Queued...", a spinner
and the desktop's own step ("Switching model...", "Creating worktree..."), branding's still gray
`agent-paused` mark and "Paused" (a workflow task waiting in To Do keeps lucide's `CirclePause`,
as the desktop's does), or, for a running session that has not reported its model yet, a spinner and "Starting
agent..." ("Resuming agent..." for a session the desktop spawned as a resume, the snapshot's
`resuming`). A paused card says who paused it from the row's `paused_by` (protocol 0.29.0,
desktop 4fe1dfbdb, `src/lib/pausedBy.ts`): "Paused while idle" when the idle timeout paused it
(`idle`), and "Paused" for a person's pause (`held`), the desktop's own (`system`: a quit, a column
move, a settings restart), an unknown value, and an older desktop that sends none. The words say
what happened and nothing more: whether an open resumes the task is the desktop's call.
An ended session has no footer. None of these lines draws a track under it, as the
desktop's status line has drawn none since d0aff06d4, so a card grows by the usage bar's track when
its agent reports a model (task #141). A queued card says its place in line from the row's
`queue_place` (protocol 0.28.0, `src/lib/queuePlace.ts`): "Next in line...", "1 task ahead...",
"N tasks ahead...", or "Queued..." when no place is known (an older desktop, or a `kind` the phone
does not know); the desktop's hover tip ("Waiting for a slot in Merge.", "Waiting for a free agent
slot.") is the footer's accessibility label. A row whose last start never reached its agent
(`start_blocked_reason`, protocol 0.28.0, `src/lib/startBlocked.ts`) draws the desktop's words in
place of "Paused", in its warning tone with a still `CircleExclamationPoint`: "Worktree missing",
"Folder missing" or "Didn't start", with the reason as the accessibility label. It draws on an
ended card's empty footer as well, and on one the phone reads as `none`, since the phone often holds
no entry for an ended session and the row carries a reason only while the task has a paused or
ended session; an unknown reason reads as plain "Paused". Against a pre-0.16.0 desktop every board
field is null and no status push says `suspended`, which reduces this to the earlier precedence
exactly.
A card's title row reads, left to right, as the desktop's does since kangentic #1160: the status
icon (a running session only), the title, `#N` (Ticket Numbers on), then the priority meter. Each
slot draws only when it applies and nothing keeps room for an absent one, so `#N` sits flush right
on a card with no priority and moves in by the meter's width on one with a priority. The desktop's
row ends on its Browser globe, which the phone has none of: the wire carries no browser state, and
the phone could not close a desktop Browser pane anyway.
The Agents feed card, the workflow view's canvas card and its compact Done card (title, `#N`, meter,
as the desktop's Done card reads) follow the same order. The meter is the desktop's equal-bar level
meter (protocol 0.28.0 data, `PriorityMeter`): the snapshot's `priorities` scale names and colors
each level, a task's `priority` is an index into it, the bottom entry draws nothing whatever it is
called, and an index past the end draws in the protocol's gray with every bar lit
(`priorityLevelFor`). Its geometry is a shared contract, `@kangentic/branding`'s
`assets/priority/meter.json`: `scripts/syncBranding.mjs` carries its numbers into
`src/brand/priorityMeter.generated.ts` (so `sync:branding:check` guards drift) and refuses a
contract whose rules read differently from `src/lib/priorityMeter.ts`, which draws one bar per level
above the bottom in the level's color, lit from the left, with width, gap and height each rounded
once to whole device pixels (`PixelRatio.roundToNearestPixel`'s rule) so the bars are equal at every
density. The generated file holds the current numbers; at branding 2.15.0 a bar is 3 dp wide, 10
tall, 2 apart, radius 1, and unlit at 30%. The bar's height is the title's capital height
(meter.json's `alignment`), so the row's center alignment centers it. The meter is decorative;
its wrapper carries "Priority: <level>" for a screen reader. The labels row holds labels only, so a
card with a priority and no labels has no labels row. An older desktop sends no scale, so no meter
draws. The desktop's Settings > Task > Cards Priority and Labels switches (protocol 0.29.0's
`showTaskPriority` and `showTaskLabels` on the board snapshot, desktop 18f351747) hide the meter and
the labels row on every card: the Board with its Done column, the Agents feed, workflow canvas cards
and the workflow view's compact card. A hidden meter keeps no room, as for a task with no priority.
They are `TaskCard`'s own `showPriority` and `showLabels`, apart from `showMetaRow`, because the
switches leave the link row and the attachment count alone. Each card reads its task's own board
(`selectShowTaskPriority`, `selectShowTaskLabels`), which reads on until that board loads and when
an older desktop sends neither key, the desktop default. The desktop raises no board event for its
settings, so a change arrives with the next snapshot. The switches are the card's alone: an open
task's details sheet draws both, as the desktop's task window does.
Under the title row is the desktop's **link row** (kangentic #1317 and #1342, tasks #180, #184 and
#185): a task's issue, its artifacts and then its pull request, 22 dp pills that share a row
equally, drawn by `CardLinkRow` and wired by `useCardLinks`. At most two share a row, so with all
three the pull request takes a second row of its own, as the desktop's `prOnOwnRow` does, and the
card grows by one pill and the gap above it. The issue pill (protocol 0.35.0's `issue_links`, the desktop's `IssueChip`
card variant) names the first issue by its title, or by its tracker's id when the desktop has no
title for it, wears the tracker's logo, and carries a chevron when there are several. It opens one
issue straight away and several as the Issues sheet. The id is drawn exactly as the desktop sends it,
so a pull request in another repository, which the desktop links as an issue, reads `#12` on GitHub
and Bitbucket and `!12` on GitLab and Azure DevOps. The pull request pill reads `#N | icon Word` in the desktop's
`prCardPresentation` words and colors, and opens the PR through `Linking.openURL`, https only. The
artifacts pill names the first artifact, opens a single one directly and several as the Artifacts
sheet, and wears that artifact's tool logo (task #184, decision A1). The phone works the tool out
from the link alone, as the desktop does: `src/lib/artifactPlatforms.ts` ports the desktop's
`artifact-platforms.ts` table and matcher (string parsing, since Hermes' `URL` is partial), and
`src/lib/artifactPlatformMarks.ts` copies its one-color marks verbatim (Simple Icons, CC0, and
lobe-icons, MIT, whose notice the file carries). `ArtifactPlatformLogo` draws the mark in the
pill's color, and the plain link icon for any other site or a platform with no mark, as the
desktop does; the pull request pill keeps its own icon. A pill's touch area is 44 dp tall, holding
one opens the card's own menu, and each link is also an accessibility action on the card, which
VoiceOver reads as one node. The Agents feed and the Board draw the same row, as the desktop's board
card does (task #184 reversed #180's pull-request-only Agents card); a completed card and a workflow
canvas card draw no row. The desktop's Pull requests, Artifacts and Issues card switches (protocol
0.33.0's `showTaskPullRequests`, `showTaskArtifacts` and `showTaskIssues`) each hide their own pill.
A desktop older than 0.35.0 sends no issues, so its cards draw the row they drew before. The one
difference from the desktop's row is forced: a state word that cuts short where the desktop measures
its pill and drops it.
A task with no session at all and nothing else in its footer shows the desktop's attachment count
there: a faint 15 dp paperclip and the number (`AttachmentCountBar`, the desktop's
`attachment_count > 0 && displayState.kind === 'none' && !idleFooter`). The phone keys it on the
board row (`session_id` null and the row not archived) rather than on its own `none` state, which
also covers an ended session the phone holds no entry for, where the desktop draws nothing. It is
information, not a control, on both apps. A running card whose idle reason carries `stopped` (protocol 0.28.0:
the board stopped it, by its column's turn-end rows or a reply ending on "Needs owner:") wears the
desktop's `agent-stopped` pennant in place of the envelope (`AgentStatusIcon`'s `stopped` kind,
accessibility label "Stopped"), in the header too, and shows no wait time, since the desktop's
pennant has no tip and no clock. The counting envelope stays where marks are counted (the project
picker, the section legend).
A paused task the desktop offers no Resume for reads `paused: true, resumable: false`, so its card
reads "Paused" with no Resume control, as the desktop card does. In practice that is a task sitting
in Done UNARCHIVED (created straight into the column, say), because the desktop archives a task in
the same step as its move into Done. An ARCHIVED row never reads Paused, though its `paused` is
true: the desktop draws an archived task as a compact card with no footer (the Done column's
Completed list and the Completed dialog), and a footer there would put "Paused" on nearly every
completed card. To Do needs nothing: a move into To Do removes the task's session rows on the
desktop, so its row says `paused: false`. One difference stays: tapping that unarchived paused
Done card opens the edit form, where the desktop opens its task detail, which shows nothing
session-shaped there because Resume is hidden in Done.
Every footer keeps the usage bar's box, so a card holds one height from queued through running, and
the usage bar itself draws at 0% while the window size is unknown rather than mounting late. The
footer spinner (`StatusSpinner`) turns as the desktop's does, with two departures forced by
`motion-conventions.md`: it turns only where motion is allowed (reduced motion off, the screen
focused), and only for `statusSpinner.holdAfterMs` (30 s), then holds still. A queued session can
wait minutes for a slot, and an agent that never reports a model reads "Starting agent..." for its
whole run, so an unbounded turn would keep the app drawing frames for the whole wait; the bound is
longer than the respawn and Resume waits (20 s each, Resume's counted from the desktop's accept),
so neither normally freezes mid-wait. A footer spinner is keyed on its label, so each new step
gets a fresh window. Its one Reanimated mapper is mounted only on a spinning row.

**`TaskHeader`** reads the same `cardSessionDisplay` and draws the desktop task view header's glyph
for each state (`TaskDetailHeader.tsx`): the agent icon while running, a still clock while queued,
the spinner while a step label is in flight, the Resume control for a paused task the desktop
offers Resume for (with or without a session the phone holds), nothing once the session has ended.
No surface draws an agent icon for a session that is not running.

Under it an open task has the **usage strip** (`SessionUsageStrip`, the desktop's `ContextBar`, task
#180, rebalanced in task #189): the desktop's pills, unoutlined, for the model, its effort, and one
context pill holding the tokens in its context window, the bar and the percent, the model one tone
above the rest. It starts at the back button's edge and ends at the column chip's, and the title row
gives up its own bottom line so one line runs under both. The model and effort always show whole.
Short of room, whole pieces fold in the desktop's order (`src/lib/usageStripFold.ts`, after its
`context-bar-fold.ts`): the tokens once the bar would drop under 80, then the context pill whole
below the bar's 40 floor, decided from widths the fold cannot change (an unseen copy of the figures
is always laid out). The strip is 32 dp from the screen's first frame and blank until the agent reports
usage, because the terminal's cell is fitted to the room under the header and a strip that arrived
later would refit it under the reader. Through a session swap it keeps the last figures. The strip
and the title each open the **task details sheet** (`task-details`): the title in full, the
priority, the labels, the description, and what the session has cost, read only. A Command Terminal
and a completed task have neither: the first has no task, and the second's Summary and Description
already say it.

A **queued** session's terminal lens shows the desktop's queued task window (`QueuedPanel`, after
`QueuedPlaceholder.tsx`, protocol 0.28.0) over the pane, as the Resume panel does, with the quick
keys hidden: a heading in the card's words without the dots ("Next in line", "2 tasks ahead",
"Queued"), the "{position} of {total}" pill, and what holds it, "{column} runs one agent at a time"
with the column's icon or "Up to N agents run at a time" with a gauge, in the desktop code's plural
forms. The desktop's numbered line of the tasks ahead is not on the wire, and the reason line opens
nothing (the desktop's opens the column manager or Settings). A swap's quiet veil yields to it, since
a queued successor never paints.

A task's **artifacts** (protocol 0.28.0's `BoardTaskWire.artifacts`, the links the desktop chips
show) appear in two places on the phone: the card's link row (above) and the long-press hub. In the
hub one link is its own row; several are one "Artifacts" row, as the desktop's menu has one item,
which opens a form sheet (`task-artifacts`, the desktop's Artifacts menu: each link's tool logo,
its name, and its host where the desktop names the tool). The one-link row wears the logo too. The
desktop also carries them in the task window's header
and in the completed strip; the phone deliberately does not (design decisions D2 and E2, task #145):
the session header has no room for a button, and the hub is one long-press away from every card, on
the session header's column chip too. A completed task's hub has no such row (its own shorter list,
below), as the desktop's menu on a Done card has none. Only https
links are shown and opened, through `Linking.openURL` as Chat's links are (`openableArtifacts`), and
only those whose host the caption can name truthfully: a link whose authority holds a `user@` part, a
backslash, whitespace or a control character is left out, because the OS openers read those
differently from a string split (Chrome opens `evil.example` for `https://evil.example\@trusted.example`).
At most the protocol's `BOARD_TASK_ARTIFACTS_WIRE_MAX` (20) are kept, which the parser does not
enforce itself. A link the OS refuses reports through the handled-error door as
`task-artifact-open`. The wire carries no platform, so the logo is worked out from the link, as on
the card.

A task's **issues** (protocol 0.35.0's `BoardTaskWire.issue_links`, task #185) follow the same
pattern, right after the artifacts as on the desktop's menu (`IssueKebabItems`, design decision
B1). One issue is an "Open issue #212" row under its tracker's logo, with its title as the
caption; several are one "Issues" row, captioned with their ids, which opens the `task-issues`
form sheet: each issue's tracker logo, its id in gray, then its title on one line (a span inside
one `Text`, since a second `Text` in a flex row measures narrow on Android). The hub keeps the row
when the Issues switch hides the card's pill, as it does for the other links, and a completed
task's hub has none. There is no Link issue or Edit issues row: the phone cannot change a task's
issues. Issue links get the artifacts' checks (`openableIssues`): https only, an authority the
openers read the same way, at most `BOARD_TASK_ISSUE_LINKS_WIRE_MAX` (20). Unlike an artifact, an
issue names its tracker on the wire, and the phone maps that name to a logo only through a closed
set of the seven trackers the protocol names. Any other string, `constructor` included, draws the
plain link icon, because a wire string that indexed the marks table directly would find an
inherited property and throw while rendering a card. A link the OS refuses reports as
`task-issue-open`, apart from the artifacts' site.

**A finished task's hub** (task #180) is its own list, the desktop's Done card menu: View
conversation, View pull request, Move to column and Delete task. The hub and the Move sheet find the
task among the loaded archive rows when no board holds it (`useLiveOrArchivedTask`), and Done reads
Current in the Move sheet. It moves to any other column, To Do only on a desktop that can ask first
(below). An accepted move or delete drops the archive row at once (`removeArchivedTask`), and the
board is read again for the unarchived card.

**A move, archive or edit with no answer most likely landed** (task #197), because the desktop writes
the row before it answers, so the board is read again and decides. The Move sheet and the hub close as
if it had, and a card that went ahead stays in its new column. A finished task leaving Done keeps its
archive row, since it may not have moved, and Done is read again too, because no board read carries
the archive. Edit task stays open under its failure line, so what was typed is not lost. For any other
failure the task screens show the desktop's own sentence when it refused, and a fixed line when it did
not (`taskActionFailureLine`).

**Delete asks first**, in the hub's own sheet (`UnsavedWorkAsk`): what goes, then Delete above
Cancel, so a double tap on the row lands on Cancel. It asks every time, because the desktop counts no
unsaved work for a delete, and it stays up until it is answered.

**Moving to To Do or Done** asks first too, but only when the desktop says work would be lost (task
#180, protocol 0.34.0). Both delete the task's uncommitted files, and To Do deletes its branch as
well. The desktop checks before such a move and refuses it `unsaved-work` with the number of files
and commits, and the sheet that asked for the move (the Move sheet, or the hub's Archive) turns into
the question: what is deleted, what is kept, then the move above the way out. Agreeing sends the
move again with `confirmUnsavedWork`. So the card never jumps there and back,
`moveTaskOptimistic` moves it into those two columns only once the desktop has taken the move; into
any other column it still goes at once. Done keeps the branch, so a Done refusal that counts commits
and no files is confirmed without asking. Both counts zero means the desktop could not check, which
reads "Any unsaved work".

A desktop before 0.34.0 refuses nothing, so there an ordinary card's move goes through unasked, as it
always has. Task #180 opened To Do to two more cards, and on such a desktop they stay out of it (task
#182): a finished task's, whose branch that desktop deletes the next time the project opens, and a
paused workflow's, whose worktree it removes at once. The Move sheet disables To
Do for them (`workflowMoveTargetIds`), and the hub disables Move when no other column is left. No
protocol field marks the refusal itself, so `desktopAsksBeforeDeletingWork` reads the board's
`pullRequestChecksOffered`, which no desktop sends without it, and reads it whatever the phone was
granted. A board that is not loaded counts as a desktop that cannot ask.

**Resume** is the desktop task view's, from the phone, on three surfaces: the session screen's
terminal lens shows the desktop's "Resume session" button in place of the terminal (`ResumePanel`,
quick keys hidden), the header shows a play circle, and the long-press hub gains "Resume session".
All three read one gate, `useResumeOffer`: a task the card reads as Paused (so a label in flight -
a respawn's step, or the desktop's own "Resuming session..." - is never offered Resume) that the
desktop marks `resumable` (protocol 0.16.0, desktop task #762). The flag is the desktop's promise
that `start-session` resumes the paused task exactly as its own Resume button does: the same
conversation, a "Resuming session..." label, no on-enter automations and no column message. Its
authoritative home is the BOARD ROW (`BoardTaskWire.resumable`): a desktop pause clears the task's
`session_id`, so once the board refreshes the phone holds no stream on the paused session, and a
pause, resume, move or archive each refreshes the row by a board event. The stream's copy
(`SessionActivityEntry.resumable`, from the snapshot and the `status` push) counts only while the
board row still names that very session, which keeps a screen open through the suspend itself
current until the board catches up; after that it can be stale (a move to Done is no edge of the
session) and never outvotes the row. A null or absent row field is a desktop before 0.16.0, which
answers `start-session` by STARTING the column, re-running its automations, so Resume stays hidden
there rather than meaning something different from the desktop's. The row's `paused` (protocol
0.17.0) is never a gate: it makes a task paused in Done read as Paused, and `resumable` is false
there, so no surface offers Resume for it. A tap sends `start-session`
(`resumeTaskSession`); the attempt lives in `resumeStore`, shared by the three surfaces, and runs
THROUGH the desktop's "Resuming session..." label until a new session holds the task. It fails with
the desktop's refusal text; with "Session could not be resumed." when the label clears with nothing
bound and the task paused again, which is the only sign of a failed spawn the desktop sends
(`resumeProgress`, read off the board row by a store subscription, so no surface has to be mounted
when it happens); or with the same line after `RESUME_WAIT_MS` (20 s) when no label ever came, since
a resume that goes nowhere after the desktop accepted it sends the phone nothing. A labelled resume
is not bounded by the clock: the label clearing settles it either way, and the bound, re-armed
while the label shows, only fails a label that clears onto neither a bind nor a pause (the task
left a Resume column). The terminal lens shows the
failure line in its Resume panel and the other two lenses in the footer, above the switcher, both
in the muted caption the desktop uses for that line. There is no toast: the desktop also raises
one, and the phone deliberately does not. A screen with no session keeps that switcher (the footer
is the switcher alone unless the desktop names a paused session to hold for, below), so a paused
task opened on a remembered Chat lens, which has no session to read and says so, can still reach
its Resume panel and its diff.

**Resume on open** (protocol 0.28.0, desktop #1069). Opening a task the desktop's idle timeout
paused resumes it, as opening it on the desktop does (30 minutes, on by default since desktop
0b9005758, so most push taps land on one). The phone sends `start-session` with `trigger: 'open'`
(`resumeTaskOnOpen`), never the Resume button's plain start, which resumes a person's own Pause and
can deliver the column's message, a paid turn. The desktop resumes only an idle-timeout pause whose
resume sends the agent nothing, and answers everything else `not-eligible`. It is sent only when the
board snapshot's `resumeOnOpenOffered` is true: an older desktop drops the trigger and would take
the paid path, so it gets nothing and keeps its Resume button. (The read-stream response carries
the same flag for a client that reads a stream first; this phone reads boards first at bootstrap
and needs the row to decide, so only the board's copy is kept.)
Once per OPEN, never on a reconnect, a re-subscribe, a return from a sheet or a pause that lands on
a screen already open, because the desktop guards the same loop (a focused window would otherwise
resume, idle and pause all night). Nothing on the session screen can tell those apart: a push tap
onto the screen already on top keeps its route key and does not remount, and its effects re-run on
every rebind and focus. So the open is noted where the navigation is performed
(`src/navigation/taskOpenIntent.ts`: `PendingNavigationRunner`'s open-task, both Agents card kinds,
`useOpenBoardTask` for the Board and the workflow view), in a one-slot, in-memory intent that must
be claimed within 10 s, so a restored route never replays one and a lost navigation's intent is
never picked up by a later remount. The session screen is its one consumer (`useResumeOnOpen`): it
claims the open on mount or when a note lands while it is on top, and decides ONCE, as soon as the
task's row is in a board read on THIS connection (`snapshotAt` at or after the channel store's
`establishedAt`; a push tap into a warm app otherwise reads the row cached from before the pause and
drops the open). It sends only where `useResumeOffer` offers Resume. The open is spent on that look
whatever it decides.
The attempt is the shared `resumeStore` one (`origin: 'open'`), so the panel, the header and the
long-press row all read "Resuming agent..." from the moment the screen opens and none can be
pressed, which is what keeps a Resume tap from sending the paid start on top of the free one
(design decision B1). It never fails: `not-eligible`, a refusal, a lost connection, a `starting`
the desktop then leaves paused (it decides whether a resume would start fresh only after its git
phase) and the 20 s bound all clear it to the plain Resume button with no error line, since an
open is not a request the person can fail. A task whose last start never reached its agent shows the
desktop's reason under the Resume button (`start_blocked_reason`, above).
Otherwise the Resume panel puts one line under the button saying who paused the task (protocol
0.29.0, the desktop task window's `pauseNote`): "Stays paused until resumed." for a person's pause,
"Paused while idle." for the idle timeout's, and nothing for the desktop's own pause or an older
desktop. It draws only at rest: not while a resume runs, not after one fails (that line speaks
instead) and not beside a blocked start's reason. It is also held back while an open of the task
waits to be decided (`useResumeOnOpen` returns `openPending`, seeded on the first render from the
intent slot by `isTaskOpenPending`): a push tap waits for a board read on the current connection, and
"Paused while idle." under the button for that wait would read as a declined open when the task is
about to resume. So the idle line shows where the desktop's does: on a task an open did not resume.

**Chat on a paused task** (protocol 0.26.0, named by 0.27.0). A `send-user-message` to a task's
session with no running agent (paused, queued or exited) is HELD by the desktop for the task's next
agent and answered `delivered: true`. That is all the sender sees until that agent starts: the
message then lands as its opening turn in the transcript, and several held messages land as one
numbered turn. A queued session keeps the row's `session_id`, so its composer already sends. A desktop pause clears
it (the idle timeout included, which pauses the way the Pause button does), and the row names the
paused session in `paused_session_id` instead. That is the desktop registry's id, which a desktop
restart replaces; the new id reaches the phone as a board event, so the next snapshot carries it.
While the row reads `resumable` with no spawn label, the Chat composer stays live on that id
(`pausedComposerSessionId` in `sessionResolution.ts`), on a screen opened fresh as well as one bound
when the task paused, instead of going inert and then switcher-only with the quiet window. With no
session on screen to read, Chat's empty state says "Paused. Messages wait for the next agent." in
place of "No active session for this task", which would contradict the composer under it. Terminal
and Changes are unchanged. `SessionInputBar` takes the id as `composerSessionId`, apart from its
`sessionId`, and it feeds the composer only, never the screen's binding, the stream or the resume
watch. The row is the only source, and a session the screen remembers is deliberately not a
fallback, because the phone ships ahead of the desktop: v0.51.0 (protocol 0.25.0) sends no id and
refuses the send, so its null leaves the footer as it was in app v1.3.0. A send that lands between a
desktop restart and the next snapshot names the replaced id and reads "Session ended", as any
refused send does, and the next one holds. While the task reads as preparing and no quiet window
covers the pane, the session screen draws the same `SessionSwapVeil` in its waiting face (the
desktop's launch overlay, the screen's "launch face", with no deadline and the footer down to the
switcher): on a screen that never bound a session (opened from a sessionless Paused card, or onto a
first start), and on one bound to a paused row whose resume has been labelled but whose feed has
not ended yet, which would otherwise show the raw paused frame with live quick keys for the whole
git phase. When that paused row's end then opens the quiet window, the window opens already cleared,
so the dead frame never comes back between the label and the successor's paint. A respawn never
reaches the launch face: its suspend is held until the labelled end, which opens the quiet window
as before. On the board, a sessionless
card the desktop keeps a session story for (resumable, or labelled) opens the session screen rather
than the edit form, as the desktop's card opens its task detail.

**Pause** is the desktop task header's, from the phone, on one surface: the long-press hub gains
"Pause session" (the desktop's label and its `CirclePause` glyph) where Resume would sit. The two
never show together, because the gate is the board row's `pausable` (protocol 0.18.0), which a
desktop sends true only for a task with a LIVE session (running or queued) outside To Do and never
beside `paused: true`. It is the desktop's promise that `pause-session` pauses that session exactly
as its own Pause button does. A null or absent field is a desktop before 0.18.0, so no Pause. The
desktop answers on ACCEPT while the agent shuts down behind it (about 3 s and past 10 s at worst,
per the desktop's `pause-session` handler; read from its source, not measured), so the hub settles on
the BOARD ROW, never on the response: the row shows "Pausing agent..." (the desktop's own pending
copy) with every row disabled until the task's row reads `paused: true`, or until the task leaves
the store, which is what the Agents feed's sessions projection does with a paused task that offers
no Resume. A refusal stays in the sheet with the desktop's text ("This task has no running session
to pause." means the view was stale), and every refusal re-reads the board so the stale row loses
its Pause. A timeout is not a failure: the desktop takes the task lock first and a long move can
hold it past the phone's 10 s, so the board is re-read and the sheet keeps waiting, and only after
`PAUSE_WAIT_MS` (20 s from the tap) does it give the row back with "Desktop has not confirmed the
pause yet". A paused row landing after that takes the line down again, with the sheet left open
where the user is. The session view's header has no Pause yet; the desktop's own header carries a
pause/resume toggle, which is the next surface if one is wanted.

**Command Terminals** (protocol 0.20.0, task #113) are the desktop's Ctrl+Shift+P agents: the
project's default agent at the project ROOT, on the default branch, with no task, four at most per
project. The phone starts, opens and stops them over the `command-terminal` verb, and since
protocol 0.24.0 (task #160) lists and resumes the conversations of ones that ended.

- **Where they live.** Every board snapshot, either view, lists its project's live terminals
  (`commandTerminals`, by slot) and says whether this desktop offers the verb to this device
  (`commandTerminalsOffered`); the board store keeps both per project. A terminal's start, end and
  rename arrive as a `command-terminals-changed` board event (the debounced board refresh); its
  activity rides its own `read-stream`, exactly as a task agent's does.
- **The activity entry** is registered as its own kind (`SessionActivityEntry.kind:
  'command-terminal'`, `taskId: ''`) by the same reconcile that registers task agents, and its
  stream is wanted the same way. It never touches the task machinery: a terminal's end arms no
  respawn retention, no successor hop and no ghost row (decision C2: a terminal ends with its
  agent, so its card goes in the pass that sees it unlisted). The desktop stamps a terminal's
  stream events with a made-up task id that names no board row; the store never records it.
- **Starting.** The Board header's Terminals button (hidden unless offered) is the "new
  terminal" mark with none running and nothing to resume, and one tap starts one; with none
  running but Earlier conversations to resume, the terminal mark at rest with no count, and a
  tap opens the sheet (task #160, decision A1); otherwise the terminal mark and the count, amber
  when any terminal is idle or asking (H1), green otherwise, and a tap opens the Terminals sheet. A start goes through `launchCommandTerminal`, which opens the terminal's screen
  at once and records the start in `commandTerminalStore` (which outlives the screen), titled
  with the predicted lowest free slot until the answer carries the real one. The reconcile keeps
  a started terminal's stream wanted until a board lists it (`LAUNCH_LISTING_GRACE_MS`), because
  the screen subscribes a round trip before the board event lands. A refusal shows one plain
  line by its typed code for `START_FAILURE_HOLD_MS`, then the screen routes back. A failure
  other than the cap reached by a race reports through the handled-error door
  (`command-terminal-launch`).
- **Earlier** (protocol 0.24.0, task #160). Under New, the sheet lists the desktop panel's
  Earlier conversations (`list-earlier`), each its name (the terminal's name when it ended, else
  its first prompt, else "Untitled conversation") over when it ended ("2 hours ago",
  "yesterday", then the date, the desktop's `endedLabel`), in a FlashList capped by
  `terminalsSheetReservedHeight`, with a "Running" heading over the live rows while it shows. A
  tap resumes it (`resumeCommandTerminal`): the same launch as a New, carrying the conversation,
  so the screen opens at once titled by it on "Resuming conversation...", the row is hidden from
  the tap, and a refusal reads "Couldn't resume conversation" over the desktop's own words
  (`conversation-gone` drops the row; any other refusal re-reads the list). Sent only where a
  snapshot's `earlierConversationsOffered` says so. The list lives in `commandTerminalStore`,
  is read on the sheet opening and the Terminals button mounting, and is re-read, only where the
  phone already holds it, on every `command-terminals-changed` (a conversation joins or leaves
  Earlier when a terminal starts or ends), on a terminal's `session-ended`, when a stop is
  answered, and after every bootstrap. Each of those re-reads starts BEFORE the board refresh
  that drops an ended terminal, because the sheet stays open while the list loads and closes
  only when nothing runs, nothing is in Earlier, no read is on its way and no failed read has
  a line to show. An answer that predates a row the phone dropped itself (a resume, a gone
  conversation) is read again (`commandTerminalEarlier.ts`), and one that lists exactly what
  the phone already holds keeps the held rows, so nothing re-renders (`setEarlier`). A read
  that fails with
  nothing held shows "Earlier didn't load - check the connection" (the sheet stays open on it)
  and reports as `command-terminal-earlier`; a held list stays as it was and reports nothing,
  since its rows are still on screen. The mock desktop serves both actions, recording a conversation when a USED terminal ends,
  so it starts with none and the store capture's one-tap start is unchanged. The sheet's route
  turns off react-native-screens' animated `fitToContents` resize (`sheetResizeAnimationEnabled:
  false`, Android only): measured on a release build, with it on the sheet never grew back after
  the last terminal's row left, leaving the Earlier list below the screen (see the comment in
  `app/_layout.tsx` for what was measured and what is only read from source).
- **The terminal's screen** (`CommandTerminalScreen`, its own route, not a mode of the task
  SessionScreen, whose swap, Resume and archive machinery a terminal has none of) has the three
  lenses: Terminal, Chat and Changes (the project folder, `read-diff` with no `taskId`). Chat is a
  task session's Chat, prompt cards included, and its conversation comes over the same
  `transcript-window` and deltas (task #195, desktop kangentic #1559): a new terminal's is empty, so it
  shows the reading view until its first message. It stays on the reading view for an agent whose
  conversation the desktop cannot read, and on an older desktop, which answers every terminal with an
  empty window. A card's "Open in terminal" goes to the Terminal lens through `terminalUiStore`, as on
  a task. The header shows the terminal mark,
  its name, the "Command Terminal" pill once it has a name of its own, and the desktop's round
  Stop. It LEAVES whenever the terminal ends: its own Stop (one tap), a `session-ended`, a listed
  terminal leaving the board, or one the loaded board never lists past
  `UNLISTED_TERMINAL_GRACE_MS` (a notification tapped after it ended).
- **Input is held** until the desktop has classified the terminal's agent
  (`SessionActivityEntry.activityObserved`: a non-null snapshot state, or an `activity` or
  prompt push): the xterm pane, the direct key field, the quick keys and the composer all drop
  input before then, and the input actions themselves (`writeTerminal`, `sendUserMessage`,
  `answerPermissionPrompt`) refuse a terminal session that is not yet classified, so a surface
  that forgets the screen's prop, a prompt card included, still cannot send. In the moment after
  spawn the PTY can be a bare shell at the project root; holding input there is the phone's half
  of the desktop's promise that the verb adds no shell reach.
- **Elsewhere.** The Agents feed draws a terminal beside task agents in Idle, Active and Queued,
  always with the pill and never a #number; long-press opens its two actions (Open, Stop). A
  terminal's notification carries `sessionKind: 'command-terminal'` and the terminal's name in
  `taskTitle`, so a tap opens the terminal by its session (`open-command-terminal` on the pending
  navigation slot) and never the made-up task id as a task.
- **Where the phone differs from the desktop:** no floating windows (a sheet, then a full screen);
  no branch shown or switched (E1); no model or effort change; no "limit reached" text (New greys
  out at four); a working terminal's mark is drawn static, not blinking, since a blink on every
  working row would be an animation that never stops; and a stopped or failed terminal sends the
  user back rather than closing a window. In Earlier: no search field and no Rename or Remove
  (the protocol carries none of them); no hover tip with a cut name in full (it is in the
  screen-reader label, and is the terminal's title once resumed); no reason line at four (the
  rows grey out, as New does); a resume always takes a new terminal, never an unused one in
  place; a rename or removal made in the desktop's Earlier list sends no event, so it shows the
  next time the sheet opens; and resume failures show on the terminal's failure face rather than
  in a toast.

**The Home feed's sections** are the desktop Agent Monitor's groups in its order, Idle (waiting on
you), Active, then the two statuses that are not running: Queued, its own section, and Paused,
which holds only suspended sessions (the Monitor files the two together under Paused). The split is
feed-level (`selectFeedSections` in `screens/home/feedSections.ts`), deliberately **not** a new `TriageSection`:
`sectionForEntry` stays a pure function of `entry.state`, which the wait time, the notifier and
section re-stamping read, which keeps both states structurally unable to reach `endedSessionIds`
or `SessionScreen`'s `sessionEnded`, and which keeps a swapping row in its existing section rather
than bouncing it through a new one twice in five seconds. An empty section is never drawn. A row's
section follows what its CARD says (`feedSectionForEntry`), not its raw `sessionStatus`, with one
judgement for a preparing card, since a board row can carry a label and `resumable: true` at once
(the desktop counts the suspended row as paused through every respawn gap and every resume's git
phase): a session that ended INTO a spawn (its end carried a label) stays in its activity bucket,
so a model switch never hops; a label landing on a paused session (a Resume under way) stays in
Paused and leaves it once, when the successor binds (a feed still held on the paused row leaves a
round trip earlier, at its own labelled end). A queued session that ended keeps Queued for its
window.

**Sessionless task rows** (protocol 0.16.0) are the one kind of feed row with no activity entry: a
board task the desktop keeps in its `'sessions'` projection with no session on it, that no entry
claims - a paused task after a cold start, whose pause the phone never watched, or a first start
before its agent exists. A resumable one goes in Paused; a labelled one (a first start, which the
desktop classes as an active phase) in Active. The card is the session row minus everything a
session supplies (no status icon, no wait time, no snippet, no usage), ordered by the row's
`updated_at`, keyed `task-<id>`, and opens the session screen with no session id.

**The feed stays where it is as agents come and go** (task #195). FlashList keeps the first visible
row in place, which suits a feed that is scrolled down. At the top it would hold the lead header as
sections appear above it and open the feed away from what needs you, so the row that leads always has
one key (`LEAD_HEADER_KEY`) and never moves. FlashList also draws rows for the offset it believes, not
the one on screen, and three things could part the two and leave an empty gap in the list until a
refresh: pinning the list to 0 against FlashList's own correction (gone with the key), a row count that
changed while the tab was hidden and Android had detached the list (keeping the position is off while
the screen is not focused), and a dropped last scroll event (`scrollEventThrottle` is 16, since
Android sends nothing for a dropped one). `tests/components/TriageHomeScreen.anchor.test.tsx` runs each
against the real FlashList with the native half scripted, and all of them left a gap before the fix.
That one of them is what was reported is inferred: on an emulator release build the gap did not show
even without the fix, in 32 returns to the tab, flings and row changes behind it.

**The section filter** is the phone's own addition (the desktop Monitor has no equivalent): a
filter button beside Settings in the Agents header opens the "Show sections" form sheet
(`SectionFilterScreen`, route `section-filter`), which lists all four sections, empty ones
included, each with the glyph its cards wear (drawn still: it is a legend) and how many sessions
it holds. A tap applies at once and persists as `hiddenTriageSections` in the settings store; it
never applies to the Board. Each row is a whole-row 48 dp target, and the control is each
platform's own pick-several list: Android's leading Material checkbox on a tinted row, iOS's
trailing checkmark, untinted (a switch was rejected, since both guidelines keep it for an
independent on/off setting). A hidden section draws neither header nor rows, the snippet pre-warm
skips it, the header button carries an accent dot while anything is hidden, and a feed whose every
session is hidden shows `FilteredEmptyState` with Show all rather than "All quiet". The grouping
lives in `screens/home/feedSections.ts`, so the sheet counts exactly what the feed draws.

**Collapsing a section** is also phone-only (the Monitor's headers are plain labels). Tapping a
header hides its rows and keeps the header and its count, and each section collapses
independently: `collapsedTriageSections` in the settings store is a list keyed by title. It was
one title at a time until the feed grew to four sections, when collapsing a second section
re-expanded the first above it and read as a tap that did nothing; an install still holding the
old single value (`settings.collapsedTriageSection`) carries it over on hydrate. **The only section
on screen is always open**, whatever its stored collapse: its header keeps the title and count but
loses the chevron and the press (`SectionHeader`'s `alwaysOpen`). "On screen" means a section with
rows that the filter shows. Collapsed, it was the whole feed reduced to one header over an empty
page, which a user hit with Idle and Active shown, Active collapsed and no agent idle (task #107).
The stored preference is untouched, so it applies again the moment a second section has rows.

Killed-app data messages run through a
headless expo-notifications background task (`backgroundPushTask.ts`, registered from `index.js`
outside React). While backgrounded in foreground-service mode, `localNotifier.ts` turns
activity-store transitions into the same notifications locally (three of the six categories have
an activity-store signal to fire from; `plan-complete`, `spawn-stalled` and `workflow-complete`
are push-only; 30s per-session-per-category cooldown, suppressed while
foregrounded, and gated by the same per-category Settings toggle as remote push), and
`foregroundService.ts` owns the ongoing LOW-importance connection notification, and with it the
service's native state: callers declare a desired state and one serialized reconcile loop applies
it, so a start and a stop can never interleave into an orphaned service (MOBILE-3). A stop that
exhausts its retries is a named residual, not a closed case - see the keepalive section above.

Taps route to the task screen via `tapRouter.ts`, differently per platform because the two carry
task identity differently. Android reads `{ taskId, projectId, sessionId }` straight off the
notification, which Notifee posted after decrypting. On iOS the tapped notification carries only
the sealed blob, and deliberately still does: the Notification Service Extension rewrites the
title and body but never touches `userInfo`, so no task identity is stored in the OS-visible
object. The router decrypts it **on tap**, when the app is running and the
push key is reachable, and routes from the plaintext (`addNotificationResponseReceivedListener`
for a warm tap, `getLastNotificationResponseAsync()` for a cold start). That is what keeps
`taskId` out of the OS-visible payload; a plaintext routing id in `data` would be the easy version
and is what `e2e-notification-privacy.md` forbids. A failed decrypt routes nowhere and the app
opens to Home.

A `workflow-complete` tap is the exception to "routes to the task screen": that envelope names no
task (its task and session ids are empty), so on both platforms the router publishes
`{ kind: 'open-project-board', projectId }` instead, the workflow's home project, which the runner
performs by selecting that project and navigating to the Board tab, unconditionally, since a cold
start has no project list yet and the Board falls back on its own. Any other category with an
empty task id routes nowhere, on iOS as on Android (iOS used to open a blank task screen).

Those two iOS deliveries are independent, and one tap can arrive through both, so the router
de-duplicates on `notification.request.identifier` and routes a given tap once. This mirrors
expo-notifications' own `useLastNotificationResponse`, which reads the cached response and
subscribes to the listener and then compares the same field (`determineNextResponse`); the
package's changelog records a fixed iOS bug where the response listener emitted duplicate
events. Without the guard the same task screen is pushed twice and the user needs two back
presses to leave it. The guard engages only on a non-empty string identifier, so a payload
without one still routes: dropping a real tap is worse than a rare double. Note it is a
LAST-ATTEMPTED latch, written before the decrypt, so re-running `routeFromPushResponse` with the
same response routes nowhere - which is why the pending slot below holds the resolved target
rather than the raw response.

**`tapRouter.ts` never navigates.** It publishes the resolved
`{ taskId, projectId, sessionId }` to the shared slot in
`src/navigation/pendingNavigation.ts`, and `PendingNavigationRunner` - rendered in
`app/_layout.tsx` as a sibling of the root `Stack`, immediately after it - consumes it and
performs a `router.navigate` from inside React. `navigate`, not `push`: in expo-router 57's stack
reducer a push always appends, so a tap for the task already on top stacked a duplicate screen,
while a navigate to the same task on top keeps that route (and its key, so no remount) and only
replaces its params; a different task still appends. The target carries no `mode`, so the screen
opens the lens the user last chose for that task (Terminal when none), for every push category
that names a task; it used to force Chat. A cold-launch tap can mount the screen before the settings store has
hydrated that choice, so the screen adopts it when hydration lands unless the user has already
switched lens. The
desktop-revocation reset in `connectionManager.ts` publishes a `reset-to-root` intent through the
same slot, for the same reason. That split is not stylistic. Since SDK 58 the imperative `router`
throws *'The imperative router is unavailable before the first render has finished'* until the
navigation container commits, and after that `router.push` still does not navigate: it adds to a
queue in React state, and a failure draining that queue is caught and becomes a `console.warn`.

On a native cold start the platforms land on different sides of that. `getInitialURLWithTimeout`
is synchronous on iOS and a Promise on Android, so the Android container suspends and a call from
outside React throws at the call site, while on iOS the call enqueues before the `SafeAreaProvider`
inside the container has rendered anything, because it waits for the OS to report insets. Through
SDK 57 that iOS case threw from the drain effect, above every route error boundary, including the
`AppErrorBoundaryScreen` added alongside this fix, and aborted the process: the iOS TestFlight
cold-start crash on 0.6.3 build 13. A `try/catch` around `push` does not help, because stopping a
throw does not perform the navigation.

Both platforms are fixed by consuming from inside the tree. There is deliberately no
`navigationRef.isReady()` guard in the consumer: since SDK 58 `isReady` is `() => true`, so it
would guard nothing. Correctness comes from tree position: the container binds the router in a
layout effect, every layout effect in a commit runs before any passive effect, and the consumer is
a descendant of the container, so its passive effect never sees the unbound router.

**Android has a third delivery path, and it was missing until 2026-10-03.** notifee's press
listeners (`onForegroundEvent`, `onBackgroundEvent`) fire only when the process is already alive,
whether foregrounded or started headlessly by an FCM data message. A tap on an alert for an app the
OS had KILLED launches a fresh process, and notifee reports that press only through
`getInitialNotification()`, which the router never read on Android. So that tap opened the Agents
feed and dropped the task, measured on a release build as no `session-open` at all after the tap,
while the same tap worked whenever FCM had happened to start the process first. The router now
reads it once at registration, beside the iOS cold-start read. A press reported by both a listener
and the launch read routes once, latched on notifee's notification id PLUS the alert's own
`postedAt`. Not the id alone: every task alert now posts under a stable id (one per session and
category, see Notification lifetime below), so an id-only latch would swallow a genuine tap on a
reposted alert. Both reports of one press carry the same posting, so the pair still collapses; an
alert from before this build has no `postedAt` and keys on its (random) id as it always did.

The runtime notification permission - Android 13+'s `POST_NOTIFICATIONS` and iOS's
`UNUserNotificationCenter` authorization, both via `notifee.requestPermission()` - is requested
once, the first time a session establishes. Establishment is the paired signal, so the one rule
reaches both a fresh install (prompted when pairing first connects, not on a cold launch) and an
install paired long before the prompt existed (prompted on its first establishment after
updating). `settings.hasRequestedNotificationPermission` makes it once-ever, since
`onEstablished` re-fires on every reconnect (a rekey does not - an already-established
re-handshake routes to `onRekey` instead). Two further guards: a user whose mode is `'off'` is
never prompted at all, and an in-flight guard covers the window where an open system dialog
backgrounds the app and the reconnect re-establishes before the flag is persisted. A
store-capture bundle (`EXPO_PUBLIC_KANGENTIC_SHOTS`, dev builds only) is never prompted either,
because the system alert would land in a listing frame and Maestro cannot pre-grant it on iOS.

**iOS was never asked at all until this landed**, and the failure was silent rather than loud:
`getDevicePushTokenAsync` only calls `registerForRemoteNotifications()`, which yields an APNs
token with no user authorization behind it - so the phone got a token, registration reported
success, the desktop sent, APNs delivered, and iOS discarded every alert.

The last known state is cached in `permissionCache.ts` - deliberately notifee-free, because the
keepalive gate must read it synchronously on the background transition and an awaited read there
is what causes `ForegroundServiceDidNotStartInTimeException`. It is a **tri-state**
(`granted` / `denied` / `not-determined`) because the platforms differ in what they can express.
iOS reports `NOT_DETERMINED`, so "nobody has been asked" is directly readable there - and it must
be preferred over the persisted flag, since iOS Keychain items survive app deletion and the flag
can outlive the authorization it describes: the prompt therefore fires on iOS whenever the OS
reports not-determined, whatever the flag says. Android has no such status (notifee reports plain
`DENIED`), so there the persisted flag remains the only record that the app ever asked, and both
the keepalive gate and the Settings notice still pair the two. Once denied twice, Android stops
showing the runtime prompt entirely, so Settings offers a route to the system notification
settings instead - on both platforms, since an iOS user with a denied authorization needs exactly
the same recovery route.

Unpairing sends `register-push` with `action: 'unregister'` while
the channel is still up and wipes the local push key (`pushKeys.clearPushRegistration()`), so the
previously paired desktop can no longer push anything this phone can decrypt - delivery through
Expo/FCM still reaches the OS-level token, but every attempt now degrades to the generic
placeholder, on the same failure path as a tampered or wrong-key blob.

### Notification lifetime: replace, reconcile, clear on open

An alert used to live until the user swiped it: every display took a random id, nothing replaced
and nothing cancelled, so coming back to the phone meant a stack of alerts for prompts already
answered and tasks already closed. Two layers fix it. The phone-only layer below (stable ids, the
reconciler, clear on open) needs the app process alive. The desktop's sealed clears (protocol
0.23.0, see Sealed clears at the end of this section) reach a phone whose app is NOT running.

**Stable ids (Android).** Every task alert, local or decrypted, posts under
`notificationIdForRouting` (`notificationRouting.ts`): `kangentic:<category>:session:<id>`,
falling back to the task and then the project (a `workflow-complete` names only its home project).
A repeat alert for the same session and category therefore REPLACES the one on screen, and a local
alert and a remote push for the same event share an id. Each posting stamps its own `postedAt`
(epoch ms) into `data`; the reconciler orders against it and the tap latch keys on it. The
placeholder keeps a random id and carries `postedAt` and nothing else. The id is on-device only
and holds nothing the notification's `data` does not already carry; iOS alerts keep the APNs
request's own identifier (no collapse id, see `docs/security.md`).

**The reconciler** (`notificationReconciler.ts`, started from `initializeNotifications()` on both
platforms, for the life of the process) lists what is displayed, asks the pure
`notificationStaleness.ts` which of it stopped being true, and cancels that. Android reads
`notifee.getDisplayedNotifications()` and cancels with `cancelNotification`; the keepalive's
connection notification is skipped by its fixed id and channel. iOS reads
`getPresentedNotificationsAsync()`, decrypts each presented alert's sealed blob in memory (the tap
router's path), and dismisses by request identifier; nothing decrypted is written anywhere
OS-visible or logged. Every failure is swallowed silently, which leaves the alerts as they were.

**Never dismiss on unknown.** The stores are empty on a cold start, hold the `'sessions'`
projection where a missing task may still exist, and SURVIVE every disconnect (only unpair resets
them), so `feedStatus: 'live'` and "every project has a board" both hold on stale data after a
reconnect. A rule therefore reads only state observed after the alert was posted, gated on the
source it reads: a board-row rule needs the project's board `snapshotAt` newer than the alert; a
session-state rule needs the session's entry FRESH (`feedStatus` `'live'` or `'ended'` and
`lastEventAt` newer than the alert; a `'pending'` entry never counts, since registration stamps
the clock over a default idle state). A session end counts whenever it was seen, since
`endedSessionIds` only records ends observed this run. Not a board gate for session rules: an
answer at the desk is a stream event and re-snapshots no board.

| Alert | Dismissed when |
|-------|----------------|
| any task alert | its task is archived, in a done-role column, or missing from a fresh `'full'` board |
| `input-required` | the session ended, a newer session runs, a fresh board drops it with no live entry left, its fresh entry leaves `permission`, or the prompt first seen resolves with no other awaited. NOT a move straight on to another prompt: the agent still needs input, and the local cooldown can have swallowed that prompt's own alert |
| `turn-complete`, `plan-complete` | a newer session runs (this desktop resumes into a new id on every column move), the task is gone from a fresh board with no live entry left, the session is thinking again, or the task left the column it was first seen in. NOT a bare end: an idle-timeout pause ends the session but keeps a resumable row |
| `session-failed` | a newer session runs for the task |
| `spawn-stalled` | a session now exists for the task |
| `workflow-complete` | only its home project's Board on screen |
| Command Terminal alert | by the session alone (its task id is made up): ended, gone from a fresh board's terminal list, or out of the state the alert claimed |
| Android placeholder | EVERY paired project's board and every live session it names were re-read after it |
| iOS alert the app cannot open | it is older than `PUSH_ENVELOPE_MAX_AGE_MS` (24h), past which it can never be opened |

"First seen" (column, awaited prompt) is recorded only from state newer than the alert, since the
push envelope carries neither; a local alert seeds its prompt at posting. "Live entry" is what
protects the successor race: a session subscribed from `successorSessionId` before any board names
it keeps its entry, so a board computed before the resume cannot dismiss its fresh prompt alert.
"A newer session" guards the same race: a board session this phone saw END is the predecessor on
such a board, never newer.

**When it runs.** The native list is read on a foreground, on the first board snapshot after start
(a cold start fires no `'active'` event), and when a surface opens; the local notifier and the
headless push task also tell it what they just posted. Every other store change re-judges the list
already held, with no bridge call, coalesced one microtask later (a zustand subscriber runs inside
the store write, before `storeFeed`'s prune). An activity change re-judges only when it touches a
tracked alert's own session (any session, for a placeholder) or records an end, since the stream
rewrites an entry on every event. Because the activity subscription is always on, the
same rules cancel during the Android background keepalive: an answer at the desk clears the
phone's alert while the app is still in the background. A dismissal also releases the local
notifier's 30s cooldown for that session and category, or the cooldown left by an answered prompt
would swallow the next prompt's alert; it is published before the native cancel settles, so a
next prompt landing inside that round trip still alerts.

**Clear on open.** `SessionScreen`, `CommandTerminalScreen` and `BoardScreen` claim a surface while
focused (`openNotificationSurface` in the pure `notificationSignals.ts`, so the screens import no
native module): a task's alerts, a terminal's (by session), a project's `workflow-complete`. A
matching alert is dismissed on every pass while the app is in front, so opening the screen clears
it and so does returning to the app on a screen already open. Not while backgrounded: a screen
stays mounted then, and the keepalive's alert for that very task must not be eaten on posting.

**Sealed clears (protocol 0.23.0).** Only the desktop sees a notified condition resolve while the
app is not running, so it tells the phone. The phone opts in with `register-push`'s
`acceptsClears: true` (`pushRegistration.ts`); the desktop skips a device that is connected at that
moment, since the reconciler above already handles it. A clear names alerts by category, project,
task and session id plus a `notifiedAt`, and arrives two ways:

- **Standalone**, under `data.clear` rather than `data.blob`: data-only at normal priority on
  Android, and on iOS a `content-available` push with no alert, at most one per device per 20
  minutes, which stays pending on the desktop until a visible push carries it or 24 h pass.
- **Piggybacked**, as `clears` inside a visible push's sealed envelope, applied BEFORE that push is
  presented.

The rule, in one pure function both platforms share (`clearEntryCovers` in
`notificationRouting.ts`, mirrored by `NotificationPruning.clearCovers` in the extension and held
to one fixture table by `nseCrypto.test.ts` and the `NSE crypto (swiftc)` job): remove an alert only
if its category and all three ids match AND its own envelope `sentAt` is at or before
`notifiedAt`. The bound makes delivery order irrelevant: a clear that Doze held back can land after
a fresh push for the same session and category, and must not remove it. So each decrypted Android
alert stores its envelope `sentAt` (the desktop's clock) in `data` beside `postedAt` (the phone's),
and an alert with no `sentAt` (the placeholder, one posted before this, a local alert whose change
carried no desktop time) is never removed by a clear; the reconciler judges it on the next open.
`sessionKind` is not compared.

**Local alerts are clearable from protocol 0.31.0.** While the keepalive holds the channel open the
desktop sends this phone no push, and the local notifier posts the alert itself. Each activity
event carries the desktop's own time for its change (`ActivityEvent.at`). The activity store keeps
the time of the change that put a session in its current state (`desktopTransitionAt`): a state
change, a new pending prompt, or the end. The notifier stamps the alert with it as `sentAt`, so a
clear the desktop sends after the keepalive closes is judged on one clock, with no phone skew in it.
Every rule errs toward keeping an alert. A later push does not move the stamp, because that would
only lose the clear. A change with no time, or a snapshot, resets it to null rather than leave an
earlier change's time behind, which would let a late clear remove a newer alert. An unstamped
alert is kept, as before. The desktop half is noting the alerts it held back for a connected phone
in its clear ledger, at or after the `at` it sent (kangentic task #1270). Until it ships, a stamped
local alert simply finds no clear.

| Where | What it does with a clear |
|-------|---------------------------|
| Android receive task (`backgroundPushTask.ts`) | Recognises a clear by its KEY before anything else, before the watching gate, opens it (`decryptPushClear`), cancels what it covers via `dismissNotificationsClearedBy` (`notificationReconciler.ts`, a fresh native read, never a blind cancel by stable id), and DISPLAYS NOTHING. Any failure does nothing, not the placeholder. A notification's piggybacked `clears` are applied before it displays, even while the user is watching, because an Android piggyback is consumed once Expo accepts the push |
| iOS receive task (the same task, via the `remote-notification` background mode) | Applies a STANDALONE clear only (`getPresentedNotificationsAsync`, decrypt, `dismissNotificationAsync`) and returns before anything that could display, since expo-notifications also runs it for a visible push in the foreground. Best-effort by Apple's terms: about two or three background pushes an hour, never after a force-quit. Its registration status is not tracked for Settings |
| iOS Notification Service Extension (`targets/nse/`) | Applies the `clears` a visible push carries, AND removes an older delivered alert the push replaces (the same identity as the Android stable id, sealed at or before it), so iOS keeps one alert per session and category as Android does. It decrypts each delivered alert's blob, calls `removeDeliveredNotifications`, confirms the removal by re-reading for at most 1.5 s, then delivers; `contentHandler` is taken under a lock so the expiry path still delivers exactly once. It also sets an opaque keyed `threadIdentifier` per task so iOS stacks a task's alerts. UNPROVEN ON HARDWARE until a TestFlight run: Apple documents neither removal from an extension nor its timing, and if it does not work the pruning function is deleted and the rest stands |

The background mode means iOS can launch the whole app in the background, often locked, which
it never did before. `app/_layout.tsx` therefore defers the settings hydrate (and the splash hide)
to the first `'active'` in that case (`src/lib/whenFirstActive.ts`), and the receive task reads its
AAD from the shared `push.identity.pk` copy before the identity secret; see `docs/security.md`.

## Later phases (future, not built yet)

- **WebRTC data channel upgrade**: direct P2P for the majority of network pairs, with signaling
  over the already-secure channel and DTLS fingerprints pinned at pairing time. The relay
  remains the permanent fallback.
- **Tailscale "bring your own network"** detection for users who already run a tailnet.

## See Also

- [docs/security.md](security.md) - threat model, the pairing ceremony's crypto detail, key
  storage.
- [docs/developer-guide.md](developer-guide.md) - setup, build system, testing tiers.
