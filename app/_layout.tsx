import React, { useEffect } from 'react';
import { LogBox } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { startAnalytics } from '@/analytics/analytics';
import { ThemeProvider, useTheme } from '@/components';
import { startConnectionLifecycle } from '@/connection/connectionManager';
import { traceConnection } from '@/devsupport/connectionTrace';
import { initializeNotifications } from '@/notifications';
import { runWhenFirstActive } from '@/lib/whenFirstActive';
import { PendingNavigationRunner } from '@/navigation/PendingNavigationRunner';
import { ScreenTracker } from '@/navigation/screenTracking';
import { AppErrorBoundaryScreen } from '@/screens/AppErrorBoundaryScreen';
import { useSettingsStore } from '@/state/settingsStore';

/**
 * expo-router wraps this route in `<Try catch={ErrorBoundary}>`, so exporting
 * it here puts one boundary around the whole route tree. See the screen for
 * what it deliberately does NOT cover.
 */
export { AppErrorBoundaryScreen as ErrorBoundary };

// Hold the native splash until settings hydrate, then fade it out instead
// of the default hard cut - the brand mark hands off to the themed UI.
SplashScreen.preventAutoHideAsync().catch(() => {
  // Already hidden (fast refresh): nothing to hold.
});
SplashScreen.setOptions({ fade: true, duration: 220 });

// Store-screenshot capture only: silence LogBox so its banner cannot land in a
// listing image.
//
// Deliberately its OWN flag rather than riding on the mock flag. Mock mode is
// the everyday UI-iteration rig, and hiding warnings there would turn a visible
// mistake into an invisible one - the opposite of what a dev build is for.
//
// Set by exactly two things, one per platform, and it needs both: the iOS
// capture job (`build-ios.yml`) and `npm run dev:shots` (the Android capture
// rig). Android went without it at first, so the same warning banner the iOS
// job was careful to suppress could still land in a Play frame. `__DEV__` keeps
// the call out of production either way. The same flag also stops the app
// asking for notification permission (connectionManager.ts), for the same
// reason.
if (__DEV__ && process.env.EXPO_PUBLIC_KANGENTIC_SHOTS === '1') {
  LogBox.ignoreAllLogs(true);
}

// Dev-only inspect loop: the route probe mirrors the current router
// location for `mobileInspect state route`. The compile-time-false gate in
// production strips the lazy module from the bundle entirely.
const LazyInspectRouteProbe =
  __DEV__ && process.env.EXPO_PUBLIC_KANGENTIC_INSPECT === '1'
    ? React.lazy(() => import('@/devsupport/InspectRouteProbe'))
    : null;

export default function RootLayout(): React.JSX.Element {
  useEffect(() => {
    traceConnection('root-layout-mount');
    // Idempotent backstop: the real registration point is index.js (entry
    // scope, outside React, present in headless launches too).
    initializeNotifications();
    startConnectionLifecycle();
    // Deferred in an iOS background launch (a sealed clear can launch the app
    // with the phone locked), where the settings' Keychain reads would fail
    // and hydrate to defaults. See runWhenFirstActive.
    return runWhenFirstActive(() => {
      void useSettingsStore
        .getState()
        .hydrate()
        .finally(() => {
          traceConnection('settings-hydrated');
          void SplashScreen.hideAsync().catch(() => undefined);
          // Usage analytics needs the analytics ID and the switch, both read
          // by hydrate, and inherits its deferral past an iOS background
          // launch. A no-op outside store builds. See src/analytics/analytics.ts.
          startAnalytics();
        });
    });
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <RootStack />
          {LazyInspectRouteProbe ? (
            <React.Suspense fallback={null}>
              <LazyInspectRouteProbe />
            </React.Suspense>
          ) : null}
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function RootStack(): React.JSX.Element {
  const theme = useTheme();
  /**
   * Shared options for every sheet in the app. NATIVE form sheets, not
   * hand-rolled Modals: the platform owns the presentation, the backdrop and
   * keyboard avoidance, so there is no translucent-Dialog window whose insets
   * can land a frame late (which is what made the old custom sheet open one
   * tab-bar-height off the bottom until the keyboard forced a relayout).
   *
   * 'fitToContents' sizes the sheet to its form, so nothing inside may use
   * flex: 1. Android form sheets render no native header, so each screen puts
   * its own title in content.
   *
   * contentStyle paints the sheet's NATIVE container the same surfaceOverlay
   * every sheet screen paints its content. On iOS the sheet runs past its
   * content into the bottom safe-area inset, and with the stack-wide
   * `theme.colors.background` there that strip showed as a darker band under
   * the form inside the rounded sheet (seen on the iOS 26 simulator in the
   * Show sections sheet, 2026-10-08). tests/unit/formSheetBackground.test.ts
   * keeps the two colours tied together.
   */
  const formSheetOptions = {
    presentation: 'formSheet',
    headerShown: false,
    sheetAllowedDetents: 'fitToContents',
    sheetCornerRadius: theme.radii.lg,
    sheetGrabberVisible: true,
    contentStyle: { backgroundColor: theme.colors.surfaceOverlay },
  } as const;
  return (
    <>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.colors.surface },
          headerTintColor: theme.colors.textPrimary,
          contentStyle: { backgroundColor: theme.colors.background },
          // Chevron only, no back label, so the title keeps the header's
          // width (Android never shows one; this aligns iOS with it and
          // with our own TaskHeader's bare chevron).
          headerBackButtonDisplayMode: 'minimal',
        }}
      >
        {/* The headerShown:false routes still declare a title. iOS borrows
            the PREVIOUS route's title for the back button - since 'minimal'
            above it feeds only the long-press menu and accessibility label,
            not a visible text label - and with no title those surfaces get
            the literal route path: the back button read "(tabs)" on Settings
            and Pair on every iPhone. Locked by tests/unit/routeTitles.test.ts. */}
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Kangentic' }} />
        <Stack.Screen name="task/[taskId]/index" options={{ headerShown: false, title: 'Session' }} />
        <Stack.Screen name="task/[taskId]/changes" options={{ headerShown: false, title: 'Changes' }} />
        {/* New task and Edit task (task #180) are full screens with their own
            header, so the description gets all the room there is. The sheet
            their Column, Priority and Labels rows open grows when a label is
            added, so it turns off the default animated resize for the reason
            the Terminals sheet below does (Android, task #160). */}
        <Stack.Screen name="create-task" options={{ headerShown: false, title: 'New task' }} />
        <Stack.Screen name="edit-task" options={{ headerShown: false, title: 'Edit task' }} />
        <Stack.Screen name="task-field" options={{ ...formSheetOptions, sheetResizeAnimationEnabled: false }} />
        {/* Move and the long-press hub trade their list for a shorter question
            before work is deleted, and grow back if the person backs out, so
            they turn it off too. */}
        <Stack.Screen name="move-task" options={{ ...formSheetOptions, sheetResizeAnimationEnabled: false }} />
        <Stack.Screen name="task-actions" options={{ ...formSheetOptions, sheetResizeAnimationEnabled: false }} />
        <Stack.Screen name="project-picker" options={formSheetOptions} />
        {/* The paperclip's source sheet (task #172, design 3): Photos, Camera
            or Files. Opened from the session footer, New task and Edit task. */}
        <Stack.Screen name="attach-source" options={formSheetOptions} />
        {/* A task's links (protocol 0.28.0, task #145), for a task with more
            than one: from a card's artifacts pill, or the long-press hub's
            Artifacts row. */}
        <Stack.Screen name="task-artifacts" options={formSheetOptions} />
        {/* A task's issue links (protocol 0.35.0, task #185), for a task with
            more than one: from a card's issue pill, or the long-press hub's
            Issues row. */}
        <Stack.Screen name="task-issues" options={formSheetOptions} />
        {/* An open task's details (task #180), from the session's title or the
            strip under it. Its cost row can arrive while it is open, so it
            grows, as the sheets above do. */}
        <Stack.Screen name="task-details" options={{ ...formSheetOptions, sheetResizeAnimationEnabled: false }} />
        <Stack.Screen name="section-filter" options={formSheetOptions} />
        {/* Command Terminals (task #113): a project's terminals as a sheet, a
            terminal's long-press actions as another, and the open terminal as
            a full screen with its own header, like a task's session.

            The terminals sheet turns off the default animated resize
            (Android only; task #160). It GROWS after it opens: its Earlier
            list (protocol 0.24.0) arrives on a read of its own, and stopping
            the last terminal shrinks it and then grows it again. MEASURED on
            a release build (kangentic_profile, react-native-screens 4.30.1):
            with the animation on, the sheet kept its shrunk height and the
            Earlier list sat below the screen, identically with the animator
            duration scale at 0 (so not two animations overlapping); with it
            off, the same flow passed. WHY it failed is not known. (This
            comment used to infer that the animated path never pushes the new
            size into the shadow tree. It does, when its animation ends: read
            from source at 4.30.1 and 4.31.0.)

            4.31.0 (task #181) rewrote the animated path, in
            SheetAnimationCoordinator.kt, to start from where the sheet is
            drawn. MEASURED there on a release build: the three sheets that
            turn the animation off still grow. NOT measured there: those
            three with it on, so run the flow above before dropping
            `sheetResizeAnimationEnabled: false`. Other sheets keep the
            default: none was observed failing (Task actions grows with it on
            4.31.0), so none is changed unmeasured. Pinned by
            tests/unit/formSheetBackground.test.ts. */}
        <Stack.Screen name="command-terminals" options={{ ...formSheetOptions, sheetResizeAnimationEnabled: false }} />
        <Stack.Screen name="command-terminal-actions" options={formSheetOptions} />
        <Stack.Screen name="command-terminal" options={{ headerShown: false, title: 'Command Terminal' }} />
        {/* Workflows (protocol 0.21.0, task #116): a project's workflows as a
            sheet from the Board header, and one workflow as a full screen
            with its own header, the one place it pauses or resumes. */}
        <Stack.Screen name="workflows" options={formSheetOptions} />
        <Stack.Screen name="workflow" options={{ headerShown: false, title: 'Workflow' }} />
        {/* Renders its own TaskHeader, exactly as the session screen does, so the
            two kinds of task open into the same chrome. */}
        <Stack.Screen name="completed-task" options={{ headerShown: false, title: 'Completed task' }} />
        <Stack.Screen name="file-diff" options={{ title: 'Changes' }} />
        <Stack.Screen name="pair" options={{ title: 'Pair a device' }} />
        <Stack.Screen name="pair-confirm" options={{ title: 'Confirm pairing' }} />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
        {/* Singular: one phone, one desktop trust anchor. See SettingsScreen's row. */}
        <Stack.Screen name="devices" options={{ title: 'Paired desktop' }} />
        <Stack.Screen name="+not-found" options={{ title: 'Not found' }} />
      </Stack>
      {/* Performs navigation published from outside React (a notification tap,
          a desktop revocation), because those callers run where expo-router's
          imperative router cannot safely be called.

          POSITION IS THE CORRECTNESS ARGUMENT, so keep it exactly here: a
          SIBLING of <Stack>, rendered AFTER it, inside the root layout. Passive
          effects flush child-first and in sibling order, so the Stack's
          navigator has mounted and registered its focus listener before this
          component's effect runs. It is NOT a child of <Stack> and must not be
          moved inside one - <Stack> children are route declarations.
          See src/navigation/pendingNavigation.ts. */}
      <PendingNavigationRunner />
      {/* Tells the crash reporter which screen is showing, by its fixed route
          name and never by task, so an event can say where the app was (Sentry
          MOBILE-H's could not).

          Unlike the runner above, where this sits relative to the Stack does
          not matter: a screen that owns a lens reports it separately, and the
          reporting door gives the same result whichever of the two speaks
          first. It only has to be mounted once, and not as a child of the
          Stack. See src/navigation/screenTracking.tsx. */}
      <ScreenTracker />
    </>
  );
}
