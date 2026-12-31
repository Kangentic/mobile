import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ExpoConfig } from 'expo/config';

/**
 * Mirror of darkTerminalTheme.colors.background (src/components/theme/tokens.ts).
 * Inlined because the Expo config loader transpiles only this file, so a
 * relative TS import of the tokens module fails at `expo config` time
 * (verified: "Cannot find module './src/components/theme/tokens'").
 * tests/unit/appConfigBrand.test.ts asserts this stays equal to the token.
 */
const BRAND_BACKGROUND_COLOR = '#0f0d0a';

/**
 * Mirror of brandTokens.rust (src/components/theme/tokens.ts). Same inlining
 * constraint as BRAND_BACKGROUND_COLOR above; tests/unit/appConfigBrand.test.ts
 * asserts this stays equal to the token.
 */
const BRAND_NOTIFICATION_COLOR = '#c0562f';

/**
 * The iOS purpose strings, one constant per Info.plist key. Two plugins write
 * NSCameraUsageDescription (expo-camera, expo-image-picker) and two write
 * NSMicrophoneUsageDescription (expo-speech-recognition, expo-image-picker),
 * and on iOS the plugin that runs last wins, so each key is written from one
 * string and plugin order cannot change what a person reads.
 *
 * The photos string is the attachments feature's (task #172): the app opens
 * the system photo picker and reads only the photos the person picks.
 */
const CAMERA_PERMISSION = 'Kangentic uses the camera to scan a desktop pairing QR code and to take photos you send to your agent.';
const PHOTOS_PERMISSION = 'Kangentic opens only the photos you pick, to send them to your agent.';
const MICROPHONE_PERMISSION = 'Kangentic uses the microphone to dictate messages to your agent.';

const config: ExpoConfig = {
  name: 'Kangentic',
  slug: 'mobile',
  owner: 'kangentic',
  version: '1.13.0',
  orientation: 'portrait',
  scheme: ['kangentic-pair', 'kangentic'],
  userInterfaceStyle: 'dark',
  icon: './assets/brand/icon.png',
  // Root view color behind the React tree, matching the theme background.
  backgroundColor: BRAND_BACKGROUND_COLOR,
  ios: {
    bundleIdentifier: 'com.kangentic.mobile',
    supportsTablet: false,
    // All three appearances are explicit because prebuild resolves the base
    // (light) icon as `light || dark || tinted`, falling back to the
    // top-level `icon` string only when the object carries none of the three.
    // A dark-only object would therefore ship the DARK mark as the light
    // icon, silently, rather than inheriting `icon` above.
    icon: {
      light: './assets/brand/icon.png',
      dark: './assets/brand/icon-dark.png',
      tinted: './assets/brand/icon-tinted.png',
    },
    // Hand-bumped, like android.versionCode below; see the iOS without a Mac
    // section of docs/developer-guide.md. Required because
    // cli.appVersionSource is "local", which is CLI-wide and not Android-only.
    //
    // Builds 1 and 2 were uploaded on 2026-07-26 and REJECTED in processing for
    // ITMS-90683. Build 3 was uploaded on 2026-07-27 and is VALID. The previous
    // comment here claimed only 1 and 2 were spent, "hence 3", and was already
    // stale: the 2026-07-28 release run was refused before the archive with
    // "Build number 3 already exists on App Store Connect (state: VALID)".
    //
    // THE GATE IS GLOBAL PER APP, NOT PER VERSION STRING. Apple's own rule
    // scopes CFBundleVersion uniqueness to the marketing version, and the
    // comment in scripts/checkAppStoreBuild.mjs repeats that, but the conflict
    // filter it actually fails on queries every build for the app and never
    // looks at the version. The script is what stops the build, so its rule is
    // the one that governs: bumping `version` does NOT free a used build number.
    // Do not reason from Apple's documented rule here and expect a lower number
    // to pass.
    //
    // Rejected builds never become Build resources, so they are invisible to
    // that check: the 2026-07-27 run logged "Registered builds visible: 0"
    // moments before uploading 3.
    //
    // SPENT: 3 (uploaded 2026-07-27) and 4 (uploaded 2026-07-28 under 0.2.0,
    // and ACCEPTED by Apple, confirmed by the submit job's --await-processing
    // step rather than inferred from a green check). 1 and 2 were rejected in
    // processing and never registered. 5 was the v0.3.0 release cut 2026-08-03
    // and 6 the v0.4.0 release cut 2026-08-07, both confirmed spent by the
    // ios-b5 and ios-b6 tags on the remote. 7 was the v0.4.1 release cut
    // 2026-08-15, confirmed spent by the ios-b7 tag. 8 is taken by the v0.5.0
    // release cut 2026-08-16, confirmed spent by the ios-b8 tag.
    //
    // 9 is this resubmission, cut as v0.5.1 on 2026-08-19. Build 7 (v0.4.1) was
    // rejected by APP REVIEW on 2026-08-18 under guideline 5.1.1(iv): the
    // camera pre-permission screen's button read "Grant camera access" where
    // Apple requires neutral wording. 8 cannot carry the fix, it was already
    // uploaded, so the corrected binary needs a number of its own.
    //
    // The version moved 0.5.0 -> 0.5.1 to give the fix an App Store Connect
    // version record of its own. That is a submission-side requirement, not a
    // numbering one: Apple lists a build only under a version record matching
    // its CFBundleShortVersionString, so a 0.5.0 binary cannot be selected for
    // the 0.4.1 record that was rejected. An earlier revision of this comment
    // said 9 ships "under an UNCHANGED version"; that was written before the
    // release chose 0.5.1 and is no longer true.
    //
    // NOTE THE TWO KINDS OF REJECTION, which this ledger uses the same word
    // for. A rejection IN PROCESSING (1 and 2, ITMS-90683) means the upload
    // never became a Build resource, so the number was never spent. A rejection
    // BY APP REVIEW (7) happens after processing accepted the binary: the Build
    // resource exists, the number IS spent, and it can never be reused. Only
    // the first kind frees a number. Do not read "rejected" here as "free".
    //
    // Numbers stay globally increasing across semver bumps (8 follows 7 even
    // though `version` moved 0.4.1 -> 0.5.0, and 9 follows 8 across
    // 0.5.0 -> 0.5.1), per the global-not-per-version rule above: a semver bump
    // frees nothing.
    //
    // 9 IS SPENT, on the v0.5.1 release. This comment previously said it "was
    // set on 2026-08-18 and never uploaded, confirmed by the absence of an
    // ios-b9 tag", and that was true when written and false by the time the
    // next release read it: the tag now exists and points at 377d0b7, the
    // v0.5.1 release commit. Submit tags are written after Apple ACCEPTS, so
    // the tag is proof of a spent number and this ledger is not. Read
    // `gh api repos/Kangentic/mobile/git/matching-refs/tags` before trusting
    // any sentence in here - a stale line is what sent the 2026-07-28 release
    // at a number Apple had already taken.
    //
    // 10 is the v0.6.0 release cut 2026-08-19, carrying the notification
    // rework: the iOS permission request, tap routing, and Settings status,
    // none of which any prior build has ever had working. Tagged ios-b10, so
    // it is spent.
    //
    // 11 is the v0.6.1 release cut 2026-08-21. Nothing in it is iOS-visible:
    // the change is the ANDROID push receive path, and iOS still renders only
    // the generic placeholder until the Notification Service Extension ships.
    // It is cut anyway so the two stores do not drift a version apart, which
    // is this project's standing rule. Numbers stay globally increasing, so
    // 11 follows 10 across the 0.6.0 -> 0.6.1 bump even though Apple would
    // have allowed restarting under a new version string.
    //
    // 12 is the v0.6.2 release cut 2026-08-26, and it is THE App Review build:
    // it carries the permanent reviewer/demo pairing (type "demo" on the pair
    // screen) that answers the three Guideline 2.1(a) rejections, with the
    // review-ready mock desktop behind it. The reviewer notes in
    // docs/store-listing.md describe the demo this build ships.
    //
    // 13 is the v0.6.3 release cut 2026-08-31, destined for the App Store (12
    // is spent, tagged ios-b12). It is a performance and stability release with
    // no new capability: the session screen no longer leaks its whole native
    // view tree on pop (the REACT-NATIVE-5 OOM, fixed in the markdown library
    // and upstreamed as software-mansion/enriched-markdown #730/#731), and idle
    // CPU on the Agents list roughly halved. Two of those three fixes are
    // Android-measured but NOT Android-only: the retained view tree and the
    // Reanimated mapper walk are both cross-platform, so iOS gets the leak fix
    // and the mapper reduction even though the CPU numbers were taken on a
    // Pixel. The synchronous-UI-props flag is the one Android-only piece.
    //
    // 14 is the v0.7.0 release cut 2026-09-14. 13 is spent, tagged ios-b13.
    // The iOS-specific item is the cold-start crash fix: expo-router's
    // imperative router was being called from module scope, which throws above
    // every error boundary once the queue drains, and that is what killed
    // 0.6.3 build 13 on a notification tap 452 ms into the process. See
    // .claude/rules/imperative-router-inside-react.md. Everything else is
    // cross-platform: the Home feed now shows how long each session has been
    // waiting and no longer hides a queued or mid-respawn session, task cards
    // carry PR merge readiness, and the handled-error door reports caught
    // failures to Sentry.
    //
    // 15 is the v0.8.0 release cut 2026-09-19. 14 is spent, tagged ios-b14.
    // Nothing in this release is iOS-only; it is the session-swap work, all
    // cross-platform: a column move now veils the session and holds the last
    // frame until the successor has painted, a successor takes over its
    // ghost's Home row instead of starting fresh, the terminal waits for the
    // successor's seed before its first init and keeps its cell size across
    // re-inits, a waiting card sits past the deadline with a leave for Done
    // and To Do, a timed-out board read is retried, the phone answers desktop
    // heartbeats so liveness can be probed without a rekey, and every relay
    // dial carries role=mobile for the relay's waiting-peer gauge. Native
    // dependencies moved with the SDK 57 drift (seven expo packages), so this
    // is a new native build on both platforms, not a JS-only change.
    //
    // 16 is the v0.8.1 release cut 2026-10-04. 15 is spent, tagged ios-b15.
    // Nothing in this release is iOS-only; it is the terminal mirror fix, all
    // cross-platform: every grid renders in one reference cell (the cell at
    // which 210x48 fills the pane) pinned top-left, so every task opens at the
    // same text size and the fit button returns there; the mirror no longer
    // goes black after a background return or a push tap; a push tap opens
    // the remembered lens instead of forcing Chat, and reuses the task's
    // screen instead of stacking a second one; opening the keyboard no longer
    // flashes the terminal black. Native dependencies moved again with the SDK
    // 57 drift (eight expo packages), so this is a new native build.
    //
    // 17 is the v1.0.0 release cut 2026-10-07, uploaded to App Store Connect
    // for an App Store submission. 16 is spent, tagged ios-b16. Nothing in
    // this release is iOS-only. It carries the Agents feed rework (Idle,
    // Active, Queued and Paused sections behind a Show sections filter, each
    // section collapsing on its own, and a step track covering the whole
    // journey from To Do to Done), Resume (protocol 0.16.0) and Pause (0.18.0)
    // of a session, a visible wait while a slow desktop catches up, and a
    // terminal fit in one write with no black flash. Native dependencies moved
    // with the dependency refresh (Reanimated 4.7.1, Sentry React Native 8.29,
    // enriched-markdown 1.1.1), so this is a new native build.
    //
    // 18 is the v1.1.0 release cut 2026-10-12, uploaded to App Store Connect
    // for an App Store submission. 17 is spent, tagged ios-b17. The iOS-only
    // item is the form-sheet surface colour (64edf7d), which landed after the
    // 1.0.0 cut: the native sheet container now paints the sheet surface, so
    // no darker band shows under a sheet's content. The rest is cross-platform:
    // Command Terminals (protocol 0.20.0: the Board header's Terminals button,
    // the Terminals sheet, the terminal screen, terminal cards on the Agents
    // feed and terminal push routing), which appear only against a desktop
    // that offers them; the design review pass on headers, sheets and the
    // needs-you colour; a live session never shown as ended because a
    // subscribe was refused; and a terminal's Chat lens no longer showing its
    // screen twice after a re-init. No native dependency moved since 1.0.0
    // (only the protocol pin), but there is no OTA path, so it is a new build.
    //
    // 19 is the v1.2.0 release cut 2026-10-18, the first release built for the
    // App Store through build-ios.yml's submit=appstore path (stage 1 prepares
    // the version, stage 2 submits it for review). 18 is spent, tagged ios-b18.
    // The iOS-only items are in the push path: the remote-notification
    // background mode, so the receive task can apply the desktop's standalone
    // clears (protocol 0.23.0), and the Notification Service Extension now
    // removing the delivered alerts a push's sealed clears cover or it
    // replaces, and grouping each task's alerts under an opaque keyed
    // threadIdentifier. Both are unproven on hardware. The rest is
    // cross-platform: Workflows (protocol 0.21.0: the Board header's Workflows
    // button, the Workflows sheet, the workflow view with Pause and Resume, the
    // workflow strip and lock on task cards), the column automations switch
    // (0.22.0) in the long-press hub, and stale notifications cleared on the
    // phone (stable ids, so a repeat replaces, and opening a task clears its
    // alerts). Native dependencies moved with the SDK 57 drift (expo 57.0.30
    // and eight more), so this is a new native build.
    //
    // 20 is the v1.2.1 release cut 2026-10-22, for an App Store submission. 19
    // is spent, tagged ios-b19, and 1.2.0 is live. Nothing in it is iOS-only;
    // it is a patch release, all cross-platform: held Agents feed cards show
    // the "Automations disabled" strip, the workflow view's header is one row,
    // and a send that lands just after its session ended shows a muted
    // "Session ended" note and keeps the text instead of a raw red error.
    // Native dependencies moved with the SDK 57 drift (expo 57.0.31,
    // expo-router 57.0.29, expo-notifications 57.0.24), so this is a new
    // native build.
    //
    // 21 is the v1.3.0 release cut 2026-10-29, for an App Store submission. 20
    // is spent, tagged ios-b20, and 1.2.1 is live. Nothing in it is iOS-only;
    // it is all cross-platform: a completed task's Summary follows the
    // desktop's completed view (protocol 0.24.0's get_task_report: a header
    // strip, then Task summary, Route, Commits, Files changed and Usage cards),
    // Pause automations works on a workflow task and holds that one task out
    // of its workflow (0.25.0), tapped https links in markdown open in the OS
    // handler, and a Command Terminal started from the phone no longer keeps
    // an 80-column grid against the desktop's 210x48 park. No native
    // dependency moved since 1.2.1 (only the protocol pin), but there is no
    // OTA path, so it is a new build.
    //
    // 22 is the v1.4.0 release cut 2026-11-01, for an App Store submission. 21
    // is spent, tagged ios-b21, and 1.3.0 is live. The iOS-only items are in
    // the push path: the Notification Service Extension takes the wait kind
    // titles ("Agent has a question", "Agent needs your approval") and a Notify
    // me push's own Title and Body (protocol 0.26.0), both unproven on
    // hardware, and foregroundPresentation shows a Notify me push while the app
    // is open. The rest is cross-platform: the speech bubble, crested shield
    // and envelope on the board card, the Agents feed and the session header,
    // and chat on a paused task, held by the desktop for the next agent and
    // named by the board row's paused_session_id (0.27.0). Desktop v0.51.0
    // speaks 0.25.0, so the shield, the new titles, Notify me and paused chat
    // wait for the next desktop. No native dependency moved since 1.3.0 (only
    // the protocol and branding pins), but there is no OTA path, so it is a new
    // build.
    //
    // 23 never reached a store listing: task #140 spent it on a TestFlight-only
    // 1.4.1 build from a throwaway ref (d6e474c), to prove the Notification
    // Service Extension on SDK 58 hardware. It is tagged ios-b23, so it is gone.
    //
    // 24 is the v1.5.0 release cut 2026-11-12, for an App Store submission. 22
    // is spent, tagged ios-b22, and 1.4.0 is live. It is the first App Store
    // build on Expo SDK 58, React Native 0.88 and AGP 9, so every native
    // dependency moved. Nothing in it is iOS-only; it is all cross-platform:
    // tapped https links in the terminal mirror open in the OS handler, the PR
    // chip says "checks failing" (desktop v0.56.0's split of that verdict out of
    // blocked), a stopped workflow card moves to any column but To Do (desktop
    // v0.55.0), a queued resume stays queued under the desktop's queued footer,
    // a chat opened on a pending prompt lands on its buttons (useFeedEndAnchor),
    // and protocol 0.28.0: resume on open, queue place, the stopped mark,
    // priority, task links and a blocked start. Desktop v0.57.0 speaks 0.27.0,
    // so the 0.28.0 set waits for the next desktop.
    //
    // 25 is the v1.5.1 release cut 2026-11-18, for an App Store submission. 24
    // is spent, tagged ios-b24, and 1.5.0 is live. It ships no feature and
    // nothing iOS-only. Native dependencies moved: @sentry/react-native 8.36.0,
    // react-native-reanimated 4.7.2, react-native-pager-view 10.0.3,
    // react-native-enriched-markdown 1.2.0 (with the Android heading weight
    // fix) and the SDK 58.0.26 mapping, plus lucide-react-native 1.75.0. Task
    // #152's crash-report context rides with it: the screen and lens tags, the
    // app.navigation and app.connection trails, and maxBreadcrumbs at 100. The
    // privacy manifest's Product Interaction entry came with #152, so App
    // Privacy declares it from this submission on.
    //
    // 26 is the v1.6.0 release cut 2026-11-22, for an App Store submission. 25
    // is spent, tagged ios-b25, and 1.5.1 is live. Nothing in it is iOS-only;
    // it is all cross-platform: card priority draws as the desktop's equal-bar
    // meter in the title row (branding 2.15.0, desktop #1160), the Terminals
    // sheet lists a project's ended Command Terminal conversations and resumes
    // one (protocol 0.24.0), and protocol 0.29.0: "Paused while idle" and the
    // card Priority and Labels switches. Desktop v0.61.0 speaks 0.28.0, so the
    // 0.29.0 set waits for the next desktop.
    //
    // 27 is the v1.6.1 release cut 2026-11-28, for an App Store submission. 26
    // is spent, tagged ios-b26, and 1.6.0 is live. It is the first build on the
    // xcode-27 runner label (Xcode 27.1, the iOS 27 SDK), which the ITMS-90725
    // warning on builds 25 and 26 asked for. Native dependencies moved with the
    // SDK 58.1 mapping: expo 58.1.0, expo-notifications 58.1.10, expo-router
    // 58.0.33 and expo-splash-screen 58.0.15. The rest is cross-platform: the
    // phone registers for push again when the desktop's project list says it
    // holds no registration for this phone (protocol 0.30.0, desktop v0.65.0,
    // kangentic #968), and a Command Terminal started from the phone writes its
    // session through the screen's own navigation object (Sentry MOBILE-K).
    //
    // 28 is the v1.7.0 release cut 2026-12-01, for an App Store submission. 27
    // is spent, tagged ios-b27, and 1.6.1 is live. New native modules for
    // attachments from the phone (protocol 0.32.0's upload-attachment, desktop
    // v0.67.0): expo-image-picker, expo-document-picker, expo-image-manipulator
    // and expo-file-system, with the photo library and camera strings reworded
    // to cover picked photos. Native dependencies moved: react-native-reanimated
    // 4.8.0 with react-native-worklets 0.14.0, @sentry/react-native 8.37.0 and
    // react-native-svg 15.16.2. The rest is cross-platform: the paperclip and
    // the Shift and arrow quick keys, and alerts that carry the desktop's time
    // (protocol 0.31.0's ActivityEvent.at). No App Privacy change: picked photos
    // and files go only to the paired desktop, end-to-end encrypted.
    //
    // 29 is the v1.8.0 release cut 2026-12-06, for an App Store submission. 28
    // is spent, tagged ios-b28, and 1.7.0 is live. Native dependencies moved
    // with Expo's SDK 58.1.1 list: expo 58.1.1, expo-notifications 58.1.11,
    // expo-router 58.0.34, expo-file-system 58.0.16 and expo-task-manager
    // 58.0.15. The rest is cross-platform: usage analytics to Kangentic's own
    // Umami from store builds, under the Settings switch (task #173), and a
    // create-task timeout that re-reads the board instead of reading as
    // "Create failed" (Sentry MOBILE-P). App Privacy declares Coarse Location
    // from this release on, published 2026-12-06 before this build was cut.
    //
    // 30 is the v1.9.0 release cut 2026-12-07, for an App Store submission. 29
    // is spent, tagged ios-b29. 1.8.0 was still in App Review when this was cut,
    // so this build goes to the App Store once 1.8.0 is live. No native
    // dependency moved. The rest is cross-platform: the controls a phone was not
    // granted are dimmed (protocol 0.33.0's grantedCapabilities, task #177), and
    // usage analytics send first_launch once per install (task #178). No App
    // Privacy change: first_launch falls inside Product Interaction, already
    // declared.
    //
    // 31 is the v1.10.0 release cut 2026-12-11, for an App Store submission. 30
    // is spent, tagged ios-b30, and 1.9.0 is live. Native dependencies moved
    // with Expo's SDK 58.1.2 list: expo 58.1.2, expo-router 58.0.35,
    // expo-file-system 58.0.17, expo-secure-store 58.0.4, expo-status-bar
    // 58.0.6, react-native 0.88.2 and react-native-screens 4.31.0. The last
    // changes iOS form sheets, read from source and not yet seen on a physical
    // iPhone. The rest is cross-platform (task #180): cards link their pull
    // request and artifacts and show what the agent said last, New task and Edit
    // task are full screens with priority and labels, a session gains the usage
    // strip, a details sheet, Chat search and comments on a diff, and a finished
    // card's menu moves or deletes it. Protocol 0.34.0's pull request checks,
    // and its question before a move deletes work, wait for the next desktop:
    // v0.72.0 does neither, so To Do stays closed there to a finished card and
    // to a paused workflow's card (task #182). No App Privacy change.
    //
    // 32 is the v1.11.0 release cut 2026-12-12, for an App Store submission. 31
    // is spent, tagged ios-b31, and 1.10.0 is live. Native dependencies moved
    // with Expo's SDK 58.1.3 list: expo 58.1.3, expo-camera 58.0.15,
    // expo-dev-client 58.0.23, expo-file-system 58.0.18 and expo-router 58.1.0.
    // The rest is cross-platform: Agents cards carry a task's artifacts pill, a
    // link wears its tool's logo, and a workflow task's Agents card gives its
    // workflow a strip of its own (task #184); cards on both tabs carry issue
    // pills, with an Issues sheet and an Issues row in the card menu, from
    // protocol 0.35.0's issue links (task #185). Desktop v0.72.0 sends no issue
    // links, so those wait for the next desktop. No App Privacy change.
    //
    // 33 is the v1.12.0 release cut 2026-12-14, for an App Store submission. 32
    // is spent, tagged ios-b32, and 1.11.0 is live. Native dependencies moved
    // (task #190): react-native-reanimated 4.8.1 with react-native-worklets
    // 0.14.1, @sentry/react-native 8.39.0, react-native-gesture-handler 3.5.1
    // and expo-speech-recognition 58.2.0. The rest is cross-platform: the
    // session usage strip sits in the desktop context bar's pills (task #189),
    // a delete or message whose answer was lost no longer reads as failed (task
    // #188), and closing the relay socket detaches its handlers (task #191). No
    // App Privacy change.
    //
    // 34 is the v1.13.0 release cut 2026-12-31, for an App Store submission. 33
    // is spent, tagged ios-b33, and 1.12.0 is live. Native dependencies moved
    // (task #196): Expo's SDK 58.1.5 list, @sentry/react-native 8.41.0,
    // react-native-pager-view 10.0.4 and react-native-gesture-handler 3.5.2.
    // Board swipes and terminal gestures on them have not been seen on a
    // physical iPhone. The rest is cross-platform: Chat answers every question
    // of a round and the Board stays drawn after a reconnect (task #194), Chat
    // can show a Command Terminal's conversation once a desktop release sends
    // it (task #195), and every failed action reads as one plain sentence (task
    // #197). No App Privacy change.
    buildNumber: '34',
    infoPlist: {
      // US export-compliance declaration. `false` asserts the app uses only
      // EXEMPT encryption, which is what App Store Connect stops asking about.
      //
      // REVISIT BEFORE ANY PUBLIC OR EXTERNAL RELEASE. This is not the usual
      // boilerplate case: the app does not merely use OS-provided TLS, it
      // implements its own Noise KK channel (X25519, ChaCha20-Poly1305,
      // BLAKE2s) via @noble. Those are published standard algorithms rather
      // than proprietary crypto, which is the common basis for treating such an
      // app as exempt, but Apple's own documentation pages did not load when
      // this was set, so the value is a considered default and NOT a verified
      // legal conclusion. It is set now because TestFlight internal testing
      // does not act on it and changing it is a one-line edit plus a rebuild.
      ITSAppUsesNonExemptEncryption: false,
      // The photo library's purpose string. Since task #172 the app has a real
      // photos feature: the paperclip's Photos row opens the system picker
      // (expo-image-picker), which hands over only the photos the person picks.
      // expo-image-picker's plugin writes the same key from the same constant,
      // so the two cannot disagree.
      //
      // It was declared before that feature existed, and the history still
      // matters: builds 1 and 2 were both REJECTED in post-upload processing
      // with ITMS-90683 for its absence, invisibly to everything upstream
      // (`altool --validate-app` passed and the upload reported UPLOAD
      // SUCCEEDED before Apple refused the binary by email). Apple scans the
      // binary statically, and expo-file-system's legacy helper references
      // `PHPhotoLibrary`, so the key is mandatory with or without the picker.
      NSPhotoLibraryUsageDescription: PHOTOS_PERMISSION,
    },
    // Declares what Sentry's SDK collects. React Native links sentry-cocoa
    // statically, so Apple does NOT auto-process its manifest the way it
    // would for a dynamically-linked framework - the app must declare this
    // itself (Sentry's own apple-privacy-manifest guidance). This entry
    // MERGES into whatever the Expo template already emits
    // (@expo/config-plugins' withPrivacyInfo), it does not replace it; see
    // the generated ios/Kangentic/PrivacyInfo.xcprivacy artifact CI now
    // uploads (.github/workflows/ci.yml, native-config job).
    //
    // A real native crash payload (task: "verify Sentry crash reporting"),
    // read back through the Sentry MCP, confirmed sentry-android attaches a
    // per-install identifier to an OS-caught crash despite
    // sendDefaultPii: false - see .claude/rules/crash-reporting-scope.md's
    // Known Limitations section. sentry-cocoa was not itself tested (no Mac,
    // no iOS device), but it is the same SDK family with the same
    // documented device.id behavior, so the fourth entry below is declared
    // rather than assumed absent. This list and the App Store Connect / Play
    // declarations in docs/store-listing.md are one consistency requirement;
    // they were updated together.
    //
    // Every type declares Analytics alongside AppFunctionality. That is not
    // belt-and-braces, it is what the Play Data safety form actually accepted
    // (2026-07-28): Play offers no "Diagnostics" PURPOSE at all - Diagnostics is
    // a data TYPE there, next to Crash logs - so crash reporting has to be
    // declared under App functionality plus Analytics. docs/store-listing.md
    // previously prescribed "App functionality / Diagnostics only, not
    // analytics", which named a purpose the form does not offer. Apple
    // cross-checks the App Privacy answers against this generated manifest, so
    // the ASC questionnaire declares the same two purposes and all three
    // surfaces now agree.
    privacyManifests: {
      NSPrivacyCollectedDataTypes: [
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeCrashData',
          NSPrivacyCollectedDataTypeLinked: false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            'NSPrivacyCollectedDataTypePurposeAppFunctionality',
            'NSPrivacyCollectedDataTypePurposeAnalytics',
          ],
        },
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypePerformanceData',
          NSPrivacyCollectedDataTypeLinked: false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            'NSPrivacyCollectedDataTypePurposeAppFunctionality',
            'NSPrivacyCollectedDataTypePurposeAnalytics',
          ],
        },
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeOtherDiagnosticData',
          NSPrivacyCollectedDataTypeLinked: false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            'NSPrivacyCollectedDataTypePurposeAppFunctionality',
            'NSPrivacyCollectedDataTypePurposeAnalytics',
          ],
        },
        {
          // The per-install identifier confirmed above (contexts.device.id,
          // promoted into user.id on an OS-caught crash). Not your device's
          // hardware ID or an advertising ID - resets on reinstall. Since task
          // #173 it also covers the usage-analytics ID (settings.analyticsId,
          // a random UUID sent as Umami's `id`), which a reinstall on the same
          // iPhone keeps: the Keychain outlives an uninstall.
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeDeviceID',
          NSPrivacyCollectedDataTypeLinked: false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            'NSPrivacyCollectedDataTypePurposeAppFunctionality',
            'NSPrivacyCollectedDataTypePurposeAnalytics',
          ],
        },
        {
          // Added 2026-11-18 (task #152). A crash report now names the screen
          // that was open and the screens opened before it, each by its fixed
          // route name and never by task (src/observability/reportContext.ts).
          // Apple defines this type by the KIND of data ("...or other
          // information about how the user interacts with the app") and gives
          // no exemption for data that only rides a crash report, so a screen
          // trail is declared. The maintainer's decision, on the standing rule
          // that over-declaring is allowed and under-declaring is the
          // violation. Since task #173 the app also sends usage analytics (a
          // page view per screen and nine named events, to Kangentic's own
          // Umami server), which this type covers squarely. App Store
          // Connect's App Privacy answers must carry the same entry
          // (docs/store-listing.md), since Apple cross-checks the
          // questionnaire against this manifest.
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeProductInteraction',
          NSPrivacyCollectedDataTypeLinked: false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            'NSPrivacyCollectedDataTypePurposeAppFunctionality',
            'NSPrivacyCollectedDataTypePurposeAnalytics',
          ],
        },
        {
          // Added with task #173 (signed off 2026-12-04). Umami
          // looks up an approximate location (country, region, city) from the
          // IP address of each usage-analytics request, server-side, and keeps
          // it beside the page view; Sentry already did the same for a crash
          // report. The app holds no location permission and reads no GPS.
          // Declared because the data is collected, wherever it is derived.
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeCoarseLocation',
          NSPrivacyCollectedDataTypeLinked: false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            'NSPrivacyCollectedDataTypePurposeAppFunctionality',
            'NSPrivacyCollectedDataTypePurposeAnalytics',
          ],
        },
      ],
      // Required-reason APIs the Sentry SDK calls with no opt-out. Reason
      // codes per Sentry's documented guidance.
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
          NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
        },
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime',
          NSPrivacyAccessedAPITypeReasons: ['35F9.1'],
        },
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
          NSPrivacyAccessedAPITypeReasons: ['C617.1'],
        },
      ],
    },
  },
  android: {
    package: 'com.kangentic.mobile',
    // Hand-bumped, code-reviewed version code (cli.appVersionSource: "local"
    // in eas.json, so EAS does not track it server-side). Read the Android
    // release section of docs/developer-guide.md before bumping.
    //
    // SPENT: 1 (internal, 2026-07-26, uploaded by hand through the Console) and
    // 2 (internal, 2026-07-28, the first release the API ever committed).
    // 3 was the v0.3.0 internal release cut 2026-08-03 and 4 the v0.4.0
    // internal release cut 2026-08-07, both confirmed spent by the android-vc3
    // and android-vc4 tags on the remote. 5 was the v0.4.1 internal release
    // cut 2026-08-15, confirmed spent by the android-vc5 tag. 6 was the v0.5.0
    // internal release cut 2026-08-16, confirmed spent by the android-vc6 tag.
    //
    // 7 is the v0.5.1 internal release cut 2026-08-19. An earlier revision of
    // this comment said "6 still stands", which was true while the App Review
    // fix was iOS-only; this release ships both platforms, so Android takes a
    // number too. The counters remain independent, and 7 follows 6 on Android's
    // own sequence regardless of what iOS did.
    //
    // 8 is the v0.6.0 internal release cut 2026-08-19, carrying the
    // notification rework. Note Android already had most of that fix WITHOUT
    // this build: the desktop half (kangentic#303) stopped the duplicate render
    // and the remote-push flood server-side the moment it merged. What needs a
    // new APK is the local-notifier settle debounce, spawn-stalled defaulting
    // off, and the Settings changes.
    //
    // 9 is the v0.6.1 release cut 2026-08-21, and the same caveat applies even
    // more strongly: the user-visible bug (every Android push rendering as a
    // blank "Expand to view" tray row) was fixed ENTIRELY on the desktop
    // (kangentic#545, which stopped sending channelId), and that repaired every
    // versionCode 8 install already in the field with no app update. Verified
    // on a Pixel 10 Pro against the shipped APK: nine real pushes, nine
    // kangentic-background-push task runs, zero FCM-drawn rows, and a decrypted
    // "Agent went idle / Test" in the shade. What needs THIS build is the
    // degradation hardening behind that path - a rich-display failure now falls
    // through to the placeholder, channel creation is awaited against a
    // memoized promise, the foreground gate no longer swallows a push while
    // disconnected, and a dead receive task is surfaced in Settings.
    //
    // 10 is the v0.6.2 internal release cut 2026-08-26: the permanent
    // reviewer/demo pairing and the review-ready mock desktop. The change is
    // aimed at iOS App Review, but both platforms cut per the standing
    // no-drift rule, and the demo ships identically on Android.
    //
    // 11 is the v0.6.3 release cut 2026-08-31, going to the CLOSED (alpha)
    // track as a staged rollout, since Android is still in closed testing while
    // iOS is live. 10 is spent, tagged android-vc10. This is the performance
    // and stability release: the session-screen view-tree leak fixed at its
    // cause, and idle CPU on the Agents list roughly halved (~106% of a core
    // down to ~41-47%) across three stacked fixes - the activity ring moved off
    // an animated SVG prop onto a native view transform, Reanimated's
    // ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS flag, and registering animated
    // hooks only on the branch that animates. Measured on a release build on a
    // Pixel 11 Pro; docs/developer-guide.md carries the numbers and the scope
    // of each claim.
    //
    // 12 is the v0.7.0 release cut 2026-09-14, going to the INTERNAL track. 11
    // is spent, tagged android-vc11. The Android-specific items are the
    // force-quit push delivery fix (R8 was stripping the headless task's entry
    // point, so a push to a killed app rendered nothing) and seeing OS memory
    // pressure at all, which React Native does not surface. The rest is
    // cross-platform: elapsed wait time on the Home feed, transitional session
    // states (queued and mid-respawn) that the feed and board card used to
    // hide, PR merge readiness on task cards, and the handled-error door.
    //
    // 13 is the v0.8.0 release cut 2026-09-19, going to the INTERNAL track. 12
    // is spent, tagged android-vc12. The one Android-specific item is the
    // expo-task-manager patch re-pinned at 57.0.19 with the SDK 57 drift, so
    // the headless push task's null-loader guard still ships (without it a
    // push to a killed app throws and the process gets marked am_proc_bad).
    // The rest is cross-platform session-swap work: the veil and held frame
    // through a column move, a successor taking over its ghost's Home row, the
    // terminal waiting for the successor's seed and keeping its cell size, the
    // waiting card past the deadline, a retried board read, answered desktop
    // heartbeats, and role=mobile on every relay dial. The dead pane is hidden
    // through the wait and the cursor blinks on a JS interval; both were
    // measured on a release build on an x86_64 emulator against a same-process
    // control (the developer guide's measurement table carries the numbers).
    //
    // 14 is the v0.8.1 release cut 2026-10-04, going to the INTERNAL track. 13
    // is spent, tagged android-vc13. The one Android-specific item is the
    // expo-task-manager patch re-pinned at 57.0.21 with the next SDK 57 drift,
    // so the headless push task's null-loader guard still ships. The rest is
    // the cross-platform terminal mirror fix: one reference cell pinned
    // top-left for every grid, no black mirror after a background return or a
    // push tap, a push tap keeping the remembered lens and reusing the task's
    // screen, and no black flash on opening the keyboard (a ~0.8 s blank on
    // the v0.8.0 Play build, gone on a release build of this code, both
    // screen-recorded on a Pixel 11 Pro).
    //
    // 15 is the v1.0.0 release cut 2026-10-07, going to the PRODUCTION track
    // as a staged rollout. It is the first release build-android.yml submits
    // to production itself; earlier ones went to the internal track. 14 is
    // spent, tagged android-vc14. The Android-specific items are R8
    // optimization with optimized resource shrinking (the Play 0.8.1
    // advisory; task #102 measured the production AAB at 86.81 MB against
    // vc14's 92.18 MB)
    // and the native stop alarm on notifee's dataSync keepalive service
    // (modules/foreground-service-guard, Sentry MOBILE-3). The rest is the
    // cross-platform list on ios.buildNumber's 17 above.
    //
    // 16 is the v1.1.0 release cut 2026-10-12, going to the PRODUCTION track as
    // a staged rollout. 15 is spent, tagged android-vc15. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 18
    // above, Command Terminals first.
    //
    // 17 is the v1.2.0 release cut 2026-10-18, going to the PRODUCTION track as
    // a full release to every user, with no staged rollout (the default since
    // 2026-10-15). 16 is spent, tagged android-vc16. The Android-specific item
    // is the receive task acting on the desktop's sealed clears (protocol
    // 0.23.0): it recognises a clear, cancels the alerts it covers and displays
    // nothing. The rest is the cross-platform list on ios.buildNumber's 19
    // above, Workflows first.
    //
    // 18 is the v1.2.1 release cut 2026-10-22, going to the PRODUCTION track as
    // a full release. 17 is spent, tagged android-vc17. Nothing in it is
    // Android-only; it is the cross-platform patch list on ios.buildNumber's 20
    // above.
    //
    // 19 is the v1.3.0 release cut 2026-10-29, going to the PRODUCTION track as
    // a full release. 18 is spent, tagged android-vc18. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 21
    // above.
    //
    // 20 is the v1.4.0 release cut 2026-11-01, going to the PRODUCTION track as
    // a full release. 19 is spent, tagged android-vc19. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 22
    // above.
    //
    // 21 is the v1.5.0 release cut 2026-11-12, going to the PRODUCTION track as
    // a full release. 20 is spent, tagged android-vc20. It is the first
    // production build on Expo SDK 58, React Native 0.88 and AGP 9, with
    // withAndroidR8ImplicitConstructors keeping the constructors AGP 9's strict
    // R8 would strip. Nothing in it is Android-only; it is the cross-platform
    // list on ios.buildNumber's 24 above.
    //
    // 22 is the v1.5.1 release cut 2026-11-18, going to the PRODUCTION track as
    // a full release. 21 is spent, tagged android-vc21. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 25
    // above. Data safety declares App interactions from this release on.
    //
    // 23 is the v1.6.0 release cut 2026-11-22, going to the PRODUCTION track as
    // a full release. 22 is spent, tagged android-vc22. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 26
    // above.
    //
    // 24 is the v1.6.1 release cut 2026-11-28, going to the PRODUCTION track as
    // a full release. 23 is spent, tagged android-vc23. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 27
    // above.
    //
    // 25 is the v1.7.0 release cut 2026-12-01, going to the PRODUCTION track as
    // a full release. 24 is spent, tagged android-vc24. Android-only: each alert
    // shows its age, the Stay connected notification and channel are reworded,
    // and the expo-task-manager patch locks sEvents so a push to a warm app
    // cannot crash it (Sentry MOBILE-M). Photos come from the system photo
    // picker, and the prebuilt manifest declares no READ_MEDIA_IMAGES (storage
    // reads stay capped at API 32). The rest is the cross-platform list on
    // ios.buildNumber's 28 above.
    //
    // 26 is the v1.8.0 release cut 2026-12-06, going to the PRODUCTION track as
    // a full release. 25 is spent, tagged android-vc25. Android-only: the
    // expo-task-manager patch now carries only the sEvents lock (Sentry
    // MOBILE-M), because 58.0.15 ships the null HeadlessAppLoader guard
    // upstream. The rest is the cross-platform list on ios.buildNumber's 29
    // above. Data safety declares Approximate location, and deletion by
    // request, from this release on (sent for review 2026-12-06).
    //
    // 27 is the v1.9.0 release cut 2026-12-07, going to the PRODUCTION track as
    // a full release. 26 is spent, tagged android-vc26. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 30
    // above. No Data safety change: first_launch falls inside App interactions,
    // already declared.
    //
    // 28 is the v1.10.0 release cut 2026-12-11, going to the PRODUCTION track as
    // a full release. 27 is spent, tagged android-vc27. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 31
    // above. No Data safety change.
    //
    // 29 is the v1.11.0 release cut 2026-12-12, going to the PRODUCTION track as
    // a full release. 28 is spent, tagged android-vc28. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 32
    // above. No Data safety change.
    //
    // 30 is the v1.12.0 release cut 2026-12-14, going to the PRODUCTION track as
    // a full release. 29 is spent, tagged android-vc29. Nothing in it is
    // Android-only; it is the cross-platform list on ios.buildNumber's 33
    // above. No Data safety change.
    //
    // 31 is the v1.13.0 release cut 2026-12-31, going to the PRODUCTION track as
    // a full release. 30 is spent, tagged android-vc30. Android-only: the
    // expo-task-manager patch now carries only the keepalive guard, because
    // 58.0.16 ships the sEvents lock (Sentry MOBILE-M) upstream, and Sentry can
    // record Android 17's own not-responding warning as a breadcrumb. The rest
    // is the cross-platform list on ios.buildNumber's 34 above. No Data safety
    // change.
    //
    // Keep this list current on the way OUT of a release, not the way in. The
    // iOS half of this file carried a stale "1 and 2 are spent, hence 3" note
    // into 2026-07-28 and cost a failed release run, because build 3 had in
    // fact already been uploaded. scripts/checkPlayVersionCode.mjs catches a
    // duplicate, but only in the submit job, which is after the ~25 minute
    // build AND after the approval gate.
    versionCode: 31,
    adaptiveIcon: {
      foregroundImage: './assets/brand/adaptive-icon-foreground.png',
      backgroundImage: './assets/brand/adaptive-icon-background.png',
      monochromeImage: './assets/brand/adaptive-icon-monochrome.png',
    },
    // FCM config for remote push, picked up only once the developer drops
    // google-services.json at the repo root (gitignored; see the Firebase
    // section of docs/developer-guide.md). Builds stay green without it -
    // remote push simply stays unverifiable until the file lands.
    ...(existsSync(join(__dirname, 'google-services.json'))
      ? { googleServicesFile: './google-services.json' }
      : {}),
  },
  plugins: [
    'expo-router',
    'expo-dev-client',
    'expo-secure-store',
    'expo-font',
    'expo-asset',
    // expo-system-ui is what actually applies `userInterfaceStyle` above.
    // Without it prebuild warns "Install expo-system-ui in your project to
    // enable this feature" and the dark-mode declaration is inert.
    'expo-system-ui',
    'expo-status-bar',
    [
      'expo-splash-screen',
      {
        image: './assets/brand/splash-icon.png',
        imageWidth: 200,
        resizeMode: 'contain',
        backgroundColor: BRAND_BACKGROUND_COLOR,
      },
    ],
    [
      'expo-notifications',
      {
        // Generates the `notification_icon` drawable and
        // `notification_icon_color` colour resource. Notifee - what actually
        // displays every notification in this app - ignores this plugin's
        // manifest meta-data and defaults its own smallIcon/color, so
        // src/notifications/channels.ts references these resources by name
        // explicitly at every displayNotification call site.
        icon: './assets/brand/notification-icon.png',
        color: BRAND_NOTIFICATION_COLOR,
        // iOS only: adds `remote-notification` to UIBackgroundModes, which is
        // what lets the desktop's sealed clears (protocol 0.23.0, a
        // `content-available` push with no alert) reach the receive task in
        // src/notifications/backgroundPushTask.ts, and without which
        // expo-notifications refuses to register that task on iOS at all. It
        // also means iOS can now LAUNCH the app in the background, possibly
        // with the phone locked, so app/_layout.tsx defers everything that
        // reads a WHEN_UNLOCKED Keychain item until the app is first active.
        enableBackgroundRemoteNotifications: true,
      },
    ],
    [
      'expo-build-properties',
      {
        android: {
          // Notifee ships its core AAR inside the npm package; this is its
          // documented Expo integration (no hand-edited android/, per CNG).
          extraMavenRepos: ['../../node_modules/@notifee/react-native/android/libs'],
          // R8. Without these two the template defaults both to false, and Play
          // Console rates the bundle "App optimization: Low" with its
          // optimization, shrinking, and R8-configuration rows all empty.
          //
          // These two minify and shrink. Optimizing comes from the SDK 58 template,
          // which names the proguard-android-optimize.txt preset, and AGP 9, which
          // turns optimized resource shrinking on by default. A plugin did both on
          // SDK 57. ProGuard options are global, so one -dontoptimize in any
          // library's consumer rules still turns it off for the whole app, and
          // nothing here could undo that: verify-r8-optimization.sh checks what R8
          // actually ran with on every release build.
          //
          // These are GRADLE PROPERTIES, not build.gradle edits: the template's
          // release block reads them through findProperty, so anything asserting
          // on this asserts against android/gradle.properties.
          //
          // They therefore apply to every build of the RELEASE variant, which is
          // `preview`, `e2e`, AND `production` - only `development` is debug. So
          // e2e.yml's Maestro suite runs against a minified APK on every PR. That
          // is deliberate: it is the only gate that exercises a stripped build
          // before Play. It also means an R8 stripping bug reddens a required
          // check and reads exactly like an app bug - suspect R8 first, and fix
          // it with extraProguardRules rather than by turning minify back off.
          //
          // Java/Kotlin frames go unreadable without a mapping file, which is why
          // the Sentry plugin below enables its Android Gradle Plugin. JS frames
          // (Hermes source maps) and native frames (debug symbols) are unaffected.
          enableMinifyInReleaseBuilds: true,
          // Requires minify: expo-build-properties throws on shrink-without-minify
          // (the reverse is fine). Resource shrinking is the half with no escape
          // hatch here - a wrongly-dropped resource needs res/raw/keep.xml, which
          // this plugin has no option for, so that fix would mean a config plugin.
          //
          // TWO resources are named by string rather than by reference, not one:
          //
          //   notification_icon - the drawable src/notifications/channels.ts names
          //     explicitly because Notifee ignores the manifest meta-data. SAFE:
          //     the expo-notifications block above also emits a manifest
          //     meta-data entry pointing at it, and manifest-referenced resources
          //     are never shrunk.
          //   xterm.html        - src/components/terminal/TerminalPane.tsx does
          //     `require('../../terminal/xterm.html')`. Metro files every
          //     non-drawable asset under res/raw (see @react-native/assets-registry
          //     path-support.js: .html is not in drawableFileTypes), and the name
          //     is resolved from the JS bundle at runtime, which the shrinker
          //     never scans. NOT anchored by anything - it depends on aapt2's
          //     safe-mode heuristic being conservative about res/raw.
          //
          // The second one is the Terminal pane, which is the DEFAULT view of the
          // session screen, and no Maestro flow asserts WebView content
          // (.maestro/paired/session-mode-toggle.yaml says so in its header).
          //
          // GUARDED NOW, which is what makes this flag defensible rather than a
          // bet. .github/scripts/verify-android-assets.sh runs in e2e.yml and
          // build-android.yml and fails the build unless the artifact still
          // carries an html resource the size of src/terminal/xterm.html. It
          // matches on SIZE because the path is not stable: the APK renames it
          // to res/JU.html while the AAB keeps
          // base/res/raw/src_terminal_xterm.html (both verified against real
          // artifacts, runs 30506459459 and 30466715863).
          //
          // KNOW WHAT THAT DOES NOT COVER. On the production path the guard
          // proves the AAB CI produced, not the split APK a device installs:
          // Play re-runs its own resource optimization at split time, which is
          // the same reason the AAB still carries the un-renamed name above. No
          // check in this repository runs after that. Closing it would mean
          // `bundletool build-apks` against a real production bundle.
          //
          // A THIRD string-named resource exists and is deliberately not in the
          // list above: assets/brand/kanban-tab.png, require()d for the Board
          // tab icon (synced from @kangentic/branding; it was
          // assets/tab-icons/board-kanban.png until this repo stopped
          // rasterising its own). It is unanchored in exactly the same way, but
          // Android resolves `drawable > md > src` and the trigger sets
          // md="view_kanban", so Android never reads the PNG at all. It is
          // protected by inaction rather than by anchoring. Dropping that `md`
          // would quietly move it into the same hazard class as xterm.html.
          //
          // AND IT COSTS NOTHING TO KEEP. Turning it off was measured on
          // 2026-07-30, one run per arm, normalising each build against
          // buildCMakeRelWithDebInfo + minifyReleaseWithR8 because those are
          // identical work in both arms and the runner-to-runner spread on them
          // is enormous (174.5s to 252.3s across four runs of the same code):
          //
          //   shrink ON  (run 30517281178)  536s total, 252.3s anchor, ratio 2.12
          //   shrink OFF (run 30517932999)  534s total, 244.1s anchor, ratio 2.19
          //
          // Shrinking off was very slightly WORSE, so its cost is below the
          // noise floor. The ~166s that `minifyReleaseWithR8` adds to a release
          // build is CODE shrinking, not resource shrinking, and AGP 8 fuses
          // both into that one task - which is why no log can split them and the
          // experiment had to be run. Do not repeat it expecting minutes.
          enableShrinkResourcesInReleaseBuilds: true,
          // Without these, a minified Java/Kotlin stack frame carries a line
          // number that resolves to NOTHING. R8 renumbers lines, and for a
          // class kept wholesale by a library's consumer rules (for example
          // expo-task-manager's `-keep class expo.modules.taskmanager.** {*;}`)
          // it records NO line mapping for that class at all - so the uploaded
          // mapping.txt cannot translate the frame either.
          //
          // Measured, 2026-09-13: a reproducible headless-push crash reported
          // `expo.modules.taskManager.TaskService.executeTask(...:134)`. Line
          // 134 of that file is inside `unregisterTask`, and the 73 MB
          // production mapping.txt for the build in question contains exactly
          // one line for the class - the identity class mapping, no members and
          // no line ranges. The frame was therefore undiagnosable from either
          // the source or the mapping, which is most of why that crash sat
          // unnoticed.
          //
          // `SourceFile` is required alongside `LineNumberTable`: the ART
          // runtime only prints a line number for a frame that also has a
          // source-file attribute.
          //
          // The second rule is the one that makes background push WORK at all.
          // `AppLoaderProvider` resolves the headless app loader by name, from
          // a manifest meta-data string
          // (`org.unimodules.core.AppLoader#react-native-headless` ->
          // `expo.modules.adapters.react.apploader.RNHeadlessAppLoader`), via
          // Class.forName. Nothing references that class statically, so R8 has
          // no reason to keep it and strips it. Measured on a release build,
          // 2026-09-13: an FCM data message to a KILLED app produced
          // `Cannot initialize app loader` / `ClassNotFoundException:
          // expo.modules.adapters.react.apploader.RNHeadlessAppLoader`, and
          // `expo-task-manager` then dereferenced the resulting null (the
          // `loadApp` call in TaskService.executeTask) and killed the
          // broadcast process.
          // Two of those in a row get the whole app marked am_proc_bad.
          // Upstream has known this shape since expo/expo#7398. Since
          // 58.0.15 (expo/expo#54355) it guards that null instead, so
          // without this rule the push stays queued and never renders.
          //
          // Keyed on the INTERFACE rather than the concrete class so a rename
          // upstream cannot silently reintroduce it. `-keep` (not
          // `-keepnames`) is required: the manifest names the class as a
          // string, so the name must survive as well as the code.
          extraProguardRules: [
            '-keepattributes SourceFile,LineNumberTable',
            '-keep class * implements expo.modules.apploader.HeadlessAppLoader { *; }',
          ].join('\n'),
          // E2E BUILDS ONLY. Android blocks cleartext traffic in a
          // release-shaped build, so the dev relay's ws:// socket is refused
          // by the platform before any of our code runs - the pairing screen
          // just reports "Relay connection closed before it opened (code
          // 1006)". The dev client never hits this because its debug
          // network-security-config permits cleartext.
          //
          // Gated on the same build-time flag as the relay-address carve-out
          // in src/pairing/qr.ts, so it travels with the `e2e` profile and
          // cannot reach `preview` or `production`: EXPO_PUBLIC_* values are
          // read here at config-evaluation time, and the e2e profile is the
          // only one in eas.json that sets it.
          ...(process.env.EXPO_PUBLIC_KANGENTIC_E2E === '1' ? { usesCleartextTraffic: true } : {}),
        },
      },
    ],
    './plugins/withAndroidPushService.ts',
    // Inert unless EXPO_PUBLIC_KANGENTIC_E2E=1, which only the `e2e` build
    // profile sets. Disables GWP-ASan for the E2E APK: the sampling allocator
    // crashed the app 838ms after launch on a CI emulator, inside its own
    // backtrace bookkeeping on a Hermes fcontext stack. See the plugin.
    './plugins/withAndroidE2eGwpAsanOff.ts',
    // Inert unless EXPO_PUBLIC_KANGENTIC_PROFILEABLE=1, which no eas.json
    // profile sets. Adds <profileable android:shell="true"/> so simpleperf can
    // sample a RELEASE build - without it the kernel denies perf events on a
    // non-rooted device, which is how "measure on release" and "profile it"
    // ended up mutually exclusive. See the plugin.
    './plugins/withAndroidProfileable.ts',
    // Always writes its block into android/settings.gradle; the block itself
    // no-ops on anything but Windows. Relocates each module's CMake staging
    // directory to a short absolute root so a local Android build works from
    // a task worktree. Gating in Groovy rather than here keeps prebuild output
    // identical on every platform, so ci.yml can verify the block landed. See
    // the plugin for both MAX_PATH mechanisms.
    './plugins/withAndroidCmakeBuildStaging.ts',
    // Replaces the template's 2048m org.gradle.jvmargs: R8 (enabled above via
    // enableMinifyInReleaseBuilds) OOMed the daemon on the first four-ABI
    // production build, taking the concurrent CMake configure down with it.
    // See the plugin for why this is project config, not a CI env var.
    './plugins/withAndroidGradleHeap.ts',
    // Without this a release build dies at launch on AGP 9: strict keep rules let
    // R8 remove the constructor WorkManager's Room database is created through.
    // Unconditional, so e2e.yml's APK exercises exactly what ships. See the plugin.
    './plugins/withAndroidR8ImplicitConstructors.ts',
    // THE ORDER OF THESE TWO IS LOAD BEARING, AND IT IS THE REVERSE OF WHAT IT
    // READS LIKE. The extension target must EXIST before the signing plugin can
    // write a profile onto it, and mods registered against the same key run
    // LAST-REGISTERED-FIRST: each `withMod` call replaces the mod with a wrapper
    // that invokes the NEW action and passes the previous one down as
    // `modRequest.nextMod`
    // (node_modules/@expo/config-plugins/build/plugins/withMod.js:94-113).
    //
    // So signing is listed FIRST here in order to RUN SECOND, after
    // withIosNotificationServiceExtension has created KangenticNSE.
    //
    // An earlier revision had them the other way round, with a comment asserting
    // "Xcode-project mods run in registration order". They do not, and it cost
    // the v0.6.3 iOS release: withIosManualSigning ran BEFORE the extension
    // target existed, had nothing to write to, and silently signed nothing -
    // producing an archive whose extension carried the APP's provisioning
    // profile. Every check was green. The plugin now throws on an unresolvable
    // target instead of skipping, which is how the true order was finally
    // observed rather than assumed.
    //
    // Inert unless the KANGENTIC_IOS_* signing variables are set, which only
    // .github/workflows/build-ios.yml does. See the plugin for why signing has
    // to be scoped to the app target instead of passed to xcodebuild.
    './plugins/withIosManualSigning.ts',
    // Injects the Notification Service Extension target from targets/nse/, and
    // adds the shared keychain-access-group to the app's entitlements so the
    // extension can read the push decrypt key. Without it every iOS push shows
    // the generic placeholder, because nothing on the device can open the
    // envelope before iOS renders the alert (e2e-notification-privacy.md).
    './plugins/withIosNotificationServiceExtension.ts',
    // Injects a collision-safe UUID generator at the top of the Podfile's
    // post_install hook. Without it, CocoaPods' sequential UUID counter can
    // hand an SPM object the Pods project root object's own UUID, which saves
    // a Pods.xcodeproj with no PBXProject that xcodebuild rejects as damaged.
    // Upstream bug, input-shape dependent; see the plugin for the evidence.
    './plugins/withIosPodsUuidCollisionGuard.ts',
    // Source-map + debug-symbol upload only, gated on SENTRY_AUTH_TOKEN. The
    // plugin entry is omitted entirely rather than passed empty options: an
    // absent auth token must not make the plugin run and fail (or silently
    // no-op) inside ci.yml's Native config (prebuild) job, which
    // prebuilds both platforms with zero secrets. Crash reporting itself is
    // gated separately (EXPO_PUBLIC_SENTRY_DSN, read at runtime in
    // src/observability/crashReporting.ts) - this only controls whether a
    // build uploads symbols, see docs/security.md.
    ...(process.env.SENTRY_AUTH_TOKEN
      ? ([
          [
            '@sentry/react-native/expo',
            {
              organization: 'kangentic',
              project: 'mobile',
              // R8 (enabled in the expo-build-properties block above) renames the
              // Java/Kotlin layer, so the ProGuard mapping has to reach Sentry or
              // every Android frame below the JS bridge arrives as a.b.c(). This
              // is the ONLY thing that turns the Gradle-plugin half on: without
              // enableAndroidGradlePlugin the mapping-upload path never runs.
              // Scope the damage correctly - JS frames come from Hermes source
              // maps and native frames from debug symbols, both already handled
              // by separate paths, and neither is touched by R8.
              //
              // includeProguardMapping and autoUploadProguardMapping both default
              // to true, so the mapping path needs no explicit flags.
              experimental_android: {
                enableAndroidGradlePlugin: true,
                // Mapping only. The defaults would ALSO start uploading every RN
                // .so debug symbol on each dispatch build - a new behaviour, a
                // large upload, and not what this change is for. Flip these on
                // deliberately if Android native symbolication is ever wanted.
                uploadNativeSymbols: false,
                autoUploadNativeSymbols: false,
              },
            },
          ],
        ] satisfies NonNullable<ExpoConfig['plugins']>)
      : []),
    [
      'expo-camera',
      {
        cameraPermission: CAMERA_PERMISSION,
      },
    ],
    [
      'expo-speech-recognition',
      {
        microphonePermission: MICROPHONE_PERMISSION,
        speechRecognitionPermission: 'Kangentic uses speech recognition to turn your dictation into text.',
      },
    ],
    // The paperclip's Photos and Camera rows (task #172). Every string is the
    // shared constant, never `false`: `microphonePermission: false` would put
    // RECORD_AUDIO on Android's blocked list and break dictation, and
    // `cameraPermission: false` would block CAMERA, which pairing needs.
    // Android picks photos through the system photo picker, which needs no
    // media permission at all.
    [
      'expo-image-picker',
      {
        photosPermission: PHOTOS_PERMISSION,
        cameraPermission: CAMERA_PERMISSION,
        microphonePermission: MICROPHONE_PERMISSION,
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    eas: {
      // Created by `eas init` under the kangentic org; override via EAS_PROJECT_ID if needed.
      projectId: process.env.EAS_PROJECT_ID ?? '68840f02-bfa6-41a1-a5bf-386f65d41f83',
    },
  },
};

export default config;
