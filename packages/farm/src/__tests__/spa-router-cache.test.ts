/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPARouter } from "../client/spa-router";
import { createDeferredDataResponse, defer } from "../deferred";

describe("SPA router page-data cache eviction", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ page: null }), {
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("evicts expired entries instead of growing without bound", async () => {
    const router = new SPARouter({ scrollRestoration: false, cacheMaxAge: 30_000 });
    const cache = (router as unknown as { cache: Map<string, unknown> }).cache;

    await router.prefetch("/a");
    await router.prefetch("/b");
    expect(cache.size).toBe(2);

    // Entries past cacheMaxAge are already ignored by reads; a later write
    // must also remove them so an idle-then-active tab does not accumulate
    // one entry per route it ever visited.
    vi.advanceTimersByTime(31_000);
    await router.prefetch("/c");

    expect(cache.size).toBe(1);
    expect([...cache.keys()][0]).toMatch(/^\/c\b/);
  });

  it("keeps entries that are still fresh", async () => {
    const router = new SPARouter({ scrollRestoration: false, cacheMaxAge: 30_000 });
    const cache = (router as unknown as { cache: Map<string, unknown> }).cache;

    await router.prefetch("/a");
    vi.advanceTimersByTime(10_000);
    await router.prefetch("/b");

    expect(cache.size).toBe(2);
  });

  // A fragment leaves out the layouts the page showed when it was requested, so a page that shows
  // others cannot use it.
  it("reuses page data only on a page that shows the same layouts", async () => {
    const show = (...keys: Array<[pattern: string, key?: string]>) => {
      document.body.innerHTML = keys
        .map(
          ([pattern, key]) =>
            `<div data-farm-layout-boundary="true" data-farm-layout-pattern="${pattern}"${key ? ` data-farm-layout-key="${key}"` : ""}></div>`,
        )
        .join("");
    };
    const router = new SPARouter({ scrollRestoration: false, cacheMaxAge: 30_000 });
    const requested = () =>
      vi
        .mocked(fetch)
        .mock.calls.map(([, init]) => new Headers(init?.headers).get("x-farm-layout-chain"));

    show(["/"], ["/teams/[id]", "/teams/1"]);
    await router.prefetch("/teams/1/members");
    await router.prefetch("/teams/1/members");
    show(["/"], ["/teams/[id]", "/teams/2"]);
    await router.prefetch("/teams/1/members");
    show(["/"]);
    await router.prefetch("/teams/1/members");
    expect(requested()).toEqual(['["/","/teams/1"]', '["/","/teams/2"]', '["/"]']);
    document.body.innerHTML = "";
  });

  it("caches a streamed page once it is whole, unless a refresh has newer data", async () => {
    const stores: Array<(title: string) => void> = [];
    const router = new SPARouter({
      scrollRestoration: false,
      streamedPageData: {
        link: () => ({ signal: new AbortController().signal, release() {} }),
        async read(_response, context) {
          const page = (title: string) => ({
            props: {},
            modulePath: "/p.tsx",
            metadata: { title },
          });
          stores.push((title) => context.store(page(title)));
          return page("shell");
        },
      },
    });
    const shown: unknown[] = [];
    router.setNavigationHandler(async (data) => void shown.push(data.metadata?.title));
    vi.mocked(fetch).mockImplementation(async (_url, init) =>
      new Headers(init?.headers).has("F-Stream")
        ? new Response("", { headers: { "F-Flush": "token" } })
        : Response.json({ props: {}, modulePath: "/p.tsx", metadata: { title: "refreshed" } }),
    );

    const open = (path: string) => router.navigate(path, { scroll: false });
    await open("/a");
    stores[0]!("whole");
    await open("/");
    await open("/a");
    expect(shown).toEqual(["shell", "shell", "whole"]);

    await open("/");
    await open("/b");
    await router.refresh();
    stores.at(-1)!("older");
    await open("/");
    await open("/b");
    expect(shown.slice(3)).not.toContain("older");
    router.destroy();
  });

  it("asks for every layout but the document's own on a refresh, and drops older data", async () => {
    document.documentElement.setAttribute("data-farm-document-layouts", '["/"]');
    document.body.innerHTML = `<div data-farm-layout-boundary="true" data-farm-layout-pattern="/shop"></div>`;
    const router = new SPARouter({ scrollRestoration: false, cacheMaxAge: 30_000 });
    const requested = () =>
      vi
        .mocked(fetch)
        .mock.calls.map(([, init]) => new Headers(init?.headers).get("x-farm-layout-chain"));
    const path = window.location.pathname + window.location.search;
    const cache = (router as unknown as { cache: Map<string, unknown> }).cache;
    cache.set(`${path}\nlayouts:["/","/shop"]`, { data: {}, timestamp: Date.now() });
    cache.set(`${path}-other\nlayouts:["/","/shop"]`, { data: {}, timestamp: Date.now() });

    await router.refresh();
    expect(requested()).toEqual(['["/"]']);
    expect([...cache.keys()]).toEqual([
      `${path}-other\nlayouts:["/","/shop"]`,
      `${path}\nlayouts:["/"]`,
    ]);
    document.documentElement.removeAttribute("data-farm-document-layouts");
    document.body.innerHTML = "";
  });

  it("does not cache deferred page data until its stream completes", async () => {
    let resolveValue!: (value: string) => void;
    const pending = new Promise<string>((resolve) => {
      resolveValue = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => createDeferredDataResponse({ page: null, value: defer(pending) })),
    );
    const router = new SPARouter({ scrollRestoration: false, cacheMaxAge: 30_000 });
    const cache = (router as unknown as { cache: Map<string, unknown> }).cache;

    await router.prefetch("/deferred");
    expect(cache.size).toBe(0);

    resolveValue("complete");
    await vi.waitFor(() => expect(cache.size).toBe(1));
  });
});
