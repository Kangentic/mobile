import * as Linking from 'expo-linking';

/**
 * The line a surface with an error line shows when the OS refuses a link: an
 * artifact's or an issue's, in its sheet or the long-press hub.
 */
export const LINK_OPEN_FAILED_MESSAGE = 'Could not open the link';

/**
 * Hands a link to the app the OS opens it with, for a surface with no error
 * line: one the OS refuses does nothing. The caller has checked the URL
 * (`httpsUrlOrNull`). `source` names the caller in a dev build's warning.
 */
export function openLink(url: string, source: string): void {
  void Linking.openURL(url).catch((error: unknown) => {
    if (__DEV__) console.warn(`[${source}] could not open the link:`, error);
  });
}
