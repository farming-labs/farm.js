"use client";

import type { FarmClientPlugin, FarmClientPluginErrorEvent } from "@farm.js/core/plugin/client";
import { MISSING_BROWSER_SDK_MESSAGE, type SentryBrowserClientPublic } from "./browser-config.js";

export type { SentryBrowserClientPublic } from "./browser-config.js";
export { resolveSentryBrowserPublicConfig } from "./browser-config.js";

/** Minimal scope surface used by the client reporter, satisfied by `@sentry/browser`. */
export interface SentryBrowserScopeLike {
  setTag(key: string, value: string): void;
  setContext(key: string, value: Record<string, unknown> | null): void;
}

/**
 * The parts of the Sentry browser SDK this client uses. Declared structurally
 * so the client can be unit tested and so an application can pass an SDK it
 * already initialized, the way the server plugin accepts any SDK module.
 */
export interface SentryBrowserSdkLike {
  init?(options: Record<string, unknown>): void;
  /** Returns the active client, or undefined before `init`. */
  getClient?(): unknown;
  captureException(
    error: unknown,
    hint?: { captureContext?: unknown; mechanism?: { type?: string; handled?: boolean } },
  ): string;
  withScope?<T>(callback: (scope: SentryBrowserScopeLike) => T): T;
}

export interface SentryBrowserClientOptions {
  /**
   * Browser project DSN. Must be provided explicitly — never reuse the server
   * DSN: a browser DSN is public by design, a server DSN is a secret.
   */
  browserDsn?: string;
  /**
   * Defaults to `sentryOptions.environment`, then the mode Farm.js runs in:
   * `development` or `production`.
   */
  environment?: string;
  release?: string;
  /**
   * Error events can carry page URLs and user data, so this stays off unless
   * the application opts in, here or with `sentryOptions.sendDefaultPii`.
   */
  sendDefaultPii?: boolean;
  /**
   * An SDK module to use instead of importing `@sentry/browser`. When the SDK
   * is already initialized it reports without `browserDsn`; pass `browserDsn`
   * as well only if the SDK still needs initializing.
   */
  sdk?: SentryBrowserSdkLike;
  /** Set false to register the hooks but do no reporting. */
  enabled?: boolean;
  /**
   * Extra options merged into `Sentry.init`, for anything this client does not
   * model directly such as `debug`, `beforeSend` or `ignoreErrors`. Explicit
   * options above win over keys repeated here, but their defaults do not:
   * `sentryOptions.sendDefaultPii: true` is kept.
   */
  sentryOptions?: Record<string, unknown>;
}

export interface SentryBrowserClientState {
  sdk?: SentryBrowserSdkLike;
  enabled: boolean;
  /**
   * Resolves once a background SDK load/init attempt finished; the state is
   * updated in place. Present only when `setup` started an async load — an
   * injected SDK needs none, so hydration never waits for a download.
   */
  ready?: Promise<void>;
}

/** The mode the browser runs in, from the client setup event's `isDev` and `isProd`. */
export interface SentryBrowserModeContext {
  mode?: "development" | "production";
}

export function buildSentryBrowserInitOptions(
  options: SentryBrowserClientOptions,
  context?: SentryBrowserModeContext,
): Record<string, unknown> {
  const explicit: Record<string, unknown> = {
    dsn: options.browserDsn,
    environment: options.environment,
    release: options.release,
    sendDefaultPii: options.sendDefaultPii,
  };

  // Drop undefined so a passthrough key is not overwritten by an unset option.
  for (const key of Object.keys(explicit)) {
    if (explicit[key] === undefined) delete explicit[key];
  }

  const init: Record<string, unknown> = { ...options.sentryOptions, ...explicit };

  // Defaults only fill what the application left unset, so `sentryOptions`
  // can still change them.
  if (init.environment === undefined && context?.mode) init.environment = context.mode;
  init.sendDefaultPii ??= false;

  return init;
}

/**
 * Resolve the browser SDK. An injected SDK wins; otherwise the literal
 * `@sentry/browser` import lives in `./browser-sdk`, a module only this
 * path loads, so `sentryClient({ sdk })` never references the package and
 * an application that passes its own SDK does not need it installed.
 */
export async function resolveSentryBrowserSdk(
  options: SentryBrowserClientOptions,
): Promise<SentryBrowserSdkLike | undefined> {
  if (options.sdk) return options.sdk;

  try {
    const loader = await import("./browser-sdk.js");
    return await loader.loadSentryBrowserSdk();
  } catch {
    return undefined;
  }
}

/**
 * Report loudly when a browser DSN was configured but no SDK resolved.
 * Silently doing nothing hides a missing or broken install until errors are
 * already lost. This logs rather than throws: monitoring must never take the
 * application down with it.
 */
export function assertSentryBrowserSdk(
  sdk: SentryBrowserSdkLike | undefined,
  options: SentryBrowserClientOptions,
): SentryBrowserSdkLike | undefined {
  if (sdk) return sdk;
  if (options.browserDsn) console.error(`[farm:sentry] ${MISSING_BROWSER_SDK_MESSAGE}`);
  return undefined;
}

export async function requireSentryBrowserSdk(
  options: SentryBrowserClientOptions,
): Promise<SentryBrowserSdkLike | undefined> {
  return assertSentryBrowserSdk(await resolveSentryBrowserSdk(options), options);
}

/** Initialize once. A second `init` would replace a working client. */
export function initSentryBrowserOnce(
  sdk: SentryBrowserSdkLike,
  options: SentryBrowserClientOptions,
  context?: SentryBrowserModeContext,
): boolean {
  if (sdk.getClient?.()) return false;
  if (!options.browserDsn) return false;
  sdk.init?.(buildSentryBrowserInitOptions(options, context));
  return true;
}

/**
 * Start browser reporting without waiting for the SDK download. The returned
 * state is updated in place once the background load/init attempt finishes;
 * `ready` resolves then. The `error` hook awaits `ready`, so an error that
 * happens while the SDK is still downloading is reported once the SDK is
 * ready — but hydration never waits for the download.
 *
 * An injected SDK that is already initialized reports without `browserDsn`.
 * An injected SDK that is not initialized yet is initialized from
 * `browserDsn`; without one there is nothing to initialize it with, so
 * reporting stays disabled.
 */
export function startSentryBrowserReporter(
  options: SentryBrowserClientOptions = {},
  context?: SentryBrowserModeContext,
): SentryBrowserClientState {
  const state: SentryBrowserClientState = { sdk: undefined, enabled: false };
  if (options.enabled === false) return state;

  if (options.sdk) {
    if (options.sdk.getClient?.()) {
      state.sdk = options.sdk;
      state.enabled = true;
      return state;
    }
    if (!options.browserDsn) return state;
    try {
      initSentryBrowserOnce(options.sdk, options, context);
    } catch (error) {
      // Browser startup must not fail because reporting could not start.
      console.error(
        "[farm:sentry] failed to initialize browser reporting, continuing without it:",
        error,
      );
      return state;
    }
    state.sdk = options.sdk;
    state.enabled = true;
    return state;
  }

  if (!options.browserDsn) return state;

  state.ready = (async () => {
    try {
      const sdk = await requireSentryBrowserSdk(options);
      if (!sdk) return;
      initSentryBrowserOnce(sdk, options, context);
      state.sdk = sdk;
      state.enabled = true;
    } catch (error) {
      // Browser startup must not fail because reporting could not start.
      console.error(
        "[farm:sentry] failed to initialize browser reporting, continuing without it:",
        error,
      );
    }
  })();
  return state;
}

/**
 * Resolve the browser SDK and initialize it, unless browser reporting is
 * disabled or no browser DSN was provided. Unlike
 * `startSentryBrowserReporter`, this awaits the SDK load, so the returned
 * state is settled. The SDK module is not imported at all without a DSN, so
 * `@sentry/browser` stays out of the browser bundle unless the application
 * opts in.
 */
export async function createSentryBrowserReporter(
  options: SentryBrowserClientOptions = {},
  context?: SentryBrowserModeContext,
): Promise<SentryBrowserClientState> {
  const state = startSentryBrowserReporter(options, context);
  await state.ready;
  return state;
}

/**
 * Phases Sentry's own GlobalHandlers already capture. Reporting them here
 * would either be dropped by Sentry — so `farm.phase` never attaches — or
 * sent twice, as with non-Error rejections such as `Promise.reject("x")`.
 * Farm.js leaves them to Sentry and reports only the errors it catches,
 * unless the error happened before the SDK was running.
 */
const SENTRY_OWNED_PHASES = new Set(["window", "unhandled-rejection"]);

export interface SentryBrowserReportOptions {
  /**
   * The error happened before the SDK finished loading. Sentry's global
   * handlers were not installed yet, so a window error or unhandled
   * rejection is reported here instead of being left to them.
   */
  beforeSdkReady?: boolean;
}

/**
 * Forward one client error event to the browser SDK, tagged with the Farm.js
 * error phase and the page it happened on. The core client plugin manager
 * already reports each error object once, so no extra dedupe is needed here.
 * Errors Farm.js catches are unhandled from the application's point of view,
 * so they carry an unhandled mechanism.
 */
export function reportSentryBrowserError(
  state: SentryBrowserClientState,
  event: Pick<FarmClientPluginErrorEvent, "error" | "phase" | "location" | "navigation">,
  options: SentryBrowserReportOptions = {},
): void {
  if (!state.enabled || !state.sdk) return;
  if (SENTRY_OWNED_PHASES.has(event.phase) && !options.beforeSdkReady) return;

  const hint = { mechanism: { type: "generic", handled: false } };
  const capture = () => state.sdk?.captureException(event.error, hint);

  if (state.sdk.withScope) {
    state.sdk.withScope((scope) => {
      scope.setTag("farm.phase", event.phase);
      const context: Record<string, unknown> = { path: event.location.pathname };
      const route = event.navigation?.route?.pattern;
      if (route) context.route = route;
      scope.setContext("page", context);
      capture();
    });
    return;
  }

  capture();
}

/**
 * Register browser error reporting from the app client entry (`src/client.ts`),
 * where an SDK the application already initialized can travel because the
 * module is bundled with the app instead of crossing the server-plugin
 * boundary:
 *
 * ```ts
 * // src/client.ts
 * import { defineClient } from "@farm.js/core/client/lifecycle";
 * import { sentryClient } from "@farm.js/sentry/client";
 *
 * export default defineClient(sentryClient({ sdk: Sentry }));
 * ```
 *
 * Prefer the `sentryPlugin` server plugin when only the `browserDsn` option
 * is needed; use this only for an injected `sdk` or when the app already owns
 * a client entry and wants the reporter beside its own hooks.
 */
export function sentryClient(
  options: SentryBrowserClientOptions = {},
): FarmClientPlugin<SentryBrowserClientState, SentryBrowserClientPublic> {
  return {
    setup({ isDev, isProd }) {
      // Start loading the SDK here; hydration must not wait for the download.
      return startSentryBrowserReporter(options, {
        mode: isDev ? "development" : isProd ? "production" : undefined,
      });
    },
    async error(event) {
      // Read before waiting: Sentry's global handlers only saw this error if
      // the SDK was already running when it happened.
      const beforeSdkReady = !event.state.enabled;
      await event.state.ready;
      reportSentryBrowserError(event.state, event, { beforeSdkReady });
    },
  };
}
