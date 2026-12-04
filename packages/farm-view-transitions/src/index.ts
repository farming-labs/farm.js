import { definePlugin, type FarmPlugin } from "@farm.js/core/plugin";
import { resolveViewTransitionsOptions } from "./config.js";
import type {
  ResolvedViewTransitionsOptions,
  ViewTransitionsOptions,
  ViewTransitionsRuntime,
} from "./types.js";

export type {
  ResolvedViewTransitionsOptions,
  ViewTransitionsNavigationEvent,
  ViewTransitionsOptions,
  ViewTransitionsRuntime,
} from "./types.js";

/**
 * Animate client navigations with the View Transitions API.
 *
 * Starts a transition on `navigation.loaded`, once the route data is
 * fetched but before the router commits, and waits there until the
 * browser calls the transition's update callback — the old snapshot is
 * taken first, so the page is frozen only during the commit. Completes
 * it on `navigation.resolved`, once the new page is in place. Browsers
 * without `document.startViewTransition` navigate without animating,
 * `prefers-reduced-motion` disables the animation, and routes listed in
 * `exclude` opt out per route. Refreshes never animate, and where core's
 * per-navigation `viewTransition` option (`Link` / `navigateTo`) is on,
 * core owns that navigation's transition and this plugin stands aside.
 */
export function viewTransitions(options: ViewTransitionsOptions = {}) {
  const resolved = resolveViewTransitionsOptions(options);
  const publicConfig: ResolvedViewTransitionsOptions = { ...resolved };
  let plugin: FarmPlugin<
    unknown,
    Record<string, unknown>,
    ViewTransitionsRuntime,
    ResolvedViewTransitionsOptions
  >;

  plugin = definePlugin<
    unknown,
    Record<string, unknown>,
    ViewTransitionsRuntime,
    ResolvedViewTransitionsOptions
  >({
    name: "farm:view-transitions",
    configure(config) {
      if (
        (config.plugins ?? []).filter((candidate) => candidate.name === "farm:view-transitions")
          .length > 1
      ) {
        throw new Error(
          "[farm:view-transitions] Configure view transitions in one viewTransitions() instance",
        );
      }
    },
    client: {
      public: publicConfig,
      async setup({ public: config }) {
        const runtime = await import("@farm.js/view-transitions/client");
        return runtime.startViewTransitionsRuntime(config, window);
      },
      navigation: {
        loaded(event) {
          return event.state.beginForNavigation(event);
        },
        resolved(event) {
          event.state.finishForNavigation(event);
        },
        error(event) {
          event.state.failForNavigation(event);
        },
      },
      close({ state }) {
        state.close();
      },
    },
  });

  return plugin;
}
