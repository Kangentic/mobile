import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SentryReactNative from '@sentry/react-native';
import { NOT_GRANTED_ERROR_CODE, UNSAVED_WORK_ERROR_CODE } from '@kangentic/protocol';

/**
 * `src/observability/crashReporting.ts` is the single place every crash-reporting privacy
 * control lives, and those controls are the load-bearing evidence for the public claims in
 * docs/privacy-policy.md, docs/security.md, and the Play Data Safety / App Store privacy
 * declarations. A regression here (a flipped boolean, a filter literal that stops matching
 * after an SDK bump) ships silently: ESLint, tsc, and every other test stay green. This file
 * pins every option passed to `Sentry.init`, byte for byte, against that intent rather than
 * against whatever the source happens to compute.
 *
 * `@sentry/react-native` is mocked below (a string passed to `vi.mock`, not an import
 * declaration), so it does not trip the `no-restricted-imports` zone that confines the real SDK
 * to src/observability/. The only reference to the real package is the type-only import above,
 * which `allowTypeImports` exempts (see .claude/rules/crash-reporting-scope.md).
 */

const sentryState = vi.hoisted(() => {
  const freshBreadcrumbsIntegration = { name: 'Breadcrumbs' };
  return {
    init: vi.fn(),
    breadcrumbsIntegration: vi.fn(() => freshBreadcrumbsIntegration),
    nativeCrash: vi.fn(),
    captureException: vi.fn(),
    freshBreadcrumbsIntegration,
  };
});

vi.mock('@sentry/react-native', () => ({
  init: sentryState.init,
  breadcrumbsIntegration: sentryState.breadcrumbsIntegration,
  nativeCrash: sentryState.nativeCrash,
  captureException: sentryState.captureException,
}));

type ReactNativeInitOptions = Parameters<typeof SentryReactNative.init>[0];

const testDsn = 'https://examplePublicKey@o0.ingest.sentry.io/0';

/**
 * `initializeCrashReporting()` guards itself with a module-level `initialized` flag, so every
 * scenario below needs its own fresh module instance or the guard silently no-ops after the
 * first test. `vi.resetModules()` clears the registry; the next dynamic import re-evaluates
 * crashReporting.ts (and, transitively, scrubEvent.ts) from scratch.
 */
async function loadFreshCrashReporting(): Promise<typeof import('@/observability/crashReporting')> {
  vi.resetModules();
  return import('@/observability/crashReporting');
}

/**
 * The beforeBreadcrumb/beforeSend identity check needs to compare against the SAME module
 * instance of scrubEvent.ts that crashReporting.ts itself resolved, not against a copy loaded
 * before the registry was last reset. Importing both from the same post-reset generation,
 * regardless of which specifier resolves first, guarantees they share one cached instance keyed
 * by resolved file path.
 */
async function loadFreshCrashReportingWithScrubEvent(): Promise<{
  crashReporting: typeof import('@/observability/crashReporting');
  scrubEvent: typeof import('@/observability/scrubEvent');
}> {
  vi.resetModules();
  const [crashReporting, scrubEvent] = await Promise.all([
    import('@/observability/crashReporting'),
    import('@/observability/scrubEvent'),
  ]);
  return { crashReporting, scrubEvent };
}

function setSentryDsn(value: string | undefined): void {
  if (value === undefined) delete process.env.EXPO_PUBLIC_SENTRY_DSN;
  else process.env.EXPO_PUBLIC_SENTRY_DSN = value;
}

function setE2eFlag(value: string | undefined): void {
  if (value === undefined) delete process.env.EXPO_PUBLIC_KANGENTIC_E2E;
  else process.env.EXPO_PUBLIC_KANGENTIC_E2E = value;
}

function setCrashTestFlag(value: string | undefined): void {
  if (value === undefined) delete process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST;
  else process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST = value;
}

function requireCapturedInitOptions(): ReactNativeInitOptions {
  const firstCall = sentryState.init.mock.calls[0];
  if (firstCall === undefined) {
    throw new Error('Sentry.init was not called');
  }
  return firstCall[0] as ReactNativeInitOptions;
}

/**
 * The `name` an installed Sentry integration registers under, read out of the
 * installed package's own source rather than restated here. Every integration
 * the app drops is dropped by NAME (DROPPED_DEFAULT_INTEGRATIONS), so a test
 * that feeds the factory a hand-typed `{ name: 'ExpoConstants' }` only proves
 * the filter matches what this repo believes the name is. If an SDK upgrade
 * renamed the integration, that test would stay green while the drop matched
 * nothing and the integration shipped. The regex accepts either quote style
 * because the React Native package and @sentry/browser are compiled differently,
 * and it throws on a miss so a moved constant fails loudly instead of feeding
 * `undefined` into the factory.
 */
function installedIntegrationName(sdkRelativePath: string): string {
  const source = readFileSync(join(__dirname, '..', '..', 'node_modules', ...sdkRelativePath.split('/')), 'utf8');
  const nameConstantMatch = /const INTEGRATION_NAME\s*=\s*['"]([^'"]+)['"]/.exec(source);
  if (nameConstantMatch === null) {
    throw new Error(`no INTEGRATION_NAME constant found in ${sdkRelativePath}`);
  }
  // The constant is only meaningful if it is what the integration registers
  // under; a file that declared it and then used a different name would make
  // this read the wrong string.
  if (!/\bname:\s*INTEGRATION_NAME\b/.test(source)) {
    throw new Error(`${sdkRelativePath} does not register its integration under INTEGRATION_NAME`);
  }
  return nameConstantMatch[1];
}

describe('initializeCrashReporting', () => {
  const originalDsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
  const originalE2eFlag = process.env.EXPO_PUBLIC_KANGENTIC_E2E;
  const originalCrashTestFlag = process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST;

  beforeEach(() => {
    sentryState.init.mockClear();
    sentryState.breadcrumbsIntegration.mockClear();
    sentryState.nativeCrash.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setSentryDsn(originalDsn);
    setE2eFlag(originalE2eFlag);
    setCrashTestFlag(originalCrashTestFlag);
  });

  it('sets every privacy-critical option, so no screenshot, view hierarchy, PII, or telemetry leaves the device', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    const options = requireCapturedInitOptions();
    expect(options.dsn).toBe(testDsn);
    expect(options.sendDefaultPii).toBe(false);
    expect(options.attachScreenshot).toBe(false);
    expect(options.attachViewHierarchy).toBe(false);
    expect(options.enableCaptureFailedRequests).toBe(false);
    expect(options.enableAutoSessionTracking).toBe(false);
    expect(options.enableAutoPerformanceTracing).toBe(false);
    expect(options.enableUserInteractionTracing).toBe(false);
    expect(options.enableLogs).toBe(false);
    // iOS memory near the crash site, embedded as string-shaped stack
    // contents. sentry-cocoa 9.24 defaults it off; pinned so it stays off.
    expect(options.enableMemoryIntrospection).toBe(false);
    // Absent, NOT 0. The SDK gates its tracing integrations on
    // `typeof tracesSampleRate === 'number'`, so an explicit 0 registers them
    // and merely samples every span away. `in` rather than a value check,
    // because `toBeUndefined()` would pass for an explicitly-set undefined too.
    expect('tracesSampleRate' in options).toBe(false);
  });

  it('keeps the Android scope synced into the NDK layer, so a native crash still says where the app was', async () => {
    // The one option here pinned ON. It is the SDK's default, and it is what
    // carries the `screen` and `lens` tags and the app-owned breadcrumbs onto a
    // crash the NDK signal handler catches. A default that flipped off would
    // strip those events of their context with nothing else failing.
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(requireCapturedInitOptions().enableNdkScopeSync).toBe(true);
  });

  it('drops the default Breadcrumbs integration and replaces it with a hardened, allowlisted one', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    const options = requireCapturedInitOptions();
    const integrationsFactory = options.integrations;
    if (typeof integrationsFactory !== 'function') {
      throw new Error('expected the integrations option to be a factory function');
    }

    const defaultDedupeEntry = { name: 'Dedupe' };
    const defaultBreadcrumbsEntry = { name: 'Breadcrumbs' };
    const defaultHttpContextEntry = { name: 'HttpContext' };
    // Added by @sentry/react-native 8.x; each attaches data with no option of
    // its own to turn it off (see DROPPED_DEFAULT_INTEGRATIONS).
    const defaultExpoConstantsEntry = { name: 'ExpoConstants' };
    const defaultTurboModuleContextEntry = { name: 'TurboModuleContext' };
    const defaultExpoUpdatesListenerEntry = { name: 'ExpoUpdatesListener' };
    const syntheticDefaultIntegrations = [
      defaultDedupeEntry,
      defaultBreadcrumbsEntry,
      defaultHttpContextEntry,
      defaultExpoConstantsEntry,
      defaultTurboModuleContextEntry,
      defaultExpoUpdatesListenerEntry,
    ];

    const resultIntegrations = integrationsFactory(syntheticDefaultIntegrations);

    // The default's own Breadcrumbs instance must not survive the filter.
    expect(resultIntegrations).not.toContain(defaultBreadcrumbsEntry);
    // Nor any of the 8.x additions that attach unreviewed data.
    expect(resultIntegrations).not.toContain(defaultExpoConstantsEntry);
    expect(resultIntegrations).not.toContain(defaultTurboModuleContextEntry);
    expect(resultIntegrations).not.toContain(defaultExpoUpdatesListenerEntry);
    // Unrelated defaults pass through untouched.
    expect(resultIntegrations).toContain(defaultDedupeEntry);
    expect(resultIntegrations).toContain(defaultHttpContextEntry);
    // Exactly one Breadcrumbs integration survives, and it is the hardened replacement.
    expect(resultIntegrations.filter((integration) => integration.name === 'Breadcrumbs')).toHaveLength(1);
    expect(resultIntegrations).toContain(sentryState.freshBreadcrumbsIntegration);

    expect(sentryState.breadcrumbsIntegration).toHaveBeenCalledWith({
      console: false,
      xhr: false,
      fetch: false,
      dom: false,
      history: false,
      sentry: true,
    });
  });

  // The test above feeds the factory names this repo typed by hand. This one feeds
  // the names the INSTALLED SDK registers, so a rename in an upgrade fails here
  // instead of leaving DROPPED_DEFAULT_INTEGRATIONS matching nothing.
  it.each([
    ['Breadcrumbs', '@sentry/browser/build/npm/esm/prod/integrations/breadcrumbs.js'],
    ['ExpoConstants', '@sentry/react-native/dist/js/integrations/expoconstants.js'],
    ['TurboModuleContext', '@sentry/react-native/dist/js/integrations/turboModuleContext.js'],
    ['ExpoUpdatesListener', '@sentry/react-native/dist/js/integrations/expoupdateslistener.js'],
  ])(
    'drops the default %s integration under the name the installed SDK registers it with',
    async (_integrationLabel, sdkRelativePath) => {
      setSentryDsn(testDsn);
      setE2eFlag(undefined);
      vi.stubGlobal('__DEV__', false);

      const crashReporting = await loadFreshCrashReporting();
      crashReporting.initializeCrashReporting();

      const integrationsFactory = requireCapturedInitOptions().integrations;
      if (typeof integrationsFactory !== 'function') {
        throw new Error('expected the integrations option to be a factory function');
      }

      const installedDefaultEntry = { name: installedIntegrationName(sdkRelativePath) };
      // A control that must survive, so a filter that drops everything cannot pass.
      const unrelatedDefaultEntry = { name: 'Dedupe' };

      const resultIntegrations = integrationsFactory([installedDefaultEntry, unrelatedDefaultEntry]);

      // By identity, not by name: the hardened Breadcrumbs replacement is appended
      // under the same name, so "nothing named Breadcrumbs" would fail on correct code.
      expect(resultIntegrations).not.toContain(installedDefaultEntry);
      expect(resultIntegrations).toContain(unrelatedDefaultEntry);
    },
  );

  it('ignores exactly the three known transport-noise patterns, and keeps a trail of 100 breadcrumbs', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    const options = requireCapturedInitOptions();
    // 100, the SDK's own default, pinned so it cannot drift back down. It was
    // 20, and Sentry MOBILE-H's trail was exactly 20 entries long: every one
    // spent on sentry-cocoa's background battery and clock crumbs, with nothing
    // left of what the app did before it hung. This value reaches both native
    // SDKs, and it is also the bound on the trail iOS persists for a
    // watchdog-termination event.
    expect(options.maxBreadcrumbs).toBe(100);

    const ignoreErrors = options.ignoreErrors;
    if (ignoreErrors === undefined) {
      throw new Error('ignoreErrors was not set');
    }
    expect(ignoreErrors).toHaveLength(3);
    const patternShapes = ignoreErrors.map((pattern) => {
      if (!(pattern instanceof RegExp)) {
        throw new Error('expected every ignoreErrors entry to be a RegExp');
      }
      return { source: pattern.source, flags: pattern.flags };
    });
    expect(patternShapes).toEqual([
      { source: 'Network request failed', flags: 'i' },
      { source: 'Relay connection closed before it opened', flags: 'i' },
      { source: 'RelayTransport\\.send\\(\\) called while not connected', flags: 'i' },
    ]);
  });

  it('wires beforeBreadcrumb and beforeSend to the real allowlistBreadcrumb and scrubEvent functions', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const { crashReporting, scrubEvent } = await loadFreshCrashReportingWithScrubEvent();
    crashReporting.initializeCrashReporting();

    const options = requireCapturedInitOptions();
    expect(options.beforeBreadcrumb).toBe(scrubEvent.allowlistBreadcrumb);
    expect(options.beforeSend).toBe(scrubEvent.scrubEvent);
  });

  it('resolves environment to e2e when the e2e flag is "1" and __DEV__ is false', async () => {
    setSentryDsn(testDsn);
    setE2eFlag('1');
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(requireCapturedInitOptions().environment).toBe('e2e');
  });

  it('resolves environment to production when __DEV__ is false and the e2e flag is unset', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(requireCapturedInitOptions().environment).toBe('production');
  });

  // Bonus coverage beyond the two branches asked for: this repo's vitest tier does not define
  // __DEV__ by default (confirmed against tests/unit/connectionManager.test.ts and
  // tests/unit/qr.test.ts, which both stub it explicitly before reaching code that reads it),
  // so all four branches are honestly reachable by stubbing the global ourselves the same way.
  it('resolves environment to development when __DEV__ is true, regardless of the e2e flag', async () => {
    setSentryDsn(testDsn);
    setE2eFlag('1');
    vi.stubGlobal('__DEV__', true);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(requireCapturedInitOptions().environment).toBe('development');
  });

  it('resolves environment to crash-test when the crash-test flag is "1", ahead of e2e', async () => {
    // A crash-test build reports the SAME release string as the shipped build
    // it was cut from (build-ios.yml's simulator probe and App Store build 13
    // both read `0.6.3+13` from app.config.ts), so the environment is the only
    // thing that keeps a deliberate crash out of the production stream the
    // /sentry triage sweep filters on. Ahead of e2e because a deliberate crash
    // is the dominant fact about the build, whatever else it carries.
    setSentryDsn(testDsn);
    setE2eFlag('1');
    setCrashTestFlag('1');
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(requireCapturedInitOptions().environment).toBe('crash-test');
  });

  it('still resolves environment to development under __DEV__ even with the crash-test flag', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    setCrashTestFlag('1');
    vi.stubGlobal('__DEV__', true);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(requireCapturedInitOptions().environment).toBe('development');
  });

  it('passes debug: true to Sentry.init only when the crash-test flag is "1"', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    setCrashTestFlag('1');
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(requireCapturedInitOptions().debug).toBe(true);
  });

  it('passes debug: false to Sentry.init when the crash-test flag is unset', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    setCrashTestFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(requireCapturedInitOptions().debug).toBe(false);
  });

  it('never calls Sentry.init when EXPO_PUBLIC_SENTRY_DSN is unset', async () => {
    setSentryDsn(undefined);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(sentryState.init).not.toHaveBeenCalled();
  });

  it('never calls Sentry.init when EXPO_PUBLIC_SENTRY_DSN is the empty string', async () => {
    setSentryDsn('');
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(sentryState.init).not.toHaveBeenCalled();
  });

  it('calls Sentry.init exactly once even when initializeCrashReporting is called twice', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();
    crashReporting.initializeCrashReporting();

    expect(sentryState.init).toHaveBeenCalledTimes(1);
  });
});

/**
 * The default integration list of the INSTALLED SDK, against the list these
 * controls were last reviewed against.
 *
 * Every control above is a decision about a specific integration. A future SDK
 * version that adds a default integration is not covered by any of them, and
 * nothing else fails: @sentry/react-native 8.x added ExpoConstants (a
 * per-launch session id on every event), TurboModuleContext and
 * ExpoUpdatesListener as defaults, none behind an option this app sets, and
 * every check stayed green until they were read for. This test is what makes
 * the next one fail CI instead.
 *
 * Read from the shipped source rather than mocked, the same approach as
 * secureStoreKeychainLayout.test.ts: the claim being pinned is a property of the
 * dependency, not of this repo's code. When it fails, read the new
 * integration, decide (keep, drop in DROPPED_DEFAULT_INTEGRATIONS in
 * src/observability/crashReporting.ts, or switch off with an init option), and
 * only then add it here.
 */
describe('installed @sentry/react-native default integrations', () => {
  const REVIEWED_DEFAULT_INTEGRATION_PUSHES = [
    // Always on, reviewed: errors, linking, filtering, symbolication, context.
    'reactNativeErrorHandlersIntegration',
    'nativeLinkedErrorsIntegration',
    'browserApiErrorsIntegration',
    'browserGlobalHandlersIntegration',
    'browserLinkedErrorsIntegration',
    'inboundFiltersIntegration',
    'functionToStringIntegration',
    'dedupeIntegration',
    'httpContextIntegration',
    'nativeReleaseIntegration',
    'eventOriginIntegration',
    'sdkInfoIntegration',
    'reactNativeInfoIntegration',
    'createReactNativeRewriteFrames',
    'debugMetaIntegration',
    'deviceContextIntegration',
    'modulesLoaderIntegration',
    'expoContextIntegration',
    'debugSymbolicatorIntegration',
    'primitiveTagIntegration',
    // Replaced by a hardened instance.
    'breadcrumbsIntegration',
    // Dropped by name in DROPPED_DEFAULT_INTEGRATIONS.
    'expoConstantsIntegration',
    'expoUpdatesListenerIntegration',
    'turboModuleContextIntegration',
    // Gated off by an option this app sets (or leaves absent on purpose):
    // sessions, logs, screenshots, view hierarchy, profiling, tracing,
    // performance, failed requests, replay, spotlight.
    'browserSessionIntegration',
    'logEnricherIntegration',
    'consoleLoggingIntegration',
    'screenshotIntegration',
    'viewHierarchyIntegration',
    'hermesProfilingIntegration',
    'appStartIntegration',
    'nativeFramesIntegrationInstance',
    'stallTrackingIntegration',
    'userInteractionIntegration',
    'appRegistryIntegration',
    'reactNativeTracingIntegration',
    'timeToDisplayIntegration',
    'httpClientIntegration',
    'expoRouterIntegration',
    'spotlightIntegration',
    'mobileReplayIntegration',
    // Experimental and opt-in, so absent unless `_experiments.profilingOptions`
    // or `enableJsHangTracking` is set, and this app sets neither. A hang event
    // carries a JS stack; a profile carries sampled function names.
    'uiProfilingIntegration',
    'jsHangTrackingIntegration',
    // An object-literal marker pushed only under
    // `_experiments.enableStandaloneAppStartTracing`, which is never set.
    '{object literal}',
  ];

  function installedDefaultIntegrationPushes(): string[] {
    const defaultIntegrationsSource = readFileSync(
      join(__dirname, '..', '..', 'node_modules', '@sentry', 'react-native', 'dist', 'js', 'integrations', 'default.js'),
      'utf8',
    );
    const pushed = new Set<string>();
    for (const match of defaultIntegrationsSource.matchAll(/integrations\.push\(\s*([A-Za-z_$][\w$]*|\{)/g)) {
      pushed.add(match[1] === '{' ? '{object literal}' : match[1]);
    }
    return [...pushed].sort();
  }

  it('finds the push sites at all (guards the comparison below against a parser that matches nothing)', () => {
    expect(installedDefaultIntegrationPushes().length).toBeGreaterThan(30);
  });

  it('matches the reviewed list exactly, so a new default integration fails until it is reviewed', () => {
    expect(installedDefaultIntegrationPushes()).toEqual([...REVIEWED_DEFAULT_INTEGRATION_PUSHES].sort());
  });
});

describe('crashTestEnabled', () => {
  const originalCrashTestFlag = process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST;

  afterEach(() => {
    setCrashTestFlag(originalCrashTestFlag);
  });

  it('is true only when the flag is exactly "1"', async () => {
    setCrashTestFlag('1');
    const crashReporting = await loadFreshCrashReporting();
    expect(crashReporting.crashTestEnabled()).toBe(true);
  });

  it('is false when the flag is unset', async () => {
    setCrashTestFlag(undefined);
    const crashReporting = await loadFreshCrashReporting();
    expect(crashReporting.crashTestEnabled()).toBe(false);
  });

  it('is false for a truthy-looking but non-"1" value, since EXPO_PUBLIC_* flags are strings', async () => {
    setCrashTestFlag('true');
    const crashReporting = await loadFreshCrashReporting();
    expect(crashReporting.crashTestEnabled()).toBe(false);
  });
});

describe('reportCaughtError', () => {
  const originalDsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
  const originalE2eFlag = process.env.EXPO_PUBLIC_KANGENTIC_E2E;
  const originalCrashTestFlag = process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST;

  beforeEach(() => {
    sentryState.captureException.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setSentryDsn(originalDsn);
    setE2eFlag(originalE2eFlag);
    setCrashTestFlag(originalCrashTestFlag);
  });

  it('does not call Sentry.captureException when the module never initialised (no DSN, every build made from source)', async () => {
    setSentryDsn(undefined);
    setE2eFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    // Deliberately never called initializeCrashReporting(): this is the state
    // of a boundary catching a render error before init ran, and of every
    // fork or self-hosted build that never gets a DSN at all.
    crashReporting.reportCaughtError(new Error('boundary threw'), 'root-layout');

    expect(sentryState.captureException).not.toHaveBeenCalled();
  });

  it('calls Sentry.captureException with the caught error and the boundary tag once initialised', async () => {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    setCrashTestFlag(undefined);
    vi.stubGlobal('__DEV__', false);

    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();
    const caughtError = new Error('boundary threw');
    crashReporting.reportCaughtError(caughtError, 'root-layout');

    expect(sentryState.captureException).toHaveBeenCalledTimes(1);
    expect(sentryState.captureException).toHaveBeenCalledWith(caughtError, {
      tags: { errorBoundary: 'root-layout' },
    });
  });
});

/**
 * The handled-error door. Every assertion here is a privacy claim as much as a
 * behaviour: the caught error may be a CapabilityError whose message is the
 * desktop's verbatim text, a Keychain error, or a relay-transport string, and
 * the door's contract is that NONE of that leaves the device - only the site,
 * the class name, a protocol verb, and the stack frames.
 */
describe('reportHandledError', () => {
  const originalDsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
  const originalE2eFlag = process.env.EXPO_PUBLIC_KANGENTIC_E2E;
  const originalCrashTestFlag = process.env.EXPO_PUBLIC_KANGENTIC_CRASHTEST;

  beforeEach(() => {
    sentryState.captureException.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setSentryDsn(originalDsn);
    setE2eFlag(originalE2eFlag);
    setCrashTestFlag(originalCrashTestFlag);
  });

  /** A fresh module instance with Sentry.init already run, so the door is live. */
  async function loadInitialisedCrashReporting(): Promise<typeof import('@/observability/crashReporting')> {
    setSentryDsn(testDsn);
    setE2eFlag(undefined);
    setCrashTestFlag(undefined);
    vi.stubGlobal('__DEV__', false);
    const crashReporting = await loadFreshCrashReporting();
    crashReporting.initializeCrashReporting();
    return crashReporting;
  }

  interface CapturedCall {
    error: Error;
    context: { tags?: Record<string, string>; fingerprint?: string[] };
  }

  function capturedCall(index = 0): CapturedCall {
    const call = sentryState.captureException.mock.calls[index];
    if (call === undefined) throw new Error(`Sentry.captureException call ${index} was not made`);
    return { error: call[0] as Error, context: (call[1] ?? {}) as CapturedCall['context'] };
  }

  /**
   * Everything the SDK was handed, flattened to text, so a test can assert a
   * secret string appears NOWHERE in the call - not in the message, not in
   * the stack, not in a tag, not in a `cause`. JSON.stringify alone drops an
   * Error's own properties, which is exactly where the text would hide.
   */
  function capturedCallText(index = 0): string {
    const call = sentryState.captureException.mock.calls[index];
    return JSON.stringify(call, (_key, value: unknown) => {
      if (value instanceof Error) {
        return { ...value, name: value.name, message: value.message, stack: value.stack, cause: value.cause };
      }
      return value;
    });
  }

  function capabilityErrorLike(message: string, verb: string, code?: unknown): Error {
    return Object.assign(new Error(message), { name: 'CapabilityError', verb, ...(code !== undefined ? { code } : {}) });
  }

  it('does not call Sentry.captureException when the module never initialised', async () => {
    setSentryDsn(undefined);
    vi.stubGlobal('__DEV__', false);
    const crashReporting = await loadFreshCrashReporting();

    crashReporting.reportHandledError('create-task', new Error('anything'));

    expect(sentryState.captureException).not.toHaveBeenCalled();
  });

  it('captures a synthetic error, never the original object or its message', async () => {
    const crashReporting = await loadInitialisedCrashReporting();
    const original = capabilityErrorLike('peer-supplied text from the desktop', 'board-tool-write');
    original.cause = new Error('a cause with more peer text');

    crashReporting.reportHandledError('create-task', original);

    expect(sentryState.captureException).toHaveBeenCalledTimes(1);
    const { error } = capturedCall();
    expect(error).not.toBe(original);
    expect(error.message).toBe('handled at create-task');
    expect(error.name).toBe('CapabilityError');
    expect(capturedCallText()).not.toContain('peer');
  });

  it('keeps only the stack frames of the original, not its header line', async () => {
    const crashReporting = await loadInitialisedCrashReporting();
    const original = capabilityErrorLike('secret', 'read-board');
    original.stack = 'CapabilityError: secret\n    at requireOk (a:1:2)\n    at foo (a:3:4)';

    crashReporting.reportHandledError('board-archived-read', original);

    expect(capturedCall().error.stack).toBe('    at requireOk (a:1:2)\n    at foo (a:3:4)');
    expect(capturedCallText()).not.toContain('secret');
  });

  it('drops a frame line smuggled inside the message', async () => {
    // Hermes formats `stack` as the header (`name: message`) followed by the
    // frames, so a message that itself contains a newline and a fake `at`
    // line would otherwise parse into a frame carrying arbitrary text.
    const crashReporting = await loadInitialisedCrashReporting();
    const original = new Error('x\n    at evil (http://x/y.js:1:1)');
    original.stack = 'Error: x\n    at evil (http://x/y.js:1:1)\n    at real (a:1:1)';

    crashReporting.reportHandledError('composer-send', original);

    expect(capturedCall().error.stack).toBe('    at real (a:1:1)');
    expect(capturedCallText()).not.toContain('evil');
  });

  it('tags the site, the error class name and a protocol verb', async () => {
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('create-task', capabilityErrorLike('peer text', 'board-tool-write'));

    expect(capturedCall().context.tags).toEqual({
      site: 'create-task',
      errorName: 'CapabilityError',
      verb: 'board-tool-write',
    });
  });

  it('omits the verb tag when the field is not one of the protocol verbs', async () => {
    // The verb is a closed union in @kangentic/protocol, so it is safe to tag;
    // an arbitrary string on a `verb` field is not, and must not ride along.
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('create-task', capabilityErrorLike('peer text', 'rm -rf /'));

    expect(capturedCall().context.tags).toEqual({ site: 'create-task', errorName: 'CapabilityError' });
    expect(capturedCallText()).not.toContain('rm -rf');
  });

  it('tags and fingerprints a refusal code when it is one of the protocol codes', async () => {
    // Sentry MOBILE-C could not say which refusal fired: the door drops the
    // desktop's text by design, so the code is the only thing that can.
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'send-user-message', 'unknown-session'));

    expect(capturedCall().context.tags).toEqual({
      site: 'composer-send',
      errorName: 'CapabilityError',
      verb: 'send-user-message',
      code: 'unknown-session',
    });
    expect(capturedCall().context.fingerprint).toEqual(['handled', 'composer-send', 'CapabilityError', 'send-user-message', 'unknown-session']);
  });

  it('adds no code tag to an uncoded refusal, and keeps its fingerprint exactly as before', async () => {
    // Appending the code only when present is what keeps every existing
    // handled issue (MOBILE-C included) grouped where it already is.
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'send-user-message'));

    expect(capturedCall().context.tags).toEqual({ site: 'composer-send', errorName: 'CapabilityError', verb: 'send-user-message' });
    expect(capturedCall().context.fingerprint).toEqual(['handled', 'composer-send', 'CapabilityError', 'send-user-message']);
  });

  it.each([
    ['an arbitrary peer string', 'rm -rf /'],
    ['a numeric code, as fflate sets one', 3],
    ['an inherited Object.prototype key', 'constructor'],
  ])('omits the code tag when the field is %s rather than a protocol code', async (_label, code) => {
    // The wire decoder accepts any string as `code`, and other errors carry a
    // `code` field of their own, so only the protocol's closed list is tagged.
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'send-user-message', code));

    expect(capturedCall().context.tags).toEqual({ site: 'composer-send', errorName: 'CapabilityError', verb: 'send-user-message' });
    expect(capturedCall().context.fingerprint).toEqual(['handled', 'composer-send', 'CapabilityError', 'send-user-message']);
    expect(capturedCallText()).not.toContain('rm -rf');
  });

  it('tags every refusal code the installed protocol package exports', async () => {
    // The door's list is checked against the CapabilityErrorCode union at
    // compile time; this checks it against the package's runtime constants.
    const protocol: Record<string, unknown> = await import('@kangentic/protocol');
    // The two codes the door reports nothing for at all (see the tests below)
    // have no tag to carry.
    const exportedCodes = Object.entries(protocol)
      .filter(([exportName]) => exportName.endsWith('_ERROR_CODE'))
      .map(([, value]) => value)
      .filter((value) => value !== NOT_GRANTED_ERROR_CODE && value !== UNSAVED_WORK_ERROR_CODE);
    expect(exportedCodes.length).toBeGreaterThan(0);
    const crashReporting = await loadInitialisedCrashReporting();

    for (const code of exportedCodes) {
      crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'send-user-message', code));
    }

    const taggedCodes = sentryState.captureException.mock.calls.map((_call, index) => capturedCall(index).context.tags?.code);
    expect(taggedCodes).toEqual(exportedCodes);
  });

  /**
   * `not-granted` (protocol 0.33.0) is an answer, never a defect: the person
   * narrowed this phone and a tap raced it. The door drops it at every site, and
   * only that code: the same site, verb and error class with another code still
   * reports, so the exclusion is the code and not the site or the verb.
   *
   * Mutation: removing the HANDLED_ERROR_EXCLUDED_CODES check line.
   */
  it('drops a not-granted refusal at any site',async () => {
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'send-user-message', NOT_GRANTED_ERROR_CODE));
    crashReporting.reportHandledError('create-task', capabilityErrorLike('peer text', 'board-tool-write', NOT_GRANTED_ERROR_CODE));

    expect(sentryState.captureException).not.toHaveBeenCalled();
  });

  /** `unsaved-work` (protocol 0.34.0) is the desktop's cue to ask the person before a move. */
  it('drops an unsaved-work refusal', async () => {
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'move-task', UNSAVED_WORK_ERROR_CODE));

    expect(sentryState.captureException).not.toHaveBeenCalled();
  });

  it('still reports another code at the same site, verb and class a not-granted one was dropped at', async () => {
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'send-user-message', NOT_GRANTED_ERROR_CODE));
    crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'send-user-message', 'unknown-session'));
    crashReporting.reportHandledError('composer-send', capabilityErrorLike('peer text', 'send-user-message'));

    expect(sentryState.captureException).toHaveBeenCalledTimes(2);
    expect(capturedCall(0).context.tags?.code).toBe('unknown-session');
    expect(capturedCall(1).context.tags?.code).toBeUndefined();
  });

  it('fingerprints on the site, class name and verb, never on the message', async () => {
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('create-task', capabilityErrorLike('peer text one', 'board-tool-write'));
    crashReporting.reportHandledError('composer-send', new Error('some other text'));

    expect(capturedCall(0).context.fingerprint).toEqual(['handled', 'create-task', 'CapabilityError', 'board-tool-write']);
    expect(capturedCall(1).context.fingerprint).toEqual(['handled', 'composer-send', 'Error', '']);
  });

  it('excludes the normal-condition error classes by name', async () => {
    // A phone with no channel is not a defect. Matched by name rather than
    // instanceof because importing the classes would cycle through
    // src/connection, which imports this module.
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', Object.assign(new Error('x'), { name: 'NotConnectedError' }));
    crashReporting.reportHandledError('composer-send', Object.assign(new Error('x'), { name: 'ChannelDisconnectedError' }));

    expect(sentryState.captureException).not.toHaveBeenCalled();
  });

  it('keeps the excluded names in step with what the real classes assign', async () => {
    // The door matches by a literal that another module owns. Each side has
    // its own test, and both stay green when one is renamed without the
    // other; this is the test that goes red. Both classes are constructed for
    // real: ChannelDisconnectedError's module is pure, and NotConnectedError
    // lives in the import-free connectionErrors.ts (connectionManager.ts,
    // which pulls in react-native, only re-exports it).
    const { ChannelDisconnectedError } = await import('@/channel/capabilityClient');
    const { NotConnectedError } = await import('@/connection/connectionErrors');

    const crashReporting = await loadInitialisedCrashReporting();
    crashReporting.reportHandledError('composer-send', new ChannelDisconnectedError('socket closed'));
    crashReporting.reportHandledError('composer-send', new NotConnectedError());

    expect(sentryState.captureException).not.toHaveBeenCalled();
  });

  it('excludes the expected transport noise by the ORIGINAL message, since the synthetic one defeats ignoreErrors', async () => {
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', new Error('Network request failed'));
    crashReporting.reportHandledError('composer-send', new Error('Relay connection closed before it opened'));
    crashReporting.reportHandledError('composer-send', new Error('RelayTransport.send() called while not connected'));

    expect(sentryState.captureException).not.toHaveBeenCalled();
  });

  it('rate-limits one report per site and class per minute, without blocking a different site', async () => {
    vi.useFakeTimers();
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('create-task', new Error('one'));
    crashReporting.reportHandledError('create-task', new Error('two'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(1);

    crashReporting.reportHandledError('composer-send', new Error('three'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(60_000);
    crashReporting.reportHandledError('create-task', new Error('four'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(3);
  });

  it('caps a site and class at ten reports per launch, whatever the spacing', async () => {
    vi.useFakeTimers();
    const crashReporting = await loadInitialisedCrashReporting();

    for (let attempt = 0; attempt < 11; attempt += 1) {
      crashReporting.reportHandledError('create-task', new Error(`attempt ${attempt}`));
      vi.advanceTimersByTime(61_000);
    }

    expect(sentryState.captureException).toHaveBeenCalledTimes(10);
  });

  it('keys the rate limit on errorName as well as site, so a different class gets its own slot', async () => {
    // Both existing rate-limit tests above only ever vary `site`; this pins
    // the `errorName` half of the key so a collapsed key (site alone) cannot
    // pass unnoticed.
    vi.useFakeTimers();
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('create-task', new Error('plain one'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(1);

    crashReporting.reportHandledError('create-task', capabilityErrorLike('capability one', 'read-board'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(2);

    // A repeat of the exact same site + name + verb, still inside the
    // cooldown, is suppressed - proving the two calls above were not simply
    // both let through regardless of key.
    crashReporting.reportHandledError('create-task', capabilityErrorLike('capability one again', 'read-board'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(2);
  });

  it('keys the rate limit on verb as well as site and errorName, so a different verb gets its own slot', async () => {
    vi.useFakeTimers();
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('create-task', capabilityErrorLike('one', 'read-board'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(1);

    crashReporting.reportHandledError('create-task', capabilityErrorLike('two', 'read-diff'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(2);

    // A repeat of the exact same site + name + verb, still inside the
    // cooldown, is suppressed - proving the two calls above were not simply
    // both let through regardless of key.
    crashReporting.reportHandledError('create-task', capabilityErrorLike('two again', 'read-diff'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(2);
  });

  it('keys the rate limit on the refusal code as well, so each refusal kind gets its own slot', async () => {
    vi.useFakeTimers();
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('one', 'send-user-message', 'unknown-session'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(1);

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('two', 'send-user-message', 'unsupported-verb'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(2);

    crashReporting.reportHandledError('composer-send', capabilityErrorLike('one again', 'send-user-message', 'unknown-session'));
    expect(sentryState.captureException).toHaveBeenCalledTimes(2);
  });

  it('never forwards a non-Error value', async () => {
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', 'a thrown string carrying secrets');

    const { error, context } = capturedCall();
    expect(error.message).toBe('handled at composer-send');
    expect(error.name).toBe('NonError');
    expect(context.tags).toEqual({ site: 'composer-send', errorName: 'NonError' });
    expect(capturedCallText()).not.toContain('secrets');
  });

  it('falls back to a generic class name when the original name is not an identifier', async () => {
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledError('composer-send', Object.assign(new Error('x'), { name: 'evil name with spaces' }));

    expect(capturedCall().error.name).toBe('Error');
    expect(capturedCall().context.tags).toEqual({ site: 'composer-send', errorName: 'Error' });
    expect(capturedCallText()).not.toContain('evil');
  });

  it('never throws into the failing path, even when the SDK does', async () => {
    const crashReporting = await loadInitialisedCrashReporting();
    sentryState.captureException.mockImplementationOnce(() => {
      throw new Error('sdk exploded');
    });

    expect(() => crashReporting.reportHandledError('composer-send', new Error('x'))).not.toThrow();
  });

  it('reportHandledTestError reports the canary with its site, class and verb, and without its text', async () => {
    // The Settings crash-test row that proves the redaction against a
    // DELIVERED payload: the canary's message must not arrive in Sentry.
    const crashReporting = await loadInitialisedCrashReporting();

    crashReporting.reportHandledTestError();

    expect(sentryState.captureException).toHaveBeenCalledTimes(1);
    const { error, context } = capturedCall();
    expect(error.message).toBe('handled at crash-test');
    expect(error.name).toBe('CapabilityError');
    expect(context.tags).toEqual({ site: 'crash-test', errorName: 'CapabilityError', verb: 'read-board' });
    expect(capturedCallText()).not.toContain('MUST NOT ARRIVE');
  });
});

describe('crashNatively', () => {
  beforeEach(() => {
    sentryState.nativeCrash.mockClear();
  });

  it('calls Sentry.nativeCrash()', async () => {
    const crashReporting = await loadFreshCrashReporting();
    crashReporting.crashNatively();
    expect(sentryState.nativeCrash).toHaveBeenCalledTimes(1);
  });
});

describe('throwTestError', () => {
  it('throws asynchronously, past the caller, rather than synchronously from the press handler', async () => {
    vi.useFakeTimers();
    try {
      const crashReporting = await loadFreshCrashReporting();

      // The point of a timer-deferred throw is that calling it does NOT throw
      // synchronously - that is what lets it escape a React error boundary
      // sitting around the caller.
      expect(() => crashReporting.throwTestError()).not.toThrow();
      expect(() => vi.runAllTimers()).toThrow('crash-test');
    } finally {
      // In a finally, so a failing assertion above cannot leave timers faked
      // for whatever test is appended after this one.
      vi.useRealTimers();
    }
  });
});
