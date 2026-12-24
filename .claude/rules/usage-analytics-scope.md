---
paths:
  - "src/analytics/**"
  - "src/navigation/screenTracking.tsx"
  - "src/navigation/PendingNavigationRunner.tsx"
  - "src/navigation/pendingNavigation.ts"
  - "src/components/composer/ComposerBar.tsx"
  - "src/components/conversation/usePromptAnswer.ts"
  - "src/connection/attachmentActions.ts"
  - "src/connection/questionActions.ts"
  - "src/screens/CreateTaskScreen.tsx"
  - "src/screens/MoveTaskScreen.tsx"
  - "src/screens/PairingConfirmScreen.tsx"
  - "src/screens/SettingsScreen.tsx"
  - "src/state/settingsStore.ts"
  - "app.config.ts"
  - ".github/workflows/build-android.yml"
  - ".github/workflows/build-ios.yml"
  - "docs/privacy-policy.md"
---
# Rule: usage analytics count screens and actions, never content

Since task #173 (signed off 2026-12-04) the app sends usage analytics to Kangentic's own Umami
server: a page view per screen and nine named events (task #178 added `first_launch`). The
privacy policy promises that these never say what was typed, what an agent did, or which task,
project or desktop, and that the Usage analytics switch in Settings stops them. A door that
passed strings through would keep that promise only while every caller behaved, so the promise
is held at the door instead, the way `crash-reporting-scope.md` holds the crash reporter's.

## The rule

- **One door.** `src/analytics/analytics.ts` is the only module call sites import, and the only
  one that posts to the server. Nothing else knows the endpoint, the server address or the
  website ID (`tests/unit/analyticsConfinement.test.ts`).
- **Closed names, closed data, checked at runtime.** The nine event names and each event's data
  live in `src/analytics/analyticsVocabulary.ts`; `umamiClient.ts` checks every value against
  them whatever the type system was told, and drops an event that carries anything else, whole.
  Pages are the route TEMPLATE from `useSegments()` plus the lens, never the resolved path.
- **The only values that are not a closed set are format-pinned, and this is the whole list:**
  the app version (`^\d+\.\d+\.\d+$`, as `appVersion` and Umami's `tag`), the build number
  (`^\d+$`), the OS version (`^\d+(\.\d+){0,2}$`), the language
  (`^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$`, taken from the locale before any `-u-` or `-x-`
  extension, and `en-US` when that does not match), the screen size
  (`^\d{2,5}x\d{2,5}$`) and the analytics ID (a lowercase version 4 UUID). Adding one is a
  privacy-policy change.
- **Never content.** No typed text, no names, no task, project, session or upload IDs, no file
  names, types or sizes, no paths, no relay address (only `hosted` or `self-hosted`), no column
  names, no error text.
- **The analytics ID goes only in Umami's `id` field**, never in `data`. It lives in the Keychain
  under `settings.analyticsId`, written `WHEN_UNLOCKED_THIS_DEVICE_ONLY` (`secure-storage.md`),
  is kept across an unpair, and is shown in Settings as selectable text. A read that throws never
  makes a new one.
- **`first_launch` is sent once per install, and carries no data** (task #178, what the Umami
  boards count as new users). The settings store marks `isFirstLaunch` only when hydrate made and
  stored a new ID AND read no other setting as saved (a read that throws rules it out), since an
  install that skipped opening v1.8.0 makes its first ID later and is not new. The flag is in
  memory only, and the store never imports the door: `startAnalytics` reads it and tracks the
  event once. It is spent like `app_launch`, so the switch being off, or the demo being paired,
  at that launch drops it for good.
- **Separate from crash reporting.** The switch stops usage analytics only; crash reports have no
  switch. The door never imports Sentry or the observability door, a failed POST is dropped and
  never reported, and Sentry never carries usage data (`enableAutoSessionTracking` and tracing
  stay off for that reason).
- **The banned directories pass data out; a screen counts it.** `src/pairing/`, `src/channel/`,
  `src/notifications/`, `src/demo/`, `src/devsupport/` and `app/+native-intent.ts` never import
  the door, for the reason they never import Sentry's. A notification tap's category rides the
  pending-navigation slot and the runner counts it; the pairing returns its relay address and
  the confirm screen classifies it.
- **Nothing from the demo pairing.** App Review is not a user. The client sends nothing until the
  pairing is known, and nothing while it is the demo (`channelStore.demoPairing`, set in the same
  write as `pairedState`).
- **Store builds only.** `EXPO_PUBLIC_KANGENTIC_ANALYTICS=1` is exported by
  `build-android.yml` for the production profile (never a crash-test build) and by
  `build-ios.yml`'s device job, and by nothing else: no `eas.json` entry, no simulator job, no
  `e2e.yml`. `__DEV__` keeps it off a dev client even then. A fork that builds the app sends
  nothing.
- **Fire and forget.** One HTTPS POST per payload, a ten second ceiling, no retry, nothing on disk,
  at most fifty payloads waiting in memory.
- **Changing any of the above changes what leaves a user's device**, so it also updates
  `docs/privacy-policy.md`, `docs/security.md`, the Play Data safety and App Store privacy answers
  in `docs/store-listing.md`, and `app.config.ts`'s privacy manifest, in the same change.

## Enforcement (self-maintaining)

- **Lint (live now):** `eslint.config.mjs` bans `@/analytics/*` and `**/analytics/*` from the
  six directories above, in the same zone as the Sentry ban; `tests/unit/eslintConfig.test.ts`
  pins both directions (banned there, allowed from screens, components, connection, state and
  navigation).
- **Test (live now):** `tests/unit/analyticsConfinement.test.ts` closes the `require()` and
  dynamic `import()` hole, keeps the endpoint inside the door and keeps Sentry out of it.
  `tests/unit/analyticsVocabulary.test.ts`, `umamiPayload.test.ts` and `umamiClient.test.ts`
  hold the closed sets, the formats, the payload and the send rules;
  `tests/unit/buildWorkflow.test.ts` holds the store-build gate.
- **Review (live now):** `/code-review` treats a new event, a new data field or a new
  format-pinned value as a privacy-policy change, and the `crypto-pairing-auditor` checks the
  banned directories for any new route to the door.

## Scope

`src/analytics/**`, the files that feed it (the screen tracker, the pending-navigation runner and
the event call sites), the build gate in the two build workflows, `app.config.ts`'s privacy
manifest, and `docs/privacy-policy.md`. Does not govern what the desktop or the Umami server
record about themselves.
