/**
 * Since 8.41.0, Sentry's Metro config resolves every import of
 * `react-native-webview` to a shim of its own, so that it can trace WebViews.
 * This app's one WebView is the terminal, whose content is session content, so
 * nothing from the crash reporter may sit around it
 * (.claude/rules/crash-reporting-scope.md). `metro.config.js` turns that off.
 *
 * Jest mocks react-native-webview and never runs Metro, so no component test can
 * see the shim. This resolves the import through the real config instead.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const requireFromRepository = createRequire(join(repositoryRoot, 'package.json'));

interface Resolution {
  type: string;
  filePath: string;
}

interface ResolutionContext {
  originModulePath: string;
  resolveRequest: () => Resolution;
}

interface MetroConfig {
  resolver: {
    resolveRequest?: (context: ResolutionContext, moduleName: string, platform: string) => Resolution;
  };
}

const INSTALLED_WEBVIEW: Resolution = {
  type: 'sourceFile',
  filePath: join(repositoryRoot, 'node_modules/react-native-webview/index.js'),
};

/** What the terminal's own import of react-native-webview becomes under the given Metro config. */
function resolveTerminalWebView(config: MetroConfig, platform: string): Resolution {
  const context: ResolutionContext = {
    originModulePath: join(repositoryRoot, 'src/components/terminal/TerminalPane.tsx'),
    resolveRequest: () => INSTALLED_WEBVIEW,
  };
  const resolveRequest = config.resolver.resolveRequest ?? context.resolveRequest;
  return resolveRequest(context, 'react-native-webview', platform);
}

describe('metro.config.js', () => {
  it.each(['android', 'ios'])('bundles the terminal WebView unwrapped on %s', (platform) => {
    const appConfig = requireFromRepository('./metro.config.js') as MetroConfig;
    expect(resolveTerminalWebView(appConfig, platform)).toEqual(INSTALLED_WEBVIEW);
  });

  it("still needs the option: Sentry's own default wraps it (guards the test above)", () => {
    const sentryMetro = requireFromRepository('@sentry/react-native/metro') as {
      getSentryExpoConfig: (projectRoot: string) => MetroConfig;
    };
    const defaultConfig = sentryMetro.getSentryExpoConfig(repositoryRoot);
    expect(resolveTerminalWebView(defaultConfig, 'android').filePath).toMatch(/reactNativeWebViewShim\.js$/);
  });
});
