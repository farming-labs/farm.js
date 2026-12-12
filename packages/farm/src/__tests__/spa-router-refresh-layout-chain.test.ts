/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPARouter } from "../client/spa-router";

describe("SPA router refresh does not claim shared layouts", () => {
  let seenHeaders: Array<Record<string, string>>;

  beforeEach(() => {
    seenHeaders = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers as HeadersInit).entries()));
        return new Response(JSON.stringify({ page: null }), {
          headers: { "content-type": "application/json" },
        });
      }),
    );
    // A live page with a shared root layout, as the router sees it: the
    // layout boundary is what the layout-chain header reports to the server.
    document.body.innerHTML =
      '<div id="root"><div data-farm-layout-boundary="true" data-farm-layout-pattern="/">' +
      '<nav><a href="/">Home</a></nav><div id="__farm_page__">page</div></div></div>';
    window.history.replaceState(null, "", "/about");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("omits X-Farm-Layout-Chain on refresh so the server returns the layouts", async () => {
    const router = new SPARouter({ scrollRestoration: false });
    await router.refresh();

    expect(seenHeaders.length).toBeGreaterThan(0);
    for (const headers of seenHeaders) {
      expect(headers["x-farm-layout-chain"]).toBeUndefined();
    }
  });

  it("still sends X-Farm-Layout-Chain on a plain navigation", async () => {
    const router = new SPARouter({ scrollRestoration: false });
    await router.navigate("/contact");

    expect(seenHeaders.length).toBeGreaterThan(0);
    // Header names are lowercased by Headers.
    expect(seenHeaders[0]["x-farm-layout-chain"]).toBe('["/"]');
  });
});
