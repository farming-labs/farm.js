/**
 * Entries through the real client plugin manager: the web-vitals plugin
 * registered with `FarmClientPluginManager`, fed by a fake
 * `PerformanceObserver`, driven through push / refresh / back-forward
 * navigations, a bfcache entry, and a hidden page.
 *
 * The manager passes `location` as the URL when the observer callback runs,
 * and jsdom never changes its URL, so every entry arrives with pathname
 * "/". Attribution must come from entry time and the navigation sessions —
 * which is exactly what these tests prove.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClientPluginManager } from "../../../packages/farm/src/client/plugin.js";
import { webVitals } from "./index.js";

interface FakeObserverInstance {
  type: string;
  options: unknown;
  callback: (list: { getEntries: () => PerformanceEntry[] }) => void;
}

const instances: FakeObserverInstance[] = [];

class FakePerformanceObserver {
  static supportedEntryTypes = [
    "navigation",
    "paint",
    "largest-contentful-paint",
    "layout-shift",
    "event",
  ];

  private readonly callback: (list: { getEntries: () => PerformanceEntry[] }) => void;

  constructor(callback: (list: { getEntries: () => PerformanceEntry[] }) => void) {
    this.callback = callback;
  }

  observe(options: PerformanceObserverInit): void {
    instances.push({ type: options.type as string, options, callback: this.callback });
  }

  disconnect(): void {}
}

function emit(type: string, entries: PerformanceEntry[]): void {
  for (const instance of instances.filter((candidate) => candidate.type === type)) {
    instance.callback({ getEntries: () => entries });
  }
}

function lcp(startTime: number): PerformanceEntry {
  return { entryType: "largest-contentful-paint", startTime } as unknown as PerformanceEntry;
}

function shift(value: number, startTime: number): PerformanceEntry {
  return {
    entryType: "layout-shift",
    value,
    hadRecentInput: false,
    startTime,
  } as unknown as PerformanceEntry;
}

function interaction(duration: number, startTime: number): PerformanceEntry {
  return {
    entryType: "event",
    duration,
    interactionId: 7,
    startTime,
  } as unknown as PerformanceEntry;
}

function navigationEntry(responseStart: number, startTime = 0): PerformanceEntry {
  return {
    entryType: "navigation",
    responseStart,
    startTime,
  } as unknown as PerformanceEntry;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function dispatchPageHide(persisted: boolean): void {
  const event = new Event("pagehide") as Event & { persisted?: boolean };
  Object.defineProperty(event, "persisted", { value: persisted, configurable: true });
  window.dispatchEvent(event);
}

function setVisibilityHidden(): void {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

interface BeaconCall {
  url: string;
  body: Record<string, unknown>;
}

describe("web vitals through the real client plugin manager", () => {
  const beacons: BeaconCall[] = [];
  let manager: ReturnType<typeof createClientPluginManager> | undefined;
  let originalSendBeacon: unknown;

  beforeEach(async () => {
    instances.length = 0;
    beacons.length = 0;
    (globalThis as unknown as Record<string, unknown>).PerformanceObserver =
      FakePerformanceObserver;
    originalSendBeacon = Object.getOwnPropertyDescriptor(window.navigator, "sendBeacon");
    Object.defineProperty(window.navigator, "sendBeacon", {
      configurable: true,
      value: (url: string, body: string) => {
        beacons.push({ url, body: JSON.parse(body) as Record<string, unknown> });
        return true;
      },
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 1;
    });

    const plugin = webVitals({ endpoint: "/api/vitals" });
    manager = createClientPluginManager(
      [
        {
          name: "farm:web-vitals",
          definition: plugin.client as never,
          public: plugin.client?.public,
        },
      ],
      {
        router: { async navigate() {}, async prefetch() {} },
        isDev: false,
        window,
      },
    );
    await manager.start();
    await tick();
  });

  afterEach(async () => {
    await manager?.close("manual");
    manager = undefined;
    delete (globalThis as unknown as Record<string, unknown>).PerformanceObserver;
    if (originalSendBeacon) {
      Object.defineProperty(window.navigator, "sendBeacon", originalSendBeacon);
    } else {
      delete (window.navigator as unknown as Record<string, unknown>).sendBeacon;
    }
    delete (document as unknown as Record<string, unknown>).visibilityState;
    vi.restoreAllMocks();
  });

  async function navigate(input: {
    from?: string;
    to: string;
    action: "push" | "replace" | "pop";
  }) {
    const session = await manager!.beginNavigation(input);
    await manager!.markNavigationLoaded(session);
    await manager!.resolveNavigation(session);
    await manager!.scheduleNavigationRendered(session);
    await tick();
    return session;
  }

  it("observes event entries with a 40 ms duration threshold", () => {
    const eventObserver = instances.find((instance) => instance.type === "event");
    expect(eventObserver?.options).toEqual({
      type: "event",
      buffered: true,
      durationThreshold: 40,
    });
    expect(instances.map((instance) => instance.type).sort()).toEqual([
      "event",
      "largest-contentful-paint",
      "layout-shift",
      "navigation",
      "paint",
    ]);
  });

  it("reports the first page and flushes on a push navigation", async () => {
    emit("navigation", [navigationEntry(120)]);
    emit("largest-contentful-paint", [lcp(900)]);
    emit("layout-shift", [shift(0.05, 500)]);
    emit("event", [interaction(80, 700)]);
    await tick();

    await navigate({ from: "/", to: "/about", action: "push" });

    expect(beacons).toHaveLength(1);
    expect(beacons[0].url).toBe("/api/vitals");
    expect(beacons[0].body).toEqual({
      route: "/",
      pageViewId: expect.any(String),
      lcp: 900,
      cls: 0.05,
      inp: 80,
      ttfb: 120,
      collectedAt: expect.any(Number),
    });
  });

  it("attributes late entries by time and keeps LCP/TTFB on the first page", async () => {
    emit("navigation", [navigationEntry(120)]);
    emit("largest-contentful-paint", [lcp(900)]);
    await tick();

    const session = await navigate({ from: "/", to: "/about", action: "push" });
    const startedAt = session.startedAt;
    const lateStart = Math.max(0, startedAt - 5);

    // A late LCP entry from / (before the navigation started) still belongs
    // to /, even though the callback runs with the new location.
    emit("largest-contentful-paint", [lcp(lateStart)]);
    emit("layout-shift", [shift(0.03, startedAt + 100)]);
    await tick();
    // The shift on /about flushes the late / batch.
    expect(beacons).toHaveLength(2);
    expect(beacons[0].body).toEqual(expect.objectContaining({ route: "/", lcp: 900, ttfb: 120 }));
    // One page view, two reports: the late entry folds into the same
    // cumulative values under the same page-view id, so the second report
    // replaces the first — LCP is the latest paint seen, never rewound by
    // the late entry. /about gets its own id below.
    expect(beacons[1].body).toEqual(
      expect.objectContaining({
        route: "/",
        pageViewId: beacons[0].body.pageViewId,
        lcp: Math.max(900, lateStart),
        ttfb: 120,
      }),
    );

    await navigate({ from: "/about", to: "/", action: "pop" });
    expect(beacons).toHaveLength(3);
    expect(beacons[2].body).toEqual({
      route: "/about",
      pageViewId: expect.any(String),
      cls: 0.03,
      collectedAt: expect.any(Number),
    });
    expect(beacons[2].body.pageViewId).not.toBe(beacons[0].body.pageViewId);
  });

  it("does not split a page view on router.refresh()", async () => {
    await navigate({ from: "/", to: "/about", action: "push" });
    emit("layout-shift", [shift(0.04, performance.now() + 100)]);
    await tick();

    // What router.refresh() does: re-render the same URL as a replace
    // navigation. It must not flush the /about batch.
    await navigate({ from: "/about", to: "/about", action: "replace" });
    expect(beacons).toHaveLength(0);

    emit("layout-shift", [shift(0.02, performance.now() + 200)]);
    await tick();
    await navigate({ from: "/about", to: "/", action: "pop" });

    expect(beacons).toHaveLength(1);
    expect(beacons[0].body).toEqual(expect.objectContaining({ route: "/about", cls: 0.06 }));
  });

  it("flushes per route on back/forward (pop) navigations", async () => {
    await navigate({ from: "/", to: "/about", action: "push" });
    emit("layout-shift", [shift(0.04, performance.now() + 100)]);
    await tick();

    await navigate({ from: "/about", to: "/", action: "pop" });
    expect(beacons).toHaveLength(1);
    expect(beacons[0].body).toEqual(expect.objectContaining({ route: "/about", cls: 0.04 }));

    emit("layout-shift", [shift(0.01, performance.now() + 100)]);
    await tick();
    await manager!.close("manual");
    expect(beacons).toHaveLength(2);
    expect(beacons[1].body).toEqual(expect.objectContaining({ route: "/", cls: 0.01 }));
  });

  it("flushes when the page hides but keeps plugins alive entering the bfcache", async () => {
    emit("navigation", [navigationEntry(120)]);
    emit("largest-contentful-paint", [lcp(900)]);
    await tick();

    // Entering the back/forward cache: the manager never calls close(), so
    // without the visibility flush the report would be lost.
    dispatchPageHide(true);
    await tick();
    expect(beacons).toHaveLength(0);

    // The page is still alive: a later entry still lands in the batch.
    emit("layout-shift", [shift(0.02, performance.now() + 100)]);
    await tick();
    setVisibilityHidden();
    await tick();

    expect(beacons).toHaveLength(1);
    expect(beacons[0].body).toEqual(
      expect.objectContaining({ route: "/", lcp: 900, ttfb: 120, cls: 0.02 }),
    );
  });

  it("flushes when the page becomes hidden without any navigation", async () => {
    emit("navigation", [navigationEntry(90)]);
    await tick();

    setVisibilityHidden();
    await tick();

    expect(beacons).toHaveLength(1);
    expect(beacons[0].body).toEqual(expect.objectContaining({ route: "/", ttfb: 90 }));
  });
});
