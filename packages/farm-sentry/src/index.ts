import type {
  FarmInstrumentationCleanup,
  FarmInstrumentationContext,
} from "@farm.js/core/instrumentation";
import { onFarmEvent, type FarmEvent } from "@farm.js/core/observability";
import { definePlugin, type FarmPluginClientConfig } from "@farm.js/core/plugin";
import { MISSING_BROWSER_SDK_MESSAGE, resolveSentryBrowserPublicConfig } from "./browser-config.js";
import type { SentryBrowserClientPublic, SentryBrowserClientState } from "./client.js";

/** Minimal span surface used by the plugin, satisfied by `@sentry/node`. */
export interface SentrySpanLike {
  end(): void;
  setStatus?(status: { code: number; message?: string }): void;
  setAttribute?(key: string, value: unknown): void;
}

/** Minimal scope surface used by the plugin, satisfied by `@sentry/node`. */
export interface SentryScopeLike {
  setTag(key: string, value: string): void;
  setContext(key: string, value: Record<string, unknown> | null): void;
}

/**
 * The parts of the Sentry SDK this plugin uses. Declared structurally so the
 * plugin can be unit tested and so an application can pass an SDK it already
 * initialized, the way `@farm.js/cache-redis` accepts any Redis client.
 */
export interface SentrySdkLike {
  init?(options: Record<string, unknown>): void;
  /** Returns the active client, or undefined before `init`. */
  getClient?(): unknown;
  captureException(error: unknown, hint?: { captureContext?: unknown }): string;
  withScope?<T>(callback: (scope: SentryScopeLike) => T): T;
  /** The span the SDK's own instrumentation opened for this request. */
  getActiveSpan?(): SentrySpanLike | undefined;
  getRootSpan?(span: SentrySpanLike): SentrySpanLike | undefined;
  updateSpanName?(span: SentrySpanLike, name: string): void;
  startInactiveSpan?(options: {
    name: string;
    op?: string;
    /** Send the span as a transaction root rather than a child. */
    forceTransaction?: boolean;
    attributes?: Record<string, unknown>;
  }): SentrySpanLike | undefined;
  flush?(timeout?: number): Promise<boolean>;
}

export interface SentryPluginOptions {
  dsn?: string;
  /**
   * Browser project DSN. Reported through the client `error` hook for the
   * errors Farm.js catches on the client (for example hydration failures).
   * Window errors and unhandled rejections are left to Sentry's own
   * handlers, so they are reported once; those that happen before the SDK
   * finished loading are reported through the hook. Must be provided
   * explicitly — never reuse the server DSN: a browser DSN is public by
   * design, a server DSN is a secret. Without it no browser code is
   * registered and `@sentry/browser` stays out of the browser bundle.
   */
  browserDsn?: string;
  /**
   * Defaults to `sentryOptions.environment`, then `SENTRY_ENVIRONMENT`, then
   * the mode Farm.js runs in: `development` or `production`.
   */
  environment?: string;
  release?: string;
  tracesSampleRate?: number;
  /**
   * Error events can carry request headers and user data, so this stays off
   * unless the application opts in, here or with `sentryOptions.sendDefaultPii`.
   */
  sendDefaultPii?: boolean;
  /** Set false to register the hooks but do no reporting. */
  enabled?: boolean;
  /** An SDK module to use instead of importing `@sentry/node`. */
  sdk?: SentrySdkLike;
  /**
   * Flush after every response and after a failed request. Required on hosts
   * that can terminate a process without a shutdown signal, where
   * `runtime.close` never runs.
   */
  flushOnResponse?: boolean;
  flushTimeoutMs?: number;
  /**
   * Extra options merged into `Sentry.init`, for anything this plugin does not
   * model directly such as `debug`, `beforeSend`, `ignoreErrors` or
   * `integrations`. Explicit options above win over keys repeated here, but
   * their defaults do not: `sentryOptions.sendDefaultPii: true` is kept.
   */
  sentryOptions?: Record<string, unknown>;
  /**
   * Emit source maps in the production build. This only generates them, it does
   * not upload anything to Sentry, so stack traces stay minified until the maps
   * are uploaded separately.
   *
   * Farm only uses its fast Oxc minifier while `sourceMap` is false, so
   * turning this on moves minification to Nitro's terser. Install
   * `@rollup/plugin-terser` alongside it, otherwise the build fails with
   * `Cannot find module '@rollup/plugin-terser'`.
   */
  sourceMaps?: boolean;
}

/** Per-request state stored under the `sentry` context key. */
export interface SentryRequestContext {
  span?: SentrySpanLike;
  /** True when the plugin created the span and therefore has to end it. */
  ownsSpan: boolean;
  startedAt: number;
  ended: boolean;
}

const DEFAULT_FLUSH_TIMEOUT_MS = 2_000;

/** Sentry status codes: 1 is ok, 2 is error. */
const SPAN_STATUS_OK = 1;
const SPAN_STATUS_ERROR = 2;

/** Errors reported during the current event-loop turn. */
const recentlyReportedErrors = new WeakSet<object>();

/**
 * Thrown primitives reported during the current event-loop turn.
 *
 * A WeakSet cannot hold a string or a number, so these are tracked separately.
 * The claim is by value rather than identity, so two requests throwing the
 * identical primitive within one turn report once. That is the better trade
 * against reporting every primitive twice, since a value carries no stack and
 * Sentry groups the events together regardless.
 */
const recentlyReportedValues = new Set<unknown>();

/**
 * Returns false when the same error is already being delivered through another
 * Farm error path. The claim expires so reusing an error in a later request is
 * still reported.
 */
export function claimError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    if (recentlyReportedErrors.has(error)) return false;
    recentlyReportedErrors.add(error);
    setTimeout(() => recentlyReportedErrors.delete(error), 0);
    return true;
  }

  if (recentlyReportedValues.has(error)) return false;
  recentlyReportedValues.add(error);
  setTimeout(() => recentlyReportedValues.delete(error), 0);
  return true;
}

const MISSING_SDK_MESSAGE =
  "@farm.js/sentry needs @sentry/node. Install it with `pnpm add @sentry/node`, " +
  "or pass an SDK through the `sdk` option.";

export async function resolveSentrySdk(
  options: SentryPluginOptions,
): Promise<SentrySdkLike | undefined> {
  if (options.sdk) return options.sdk;

  try {
    // The specifier has to be a literal. A variable is invisible to bundlers,
    // so the dependency is never traced into serverless output and the import
    // fails at runtime. That is what happened on Vercel, where the plugin
    // reported a missing SDK even though the package was installed.
    return (await import("@sentry/node")) as unknown as SentrySdkLike;
  } catch {
    return undefined;
  }
}

/**
 * Report loudly when a DSN was configured but no SDK resolved. Silently doing
 * nothing hides a missing or broken install until errors are already lost.
 *
 * This logs rather than throws. It runs during instrumentation, before the
 * application loads, so throwing takes the whole process down. Monitoring must
 * never do that to the application it observes.
 */
export function assertSentrySdk(
  sdk: SentrySdkLike | undefined,
  options: SentryPluginOptions,
): SentrySdkLike | undefined {
  if (sdk) return sdk;
  if (options.dsn) console.error(`[farm:sentry] ${MISSING_SDK_MESSAGE}`);
  return undefined;
}

export async function requireSentrySdk(
  options: SentryPluginOptions,
): Promise<SentrySdkLike | undefined> {
  return assertSentrySdk(await resolveSentrySdk(options), options);
}

/**
 * The SDK to report through, or undefined when there is nothing to report to.
 *
 * Without a `dsn` or an `sdk` there is nothing to initialize, which is the
 * usual state in local development when `SENTRY_DSN` is unset. The only
 * client left is one the application started itself, for example with
 * `Sentry.init` in `src/instrumentation.ts`. Every Sentry SDK keeps its client
 * on the `__SENTRY__` global, so when that is missing no SDK has loaded and
 * the import, which takes hundreds of milliseconds, is skipped.
 */
async function resolveReportingSdk(
  options: SentryPluginOptions,
): Promise<SentrySdkLike | undefined> {
  if (options.sdk || options.dsn) return requireSentrySdk(options);
  if ((globalThis as { __SENTRY__?: unknown }).__SENTRY__ === undefined) return undefined;

  const sdk = await resolveSentrySdk(options);
  return sdk?.getClient?.() ? sdk : undefined;
}

export function buildSentryInitOptions(
  options: SentryPluginOptions,
  context?: Pick<FarmInstrumentationContext, "mode">,
): Record<string, unknown> {
  const explicit: Record<string, unknown> = {
    dsn: options.dsn,
    environment: options.environment,
    release: options.release,
    tracesSampleRate: options.tracesSampleRate,
    sendDefaultPii: options.sendDefaultPii,
  };

  // Drop undefined so a passthrough key is not overwritten by an unset option.
  for (const key of Object.keys(explicit)) {
    if (explicit[key] === undefined) delete explicit[key];
  }

  const init: Record<string, unknown> = { ...options.sentryOptions, ...explicit };

  // Defaults only fill what the application left unset, so `sentryOptions`
  // and the SDK's own `SENTRY_ENVIRONMENT` can still change them.
  if (init.environment === undefined) {
    const environment = globalThis.process?.env?.SENTRY_ENVIRONMENT || context?.mode;
    if (environment) init.environment = environment;
  }
  init.sendDefaultPii ??= false;

  return init;
}

/** The mode a plugin hook runs in, matching the instrumentation `mode`. */
function pluginMode(context: {
  isDev?: boolean;
  isProd?: boolean;
}): Pick<FarmInstrumentationContext, "mode"> | undefined {
  if (context.isDev) return { mode: "development" };
  if (context.isProd) return { mode: "production" };
  return undefined;
}

/** Initialize once. A second `init` would replace a working client. */
export function initSentryOnce(
  sdk: SentrySdkLike,
  options: SentryPluginOptions,
  context?: Pick<FarmInstrumentationContext, "mode">,
): boolean {
  if (!options.dsn) return false;
  if (sdk.getClient?.()) return false;
  sdk.init?.(buildSentryInitOptions(options, context));
  return true;
}

/**
 * True for observability events that carry a reportable error.
 *
 * Farm handles many failures internally rather than letting them reach the
 * plugin's `runtime.error` hook. A page that throws during render becomes a
 * `render.error` event and a 500 response, and the request pipeline never
 * throws, so the event stream is the only place those are visible.
 */
export function isErrorEvent(event: FarmEvent): event is FarmEvent & { error: unknown } {
  if (!("error" in event) || event.error === undefined) return false;
  return event.type === "error" || event.type.endsWith(".error");
}

/** Route hint carried by the error-bearing events, where one is present. */
export function errorEventRoute(event: FarmEvent): string | undefined {
  const route = (event as { route?: unknown }).route;
  return typeof route === "string" ? route : undefined;
}

/**
 * Name spans by route pattern rather than pathname. `/users/[id]` keeps one
 * span name, where `/users/1` and `/users/2` would create one per user.
 */
export function spanNameFor(
  method: string,
  route: { pathname: string; pattern?: string | null } | undefined,
  fallbackPathname: string,
): string {
  return `${method} ${route?.pattern || route?.pathname || fallbackPathname}`;
}

/**
 * Early Sentry initialization for `src/instrumentation.ts`.
 *
 * The Node SDK patches other modules as they load, so it has to run before the
 * rest of the application. A plugin `setup` cannot guarantee that ordering.
 *
 * ```ts
 * // src/instrumentation.ts
 * export const register = registerSentry({ dsn: process.env.SENTRY_DSN });
 * ```
 */
export function registerSentry(
  options: SentryPluginOptions = {},
): (context: FarmInstrumentationContext) => Promise<FarmInstrumentationCleanup> {
  return async function register(context) {
    if (options.enabled === false) return;
    // Node only for now. `@sentry/node` does not run on Workers, which need
    // `@sentry/cloudflare` instead.
    if (context.runtime !== "nodejs") return;

    // Instrumentation runs before the application loads, so anything thrown
    // here stops the process from booting. Losing telemetry is acceptable,
    // taking the application down with it is not.
    try {
      const sdk = await resolveReportingSdk(options);
      if (!sdk) return;

      initSentryOnce(sdk, options, context);

      return () =>
        flushSentrySafely(
          sdk,
          options.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS,
          "[farm:sentry] instrumentation flush failed:",
        );
    } catch (error) {
      console.error("[farm:sentry] failed to initialize, continuing without it:", error);
      return;
    }
  };
}

/**
 * Whether `@sentry/browser` resolves from this package, where the client
 * bundle looks it up. When it does not, Vite replaces the import with a stub
 * that throws, so the build still passes and the client only logs to the
 * visitor's console. Build-time only: `node:module` is imported lazily so the
 * runtime entry never loads it.
 */
export async function isSentryBrowserSdkInstalled(
  resolve?: (id: string) => string,
): Promise<boolean> {
  try {
    if (resolve) {
      resolve("@sentry/browser");
    } else {
      const { createRequire } = await import("node:module");
      createRequire(import.meta.url).resolve("@sentry/browser");
    }
    return true;
  } catch {
    return false;
  }
}

/** Warn the developer at build time when browser reporting cannot work. */
export async function warnIfSentryBrowserSdkMissing(
  resolve?: (id: string) => string,
): Promise<boolean> {
  if (await isSentryBrowserSdkInstalled(resolve)) return false;
  console.warn(
    `[farm:sentry] browserDsn is set, but browser errors will not be reported. ${MISSING_BROWSER_SDK_MESSAGE}`,
  );
  return true;
}

/**
 * Maps Farm's request, render and build lifecycles onto Sentry.
 *
 * Pair with `registerSentry` in `src/instrumentation.ts` when using the Node
 * SDK, so initialization happens before the application loads.
 */
export function sentryPlugin(options: SentryPluginOptions = {}) {
  const enabled = options.enabled !== false;
  const flushTimeoutMs = options.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS;

  /**
   * Browser reporting, registered only when the application opts in with a
   * browser DSN. The hooks are serialized into the generated client entry, so
   * they must be self-contained: they only touch their own parameters and
   * dynamically import the client module with a literal specifier. Setup
   * starts loading the SDK but never waits for the download, so hydration
   * does not wait for it; the error hook awaits the load instead.
   */
  const browserClient:
    | FarmPluginClientConfig<SentryBrowserClientState, SentryBrowserClientPublic>
    | undefined =
    options.browserDsn && enabled
      ? {
          public: resolveSentryBrowserPublicConfig(options),
          async setup({ public: config, isDev, isProd }) {
            const runtime = await import("@farm.js/sentry/client");
            return runtime.startSentryBrowserReporter(
              {
                browserDsn: config.browserDsn,
                environment: config.environment,
                release: config.release,
                sendDefaultPii: config.sendDefaultPii,
              },
              { mode: isDev ? "development" : isProd ? "production" : undefined },
            );
          },
          async error({ state, error, phase, location, navigation }) {
            // Window errors and unhandled rejections are left to Sentry's own
            // handlers once the SDK runs; reporting them here would
            // double-send or lose farm.phase. One that happened while the SDK
            // was still loading reached no Sentry handler, so it is reported
            // here. Read this before waiting for the SDK.
            const beforeSdkReady = !state.enabled;
            if (!beforeSdkReady && (phase === "window" || phase === "unhandled-rejection")) return;
            await state.ready;
            if (!state.enabled) return;
            const runtime = await import("@farm.js/sentry/client");
            runtime.reportSentryBrowserError(
              state,
              { error, phase, location, navigation },
              { beforeSdkReady },
            );
          },
        }
      : undefined;

  return definePlugin({
    name: "farm:sentry",
    // Wrap as much of the request as possible.
    enforce: "pre" as const,

    setup() {
      // No SDK work here. `setup` can run in a build manager and again in a
      // deployed runtime, so it has to stay deterministic.
      return {
        enabled,
        options,
        flushTimeoutMs,
        sdk: options.sdk,
        unsubscribe: undefined as (() => void) | undefined,
      };
    },

    runtime: {
      async start({ state, isDev, isProd }) {
        if (!state.enabled) return;

        try {
          // Without an SDK to report through, the plugin stays inert: no event
          // listener, which would turn on event building framework-wide, and
          // no span per request.
          state.sdk ??= await resolveReportingSdk(state.options);
          // `registerSentry` usually initialized already, and `initSentryOnce`
          // checks for a live client so this does not replace it. Used alone,
          // the plugin passes its mode so development errors are not filed
          // under the SDK's "production" default.
          if (state.sdk) initSentryOnce(state.sdk, state.options, pluginMode({ isDev, isProd }));
        } catch (error) {
          // Server startup must not fail because reporting could not start.
          console.error("[farm:sentry] failed to initialize, continuing without it:", error);
          return;
        }

        if (state.unsubscribe || !state.sdk) return;
        state.unsubscribe = onFarmEvent(
          (event) => {
            if (!isErrorEvent(event)) return;
            if (!claimError(event.error)) return;

            const route = errorEventRoute(event);
            const capture = () => state.sdk?.captureException(event.error);

            if (state.sdk?.withScope) {
              state.sdk.withScope((scope) => {
                scope.setTag("farm.event", event.type);
                if (route) scope.setTag("farm.route", route);
                capture();
              });
              return;
            }

            capture();
          },
          { unfiltered: true },
        );
      },

      context({ request, route, state }) {
        const empty: SentryRequestContext = { ownsSpan: false, startedAt: Date.now(), ended: true };
        if (!state.enabled || !state.sdk) return { sentry: empty };

        const url = new URL(request.url);
        const name = spanNameFor(request.method, route, url.pathname);

        // Prefer the span the SDK's own HTTP instrumentation already opened.
        // It is the active span, so automatic HTTP and database spans nest
        // under it. Creating our own would leave those siblings of the request.
        const active = state.sdk.getActiveSpan?.();
        if (active) {
          const root = state.sdk.getRootSpan?.(active) ?? active;
          state.sdk.updateSpanName?.(root, name);
          if (route?.pattern) root.setAttribute?.("farm.route", route.pattern);
          return { sentry: { span: root, ownsSpan: false, startedAt: Date.now(), ended: false } };
        }

        // No automatic instrumentation attached, so record the request itself.
        // `forceTransaction` is required, an orphan span is never sent.
        const span = state.sdk.startInactiveSpan?.({
          name,
          op: "http.server",
          forceTransaction: true,
          attributes: {
            "http.request.method": request.method,
            "url.path": url.pathname,
            ...(route?.pattern ? { "farm.route": route.pattern } : {}),
          },
        });

        return { sentry: { span, ownsSpan: true, startedAt: Date.now(), ended: false } };
      },

      after({ ctx, response, state, waitUntil }) {
        const sentry = ctx.sentry;
        if (sentry && !sentry.ended) {
          sentry.span?.setStatus?.({
            code: response.status >= 500 ? SPAN_STATUS_ERROR : SPAN_STATUS_OK,
          });
          // Only end a span this plugin created. The SDK owns the lifecycle of
          // its own request span.
          if (sentry.ownsSpan) sentry.span?.end();
          sentry.ended = true;
        }

        flushWithinRequest(state, waitUntil);
      },

      error({ ctx, error, request, route, kind, state, waitUntil }) {
        const sentry = ctx.sentry;
        if (sentry && !sentry.ended) {
          sentry.span?.setStatus?.({ code: SPAN_STATUS_ERROR });
          if (sentry.ownsSpan) sentry.span?.end();
          sentry.ended = true;
        }

        if (!state.enabled || !state.sdk) return;

        // The event stream may already have reported this one.
        if (!claimError(error)) {
          flushWithinRequest(state, waitUntil);
          return;
        }

        const url = new URL(request.url);
        const capture = () => state.sdk?.captureException(error);

        if (state.sdk.withScope) {
          state.sdk.withScope((scope) => {
            scope.setTag("farm.kind", String(kind));
            if (route?.pattern) scope.setTag("farm.route", route.pattern);
            scope.setContext("request", {
              method: request.method,
              path: url.pathname,
            });
            capture();
          });
        } else {
          capture();
        }

        // A failing request never reaches `runtime.after`, so without this the
        // exception is lost on hosts that stop the process straight after.
        flushWithinRequest(state, waitUntil);
      },

      async close({ state }) {
        state.unsubscribe?.();
        state.unsubscribe = undefined;
        if (!state.enabled) return;
        await flushSentrySafely(
          state.sdk,
          state.flushTimeoutMs,
          "[farm:sentry] flush on shutdown failed:",
        );
      },
    },

    build: {
      async before() {
        // Without this the only sign of a missing browser SDK is a console
        // error in each visitor's browser after the app is deployed.
        if (browserClient) await warnIfSentryBrowserSdkMissing();
      },

      configure(buildConfig: Record<string, unknown>, { state }) {
        if (!state.options.sourceMaps) return;
        // Generating maps moves minification from Farm's Oxc pass to
        // Nitro's terser, so the application needs `@rollup/plugin-terser`.
        return { ...buildConfig, sourceMap: true };
      },
    },

    client: browserClient,
  });
}

/** Monitoring failures must never escape into the application lifecycle. */
async function flushSentrySafely(
  sdk: SentrySdkLike | undefined,
  timeoutMs: number,
  failureMessage: string,
): Promise<void> {
  try {
    await sdk?.flush?.(timeoutMs);
  } catch (error) {
    console.error(failureMessage, error);
  }
}

/** Flush inside the request for hosts that may not run `runtime.close`. */
function flushWithinRequest(
  state: {
    enabled: boolean;
    options: SentryPluginOptions;
    flushTimeoutMs: number;
    sdk?: SentrySdkLike;
  },
  waitUntil: (promise: Promise<unknown>) => void,
): void {
  if (!state.enabled || !state.options.flushOnResponse) return;
  if (!state.sdk?.flush) return;
  // The host owns this promise once handed over, and Farm passes it through
  // untouched when the host supplies waitUntil. An unhandled rejection there
  // can terminate the process, so a failed flush has to stay contained.
  waitUntil(flushSentrySafely(state.sdk, state.flushTimeoutMs, "[farm:sentry] flush failed:"));
}
