import type { SentryBrowserSdkLike } from "./client.js";

export const MISSING_BROWSER_SDK_MESSAGE =
  "@farm.js/sentry needs @sentry/browser for browser reporting. Install it with " +
  "`pnpm add @sentry/browser`, or pass an SDK through the `sdk` option.";

/**
 * Load the browser SDK. The literal `import("@sentry/browser")` lives only
 * in this module, which only the `browserDsn` path loads — `sentryClient`
 * with an injected `sdk` never references it, so an application that passes
 * its own SDK does not need the package installed.
 *
 * A bundler resolves this import at build time when the package is
 * installed; when it is not, the import fails and the caller reports the
 * missing package instead of failing the application. Callers must catch
 * the thrown error: monitoring must never take the application down.
 */
export async function loadSentryBrowserSdk(): Promise<SentryBrowserSdkLike> {
  try {
    return (await import("@sentry/browser")) as unknown as SentryBrowserSdkLike;
  } catch {
    throw new Error(MISSING_BROWSER_SDK_MESSAGE);
  }
}
