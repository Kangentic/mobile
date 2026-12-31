/**
 * Pins three settings behind background push on Android. Each fails with zero
 * signal if removed or refactored away: no crash locally, no lint failure and a
 * green CI pipeline. What is lost differs.
 *
 * The `-keep` rule is the one a push to a FORCE-QUIT app cannot do without. It
 * stops R8 stripping `RNHeadlessAppLoader`: nothing references that class
 * statically, only a manifest meta-data string resolved through
 * `Class.forName`, so without the rule the loader cannot be created
 * (`ClassNotFoundException`) and a push to a killed app gets none. Since
 * 58.0.15 `expo-task-manager` guards that null and leaves the event queued, so
 * the push never renders; before it, it dereferenced the null and killed the
 * process. See the `extraProguardRules` comment in app.config.ts for the full
 * incident.
 *
 * `-keepattributes SourceFile,LineNumberTable` delivers nothing. Without it a
 * frame in a minified crash cannot be read back to a source line.
 *
 * `buildFromSource` is what makes
 * `patches/expo-task-manager+58.0.17.patch` actually reach the APK. Without it
 * push still arrives, and the patch's keepalive guard is silently gone. Both
 * `expo-task-manager` and `unimodules-app-loader` have to be named, because
 * expo-task-manager's build.gradle references
 * `project(':unimodules-app-loader')`, which only exists as a source project
 * once that entry is present too - otherwise the module ships a prebuilt AAR
 * and the patched .java never compiles into anything.
 */
import { describe, expect, it } from 'vitest';
import type { ExpoConfig } from 'expo/config';
import appConfig from '../../app.config';
import packageManifest from '../../package.json';

interface AndroidBuildProperties {
  extraProguardRules?: string;
}

/**
 * Same shape as the equivalent helper in appConfigBrand.test.ts: a bare-string
 * plugin entry (no options tuple) throws the same not-found error a missing
 * plugin does, so an assertion against options fails loudly rather than
 * passing vacuously against `{}`.
 */
function pluginOptions<Options>(config: ExpoConfig, pluginName: string): Options {
  for (const plugin of config.plugins ?? []) {
    if (!Array.isArray(plugin) || plugin[0] !== pluginName) continue;
    return (plugin[1] ?? {}) as Options;
  }
  throw new Error(`${pluginName} plugin entry not found (or not in tuple form) in app.config.ts`);
}

function androidBuildProperties(config: ExpoConfig): AndroidBuildProperties {
  const options = pluginOptions<{ android?: AndroidBuildProperties }>(config, 'expo-build-properties');
  return options.android ?? {};
}

describe('app.config.ts ProGuard rules for background push', () => {
  it('keeps the SourceFile/LineNumberTable attribute, or a stripped frame becomes undiagnosable', () => {
    const extraProguardRules = androidBuildProperties(appConfig).extraProguardRules ?? '';
    expect(extraProguardRules).toContain('-keepattributes SourceFile,LineNumberTable');
  });

  it('keeps the HeadlessAppLoader keep rule that stops R8 stripping RNHeadlessAppLoader', () => {
    const extraProguardRules = androidBuildProperties(appConfig).extraProguardRules ?? '';
    expect(extraProguardRules).toContain(
      '-keep class * implements expo.modules.apploader.HeadlessAppLoader { *; }'
    );
  });
});

describe('package.json autolinking buildFromSource', () => {
  it('builds expo-task-manager and unimodules-app-loader from source, or the task-manager patch never reaches the APK', () => {
    const buildFromSource = packageManifest.expo.autolinking.buildFromSource;
    expect(Array.isArray(buildFromSource)).toBe(true);
    expect(buildFromSource).toContain('expo-task-manager');
    expect(buildFromSource).toContain('unimodules-app-loader');
  });
});
