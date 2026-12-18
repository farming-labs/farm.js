"use client";

import type { FarmClientPlugin } from "@farm.js/core/plugin/client";
import { createWebVitalsCollector } from "./collector.js";
import type { WebVitalsClientOptions, WebVitalsCollector } from "./types.js";

export { createWebVitalsCollector } from "./collector.js";
export type { WebVitalsClientOptions, WebVitalsCollector, WebVitalsReport } from "./types.js";

/**
 * Register the web vitals collector from the app client entry
 * (`src/client.ts`), where a callback can travel because the module is
 * bundled with the app instead of crossing the server-plugin boundary:
 *
 * ```ts
 * // src/client.ts
 * import { defineClient } from "@farm.js/core/client/lifecycle";
 * import { webVitalsClient } from "@farm.js/web-vitals/client";
 *
 * export default defineClient(
 *   webVitalsClient({ onReport: (report) => console.info(report) }),
 * );
 * ```
 *
 * Prefer the `webVitals()` server plugin when only a beacon endpoint is
 * needed; use this only for the `onReport` callback (or when the app already
 * owns a client entry and wants the collector beside its own hooks).
 *
 * With neither an endpoint nor `onReport` the plugin registers no hooks, so
 * core installs no performance observers and nothing is collected.
 */
export function webVitalsClient(
  options: WebVitalsClientOptions = {},
): FarmClientPlugin<WebVitalsCollector> {
  if (!options.endpoint && !options.onReport) {
    return {
      async setup() {
        // No sink: an inert collector with no hooks attached. `visibilityTarget`
        // stays null so even the hidden-page listener is skipped.
        return createWebVitalsCollector({ ...options, visibilityTarget: null });
      },
    };
  }

  return {
    async setup() {
      return createWebVitalsCollector(options);
    },
    performance({ state, entry, location }) {
      state.record(entry, location);
    },
    navigation: {
      before(event) {
        event.state.navigationBefore({
          from: event.from,
          to: event.to,
          startedAt: event.startedAt,
        });
      },
    },
    close({ state }) {
      state.close();
    },
  };
}
