"use client";

import { createFarmRouteAnnouncer } from "./route-announcer";
import type { FarmRuntimeErrorOverlay } from "./runtime-error-overlay";

type MaybePromise<T> = T | Promise<T>;

export type FarmClientPluginEnforce = "pre" | "post";
export type FarmClientNavigationAction = "push" | "replace" | "pop";
export type FarmClientHydrationMode = "hydrate" | "render";

export interface FarmClientLocation {
  href: string;
  pathname: string;
  search: string;
  hash: string;
}

export interface FarmClientPluginRouter {
  navigate(href: string, options?: Record<string, unknown>): MaybePromise<void>;
  /** Re-render the current URL from fresh server data without replacing the document shell. */
  refresh?(options?: Record<string, unknown>): MaybePromise<void>;
  prefetch?(href: string): MaybePromise<void>;
  /** Prefetch an anchor's href once it nears the viewport, through the router's shared queue. */
  observeForPrefetch?(element: HTMLAnchorElement): void;
  /** Stop watching an anchor passed to `observeForPrefetch`. */
  unobserveForPrefetch?(element: HTMLAnchorElement): void;
  clearCache?(): void;
  getNavigationState?(): unknown;
}

export interface FarmClientPluginMetadata {
  name: string;
  version?: string;
}

export interface FarmClientPluginSetupEvent<TPublic = undefined> {
  plugin: FarmClientPluginMetadata;
  public: Readonly<TPublic>;
  router: FarmClientPluginRouter;
  isDev: boolean;
  isProd: boolean;
  deploymentId?: string;
}

export interface FarmClientPluginStateEvent<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientPluginSetupEvent<TPublic> {
  state: TState;
}

export interface FarmClientHydrationSession {
  container: Element;
  location: FarmClientLocation;
  mode: FarmClientHydrationMode;
  startedAt: number;
}

export interface FarmClientHydrationEvent<TState = unknown, TPublic = undefined>
  extends FarmClientPluginStateEvent<TState, TPublic>, FarmClientHydrationSession {}

export interface FarmClientHydrationCompleteEvent<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientHydrationEvent<TState, TPublic> {
  durationMs: number;
  recovered: boolean;
}

export interface FarmClientNavigationSession {
  id: string;
  from: FarmClientLocation | null;
  to: FarmClientLocation;
  action: FarmClientNavigationAction;
  signal: AbortSignal;
  startedAt: number;
  route?: {
    pattern?: string | null;
    params?: Record<string, string>;
  };
  /**
   * A refresh of the page on screen (`router.refresh()`, or the refresh
   * after a server action): the URL does not change, only its data is
   * re-fetched. Plugins that animate page changes (view transitions) skip
   * these; the page animating into itself is never what the user asked for.
   */
  refresh?: boolean;
  /**
   * The per-navigation view-transition mode the navigation was started
   * with (`Link` / `navigateTo` `viewTransition`): core already wraps the
   * commit in `document.startViewTransition` for these, so a plugin must
   * not start a second transition for the same navigation.
   */
  viewTransition?: boolean | "auto";
}

export interface FarmClientNavigationEvent<TState = unknown, TPublic = undefined>
  extends FarmClientPluginStateEvent<TState, TPublic>, FarmClientNavigationSession {}

export interface FarmClientNavigationLoadedEvent<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientNavigationEvent<TState, TPublic> {
  durationMs: number;
  data?: unknown;
}

export interface FarmClientNavigationResolvedEvent<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientNavigationEvent<TState, TPublic> {
  durationMs: number;
}

export interface FarmClientNavigationErrorEvent<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientNavigationResolvedEvent<TState, TPublic> {
  error: unknown;
}

export type FarmClientPluginErrorPhase =
  | "setup"
  | "hydration"
  | "navigation"
  | "window"
  | "unhandled-rejection"
  | "performance"
  | `plugin:${string}`
  | (string & {});

export interface FarmClientPluginErrorEvent<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientPluginStateEvent<TState, TPublic> {
  error: unknown;
  phase: FarmClientPluginErrorPhase;
  location: FarmClientLocation;
  navigation?: FarmClientNavigationSession;
}

export interface FarmClientPerformanceEvent<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientPluginStateEvent<TState, TPublic> {
  entry: PerformanceEntry;
  location: FarmClientLocation;
}

export interface FarmClientPluginCloseEvent<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientPluginStateEvent<TState, TPublic> {
  reason: "pagehide" | "hmr" | "manual" | (string & {});
}

export interface FarmClientPlugin<TState = unknown, TPublic = undefined> {
  setup?(event: FarmClientPluginSetupEvent<TPublic>): MaybePromise<TState>;
  hydration?: {
    before?(event: FarmClientHydrationEvent<TState, TPublic>): MaybePromise<void>;
    after?(event: FarmClientHydrationCompleteEvent<TState, TPublic>): MaybePromise<void>;
  };
  navigation?: {
    before?(event: FarmClientNavigationEvent<TState, TPublic>): MaybePromise<void>;
    loaded?(event: FarmClientNavigationLoadedEvent<TState, TPublic>): MaybePromise<void>;
    resolved?(event: FarmClientNavigationResolvedEvent<TState, TPublic>): MaybePromise<void>;
    rendered?(event: FarmClientNavigationResolvedEvent<TState, TPublic>): MaybePromise<void>;
    error?(event: FarmClientNavigationErrorEvent<TState, TPublic>): MaybePromise<void>;
  };
  error?(event: FarmClientPluginErrorEvent<TState, TPublic>): MaybePromise<void>;
  performance?(event: FarmClientPerformanceEvent<TState, TPublic>): MaybePromise<void>;
  close?(event: FarmClientPluginCloseEvent<TState, TPublic>): MaybePromise<void>;
}

export interface FarmClientPluginRegistration<TPublic = undefined> {
  name: string;
  version?: string;
  enforce?: FarmClientPluginEnforce;
  definition: FarmClientPlugin<any, TPublic>;
  public?: TPublic;
}

/**
 * Define the lifecycle for an application's auto-discovered `src/client.ts`
 * entry. The identity helper preserves state inference while keeping the
 * module entirely in the browser bundle.
 */
export function defineClient<TState = unknown, TPublic = undefined>(
  definition: FarmClientPlugin<TState, TPublic>,
): FarmClientPlugin<TState, TPublic> {
  return definition;
}

export interface FarmClientPluginManagerOptions {
  router: FarmClientPluginRouter;
  isDev?: boolean;
  isProd?: boolean;
  deploymentId?: string;
  window?: Window;
  /**
   * Whether a rendered navigation is announced to screen readers. Defaults to `true`. An entry
   * that announces its own navigations passes `false`, so each one is announced once.
   */
  announceRoutes?: boolean;
}

interface FarmClientPluginInstance {
  registration: FarmClientPluginRegistration<any>;
  plugin: FarmClientPlugin<any, any>;
  state: unknown;
}

const PERFORMANCE_ENTRY_TYPES = [
  "navigation",
  "paint",
  "largest-contentful-paint",
  "layout-shift",
  "event",
];

export class FarmClientPluginManager {
  private readonly registrations: FarmClientPluginRegistration[];
  private readonly options: FarmClientPluginManagerOptions;
  private readonly instances: FarmClientPluginInstance[] = [];
  private readonly performanceObservers: PerformanceObserver[] = [];
  private startPromise?: Promise<void>;
  private closePromise?: Promise<void>;
  private currentNavigation?: {
    controller: AbortController;
    session: FarmClientNavigationSession;
  };
  private navigationSequence = 0;
  private starting = false;
  private started = false;
  private closed = false;
  private readonly reportedErrors = new WeakSet<object>();
  private runtimeErrorOverlay?: FarmRuntimeErrorOverlay;
  private readonly announceRoute: () => void;

  private readonly handleWindowError = (event: ErrorEvent) => {
    const error = event.error ?? new Error(event.message || "Unknown browser error");
    void this.reportError(error, "window", undefined, this.getLocation(), event);
  };

  private readonly handleUnhandledRejection = (event: PromiseRejectionEvent) => {
    void this.reportError(
      event.reason,
      "unhandled-rejection",
      undefined,
      this.getLocation(),
      event,
    );
  };

  private readonly handlePageHide = (event: PageTransitionEvent) => {
    // A persisted pagehide means the page is entering the back/forward cache and
    // may be restored. close() is terminal — start() refuses to run again once
    // closed — so tearing down here would hand the restored page dead scripts,
    // PWA, and observability plugins with nothing able to revive them.
    if (event.persisted) return;
    void this.close("pagehide");
  };

  constructor(
    registrations: readonly FarmClientPluginRegistration[],
    options: FarmClientPluginManagerOptions,
  ) {
    this.registrations = sortRegistrations(registrations);
    this.options = {
      ...options,
      isDev: options.isDev ?? false,
      isProd: options.isProd ?? !options.isDev,
      window: options.window ?? (typeof window !== "undefined" ? window : undefined),
    };
    this.announceRoute =
      options.announceRoutes === false ? () => {} : createFarmRouteAnnouncer(this.options.window);
  }

  start(): Promise<void> {
    if (this.startPromise) return this.startPromise;

    this.startPromise = Promise.resolve().then(() => this.startInternal());
    return this.startPromise;
  }

  async beginHydration(input: {
    container: Element;
    mode: FarmClientHydrationMode;
  }): Promise<FarmClientHydrationSession> {
    await this.start();
    const session: FarmClientHydrationSession = {
      ...input,
      location: this.getLocation(),
      startedAt: now(),
    };

    await this.runHook("hydration.before", (instance) =>
      instance.plugin.hydration?.before?.({
        ...this.createStateEvent(instance),
        ...session,
      }),
    );

    return session;
  }

  async completeHydration(
    session: FarmClientHydrationSession,
    options: { recovered?: boolean } = {},
  ): Promise<void> {
    await this.runHook("hydration.after", (instance) =>
      instance.plugin.hydration?.after?.({
        ...this.createStateEvent(instance),
        ...session,
        durationMs: now() - session.startedAt,
        recovered: options.recovered ?? false,
      }),
    );
  }

  async failHydration(session: FarmClientHydrationSession, error: unknown): Promise<void> {
    await this.reportError(error, "hydration", undefined, session.location);
  }

  async beginNavigation(input: {
    from?: string | URL | FarmClientLocation | null;
    to: string | URL | FarmClientLocation;
    action: FarmClientNavigationAction;
    route?: FarmClientNavigationSession["route"];
    refresh?: boolean;
    viewTransition?: boolean | "auto";
  }): Promise<FarmClientNavigationSession> {
    await this.start();
    this.currentNavigation?.controller.abort("superseded");

    const controller = new AbortController();
    const session: FarmClientNavigationSession = {
      id: `navigation:${++this.navigationSequence}`,
      from:
        input.from === null
          ? null
          : toClientLocation(input.from ?? this.getLocation().href, this.getBaseUrl()),
      to: toClientLocation(input.to, this.getBaseUrl()),
      action: input.action,
      signal: controller.signal,
      startedAt: now(),
      route: input.route,
      refresh: input.refresh,
      viewTransition: input.viewTransition,
    };

    this.currentNavigation = { controller, session };
    await this.runHook("navigation.before", (instance) =>
      instance.plugin.navigation?.before?.({
        ...this.createStateEvent(instance),
        ...session,
      }),
    );

    return session;
  }

  async markNavigationLoaded(session: FarmClientNavigationSession, data?: unknown): Promise<void> {
    if (session.signal.aborted) return;
    await this.runHook("navigation.loaded", (instance) =>
      instance.plugin.navigation?.loaded?.({
        ...this.createStateEvent(instance),
        ...session,
        data,
        durationMs: now() - session.startedAt,
      }),
    );
  }

  cancelNavigation(session?: FarmClientNavigationSession, reason: unknown = "canceled"): void {
    const current = this.currentNavigation;
    if (!current || (session && current.session !== session)) return;
    current.controller.abort(reason);
    this.currentNavigation = undefined;
  }

  async resolveNavigation(session: FarmClientNavigationSession): Promise<void> {
    if (session.signal.aborted) return;
    await this.runHook("navigation.resolved", (instance) =>
      instance.plugin.navigation?.resolved?.({
        ...this.createStateEvent(instance),
        ...session,
        durationMs: now() - session.startedAt,
      }),
    );
  }

  scheduleNavigationRendered(session: FarmClientNavigationSession): Promise<void> {
    if (session.signal.aborted) return Promise.resolve();
    const clientWindow = this.options.window;
    const schedule = clientWindow?.requestAnimationFrame
      ? (callback: () => void) =>
          clientWindow.requestAnimationFrame(() => clientWindow.requestAnimationFrame(callback))
      : (callback: () => void) => setTimeout(callback, 0);

    return new Promise((resolve) => {
      schedule(() => {
        if (session.signal.aborted || this.closed) {
          resolve();
          return;
        }
        this.announceRoute();
        void this.runHook("navigation.rendered", (instance) =>
          instance.plugin.navigation?.rendered?.({
            ...this.createStateEvent(instance),
            ...session,
            durationMs: now() - session.startedAt,
          }),
        ).finally(() => {
          if (this.currentNavigation?.session === session) {
            this.currentNavigation = undefined;
          }
          resolve();
        });
      });
    });
  }

  async failNavigation(session: FarmClientNavigationSession, error: unknown): Promise<void> {
    if (!session.signal.aborted) {
      await this.runHook("navigation.error", (instance) =>
        instance.plugin.navigation?.error?.({
          ...this.createStateEvent(instance),
          ...session,
          durationMs: now() - session.startedAt,
          error,
        }),
      );
      await this.reportError(error, "navigation", session, session.to);
    }

    if (this.currentNavigation?.session === session) {
      this.currentNavigation = undefined;
    }
  }

  async reportError(
    error: unknown,
    phase: FarmClientPluginErrorPhase,
    navigation?: FarmClientNavigationSession,
    location = this.getLocation(),
    sourceEvent?: Event,
  ): Promise<void> {
    if (this.closed) return;
    if (isObject(error)) {
      if (this.reportedErrors.has(error)) return;
      this.reportedErrors.add(error);
    }

    if (!this.started && !this.starting) await this.start();
    if (this.closed) return;
    await this.runErrorHooks({ error, phase, navigation, location }, undefined, sourceEvent);
  }

  close(reason: FarmClientPluginCloseEvent["reason"] = "manual"): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = this.closeInternal(reason);
    return this.closePromise;
  }

  getPlugins(): readonly FarmClientPluginMetadata[] {
    return this.instances.map(({ registration }) => ({
      name: registration.name,
      version: registration.version,
    }));
  }

  private async startInternal(): Promise<void> {
    if (this.started || this.closed) return;

    // Keep the entire diagnostics graph behind a build-time guard. A static
    // import leaves the overlay and source-map helpers in published bundles,
    // even when every production caller passes isDev: false.
    if (process.env.NODE_ENV !== "production" && this.options.isDev && this.options.window) {
      try {
        const { createFarmRuntimeErrorOverlay } =
          await import("@farm.js/core/internal/client-error-overlay");
        this.runtimeErrorOverlay = createFarmRuntimeErrorOverlay({ window: this.options.window });
      } catch (error) {
        // Diagnostics must not prevent hydration or application error hooks
        // from starting when their development chunk cannot be loaded.
        this.logHookError("farm:runtime-error-overlay", "load", error);
      }
    }

    // Errors reported while diagnostics load must await start(), whereas
    // errors from a plugin's setup hook must not await their own start promise.
    this.starting = true;

    try {
      for (const registration of this.registrations) {
        try {
          const definition = registration.definition;
          if (!definition || typeof definition !== "object") {
            throw new TypeError(
              `Client plugin "${registration.name}" does not define a lifecycle object`,
            );
          }

          const instance: FarmClientPluginInstance = {
            registration,
            plugin: definition,
            state: undefined,
          };
          instance.state = await definition.setup?.(this.createSetupEvent(instance));
          this.instances.push(instance);
        } catch (error) {
          this.logHookError(registration.name, "setup", error);
          await this.runErrorHooks({
            error,
            phase: "setup",
            location: this.getLocation(),
          });
        }
      }

      this.started = true;
      this.installBrowserListeners();
      this.installPerformanceObservers();
    } finally {
      this.starting = false;
    }
  }

  private installBrowserListeners(): void {
    const clientWindow = this.options.window;
    if (!clientWindow) return;

    if (this.runtimeErrorOverlay || this.instances.some(({ plugin }) => plugin.error)) {
      clientWindow.addEventListener("error", this.handleWindowError);
      clientWindow.addEventListener("unhandledrejection", this.handleUnhandledRejection);
    }
    // Not `once`: a persisted pagehide is ignored above, and the page can be
    // restored and then genuinely unloaded later. close() is idempotent, so
    // keeping the listener costs nothing and never disposes twice.
    clientWindow.addEventListener("pagehide", this.handlePageHide);
  }

  private installPerformanceObservers(): void {
    if (!this.instances.some(({ plugin }) => plugin.performance)) return;
    const Observer = typeof PerformanceObserver !== "undefined" ? PerformanceObserver : undefined;
    if (!Observer) return;

    const supported = new Set(Observer.supportedEntryTypes || []);
    for (const type of PERFORMANCE_ENTRY_TYPES) {
      if (!supported.has(type)) continue;
      try {
        const observer = new Observer((list: PerformanceObserverEntryList) => {
          for (const entry of list.getEntries()) {
            void this.runHook("performance", (instance) =>
              instance.plugin.performance?.({
                ...this.createStateEvent(instance),
                entry,
                location: this.getLocation(),
              }),
            );
          }
        });
        // `event` entries default to a 104 ms duration threshold, so the
        // interactions INP measures (anything under 104 ms) are never
        // delivered. 40 ms matches the web-vitals library: short interactions
        // stay visible while the observer still skips sub-frame noise.
        // `durationThreshold` is part of the Event Timing API but is not
        // declared on TypeScript's PerformanceObserverInit yet.
        const options: PerformanceObserverInit & { durationThreshold?: number } =
          type === "event"
            ? { type, buffered: true, durationThreshold: 40 }
            : { type, buffered: true };
        observer.observe(options);
        this.performanceObservers.push(observer);
      } catch (error) {
        void this.reportError(error, "performance");
      }
    }
  }

  private async closeInternal(reason: FarmClientPluginCloseEvent["reason"]): Promise<void> {
    if (this.closed) return;
    if (this.startPromise) await this.startPromise;
    this.closed = true;
    this.currentNavigation?.controller.abort(reason);
    this.currentNavigation = undefined;

    const clientWindow = this.options.window;
    clientWindow?.removeEventListener("error", this.handleWindowError);
    clientWindow?.removeEventListener("unhandledrejection", this.handleUnhandledRejection);
    clientWindow?.removeEventListener("pagehide", this.handlePageHide);
    for (const observer of this.performanceObservers) observer.disconnect();
    this.performanceObservers.length = 0;
    this.runtimeErrorOverlay?.destroy();

    for (const instance of [...this.instances].reverse()) {
      try {
        await instance.plugin.close?.({
          ...this.createStateEvent(instance),
          reason,
        });
      } catch (error) {
        this.logHookError(instance.registration.name, "close", error);
      }
    }
  }

  private async runHook(
    hook: string,
    invoke: (instance: FarmClientPluginInstance) => MaybePromise<void> | undefined,
  ): Promise<void> {
    for (const instance of this.instances) {
      try {
        await invoke(instance);
      } catch (error) {
        this.logHookError(instance.registration.name, hook, error);
        await this.runErrorHooks(
          {
            error,
            phase: `plugin:${hook}`,
            location: this.getLocation(),
          },
          instance,
        );
      }
    }
  }

  private async runErrorHooks(
    event: Pick<FarmClientPluginErrorEvent, "error" | "phase" | "location" | "navigation">,
    excluded?: FarmClientPluginInstance,
    sourceEvent?: Event,
  ): Promise<void> {
    this.runtimeErrorOverlay?.show(event.error, {
      phase: event.phase,
      location: event.location,
      sourceEvent,
    });
    for (const instance of this.instances) {
      if (instance === excluded || !instance.plugin.error) continue;
      try {
        await instance.plugin.error({
          ...this.createStateEvent(instance),
          ...event,
        });
      } catch (error) {
        this.logHookError(instance.registration.name, "error", error);
      }
    }
  }

  private createSetupEvent(
    instance: Pick<FarmClientPluginInstance, "registration">,
  ): FarmClientPluginSetupEvent<any> {
    return {
      plugin: {
        name: instance.registration.name,
        version: instance.registration.version,
      },
      public: readonlyPublicData(instance.registration.public),
      router: this.options.router,
      isDev: Boolean(this.options.isDev),
      isProd: Boolean(this.options.isProd),
      deploymentId: this.options.deploymentId,
    };
  }

  private createStateEvent(
    instance: FarmClientPluginInstance,
  ): FarmClientPluginStateEvent<any, any> {
    return {
      ...this.createSetupEvent(instance),
      state: instance.state,
    };
  }

  private getLocation(): FarmClientLocation {
    const href = this.options.window?.location.href ?? "http://localhost/";
    return toClientLocation(href, href);
  }

  private getBaseUrl(): string {
    return this.options.window?.location.href ?? "http://localhost/";
  }

  private logHookError(name: string, hook: string, error: unknown): void {
    console.error(`[Farm.js] Client plugin "${name}" failed in ${hook}:`, error);
  }
}

export function createClientPluginManager(
  registrations: readonly FarmClientPluginRegistration[],
  options: FarmClientPluginManagerOptions,
): FarmClientPluginManager {
  return new FarmClientPluginManager(registrations, options);
}

function sortRegistrations(
  registrations: readonly FarmClientPluginRegistration[],
): FarmClientPluginRegistration[] {
  const rank = (enforce?: FarmClientPluginEnforce) =>
    enforce === "pre" ? 0 : enforce === "post" ? 2 : 1;
  return registrations
    .map((registration, index) => ({ registration, index }))
    .sort(
      (left, right) =>
        rank(left.registration.enforce) - rank(right.registration.enforce) ||
        left.index - right.index,
    )
    .map(({ registration }) => registration);
}

function toClientLocation(
  input: string | URL | FarmClientLocation,
  base: string,
): FarmClientLocation {
  if (typeof input === "object" && "href" in input && "pathname" in input) {
    return {
      href: input.href,
      pathname: input.pathname,
      search: input.search,
      hash: input.hash,
    };
  }

  const url = new URL(input, base);
  return {
    href: url.href,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
  };
}

function readonlyPublicData<T>(value: T | undefined): Readonly<T> {
  if (value && typeof value === "object") {
    return Object.freeze(value);
  }
  return value as Readonly<T>;
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function isObject(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}
