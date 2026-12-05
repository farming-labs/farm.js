/** Options for the `webVitals()` server plugin. Only JSON-safe values travel
 * to the browser (see `packages/farm/src/client-plugin-build.ts`), so the
 * server plugin carries the beacon endpoint only. For an `onReport` callback,
 * register the collector from the app client entry instead — see
 * `webVitalsClient()` in `@farm.js/web-vitals/client`. */
export interface WebVitalsOptions {
  /** Endpoint receiving batched reports via `navigator.sendBeacon`. Required:
   * with no endpoint `webVitals()` registers no client hooks, so core
   * installs no performance observers and nothing is collected. */
  endpoint?: string;
}

/** Options for the client-side collector (see `@farm.js/web-vitals/client`).
 * This runs in the app's own client bundle, so a callback is fine here. */
export interface WebVitalsClientOptions {
  endpoint?: string;
  /** Called with each flushed per-route batch. Takes precedence over the
   * beacon endpoint when both are given. */
  onReport?: (report: WebVitalsReport) => void;
}

/** The JSON-safe subset of the options that crosses into the browser. */
export interface ResolvedWebVitalsOptions {
  endpoint?: string;
}

/** One flushed batch of web vitals for a single route. Values are
 * milliseconds except `cls`, which is the unitless layout-shift sum.
 * A metric is absent when no entry for it arrived before the flush. */
export interface WebVitalsReport {
  /** The route pathname the batch was collected for. */
  route: string;
  /** Id of the page view this batch belongs to: stable across every report
   * for the same view, new for every navigation (including back/forward to
   * a route seen before). Values are cumulative for the view, so a later
   * report with the same id replaces an earlier one — a backend keys on
   * this id and keeps the latest report. */
  pageViewId: string;
  /** Latest largest-contentful-paint `startTime` on the first-loaded page.
   * Content painted after a client navigation is not the page's LCP. */
  lcp?: number;
  /** Largest 5-second session-window sum of `layout-shift` values with
   * `hadRecentInput === false` (shifts more than 1 s apart start a new
   * window). */
  cls?: number;
  /** Longest interaction latency: per interaction the longest `event`-entry
   * duration among entries with an `interactionId`, then the longest across
   * interactions. */
  inp?: number;
  /** `responseStart - startTime` of the initial navigation entry. */
  ttfb?: number;
  /** `Date.now()` at flush time. */
  collectedAt: number;
}

/** The browser runtime created by `createWebVitalsCollector`. */
export interface WebVitalsCollector {
  record(entry: PerformanceEntry, location: { pathname: string }): void;
  /**
   * Called from the plugin's `navigation.before` hook. Starts a new route
   * segment and flushes the batch for the route being left — unless the
   * navigation stays on the same pathname (`router.refresh()`), which keeps
   * the current page view. The flush reports the view's values so far
   * without resetting them; a later report for the same `pageViewId`
   * replaces it.
   */
  navigationBefore(event: {
    from?: { pathname: string } | null;
    to: { pathname: string };
    startedAt: number;
  }): void;
  flush(): void;
  /** Flushes the batch and detaches the `visibilitychange` listener. */
  close(): void;
}
