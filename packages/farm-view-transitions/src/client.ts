"use client";

import { stripFarmLocaleFromPathname } from "@farm.js/core/i18n";
import { isRouteExcluded, prefersReducedMotion, supportsViewTransitions } from "./policy.js";
import type {
  ResolvedViewTransitionsOptions,
  ViewTransitionDocument,
  ViewTransitionsNavigationEvent,
  ViewTransitionsRuntime,
} from "./types.js";

/**
 * Start the browser runtime for view transitions.
 *
 * - `navigation.loaded`: the route data is fetched but the router has not
 *   committed yet. When the browser supports the View Transitions API, the
 *   user has not asked for reduced motion, and the destination is not
 *   excluded, the runtime calls `document.startViewTransition` with an
 *   update callback that stays pending, and WAITS until the browser calls
 *   that callback — the old snapshot is taken first, and only then does
 *   the router swap the DOM. Starting any earlier (in
 *   `navigation.before`) freezes the page for the whole route-data fetch:
 *   the browser suppresses rendering until the update callback settles,
 *   progress bars and `useNavigation()` UI cannot paint, Chromium aborts
 *   after about 4 seconds, and on cache hits the router can swap the DOM
 *   before the browser captures the old page, so nothing animates.
 * - `navigation.resolved`: the new page is in place. The runtime resolves
 *   the update callback of the transition started for the same
 *   navigation, so the browser captures the new page and animates.
 * - `navigation.error`, or the navigation's `signal` aborting: the
 *   pending update callback is released, as `@farm.js/progress` releases
 *   its bar — a hash link clicked mid-navigation, or a superseding
 *   navigation, must never leave a callback pending.
 *
 * Refreshes (`router.refresh()` and the refresh after a server action)
 * never animate: the page would cross-fade into itself. Where core's
 * per-navigation `viewTransition` option (`Link` / `navigateTo`) is on,
 * core already wraps the commit in a transition, so the plugin stands
 * aside instead of starting a second one.
 *
 * A navigation that starts while a transition is still pending releases
 * the pending update callback first: the browser skips the superseded
 * transition, and its callback must never hang. Unsupported browsers,
 * reduced motion, and excluded routes navigate exactly as they do
 * without the plugin. Every browser call is try/catch-wrapped and every
 * transition promise gets a rejection handler: a skipped transition
 * rejects its promises, and none of that may break or noisily fail a
 * navigation. The `navigation.loaded` wait never rejects, so the router
 * can never hang on it.
 */
export function startViewTransitionsRuntime(
  options: ResolvedViewTransitionsOptions,
  runtimeWindow: Window & typeof globalThis = window,
): ViewTransitionsRuntime {
  let closed = false;
  let pending: { navigationId: string; release: () => void } | null = null;

  function releasePending(): void {
    const current = pending;
    pending = null;
    current?.release();
  }

  function beginForNavigation(event: ViewTransitionsNavigationEvent): Promise<void> {
    if (closed) return Promise.resolve();
    // A newer navigation supersedes any transition still waiting for its
    // page: release its update callback so it can never hang.
    releasePending();

    // A refresh re-renders the page on screen; core's per-navigation
    // viewTransition option already owns the transition for its navigation.
    // Neither starts a plugin transition.
    if (event.refresh) return Promise.resolve();
    if (event.viewTransition) return Promise.resolve();

    const doc = runtimeWindow.document as unknown as ViewTransitionDocument | undefined;
    if (!supportsViewTransitions(doc)) return Promise.resolve();
    if (prefersReducedMotion(runtimeWindow)) return Promise.resolve();
    // Without a route from the router, match the path below the base path and locale prefix, as a
    // route pattern is.
    const pathname = options.paths
      ? stripFarmLocaleFromPathname(event.to.pathname, options.paths)
      : event.to.pathname;
    if (isRouteExcluded(options.exclude, pathname, event.route?.pattern, event.route?.params)) {
      return Promise.resolve();
    }

    let releaseUpdate!: () => void;
    const updated = new Promise<void>((resolve) => {
      releaseUpdate = resolve;
    });
    // The browser invokes this callback once the old snapshot is taken;
    // resolving `callbackInvoked` there is what lets the router commit.
    // The transition itself still waits on `updated`, which only the
    // `resolved` / `error` / abort paths release.
    let callbackInvoked!: () => void;
    const invoked = new Promise<void>((resolve) => {
      callbackInvoked = resolve;
    });
    let transition: ReturnType<ViewTransitionDocument["startViewTransition"]>;
    try {
      transition = doc!.startViewTransition(() => {
        callbackInvoked();
        return updated;
      });
    } catch {
      // A throwing startViewTransition must never break the navigation.
      return Promise.resolve();
    }
    pending = { navigationId: event.id, release: releaseUpdate };
    // Skipped or superseded transitions reject these promises; swallow
    // the rejections so they never surface as unhandled.
    transition.updateCallbackDone.catch(() => {});
    transition.ready.catch(() => {});
    transition.finished.catch(() => {});

    // Wait until the browser calls the update callback, the transition is
    // skipped (its promises reject), or the navigation aborts. Every path
    // resolves; this promise never rejects, so `navigation.loaded` can
    // never hang the router.
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      void invoked.then(done);
      // A skip before the callback runs rejects these; resolve the wait
      // so the router commits without animating.
      transition.updateCallbackDone.then(done, done);
      transition.ready.then(undefined, done);
      event.signal.addEventListener(
        "abort",
        () => {
          // The navigation went away before its commit: release the
          // callback this transition is waiting on, then let the router go.
          if (pending?.navigationId === event.id) releasePending();
          done();
        },
        { once: true },
      );
    });
  }

  function finishForNavigation(event: ViewTransitionsNavigationEvent): void {
    if (closed || pending?.navigationId !== event.id) return;
    releasePending();
  }

  function failForNavigation(event: ViewTransitionsNavigationEvent): void {
    if (closed || pending?.navigationId !== event.id) return;
    releasePending();
  }

  return {
    beginForNavigation,
    finishForNavigation,
    failForNavigation,
    close() {
      closed = true;
      releasePending();
    },
  };
}
