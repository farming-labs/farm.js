import { describe, expect, it, vi } from "vitest";
import { createWebVitalsCollector } from "./collector.js";

const NOW = 1_791_000_000_000;

function lcp(startTime: number): PerformanceEntry {
  return { entryType: "largest-contentful-paint", startTime } as unknown as PerformanceEntry;
}

function shift(value: number, startTime: number, hadRecentInput = false): PerformanceEntry {
  return {
    entryType: "layout-shift",
    value,
    hadRecentInput,
    startTime,
  } as unknown as PerformanceEntry;
}

function interaction(duration: number, interactionId = 7, startTime = 0): PerformanceEntry {
  return { entryType: "event", duration, interactionId, startTime } as unknown as PerformanceEntry;
}

function navigation(responseStart: number, startTime = 0): PerformanceEntry {
  return {
    entryType: "navigation",
    responseStart,
    startTime,
  } as unknown as PerformanceEntry;
}

function paint(): PerformanceEntry {
  return { entryType: "paint", startTime: 100 } as unknown as PerformanceEntry;
}

/** A fake document for the `visibilitychange` listener. */
function fakeDocument() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    visibilityState: "visible",
    listeners,
    addEventListener(type: string, listener: () => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string) {
      for (const listener of listeners.get(type) ?? []) listener();
    },
  };
}

describe("createWebVitalsCollector", () => {
  it("batches lcp, cls, inp and ttfb per route through onReport", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });
    const home = { pathname: "/" };

    collector.record(navigation(120), home);
    collector.record(lcp(900), home);
    collector.record(lcp(1400), home);
    collector.record(shift(0.05, 100), home);
    collector.record(shift(0.02, 200), home);
    collector.record(shift(0.5, 300, true), home);
    collector.record(interaction(80), home);
    collector.record(interaction(200), home);
    collector.record(paint(), home);
    collector.flush();

    expect(onReport).toHaveBeenCalledOnce();
    expect(onReport).toHaveBeenCalledWith({
      route: "/",
      pageViewId: expect.any(String),
      lcp: 1400,
      cls: 0.07,
      inp: 200,
      ttfb: 120,
      collectedAt: NOW,
    });
  });

  it("reports the largest 5-second session window for CLS, not the sum of all shifts", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });
    const home = { pathname: "/" };

    // The review's example: a feed shifting 0.02 every 10 s for 5 minutes
    // used to report 0.6. Every shift starts a new window (gap > 1 s), so
    // CLS is 0.02.
    for (let i = 0; i < 30; i += 1) {
      collector.record(shift(0.02, i * 10_000), home);
    }
    collector.flush();

    expect(onReport).toHaveBeenCalledOnce();
    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({ route: "/", cls: 0.02 }));
  });

  it("keeps shifts in one window while the gap is under a second and the span under five", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });
    const home = { pathname: "/" };

    collector.record(shift(0.05, 100), home);
    collector.record(shift(0.02, 500), home);
    // 6.5 s after the previous shift: a new window, CLS stays 0.07.
    collector.record(shift(0.03, 7000), home);
    collector.record(shift(0.04, 7500), home);
    collector.flush();

    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({ route: "/", cls: 0.07 }));
  });

  it("takes INP per interaction, not the longest single event entry", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });
    const home = { pathname: "/" };

    collector.record(interaction(80, 7, 100), home);
    collector.record(interaction(50, 9, 200), home);
    collector.record(interaction(120, 7, 300), home);
    collector.record(interaction(500, 0, 400), home);
    collector.flush();

    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({ route: "/", inp: 120 }));
  });

  it("attributes entries by when they happened, not by location at callback time", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(lcp(900), { pathname: "/" });
    // The navigation to /b starts at t=1000. The callback still runs with
    // the old location, but the late LCP entry (t=950) belongs to /.
    collector.navigationBefore({
      from: { pathname: "/" },
      to: { pathname: "/b" },
      startedAt: 1000,
    });
    collector.record(lcp(950), { pathname: "/b" });
    collector.record(shift(0.03, 1500), { pathname: "/b" });
    collector.flush();

    expect(onReport).toHaveBeenCalledTimes(3);
    expect(onReport).toHaveBeenNthCalledWith(1, expect.objectContaining({ route: "/", lcp: 900 }));
    expect(onReport).toHaveBeenNthCalledWith(2, expect.objectContaining({ route: "/", lcp: 950 }));
    expect(onReport).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ route: "/b", cls: 0.03 }),
    );
    // The /b batch holds no LCP: LCP is reported only for the first-loaded page.
    expect(onReport.mock.calls[2][0]).not.toHaveProperty("lcp");
    // The two / reports are one page view: the second replaces the first
    // with cumulative values, under the same id. /b is a new page view.
    const firstViewId = (onReport.mock.calls[0][0] as { pageViewId: string }).pageViewId;
    expect(onReport.mock.calls[1][0]).toHaveProperty("pageViewId", firstViewId);
    expect(onReport.mock.calls[2][0]).not.toHaveProperty("pageViewId", firstViewId);
  });

  it("keeps one page-view id across hidden flushes and accumulates values", () => {
    const documentTarget = fakeDocument();
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: documentTarget as never,
    });
    const home = { pathname: "/" };

    collector.record(lcp(700), home);
    documentTarget.visibilityState = "hidden";
    documentTarget.dispatch("visibilitychange");
    expect(onReport).toHaveBeenCalledOnce();

    // The tab comes back and more shifts arrive: same page view, same id,
    // values cumulative — the hidden flush did not split the view.
    documentTarget.visibilityState = "visible";
    collector.record(shift(0.05, 100), home);
    collector.record(shift(0.02, 200), home);
    collector.flush();

    expect(onReport).toHaveBeenCalledTimes(2);
    const firstViewId = (onReport.mock.calls[0][0] as { pageViewId: string }).pageViewId;
    expect(onReport).toHaveBeenNthCalledWith(2, {
      route: "/",
      pageViewId: firstViewId,
      lcp: 700,
      cls: 0.07,
      collectedAt: NOW,
    });
  });

  it("does not open a second batch when the click's event entry lands after navigation.before", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(lcp(800), { pathname: "/" });
    collector.record(interaction(80, 7, 100), { pathname: "/" });
    // The click starts the navigation: navigation.before flushes / ...
    collector.navigationBefore({
      from: { pathname: "/" },
      to: { pathname: "/b" },
      startedAt: 1000,
    });
    // ... then the click's event entry arrives, timestamped before the
    // navigation started, so it still belongs to /.
    collector.record(interaction(120, 7, 900), { pathname: "/b" });
    collector.record(shift(0.05, 1500), { pathname: "/b" });
    collector.flush();

    expect(onReport).toHaveBeenCalledTimes(3);
    const firstViewId = (onReport.mock.calls[0][0] as { pageViewId: string }).pageViewId;
    // One page view, two reports: the second replaces the first, with the
    // click's interaction folded into the same cumulative values.
    expect(onReport).toHaveBeenNthCalledWith(1, {
      route: "/",
      pageViewId: firstViewId,
      lcp: 800,
      inp: 80,
      collectedAt: NOW,
    });
    expect(onReport).toHaveBeenNthCalledWith(2, {
      route: "/",
      pageViewId: firstViewId,
      lcp: 800,
      inp: 120,
      collectedAt: NOW,
    });
    // The /b batch is a new page view with its own id.
    expect(onReport).toHaveBeenNthCalledWith(3, {
      route: "/b",
      pageViewId: expect.any(String),
      cls: 0.05,
      collectedAt: NOW,
    });
    expect(onReport.mock.calls[2][0]).not.toHaveProperty("pageViewId", firstViewId);
  });

  it("does not let a late entry rewind LCP", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(lcp(900), { pathname: "/" });
    collector.navigationBefore({
      from: { pathname: "/" },
      to: { pathname: "/b" },
      startedAt: 1000,
    });
    // A late LCP entry for an earlier paint: the report already sent lcp
    // 900, and a later report for the same view must not lose it.
    collector.record(lcp(800), { pathname: "/b" });
    collector.record(shift(0.03, 1500), { pathname: "/b" });
    collector.flush();

    expect(onReport).toHaveBeenCalledTimes(3);
    expect(onReport).toHaveBeenNthCalledWith(2, expect.objectContaining({ route: "/", lcp: 900 }));
  });

  it("does not re-send a report with no new data", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(lcp(700), { pathname: "/" });
    collector.flush();
    collector.flush();
    collector.close();

    expect(onReport).toHaveBeenCalledOnce();
  });

  it("reports LCP and TTFB only for the first-loaded page", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(navigation(120), { pathname: "/" });
    collector.record(lcp(900), { pathname: "/" });
    collector.navigationBefore({
      from: { pathname: "/" },
      to: { pathname: "/b" },
      startedAt: 1000,
    });
    collector.record(navigation(90, 1100), { pathname: "/b" });
    collector.record(lcp(1300), { pathname: "/b" });
    collector.record(shift(0.04, 1400), { pathname: "/b" });
    collector.flush();

    expect(onReport).toHaveBeenCalledTimes(2);
    expect(onReport).toHaveBeenNthCalledWith(1, {
      route: "/",
      pageViewId: expect.any(String),
      lcp: 900,
      ttfb: 120,
      collectedAt: NOW,
    });
    expect(onReport).toHaveBeenNthCalledWith(2, {
      route: "/b",
      pageViewId: expect.any(String),
      cls: 0.04,
      collectedAt: NOW,
    });
  });

  it("does not split a page view on router.refresh()", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(lcp(800), { pathname: "/" });
    // refresh() re-renders the same pathname: same page view.
    collector.navigationBefore({ from: { pathname: "/" }, to: { pathname: "/" }, startedAt: 1000 });
    collector.record(lcp(900), { pathname: "/" });
    collector.flush();

    expect(onReport).toHaveBeenCalledOnce();
    expect(onReport).toHaveBeenCalledWith({
      route: "/",
      pageViewId: expect.any(String),
      lcp: 900,
      collectedAt: NOW,
    });
  });

  it("flushes the previous route when a navigation leaves it", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(lcp(800), { pathname: "/a" });
    collector.navigationBefore({
      from: { pathname: "/a" },
      to: { pathname: "/b" },
      startedAt: 900,
    });
    collector.record(shift(0.05, 1000), { pathname: "/b" });
    collector.flush();

    expect(onReport).toHaveBeenCalledTimes(2);
    expect(onReport).toHaveBeenNthCalledWith(1, {
      route: "/a",
      pageViewId: expect.any(String),
      lcp: 800,
      collectedAt: NOW,
    });
    expect(onReport).toHaveBeenNthCalledWith(2, {
      route: "/b",
      pageViewId: expect.any(String),
      cls: 0.05,
      collectedAt: NOW,
    });
  });

  it("emits nothing when no metric arrived before the flush", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(paint(), { pathname: "/" });
    collector.record(shift(0.5, 100, true), { pathname: "/" });
    collector.record(interaction(50, 0), { pathname: "/" });
    collector.record(navigation(0), { pathname: "/" });
    collector.flush();

    expect(onReport).not.toHaveBeenCalled();
  });

  it("flushes when the page becomes hidden", () => {
    const documentTarget = fakeDocument();
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: documentTarget as never,
    });

    collector.record(lcp(700), { pathname: "/" });
    documentTarget.dispatch("visibilitychange");
    expect(onReport).not.toHaveBeenCalled();

    documentTarget.visibilityState = "hidden";
    documentTarget.dispatch("visibilitychange");
    expect(onReport).toHaveBeenCalledOnce();
    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({ route: "/", lcp: 700 }));
  });

  it("detaches the visibility listener on close", () => {
    const documentTarget = fakeDocument();
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: documentTarget as never,
    });

    collector.close();
    collector.record(lcp(700), { pathname: "/" });
    documentTarget.visibilityState = "hidden";
    documentTarget.dispatch("visibilitychange");

    expect(onReport).not.toHaveBeenCalled();
    expect(documentTarget.listeners.get("visibilitychange")?.size).toBe(0);
  });

  it("falls back to sendBeacon with the endpoint when no onReport is given", () => {
    const beacon = vi.fn().mockReturnValue(true);
    const collector = createWebVitalsCollector({
      endpoint: "/api/vitals",
      beacon,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(lcp(700), { pathname: "/pricing" });
    collector.flush();

    expect(beacon).toHaveBeenCalledOnce();
    const [url, body] = beacon.mock.calls[0];
    expect(url).toBe("/api/vitals");
    expect(JSON.parse(body)).toEqual({
      route: "/pricing",
      pageViewId: expect.any(String),
      lcp: 700,
      collectedAt: NOW,
    });
  });

  it("prefers onReport over the beacon endpoint", () => {
    const onReport = vi.fn();
    const beacon = vi.fn().mockReturnValue(true);
    const collector = createWebVitalsCollector({
      endpoint: "/api/vitals",
      onReport,
      beacon,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(lcp(700), { pathname: "/" });
    collector.flush();

    expect(onReport).toHaveBeenCalledOnce();
    expect(beacon).not.toHaveBeenCalled();
  });

  it("drops the batch silently with no sink configured", () => {
    const collector = createWebVitalsCollector({ now: () => NOW, visibilityTarget: null });

    expect(() => {
      collector.record(lcp(700), { pathname: "/" });
      collector.flush();
    }).not.toThrow();
  });

  it("flushes on close", () => {
    const onReport = vi.fn();
    const collector = createWebVitalsCollector({
      onReport,
      now: () => NOW,
      visibilityTarget: null,
    });

    collector.record(navigation(90), { pathname: "/" });
    collector.close();

    expect(onReport).toHaveBeenCalledWith({
      route: "/",
      pageViewId: expect.any(String),
      ttfb: 90,
      collectedAt: NOW,
    });
  });

  it("does not let a throwing beacon break the app", () => {
    const beacon = vi.fn().mockImplementation(() => {
      throw new Error("beacon down");
    });
    const collector = createWebVitalsCollector({
      endpoint: "/api/vitals",
      beacon,
      now: () => NOW,
      visibilityTarget: null,
    });

    expect(() => {
      collector.record(lcp(700), { pathname: "/" });
      collector.flush();
    }).not.toThrow();
  });
});
