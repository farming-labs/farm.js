import { describe, expect, it, vi } from "vitest";
import { webVitals } from "./index.js";

describe("webVitals Farm plugin", () => {
  it("registers the plugin with the resolved options", () => {
    const plugin = webVitals({ endpoint: "/api/vitals" });

    expect(plugin.name).toBe("farm:web-vitals");
    expect(plugin.client?.public).toEqual({ endpoint: "/api/vitals" });
    expect(JSON.stringify(plugin.client?.public)).not.toContain("function");
  });

  it("registers no client hooks without an endpoint", () => {
    const plugin = webVitals();

    expect(plugin.client).toBeUndefined();
  });

  it("connects performance, navigation and close hooks to the collector", async () => {
    const plugin = webVitals({ endpoint: "/api/vitals" });
    const state = {
      record: vi.fn(),
      navigationBefore: vi.fn(),
      flush: vi.fn(),
      close: vi.fn(),
    };
    const entry = {
      entryType: "largest-contentful-paint",
      startTime: 1200,
    } as unknown as PerformanceEntry;
    const location = { pathname: "/pricing", href: "/pricing", search: "", hash: "" };

    (plugin.client?.performance as Function)?.({ state, entry, location });
    (plugin.client?.navigation?.before as Function)?.({
      state,
      from: location,
      to: { pathname: "/checkout", href: "/checkout", search: "", hash: "" },
      startedAt: 1300,
    });
    (plugin.client?.close as Function)?.({ state });

    expect(state.record).toHaveBeenCalledOnce();
    expect(state.record).toHaveBeenCalledWith(entry, location);
    expect(state.navigationBefore).toHaveBeenCalledOnce();
    expect(state.navigationBefore).toHaveBeenCalledWith({
      from: location,
      to: { pathname: "/checkout", href: "/checkout", search: "", hash: "" },
      startedAt: 1300,
    });
    expect(state.close).toHaveBeenCalledOnce();
  });

  it("creates a collector from the public endpoint in setup", async () => {
    const plugin = webVitals({ endpoint: "/api/vitals" });
    const beacon = vi.fn().mockReturnValue(true);
    const original = Object.getOwnPropertyDescriptor(window.navigator, "sendBeacon");
    Object.defineProperty(window.navigator, "sendBeacon", {
      configurable: true,
      value: beacon,
    });
    try {
      const collector = await (plugin.client?.setup as Function)?.({
        public: { endpoint: "/api/vitals" },
      });
      expect(typeof collector.record).toBe("function");

      collector.record(
        { entryType: "largest-contentful-paint", startTime: 1200 } as unknown as PerformanceEntry,
        { pathname: "/", href: "/", search: "", hash: "" },
      );
      collector.flush();

      expect(beacon).toHaveBeenCalledOnce();
      expect(beacon.mock.calls[0][0]).toBe("/api/vitals");
      expect(JSON.parse(beacon.mock.calls[0][1]).lcp).toBe(1200);
    } finally {
      if (original) Object.defineProperty(window.navigator, "sendBeacon", original);
      else delete (window.navigator as unknown as Record<string, unknown>).sendBeacon;
    }
  });

  it("rejects multiple webVitals plugin instances", () => {
    const first = webVitals();
    const second = webVitals();

    expect(() => first.configure?.({ plugins: [first, second] } as never, {} as never)).toThrow(
      "one webVitals() instance",
    );
  });
});
