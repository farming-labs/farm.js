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

/**
 * A fresh id for a page view: unique across page loads, so a backend can
 * replace an earlier report for the same view with a later one. Prefers
 * `crypto.randomUUID()`; the fallback is only for runtimes without it.
 */
function newPageViewId(): string {
  const cryptoObject =
    typeof globalThis !== "undefined"
      ? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
      : undefined;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  return `pv-${Date.now().toString(36)}-${Math.floor(Math.random() * 2 ** 32).toString(36)}`;
}

/** One stretch of the page's life on a single route, keyed by the
 * `performance.now()` clock so entries are attributed by when they happened,
 * not by `location` when the observer callback runs. The first segment is the
 * page the user first loaded.
 *
 * A segment IS a page view: it carries its own `pageViewId` and accumulates
 * its metrics cumulatively. A flush reports the values so far without
 * resetting them, so a later report for the same view replaces the earlier
 * one — a late entry, a hidden-page flush, or the click that starts a
 * navigation never splits the view into unrelated reports. */
interface RouteSegment {
  pathname: string;
  /** `performance.now()` at which the navigation to this route started. */
  start: number;
  /** Stable across every report for this page view; a new navigation to a
   * route (including back/forward to a route seen before) starts a new id. */
  pageViewId: string;
  lcp: number | undefined;
  cls: number | undefined;
  inp: number | undefined;
  ttfb: number | undefined;
  /** A metric arrived since this view was last flushed. A flush only sends
   * when there is something new, so closing after a hidden flush does not
   * re-send the identical report. */
  dirty: boolean;
  // CLS session windows (web-vitals definition): shifts belong to one window
  // while each gap is at most 1 s and the window spans at most 5 s. CLS is
  // the largest window sum, not the sum of every shift on the page.
  clsWindowStart: number;
  clsWindowLast: number;
  clsWindowSum: number;
  // INP per interaction: the latency of one interaction is the longest of its
  // `event` entries; INP is the longest interaction latency.
  interactionLatencies: Map<number, number>;
}

function newSegment(pathname: string, start: number): RouteSegment {
  return {
    pathname,
    start,
    pageViewId: newPageViewId(),
    lcp: undefined,
    cls: undefined,
    inp: undefined,
    ttfb: undefined,
    dirty: false,
    clsWindowStart: Number.NEGATIVE_INFINITY,
    clsWindowLast: Number.NEGATIVE_INFINITY,
    clsWindowSum: 0,
    interactionLatencies: new Map(),
  };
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
 *
 * Every report carries the `pageViewId` of the page view it belongs to, and
 * values are cumulative for that view: a later report for the same id
 * replaces the earlier one (a backend keys on `pageViewId` and keeps the
 * latest). A flush never resets the values — a tab switch, a late entry, or
 * the click that starts a navigation only adds to the same view.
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
  let current: RouteSegment | null = null;

  /** Send the current page view's cumulative report, if it has new data. */
  function flush(): void {
    if (!current || !current.dirty) return;
    const segment = current;
    const report: WebVitalsReport = {
      route: segment.pathname,
      pageViewId: segment.pageViewId,
      ...(segment.lcp !== undefined ? { lcp: segment.lcp } : {}),
      ...(segment.cls !== undefined ? { cls: segment.cls } : {}),
      ...(segment.inp !== undefined ? { inp: segment.inp } : {}),
      ...(segment.ttfb !== undefined ? { ttfb: segment.ttfb } : {}),
      collectedAt: now(),
    };
    // Values stay: the next report for this view is cumulative and replaces
    // this one. Only the dirty flag clears, so a flush with no new data
    // sends nothing.
    segment.dirty = false;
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
      segments.push(newSegment(fallbackPathname, Number.NEGATIVE_INFINITY));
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
    if (segment !== current) {
      // An entry for another view flushes the view being left — but only
      // when it has new data, and its values survive for a late entry that
      // returns to it later.
      flush();
      current = segment;
    }
    const isFirstPage = segment === segments[0];
    switch (entry.entryType) {
      case "largest-contentful-paint": {
        // LCP is a property of the document's initial load; content painted
        // after a client navigation is not the page's LCP. The latest
        // startTime wins, so a late entry for an earlier paint never rewinds
        // the value a previous report already carried.
        if (isFirstPage) {
          segment.lcp = Math.max(segment.lcp ?? 0, entry.startTime);
          segment.dirty = true;
        }
        break;
      }
      case "layout-shift": {
        const shift = entry as LayoutShiftEntry;
        // Shifts right after user input are excluded from CLS by definition.
        if (!shift.hadRecentInput && shift.value > 0) {
          if (
            entry.startTime - segment.clsWindowLast > 1000 ||
            entry.startTime - segment.clsWindowStart > 5000
          ) {
            segment.clsWindowStart = entry.startTime;
            segment.clsWindowSum = 0;
          }
          segment.clsWindowSum += shift.value;
          segment.clsWindowLast = entry.startTime;
          segment.cls = Math.max(segment.cls ?? 0, segment.clsWindowSum);
          segment.dirty = true;
        }
        break;
      }
      case "event": {
        const event = entry as EventEntry;
        if (event.interactionId) {
          const latency = Math.max(
            segment.interactionLatencies.get(event.interactionId) ?? 0,
            event.duration,
          );
          segment.interactionLatencies.set(event.interactionId, latency);
          segment.inp = Math.max(segment.inp ?? 0, latency);
          segment.dirty = true;
        }
        break;
      }
      case "navigation": {
        // TTFB is a property of the document's initial load.
        if (isFirstPage) {
          const navigation = entry as NavigationEntry;
          if (navigation.responseStart > 0) {
            segment.ttfb = navigation.responseStart - navigation.startTime;
            segment.dirty = true;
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
    segments.push(newSegment(event.to.pathname, event.startedAt));
    flush();
  }

  function onVisibilityChange(): void {
    // Core skips close() when the page enters the back/forward cache, so the
    // last batch would be lost if the flush waited for close(). A page that
    // becomes hidden is either being unloaded or entering the cache; either
    // way the batch is due. The values stay, so a tab switch no longer
    // splits the page view: later entries keep accumulating into it.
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
