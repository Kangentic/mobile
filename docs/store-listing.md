# Store listing copy

Draft copy for the Play Console (and later App Store) listing. Placeholder-grade but real text,
ready to paste.

**The en-US listing was completed on 2026-07-29**: title, short description, full description,
4 phone screenshots, 4 seven-inch, 4 ten-inch, the icon, and the feature graphic were all uploaded
(read back from `edits.listings` and `edits.images`). Both apps have since been live in production
(maintainer, 2026-10-07), so the listing and its declarations went through review; the "entered,
not submitted" notes further down describe the state on 2026-07-29 and are kept for their lessons.

**The listing screenshots upload from `store/screenshots/` by themselves** (task #149,
2026-11-12): the three Play shelves after a full production release commits, the iPhone shelf in
stage 1 of an App Store release, and either one on demand with `store-listing.yml`. "Getting the
frames onto the listings" in [developer-guide.md](developer-guide.md) has the detail. This
repository is the source of truth for them, so do not change a screenshot in either console: the
next sync replaces it.

**Both listings were first synced on 2026-11-12**, and each result was read back from the store
by a separate run, not remembered. Until that day the App Store listing for version 1.5.0 was
showing the seven frames committed for v1.1.0 on 2026-10-12, byte for byte, and none of the
frames re-captured for v1.4.0 or v1.5.0; the three Play shelves also differed from the committed
frames. The sync replaced the three Play shelves (run 43296915425) and the iPhone shelf of 1.5.0
(run 43299583161; the version was removed from review for it and submitted again afterwards).
Both now hold the seven v1.5.0 frames in listing order: Agents, Board, then the detail views.
Play shows a listing change once Google has reviewed it, and the App Store shows these when
1.5.0 is approved.

All four shelves have carried seven frames since the 2026-10-12 capture (task #115): the
redesigned headers and sheets, the Board header's Terminals button, and a seventh frame of a
Command Terminal, which replays one RECORDED Claude Code turn (src/devsupport/commandTerminalCapture.ts),
never authored output. The 2026-10-08 set (task #103) was never uploaded.

The two Play Console image uploads are produced by `@kangentic/branding` and are not bundled
into the app - upload them by hand from `node_modules/@kangentic/branding/resources/mobile/`
(run `npm install` first; both are absent from an out-of-date install):

- `android-playstore-512.png` - the store listing icon.
- `android-feature-graphic-1024x500.png` - the feature graphic, required by Google Play for
  every track beyond internal testing.

## Screenshots

**Produced and tracked**, in [`store/screenshots/`](../store/screenshots/README.md). Every shelf
below carries the same seven raw device captures, so both listings tell one story:

| Shelf | Size | Directory | Captured by |
|---|---|---|---|
| Play phone | 1080x1920 | `store/screenshots/android/phone/` | `node scripts/storeScreenshots.mjs all` |
| Play 7-inch tablet | 1080x1920 | `store/screenshots/android/seven-inch/` | the same command |
| Play 10-inch tablet | 1440x2560 | `store/screenshots/android/ten-inch/` | the same command |
| App Store 6.9-inch iPhone | 1320x2868 | `store/screenshots/ios/iphone-6.9/` | `gh workflow run build-ios.yml -f screenshots=true` |

All three Play shelves are required in the listing form as long as the app is distributed to
tablets. Restricting **Test and release -> Advanced settings -> Form factors** to phone should
drop the two tablet requirements; the tablet captures exist either way, so that is a reach
decision rather than a blocker. `ios.supportsTablet` is `false`, so App Store Connect wants the
single 6.9-inch shelf. Apple's minimum there is **one** (its upload help: "you're only required to
provide a single screenshot"), the cap is 10, and only the first 3 appear on install sheets - so
the "minimum three" an earlier version of this file claimed was the number Apple DISPLAYS, not the
number it requires. Seven are tracked.

Every shelf holds the frames in listing order, which is also filename order: the Agents feed, the
Board, then the session terminal, chat, changes, a file diff and a Command Terminal. The upload
scripts follow `SHOT_NAMES` in `scripts/storeScreenshots.mjs`, the one list that order lives in.

Nothing here is uploaded by hand any more. The hand route is kept as the fallback for a release
whose sync failed: the iPhone set goes through **Media Manager**, targeting **6.9"**, the seven
files in filename order. That is the source slot, and App Store Connect derives 6.5", 6.3" and
smaller from it - their controls are greyed out. The version page happens to list the derived
6.5" slot first, which misleadingly reads as though 6.5" is what it wants. Upload the committed
files themselves: the App Store stage that submits for review recognises them by their exact size
and refuses anything else.

The Android shelves are captured locally against an emulator. The iOS shelf cannot be captured
from Windows and runs on a free macOS runner instead, at roughly 45 minutes per attempt.

Read `store/screenshots/README.md` before regenerating: Play demands exactly 16:9 or 9:16 on
every shelf including tablets, which is why the capture sets resolution and density
independently rather than using the emulator's own geometry.

## Play Console advisories - standing decisions

Play raises "actions recommended" notes on the release dashboard, under **User experience** and
**Memory usage**. They are advice, not gates: nothing here ever blocked a release in review.
Four have been raised. Edge-to-edge and orientation were investigated on 2026-08-06 against
release 0.3.0 and are permanent fixtures. Bitmap downsampling and R8 optimization were raised on
release 14 (0.8.1) on 2026-10-06, and triaged against the exact artifact Play scanned
(`build-android.yml` run 37180001044, commit `658c6ce`). **Read this section before acting on any
of them**: the obvious response to most is wrong, and several look like one-line fixes.

### "Improve your app's memory and performance with R8 optimization" - addressed in the next release

Three rows: "Optimization isn't enabled", "Optimized resource shrinking isn't enabled", and
"Upgrade AGP to 9.0+".

- **The first two are addressed by the SDK 58 template and AGP 9** (task #140, after a plugin did
  it from task #102), and only Play's scan of the next release can confirm them cleared. The SDK 57
  template's release block used the `proguard-android.txt` preset, which carries `-dontoptimize`,
  so R8 shrank and obfuscated but never optimized. SDK 58's names `proguard-android-optimize.txt`,
  and AGP 9 turns optimized resource shrinking on by default. `verify-r8-optimization.sh` checks
  the merged R8 configuration of every real release build, because one `-dontoptimize` in any
  library's consumer rules would turn optimization off app-wide whatever the preset says.
- **The AGP row is addressed by SDK 58 too**, which builds with AGP 9.2.1, and it also clears only
  on Play's next scan of a release. RN 0.87 was the first React Native with AGP 9 support, and it
  needs the `android.builtInKotlin=false` / `android.newDsl=false` opt-outs, which the template
  sets. Do not bump AGP on its own.

### "Improve your app's performance with bitmap downsampling" - upstream, no action

Flags one obfuscated call site, `T5.b.c` in the 0.8.1 build. Through that build's mapping file it
is **`com.facebook.imagepipeline.platform.DefaultDecoder.decodeFromStream`**: Fresco, React
Native's own image pipeline, which already takes and sets `BitmapFactory.Options` (including
`inSampleSize`). Fresco IS the "image-loading library" the advisory recommends; Play's scan is
static and flags the decode call wherever it sits. The call site is in React Native, not app code.
Rest the decision on where the call site lives, not on reachability.

**To re-derive it on a new build** (the obfuscated name changes every build): download the
`mapping-kangentic-production-v<version>-vc<code>-<sha>` artifact from that build's
`build-android.yml` run, take the class half of the flagged name (`T5.b` here), and search
`mapping.txt` for `-> T5.b:`. **Re-check if the app ever starts rendering large images.**

### "Your app uses deprecated APIs or parameters for edge-to-edge" - upstream, no action

Flags `Window.getStatusBarColor`, `setStatusBarColor`, `setNavigationBarColor`. **Every flagged
call site is framework code**, none of it ours:

- React Native: `WindowUtil.kt`'s `Window.enableEdgeToEdge()` assigns both colors under
  `@Suppress("DEPRECATION")`, and `StatusBarModule.kt`'s `getTypedExportedConstants` reads
  `window.statusBarColor` on module init regardless of what JS does.
- Material Components 1.13.0 (`BottomSheetDialog` / `EdgeToEdgeUtils`, R8-renamed to
  `bottomsheet.a` and `internal.c`), which arrives via `react-native-screens`, `expo-router`,
  `@expo/ui` and `@expo/log-box`. 1.13.0 is current.

App code touches none of it. The only status-bar usage is `<StatusBar style="light" />` from
`expo-status-bar` (`app/_layout.tsx`), which drives bar appearance through `WindowInsetsController`
rather than colors. The APIs are deprecated and already no-op at targetSdk 35 and above, and this
app targets 36 - Play's scan is static, so it flags the DEX reference whether or not the code can
run.

**Re-check after the next React Native, Expo SDK, or Material bump and expect it to clear itself.
Do not attempt an app-level workaround**; there is no app-level call to remove.

**Re-verified 2026-10-06 against release 14 (0.8.1, React Native 0.86.3).** The flagged sites are
still RN's `WindowUtil.kt` (`enableEdgeToEdge`) and `StatusBarModule.kt`
(`getTypedExportedConstants`), plus Material **1.13.0**'s `BottomSheetDialog` (-> `bottomsheet.a`)
and `EdgeToEdgeUtils` (-> `internal.c`), both confirmed in the vc14 mapping and both still pulled in
by `react-native-screens` and `expo-router`. App code still calls none of these APIs.

**Re-read 2026-11-05 at the SDK 58 upgrade (task #140, React Native 0.88.1), from source and not from
a Play scan.** `StatusBarModule.kt` no longer touches these APIs, so that site should clear. RN's
`WindowUtil.kt` still does, and Material is still 1.13.0, so the advisory should stay, smaller, on
the next release's scan. Still no app-level call to remove. Re-check at the next SDK.

### "Remove resizability and orientation restrictions ... large screen devices" - deliberate, permanent

Flags `MainActivity` and ML Kit's `GmsBarcodeScanningDelegateActivity`, both
`android:screenOrientation="PORTRAIT"`. `MainActivity`'s comes from `orientation: 'portrait'` in
`app.config.ts`. **The lock stays.** `tests/unit/appConfigOrientation.test.ts` pins it so the
one-line "fix" fails loudly.

The reasoning, because the warning implies a deadline that does not exist:

- **Large screens already adapt, and have since 0.3.0 shipped.** The app targets SDK 36 - not
  inferred from the Expo default but read off the generated `AndroidManifest.xml` at HEAD, and
  corroborated by the emulator reporting `v36` - so Android 16 already ignores `screenOrientation`,
  `resizeableActivity` and aspect-ratio limits on any display at sw600dp or wider, with no
  pillarboxing. What the advisory asks for is already the live behaviour on the devices it is
  about.
- **Phones are never forced.** Android 17 (API 37) removes the temporary opt-out property but
  **keeps the sw600dp threshold**: restrictions are ignored only on displays wider than 600dp.
  Screens under sw600dp, and apps categorised as games, stay exempt in 16 and 17 alike. There is
  no announced plan to extend this to phones, so "be adaptive before targetSdk 37" is not the
  situation.
- **Removing the lock would cost more than it buys.** It would newly expose phone landscape:
  the capped `fitToContents` form sheets derive their caps from the window height
  (`src/lib/sheetContentHeights.ts`), so a ~360dp-tall window shrinks the capped region to its
  floor instead of overflowing - but New task and Edit task have little room left to type in at
  that height with the keyboard up, and every screen would need a visual pass with no forcing
  function behind it.

So the advisory will fire on every release, forever. That is the correct signal: we do
deliberately restrict phones to portrait. (Release 14, 0.8.1, raised it again on 2026-10-06, as
expected. Nothing changed.)

**Closed doors - do not re-propose:**

- **`PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY`.** Not merely that it expires at targetSdk 37:
  it restores compatibility mode, which **pillarboxes tablets that render fine today** at 617dp and
  720dp per our own shelf captures. It is a visible regression on the exact devices it claims to
  protect, and whether it even silences Play's static manifest scan is unverified.
- **`orientation: 'default'`.** Does not remove the attribute. `@expo/config-plugins`
  (`build/android/Orientation.js`) writes `unspecified` instead, so the manifest still carries
  `android:screenOrientation`. It would also flip iOS, since `orientation` is the cross-platform
  key that writes `UISupportedInterfaceOrientations` too.
- **A `tools:replace` plugin for the ML Kit activity.** It would strip the lock from
  `GmsBarcodeScanningDelegateActivity`, which is genuinely dead code here (`PairingScanScreen` uses
  the in-view `CameraView`, never `launchScanner`). But while `MainActivity` keeps its lock the
  advisory still fires, so the plugin buys nothing and adds a manifest-merge surface that only a
  real Gradle build can validate. Revisit only if `MainActivity`'s lock ever goes.
- **The `expo.camera.barcode-scanner-enabled` Gradle property.** Setting it `false` flips both
  `play-services-code-scanner` and `com.google.mlkit:barcode-scanning` to `compileOnly` from the
  same `build.gradle` line, which removes the ML Kit activity **and** breaks in-view QR scanning -
  the pairing ceremony.
- **Restricting Play's Form factors to phone.** Would drop tablet users, and would not silence
  this advisory anyway: it is a manifest scan, not a distribution check.

**What would reopen this.** If phone landscape ever becomes a supported shape, the known first
blocker is writing with the keyboard up: New task and Edit task are full screens now, whose
description takes the room there is, and a ~360dp-tall landscape window minus a keyboard leaves
almost none. Then `/store-screenshots` plus the Play large-screen listing come into scope. Nothing
about the shelves changes otherwise: Play requires 9:16 on all three Android shelves, tablets
included, so the captures are portrait by rule.

## App title

Kangentic

## Short description (Play Console limit: 80 characters)

Remote control for your Kangentic agent sessions, from your phone.

(66 characters)

## Full description

Kangentic Mobile is the companion app for Kangentic, the desktop tool for running coding agent
sessions. Pair your phone with your desktop once, then check on your agents, read their progress,
answer prompts, and review diffs from wherever you are.

Key features:

- Live session view: read the agent's transcript as a clean chat feed, or mirror the raw terminal
  when you need the full picture.
- Answer permission prompts and questions the agent raises, right from your phone.
- Review file changes with a per-file diff view before they land.
- Push notifications when a session needs your attention.
- End-to-end encrypted connection between your phone and desktop. No account required, and no
  Kangentic server ever sees your session content.

Kangentic Mobile requires the Kangentic desktop app running on the same network (or reachable
through a relay) to pair with.

## Notes for reviewers / app access

The app has no login and no account. Ordinarily it pairs with the Kangentic desktop app by
scanning a QR the desktop generates, which a reviewer has no way to obtain: **every real pairing
code is single-use and expires within minutes**, because the code is a one-time token mixed into
the encryption handshake as a pre-shared key. That is why a code shown in a screenshot or a video
is always dead by the time it is opened, and it is what iOS App Review hit three times on
Guideline 2.1(a) with 0.5.1 (build 9).

**A permanent demo code exists for exactly this.** It never expires, needs no desktop, and needs
no network connection.

### Paste this into App Review Information -> Notes, verbatim

> This app normally pairs with our desktop app by scanning a QR code. Pairing codes are
> single-use and expire after a few minutes for security, so we cannot give you a working one in
> advance. Instead we have built a permanent demo mode. It requires no account, no desktop
> computer, and no network connection.
>
> To use it, either:
>
> 1. Open the app, tap "Pair", and point the camera at the attached QR image
>    (demo-pairing-qr.png); or
> 2. Open the app, tap "Pair", and type this one word into the "Or paste a pairing link" field,
>    then tap "Pair":
>
>        demo
>
>    (The field shows "kangentic-pair://..." as a hint for normal pairing codes. You do not need
>    to type that prefix for the demo - the single word "demo" is enough.)
>
> Either way the app runs its normal pairing flow, shows a confirmation screen with a
> verification code, and after you tap "Confirm" it opens a fully populated, interactive demo
> containing simulated projects, tasks, agent conversations, a live terminal view, and code
> diffs. All of that content is simulated and generated on the device. Nothing connects to a
> server.
>
> The demo stays active if you close and reopen the app. To leave it, open Settings -> Paired
> desktop and tap "Unpair" twice.
>
> Camera access is used only to scan pairing QR codes. If you prefer not to grant it, use the
> typed code in option 2, which needs no camera.

The QR image to attach lives at `store/review/demo-pairing-qr.png`, and encodes the full,
correctly-formatted pairing URI (not the short code). Rebuild and verify it with
`node scripts/buildDemoPairingQr.mjs`, which refuses to write if the committed URI and the
derived one disagree.

### What the demo actually is

Not a mocked-out screen set: it runs the real pairing ceremony (a genuine Noise IKpsk0 handshake
with real SAS digits) and the real channel stack against an in-process peer over a loopback
transport, then pins a real trust anchor. Only the peer is local. See `src/demo/demoIdentity.ts`
for the design and `tests/unit/demoPairingHandshake.test.ts` for the proof it never touches a
relay.

Disclosing it here is what keeps a seamless in-app demo honest: the reviewer is told plainly that
the content is simulated, so the app not announcing it on every screen is presentation, not
deception.

## Data safety / App Privacy declarations

*The next two paragraphs record the state on 2026-07-29. Both declarations have since gone
through review with the apps (see the top of this file); they are kept for the lesson.*

**Play's Data safety form was filled in on 2026-07-28 and had still not been submitted for review
on 2026-07-29**, and App Store Connect's App Privacy questionnaire is in progress with the same
two data types.

**Filled in is not submitted, and an earlier version of this file conflated them.** It claimed the
form was "submitted", which read as done. Publishing overview showed `Data safety - Complete Data
safety questionnaire` sitting under **Changes not yet submitted for review** the next day, along
with the store listing, content rating, target audience, ads declaration, privacy policy, health
apps declaration, and app category. Everything in that list is entered and none of it has reached
Google, because `Send app for review` stays disabled until the app dashboard reads 11 of 11. Check
Publishing overview before repeating a claim from this file: the Play API cannot see any of these
declarations, so the Console is the only source of truth for them.

**The screen-trail entries from task #152 were applied on both consoles on 2026-11-18**, by the
maintainer, before v1.5.1 (the first release that carries #152) was built. App Store Connect's
App Privacy answers were published that day with five types, and Play's Data safety change was
sent for review as the only change in Publishing overview. `/release` Step 1 stops on an open
console step marked in this file, so a later change that collects something new marks its own
here, and the release that confirms it removes the mark.

**The usage-analytics entries from task #173 were applied on both consoles on 2026-12-06**,
before v1.8.0 (the first release that carries #173) was built. App Store Connect's App Privacy
answers were published that day with six types (Coarse Location added). Play's Data safety
change (Approximate location, and data deletion **yes** with
`https://kangentic.com/privacy#mobile-analytics` as the request link) was sent for review as the
only change in Publishing overview.

The app collects four kinds of thing - crash diagnostics, a per-install device identifier the
crash SDK attaches on its own, (from task #152) the names of the screens opened before a failure,
which ride the crash report, and (from task #173) usage analytics sent to Kangentic's own Umami
server: a page view per screen and nine named events, under a random analytics ID, with the
approximate location the server reads from the IP address - so the declarations stay short. The
two stores slice those into a different number of boxes: Play takes four entries, App Store
Connect takes six, because Apple splits Diagnostics into three types and `app.config.ts`'s iOS
privacy manifest declares all three. Source of truth for the wording is
[privacy-policy.md](privacy-policy.md).

**Play Console - Data safety.** Declare four collected types:

- **Crash logs** (under *App info and performance*). Collected: **yes**.
  Purpose: **App functionality** and **Analytics**. Not advertising, not personalisation, not
  developer communications. Processed ephemerally: **no** (retained 30 days). Required or
  optional: **required**, because there is no in-app toggle. Encrypted in transit: **yes**.

  **Analytics is required here, and an earlier draft of this file got it wrong.** It read
  "App functionality / Diagnostics only - not analytics", which names a purpose the form does
  not offer: Play's purpose list is App functionality, Analytics, Developer communications,
  Advertising or marketing, Fraud prevention, Personalization, Account management. Diagnostics
  is a data TYPE in Play's taxonomy, sitting next to Crash logs, not a purpose. Crash reporting
  therefore has to be declared under App functionality plus Analytics, which is what the
  submitted form carries.

  Reports of failures the app caught and handled itself (`reportHandledError`, added by the
  2026-09-11 capture audit) fall under this same entry, and under Apple's Crash Data below: they
  are the same data class with strictly less content, since the error message is replaced by a
  fixed site label before it leaves the device. No new entry on either store is needed for them.

  The same answer, re-checked rather than assumed, for the OS-memory-pressure breadcrumb added
  by the MOBILE-8 fix (`src/observability/memoryPressure.ts`, 2026-09-13): it is diagnostic data
  riding an existing crash payload, carrying a count of memory warnings this launch and no free
  text, no byte figure and no session content. It collects no new data TYPE on either store, so
  both forms stand as submitted. It is not a new capture call either - a breadcrumb is scope
  data attached to an event that was already going to be sent.

  The same answer, re-checked on 2026-12-30, for the `app.anr` breadcrumb that sentry-android
  records by itself on Android 17 and later (task #196): the system's warning that the app was
  about to be judged not responding, with its type, timings and the system's own description. It is
  technical state riding a crash report, so no console change is needed on either store.
- **Device or other IDs.** Collected: **yes**. sentry-android attaches a per-install identifier
  on its own (`contexts.device.id`) and, on a crash the operating system catches rather than the
  app's own code, additionally promotes it into `user.id` - the `user.id` half confirmed by
  sending a real test crash from a release build and reading the delivered event back through the
  Sentry MCP; `sendDefaultPii: false` and this app's own
  `beforeSend` scrubber (`src/observability/scrubEvent.ts`) do not reach it, because neither runs
  on a native-captured event. Purpose: **App functionality** and **Analytics**, the same pair as
  Crash logs and for the same reason. Same transit/retention/required answers as Crash logs above.

  Since task #173 this entry also covers the **analytics ID**: a random version 4 UUID the app
  makes on first launch, keeps in the Keychain / Keystore, and sends as Umami's `id` with every
  usage event. It is a second, separate identifier, never sent to Sentry, and the crash ID is
  never sent to Umami, so neither store learns the other's. Still **required**: the Usage
  analytics switch stops the analytics ID, but the crash ID has no switch. Neither is linked to an
  identity: there is no account, no email and nothing else to tie them to.
- **App interactions** (under *App activity*). Added by task #152, and applied in the Console
  on 2026-11-18. Collected: **yes**, shared: **no**. Purpose: **App functionality** and
  **Analytics**, the same pair as Crash logs. Same transit, retention and required answers as
  Crash logs above.

  What it covers: a crash report now carries the fixed name of the screen that was open and the
  names of the screens opened before it (`screen` and `lens` tags and `app.navigation`
  breadcrumbs, `src/observability/reportContext.ts`). Never which task, and nothing on a screen.

  Since task #173 it also covers **usage analytics**, which are sent while the app works: a page
  view per screen (the route template plus the lens, never a task ID) and nine named events
  (`app_launch`, `first_launch`, `paired`, `notification_opened`, `prompt_answered`,
  `message_sent`, `attachment_sent`, `task_created`, `task_moved`), each with a few closed-set
  values or none, and never any content (`src/analytics/analyticsVocabulary.ts`, `.claude/rules/usage-analytics-scope.md`).
  They go to Kangentic's own Umami server, not to a third party. Same Analytics and App
  functionality purposes. Still **required**: the screen trail rides every crash report with no
  switch, even though the Usage analytics switch stops the analytics events.

  Why it is declared and not folded into Crash logs. Both stores' definitions were read on
  2026-11-18 rather than assumed. Play defines this type as "Information about how a user
  interacts with the app", with the example "the number of times they visit a page, screenshots
  taken, or sections they tap on", and defines collection as "transmitting data from your app
  off a user's device" with no exemption for data that only rides a crash report. Crash logs is
  "Crash log data from your app", with the example "other information directly related to a
  crash", and a trail leading up to a crash can be read into that. That reading was considered
  and set aside by the maintainer: a list of screens visited matches the App interactions
  example more closely than anything in Crash logs, and the standing rule here is that
  over-declaring is allowed and under-declaring is the violation.

  The connection-state trail (`app.connection`: connecting, connected, reconnecting and so on)
  needs no entry of its own. It is technical state, not user activity, and sits inside Crash
  logs for the reason the memory breadcrumb above does.

  The same answer, re-checked on 2026-11-21, for the relay dial id (the `relay_dial_id` tag,
  and `dial` beside the state on those connection crumbs): a random code the app mints for each
  relay connection attempt and sends to the relay as `&dial=`, so a report can be matched to the
  relay's record of that one connection. It is technical connection state and rides the crash
  report, so it sits inside Crash logs (and Apple's Crash Data). It is not a device identifier in
  either store's sense (it is replaced on every connection attempt and is tied to no device,
  install, pairing or user), and even on the most conservative reading the only entry it could
  belong to, Device or other IDs here and Identifiers -> Device ID on Apple, is already declared
  on both stores. So **no console change is needed on either store**. The match to the relay's
  record is between two systems Kangentic itself operates, not a link to the user's identity,
  so "Data Not Linked to You" still holds. The match does put a report's per-install crash ID
  (already declared, above) beside the relay's IP address and timing for that one connection;
  Sentry receives every report from an IP address of its own, so no data type is added by it.
  `docs/privacy-policy.md` discloses the code and what the match connects.
- **The "shared with third parties" answer needs a deliberate read, not a guess.** Play defines
  sharing as transfer to a third party, but explicitly **excludes** transfer to a service
  provider processing data on the developer's behalf. Sentry is that kind of processor here, so
  the answer is most likely **no** - "collected, not shared" - for both types above. Nothing in
  the crash-payload verification touched Play's service-provider definition, so this stays a
  reading of the policy rather than a settled answer. Confirm against Play's current
  service-provider wording when filling the form rather than trusting this note: answering
  **yes** would be a conservative overstatement, and answering **no** incorrectly is a policy
  violation, so this is the one entry worth reading the guidance for.
- **Approximate location: declared since task #173 (2026-12-04), applied in the Console on
  2026-12-06.** Collected: **yes**, shared: **no**. Processed ephemerally: **no**. Purpose:
  **App functionality** and **Analytics**. Required: **yes**. Two server-side lookups put it there, and the app itself
  reads no location and holds no location permission: Sentry attaches a city-level location it
  derives from each crash report's IP address (kept for diagnosability, the 2026-10-06 decision in
  `.claude/rules/crash-reporting-scope.md`), and Kangentic's Umami server records the country,
  region and city a usage event's IP address points to and never stores the address. The
  2026-10-06 note left this as an open question for Sentry alone; the analytics server settles it,
  since a deliberate location lookup by our own server is collection on any reading. The Apple
  half is Coarse Location below, and the manifest half is
  `NSPrivacyCollectedDataTypeCoarseLocation` in `app.config.ts`, pinned by
  `tests/unit/appConfigBrand.test.ts`, because Apple cross-checks the two.
- **Photos and files sent from the phone need no entry** (attachments, task #172, protocol
  0.32.0; decided by the maintainer on 2026-12-01, before v1.7.0). The app receives only the
  photos or files the person picks and sends each one to their own paired desktop, end-to-end
  encrypted over the session channel. The relay forwards ciphertext only, so neither Kangentic
  nor any third party can read them, which is the same path typed messages and terminal input
  have always taken without an entry. `docs/privacy-policy.md` describes it under Photos and
  files. Re-read this if attachments ever reach anything other than the paired desktop.
- Declare **no** other type. In particular: no personal info, no precise location, no photos,
  no audio, no contacts, no in-app search history or other user actions beyond the screen names
  and events in the App interactions entry above, and no "Diagnostics" beyond the crash types
  above (Sentry's performance tracing and session tracking stay disabled, and usage analytics
  never go to Sentry).
- Data deletion: **yes, by request** (task #173, applied 2026-12-06). Play asks for a link that
  shows the steps; it is `https://kangentic.com/privacy#mobile-analytics`, the live policy's
  "Mobile app: usage analytics" section. The app has no account, so there is no in-app
  deletion. A person emails the analytics ID shown in Settings > Privacy to
  support@kangentic.com, and every event carrying it is deleted within 30 days; events older than
  13 months have already moved to a random ID and cannot be found. Deliberately not a button in
  the app (the maintainer's call, 2026-12-04): the policy carries the route. The crash ID is
  per-install, resets on reinstall and is not tied to any identity the app or Kangentic can look
  up; Sentry keeps a report 30 days.

**App Store Connect - App Privacy.** Under "Data Not Linked to You", declare:

- **Diagnostics -> Crash Data**, used for **App Functionality** and **Analytics**, and **not**
  used for tracking. Both purposes, matching the Play answer above and the
  `NSPrivacyCollectedDataTypePurposes` array in `app.config.ts`. Apple compares the questionnaire
  against the generated `PrivacyInfo.xcprivacy`, so answering App Functionality alone here while
  the manifest declares two would be a mismatch of Apple's own making.
- **Diagnostics -> Performance Data** and **Diagnostics -> Other Diagnostic Data**, same answers.
  **The store did not carry these two until 2026-11-18**, although the manifest had declared
  them for several releases and this file already listed them. The maintainer added them that
  day, with Product Interaction, so the published answers now match the manifest. These two are
  declared because `app.config.ts`'s `ios.privacyManifests` declares them (Sentry's
  own apple-privacy-manifest guidance lists all three Diagnostics types for its SDK), and Apple
  cross-checks the App Privacy answers against the generated `PrivacyInfo.xcprivacy`. Declaring
  them here is the conservative direction: over-declaring is allowed, under-declaring is the
  violation. Do not trim the manifest to two instead without deciding that as a compliance call -
  the two lists must move together, and `tests/unit/appConfigBrand.test.ts` pins the manifest half.
- **Identifiers -> Device ID**, used for **App Functionality** and **Analytics**, and **not** used
  for tracking. Same finding as the Play entry above: an OS-caught crash carries a per-install
  identifier sentry-android/sentry-cocoa attach independently of `sendDefaultPii`. Declared as
  Data Not Linked to You because there is no account or other data to link it to. Since task #173
  it also covers the analytics ID (see the Play entry), which survives an iPhone reinstall as a
  Keychain item does but is written `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, so it never moves to
  another device. Still not linked to you: nothing ties it to a name, email or account.
- **Usage Data -> Product Interaction**, used for **App Functionality** and **Analytics**, and
  **not** used for tracking. Added by task #152, and published in App Store Connect on
  2026-11-18, before the first submission built from it (v1.5.1). The manifest half
  (`NSPrivacyCollectedDataTypeProductInteraction` in `app.config.ts`, pinned by
  `tests/unit/appConfigBrand.test.ts`) landed with that task. It covers the same thing as
  Play's App interactions entry above: the fixed names of the screens opened before a failure,
  inside the crash report and nowhere else. Apple's definition, read 2026-11-18: "Such as app
  launches, taps, clicks, scrolling information, music listening data, video views, saved place
  in a game, video, or song, or other information about how the user interacts with the app".
  Apple also says "even if you collect the data for reasons other than analytics or
  advertising, it still needs to be declared", and its conditions for an optional disclosure
  require the user to choose to provide the data each time, which an automatic crash report
  does not meet. Sentry's own privacy-manifest guidance lists only the three Diagnostics types,
  but that page covers the SDK's own data and says the app's manifest "covers all data usages
  ... for the whole application"; the screen names are supplied by this app, not by the SDK.
  Since task #173 it also covers the usage analytics page views and events (see Play's App
  interactions entry); no new answer is needed for them.
- **Location -> Coarse Location**, used for **App Functionality** and **Analytics**, and **not**
  used for tracking, Data Not Linked to You. Added by task #173, and published in App Store
  Connect on 2026-12-06, before the first submission built from it (v1.8.0). The manifest half
  (`NSPrivacyCollectedDataTypeCoarseLocation` in `app.config.ts`, pinned by
  `tests/unit/appConfigBrand.test.ts`) landed with that task. Same reasoning as Play's
  Approximate location entry: the Umami server's country, region and city, and Sentry's city.
- Answer **No** to the tracking question for all of them (the app runs no ATT-relevant tracking
  and should not prompt for ATT).
- Declare nothing under "Data Linked to You" and nothing under "Data Used to Track You".
- Note for the encryption question: the existing `ITSAppUsesNonExemptEncryption: false` in
  `app.config.ts` carries its own caveat comment; that is a separate declaration from privacy and
  is flagged there for review before any public release.

**What was and was not verified.** The finding above comes from an Android release build
(`Sentry.nativeCrash()`, which is a Java-uncaught `RuntimeException`, not a real NDK/SIGSEGV
crash - see `.claude/rules/crash-reporting-scope.md`'s Known Limitations). sentry-cocoa was not
itself tested (no Mac, no iOS device available), but it is the same SDK family with the same
documented device-context behavior, so the ASC declaration above assumes parity rather than
absence. If a future iOS verification finds otherwise, narrow the declaration then, cited to
that finding.

Neither store's answer changes as long as the `Sentry.init()` options stay as configured, the
app-added list in `.claude/rules/crash-reporting-scope.md` stays at its five items, AND the usage
analytics vocabulary in `.claude/rules/usage-analytics-scope.md` (nine events, their closed data,
and its list of format-pinned values) stays as it is. Turning on session tracking, tracing, or
Session Replay would each widen the Play answer beyond crash logs and the Apple answer beyond
Crash Data, and so would a sixth thing the app chose to record or a new analytics field: the
screen trail above is the worked example of an addition that needed a new entry, and the memory
breadcrumb is the example of one that did not.

`first_launch` (task #178, the ninth event) was checked against this and is the second kind. It
is an app interaction with no data, sent under the analytics ID that is already declared, so it
falls inside the App interactions entry on Play and Product Interaction on the App Store. Neither
store's answer changed, and the manifest in `app.config.ts` did not either.
