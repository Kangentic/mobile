# Security

Kangentic Mobile pairs to, and then remotely steers, agent sessions running on a desktop machine
that can edit code and execute commands. This document is the threat model and the security
design; an auditable core is treated as a feature, not a nice-to-have. See
[SECURITY.md](../SECURITY.md) for how to report a vulnerability.

## Threat model

**Assets:** the device identity key (X25519, per device), the pairing token, the signed device
roster, and transcript/board content in transit.

**Adversaries:**
- A network attacker who can observe or inject traffic to and from the relay.
- A malicious or compromised relay operator (including a self-hosted relay run by an untrusted
  third party, or Kangentic's own hosted relay if it were ever compromised).
- An attacker who photographs or otherwise captures the pairing QR code.
- An attacker with physical access to a lost or stolen phone.

**Blast radius:** the channel this app establishes can steer an agent that edits code and runs
commands on the paired desktop. A compromise here is not "read someone's chat", it is closer to
a remote-access compromise, and the design is held to that bar.

## Pairing ceremony

The desktop displays a QR code; the phone scans it. The QR carries the desktop's static public
key, a short-lived (~10 minute) single-use pairing token, a relay address, and a protocol
version. It never carries a long-lived secret (this is the mistake in Happy's `handy://` QR
scheme, which embeds the raw 32-byte master secret).

**This is a token-bound Noise PSK, deliberately NOT a PAKE.** The pairing token is a high-entropy
(>=128-bit), single-use, machine-generated value, mixed into the Noise handshake as a pre-shared
key in PSK mode. A PAKE (SPAKE2, CPace) exists to defend a *low-entropy, human-typed* code
against offline dictionary grinding; that property is irrelevant here because the token is
already high-entropy and scanned, not typed. Reusing the token as a Noise PSK gives the same
practical guarantee a PAKE would (an attacker who intercepts the pairing traffic gets exactly one
online guess, gated by the relay, and nothing to grind offline), while keeping exactly one
audited crypto primitive (Noise) across both pairing and ongoing sessions, and without depending
on a maintained, audited JavaScript SPAKE2 implementation (none currently exists; the one
published package is years-stale, targets an old draft, and is Node-only, which would also break
React Native parity). If a human-typeable short-code pairing path is ever added, a PAKE becomes
relevant again and should be revisited at that time.

## SAS confirmation

After the handshake, both sides derive a **Short Authentication String** (a 6-digit or emoji
code, Matrix-style) from the transcript hash, using commitment-before-reveal so neither side can
choose a value after seeing the other's. The user confirms the two codes match on both screens.
This defeats a photographed or relayed QR: an attacker who intercepts the QR and races to pair
first cannot also make both SAS values agree, because the SAS is bound to the actual handshake
transcript with the real desktop.

## Transport

Every session runs a fresh **Noise KK** handshake
(`Noise_KK_25519_ChaChaPoly_BLAKE2s`): both static keys are pre-messages exchanged during
pairing, so there is mutual authentication by construction and neither identity is ever sent on
the wire.

- **Downgrade protection:** the protocol version is bound into the Noise prologue; a mismatched
  prologue fails the handshake rather than silently negotiating down.
- **No state-changing command in the first payload:** Noise KK message 1 is replayable
  pre-ephemeral, so nothing that changes state may ride it.
- **Rekeying:** sessions rekey roughly every 2 minutes (WireGuard's `REKEY_AFTER_TIME`), bounding
  the damage of a compromised session key.
  - **A superseded receive key outlives the rekey, briefly.** The phone keeps the receive streams
    a rekey replaced (`src/channel/receiveStreams.ts`), because the desktop seals under the old
    keys until the phone's msg2 reaches it. The bounds are what make that safe:
    - each retired stream lives for at most 180 s after it was superseded (WireGuard's
      `REJECT_AFTER_TIME`), checked on every open with no timer to miss;
    - at most 8 are kept, which is how far behind the desktop's keys can be, since it stops
      initiating at 8 outstanding handshakes;
    - all older ones are dropped the moment a frame opens under a newer one;
    - every one is cleared on `reset()`, so nothing sealed for a previous session opens in the
      next.

    Each retired stream keeps its own strictly sequential counter, so replay protection is
    unchanged. The send direction never keeps an old key. A frame no stream opens is dropped
    exactly as before. The only new cost is CPU: at most nine authentication attempts per
    unopenable frame, and only inside that window.

    Two limits follow from the window, both bounded by it. A relay can withhold a
    desktop-to-phone frame sealed under an old key and still have it open up to 180 s after that
    key was superseded, provided no frame has opened under a newer key in the meantime; before
    this, such a frame was dropped. That is a delay, not a forgery or a replay, since the counter
    order is intact. And a phone compromised inside the window yields the retired receive keys
    too, which open only desktop-to-phone frames not yet consumed under them.
- **Replay protection:** per-direction 64-bit counter nonces are implicit and strictly
  sequential, so a frame opens only under the exact counter the receiver expects next; a
  replayed, reordered, or skipped frame fails to authenticate and is dropped.
- **A goodbye is a courtesy, not a proof.** A `FrameTag.Final`-tagged frame is only ever sent on
  a deliberate unpair - the phone's own Unpair button, or the desktop revoking the device - and
  never on quit, sleep, backgrounding, or reconnect. That exclusivity is what lets a received
  Final be acted on as revocation: the phone clears its trust anchor, push key, and cached
  desktop content and returns to the unpaired home (`connectionManager`'s remote-close handler),
  and the desktop drops the device from its roster. A Final's *absence* still proves nothing:
  anyone who can drop the socket can suppress it. The desktop's presence probing stays
  load-bearing, and a missing Final must never be read as evidence a device is still there.
  An answered `heartbeat` is one such proof of presence: the phone replies only from an
  established session, so only the paired desktop can elicit one. It shows the relay nothing a
  rekey reply did not already show it in kind - that the phone's app layer is alive - but at the
  desktop's probe cadence rather than the ~2 minute rekey, and as a constant-length frame pair;
  see the relay metadata honesty statement below.
- **No Double Ratchet.** Double Ratchet solves offline, asynchronous message queuing, which this
  interactive link does not have; adding it would be unjustified complexity.
- **Relay scheme enforcement:** the relay address arrives inside a scanned QR, so it is
  attacker controllable, and `activePairing` persists it to the trust anchor for every later
  session. A crafted payload naming a plaintext host would therefore route the whole ceremony,
  and everything after it, through that host. The phone (`src/pairing/qr.ts`) refuses to pair
  through any relay address that isn't `wss://`, carving out only loopback (`ws://localhost`,
  `127.0.0.1`, `::1`) for a local dev relay.

  This rule predates protocol 0.12.0 and used to be justified by a second exposure that no
  longer exists: the pairing token was dialed verbatim as the relay's `?slot=` parameter while
  also serving as the Noise PSK, so a plaintext connection put the PSK on the wire. The slot is
  a derived routing label now (`derivePairingSlotId`, see Relay slots below) and the token never
  leaves the QR. The address-pinning reason above is untouched by that, which is why the
  restriction stays.

  **That carve-out is decided by parsing the address's AUTHORITY, never by prefix matching.**
  A prefix test can only ask what an address starts with, which says nothing about the host it
  resolves to, and it accepted two impostors: `ws://127.0.0.1:8080@evil.test`, where everything
  before the `@` is userinfo so the real host is `evil.test`; and `ws://[::1]evil.com`, where
  truncating at the closing bracket read the host as `[::1]`. Either would have run the whole
  ceremony through an attacker-chosen host, and `activePairing` would then have persisted that
  host to the trust anchor for every later session. The same rules live in
  `@kangentic/protocol`'s `relay-address.ts` (0.11.1), which the desktop reads through
  `src/shared/relay.ts`, so both ends enforce one definition. Two build shapes additionally
  accept `ws://10.0.2.2`, the Android emulator's NAT alias for the host's loopback interface, so
  a rig relay is reachable without an `adb reverse`: a `__DEV__` bundle, and a build from the
  **`e2e` EAS profile**, which sets `EXPO_PUBLIC_KANGENTIC_E2E=1`. E2E needs a release-shaped
  binary (Maestro tests the
  final bundled app, and a dev client drags in a dev menu, a Metro dependency, and a bundle URL
  that `pm clear` wipes), and without the flag that binary refuses the local relay.

  A release-shaped build additionally needs Android's own permission to speak cleartext at all:
  the platform refuses a `ws://` socket before any of our code runs, which surfaces as "Relay
  connection closed before it opened (code 1006)". The `e2e` profile therefore also sets
  `usesCleartextTraffic` (via `expo-build-properties` in `app.config.ts`), gated on the same
  `EXPO_PUBLIC_KANGENTIC_E2E` flag, so it travels with that profile and no other. The dev client
  never needed it because a debug build ships a network-security-config that permits cleartext.

  Both gates are decided at BUILD time and both fold to a constant: `__DEV__` and every
  `EXPO_PUBLIC_*` value are substituted as literals by Metro, so a `production` bundle contains
  neither branch. There is no runtime flag, setting, or intent that can widen an installed app's
  accepted relay addresses. The `e2e` profile is `distribution: internal` and is never the
  profile that ships. Note the gate is on the BUILD, not the device: an `e2e` or dev build
  installed on a physical phone would accept `10.0.2.2`, where it is an ordinary private address
  rather than a loopback alias, so neither belongs on a phone that pairs with anything real.

## Relay slots

A slot id is the rendezvous label two peers dial to find each other
(`${relayUrl}?slot=<hex>&role=mobile&dial=<16 hex>`; the desktop dials the same shape with
`role=desktop`). `role` is the second parameter this client sends: a fixed literal the relay
uses to attribute its waiting-peer gauge, so a dashboard can tell a parked phone from a parked
desktop. It is client-supplied and authenticated by nothing, carries nothing secret, can never
cause a rejection (absent, misspelled and oversized all read as `unknown`), and nothing in
pairing, routing, caps or rate limiting reads it (`kangentic-relay`'s `src/guards/peerRole.ts`).

`dial` is the third: a random id that joins a crash report to the relay's own record of the
same connection attempt. `RelayTransport` mints it from the CSPRNG (8 bytes, 16 lowercase hex
characters) at EVERY dial attempt (the first dial, each reconnect rung, the foreground kick),
never per install, pairing or session, because a persistent id would let the relay's logs link
one phone's connections over time, which `role` never could. It is not derived from the slot,
so it says nothing about the rendezvous, and the two peers of one pairing mint different ids,
so it builds no pairing graph either. Like `role`, it is an advisory hint the relay cannot
reject on, and it grants nothing. The session connection's current one rides the crash report
as the `relay_dial_id` tag (see the Crash reporting section below); the pairing ceremony's dials
carry one too, and none of those reaches Sentry. A client-minted id is the only join key
available: React Native's WebSocket gives JavaScript no handshake response header (read at
react-native 0.88.1: the `websocketOpen` event carries only `id` and `protocol` on both
platforms, and Android hands the response headers to the dev Inspector alone), so CF-Ray is out
of reach, a dial that fails has no response at all, and the relay logs no slot in any form.
**The wire contract is owned by the desktop repo's
`docs/integrations/mobile-bridge/relay-transport.md`** and shared with the
relay; this paragraph describes the mobile side only. Two limits on the join: sending the
parameter to a relay that predates it changes nothing (the relay reads only named parameters),
so the join returns nothing until the relay side is released; and the relay's per-dial log
window is about a week and resets on each relay release.

Both slots are derived in `@kangentic/protocol` and mirrored by `src/channel/slot.ts`, which the
desktop matches byte for byte:

| Slot | Derivation | Shape |
|---|---|---|
| Pairing | `derivePairingSlotId(pairingToken)` | labeled BLAKE2s, 16 bytes / 32 hex |
| Session | `deriveSessionSlotId(desktopStaticPublicKey, phoneStaticPublicKey)` | labeled BLAKE2s, 16 bytes / 32 hex |

**A slot is a routing label, never key material.** It rides in a URL query string, the
most-logged part of a request, so anything secret placed there is published to every hop that
can read a request URI. Before protocol 0.12.0 the pairing slot was the hex of the pairing
token itself, which published it: the same 32 bytes were also the Noise `IKpsk0` pre-shared
key, so on a hosted relay whatever terminates TLS saw the PSK, and `IKpsk0` degraded to plain
`IK` against such an observer. Deriving the slot keeps the label public and the PSK secret; the
token now never leaves the QR. Its 128 bits are sized to defeat blind enumeration, which is all
a rendezvous label has to do.

**A slot derivation is a wire-breaking change.** The slot is a zero-negotiation value, so peers
computing it differently never meet, and nothing they see names the cause. On the session slot, a
paired phone parks and redials as if the desktop were off. On the pairing slot, the ceremony ends
on the phone's own 20 s timeout. `PROTOCOL_VERSION` is therefore bumped whenever a derivation
changes (v3 introduced the derived pairing slot), and `validateScannedQr` compares it before a
pairing dials, turning that wait into an explicit `version-incompatible` result at QR-scan time.
The message names neither side as the stale one, because a bump leaves a current phone ahead of an
old desktop and an un-updated phone behind a current one, and the phone cannot tell which it is.

Because the version is also bound into the KK **session** prologue, such a bump takes every
existing pairing offline until both ends run matching software. It does not invalidate the
pairing: no protocol version is stored beside the pinned identity on either side, and the
session slot derives from the two static keys alone, so the pinned keys reconnect once the
software matches, with no repeat of the QR/SAS ceremony.

## Authorization

The encrypted channel proves *which* device is talking; a desktop-enforced capability allowlist
decides *what* it may do (see `docs/architecture.md` for the fourteen-verb table). **There is no
shell, file-read, or arbitrary-command verb in the protocol at all: it is absent, not filtered.**
This follows the lesson of Chrome Remote Desktop and VS Code tunnels, which are identity-gated
but capability-unscoped, and of the SSH forced-command pattern, which shows that a filter on an
otherwise-general command channel is the wrong shape.

The default pairing grant is **all fourteen verbs** (`DEFAULT_PAIRING_CAPABILITIES` in the desktop's
`pairing-service.ts` spreads `CAPABILITY_VERBS` whole; a device paired before `start-session`,
`pause-session`, `command-terminal` or `upload-attachment` existed is re-granted on the desktop's next bridge start, with no re-pair, by
`migrateDevicesToFullCapabilityGrant` in its `mobile-bridge-service.ts`). This is deliberate: the pairing ceremony
proves possession of both devices, so pairing is the approval, and the per-verb allowlist in the
desktop's Mobile Devices settings exists to NARROW a device after the fact (View only, Full
control or Custom) rather than as a default-deny gate. The load-bearing guarantee is the previous paragraph's - the verbs a grant
can contain are the fourteen above, with no shell, file, or arbitrary-command verb to grant.
Since protocol 0.33.0 the phone learns its grant (`grantedCapabilities` on the board snapshot, a
`grant-changed` event, the `not-granted` refusal code) and dims what it may not use. That copy
only decides what the phone draws: the desktop's router checks the grant on every request, so a
phone that missed a narrowing, or one modified to ignore it, is refused all the same.
`start-session` starts or resumes the agent the desktop would have started for that task anyway
(the desktop's own Resume button, reachable from the phone), never a shell. The phone sends it only
for a paused session the desktop marks `resumable` (protocol 0.16.0), so it only ever reaches a
desktop that answers it with that same Resume path. Its `trigger: 'open'` form (protocol 0.28.0, the
resume on open) is narrower still: the desktop resumes only a task its own idle timeout paused, and
only when that sends the agent nothing, and answers everything else `not-eligible`; the phone sends
it only to a desktop whose snapshot advertises `resumeOnOpenOffered`, because an older one would drop
the trigger and take the Resume path. `pause-session` (protocol 0.18.0) is its
inverse and narrower still: it only suspends the agent the desktop is already running for that
task, keeping the conversation for a later Resume (the desktop's own Pause button), and starts
nothing. The phone sends it only for a task the desktop marks `pausable`.
`command-terminal` (protocol 0.20.0) starts or stops a Command Terminal: the project's own agent
CLI at the project root, exactly as the desktop's Ctrl+Shift+P New does, never a shell and never a
command the phone names (a `start` carries only the project id; the desktop's parser drops any
branch, model or effort key). Protocol 0.24.0's `list-earlier` only reads the project's ended
conversations, and its `resume` carries the project id and an `agentSessionId` the desktop's own
list gave. By the desktop's contract (the phone cannot check it), the desktop resumes it through
the same unattended start path, its agent with its own saved settings and the conversation's
prior context, and refuses an id it does not hold (`conversation-gone`) or one a live terminal
holds (`conversation-open`), so a resume reaches nothing a start could not. The Earlier names
`list-earlier` returns are session content (a terminal's name, else its first prompt): the phone
holds them in memory only, never on disk, and an unpair wipes them with the rest of the desktop's
content (`wipeDesktopContent`). Stop ends only a
Command Terminal, refusing a task's session. What
keeps the verb from being shell reach is the desktop's promise that a Command Terminal ENDS when
its agent exits (decision C2), so no exited terminal is left as a bare shell for
`interactive-terminal` to type into. Two short windows remain, and the desktop documents both as
shared with every task session: the moment after spawn before the agent starts, and the seconds
between an agent exiting and the desktop confirming it. For the first, on a Command Terminal, the
phone holds ALL input until the desktop has classified the agent's activity
(`SessionActivityEntry.activityObserved`), which is the guarantee the desktop's
`docs/integrations/mobile-bridge/capability-verbs.md` documents the phone as giving. The hold is enforced twice: in the terminal screen's UI (the xterm
pane, the direct key field, the quick keys, the composer), which holds a session it has no
activity entry for yet, and at the one path every keystroke, message and prompt answer takes
(`writeTerminal`, `sendUserMessage` and `answerPermissionPrompt` in `src/connection/actions.ts`
refuse a terminal session that is not yet classified, whichever screen calls them). The second
layer knows a session is a terminal from its activity entry or a board listing; one that neither
names yet is not held there, so the screen's gate is what covers it. Task sessions are NOT held
this way on the phone: a
task's agent is started by the desktop's own column flow, not by this verb. The phone offers
Terminals only where a snapshot's `commandTerminalsOffered` is true: this desktop serves the verb
AND this device holds it.
`upload-attachment` (protocol 0.32.0, task #172) is not a file verb in the sense above: it moves
BYTES IN and nothing out. The phone sends a file it picked, in pieces, and never names a desktop
path, and nothing is ever read back: the protocol has no action that returns a byte of a stored
file. The rest is the desktop's contract (the phone cannot check it). The desktop chooses the
folder (the project's `.kangentic/uploads/`), cleans the name, types the file by its extension and
caps it at 10 MiB an upload and eight unused uploads a device. The name is the one the picker
gave, sent as it is, so the desktop's cleaning is the single place it is made safe. Every upload
is bound to the device that began it and its project, so an id another device or project holds
reads `unknown-upload`, exactly as an expired one does, and says nothing about anyone else's
files. A finished upload reaches an agent only by the two paths a person on the desktop already
has: a paste into a LIVE session's input exactly as a desktop drop pastes a file, with no Enter
and refused while the agent has a prompt or dialog open (bracketed paste off, so a path typed raw
cannot answer it), or storage on a task through `create_task` / `update_task`, which from 0.32.0
refuse the desktop-path `attachments` a phone could name before. What the phone sends is the
person's own choice from a system picker that hands over only what they pick. A photo from Photos
or Camera is re-encoded first, which removes its EXIF and location data, a photo the picker
reported no type for included (`shouldReencode`). The one exception is a GIF or WebP small enough
to send as it is: it goes as picked, so an animation survives, and keeps whatever metadata it
carries. The picks and their upload state live in memory only and are wiped with the desktop's
content on unpair. The working copies the pickers and the re-encode leave in the app's own cache
are deleted once a file leaves its draft (sent, pasted, removed, or wiped on unpair); only a copy
whose draft was still open when the app closed outlives that, until the system clears the cache.
The phone offers the paperclip only where a snapshot's `attachmentsOffered` is true.
`interactive-terminal` is deliberately
raw keystrokes to one session's PTY - powerful, but scoped to the agent session the desktop is
already running, never a new shell. Its resize/release actions (the phone sizing that PTY to the
phone screen) ride the same grant rather than a new verb: a device already trusted to type raw
bytes into the PTY gains nothing from resizing it, and the desktop restores its own dimensions
the moment the phone releases, disconnects, or is revoked. The `board-tool-*` verbs dispatch into a hand-classified
allowlist of the desktop's task/backlog command registry; the raw-SQL escape hatch and every
code-execution tool family are excluded desktop-side.

**Revocation is removal from the signed roster, announced over the live channel.** When the
desktop revokes a device it sends the Final goodbye over the established session before
disposing it, so a connected phone clears its own pairing (trust anchor, push key, cached
content) immediately and lands on the unpaired home. A phone that is offline at that moment
gets no Final - nothing can carry it - and instead observes the relay accepting its socket
while the desktop never initiates a handshake again; the phone escalates that sustained silence
in the UI with a route to unpair locally, but its trust anchor survives until the user acts.
The rekey half (rotating the desktop's static key so a removed device cannot even answer a
future handshake) is desktop Phase 3 scope and not yet shipped; a device also ages out via a
per-device key expiry, so a lost phone is not trusted forever even if revocation is missed.

## Key storage

- **iOS:** `expo-secure-store`, backed by the Keychain. The Secure Enclave only supports P-256,
  so the app's X25519 identity keys cannot be enclave-resident; they get Keychain protection
  instead. This is stated plainly rather than worked around.
- **Android:** `expo-secure-store`, backed by the Keystore (StrongBox-backed where the device
  supports it).
- **No attestation requirement.** Play Integrity and App Attest would break sideloaded and
  F-Droid-style builds of an open-source app, and buy little against this threat model, so this
  app does not require them.
- **Device-bound, not backup-portable.** The identity key under `device.identity.sk`
  (`src/pairing/deviceIdentity.ts`), the pinned trust anchor (`src/pairing/trustAnchor.ts` - the
  desktop's static key under `trust.desktopStaticPublicKey`, the relay address under
  `trust.relayAddress`, and the paired-at timestamp under `trust.pairedAt`), and the push secrets
  (`src/notifications/pushKeys.ts` and `src/notifications/sharedKeychain.ts` - the 32-byte
  push-decrypt key under `push.decrypt.key`, the last-registered Expo push token, itself a
  per-device bearer secret, under `push.expoToken.lastRegistered`, and `push.identity.pk`, a copy
  of this phone's static PUBLIC key that the Notification Service Extension needs as the
  envelope's AAD) are all `THIS_DEVICE_ONLY`, so none of it is included in an
  encrypted iOS device backup or restorable onto different hardware. Restoring a backup onto a
  new phone cannot reconstitute a working paired client; the device must re-pair. The only other
  secure-store values are the non-secret user preferences (`src/state/settingsStore.ts`),
  stored there because AsyncStorage is banned in `src/state/**`. Those preferences are the one
  exception to the sentence above: they pass no options at all, so they take
  expo-secure-store's default `WHEN_UNLOCKED` and ARE backup-portable. That is deliberate -
  they hold no secret - but it means "device-bound" describes the keys, not the whole store.
  **One settings item is not a preference and is device-bound:** the usage analytics ID under
  `settings.analyticsId` (task #173, see Usage analytics below) is read and written with
  `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, so a backup restored onto another phone does not carry it and
  two phones never report under one ID. It is not a secret either, but the privacy policy
  promises it identifies one install. An iPhone keeps it across a reinstall, as it keeps every
  Keychain item; Android's Keystore-backed store does not survive an uninstall, and the
  expo-secure-store config plugin's default (`configureAndroidBackup`) keeps it out of Android
  backup, so a reinstall there makes a new one. It survives an unpair, which is a pairing change, not a new install.

- **An unpair attempts every delete.** Since expo-secure-store 58 an iOS delete rejects on any
  Keychain status other than success or not-found, so a run of sequential deletes could stop at
  the first failure and leave the rest of the keys behind. `clearPushRegistration` and
  `TrustAnchorStore.clear` run every delete through `attemptAll` (`src/lib/attemptAll.ts`), which
  finishes them all and rethrows the first error afterwards.

- **Two accessibility classes, and the difference is deliberate.** The identity key, the trust
  anchor, the last-registered Expo push token and the usage analytics ID (above) use
  `SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY`: nothing outside
  the app reads them, so they can require an unlocked device. The two items the iOS Notification
  Service Extension reads - the push-decrypt key and `push.identity.pk` - use
  `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` instead (`src/notifications/sharedKeychain.ts`).
  **This is a real trade-off, stated rather than buried:** those two items are readable by the
  extension process while the phone is locked. The alternative was not a more secure app but a
  non-functional feature, because an NSE runs at delivery time, which is usually while the phone
  is locked, and iOS never re-renders an already-delivered notification. Under `WHEN_UNLOCKED`
  the decrypted title would essentially never appear. Both items remain `THIS_DEVICE_ONLY`, so
  the backup-portability property above is unchanged, and the identity SECRET key is deliberately
  NOT among them.

- **The app itself can now run while the phone is locked, on iOS, and needs only those two
  items there.** Sealed clears (protocol 0.23.0) arrive as a background push, which needs the
  `remote-notification` background mode, and that lets iOS launch the whole app in the background,
  very often locked. Every `WHEN_UNLOCKED` item throws on read then. Two consequences, both
  handled. The receive task's decrypt reads the AAD from the shared `push.identity.pk` copy
  before the identity secret (`src/notifications/pushIdentity.ts`), so with that copy present it
  uses only the two `AFTER_FIRST_UNLOCK` items the extension already reads; nothing new became
  readable while locked. Only when the copy is absent does it fall back to the identity secret,
  whose read throws while locked: the clear then does nothing, and no identity is generated over
  it (`src/pairing/deviceIdentity.ts` generates only on an EMPTY read, never a failed one). And
  boot work that reads a `WHEN_UNLOCKED` item waits for the app to first come to the front
  (`src/lib/whenFirstActive.ts`, used by `app/_layout.tsx` for the settings hydrate), because
  `settingsStore` turns each failed read into its default and the next connection would otherwise
  re-register DEFAULT push categories with the desktop. The connection opens only on 'active' in
  any case, so the trust anchor is never read in a background launch, and the identity secret only
  by that fallback.

- **The extension reads through a shared Keychain access group, never a copy of the key.**
  The app declares `keychain-access-groups` with its own application-identifier group **first**
  and `<bundle id>.shared` second; the extension declares only the shared group
  (`plugins/withIosNotificationServiceExtension.ts`, `targets/nse/Kangentic-NSE.entitlements`).
  The order is load bearing: once that entitlement exists, an unqualified Keychain write lands in
  the first entry rather than the implicit application-identifier group, and the identity key,
  trust anchor and settings store all write unqualified. The extension can therefore reach the
  push-decrypt key and the identity public key and nothing else. The group string is composed at
  build time from the provisioning profile's team id and injected as
  `EXPO_PUBLIC_KANGENTIC_IOS_KEYCHAIN_GROUP`, so no Apple team identifier is committed.

- **One function can overwrite the push-decrypt key with a PUBLIC constant, and it is gated
  twice.** `seedSharedPushKeysForProbe` (`src/notifications/pushKeys.ts`) exists so
  `build-ios.yml -f nse_probe=true` can prove on a CI simulator that the extension decrypts a
  real push: the app seeds two known test vectors through the production write path and the
  runner seals an envelope with the same vectors. Those vectors are committed and public, so a
  build running with the flag on would have a push channel keyed by a value anyone can read. It
  is disclosed here rather than left to the code because the module ships INERT, not absent: it
  carries no `__DEV__` guard and no dynamic-import boundary, both deliberate so the probe can
  build Release, so Metro strips none of it from a store binary. Two runtime refusals stand in
  front of it, both keyed on `EXPO_PUBLIC_KANGENTIC_NSE_PROBE`, which is exported only by the
  simulator job: one on the seeding path (`seedNseProbe`) and one at the write itself, so the
  overwrite refuses whoever reaches it rather than trusting its single present caller. The
  missing-shared-group throw in the same function is NOT a third gate and should not be read as
  one: the Keychain group is exported on the signed device path too, because the extension needs
  it, so that check is true in exactly the build where a gate would matter. It guards against
  writing somewhere the extension cannot read, which is a different failure.

## Relay metadata honesty statement

A blind relay forwards ciphertext only, but it still sees source and destination IP addresses,
connection timing, frame sizes and frequency, and the pairing graph (which devices talk to which
relay slot). This app does not claim otherwise. A file sent from the phone (`upload-attachment`)
shows as a burst of large frames, so the relay can tell that a file went and roughly how large it
was, though not its name or content. Mitigations: self-hosting your own
`relay` instance, single-use pairing tokens, and relay slot tokens so only paired
devices can consume relay capacity at all.

One frame size is worth naming rather than leaving under "frame sizes". The deliberate-teardown
goodbye seals an EMPTY plaintext, so it is the only frame either peer ever sends at the
secretstream minimum (a tag byte plus the Poly1305 tag); every ordinary `BridgeMessage` is
encoded JSON and far larger. A relay operator can therefore tell a deliberate unpair - from
either side - from a dropped socket by length alone, without breaking anything. That is a departure signal, not
content, and it is information the operator would get from the slot going quiet moments later
anyway - but it is newly precise, so it is stated here rather than implied.

The `role` query parameter (see Relay slots) is the same kind of signal. It tells the operator
which end of a slot is the phone and which the desktop at WebSocket-upgrade time, in the access
log, before any handshake byte; the operator would learn the same thing one round trip later from
which peer sends the first KK message, since the desktop always initiates. It is a fixed literal
with no per-device entropy, so it cannot correlate a phone across slots or sessions - but it
moves the peer-type signal earlier, so it is named here too.

The `dial` query parameter (see Relay slots) DOES carry entropy, so it is named for the opposite
reason: to say what that entropy can and cannot link. It is fresh for every dial attempt, so on
its own it links nothing the operator could not already see (one upgrade request is one
connection). What it adds is a join across two systems: the same id rides the session
connection's crash report as the `relay_dial_id` tag, so whoever holds both the relay's logs and
the crash reports (Kangentic, for its hosted relay) can match a report to the relay's record of
that one connection, within the relay's roughly one-week log window. A self-hosted relay's
operator sees the id but never the report. What the match connects should be said plainly: an
OS-caught crash's report also carries the per-install crash-reporting id (see Crash reporting),
so the match associates that install's id with the relay's record of that one connection, its
IP address and timing, and each such report from one install is matched to its own connection's
record. The dial ids themselves are unrelated to one another, so the relay's records alone still
link nothing. One more party can hold the id beside a slot: a relay configured with an admission
webhook (`kangentic-relay`'s `src/admission.ts`, `ADMISSION_WEBHOOK_URL`) posts each upgrade's IP,
slot id and raw URL, which now carries `dial`, to that control-plane service, so whatever that
service keeps is part of the same join.

Usage analytics add a join of the weaker kind, with no shared identifier at all: Kangentic runs
both the analytics server and the hosted relay, and each sees the phone's IP address and when it
talks, so the two records can be lined up by address and time (see Usage analytics below). A
self-hosted relay's records are not Kangentic's to line up, though the `paired` event does tell
the analytics server whether an install uses the hosted relay or its own.

## Push privacy

Push notifications are ciphertext plus a generic placeholder only (see
`.claude/rules/e2e-notification-privacy.md`); every failure mode degrades to the placeholder,
never to plaintext or raw ciphertext shown to the user (the one exception renders nothing at all:
a sealed clear, below). That is a floor on WHAT IS RENDERED, not
a delivery guarantee: the Android message is data-only, so there is no OS-drawn notification
behind our handler, and anything that stops it running at all produces silence rather than a
placeholder. See the notification pipeline in [architecture.md](architecture.md) for the full
treatment. On-device decrypt lives in
`src/notifications/pushDecrypt.ts`: the envelope is sealed with a device-generated push key and
this phone's static public key as the AAD, opened with a 24h staleness / 5min future-skew
window, and any failure (missing key, wrong key, wrong recipient, tamper, malformed, stale)
returns the placeholder. Decrypted content is never logged. One decrypted field does leave the
phone, off the push path: when the person TAPS an alert, its category (one of the protocol's
closed `PUSH_CATEGORIES`, never its title or snippet) rides usage analytics' `notification_opened`
event, under the Usage analytics switch (see Usage analytics below).

Both platforms decrypt before display now. Android does it in a headless `expo-task-manager`
task that hands the result to Notifee to display, Notifee owning display rather than receipt
(`src/notifications/backgroundPushTask.ts`); iOS does it in a Notification Service Extension
(`targets/nse/`, injected at prebuild by `plugins/withIosNotificationServiceExtension.ts`). The
extension re-implements XChaCha20-Poly1305 in Swift because CryptoKit ships only the
96-bit-nonce IETF variant: XChaCha20-Poly1305 is HChaCha20 for a subkey followed by that
variant, so only HChaCha20 is hand-written and the AEAD itself is CryptoKit's. No third-party
crypto is vendored. Agreement with `@kangentic/protocol` is not assumed: the `NSE crypto
(swiftc)` job in `ci.yml` opens envelopes sealed by the protocol package's own
`sealPushEnvelope` and checks that the tamper, wrong-key, wrong-AAD and staleness paths all
reject.

The extension mutates only the notification's title, body and `threadIdentifier`. The thread
identifier, which makes iOS stack a task's alerts, is an OPAQUE value and never an id: the first
16 bytes of HMAC-SHA256 over `task:<taskId>` (or `project:<projectId>` for an alert naming no
task), under a key derived from the push key with HKDF-SHA256 and its own info label
(`kangentic nse thread v1`), so the AEAD key does no second job and the value is stable per task on
this device and meaningless to anyone without the push key
(`targets/nse/NotificationPruning.swift`; cross-checked against `@noble/hashes` by the `NSE crypto
(swiftc)` job). It never writes to `userInfo`,
and in particular never puts the decrypted `taskId` there: tap routing re-derives it by
decrypting on tap (`src/notifications/tapRouter.ts`), so task identity never enters the
OS-visible object. The same holds for a Command Terminal's alert (protocol 0.20.0): its
`sessionKind` and its name (carried in `taskTitle`) exist only inside the envelope, and the tap
reads `sessionKind` after decrypting to open the terminal by its session. A `workflow-complete`
alert (protocol 0.21.0) carries the workflow's name in `taskTitle` and its home project, with
empty task and session ids, again only inside the envelope; the tap reads the category after
decrypting and opens that project's Board. A wait's kind and a Notify me row's own Title and Body
(protocol 0.26.0) are likewise only inside the envelope. To let a Notify me push show while the app
is open, the app's foreground handler (`src/notifications/foregroundPresentation.ts`) decrypts the
blob in memory, exactly as a tap does, only to learn whether it is one; it writes nothing back and
logs nothing, and on Android the `authored` flag lives in the alert's on-device notifee `data`
beside the ids already there. On iOS, expo-notifications 58 presents a push itself if that handler
has not answered within a fixed 3 seconds, so the decrypt races a 2-second deadline and answers
hidden when it loses. The known limit: a JS thread stalled past 3 seconds cannot answer at all, and
the push then shows as the extension already delivered it, which is what the lock screen would
have shown. Android has no such limit because it has no such handler: the app removes the one
expo-notifications 58 installs, which would otherwise post a blank notification for every push
that arrives while the app is open. The extension logs nothing, on any path. Every failure - a
missing key, a Keychain read that returns nothing because the device is locked or the entitlement
is absent, a decrypt
failure, an unknown category, or simply running out of execution time - delivers the placeholder
exactly as it arrived.

**Notification lifetime adds no new exposure** (the stale-notification reconciler; see Notification
lifetime in [architecture.md](architecture.md)). On Android an alert now posts under a stable id
derived from its category and session (`kangentic:<category>:session:<id>`), so a repeat replaces
it. That id is on-device only, never transmitted, and holds nothing the notification's own `data`
does not already carry in plaintext after the on-device decrypt; the alert also carries its posting
time, which is not content. iOS gets no such id: an `apns-collapse-id` (or Expo `collapseId`) was
rejected because it would put a stable per-session identifier in the APNs header, visible to the
push network, and would also break the tap router's identifier latch. To judge an iOS alert the
app decrypts its sealed blob in memory, exactly as a tap does, and dismisses it by request
identifier; nothing decrypted is written back to the OS-visible notification or logged, and a
reconciler failure is swallowed silently. An alert the app cannot open is dismissed only once it is
older than the 24h envelope window, after which no key could ever open it. The extension's own
pruning (below) works the same way: it decrypts each delivered alert's blob in memory to compare
it, removes by request identifier, and writes nothing back.

### Sealed clears (protocol 0.23.0)

The desktop tells the phone when a notified condition resolves at the desk, so a stale alert can
leave the lock screen before the app is opened. A clear is sealed exactly like a notification
(XChaCha20-Poly1305 under the push key, this phone's static public key as AAD, the same 24h / 5min
window), so its CONTENT (which alerts, by category, project, task and session id) is as private as
any envelope. What the push network learns is new, and named here rather than implied:

- **That a message is a clear.** It rides `data.clear` rather than `data.blob`, so the key name
  is visible to Expo, FCM and APNs. That is deliberate: the phone must tell a clear from a
  notification BEFORE decrypting, because a phone that falls through to the display path would
  render a clear as a new notification.
- **When things resolve.** A clear's timing tells the push network roughly when a session's
  condition changed at the desk, as a notification's timing already tells it when one arose. The
  desktop coalesces clears for 5 s, so one task move costs one message.
- **On iOS, a background push.** A standalone iOS clear is `content-available` with no alert, at
  APNs priority 5, at most one per device per 20 minutes. Visible pushes carry pending clears
  inside their sealed envelope (`clears`), which adds nothing OS-visible.

Only a registration that set `acceptsClears` (`src/notifications/pushRegistration.ts`) is sent
clears, and every failure on a clear's path on the phone is SILENT: a clear never renders anything,
and an unopenable one does nothing rather than show the placeholder
(`.claude/rules/e2e-notification-privacy.md`). A clear removes an alert only if the category and
all three ids match AND the alert's own envelope `sentAt` is at or before the clear's `notifiedAt`,
so a clear that Doze or APNs delivered late cannot remove a newer alert; an alert carrying no
`sentAt` (the placeholder, or a local alert whose change carried no desktop time) is never removed
by one. From protocol 0.31.0 a local alert raised from an activity event that carries the
desktop's `at` stores that time as its `sentAt`, so it is cleared on the desktop's clock like a
decrypted push (`docs/architecture.md`, "Local alerts are clearable"). Android applies clears in its
receive task, iOS applies a standalone clear in the same task via the background mode (best-effort
by Apple's terms, and never after a force-quit) and a piggybacked one in the extension, which also
removes an older delivered alert the incoming push replaces. Whether an extension can remove
delivered notifications is not documented by Apple and is proven only by a hardware run; if it
cannot, that pruning is dropped and the rest stands.

**Rejected for now: `com.apple.developer.usernotifications.filtering`.** That entitlement would let
the extension swallow a visible push entirely, so a clear could ride a visible push and render
nothing. Apple grants it by application, mostly to end-to-end messaging apps, with reported
rejections and multi-week waits; it stays a future option rather than a dependency.

One dependency worth naming: **APNs invokes a service extension only for a push that carries
`mutable-content: 1` AND an alert.** The desktop deliberately sends iOS a placeholder title and
body for that reason, while sending Android a data-only message. Making iOS data-only to match
Android would silently disable on-device decryption there.

Unpairing revokes push, not just trust: `DevicesScreen` calls
`connectionManager.revokePushRegistrationForUnpair()` while the channel is still up, which sends
`register-push` with `action: 'unregister'` and then wipes the local push key
(`pushKeys.clearPushRegistration()`) before the trust anchor is cleared. Without this, an
unpaired desktop would retain a valid `(expoPushToken, pushKey)` pair and could still push
notifications this phone would decrypt and display. A desktop-side revoke covers the same
property from the other end: the desktop drops the device's push registration itself as the
first step of its revoke, so the phone's revocation handler only wipes the local key - no
unregister request is needed over a channel the desktop is tearing down.

### Expo is in the delivery path, deliberately

`src/notifications/pushRegistration.ts` calls `Notifications.getExpoPushTokenAsync()`, so the
token registered with the desktop is an `ExponentPushToken`, not a raw FCM token. Delivery is
therefore **desktop -> Expo push service -> FCM/APNs -> device**, and Expo relays on our behalf
using an FCM V1 service-account key uploaded to the Expo project's Android credentials.

This is a conscious trade, not an oversight, and it is worth stating plainly because it sits
awkwardly next to `.claude/rules/accountless-core.md`:

- **What Expo cannot see:** notification content. Payloads are ciphertext plus a generic
  placeholder, which is the whole point of the rule above. This holds regardless of who relays.
- **What Expo can see:** metadata. Which device receives a notification, when, and how often.
  Expo also holds a credential that can push to every install of the app.
- **What it costs a self-hoster:** an Expo account, and uploading their own FCM key to Expo, for
  remote push to work at all. Everything else in the pairing, transport, and capability path is
  genuinely accountless. Push is one of two places a third party sits in a path at all; crash
  reporting, below, is the other, and it costs a self-hoster nothing because it is inert without
  a build secret they will not have.
- **Why we accept it:** Expo Push is free (no per-notification charge, no paid plan required) and
  covers Android and iOS through one token and one API. Going direct means implementing FCM v1
  *and* APNs separately, and APNs is the expensive half.
- **Degradation:** push is optional. Without any of this the app records
  `unavailable-no-fcm` and works fully, minus remote notifications.

The exit path, if the metadata exposure or the account requirement ever becomes unacceptable:
switch to `getDevicePushTokenAsync()` for a raw FCM token and have the desktop call FCM v1
directly. That is a `@kangentic/protocol` change first (`RegisterPushRequestPayload.expoPushToken`),
per `.claude/rules/protocol-types-from-package.md`, then desktop send-path work, then APNs for iOS.

## Crash reporting

Official builds report crashes to [Sentry](https://sentry.io). Like Expo push above, this is a
conscious trade rather than an oversight, and it sits next to the same accountless-core rule, so
it gets the same plain accounting.

The controls are set at their source rather than in a filter, because **a JavaScript `beforeSend`
hook does not filter native events**: a hard iOS or Android crash is captured and sent by
sentry-cocoa / sentry-android without passing through the JS layer at all. JS breadcrumbs are
also synced into the native scope, so a console breadcrumb recorded in JS would ride a native
crash past any JS scrubber. Anything that must not be sent is therefore never collected, rather
than collected and stripped. `src/observability/crashReporting.ts` is the single place this is
configured, and `.claude/rules/crash-reporting-scope.md` is the rule that keeps it that way.

- **What Sentry cannot see:** session content. No screenshots, no view hierarchy, no console
  output, no captured network requests, no JS network breadcrumbs, no Session Replay, no
  performance traces, no structured logs, no PII, no iOS memory introspection (memory near a
  native crash site), and no message text from a failure reported through the handled-error door
  (`reportHandledError`) - each disabled explicitly, several of them ON by default in the SDK.
  Three default integrations that @sentry/react-native 8.x added are removed outright, because
  each attaches data and none has an option of its own: `ExpoConstants` (a per-launch session id
  and project metadata on every event), `TurboModuleContext` and `ExpoUpdatesListener`. A unit
  test pins the installed SDK's whole default-integration list, so a default a future upgrade adds
  fails CI until it has been reviewed. The one deliberate exception is a render throw caught by an
  error boundary (the root one or a chat feed's), which keeps its message: that text is written by
  this app, not by a peer or a user, and it is what makes the crash diagnosable.
  The app deliberately ADDS five things of its own to a report, and this is the whole list. Each
  is a bare count, a member of a closed set, or (the fifth) a random value checked against a
  fixed format; none is content, and none is a new capture call (a tag and a breadcrumb are scope
  data riding an event that was already going to be sent).
  The first is a diagnostic breadcrumb recorded when the OS
  reports memory pressure: category `app.memory`, carrying a count of warnings seen this launch
  and nothing else - no byte figure, no free text, no session content. It exists because the OS
  kills a foreground app for memory without producing a crash report, and sentry-cocoa does not
  breadcrumb the warning itself, so without it there is no way to tell an out-of-memory kill from
  a hang or a force-quit (see `src/observability/memoryPressure.ts`). In practice this is an iOS
  breadcrumb: it comes from React Native's `AppState` `memoryWarning`, and the Android equivalent
  no longer exists. From Android 14 the system delivers only `TRIM_MEMORY_UI_HIDDEN` and
  `TRIM_MEMORY_BACKGROUND`, which mean "the user is not looking" rather than "memory is short", so
  the app uses them to release reconstructible state and deliberately does NOT count them - a
  count that rose on every ordinary app switch would say nothing about memory. Older Android
  devices still report the legacy pressure levels and do breadcrumb. The payload is a bare count
  with no severity and no level, even though the app distinguishes the cases internally to decide
  how much to release.
  The other three say where the app was and what it was doing, and were added on 2026-11-18
  (task #152) because a report that cannot say either cannot be acted on: Sentry MOBILE-H, an iOS
  app hang, arrived naming no screen, with a trail made entirely of the native SDK's battery and
  clock crumbs. They are written by `src/observability/reportContext.ts` and nothing else:
  - Two **tags**, `screen` and `lens`. `screen` is the open screen's route TEMPLATE
    (`/task/[taskId]`), `none` before the first screen has rendered (which is the whole of a
    headless push launch), or `unknown`. It is never the resolved path, whose parameter is one of
    the desktop's task IDs: the value is derived from expo-router's file segments and then checked
    against a closed record of every route (`src/observability/reportVocabulary.ts`), so a
    resolved path handed to it comes out as `unknown` rather than through. `lens` is which of a
    screen's surfaces was showing (`terminal`, `chat`, `changes`; `conversation`, `summary`,
    `description` on a completed task), or `none`.
  - A breadcrumb, category `app.navigation`, on each change of that pair, carrying the pair and
    nothing else (as `data`, and repeated as a readable `message`, since Sentry's CLI prints only
    that column). This is a trail of screen NAMES, so a report says which screens were opened
    before a failure and in what order. Moving between two tasks records nothing, because the
    only thing that changed is the ID. The two pairing screens leave no entry either: they set
    the `screen` tag, so a crash while pairing says where it was, but when a pairing was
    attempted is not put on a trail (pairing's convention here is silence, and a pair of
    timestamped screen entries would be the same information by another route).
  - A breadcrumb, category `app.connection`, carrying one of six fixed states: `connecting`,
    `connected`, `established`, `reconnecting`, `closed`, `board-snapshot`, and beside it the
    relay dial id current at that moment (the fifth item below) once there has been a dial. No
    relay address, no project, no count of anything the desktop sent. Each state is recorded once
    per connection cycle, so a retry loop or a busy board cannot spend the trail. A rekey is not
    recorded, and nothing about pairing is (`src/state/connectionBreadcrumbs.ts`).

  The fifth was added by the mobile half of the cross-repo dial-correlation work, so that a
  report can be joined to the relay's own record of the connection it happened on:
  - A **tag**, `relay_dial_id`: the `&dial=` id of the session connection's most recent relay
    dial (see Relay slots above for what the id is and is not). It is the first app-added value
    that is not a closed-set member, because a random id cannot be one; instead
    `src/observability/reportContext.ts` refuses anything that is not exactly 16 lowercase hex
    characters, so a slot id (32 hex) or any text cannot ride it. It is absent until the first
    dial of a launch and replaced on every dial, never cleared; there is no breadcrumb per dial,
    because a retry loop redials on a five-second floor and would spend the trail. Only the
    session connection writes it: the pairing ceremony's dials never reach Sentry, by a source
    scan holding the subscription to one call site. The tag name is pinned and shared with the
    desktop's Sentry project, so one join step reads both. Its reach to a native event is READ
    from source (the same top-level `setTag` path as `screen` and `lens`), and has **not yet been
    observed on a delivered event**: that needs a crash-reporting build that really dials a relay,
    which the in-process demo does not.

  The tags are the durable half. The trail is a ring of 100 entries (`maxBreadcrumbs`, raised
  from 20 in the same change) that the native SDKs also write into, so on a phone left alone for
  days their crumbs can push the app's out; a tag is one value that nothing evicts. All of them
  are meant to reach a NATIVE event, which is the point. Read from source, not assumed
  (@sentry/react-native 8.34.0, sentry-cocoa 9.33.0): the SDK syncs the isolation scope's tags
  and each allowlisted breadcrumb to the native scope as they are set, sentry-cocoa applies the
  scope to an app hang when it detects one, and it persists tags and breadcrumbs to disk for the
  watchdog-termination event it builds on the next launch. What has been OBSERVED on a delivered
  event, and what has not, is recorded in the crash reporting section of
  `docs/developer-guide.md`. The screen trail is information about how the app is used, even though it is
  only ever sent inside a failure report, so it is declared to both app stores as such
  (`docs/store-listing.md`) and disclosed in the privacy policy.
  Screenshots and view hierarchy are the two that reach native, and both are off there too.
  Since @sentry/react-native 8.41.0 its Metro config also wraps every WebView for tracing by default.
  The app's one WebView is the terminal, so `metro.config.js` turns that off
  (`includeWebViewTracing: false`, pinned by `tests/unit/metroConfigWebView.test.ts`).
  Transcripts, terminal output, diff content, board data, pairing material and notification
  payloads are never collected, and `src/pairing/`, `src/channel/`, `src/demo/`,
  `src/devsupport/`, `src/notifications/` and `app/+native-intent.ts` are forbidden by lint (and
  by a source scan that also covers `require()` and dynamic `import()`) from reporting to Sentry
  at all, because their error messages can echo ciphertext, key material, or
  attacker-controlled bytes (see `src/notifications/pushDecrypt.ts`).
- **What Sentry can see:** that this app crashed, where in the code, on what kind of device, and
  what state the app itself was in.
  A stack trace, the exception type and message, app version, the SDK's standard device and
  OS context, and the five app-added items above: which screen and lens were showing, the
  screens opened before it, the connection's recent states, a memory-warning count, and the
  random id of the session connection's latest relay dial. For a
  failure the app caught and handled, strictly less of the first group: which part of the app
  caught it (a fixed site label), the error's class name, the capability verb if one was
  involved, the desktop's refusal code if it sent one (a fixed protocol label such as
  `unknown-session`), and the stack frames - never the message, which is replaced by the site label
  before the SDK sees it (`reportHandledError` in `src/observability/crashReporting.ts`).
  That context is wider than model and OS version alone: it is the platform's normal
  diagnostic block, and includes things like battery level, free memory and storage, screen
  resolution, orientation, and device timezone. None of it is session content, none of it is an
  account, and it is not used to profile a user, but "device model and OS" understates it and
  this document would rather be exact.
  A crash is by definition an unplanned state, so a message could in principle carry a fragment
  of app data; the exception is code that runs on the paths above, which cannot report.
- **What the native SDKs still record, which JS cannot turn off.** The breadcrumb controls in
  `Sentry.init()` are JavaScript-side only: `@sentry/react-native` strips `beforeSend`,
  `beforeBreadcrumb` and `integrations` out of the options before handing them to the native SDK
  (`node_modules/@sentry/react-native/dist/js/wrapper.js`), so sentry-android keeps its own
  default breadcrumbs and those ride a NATIVE crash. **Observed directly** (a crash-test build, a
  real native crash, the delivered event read back through the Sentry MCP - not inferred from
  source): `app.lifecycle` (foreground/background), `device.event` (battery level, charging,
  screen on/off), and `network.event`, which carries `action`, `network_type`, `vpn_active`,
  `signal_strength`, `download_bandwidth`, and `upload_bandwidth` - more detail than "coarse
  app-lifecycle timing" suggested before this was verified. None of it is session content.
  On Android 17 and later there is one more since @sentry/react-native 8.41.0, read from source and
  not observed: `app.anr`, the system's warning that the app is about to be judged not responding,
  with its type, id, timings and the system's own short description.
  Since @sentry/react-native 8.28 each of the first three families has an init option that reaches
  native (`enableAppLifecycleBreadcrumbs`, `enableSystemEventBreadcrumbs`,
  `enableNetworkEventBreadcrumbs` and two more on Android; `enableAutoBreadcrumbTracking` and
  `enableNetworkBreadcrumbs` on iOS), so switching those off no longer needs a config plugin.
  `app.anr` has none: only manifest meta-data, through a config plugin, could switch it off. All
  are left on BY DECISION (the maintainer, 2026-10-06): a crash report must carry the context
  needed to fix the failure, and this trail is that context. The same decision keeps the
  approximate city-level location Sentry derives server-side from a report's IP address; the app
  has no location permission and reads none. Both are disclosed in the privacy policy, and
  reversing either is a privacy-policy change that updates this section in the same change. The same native breadcrumbs also rode a JS-captured event on iOS
  (`started` and `ui.lifecycle`, observed on the first iOS event the project received, 2026-09-12),
  because the SDK merges the native scope's breadcrumbs into every JS event before `beforeSend`;
  that half IS reachable from JS, so `scrubEvent` now applies the same default-deny allowlist to
  the event's breadcrumb list, on both platforms. iOS app-hang and watchdog-termination reporting
  are likewise left at their native defaults (on), deliberately: a hang and an out-of-memory kill
  are the app breaking, which is what this reports.
- **What the native SDK sends that `sendDefaultPii: false` does not stop: a per-install
  identifier, on a crash the OS catches rather than the app's own code.** sentry-android always
  populates `contexts.device.id` (a random UUID generated once per app install - not
  `Secure.ANDROID_ID`, not an advertising ID) and, on the uncaught-exception path, promotes that
  same value into `user.id` before `beforeSend` ever runs - `beforeSend` does not run for a
  native-captured event at all. Confirmed with two real delivered events off the same install: a
  JS-caught throw carried `Users: 0` (`scrubEvent` strips `user`), the OS-caught crash carried
  `Users: 1` with `user.id` equal to that event's `contexts.device.id`.
  `Sentry.setUser(null)` was tried as a suppression, called immediately after `Sentry.init()`,
  and did not visibly suppress it - a fresh native crash with that call in place still carried
  `user.id` equal to `contexts.device.id`. There is no known JS-reachable fix. This identifier is
  declared in the Play and App Store Connect privacy answers (`docs/store-listing.md`) and
  described, not denied, in `docs/privacy-policy.md`.
  **Not tested:** a real native (NDK/signal-handler) crash on Android - every Android observation
  above came from `Sentry.nativeCrash()`, a Java-uncaught `RuntimeException`, not a SIGSEGV
  caught by sentry-android's NDK handler. iOS native crash reporting WAS verified on 2026-09-12,
  on the CI simulator (`build-ios.yml -f crash_test=true`): there `Sentry.nativeCrash()` is a
  mach `EXC_BREAKPOINT` caught by sentry-cocoa's signal handler, and its delivered event carried
  `user.id` and the native `started`/`ui.lifecycle` breadcrumbs exactly as the Android account
  above predicts. Hardware remains unverified.
- **What it costs a self-hoster:** nothing. The DSN is injected at build time from a GitHub
  repository variable (`vars.SENTRY_DSN`, not a secret: a DSN ships inside the published bundle
  and is write-only, so it is not confidential) and is never committed, so a build made from this
  repository never calls `Sentry.init()`, starts no native SDK, and sends nothing. This is deliberate twice over: it keeps self-hosted builds free of any
  Kangentic-operated service, and it stops a fork's crashes consuming this project's free-tier
  quota.
- **Why we accept it:** the alternative is shipping blind. The app has no logger and no other
  diagnostics, so before this a production crash was simply invisible. Store dashboards (Play
  Console, App Store Connect) report crash counts but no JavaScript frames, which for a React
  Native app is most of the story. The app does now have error boundaries
  (`src/screens/AppErrorBoundaryScreen.tsx`, wired as the root `ErrorBoundary` in
  `app/_layout.tsx`, and `src/screens/task/FeedErrorBoundary.tsx` around each chat feed), and that
  makes reporting MORE load-bearing rather than less: React hands a
  caught error to the boundary instead of to `ErrorUtils`, so the global handler never sees it.
  A render error that escapes every boundary is the other case: since @sentry/react-native 8.37.0
  it reaches Sentry as a fatal through the global handler's path, so `scrubEvent` applies and its
  message ships as it does on any uncaught crash.
  `reportCaughtError` in `src/observability/crashReporting.ts` is the capture path that stops a
  boundary trading a visible crash for an invisible one. `reportHandledError`, beside it, is the
  door for failures the app catches and shows the user (a failed send, a failed create, an
  archived read the desktop refused, a Keychain read that fell back to "unpaired"): before it
  existed, a "Create failed" the user saw was invisible here, and every deliberate catch in the
  app swallowed. It forwards no message text, only the site, the class name, a verb and the
  frames. It drops a refusal coded `not-granted` (protocol 0.33.0): a tap that raced the desktop
  narrowing this phone is an answer, not a failure, so the door sends nothing about it. It drops
  `unsaved-work` (protocol 0.34.0) the same way: that one is the desktop's cue to ask the person
  before a move that deletes work. A refusal no call site catches still reaches the global
  handler, and its message ships as on any uncaught crash (the Known limitations of
  `.claude/rules/crash-reporting-scope.md`).
- **Degradation:** entirely optional and entirely absent when unconfigured. There is no runtime
  dependency on it, no user-facing behaviour attached to it, and no failure mode if Sentry is
  unreachable.

Four things are deliberately off and are worth naming because they would each be a defensible
default elsewhere; all four were re-confirmed as keep-off by the 2026-09-11 capture audit, whose
per-control consequences are recorded in the crash reporting section of
`docs/developer-guide.md`. **Session tracking** is disabled: it produces crash-free rate, a
genuinely useful stability metric, but it is a per-foreground ping and therefore usage
telemetry, which this app sends only to its own Umami server under the Usage analytics switch
(see Usage analytics below). Crash reports have no switch, so usage data riding Sentry would
escape the one control the user has over it. **A user identifier** is stripped
from every JS-captured event (`scrubEvent`); the native per-install identifier above is
disclosed, not added to. **Captured failed requests** are off, because the capture carries
request URLs. **Sampling** is not used; every error is sent, because the volume is low and the
free tier's budget is better spent on completeness than on smoothing.

The exit path, if this ever becomes unacceptable: delete the `SENTRY_DSN` repository variable
(GitHub Settings, Variables rather than Secrets) and the SDK goes inert across every build with
no code change. Removing the dependency outright is four edits, not one: drop it from
`package.json`, delete `src/observability/` and its call in `index.js`, revert `metro.config.js`
to `getDefaultConfig`, and remove the conditional plugin entry from `app.config.ts`. The last two
matter, because leaving either behind after uninstalling the package breaks Metro startup and
prebuild respectively.

## Usage analytics

Since task #173 the store builds send usage analytics to Kangentic's own Umami server
(`https://analytics.kangentic.com/api/send`, website `e19c12ef-3990-42d6-b835-98ea37a5fdec`,
hostname `mobile.kangentic.com`): a page view per screen and nine named events. The rules live
in `.claude/rules/usage-analytics-scope.md`; this is what they mean for the threat model.

- **What leaves.** The route TEMPLATE plus the lens (`/task/[taskId]/chat`, never a task ID), an
  event name from a closed set of nine, and event data whose every value is a closed-set string,
  a boolean or a small count, checked at runtime by `src/analytics/umamiClient.ts` against
  `src/analytics/analyticsVocabulary.ts` whatever the caller's types said. The only values outside
  a closed set are format-pinned: app version, build, OS version, language, screen size and the
  analytics ID. No typed text, no names, no task, project, session or upload ID, no file name, no
  relay address (only `hosted` for exactly `relay.kangentic.com`, else `self-hosted`), no error
  text. No content and no key from the session channel ever reaches the door: it is not a channel
  peer and holds no key. Three events do follow from the channel, as counts: `prompt_answered`
  and `message_sent` once the desktop accepted the answer or the message (or, for a message the
  desktop never answered for, once the chat showed it), and
  `notification_opened`, which carries the tapped alert's CATEGORY when it had one. The category
  comes from the decrypted push envelope (or the local alert's data) and is one of the protocol's
  `PUSH_CATEGORIES` (for example `input-required`), checked against that closed set at the door,
  so the analytics server learns which kind of alert was opened, never its text. `first_launch`
  (task #178) carries no data at all and is sent once per install, when hydrate made a new ID on
  a phone with no other saved setting. The server could already see the first event under a new
  ID, so the event adds one bit: that this install had no saved settings.
- **The identifier.** A random version 4 UUID made on the phone (`src/lib/randomUuid.ts`, from
  the polyfilled CSPRNG), sent only as Umami's `id` and never inside event data, stored as
  described under Key storage. It is unrelated to the crash reporter's per-install ID, the device
  identity key, the push token and the pairing: no code path sends two of them to one place. No
  identifier joins them, but timing and an IP address can: the analytics server and a
  Kangentic-hosted relay are both Kangentic's, and each sees the phone's IP address and when it
  talks, so the two records could be lined up by address and time (a self-hosted relay's are not
  ours to line up). The
  Settings screen shows it as selectable text so a person can quote it to have their events
  deleted; the server's runbook swaps it for a random ID on every event older than 13 months.
- **The User-Agent is frozen and browser-shaped**, one string each for Android, iPhone and iPad
  (`src/analytics/umamiPayload.ts`). Umami reads the OS from it and drops a request it takes for a
  bot, and a string that moved with every app or OS update would count a new visitor each time.
  So it carries no real version: the real OS version rides `app_launch`.
- **The server sees the IP address**, as any request reveals it. Umami keeps the country, region
  and city it points to and stores no address; the visitor hash it computes includes the IP, the
  User-Agent and a fixed salt, plus the ID. Cloudflare sits in front of it. Both are processors,
  named in the privacy policy without naming the hosting provider (the maintainer's call).
- **Transport.** HTTPS, one POST per payload, a ten second ceiling, fire and forget: a failure is
  dropped, never retried, never written to disk and never reported to Sentry. At most fifty
  payloads wait in memory for the ID, the switch and the pairing to be known.
- **When nothing is sent.** Any build without `EXPO_PUBLIC_KANGENTIC_ANALYTICS=1`, which only
  `build-android.yml`'s production profile (never a crash test) and `build-ios.yml`'s device job
  export, so a dev client, a build from source, every CI emulator and simulator run and the EAS
  cloud fallback send nothing; any `__DEV__` bundle; while the Usage analytics switch is off
  (turning it off drops what was waiting); while paired with the reviewer demo
  (`channelStore.demoPairing`, written beside `pairedState`); in a headless push launch,
  which never starts React; and for the whole launch when the Keychain would not read or store
  the analytics ID, because an ID that is not kept would count a new visitor on every launch.
- **Confinement.** The pairing, channel, notification, demo and devsupport directories and
  `app/+native-intent.ts` cannot import the door (`eslint.config.mjs`,
  `tests/unit/analyticsConfinement.test.ts`). They pass plain data out: the pairing returns its
  relay address and the confirm screen classifies it; a notification tap's category rides the
  pending-navigation slot and the runner counts it.
- **Separate from crash reporting, in both directions.** The door imports neither Sentry nor the
  observability door, and the switch stops analytics only: crash reports have no switch (the
  2026-10-06 decision that a report always carries what is needed to fix it). The desktop differs:
  its `KANGENTIC_TELEMETRY=0` stops both.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md).

## See Also

- [docs/architecture.md](architecture.md) - system overview, the capability verb table, the
  notification pipeline.
- [docs/developer-guide.md](developer-guide.md) - setup and testing.
