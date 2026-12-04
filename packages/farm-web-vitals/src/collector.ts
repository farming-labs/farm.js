import type { WebVitalsClientOptions, WebVitalsCollector, WebVitalsReport } from "./types.js";

export interface WebVitalsCollectorOptions extends WebVitalsClientOptions {
  /** Test seam for `navigator.sendBeacon`. Defaults to the global
   * `navigator.sendBeacon` when available. */
  beacon?: (url: string, data: string) => boolean;
  /** Test seam for the `collectedAt` timestamp. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * Target for the `visibilitychange` listener that flushes the batch when
   * the page becomes hidden. Defaults to the global `document` when one
   * exists. Pass `null` to attach no listener (a collector that is never
   * fed entries, e.g. a plugin registered with no sink).
   */
  visibilityTarget?: Pick<
    Document,
    "visibilityState" | "addEventListener" | "removeEventListener"
  > | null;
}

interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
}

interface NavigationEntry extends PerformanceEntry {
  responseStart: number;
}

interface EventEntry extends PerformanceEntry {
  interactionId?: number;
}

/** One stretch of the page's life on a single route, keyed by the
 * `performance.now()` clock so entries are attributed by when they happened,
 * not by `location` when the observer callback runs. The first segment is the
 * page the user first loaded. */
interface RouteSegment {
  pathname: string;
  /** `performance.now()` at which the navigation to this route started. */
  start: number;
}

/**
 * Collect web vitals from the entries the core client plugin manager already
 * observes (`navigation`, `paint`, `largest-contentful-paint`, `layout-shift`,
 * `event` — see `FarmClientPluginManager.installPerformanceObservers`) and
 * batch them per route. Creates zero observers of its own.
 *
 * Attribution is by entry time: each entry belongs to the route whose
 * navigation window contains its `startTime`. A batch flushes when a
 * navigation leaves its route, when the page becomes hidden
 * (`visibilitychange` — the manager never calls `close()` when the page
 * enters the back/forward cache), when `flush()` is called, or on `close()`.
 * A `router.refresh()` (same pathname) does not split the page view. The sink
 * is `onReport` when given, else `navigator.sendBeacon` to `endpoint` when
 * both are set; with neither configured the batch is dropped silently —
 * telemetry must never break the app.
 */
export function createWebVitalsCollector(
  options: WebVitalsCollectorOptions = {},
): WebVitalsCollector {
  const { endpoint, onReport } = options;
  const beacon =
    options.beacon ??
    (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function"
      ? navigator.sendBeacon.bind(navigator)
      : undefined);
  const now = options.now ?? Date.now;
  const visibilityTarget =
    options.visibilityTarget === undefined
      ? typeof document !== "undefined"
        ? document
        : undefined
      : options.visibilityTarget;

  const segments: RouteSegment[] = [];
  let route: string | null = null;
  let lcp: number | undefined;
  let cls: number | undefined;
  let inp: number | undefined;
  let ttfb: number | undefined;
  let hasData = false;

  // CLS session windows (web-vitals definition): shifts belong to one window
  // while each gap is at most 1 s and the window spans at most 5 s. CLS is
  // the largest window sum, not the sum of every shift on the page.
  let clsWindowStart = Number.NEGATIVE_INFINITY;
  let clsWindowLast = Number.NEGATIVE_INFINITY;
  let clsWindowSum = 0;

  // INP per interaction: the latency of one interaction is the longest of its
  // `event` entries; INP is the longest interaction latency.
  const interactionLatencies = new Map<number, number>();

  function reset(): void {
    lcp = undefined;
    cls = undefined;
    inp = undefined;
    ttfb = undefined;
    hasData = false;
    clsWindowStart = Number.NEGATIVE_INFINITY;
    clsWindowLast = Number.NEGATIVE_INFINITY;
    clsWindowSum = 0;
    interactionLatencies.clear();
  }

  function flush(): void {
    if (!hasData || route === null) return;
    const report: WebVitalsReport = {
      route,
      ...(lcp !== undefined ? { lcp } : {}),
      ...(cls !== undefined ? { cls } : {}),
      ...(inp !== undefined ? { inp } : {}),
      ...(ttfb !== undefined ? { ttfb } : {}),
      collectedAt: now(),
    };
    reset();
    if (onReport) {
      onReport(report);
      return;
    }
    if (endpoint && beacon) {
      try {
        beacon(endpoint, JSON.stringify(report));
      } catch {
        // A failed beacon must never surface to the app.
      }
    }
  }

  /** Seed the first-loaded page the first time a route is needed. */
  function ensureInitialSegment(fallbackPathname: string): void {
    if (segments.length === 0) {
      segments.push({ pathname: fallbackPathname, start: Number.NEGATIVE_INFINITY });
    }
  }

  /** The route segment an entry belongs to, by when the entry happened. */
  function entrySegment(entry: PerformanceEntry, location: { pathname: string }): RouteSegment {
    ensureInitialSegment(location.pathname);
    let segment = segments[0];
    for (const candidate of segments) {
      if (candidate.start <= entry.startTime) segment = candidate;
      else break;
    }
    return segment;
  }

  function record(entry: PerformanceEntry, location: { pathname: string }): void {
    const segment = entrySegment(entry, location);
    if (route !== segment.pathname) {
      flush();
      route = segment.pathname;
    }
    const isFirstPage = segment === segments[0];
    switch (entry.entryType) {
      case "largest-contentful-paint": {
        // LCP is a property of the document's initial load; content painted
        // after a client navigation is not the page's LCP.
        if (isFirstPage) {
          lcp = entry.startTime;
          hasData = true;
        }
        break;
      }
      case "layout-shift": {
        const shift = entry as LayoutShiftEntry;
        // Shifts right after user input are excluded from CLS by definition.
        if (!shift.hadRecentInput && shift.value > 0) {
          if (entry.startTime - clsWindowLast > 1000 || entry.startTime - clsWindowStart > 5000) {
            clsWindowStart = entry.startTime;
            clsWindowSum = 0;
          }
          clsWindowSum += shift.value;
          clsWindowLast = entry.startTime;
          cls = Math.max(cls ?? 0, clsWindowSum);
          hasData = true;
        }
        break;
      }
      case "event": {
        const event = entry as EventEntry;
        if (event.interactionId) {
          const latency = Math.max(
            interactionLatencies.get(event.interactionId) ?? 0,
            event.duration,
          );
          interactionLatencies.set(event.interactionId, latency);
          inp = Math.max(inp ?? 0, latency);
          hasData = true;
        }
        break;
      }
      case "navigation": {
        // TTFB is a property of the document's initial load.
        if (isFirstPage) {
          const navigation = entry as NavigationEntry;
          if (navigation.responseStart > 0) {
            ttfb = navigation.responseStart - navigation.startTime;
            hasData = true;
          }
        }
        break;
      }
      default:
        break;
    }
  }

  function navigationBefore(event: {
    from?: { pathname: string } | null;
    to: { pathname: string };
    startedAt: number;
  }): void {
    ensureInitialSegment(event.from?.pathname ?? event.to.pathname);
    const last = segments[segments.length - 1];
    // A refresh re-renders the page on screen without leaving it: same
    // pathname, same page view, no split and no flush.
    if (event.to.pathname === last.pathname) return;
    if (event.startedAt <= last.start) return;
    segments.push({ pathname: event.to.pathname, start: event.startedAt });
    flush();
  }

  function onVisibilityChange(): void {
    // Core skips close() when the page enters the back/forward cache, so the
    // last batch would be lost if the flush waited for close(). A page that
    // becomes hidden is either being unloaded or entering the cache; either
    // way the batch is due.
    if (visibilityTarget && visibilityTarget.visibilityState === "hidden") {
      flush();
    }
  }

  if (visibilityTarget) {
    visibilityTarget.addEventListener("visibilitychange", onVisibilityChange);
  }

  return {
    record,
    navigationBefore,
    flush,
    close(): void {
      if (visibilityTarget) {
        visibilityTarget.removeEventListener("visibilitychange", onVisibilityChange);
      }
      flush();
    },
  };
}
