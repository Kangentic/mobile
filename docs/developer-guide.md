# Developer Guide

Setup, build system, and testing for Kangentic Mobile. The Expo scaffold, `package.json`, and
test harness landed in App Phase 1; everything below reflects the current setup.

## Prerequisites

Windows-first: this project develops without a Mac in the loop.

- **Node 22** (see `.nvmrc`). On Windows, `nvm-windows` is the simplest way to pin it.
- **JDK 17** and **Android Studio** with an Android Virtual Device (emulator) configured. The
  emulator is the daily local target.
- **`eas-cli`** (`npm install -g eas-cli`), optional. Builds run on GitHub Actions
  (`.github/workflows/build-android.yml` and `build-ios.yml`), so `eas-cli` is needed only for
  managing Apple and Google credentials and as the cloud-build fallback.
- **Maestro CLI**, installable on Windows, for E2E flows against the emulator. See "Agent
  tooling (MCP servers)" below for the PATH setup and a gotcha worth reading before you hit it.
  The CLI is the only Maestro path: the Maestro MCP server was removed deliberately (see
  `CLAUDE.md`), so nothing drives Maestro but this binary.
- No Mac, no Xcode, no local iOS Simulator. Every iOS build runs on a free GitHub-hosted macOS
  runner, including the signed ones (see "iOS without a Mac" below). Note `expo prebuild --platform
  ios` refuses to run on Windows at all, so anything that inspects the generated iOS project has to
  happen on a runner.

## Quick Start

```
npm install
npx expo start --android
```

Requires a development build already installed on the emulator; see `/preview`'s notes on
building one with `eas build --profile development --platform android` or `npx expo run:android`.

For anything beyond a bare Metro session, use the dev rig below.

## Local Dev Rig

`scripts/dev.mjs` is one command that wires up everything a preview needs - emulator boot,
`adb reverse`, a local relay, optionally the stub desktop peer, and Metro:

| Command | What you get |
|---|---|
| `npm run dev:mock` | The app against an **in-app fake desktop** (real channel stack over an in-process loopback). No relay, no pairing, nothing touches a real board. UI/UX iteration and full-feature demos. |
| `npm run dev:shots` | `dev:mock` plus `EXPO_PUBLIC_KANGENTIC_SHOTS=1`, the bundle the **Play store capture** runs against. That flag silences LogBox so a warning banner cannot land in a listing image, which the iOS capture job has always done and the Android path did not. It also stops the app asking for notification permission, because iOS's system alert covered `02-board` once (run 49366646649) and Maestro cannot pre-grant notifications on iOS. Capture only: warnings are hidden and the permission is never requested, so do not iterate on UI against this bundle. The flag is inlined at bundle time, so the rig forces a clean Metro cache when you switch either way. |
| `npm run dev:live` | The app connected to **your real running Kangentic desktop dev instance** through a local relay. The rig prints the one-time desktop checklist (enable the mobile bridge, relay URL `ws://127.0.0.1:8080`, pair once, grant verbs). |
| `npm run dev:pair` | Resets the app to unpaired (`pm clear`) so you can exercise the QR/paste + SAS **pairing ceremony**. Add `-- --stub` to pair against the stub peer instead of the live desktop. |
| `npm run dev:stub` | Relay + `scripts/stubDesktopPeer.mjs` - the Maestro E2E rig. Reuses the saved phone key for a session-only reconnect when it can (`-- --fresh` forces a re-pair). |
| `npm run dev:doctor` | Read-only preflight: adb/emulator/AVD, the `hw.keyboard=yes` typing check, relay repo and port states, dev-client install, Node version. |
| `npm run dev:emu` | Emulator hygiene: kill + reboot on host GPU, restore the adb reverses, relaunch the app foreground-verified. The cure for progressive emulator lag (a long-lived qemu process degrades under sustained WebGL load). |
| `npm run dev:adb` | adb-server wedge recovery: force-kill adb, fresh server (started from your home folder), reverses, relaunch. The cure when the phone reconnect-loops while the relay and desktop are healthy (forwarding silently stops moving data). The force-kill takes **every** adb process on the machine, so every other task's in-flight adb command (a logcat, an install, a Maestro run) fails with "daemon not running". The mode therefore lists the processes connected to the adb server first and **refuses while any are**. `-- --dry-run` lists them and kills nothing; `-- --force` restarts anyway, which is right only when they are hung on the very wedge being recovered. A missing reverse tunnel never needs this: `adb -s <serial> reverse tcp:<port> tcp:<port>` restores one without touching the server. |
| `npm run dev:stop` | Stops the processes **the rig itself started**, this run's and any left by an interrupted earlier one, leaving the relay up. Starting any mode does this first, so it is only needed to hand the machine back clean - or to free Metro before switching rig mode, since only one mode can own port 8081. The **emulator survives by default** (slow to boot, usually wanted next run) but is now NAMED in the output when it does, because "stopped 1 rig process" while a phone window sits on screen reads as a clean stop and is not one. `-- --emulator` (or `--all`) shuts down the emulators the rig booted; `-- --dry-run` prints every target and kills nothing. |

Details worth knowing:

- **The rig only ever kills a process it started itself.** Every child it spawns is recorded
  synchronously to `.devrig-processes/` at the main checkout (one file per child: label, pid,
  and the identity the OS reported for that pid at spawn time). `dev:stop` reads only those
  records, re-queries each pid, and kills it **only if the identity still matches** - a pid the
  OS has since recycled belongs to a stranger, so its record is pruned and nothing is killed.
  Non-Windows falls back to a liveness check, where pids are not recycled aggressively.

  **Emulators are tracked by SERIAL, not pid**, in the same directory. `emulator.exe` is a
  launcher that hands off to a qemu child, so the pid the rig spawned is not reliably the process
  owning the window; the serial is, and `adb -s <serial> emu kill` addresses exactly that instance
  and shuts it down cleanly. The ownership question still gets answered, because a serial is a
  SLOT (`emulator-5554` is simply the first one) that the next emulator to boot inherits: the
  record carries the AVD name, and stop re-reads the live AVD off the console before killing
  anything. An emulator the rig merely **adopted** - already running when the rig started - is
  never recorded, so it is never a target. Both registries share one directory and an emulator
  record's filename parses cleanly as a process record, so `parseRecordFileName` excludes it
  explicitly; without that the process stop, which runs first, prunes the emulator record every
  run and the tracking silently evaporates.

  This replaced a scan that matched every `node.exe` on the machine against
  `dev\.mjs|stubDesktopPeer|expo(-cli)?.*start`. That pattern is far wider than it reads:
  `expo(-cli)?.*start` matches `--expose-gc ... start`, and even `--expose-internals ... --restart`
  (the "start" inside "--restart"). It killed a running Kangentic desktop and every agent session
  under it, twice. **Never reintroduce a kill target derived from a command line or a held port**
  - `tests/unit/rigProcessRegistry.test.ts` scans `scripts/dev.mjs` for exactly that and fails CI.

  The consequence to accept: a Metro or stub started **outside** the rig is invisible to it. The
  rig reports a foreign holder of port 8081 (in `dev:doctor`, and as a hard failure at start) and
  tells you the pid, rather than taking it. Stop it yourself, or pass `--no-metro` to use it -
  after checking it serves THIS repo, since an adopted bundler from another checkout serves the
  wrong bundle and every symptom then looks like an app bug.
- **The emulator and the adb server are machine-wide, so they start from your home folder.**
  Kangentic's Done reap stops every process that carries the task's tag and works inside the
  task's project or worktree. The emulator inherits the working directory of whatever spawned it,
  and the adb server keeps the working directory of whichever adb client happened to start it
  (measured on Linux, macOS and Windows in kangentic #766). Started from a task worktree, both
  qualify for that task's reap: #766 spares them only while another task has an adb command
  connected at that moment, so an idle server, and a headless emulator only it connects to, went
  with the task. On Windows a spared emulator also pins the worktree on disk. So the rig
  spawns the emulator with the home folder as its working directory, starts the adb server from
  there before any mode touches adb, and runs **every** adb call from there. Doing it once is not
  enough, because the reverse watchdog's `adb devices` restarts a server something else killed,
  and that restart would otherwise happen inside the worktree. `mobileInspect.mjs`,
  `storeScreenshots.mjs` and `webviewEval.mjs` do the same, which is why `mobileInspect
  screenshot --out` resolves a relative path before handing it to adb. A server already running
  keeps whatever folder it started in; `npm run dev:adb` with nothing connected brings it back
  from home. The tag itself is left alone, because a process outside the task's folders is never
  reaped.

  The `dev:adb` guard, and the same guard in `mobileInspect.mjs`'s automatic recovery after an
  adb timeout, read port 5037 (`netstat -ano`) only to **report and refuse**. An ESTABLISHED
  connection whose foreign end is 5037 is a client; a running emulator holds none, so an emulator
  never reads as one. The kill target stays the named singleton, never a pid taken off the port,
  per the rule above. Off Windows the clients are not listed (the parser reads Windows'
  `netstat -ano` columns), so both refuse unless forced, and forcing does not help there either:
  `dev:adb`'s force-kill is `taskkill`. Off Windows, restart a wedged server by hand from your
  home folder (`adb kill-server`, then `adb start-server`), which is what `mobileInspect.mjs`'s
  refusal says.
- **Live-mode quick pair (dev-only hot path):** `dev:live` skips the in-app QR/SAS ceremony
  entirely. The desktop dev instance (bridge enabled, dev build) publishes its static public key
  and relay URL to its repo's gitignored `.kangentic/mobile-dev-pairing/desktop.json`; the rig
  answers with a persistent dev phone public key (`phone.json`) that the desktop adopts into its
  signed roster with all verbs granted, and hands the matching identity to the app via
  `EXPO_PUBLIC_KANGENTIC_DEV_PAIRING`. Only public keys cross the file boundary; both sides
  compile the path out of production builds; the ceremony remains the only pairing path for real
  devices (and `dev:pair` still exercises it). The kangentic repo resolves like the relay repo:
  `--kangentic-repo`, `KANGENTIC_REPO`, `kangenticRepoPath` in the state file, or the
  `../kangentic` sibling default. If the handshake file never appears (bridge disabled, or the
  desktop build predates dev-quick-pair), the rig falls back to the manual checklist.
- **Relay checkout:** the rig expects the `kangentic-relay` repo as a sibling directory
  (`../kangentic-relay`), overridable via `--relay-repo`, the `KANGENTIC_RELAY_REPO` env var, or
  `relayRepoPath` in the state file. It starts the relay's `npm run dev` with
  `SLOT_ID_PATTERN='^([0-9a-f]{32}|[0-9a-f]{64})$'`. **Both slots are 32 hex characters** as of
  protocol 0.12.0, which derives the pairing slot rather than dialing the 64-hex token verbatim;
  the 64-hex alternative is retained only so an older relay checkout or peer still rendezvouses.
  This now matches the relay's own default, so it is a no-op against a current checkout. When
  the rig adopts an already-running relay it probes for 32-hex acceptance and warns with the
  exact restart command if the pattern is too narrow - against a relay narrowed to 64-hex only,
  that now means nothing rendezvouses at all rather than the old "pairing works, every session
  400s at upgrade".
- **`.devrig.local.json`** (repo root, gitignored, safe to delete): `relayRepoPath`,
  `stubPhoneKey` (captured automatically from the stub's output after a pairing), `avdName`.
- **`adb reverse tcp:8080 tcp:8080`** is required for any relay connectivity - the app only
  accepts `ws://` for loopback hosts - and is wiped on every emulator reboot. The rig re-applies
  it on every run.
- **Lifecycle:** stub/Metro run as supervised children (Ctrl-C stops them; the emulator stays
  up). The **relay is spawned detached** and deliberately outlives the rig (its logs land in
  the OS temp dir as `kangentic-relay-dev.log`): the desktop's bridge and the phone both hold
  sessions through it, and a dev-loop restart must not sever them. Healthy already-running
  pieces are adopted, not restarted. Metro's interactive keys (`r`, `j`) pass through.
- **Stale stub pairing:** if `dev:stub` shows no `[session] established` within ~20s, the saved
  phone key or the stub identity (in the OS temp dir) is stale - `npm run dev:pair -- --stub`
  re-pairs fresh and re-captures the key.
- **Mock flag caveat:** `EXPO_PUBLIC_KANGENTIC_MOCK` is inlined at bundle time, so switching
  mock on or off needs a Metro restart with `--clear`.

## Mobile inspect loop

`scripts/mobileInspect.mjs` is the see-poke-interrogate CLI for the app on the attached
emulator/device, built so an agent (or a human) can verify UI changes in a tight loop:

```
node scripts/mobileInspect.mjs screenshot [--out <path>]   # adb screencap -> file, prints the path
node scripts/mobileInspect.mjs tap <x> <y>                 # adb input tap
node scripts/mobileInspect.mjs text "<string>"             # adb input text (spaces handled)
node scripts/mobileInspect.mjs key <ANDROID_KEYCODE>       # adb input keyevent
node scripts/mobileInspect.mjs logcat [--lines n] [--tag t]  # dumped ReactNativeJS log tail
node scripts/mobileInspect.mjs state <connection|stores|subscriptions|feed-stats|route|pairing|terminal>
node scripts/mobileInspect.mjs term <state|eval|font|refit|scroll|dragunits|swipe|pinch|hostmsg> [...]
node scripts/mobileInspect.mjs serve                       # long-lived server, logs app hellos
node scripts/mobileInspect.mjs relaunch                    # force-stop + launch, VERIFIED foregrounded
```

`relaunch` is the recovery command for a wedged app state: a dead Fast Refresh socket (edits
stop applying), a stale bundle, or a launch that raced onto the home screen. It force-stops,
fires the launcher intent, polls window focus, and RETRIES the launch until the app actually
holds the foreground - the blind `am force-stop` + `monkey` pair loses that race routinely.

`screenshot`/`tap`/`text`/`key`/`logcat` are plain adb and work even when the JS bundle is
broken. `state` interrogates the app's **dev-only inspect bridge**
(`src/devsupport/inspectBridge.ts`): the app dials out to `ws://127.0.0.1:8791` (the rig sets
`EXPO_PUBLIC_KANGENTIC_INSPECT=1` and the `adb reverse` in every mode) and answers with store
SUMMARIES - connection state, per-session activity/transcript-window/diff status, the
subscription manager's desired vs active sets, terminal ring stats, and the current route.
Production bundles never contain the bridge: the boot site is `__DEV__`-and-env gated and the
module loads via dynamic import, the same stripping arrangement as the mock desktop. Wire
shapes live in `src/devsupport/inspectProtocol.ts`; the script mirrors them by hand.

### The terminal harness (`term`)

When the TERMINAL looks wrong but every RN-side probe says the state is fine, the numbers that
decide its behaviour are all inside the WebView. `term` reads them and drives it:

```
node scripts/mobileInspect.mjs term state          # the probe, prefixed with a freshness verdict
node scripts/mobileInspect.mjs term eval "<expr>"  # anything, evaluated in the page
node scripts/mobileInspect.mjs term font <px>      # exactly what a pinch does
node scripts/mobileInspect.mjs term refit          # exactly what the reset button does
node scripts/mobileInspect.mjs term scroll <units> # a raw history burst, skipping the gesture
node scripts/mobileInspect.mjs term dragunits <px> # what a drag of N px WOULD compute
node scripts/mobileInspect.mjs term swipe <dy> [ms]  # a real one-finger drag via adb
node scripts/mobileInspect.mjs term pinch <scale> [--drag <dy>]   # EMULATOR ONLY, see below
node scripts/mobileInspect.mjs term hostmsg '<json>'  # inject a host->terminal bridge message
```

Every command also accepts `--port <n>` alongside `--serial`: it binds the inspect server on a
different HOST port for multi-device work. With two devices attached, both dial host 8791 and
whichever bridge connects first answers - which silently attributes one device's state to the
other (a phone answered for an emulator during the pinch verification, and the rig's
reverse-tunnel watchdog restores the phone's mapping within seconds, so removing it is not a
fix). Instead map the second device's fixed in-app 8791 to a spare host port and address it
directly:

```
adb -s emulator-5554 reverse tcp:8791 tcp:8793
node scripts/mobileInspect.mjs term state --serial emulator-5554 --port 8793
```

`hostmsg` closes the other reproduction gap: bridge messages that only the RN layer ever sends
(the `pinch` lifecycle) are otherwise unreachable from any script. It dispatches a window
MessageEvent, exactly how react-native-webview delivers real ones.

`font` posts the same message a pinch does, so a scripted zoom and a real one cannot diverge on
the FONT. `swipe` drives real MotionEvents (use a long duration - a fast swipe delivers too few
move samples for the drag handler to fire, which reads as "scrolling is broken" when it merely
had nothing to consume).

**Multi-touch works on the emulator only.** `adb shell input` has no multi-touch at all, and
`term pinch` writes raw protocol-B events to the touchscreen node, which needs root - so it
works on an EMULATOR (after `adb root`; reverses do not survive the adbd restart, re-apply
them) and fails cleanly on a production physical device. The replay is human-timed on purpose:
the pinch-lifecycle bridge messages cross to the WebView asynchronously, so a replay with no
delays finishes before they land and "fails" in a way no finger can reproduce.

One behavior is a PLATFORM FACT, not a bug: while RNGH's pinch is activated, Android delivers
the WebView no further touch events at all (measured: a 600ms 20-step post-pinch drag reached
the page as 4 touchmoves and 0 touchends). So a continuous pinch-keep-one-finger-drag cannot
scroll - the page never sees the drag. Lifting all fingers and dragging fresh works, and is the
gesture users actually make.

On a phone, dispatch the DOM sequence instead:

```
node scripts/mobileInspect.mjs term eval "(function(){var c=document.getElementById('scroll-container');...})()"
```

That covers everything inside the page but NOT the React Native gesture layer above it. It is
enough for most gesture bugs, because the page's own touch counters
(`probe().touchCounts`) tell you first whether the events reached the page at all - a handler
that ran and bailed is a completely different fault from touches that never arrived, and
guessing between the two is what made the pinch-then-scroll bug take several rounds.

The probe reports geometry, `lineHeight`, buffer type, the mouse tracking mode AND encoding,
which exit the last gesture took, and the PTY write attempt/failure counts. That last pair
closes a real blind spot: `writeTerminal` failures are swallowed at the call site, so a write
that silently stopped reaching the desktop used to look identical to a gesture that never
fired.

**"Cannot scroll up" is not always a bug.** Alt-screen scrolling is owned by the AGENT: the
phone only emits wheel reports, and a Claude Code sitting at a MODAL prompt (the session-resume
dialog after a desktop restart, a permission prompt, any select) repaints the same frame
instead of scrolling - for a desktop wheel exactly as much as for the phone. Verified live
2026-08-02 on a parked session showing the resume dialog: an injected drag moved every counter
(`scrollPostCount`, `netHistoryUnits`, the write attempts, even a stamped
`lastScrollRoundTripMs` - the TUI ANSWERED, with an identical frame) while before/after
screenshots stayed pixel-identical. The one-minute triage: `term state`, `term swipe`,
`term state` again, screenshots around it. Counters moving under an unchanged frame means the
TUI is refusing - answer its prompt (quick-key Enter) and scrolling returns. Counters NOT
moving is a phone-side fault worth debugging.

**Read the freshness verdict.** `xterm.html` is a Metro asset cached by content hash and
untouched by Fast Refresh, so the device can serve a stale page against a fresh bundle - which
looks exactly like a fix that did not work, and produced three false negatives in one session.
`buildXtermHtml.mjs` stamps a build id into both the page and `src/terminal/xtermBuildId.ts`;
`term state` compares them, and every other `term` command refuses to act on a mismatch
(`--force` overrides). A stale page is cleared by `relaunch`.

`term` needs the inspect bridge (so, a dev build and the rig). Its ground-truth companion needs
no app cooperation at all: `node scripts/webviewEval.mjs "<expression>"` evaluates JavaScript
inside the WebView over the Chrome DevTools Protocol (the dev build exposes a
`webview_devtools_remote` socket; the script discovers and forwards it). Reach for it when the
bridge itself is suspect, or when the JS bundle is too broken to answer - it is how the GPU
`MAX_TEXTURE_SIZE` canvas clamp was diagnosed. Both can call `window.__kangenticTerminal`,
which is where the page's own state is exposed.

### The mock desktop's chat commands

Under `dev:mock` (or the demo pairing on a release build) a few chat messages are commands to the
fake desktop rather than messages to the agent. They exist to reach session-lifecycle paths a
real desktop only hits on a model switch, a pause or a failure, and live in
`src/connection/mockDesktop.ts`'s `send-user-message` handler:

| Send | From | What the fake desktop does |
|---|---|---|
| `/respawn` | the streaming task (#1) | A labelled model switch, in a 0.16.0 desktop's order: the board row takes "Switching model...", the live `suspended` status goes out, the session ends 1.2 s later, and a new session binds after a 6 s gap. |
| `/respawn-quiet` | the streaming task | The same swap with no label and no status push: an older desktop's column-move swap. |
| `/end-session` | the streaming task | Ends the session for good; the task is left sessionless. |
| `/pause` | the streaming task | A user's Pause: `suspended`, then the end, then the board row loses its `session_id` and gains `resumable: true`. Resume then runs from the board row alone. |
| `/questions` | the streaming task | Asks four questions in one call, the third taking several picks, on a model of the real dialog (`src/devsupport/questionDialog.ts`, task #194). The prompt clears only on the key that submits, and the reply lists the picks the dialog ended on. |
| `/stall-resume` | any session | Arms the NEXT Resume to be accepted and then followed by nothing, the path to the phone's own 20 s "Session could not be resumed." |
| `/fail-resume` | any session | Arms the NEXT Resume to be labelled "Resuming session..." and then fail its spawn: the label clears and the task stays paused, which the phone fails at once. |
| `/link-stream still`, `/link-stream scroll`, `/link-stream off` | any session, **retention-probe builds only** | Replaces the codex session's terminal with the link-scan probe's stream (`src/devsupport/terminalLinkStream.ts`, task #147): a write every 16 ms, faster than the pane's 32 ms batch, with https links on screen in every shape the finder joins. `still` holds eight links while the bottom rows repaint; `scroll` streams lines with about one in four carrying a link, so every link moves on every write. `off` puts the codex TUI back. An open codex terminal switches at once; a closed one starts the stream when it opens. Anywhere else, the shipped demo included, it is an ordinary message. |
| `/grant view`, `/grant full`, `/grant custom:<verb>,<verb>` | any session, **dev builds only** | What the desktop's Edit phone dialog sets (protocol 0.33.0, task #177): View only, Full control, or the named verbs (`/grant custom:` grants nothing). The snapshot then carries `grantedCapabilities` with the four offered flags set from it, every other verb is refused `not-granted`, a lost verb's feed goes quiet, and a `grant-changed` goes to both projects. Use it to see the dimmed controls without a desktop. It outlives a reconnect, as a desktop's saved grant does, so backgrounding the app keeps it; `/grant view` leaves no composer to type `/grant full` into, so reload the bundle to get Full control back. In the shipped demo it is an ordinary message. |

A project's SECOND Command Terminal has no transcript under `dev:mock`, and on the demo in a
retention-probe build, so its Chat falls back to the reading view. Every other terminal, and all of
them in the shipped demo, has one: start two to see both (`secondTerminalHasNoTranscript`, task #195).

The two Resume arms are one-shot, and the fake desktop's state (including a pause and a link
stream) resets on every launch.

The E2E stub (`scripts/stubDesktopPeer.mjs`, `dev:stub`) takes `/respawn`, `/respawn-quiet` and
`/end-session` too, plus one command of its own: `/refuse-stream on` refuses every `read-stream`
subscribe for the live session with a codeless `ok: false` while the board keeps listing it, and
`/refuse-stream off` stops. That is a desktop handler throwing on a LIVE session, which no real
desktop does on demand. The first subscribe accepted after `off` appends "Stream subscribe accepted
after N refusals." to the transcript, which `.maestro/paired/session-refused-subscribe.yaml` asserts.
It is not in the mock on purpose: the mock is the App Review demo in release builds.

`/unsaved-work`, the stub's second command of its own, makes every later move into To Do or Done
refuse as a desktop that found 3 uncommitted files and 2 commits does (protocol 0.34.0), until the
phone sends it confirmed. `.maestro/paired/move-unsaved-work.yaml` drives it. The mock needs no
command: it refuses by itself for the tasks whose Changes lens lists files.

The stub also takes `/grant`, with the mock's grammar and effect, reset on every session establish
so a flow that ends narrowed cannot leave the next one without its controls.
`.maestro/paired/grant-narrowed.yaml` drives it.

## Store listing screenshots

`scripts/storeScreenshots.mjs` captures the Play listing images. It needs the MOCK rig
(`npm run dev:mock`) against a **dev build**, because `isMockDesktopEnabled()` is
`__DEV__ && EXPO_PUBLIC_KANGENTIC_MOCK === '1'` - a release APK started with that env var shows
an unpaired "Connecting to your desktop..." screen instead, and does so silently. Check the
install before trusting the screen:

> **A release build CAN now show mock content, by a different door.** The reviewer/demo pairing
> (`src/demo/`) reaches the same `createMockDesktop()` from a persisted trust anchor with no
> `__DEV__` gate, so entering `kangentic-pair://demo` on a production build lands in the same
> fixtures. That is a supported path for verifying a release binary and for capturing
> release-shaped screenshots, which `.github/scripts/capture-ios-screenshots.sh` documents three
> failed attempts at. It does NOT change the paragraph above: the env-var route is still
> dev-only, so a release build with `EXPO_PUBLIC_KANGENTIC_MOCK=1` and no demo anchor still shows
> the unpaired screen.

```
adb shell "dumpsys package com.kangentic.mobile | grep flags="   # wants DEBUGGABLE
node scripts/storeScreenshots.mjs all                            # phone, seven-inch, ten-inch
```

Two things about this are worth knowing before changing it.

**The geometry is not the emulator's.** Play requires exactly 16:9 or 9:16 on all three Android
shelves, tablets included, and a real tablet is not 9:16 (nor is a modern phone - the AVD is
1080x2400). Setting `wm size` and `wm density` INDEPENDENTLY satisfies both constraints at once:
1080x1920@480 is 360dp (phone), 1080x1920@280 is ~617dp (7-inch), 1440x2560@320 is 720dp
(10-inch). Because crossing 600dp is what triggers large-screen layout, reviewing the tablet
captures IS the tablet-layout verification - this app has no tablet-specific code, and these
captures were the first time it had been run at tablet width.

**Large screens rotate, and the portrait lock does not stop them.** The captures above are all
9:16, so they only ever exercised tablet PORTRAIT. The app targets SDK 36, so Android 16 ignores
`android:screenOrientation` on any display at sw600dp or wider - the tablet geometry above
qualifies, and tablet LANDSCAPE is therefore a shape that ships whether or not it was designed
for. It was checked at 1280x720dp on 2026-08-06: the home feed, the session terminal, the session
chat and the board all hold up, and the board's column chips actually fit on one row there. Not
checked: New task and Edit task, which were form sheets then and have been full screens since task
#180, and the sheets that cap a scrollable list. The sheet caps are no longer fixed 420s:
`src/lib/sheetContentHeights.ts` derives each cap from the window height, which means a short or
landscape window now shrinks the capped region instead of overflowing the sheet. 420 stays the
ceiling, so tall windows render the list sheets as before. See the Play Console advisories
section of [store-listing.md](store-listing.md) for why the lock stays.

To reproduce, on an **API 36** emulator (the AVD used for the captures is API 35, where the lock
is still honoured and the check passes vacuously - and prefer the `default` system image over
`google_apis`, which starves the app):

```
adb shell settings put system accelerometer_rotation 0   # else user_rotation is ignored
adb shell settings put system user_rotation 1
adb shell am get-config                                  # want "land" at sw720dp
```

Run it at BOTH geometries and expect them to disagree - that disagreement is the check. At
1440x2560@320 (sw720dp) the display turns and the app fills 2560x1440 with no letterboxing; at
phone width (sw411dp) the same commands leave it `port`, because there the lock still wins. If
both legs agree, the setup is wrong and the result means nothing. Confirm `mResumedActivity` is
`com.kangentic.mobile/.MainActivity` first (`adb shell dumpsys activity activities`): the dev
client ships its own portrait-locked activities, and reading one of those instead is the easy way
to get a confident wrong answer.

**Turn expo-dev-menu's floating "Tools" button off** (dev menu -> bottom -> "Tools button"). It
is a dev-build overlay pinned over the app's top-right corner, so it lands in every frame as a
doubled settings icon. The script refuses to run while it is enabled, because the resulting
captures are still correctly sized and still pass verification - nothing else would catch it.

Output and per-shelf detail: [`store/screenshots/README.md`](../store/screenshots/README.md).
The iPhone shelf (6.9-inch, 1320x2868; Apple's minimum is one frame, not three) needs a booted
simulator, so it cannot be captured from Windows. The same flow runs on a macOS runner with
`gh workflow run build-ios.yml -f screenshots=true`, and `/store-screenshots` sequences it
alongside the three Android shelves. (An earlier version of this paragraph said iOS was not
covered. It has been since 2026-08-04.)

### Getting the frames onto the listings

The committed frames reach both stores without a console step (task #149, 2026-11-12). Until then
every re-capture ended in three Play shelves dragged into the Console and an iPhone shelf uploaded
through Media Manager between the two App Store approvals. **The repository is the source of
truth for these images:** a screenshot changed by hand in either console is replaced by the next
sync.

| | Google Play | App Store |
|---|---|---|
| In a release | `Listing images (Google Play)`, a job of its own that runs after `Submit (Google Play)` has committed and tagged. Full production releases only. | `Sync the App Store screenshots`, a step after stage 1 prepares the version. Stage 2 then refuses to submit a listing that differs. |
| Script | `scripts/syncPlayListingImages.mjs --mode sync` | `scripts/prepareAppStoreRelease.mjs --mode screenshots --screenshots-dir store/screenshots/ios/iphone-6.9` |
| API | Play Developer API v3 `edits.images` (list, deleteall, upload) in one edit with one commit | App Store Connect's App Asset Library: images, placements, one ordering request. Apple deprecated `appScreenshotSets` in API 4.5.x (October 2026). |
| What decides an upload | each shelf's listed SHA-256 sequence against the committed files | each placement's image against the committed files |
| Off for one release | `-f listing_images=skip` | `-f listing_images=skip`, which also restores stage 2's count-only check |
| Needs | the service account to hold **Manage store presence** | the API key on the App Manager role, which the release needs anyway |
| Has run against the store | yes, 2026-11-12: all three shelves replaced and read back (run 43296915425), then read in sync by a separate run | yes, 2026-11-12: version 1.5.0's seven frames replaced and read back (run 43299583161), then submitted through stage 2 (run 43300066612) |

Both scripts read their frames through `scripts/lib/listingFrames.mjs`, which refuses a shelf
before the first network call if it holds a missing or stray file, a frame of the wrong size, or a
PNG with an alpha channel (both stores reject one).

**The order is `SHOT_NAMES`, never a directory listing.** Both stores display screenshots in
upload order. The scripts walk `SHOT_NAMES` in `scripts/storeScreenshots.mjs`: the Agents feed, the
Board, then the detail views, which is the listing order the maintainer asked for on v1.4.0. The
filenames are numbered to match (they were renumbered in the same change; the Board was `05`), so
a hand upload sorted by filename lands the same way. `tests/unit/storeScreenshots.test.ts` pins
the list as a literal.

**Both decide by content against the live listing, not by git history.** A diff against the
previous release tag would never retry a failed upload once the next tag exists. Comparing with
the listing does: a run that failed leaves the listing stale, and the next run sees that. It also
means a release that re-captured nothing uploads nothing, with no flag to remember.

**On Play, an edit is a transaction, and a fragile one.** Nothing reaches the listing until the
commit, so a failure at any step leaves it exactly as it was. But opening an edit invalidates the
same account's other open edit, and any commit invalidates every open edit. A pull request's
version-code check (`scripts/checkPlayVersionCode.mjs`) opens one, so the sync detects a vanished
edit and starts again with a fresh one, three times at most. The rule cuts the other way too:
**never run a Play listing check or sync while a Play submission is uploading**, or it invalidates
the release's own edit. That is why `app-store-check.yml` stays Apple-only. A commit refused for
unsent changes in Publishing overview is reported and never retried with
`changesNotSentForReview`: that would park the listing change unsent, and an unsent change is what
makes the next release's commit fail. The listing commit lands a minute after the release's, and
Play's default then cancels the release's pending review and sends both together, which is what
pressing Send for review after a hand upload did.

**On the App Store, the order of work is the safety.** Every missing frame is uploaded and
processed before any placement changes, so a failed upload leaves the listing untouched.
Placements are created before stale ones are deleted, as far as the group's cap of 10 allows, so a
run that dies halfway never leaves a localization with no screenshots. One ordering request sets
the display order, and the result is read back. An image a listing shows, or showed, is never
deleted: the live version places the same images as the version being prepared, and the run counts
the live version's screenshots before and after as a tripwire. The only thing removed from the
library is one of this script's own uploads that a dead run left unfinished or failed.

The asset library has no checksum, so a frame is recognised two ways. One this script uploaded
carries a SHA-256 prefix at the end of its reference name (`02-board 1b1b8c51838bb8f3`). One
uploaded by hand is recognised by its exact byte length, which is why
`tests/unit/listingFrames.test.ts` requires the seven committed frames to differ in size. Both
were checked against the live listing on 2026-11-12: for frames uploaded in Media Manager, Apple's
`fileSize` was the original file's byte length and the deprecated `sourceFileChecksum` its MD5.
The placement group is never hard-coded. It is resolved from Apple's reference data by the frames'
pixel size, and 1320x2868 resolved to `IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE`.

**`store-listing.yml` is the on-demand path.** `gh workflow run store-listing.yml -f mode=check`
reports both listings and changes nothing. `-f mode=sync` makes them show the committed frames,
each store behind the same environment and reviewer as its release job. `-f platform=android` or
`ios` picks one, and `-f force=true` replaces every Play shelf even when it matches. Use it to
push the committed frames without cutting a release, to finish after a staged Play rollout (the
release run leaves the listing alone for one), and to retry a sync that failed inside a release
run: a re-run of a release job uses the release's own commit, so it cannot pick up a fix to the
script, while this runs from the branch it is dispatched on. On iOS it can only change a version
that has not been submitted. Between releases there is none, and it says so and changes nothing.
To change the screenshots of a version already waiting for review, remove it from review in App
Store Connect, sync, and submit it again; that is what the first live run did.

**What the first live check found.** On 2026-11-12 the 1.5.0 App Store version, already
`WAITING_FOR_REVIEW` and so locked, was still showing the seven frames committed for v1.1.0 on
2026-10-12, byte for byte, and none of the v1.5.0 frames was in the asset library. Every stage-1
report since had read "7 screenshot(s)". A count cannot see that, which is the reason stage 2
compares the listing with the committed frames, and the reason the check prints both lists when
they differ.

**What the first live syncs proved, and what they did not.** Both ran on 2026-11-12, before this
change merged, from a throwaway ref that carried `store-listing.yml`'s jobs unchanged under the
path of `app-store-check.yml`. A new `workflow_dispatch` workflow cannot be dispatched until it is
on `main`, but an existing one runs a branch's copy with `--ref`, which is how to prove a new
store workflow before it lands.

- **Play.** The check read all three shelves as differing (7 listed, 7 committed; it does not say
  whether by content or by order). The sync replaced each with its 7 frames, read the order back
  and committed, in a job of 1m19s (run 43296915425). A separate check run then read all three in
  sync (run 43297642160). That second read also settles a question the API reference leaves open:
  Play lists the SHA-256 of the bytes as uploaded, because a re-encoded image would have read as
  differing. The commit went through about five minutes after **Manage store presence** was
  saved, so the 24 hours Google quotes for a permission change is a ceiling.
- **App Store.** 1.5.0 was removed from review by hand first, because a submitted version is
  locked; it then read `DEVELOPER_REJECTED`, which is editable. The sync uploaded 7 frames, placed
  them, removed the 7 stale placements, read the order back, and reported the live 1.4.0 still
  showing its 7 (run 43299583161, a job of 39s). A separate check matched all 7 by content hash,
  and Apple's deprecated `sourceFileChecksum` read the committed files' MD5s in listing order
  (run 43299818334). Stage 2 found the listing in sync and resubmitted the version (run
  43300066612).
- **First run inside a release: v1.5.1, 2026-11-18.** On the App Store, the step after stage 1
  (in `Submit (TestFlight)`, run 44440772099) uploaded the one frame that had changed
  (`04-session-chat.png`), placed it, removed the stale placement and read all 7 back in listing
  order. Stage 2 (`Submit (App Review)`, the same run) then found the listing in sync by content
  hash and submitted. On Play, `Listing images (Google Play)` (run
  44440767389) read all three shelves in sync and uploaded nothing, so the Play write path has
  run against the store only through `store-listing.yml` (run 43296915425 above).
- **Not exercised against a store:** stage 2 refusing a listing that differs, and a Play edit
  lost to another edit, are covered by unit tests only.

## Agent tooling (MCP servers)

Agent sessions in this repo get MCP tools from two different mechanisms. `.mcp.json` wires four
servers: `context7` (library documentation lookup, a remote HTTP server at
`https://mcp.context7.com/mcp`; the entry sends `CONTEXT7_API_KEY` as a Bearer token when that
variable is set, for Context7's higher rate limit, and works anonymously without it), `firebase`
(the Firebase CLI's built-in `firebase mcp` server), `sentry` (a remote HTTP server at
`https://mcp.sentry.dev/mcp/kangentic/mobile`, scoped to the one project rather than the
org so it brings fewer discovery tools into context; needs a one-time OAuth via `/mcp`), and
`kangentic-analytics` (Kangentic's own usage analytics, a remote HTTP server at
`https://analytics.kangentic.com/mcp`, read with a view-only key).
Separately, `.claude/settings.json`'s `enabledPlugins` turns on the official Expo plugin, enabled
in this repo only. `firebase`, `sentry`, `kangentic-analytics`, and the Expo plugin each need
one-time setup on a fresh machine.

The `maestro` MCP server was removed deliberately on 2026-07-25 and is not in `.mcp.json`; drive
Maestro through the CLI instead. See `CLAUDE.md`'s MCP section for the reasoning and for which
tools on each server are gated behind an explicit user request.

- **Maestro CLI on PATH.** No longer an MCP server, but still a PATH requirement: every flow runs
  through the `maestro` CLI (`.claude/rules/e2e-maestro-runs.md`), and `scripts/dev.mjs` resolves
  it via PATH deliberately rather than an absolute path (an absolute path would violate
  `.claude/rules/no-personal-info.md`, which forbids machine-specific paths in committed files).
  Install the Maestro CLI, add its `bin` directory to PATH, and verify with `maestro --version`.
- **The gotcha that costs an evening.** Claude Code sessions inherit the environment of the
  desktop app (or terminal) that spawned them. After changing PATH, restart the **host app**, not
  just the Claude Code session, or a PATH-resolved MCP server keeps failing even though the CLI is
  installed and works in a fresh terminal. Symptom: `/mcp` shows `firebase` failed to connect, or
  a session-local CLI lookup fails while a brand-new terminal succeeds.
- **Never use `setx PATH "%PATH%;..."` on Windows to fix this.** `setx` truncates at 1024
  characters and silently overwrites the entire user `PATH`, not just appends to it - this has
  wiped a user PATH before. Snapshot the current value first, then use
  `[Environment]::SetEnvironmentVariable("Path", "<existing>;<new-entry>", "User")` in PowerShell.
- **Firebase CLI on PATH, and logged in.** `.mcp.json` starts it with `cmd /c firebase mcp`,
  PATH-resolved for the same reason `maestro` is. Install with `npm install -g firebase-tools`,
  then `firebase login`. The server reuses the CLI's own credentials, so there is nothing extra to
  configure and nothing committed.

  It is scoped to `--only core,messaging`, because this app uses Firebase solely for FCM. The
  flag matters: `--only` silently accepts an unrecognised feature name and simply exposes no tools
  for it, so a typo looks like a working config. Valid names are `apphosting`, `apptesting`,
  `auth`, `core`, `crashlytics`, `dataconnect`, `firestore`, `functions`, `messaging`,
  `realtime_database`, `remoteconfig`, `storage`. There is no read-only mode, which is why the
  write tools are listed under `permissions.ask` and in `CLAUDE.md`'s cloud-spend section.
- **Analytics key in the environment.** `.mcp.json` reads the `kangentic-analytics` key from
  `KANGENTIC_ANALYTICS_MCP_KEY`, and the key never goes in a file here, since this repository is
  public. Only maintainers hold the key, so anyone else can skip this step. Set it once per machine
  at user level, then restart the host app as above. The "MCP" section of `kangentic/README.md` in
  [Kangentic/analytics](https://github.com/Kangentic/analytics) has the commands and the tool list.
  Without the key, this one server fails to connect (HTTP 401, plus a missing-variable warning in
  `claude mcp list`) and the others still load.
- **Expo plugin OAuth.** Run `/mcp` and complete the Expo login flow. Each contributor
  authenticates individually as their own personal Expo account; no credentials are committed.
- **The Expo plugin also ships skills, and `expo-animation` is the one this repo leans on.** It
  is the animation construction skill (the frequency gate, Reanimated worklets, spring configs,
  gesture handoff, haptics), co-published with Emil Kowalski and identical to `animate-expo` in
  [emilkowalski/skills](https://github.com/emilkowalski/skills). Because `enabledPlugins` is
  committed, a fresh clone gets it with no setup, but it **first appeared in plugin version
  1.11.0** - a machine pinned to an older cached version will not list it. Check with `/plugin`
  if `expo-animation` is missing from the skill list. It is the construction reference;
  `.claude/rules/motion-conventions.md` is the binding bar for this codebase, and the rule wins
  where the two differ (notably: our `accelerate` curve is correct on exits, which the general
  "never ease-in" advice does not carve out). The other skills in that upstream repo are
  web-targeted (CSS, Framer Motion, Sonner) and deliberately not vendored here.
- **Expo credentials exist on developer machines only, never in CI:**

  | Path | Credential | Where |
  |------|-----------|-------|
  | Local agent tooling (Expo MCP) | Personal Expo account, via `/mcp` OAuth | Developer machine only |
  | Local `eas` CLI (submit, manual cloud build) | Personal Expo account, via `eas login` | Developer machine only |
  | CI (GitHub Actions) | **None.** No `EXPO_TOKEN`, no robot user, nothing Expo-side | CI builds with Gradle directly, so it never authenticates to Expo. See CI builds |

  An earlier plan had CI authenticating with an org-scoped `EXPO_TOKEN`. That is no longer the
  design: builds run on Gradle, so the smallest possible CI credential surface is no Expo
  credential at all.

- **Cost and public-write guard.** The Expo MCP's `build_run`/`build_submit`/`workflow_run` spend
  EAS cloud build credits, and its store-review-reply tools post publicly and irreversibly; on
  the CLI, `maestro cloud` bills Maestro Cloud minutes and carries the same bar (the Maestro
  MCP that used to expose it is gone). See `CLAUDE.md`'s "Cloud-spend and
  public-write MCP tools" section for the full list; it is backed by `permissions.ask` in
  `.claude/settings.json`, which prompts for confirmation on every call in every normal
  permission mode (a bypass mode skips the prompt, so the written policy is the real guard).
- **Optional:** set `MAESTRO_CLI_NO_ANALYTICS=1` to opt out of Maestro's anonymous CLI analytics.

## Developing @kangentic/protocol

`@kangentic/protocol` (the wire format, Noise handshakes, capability verbs, and event types) is
the one dependency shared by this app, the desktop `kangentic` app, and `kangentic-relay`
(see `.claude/rules/protocol-types-from-package.md`). Its source of truth is the **kangentic
monorepo** at `packages/protocol`; it is published to npm only at release milestones, not on
every change.

- **Committed dependency.** This app's `package.json` pins `@kangentic/protocol` to a published
  semver range (e.g. `^0.14.0`). That is what a fresh `npm install`, CI, and EAS cloud builds
  resolve, so the pinned version must be published before a cloud build that needs it.
- **Local iteration (no publish).** The dev rig builds the sibling monorepo's `packages/protocol`
  and links its packed output into this app's `node_modules` on every run (the rig's
  `ensureLocalProtocol`), so Metro and `tsc` track your local protocol checkout without an npm
  publish. It only touches `node_modules`, never the committed `package.json`; a change to the
  protocol source is detected by a content hash and forces a clean Metro cache. Pass
  `--no-protocol-link` to skip it (to test against exactly the installed package), and it skips
  itself gracefully when the sibling `../kangentic` checkout is absent.

Workflow for a protocol change:

1. Edit `packages/protocol/src` in the kangentic monorepo and bump its `package.json` version
   (minor for an additive, backward-compatible change; see wire compatibility below).
2. Open a PR against the monorepo and merge it to `main` - `main` is the protocol's source of
   truth, decoupled from npm publishing.
3. Locally, just re-run the dev rig (`npm run dev:live` / `dev:mock` / ...): it rebuilds and
   relinks the protocol automatically. The desktop app consumes `packages/protocol` as an
   in-repo workspace, so it only needs `npm run build --workspace packages/protocol` plus a
   desktop restart (its mobile-bridge runs in the Electron main process, which does not
   hot-reload).
4. Bump this app's pinned `^x.y.z` and publish `@kangentic/protocol@x.y.z` to npm only when the
   protocol is firmed up for a release, or a cloud build needs it.

**Wire compatibility.** Additive, backward-compatible changes keep `PROTOCOL_VERSION` the same,
so peers on different minor versions still interoperate (an older phone ignores unknown fields; a
newer desktop tolerates their absence). A breaking wire change bumps `PROTOCOL_VERSION`, which is
bound into the Noise prologue and forces all peers to upgrade in lockstep.

0.12.0 is the worked example, and it shows the cost. It derived the pairing slot
(`derivePairingSlotId`) instead of dialing the pairing token verbatim, which took
`PROTOCOL_VERSION` from `2` to `3` even though no message shape changed: a slot derivation
counts as wire-breaking because the slot is a zero-negotiation rendezvous value, so peers
deriving it differently never meet, and pairing just times out on the phone after 20 s. Because the
version is bound into the KK **session** prologue and not only the pairing one, **every
already-paired device went dark until both ends ran matching software**, which is acceptable
only because the app has not rolled out. Budget for that outage whenever `PROTOCOL_VERSION`
moves.

Be precise about what that outage is, because the desktop's own PR #265 message says "must
re-pair" and that is loose: **the pairing itself survives a version bump.** Nothing stores a
protocol version alongside the pinned identity - not the phone's trust anchor
(`src/pairing/trustAnchor.ts`), not the desktop's roster (the desktop reads `PROTOCOL_VERSION`
only to mint the QR payload) - and `deriveSessionSlotId` takes no version, so both peers keep
meeting in the same session slot throughout. Once both ends update, the existing pinned keys
reconnect on their own: no second QR scan, no second SAS confirmation. What breaks in between is
session establishment, not the trust relationship.

## Project Structure

```
app.config.ts                # Expo config; CNG - config plugins only, no checked-in native projects
eas.json                     # EAS Build/Submit/Workflows profiles
plugins/                     # Local Expo config plugins: withAndroidPushService (notification
                             #   permissions + FGS type), withIosManualSigning (App Store signing,
                             #   inert outside CI), withAndroidE2eGwpAsanOff (e2e APK only),
                             #   withAndroidCmakeBuildStaging (relocates CMake's .cxx staging to a
                             #   short absolute root so Android builds from any task worktree),
                             #   withAndroidGradleHeap (raises the Gradle daemon heap past the
                             #   template's 2048m so R8 survives a four-ABI production build),
                             #   withAndroidR8ImplicitConstructors (turns AGP 9's strict keep rules
                             #   off; a release build crashes at launch without it),
                             #   withIosPodsUuidCollisionGuard (guards pod install against
                             #   CocoaPods' sequential-UUID collision corrupting Pods.xcodeproj;
                             #   droppable once fixed upstream),
                             #   withIosNotificationServiceExtension (creates the NSE target and
                             #   grants the app the shared keychain-access-group; must be
                             #   registered BEFORE withIosManualSigning, which signs that target),
                             #   withAndroidProfileable (adds
                             #   <profileable android:shell="true"/> so simpleperf can sample a
                             #   RELEASE build, gated on EXPO_PUBLIC_KANGENTIC_PROFILEABLE)
patches/                     # patch-package patches, applied by the postinstall script
targets/nse/                 # iOS Notification Service Extension source (Swift), copied into the
                             #   generated Xcode project at prebuild, never committed under ios/
app/                          # expo-router route wrappers (thin - render the src/screens/ implementation)
  task/[taskId]/              # the session view (index.tsx); file-diff.tsx hosts the per-file diff
  create-task.tsx, edit-task.tsx
                              #   New task and Edit task, full screens with their own header
  move-task.tsx, task-actions.tsx, project-picker.tsx, section-filter.tsx, task-artifacts.tsx,
  task-issues.tsx, task-details.tsx, task-field.tsx, attach-source.tsx
                              #   native form-sheet routes (attach-source is the paperclip's
                              #   Photos / Camera / Files sheet; task-issues is a task's issue
                              #   links, protocol 0.35.0; task-details is an open task's
                              #   description and labels; task-field is the Column, Priority or
                              #   Labels sheet New task and Edit task open)
  command-terminal.tsx, command-terminals.tsx, command-terminal-actions.tsx
                              #   an open Command Terminal, and its two form sheets
  workflow.tsx, workflows.tsx # one workflow's view, and the Board header's Workflows sheet
src/
  screens/        # TriageHome, Board (+ board/: the board card, the header's Workflows button),
                  #   task/ (TaskScreen + Conversation/Terminal/Changes tabs), workflow/ (the
                  #   workflow view), Workflows sheet, FileDiff, Pairing (Scan/Confirm),
                  #   Settings, Devices
  components/     # Design system + conversation/ cells and prompt cards, terminal/ xterm pane +
                  #   quick keys, board/ sheets, composer/, diff/ line cells
  brand/          # Generated brand data (brandmark, Overseer frames, activity marks, the
                  #   priority meter's numbers) - syncBranding.mjs owns it
  pairing/        # QR validation, device identity, the IKpsk0 pairing state machine, trust anchor storage
  attachments/    # Files from the phone (protocol 0.32.0): the pure rules and piece plan, plus
                  #   attachmentPicker.ts, the native pickers and the photo re-encode
  channel/        # Relay WebSocket transport, KK session manager (responder), slot derivation,
                  #   capability client, typed verb client, feed router, subscription manager
  connection/     # Lifecycle composer: connect/dispose, bootstrap, store feed glue, actions API,
                  #   the attachment uploader (attachmentUpload.ts) and its wiring,
                  #   dev-only mockDesktop peer (EXPO_PUBLIC_KANGENTIC_MOCK)
  navigation/     # The pending-navigation slot + PendingNavigationRunner: the only code that
                  #   performs a navigation published from outside React; and screenTracking,
                  #   which tells the crash reporter which screen and lens are showing
  conversation/   # Pure transcript-cell flattener, prompt keystrokes, pending-prompt summary
  demo/           # The permanent reviewer/demo pairing (ships in release builds by design)
  devsupport/     # Loopback transport, protocol-faithful stub peer classes, wire fixtures -
                  #   shared by tests/unit and the mock desktop - plus claudeCapture.ts
                  #   (RECORDED Claude Code PTY output, generated) and recordedTerminal.ts
                  #   (its replay player)
  terminal/       # Pure liveTail cleaner, key sequences, WebView bridge, generated xterm.html
  diff/           # Pure unified-diff lines (jsdiff) + path display
  workflow/       # Pure workflow rules ported from the desktop (protocol 0.21.0): state and
                  #   color slot, who may move a card, the waiting footer, the list_workflows
                  #   and get_workflow readers
  notifications/  # Push key + registration, E2E blob decrypt, notifee channels, background task,
                  #   local notifier, foreground service, tap routing, permission cache,
                  #   sharedKeychain (rich display on both platforms: Notifee's background
                  #   handler on Android, the targets/nse/ extension on iOS)
  state/          # Zustand stores + the non-Zustand terminalFeed PTY ring buffers +
                  #   connectionBreadcrumbs (the connection's life on the crash-report trail)
  voice/          # Dictation hook over the OS speech engines
  observability/  # Sentry crash reporting - the only module allowed to import the SDK, plus the
                  #   pure event/breadcrumb scrubber, reportContext (screen and lens tags, the
                  #   relay_dial_id tag, the app's breadcrumb trails) and reportVocabulary
                  #   (their closed sets and the dial id's format); see
                  #   crash-reporting-scope.md
  lib/            # Shared pure utilities (crypto polyfills)
tests/unit/       # vitest
tests/components/ # Jest + RNTL
tests/helpers/    # Shared cross-tier test utilities (async waitUntil / flushMicrotasks)
tests/web/        # Playwright via react-native-web (later)
.maestro/         # Maestro E2E flows (smoke unpaired; paired/ needs scripts/stubDesktopPeer.mjs)
scripts/          # bash-guard.js, dev.mjs, stubDesktopPeer.mjs, buildXtermHtml.mjs
                  #   (assembles xterm.html from the page fragments in xterm-page/),
                  #   xterm-page/ (the WebView glue as plain browser .js modules,
                  #   concatenated into one IIFE - shared top-level state, no imports),
                  #   captureClaudeFrames.mjs + buildTerminalFixture.mjs (record real Claude
                  #   Code PTY output narrow, widen its settled frame to the mock's 210x48
                  #   grid with terminalFrame.mjs - the desktop demo's physical-row
                  #   serializer and fill-never-letterbox rules, ported - and pack it into
                  #   src/devsupport/claudeCapture.ts; dev utilities, not run in CI),
                  #   storeScreenshots.mjs, syncBranding.mjs (npm run sync:branding pulls the
                  #   brand rasters, the Board tab glyph, the activity marks and the
                  #   priority meter's numbers out of @kangentic/branding; --check gates
                  #   drift in CI),
                  #   cmakeStaging.mjs (npm run clean:staging prunes CMake staging trees whose
                  #   checkout is gone; --verify proves the object-path flag reached CMake),
                  #   build-review-pack.mjs (gathers the /code-review diff once into a
                  #   pack in the session scratchpad that every finder reads instead of
                  #   re-gathering, and prints the correctness shards; kept in step with
                  #   the desktop repo's copy, and its header carries the divergence list
                  #   that the code-review skill owns),
                  #   review-verdict.mjs (computes the pass's Ready or Blocked verdict and
                  #   the commit ledger from its findings JSON), lib/is-entrypoint.mjs
                  #   (the real-path "run as a CLI?" guard review-verdict.mjs imports)
                  #   + repo scripts
```

See `CLAUDE.md`'s Project Structure section; the tree there and this one move together.

## Build System

- **Continuous Native Generation (CNG):** native configuration flows through `app.config.ts` and
  Expo config plugins under `plugins/`. `ios/` and `android/` are prebuild artifacts, gitignored,
  and regenerated by `npx expo prebuild`; see `.claude/rules/expo-cng.md`.
- **Development builds** (`expo-dev-client`) from day one: Expo Go cannot run this app, since
  `expo-secure-store`, `expo-camera`, and (later) Notifee are all custom native modules.
- **Where builds run:** on GitHub Actions, with Gradle, on free runners. See CI builds below.
  EAS cloud builds still work and still cost one of the 15 free Android builds per month, so
  they are a fallback rather than the path.
- **EAS profiles:** `development` (dev-client, for local iteration), `preview` (internal
  distribution of a dev-signed build, not a Play track), `e2e` (release-shaped APK with
  `EXPO_PUBLIC_KANGENTIC_E2E=1`, the binary the Maestro paired suite runs against),
  `production` (store release; the Play internal track is reached by this profile plus
  `submit.production.android`, and it no longer auto-increments the version, see Android release
  and Google Play Console).

  `eas.json` stays the source of truth for these even though CI builds with Gradle:
  `scripts/easProfile.mjs` resolves a profile (following `extends`) and the workflow reads the
  `env` block and `android.buildType` from it. `tests/unit/buildWorkflow.test.ts` fails if the
  workflow's profile list and `eas.json` ever drift apart.

  | Profile | Artifact | Gradle task |
  |---|---|---|
  | `development` | APK (debug, dev client) | `:app:assembleDebug` |
  | `preview` | APK (release) | `:app:assembleRelease` |
  | `e2e` | APK (release) | `:app:assembleRelease` |
  | `production` | AAB (release) | `:app:bundleRelease` |

  Convenience scripts `npm run build:dev` / `build:preview` / `build:prod` still wrap
  `eas build --profile <profile> --platform android`, which is a **cloud** build and spends
  quota. Prefer the workflow.
- **R8 (minification and resource shrinking)** is on for the **release** variant, which the table
  above shows is `preview`, `e2e`, and `production` alike - only `development` is debug. One
  caveat on that mapping: `build-android.yml` also falls back to the debug variant for ANY profile
  when `ANDROID_KEYSTORE_BASE64` is absent, so a keystore-less run of `preview` or `production`
  produces an unminified artifact and no `mapping.txt`. That is the pre-existing degradation the
  release skill's preflight exists to catch. `e2e.yml` has no such fallback - it hard-fails
  without a keystore - so the PR gate is always the minified build. It is
  switched on by `enableMinifyInReleaseBuilds` and `enableShrinkResourcesInReleaseBuilds` in
  `app.config.ts`'s `expo-build-properties` block. Those are **gradle properties**: prebuild writes
  them to `android/gradle.properties`, and the generated release block reads them through
  `findProperty`, so `minifyEnabled true` never appears literally in `build.gradle`. Check
  `gradle.properties` when verifying, not `build.gradle`. `ci.yml` asserts both on every PR.

  Two consequences worth knowing before you debug something:

  1. **`e2e.yml` builds a minified APK on every PR that actually runs it**, so the Maestro suites
     are the gate that catches a class R8 stripped. (The build is skipped, not weakened, on a draft
     PR or a diff that touches no app code - `e2e.yml`'s `changes` job reports `draft` or
     `no-app-change`.) That is the reason minification is not restricted to
     `production`. It also means a stripping bug reddens a required check while looking exactly
     like an app bug - **suspect R8 first**, and fix it with `extraProguardRules` (which appends to
     the generated `proguard-rules.pro`) rather than by turning minification back off. React
     Native, Notifee, Reanimated, Worklets, and the Expo modules all ship their own consumer rules,
     so the repo deliberately carries no keep rules of its own until something proves it needs one.
  2. **Resource shrinking has no escape hatch through `expo-build-properties`.** Code stripping is
     fixed with an `extraProguardRules` string; a wrongly-dropped *resource* needs
     `res/raw/keep.xml`, which the plugin has no option for, so that fix would mean writing a
     config plugin. Two resources are named by string rather than by reference:

     | Resource | Named by | Anchored? |
     |---|---|---|
     | `notification_icon` drawable | `src/notifications/channels.ts` (Notifee ignores the manifest meta-data, so every `displayNotification` sets it explicitly) | **Yes.** The `expo-notifications` plugin block also emits a manifest `meta-data` entry pointing at it, and manifest-referenced resources are never shrunk |
     | `xterm.html` | `src/components/terminal/TerminalPane.tsx`'s `require('../../terminal/xterm.html')`, resolved through `Asset.fromModule` | **Not in the resource graph**, but its survival is now asserted on every build that runs the shrinker. Metro files every non-drawable asset under `res/raw` (`.html` is not in `@react-native/assets-registry`'s `drawableFileTypes`), and the name is resolved from the JS bundle at runtime, which the shrinker never scans |

     **Neither risk is caught by the Maestro flows.** No flow displays a notification, and none
     asserts WebView *content* - `.maestro/paired/session-mode-toggle.yaml`'s header says so
     outright ("WebView content is never asserted - only RN-side testIDs"). The RN-side chrome
     around the WebView stays visible whether or not the HTML loaded, so a dropped `xterm.html`
     would render the Terminal pane - the **default** view of the session screen - blank while
     every check stayed green.

     So the artifact is checked directly instead.
     **`.github/scripts/verify-android-assets.sh`** fails the build unless the artifact still
     carries an html resource the size of `src/terminal/xterm.html`. It runs unconditionally in
     `e2e.yml` (that job always builds a signed release APK, and fails outright without a
     keystore) and on **release variants only** in `build-android.yml`, which falls back to
     `assembleDebug` for any profile when no keystore is configured - a debug build runs no
     shrinker, so there is nothing there to guard. Note the limit at the far end too: on the
     `production` path this proves the **AAB CI produced**, not the split APK a device installs,
     because Play re-runs its own resource optimization at split time, after every check here.
     It matches on **size, not path**, and that is load bearing:
     `optimizeReleaseResources` renames resource files, so the shipped entry is
     `res/JU.html` rather than `res/raw/xterm.html` (measured on run 30506459459, byte for byte
     the 956707 of the source). A path check would go red on a *correct* build. It reads the
     expected size from the source file, so regenerating the page with
     `node scripts/buildXtermHtml.mjs` needs no change here.

     That covers the resource being PRESENT, which is the silent half. It does not prove the
     WebView renders, so a hand check on a `preview` build is still what proves the pane works
     end to end - and `notification_icon` has no equivalent artifact check, since a drawable that
     survives shrinking can still be the wrong one. If either breaks, the fix is a config plugin
     writing `res/raw/keep.xml`
     (`<resources xmlns:tools="http://schemas.android.com/tools" tools:keep="@raw/*"/>`), or
     turning `enableShrinkResourcesInReleaseBuilds` back off - minification, which is what Play's
     optimization rating mostly reads and what the `mapping.txt` work exists for, is independent
     of it.
  3. **R8 also OPTIMIZES, since task #102 (Play's 0.8.1 advisory).** Minify and shrink were on,
     but the SDK 57 template's release block reads
     `getDefaultProguardFile("proguard-android.txt")`, and that preset carries `-dontoptimize`.
     ProGuard options are global, so R8 shrank and obfuscated but never inlined, merged classes or
     removed dead branches, and Play flagged release 14 with "Optimization isn't enabled" and
     "Optimized resource shrinking isn't enabled". A config plugin swapped the preset for
     `proguard-android-optimize.txt` and set AGP 8.12's `android.r8.optimizedResourceShrinking`
     opt-in, until the SDK 58 upgrade (task #140) deleted it: that template names the optimize
     preset and AGP 9 turns the property on by default. **Nothing at prebuild time can see a
     library's consumer rules**, and any one of them can switch optimization off for the whole app
     with its own `-dontoptimize`, so `.github/scripts/verify-r8-optimization.sh` reads the merged
     `configuration.txt` R8 actually ran with. It fails on a live `-dontoptimize` from ANY rule file
     and names that file. It runs in `e2e.yml` and on release variants in `build-android.yml`.
     Measured on the production AAB
     (run 37517370295 against vc14's run 37180001044):

     | | vc14 (Play) | R8 optimized |
     |---|---|---|
     | dex | 20.20 MB, 3 files | 13.00 MB, 2 files |
     | resource files / `resources.pb` | 979 / 2.36 MB | 765 / 1.70 MB |
     | AAB | 92.18 MB | 86.81 MB |

     The AAB row also carries the dependency refresh's native-library changes (5.5 MB of `lib/`
     across four ABIs, mostly the dropped LaTeX renderer). The dex and resource rows are R8's: on
     local x86_64 builds whose JS bundles hash identically, the plugin alone took dex from 21.32
     to 13.63 MB and removed 214 resource files. Optimized resource shrinking puts resources into
     the code reference graph, which is the risk the table above names, and `xterm.html` survives
     it (`verify-android-assets.sh` passes on both artifacts), as do `notification_icon`, the
     splash and launcher art, and every Firebase string (and the splash was checked drawing on a
     Pixel 11 Pro). **R8 looks to be off the production build's critical path, read from task
     ordering rather than timed**: the plain console prints when a task starts, never how long it
     ran, so no R8 duration exists in the log. What it does show is R8's task line at 19:25, the
     native compiles running until 19:45, and `packageReleaseBundle` starting seconds after
     `extractReleaseNativeSymbolTables`, so in that run the native chain, not R8, gated the
     bundle. The plugin was deleted at the Expo SDK 58 upgrade (task #140), whose template reads
     the optimize preset, on AGP 9, which needs no property.
  4. **AGP 9 needs strict keep rules OFF, or a release build dies at launch.** AGP 9.0 flipped
     `android.r8.strictFullModeForKeepRules` to true, so `-keep class A` stopped implying
     `-keep class A { <init>(); }`. Measured on the first SDK 58 release build (task #140,
     `kangentic_profile`): `room-runtime` 2.5.0's `-keep class * extends androidx.room.RoomDatabase`
     left `WorkDatabase_Impl` with no constructor in `mapping.txt`, and the app died in
     `androidx.startup.InitializationProvider` with *"Failed to create an instance of class
     androidx.work.impl.WorkDatabase"*, before any JS and so before Sentry. **The build, CI,
     `verify-r8-optimization.sh` and `verify:staging` were all green.** Only launching it showed
     it, and it read as a hang, because `am start -W` waits behind the crash dialog.
     `ArrayCreatingInputMerger`, `OverwritingInputMerger` and EventBus's `AndroidComponentsImpl`
     had lost theirs the same way, which would have failed later and silently, on background paths.
     So `plugins/withAndroidR8ImplicitConstructors.ts` restores the old meaning for the whole tree
     rather than listing rules, because a list has to be complete to be safe. All four
     constructors are back in `mapping.txt`, optimization still verifies, and it costs 30 KB (47.04
     to 47.07 MB, x86_64). `ci.yml` checks the property reached `gradle.properties`. These libraries
     are this old because of Notifee, so revisit it when Notifee goes, by turning it off and reading
     a launch and `mapping.txt`.

  `build-android.yml` uploads `mapping.txt` as its own run artifact (`mapping-<artifact-name>`)
  alongside the APK/AAB. That is the file Play Console accepts for manual deobfuscation, and the
  fallback if the Sentry upload below ever fails. The step is gated on the release variant and
  then set to **fail** when the file is missing, rather than shrugging it off: a debug build has
  no mapping legitimately, but a release build without one is a break worth reddening the job for.

  iOS has no counterpart to any of this and needs no equivalent switch: it ships compiled machine
  code, and the LLVM optimizer and linker dead-stripping already run under `-configuration Release`.
  Bitcode, the one historical knob, was removed by Apple in Xcode 14.
- **EAS Update** for JS-only OTA updates (free tier, 1,000 MAU) once the app ships.
  `expo-updates` is not installed yet, so the `channel` field on each profile is currently inert.

## CI builds (GitHub Actions)

The build and test workflows in `.github/workflows/` (alongside `cla.yml`, the CLA bot):

| Workflow | Trigger | Runner | What it does |
|---|---|---|---|
| `ci.yml` | every PR, push to `main` | `ubuntu-24.04` (`macos-15-intel` for the NSE crypto job) | lint (plus `sync:branding:check` for brand-asset drift), typecheck, the unit tier (unsharded) and the sharded component tier, native config, the NSE crypto swiftc check, and the release-counter preflight on PRs |
| `e2e.yml` (workflow name: `Emulator`) | every PR, push to `main` | `ubuntu-24.04` | builds the e2e APK, runs `.maestro/smoke.yaml` (the required gate) and `.maestro/paired` (advisory) on separate emulators |
| `build-android.yml` | `workflow_dispatch`, `v*` tags | `ubuntu-24.04` | signed APK/AAB, optional Play submit, then the Play listing screenshots after a full production release |
| `build-ios.yml` | `workflow_dispatch` | `xcode-27` for the two compile jobs, `macos-latest` for the TestFlight upload, `ubuntu-24.04` for the App Review stage | unsigned simulator compile check, or a signed `.ipa` with an optional TestFlight upload, or (`-f submit=appstore`) the upload plus the two App Store stages. `-f screenshots=true` instead captures the App Store 6.9-inch listing frames on a booted simulator (experimental, ~45 min per attempt) |
| `app-store-check.yml` | `workflow_dispatch` | `ubuntu-24.04` | read-only preflight for `submit=appstore` (`prepareAppStoreRelease.mjs --mode check`), including the listing screenshots against the committed frames; writes nothing |
| `store-listing.yml` | `workflow_dispatch` | `ubuntu-24.04` | the committed listing screenshots against both stores: `mode=check` reads only, `mode=sync` uploads behind each store's release environment. See "Getting the frames onto the listings" |
| `expo-drift.yml` | daily at 07:30 UTC, `workflow_dispatch` | `ubuntu-24.04` | `main` against Expo's LIVE SDK version list (`scripts/checkExpoDrift.mjs`); on drift it opens or rewrites one public issue labelled `expo-drift` and fails, and it closes the issue once `main` is current. See "Expo's live version list" |

**Every Linux job is pinned to `ubuntu-24.04`, never `ubuntu-latest`** (2026-10-19). GitHub moves
`ubuntu-latest` to Ubuntu 26.04 over several weeks from 2026-10-19 to 2026-11-19
([actions/runner-images#14748](https://github.com/actions/runner-images/issues/14748)), and while
that rolls out a release's build job and its E2E gate could each land on a different image with no
commit to show for it. `tests/unit/buildWorkflow.test.ts` fails on any Linux job that is not on the
pinned label. To move to a newer image: dispatch `e2e.yml` and `build-android.yml` once on a branch
that names it, and if both are green, change the label in every workflow and the test together.
The macOS jobs are not on one label. The two jobs in `build-ios.yml` that compile (`simulator` and
`device`) run on `xcode-27` and select a pinned Xcode point release, `IOS_XCODE_VERSION`, because
Apple's ITMS-90725 requires the iOS 27 SDK from April 2027 and the `macos-latest` image carries no
Xcode 27. See "The SDK comes with the runner image" in the iOS without a Mac section. Its TestFlight
upload job stays on `macos-latest`, because it compiles nothing. `NSE crypto (swiftc)` in `ci.yml`
runs on `macos-15-intel`: `macos-latest` is the arm64 pool, which GitHub flagged as capacity
constrained, and on 2026-11-17 that job was cancelled twice with no runner ("not acquired by Runner
of type hosted even after multiple attempts"). It compiles plain Swift with `swiftc`, so the CPU
changes nothing it proves. It stays off `xcode-27`, which has no Intel image: it uploads nothing,
so 90725 does not reach it.

### What each check on a PR means

A PR to `main` reports **15 check runs**, of which **9 are required**. GitHub prints a
"Required" badge on those and nothing on the rest, so the badge is the authority; this table is
what each one actually proves and roughly what it costs. Durations are measured, not estimated.

**Treat the count below as a snapshot, not a contract.** It has been wrong three times in a single
day: twice from renames, and once when `Release counters (stores)` was promoted to
required while an unrelated PR was in flight. `gh api repos/Kangentic/mobile/branches/main/protection/required_status_checks --jq '.contexts'`
is the only authority, which is why `/pull-request` reads it rather than trusting a list.

**The 9 required checks** (these, and only these, block a merge):

| Check | Workflow | What a green result proves | Typical |
|---|---|---|---|
| `Lint (ESLint)` | `ci.yml` | `eslint . --max-warnings 0`, plus `sync:branding:check` for brand-asset drift | 29s |
| `Type check (tsc)` | `ci.yml` | `tsc --noEmit`, behind the `checkInstallDrift.mjs` guard | 22s |
| `Unit Tests (Vitest)` | `ci.yml` | Runs the whole unit tier. Unsharded, so this job is both the work and the required check | 30s |
| `Component Tests (Jest)` | `ci.yml` | A thin gate: every `Component Tests (n/2)` shard passed, on **both** platforms | 2s |
| `Native config (prebuild)` | `ci.yml` | `expo install --check` **offline** (the lockfile against the installed SDK's own `bundledNativeModules.json`, so Expo moving its list on its server cannot redden it; see "Expo's live version list"), prebuild for iOS **and** Android, the Sentry plugin actually wiring itself in (including the Android Gradle Plugin that uploads the R8 mapping, and both generated `sentry.properties` files pinning `defaults.org=kangentic` / `defaults.project=mobile`, since a stale slug 404s the upload during a real release), R8 minification and resource shrinking being enabled, the E2E-only manifest carve-outs landing, the CMake staging block reaching `settings.gradle` and not stacking on a repeat prebuild, the Notification Service Extension target being injected exactly once with its sources and `NSExtensionPointIdentifier`, the app entitlements carrying the shared Keychain group with the application-identifier group **first**, and `android`/`ios` staying untracked | 25-33s |
| `NSE crypto (swiftc)` | `ci.yml` | Compiles the extension's Swift crypto on a macOS runner (the Intel pool, `macos-15-intel`, because the arm64 `macos-latest` pool left it without a runner and cancelled it on 2026-11-17) and opens push envelopes sealed by `@kangentic/protocol`'s own `sealPushEnvelope`, including the published HChaCha20 vector and the tamper / wrong-key / wrong-AAD / stale rejections. The only gate that proves the Swift XChaCha20-Poly1305 is *correct* rather than merely compiling | ~1-2 min |
| `Release counters (stores)` | `ci.yml` | The hand-managed `versionCode` and `buildNumber` have not been reused. Runs on `pull_request` only | ~15s |
| `E2E Tests (Maestro)` | `e2e.yml` | A thin gate: `E2E Tests (Smoke)` passed, **or** the suites were legitimately skipped (`no-app-change` or `draft`) and it says which | 3s |
| `cla` | `cla.yml` | The contributor has signed the CLA | 7s |

**The other 6 are not required, and that is deliberate.** They fall into two groups:

| Check | Workflow | Why it is not required | Typical |
|---|---|---|---|
| `Component Tests (1/2)`, `(2/2)` | `ci.yml` | Shards. An implementation detail behind the `Component Tests (Jest)` gate, so shard counts can be retuned without touching branch protection | 52-63s each |
| `Changes` | `e2e.yml` | Intermediate. It only classifies the diff. Note the gate now **fails closed** if this job does not succeed, so it cannot silently wave a PR through | 5s |
| `Build (APK)` | `e2e.yml` | Intermediate. Its failure reaches you as a red `E2E Tests (Maestro)`, because a skipped suite is not a pass | 6 to 9m |
| `E2E Tests (Smoke)` | `e2e.yml` | Intermediate. This is the suite the required gate reads | ~2m |
| `E2E Tests (Paired)` | `e2e.yml` | **Advisory**, and the only one here that is a real signal rather than plumbing. See below | ~9m |

Two consequences worth internalising:

- **A green `E2E Tests (Maestro)` means smoke coverage, not the paired suite.** Read `E2E Tests (Paired)`
  separately, every time. `/pull-request` reports it explicitly for this reason.
- **The required gate clears well before the workflow finishes.** Measured on PR #28: the seven
  required checks were green at 04:06:15 while `E2E Tests (Paired)` ran until 04:12:40. Waiting on
  the whole check list costs about six minutes of nothing, which is why `/pull-request` watches
  with `gh pr checks --required`.

**Naming convention, matching the kangentic desktop repo.** A workflow `name` is short Title Case
(`CI`, `Emulator`, `Build iOS`). Every job carries a lowercase key to reference plus an explicit
Title Case `name` with a parenthetical naming the tool or target (`Lint (ESLint)`,
`Device (signed .ipa)`, `Submit (Google Play)`); a matrix job interpolates its dimension
(`Build (${{ matrix.profile }})`). Without a `name` the Actions UI shows the raw key, which reads
like an internal detail.

**Every job is `<Subject> (<qualifier>)`, and the qualifier is written the way the thing it names
is normally written:**

| The qualifier is | Written as | Examples |
|---|---|---|
| A **tool** | Its own name, whatever case that is | `Lint (ESLint)`, `Type check (tsc)`, `Unit Tests (Vitest)`, `Native config (prebuild)`, `E2E Tests (Maestro)` |
| A **shard** | `n/m` | `Component Tests (1/2)`, `(2/2)` |
| Anything else | Sentence case prose | `E2E Tests (Smoke)`, `E2E Tests (Paired)`, `Release counters (stores)` |

`tsc` is lowercase because that is the binary's name, not because it is a lesser kind of job.
**A slug is never a qualifier:** `E2E Tests (smoke)` was `e2e.yml`'s matrix key leaking into the
checks list, and it read as a typo next to the capitalised gate it belongs to. The matrix now
carries a separate `label:` for display, so the artifact name can stay a slug while the check name
is prose.

**What the name deliberately does not encode: whether a row is a worker or the gate above it.**
Two attempts at that are recorded here so a third does not get made. The desktop repo does it by
case (`Unit Test (1/3)` for a shard against `Unit tests (Vitest)` for its gate); mobile then tried
lowercase suite names. Both spend a casing distinction on saying something GitHub's own "Required"
badge already says, in a column too narrow for one capital letter to survive a skim, and mobile had
already drifted off the desktop convention once, silently. `1/2` is self-evidently a piece of
something; the badge says the rest. It is the same argument `e2e.yml` uses for not writing
"advisory" into the paired job's name.

The E2E workflow is named `Emulator`, not `E2E`, for the same reason: GitHub renders a check as
`<workflow> / <job>`, so `E2E` plus `E2E Tests (Maestro)` would have stuttered. A workflow name is
not a protection context, so it was the free half of that pair to change.

**A stacked PR gets no CI.** `ci.yml` and `e2e.yml` both filter `pull_request` to
`branches: [main]`, so a PR whose base is another feature branch runs only the CLA check and reports
"all checks passed" having tested nothing. That is a trap, because a stacked PR is otherwise the right
shape for dependent work: it keeps the diff to just the new commits and GitHub retargets it to `main`
automatically when the parent merges. Two ways through it, and the second is better:

- Retarget to `main`. CI runs, but the diff swallows the parent branch's commits, which makes review
  harder for exactly the change that needed stacking.
- **Dispatch the gate directly at the branch:** `gh workflow run ci.yml --ref <branch>`. Both
  workflows accept `workflow_dispatch`, so this runs every job against the branch with no retargeting
  and no diff noise. Link the run from the PR so a reviewer can see the gate was actually exercised.

**A job name in `ci.yml` or `e2e.yml` is a branch-protection status-check context**, so renaming one
there silently breaks the gate on `main` until protection is updated in the same change. The build
workflows are free to rename because neither is a required check. Two further notes: the Actions
sidebar shows the workflow `name` from the **default branch**, so a rename appears stale until it
lands on `main`; and a `run` step with no `name` renders as its whole shell command, so name any step
whose script is longer than a line.

**The gate and the release are separate concerns by design.** `ci.yml` and `e2e.yml` gate every PR,
so `main` is always stable. `build-android.yml` and `build-ios.yml` are dispatch or tag triggered
only, so a release can be cut from `main` whenever wanted without waiting on E2E timing, and a
build workflow never blocks a PR. Do not add a build workflow to the required checks: it would
deadlock every PR on a check that never runs.

**A PR that cannot change the APK skips the E2E build.** `e2e.yml`'s `changes` job classifies the
diff and the expensive jobs are conditional on it. Skippable: markdown anywhere, `docs/`,
`.claude/`, **`tests/`**, `LICENSE`, `CLA.md`. It reports as `skip-reason=no-app-change`.

`tests/` is on that list because nothing under it ships in the binary, so a tests-only diff
produces a byte-identical APK and the suites could only re-confirm the previous run. The unit and
component tiers still run on it, since `ci.yml` has no path filter at all.

This is deliberately not `paths-ignore` on the trigger: `E2E Tests (Maestro)` is a required check,
and a workflow skipped by `paths-ignore` never reports its checks, so branch protection would wait
forever and the PR could never merge. The workflow always runs, the costly jobs are skipped, and
the gate treats a skipped suite as a pass. The fail-safe direction is to run: anything the
classifier cannot confidently place on that list builds. Changes under `.github/` always run,
because a workflow change must be exercised.

**That list is a fail-open surface**, so it is guarded. Everything on it means E2E does not run
while the required check reports green, so a careless addition would silently stop testing real app
changes rather than break anything visibly. `tests/unit/e2eGate.test.ts` extracts the pattern from
the workflow and runs it through the same `grep -qvE` the job uses, over 17 representative diffs.

**Two known costs, not yet paid down.** `e2e.yml` has its own build job that overlaps with
`build-android.yml`. `setup-gradle` scopes its cache per workflow, so the two do not share a warm
Gradle cache and the E2E build pays a cold one. Consolidating them behind `workflow_call` would fix
it; that was deferred so a change to the E2E path could not break the release path, and the hazard
to watch when doing it is the reusable workflow's concurrency group colliding with a direct
dispatch. (`profile=all` used to be the second entry here, "implemented but unmeasured"; it was
removed 2026-08-26 without ever being run - it could not submit, and its one-element matrix
wrapped every real build in a misleading "Matrix:" group in the Actions UI. Building several
profiles is now several dispatches, which the per-profile concurrency group already supports.)

### What is pinned, and what is deliberately not

A required status check can be reddened by a release in somebody else's repository, with no commit
here. `E2E Tests (Maestro)` depends on three such moving parts, and they are treated differently on
purpose.

- **The Maestro CLI is pinned.** `curl -Ls https://get.maestro.mobile.dev` installs
  `releases/latest` unless `MAESTRO_VERSION` is set, so every run used to install whatever shipped
  that morning - currently 2.12.1. It is now a workflow-level `env:` in `e2e.yml`, read by both
  emulator jobs, and repeated in `build-ios.yml`, which runs the same `.maestro/smoke.yaml` on a
  macOS runner. In `e2e.yml` only, a `Report the Maestro version` step **asserts** the installed
  version equals the pin rather than printing it for a human who is not reading. `build-ios.yml`
  has no such guard and only prints, so an installer change would go unnoticed on that path until
  a flow behaved oddly. Maestro is the thing whose behaviour
  against these specific flows can change under you, which is what earns it a pin.
- **The relay is pinned to a SHA**, for the same reason, one repository over.
- **`reactivecircus/android-emulator-runner@v2` is deliberately left floating.** Its surface is
  "boot an emulator and run a script", which is stable in a way a test runner's flow semantics are
  not, and pinning it to a SHA buys a maintenance chore against a risk that has not materialised.
  This is a judgement, not an oversight; revisit it if that action ever breaks a run.

`tests/unit/ciSafeMaestroFlows.test.ts` holds the pin in place: the value exists and is a bare
`x.y.z` (a `cli-` prefixed one would 404 at install time), no job shadows it with its own `env:`,
`build-ios.yml` agrees, and **the local recipe in `.claude/rules/e2e-maestro-runs.md` names the same
version**. That last one matters as much as the pin itself. Pinning CI alone just moves the problem:
a developer on a newer CLI writes a flow that passes locally and fails the gate, with nothing in
either place explaining why.

#### Expo's live version list (`expo-drift.yml`)

`npx expo install --check` compares the installed versions with the ones Expo expects for the SDK,
and Expo changes that list on its own server with no commit here. Between 2026-07-25 and 2026-11-28
it did so 22 times, about once every six days. While `Native config (prebuild)` ran the check
online, each move turned an unrelated pull request red, where it read as "my branch broke the
build". Twice `main` sat red for four to five days, because a red check on `main` notifies nobody.

So the check is split in two:

- **On every pull request, offline.** `ci.yml`'s "Check for dependency drift" step sets
  `EXPO_OFFLINE` on that step alone, never on the job, whose prebuild steps must stay online. The
  CLI then reads only the installed SDK's `expo/bundledNativeModules.json`, so the result depends
  on the lockfile alone. That list holds every `expo-*` package plus `react`, `react-dom`,
  `react-native` and `jest-expo`. What a pull request no longer checks is the versions endpoint's
  entries: `expo` itself, `typescript`, `jest`, `@types/react` and `@types/jest`.
- **Daily, online, against `main`.** `.github/workflows/expo-drift.yml` runs
  `scripts/checkExpoDrift.mjs` at 07:30 UTC. On drift it opens one public issue labelled
  `expo-drift`, or rewrites the open one's body, and fails. That failed scheduled run is the
  notification, and GitHub sends it to whoever last edited the cron line. Once `main` is current, the
  next run closes the issue. A run that cannot reach Expo fails without touching the issue, because
  the CLI then falls back to the local list and says so only on stderr. Only a run on `main` writes
  the issue; a dispatch on another branch reports to the job summary.

What was proven, and how (measured on 2026-11-28, on a fresh `npm ci` of `main` at 79c362b, the day
Expo moved SDK 58 to `expo` ~58.1.0):

| Check on that tree | Exit |
|---|---|
| Online | 1, with six packages behind |
| Offline | 0 |
| Offline, after `npm install expo-router@57 --no-save` | 1, naming `expo-router` |
| Offline, after `npm ci` restored it | 0 |

**The fix the issue names is `scripts/fixExpoDrift.mjs`.** It does four things, in order:

1. `npx expo install --fix`. Two rounds is normal, and the CLI runs the second itself.
2. A `git mv` for each `patches/<package>+<version>.patch` whose package moved.
3. A re-apply with `npx patch-package --error-on-fail`.
4. The online check.

It exits non-zero, naming the call sites to check, when a hunk no longer applies; that is the one step
a person must look at. Check each call site on its own: a patch can carry several fixes, and
upstream fixing one does not make the others obsolete.

Run it in a fresh worktree off `origin/main` with its own `npm ci`, outside the main checkout and
never at a drive root. Never run it in a task worktree. Its `node_modules` is normally a junction to
the main checkout's, so the installed versions it compares are someone else's, and the script
refuses a linked `node_modules`. A Gradle daemon there has also held a jar under `node_modules` and
failed the install with EBUSY.

```
git fetch origin
git worktree add --detach <a folder outside the main checkout> origin/main
cd <that folder>
npm ci
node scripts/fixExpoDrift.mjs
```

Commit the result as its own `chore(deps)` commit on its own branch, open a pull request, and remove
the worktree. Never fold it into a feature PR. A release PR is the one exception: `/release`'s
preflight runs the online check itself, as `scripts/checkExpoDrift.mjs` from a throwaway worktree
with `WRITE_ISSUE` unset (so it reports a run that could not reach Expo as `degraded` rather than
green, and writes no issue), and on drift takes the fix as its own commit in the release PR (the
maintainer's call on 2026-10-22).

**No auto-PR yet, and why.** A pull request opened with `GITHUB_TOKEN` triggers no `pull_request`
workflows, and `Release counters (stores)` is required and runs only on `pull_request`, so a bot PR
from the scheduled run could never go green. Extending `expo-drift.yml` to open the fix PR itself
needs a GitHub App or a personal access token as a repository secret, which only the owner can set
up. `tests/unit/buildWorkflow.test.ts` pins the workflow as it is today: a daily schedule, `contents:
read` plus `issues: write` and nothing else, no secret, no push, no pull request, and no
`EXPO_OFFLINE`.

#### Dependencies held past the Expo SDK mapping (`expo.install.exclude`)

`npx expo install --check` validates every package in `node_modules/expo/bundledNativeModules.json`
plus the SDK's `relatedPackages` (from `api.expo.dev/v2/versions/latest`). It gates the offline half
of that list on every pull request (`Native config (prebuild)`), and all of it daily on `main`
(`expo-drift.yml`, above). Listing a package in `package.json`'s `expo.install.exclude`
SILENCES both for it (`.claude/rules/expo-cng.md`), so each entry is a deliberate, vetted hold
and is recorded here with its reason. **`tests/unit/expoInstallExclude.test.ts` fails if an entry
has no row below or a row has no entry**, so an exclude cannot outlive its reason unnoticed.
`/upgrade-deps` reads this table and keeps it current: it flags a hold the mapping has caught up
with, and a move past the mapping lands only with its row ([dependency-upgrades.md](dependency-upgrades.md)).

SDK 58 (task #140) mapped `react-native-webview` 14.0.1, `react-native-screens` ~4.30.1 and
`react-native-safe-area-context` ~5.11.1, so those three holds came out and the versions moved
with the mapping. It mapped `react-native-reanimated` 4.7.1 as well, and that hold came out with
them, then came back one patch later: task #151 took 4.7.2 for an Android entering-animation fix.
Task #168 moved it one minor past the mapping to 4.8.0 for an Android launch crash fix that 4.7.2
lacks, together with `react-native-worklets` 0.14.0, because 4.8.x accepts only 0.14.x, and
task #190 took the 4.8.1 and 0.14.1 patches (their rows below). The next SDK maps the 4.8 and
0.14 lines: SDK 59's beta (59.0.1 on npm's `next` tag, its `bundledNativeModules.json` read
2026-12-14) maps `react-native-reanimated` 4.8.1, `react-native-worklets` 0.14.1 and
`react-native-gesture-handler` `~3.5.1` exactly, so that SDK should end those three holds. It
still maps `@sentry/react-native` `~8.28.1`, so that hold outlives it.
`react-native-get-random-values`, now `~2.1.0`, came out too: SDK 58 does not map it at all, so
its entry silenced nothing. `@shopify/flash-list`'s hold ended in task #168: SDK 58's `~2.3.2`
accepts the 2.3.3 it held, so it is an ordinary mapped `~2.3.2` dependency again. Its row had
said the app sets no `drawDistance`, which was wrong (`ConversationTab.tsx` sets one), so 2.3.3's
fix for blank rows at a small `drawDistance` (#2510) does reach the conversation feed: read from
the release notes, not measured. The rows below are
ahead of SDK 58's mapping on purpose: check each at the next SDK, and remove the entry in the same
change that vets the version it maps. "Measured" in the last column refers to the release-build
A/B under "Dependency refresh, 2026-10 (task #102)" below; everything else is read from the release
notes and source.

| Package | SDK 58 maps | Held at | Why | Verified by |
|---|---|---|---|---|
| `react-native-gesture-handler` | `~3.3.0` | `~3.5.2` | Upstream's compatibility table lists React Native 0.88 for 3.4.x and 3.5.x and stops at 0.87 for 3.3.x, and this app runs 0.88. 3.5.1 added two iOS-only fixes for the old-API pinch `TerminalPane` builds with `Gesture.Pinch()`: handlers are detached from views Fabric recycles and re-bound on mount (#4717), and callbacks from detached recognizers no longer crash (#4679). Both are read from the release notes and PR descriptions, not reproduced. 3.5.2 (task #196) only declares the Worklets C++ API target (#4761, #4765): worklets 0.14.1 ignores it and worklets 0.15.x does not compile without it, so this has to be in place before that move. **Corrected in task #196:** this row used to say the 3.4 and 3.5.0 Android fixes are on the paths the terminal pinch and list presses use. They are still in the source, but neither the app nor a dependency it renders uses a gesture-handler press or scroll component: #4589 covers only v3 detectors, #4548 only a gesture-handler `ScrollView`, and #4584 and #4637 cover cases this pinch is not expected to hit (read from source, inferred). If 3.5.2 misbehaves on a device, fall back to 3.5.1, then to the mapping, while worklets is on 0.14.x | `TerminalPane` and `SessionScreen.terminal-swap` suites (both mock the library, so they prove wiring only) and `npx expo install --check` at 3.5.2; the release build is in "Dependency upgrade, 2026-12-30 (task #196)". Owed: a device pinch, pan and fit check on iOS, on a TestFlight build, because the #4717 change is iOS-only and only a device can show it, and the iOS simulator compile of 3.5.2's podspec define |
| `react-native-reanimated` | `4.7.1` | `4.8.1` | One minor past the mapping, an exact pin, taken for an Android launch crash: 4.7.x parsed the system transition animation scale as a string while its native proxy installed, so a device that stores it as `1,0` could not start the app (#10816, fixed in 4.8.0 by #10824 and not in 4.7.2; read from `NativeProxy.kt` at both tags, not reproduced here; still in 4.8.1, read from `NativeProxy.kt` at that tag for task #190). 4.8.1 (task #190) moves an Android event's commit out of the event into the frame callback or a pre-draw listener, which fixes a crash or freeze for an event sent during a native-stack fragment transaction (#11314), and stops handing React Native's shadow node wrappers to the UI thread, a data race (#11464); both read from the release notes and PR text, not reproduced here. It leaves `mappers.native.ts`, `animationsManager.native.ts` and the static flags file untouched (the 4.8.0...4.8.1 compare). It keeps every 4.7.2 Android layout-animation fix that earned the previous hold (task #151). The one that mattered: an entering view stays visible when its only frame is dropped under reduced motion, which is the shape `ConnectionBanner`'s `FadeIn` has on the CI emulator (all three animation scales at 0). Whether that is what left the session swap veil invisible on paired E2E run 37559159800 is probable, not proven, so the veil still has no `entering` (`.claude/rules/motion-conventions.md`). 4.8.0 also stops re-arming the mapper loop every frame on native: a run is requested only when a mapper starts, an input changes or a props flush is queued (#11372, read from source, not measured here). Shared element transitions, on by default from 4.8.0, are turned off in `package.json` because nothing in the app has a `sharedTransitionTag` (`reanimatedStaticFlags.test.ts` pins both). 4.8.0 needs `react-native-screens` 4.27 or newer on Android (#11388); the app has ~4.31.0. Pairs with `react-native-worklets` 0.14.x (4.8.x accepts only 0.14.x, so 0.14.0 and 0.14.1 both pass its build-time check). If 4.8.1 misbehaves on a device, fall back to 4.8.0, then to 4.7.2 with worklets 0.13.1, not to the mapping | At 4.8.1 (task #190): the same five suites, `npx expo install --check`, `npm run verify:staging`, and an Android release build cold launch with `logcat -b crash` empty, with session open-and-pop cycles, a form sheet and the swap veil (see "Dependency upgrade, 2026-12-14 (task #190)"). Owed at 4.8.1: the iOS simulator compile. At 4.8.0: `ConnectionBanner`, `SessionSwapVeil`, session-swap, `AgentStatusIcon` and `SectionLandingPulse` suites, and a release build on the Android emulator (task #168): the flag reached every ABI's CMake arguments, a cold launch with `logcat -b crash` empty, five open-and-pop cycles of a session whose spinner turned with no blank pop (as on a 4.7.2 build in the same run), the swap veil showed and cleared, and retention settled (see "Dependency upgrade, 2026-11-30 (task #168)"). The banner is the app's only `entering`, and the demo's in-process desktop never degrades the channel, so it rests on its suite and on the paired E2E suite in CI, whose emulator runs with animation scales at 0. The iOS simulator compile is owed |
| `react-native-worklets` | `0.13.3` | `0.14.1` | `react-native-reanimated` 4.8.x, held for its Android launch crash fix, accepts only worklets 0.14.x, so this moves as its partner (task #168); 0.14.1 is that line's first patch (task #190). Its own gains, read from the release notes and source and not measured here. From 0.14.0: the UI runtime requests a native frame only when work is queued (#11372), and on Android the frame queue stays paused in a process with no Activity and no headless JS task, such as the killed-app push process (#11400). From 0.14.1: a rewritten UI scheduler that keeps job order, does not run a job inline inside an active drain and fixes a UI thread deadlock (#11439, #11552, #11589), a `requestAnimationFrame` frame that runs every callback and reports each error (#11546), and Legacy Eval worklet source maps that point to the original line in dev. Its Babel plugin now requires `@jridgewell/trace-mapping` and `@jridgewell/sourcemap-codec`, both already in the tree, and calls them only in non-release transforms. `expo-modules-core` 58.2.0 compiles its worklets adapter against these headers; the stable API header is unchanged from 0.13.1 through 0.14.1, and the public `WorkletRuntime` methods are unchanged. `WorkletRuntime::invoke` still catches a `jsi::JSError` only under `#ifndef NDEBUG` (read in the installed 0.14.1), so `/sentry`'s release-build reasoning holds. If it misbehaves, fall back to 0.14.0, or together with reanimated to 0.13.1 and 4.7.2 | At 0.14.1 (task #190): `backgroundPushTask.test.ts`, the `ConnectionBanner` suite for the Babel transform, and the Android release build with reanimated 4.8.1, which compiled `expo-modules-core`'s worklets adapter and launched with `logcat -b crash` empty (see "Dependency upgrade, 2026-12-14 (task #190)"). At 0.14.0: the same suite and the Android release build with reanimated 4.8.0 (task #168). Owed: the `build-ios.yml` simulator compile of the iOS adapter (0.14.1 also edits `IOSUIScheduler`), and a push to a killed Android app, the process shape #11400 changes |
| `react-native-svg` | `15.16.0` | `15.16.2` | Two patches past the mapping, and nothing in either reaches this app. 15.16.1: SwiftPM support and React Native 0.89 JNI calls, neither of which this app uses yet. 15.16.2 (task #168): TypeScript types for React Native's strict TypeScript API (a narrowed `SvgProps`), null-coalescing on two native-handle reads this app never calls, the Android touch sound moved into a platform file (this app attaches no press handler to any svg element), and two web-only fixes. No native or codegen change. Taken so the package reads latest | `npm run typecheck` (the narrowed `SvgProps` reaches lucide's icons), the component suites that render svg hosts, and a release build on the Android emulator where the status spinners, lucide icons, brandmark and a completed task's Summary drew (task #168) |
| `react-native-pager-view` | `9.0.7` | `10.0.4` | Android fixes the Board sits on, all still in the 10.0.4 source: a mostly vertical drag goes to the scrollview under the pager (#1218, which since 10.0.4 also ignores plain text views, #1248), `setPage` reaches pages added in the same commit (#1212), a swiped pager reports settling until it rests (#1201), pages added to an empty pager show (#1197). iOS fixes the Board reaches: the scroll delegate no longer re-adopts itself when the page count changes (#1147, a stack overflow on 10.0.0), a `setPage` sent mid-slide keeps its target (10.0.3), a page safe-area hang is fixed (#1237, in 10.0.2), and in 10.0.4 a slide survives the pager being resized (#1224) and the hosting controller no longer attaches inside view callbacks, a crash at mount (#1268). **10.0.4 also reports `onPageSelected` on Android when a fling or `setPage` starts, not when it settles (#1251)**, so `BoardScreen`'s `ColumnPager` calls `setPage` only when the pager is not already on, or heading to, that column: without that guard every swipe would replace its own fling with a new scroll (read from `ComposePagerView.kt`). Since 10.0.1 Android's `setPage` scrolls past every page between the current one and the target. One known limit, read from `ComposePagerView.kt`, inferred and not reproduced: Android forgets a `setPage` only once its scroll finishes, so a finger that catches a chip tap's slide leaves that command behind, and a column added or removed later can replay it and move the Board to the column tapped before. The next chip tap that lands clears it. Do not add a native-driven `onPageScroll` on this version (#1290, iOS). If 10.0.4 misbehaves on a device, fall back to 10.0.3 (the guard is correct there too), then to the mapping | The `BoardScreen` suite at 10.0.4, including a swipe that must call no `setPage` (seen failing without the guard) and chip taps that must; the release build is in "Dependency upgrade, 2026-12-30 (task #196)". The paired board-move flow in CI. Owed: Board swipes on iOS, on a TestFlight build, and the iOS simulator compile of 10.0.4. 10.0.3 has shipped to phones since v1.5.1, but no Board check on a phone is recorded for any 10.x |
| `@sentry/react-native` | `~8.28.1` | `~8.41.0` | 8.33 writes a fatal JS error to disk on Android before the process exits, where it was being lost (#6937), and stops importing expo-router's removed `router-store` module (#6923). 8.37 adds what the mapping lacks: an uncaught React 19 render error, which React reports straight to `ExceptionsManager` and so skips `ErrorUtils`, is now captured as a fatal through the global handler's path, `scrubEvent` included (#7043; a non-fatal call passes through, so a boundary-caught error is still reported once, read in the installed handler). It also pushes the JS scope's random trace id to the native scope after init, tracing off or not, and Metro now strips the web replay and feedback packages from native bundles. Privacy posture kept: three data-adding default integrations dropped, and the installed default list is pinned by `crashReporting.test.ts`, which 8.35, 8.36 and 8.37 leave unchanged. 8.37's `attachJsHangFlamegraph` and `metricKitHangReportingMode` are opt-in and unset. The two pushes it gained earlier, `uiProfilingIntegration` and `jsHangTrackingIntegration`, are opt-in and this app sets neither option, and 8.35's experimental `enableWatchdogTerminationsV2` and Android `enableUserInteractionBreadcrumbs` stay at their defaults. 8.30's `device.connection_effective_type` (4g, 5g) is covered by "connection type" in the privacy policy. 8.36 bundles sentry-android 8.64, which fixes a main-thread hang at start or foreground, and sentry-cocoa 9.35, which no longer crashes at SDK start on a corrupt stored report; 8.37 bundles sentry-android 8.66 and sentry-cocoa 9.36, which fixes an `EXC_GUARD` crash inside `SentrySDK.start` (all read from the release notes). 8.38 and 8.39 (task #190) add nothing this app needed and keep all of the above: they bring sentry-android 8.67 and sentry-cocoa 9.37, which keep the newest breadcrumbs when a scope holds more than `maxBreadcrumbs` (cocoa 9.36.1), an Android consumer R8 keep file for a before-destroy listener the module now registers by reflection on every launch, the Android Gradle plugin 6.28.0 that the Expo plugin injects, and upload scripts on both platforms that pick the CLI through a Node helper. They also add three optional npm packages (`sentry` 4.8.0, `@sentry/cli-sqlite-wasm`, `node-sqlite3-wasm`) that nothing uses unless `SENTRY_CLI_V4=1`, which this repo never sets. 8.38's `jsHangTrackingIntegration` on Android is experimental and stays unset. 8.38 also reorders linked native errors (the JS exception is now last) and moves Hermes `InternalBytecode.js` frames under `node_modules`, so existing issues may regroup once after the release ships: that is not a regression. 8.40 and 8.41 (task #196) add one more reason: a native Android crash on the Expo host handler path is now stored before the rethrow and reported as fatal (#7212, the fix for #7209; read in the installed handler, not observed on a delivered event). 8.40.0 also applies `ignoreErrors` to Android native events again (`src/observability/crashReporting.ts` has the limits). 8.41.0's Metro config wraps every `react-native-webview` import by default, which this app turns off with `includeWebViewTracing: false` because its one WebView is the terminal (`metroConfigWebView.test.ts`). They bring sentry-android 8.69.1, whose new `app.anr` breadcrumb on Android 17 and later is kept and disclosed (`.claude/rules/crash-reporting-scope.md`), sentry-cocoa 9.38.0, and the Android Gradle plugin 6.30.0, whose new WebView instrumentation sits under the tracing block the Expo plugin writes as disabled (read from source) | `crashReporting.test.ts` (the default list is unchanged), the scrubber, context, confinement and Metro config suites at 8.41.0; the release build is in "Dependency upgrade, 2026-12-30 (task #196)". Owed: the iOS simulator compile, and the crash-test readback on both platforms (`build-android.yml` and `build-ios.yml` with `crash_test=true`), which was never run at 8.39.0 either and is also the only run of the 6.30.0 Gradle plugin's mapping upload and the upload scripts. Until the Android readback shows #7212 working, relaunch once before calling a missing native crash a failure |

**Held at the mapping, deliberately:** `react` 19.3.0 (19.3.1 is out and `react-native`'s peer range
allows it, but `expo install --check` is a required gate and expects exactly 19.3.0, so it moves when
the SDK does), `typescript` 7 (typescript-eslint supports `<6.1`, on `latest` and on canary), and
ESLint 10 (not Expo-mapped, but `eslint-config-expo` brings two plugins that cap eslint at 9:
`eslint-plugin-react` 7.37.5 peers up to `^9.7` and calls `context.getFilename()`, which ESLint 10
removed, and `eslint-plugin-import` 2.32.0 peers up to `^9`). `@notifee/react-native`
stays on 9.1.8, the final release of an archived package, which `npm outdated` cannot show: swapping
it for a fork is a trust decision for a person.

**GitHub Actions are kept off Node 20**, which GitHub is already force-running on Node 24 and will
eventually remove. `actions/setup-java@v5` (since v6), `android-actions/setup-android@v4` and
`gradle/actions/setup-gradle@v5` were the last three declaring `node20`. Two notes on those bumps:

- **`setup-gradle` is on v5 and must not be bumped to v6 casually.** v6 extracted this action's
  caching into `gradle-actions-caching`, a proprietary component that is not open source and is
  governed by Gradle's commercial Terms of Use, which upgrading accepts on the project's behalf.
  This repository is AGPLv3 and dual-licensed, so that is a licensing decision for a human. v6 also
  removed configuration-cache support pending a reimplementation inside that same component.
- **`setup-android@v4` also changes the default cmdline-tools to 20.0**, which is a behaviour
  change and not just a runtime bump. It is the only one of the three on the critical path, so if
  `Build (APK)` breaks shortly after, pin `cmdline-tools-version` rather than reverting to a
  runtime that is going away. It built green first time on run 30401393044.

**The `setup-gradle` bump was predicted to cost a cold cache. It did not, and the way that was
established is the point.** The action version feeds the cache key, so the first build after the
bump was expected to miss outright:

| Gradle action | `Build (APK)` samples | Task reuse |
|---|---|---|
| v4 | 7m 23s | `1055 actionable tasks: 640 executed, 415 from cache` |
| v5 | 7m 52s, 8m 14s, 8m 19s, 8m 28s | `1055 actionable tasks: 640 executed, 415 from cache` |

**Cache invalidation is ruled out, by the task line and not by any duration.** Reuse is
byte-identical: the Gradle User Home entry resolved through a **restore key** rather than an exact
one, and every sub-cache (dependencies, transforms, kotlin-dsl, wrapper) hit outright. Whatever the
version bump did, it did not reach a task. That is the settled part, and it was settled by a number
nobody would have checked once the stopwatch already agreed with the prediction.

**The durations say nothing, and the way that became clear is the more useful lesson.** This
paragraph was rewritten three times as samples arrived, and each rewrite was confidently wrong in a
new direction. First a cold cache was predicted and the first slow run appeared to confirm it. Then
"no evidence it cost anything", which two more samples made too strong. Then an argument built on
three v5 runs clustering within 14 seconds, which read as real signal until a fourth landed at
7m 52s and widened the range to 36s, putting its low end 29 seconds from the v4 sample.

Four v5 samples spanning 36 seconds against one v4 sample is not a comparison. Do not build one out
of it, and note that the temptation each time came from having *just enough* data to see a shape.
The bump is not optional anyway: v4 declares a Node runtime that is being removed.

The reason this is written up at all: the duration alone would have "confirmed" the prediction. The
run WAS 65 seconds slower, a comment in `e2e.yml` said to expect exactly that, and stopping there
would have written "measured" over a guess. The number that settles it is one nobody would have
looked at once the stopwatch already agreed.

**One required check still runs on Node 20, and there is no upgrade for it.** `cla` uses
`contributor-assistant/github-action@v2.6.1`, which declares `node20`, and v2.6.1 is the latest
release.
It passes today because GitHub force-runs it on Node 24. Watch it: when Node 20 is removed for
real, the fix is a fork, a replacement action, or dropping the bot, and none of those is a
five-minute job to discover under time pressure.

**Concurrency cancels superseded PR runs, never runs on `main`.** Both workflows use
`cancel-in-progress: ${{ github.event_name == 'pull_request' }}` rather than a blanket `true`.
A cache is only shared with every branch once it has been written from the **default** branch, so
the push-to-`main` run is what fills both the Gradle build cache (`setup-gradle` restores
everywhere but saves only on the default branch, which is where `Build (APK)`'s "415 from cache"
comes from) and the `node_modules` cache. Under a blanket `true`, two merges landing close together
cancelled the first `main` run mid-build and the cache it was about to write never landed, so the
next PR paid for it. PR runs use `refs/pull/N/merge` and were never in the same concurrency group
as a `main` run, so nothing about PR cancellation changes.

**The critical path to a merge is ~9m30**, and only three jobs are on it. Measured end to end on
run 30397988677:

| Job | Window | Cost |
|---|---|---|
| `Changes` | 20:49:13 to 20:49:18 | 5s |
| `Build (APK)` | 20:49:20 to 20:56:43 | 7m 23s |
| `E2E Tests (Smoke)` | 20:56:51 to 20:58:36 | 1m 45s |
| `E2E Tests (Maestro)` (the gate) | 20:58:39 to 20:58:41 | 2s |

`E2E Tests (Paired)` runs alongside smoke and finishes at 21:05:43, six to seven minutes after the
gate is already green. It is not on this path, which is exactly why `/pull-request` does not wait
for it, and why optimising it buys no merge latency.

**Where `Build (APK)`'s 7m 23s goes** (same run; Gradle itself reported `BUILD SUCCESSFUL in 6m 5s`,
`1055 actionable tasks: 640 executed, 415 from cache`):

| Phase | Cost |
|---|---|
| Job setup, checkout, Node deps (cache hit), JDK, Android SDK, prebuild | ~1m 05 |
| `setup-gradle` (Gradle cache restore) | 26s |
| Gradle configure and dependency resolution | ~1m 01 |
| Metro bundle, `Android Bundled 86307ms index.js (4282 modules)` | 1m 26 |
| Third-party CMake (`expo-modules-core`, `reanimated`, `gesture-handler`) | overlaps the above, tails ~1m 35 past it |
| `:app:buildCMakeRelWithDebInfo[x86_64]` | 1m 45 |
| `mergeReleaseNativeLibs` through `packageRelease` | 13s |

**Read that table as a graph, not a list.** An earlier version of it summed the phases and made
Metro look like the largest, at "~3m10". It is not: Metro runs *concurrently* with the third-party
CMake builds under `--parallel`, and the 3m10 was the two of them wall-clocked together. **Native
C++ compilation is the long pole**, roughly 3m20 of a 6m05 Gradle build once the dependency
modules and `:app:` are counted together. That matters because it changes where a speedup would
have to come from: not from Metro, and not from anything Gradle's own build cache can reach, since
external native build tasks are not cacheable. ccache is the only lever, and see below for why it
has not been pulled.

**That table predates R8, and two later measurements matter more than any single phase in it.**

*R8 is real and it stays.* `:app:minifyReleaseWithR8` measured 137.3s to 169.2s across runs and is
absent entirely from every pre-R8 log, which matches the +167s step-level delta arrived at
independently (pre-R8 mean 405s over 3 runs against 572s over 2). AGP 8 fuses code and resource
shrinking into that one task, so no log can split them; the experiment that can was run, and
resource shrinking turned out to cost nothing measurable (see the R8 section above).

*CACHE HEALTH DOMINATES EVERYTHING ELSE, and it is measured, not inferred.* Two `Build (APK)` runs
of **identical configuration** on the same commit:

| Run | Gradle | Task reuse |
|---|---|---|
| 30514455368 | **12m 39s** | `1029 actionable tasks: 883 executed, 146 from cache` |
| 30517929707 | **7m 01s** | `1029 actionable tasks: 638 executed, 391 from cache` |

**5m 38s apart with nothing changed but how much of the cache survived.** So the first thing to
check when this job looks slow is the `from cache` count, not the diff. A run at 146 was read as an
R8 regression before anyone looked at that number.

Read that pair as cache WARMING, not as a scoreboard for any cleanup: 30514455368 is the run that
*wrote* main's cache, and 30517929707 restored what it wrote. Nothing in
`.github/workflows/cache-cleanup.yml` is claimed to have produced those 5m 38s. What that workflow
buys is **headroom**, and the case for it is a capacity argument rather than a stopwatch one: the
cap is 10 GB, usage measured 9.86 GB, eviction is by last access across every ref, 1.92 GB sat on
refs `main` can never read, and eviction was observed happening live (39 entries to 37 between two
reads minutes apart). Whether any given slow run was caused by that specific 1.92 GB is not
something these numbers can say.

It also means **any A/B on this job needs the `from cache` line quoted on both sides**, and ideally
a normalisation against `buildCMakeRelWithDebInfo` plus `minifyReleaseWithR8`: those are identical
work in every run and still spanned 174.5s to 252.3s across four builds of the same code, which is
the runner-to-runner noise floor a claimed saving has to clear.

**Where the emulator job's time goes**, measured on run 30397988677's `E2E Tests (Smoke)`. The job
is 1m 45s and the emulator step is 1m 30s of it:

| Phase | Cost |
|---|---|
| SDK component installs (build tools, emulator, system image) | 29s |
| AVD create | 1s |
| Emulator start to `Emulator booted.` | 33s |
| Unlock, ABI probe, APK install | 6s |
| The flow itself (`1/1 Flow Passed in 8s`) | 17s |
| Teardown | ~1s |

**The "20 seconds to shutdown gracefully" line is not a cost.** Teardown prints `Wait for emulator
(pid N) 20 seconds to shutdown gracefully before kill; you can set environment variable
ANDROID_EMULATOR_WAIT_TIME_BEFORE_KILL...`, which reads like 20 seconds spent politely closing an
emulator nobody will use again. It is a **ceiling**. The emulator exits well inside it and the wait
ends: `emu kill` to the last teardown line was **1.0s** on smoke (20:58:33.83 to 20:58:34.86) and
**0.9s** on paired (21:05:38.70 to 21:05:39.58). Setting that variable would save nothing and would
introduce a hard kill on a process mid-write. Do not.

Likewise `ERROR | Failed to find ColorBuffer: <n>` in the paired log is swiftshader bookkeeping
noise on a headless GPU, not a failure. It appeared three times in an 11/11 green run.

**Where `E2E Tests (Paired)`'s non-flow time goes** (8m 58s job, `11/11 Flows Passed in 5m 48s`):
SDK install 30s, emulator boot 33s, APK install 5s, relay plus stub plus pairing URI 2s, and the
**pairing bootstrap at 1m 12s** - of which a single `Input text ${PAIRING_URI}` command is **40.7s**
(20:58:53.19 to 20:59:33.90). Maestro types the URI a character at a time over its driver, and the
URI is a public key plus a token plus a relay address. It reproduced at **40.5s** on run
30401393044, so this is a property of the command rather than the bursty `launchApp` stall
described below, which is what a single sample could not have told you.

That 40.7s is **not being fixed**, deliberately. Every route to it is worse than 40 seconds on a job
that is advisory and off the critical path: the clipboard cannot be set from adb on API 29+ without
a foreground app; `adb shell input text` also types character by character and would need the URI's
`//` escaped; and the deep-link route needs OS routing of `kangentic-pair://`, which is a later
phase. What is left is changing the pairing ceremony itself, which is the security-critical path
this suite exists to prove.

**AVD snapshot caching was considered here and rejected on those numbers.** The obvious move is to
cache `~/.android/avd` so the emulator boots from a snapshot, and the intuition was that boot
dominates. It does not: boot is 32s, snapshot restore might take it to ~10s, so the ceiling is
about 20 seconds off a ten-minute gate. It also costs a duplicated `android-emulator-runner` block
and a cache step **on both emulator jobs**, and the SDK install is an equally large 32s that
snapshot caching does not touch at all. Not worth the moving parts. Revisit only if the emulator
jobs ever land on the critical path for a merge, which today only smoke does.

The **JS bundle is not cacheable** in any case: its input is the app's own source, which is what
changed on every PR by definition.

And **caching `android/app/.cxx` does not work.** This was tried and measured on 2026-07-28 rather
than argued about, so the numbers are the answer. (The path is still right for CI, which builds on
Linux. On a Windows machine that directory no longer exists: `withAndroidCmakeBuildStaging`
relocates it out of the checkout. Different problem, and the caching verdict below is about ninja
mtimes, not path length.)

| | CMake task |
|---|---|
| cache MISS (run 30387646820) | 2m 07s |
| cache HIT (run 30389177999) | 1m 48s |

A genuine hit on a 16 MB entry, keyed on native inputs only and restored after prebuild, bought
**~19 seconds** of a possible ~2 minutes. `Build (APK)`'s own run-to-run spread is 6m 03s to
8m 37s, so that saving is inside the noise.

The reason is timestamps. `expo prebuild` regenerates `android/` fresh on every run, ninja is
mtime-driven, and it rebuilt nearly everything despite having every object file already present.
The correctness worry that made this look risky (a stale `.so` reaching the APK the E2E suite then
certifies) never even got a chance to matter, because nothing was reused.

The fix that would work is content-addressed rather than timestamp-driven: ccache, via
`CMAKE_C_COMPILER_LAUNCHER`. Under CNG that needs a config plugin plus a Gradle property, which is
real machinery for ~2 minutes on a job that is not on a merge's critical path. Worth revisiting
only with the mtime trap understood as the thing to solve.

**The node_modules cache deliberately has no `restore-keys`.** A partial restore would be
discarded anyway: the install step runs whenever `cache-hit != 'true'`, and `npm ci` deletes
`node_modules` before installing. Adding fallback keys would cost a download and an extraction to
produce a tree that is immediately thrown away.

**The emulator uses the `default` system image, NOT `google_apis`, and that is load-bearing.**
With Play Services the smoke flow failed three runs out of four, and the failure looked exactly like
an app bug: `Assertion is false: id: home-tab is visible`, surviving even a 45-second
`extendedWaitUntil`. It was not an app bug. Diagnostics proved the app process was **alive** with
`MainActivity` both resumed and focused, no ANR, no exception from our package: it had simply not
rendered. Meanwhile `ActivityManager` was killing and restarting `settings.intelligence`, gms
services were failing to bind, and gms churn refilled a freshly cleared logcat buffer within
seconds, so the app's own launch window was never even captured.

**Play Services was starving the app.** On the `default` image the same commit renders in **7
seconds**, against 16s on a quiet gms image and never within 45s on the failing runs. App code was
byte-identical across all of them.

Two things follow. Do not "fix" a flaky Maestro run by extending timeouts before checking whether
the process is alive and what is focused: a starved emulator and a hung app produce an identical
assertion failure. And when a paired suite that exercises remote push eventually needs
`google_apis`, add it as a **separate matrix entry** rather than putting every flow back on the
image that caused this.

**Two E2E suites, two jobs, one required.** `e2e.yml`'s `maestro` job runs `.maestro/smoke.yaml`
against a fresh unpaired install (no relay, no pairing) and is what the required
`E2E Tests (Maestro)` check actually gates on. The separate `maestro-paired` job runs every flow
under `.maestro/paired/`: it checks out the public `Kangentic/relay` repo (pinned to a SHA), builds
and runs it on the runner, pairs the app to `scripts/stubDesktopPeer.mjs` over it - the same relay
and stub the local `dev:stub --pair` rig uses - and then runs the suite
(`.github/scripts/run-maestro-paired.sh`). The `usesCleartextTraffic` carve-out this depends on
(`app.config.ts`, gated on `EXPO_PUBLIC_KANGENTIC_E2E`) is on `main`.

`maestro-paired` is deliberately advisory: it reports its own check but is not read by the `e2e`
gate job, so a red run does not block a merge. A required check that cannot go green blocks every
merge, which is why only smoke was ever wired into the gate - and why the paired job stays outside
it until it has earned promotion.

**The promotion criteria, concretely.** "Green across several PRs" was too vague to act on, so:

1. **10 consecutive green `E2E Tests (Paired)` runs** across at least 5 distinct PRs. Consecutive
   means no red run in between, not 10 greens cherry-picked out of a longer history. The check was
   called `Maestro (paired)` before 2026-07-28, so a streak spanning that date shows under two
   names in the run history and is still one streak - the rename changed a display string, not the
   job, and does not reset the count.
2. **No re-runs among them.** A flow that passes on the second attempt is a flaky flow, and
   promoting a flaky suite to required is precisely the "cannot go green" hazard. A re-run resets
   the count to zero.
3. **No open `e2e-flow-doctor` verdict** against any of the paired flows.

Check the streak with `gh run list --workflow=e2e.yml --limit 30 --json conclusion,headBranch,url`
and read the `E2E Tests (Paired)` job on each, because the run-level conclusion also reflects the
required jobs.

On meeting all three, promotion is a small deliberate edit, and every piece of it is meant to be
noticed:

- Add `maestro-paired` to the `e2e` gate job's `needs:`.
- Fold `needs.maestro-paired.result` into the gate's pass condition, next to
  `needs.maestro.result`.
- Update the gate's coverage table so the paired row reads "yes" rather than "no".
- Delete the assertion in `tests/unit/ciSafeMaestroFlows.test.ts` that pins `maestro-paired` out
  of the gate. That test failing is the intended cost of promotion, not an obstacle to it.
- Extend `tests/unit/e2eGate.test.ts`'s cases to cover the new input.

The required check's **name never changes**, so `main`'s branch protection is untouched. That is
the whole reason the gate is a thin job rather than the suite itself.

**Why this is free.** The repository is public, so standard GitHub-hosted runners are unmetered
on Linux and macOS alike. The build runs `npx expo prebuild` then Gradle on the runner, so it
never touches EAS servers and spends no EAS cloud build credit. Linux also has no Windows
path-length limit, though that is no longer a reason to prefer CI: see "Local Android builds work
from any path".

**Triggering an Android build.** Actions -> Build Android -> Run workflow, or
`gh workflow run build-android.yml -f profile=preview`. Inputs:

| Input | Meaning |
|---|---|
| `profile` | An `eas.json` build profile. Decides the artifact type, the Gradle task, and the `env` block. One dispatch builds one profile; run several dispatches for several profiles. |
| `artifact` | `auto` follows the profile; override to force `apk` or `aab`. |
| `abis` | Comma-separated ABI override. Leave empty to use the per-profile default below. |
| `submit_track` | `none` (default) builds only. Any other value queues a Play upload behind an approval gate. |
| `rollout` | Empty (default) releases to everyone. A fraction such as `0.1` makes it a staged rollout; `alpha` and `beta` are refused without one. |
| `listing_images` | `auto` (default): after a full production release commits, put the committed `store/screenshots/android/` frames on the Play listing if it differs. `skip` leaves the listing alone. Ignored for any other track and for a staged rollout. |
| `crash_test` | `false` (default). `true` reveals the crash-reporting test rows; refused together with a `submit_track`. |

A `v*` tag build always produces a production AAB with every ABI.

The artifact lands on the run as `kangentic-<profile>-v<version>-vc<versionCode>-<sha>`, kept for
14 days. Version name, code, and the ABI set are printed in the run summary.

**Build speed: measured, and not where you would guess.** Three runs, all Android release APKs:

| Run | ABIs | Gradle cache | Gradle step | Total |
|---|---|---|---|---|
| cold, four ABIs | 4 | empty | 1665s | 29 min |
| warm, four ABIs | 4 | populated | 1011s | 19 min |
| warm, one ABI, `--parallel --build-cache` | 1 | populated | 695s | 13 min |

Two findings worth keeping, because both contradict the obvious guess:

- **The Gradle cache is worth about 11 minutes** (1665s to 1011s, a 39% cut). Native object files
  are not in `GRADLE_USER_HOME`, so it is tempting to assume the cache barely helps. Wrong: most of
  that first run was dependency resolution, the Gradle distribution, AGP artifacts, and Kotlin/Java
  compilation across the roughly 20 autolinked library modules.
- **Per-ABI native compilation is only about 105 seconds.** Dropping three of four ABIs saved 316s,
  not the 18 minutes a naive per-ABI estimate suggests. The ABI-independent portion is roughly
  590s and is the real bottleneck: JS bundling, resource processing, dexing, and module compilation.

So ABI reduction is worth having but is not the main lever, and a compiler cache (ccache) targets
the 105s rather than the 590s, which makes it much less valuable here than it first appears. The
levers that actually attack the 590s are the Gradle build cache (now enabled, effect not yet
measured on a second warm run) and potentially Gradle's configuration cache, which React Native
documents but which tends to break on AGP plus a nonstandard plugin set, so it is not enabled blind.

`scripts/androidAbis.mjs` gives each profile only the ABI its target actually runs, which is the
documented React Native approach (`-PreactNativeArchitectures`, see
https://reactnative.dev/docs/build-speed):

| Profile | Default ABIs | Why |
|---|---|---|
| `development`, `preview` | `arm64-v8a` | the maintainer's physical device |
| `e2e` | `x86_64` | the Android emulator's standard system images. An arm64-only APK will not install on it |
| `production`, `v*` tags | all four | Play serves real devices including 32-bit ARM and x86 Chromebooks, and an app bundle must carry every ABI for Play to split per device |

`.github/scripts/verify-android-abis.sh` then asserts the artifact carries exactly the ABIs that
were asked for, so neither a silently-dropped ABI nor a silently-ignored flag can pass.

Two more flags that cannot change the output, only the speed: `--parallel` (a React Native project
is many Gradle modules, one per autolinked library, so parallel project execution is a real win)
and `--build-cache` (`setup-gradle` caches `GRADLE_USER_HOME`, which includes the local build cache,
and Gradle keys entries on task inputs).

**Parallelism.** Selecting `all` fans the profiles out across runners rather than building them
back to back. A matrix over ABIs is deliberately **not** used: every parallel job would repeat the
whole ~590s ABI-independent portion, so with per-ABI cost at only ~105s it would trade a large
amount of duplicated work for very little wall clock. An app bundle must also be a single artifact
containing every ABI, so `production` could not be split that way regardless.

**Secrets.** All optional: the workflow degrades rather than failing when one is missing, so the
pipeline can be exercised before any of them exist. With no keystore it builds a debug-signed APK
smoke build and says so.

| Secret | Needed for | Source |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | a release-signed artifact | base64 of the upload keystore |
| `ANDROID_KEYSTORE_PASSWORD` | same | keystore credentials |
| `ANDROID_KEY_ALIAS` | same | `kangentic-upload` |
| `ANDROID_KEY_PASSWORD` | same | keystore credentials |
| `GOOGLE_SERVICES_JSON` | working remote push | base64 of the Firebase `google-services.json` |
| `PLAY_SERVICE_ACCOUNT_JSON` | submitting to Play | full JSON text of the `play-publisher` key |
| `IOS_DIST_CERT_BASE64` | a signed `.ipa` | base64 of the Apple Distribution `.p12` |
| `IOS_DIST_CERT_PASSWORD` | same | the `.p12` export password |
| `IOS_PROVISIONING_PROFILE_BASE64` | same | base64 of the App Store `.mobileprovision`. Must carry the `com.kangentic.mobile.shared` Keychain group |
| `IOS_NSE_PROVISIONING_PROFILE_BASE64` | same | base64 of the App Store `.mobileprovision` for `com.kangentic.mobile.nse`, the Notification Service Extension. Must carry the same Keychain group |
| `ASC_API_KEY_BASE64` | uploading to App Store Connect | base64 of the `AuthKey_*.p8` |
| `ASC_KEY_ID` | same | the key's 10-character id |
| `ASC_ISSUER_ID` | same | the team's issuer UUID |
| `APPLE_ID` | fallback upload auth | the Apple ID email |
| `APPLE_APP_SPECIFIC_PASSWORD` | same | generated at appleid.apple.com |
| `SENTRY_AUTH_TOKEN` | de-minified stack traces | a Sentry org auth token |

Plus one repository **variable**, `SENTRY_DSN` (crash reporting at runtime; from the Sentry
project's Client Keys page). It is a variable rather than a secret on purpose - it ships in the
published bundle, so it is not confidential, and a variable can be read back to verify which
project a build is wired to. Both are optional and gated together on a job-level `HAS_SENTRY`:
without both, the build ships with crash reporting inert and uploads no symbols, and says so in
the log. They are the only build-time env deliberately kept out of `eas.json` - see the Crash
reporting section for why. Confirmed live in production Android builds by the 2026-09-11
capture audit: the `0.6.2+10` release's events carry `environment: production`.

The iOS secrets are optional in the same way: with none of them, dispatch with `target=simulator`
for the unsigned check. A `device` build fails immediately and says which secret is missing, rather
than degrading, because unlike Android there is no useful half-signed iOS artifact.

Nothing about the Apple team is committed. The team id, the profile UUID, and the bundle id are all
read out of the provisioning profile on the runner. That is not only tidiness: the team name on an
individual Apple Developer account is a person's legal name, which
`.claude/rules/no-personal-info.md` forbids in a public repo, and the EAS-issued profile name embeds
a timestamp that changes every time the profile is reissued, so a literal would rot as well as leak.

There is no `EXPO_TOKEN` and no Expo robot user. CI holds no Expo credential at all.

GitHub secrets are write-only once set. Keep a copy of every value somewhere durable outside
GitHub, or losing the maintainer machine means losing them permanently.

**Submitting is gated three ways** and never happens by accident: `submit_track` defaults to
`none`; the submit job is bound to the `google-play` GitHub Environment, which requires a
reviewer's approval; and the job refuses an artifact that is not signed with the upload key.
Before it uploads, `scripts/checkPlayVersionCode.mjs` asks the Play Developer API whether the
version code is already spent and fails fast if it is.

**Signing is verified, not assumed.** After Gradle finishes, the workflow runs `apksigner verify`
(APK) or `jarsigner -verify` (AAB) and fails if the artifact carries the Android debug key or no
signature. A green build that quietly produced an unsignable artifact is the expensive failure
mode, because Play only rejects it after a human has spent the upload.

**Triggering an iOS build.** Actions -> Build iOS -> Run workflow, or
`gh workflow run build-ios.yml -f target=device -f submit=testflight`. Seven inputs:

| Input | Meaning |
|---|---|
| `target` | `simulator` (default) is the unsigned compile check, needs no secrets. `device` archives, signs, and exports an `.ipa`. `both` runs the two jobs in parallel. |
| `submit` | `none` (default) keeps the `.ipa` as a run artifact. `testflight` uploads it to App Store Connect. `appstore` uploads it, prepares the App Store version, then submits it for App Review behind a second approval (below). |
| `maestro` | `none` (default). `smoke` installs Maestro's iOS driver and runs `.maestro/smoke.yaml` against the simulator the launch step booted. EXPERIMENTAL, see the job comment. |
| `screenshots` | `'false'` (default). `'true'` captures the App Store 6.9-inch listing frames instead of the launch check (`/store-screenshots`). Refused together with `crash_test`. |
| `listing_images` | `submit=appstore` only. `auto` (default): stage 1 puts the committed `store/screenshots/ios/iphone-6.9/` frames on the listing, and stage 2 refuses to submit one that differs. `skip` leaves screenshots to a hand upload and stage 2 to its count. Not to be confused with `screenshots`, which captures. |
| `crash_test` | `false` (default). `true` turns the simulator job into the crash-test probe: an ad-hoc-signed Release build carrying the DSN and `EXPO_PUBLIC_KANGENTIC_CRASHTEST=1`, two Maestro-driven crashes from Settings with a relaunch after each, evidence uploaded as `ios-probe-evidence-*`. Refused together with `submit=testflight`, `submit=appstore` or `screenshots=true`. See the crash reporting section. |
| `nse_probe` | `false` (default). `true` turns the simulator job into the Notification Service Extension probe: an ad-hoc-signed Release build carrying `EXPO_PUBLIC_KANGENTIC_NSE_PROBE=1` and a `FAKETEAMID.`-prefixed shared Keychain group, a Maestro-driven seed of known push vectors, a `simctl push` of an envelope sealed with the same vectors, and a read-back of what the OS displayed. Combinable with `crash_test` (one simulator, both questions); refused together with `submit=testflight`, `submit=appstore` or `screenshots=true`. EXPERIMENTAL, see the iOS deployment paragraph in the notifications section. |

The two build jobs are deliberately independent rather than one matrix. The simulator check needs no
Apple account, so it is the only iOS signal available when a certificate has expired or a profile has
been revoked, and a signing problem must not be able to take it down too.

**The upload is a third job behind an approval gate**, mirroring the Play submit path:
`submit-testflight` is bound to the `app-store-connect` GitHub Environment, which requires a
reviewer, and it re-verifies the `.ipa` it downloads rather than trusting the build job. Splitting it
also makes an Apple-side failure cheap: re-running that one job retries the upload against the
already-verified artifact, with no rebuild and no new build number.

**`submit=appstore` adds two App Store stages, each behind its own approval** of that same
environment (every job naming a protected environment pauses separately). The maintainer decided
on 2026-10-15 that a production release reaches every user at 100%, every time. Both stages run
`scripts/prepareAppStoreRelease.mjs`, which talks to the App Store Connect API directly:

1. **Prepare**, near the end of `submit-testflight` (the screenshot sync and the job summary
   follow it), after the spent-build-number tag so a failure here cannot skip the tag. It creates or updates the App Store version, attaches the
   build, fills What's New from `store/whatsnew/whatsnew-<locale>`, sets `releaseType:
   AFTER_APPROVAL` (live as soon as App Review approves) and cancels any planned 7-day phased
   release. When the version's App Review Information is missing or incomplete, it copies each
   field the version lacks (contact details, notes, demo account) from the newest other iOS
   version that has it complete, never overwriting a field already set and logging field names
   only. It then reports, without failing, whether the App Review notes and contact details are
   present and how many screenshots each localization has.

   The next step, `Sync the App Store screenshots` (`--mode screenshots`), makes the version's
   screenshots be the committed frames; see "Getting the frames onto the listings". It is
   `continue-on-error`, deliberately. `submit-app-review` needs this job, so a failure that
   failed the job would skip stage 2 for the whole run, and a re-run uses the same commit, so it
   could never pick up a fix. The job summary reads that step's `outcome` (its `conclusion` is
   "success" even when it failed) and says `Listing screenshots: NOT synced` when it did.
2. **Submit**, the `submit-app-review` job (`Submit (App Review)`, Ubuntu, no xcrun). It re-applies
   the full-release settings, refuses a version with empty review notes (they carry the reviewer
   demo pairing code) or a localization with no screenshots, **refuses while any localization's
   listing is not the committed frames in listing order**, then submits through
   `reviewSubmissions` and waits for `WAITING_FOR_REVIEW`. That refusal is the gate the sync step
   deliberately is not. It is cleared by `store-listing.yml -f platform=ios -f mode=sync`, or by
   uploading the committed frames by hand, which it recognises by file size. Rejecting this gate
   leaves a prepared draft that can still be submitted by hand with Add for Review.

It needs the `ASC_*` API key on the **App Manager** role. The app-specific-password fallback can
upload but cannot reach the API, so the `device` job refuses `appstore` without the key, before
the archive. Both active team keys were on App Manager when checked in Users and Access on
2026-10-15, so whichever one `ASC_KEY_ID` names qualifies. **Both stages have run against Apple**:
v1.2.0 build 19 went from upload to `WAITING_FOR_REVIEW` on 2026-10-19 (run 39182661900), with all
three release gates approved through the API. That run also answered what Apple does not
document: a version created through the API **inherits** the previous version's screenshots and
App Review Information (1.2.0 arrived with 7 screenshots, contact details and notes). Stage 1 still
carries the App Review Information over itself when a version lacks it (2026-10-18), as a safety
net, so a release cannot stop at stage 2 for a human to retype it.

**That inheritance means a screenshot COUNT cannot see a stale listing.** It reads 7 whether they
are this release's frames or an earlier one's, and they lock once the version reads
`WAITING_FOR_REVIEW`. From v1.4.0 (2026-11-01) a release that changed `store/screenshots/ios/`
therefore held stage 2 until the user confirmed a hand upload. That confirmation is gone (task
#149): stage 1 uploads the frames, and stage 2 compares the listing with them itself. The first
read of that comparison showed why a person's word was not enough either: see "What the first
live check found" under "Getting the frames onto the listings".

While the run waits at the second gate, `gh run view --log` refuses to print anything. Read the
finished `Submit (TestFlight)` job's log, stage 1's report included, with
`gh api repos/Kangentic/mobile/actions/jobs/<job id>/logs`.

**`app-store-check.yml` is the read-only preflight for that path.** `gh workflow run
app-store-check.yml --ref main` (add `-f version=1.2.0` to pick a version) runs the same script
with `--mode check`. It writes nothing, holds no approval gate for that reason, and is pinned
read-only by `tests/unit/buildWorkflow.test.ts`: dispatch only, check mode only, no write
permission. It answers whether the key still authenticates and whether the reads both stages
start with still answer: the versions with their `include`s, the localizations and screenshot
sets, the build query with its `preReleaseVersion` filters, and the open review submissions. The
writes it cannot try. It also reports the newest iOS version's review notes, contact details and
screenshot counts (it says so when a named version does not exist yet and the newest is inspected
instead), and any other unreleased version, a draft or one in review or waiting to release, that
would make stage 1 refuse. Apple has marked one of those endpoints, the screenshot sets,
deprecated in API 4.5, so this check is where its removal would surface first. `/release` runs it
before every App Store release.

It also compares the inspected version's listing screenshots with the committed frames, and makes
every App Asset Library read the upload depends on (the app's library, Apple's reference data and
the placement group it resolves, the placements and their images), so a changed endpoint shows up
in the preflight and not in stage 1. When the listing differs it prints both sides: each
placement's file name, size and reference name, each committed frame's size and hashes, and the
deprecated set's checksums. **A listing that differs here is normal after a re-capture**, because
the check inspects the newest version that exists, which is the previous release. It has no Play
job on purpose: a Play check has to open an edit, and this preflight is run while an Android
submission may be uploading. The Play listing's read-only check is `store-listing.yml -f mode=check`.

`/release` drives the whole flow and can approve the gates itself when the maintainer grants it
for that release. To learn that a gate is waiting without a polling loop, it runs
`node scripts/waitForReleaseGate.mjs <run id> [interval seconds]`, which only reads the run, its
jobs and its `pending_deployments`, and exits with a `GATE ...` line when one is pending or a
`RUN-COMPLETED ...` line, with every job's result, when the run ends. The approval itself stays a
separate, deliberate call.

If that environment is ever deleted, **recreate it with a required reviewer before dispatching**.
GitHub silently auto-creates a missing environment with no protection rules, which would turn the
gate into a no-op without any error.

**The signed path never touches Expo, and that is the point.** `eas submit` uploads through Expo's
own servers, so an EAS Submit outage blocks a release even when Apple is healthy. That is not
hypothetical: on 2026-07-26 this project's first iOS submission attempt failed with EAS Build
reporting operational and EAS Submit degraded. `.github/scripts/upload-ios-testflight.sh` calls
`xcrun altool` from the runner, straight to Apple's delivery endpoints.

**Two upload auth mechanisms, and the fallback is the interesting one.** An App Store Connect API
key (`.p8` plus key id and issuer id, signed as an ES256 JWT) is preferred: non-interactive,
revocable, no expiring session. But minting one requires App Store Connect's Users and Access page,
which is exactly the surface that goes down during an ASC incident. An app-specific password comes
from appleid.apple.com, a different service, so it stays available when ASC does not. The script
prefers the API key and falls back to the Apple ID automatically, and refuses to retry an
authentication failure, which never fixes itself.

**Signing is verified, not assumed** - the same rule as Android, for the same reason.
`.github/scripts/verify-ios-signature.sh` unzips the `.ipa` and fails unless all of the following
hold: `embedded.mobileprovision` is present, `codesign --verify --deep --strict` passes, the signing
authority is an **Apple Distribution** certificate, `get-task-allow` is not true, the
`application-identifier` and `Info.plist` bundle id both match, and `aps-environment` is
`production`.

That last one is not paranoia. Remote push is the reason this app has an iOS build, and an app
signed without the push entitlement installs, launches, and silently never receives a notification -
a failure a tester would report as "the app is broken" with nothing in any log. It is fatal here
rather than a warning.

**Why the archive is signed rather than exported-then-signed.** Passing manual signing settings on
the `xcodebuild` command line applies them to every target including CocoaPods ones, which is the
classic source of "target does not support provisioning profiles". The usual dodge is to archive
unsigned and let `-exportArchive` do all the signing. This workflow does not, because an unsigned
archive carries no `archived-expanded-entitlements.xcent`, and the re-sign at export can then
silently drop custom entitlements - including `aps-environment`. A loud archive failure beats a
silent one. The Notification Service Extension has since landed and is handled: it has its own
App ID and profile, `withIosManualSigning` signs its target from `KANGENTIC_IOS_NSE_PROFILE_UUID`,
and its bundle id is in the `provisioningProfiles` dict in
`.github/scripts/export-ios-ipa.sh`. If that error appears for a NEW target, make the same two
additions. Do not fix it by archiving unsigned.

**The extension needs Apple-portal work that no amount of CI can substitute for.** Before a
device build can succeed there must be an App ID for `com.kangentic.mobile.nse`, a Keychain
Sharing group `com.kangentic.mobile.shared` on **both** App IDs, and regenerated distribution
profiles for both. `install-ios-signing.sh` fails the build with a named remediation if either
profile lacks the group, because the alternative is the worst failure mode this feature has: the
extension runs, the Keychain read returns nothing, and every notification shows the generic
placeholder, which looks exactly like an extension that was never installed.

**Build number preflight.** `scripts/checkAppStoreBuild.mjs` asks App Store Connect whether
`ios.buildNumber` is already used and fails before the archive starts, so a duplicate costs seconds
instead of a whole build followed by a rejection. It resolves the numeric app id from the bundle id
so nobody has to look it up, and it is skipped with a warning when no ASC API key is set.

**It has a blind spot, and the wording reflects that.** A build that has not registered is invisible
to the API, so the script reports what it checked ("no registered build uses this number") rather than
a verdict.

An earlier version of this section explained that absence as slow ingestion. **That was wrong, and
the correction is the most important thing in this section.** Builds 1 and 2 were not slow, they were
**rejected**: both uploaded successfully and were then refused in processing for ITMS-90683 (a missing
`NSPhotoLibraryUsageDescription`). A build Apple refuses does not appear as `INVALID` in the API; it
simply never becomes a Build resource at all. `/v1/builds` returned zero two hours later, which reads
identically to "still processing".

**So `UPLOAD SUCCEEDED` is not delivery.** There is a processing stage after the upload that can
refuse the binary, it reports only by email, and nothing in the pipeline could see it: `altool
--validate-app` passed, the upload reported success, and the submit job went green over a binary Apple
threw away. That is why `submit-testflight` now runs `checkAppStoreBuild.mjs --await-processing`, which
polls for the build and **fails when it never registers** rather than treating the silence as
patience. If a genuinely slow build ever trips it, the fix is a longer `--timeout-minutes`; the
opposite error is a green release over nothing.

**A rejected build number is spent.** Apple requires the next upload to use a higher one, exactly as
for a released build, so 1 and 2 are both gone.

The authority is the upload, not the preflight: altool rejects a duplicate and
`.github/scripts/upload-ios-testflight.sh` fails on that rejection. Which is worth stating because the
first version of that script did **not**: it treated Apple's `The bundle version must be higher`
rejection as success, alongside the "already exists" messages that genuinely do mean our binary
landed. Those two look similar and mean opposite things. The lenient branch is now gated on
`GITHUB_RUN_ATTEMPT > 1`, since only the attempt number distinguishes "our own retry" from "someone
else's binary holds that version", and `tests/unit/iosTestflightUpload.test.ts` runs the real script
against a stubbed `xcrun` to assert the exit codes.

**Signing is set on the app target, not on the xcodebuild command line.** Command-line build
settings apply to every target in the workspace, and a target that produces no signed bundle rejects
a provisioning profile outright. The first signed archive died on exactly that, on a **Swift Package**
target (`RaTeX_RaTeX`), not a CocoaPods one. Exempting offending targets by name is whack-a-mole
since the dependency graph decides how many there are, so `plugins/withIosManualSigning.ts` writes
the four properties into the app target's build settings during prebuild instead.

Two consequences worth knowing before touching that plugin:

- **Its `KANGENTIC_IOS_*` variables must be exported before `expo prebuild`**, not merely before the
  archive. A config plugin runs during prebuild and `GITHUB_ENV` only affects later steps, so
  exporting late leaves the project on automatic signing with nothing in the log to say so. Same trap
  as the `eas.json` env export on Android, and locked by the same kind of test. A
  `-showBuildSettings` step asserts the target really is on manual signing before the archive.
- **`tsc` cannot check the plugin's pbxproj call.** The `xcode` package ships no type declarations,
  so `XcodeProject` degrades to `any`. `tests/unit/iosManualSigning.test.ts` pins the argument shape
  instead, and the plugin declares a local interface for the one method it uses. There is also no way
  to run `expo prebuild --platform ios` on Windows to check it by hand.

**Measured build time: about 11 minutes** (out of date: 17 minutes on 2026-10-19, see the re-measure
below), which is faster than the Android release build, and not where you would guess:

| Step | Time |
|---|---|
| Node + dependency cache restore | 20s |
| Certificate and profile install | 1s |
| `expo prebuild --platform ios` | 2s |
| `pod install` (cold CocoaPods cache) | 46s |
| Resolve workspace and scheme | 19s |
| **`xcodebuild archive`** | **8m 23s** |
| `-exportArchive` | 6s |
| Signature verification | 1s |
| Artifact upload (21 MB) | 2s |

So the archive is 76% of the run and everything else is noise. The CocoaPods cache was a miss on this
first run and will not be again, but at 46s it was never the lever. If iOS build time ever needs
attacking, it is the archive or nothing.

**That 11 minutes is out of date** (re-measured 2026-10-19, the v1.2.0 build 19 release run
39182661900). The device job took **17m 15s**, and `xcodebuild archive` alone took **14m 33s**, or
84% of it. Everything before the archive took under two minutes, `pod install` 42s of that. So the
conclusion stands, and the archive has grown: plan a release around 17 minutes for iOS, not 11.

## Testing

Three tiers exist today, chosen for the fastest tier that proves the behavior. A fourth is
planned:

| Tier | Location | Runner | Scope |
|------|----------|--------|-------|
| Unit | `tests/unit/` | vitest | Pure TypeScript logic, no RN runtime |
| Component | `tests/components/` | Jest + React Native Testing Library v13+ | Screens and components, native modules mocked |
| E2E | `.maestro/` | Maestro | Full flows against a real build. `smoke.yaml` gates every PR; `paired/` also runs every PR (advisory) and locally |
| Web (NOT YET PRESENT) | `tests/web/` | Playwright via react-native-web | Cross-platform component behavior. The directory does not exist yet |

Commands: `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run test:components`.

**There is no single command that runs every Maestro flow, and `maestro test .maestro/` is not
one.** A bare `.maestro/` root sweeps in `.maestro/setup/pairing-bootstrap.yaml`, which is a rig
fixture rather than a test: it needs a `PAIRING_URI` handed to it, so it fails for lacking one and,
per its own header, "reads as a broken pairing screen rather than a misconfigured workflow". It
would also run the paired flows with no relay and no stub up. `tests/unit/ciSafeMaestroFlows.test.ts`
fails CI if a workflow ever points at the bare root, for the same reason. Run one suite at a time:

| Suite | Command | Setup needed |
|---|---|---|
| smoke | `maestro --device <serial> test .maestro/smoke.yaml` | A fresh, unpaired install. Nothing else |
| paired | `maestro --device <serial> test .maestro/paired` | A relay plus `scripts/stubDesktopPeer.mjs`, and a completed pairing. Use `/e2e`, which sequences it |

`npm run typecheck` runs `scripts/checkInstallDrift.mjs` first through a `pretypecheck` hook (also
available alone as `npm run check:install`). It fails fast when this checkout resolves
`@kangentic/protocol` out of ANOTHER checkout's `node_modules` - every worktree lives inside the
main one, so Node walks up and finds it - or at a version outside the declared range. That drift
presents as a wall of "has no exported member" errors in files nobody touched, and the obvious way
to check them (stash, re-run, "identical before and after, so pre-existing") confirms the wrong
answer, because both runs resolve the same stale package. The fix is `npm install`.

**Where each tier runs.** Unit and component run on every PR from `ci.yml`: unit as one unsharded
job, component split across two shards behind a thin gate. Android E2E
runs on every PR from `e2e.yml`: it builds a signed `e2e` APK and drives it on an emulator. Maestro
also runs natively on Windows against a local emulator, which is the right loop while implementing
a change (see the stage-ownership note in `CLAUDE.md` for why local E2E is deliberately *not* a
pre-PR gate).

**`E2E Tests (Maestro)` (the required check) only reflects `smoke.yaml`.** The paired flows run in
CI too, in the separate `maestro-paired` job, but that job is advisory (see "Two E2E suites, two
jobs, one required" above) until it has been green across several PRs. A green required check is
smoke coverage; read the `E2E Tests (Paired)` check separately for the paired suite's result. It
carries no "Required" badge, which is how the checks list says it cannot block a merge.

**Maestro now runs on iOS in CI, but there is no iOS E2E *suite*.** An earlier version of this
section claimed EAS Workflows on cloud iOS simulators was "the only supported path to iOS E2E
without a Mac". That was never true in practice: there is no `.eas/workflows/` directory in this
repo on any branch, so nothing was ever wired. The route it dismissed is the one that works:
`build-ios.yml -f screenshots=true` boots a simulator on a free `xcode-27` runner with
`xcrun simctl` and drives `.maestro/screenshots/store-capture.yaml` through seven screens by testID,
with no Apple Developer account and no EAS spend. That is how the WKWebView terminal was finally
executed on iOS, and it renders.

Be precise about what that does and does not buy. It is a **capture** flow: it navigates and
photographs, and the job fails when an expected shot is missing, so it catches a screen that will
not open at all. It asserts almost nothing about behaviour, and it cannot see anything drawn
inside the terminal's canvas (see the blank-terminal note in
`.claude/skills/store-screenshots/SKILL.md`). Treat it as proof the app runs on iOS and as the
existing harness to grow a real suite from, not as coverage.

### Running the E2E suite (the path that actually works)

**Drive Maestro through the CLI, not the MCP server.** The MCP server starts its own
`simulator-server` alongside whatever the rig and the CLI are already doing, and when those
collide it stops responding: observed hanging for over two minutes on calls as trivial as
`cheat_sheet` and `take_screenshot`, while the same work through `maestro test` returned in
seconds. Use the MCP server for authoring help (`inspect_screen` on a quiet device) and the CLI
to run anything.

**One rig, one mode.** `dev:live` and `dev:stub` both own Metro on 8081, so starting one kills
the other's bundler out from under the device. Pick the mode for the job and stay in it.

**Testing against a DEV CLIENT costs three workarounds**, all of them consequences of the dev
client rather than of our app:

1. `adb shell pm clear` wipes the saved Metro bundle URL along with the app data, so the next
   launch lands on the dev launcher and no JS loads. Re-point it first (the rig's
   `pointDevClientAtMetro`). For the same reason `launchApp: clearState: true` - the form the
   Maestro docs otherwise recommend - is wrong here: it would undo that re-pointing.
2. The dev client's first-run sheet is a separate window covering the whole screen. While it is
   up the app's view tree is absent from the hierarchy entirely, so no `testID` of ours resolves
   however visible the screen looks. It has to be dismissed first, and its "Continue" only
   dismisses the explainer - the dev menu proper opens behind it and needs closing too.
3. Metro has to be up for any of it.

**The `e2e` build profile removes all three.** Maestro's guidance is to test the final bundled
binary, and `eas.json`'s `e2e` profile builds exactly that: release-shaped, internal
distribution, APK, with `EXPO_PUBLIC_KANGENTIC_E2E=1`. That flag is the second gate on the
`ws://10.0.2.2` carve-out in `src/pairing/qr.ts` (see `docs/security.md`), so the binary can
still reach a local rig relay even though `__DEV__` is false. No dev menu, no Metro, no bundle
URL to lose:

```
eas build --profile e2e --platform android
maestro --device <serial> test .maestro/paired
```

Use the dev client only when you need Fast Refresh while writing a flow.

### Local Android builds work from any path

A local Android build runs from a normal `.kangentic/worktrees/<branch>/` checkout. It did not
until `plugins/withAndroidCmakeBuildStaging.ts` landed, and every recipe in this repo used to
route around it via a separate short-path checkout at the drive root. That workaround is gone.
**Do not recreate it:** if a build hits MAX_PATH, the plugin is not applying, and the fix is the
plugin.

**"Any path" has a ceiling, measured 2026-10-06 (task #102).** A release build from a checkout
rooted at 165 characters (a Claude session scratchpad under `%TEMP%`) failed in
`configureCMakeRelWithDebInfo` for `react-native-screens` and `react-native-worklets` with
`[CXX1428] ... A problem occurred starting process 'command '...\node_modules\react-native-screens\android\build\intermediates\cxx\RelWithDebInfo\<hash>\logs\x86_64\prefab_command.bat''`:
at about 270 characters, the generated `prefab_command.bat` cannot be STARTED (Windows applies
MAX_PATH to the executable path). That file lives under each module's own `build/` directory,
which the plugin does not relocate - it moves `.cxx` staging only - so this is a third mechanism,
not a regression of the two the plugin fixes. The same build succeeded unchanged from a
47-character root, and `.kangentic/worktrees/<n>` (about 73 characters) is well inside the
limit. Keep throwaway checkouts at a normal depth; if a real checkout ever needs to be this deep,
the fix is relocating module `buildDir`s in the plugin, not a drive-root checkout.

```
npm install
npx expo prebuild --platform android --no-install
cd android
.\gradlew.bat app:assembleDebug -x lint -x test "-PreactNativeArchitectures=arm64-v8a,x86_64"
```

Swap `assembleDebug` for `assembleRelease` (with `EXPO_PUBLIC_KANGENTIC_E2E=1`) to produce the
`e2e` APK. For a dev client, `npx expo run:android` does the whole thing.

**Both ABIs, and the quotes, are deliberate.** The `kangentic_pixel` AVD is x86_64, so an
arm64-only APK installs with `Success` and then fails to render with nothing in logcat - drop
`x86_64` and the `e2e` APK you just built cannot run the Maestro suite. Trim the list only when
you know the target. See "Pass `-PreactNativeArchitectures`" below.

**If you already have an `android/` directory from before this landed, prebuild once.** The fix
is written into `android/settings.gradle` at prebuild time, and **`expo run:android` only
prebuilds when `android/` is missing** (it returns early otherwise, see `ensureNativeProject.js`).
So a stale native directory silently keeps the old behaviour and the build fails exactly as it
used to, with an error that names no file. One plain prebuild fixes it, no `--clean` required:

```
npx expo prebuild --platform android --no-install
```

Deleting `android/` works too. This is a one-time step per checkout, not something to repeat.

#### What was actually wrong

Worth reading before touching the plugin, because the cause was misdiagnosed for months and the
docs you may remember named the wrong modules. There are **two** failures, both MAX_PATH, and the
second is invisible until the first is cleared.

**1. Ninja stats the prefab config through a `..`.** The file exists, but ninja resolves it
relative to the build directory and Windows applies MAX_PATH to the composed string *before*
collapsing the `..`:

```
ninja explain: output ../prefab/arm64-v8a/prefab/lib/aarch64-linux-android/cmake/
               react-native-worklets/react-native-workletsConfigVersion.cmake
               of phony edge with no inputs doesn't exist
```

The stat fails, ninja re-runs CMake, CMake regenerates identically, and it ends at
`ninja: error: manifest 'build.ninja' still dirty after 100 tries`, **naming nothing**. The
binding module is `react-native-reanimated`, through the `react-native-worklets` prefab package
(a 121-character relative path, against 96 for `ReactAndroid`).

**2. CMake abandons hashing and emits the full mangled name.** CMake hashes leading path
components when an object path exceeds `CMAKE_OBJECT_PATH_MAX` (default 250), but when even its
fully hashed floor exceeds that, it gives up and emits the unshortened name:

```
ninja: error: Stat(EnrichedMarkdownTextSpec_autolinked_build/CMakeFiles/
react_codegen_EnrichedMarkdownTextSpec.dir/C_/Users/.../ComponentDescriptors.cpp.o):
Filename longer than 260 characters
```

Setting the limit to **259** (the real ceiling: MAX_PATH counts the terminating NUL) lets the
floor through. **Raising it to 1000 is exactly backwards** and was tested: that tells CMake never
to shorten, warnings went 402 to 0, and the build failed identically.

**Two corrections to what this section used to say.** It blamed `react-native-screens` and
`react-native-worklets`; both build fine at 73 characters, and the binding modules are
`react-native-reanimated` and `expo-modules-core`. It also claimed object paths "drop to roughly
108 characters" at a short root; the measured longest at a 5-character root was **248**.

**Enabling Windows long paths does not help and is not worth trying.** `ninja.exe` carries no
embedded manifest at all, and neither it nor `cmake.exe` declares `longPathAware`, so
`LongPathsEnabled` is inert for this toolchain.

#### How the fix works

`withAndroidCmakeBuildStaging.ts` appends a block to `android/settings.gradle` that, on Windows
only, points every module's CMake staging directory (AGP's `.cxx`) at
`%SystemDrive%\kangentic\android\<checkout-hash>\<module>` and passes
`-DCMAKE_OBJECT_PATH_MAX=259`. Relocating the output removes checkout depth from CMake's OUTPUT
paths, which is why the object files fit however deep the checkout is.

**Corrected 2026-11-05: this used to say it works at any path length, which overstated it.** The
plugin moves what CMake writes, not what it reads. `:app` still compiles generated sources from the
checkout's `node_modules`, and one of those is 160 characters relative to the root. So a checkout
whose root was 111 characters failed at `:app:buildCMakeRelWithDebInfo` with `ninja: error:
Stat(...): Filename longer than 260 characters`, on a 271-character path, with the plugin working
correctly. A task worktree's root is about 73 characters, which leaves room; the practical ceiling
is a root of about 100. A SOURCE path under `node_modules` in that error means the checkout is too
deep, so use a normal worktree. The plugin cannot fix that, and a drive-root directory is still not
the answer.

Three things about the shape of it that are easy to get wrong:

- **It has to be `gradle.beforeProject`, not a root `subprojects {}` block.** AGP reads
  `buildStagingDirectory` during each module's own evaluation, so a root block throws
  `It is too late to set buildStagingDirectory`, and it never reaches `:app` at all.
- **The Windows gate lives in the Groovy, not in the TypeScript.** That keeps prebuild output
  identical on every platform, which is what lets `ci.yml`'s Native config job prove the block
  landed by prebuilding on Linux. A `process.platform` gate would leave CI able to verify only
  the no-op.
- **The hash keys the directory per checkout**, so parallel Kangentic worktrees never write the
  same object files.

Override the root with `KANGENTIC_CMAKE_STAGING_ROOT` if the default will not do.

**The measured budget, because it is spendable.** CMake's hash floor is what binds, not the
emitted path: measured across the 646 object files of a proven build, the worst floor at a
15-character prefix is **214** against the 259 cap, and it grows one-for-one with the staging
prefix. The shipped 21-character prefix leaves roughly 30 characters of headroom for a debug
build and **21 for a release one** (`RelWithDebInfo` is 9 longer than `Debug`).
`tests/unit/androidCmakeBuildStaging.test.ts` pins that budget so a later rename cannot quietly
spend it. `%LOCALAPPDATA%` was rejected on this measurement: it costs 37 more characters, putting
a release floor at 260, and its length varies with the user's name.

#### The cost: staging outlives the project directory

Output now escapes both `gradlew clean` and the checkout, and Kangentic mints a new hash per
branch, so the root grows one large tree per branch:

```
npm run clean:staging      # prune trees whose checkout is gone
npm run verify:staging     # prove the flag reached CMake on the last build
```

`verify:staging` is the only check that proves the flag reached **CMake** rather than merely
reaching `settings.gradle`, and it fails loudly rather than passing when it finds no files at
all. It checks only the trees belonging to the checkout you run it from, because the root is
shared: a sibling branch last built before the flag existed would otherwise fail your correct
build and name a file you have never seen.

Both commands identify a tree's checkout from the `-DPROJECT_ROOT_DIR` that AGP already records.
Two details there are load-bearing. They scan **every** module's
`metadata_generation_command.txt` rather than the first, because only the `app` module records
that flag at all - library modules configure through their own CMakeLists and record nothing, so
reading just the first file worked only as long as `app` sorted first in directory order. And
they check `<checkout>/package.json` rather than the recorded `<checkout>/android` path, because
`android/` is a gitignored artifact that `expo prebuild --clean` removes from a perfectly live
checkout. A tree whose checkout cannot be identified is kept, never deleted.

#### Give the worktree its own node_modules

**Treat a dev client as bound to the tree that built it**, and note that a worktree here starts
with `node_modules` as a **junction to the main checkout**. Node realpaths it, so a build through
the junction compiles against the main checkout's dependency tree, at the main checkout's path,
whatever branch it happens to be on. Run `npm install` in the worktree to materialise a real tree
before building. The APK's compiled native libs must match the JS Metro serves, and different
worktrees of this repo routinely resolve different `react-native` / `react-native-worklets` /
`react-native-reanimated` versions. The mismatch does NOT announce itself: the app launches, runs
a few seconds, and dies with a native `SIGABRT` inside `libworklets.so` on a JSI assertion
(`String facebook::jsi::Value::getString(...): assertion "isString()" failed`) with no JS error,
no red box, and nothing in `ReactNativeJS` logcat. It reads exactly like an app bug in whatever
you last edited.

The tell is in the abort message, which names the react-native the APK was compiled against:

```
adb logcat -d -t 800 -s DEBUG:* libc:* AndroidRuntime:*
# Abort message: '.../react-android-0.86.0-debug/prefab/modules/jsi/include/jsi/jsi.h:1987: ...'
```

Compare that against `node_modules/react-native/package.json` in the worktree serving Metro. This
bites hardest right after an `npm install` in a worktree whose `node_modules` was previously a
junction to the main checkout's: the install materialises a real tree at the versions
`package.json` actually pins, and a dev client built elsewhere is instantly stale. Rebuild rather
than trying to reconcile it from the JS side.

**Pass `-PreactNativeArchitectures`, and pick the ABIs deliberately.** A raw `gradlew` builds all
four, which is slow and was previously recorded as failing outright for 32-bit `armeabi-v7a`.
`expo run:android` passes this flag for you; a direct gradle call does not.

Use `"-PreactNativeArchitectures=arm64-v8a,x86_64"` (quote it in PowerShell, or the comma splits
the argument). A physical Pixel is **arm64-v8a**; the `kangentic_pixel` AVD is **x86_64**. An
arm64-only APK still reports `Success` when installed on the emulator and then fails to render,
with no crash in logcat - Maestro just reports the first `testID` missing. Confirm with
`adb -s <serial> shell dumpsys package com.kangentic.mobile`, which prints `primaryCpuAbi`.

> **Unverified since the staging fix:** the `armeabi-v7a` failure was attributed to the Windows
> path-length problem, on the evidence that the first unrestricted CI run on Linux built all four
> ABIs cleanly. If that attribution was right, the failure should be gone now, and the two
> consequences drawn from it below (keep the flag locally; never ship a locally built Windows AAB
> past the internal track) may no longer hold. Nobody has re-tested it, because every build since
> has passed the flag. Settling it costs one unrestricted four-ABI build. Until someone does,
> keep the flag and keep the shipping restriction.

**Why a run takes minutes:** every flow begins with `launchApp`, which force-stops and cold
boots, and then waits up to 60s for the channel to re-establish - roughly 70s of the runtime of
a flow whose actual assertions take seconds. `launchApp: stopApp: false` brings the backgrounded
app forward instead, keeping the channel up, at the cost of each flow having to navigate itself
to a known screen rather than relying on a fresh launch.

See `CLAUDE.md`'s Testing section for the scoped-run discipline (what to run while actively
working on a task vs. the full gate).

### Measuring the background-to-foreground reconnect

A "the app has to refresh when I come back to it" report has three different owners, and a dev
client cannot tell them apart: the socket (a backoff remainder before the first dial), the
handshake, or the bootstrap. `src/devsupport/connectionTrace.ts` splits them on a release build.
It is gated exactly like the retention probe: build with
`EXPO_PUBLIC_KANGENTIC_CONNECTION_TRACE=1` set for BOTH prebuild and Gradle (inlined at bundle
time, dead code in every other build, never on in a store build) and read the timeline with

```
adb -s <serial> logcat -d -s ReactNativeJS -e connection-trace
```

Every line is `[connection-trace] <event> +<ms since the origin> k=v ...`, and the events are the
whole story: `app-state-active` / `app-state-background` (with the transport state, relay close
code, established flag and keepalive flag at that moment), `dial`, `open`, `close` (with the
relay's close code; all three carry `dial=<16 hex>`, the per-attempt id the same dial sent the
relay as `&dial=`, which is the key that finds the relay's own line for it and matches the
`relay_dial_id` tag on a crash report from the same moment), `schedule-reconnect` (the delay armed and the next rung), `redial-now`
(whether the foreground kick actually dialed, and whether it was forced), `redial-now-skipped`
and `probe-skipped` (the A/B switch turned off), `probe-start` / `probe-ok` / `probe-failed` (the
foreground liveness probe and its verdict; `probe-failed` carries `rekeyed` and `desktopSpoke`,
the two signs of life that leave the socket alone, and the Frame liveness switch turns
`desktopSpoke` off as one), `established`, `bootstrap-start`,
`bootstrap-restart` (a bootstrap in flight when a rekey landed, restarted), `frame-opened-retired`
(a desktop frame that opened only under a receive stream a rekey had superseded, with
`msSinceRekey`, `generationsBack` and a running `retiredOpens`), `frame-open-failed` (a frame no
kept stream could open, with `msSinceRekey`, `generations` and a running `failedOpens`),
`request-timing` (one per answered capability request: the full `requestId`, `verb`, `ok`,
`sentAtMs`, `arrivedAtMs`, `dispatchedAtMs`, `roundTripMs` and `phoneMs`), `request-timeout`
(`requestId`, `verb`, `timeoutMs`), `project-list`, `board-snapshot`
(one per board, with its projection and task count), `wake-source` and `ceiling-timer` (the
keepalive's two enforcement routes), and the session swap's own timeline: `session-swap` with
`phase=move` (the column latch opened the quiet window on the live session, with `hasLabel` and
`located`) or `phase=ended` (the bound session's end opened it, same fields; or, inside a
move-opened window, the end arriving, with `sinceMoveMs`), `phase=bind` (the successor bound,
`sinceEndedMs` and `sinceMoveMs`), `phase=settled` (the veil let go, with the `mode` it settled
in, `sinceEndedMs`, `sinceMoveMs` and `sinceBindMs`) or `phase=deadline` (the quiet threshold
passed first, with `bound` and `ended`; `ended=false` is a move whose end never came, which drops
the veil without spending the window), plus eight from the terminal pane: `terminal-fit-height`
when the pane's measured fit height changes (`fitHeightPx`, `previousPx`, `ready`, whether the
page was up to be told, and `active`, false for a provisional value taken while another lens
showed; a fit must end on the pane's settled height, so with the keyboard
down the last of these should match the next `terminal-fit`'s `innerHeightPx`), `terminal-init` on every init it
posts (`reason`, one of `ready`, `seed`, `chunk-release`, `swap`, `clean-feed`, `reactivate` or
`grid-mismatch`, the last when a fit report showed the page on a grid other than the ring's and the
pane re-inited it from the ring; the grid's `cols` and `rows`, `n/a` before the desktop reports one;
`fitHeightPx`, the host-measured Terminal-lens height the page fits against, `n/a` before the pane
has measured one; `holdFrame`, whether the page holds the displayed frame across the reset; and
`preservePinch`, whether a pinch survives it), `terminal-ready-gap` when the desktop's answer
landed between the page's `ready` and the moment the live feed attached (`seedLanded` and
`dimsLanded`; task #131: the init used to be posted before the listener, so such an answer was
dropped and the mirror sat on a guessed 80-column grid until a restart. The init now waits for the
listener, so this line counts how often that window is hit rather than a failure), `terminal-fit`
on every fit report the page sends (`source`, `settled` when a fit chain converged or
`texture-cap` when the GPU limit clamped a pinch;
`trigger`, what started the fit, one of `init`, `ro-settle`, `ro-raf`, `window-resize`,
`refit-msg`, `resize-msg` or `fit-height`; the settled `fontSizePx` and `lineHeight`; the grid's
`cols` and `rows`; the page's `fitHeightPx` beside the host's `hostFitHeightPx`; the page's
`innerHeightPx` and `innerWidthPx`; the measured `gridHeightPx`; `devicePixelRatio`;
`maxTextureSize`; the chain's cost: `fitStrategy` (`computed`, `computed-miss` when the computed
cell failed its confirm and the measured chain took over, or `measured` under the retention
probe's `measured-fit` arm), `chainMs`, `cellWrites` (font and line-height writes, each a WebGL
canvas resize that clears the pane), `cellWriteMs` and `maxCellWriteMs`, all `n/a` on a
`texture-cap` report; and `active`, whether the pane was the visible one). A `cellWrites` above 2
on a `computed` chain, or any `computed-miss` at 48 rows, is the regression to look for. Every open of a grid of 48
rows or fewer should settle on the SAME `fontSizePx` and `lineHeight`, which is the reference-cell
rule's whole claim, so this line is how it is checked on a release build. Its `cols` and `rows`
are the page's own grid: a mirror whose rows wrap at the wrong width shows here as a grid other
than the desktop's (for task #131's case, `cols=80 rows=n/a` while the desktop's PTY was 210x48),
and the pane answers it with a `grid-mismatch` init, once per grid. Then
`terminal-recovery` when the blank-recovery deadline fires (`action`, `refresh` when no seed ever
arrived, so the stream is re-subscribed, or `remount` when the page sent no paint report at all for
its init, so the WebView is rebuilt; and `attempt`, at most two per episode), `terminal-painted`
on every paint report the WebView sends (`blank` and `sinceInitMs`), `terminal-renderer` on
the page's renderer report (`webgl` or `dom`; until 2026-09-18 this was a bare console.log
carrying the session id into release logcat), and `terminal-link-stats` every 10 s, the link
scan's cost over that window (task #147; the page reports only when a trace build's init asks):
`windowMs`, `renders` (every xterm render, counted with links on or off, so both arms of an A/B
show the same rate), `scans` (0 under the retention probe's `no-terminal-links` arm),
`scanMsTotal` and `scanMsMax` (the page's own clock over the scan and the underline redraw; it does
not see the style and layout the browser does afterwards), `overlayWrites` (renders that rebuilt
the underlines), `visible` (links on screen at the last scan) and `active`. Counts only, never a
URL. Every init starts a fresh window, so read only the windows that close after the init's
settle. `session-open` comes from `openSessionScreen` on
every session screen mount (`hasConnection` and `established`; `hasConnection=false` is a
cold-launch notification tap that beat the connection, which the screen's retention now survives
because every later subscription manager reads it). And one from the subscription manager, `board-subscribe`, on a
board read that did not land (`outcome`, `rejected` when the desktop answered no or `failed` for
a timeout or transport failure; `view`; `ms` since it was issued; and `retry`, whether a queued
retry was armed). A Board tab stranded on its skeleton is diagnosed from that line: a
`failed` at ~10000 ms is the capability timeout, and the retry that follows it is what used to
need a tab refocus. A `view=full` read that has not landed keeps retrying, 2 s doubling to 30 s, so
a run of these lines is the ladder at work, while `retry=false` on one means it was refused for good
(`not-granted` or `response-too-large`) or a retry was already armed. The stall was seen once (2026-09-18, a project switch on the release build,
two minutes on the skeleton until a tab bounce re-issued the upgrade, which then landed in four
seconds); fifteen deliberate first-time switches across three processes afterwards all landed
within a few seconds and none failed, so the retry and this line stand on the one observation
and the mechanism rather than on a reproduction. What a line may carry is event names, transport
states, relay close codes, counts, millisecond deltas, and coarse boolean state (`paired`,
`cached`, `established`, the keepalive flag). No content and no identifiers, so the log is safe to
paste into a task.

**Cold-launch-only events**, emitted once per process before any of the above, in the order they
actually fire: `startup-origin` (the raw `rnStartupTiming` fields plus the clock-conversion
anchor, see below), `polyfills-ready`, `root-layout-mount`, `lifecycle-start`, `open-start`
(carrying `cold`), `anchor-loaded` (carrying `ms` and `paired`) and `identity-ready` (carrying
`ms` and `cached`). `settings-hydrated` is the exception to that ordering: it fires from the
`.finally()` of an async store hydration, so it lands somewhere after `lifecycle-start` rather
than between it and `root-layout-mount` - `app/_layout.tsx` calls `startConnectionLifecycle()`
synchronously and only then awaits the hydrate. Detailed in "Measuring the cold launch" below.

One further event is not cold-launch-only but belongs with them: `origin-rebased`, emitted by
`markConnectionTraceForeground()` immediately BEFORE it moves the origin, so its own `+<ms>` is
measured against the origin being retired. Every `+<ms>` after it restarts from a new zero. See
the mid-launch case under "Measuring the cold launch".

**The origin is not always "the last AppState 'active'".** On a warm foreground it is exactly
that (`markConnectionTraceForeground()`, called from the `active` transition). On a cold launch
- before any foreground transition has happened - the origin is instead the instant
`src/devsupport/connectionTrace.ts` itself evaluates, which is the bundle's first import (see
`index.js`). That is what makes the cold-launch numbers below possible at all: before this, every
cold-launch line printed `n/a`, because `foregroundedAtMs` was never set. See "Measuring the cold
launch" below for that path specifically.

The same build carries a **Foreground recovery** switch under Settings > Connection trace. Off
disables both the kick and the probe, which makes the before/after an A/B in one build on one
install with one pairing, per `performance-claims-are-measured.md`. Two more switches,
**Previous keys** and **Frame liveness**, belong to task #109 (see "Rekey frame loss" below).
Everything below was measured that way on 2026-09-12 (task #70): the emulator's release build
paired to the real desktop through the hosted relay, screen held on with `svc power stayon true`.

**What a foreground actually costs, by scenario.** Numbers are from the trace unless marked.

| Scenario | How it was produced | Foreground to usable |
|---|---|---|
| Live socket, under 5 min | 102 s backgrounded, socket untouched | 0 ms: transport `connected`, established, the kick a no-op. The real phone (Play build, 2 min 46 s) matched: the desktop never saw it leave, and two local notifications were delivered from the background |
| Ceiling fired, process frozen | Real phone, Play build, hosted relay, resumed from a cached-app freeze (`am_unfreeze` in the events log) | 4.4 s from activity resume to the desktop seeing the session established (desktop-side recorder; the Play build has no trace, so this is not split further) |
| Dead socket, ladder ratcheted (the task's mechanism) | `svc wifi disable` + `svc data disable` while backgrounded under the keepalive. The OS closed the socket at once (`close 1006` from `connected`), the ladder climbed 500 / 1000 / 2000 / 4000 / 8000 / 15000 with every dial failing in 2 ms, then one retry every 15 s. Network restored just after a retry, foregrounded 4 s later, so the next retry was 6.6 s out | Recovery OFF: `redial-now-skipped`, nothing dialed, the socket opened when the scheduled retry fired at +6.6 s, `established` +7.8 s (the remainder is 0 to 15 s in general). Recovery ON, same state (`transportState=reconnecting relayCloseCode=1006 keepaliveActive=true`): `redial-now dialed=true` +0 ms, `open` +218 ms, `established` +290 ms |
| Stalled socket, OS never reports it | Airplane mode for 80 s while backgrounded under the keepalive with the socket on the emulator's cellular network (on Wi-Fi, airplane mode closes the socket instead and you get the row above), network restored, foregrounded within a second | Before: indefinite. The transport read `connected`, the session `established`, one late rekey arrived 1.1 s after the network came back, and then nothing for the 2.5 min it was watched. The desktop had marked the peer absent and dropped its subscriptions, so the phone was silently stale. After: `probe-start` +0 ms, `probe-failed timedOut=true` +3.0 s (the send into the stalled socket surfaced nothing, the deadline did the work), `redial-now forced=true`, `open` +3.19 s, `established` +3.26 s, all 19 boards by +6.6 s behind the rekey burst below |
| Rekey burst after a fresh establish | Every fresh establish in this session where the desktop had marked the device absent (3 of 3): two or three rekeys (`wake-source` lines) within 60 ms to 3.5 s of `established` | Before: the bootstrap request sent at +296 ms was never answered, and `project-list` landed at +12.3 s (10 s request timeout plus the 2 s retry). This row used to say the request was sealed under retired keys, which had the direction backwards: the desktop opens a phone frame fine across a rekey, because msg2 reaches it first. What was lost was the desktop's ANSWER, sealed under the old keys after the phone had switched (task #109, "Rekey frame loss" below). After: `bootstrap-restart reason=rekey` on each rekey, `project-list` 80 ms after the last one, at +4.2 s, all 19 boards by +4.4 s; what is left is the desktop's burst itself (its own task) |

**The bootstrap fan-out is not the cost.** Against the real desktop with 19 registered projects
over the hosted relay: `established` to `project-list` 91 ms, and all 19 `board-snapshot` lines
inside the next 330 ms. The task's "render storm" concern about the all-projects fan-out did not
survive measurement; the one real inefficiency there (every board subscribed twice on a
re-establish when the project list answers first) is pinned and fixed in
`tests/unit/bootstrap.test.ts`. What DID cost 12 s was a response lost across a rekey, above.

**The relay's part of a re-dial over a zombie.** A fresh dial on a slot the phone's old socket
still holds is answered with 4409 at once while the relay pings both incumbents for 2 s
(`rendezvous.ts` `probePairedSlot`), then terminates the silent one and closes its peer with
PEER_CLOSED, so the desktop re-parks within its own 500 ms. `RelayTransport` now retries a 4409
at 2.5 s rather than the 5 s park-timeout floor it used to share. Measured live when Wi-Fi was
switched off under an established session: `close 1006`, re-dial at 500 ms, `open` then
`close 4409` in the same millisecond, `schedule-reconnect delayMs=2500`, `open`, `established`,
all 19 boards and the project list inside the next 250 ms. 3.5 s from the drop to a fresh
board; the old floor would have made it 6 s.

Two traps met on the way, so nobody re-learns them: the phone's Play build cannot be measured
with a local build (signature mismatch, and an uninstall wipes the pairing), which is why the
desktop-side recorder exists (poll `window.electronAPI.mobile.listDevices()` in the desktop's
renderer and timestamp each device's `connectionState` transition; `connected` there means the
Noise session is established, `offline` means the desktop is parked with no peer). And an
emulator's airplane mode is a black hole, not a disconnect: use it to reproduce a stall, never a
socket death.

### Rekey frame loss (task #109)

The phone installs new keys the moment it writes msg2, and the desktop seals under the old ones
until msg2 reaches it. Every desktop frame sent in that one-round-trip window used to fail to
open on the phone and be dropped. That covered a capability response (the caller waits out its
whole timeout) and a terminal delta (the grid stays wrong until the next repaint).
`src/channel/receiveStreams.ts` now keeps the superseded receive streams. Desktops before 0.45.0
lose these frames on every rekey: that comes from the desktop's own delayed-pipe test
(`tests/unit/mobile-bridge/bridge-session-rekey-loss.test.ts` in the kangentic repo), not from the
live run below. From 0.45.0 the desktop holds its frames until msg2 arrives. Even then a frame it
releases at the hold's 10 s deadline is sealed under keys the phone may already have left.

The same trace build carries two more switches under Settings > Connection trace, each an A/B in
one process:

- **Previous keys.** Off opens every frame under the newest receive stream only, which is the
  pre-fix drop. Count `frame-open-failed` (off) against `frame-opened-retired` (on). Each line
  carries `msSinceRekey`, so a loss can be tied to the rekey that caused it. Divide by the
  `wake-source` lines (one per rekey) for a rate per rekey.
- **Frame liveness.** Off makes the foreground probe judge the socket by its own reply and a
  rekey alone, ignoring task #107's `desktopSpoke` (an event or a response that arrived while it
  waited; a heartbeat never counts). Count `probe-failed` lines with `desktopSpoke=true` that were
  followed by `redial-now forced=true`. These are teardowns of a socket that was demonstrably
  carrying the desktop's traffic. The probe only runs when foregrounding finds the existing
  connection, so set Background notifications to the keepalive mode and leave Foreground recovery
  on in both arms. `adb emu network speed edge` gives the probe's answer something large to queue behind.

**Request timing.** Each answered request prints `request-timing` with T1 (`sentAtMs`), T4
(`arrivedAtMs`, the frame reaching JS, before decrypt) and `dispatchedAtMs`. A desktop at
`fe2271e6e` or later prints `[mobile-bridge] slow request <verb> <requestId> ...` for anything
over 750 ms, with its handler, seed and send spans. Join the two on the full requestId:

- wire = `roundTripMs` minus the desktop's spans (RFC 5905's delay);
- phone = `phoneMs`.

Up and down can only be told apart where the two clocks agree, which means the emulator on the
desktop's own host, using the desktop line's ISO `ts`. React Native's WebSocket base64-decodes a
binary message before `onmessage` and carries no native timestamp, so the native-to-JS queue wait
is counted as wire. `request-timeout` names every request no response reached, by verb. That is
the complete count; Sentry sees only the three handled sites that report a timeout, rate-limited.

**Measured 2026-10-08 UTC (task #109).** Rig: the `kangentic_pixel` emulator (API 35) running a release
trace build of the task branch on protocol 0.18.0. It was paired over `wss://relay.kangentic.com`
to a desktop dev instance of kangentic `main` at `54126e2e1`, which carries the 0.45 hold and the
request spans.

- **Control, no stall, Previous keys off.** Over 2 rekeys, 0 `frame-open-failed`: at a ~140 ms
  relay round trip the desktop's hold covered the window on its own in both. Two rekeys is a
  small sample; it shows the hold can cover the window, not that it always does.
- **Forcing a stall past the hold took three tries.**
  - `adb emu network delay` does not shape this emulator's traffic: round trips stayed at 76-132 ms.
  - Delaying all egress with `tc netem` (as root) also delays TCP ACKs, which throttles inbound
    traffic. The socket died within a minute, and the redial could not finish inside OkHttp's 10 s
    connect timeout.
  - What worked: a `prio` qdisc with an 11 s `netem` on bands 1:2 and 1:3, plus two `u32` filters
    that route IPv4 packets under 96 bytes (ACKs and pongs) to the undelayed band 1:1. msg2, at
    roughly 117-129 bytes on the wire, is held past the desktop's 10 s `REKEY_HOLD_MAX_MS`, while
    desktop frames keep arriving promptly.
  - The spent presence budget then redials, so each episode is a single rekey. Remove the qdisc so
    the phone can reconnect, and re-apply it before the next rekey.

| Arm | Episode 1 | Episode 2 | Desktop log, same episodes |
|---|---|---|---|
| Previous keys **off** | 60 `frame-open-failed` | 69 `frame-open-failed` | `rekey held 60` / `69 frame(s) for ~10010 ms, released (deadline)` |
| Previous keys **on** | 0 failed, 50 `frame-opened-retired` | 0 failed, 52 `frame-opened-retired` | `held 50` / `52 ... released (deadline)` |

So 129 of 129 frames released at the deadline were lost before the fix, and 0 of 102 after. Every
rescued frame opened two generations back (`generationsBack=2`). The desktop had sent the rekey
msg1 and then its 5 s re-probe msg1, the phone answered both, and the release was sealed under the
keys from before either. A slot holding only the immediately previous keys would have held the
intermediate ones and lost all of them. (A "last stream a frame opened under" policy would have
rescued these, since the terminal streamed under the original keys up to the rekey. The idle case
that defeats that policy too, a rekey that never carried a frame followed by a re-probe, is pinned by
`tests/unit/sessionManagerRekeyLoss.test.ts`, not by this run.) The desktop's per-episode counts
match the phone's exactly. During the same session the maintainer's own phone, on a build
without this fix, logged `rekey held 8 frame(s) for 10000 ms, released (deadline)` with no rig
at all.

Request timing on the same rig: 185 requests timed, round trip median 81-86 ms and max 191 ms, with
the phone's share (`phoneMs`) 0-17 ms. There were 8 `request-timeout` lines, all `read-stream`, and
all inside the injected full-egress delay. The Sentry baseline for timeouts, recorded for comparison
once a release ships with this change: over the 30 days to 2026-10-08 UTC there was 1
`CapabilityTimeoutError`, MOBILE-9 at `board-archived-read`, verb `read-board`, on 0.8.0+13. It
is a lower bound, because only three handled sites report a timeout and the door rate-limits.
Nothing crossed the desktop's 750 ms slow-request threshold, so no request in this session can
be split into wire and desktop time.

Not measured: the Frame liveness A/B. Reproducing it needs the probe's answer to land past the
probe's 3 s deadline while the desktop's own frames keep arriving; the rig above with a delay
between 3 s and the 10 s hold in place of the 11 s one is the obvious candidate, but it has not
been run. Task #107's own Pixel measurement covers the mechanism.

### Measuring a session swap

The swap veil (task #80, `docs/architecture.md` "Transitional states") is held until the
successor has painted and revealed by a deadline, `SESSION_SWAP_QUIET_MS`, that has to sit above
the real gap and below a user's patience. The gap is a phone-side number, not the desktop's own
`task:move` timing, so it is measured here: the same flagged release build as above on the
emulator (`kangentic_pixel`), paired to the real desktop over the hosted relay, the session screen
open in terminal mode, and a scratch task in an active column driven back and forth with
`kangentic_move_task` (never into the Testing or Merge columns, which run `/pull-request` and
`/merge-pull-request`). Executing and Code Review now carry turn-end rows, so a turn that ends
there can carry the scratch task on by itself: Code Review's own `/code-review` ends on a verdict
line that sends it to Testing, which opens a PR. Take each reading before that turn ends. After
each move:

```
adb -s emulator-5554 logcat -d -s ReactNativeJS -e "session-swap|terminal-init|terminal-painted"
```

`ended` to `settled` is the phone-visible gap; `ended` to `bind` is how long the task sat
sessionless; `terminal-init` says which path posted the successor's init and whether it kept the
cell size. Measured 2026-09-18, ten moves across Executing, Code Review and Planning in both
directions (this desktop labels every column move, resumes the suspended isolated session on
re-entry rather than spawning fresh, and re-spawns the main conversation under a new session id
with the destination column's model):

| Phase | Ten moves |
|---|---|
| `ended` to `bind` | 360-535 ms, median 405 ms |
| `ended` to `settled` | 730, 740, 743, 750, 989, 994, 1103, 2324, 2404, 2466 ms: median 0.99 s, ninth of ten 2.40 s |
| `bind` to `settled` | 323-1974 ms |

So 8 s covers the slowest observed swap three times over, and `ENDED_ROW_GRACE_MS` on the Home
feed is pinned equal to it. The stub rig's 6 s gap is the control below the threshold.

**Record the screen as well as the trace.** The trace alone passed the one real defect this run
found: `terminal-painted` reported the successor on screen and the veil let go, and only the
recording showed a second of black grid AFTER that, where the seed's own re-init reset a frame the
first live chunk had built (fixed by holding for the seed, `hasSeed` in `terminalFeed.ts`). Start
`adb shell screenrecord --time-limit 30 /sdcard/swap.mp4` from PowerShell (Git Bash rewrites the
`/sdcard` path into a Windows one and screenrecord refuses it), pull it, and tile it with
`ffmpeg -vf "fps=4,scale=200:-1,tile=8x8"`; a dimmed floating button tells a veiled frame from a
naked one at contact-sheet size, and a screenshot is too slow to catch a one-to-three-second swap
at all.

**Holding the veil for its full deadline.** `kangentic_send_session_message` with `/exit` ends the
session with no label and no successor, which is the one way to see the waiting phase live
(veil over the last frame for 8.0 s, then the empty terminal with a blinking cursor at its origin
and the footer down to the switcher) and to measure it: `dumpsys gfxinfo <pkg> reset`,
`top -b -n 5 -d 2 -o CMD,%CPU -p <pid>`, read `gfxinfo` again, one arm per phase, every arm in the
same process. Measured 2026-09-18 on the flagged release build (x86_64 emulator, the real desktop
over the hosted relay), in the order the wrong answers were ruled out:

| Arm | Frames | `top`, five samples |
|---|---|---|
| Live idle terminal (control; 2.5-12% across four processes) | 0 in 27 s | 7-10% |
| Quiet phase: veil breathing over the dead frame | ~60/s | 20-31% |
| Waiting phase with the animator scale zeroed and relaunched, believed static, pane drawn (see below) | ~60/s | 29-36% |
| Waiting phase, pane hidden, cursor breathing (`PulsingBlock`) | 57/s over 55 min | 24-28% |
| Waiting phase, pane hidden, veil held still (blurred under the move sheet) | 0 in 20 s | 1.5-4% |
| Changes lens in the same window | 0 | 0-4% |
| Backgrounded with the veil up | 0 | 4-8% |
| Waiting phase, pane hidden, cursor blinking (`BlinkingBlock`); live control 11-12.5% in that process | 42 in 25.8 s (1.6/s) | 10-12% |
| Dead pane drawn BARE, no veil (retention probe `no-swap-veil`); control 2.5-8% | 18 in 45 s | 2.5-4% |
| Dead pane drawn under the veil held still by the probe; control 2-4% | 12 in 49 s | 2-4.5% |

One cause, fixed at the source: a Reanimated tween draws a whole window frame per vsync however
small the view that changed, so the wait cursor is a two-state toggle on a JS interval
(`BlinkingBlock`), two frames a second. Three retractions, in the order they were made. The morning's
"roughly 11% against 5%" came from one sample per arm over windows that were mostly static. The
cursor's original justification, that one cell of damage is cheaper than three full-screen layers,
was inferred and measured false. And the third row above was read, for a few hours, as "a dead
session's page keeps the WebView painting at 60 fps whatever the veil does", which put a hide-the-
pane fix into `SessionScreen` and this paragraph; it was wrong because that arm's veil was not
static at all. **Reanimated reads the OS TRANSITION scale as reduced motion**
(`Settings.Global.TRANSITION_ANIMATION_SCALE`, `NativeProxy.kt`), not the animator scale the arm
had zeroed, so the scrim kept breathing and the cursor kept tweening under a "reduced motion" that
never engaged. With the veil genuinely still (the probe's `no-motion` gate) the drawn dead pane
costs nothing, bare or veiled, and the pane stays drawn. The per-second `EGL_emulation
app_time_stats` lines in logcat are what exposed it: 60 frames a second for exactly the eight
quiet seconds, then one frame every 616 ms, the blink's own cadence in a mode that should have held
it still. To force reduced motion for a measurement: `settings put global
transition_animation_scale 0`, force-stop, relaunch, and put the scale back to 1 afterwards; and
`useReducedMotion` reads it once at app start, so both arms of the A/B belong in that new process.
The cost of the quiet-phase breath is bounded by the deadline and is typically one to two and a
half seconds per swap. A same-column labelled respawn could not be produced from the MCP
(`kangentic_update_task model` on a running session applies at the next spawn), so that kind is
covered by the stub rig's `/respawn` and the component tests only.

### Measuring the cold launch

Task #70 above measured the reconnect from AppState `active` onward. Everything BEFORE that -
process start, bundle evaluation, the React mount, and the trust anchor and device identity reads
`performOpenConnection` awaits before the WebSocket is even constructed - was unmeasured, because
`markConnectionTraceForeground()` has exactly one call site (the `active` transition), and a cold
launch never fires it: it dials directly from `startConnectionLifecycle()`. Every cold-launch line
used to print `n/a`.

**Two build-time premises turned out not to hold, and the numbers below reflect the corrected
picture, not the original ones.** There is no libsodium and nothing async to await in the crypto
stack (`@kangentic/protocol` is pure TS over `@noble/*`; `src/lib/cryptoPolyfills.ts` is a
synchronous module-scope install). And `performance.rnStartupTiming` - the one native handle on
"time before JS entry" - is populated with `n/a` in every field on this Expo SDK 57 / RN 0.86.3
Android build: the native host never calls `ReactMarker.setAppStartTime`, so there is no in-app
signal for anything before the JS bundle starts evaluating. **Read**, not measured, and
reproducible two ways: `react-native/src/private/webapis/performance/ReactNativeStartupTiming.js`
names that marker as `startTime`'s only source, and a grep for `setAppStartTime` across
`node_modules/react-native`, `node_modules/expo` and `node_modules/expo-modules-core` returns no
caller. The `startup-origin` line prints all four raw fields on every run, so this is checkable
from the log on any host rather than taken on trust - if `perfNow` itself ever reads `n/a` the
derived `initRuntimeBeforeJsEntryMs` / `runJsBeforeJsEntryMs` fields go `n/a` with it.

**The fix:** `src/devsupport/connectionTrace.ts` is now the bundle's literal first import (see
`index.js`), so its own module evaluation instant becomes the cold-launch origin, seeded into the
same `foregroundedAtMs` a warm foreground later re-bases. A one-shot `startup-origin` line prints
the raw `rnStartupTiming` fields alongside the co-captured `performance.now()`/`Date.now()`
instant, so the clock domain and the native-marker gap above are visible in the log itself rather
than assumed. New marks: `polyfills-ready` (end of the crypto-stack module), `root-layout-mount`
and `settings-hydrated` (`app/_layout.tsx`'s mount effect), `lifecycle-start` and `open-start`
(`connectionManager.ts`, `open-start` carrying `cold` - true until the first warm foreground
re-bases the clock), `anchor-loaded` (after `trustAnchorStore.load()`, carrying `ms` and `paired`)
and `identity-ready` (after `deviceIdentityManager.getIdentity()`, carrying `ms` and `cached`).
`dial` (already existed) is the natural end of this segment: nothing async separates it from
`new WebSocket()`.

**Measured** 2026-09-13, `EXPO_PUBLIC_KANGENTIC_CONNECTION_TRACE=1` release build
(`npx expo run:android --variant release --no-bundler`), Android emulator (`kangentic_pixel`,
API 35, x86_64), an already-persisted trust anchor from earlier dev-rig work on that AVD (not
paired fresh for this measurement - see the note on scope below), screen held on
(`svc power stayon true`). Five cold launches: `am force-stop` -> `logcat -c` ->
`am start -W -S -n com.kangentic.mobile/.MainActivity` -> `logcat -d -v epoch`. The external
control - `Start proc` from `logcat -v epoch`, independent of the in-app clock entirely - is what
actually reaches process fork, since nothing in-app can see anything before the bundle starts
evaluating.

| Segment | Median | Range (5 runs) |
|---|---|---|
| Process start (`Start proc`) -> JS entry (`startup-origin`) - **external control** | 361 ms | 330-372 ms |
| JS entry -> `root-layout-mount` (bundle eval + React mount) | 156 ms | 147-170 ms |
| JS entry -> `open-start` | 156 ms | 148-170 ms |
| JS entry -> `anchor-loaded` (three sequential `SecureStore` reads) | 195 ms | 178-204 ms |
| &nbsp;&nbsp;- the anchor read's own cost (its `ms` field) | 34 ms | 28-42 ms |
| JS entry -> `identity-ready` | 212 ms | 193-219 ms |
| &nbsp;&nbsp;- the identity read's own cost (its `ms` field, `cached=false` on all 5 - a fresh process every time) | 17 ms | 14-20 ms |
| JS entry -> `dial` (**t1**) | 213 ms | 193-219 ms |
| **Process start -> `dial`: t1 minus t0** | **565 ms** | **548-580 ms** |

The chain is tight: `anchor-loaded`'s own gap from `open-start` and `identity-ready`'s own gap
from `anchor-loaded` both match their printed `ms` fields exactly across all 5 runs, meaning there
is no dead time between the marks in a release build - the mock/dev-pairing branches that could
add one are `__DEV__`-gated and compiled out entirely. The three sequential SecureStore reads in
`trustAnchor.load()` were the leading hypothesis for where this segment's cost would concentrate,
and at a median of 34 ms out of a 565 ms total, **they are not it**: parallelising them
(`Promise.all`) is not worth doing on this evidence, and `trustAnchor.load()` was left
sequential rather than added behind an A/B switch that would only prove the same null result.

**Caveat this conclusion depends on: the emulator's Keystore is software-only.** A real device can
back Keystore with StrongBox or a TEE (`secure-storage.md`), and a hardware-backed round trip is
not guaranteed to cost what an emulator's does - three sequential calls into a secure element
could plausibly cost more than 34 ms where three into an emulator's software implementation do
not. Nothing here contradicts the "not worth it" call, but it is scoped to this device: before
treating the anchor read as permanently ruled out, the cheap check is the same `anchor-loaded ms`
field read off a real paired phone (`adb -s <serial> logcat -d -s ReactNativeJS -e
connection-trace`, no rebuild required beyond the trace flag), not a re-derivation from emulator
numbers.

**A real instrumentation finding, not a defect:** on 2 of the 5 runs, Android's own `AppState`
reported an `active` transition asynchronously, mid-launch - after `open-start` had already fired
but before `dial`. That transition re-bases `foregroundedAtMs` exactly as designed (it is the
same mechanism a warm foreground uses), so the trace's own printed `+Nms` deltas reset to a new
zero partway through those two runs. The absolute `ms` fields on `anchor-loaded` and
`identity-ready` are unaffected (they are self-timed), and the raw `logcat -v epoch` timestamps
recover the true JS-entry-relative deltas regardless - which is how the table above was computed
for those two runs. Reading the printed `+Nms` blindly across this boundary would have understated
`identity-ready` and `dial` by roughly 150-190 ms.

**The instrument now says so itself, rather than leaving it to the reader.** Finding this
originally meant noticing an unrelated `app-state-active` line and inferring the reset, which is
human vigilance guarding the trace's own primary output on 40% of its runs. `markConnectionTraceForeground()`
now emits `origin-rebased` immediately before it moves the origin, so the reset is an explicit
line with its own `+<ms>` against the retired origin: any `+<ms>` after it is measured from a new
zero, full stop. It fires on every foreground, not just a mid-launch one, and carries no fields.
Sum across an `origin-rebased`, or fall back to `logcat -v epoch`, rather than reading a single
`+<ms>` through it. Note the cold/warm latch behind `open-start`'s `cold` field flips at this
same point, so on such a run an open after the transition correctly reports `cold=false` while
`anchor-loaded` and `identity-ready` keep their self-timed `ms` values regardless.

**The warm path is unchanged**, confirmed directly: backgrounding the same process and bringing it
back to the foreground (not a cold launch - `pm` was never force-stopped) produced
`app-state-active +0ms` -> `open-start +1ms cold=false` -> `anchor-loaded +9ms ms=8` ->
`identity-ready +9ms ms=0 cached=true` -> `dial +9ms`. `cached=true` there (against `cached=false`
on every cold run) is the identity memo working exactly as designed: same process, same
`cachedIdentity` still populated from the cold launch that started it.

**Not measured, deliberately:** the first-ever-launch case (identity keygen plus a `SecureStore`
write, one `ms` field higher than the steady-state `identity-ready` read) would need clearing this
AVD's already-useful persisted pairing to observe, and re-pairing to get it back is a live ceremony
this session had no need to repeat. Read out of `deviceIdentity.ts`: it adds exactly one
`generateX25519KeyPair()` call (synchronous, sub-millisecond) and one `SecureStore.setItemAsync`
write on top of the steady-state read, so the extra cost is one native write, not a second read.

**Note on scope.** The measured anchor pointed at a relay this session's local rig no longer had
running (`dial` -> `close 1006` -> backoff, repeatedly) - expected and irrelevant to `dial`'s own
timing, which fires before any response and does not depend on the peer. Per the task's own
framing, this segment is decision-irrelevant to the relay for the same reason: `t1` is the dial
firing, not the handshake completing.

## iOS without a Mac

Every iOS build for this project happens on a GitHub-hosted macOS runner. There is no Mac in the
loop and no local iOS toolchain; day-to-day development happens on the Android emulator.

`.github/workflows/build-ios.yml` does both jobs (see the CI builds section for the inputs, the
secrets, and what is verified):

- `target=simulator` compiles unsigned for the simulator. No Apple Developer Program membership, no
  certificates, no secrets. The cheapest way to find out whether the iOS native tree still builds,
  and it produces nothing installable.
- `target=device` archives, signs, exports an `.ipa`, and optionally uploads it to App Store Connect.
  Needs the $99/yr Apple Developer Program and the five iOS secrets.

**Credentials were provisioned through EAS, then exported.** `eas credentials` is a genuinely good
interactive tool for the one-time work: registering the bundle identifier, creating the distribution
certificate, generating the provisioning profile, and minting the APNs key. That work was done once,
the resulting `.p12` and `.mobileprovision` were exported to `~/kangentic-secrets/apple/` and set as
GitHub secrets, and the build path is now Expo-free. Using EAS to obtain credentials is not the same
as depending on EAS to build with them.

`eas build --platform ios` still works from Windows and remains the fallback if the runner path ever
breaks. It costs one of the 15 free monthly iOS cloud builds and enters a low-priority queue that
can take hours, which is precisely why it is the fallback and not the path.

**The SDK comes with the runner image, and Apple has set a deadline on it.** v1.5.1 build 25 (run
44440772099) and v1.6.0 build 26 (run 45114271164) were built on `macos-latest`, the
`macos-26-arm64` image, with Xcode 26.6 and the iOS 26.5 SDK. Both uploads drew Apple's warning
ITMS-90725: from April 2027, App Store Connect refuses an upload or submission that was not built
with the iOS 27 SDK or later (Xcode 27 or later). An earlier version of this paragraph said that if
the image had not moved by then, "the workflow has to select it". That was wrong. The `macos-26`
image carries Xcode 26.0.1 through 26.6 and no Xcode 27 at all, so no `xcode-select` on it can help.
Xcode 27 ships only on a separate runner LABEL, `xcode-27` (arm64 only, on a macOS 27 base).

So the fix (task #163) is a label plus a pin:

- **The label.** The two jobs that compile, `simulator` and `device`, run on `runs-on: xcode-27`.
  The upload jobs compile nothing and stay where they were: `submit-testflight` on `macos-latest`
  (altool) and `submit-app-review` on `ubuntu-24.04`.
- **The pin.** The first step of each compile job, `Select the pinned Xcode`, runs `xcode-select` on
  `/Applications/Xcode_<IOS_XCODE_VERSION>.app`. `IOS_XCODE_VERSION` is set once at the top of
  `build-ios.yml` to 27.1, the version Expo's own `sdk-58` EAS image builds with. It is a point
  release rather than the image default because the default moves with image updates, and that
  would change the compiler between two builds of the same commit. If the pinned Xcode is missing
  from the image, the step fails and lists what is installed. It never falls back.
- **The guard.** `.github/scripts/verify-ios-sdk.sh` reads `DTSDKName`, `DTPlatformVersion` and
  `DTXcode` from the built app's `Info.plist`, and `scripts/checkIosSdk.mjs` fails the run when the
  SDK or the Xcode major is below `MINIMUM_IOS_SDK_MAJOR` (27). It runs in three places:
  - the simulator job, so the weekly cron catches a drift first
  - `verify-ios-signature.sh` in the device job, on the exported `.ipa`
  - `verify-ios-signature.sh` again in `submit-testflight`, right before altool
- **The test.** `tests/unit/buildWorkflow.test.ts` holds the two `runs-on` labels and
  `IOS_XCODE_VERSION` to the same major, and that major to the floor. A `runs-on` edit back to
  `macos-latest` therefore fails on the pull request rather than in an Apple email.

The EAS fallback needs none of this: Expo's `sdk-58` and `latest` images already build with Xcode
27.1.

**Moving to the next Xcode:**

1. Change both `runs-on` labels and `IOS_XCODE_VERSION` in one commit. `runs-on` cannot read `env`,
   so they are separate literals, and the unit test fails if they disagree.
2. Expect one cold `pod install`. The CocoaPods cache key and its `restore-keys` carry
   `IOS_XCODE_VERSION`, so Pods prepared by one Xcode never restore into a build by another.
3. When Apple raises the floor, raise `MINIMUM_IOS_SDK_MAJOR` in `scripts/checkIosSdk.mjs`.

To see what a build actually used, read the `Select the pinned Xcode` step, which names the Xcode
and the iOS SDK, and the `iOS SDK floor` line, which prints the three stamps.

Linking against the iOS 27 SDK also changes behaviour. Expo's SDK 58 changelog says iOS 27 requires
the scene-based lifecycle (already generated here) and "makes iPhone apps resizable", and that
`requireFullScreen` no longer opts an app out of resizing. `app.config.ts` sets
`orientation: 'portrait'` and `supportsTablet: false`, so check on an iOS 27 device that the app
stays portrait or resizes cleanly when rotated.

`cli.appVersionSource: "local"` is a CLI-wide setting, not an Android-only one, so `ios.buildNumber`
in `app.config.ts` is hand-bumped for the same reason `android.versionCode` is. App Store Connect
rejects a build number it has already seen, so bump it before every upload;
`scripts/checkAppStoreBuild.mjs` checks this before the archive rather than after.

## Android release and Google Play Console

Android release builds are off EAS cloud builds, so signing and versioning are handled by us
rather than by EAS. **The normal path is the `build-android.yml` workflow** (see CI builds); the
manual procedure below is the fallback for when you need a bundle without a runner.

- **`cli.appVersionSource: "local"`** in `eas.json` (not `"remote"`). `android.versionCode` in
  `app.config.ts` is a hand-bumped, code-reviewed integer, not a value EAS tracks server-side.
  Bump it before every Play upload; it must exceed whatever is currently live on the internal
  track. **Enforcement:** `tests/unit/appConfigBrand.test.ts` checks the value is a positive
  integer, and `scripts/checkPlayVersionCode.mjs` (run by the workflow's submit job) asks the Play
  Developer API whether the code is already spent and fails the submit if it is. Nothing can check
  this from a dev box offline, because the answer lives in Play Console.
- **Upload keystore.** A dedicated `kangentic-upload.jks` keystore (PKCS12 format) lives in a directory outside
  the repo (never committed - `.gitignore` also backstops `secrets/` and `*service-account*.json`
  in case a download lands in the wrong place). Treat `secrets/` as the real backstop and always
  move a freshly downloaded credential into it: Google Cloud names service-account keys
  `<project>-<hash>.json`, which the `*service-account*.json` glob does not match unless you
  rename the file. Losing the keystore means a Play support keystore-reset
  round-trip, so back it up outside the repo too. It is intentionally separate from any
  EAS-managed Android credentials: the `development` and `preview` dev-client builds are signed
  differently, so a device with one of those installed must uninstall it before installing a
  Play-internal-track build, or the install fails with a signature mismatch.
- **Building a signed release bundle.** `android/` is a gitignored CNG artifact; never hand-edit
  `android/app/build.gradle` to reference the keystore, and never patch the generated tree to get
  a failing build to pass. Fix `app.config.ts` or a config plugin and regenerate instead.
  Regenerate first, because a stale `android/` ships whatever `versionCode` it was generated with,
  not the one you just bumped:

  ```
  npx expo prebuild --platform android
  ```

  Then pass signing details as injected Gradle properties, which override the generated project
  without touching it (run from `android/`, where the generated `gradlew` wrapper lives):

  ```
  cd android
  gradlew :app:bundleRelease -PreactNativeArchitectures=arm64-v8a -Pandroid.injected.signing.store.file=<path to kangentic-upload.jks> -Pandroid.injected.signing.store.password=<password> -Pandroid.injected.signing.key.alias=kangentic-upload -Pandroid.injected.signing.key.password=<password>
  ```

  `-PreactNativeArchitectures=arm64-v8a` is a **Windows-only workaround**, and it is now known to
  be exactly that. An unscoped `gradlew` build compiles all four ABIs and fails on 32-bit
  `armeabi-v7a` on Windows, but the first unrestricted CI run on Linux built every ABI cleanly:
  `arm64-v8a`, `armeabi-v7a`, `x86`, `x86_64`, verified by inspecting `lib/` inside the artifact.
  So the failure was a symptom of the Windows path-length problem, not a real ABI constraint.

  Two consequences. Keep the flag for a local Windows build, where the failure is real. And do
  **not** ship a locally built Windows AAB past the internal track: it carries arm64-v8a code
  only, so 32-bit ARM and x86/x86_64 devices (older phones, Chromebooks, x86 emulators) cannot
  install it. A CI-built bundle has no such limitation, which is the supported path for any track
  beyond internal.

  A task worktree builds this too, up to the checkout root length in "Local Android builds work
  from any path". Passing passwords inline leaks them to shell history; prefer a user-level
  `gradle.properties` outside the repo, or `ORG_GRADLE_PROJECT_*` environment variables, for
  anything beyond a one-off build.
- **Submitting.** The normal path is the `build-android.yml` workflow's `submit_track` input,
  which uploads through the Play Developer API and holds behind the `google-play` environment's
  approval gate. For a manual submit from a dev box, `eas.json`'s `submit.production.android` sets
  `track: "internal"` and `releaseStatus: "completed"` but deliberately carries no
  `serviceAccountKeyPath`, because that path is machine-specific and the key must never be
  committed. Submit a locally built bundle with `eas submit --platform android --path <local .aab>`;
  `--path` names the bundle, not the key. That route authenticates to Expo; the workflow does not.
- **First upload is manual.** The Google Play Developer API (what `eas submit` and the workflow's
  submit job both call) only works once an app has at least one release; the very first AAB for a
  new package name has to go through the Play Console UI by hand. Do that one-off before using the
  submit job, so the workflow's first real run is not also the app's first-ever release.
- **Play Console service account.** A dedicated `play-publisher` service account (no GCP IAM
  roles) holds app-scoped permissions in Play Console -> Users and permissions, one per thing CI
  does: **View app information** (the version-code check), **Release apps to testing tracks**
  (granted in July 2026, after the first API release failed at its commit on 2026-07-28),
  **Release to production** (2026-10-08, the same failure one track up), and **Manage store
  presence** (2026-11-12, for task #149), which the listing-screenshot upload needs and the
  release permissions do not include. Without it the `Listing images (Google Play)` job fails
  with a 403 naming it, and the release itself is unaffected. Play has enforced a missing
  permission only at the commit before, so the 403 can arrive after the uploads appear to
  succeed. Google says a permission change can take up to 24 hours to propagate; this one let a
  commit through about five minutes after it was saved.
- See [docs/privacy-policy.md](privacy-policy.md) and [docs/store-listing.md](store-listing.md)
  for the store-facing text already prepared.

## Firebase and remote push

`app.config.ts` only sets `android.googleServicesFile` when `google-services.json` exists at the
repo root. The file is gitignored, so a build without it succeeds and simply ships with remote
push inert. That is deliberate: a missing Firebase config must never break a build.

To wire it up:

1. Create (or open) the Firebase project. It can attach to the existing `kangentic-mobile` Google
   Cloud project, which is where the `play-publisher` service account already lives.
2. Add an Android app with package name **`com.kangentic.mobile`**, matching `app.config.ts`.
3. Download `google-services.json` and drop it at the repo root. It stays gitignored.
4. For CI, store it base64-encoded as the `GOOGLE_SERVICES_JSON` GitHub secret:

   ```
   base64 -w 0 google-services.json
   ```

   On Windows PowerShell:

   ```
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("google-services.json"))
   ```

Delivering a push additionally needs the FCM V1 service-account key uploaded to the Expo project's
Android push credentials, because the app sends through Expo Push rather than talking to FCM
directly (see "Expo is in the delivery path" in [docs/security.md](security.md) for why, and what
Expo can and cannot see). Generate the key from the Firebase Admin SDK service account:

```
gcloud iam service-accounts keys create <output.json> --iam-account=firebase-adminsdk-fbsvc@kangentic-b43ff.iam.gserviceaccount.com --project kangentic-b43ff
```

Then register it with Expo. Use the CLI, not the dashboard:

```
eas credentials --platform android
```

and take this exact path, which is not obvious:

1. build profile: any (`production` is fine). The credential attaches to the application
   identifier, not the profile.
2. **Google Service Account** - *not* "Push Notifications (Legacy)", which manages the deprecated
   FCM legacy API key that Google is switching off.
3. **Manage your Google Service Account Key for Push Notifications (FCM V1)** - *not* the "for
   Play Store Submissions" entry directly above it. Same key type, different purpose.
4. **Set up a Google Service Account Key for Push Notifications (FCM V1)**, then give it the
   absolute path to the JSON.

Expect `Google Service Account Key assigned to com.kangentic.mobile for FCM V1`.

**Do not use the dashboard's "New Application Identifier" wizard for this.** It is the EAS Build
credentials flow, it hard-requires uploading an Android upload keystore ("You must upload a
keystore file"), and there is no skip. We do not build on EAS, so uploading `kangentic-upload.jks`
there would put a second copy of the Play signing key in a third party for no benefit. The CLI path
above reaches the FCM slot without touching the keystore, which is why it is the documented route.

Two service accounts stay deliberately separate: `firebase-adminsdk-fbsvc@kangentic-b43ff` is the
FCM V1 key held by Expo for push, and `play-publisher@kangentic-mobile` is the narrower Play
publishing key held only as a GitHub secret, with no FCM rights. Do not consolidate them, even
though the `eas credentials` prompt mentions both uses in one sentence.

Expo Push itself is free: no per-notification charge, no paid plan requirement, and a rate limit
(around 600 notifications/second/project) far above anything this app will produce.

Until all of this exists, `build-android.yml` emits a warning on every run and the resulting
binary cannot receive remote notifications.

### Verifying a push landed (Android)

A push has THREE ways to look delivered and be broken, and none of them shows up in the app: the OS
can draw the notification instead of us, nothing can run at all, or our own task can start and take
the process down with it. One logcat line separates the first two, so check it before debugging
anything else. The third looks exactly like "no push arrived" and is covered at the end of this
section.

#### First, get the phone into a state where a push can arrive

Three device states produce no notification for three completely different reasons, and **two of
them are not bugs**. Getting this wrong invalidates every conclusion below, so settle it first.

- **Force-stopped: no push is delivered at all.** `adb shell am force-stop` puts the app in
  Android's *stopped state*, which excludes it from broadcasts, so FCM never reaches it. Observed
  directly - every delivery attempt logged
  `W/GCM: broadcast intent callback: result=CANCELLED for Intent { act=com.google.android.c2dm.intent.RECEIVE ... pkg=com.kangentic.mobile }`
  and nothing else happened. **A working push is indistinguishable from no push here**, which makes
  force-stop the most misleading possible way to test the killed-app path, and it is the obvious
  thing to reach for. Use `adb shell am kill com.kangentic.mobile` instead: it ends the process
  without setting the stopped flag. `am kill` spares a process holding a foreground service, so the
  connection keepalive has to be gone first; confirm with `adb shell pidof com.kangentic.mobile`.
  Launching the app once clears the stopped flag again.
- **Foregrounded: the task runs and deliberately posts nothing.** The receive task suppresses its
  display whenever the app is provably active, so logcat shows
  `Finished task 'kangentic-background-push'` with no `notification_enqueue` after it. That is the
  gate working, not a failure. Observed: nine task runs, zero notifications, because the app was
  open on screen.
- **Backgrounded with the channel still established: the DESKTOP never sends.** It suppresses
  remote push to any device with a live bridge session, and `localNotifier.ts` fires over the
  socket instead. A real remote push needs the channel down, which means waiting out the
  five-minute `BACKGROUND_KEEPALIVE_MAX_MS` ceiling. **Wait it out with the screen ON.** The
  ceiling's timer half rides a Choreographer frame callback, and the wall-clock half only fires
  on a wake source that reaches JS - the desktop's ~2 minute rekey, or a transport state change.
  On a dark, idle phone the teardown can take the ceiling plus a rekey interval. Partly
  measured since: on an API 36 emulator with the display verifiably off
  (`mWakefulness=Asleep`), the timer half still fired on time (300022 ms against 300007 ms with
  the display on). A plugged-in emulator never deep-sleeps, though, so on a real phone left
  dark and unplugged the advice stands until someone measures it.

**Checking the foreground service directly**, which is the one reading that does not depend on
what JS believes: `adb shell dumpsys activity services com.kangentic.mobile`. It reports the
native service state, so it is how you tell "the ceiling fired" from "the ceiling fired and the
service survived it" - the distinction MOBILE-3 turned on. Pair it with `adb shell pidof
com.kangentic.mobile`: a process still alive well past the ceiling is the symptom. Note a phone on
USB never enters Doze, so use wireless adb (`adb tcpip 5555`, `adb connect`) for anything that has
to reproduce a genuinely idle device.

**The native stop alarm, and how to prove it on a device.** Every service start arms an
AlarmManager alarm 7 minutes out (`modules/foreground-service-guard`; the why is in
`docs/architecture.md`). If it fires, it stops the service from native code whatever the JS thread
is doing. Two more readings go with the `dumpsys activity services` one:

- `adb shell dumpsys alarm` lists it under the package as an `ELAPSED_WAKEUP` alarm whose
  operation targets `ForegroundServiceGuardReceiver`, with its window. A stop cancels it, so it is
  present only while a keepalive is up.
- When it fires, logcat carries one line under the tag `KangenticFgsGuard`:
  `adb logcat -s KangenticFgsGuard`.

To prove the alarm, JS must not be able to stop the service, and that has to be a condition you
set rather than a hope. A trace build (`EXPO_PUBLIC_KANGENTIC_CONNECTION_TRACE=1`) has three
switches in Settings, under Connection trace, and two of them serve this run. **Keepalive
ceiling** off disarms both JS halves of the ceiling. **Native stop alarm** off skips the arm,
which is the control arm. Both act on the next keepalive, so flip them before pressing HOME. The
third, **Stop-settle wait**, is MOBILE-J's control arm and is described under "Reproducing
MOBILE-J" below; leave it on here. Then shorten Android's budget so the control
arm reproduces MOBILE-3 within the session:

```
adb shell am compat enable FGS_INTRODUCE_TIME_LIMITS com.kangentic.mobile
adb shell device_config put activity_manager data_sync_fgs_timeout_duration 1200000
```

Restore it afterwards with `adb shell device_config delete activity_manager
data_sync_fgs_timeout_duration`. With the ceiling off and the alarm on, press HOME. The service
should still be listed at about 6 minutes. It should be gone somewhere between 7 and about 12.25
minutes (the alarm is inexact; `dumpsys alarm` shows the window), with the receiver line in
logcat, and the 20-minute budget should pass with no crash. Then foreground and background once
more and confirm a fresh `ForegroundService` appears with no crash. That is the static-state trap
the receiver's STOP action exists for (see the Kotlin header). Know the limit of that check: the
`'active'` transition also resolves JS's parked notifee runner, whose completion callback clears
the same static. So a pass shows the realistic path is safe, but it cannot tell you which of the
two cleared it. With the alarm off as well, the process should die at about 20 minutes with the
FGS timeout exception, which is MOBILE-3 on demand.

**Measured** on 2026-10-06 (task #104), with a trace release build on the `kangentic_tablet_36`
AVD (API 36, demo-paired, screen kept on so uptime tracked the wall clock). One run per arm, so
every figure below is a single sample of an inexact alarm, not a range. This run was at the
ORIGINAL 10-minute alarm setting:

| Arm | Started | Native stop | Outcome at the 20-minute budget |
| --- | --- | --- | --- |
| Ceiling off, alarm on | 18:46:59 | 19:04:28, `stop alarm fired; notifee stop action sent`; ActivityManager logged `Stop FGS timeout` 2 ms later | No crash; process alive at 19:08:32 |
| Ceiling off, alarm off (control) | 19:10:19 | none | `FGS (dataSync) timed out` at 19:30:19, then `ForegroundServiceDidNotStopInTimeException` and `Process ... has died` 10 s later |

The alarm fired at the very end of its window (+7m30s, 75% of the delay), 17m29s after the start,
not at 10 minutes. That is why the delay was then cut to 7 minutes. A reading after the change
(`dumpsys alarm` right after HOME) showed due +6m55s, window +5m15s, latest +12m11s: the same 75%
ratio. Budget for the worst case when choosing a shortened OS budget. The foreground stop between the arms showed up in `dumpsys
alarm`'s removed-alarms history as `Reason=alarm_cancelled`, the normal stop cancelling the
alarm. `dumpsys activity services` also reports `stopIfKilled=true` on notifee's service record,
the system's own view of `START_NOT_STICKY`. Two traps from the run: `am compat enable` kills the
app on purpose ("Killing package ... PlatformCompat overrides"), so relaunch before flipping the
switches. And never install over an emulator another board task is measuring on: check `dumpsys
package com.kangentic.mobile`'s `lastUpdateTime` first.

A follow-up run the same evening, with both switches at their defaults (ceiling and alarm on),
asked whether the JS ceiling timer stalls without a display. It does not, on this emulator:

| Display | Keepalive start | `ceiling-timer` | Alarm |
| --- | --- | --- | --- |
| On | 20:19:31 | 20:24:31, `elapsedMs=300007` | `Reason=alarm_cancelled` 5 ms later |
| Off (`mWakefulness=Asleep`, `Display State=OFF`) | 20:25:18 | 20:30:18, `elapsedMs=300022` | `Reason=alarm_cancelled` 8 ms later |

So "no display, so no frames" does not stall the ceiling, and on the healthy path the JS stop
cancels the alarm long before it would fire. The emulator was plugged in and never deep-slept,
so a real phone left dark and unplugged is still unmeasured. Do not expect that run to explain
the field crashes, though. This is inferred, not measured: deep sleep pauses the uptime clock the
dataSync budget accrues on AND the clock JS timers run on, so it cannot starve one without the
other. A phone that reached 6h of budget was awake roughly 72 times longer than the 5 minutes the
ceiling needed. The likelier cause is that the JS thread never ran the stop at all (hung, or a
React instance gone while the service lived on), which neither an emulator nor a dark-phone run
reproduces.

**Reproducing MOBILE-J**, the other half of notifee's contract: a keepalive start that the system
brought down before it reached `startForeground`, because the STOP sent just before it had not run
yet. `docs/architecture.md` has the mechanism. Reproducing it needs three things: an established
connection (the demo pairing does it), a trace build so the control arm can turn the fix off, and
a burst of resume-and-pause pairs so the main thread is busy when the STOP is queued. **A stop and
a start declared on an idle app do not reproduce it**: the STOP runs first. That was tried first
and read "no crash" for exactly that reason.

1. Build and install a trace release build:
   `EXPO_PUBLIC_KANGENTIC_CONNECTION_TRACE=1 npx expo run:android --variant release --no-bundler`.
   Grant notifications (`adb shell pm grant com.kangentic.mobile android.permission.POST_NOTIFICATIONS`)
   so the keepalive gate opens, and demo-pair if the install is not paired.
2. For the control arm, open Settings, turn **Stop-settle wait** off under Connection trace, then
   go back and open a task (its terminal lens is the field event's screen, and its WebView makes
   every resume heavier). The switch lives in memory, so a relaunch turns it back on.
3. Background the app with the launcher, wait a few seconds for the keepalive, then send the
   burst in ONE device shell, so no host round trip spaces the pairs out:

   ```
   adb shell "for round in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do am start -n com.kangentic.mobile/.MainActivity > /dev/null; am start -a android.intent.action.MAIN -c android.intent.category.HOME > /dev/null; done"
   ```

4. Read `adb logcat -b crash -d` for the exception, and `adb logcat -d -s ActivityManager:*` for
   "Bringing down service while still waiting for start foreground", which is what names the path:
   a stop ran while a start was owed. With the wait on, `[connection-trace] fgs-stop-settle` lines
   under `ReactNativeJS` give each wait's `waitedMs`, and `dumpsys activity services
   com.kangentic.mobile` after a burst that ends in the background should show the keepalive
   `isForeground=true`, which rules out the silent version (a start the system waived because the
   service was still foreground, then lost to the STOP).

**Measured** on 2026-11-21, one trace release build of the fix, the demo pairing, Pixel 7 device
profiles, `default` images. A run is one fresh launch and up to three bursts:

| Image | Screen | Wait | Result |
| --- | --- | --- | --- |
| API 36 (`kangentic_profile`) | Settings | Off | Crash in 3 of 3 runs, each within the first few pairs |
| API 36 (`kangentic_profile`) | Settings | On | No crash over 60 pairs; 44 waits, 0 to 81 ms, median about 8 ms |
| Android 17, API 37 (throwaway AVD) | Settings | Off | No crash over 60 pairs; every STOP ran before the next start |
| Android 17, API 37 (throwaway AVD) | Terminal lens | Off | Crash in 3 of 3 runs, with the field event's `Handler` frames (`dispatchMessageImpl:142`, `dispatchMessage:125`) |
| Android 17, API 37 (throwaway AVD) | Terminal lens | On | No crash over 80 pairs; 38 waits, 1 to 498 ms, median about 35 ms |

Two traps from the run:

- **A control crash can repeat itself with no JS at all.** Android restarts a crashed service
  with the dead process's owed start and its STOP, and in one API 36 run that brought the service
  down again 0.4 s into the next process, before its JS started. Count crashes per burst, not per
  log line.
- **Maestro's `launchApp` force-stops the app**, which clears a pending restart like that one. Its
  "Bringing down" line then appears at the start of the next arm's log with no crash after it,
  because the process it belonged to is already gone. Check the timestamps against the arm's
  `Start proc` line before counting it.

The state you want is: launched at least once since any force-stop, then backgrounded or killed
with `am kill`, with no established channel.

#### Then read the tag

`notification_enqueue` is an Android **EventLog** tag, so it is written to the `events` buffer, not
the default main/system/crash ones. Read it with the buffer named explicitly, or a working push
looks like no push at all:

```
adb logcat -b events
```

Use `-b all` to see it alongside the `TaskService` lines below in one stream. With the phone on USB
and that running, send a push and find the `notification_enqueue` event. **Read the notification
record's `tag` field** (the value in the event payload, not an `adb logcat -s` filter tag):

- **Tag `NULL`, with an integer id** - the app posted it through Notifee. This is the working path.
  The line that actually proves OUR task ran is
  `TaskService: Finished task 'kangentic-background-push' with eventId '<id>'.`
  (`expo-task-manager`'s `TaskService.notifyTaskFinished`). That is the one to grep for: it names the
  task, so it cannot be confused with any other headless work.

  Do not settle for the surrounding bracket. `TaskService: Started headless task <id> to keep JS
  timers alive for '<appScopeKey>'` and `Finished headless task <id> for '<appScopeKey>'`
  (`TaskService.invokeStartHeadlessTask` and `maybeFinishHeadlessTask`) are the timer-keepalive
  pair, and neither carries a task name: they say a headless JS context started and stopped for this
  app, NOT that `kangentic-background-push` itself ran.
- **Tag `FCM-Notification:<number>`** - the FIREBASE SDK drew it, which means the message carried an
  FCM `android.notification` block, which means `onMessageReceived` was never called and our task
  never ran. The payload was silently dropped. The cause is on the DESKTOP send path: a `title`,
  `body`, or `channelId` on an Android message (see the notification pipeline in
  [architecture.md](architecture.md)).

This is exactly what a blank tray row is. A notification with no renderable content makes SystemUI
substitute the string "Expand to view", and expanding shows nothing, because there is nothing to
render. That string is not ours and greps to nothing in this repo, which is a good way to lose an
afternoon.

When a row looks empty, confirm what was actually posted:

```
adb shell dumpsys notification --noredact
```

Read `android.title`, `android.text`, `contentView`, `channelId`, and the record's `tag` for each
`NotificationRecord` belonging to `com.kangentic.mobile`. All-null title/text plus a
`FCM-Notification:*` tag is the failure above. Note FCM sets its own `timeout=PT72H`, so bad rows
linger for three days rather than clearing on their own.

Check which build you are actually looking at first - `adb shell dumpsys package com.kangentic.mobile`
for `versionName` / `versionCode` - because the notification stack's behaviour depends on the
`expo-notifications` version inside the APK, and a device on an older dependency tree invalidates
every conclusion above.

#### Third: nothing logged at all, because the task killed the process

**Measured 2026-09-13**, first on a Pixel running the Play build and then reproduced on an emulator
release build. A push to a KILLED app ran our task, threw an uncaught `NullPointerException` on the
Java side, and killed the FCM broadcast process. Nothing rendered, no `notification_enqueue` was
written, and the working-path line `TaskService: Finished task 'kangentic-background-push'` never
appeared either. Against the tag table above, that reads as "the message never arrived". It had been
shipping since background push first went out.

**The discriminator is in the same `events` buffer you are already reading.** A crash on this path
writes `am_crash` for `com.kangentic.mobile`, and after two of them ActivityManager writes
`am_proc_bad` and stops restarting the process, so the symptom gets *worse* the more you test:

```
adb logcat -b events
```

An `am_crash` with no `notification_enqueue` is this failure. No `am_crash` and no `TaskService:
Finished task` line is the genuine no-delivery case, unless `TaskService` logged a warning instead.
Since `expo-task-manager` 58.0.16 a task that did not run can say so, in the default buffer rather
than `events` (read out of the source, not seen on a device):

- `Task 'kangentic-background-push' did not run, because ... Error code: ERR_TASK_NOT_DELIVERED.`
  The push reached the app and JavaScript never picked it up: the app did not load, its React
  instance was destroyed before the event reached JavaScript, or no `defineTask` was registered
  within 2 minutes of a task manager receiving the event.
- `Error code: ERR_TASK_INTERRUPTED.` The task had started and its React instance was destroyed
  under it.
- `Headless app loader is not available, the task event for '<appScopeKey>' stays queued.` The
  stripped-loader case below. No error code follows, because the 2 minutes start only when a task
  manager receives the event.

**Cause (measured, then confirmed by the fix).** R8 strips
`expo.modules.adapters.react.apploader.RNHeadlessAppLoader`. Nothing references it statically:
`AppLoaderProvider` resolves it by name from a manifest meta-data string through `Class.forName`, so
minification sees an unused class. `expo-task-manager` then dereferenced the resulting null at
the `loadApp` call in `TaskService.executeTask`, the one call site of three in that file that was
unguarded. The fix was the `-keep` rule in `app.config.ts` plus a null guard in
`patches/expo-task-manager+<version>.patch` (57.0.17 until the SDK drift bump of 2026-09-18, then
57.0.19 until the one of 2026-10-03, then 57.0.21 until the one of 2026-11-05, then 57.0.22 until
SDK 58, then 58.0.13 until 2026-11-11 and 58.0.14 until 2026-12-04; the call site was still
unguarded at all of them. The hunk applied unchanged each time except at 58.0.13, where upstream
renamed the Java package to lowercase `expo.modules.taskmanager`, so the patch's paths and index line
were regenerated). Upstream shipped the same guard as expo/expo#54355 in 58.0.15, so the
drift bump of 2026-12-04 dropped that hunk, and `tests/unit/expoTaskManagerPatch.test.ts` pins
that the lockfile installs 58.0.15 or later. **The `-keep` rule is still load-bearing**: with
upstream's guard a stripped loader no longer crashes the process, but the push stays queued and
never renders. `tests/unit/appConfigPushDelivery.test.ts` pins it, along with the
`expo.autolinking.buildFromSource` entries in `package.json` that the patch is inert without, because
removing the rule breaks push with a green pipeline and no other signal, and removing the entries
drops the patch the same way. The patch file stays for the keepalive guard described below, which
upstream does not have.

**Why no tier caught it, which is the part worth remembering.** It needs a release build (there is
no R8 in a dev client) AND a killed app (a connected phone is presence-suppressed by the desktop,
and "Stay connected" mode's local notifier covers the backgrounded case). Sentry cannot see it at
all: `Sentry.init()` runs from JS, and JS never starts on a headless Java crash path. So the only
instrument that reports this is `adb logcat -b events`.

**A correction, kept here because the reasoning is the reusable part.** The R8-stripping hypothesis
was raised early and then wrongly dismissed, on the grounds that logcat showed no
`Cannot initialize app loader` message. That was an argument from an ABSENCE: on the crashing build
that line is written to `System.err` microseconds before the NPE kills the process, so it is lost
before it flushes. Once the null guard kept the process alive, `ClassNotFoundException:
RNHeadlessAppLoader` appeared immediately and confirmed the original hypothesis. **A missing log line
on a path that crashes is not evidence of anything.** Stop the crash first, then read the logs.

`-keepattributes SourceFile,LineNumberTable` (also in `app.config.ts`) is why this was diagnosable
at all. Without it the crash frame read `TaskService.executeTask(...:134)`, a line number that
resolves to nothing in either the source or the 73 MB production mapping file.

#### Fourth: a WARM app crashed on two pushes close together (Sentry MOBILE-M)

**Seen 2026-11-30**, once, on a user's 1.6.1 install from Play. The app had been in the background
for about 12.6 hours with its process still alive, so this was not a cold headless launch. A push
threw a `NullPointerException` at `TaskService.executeTask`, inside `appEvents.add(eventId)`, on
Firebase's intent worker thread, and the uncaught exception killed the process. That push never
rendered. Unlike the killed-app crash above, Sentry DID see this one: the process was warm, so
`Sentry.init()` had already run and the Android SDK's uncaught-exception handler caught it.

**Cause (read out of the source, not reproduced).** `sEvents`, expo-task-manager's static map of
the events in flight, was a plain `HashMap` with no lock. `executeTask` runs on whichever thread
delivered the event (Firebase's worker for a push). `notifyTaskFinished` runs on the expo-modules
`AsyncFunction` queue, a separate `HandlerThread`. `executeTask` read `sEvents.get(appScopeKey)`
twice, and a finish that emptied and unmapped the list between the two reads made the second read
null. The trigger is inferred, not observed: two pushes close together, such as a sealed clear
followed by a new wait, so that push N+1 arrives while push N's JS task is reporting finished. The
receive task awaits the decrypt, the clears, the channels and the display before it returns
(`src/notifications/backgroundPushTask.ts`), so that window is real.

**The fix is a lock, and it is upstream since 58.0.16** (expo/expo#45029). Our patch carried its own
version from 2026-11-30 until the drift bump of 2026-12-30 (task #196) took 58.0.17 and dropped those
hunks. Upstream's `TaskService.java` puts every `sEvents` and `sTaskCallbacks` access under
`synchronized (sEvents)`: `executeTask` reads the list once and adds to it in the same critical
section, and `finishEvent` empties and unmaps it in one.

**One piece is still ours.** The finish runnable that ends the JS-timer keepalive does not look at
`sEvents` again upstream. If a new batch goes live after a finish was posted, that batch's start
runnable can find the old keepalive running and keep it, and the finish then ends it under live
events, which lets background JS timers pause mid-task. This is read from the 58.0.17 source and has
not been reproduced. The patch is now that one early return in `maybeFinishHeadlessTask`.

`tests/unit/expoTaskManagerPatch.test.ts` pins both halves: the early return and the patch file's
existence, and that the lockfile installs 58.0.16 or later. Without the second, the one small hunk
could still apply to an older release and quietly bring this crash back. SDK 59 needs its own look:
59.0.0 lacks the lock and 59.0.1 has it (read from both published sources), so the test refuses any
other major until its `TaskService.java` is read.

**A null guard at the `add` is NOT this fix.** It stops the exception and keeps the race: the event
lands in a list that is already out of the map, or in a fresh list while `isFirstEvent` stays false,
which skips the keepalive start and lets background JS timers pause mid-task.

**No device test can prove it; only Sentry can show it failed.** A device burst (several waits and
their clears, sent quickly to a backgrounded release build) supports the fix but cannot prove it,
because the race depends on timing. A new MOBILE-M event on a build that carries the lock (ours from
2026-11-30, upstream's from task #196) means the fix did not hold.

## Usage analytics (Umami)

Since task #173 the store builds send a page view per screen and nine named events to Kangentic's
own Umami server (`https://analytics.kangentic.com/api/send`, website
`e19c12ef-3990-42d6-b835-98ea37a5fdec`, hostname `mobile.kangentic.com`; the server is
`kangentic-relay` #26 and its `analytics/README.md` runbook). What may leave, and why, is in
`.claude/rules/usage-analytics-scope.md` and the Usage analytics section of
[docs/security.md](security.md); the code is `src/analytics/`, and only `analytics.ts` posts.

**Which builds send.** Only a build carrying `EXPO_PUBLIC_KANGENTIC_ANALYTICS=1` and not
`__DEV__`. `build-android.yml` exports it for the `production` profile when it is not a crash
test, and `build-ios.yml` for its `device` job; nothing else does (`tests/unit/buildWorkflow.test.ts`
pins all of it, `eas.json` and `e2e.yml` included). So a build from source, a dev client, the mock
rig, the store capture, a crash-test or NSE-probe run and every CI emulator and simulator send
nothing. **The EAS cloud fallback (`eas build --profile production`) sends nothing either**: the
flag is not in `eas.json`, deliberately, so a release cut that way has no usage analytics.

**Nothing leaves until three things are known:** the analytics ID and the switch (read from the
settings store once it hydrates, which is when `app/_layout.tsx` calls `startAnalytics()`), the
pairing (the trust anchor read; nothing at all while it is the reviewer demo), and a first page.
Up to fifty payloads wait in memory until then. A POST that fails is dropped: no retry, no disk,
no Sentry. While the server is unreachable (`kangentic-relay` #26 tracks its Cloudflare Tunnel),
every POST from a store build fails that way: each is one request and one ten second timer, then
nothing kept (read from `postToUmami` in `src/analytics/analytics.ts`, not measured).

**A Keychain that refuses means nothing is sent, by design.** The ID is kept only once it is
stored, so a read that throws or a write that fails leaves it null, and `startAnalytics()` then
never starts the client (a payload with an ID that changes every launch would count a new visitor
each time). An UNSIGNED iOS simulator build is exactly that case: it has no entitlements, so every
Keychain call fails with -34018 ("Client has neither application-identifier nor
keychain-access-groups entitlements"). The first iOS proof run for task #173 built that way and
its sink received nothing from the app. A simulator build that is meant to send has to be ad-hoc
signed, which `build-ios.yml` does with `SIGN_AD_HOC` for its screenshot and probe runs.

**New users: `first_launch` (task #178).** Umami has no new-users figure a board can show, and
its visitor count runs high on phones: Umami 3.5.1's session id hashes the IP address, the
User-Agent, a salt and the distinct id, so a phone moving between Wi-Fi and cellular counts as a
new visitor ([distinct IDs](https://docs.umami.is/docs/distinct-ids)). A Goal on an event each
install sends exactly once counts new installs however Umami splits them, so the app sends
`first_launch`, with no data, once per install:

- **When.** `hydrate` in `src/state/settingsStore.ts` sets the in-memory `isFirstLaunch` only when
  it made and stored a new analytics ID AND found no other saved setting, and `startAnalytics()`
  tracks the event once if it is set. A read-back ID never fires it, and neither does a failed
  write (no ID, so the client never starts) or a setting read that throws (it cannot say whether
  that setting was saved, so it is not taken for unsaved).
- **Why the saved-setting check.** v1.8.0 was the first build to make an ID, and it went to the
  stores on 2026-12-06. An install that updated past it without opening it makes its first ID on a
  later build, and is not new. Any saved setting says the install ran before: an install that
  ever paired has `settings.hasRequestedNotificationPermission`, written when its first session
  asks, and a changed setting leaves its key. hydrate reads every key anyway, so this costs no
  read. **Known overcount:** an upgrade that never paired and never changed a setting still
  counts as new once.
- **Reinstalls.** Android clears the Keystore on uninstall, so a reinstall makes a new ID and
  counts as new. On iOS the Keychain outlives an uninstall, so a reinstall keeps its ID and is not
  new. An iPhone restored from a backup onto another phone carries its settings but not the
  device-bound ID, so it makes a new ID and is not new either. The owner accepted the first two
  for task #173; the privacy policy says them.
- **Spent like `app_launch`.** If the Usage analytics switch is off at that launch, or the pairing
  is the reviewer demo, the client drops it and nothing sends it later.
- **The Goal.** `kangentic-relay` adds a "New users" Goal on `first_launch` to the Mobile and
  Overview boards in `analytics/scripts/setup.mjs`. Counting starts with the first store build
  that carries the event, so earlier installs are never counted.

**Pointing a build at a local sink.** `EXPO_PUBLIC_KANGENTIC_UMAMI_URL` replaces the server
(trailing slashes trimmed; the app appends `/api/send`), as the desktop's `KANGENTIC_UMAMI_URL`
does. To watch what a build sends, without touching the repo:

1. A sink that records each request's method, headers and body: a dozen lines of `node:http`
   listening on `127.0.0.1:8787` and appending one JSON line per request.
2. A spare AVD that is NOT demo-paired, since the demo sends nothing (a throwaway one is a
   fresh unpaired install), and `adb -s <serial> reverse tcp:8787 tcp:8787`.
3. In ONE PowerShell process (environment variables do not survive between tool calls), set
   `EXPO_PUBLIC_KANGENTIC_ANALYTICS=1`, `EXPO_PUBLIC_KANGENTIC_UMAMI_URL=http://localhost:8787`
   and `EXPO_PUBLIC_KANGENTIC_E2E=1`, then
   `npx expo run:android --variant release --no-bundler --device <avd>`. The E2E flag is there
   only for its `usesCleartextTraffic` carve-out (`app.config.ts`): a release build refuses
   `http://` without it. It is read at prebuild, so it must be set the first time `android/` is
   generated; check `android/app/src/main/AndroidManifest.xml` for
   `android:usesCleartextTraffic="true"` before trusting an empty sink.
4. Check the flag reached the bundle before reading anything from the sink: the sink's URL
   should appear in the APK's `assets/index.android.bundle`. A build whose bundle lacks it was
   inlined without the flags, and an empty sink then proves nothing.
5. Delete the generated `android/` afterwards. It carries the E2E cleartext carve-out, and the
   next `expo run:android` in that worktree would reuse it rather than prebuild again.

**Measured on Android (task #173, 2026-12-04).** A release build made as above, on a throwaway
API 36 `default`-image Pixel 7 AVD (a fresh, unpaired install), driven by scratchpad Maestro
flows, with the sink on 8787. Twelve requests in all. Every one carried the frozen Android
User-Agent byte for byte, so React Native's networking sends the header the app sets rather than
its own. Every body had exactly the signed-off fields, with the ID only as `id`:

- Cold start: one `/` view (title `Agents`, screen `411x914`, language `en-US`, tag `1.7.0`) and
  one `app_launch` (`build` 25, `osVersion` 16, `paired` none, `notifications`
  foreground-service). The two POSTs run concurrently, so they can arrive in either order: one
  launch's view arrived first, the next launch's `app_launch` did.
- Board, Agents, Settings: one view each. Two haptics toggles: nothing.
- Home, then back to the app: one re-send of `/settings`.
- Switch off, then haptics twice and a trip to Board and back: nothing. Switch on: one
  `/settings`.
- `/pair` and `/pair-confirm`, then a demo pairing: nothing after the confirm and no `paired`
  event. A cold start while demo-paired sent nothing at all.

Not shown on a device: a headless push launch sending nothing. That is read from source (an
Android headless FCM task never mounts React, so `startAnalytics` never runs), because an
emulator without FCM cannot raise one.

**Measured on iOS (task #173, 2026-12-04).** `build-ios.yml`'s simulator job, dispatched from a
throwaway branch (deleted afterwards) whose copy of the workflow exported both flags with the
URL `http://localhost:8787`, ran a node sink on the runner, and forced `SIGN_AD_HOC` on. The
generated `Info.plist` carries `NSAllowsLocalNetworking = true`, so App Transport Security lets a
Release build reach `http://localhost`; the simulator shares the runner's loopback. A cold start
on a fresh, unpaired simulator sent two requests, both carrying the frozen iPhone User-Agent byte
for byte: one `/` view (title `Agents`, screen `440x956`, language `en-US`, tag `1.7.0`) and one
`app_launch` (`build` 28, `osVersion` 27.2, `paired` none, `notifications` push-only, which is
how iOS reads the foreground-service default). URLSession added `Accept-Language` and
`Accept-Encoding` of its own, which Umami ignores. Only the cold start was measured on iOS: the
navigation, switch and demo rules are the same JS as on Android, and the AppState foreground
re-send was measured there.

## Crash reporting (Sentry)

Like Firebase above, this is optional infrastructure that degrades to inert rather than breaking a
build. It is configured in exactly one place, `src/observability/crashReporting.ts`, and governed
by `.claude/rules/crash-reporting-scope.md`. **Investigating an arriving issue** goes through
`/sentry` (`.claude/skills/sentry/SKILL.md`), which retrieves and diagnoses issues from the
`mobile` project through Sentry's own CLI (`npx -y sentry@0.46.0`, signed in once with
`auth login`), and ends a triage sweep by filing grouped board tasks. Its reads, its
assignment write, and an archive the user asked for are pre-approved for auto mode in
`.claude/settings.json`.

**Two secrets, two different jobs.** They are deliberately separate:

| Name | Kind | What it does | Absent means |
|---|---|---|---|
| `SENTRY_DSN` | repository **variable** | Exported to the bundle as `EXPO_PUBLIC_SENTRY_DSN`. Decides whether the app reports at runtime. | `Sentry.init()` is never called; the native SDK never starts; nothing is collected |
| `SENTRY_AUTH_TOKEN` | repository **secret** | Uploads source maps and debug symbols at build time, and is what makes `app.config.ts` include the Sentry config plugin at all. | The plugin entry is omitted, so if a DSN is set the reports still arrive, with every stack trace minified. With no DSN either, nothing is reported at all |

Both live on the GitHub repo, for the Sentry org `kangentic`, project `mobile`. **Neither
goes in `eas.json`**, which is the one deviation from "eas.json is the single source of truth for
build-time env": that file is committed to a public repo, and a DSN in it would route every
fork's crashes into this project's 5k/month quota. `build-android.yml` and `build-ios.yml` each
export them to `$GITHUB_ENV` *before* prebuild (the config plugin reads the token at
config-evaluation time), gated on a job-level `HAS_SENTRY` boolean that requires **both**.
`tests/unit/buildWorkflow.test.ts` locks that ordering.

**Four symbol paths, not one.** "Symbolication" is four independent mechanisms, and knowing which
one is broken saves re-deriving this from a stack trace. All four are gated on `SENTRY_AUTH_TOKEN`,
because without it the config plugin is omitted entirely.

| Frames | Mechanism | Wired by | Status |
|---|---|---|---|
| JavaScript, both platforms | Hermes source maps | `sentry.gradle` (Android) and an Xcode build phase (iOS) | working, round-trip verified on both (iOS on the CI simulator, 2026-09-12: MOBILE-1's iOS event resolves to `src/observability/crashReporting.ts:105`) |
| Android Java/Kotlin | R8 `mapping.txt` | the Sentry **Android Gradle Plugin**, enabled by `experimental_android.enableAndroidGradlePlugin` in `app.config.ts` | on; needed the moment R8 was enabled |
| Android native (`.so`) | NDK debug symbols | the same Gradle plugin, `uploadNativeSymbols` and `autoUploadNativeSymbols` | **deliberately off.** The defaults would upload every React Native `.so` on each dispatch build. Both properties flip together in `app.config.ts` if Android native symbolication is ever wanted |
| iOS native | dSYMs | the plugin's "Upload Debug Symbols to Sentry" Xcode phase | wired, and `build-ios.yml`'s `device` job asserts the Release configuration emits dSYMs (`DEBUG_INFORMATION_FORMAT = dwarf-with-dsym`) so the phase cannot silently upload nothing. That runs on a `target=device` dispatch, not on a PR - `build-ios.yml` is dispatch-only by design. **Round-trip verified on the CI simulator, 2026-09-12** (`-f crash_test=true`, run 34674085719): the native crash arrived as MOBILE-7 with every frame named (`+[SentrySDKInternal crash]` inside the app image, React's TurboModule frames, libdispatch and CoreFoundation) and no symbolication error. Hardware is still unverified |

Only the second row is affected by R8. A common misreading is "R8 breaks Sentry"; it does not - it
renames the Java/Kotlin layer and nothing else, which is exactly what `mapping.txt` undoes.
`ci.yml` asserts the Gradle plugin is applied and that the generated block reads
`autoUploadProguardMapping = shouldSentryAutoUpload()`, because `withSentry.js` wraps that call in
a `try`/`catch` that only warns: a renamed option would leave prebuild green and silently stop
uploading mappings. Note the assertion matches the **enabled** form deliberately - the plugin
always writes the `autoUploadProguardMapping` line, with `false` as the value when the upload is
off, so grepping the property name alone would prove nothing.

**Reading a `WatchdogTermination` (Sentry MOBILE-8), and two dead ends not to re-walk.** iOS kills
a foreground app for memory without producing a crash report, so sentry-cocoa never captures the
event - it *infers* one on the next launch by elimination. There is no stack trace and there never
will be. What the payload does carry is worth knowing precisely, because the first reading of it
here was wrong in both directions.

- **The breadcrumbs are the KILLED session's, not the detecting one's**, and the event's timestamp
  is the killed session's LAST BREADCRUMB rather than the detection moment. Read out of
  sentry-cocoa 8.58.0: `SentryWatchdogTerminationTracker` sets `event.breadcrumbs = @[]` ("so no
  breadcrumbs of the current scope are added"), then fills
  `event.serializedBreadcrumbs` from `fileManager readPreviousBreadcrumbs`. So the trail is real
  evidence about the session that died, and `dateReceived - dateCreated` bounds the whole episode.
  For MOBILE-8 that was 22.9 s, which is decisive against a slow leak.
- **Count the breadcrumbs against `maxBreadcrumbs`: 100 from the release that carries task #152,
  20 on every build up to and including 1.5.0 build 24.** A trail that starts with
  sentry-cocoa's own `started` marker and is well under the cap was not truncated - it is the
  complete life of that session. MOBILE-8's six said the user never navigated past the Agents tab.
  A trail AT the cap was truncated, and says nothing about what came before its first entry:
  MOBILE-H's was exactly 20, all of them sentry-cocoa's own `device.event` crumbs from background
  wakes, which is how an app hang arrived with no record of anything the app had done. The
  persisted trail a watchdog-termination event is built from follows the same cap (read from
  sentry-cocoa 9.33.0: the processor is constructed with `options.maxBreadcrumbs`, and the
  tracker trims the event to it).
- **RETRACTED, inline where it was drawn:** the absence of a low-memory breadcrumb was read as
  weak evidence against the memory hypothesis. It is worth nothing.
  `SentrySystemEventBreadcrumbs` observes keyboard, screenshot, battery, orientation, timezone and
  time-change - and **not** `UIApplicationDidReceiveMemoryWarningNotification`. On iOS there was
  no such breadcrumb to be absent. `src/observability/memoryPressure.ts` now records one, so a
  future event of this shape self-identifies: a trail carrying `app.memory` warnings is an
  out-of-memory kill, one without is a hang or a force-quit.
- **A CI simulator can never reproduce or observe a watchdog termination.**
  `SentryWatchdogTerminationLogic` opens with `if (self.crashAdapter.isSimulatorBuild) { return
  NO; }`. A probe on the existing crash-probe harness was designed before this was checked and
  could only ever have produced a false negative. Same ceiling as the NSE probe's `simctl push`.
- **MetricKit is not a cheap first move.** `@sentry/react-native` 7.11.0 exposes no
  `enableMetricKit`, so it means new Swift in the main app target, a new config plugin, and an
  unresolved bridging-header question - and MetricKit payloads do not arrive on a simulator, so
  proving it works costs a spent `ios.buildNumber` and a TestFlight round.
- **A JS fatal is NOT misread as a watchdog termination.** It writes a crash report, which is the
  exact gate the heuristic eliminates on (`crashedLastLaunch`), and MOBILE-1 shows the JS path
  reporting normally from iOS. Correspondingly no watchdog issue has ever appeared in the
  `crash-test` environment, despite every such dispatch killing the app with a real JS fatal.
- **Unrelated but surfaced while checking the above:** `ios-b13` tags `fa137a2`, eight commits
  before `c64a106` ("fix(nav): perform published navigation inside React"), and `ios-b13` is still
  the highest `ios-b*` tag. Build 13 therefore ships the task #69 cold-start crash with its fix
  sitting unshipped on `main`.

**What MOBILE-8 was traced to, and how to re-measure it.** The Agents feed pre-warmed one snippet
per known session with an unawaited `for` loop (`TriageHomeScreen.tsx`), so peak allocation scaled
linearly with live-session count: each peek decodes a transcript window carrying full tool inputs
and results, bounded only by the protocol's **per-frame** 4 MiB decoded cap with no aggregate
bound. Nothing retains any of it, so it never presented as a leak - it was peak simultaneous
TRANSIENT allocation, which is what a foreground jetsam kill looks like and what no `dumpsys
meminfo` retention hunt would ever have found. It is now bounded by a queue
(`src/lib/boundedTaskQueue.ts`, depth `SNIPPET_WARM_CONCURRENCY`), and the pre-warm no longer
escalates to a full PTY scrollback. The cold-start **subscribe fan-out** (one `read-board` per
project plus one `read-stream` per live session, previously all issued at once) is bounded the same
way, by `SUBSCRIBE_FAN_OUT_CONCURRENCY` in `src/channel/subscriptionManager.ts`. At the fleet size
that made this report plausible that fan-out is the larger of the two.

**Retracted: "an aggregate in-flight decode budget at `sessionManager.ts` is the durable version of
this fix, do it after the queue is measured."** That was the plan's deferred item and it is not a
deferred good idea, it is unsound. `handleApplicationFrame` allocates `opened.plaintext` from
`streams.receive.open(payload)` BEFORE `decodeMessage` is reached, and the secretstream is stateful
and strictly in order, so a frame cannot be deferred without buffering the ciphertext (the same
memory, plus a stalled stream). A budget check at that boundary can therefore never prevent the
allocation it is aimed at. All it can do is refuse to decode a response whose bytes are already in
memory, turning a memory problem into a correctness one, which is the risk the plan flagged without
noticing it was the whole of the effect. **The allocation is bounded at the caller or not at all** -
which is what the two queues above do. Do not re-derive this: read
`src/channel/sessionManager.ts`'s `handleApplicationFrame` and the ordering is plain.

**Does memory grow over time as sessions stream? An audit, 2026-09-13.** The MOBILE-8 work is
about a cold-start SPIKE; this is the separate question of steady-state growth, and the answer is
that per-session state is bounded and cleaned up, with one real exception. All **Read**:

- **A finished agent is cleaned up, and it is keyed on the SESSION ending rather than the task's
  column.** When a session ends the desktop clears the task's `session_id`, the task leaves the
  board's `view: 'sessions'` projection, and `reconcileSessionsFromBoards`
  (`src/connection/storeFeed.ts`) deletes the activity entry for any session no board claims. So
  moving a task to Done does not by itself release anything, and should not: an agent can still be
  running on a task somebody has already filed as done. The release happens when the agent
  actually stops. `selectLiveSessionIds` keys on `archived_at === null` plus a non-null
  `session_id`, and it is that second half that does the work.
- **An active-but-unopened session is already lean**, which is the phone-versus-desktop concern
  handled: it costs one `SessionActivityEntry` of scalars, its stream is subscribed
  `terminal: false` so PTY bytes are never sent, and `applyTranscript` early-returns for a session
  nothing retains. Transcript and terminal memory are spent only on screens actually open.
- **An opened session is capped at both ends.** `transcriptStore` holds an LRU of
  `RETAINED_SESSION_CAP` sessions and deletes on eviction and release; `terminalFeed` rings are
  capped at `TERMINAL_RING_CAPACITY_BYTES` (128 KiB) each and exist only for retained sessions.
- **Shedding a transcript EMPTIES it; it does not un-retain it**, and the difference is the gap
  between reconstructible and lost. Retention is a claim the screens own (`retainSession` on
  mount, `releaseSession` on unmount) and three guards read it: `applyTranscript` drops live
  deltas for a non-retained session, `applyWindow` DISCARDS a refetched window for one, and
  `releaseSession` no-ops for one. So a shed that also revoked retention could not be undone by
  refetching - the answer was thrown away on arrival. It bit the screen lower in the navigation
  stack, which is still MOUNTED: `openSessionScreen` is a mount effect rather than a focus effect,
  so it never re-ran, and the pane's self-heal needs the session retained to refetch it. The pane
  stayed blank for the life of the process while the agent went on
  streaming into a store that was discarding it. `shedBackgroundTranscripts` therefore clears
  `entries` and sets `needsTailFetch`, which is the signal the self-heal (`useTranscriptTail`, called
  by `ChatPane` since task #195) already watches.

  **When that refetch actually costs a round trip, read out of the source and not measured:** the
  self-heal is gated on `established` as well as `needsTailFetch`, and the two possible
  configurations both avoid refetching while the user is away. With background notifications OFF
  (the default, and always on iOS) the lifecycle tears the channel down on background, so
  `established` is false and the refetch waits for foreground return. With Android's
  `foreground-service` mode ON the channel does stay up - but the service also makes the process
  count as FOREGROUND to Android, so `TRIM_MEMORY_UI_HIDDEN` / `_BACKGROUND` are never delivered
  and no shed fires in the first place (the same quirk the memory-pressure module documents for
  `am send-trim-memory`). What the refetch buys in exchange is that the restored window is ONE
  bounded window rather than the unbounded scrolled-back accumulation `applyOlderPage` builds up.
  No number here is measured; the A/B that would produce one is the Android release-build procedure
  above.
- **The ARCHIVE was the one unbounded structure, and it is now capped.**
  `boardStore.archivedByProjectId` appended each page the user scrolled and was cleared only by a
  full `reset()`, so every archive opened stayed for the life of the process. **Measured** against
  the real boards this app is built on: archived task descriptions average **7,055 bytes** with a
  **45,893-byte** maximum, and the busiest project holds **580 archived tasks totalling 2.32 MB**
  of description text, roughly doubled once Hermes holds it as UTF-16. Browsing a few Done columns
  could therefore hold more than the entire cold-start saving the MOBILE-8 bound buys, and never
  give it back. Now bounded by `ARCHIVED_PROJECT_CAP` (2) with `shedArchivedPages()` on serious
  OR backgrounded pressure (it skips only `moderate`, like every other shedder).

  **Why by project and not by page**, since the obvious LRU is the wrong one: pages arrive
  newest-archived first and the user scrolls DOWNWARD, so evicting the oldest-loaded page removes
  the top of the list they are still reading. Only a project navigated away from is safe to drop,
  and BoardScreen's focus effect already refetches page one when an archive is absent.

  **Which project counts as "navigated away from" is the on-screen one, not the last loaded.**
  `shedArchivedPages` keys on `selectedProjectId ?? projects[0]?.id`, the same expression
  BoardScreen renders from. The two diverge exactly when the focus effect SKIPS its reload, which
  it does once the user has paged past page one, so an LRU over load order could elect to drop the
  archive under the open Done column. That matters most on Android 14+, where `backgrounded` is
  the only signal the system still sends: an AppState return does not re-run a focus effect, so
  the blank would have persisted until the user navigated away and back.

  **An archive whose page is still in flight is never dropped.** `setArchivedLoading` writes
  `archivedByProjectId` BEFORE the round trip, so wiping that record resets `loading` to false
  underneath two separate in-flight guards (`loadArchivedTasks`'s own re-entrancy check and
  SessionScreen's), and the screen reads a live fetch as finished-and-empty and issues a duplicate
  `read-board` for it. The record costs nothing to keep - it holds no tasks yet, which is the
  whole point of shedding. `setArchivedLoading` also maintains `archivedProjectOrder`, so the map
  and the LRU cannot disagree about what is held.

  **Why not truncate the description instead**, which looks cheaper: a completed task's Description
  segment (`src/screens/completed/DescriptionPane.tsx`) renders the full description through
  `MarkdownBlock`, so a truncated copy would silently degrade that screen. Capping what is HELD keeps
  the rows that exist complete.

  Still uncapped by design: depth within one project. Scrolling 580 archived tasks holds all of
  them, because the list cannot show rows it has dropped. The project cap bounds the common case
  (browsing several boards); the depth case needs windowed paging, which is a larger change.
- `activityStore.endedSessionIds` also grows monotonically, by one short string per session ended
  per app run. Deliberate (the fact has to outlive the pruned entry) and small enough to leave.

**The demo peer cannot activate in production by accident.** `isMockDesktopEnabled()` is
`__DEV__ && EXPO_PUBLIC_KANGENTIC_MOCK === '1'`, which cannot be true in a release build; the
production route is the persisted demo trust anchor alone, and the fixtures sit behind a dynamic
import so a launch that never reaches the demo never parses them.

**Watch item: the iOS half could die the same way the Android half did, silently.** After the
Android 14 discovery below, the iOS path was checked rather than assumed. **Verified** in this
repo's pinned React Native 0.86.3: `React/CoreModules/RCTAppState.mm` lists `memoryWarning` in
`supportedEvents`, registers for `UIApplicationDidReceiveMemoryWarningNotification` in
`startObserving`, and emits the event. So the chain is intact today, and note that RN uses the
NOTIFICATION, not the `UIApplicationDelegate` method that is being deprecated.

**Not verified, and worth re-checking on any iOS SDK bump:** Apple is transitioning this area -
iOS 26 introduces `UIApplication.DidReceiveMemoryWarningMessage` (beta) - and Apple's own
documentation pages could not be read here to confirm the notification's exact deprecation
status. If that notification ever stops being posted, `initializeMemoryPressure` goes quiet with
no error, no test failure, and no visible symptom, which is precisely how the Android module
managed to be inert on every modern device while looking verified. The MOBILE-8 diagnostic rests
entirely on this one signal, so treat "the breadcrumb stopped appearing" as a platform question
before an app question.

`modules/foreground-service-guard` is a second local Expo module, built like `modules/memory-pressure`
below: autolinked, Android-only, with no `android/` edit. It holds the native stop alarm on the keepalive foreground
service, and the stop-settle query a keepalive start waits on (Sentry MOBILE-J). Its receiver is declared in the module's own `AndroidManifest.xml`, which the Gradle
manifest merger folds in at build time. So `expo prebuild` output will not show it, and the merged
manifest under `android/app/build/intermediates/` is where to confirm it shipped. Its device
procedures are under "Checking the foreground service directly" and "Reproducing MOBILE-J".

**Android memory pressure is observable now, and `am send-trim-memory` is the way to drive it.**
`modules/memory-pressure` is a local Expo module (autolinked, no `android/` edit) that forwards
`ComponentCallbacks2.onTrimMemory`, which React Native surfaces nowhere. **Measured** end to end on
a release build against the `kangentic_pixel` emulator (API 35), 2026-09-13:

```
adb -s <serial> shell am send-trim-memory com.kangentic.mobile RUNNING_CRITICAL
```

logs `onTrimMemory level=15` in the module and, 15 ms later, the JS handler running. Two findings
worth not rediscovering:

- **RETRACTED, and this is the important one: that test proved the plumbing, not the platform.**
  `am send-trim-memory` INJECTS a level through `setProcessMemoryTrimLevel`, bypassing the
  system's delivery policy. **From Android 14 the system delivers only `TRIM_MEMORY_UI_HIDDEN`
  and `TRIM_MEMORY_BACKGROUND`**; the `RUNNING_*`, `MODERATE` and `COMPLETE` constants are no
  longer sent and were deprecated in Android 15
  ([Android docs](https://developer.android.com/topic/performance/memory/manage-app-memory)).
  The module originally forwarded ONLY those legacy constants and deliberately excluded the two
  that still arrive, so it was **inert on every modern Android device while the injected test
  passed**. Verifying a signal by injecting it is precisely the false confidence
  `performance-claims-are-measured.md` exists to prevent. The two surviving levels now class as
  `backgrounded`: they drive the shedders (the safest moment to shed, since the user is not
  looking) and never the breadcrumb.
- **The OS partitions the levels by process state and enforces it.** The four background levels
  are refused outright against a foreground process with `IllegalArgumentException: Unable to set
  a background trim level on a foreground process`.
- **This app counts as foreground even behind the launcher**, because the background-notifications
  foreground service keeps it there: `dumpsys activity processes` reports
  `fg +50 F/S/FGS (fg-service-act)` while the launcher has focus. So pressing HOME delivers no trim
  level at all, and while that service runs the background levels are unreachable. If you need to
  exercise them, turn background notifications off first rather than assuming the module is broken.

**MEASURED, 2026-09-13, and the honest answer is "no resolvable difference at these depths".**
Release build, `kangentic_pixel` emulator, stub driven to 6 projects x 8 sessions (48 live
sessions) at 64 KiB per transcript entry, sampling `dumpsys meminfo` densely across a 30-40 s cold
start and keeping the PEAK. A single post-settle sample would have measured retention, and this
defect retains nothing.

| Arm | Stub latency | Peak native heap (KB) | Median | Range |
|---|---|---|---|---|
| Depth 1 | 0 ms | 71542, 72861, 73222 | 72861 | 1680 |
| Depth 8 | 0 ms | 73286, 73525, 73882 | 73525 | 596 |
| Depth 1 | 1500 ms | 76255, 76885 | 76570 | 630 |
| Depth 8 | 1500 ms | 77105, 78699 | 77902 | 1594 |

Both deltas (0.7 MB, then 1.3 MB) sit inside the run-to-run spread, so **neither is a result**.
Two things that took a wrong turn to learn, recorded so nobody repeats them:

- **The first run was a FALSE null caused by the rig.** Concurrency only costs memory while
  requests are simultaneously in flight, and the stub answers a local relay instantly, so a depth-8
  arm never actually held eight windows at once. `--scale-latency-ms` exists for this; a real
  desktop's transcript-window reads are desktop-bound at 0.7-3.8 s. Adding 1500 ms did raise peak
  heap by ~4 MB across both arms, which is the knob working, but did not separate them.
- **The first A/B could not express the arm that matters.** `CONCURRENCY_PROBE_DEPTHS` topped out
  at 8, while the pre-fix behaviour was one request PER SESSION, i.e. 48 here, so the comparison
  was bounded-against-bounded. `CONCURRENCY_PROBE_UNBOUNDED_DEPTH` (64) closes that: above the
  drivable fleet it reproduces the old behaviour exactly, every warm starting at once.

**With the unbounded arm, the bound IS measurable.** Same rig, 1500 ms stub latency, three runs per
arm:

| Arm | Peak native heap, median (KB) | Peak PSS, median (KB) |
|---|---|---|
| Depth 1 (serial) | 76570 | 193918 |
| **Shipped (3)** | **77423** | **195426** |
| Depth 8 | 77902 | 196144 |
| **Unbounded (64)** | **81805** | **201980** |

Shipped against unbounded is **4.4 MB** of peak native heap and **6.6 MB** of peak PSS at 48
sessions. Read the pairwise deltas cautiously: the run-to-run spread reaches 3.9 MB, so any single
pair is close to the noise floor. **The load-bearing evidence is the ORDERING**, which is monotonic
across all four arms in both metrics. Noise does not produce a monotonic ranking of four arms twice
over, and rising-with-concurrency is exactly what the mechanism predicts.

What this licenses, stated precisely: the bound is now **Measured** to reduce peak cold-start
memory, by roughly 4 to 7 MB at 48 live sessions on this device. It does NOT license a figure for
any other fleet size, and it must not be read as a fixed saving: the mechanism is linear in session
count, so the number grows with the fleet and shrinks to nothing on a small one. The specific
value 3 remains **CHOSEN** rather than optimised, since 1, 3 and 8 are separated by less than the
spread.

**Known and NOT fixed: the row-level snippet fallback is still unbounded.** When a row's 8-entry
window holds no assistant text, `peekLastTerminalLine` subscribes with `terminal: true` for a FULL
PTY scrollback and then makes a second round trip to restore the subscription. The MOBILE-8 fix
removed that from the cold-start pre-warm, but a mounted row still does it, so scrolling a long
feed can issue several at once. It is bounded by visible rows (FlashList virtualizes) and by the
20 s peek cache, which is why it was left alone.

**The evidence for how often it fires in the real world is weak, and that is the honest reason it
was not fixed.** It was observed firing constantly in the stub log during the MOBILE-8
measurement, but the synthetic fleet's transcript entries are all `tool_result` with zero
assistant text, so every row took the fallback by construction. That says nothing about a real
transcript. Before bounding it, measure how often a real session's last eight entries lack
assistant text; if it is common, route the row peek through a shared bounded queue the same way
the pre-warm is.

**Both queue depths are CHOSEN, not measured**, and the fix does not depend on either value: what
makes it a fix is that peak allocation stopped being a function of fleet size. To measure the
snippet depth, build with `EXPO_PUBLIC_KANGENTIC_CONCURRENCY_PROBE=1` and sweep the "Snippet warm
depth" section in Settings, which moves the cap on a LIVE queue so both arms share one process as
`.claude/rules/performance-claims-are-measured.md` requires. `SUBSCRIBE_FAN_OUT_CONCURRENCY` is
deliberately held fixed while that sweeps: an A/B whose arms differ in two things measures neither.

The cause is platform-independent JavaScript, so unlike everything else in this investigation it
is **measurable on Android**. The rig could not previously produce the condition - one project,
three sessions - so `scripts/stubDesktopPeer.mjs` takes a synthetic-fleet knob, off by default so
no Maestro flow sees it:

```
node scripts/stubDesktopPeer.mjs --relay ws://127.0.0.1:8080 --yes \
  --scale-projects 6 --scale-sessions 8 --scale-payload-kb 64
```

That is 48 live sessions answering with 64 KiB-per-entry transcript windows. Read it on a RELEASE
build (`npx expo run:android --variant release --no-bundler`) across a cold start, two `dumpsys
meminfo` samples with the second trusted, a control taken the same way, and a median with its
range - `.claude/rules/performance-claims-are-measured.md` applies in full, and the A/B belongs in
ONE process, so vary the queue depth at runtime rather than building two APKs. The filler is
deliberately random rather than a repeated character: the wire deflates anything over the
protocol's threshold, and a compressible payload would understate the decode cost by orders of
magnitude.

**It still compresses, and by more than "random" suggests.** Measured across every window shape
probed (8x64 KiB, 8x256 KiB, 60x32 KiB, 1x1 MiB), the deflated frame is **0.287-0.299x** the JSON,
because each token is a long repeated `sessionId:index:` prefix around ~11 random base36
characters. That is fine for what the knob measures - the app allocates the DECODED size - but do
not read the wire cost off the decode cost or the other way around.

**The payload knob has a real ceiling, and the stub now finds it by encoding rather than by
predicting.** Two protocol caps bite: `MAX_DECODED_LENGTH` (4 MiB) on the JSON and
`MAX_FRAME_LENGTH` (1 MiB) on the deflated frame. A snippet peek (limit 8) at 64 KiB sits well
inside both, but a transcript-window **paging** request (limit 60, which happens the moment
someone opens one of these synthetic sessions) is 3.9 MiB of JSON at that same setting and
`encodeMessage` throws - and since the stub turns an uncaught exception into `exit(1)`, that would
kill the rig mid-measurement with a stack trace naming neither the knob nor the cap.
`resolveScalePadBytes` therefore halves the pad until a probe window actually encodes, memoized
per window shape and logged once (`[scale] ... using 32 KiB for this window shape`). Deliberately
not a hardcoded ratio: 0.29 is a property of the filler, so making the filler more random later
would silently move the cliff back under any constant. If a run needs more bytes than the clamp
allows, raise the session COUNT rather than the per-entry size - the defect scales with count,
which is the point.

**Why the DSN is a variable and not a secret.** A DSN is not confidential: it ships inside the
published app bundle, so anyone with the APK can read it, and Sentry displays it in plaintext in
the project's Client Keys page. It is write-only - it can submit an event and read nothing back.
Keeping it out of the repo is about fork quota and noise, not secrecy, and a variable achieves
that just as well while being **readable back** (`gh variable list --repo Kangentic/mobile`). A
secret cannot be read back, so a mistyped DSN would be undetectable: builds would report nowhere
and still look healthy. For the same reason the workflows mask the auth token in logs but
deliberately do not mask the DSN - a legible value lets a build log answer "which project did
this report to?".

Set them with:

```
gh variable set SENTRY_DSN --repo Kangentic/mobile
gh secret set SENTRY_AUTH_TOKEN --repo Kangentic/mobile
```

**Free tier, and why that shapes the config.** The plan is the free Developer tier: 5,000 errors
per month, 30-day retention, one seat. Nothing is sampled down, because at this app's volume
every error is worth having. Volume is controlled instead by not generating noise -
`ignoreErrors` drops expected transport churn (a phone loses its socket constantly), tracing and
session tracking are off, Session Replay is absent, and the handled-error door
(`reportHandledError`) reports at most one event per site, class, verb and refusal code per minute
and ten per launch, so a retry loop cannot drain the month either. Two server-side backstops are worth
setting once in the Sentry UI and are not expressible in code:

1. **Spike Protection**, per project, so one user in a crash loop cannot drain the month.
2. A **per-key rate limit** on the Client Key (start around 500 events/hour).

**Testing it locally.** Put `EXPO_PUBLIC_SENTRY_DSN` in `.env` (gitignored) and rebuild. Events
land in the `development` environment, kept separate from `production` so dev noise does not
pollute real crash stats. Expect the frames to be unsymbolicated: without `SENTRY_AUTH_TOKEN`
also set, `app.config.ts` omits the Sentry plugin, so that build uploads no source map and every
frame shows the generic bundle name. That is the reporting path working, not a fault. Set both if
you specifically want to exercise symbolication. `sentry-cli` is not required for either; it is
only useful for manual source-map work, and `sentry-cli login` writes `~/.sentryclirc` outside
the repo.

**Verifying what a delivered crash report actually contains.** `Sentry.init()` options are a
claim, not an observation - a JS `beforeSend` cannot filter a native crash, so the only way to
know what sentry-cocoa / sentry-android actually send is to read a delivered event. Set
`EXPO_PUBLIC_KANGENTIC_CRASHTEST=1` (dispatch `build-android.yml` or `build-ios.yml` with
`crash_test: true`, never in `eas.json`) to reveal a "Crash reporting test" section in Settings
with a JS-throw row, a `Sentry.nativeCrash()` row and a "Report handled error" row (the
handled-error door's canary, whose message must NOT arrive), to turn on the SDK's `debug: true`
native logging, and to report to the `crash-test` Sentry environment rather than `production`
(a crash-test build carries the same release string as the shipped build cut from that version,
so the environment is the only separator). That native row
doubles as the R8 mapping test: `Sentry.nativeCrash()` reaches `RNSentryModuleImpl.crash()`, which
throws a **Java** `RuntimeException`, so its frames are precisely the ones `mapping.txt`
deobfuscates. A readable Java frame from a `preview` or `production` build is the only direct proof
the mapping upload works. The profile matters - `development` builds the debug variant, where R8
never ran, so a readable frame there proves nothing. A native crash
does not upload at crash time: sentry-android writes it to its outbox and flushes on the *next*
`Sentry.init()`, so relaunch the app and watch `adb logcat -s Sentry` across the relaunch, not
just the tap. You cannot dispatch a store-track build with this flag on: the `plan` job refuses a
run that sets both `crash_test` and a `submit_track`, and `submit-play` additionally will not run
for one. Dispatch them as two separate runs. On iOS the same refusal is the first step of both
build jobs (against `submit=testflight` or `submit=appstore`, and against `screenshots=true`, which skips the
simulator the probe drives), and `submit-testflight` will not run for one either. The iOS
dispatch drives the rows itself, on the CI simulator, and relaunches after each crash; see the
capture audit block below.

**Reading where the app was: the `screen` and `lens` tags and the app's own trail (task #152).**
Every event from a release that carries task #152 says where the app was and what it was doing,
because Sentry MOBILE-H (an iOS app hang) arrived saying neither. Read these before the stack:

- **Tags first.** `screen` is the open screen's route TEMPLATE, for example `/task/[taskId]`,
  `/board`, `/settings`, or `/` for the Agents tab. It is never the path, so it never names a
  task. `none` means no screen had rendered: a crash before the first route committed, or a
  headless launch (a push waking a killed app), which is itself the answer for a killed-app push
  crash. `unknown` should not occur; it means a route file has no entry in
  `src/observability/reportVocabulary.ts`, which `tests/unit/reportVocabulary.test.ts` exists to
  catch. `lens` is the surface that was showing on a screen with more than one: `terminal`,
  `chat` or `changes` on a session or a Command Terminal, `conversation`, `summary` or
  `description` on a completed task, `none` everywhere else. A tag is a single value that is
  replaced, so it is correct however long the app sat in the background.
- **Then the relay dial.** `relay_dial_id` is the `&dial=` id of the session connection's most
  recent relay dial: 16 lowercase hex characters, minted fresh for every dial attempt (first
  dial, each reconnect rung, the foreground kick). It is what joins the event to the relay's own
  per-dial log line (whether the upgrade was rejected and why, when the socket closed and with
  what code), which is the half of a connection failure the phone cannot see. The tag is the
  LATEST dial, never cleared: on an event raised after a deliberate close it names the dial that
  was closed, so read the `app.connection` trail for when that was. It is absent until the first
  dial of a launch, so an event with no `relay_dial_id` came before any dial (or from the demo,
  whose in-process desktop dials no relay, or from a build before this tag). The join only
  returns something for Kangentic's hosted relay, once the relay's side is released, and only
  within its log window of about a week, which resets on each relay release; the procedure and
  the wire contract live with the desktop (its `/sentry` join step,
  `docs/telemetry/error-reporting.md`, and `docs/integrations/mobile-bridge/relay-transport.md`).
- **Then the trail.** `app.navigation` crumbs carry `{ screen, lens }`, one per change, so they
  read as the route into the failure. `app.connection` crumbs carry `{ state }`:
  `connecting`, `connected` (the socket to the relay is open, not yet a secure session),
  `established` (the desktop answered), `reconnecting`, `closed`, and `board-snapshot`, and,
  once the session connection has dialed, `dial` beside it: the dial current when that step was
  recorded. So a `reconnecting` names the dial that DROPPED, and the `connected` after it names
  the redial that came back; the redials in between are on no crumb (a retry loop would spend
  the trail), only on the tag.
  The sequence `established` then `board-snapshot` is a bootstrap landing, which re-renders every
  feed; that pair inside a hang's window is the thing MOBILE-H could not show.
- **What the trail deliberately does not record, so its silence is not misread.** Each
  connection state is recorded ONCE per connection cycle (a cycle starts at `established` or
  `closed`), so one `reconnecting` stands for a retry loop of any length, and one
  `board-snapshot` stands for every snapshot of that session: the absence of a later one does
  not mean the board went quiet. A move between two tasks records no `app.navigation` crumb,
  because only the ID changed. Rekeys are never recorded, and neither is pairing: `/pair` and
  `/pair-confirm` set the `screen` tag and leave NO trail entry, so two consecutive `/` entries
  with a gap between them is what a pairing in between looks like, and it is all a report says
  about one.
- **Count the trail against 100**, and remember the native SDKs write into the same ring. On a
  phone left in the background for days sentry-cocoa's `device.event` crumbs can push the app's
  out, which is why the tags exist. An event with tags and no `app.*` crumbs has been evicted,
  not skipped.
- **On an iOS app hang, the tags and trail are the state when the hang BEGAN.** Read from
  source, not observed: `RNSentry`'s method queue is the main queue (`RNSentry.mm`,
  `methodQueue`), so every tag and crumb the JS side records reaches the native scope through
  the very thread a hang blocks, and sentry-cocoa applies the scope to the event when it
  detects the hang, about two seconds in. Whatever JS recorded DURING the hang is queued behind
  it and misses that event. This is not the loss it sounds like, because of the order things
  are queued in: a board snapshot is applied (and its crumb queued) before React commits the
  re-render it causes, so a snapshot that CAUSED the hang is already on the scope. What is
  missing is only what happened while the app was already stuck.
- **An event with neither tag is from a build before this change** (up to and including 1.5.0
  build 24), not a reporting failure. `/sentry` treats a missing field on such an event as the
  gap task #152 already closed, and files a NEW reporting-gap task only for something an event
  from a current build still cannot say.

**What a delivered event carried: screen and connection context, 2026-11-18 (task #152).** The
tags and the app's own trail exist to reach NATIVE events, which no JavaScript hook can see, so
the claim was checked the only way it can be: a crash-test build, the probe flows, and the
delivered events read back. The flows (`.maestro/probes/crash-test-js.yaml` and
`crash-test-native.yaml`) now walk the app before they crash it: pair with the in-process demo
desktop if unpaired, open the mock task, switch Terminal then Chat, go back, open Settings.

*Android, observed.* A `preview`-profile x86_64 build dispatched with `crash_test=true` (run
44408612973, commit `4445551`), installed on a throwaway API 36 emulator, both flows run with
the Maestro CLI, the app relaunched to flush. The native crash (`Sentry.nativeCrash()`:
`platform: java`, `mechanism: expoReactHost`, `handled: no`, sentry-android 8.62.0, the Java
uncaught path and not an NDK signal) arrived as MOBILE-2 at 22:20:14Z carrying:

- tags `screen: /settings` and `lens: none`;
- the trail, in order, beside sentry-android's own `app.lifecycle` and `device.event` crumbs:
  `app.navigation` `/`; `app.connection` `connected`, `established`, `board-snapshot`;
  `app.navigation` `/task/[taskId]` on `chat`, then `terminal`, then `chat`; `/`; `/settings`;
- no task, project or session ID in any tag or crumb. The mock task's route parameter appears
  nowhere.

Three things that event settles, and one it corrected:

- The isolation-scope sync reaches sentry-android's scope for both tags and allowlisted
  breadcrumbs, and they ride a crash JavaScript never sees. That was read from source before;
  it is now observed.
- There is no `connecting` crumb, correctly: the demo desktop is an in-process loopback
  transport, which goes from `idle` straight to `connected`. A real relay dial records
  `connecting` first.
- `lens` arrived as `none` on the TAG because both crash rows live in Settings. A real lens
  value is observed only in the trail. The tag and the crumb are written by the same call, so
  this is a gap in what the probe can show, not in what is known to work.
- **CORRECTED by this run, where it was claimed.** The first build (run 44404675309, commit
  `abd0749`) recorded TWO entries on opening the task, 8 ms apart: `lens: none`, then `chat`.
  The code, its comments and a root-layout test had all stated that a screen's focus effect
  runs before the root tracker's effect ("a later sibling's effect runs last"), so one entry
  would already carry the lens. That was read out of React's effect ordering and never run, and
  it is wrong here: a route's screen mounts after the navigation state naming it has changed,
  so the tracker speaks first. The door was rebuilt to give one entry in either order (a held
  breadcrumb, an instance-owned lens, a blur that only forgets), the position test was removed,
  and the second build's event above shows a single `/task/[taskId] chat` entry on arrival. The
  same first event also showed every app-owned row blank in the Sentry CLI's trail view, which
  prints only a breadcrumb's `message`; each crumb now carries one, built from the same values.
- **A second correction from the same run, this one about what should leave at all.** The
  handled canary's event from the first build (MOBILE-6, 21:58:58Z, a JS-captured event, so its
  trail is the app's own crumbs only) showed `/pair` and then `/pair-confirm` eight seconds
  later, ahead of the connection coming up: the flow had just demo-paired. That is a record of
  when a pairing was attempted, which the crash-reporting rule keeps out of Sentry on purpose
  and which the connection trail had been written to avoid; the screen trail carried it anyway.
  The two pairing screens now set the tag and leave no trail entry. Checked the same way, on a
  third build (run 44411365844, commit `1d7eb7a`) with the app's data cleared so the flow paired
  from scratch: the canary's event at 22:37:05Z has `/`, then `connected`, `established`,
  `board-snapshot`, then `/` again and on into the task, with nothing between the first `/` and
  the connection. Its exception value is still the fixed `handled at crash-test`, so the door's
  redaction holds alongside the new tags (`screen: /settings`, `lens: none`, `site`).

*iOS, observed, including the event kind this was built for.* `build-ios.yml -f crash_test=true`
on the branch (run 44410731965, commit `7279485`, one commit BEFORE the pairing screens were
taken off the trail), on the CI simulator: iPhone18,1, iOS 26.5, release `1.5.0+24`,
sentry-cocoa 9.33.0. The workflow drove both flows itself and relaunched after each crash.

- The native crash (`platform: cocoa`, `mechanism: mach`, `handled: no`) arrived as MOBILE-A at
  22:59:02Z with tags `screen: /settings` and `lens: none`, and a trail of 19 entries in which
  sentry-cocoa's own `started` and `ui.lifecycle` crumbs sit beside the app's: `/`;
  `connected`, `established`, `board-snapshot`; `/task/[taskId] chat` (one entry on arrival),
  then `terminal`, then `chat`; `/`; `/settings`. So the isolation-scope sync reaches
  sentry-cocoa's scope for tags and allowlisted breadcrumbs, as it does sentry-android's.
- **Two App Hang events arrived from the same run, unplanned, and both carry the tags and the
  app's trail.** No Settings row can produce a hang; the simulator hung on its own, twice.
  MOBILE-B (`mechanism: AppHang`, fully blocked for 4.1 to 4.9 seconds, at the cold launch) has
  `screen: /`, `lens: none` and an `app.navigation` entry for `/`. MOBILE-G (not fully blocked,
  2.0 to 2.8 seconds, while the flow was typing on the pairing screen) has `screen: /pair`,
  `lens: none`, and `app.navigation` entries for `/` and `/pair` among sentry-cocoa's
  `ui.lifecycle` and `touch` crumbs. That is the path MOBILE-H came down, and it is now
  observed rather than read from source: an iOS app hang says which screen it was on. (The
  `/pair` ENTRY on MOBILE-G's trail is the pre-fix behaviour described above; on a current
  build the entry is absent and the `screen: /pair` tag remains, which is the intended split.)
- The walk itself is new evidence for another job: this is the first time the demo pairing has
  been typed on the iOS simulator. `pressKey: Enter` after `inputText` dismisses the keyboard (a
  single-line `TextInput` blurs on submit), which avoids Maestro's gesture-based `hideKeyboard`.
  The first attempt (run 44404669700) never reached a flow: Maestro's driver was not ready in
  time, and the step now carries the `MAESTRO_DRIVER_STARTUP_TIMEOUT` the capture step has.

*Repeated one SDK upgrade later, on the branch as it merged.* Task #151 moved the app from
@sentry/react-native 8.34.0 to 8.36.0 (sentry-cocoa 9.33.0 to 9.35.0, sentry-android 8.62.0 to
8.64.0) while this work was in review, and nothing in the test suite can see the native half of
the scope sync. So after the rebase the source lines were read again at the new versions
(unchanged) and both platforms were run again, from commit `991707b`, which carries every change
above:

- Android (run 44421077343, a throwaway emulator again): the native crash at 23:53:18Z, from
  sentry-android 8.64.0, has `screen: /settings`, `lens: none` and the same trail, with a single
  `/task/[taskId] chat` entry on arrival. The handled canary at 23:51:24Z, from the JS SDK at
  8.36.0, was sent by a flow that paired from scratch: its trail goes `/`, `connected`,
  `established`, `board-snapshot`, `/`, with no pairing screen between.
- iOS (run 44421071728, the CI simulator): the native crash at 00:16:48Z on 2026-11-19, from
  sentry-cocoa 9.35.0, has the same tags and trail. The canary at 00:09:43Z has no pairing
  screen on its trail either, so the silence is confirmed on iOS and not only on Android.
- **And one more App Hang, which shows the pairing split working as designed.** The simulator
  hung again while the flow typed on the pairing screen (MOBILE-G, 00:07:19Z, sentry-cocoa
  9.35.0). That event's tag says `screen: /pair`, so the hang says where it was, and the only
  `app.navigation` entry on its trail is `/`: no `/pair` entry. On the earlier build the same
  hang had carried one.

*Repeated at @sentry/react-native 8.37.0 on Android only (task #168, 2026-11-30).* This was a local
x86_64 release build of the branch on the demo-paired `kangentic_profile` AVD (API 36). The DSN
came from the repository variable and the crash-test flag was set as an environment variable for
that build only. Both probe flows ran with the Maestro CLI. For the native crash, a scratchpad copy
of `crash-test-native.yaml` sent the handled canary first, so one launch produced a JS event and a
native crash.

- The JS throw arrived as MOBILE-N at 20:57:12Z (`mechanism: onerror`, `handled: no`, fatal), from
  the JS SDK at 8.37.0, with **one event**. That throw goes through `ErrorUtils`, then React
  Native's default handler, then `ExceptionsManager.handleException`, which 8.37.0 now wraps. The
  count of one is the wrap's forward guard holding on a delivered event, not just in the source.
- The handled canary (MOBILE-6, 20:57:10Z) has the same payload keys as the 8.36.0 canary of
  2026-11-18 23:51:24Z: tags, contexts and every context's own keys, compared key by key. Its value
  is still the fixed `handled at crash-test`.
- The native crash (MOBILE-2, 21:01:24Z, sentry-android 8.66.0, `mechanism: expoReactHost`) has
  `screen: /settings`, `lens: none` and the same trail, with one `/task/[taskId] chat` entry on
  arrival. Against the 8.36.0 native crash of 23:53:18Z it gains exactly one key,
  `contexts.trace.parent_span_id`, and no longer carries a `debugmeta` entry.
- **The trace sync, observed.** That native crash and the canary from the same launch (21:01:22Z)
  share one `trace_id`. The native event's `parent_span_id` is another random span id from the JS
  scope. These are random ids with no content, and neither docs/privacy-policy.md nor
  docs/security.md makes any claim about trace ids, so neither changed.
- No top-level `expo_constants` or `turbo_module` context. `react_native_context` carries
  `turbo_module: true` and `expo: true` as booleans, as it did at 8.36.0. No console, fetch or
  pairing-screen crumb. A JS event's only `user` field is still the server-side `geo`.

Not repeated: iOS at 8.37.0 (sentry-cocoa 9.36.0), and any render error. No crash-test row throws
during render, so the new render-error capture rests on the installed handler, read for task #168.

*Still not observed, and why.* A watchdog termination: no row can cause one and a simulator
build never reports one (`SentryWatchdogTerminationLogic` returns early on a simulator), so for
that event the tags and trail rest on sentry-cocoa's source, read at 9.33.0 and again at 9.35.0
(tags are read back from disk onto the event, and the persisted trail is bounded by, and trimmed
to, `maxBreadcrumbs`). Real iOS hardware: every iOS observation above is a simulator's. A real
NDK signal crash on Android: `Sentry.nativeCrash()` is the Java uncaught path, and
`enableNdkScopeSync` is pinned on for the other. A recurrence of MOBILE-H on a build carrying
this change should be read for exactly these fields.

**Repeat this after any Sentry SDK upgrade that lands near a reporting change.** One
`build-ios.yml -f crash_test=true` dispatch reads back in about forty minutes and costs nothing;
the Android half needs an emulator and the two probe flows. The unit tests pin what the app
hands the SDK. Only a delivered event says what the native SDK did with it.

**What that verification actually found**, on a `preview`-profile (arm64-v8a, release-signed,
non-debuggable) install, cross-checked with `adb logcat`, mitmproxy on the same device, and the
delivered events read back through the Sentry MCP:

- On the JS-captured event: zero console, network/XHR, or unrecognized-category breadcrumbs; no
  `request`, `extra`, or `server_name`; no screenshot or view hierarchy; no `session` item in any
  envelope, checked across a cold launch, a background/foreground cycle, and the crash itself.
  The native path is different - see the next bullet.
- `environment` reads `production` on a `preview`-profile build, as designed.
- Stack frames arrive symbolicated - the source-map upload path works.
- The native path (`Sentry.nativeCrash()` - see the "not tested" note below for what this is and
  is not) DOES carry native auto-breadcrumbs and a per-install `user.id` that `beforeSend`
  cannot reach. `Sentry.setUser(null)` right after `Sentry.init()` was tried as a suppression:
  with it in place, a fresh native crash still carried `user.id` equal to `contexts.device.id`,
  so it did not visibly suppress the identifier. There is no known JS-reachable fix; see
  `.claude/rules/crash-reporting-scope.md`'s Known Limitations section for the full finding.
  `docs/privacy-policy.md` and `docs/store-listing.md` were updated to describe the identifier
  rather than claim it does not exist.
- A build with neither `EXPO_PUBLIC_SENTRY_DSN` nor `SENTRY_AUTH_TOKEN` set is genuinely silent:
  zero Sentry SDK log lines, zero network traffic to `*.ingest.us.sentry.io` (confirmed via a
  live mitmproxy tunnel, sanity-checked against a known request to rule out a dead proxy) even
  when a crash is deliberately triggered.
- A JS-thrown error produces exactly one delivered event, not two: sentry-android's own dedup
  drops the re-caught `com.facebook.react.common.JavascriptException` wrapper ("Event was
  dropped as the exception class ... is ignored") because the JS layer already sent it. Worth
  knowing before assuming a missing second event means the native path is broken - it means the
  SDK is not double-billing the free tier for one crash.
- **Not tested: a real native (NDK/signal-handler) crash.** `Sentry.nativeCrash()` throws a Java
  `RuntimeException` caught by Android's `UncaughtExceptionHandler` (`platform: java`,
  `mechanism: UncaughtExceptionHandler`) - it exercises the "bypasses `beforeSend`" property, but
  it is not a SIGSEGV or other signal caught by sentry-android's NDK handler. No specific reason
  to expect different breadcrumb/`user.id` behavior on that path, but it was not observed. iOS
  native crash reporting was not verified at the time of that Android verification; it has been
  since, on the CI simulator rather than hardware - see Finding 1 in the capture audit below.

**Capture audit, 2026-09-11 (task #67).** Read this before re-deriving any of it in a `/sentry`
sweep. The question was whether the project looked nearly empty because the app is stable or
because errors users hit never reach it, and the answer was both: the uncaught paths worked and
had little to say, every deliberate catch swallowed, and iOS had never delivered.

- *The lifetime picture at the time of the audit.* Five issues ever, roughly 13 events, every one
  Android: the two crash-test issues (MOBILE-1, the ONLY JS-captured event the project had ever
  received, and MOBILE-2), the notifee foreground-service family (MOBILE-3 and MOBILE-4, tasks
  #48 and #65) and the OOM red herring (MOBILE-5, #48). Releases known to Sentry: `0.1.0+2`,
  `0.2.0+2`, `0.3.0+3`, `0.4.0+4`, `0.6.2+10`, each created lazily by its first event. No iOS
  release record existed, which is a stronger statement than "zero iOS events": nothing had ever
  reported from an iOS build, including the real TestFlight crash on `0.6.3 (13)` (task #69,
  fixed by PR #77), whose stored envelope never arrived. Every deliberate catch in the app
  swallowed, so the only errors that could arrive were uncaught ones; that is what the
  handled-error door (`reportHandledError`, `.claude/rules/crash-reporting-scope.md`) changes.
- *Verified working, do not spend time here again:* the DSN reaches production Android builds
  (the `0.6.2+10` events carry `environment: production`); symbol uploads run on every build
  (Hermes artifact bundles, R8 mappings and iOS dSYMs appear in step with the workflow run list);
  nothing is lost server-side (`stats_v2`: 16 accepted in 90 days, 0 filtered, 0 dropped, 0
  rate-limited; the key's 500/hour limit is not binding; inbound filters are off); alerting is at
  parity with the desktop project; Hermes promise-rejection tracking is active; the Android
  uncaught JS and Java paths are proven; Sentry retention is 30 days, so a small 90-day count is
  partly a retention artefact. The 16-versus-13 count difference is sentry-android's dedup of the
  re-caught `JavascriptException` wrapper, counted as accepted, not loss.
- *Finding 3, a crash before `Sentry.init()`: accepted, in writing.* `index.js` initialises after
  `expo-router/entry` evaluates and native auto-init is off, so a crash during native startup or
  bundle evaluation is lost. Closing it needs the native init (`RNSentrySDK.init` through a
  config plugin) plus a `sentry.options.json` that would duplicate every privacy control outside
  the one door, against the rule's "every control at its source". No evidence of a pre-init
  crash class exists: the only real iOS crash (#69) happened with the JS SDK live. Revisit only if
  a store crash report ever shows a crash before JS init.
- *Finding 4, the deliberate-off controls: all four kept off,* with the consequence of each.
  `enableAutoSessionTracking`: the privacy policy says no usage telemetry, and flipping it means
  a privacy-policy, Play Data Safety and App Store privacy change; the cost is no crash-free rate
  and no denominator, so cite event counts, never affected users. No user id: `scrubEvent` strips
  it, so JS events always show 0 users; flipping it is a new identifier disclosure, and native
  events already carry `contexts.device.id`. `enableCaptureFailedRequests`: it would carry
  request URLs and the `request` context, and there are zero `fetch(` call sites in `src/`
  anyway. No performance tracing: usage telemetry, and route parameters carry task ids.
- *Finding 5, `ignoreErrors` dropping "Network request failed": kept.* `grep '\bfetch('` under
  `src/` finds no call site (the one hit is a string inside a recorded transcript fixture); the
  only fetches are inside expo-notifications' `getExpoPushTokenAsync` (caught in
  `pushRegistration.ts`, status `unavailable-no-fcm`) and Sentry's own transport, so the pattern
  cannot hide a user-facing failure. Note the interaction with the door: redaction hides the
  original message from `ignoreErrors`, so the door applies the same patterns itself.
- *Finding 6, the `eas build` fallback shipping inert: closed by provenance.* `eas build:list`
  shows exactly one iOS cloud build ever (0.1.0 build 1, 2026-07-26, before any tester existed)
  and zero Android; every install a tester holds came through the GitHub workflows, which export
  the DSN. The warning below stands for the day the fallback is actually used.
- *How a handled event looks, and how to verify one:* dispatch a `crash_test` build, tap "Report
  handled error" in Settings, and read the event back via `/sentry`: `mechanism.handled: true`,
  tags `site=crash-test errorName=CapabilityError verb=read-board`, title
  `CapabilityError: handled at crash-test`, frames present, and the canary text absent from every
  device-sent field (exception values, message, breadcrumbs, tags, extra). Check those fields,
  not the whole payload: the symbolicated top frame's `context` carries the source line that
  builds the canary, added server-side from the uploaded source map, so a whole-payload grep
  reports a hit that never left the device. Verified on iOS (MOBILE-6, below) and on Android,
  2026-09-12: `build-android.yml -f profile=preview -f abis=x86_64 -f crash_test=true` (run
  34724734469, `0.6.3+11`; the `preview` profile builds arm64 only, so the emulator needs the
  ABI override) installed on the API 35 x86_64 emulator and driven by the same
  `crash-test-js.yaml` flow delivered MOBILE-6's first Android event (`mechanism.handled: true`,
  the three tags, top in-app frame `crashReporting.ts:277`, canary absent from device data) and a
  fresh MOBILE-1 event under `crash-test`, both with `errors` empty. The Android JS throw arrived
  two seconds after the canary, before any relaunch: sentry-android's two-second flush ships it
  live, where sentry-cocoa stores it for the next launch.
- *Finding 1, iOS delivery: proven on the CI simulator, 2026-09-12.* `build-ios.yml -f
  crash_test=true` (runs 34672597979 and 34674085719: an ad-hoc-signed Release simulator build of
  `0.6.3+13`, iOS 26.5, iPhone18,1) delivered the first iOS events the project ever received, all
  under environment `crash-test` and all with `errors` empty: MOBILE-6, the handled canary
  (`CapabilityError: handled at crash-test`, tags `site`/`errorName`/`verb`, the canary text
  absent, top in-app frame `src/observability/crashReporting.ts`); MOBILE-1's first iOS event,
  the JS throw (`mechanism: onerror`, frame `crashReporting.ts:105`); and MOBILE-7, the native
  crash (`EXC_BREAKPOINT`, `mechanism: mach`, `+[SentrySDKInternal crash]` named inside the app
  image, 13 images with debug ids). So the DSN, the source-map upload and the dSYM upload all
  work on iOS, and #69's Step 1 fork resolves the other way: the tester's stored envelope simply
  never got a launch to ship on. Hardware is the one thing still unverified, and only a
  TestFlight tester can supply it. Three things learned on the way: a JS-captured event on iOS
  carries sentry-cocoa's own `started` and `ui.lifecycle` breadcrumbs, which the scrubber now
  filters (see the rule); a JS event's only `user` field is Sentry's server-side `geo` from the
  ingest IP, while the native event carries `user.id` exactly as on Android; and the simulator's
  `.ips` crash reports land in `~/Library/Logs/DiagnosticReports` late or not at all, so the probe
  gates on the process table rather than on a report.
- *The NSE decrypt proof (folded in from #12): mechanism proven, verdict "not provable on a
  simulator".* Seven `nse_probe` dispatches: three spent on the entitlement check itself (Xcode's
  `FAKETEAMID.` prefix, then the `__entitlements` section a simulator build keeps its
  entitlements in, then the word order `otool -s` prints it in), two on the flow's handling of
  the permission alert (XCTest's interruption handling answers it during any hierarchy query, so
  the flow must not tap it), the sixth ran the probe end to end (seeded, permission granted,
  sealed, delivered, rendered as the placeholder, read back as the placeholder), and the seventh
  (run 34723855933) captured the simulator's own log and closed the question: `simctl push` is
  added as a local notification request and the local pipeline has no service-extension step,
  so the extension process is never launched and the placeholder is the expected simulator
  outcome. The extension's execution is a hardware question for a TestFlight tester; the iOS
  deployment section carries the log lines.

**The `eas build` fallback is NOT wired for Sentry.** Both values are exported by
`build-android.yml` and `build-ios.yml` only. `eas.json` deliberately holds neither (that is the
whole point of keeping them out of a committed file), and nothing configures them as EAS
environment variables, so an `eas build` taken as the fallback when a runner path breaks ships
with crash reporting inert and no symbols uploaded - silently, with none of the `::notice::` the
GitHub workflows print. Wire them as EAS environment variables before relying on that fallback
for a release, or accept the gap knowingly.

**What it does and does not collect** is in [docs/security.md](security.md) and
[docs/privacy-policy.md](privacy-policy.md). Read those before changing any `Sentry.init()`
option: several defaults in the SDK (console breadcrumbs especially) capture things this app
promises it does not, and a JavaScript `beforeSend` cannot filter native crash events, so the
controls have to stay at the source.

**A native crash signature, now n=2 and suppressed for E2E only.** The app dies of a native
SIGSEGV under 1s after launch: GWP-ASan (`gwp_asan::GuardedPoolAllocator::deallocate`) under
`android_unsafe_frame_pointer_chase`, with `libhermesvm.so` frames beneath it and zero app frames.
Seen first on PR #27, then again on run 30308333829, where it presented as
`session-respawn-recovery` failing an `assertVisible` and read exactly like a product regression:
the failure screenshot was the AOSP launcher, because the app was already dead.

**It is not a detection**, which is the part that governs what to do about it.
`deallocate` calling `RecordBacktrace` is the routine bookkeeping path that records where a
guarded allocation was freed, not the error-reporting path, and no "GWP-ASan detected a memory
error" report appears anywhere in the artifacts. The sampling allocator crashed doing its own
housekeeping; nothing about our code was flagged.

`plugins/withAndroidE2eGwpAsanOff.ts` therefore sets `android:gwpAsanMode="never"`, **gated on
`EXPO_PUBLIC_KANGENTIC_E2E` so it reaches the `e2e` APK and nothing else**. That is not the same
decision as suppressing it on user devices, and it does not pre-empt it: because every paired flow
opens with `launchApp`, a sampled crash lands on whichever flow drew it, so leaving it on in CI
means an arbitrary flow reddens for a reason that has nothing to do with the flow. That is a test
harness problem, and it is worth solving separately from the product question.

**The shipping question is still open, and is the thing to answer next.** The tombstone proves
GWP-ASan was active on an AOSP `userdebug` x86_64 emulator. Whether the same default applies to
`user` builds on arm64 devices, where users would hit the same crash, is unverified. Now that the
DSN is live in production builds this exact signature would arrive in Sentry as a native crash, so
a real rate there is what would justify widening the opt-out. Do not widen it pre-emptively.

### MOBILE-F: the update limit from FlashList's `scrollToEnd`

`Maximum update depth exceeded` from FlashList's layout effect, under `ConversationFeed`, on one
install at 1.3.0. It came from the feed's re-anchor, not from a cell.

**The mechanism (read from source, then reproduced).** FlashList's `scrollToEnd` runs
`scrollToIndex` when the last row is not rendered. Each step is a `setState` queued from inside
the list's layout effect, so a walk is one chain of nested updates. A step restarts from step 0
when the target moved, and nothing caps the restarts. On a transcript opened straight at the
bottom almost every row is unmeasured, and each row is estimated from the last five measured rows
of its type, so one measurement can move the target by thousands of points. Every restart passes
through the commit that resets FlashList's 40-render guard, so only React's limit of 50 ends it.

**So a row that never settles cannot do this alone.** After 40 renders the guard commits, and the
chain stops unless something re-enters the list from the layout phase. A pending scroll step is
the only thing that does. No cell kind is implicated: the shape that matters is a long terse tail
under an average set by tall rows.

**Measured:**

- Jest, the real FlashList and feed with scripted heights: of 2,400 random transcripts, two runs
  threw and nine in ten stayed under 20 renders. Hill-climbing the one that threw gave
  `tests/components/ConversationTab.anchorLoop.test.tsx`, which throws at 15 of 16 window heights.
  It needs tall rows of about 1,700 points or more, and stops throwing by 1,190, so this is a rare
  tail. The throw site alternates in bands of window height between `commitLayout` and
  `setRenderId`, the line Sentry reported, because the chain alternates between the two.
- Release build, emulator at the crash device's 1080x2340 and 420 dpi, long synthetic transcripts
  in a temporary mock: the walk restarted 5 to 9 times against 0 on the native path, about 37
  nested updates at most. **It never threw on a device.** The reproduction is Jest's; the device
  confirmed the mechanism only.
- A clean release build of the final code on the stock demo sessions: a transcript that fits the
  viewport holds still, a streaming turn drags to its first message, and Jump to latest lands on
  the live tail. `ReadingViewFeed` opened and rendered on the same build through a Command
  Terminal's Chat lens, but its content stayed shorter than the viewport, so its anchor and Jump to
  latest are covered by Jest only.

Not implicated, and not ruled out in isolation: the 2.625 density. Inferred, not measured: which
of first paint and the first size change arrives first is a race on a device, and the long chain
needs first paint first, or a window landing under a feed that has already painted.

**The fix is `scrollFeedToEnd`, the native scroll, and it has three traps that only a device showed.**
All tests passed with each of these broken:

- The walk had a useful side effect: it measured about two windows above the bottom. Without it the
  first drag runs into rows estimated far too tall, each collapses as it arrives, and the feed
  snaps toward the bottom. One release run read 1,957 points from the bottom, then 36. So the list
  renders a wider band while it settles unseen (`SETTLING_DRAW_DISTANCE`), then drops back. A same
  process A/B over three drags, n=1 each: no collapses and 1,815 points from the bottom with the
  band, three collapses and 631 without. Both arms revealed on the quiet timer rather than the
  700 ms deadline, at +393 ms and +304 ms; one run each cannot read that gap.
  FlashList reads the prop as `drawDistance ?? current`, so the resting value has to be explicit.
- An animated native scroll to the end left the feed blank for good, with Jump to latest still
  showing. The list never heard where it stopped; a dropped last event under
  `scrollEventThrottle` is inferred from that symptom. Never animate it.
- The scroll can run before the content it aims at is mounted. The 1.5.0 store capture found it on
  the 7-inch shelf only (1080x1920 at 280 dpi): a session opened with its pending permission card
  cut off under the composer, Approve and Deny out of sight, in three runs out of three, while the
  phone and 10-inch shelves landed. One drag revealed the whole card. Logged on the dev client: the
  feed scrolled to 1249 against content 2107, the content grew to 2254 two milliseconds later, and
  the re-anchor that change triggered moved nothing, so the feed opened 147 points short. Read from
  React Native's source: the size change reaches JS from the layout pass, Android's mounting layer
  runs a view command ahead of the mount items it is dispatched with (`MountItemDispatcher.kt`), and
  `scrollToEnd` reads the content view's height when it runs (`ReactScrollViewManager.kt`), so it
  scrolled to the old bottom and no later change came to correct it. `useFeedEndAnchor` scrolls
  again on the next frame unless the reader has dragged by then, and the same shelf then opened on
  Approve, on the dev client. That the next frame is late enough is inferred from that run, not
  read from source. Whether iOS does it is not known.
- The list's own height moves the end too, and no content-size change reports it (task #195). On a
  release build (emulator, 1080x2340, a real desktop's conversation of 70 short tool results and a
  one-word reply) Chat opened with the reply cut off under the composer on 7 of 9 opens. Logged on
  a release build: the feed settles at its end behind the Terminal lens, then the tap on Chat brings a
  taller composer, and the list goes from 595 to 542 points with the content unchanged at 3386.
  FlashList corrects a changed window itself only while its `pendingAutoscrollToBottom` is set, which
  a scroll event sets and one correction clears (`useBoundDetection`, read from source), so some opens
  landed and others did not. Both feeds now anchor on the list's `onLayout` as well. A first attempt
  anchored once more when the content size went quiet, on the theory that the next frame above was too
  early. It ran two seconds before the tap that moves the end, and 4 of the next 9 opens were still
  short. No count of opens with the `onLayout` anchor in place is recorded here, and none for the
  reading view on either side of it: its half is inferred from the transcript feed's.

**Known limit, kept on purpose.** The band is only measured before the first reveal. A window that
lands later re-anchors at the resting distance, so the first drag there can still snap. That covers
a reconnect and, read from source and not observed, a first open of a completed task, whose feed
mounts before its window lands. Re-arming the band when a window lands would close that, and was
left out: read from source, a data change is the one other way back into the list past the
40-render guard
(`applyOffsetCorrection`'s `hasDataChanged` branch), so it would run the widest walk at the only
moment that walk can be extended. A cosmetic snap is the better cost. That combination was never
stress-tested, so measure it before reconsidering.

`FeedErrorBoundary` is the separate containment: a feed that throws for any reason now costs that
pane, not the app.

## The REACT-NATIVE-5 OOM: a leaked session screen, not a background leak

REACT-NATIVE-5 was an `OutOfMemoryError` against the **Java** heap's stock 256MB growth limit
after 5h31m of process uptime, with the app backgrounded under the keepalive foreground service
for most of it. The `JSApplicationIllegalArgumentException: ... 'backgroundColor' ... RCTView`
title Sentry groups it under is the third link in a `Caused by` chain and is a red herring: a
64-byte `LayerDrawable` allocation inside a Fabric `PreAllocateViewMountItem` was simply the one
that tipped a heap already at its ceiling. Any main-thread allocation would have done. The
`giving up on allocation because <1% of heap free after GC` clause is also the freeze the user
reported - continuous GC on the main thread before the throw.

**The leak is identified: every session-screen open retains its xterm WebView and view tree, and
nothing ever releases them.** Measured on the affected Pixel against the shipped Play build, from
a cold start, 1:1 with navigation:

```
open/close   Dalvik Heap Alloc   Views   WebViews
    0             7.5 MB           188       0
    1             9.5 MB           338       1
    3            10.5 MB           638       3
    6            14.0 MB          1090       6
```

Exactly one WebView and ~150 views leaked per open, ~1.07 MB of ART heap each, perfectly linear.
They survive a forced GC (`Views` and `WebViews` unchanged after collection, while
`Dalvik Heap Alloc` drops), so these are retained references, not uncollected garbage. From a
7.5 MB baseline that reaches the 256 MB growth limit in roughly **230 session opens** - an evening
of cycling between agents - and the ~4 MB of native heap per leak also explains the crash event's
`free_memory` of 740 MB against 2.2-2.8 GB in the REACT-NATIVE-3 events on the same phone.

**Where it is NOT - CORRECTED 2026-08-29, this section previously named the wrong cause.** The
earlier text reasoned that because `react-native-webview`'s `onDropViewInstance` calls
`cleanupCallbacksAndDestroy()` (`RNCWebViewManagerImpl.kt`), a surviving WebView proves the drop
never happened, and therefore "React is not unmounting the SessionScreen subtree". That was an
inference from reading library source, never a measurement, and **it is wrong twice over.**

The inference has a hole: the Objects-block `WebViews` counter decrements when the Java object is
**garbage collected**, not when `destroy()` is called. A correctly dropped and destroyed WebView
still counts for as long as anything retains the Java instance. So a surviving WebView proves
retention, not a missing drop.

Measured directly, with a mount/unmount counter in `TerminalPane`'s unmount effect and
`SessionScreen`'s open/close effect, on a Pixel 11 Pro against versionCode 10:

- **React unmounts every time.** Six pops produced six mounts and six unmounts, the live count
  returning to zero on each one. No Fabric mount-transaction abort appears in logcat either
  (`ReactNoCrashSoftException`, `Unable to find view for tag`, `Cannot remove child`,
  `SurfaceMountingManager` all absent).
- The native view tree is retained **after** that clean unmount. `dumpsys gfxinfo` shows the split
  from a second, independent counter: 308 views actually attached to the window against 922 live
  `View` objects.

Three suspects are eliminated by experiment rather than by argument, each by removing it and
re-running the same six cycles:

| Removed | Result |
|---|---|
| `PagerView` from the session screen | Views 334 -> 922, WebViews 3. No change. |
| The xterm WebView entirely | Views 334 -> **832**, WebViews 0. **Still leaks.** |
| **`ChatPane` + `ChangesTab`** (release build) | Views 327 -> **327**, WebViews 0. **Leak gone.** |
| (`TerminalPane` was already cleared in the 2026-08-09 pass) | - |

**The third row localises it.** With the two list-bearing panes dropped, six cycles retain nothing
at all, and the WebView - still mounted in that build, because only Chat and Changes were removed -
tears down cleanly. That is the direct proof that the WebView was a passenger: it survives only
while something else holds the subtree.

**Bisected to `ChatPane`.** Run against a REAL paired desktop (so all three rows share a board,
content and baseline - the demo's heavier sessions exaggerate the per-open cost and cannot be
compared against it):

| Session screen, 6 cycles, GC-forced, baseline 222 | Views | WebViews |
|---|---|---|
| Full app (control) | **+774** | **4** |
| `ChatPane` dropped, `ChangesTab` kept | +78 | 1 |

Dropping `ChatPane` removes roughly 90% of the retained views and three of the four WebViews. At
the time this read as `ChangesTab` being a second, lesser retainer. **It was not** - the fix below
takes the full app to zero retained views and zero WebViews, `ChangesTab` mounted and all. That
+78 was the one markdown view `PermissionPromptCard` renders, plus reading noise from single
`dumpsys` samples. Same component, same mechanism, no second bug.

### Narrowed to the native markdown view, by runtime bisect

**The retainer is `EnrichedMarkdownText` as rendered by `MarkdownCell`.** Replacing that one
component with a plain `<Text>` holds every counter flat over six open/close cycles.

The bisect was run from a **single release APK** carrying every variant behind a runtime switch
(`src/devsupport/retentionProbe.ts`, an `EXPO_PUBLIC_KANGENTIC_RETENTION_PROBE` build, variants
chosen from Settings). That matters for more than convenience: a release build embeds its JS
bundle, so the obvious method - edit a component, rebuild, measure - spends one APK per hypothesis
AND compares different installs against different session content, which is exactly the confound
that spoiled the first `ChatPane` bisect. Retention is additive, so each variant is a DELTA over a
fresh GC-forced baseline taken immediately before its own cycles; views retained by an earlier
variant are a constant offset, not an error.

Pixel 11 Pro, release build, demo pairing (so control and variants share one install and one
board), six cycles per variant, GC forced by backgrounding for ~9s before every reading:

| Variant | Baseline | After 1 | After 3 | After 6 | Views/cycle | WebViews | Threads |
|---|---|---|---|---|---|---|---|
| Off (control) | 557 | 784 | 1232 | 1907 | **+225** | 1 -> 7 | 95 -> 121 |
| No conversation feed | 1907 | 1968 | 1966 | 1966 | **0** | 7 -> 8, flat | 124, flat |
| Plain cells | 2015 | 1992 | 1990 | 1992 | **0** | flat | 124, flat |
| Plain markdown | 1887 | 1887 | 1887 | 1887 | **0** | 7, flat | 124, flat |
| Markdown, not selectable | 1887 | 1890 | 2340 | 3015 | **+225** | 7 -> 12 | 124 -> 142 |

Read the rows in order and the search collapses in four steps: the whole chat pane leaks; the list
itself does not (plain cells is flat, so `FlashList`, `ConversationFeed` and the pane chrome are
innocent); of the cells, only the markdown one matters; and the leak is NOT selection.

**Three counters move together, which is what identifies a single retainer.** Views, WebViews and
THREADS all grow at a fixed rate per cycle in the leaking rows and are all flat in the fixed ones.
The WebView is confirmed a passenger for the third time: it stops leaking when a component in a
completely different pane is swapped out. And the thread column is the tell for a per-instance
native resource, because a retained leaf pins its parent, the parent pins every sibling, and one
reference therefore accounts for a whole ~225-view screen.

**The plan's two hypotheses were both wrong, and the disproofs are worth keeping.**

- *Selection / the `InputMethodManager.mServedView` leak.* `TextViewSetup.kt:14` calls
  `setTextIsSelectable(true)` unconditionally and the JS wrapper defaults `selectable = true`, so
  every markdown cell is a focusable, selectable `TextView` - the textbook IMM leak shape. It is
  not this one. Passing `selectable={false}` (verified to reach native: `@ReactProp defaultBoolean
  = true` -> `setIsSelectable` -> `applySelectableState` -> `setTextIsSelectable(false)`) leaks at
  the control's exact rate. The arithmetic said so in advance and is the cheaper check: **IMM holds
  ONE served view**, so a single-slot field cannot retain six independent subtrees. Linear growth
  per cycle means per-instance accumulation, which rules out every single-slot mechanism without
  building anything.
- *The per-view `ExecutorService` that is never shut down.* `EnrichedMarkdownText.kt:58` creates
  one and nothing in that file shuts it down, while the sibling component has
  `cleanup() { executor.shutdownNow() }` (`EnrichedMarkdown.kt:608`). The asymmetry is real and the
  thread column above measures its cost, but it cannot be the view retainer: follow the references
  and an idle pool holds `Thread -> Worker -> ThreadPoolExecutor -> (empty queue)`. The view holds
  the executor; nothing on that chain holds the view. A leaked thread is a leaked thread.

### The cause: an accessibility listener left on the window's ViewTreeObserver

**Fixed, and the fix is verified to the plan's bar: `Views` returns exactly to baseline and
`WebViews` to zero after six cycles.** It is one line of Kotlin, carried until task #102 as a
`patch-package` patch (`patches/react-native-enriched-markdown+0.7.4.patch`, applied by the
`postinstall` script) and now upstream in 1.1.0 - see the end of this section.

`MarkdownAccessibilityHelper.invalidateAccessibilityItems()` rebuilds its TalkBack items
immediately when the view already has a `Layout`, and otherwise defers via
`schedulePostLayoutRebuild()`, which registers a `ViewTreeObserver.OnGlobalLayoutListener` that
removes itself in its own callback. Three things turn that into a per-instance leak:

1. **The deferred path is the normal path, not the edge case.** The JS wrapper always sends
   `accessibilityLabels` (resolved defaults), so the `labels` setter always runs and always calls
   `invalidateAccessibilityItems()` - at prop time, before the view has ever been laid out.
2. **The listener is registered on the WINDOW.** Before attach, `View.getViewTreeObserver()`
   hands back the view's own floating observer; on attach the framework MERGES that observer's
   listeners into `ViewRootImpl`'s. `ViewRootImpl` outlives every route and is a GC root.
3. **Only the listener's own callback ever removes it.** `removePendingLayoutListener()` is
   called from exactly one place: inside the listener. `invalidateAccessibilityItems()`'s other
   branch - the one taken once the view HAS a layout - rebuilds immediately and never clears a
   listener registered earlier, and nothing clears one on detach or drop.

**What is measured and what is inferred.** Measured: removing the listener on detach takes six
cycles from +225 views and 6 WebViews to 327 views and 0 WebViews, and a view that never renders
leaks identically. Read straight out of the source: points 1-3 above. NOT established: exactly
which sequence leaves the callback unfired in this app. A plausible one is that Fabric lays views
out by calling `View.layout()` from mount items while `onGlobalLayout` is dispatched by
`ViewRootImpl.performLayout`, which a mounted subtree need not trigger - but that was never
measured, and the fix does not depend on it. Point 3 is sufficient on its own.

The result is one strong chain per markdown view that outlives the route:
`ViewRootImpl.mTreeObserver -> listener -> MarkdownAccessibilityHelper -> the TextView -> mParent
-> the whole session screen`, the xterm WebView in a different pane included. That is why a leaf
component in the Chat pane retained the Terminal pane's WebView, and why three separate
investigations found the WebView "leaking" while removing it changed nothing.

**TalkBack is unaffected, and that is checkable rather than assumed.** `cleanup()` clears the
listener but leaves `needsRebuild` set, so the obvious worry is a view that re-attaches wanting a
rebuild with nothing left to service it. It cannot get stuck: `rebuildIfNeeded()` is the first
statement of `getVirtualViewAt`, `getVisibleVirtualViews` and `onPopulateNodeForHost`, so items
are built lazily whenever accessibility queries the view. The listener is a proactive optimisation
(it rebuilds early and calls `invalidateRoot()`), not the only path.

**The fix**: remove the listener in `onDetachedFromWindow()`, which is the last moment
`getViewTreeObserver()` still returns the window's observer rather than the view's floating one.
Doing it in `onDropViewInstance` would be too late and would silently remove from the wrong
observer. It goes in the shared base class, `AccessibleMarkdownTextView`, because that is where
the helper is created - so `EnrichedMarkdownInternalText` (and with it the `EnrichedMarkdown`
component) is covered by the same change rather than left to leak on its own.

```kotlin
// AccessibleMarkdownTextView.kt
override fun onDetachedFromWindow() {
  accessibilityHelper.cleanup()   // -> removePendingLayoutListener()
  super.onDetachedFromWindow()
}
```

**A minimal reproduction exists and is the thing to hand upstream.** With the probe's
`single-markdown` variant the whole chat pane is one `MarkdownBlock` - no list, no cells, no
recycling - and one open/close cycle still retains a whole screen:

| Six cycles, baseline 327 views / 0 WebViews | Views | WebViews | Threads |
|---|---|---|---|
| One markdown view, unpatched | 807 (+80/cycle) | 6 (+1/cycle) | 51 -> 95 |
| One markdown view, **never rendered** (`markdown=""`) | 1287 (+80/cycle) | +1/cycle | flat |
| One markdown view, patched | **327** | **0** | 51 -> 89 |
| One markdown view, never rendered, **patched** | **327** | **0** | flat |
| Full app, patched | **327** | **0** | flat |

Re-verified on the SHIPPING bundle - the patch applied by `postinstall`, no probe code compiled
in at all - six cycles from a 464-view baseline: 464, 464, 464, and `WebViews` 0 throughout. The
pre-collection samples on that run read 676, 690 and 694, which is the two-sample rule earning its
place: every one of those would have been reported as a leak.

The never-rendered rows are the pair that named the cause. An `EnrichedMarkdownText` created with
`markdown=""`, which returns from `setMarkdownContent` before `scheduleRender`, still leaks at the
identical rate - eliminating parsing, spans, `MeasurementStore`, the render executor and every
span-held reference in one reading. And the SAME variant is fixed by the accessibility patch,
which is what makes the argument tight: a component that renders nothing leaks, and removing the
listener stops it, so registration at prop-set time is the whole mechanism. It also settles by
measurement something that was otherwise an inference from the JS wrapper's defaults -
`invalidateAccessibilityItems()` does run on the prop path even for empty markdown, or there would
have been no listener for the patch to remove.

**The never-shut-down `ExecutorService` was a SYMPTOM, not a second bug.**
`Executors.newSingleThreadExecutor()` returns a `FinalizableDelegatedExecutorService` whose
`finalize()` shuts the pool down, so the thread dies once the view becomes collectable. The
thread column above shows it: threads climb while views are retained and go flat the moment the
retention is fixed. Relying on a finalizer is still poor practice worth raising upstream, but
there is nothing here to patch.

**The fix is Android-only, by construction.** `ViewTreeObserver` is an Android API and the patch
touches `android/src/main/java/**` and nothing else. iOS renders markdown through a separate
`NSAttributedString` implementation, and this repo still has no retention MEASUREMENT path for it
(there is no iOS equivalent of `dumpsys meminfo` wired up here, and no iOS E2E suite). So the
Android leak is fixed and measured to the bar; the iOS side below is **read out of the source**,
never measured, and any claim that this unblocks App Review should say so.

**The iOS renderer has now been audited, and it is not the Android shape** (source read,
2026-09-13, prompted by Sentry MOBILE-8). Nothing in
`node_modules/react-native-enriched-markdown/ios/` registers a per-mount callback on a window- or
process-scoped object that reaches the RN view tree, which is the mechanism the Android patch
undoes. Three findings worth keeping, none of them a hierarchy leak:

- `ios/input/ENRMInputLinkPrompt.mm:37-41` adds an `NSNotificationCenter` observer and discards
  the returned token, with no `removeObserver:` anywhere in the file - the only
  registration-without-removal in the package. It is per link-prompt in the TextInput path and
  does not capture the source view, so it is unreachable from the feed.
- `views/EnrichedMarkdownInternalText.m` and `views/TableContainerView.m` build
  `UIAccessibilityElement`s with themselves as the container and implement neither
  `prepareForRecycle` nor `dealloc` to nil them. Per-view, not per-hierarchy.
  `EnrichedMarkdownText.mm` does nil its elements on recycle, so the gap is an asymmetry between
  siblings rather than a pattern.
- `input/EnrichedMarkdownTextInput.mm` implements no `prepareForRecycle` at all, so its text
  storage, formatting store and pending styles carry across a recycle. Stale state, view-owned.

Clean on everything else checked: one `CADisplayLink` that self-cancels and holds its view weakly,
no `NSTimer`, no KVO, no strongly-captured blocks on any manager or singleton, no custom `delegate`
properties to mis-qualify, and an `NSMapTable` with weak values.

**Upgrading did not fix it at the time, and now it does.** When this was found the library was at
0.7.4 and 1.0.2 was current, with `MarkdownAccessibilityHelper.kt` **byte-identical** between the
two. Filed upstream with the measurements and the minimal reproduction as
[issue #730](https://github.com/software-mansion/enriched-markdown/issues/730) and
[PR #731](https://github.com/software-mansion/enriched-markdown/pull/731). #731 merged on
2026-08-31 and shipped in v1.1.0 ("remove the accessibility layout listener on detach"). At the
v1.1.1 tag `AccessibleMarkdownTextView.onDetachedFromWindow()` calls
`accessibilityHelper.cleanup()`, which removes the pending layout listener - the patch's change,
nearly line for line. **Read from source**, not measured by that alone.

The app moved to 1.1.1 in task #102 and `patches/react-native-enriched-markdown+0.7.4.patch` was
deleted in the same commit as the lockfile. The 1.x defaults turn on math, code highlighting and
video, and the `"enriched-markdown"` block in `package.json` turns all three off, so the APK skips
Media3 ExoPlayer. **That is not a no-op for math.** Highlighting and video are new in 1.x, but 0.7.4
already rendered LaTeX (it shipped `libratex_ffi.so` and the KaTeX fonts), so turning math off is a
deliberate change, taken in task #102: `$...$` in a transcript now shows as its literal source.
An earlier draft of this paragraph said rendering was unchanged; it read 0.7.4 as math-free without
checking the installed package.

**Re-run the probe after any bump of `react-native-enriched-markdown`.** The 1.1.1 re-measure
against this section's protocol is recorded below under "Dependency refresh, 2026-10 (task #102)",
and the 1.2.0 one under "Dependency upgrade, 2026-11 (task #151)", which also covers the completed
task's Description for the first time and says why the cycles are driven with plain `adb` taps.
**Look at a release build as well as counting views**: 1.2.0 drew headings at body weight with
every test green, and a view count cannot show a weight.

### Two dead ends worth not repeating

**Reanimated's `synchronouslyUpdateUIProps failed for tag` storm is not this leak.** Six hundred
of them per two cycles (`RetryableMountingLayerException: Unable to find SurfaceMountingManager`)
fire from inside the react-native-screens exit animation, and they correlate perfectly with
markdown being rendered - the tempting conclusion is that the transition races surface teardown.
It is not the retainer: disabling system animations entirely
(`settings put global window_animation_scale 0`, plus `transition_` and `animator_duration_`)
silences every one of those warnings and the leak continues at its exact 225 views per cycle.
Correlation, no causation. Restore the three settings afterwards - they are the user's phone.

**One `dumpsys` sample is not a reading.** A plain settings push looked like +220 retained views
until a second sample eight seconds later showed 327, the baseline exactly. Take two samples per
checkpoint and trust the second; a gap between them is GC lag, not retention. The probe driver
prints both.

**Take the control on the SAME pairing before removing anything.** The first attempt at this bisect
compared a `ChatPane`-dropped build on a real desktop against a full-app number from the demo, and
`+78 vs +892` looked like near-total elimination when the honest comparison was `+78 vs +774`. The
conclusion happened to survive; the reasoning did not deserve to.

Worth knowing before that bisect: FlashList is at 2.0.2, and **v2 ships no Android sources at all**
(there is no `android/` directory in the package), so there is no native ViewManager of its own to
retain anything. Whatever holds the subtree is either JS-side or in the RN views these panes
compose.

The second row is the load-bearing one: roughly 83 views leak per pop with no WebView in the tree
at all. **The WebView is a passenger, not the cause** - an expensive one, worth ~40 MB of GL
surface each, which is why it dominated the symptom and misdirected the first investigation.

A heap histogram diffed between two dumps of the same process names where it does live. Fabric's
mount-item machinery grows in lockstep, about 47 objects per cycle:
`FabricUIManager$2` +282, `MountItemDispatcher` lambdas +281, `IntBufferBatchMountItem` +280,
`EventEmitterWrapper` +280, `SurfaceMountingManager$ViewState` +279. An `IntBufferBatchMountItem`
is a mount transaction that should execute and be discarded; 280 of them alive, each holding
`ViewState` entries and therefore views, is the leak. `react-native-screens` is clean by the same
measurement (`Screen` +3, `ScreenStackFragment` +3 - steady state, not per-cycle), so the original
"start at the expo-router / react-native-screens boundary" pointed at the wrong library too.

**It is WORSE on a release build, not better.** A 2026-08-27 re-measurement on a dev client saw
only 3 of 6 pops retain a WebView and recorded the leak as having improved to "intermittent". That
was a dev-client artifact. No dependency in the retention path changed between the two dates
(`react-native-pager-view` has been pinned at 8.0.2 since App Phase 1; `react-native-screens` last
moved on 2026-07-27, before both). Measured on a release build of the same commit:

| | Release baseline | After 6 open/close cycles |
|---|---|---|
| Views | 327 | 1219 (+892) |
| WebViews | 0 | **5 of 6 pops** |
| GL mtrack | 115 MB | 172 MB |
| TOTAL PSS | 483 MB | 621 MB |

Those survive a GC (confirmed by backgrounding the app: Java Heap fell 65.7 MB -> 33.5 MB while
`Views` and `WebViews` did not move). Roughly 23 MB of PSS per session open is the number that
matters for the App Review path, where a reviewer opens many sessions in a row.

**A plain route is the control, and it does NOT leak.** Six push/pops of `settings` - no WebView,
no panes, no session - grow `Views` by ~101, and every one of them is reclaimed by a GC, returning
to the baseline 327 exactly. The same six cycles on the session screen leave +892 views and 5
WebViews that a GC does not touch. Same app, same procedure, opposite outcomes: this is not
"expo-router leaks every route", and any future theory has to explain why one route's subtree
survives collection and another's does not.

That control also shows why the pre-GC number is worthless on its own. `Views` climbing after a pop
is the NORMAL state of a freshly popped screen; only what survives a forced collection counts. Force
one (`am dumpheap` on a debuggable build, or background the app and wait) before reading anything
into a delta.

**Judge nothing about this leak, or about smoothness, on a dev client.** The same commit measured
1003 MB PSS on the dev build and 483 MB on release, and the jank figures differ by more than two
orders of magnitude (see the frame-timing note below).

**This reframes the keepalive's role in REACT-NATIVE-5.** The keepalive never leaked - the
background path is flat four ways (below). What it did was hold the process resident for 5h31m so
that ordinary foreground accumulation never got reset by an OS kill. The five-minute ceiling
therefore does fix the OOM, but by making the process reapable again, not by stopping a background
leak. Detaching the markdown library's window-level accessibility listener is the real repair (see
"The cause: an accessibility listener left on the window's ViewTreeObserver" above); the ceiling
only buys back the safety net. This sentence used to end "fixing the unmount is the real repair",
which named the wrong cause: React unmounts correctly, and six pops produce six clean unmounts
while the native views are retained anyway.

### Idle CPU: the app costs half a core doing nothing, and it is Reanimated's per-frame flush (Reanimated 4.5.1)

**Open finding, measured but not fixed** - on Reanimated 4.5.1. The registered-mapper part of it
measured free on 4.7.1; see "Registered mappers on Reanimated 4.7.1 (measured): free" below
before quoting anything in this section as current. (This sentence used to add that 4.7.1
removed the per-frame loop. It did not: the native re-arm was still in `mappers.native.ts` through
4.7.2, and 4.8.0 is the first version without it, task #168. See the correction in that section.) An idle Agents list on a release build costs **~50% of a
core** while rendering ~84 frames per second that nobody asked for. Jank is 0.11%, the GPU is at
1 ms, and `dumpsys gfxinfo` calls it perfectly smooth - which is exactly the blind spot the
frequency gate in `.claude/rules/motion-conventions.md` warns about.

The tool that named it is `simpleperf` against a **profileable release build**
(`plugins/withAndroidProfileable.ts`, and the `/profile` skill for the procedure). 99% of the
app's cycles sit under one call chain:

```
Looper.loop -> Choreographer.doFrame -> ReactChoreographer
  -> worklets.AnimationFrameQueue.executeQueue        (94% of frame callbacks)
    -> worklets::AnimationFrameCallback::onAnimationFrame
      -> Hermes (the UI-thread worklet runtime)
        -> reanimated::NativeProxy.maybeFlushUIUpdatesQueue
          -> NodesManager.performOperationsRespectingDrawPass
            -> a deep recursive walk, then Fabric's RawPropsParser
```

**The cost is not the animation math.** `libreanimated.so` is 1.87% of the profile. The expensive
part is what the frame loop drags behind it: Fabric parsing and applying props (`RawPropsKey`
comparisons, `RawPropsParser::at`), `libhwui` redrawing (16.5%), and the ioctl traffic to submit
frames. One never-ending animation keeps that entire pipeline running at display rate.

**The mapper pass is unconditional, which is why "what is animating" is the wrong question.**
Read `react-native-reanimated/src/mappers.ts`: `scheduledMapperRun` re-arms itself every frame
for the life of the process on native ("We always run mappers on native"), starting at init.
`useAnimatedStyle` registers one mapper per mounted component (`useAnimatedStyle.ts` ->
`startMapper`), `mapperRun()` skips clean mappers but calls `updateMappersOrder()` - a recursive
topological sort over ALL of them - whenever the mapper count changes, which FlashList recycling
does constantly.

| Idle Agents list, release build | Median CPU | Range |
|---|---|---|
| As shipped | ~50% | 45-57 |
| Activity rings + skeletons inert (in-process A/B) | 40% | 26.5-47.5 |
| OS reduced motion (nothing animates at all) | **6%** | 5-11 |

**RETRACTED, and the retraction is the useful part.** An earlier revision of this section put
`PressScale` at "roughly 19 of those points" and called press feedback on every card the
highest-value question left open. That number came from subtracting across two DIFFERENT builds.
Measured properly - one APK, one process, the card implementation swapped at runtime through the
probe - it does not reproduce:

| Idle Agents list, same process | Median | Range |
|---|---|---|
| Card on `Pressable`'s own pressed state (no mapper) | 51% | 48.5-56.5 |
| Card on `PressScale` (a mapper per row) | 53.5% | 48.5-60 |
| Card on `PressScale`, after forcing every row to re-render | **49.5%** | 45.5-57 |

The old implementation measured LOWER on the cleanest sample. `PressScale` on `Card` costs
nothing resolvable, the swap was reverted, and cards keep the eased press. **Cross-build
subtraction is not measurement**, and this is the fourth mechanism in this investigation that
looked obvious and did not survive an A/B (see also the render executor, the `InputMethodManager`
served view, and the Reanimated warning storm).

Note what that leaves: the ~44 points between "as shipped" and OS reduced motion was
**unattributed** when this paragraph was first written. It is now attributed - see "The residual
is the mapper walk" below: it is non-drawing main-thread work that scales almost linearly with the
number of REGISTERED Reanimated mappers, dirty or not.

**Things that are NOT the cause**, each eliminated by measurement rather than argument:

- **Not the count of visible spinners.** Collapsing the Active section, then called Thinking (seven rows, three visible
  rings) moved 50.5% to 43%; collapsing *every* section, leaving no rows on screen at all, measured
  54% - higher, not lower.
- **Not screen identity.** Home 50%, Home fully collapsed 54%, Settings on top 50%, Board 66%.
- **Not the leak, and not fixed by fixing it.** This is orthogonal to the retention bug above.
- **Not the JS thread.** 96.8% of cycles are on the main thread; `mqt_v_js` is 1-3%.

### It is a known New Architecture regression, and one documented flag helps

This is not this app's invention. Reanimated's own
[Performance guide](https://docs.swmansion.com/react-native-reanimated/docs/guides/performance/)
carries a "Performance Regressions on New Architecture" section, and two open issues match this
app's shape closely: [#6853](https://github.com/software-mansion/react-native-reanimated/issues/6853)
reports a `withRepeat` + `withTiming` spinner taking Android from ~20% to 100% CPU with **iOS
unaffected** (that is our activity ring, almost line for line), and
[#7435](https://github.com/software-mansion/react-native-reanimated/issues/7435) reports Android
degradation after the New Architecture migration persisting from 3.16 through 4.0.

Of the three static feature flags that guide recommends, `USE_COMMIT_HOOK_ONLY_FOR_REACT_COMMITS`
is already on by default in 4.5.1 and the other two were off. **`package.json` now enables the one
that targets this path:**

```json
"reanimated": { "staticFeatureFlags": { "ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS": true } }
```

It is a native build-time flag, so it needs a rebuild and cannot be A/B'd in one process - which
means this is a cross-build comparison, the shape this section warns about everywhere else. It is
reported anyway because two independent signals agree and one of them is qualitative:

| Idle Agents list | Flag off | Flag on |
|---|---|---|
| CPU median, two 40s samples each | 51%, 49.5% | **45.5%, 47.5%** |
| Cycles sampled over 12s | 7.58B | **3.51B** |
| `libreactnative.so` share | 19.2% | **1.2%** |
| `RawPropsKey ==` / `RawPropsParser::at` | top symbols | **absent** |

The CPU delta (~4 points, ~8%) is inside a single sample's spread and would not be reportable
alone. What makes it credible is the composition change: the Fabric prop-parsing path that
dominated every earlier profile is simply gone, which is exactly what a flag named "synchronously
update UI props" claims to do. Retention is unaffected (327 -> 327 views, 0 WebViews over six
cycles), and the screen renders identically.

**Do not read the flag-on percentages as "hwui became the new bottleneck."** With the flag on,
`libhwui.so` rose to 25.5% *of the profile* - but the profile's denominator halved, so in absolute
cycles hwui went DOWN ~30%. Nothing became a new bottleneck; the whole pie shrank. A shared-object
percentage table silently renormalises after any real win, and this one misled a reader of this
section into a compositing-cost diagnosis the next measurement disproved. Compare cycles/second
across runs, never bare percentages.

`DISABLE_COMMIT_PAUSING_MECHANISM` was NOT enabled: it is only useful alongside React Native's
`preventShadowTreeCommitExhaustion`, which requires building RN from source (patching a C++ header
and substituting the Gradle module). Disproportionate here, and recorded so nobody re-derives it.

### The residual was the mapper walk: on Reanimated 4.5.1, idle CPU scaled with REGISTERED mappers

**Attributed 2026-08-30, by two in-process experiments the earlier rounds never ran** - reading
frames alongside every CPU number, and varying registered-mapper count at runtime (the probe's
`extra-mappers` variant, `src/devsupport/MapperLoad.tsx`). Release build, Pixel 11 Pro, demo
pairing, Agents list, 40s samples:

| Arm (one process, toggled at runtime) | CPU median (range) | Frames / 40s |
|---|---|---|
| As shipped, visible, 7 spinners | 41% (34-50) | 3590 (~90fps) |
| Covered by Settings (spinners gated off by ScreenMotion) | **23% (22-25)** | **0** |
| +64 clean never-animating mappers, visible | **70% (59-76)** | ~display rate |
| Extra mappers removed again (drift control) | 39% (36-48) | - |

Two conclusions, each carried by one row:

1. **The residual is non-drawing main-thread work.** 23% of a core with ZERO frames rendered and
   the GPU histogram empty - compositing cannot be the cost when nothing composites. This is the
   measurement the "hwui share rose" percentage table appeared to contradict (see the
   denominator note above).
2. **On Reanimated 4.5.1, idle CPU scaled almost linearly with the number of REGISTERED mappers,
   dirty or not: ~0.47 points each.** (The same probe measured 64 registered clean mappers as
   free on 4.7.1: see "Dependency refresh, 2026-10 (task #102)". This note used to say 4.7.1
   removed the frame loop behind this; it did not, the native re-arm ran through 4.7.2, and 4.8.0
   is the first version without it, task #168.) 64 permanently-clean mappers (a shared value nothing ever changes)
   added ~30 points and removing them took it straight back. The per-vsync flush walks the
   registered set; "mapperRun skips clean mappers" is true of the callback body and false of the
   walk's cost. The jump landed mid-sample exactly as the FlashList rows re-rendered and mounted
   the mappers, which is as close to a signature as `top` gives.

**The fix that follows: register animated hooks only on the branch that animates.**
`AgentStatusIcon` used to call `useAnimatedProps` (an inert march) and `useAnimatedStyle` (the
spin) above its early returns, so every idle-envelope row registered two dead mappers. The hooks
now live in `SpinningMark`/`MarchingMark`, children mounted only while animating: an idle row
registers zero, a working row registers one. The mechanism is locked by the "registered mappers"
block in `tests/components/AgentStatusIcon.test.tsx` (red-green verified: restoring the
unconditional hooks fails all four). The remaining per-row mapper on a resting feed is `PressScale`
(one per card; measured unresolvable in the earlier swap A/B, consistent with ~0.5 points). The
section-pulse overlay used to be a second one per row, and this section once called gating it a
deferred follow-up because "a time-window mount needs a clock" seemed to fight the strict
react-hooks purity/set-state-in-effect lints. It did not need to fight them. The pulse is now
`src/screens/home/SectionLandingPulse.tsx`, a gate KEYED by session and change instant that
reads the clock in a lazy `useState` initializer and unmounts itself from a `setTimeout`
callback, with its animated half mounted only for the ~1 s window. What forced it was not CPU:
on 2026-10-05 an always-mounted overlay kept its first write on an iOS card until force-kill (see
`motion-conventions.md`). No CPU delta is claimed for the change; the mapper reduction is locked by
the "registered mappers" block in `tests/components/SectionLandingPulse.test.tsx`.

**What the fix is worth is NOT settled by a before/after of the shipped screen, and this section
does not claim one.** The post-fix build measured 46-47% (36-53) against the pre-fix 41% (34-50) -
a CROSS-BUILD pair, taken while the demo showed eight spinners against seven, on a screen whose
run-to-run spread is wider than the expected ~5-7 point saving (idle rows on screen x 2 mappers x
~0.47). Per `performance-claims-are-measured.md` that pair resolves nothing, and quoting it as a
win (or a regression) would repeat the exact mistake this section keeps correcting. The claim that
IS made: the mechanism is measured (the extra-mappers A/B), the reduction is proven (the test
block), and the arithmetic follows. A same-process probe variant toggling the split is the
experiment that would put a number on it, if one is ever needed.

The old "next step" here - patching Reanimated to count DIRTY mappers per pass - is superseded:
dirtiness was the wrong axis. The open upstream question is why walking clean mappers costs what
it does (issues #6853 / #7435 territory), which no app-side change answers.

Two rules earned the hard way, both now in `performance-claims-are-measured.md`: an A/B belongs in
ONE process, and a delta smaller than the run-to-run spread is not a result. The spread on this
screen is 45-57%, so nothing under ~12 points can be concluded from a single pair of runs.

Two smaller notes for whoever picks this up. The activity-ring gate
(`src/components/motion/ScreenMotion.tsx`) stops looping motion on a blurred screen: worth ~9
points when it fires, but its direct blurred-screen delta (50% against 47.5%) sits inside the
run-to-run spread, so treat it as correctness rather than a measured saving. And the Reanimated
`synchronouslyUpdateUIProps failed` storm during screen exits - ~385 warnings per close, each
building a 75-frame stack trace - was a **consequence of the retention leak** and disappeared when
that was fixed.

### Frame timing: the app is smooth on release, and only on release

Measured 2026-08-29 on a Pixel 11 Pro with `adb shell dumpsys gfxinfo com.kangentic.mobile`, same
commit, same screen (the Agents list with eight spinning activity marks):

| | Dev client | Release |
|---|---|---|
| Janky frames | 24.73% | **0.11%** |
| 50th percentile frame | 21 ms | **7 ms** |
| 99th percentile | 48 ms | **12 ms** |
| Slow UI thread | 2984 | **4** |
| Missed Vsync | 1469 | **1** |

GPU time is 1 ms at every percentile in both, so nothing here is GPU-bound: the dev-client cost is
entirely UI/JS thread, and it is the dev runtime rather than the app. **A "feels laggy" report
gathered on a dev client is not evidence about the shipped app.** Sitting idle on release measures
0.05% jank.

One real finding survives that comparison, and it is about **battery, not smoothness**: the idle
release build rendered 6131 frames in a 51-second window, which is continuous 120 Hz compositing
while nothing is happening. The app never goes idle.

### The activity spinners cost more than half a CPU core

Measured with `adb shell top -b -n 4 -d 2 -q -o CMD,%CPU -p $(pidof com.kangentic.mobile)` on the
release build, idle, no interaction, against the demo pairing:

| State | CPU |
|---|---|
| Backgrounded | ~24% |
| Agents list, Active (then Thinking) section collapsed (no spinners rendered) | ~43% |
| Settings pushed over a collapsed Agents list | ~46% |
| **Settings pushed over an EXPANDED one (8 spinners animating, invisible)** | **~72%** |
| **Agents list, 8 spinners visible** | **~106%** |

Two independent wastes, both isolated by A/B on the same screen (collapsing the Active section, then called Thinking
removes the spinners and changes nothing else):

1. **~63 points for eight visible spinners** - roughly 8 points per icon. **FIXED 2026-08-29.**
   `AgentStatusIcon` drove the spin through `useAnimatedProps` into an SVG `<G>`'s `matrix` prop,
   so every spinner re-rendered react-native-svg on every frame. The turn is now a
   `transform: [{ rotate }]` on the wrapping `Animated.View`, composited natively, with a static
   `<Svg>` inside. Measured on release, Agents list, eight spinners, idle:

   | | Before | After |
   |---|---|---|
   | CPU | ~106% | **~56%** |
   | Spinner-attributable cost | ~63 points | **~13 points** |
   | Janky frames | 0.11% | 0.06% |
   | GPU memory | 92.26 MB | **52.18 MB** |

   Rotating the whole `<Svg>` is exact rather than approximate because the only animated mark is a
   single circle at its viewBox centre; `tests/unit/activityMarks.test.ts` asserts that for every
   spinning mark so a future off-centre one fails the build. The wrapper is rendered ONLY on the
   spinning branch, which is what keeps the e4e5524 tilted-envelope bug fixed - a transform on a
   node that survives a working-to-idle rebind keeps whatever angle Reanimated last wrote, because
   Reanimated writes to the native view and React's prop diff never clears it.

2. **~26 points animating a screen nobody can see. STILL OPEN.** `freezeOnBlur` is not set
   anywhere, so a covered Agents list keeps its spinners running while Settings, a session, or a
   sheet sits on top (measured: Settings costs ~72% over an expanded list against ~46% over a
   collapsed one). Gating the animation on screen focus would be a pure win with no visual change.
   Be aware `freezeOnBlur` alone may not fix it - it suspends React rendering, while this cost is
   Reanimated driving a native transform, which continues regardless. Measure rather than assume.

Neither is a leak: the effects call `cancelAnimation` on unmount and the gating already covers
reduced motion and the mark's legibility floor.

**The demo is NOT what makes those numbers big - measured against a real desktop.** The obvious
suspicion is that the in-process mock desktop (a 1-second feed tick plus a PTY capture replaying on
its own recorded timing) inflates everything and a real user pays less. It does not. Same release
build, same handset, paired to a real desktop over the hosted relay:

| State | Demo pairing | Real desktop |
|---|---|---|
| Agents list, screen on | ~54% (8 spinners) | ~50-57% (**1** spinner) |
| Static Settings screen, screen on | ~46% | ~46% |
| **Screen OFF** | - | **0.0%, every thread** |
| Session screen, Terminal, streaming hard | - | ~100% |

Read that table with the correction below: only the screen-off row is a clean measurement.

Real is slightly WORSE than the demo while showing seven fewer spinning marks, so the live channel
costs at least what the simulator did.

**CORRECTION: there is no background CPU floor. The row above saying ~36% is wrong.** It was
measured seconds after pressing HOME, with the screen still on and the desktop actively streaming.
Measured properly - screen off, `top -H` per thread - **every thread reads 0.0% and the process
totals zero**, and it stays there through a deliberate 150-line burst of terminal output. The app
is well behaved at rest. Any earlier reading of a "floor" was load, not idle.

**What the screen-on numbers actually measure is the observer.** With the screen on, the app ranges
43-69%, and that range is NOT explained by what is displayed: a static Settings screen costs ~46%
against the Agents list's ~50%, and collapsing the only spinning mark made CPU go UP, not down. The
variable is how hard the desktop is streaming - which, when an agent session is the thing doing the
measuring, is the measurement itself. Every adb command run during a session streams its output to
the phone.

So a live pairing can answer exactly one question well: **does the app idle at zero when nothing is
happening?** It does. It cannot answer "what does surface X cost", because the load moves under the
comparison. For any marginal cost, use the DEMO, whose PTY capture replays on fixed timing - that is
what the demo is good for, and it is the opposite of the conclusion the previous revision of this
section drew.

The pure-TS `@noble` ChaCha20-Poly1305 hypothesis (no native crypto module, by design) is neither
supported nor refuted by any of this and remains untested.

**Two traps that cost measurements in the session that produced this table**, both of which
silently produce plausible numbers:

- **`top -p <app pid>` does not see the WebView.** Android runs WebView in a sandboxed renderer
  process (`com.google.android.webview:sandboxed_process*`), so any xterm rendering cost is
  invisible to a measurement scoped to the app. Sample the renderer too, and identify WHICH one is
  yours - several apps have their own.
- **Check the screen is actually on.** A locked phone reads as a low, believable foreground number.
  Two readings here had to be discarded for exactly that. Screenshot alongside the sample.

Also mind that a real desktop is an UNCONTROLLED load: these foreground figures move with whatever
the agents are doing. For a marginal cost (does the Terminal segment cost more than Chat?), A/B on
the DEMO, whose PTY capture replays on fixed timing; use the real pairing for the absolute floor.

Reproduce with `adb shell dumpsys meminfo com.kangentic.mobile`, reading `Views` and `WebViews`
from the Objects block and `Heap Alloc` from the **Dalvik Heap** row. Do not read `Java Heap` out
of the App Summary block: that is a PSS figure covering shared and zygote pages and it moves for
reasons unrelated to allocation - it showed 24-40 MB while the real ART allocation was 13 MB.

### What has been measured, and what it ruled out

`dumpsys meminfo` works on a non-debuggable app even though `am dumpheap` does not, so the
following ran against the **real Play build** (`0.4.0+4`) on the affected Pixel 10 Pro - paired,
with a live desktop session streaming, USB-powered so Doze stayed `ACTIVE` throughout, and with
the foreground service verified alive at every sample. It measures whether the Java heap grows,
and how fast; it cannot attribute growth to an allocator.

| Probe | Condition | Java heap |
|-------|-----------|-----------|
| Steady state, light path | Board screen, `terminal:false`, 24 min | Flat, 22.5-22.7 MB |
| Steady state, heavy path | Session screen, `terminal:true`, 24 min | Flat, 24.2-24.6 MB |
| Traffic burst | 5.1 MB / 40k lines of PTY output | GC'd DOWN to 21 MB, no growth |
| Cycle accumulation | 25 background/foreground round trips | Flat, 39.7-40.5 MB (+/-400 KB) |

Across all four, view count, `Activities` and `AppContexts` stayed constant (no view or context
leak), and total PSS *declined* as the system reclaimed backgrounded pages.

So three plausible mechanisms are ruled out at this granularity: **PTY bytes leaking Java-side**,
**OkHttp/`WebSocketModule` frames queueing while backgrounded**, and **per-cycle accumulation
across background/foreground transitions**. Steady-state Java heap sits around 24 MB backgrounded
and 40 MB freshly resumed, against a 256 MB growth limit - roughly a 6x gap that something would
have to close.

These four probes are what redirected the search to the foreground path. Read them as "the
background path is clean", not as "there was no bug" - they were run at PSS granularity over
24-minute windows, and it was the `Views`/`WebViews` object counts, not the heap figures, that
eventually made the real leak obvious.

**Do this against a build WITHOUT the ceiling.** With the keepalive stopping after five minutes,
heap growth stops with it, so a current build probably cannot reproduce the crash at all.

That does **not** make the soak urgent, which is worth stating because the opposite is the easy
assumption: `0494983` is the last pre-ceiling commit and git keeps it indefinitely, so the
unbounded build stays reproducible forever. Shipping the fix costs only the natural crash signal
in Sentry, and a REACT-NATIVE-5 event carries an OOM stack, not a heap dump - it was never going
to identify the allocator on its own. Run the soak when convenient; just run it from that commit
rather than from HEAD.

**Not the shipped Play build, though - it cannot be dumped.** `adb shell am dumpheap` requires the
target to be debuggable (or the device to be `userdebug`/rooted), and this project sets neither
`android:debuggable` nor `android:profileable` anywhere: the production build is a plain `user`
release, so the dump is refused. Discovering that after an overnight soak costs the whole night.

Use a **`development`-profile build from a commit before the bound landed** (`0494983` is the last
one). It is debuggable, so it dumps. Its absolute numbers are not release numbers - dev bundle, no
R8 - but the target here is *which retained set grows monotonically over hours*, and that survives
the difference. If release-accurate numbers turn out to matter, the next step up is a
release-buildType build with debuggable forced on for that one artifact, which needs a small config
plugin (follow `withAndroidE2eGwpAsanOff.ts`, which is gated to a single profile the same way) -
never a hand edit under `android/`.

1. Install that build on a physical device and pair it against a live desktop with an agent
   session actively streaming. `device.low_memory` was `false` in the crash, so the device being
   otherwise healthy is expected and not a reason to stop.
2. Baseline right after backgrounding:
   `adb shell am dumpheap com.kangentic.mobile /data/local/tmp/heap-baseline.hprof`
3. Leave it backgrounded for several hours. The reported crash took 5h31m of uptime; the
   REACT-NATIVE-3 timestamps cluster around overnight stretches.
4. Second dump, same command, `/data/local/tmp/heap-after.hprof`.
5. `adb pull` both, convert with `hprof-conv` if Android Studio asks, and diff the **dominators**
   in the Memory Profiler. The question is which retained set grew, not which class has the most
   instances.

**These dumps are app data, not just diagnostics.** This app's crypto is pure TypeScript on
Hermes, so Noise keys and decrypted transcript content live in the JS heap rather than behind a
native module. An `.hprof`, a Perfetto heap profile, or a bugreport taken from a paired build can
carry both, and `logcat` can carry transcript text. Keep captures local, never attach one to an
issue, a PR, or a CI artifact (the repo is public), and delete them from the device and the host
when the investigation is done.

Candidates considered and left open, none confirmed: OkHttp / `WebSocketModule` frames queueing
on the Java side while the JS thread is throttled; notifee notification objects; retained Fabric
view state across the background cycle; the xterm WebView. Note the in-JS buffers were checked
and are bounded (`src/state/terminalFeed.ts` caps each retained session's ring at 128KB), and
they live on the Hermes heap anyway, which is not the heap that died.

One targeted candidate worth knowing about before reading the dump: a session screen left open
while the app backgrounds keeps `terminal: true` on its stream subscription
(`subscriptionManager.ts`), so live PTY bytes keep arriving with no one watching. That want is now
the screen's RETENTION of the session's ring (`retainTerminal` in `src/state/terminalFeed.ts`,
reference counted and read by every subscription manager at subscribe time), because a flag kept
on the manager was lost when a connection rebuilt it and froze or blanked the mirror. So dropping
the bytes on background is no longer a one-line change: it needs a background-only want that does
not release the retention, or the ring the screen returns to is gone. It was deliberately NOT made
pre-emptively - a speculative fix landed before the dump would muddy exactly the reading the dump
exists to give.

### Dependency refresh, 2026-10 (task #102)

Task #102 moved every package it could to its latest version (the holds and their reasons are
in the table under "Dependencies held past the Expo SDK mapping") and turned R8 optimization on.
This records what was MEASURED about the result, separately from what the release notes claim.
Every number below is a release build on the `kangentic_profile` AVD (API 36, `default` image,
demo-paired), **cold-booted first**: before the boot, the same APK launched in 11 to 13 s; after
it, in about 1 s (see `/profile`'s "Which device").

**Three arms, three APKs, all x86_64 release builds with the connection trace and the retention
probe compiled in:** `base` is `main` before the task (18d7bdd, plus the probe variant below
cherry-picked locally), `deps` is every dependency move without the R8 plugin, and `r8` is
`deps` plus the plugin. `deps` and `r8` bundle byte-identical JavaScript (the bundle's sha256
matches), so those two differ only in dex and resources. Every comparison across arms is a
cross-build A/B by necessity; the in-process probe arms are the exception, and say so. All three
were built BEFORE the branch was rebased onto main's Agents-feed redesign (the project and column
strip, task numbers, section filter), so the screen-level numbers below describe the older feed
layout.

**Size (measured).**

| APK (x86_64) | Size | What moved |
|---|---|---|
| `base` | 54.77 MB | |
| `deps` | 52.74 MB | native libs -2.62 MB (enriched-markdown 1.x with math off drops `libratex_ffi.so`), KaTeX fonts -0.5 MB, JS bundle +0.81 MB, dex +0.14 MB |
| `r8` | 49.75 MB | dex 21.32 -> 13.63 MB uncompressed (3 files -> 2), resources 4.65 -> 4.08 MB (214 files) |

The four-ABI production AAB is in the R8 entry of "Build System".

**Cold start (measured): no resolvable change.** 24 launches per arm, in four rounds whose arm
order alternated, each launch a force-stopped `am start -W -S` after a compile from the APK's own
baseline profile:

| Arm | TotalTime | Process start to JS entry | App CPU at first frame |
|---|---|---|---|
| `base` | 948 ms (IQR 910-976) | 426 ms (388-466) | 1050 ms (1000-1110) |
| `deps` | 936 ms (872-1013) | 418 ms (395-458) | 1035 ms (970-1140) |
| `r8` | 924 ms (884-949) | 414 ms (380-436) | 1010 ms (950-1055) |

The medians fall in the order the changes would predict, but every gap is smaller than one
arm's interquartile range, and the per-round medians cross over, so none of it is a result.
Inferred, not measured: whatever R8 optimization saves on the Java and Kotlin startup path is
smaller than this rig's spread, which on these numbers means well under 100 ms.

**Session-screen retention (measured): the leak stays fixed without the patch.** This section's
protocol on `deps` (enriched-markdown 1.1.1, no patch) and `base` (0.7.4, patched), on the same
demo session and the same tap target. Six open/close cycles each, then a forced GC (background
and wait), with the second of two `dumpsys meminfo` samples trusted:

| Arm | Views before / after | WebViews before / after | Every cycle opened |
|---|---|---|---|
| `base` | 350 / 351 | 0 / 0 | 6 of 6 (539 views, 1 WebView while open) |
| `deps` | 351 / 351 | 0 / 0 | 6 of 6 (539 views, 1 WebView while open) |

The old leak was +225 views and +1 WebView per cycle. A cycle counts as opened only when the
view count rose 100+ over the list's GC'd baseline with a WebView present, so a tap that opened
nothing cannot pass as "no leak". The first scripted run checked for a WebView rising across
each tap instead and undercounted: five seconds after a pop, the popped screen is still partly
alive (487 views, 1 WebView), which is the normal state the Memory bullet in CLAUDE.md warns
about. Native heap rose 30 to 40 MB over the first opens in BOTH arms and then held, which is
first-open warm-up (the WebView and its caches), not retention.

**Not measurable with these tools: expo-modules-core #50603.** The `composer-no-dictation` probe
variant was added to isolate it (one composer, four speech listeners per session open, a
listener kept alive by `remove()` on 57.0.20). What it would retain is a handful of JS objects
per open, far below the 15 to 20 MB swing in native heap between identical runs, and Hermes
heap is not readable on a release build. The fix is in the build because the release notes say
so; there is no measurement either way.

**Registered mappers on Reanimated 4.7.1 (measured): free.** The `extra-mappers` probe, in ONE
process on a release build of the branch (Reanimated 4.7.1, the probe and the connection trace
compiled in), five phases off / extra / off / extra / off, two 40-second windows each:

| Phase | Mapper units mounted | Idle CPU, median of each window | Frames |
|---|---|---|---|
| off | 0 | 26%, 30% | ~57/s |
| extra | 64 | 23.5%, 24% | ~57/s |
| off | 0 | 23%, 25% | ~57/s |
| extra | 64 | 21%, 22% | ~57/s |
| off | 0 | 25%, 24.5% | ~57/s |

The same 64 mappers cost ~29 points on 4.5.1 (2026-08-30). On 4.7.1 they cost nothing this rig
can resolve. The 4.5.1 figure is the historical one; it was not re-run against the fixed probe,
because the 4.5.1 cost is already measured and the open question was 4.7.1.

**CORRECTED (task #168): the measurement stands, the mechanism it was credited to does not.** This
paragraph said the result was "what removing the self-re-arming frame loop predicted", resting on
a diff of `mappers.ts` 4.5.1 -> 4.7.1. On 4.7.x that is the web file. The native file beside it,
`mappers.native.ts`, still re-armed `scheduledMapperRun` every frame under its "We always run
mappers on native" comment through 4.7.2, read in the installed 4.7.2 source. 4.8.0 is the first
version that drops the re-arm and requests a run only on demand (`requestMapperRun`, reanimated
#11372). Why clean mappers went free on 4.7.1 with the loop still running is inferred, not traced:
`mapperRun()` skips its walk over the sorted mappers while `isAnyMapperDirty` is false. Whether
4.8.0 is cheaper again is not measured. The run that would say is this probe's `extra-mappers`
arm and an idle Agents list paired with a frame count, on a 4.8.0 release build (`/profile`).

**The first attempt was void, and why is the reusable part.** Run against the three arms, the probe
raised `dumpsys meminfo` Views by only 8 or 9 (one row's `EXTRA_MAPPERS_PER_ROW`) where 64 were
expected, and its CPU readings sat inside a 22-60% spread. `MapperLoad` read the variant at render
time without subscribing, and the feed's rows are memoized, so after the Settings switch only a row
that happened to re-render mounted anything; scrolling the list did not help, and Views cannot
prove the arm anyway, since a card's own view count moves with the scroll position. The probe now
subscribes to the variant and logs `mapper-load mounted=N` on the connection trace. Read that count
before any CPU number from this arm.

**Idle CPU on the Agents list (measured): no resolvable change.** Two interleaved rounds of
two 40-second windows per build (20 `top` samples each, frames counted over the same window):
round 1 read `base` 21% and 21%, `deps` 18.5% and 16.5%, `r8` 19% and 34%; round 2, in reverse
order with the host busier, read `r8` 19.5% and 28%, `deps` 34.5% and 43.5%, `base` 19% and
17.5%. The two rounds disagree about the ordering, and each window's own range ran from about
12% to 56%. Frame counts were flat at about 55 a second in every arm (the Thinking rows'
spinners), so this screen still draws continuously whatever the Reanimated version.

### Expo SDK 58 upgrade, 2026-11 (task #140)

Task #140 took Expo SDK 58, React Native 0.88.1 and AGP 9. This records what was MEASURED. **Every
comparison here is across two builds**, so it is a cross-build A/B by necessity: a dependency move
cannot be toggled in one process. Both arms are x86_64 release builds with the connection trace and
the retention probe compiled in, on the `kangentic_profile` AVD (API 36, `default` image,
demo-paired), cold-booted, and each APK reinstalled and recompiled from its own baseline profile
before its round. `SDK 57` is `114393f`, which is `main` at 57.0.32 plus this task's three
pre-upgrade fixes and a docs commit; `SDK 58` is `7b322b4`, the branch with the R8 fix under "Build
System". The cold starts and idle samples alternated the two within one emulator boot.

**Size (measured).**

| APK (x86_64) | Size | dex | Resources | JS bundle | Native libs |
|---|---|---|---|---|---|
| SDK 57 | 47.70 MB | 13.01 MB | 765 files, `resources.arsc` 1.26 MB | 8.16 MB | 29.88 MB |
| SDK 58 | 47.07 MB | 10.43 MB | 765 files, `resources.arsc` 0.98 MB | 7.64 MB | 31.08 MB |

The R8 fix itself cost 70 KB of dex and 30 KB of APK. The resource file count did not change, so
deleting the R8 plugin lost nothing: AGP 9 turns optimized resource shrinking on by default.

**Cold start (measured): JS entry is sooner, and first frame has not regressed.** 24 launches per
arm, in four rounds whose arm order alternated, each a force-stopped `am start -W -S`.

| Arm | TotalTime | Process start to JS entry | App CPU at first frame |
|---|---|---|---|
| SDK 57 | 973 ms (IQR 907-1028) | 452 ms (427-479) | 1220 ms (1080-1405) |
| SDK 58 | 876 ms (856-930) | 380 ms (366-408) | 1245 ms (1095-1485) |

JS entry is a result: the ranges do not overlap, and SDK 58 led in all four rounds (400 vs 418, 424
vs 487, 356 vs 469, 370 vs 432 ms). TotalTime is not: the 97 ms gap is inside the SDK 57 range and
round one tied (917 vs 915 ms), so read it as no regression, not as an improvement.

**Idle CPU on the Agents list (measured): no change.** Two 40-second windows each, 20 samples,
frames over the same window: SDK 57 read 21 and 21.9%, SDK 58 read 22.5 and 22.75%, both at 58 frames
a second, with per-sample ranges of 19-25% and 20-27%. A point is inside that spread.

**Retention and memory at rest (measured).** This section's six open and close cycles, then a GC by
backgrounding, trusting the second of two `dumpsys meminfo` samples. Each arm ran twice, and the
first SDK 57 run came from an earlier boot of the same AVD.

| Arm | Views before / after | WebViews before / after | Opened | Total PSS at rest | Native heap at rest |
|---|---|---|---|---|---|
| SDK 57 | 444 / 445, 444 / 445 | 0 / 0, 0 / 0 | 6 of 6, 6 of 6 | 167, 165 MB | 67, 68 MB |
| SDK 58 | 445 / 446, 445 / 446 | 0 / 0, 0 / 0 | 6 of 6, 6 of 6 | 137, 136 MB | 50, 50 MB |

The leak stays fixed on React Native 0.88, and `react-native-enriched-markdown` 1.1.1 needed no
change. SDK 58 sits about 29 MB lower at rest, and the same gap holds after six opens (283-296
against 253-255 MB). The two readings of each arm agree and the arms do not overlap, so that is a
result on this rig. **Why is not known**: nothing here isolates it, so no cause is claimed, and an
emulator number says nothing about a phone's absolute memory.

**Visual comparison (measured).** The store capture flow on both SDKs on the iOS simulator, extended
on throwaway refs to end on Settings and Devices, with a pixel diff per frame. SDK 58's transparent
header default did not reach this app: nothing changes in the native header on Settings, Devices or
the file diff, because `headerStyle.backgroundColor` is set stack-wide. Settings is identical on
Android. Text rows sit fractionally taller on iOS under React Native 0.88, which accumulates to about
3 points by mid-screen and needs an overlay to see. The one change a person would notice is the
approval shield, which `@kangentic/branding` 2.13 redraws as quartered. The maintainer approved it.

**Not proven on hardware before merge.** The maintainer chose to check these live after the release,
so until then they are unproven on SDK 58. Everything above is emulator, simulator or CI.

- iOS: the Notification Service Extension decrypting a push to a killed app (a simulator cannot
  prove it), a cold-start tap routed exactly once, a Notify me banner showing while other pushes
  stay hidden, and `kangentic-pair://demo` on a cold start after an unpair.
- Android: a push to a killed app, which is the only runtime test of the regenerated task-manager
  patch and of the R8 fix on the background path. Read `adb logcat -d -b crash` afterwards. Also a
  push while the app is open, which must draw exactly one notification: left alone, the default
  handler expo-notifications 58 installs posts a blank one beside it. That was read from the
  library's source and never reproduced, and the `setNotificationHandler(null)` that stops it is
  pinned by a unit test only.
- Both: terminal pinch, and dictation. Board swipes on iOS. `pager-view` 10 and `gesture-handler` 3.5
  were days old when taken, so a problem in either means falling back to the mapped version.

### Dependency upgrade, 2026-11 (task #151)

Task #151 took `react-native-enriched-markdown` 1.2.0, `react-native-reanimated` 4.7.2,
`react-native-pager-view` 10.0.3 and `@sentry/react-native` 8.36.0, with seven smaller moves and a
lockfile refresh. This records what was MEASURED and what was only read. Every build is an x86_64
release build with the retention probe compiled in, on the `kangentic_profile` AVD (API 36,
`default` image, demo-paired), cold-booted before each retention arm.

**The two arms differ in one native package.** `control` is the branch at `599f354`: every phase
but the markdown one, so 1.1.1 with reanimated 4.7.2, pager-view 10.0.3 and Sentry 8.36.0 already
in. `1.2.0` is `ba0d4de`, the finished branch. Between them sit the markdown upgrade, the lockfile
refresh, which moved no native module (read from its lockfile diff), and the heading fix below,
which is JS. A dependency cannot be toggled in one process, so this is a cross-build A/B by
necessity, as the SDK 58 one above was.

**Both arms carried the same capture-only demo content**, applied to `mockDesktop.ts` for the
build and never committed. The demo's chat message and its one completed Description each gained
nested ordered and bullet lists, inline code in a list item and in a heading, an ordered list that
starts at nine, and a fenced code block. The shipped demo has none of those shapes, and they are
the paths 1.2.0 changed. So these counts are not comparable with the SDK 58 table above, which ran
on the shipped demo.

**Retention (measured): the leak stays fixed on 1.2.0.** This section's protocol: a GC'd baseline,
the open and close cycles, a GC by backgrounding for nine seconds, then two `dumpsys meminfo`
samples eight seconds apart with the second trusted. One run per row. The two samples agreed in
every reading.

| Screen | Arm | Views before / after | WebViews before / after | Opened |
|---|---|---|---|---|
| Session, Chat lens | control | 444 / 444 | 0 / 0 | 6 of 6 (815 views, 1 WebView while open) |
| Session, Chat lens | 1.2.0 | 444 / 444 | 0 / 0 | 6 of 6 (815 views, 1 WebView while open) |
| Completed task, Description | control | 801 / 801 | 0 / 0 | 7 of 7 (848 views while open) |
| Completed task, Description | 1.2.0 | 801 / 801 | 0 / 0 | 7 of 7 (850 views while open) |
| Session, `single-markdown` | control | 801 / 801 | 0 / 0 | 6 of 6 (907 views, 1 WebView) |
| Session, `single-markdown` | 1.2.0 | 801 / 801 | 0 / 0 | 6 of 6 (907 views, 1 WebView) |
| Session, `markdown-not-selectable` | control | 801 / 801 | 0 / 0 | 6 of 6 (1172 views, 1 WebView) |
| Session, `markdown-not-selectable` | 1.2.0 | 801 / 801 | 0 / 0 | 6 of 6 (1172 views, 1 WebView) |

The baseline moves from 444 to 801 once the Board tab has been opened, because the Board mounts
every column's page, so the later rows start there. The Description row is the first retention
reading of the `flavor="github"` container, which the probe's variants do not reach. It ran seven
opens in both arms: on `control` the seventh was a screenshot, to see that the cycles had opened
the Description and not the Conversation segment. Total PSS at rest read 133 MB on `control` and
135 MB on `1.2.0`, and 261 and 264 MB after the six session opens. That is one run each, inside
the spread this rig has shown before, so it is not a result.

**The cycles were driven with `adb shell input tap`, not Maestro, on purpose.** Maestro attaches an
accessibility client, and this leak lived on an accessibility path, so a Maestro-driven arm would
not be the app a person runs. `uiautomator dump` cannot help either: it gives up with "could not get
idle state" on a feed whose spinners never stop. Tap targets were read off a screenshot. One
`adb shell "..."` call per run holds the taps, the waits and the `dumpsys meminfo` reads, so the
timing is the same in both arms.

**Launch (measured).** Four release builds cold-launched into the demo feed with
`adb logcat -d -b crash` empty: `main` at `6fa731f`, `control`, the tree after the lockfile refresh
(`a42e4fb`) and `1.2.0`. On `a42e4fb` the buffer was read again after markdown rendered in a
session's Chat, and on `1.2.0` at the end of the retention runs, after the Chat and the
Description had each rendered many times. Reaching the demo feed also means the handshake ran on
the `@noble` 2.4.0 libraries the refresh brought.

**What only the 1.2.0 build could show, on Android.** The app's own build ran codegen for the
package (`:react-native-enriched-markdown:generateCodegenArtifactsFromSchema`), Expo autolinked the
new C++ parser TurboModule (the generated `autolinking.cpp` registers `EnrichedMarkdownParser`),
and R8 kept the classes native code looks up by name, since markdown parsed and drew in a release
build. iOS was not built here.

**Read from source, not measured.** In the installed 1.2.0,
`AccessibleMarkdownTextView.onDetachedFromWindow()` still calls `accessibilityHelper.cleanup()`,
which removes the pending layout listener, and that helper holds the only `ViewTreeObserver`
registration under the package's Android sources.

**A regression the release build showed: 600-weight headings drew at body weight.** No test could
have caught it, because the component tier mocks the native view. On the first 1.2.0 build,
"Done when" in a completed Description matched the paragraph above it, and so did the chat's
`##` heading. Read from the installed sources: 1.2.0 sets its heading span at top priority so it
applies first (`HeadingRenderer.kt`), which lets the text run's own span decide the typeface
(`TextSpan.kt`). That span asks React Native for a typeface by family name and weight, and with a
family name `ReactFontManager.getTypeface` uses `nearestStyle`, which is regular for any weight
under 700. The library's default heading family is `sans-serif`, so 600 became 400. On 1.1.1 the
heading span applied last and built its typeface in two steps, which kept the real weight.
`MarkdownBlock` now passes an empty font family on an Android heading, which skips the by-name
lookup. Seen on the next build: the headings are bold again and no line moved. By the same rule a
700 heading was never affected, which is read and was not on screen. Also read and not seen: the
fix needs Android 9 (API 28), because below it `TypefaceStyle.apply` rounds to the nearest style
on this path too, so a 600 heading stays regular there. iOS was not checked.

**1.2.0's visible changes that stay (seen on the same builds).** Inline code inside a list item or
a heading now draws in the monospace face the app always asked for, where 1.1.1 drew it in the
body face inside its box. A bullet nested under a numbered item sits at the normal distance from
its marker, where 1.1.1 left a wide gap. A fenced block's header gains a line wrap toggle by
default, in the GitHub flavor only, and `MarkdownBlock` turns it off so an upgrade adds no control.

**Board on pager-view 10.0.3 (10.0.3 on `control`, 10.0.0 on a build from before that move; one
screen recording per version at 30 frames a second).** A chip tap from To Do to Done on 10.0.0
jumps straight to the page beside the target and slides one page, in about a quarter of a second.
On 10.0.3 it passes through all five pages in between, in about a third of a second, and lands
with the chip and the page agreeing. Each time is one recording on its own build, read at 33 ms a
frame, so the two or three frames between them are not a result: the recordings show the path the
pager takes, not that 10.0.3 is slower. Page swipes kept the chips in step, a vertical drag
scrolled the list and left the pager alone, and pull to refresh and an adjacent chip tap behaved.
A recording is not a frame-timing measurement, so nothing here says how smooth the longer scroll
is on a phone.

**Swap veil on reanimated 4.7.2 (seen on `control`).** The mock's `/respawn` leaves a task without
a session for six seconds. The veil covered the terminal for that gap and cleared when the
successor landed. The connection banner, the app's only `entering`, cannot be reached in the demo:
it needs two seconds of a degraded channel, and the in-process desktop never degrades it.

**Not proven here.** iOS: the compile, the pod install and a launch for all four native moves, and
how headings and lists draw on 1.2.0. The Sentry crash-test readback at 8.36.0 on both platforms.
Any phone. The 4.7.1 mapper and idle CPU measurements were not repeated on 4.7.2.

### Dependency upgrade, 2026-11-30 (task #168)

Task #168 took `react-native-reanimated` 4.8.0 with `react-native-worklets` 0.14.0,
`@sentry/react-native` 8.37.0 and `react-native-svg` 15.16.2, ended the `@shopify/flash-list` hold,
and made seven smaller moves and a lockfile refresh. Every build below is a local four-ABI release
build of the finished branch on the `kangentic_profile` AVD (API 36, `default` image,
demo-paired, cold-booted once). The 4.7.2 control is the build already installed there from
2026-11-22, versionName 1.5.1 and versionCode 22, so the open-and-pop comparison crosses two builds.
That it carried 4.7.2 is read from git, not from the APK: versionCode 22 was cut at `25caa94`, after
4.7.2 landed at `e62cb18`, and versionCode 23 replaced it that evening.

**The static flag reached the build (read from the build's own output).** 4.8.0 turns shared
element transitions on by default. `package.json` sets `ENABLE_SHARED_ELEMENT_TRANSITIONS` back to
false, and reanimated's Gradle merges that block over its defaults without checking key names, so a
misspelled key would be dropped without a word (`reanimatedStaticFlags.test.ts` guards the spelling).
Every ABI's `metadata_generation_command.txt` for this checkout's reanimated module under the
staging root carries `[ENABLE_SHARED_ELEMENT_TRANSITIONS:false]`, in 4.8.0's flag set
(`USE_ANIMATION_BACKEND` is new there). `npm run verify:staging` passed for all 28 CMake invocations.

**Launch (measured, once).** One cold `am start -W` reached the Agents feed in 688 ms with
`adb logcat -b crash` empty. That shows the app starts on 4.8.0. With one launch and no 4.7.2
control, it is not a startup time. The buffer was read again after every check below and held nothing but
the crash-test probe's deliberate `Sentry.nativeCrash()`. That plain build has no DSN, so
`Sentry.init()` never ran in it. What shows 8.37.0's native SDK starting and delivering, with its
view managers now created on demand, is the crash-test build, which carried the DSN.

**Open and pop while a spinner turns (seen, five cycles per build).** reanimated #11540 reports a
blank screen after popping a stack screen that runs a repeating animation. A scratchpad Maestro flow
opened the mock's working OpenCode session, whose header spinner turns, popped it, and
screenshotted the feed right after each pop. Five of five pops drew the full feed on 4.8.0, and
five of five on the 4.7.2 control. Five cycles cannot rule out a rare blank pop. They show only
that it is not the common case here.

**Swap veil (seen).** The mock's `/respawn` raised the veil over the Chat lens with the header
spinner turning. It cleared when the successor session landed, and the Terminal lens drew after
the swap.

**svg on 15.16.2 (seen).** The status spinners, lucide icons, brandmark, priority meter and a
completed task's Summary (the `TaskSummaryCard` gradient host and the Route card's column icons) all
drew.

**Retention (measured): settles back on 4.8.0.** Task #151's protocol on the plain build: cycles
driven with `adb shell input tap`, so no accessibility client is attached; a GC'd baseline; six
opens of the prompt-pending session on its Chat lens; a GC by backgrounding for nine seconds; then
two `dumpsys meminfo` samples eight seconds apart. Each pair of samples agreed.

| Screen | Build | Views before / after | WebViews before / after | While open |
|---|---|---|---|---|
| Session, Chat lens | 4.8.0 | 445 / 446 | 0 / 0 | 816 views, 1 WebView |
| Session, Chat lens | 4.7.2 (task #151's row) | 444 / 444 | 0 / 0 | 815 views, 1 WebView |

Dalvik Heap Alloc read 4757K at baseline and 5559K after the six opens. Total PSS read 137 MB at
rest and 255 MB after the opens, against task #151's 133 and 261 MB. That is one run each, inside
this rig's spread, so it is not a result. An earlier Maestro-driven pass on the same build
read 446 Views after 5, 10 and 15 opens in one process. Maestro attaches an accessibility client,
so that pass is not the app a person runs, and the table rests on the adb run.

**The crash-test readback at 8.37.0 (Android).** See the crash reporting section above: one event
for the JS fatal through the newly wrapped `ExceptionsManager`, payload keys unchanged from 8.36.0
apart from a random `parent_span_id`, and a shared trace id between a native crash and a JS event
of the same launch.

**Not proven here.**

- iOS: the `build-ios.yml` simulator compile, which also compiles `expo-modules-core`'s worklets
  adapter against the 0.14.0 headers, and the 8.37.0 crash-test readback.
- A push to a killed Android app on worklets 0.14.0. That is the headless process #11400 changes.
  A worktree build has no `google-services.json`, and the test needs a real desktop over a relay.
  Task #190 moved worklets to 0.14.1 with this still owed, and the iOS compile above is owed at
  0.14.1 too (see "Dependency upgrade, 2026-12-14 (task #190)").
- Any phone.
- Any CPU or frame cost of 4.8.0's on-demand mapper and frame scheduling. Nothing here measured
  it; `/profile` would.

### Dependency upgrade, 2026-12-14 (task #190)

Task #190 took `react-native-reanimated` 4.8.1 with `react-native-worklets` 0.14.1,
`@sentry/react-native` 8.39.0, `react-native-gesture-handler` 3.5.1, `lucide-react-native` 1.91.0
and `expo-speech-recognition` 58.2.0, five dev tools and a lockfile refresh. Every reading below
comes from one local four-ABI release build of the branch after the refresh (`6e4e1e1`) on the
`kangentic_profile` AVD (API 36, `default` image, demo-paired, cold-booted once). It installed as an
upgrade over worktree 189's release build of 2026-12-13, which is the "before" for the Send icon.
Both read versionName 1.11.0 and versionCode 29, told apart by `lastUpdateTime`. A Kangentic
restart killed the first build mid-CMake, and the same command, run again, resumed it.

**Native compile (read from the build's own output).** `npm run verify:staging` passed for all 28
CMake invocations. Every ABI's `metadata_generation_command.txt` for reanimated carries
`[ENABLE_SHARED_ELEMENT_TRANSITIONS:false]`, so the static flag still reaches 4.8.1's build.
`expo-modules-core`'s `expo-modules-worklets` target compiled its adapter sources (`Worklet.cpp`,
`WorkletRuntimeInstaller.cpp` and the rest) for every ABI against the worklets 0.14.1 headers.
The bundle still carries Sentry's debug ID after the refresh moved `@sentry/react-native`'s Metro
from 0.87.3 to 0.88.2, the one the Expo bundler runs: the Hermes bundle holds `_sentryDebugIds`
and one `sentry-dbid-` ID, and `index.android.bundle.packager.map` has the same ID as its
`debugId`. The composed map has none here, by design: `copy-debugid.js` runs inside Sentry's
Gradle upload task, which `app.config.ts` registers only when `SENTRY_AUTH_TOKEN` is set, so the
uploaded map is proven by the CI crash-test run, not here.

**Sentry's reflected members survive R8 (read from the build's output).** 8.38.0 registers
`RNSentryBeforeDestroyListener`, which reaches React Native by reflection, and ships a consumer keep
file for it. The build keeps all of it: `ReactHostImpl.addBeforeDestroyListener` and
`removeBeforeDestroyListener(Function0)`, `ReactApplication.getReactHost`, `isBridgeless` on the
bridge, bridgeless and themed contexts, and `kotlin.jvm.functions.Function0`, each under its own
name in `mapping.txt`. That file never lists a field R8 left unrenamed, so `kotlin.Unit.INSTANCE`
was read from the dex instead (`apkanalyzer dex code --class kotlin.Unit`), where it is
`public static final`. A launch could not have shown any of this: `register` catches every
`Throwable` and returns null, so a stripped member would only lose the listener, silently. This
plain build has no DSN, so whether the module ran `register` on these launches is not shown.

**Launch (measured, once).** One cold `am start -W` reached the Agents feed in 582 ms with
`adb logcat -b crash` empty, and the demo pairing's in-process handshake completed. With one launch
and no control, that is not a startup time. The buffer was read again after every check below and
stayed empty.

**Open and pop while a spinner turns (seen, five cycles).** The reanimated #11540 check from task
#168, repeated: a scratchpad Maestro flow opened the mock's OpenCode session, whose header spinner
turns, popped it, and screenshotted the feed straight after each pop. Five of five pops drew the
full feed. Five cycles cannot rule out a rare blank pop.

**A form sheet (seen).** The Agents feed's Show sections sheet opened and closed, and the feed drew
behind it and after it.

**Swap veil (seen).** `/respawn` sent from the live session's Chat composer raised the veil. At 3 s
the lens sat under the scrim with the header's spinner in its waiting tone; at 13 s the successor
session's first message had landed and the veil was gone. The send tap and the captures ran in one
`adb shell` call, because Maestro's settle before each command outlasts the mock's 6 s gap.

**The Send icon (measured).** The same scratchpad flow captured the session composer on both
builds, field empty and with text typed. The Send button is lucide 1.91.0's redraw, the one the
owner signed off. Across both states the rest of the composer and the segment bar are
pixel-identical between the builds (0 of 248,400 and 0 of 172,800 pixels differ); only the
button's region differs (923 and 932 of 43,200).

**Retention (measured): settles back on 4.8.1.** Task #151's protocol on this plain build: cycles
driven with `adb shell input tap` with no Maestro flow running, a baseline after backgrounding for
nine seconds, six opens of the prompt-pending session on its Chat lens, a GC by backgrounding for
nine seconds, and two `dumpsys meminfo` samples eight seconds apart around each. Each pair agreed,
and all five samples came from one process.

| Screen | Build | Views before / after | WebViews before / after | While open |
|---|---|---|---|---|
| Session, Chat lens | 4.8.1 | 480 / 481 | 0 / 0 | 897 views, 1 WebView |
| Session, Chat lens | 4.8.0 (task #168's row) | 445 / 446 | 0 / 0 | 816 views, 1 WebView |

Both counts start higher than task #168's because the demo feed and session have gained content
since (link pills, the usage strip's pills). That cause is inferred, not bisected, and the rows
compare by their deltas, one view in each. Dalvik Heap Alloc read 4740K at baseline and 5785K after
the six opens. Total PSS read 139 MB at rest and 261 MB after the opens, against task #168's 137 and
255 MB: one run each, inside this rig's spread, so not a result.

**Not proven here.**

- iOS: the `build-ios.yml` simulator compile (worklets 0.14.1 also edits `IOSUIScheduler`, and
  `expo-modules-core` compiles its iOS adapter against these headers), a device pinch, pan and fit
  on the terminal for gesture-handler 3.5.1's iOS-only #4717 and #4679, and the 8.39.0 crash-test
  readback.
- The Android crash-test readback at 8.39.0 (`build-android.yml` with `crash_test=true`), which is
  also the first run of the 6.28.0 Gradle plugin's mapping upload and the new upload scripts.
- A push to a killed Android app on worklets 0.14.1 (see task #168's list above).
- Dictation on a device with expo-speech-recognition 58.2.0.
- The store listing: `04-session-chat` still shows the 1.84.0 Send on all four shelves until the
  next release re-captures it.
- Any phone, and any CPU or frame cost. Nothing here measured either.

### Dependency upgrade, 2026-12-30 (task #196)

Task #196 took Expo's SDK 58 drift (`expo-task-manager` 58.0.17 among it, with a smaller patch),
`@sentry/react-native` 8.41.0, `react-native-pager-view` 10.0.4, `react-native-gesture-handler`
3.5.2, `diff` 10.0.1, `lucide-react-native` 1.97.0, `zustand` 5.1.1, five dev tools and a lockfile
refresh, and removed `katex`. Every device reading below comes from two local x86_64 release builds
of the refreshed branch (`2ae9d7bd`) on a throwaway `pixel_7` AVD (API 36, `default` image): **build
A** carried an uncommitted timing probe and a loopback Sentry DSN that reports nowhere, and **build
B** was the clean tree. Both read versionName 1.12.0 and versionCode 30.

**`diff` 10 on Hermes (measured, build A).** jsdiff 10 splits lines with a new regular expression,
and the worry was that it would scan quadratically on Hermes. It does not. The probe ran jsdiff 9.0.0
and 10.0.1 side by side in one process, on a file with one changed line, 15 rounds per size after a
warm-up round. Medians in milliseconds, with the range:

| Lines | Tokenizer, 9.0.0 | Tokenizer, 10.0.1 | Whole diff, 9.0.0 | Whole diff, 10.0.1 |
|---|---|---|---|---|
| 2000 | 1.53 (1.45-1.73) | 0.65 (0.53-1.11) | 3.99 (3.73-4.94) | 2.45 (2.20-3.05) |
| 4000 | 3.13 (2.95-3.78) | 1.13 (1.04-1.74) | 8.05 (7.41-10.47) | 5.19 (4.35-6.60) |
| 8000 | 6.55 (5.97-7.34) | 2.50 (2.23-4.07) | 16.69 (15.76-18.99) | 10.94 (10.22-16.20) |

Each doubling of the lines roughly doubles the time on both versions, and 10.0.1 has the lower median at
every size (at 8000 lines the whole-diff ranges overlap). That covers small edits to a large file; a
file rewritten from end to end was not timed.

**Sentry starts under R8 (seen, build A).** With a DSN set, `RNSentry` logged its start, both native
libraries loaded, and `adb logcat -b crash` stayed empty. `mapping.txt` keeps
`addBeforeDestroyListener` and `removeBeforeDestroyListener` under their own names and holds
`SentryReactNativeHostHandler.captureCrashAndWaitForDisk`, the code behind #7212. No event was
delivered, so this shows the SDK starting and not a crash being reported.

**The smaller task-manager patch reaches the build (read from build A's output).**
`:expo-task-manager:compileReleaseJavaWithJavac` ran, so `buildFromSource` still compiles the patched
`TaskService.java` and does not fall back to the prebuilt AAR. What it does at run time needs a push.

**Icons (compared, not rendered).** The 74 lucide icons `src/` imports have the same drawing data in the
published 1.91.0 and 1.97.0 packages, so no screen or store frame changes for them.

**The other ABIs compile (read from the build's output).** The same tree then built for `arm64-v8a`,
`armeabi-v7a` and `x86`, gesture-handler 3.5.2's CMake change included. No arm64 build was launched.

**Launch (measured, once, build B).** One cold `am start -W` read 801 ms with the crash buffer empty,
and the demo pairing completed. One launch with no control is not a startup time. The buffer was read
again after the checks below and stayed empty.

**Board on pager-view 10.0.4 (seen, build B).** A scratchpad Maestro flow asserted the selected chip
after each gesture, and a screen recording showed the pages:

- A plain swipe lands on the next column and stays there, four times out of four.
- A short slow drag moves the page and goes back to the column it started on, chip unchanged, twice
  out of two.
- A chip tap from Testing to To Do, four columns away, slides past the columns between and lands.
- The chip of the next column highlights while the page is still sliding. That is 10.0.4's earlier
  `onPageSelected` on Android, and a visible change from 10.0.3.

**Terminal on gesture-handler 3.5.2 (seen, build B).** The terminal drew, a two-finger pinch
(replayed as raw touch events) zoomed it, a one-finger drag panned it, and the fit button returned a
frame pixel-identical to the one before the pinch. Text typed on the keyboard echoed at the cursor.
This is also the WebView without Sentry's wrapper. A file diff opened from Changes and drew its lines.

**Not proven here.**

- iOS, none of it: the simulator compile, a pinch, pan and fit on the terminal, and Board swipes on a
  device.
- The crash-test readback at 8.41.0 on either platform (`build-android.yml` and `build-ios.yml` with
  `crash_test=true`), which is also the only run of the 6.30.0 Gradle plugin's mapping upload. Until
  Android's shows #7212 working, keep the advice to relaunch once before calling a missing native
  crash a failure.
- A push to a killed Android app, and two pushes close together to a backgrounded one, on
  `expo-task-manager` 58.0.17 with the smaller patch.
- `app.anr`: it needs Android 17, and this AVD runs 16.
- The Board after its review pass, which memoized `ColumnPage` once both builds were made. The
  `BoardScreen` suite covers it; no build was launched with it.
- Any phone, and any CPU, frame or memory cost.

## Credential inventory

Every credential this project uses, where it lives, and what happens if it is lost. No values here,
by design.

**They live OUTSIDE the repo**, in `%USERPROFILE%\kangentic-secrets\` on the maintainer's machine.
Do not move them in, even gitignored. This repo is public, so a `.gitignore` slip is a published
private key; `git clean -xfd` deletes ignored files and would destroy the only copy of the
keystore; the board's per-task worktrees under `.kangentic/worktrees/` would not see repo-root
files anyway; and `eas build` uploads the project directory, so an in-repo secret would reach
Expo's servers.

| Credential | Local copy | Also held by | If lost |
|---|---|---|---|
| `kangentic-upload.jks` (+ base64, + credentials) | `~/kangentic-secrets/android/` | GitHub secrets (write-only) | **Unrecoverable.** Play support keystore-reset round trip |
| Play publishing key (`play-publisher@kangentic-mobile`) | `~/kangentic-secrets/google-play/` | GitHub secret `PLAY_SERVICE_ACCOUNT_JSON` | Regenerate in Google Cloud, re-grant in Play Console |
| FCM V1 key (`firebase-adminsdk-fbsvc@kangentic-b43ff`) | `~/kangentic-secrets/firebase/` | Expo project credentials (FCM V1) | Regenerate with `gcloud`, re-upload via `eas credentials` |
| `google-services.json` (+ base64) | `~/kangentic-secrets/firebase/`, plus repo root (gitignored) | GitHub secret `GOOGLE_SERVICES_JSON` | Re-download from Firebase console |
| Apple distribution cert `.p12` (+ base64, + password) | `~/kangentic-secrets/apple/` | GitHub secrets `IOS_DIST_CERT_*`, Expo project credentials | Revoke and reissue via `eas credentials`; the profile must be regenerated with it |
| App Store provisioning profile (+ base64) | `~/kangentic-secrets/apple/` | GitHub secret `IOS_PROVISIONING_PROFILE_BASE64` | Regenerate via `eas credentials`. Expires 2027-07-26 regardless |
| Extension provisioning profile (+ base64) | `~/kangentic-secrets/apple/` | GitHub secret `IOS_NSE_PROVISIONING_PROFILE_BASE64` | Regenerate for the `com.kangentic.mobile.nse` App ID. Both profiles must carry the `com.kangentic.mobile.shared` Keychain group |
| APNs key (`.p8`) | Expo project credentials only | - | Revoke in the Apple portal and mint a new one |
| App Store Connect API key (`.p8`) | `~/kangentic-secrets/apple/` once created | GitHub secrets `ASC_*` | Revoke in App Store Connect and mint a new one |
| Sentry org auth token | `~/.sentryclirc` (written by `sentry-cli login`, outside the repo) | GitHub secret `SENTRY_AUTH_TOKEN` | Revoke and mint a new one in Sentry settings; nothing else breaks |
| Sentry DSN | GitHub **variable** `SENTRY_DSN` (readable back) | The Sentry Client Keys page, and every published app bundle | Re-copy from Sentry. Not a credential: write-only, and public by design |
| Sentry CLI login (`/sentry`'s primary auth) | An OAuth login the `sentry` CLI stores in `~/.config/sentry`, refreshed automatically | Nothing. Local only | Re-run `npx -y sentry@0.46.0 auth login` (the narrow `--scope` list is in the skill). Only `/sentry` breaks |
| Sentry **read** token (`KANGENTIC_SENTRY_TOKEN`) | A User-level environment variable on the maintainer's machine, set with `[Environment]::SetEnvironmentVariable(..., 'User')`. Now only `/sentry`'s raw-API fallback uses it | Nothing. Local only, never in CI and never in the repo | Mint a new User Auth Token (`event:read` + `project:read` + `org:read`) in Sentry settings. Only the fallback breaks |
| Analytics MCP key (`KANGENTIC_ANALYTICS_MCP_KEY`) | A User-level environment variable on the maintainer's machine, read by `.mcp.json` | The analytics server, at the path the "MCP" section of `kangentic/README.md` in Kangentic/analytics names. Never in CI and never in the repo | Copy it from the server again. It is view-only, and only the `kangentic-analytics` MCP server breaks |

**The Apple certificate is recoverable but not free.** Reissuing the distribution certificate
invalidates the provisioning profile built against it, so both have to be regenerated together. The
provisioning profile also expires on its own, on 2027-07-26; a build after that date fails at the
archive with a signing error rather than anything that names expiry, so it is worth knowing in
advance.

**Android developer verification: already satisfied, no action pending.** Google auto-registered the
`com.kangentic.mobile` package on 2026-07-26 because it is already on Play, and confirmed it by email.
Nothing is required.

The same email carries a conditional "what you need to do" section about registering additional
signing keys and apps distributed **outside** Play, ahead of a September 2026 deadline. That is
addressed to developers shipping through other stores or by direct download. This project does not:
the only distribution channel is Play, and the `preview` and `e2e` APKs are sideloaded onto the
maintainer's own devices and CI emulators, which is self-testing rather than distribution.

Left here only so the next person reading that email does not re-derive it. If the project ever does
distribute outside Play, the upload key's fingerprint would need registering, and it is read with:

```
keytool -list -v -keystore <path to kangentic-upload.jks> -storepass <store password>
```

**Only the upload keystore is unrecoverable.** Everything else regenerates in minutes. GitHub
secrets are write-only once set, so they are not a backup: the local copy is the only readable
original. Back the keystore up off this machine (password manager or encrypted archive) - that is
the single point of failure in the whole setup.

**Two layers protect against committing one.** Filename globs in `.gitignore` (`*keystore*`,
`*service-account*.json`, `*.jks`, `secrets/`, `kangentic-secrets/`), and GitHub **secret scanning
with push protection**, which is enabled on this repo and matches on content rather than filename.
The second layer matters because the first is inherently leaky: Google Cloud names downloaded keys
`<project>-<hash>.json`, which no glob here matches. Verify a candidate filename with
`git check-ignore -v <name>` rather than assuming.

## Deployment tracks

### Android (Google Play)

The Play developer account is a **Personal** account created on 2026-07-20, which is after
Google's 13 November 2023 cutoff. That makes the closed-testing gate mandatory: **internal
testing does not count toward production access.**

| Track | Testers | Review | Status | Unlocks production? |
|---|---|---|---|---|
| Internal | up to 100, by email list | none, live in minutes | every release through v0.8.1 (vc14) went here first, one tester list | **No** |
| Closed (`alpha`) | 12+ required, opted in 14 continuous days | yes | the gate has been passed; the workflow has never submitted here | **Yes**, this is the gate |
| Open (`beta`) | unlimited, publicly discoverable | yes | not used | optional |
| Production | everyone | yes | **live** (maintainer, 2026-10-07); v1.0.0 (vc15) is the first release `build-android.yml` submits here itself, as a staged rollout; since 2026-10-15 a production release is a full release by default | n/a |

**Releasing to production from the workflow** is `-f submit_track=production`, with no rollout: a
full `completed` release to every user. That is a maintainer decision (2026-10-15). The `plan` job
used to refuse production without `-f rollout=...`, so every release landed as a staged rollout
and stayed partial until someone widened it by hand in the Play Console (v1.1.0 went out at 10%),
and that was not worth a manual step every time. The cost was accepted knowingly: a bad build
reaches everyone who updates before it is halted, and there is no OTA path. **A full release can
still be halted.** An earlier version of this paragraph said a `completed` release cannot be halted,
and that was wrong. Play Console -> Releases -> Manage rollout -> Halt rollout works at 100%: it
was offered on v1.1.0 at 100% on 2026-10-15, and Google documents it. Halting stops new installs
and updates of that version and serves the previous one to new users. Whoever already updated keeps
the build until a higher versionCode ships, and a first release on a track cannot be halted. A
staged rollout stays available as an opt-in, `-f rollout=0.1` on a hand-run dispatch, for a release
that feels risky: what it buys is a smaller blast radius before anyone notices, not haltability.
`/release` never passes one. `alpha` and `beta` are still refused without a rollout. Three Console
preconditions the Play API cannot see: the service account needs **Release to production** under
Users and permissions; Publishing overview must hold **no unsent changes** (a listing edit waiting
there makes the commit fail with "Changes cannot be sent for review automatically"); and **Managed
publishing must be off** (it was, checked 2026-10-15), or a committed release waits for a manual
Publish. Release notes travel from `store/whatsnew/whatsnew-en-US`. The listing screenshots follow
by themselves: once a full production release has committed, the `Listing images (Google Play)`
job replaces any shelf that differs from `store/screenshots/android/`, in an edit of its own,
which is the "after the release commits, not before" rule made structural. It needs a fourth
grant, **Manage store presence**. See "Getting the frames onto the listings".

**"None, live in minutes" is the steady state, not the first time.** The first internal release on
a new app record is served under a temporary app name (`com.kangentic.mobile (unreviewed)`) while
the app is still `Draft`, and it can take hours to a couple of days before an opted-in tester can
actually install it. Verified 2026-07-29: the release read `Available to internal testers` in the
Console with the tester list saved and the correct account signed in on the device, and the Play
Store app still answered `Item not found`. Nothing in the Console fixes that window. Sideload a
`preview` APK if you need the build on a phone the same day, and note it is signed with a
different key than Play distributes, so the Play install needs the sideload uninstalled first.

The ladder, in order:

1. **Manual first upload.** A signed AAB through the Play Console UI by hand. Everything
   automated is blocked until this exists.
2. **Internal track.** Dispatch the workflow with `submit_track=internal`. Fast iteration with
   known devices.
3. **Closed track.** Requires every app-content declaration that internal testing lets you skip:
   store listing, content rating, data safety, target audience, ads, and a public privacy policy
   URL. **All of these were entered by 2026-07-29** (the en-US listing carries a 66-character short
   description, an 870-character full description, 4 phone plus 4 seven-inch plus 4 ten-inch
   screenshots, the icon, and the feature graphic; verified against `edits.listings` and
   `edits.images` rather than from memory). Entered is not submitted: they sit under
   **Changes not yet submitted for review** until `Send app for review` is pressed in Publishing
   overview, and that button stays disabled until the app dashboard reads 11 of 11.
   Build in CI, not locally on Windows, so the bundle carries every ABI.
   Then set the closed track's countries and regions and its tester list (neither is reachable
   through the Play API: `edits.testers` only exposes Google Groups, and Console email lists are
   invisible to it), promote the existing version code rather than cutting a new one, and recruit
   12+ testers and keep them opted in for 14 **continuous** days. Testers who opt out
   and back in reset the clock; the 14 days do not accumulate across gaps.
4. **Apply for production access.** Only after step 3 has genuinely held for 14 days. Play asks
   about the testing process and production readiness as part of the application.

Treat steps 3 and 4 as their own piece of work. The 14-day clock means production is at minimum
three weeks out from the day a closed test starts.

### iOS (App Store Connect)

Shorter and less gated than Play. There is no 12-tester, 14-day equivalent, and internal TestFlight
testing needs no review at all.

| Track | Testers | Review | Status |
|---|---|---|---|
| TestFlight internal | up to 100, must be App Store Connect users on the team | none | every build uploads here first |
| TestFlight external | up to 10,000, by link or email | yes, a lighter Beta App Review | not used |
| App Store | everyone | yes, full App Review | **live** (maintainer, 2026-10-07); since 2026-10-15 `submit=appstore` prepares the version and submits it through the API, releasing automatically after approval with no phased release (first run end to end 2026-10-19: v1.2.0 build 19 reached WAITING_FOR_REVIEW, run 39182661900) |

The ladder:

1. **Upload a build.** `gh workflow run build-ios.yml -f target=device -f submit=testflight`. Unlike
   Play, the first upload can be automated: there is no "the API only works after a manual release"
   rule, only the requirement that the app record exists in App Store Connect, which
   `checkAppStoreBuild.mjs` checks for and names explicitly if it does not.
2. **Internal testing.** The build appears in TestFlight after Apple finishes processing, usually 5
   to 30 minutes. Internal testers can install it immediately.
3. **External testing** needs a Beta App Review, plus a description, feedback email, and beta test
   information.
4. **App Store submission** additionally needs screenshots, the privacy questionnaire, the age
   rating, and a resolved answer on export compliance. All of that is in place for this app. A
   release is `gh workflow run build-ios.yml -f target=device -f submit=appstore`, the two-stage
   flow described under "Triggering an iOS build"; `/release` dispatches it by default. Stage 1
   uploads the committed screenshots, and stage 2 will not submit a listing that differs from
   them.

Two things to settle before anything leaves internal testing:

- **`ITSAppUsesNonExemptEncryption` is set to `false` and that answer is not verified.** This app
  does not merely use OS-provided TLS; it implements its own Noise KK channel (X25519,
  ChaCha20-Poly1305, BLAKE2s) via `@noble`. Those are published standard algorithms, which is the
  usual basis for treating an app as exempt, but that is a reasoned default rather than a legal
  conclusion. TestFlight internal testing does not act on the value. See the comment in
  `app.config.ts`.
- **Remote push on iOS is unproven on hardware, and a simulator cannot prove the extension's
  execution at all.** The Notification Service Extension exists (`targets/nse/`) and its crypto
  is checked against `@kangentic/protocol` by the `NSE crypto (swiftc)` job, but that proves the
  decrypt, not the delivery. `build-ios.yml -f nse_probe=true` (the capture-audit probe,
  2026-09-12, seven dispatches) proved most of the rest on the CI simulator: an ad-hoc-signed
  build embeds the extension and PlugInKit registers it (`plugin INSTALLED` for
  `com.kangentic.mobile.nse`); both bundles carry the shared Keychain group
  (`FAKETEAMID.`-prefixed, in the executable's `__entitlements` section rather than the
  signature); the app writes both push items into that group through the production path with
  no entitlement error; notification permission is granted; a sealed envelope pushed with
  `xcrun simctl push` is delivered and rendered. The rendered alert stayed the placeholder every
  time, and run 34723855933's unfiltered simulator log (2.5 million lines, captured with
  `simctl spawn <sim> log show --last 10m --info`, the only log route that ever returned the
  simulator's own processes) says why: `simctl push` is not a remote notification on this
  simulator (iOS 26.5). CoreSimulatorBridge adds it as a LOCAL request on the app's behalf
  (`Creating a user notification center`, `Adding notification request ... to destinations:
  Default`, usernotificationsd `Forwarding addRequest: com.kangentic.mobile`), SpringBoard runs
  the three-step local pipeline (OneTimeCodeActor, IntelligenceActor, BehaviorResolutionActor)
  and posts it, and no service-extension step, no `mutable-content` handling and no
  `KangenticNSE` process launch appear anywhere in the window (the twelve `KangenticNSE` lines
  are all install-time registrations from seven minutes earlier). The app never registers for
  remote notifications on a simulator either (`Ignore becoming background for application
  without push registration`), so there is no remote path for the extension to sit on. The
  extension's execution is therefore a hardware question only: a TestFlight tester with a good
  blob FIRST - a changed title is self-evident proof the extension ran - and only then a
  deliberately corrupt one, because a corrupt blob and an extension that never ran produce
  identical output. The `nse_probe` input stays (free when off, labelled EXPERIMENTAL) because
  everything up to the push is still worth re-proving after a signing, entitlement or plugin
  change; its read-back failure is the expected simulator outcome, not a regression.

## Environment Variables

Any variable prefixed `EXPO_PUBLIC_` is baked directly into the JS bundle at build time and is
**never** an appropriate place for a secret. There are no runtime secrets embedded in this app.
The one embedded credential is the Sentry DSN, and it is not a secret in this sense: a DSN is a
write-only ingest key that can submit a crash event and read nothing back. It is still kept out
of the repo, because a DSN committed to a public repo would route every fork's crashes into this
project's Sentry quota. See the Crash reporting section above.
Push credentials (FCM service account, APNs key) live only in the maintainer's EAS account,
uploaded at build time. The Android upload keystore and the Play Console service-account key live
in a directory outside the repo on the maintainer's machine, and are mirrored into GitHub Actions
secrets for CI release builds (see CI builds for the list). None of these ever land in the repo or
the shipped binary, and a GitHub secret is write-only once set, so the machine copies remain the
only readable original.

Build-time variables come from the `env` block of the `eas.json` build profile, resolved by
`scripts/easProfile.mjs`. That is the single source of truth for both a local `eas build` and the
CI workflow.

- `EXPO_PUBLIC_KANGENTIC_E2E=1` - set by the `e2e` profile. Marks the build as the Maestro E2E
  target.

Build-time variables that deliberately do NOT come from `eas.json`, because that file is
committed to a public repo (see Crash reporting above for why):

- `EXPO_PUBLIC_SENTRY_DSN` - from the `SENTRY_DSN` GitHub repository variable (a variable, not a
  secret: it ships in the bundle and is write-only). Unset means crash reporting is inert:
  `Sentry.init()` is never called and the native SDK never starts. Every build made from source
  is in that state.
- `SENTRY_AUTH_TOKEN` - from the GitHub secret of the same name. Not `EXPO_PUBLIC_`, so it is
  never inlined into the bundle. Read by `app.config.ts` at config-evaluation time to decide
  whether to include the Sentry config plugin, and by the plugin's Gradle/Xcode hooks to upload
  source maps.
- `EXPO_PUBLIC_KANGENTIC_ANALYTICS=1` - turns usage analytics on (see Usage analytics above).
  Not a secret: kept out of `eas.json` so that only the two store build paths send, exported by
  `build-android.yml` for the `production` profile (never a crash test) and by `build-ios.yml`'s
  `device` job. A `__DEV__` bundle ignores it.
- `EXPO_PUBLIC_KANGENTIC_UMAMI_URL` - replaces the Umami server, for a local sink. Never set in
  CI; unset means `https://analytics.kangentic.com`.

Dev-only variables:

- `EXPO_PUBLIC_KANGENTIC_MOCK=1` - enables the in-app mock desktop peer (dev builds only; the
  code path is stripped from production bundles). Set by `npm run dev:mock`, not by hand.
- `EXPO_PUBLIC_KANGENTIC_E2E=1` - set by the `e2e` EAS profile, never by hand. It is the second
  build-time gate (alongside `__DEV__`) on accepting the Android emulator's `ws://10.0.2.2`
  host-loopback alias as a relay address, so a release-shaped Maestro build can pair with a
  local rig relay. It widens NOTHING else, and like every `EXPO_PUBLIC_*` value it is inlined at
  build time, so a `production` bundle has no such branch. See `docs/security.md`'s relay-scheme
  paragraph before touching it.
- `KANGENTIC_RELAY_REPO` - where `scripts/dev.mjs` finds the relay checkout; never read by
  the app bundle.

## Conventions

See `CLAUDE.md`'s Conventions section for the rules index (`.claude/rules/`).

## Documentation Maintenance

`/sync-docs` keeps `docs/` aligned with source once source exists; its targeted anchor check
also runs inside `/pull-request`. See `.claude/skills/sync-docs/SKILL.md`.
