/** Options for the `viewTransitions()` server plugin. Only JSON-safe
 * values travel to the browser (see
 * `packages/farm/src/client-plugin-build.ts`). */
export interface ViewTransitionsOptions {
  /** Route patterns that never animate. A pattern is a route pattern in
   * Farm's file-route syntax — literals, `[param]` for one segment,
   * `[...rest]` for the rest of the path, `[[...rest]]` for an optional
   * rest — plus the legacy `:param` and trailing `*` shapes:
   * `"/checkout"`, `"/admin/[section]"`, `"/docs/[...slug]"`, `"/print/*"`.
   * A `*` in the middle of a pattern is exactly one segment, like
   * `[param]`; only a trailing `*` is the rest of the path.
   * Defaults to no exclusions.
   *
   * Patterns match the app-relative path: the base path and any locale
   * prefix are NOT part of the match, so write `"/users/[id]"`, not
   * `"/base/fr/users/[id]"`. A literal such as `"/users/admin"` excludes
   * only that page, not every `/users/[id]` page. */
  exclude?: string[];
}

/** The resolved, frozen options the browser runtime runs with. */
export interface ResolvedViewTransitionsOptions {
  exclude: string[];
  /** Where the app is mounted and how locales prefix its paths, from the app's config: the browser
   * takes them off a pathname before matching `exclude` when the router supplies no route. */
  paths?: {
    basePath: string;
    locales: string[];
    defaultLocale: string;
    routing: "prefix-always" | "prefix-except-default" | "none";
  };
}

/** The browser runtime created by `startViewTransitionsRuntime`. */
export interface ViewTransitionsRuntime {
  /**
   * Start a view transition for the navigation whose data just loaded, and
   * wait until the browser calls the update callback. Called from the
   * plugin's `navigation.loaded` hook: by then the route data is fetched
   * but the router has not committed yet, so the browser captures the old
   * page, calls the callback, and only then does the router swap the DOM.
   * The returned promise resolves as soon as the callback runs — the commit
   * must not wait for the animation — or when the transition is skipped or
   * the navigation aborts, so `navigation.loaded` can never hang the
   * router. Resolves immediately (no transition) where the View Transitions
   * API is unsupported, where the user prefers reduced motion, where the
   * destination route is excluded, where the navigation is a refresh, or
   * where core's per-navigation `viewTransition` option already owns the
   * transition.
   */
  beginForNavigation(event: ViewTransitionsNavigationEvent): Promise<void>;
  /** Complete the transition started for the same navigation: the new
   * page is in place, so the transition's update promise resolves and the
   * browser animates to it. Called from the plugin's
   * `navigation.resolved` hook. */
  finishForNavigation(event: ViewTransitionsNavigationEvent): void;
  /**
   * Release the transition started for the same navigation without
   * completing it. Called from the plugin's `navigation.error` hook, and
   * for any navigation whose `event.signal` aborts, so a failed or
   * cancelled navigation never leaves an update callback pending.
   */
  failForNavigation(event: ViewTransitionsNavigationEvent): void;
  close(): void;
}

/**
 * The smallest navigation shape this runtime needs. The framework's
 * `FarmClientNavigationSession` satisfies it: `route` is the matched
 * route (only the RSC/universal navigation path supplies it), `refresh`
 * marks `router.refresh()` and post-server-action refreshes, and
 * `viewTransition` is core's per-navigation `Link` / `navigateTo` option.
 */
export interface ViewTransitionsNavigationEvent {
  id: string;
  to: { href: string; pathname: string; search: string; hash: string };
  action: "push" | "replace" | "pop";
  signal: AbortSignal;
  route?: { pattern?: string | null; params?: Record<string, string> };
  refresh?: boolean;
  viewTransition?: boolean | "auto";
}

/** The part of the View Transitions API this runtime drives. Declared
 * locally so the runtime does not depend on the DOM lib carrying
 * `document.startViewTransition` yet. */
export interface ViewTransitionHandle {
  updateCallbackDone: Promise<void>;
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition(): void;
}

/** The smallest document surface the runtime needs. A real `Document`
 * satisfies it where the View Transitions API exists. */
export interface ViewTransitionDocument {
  startViewTransition(callback: () => Promise<void>): ViewTransitionHandle;
}
