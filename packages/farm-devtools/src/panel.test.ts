// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { startPanel } from "./panel.js";

let panel: ReturnType<typeof startPanel> | undefined;
afterEach(() => {
  panel?.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function openPlugins(plugins: unknown[]) {
  window.history.replaceState(null, "", "#plugins");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  window.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      project: { name: "app" },
      counts: {},
      routes: [],
      apiRoutes: [],
      diagnostics: [],
      plugins,
      generatedAt: new Date().toISOString(),
    }),
  });
  const root = document.createElement("div");
  document.body.append(root);
  panel = startPanel(root);
  await vi.waitFor(() => expect(root.querySelector("h2")?.textContent).toBe("Plugins"));
  return root;
}

describe("Plugins view", () => {
  it("escapes names and metadata and groups declared hooks", async () => {
    const root = await openPlugins([
      {
        name: '<img src=x onerror="alert(1)">',
        version: "<script>bad()</script>",
        order: 1,
        enforce: "pre",
        routes: true,
        serverHooks: ["runtime.before"],
        clientHooks: ["client.navigation.rendered"],
      },
    ]);
    expect(root.querySelectorAll(".fd-plugin img, .fd-plugin script")).toHaveLength(0);
    expect(root.querySelector("summary")?.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(root.textContent).toContain("runtime.before");
    expect(root.textContent).toContain("client.navigation.rendered");
    expect(root.textContent).toContain("Declared");
  });
  it("explains an empty plugin manager", async () => {
    const root = await openPlugins([]);
    expect(root.textContent).toContain("No active Farm plugins");
    expect(root.querySelector('[data-count="plugins"]')?.textContent).toBe("0");
  });
});

describe("Live Inspect", () => {
  it("labels stale output, rejects unrelated messages, refreshes the selection, and disposes", async () => {
    await openPlugins([]);
    panel!.dispose();
    document.body.replaceChildren();
    const parent = {} as Window;
    vi.spyOn(window, "parent", "get").mockReturnValue(parent);
    window.history.replaceState(null, "", "#inspect");
    let source = "export const value = 1;";
    window.fetch = vi.fn().mockImplementation(async (url: string) => ({
      ok: true,
      json: async () =>
        url.endsWith("/modules.json")
          ? {
              modules: [{ id: "chosen", path: "src/value.ts", url: "/src/value.ts" }],
              limited: false,
            }
          : url.includes("/module.json?")
            ? { id: "chosen", source, transformed: source, imports: [], importers: [] }
            : {
                project: { name: "app" },
                counts: {},
                routes: [],
                apiRoutes: [],
                diagnostics: [],
                plugins: [],
                generatedAt: new Date().toISOString(),
              },
    }));
    const root = document.createElement("div");
    root.dataset.inspect = "true";
    document.body.append(root);
    panel = startPanel(root);
    await vi.waitFor(() => expect(root.querySelector("pre")?.textContent).toContain("value = 1"));
    const send = (state: string, origin = window.location.origin, sender = parent) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin,
          source: sender,
          data: { type: "farm:devtools:hmr", state },
        }),
      );
    const calls = vi.mocked(window.fetch).mock.calls.length;
    send("pending", "https://untrusted.example");
    send("pending", window.location.origin, {} as Window);
    expect(root.textContent).not.toContain("HMR pending");
    send("pending");
    expect(root.querySelector("[data-module-state]")?.textContent).toContain("Showing previous");
    expect(root.querySelector("pre")?.textContent).toContain("value = 1");
    root.querySelector<HTMLButtonElement>("[data-refresh]")!.click();
    expect(window.fetch).toHaveBeenCalledTimes(calls);
    source = "export const value = 2;";
    send("ready");
    await vi.waitFor(() => expect(root.querySelector("pre")?.textContent).toContain("value = 2"));
    expect(root.querySelector("select")?.value).toBe("chosen");
    expect(root.textContent).not.toContain("Showing previous");
    send("error");
    expect(root.textContent).toContain("HMR failed");
    send("disconnected");
    expect(root.textContent).toContain("Disconnected");
    panel.dispose();
    const finalCalls = vi.mocked(window.fetch).mock.calls.length;
    send("ready");
    expect(window.fetch).toHaveBeenCalledTimes(finalCalls);
  });
});

async function openTraffic(traffic?: unknown) {
  window.history.replaceState(null, "", "#traffic");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  window.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      project: { name: "app" },
      counts: {},
      routes: [],
      apiRoutes: [],
      diagnostics: [],
      plugins: [],
      ...(traffic !== undefined ? { traffic } : {}),
      generatedAt: new Date().toISOString(),
    }),
  });
  const root = document.createElement("div");
  document.body.append(root);
  panel = startPanel(root);
  await vi.waitFor(() => expect(root.querySelector("h2")?.textContent).toBe("Traffic"));
  return root;
}

describe("Traffic view", () => {
  it("explains how to enable traffic classification when disabled", async () => {
    const root = await openTraffic({
      enabled: false,
      counts: { "training-crawler": 0, "search-crawler": 0, agent: 0, unknown: 0 },
      recent: [],
    });
    expect(root.textContent).toContain("observability.tracing.classifyTraffic");
  });

  it("keeps the trace ID with its own request after filtering and supports a slow request cutoff", async () => {
    const request = {
      timestamp: "2026-12-20T10:00:00.000Z",
      pathname: "/docs",
      method: "GET",
      status: 200,
      durationMs: 500,
      traffic: { category: "unknown" },
      traceId: "a".repeat(32),
    };
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      const root = await openTraffic({
        enabled: true,
        counts: { unknown: 2 },
        recent: [request, { ...request, traceId: "b".repeat(32), durationMs: 501 }],
      });
      root.querySelector<HTMLButtonElement>("[data-traffic-slow]")!.click();
      expect(root.querySelectorAll(".fd-traffic-row")).toHaveLength(1);
      root.querySelector<HTMLButtonElement>("[data-copy]")!.click();
      expect(writeText).toHaveBeenCalledWith("b".repeat(32));
      expect(root.textContent).toContain("Unclassified");
      root.querySelector<HTMLButtonElement>("[data-traffic-slow]")!.click();
      expect(root.querySelectorAll(".fd-traffic-row")).toHaveLength(2);
    } finally {
      if (original) Object.defineProperty(window.navigator, "clipboard", original);
      else Reflect.deleteProperty(window.navigator, "clipboard");
    }
  });

  it("isolates crawler requests by exact page, name and status under a shared route", async () => {
    const hit = {
      timestamp: "2026-12-20T10:00:00.000Z",
      method: "GET",
      pathname: "/products/42",
      route: "/products/:id",
      status: 200,
      durationMs: 42,
      traffic: { category: "training-crawler", agent: "GPTBot" },
    };
    const root = await openTraffic({
      enabled: true,
      counts: { "training-crawler": 3, "search-crawler": 1, agent: 1, search: 1, crawler: 1 },
      recent: [
        hit,
        { ...hit, status: 503 },
        { ...hit, pathname: "/products/420" },
        { ...hit, traffic: { category: "search-crawler", agent: "OAI-SearchBot" } },
        { ...hit, traffic: { category: "agent", agent: "ChatGPT-User" } },
        { ...hit, traffic: { category: "search", agent: "Googlebot" } },
        { ...hit, pathname: '/<script>"', traffic: { category: "crawler" } },
      ],
    });
    const click = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click();
    const rows = () => root.querySelectorAll(".fd-traffic-row");
    click('[data-traffic-view="crawlers"]');
    expect(rows()).toHaveLength(5);
    expect(root.querySelectorAll(".fd-crawl-row")).toHaveLength(4);
    expect(root.querySelector(".fd-crawl-row")?.textContent).toMatch(
      /GPTBotTraining crawler\s*2\s*1/,
    );
    expect(root.querySelector(".fd-crawl-row script")).toBeNull();
    expect(root.querySelector(".fd-crawl-report")?.textContent).toContain("Unnamed crawler");
    click('[data-crawl-path="/products/42"]');
    expect(rows()).toHaveLength(3);
    click('[data-crawl-client="GPTBot"]');
    expect(rows()).toHaveLength(2);
    click("[data-traffic-errors]");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain("503");
    click("[data-traffic-clear]");
    expect(rows()).toHaveLength(5);
    click('[data-crawl-path="/products/42"][data-crawl-client="GPTBot"]');
    expect(rows()).toHaveLength(2);
    click('[data-traffic-view="all"]');
    expect(rows()).toHaveLength(7);
  });

  it("combines a named client, route and failed status, explains the match and clears all filters", async () => {
    const request = {
      timestamp: "2026-12-20T10:00:00.000Z",
      method: "GET",
      pathname: "/products/42",
      route: "/products/:id",
      status: 503,
      durationMs: 240,
      client: "curl",
      traffic: { category: "script" },
    };
    const root = await openTraffic({
      enabled: true,
      counts: { script: 4 },
      recent: [
        request,
        { ...request, status: 200 },
        { ...request, client: "HTTPie" },
        { ...request, route: "/other" },
      ],
    });
    const click = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click();
    click('[data-traffic-client="curl"]');
    click('[data-traffic-route="/products/:id"]');
    click("[data-traffic-errors]");
    const rows = root.querySelectorAll(".fd-traffic-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("503");
    expect(rows[0]?.textContent).toContain("curl");
    click(".fd-traffic-row summary");
    expect(root.querySelector(".fd-traffic-row[open]")?.textContent).toContain("/products/42");
    click("[data-traffic-clear]");
    expect(root.querySelectorAll(".fd-traffic-row")).toHaveLength(4);
  });

  it("renders counts, escapes values, and filters by category and query", async () => {
    const root = await openTraffic({
      enabled: true,
      counts: { "training-crawler": 1, "search-crawler": 1, agent: 1, script: 2 },
      recent: [
        {
          timestamp: "2026-12-20T10:00:00.000Z",
          method: "GET",
          pathname: "/docs",
          route: "/docs/:slug",
          status: 200,
          durationMs: 12,
          traffic: { category: "training-crawler", agent: "GPTBot" },
        },
        {
          timestamp: "2026-12-20T10:00:01.000Z",
          method: "GET",
          pathname: "/pricing",
          status: 200,
          durationMs: 8,
          traffic: { category: "agent", agent: "ChatGPT-User" },
        },
        {
          timestamp: "2026-12-20T10:00:02.000Z",
          method: "GET",
          pathname: "/<script>alert(1)</script>",
          status: 200,
          durationMs: 5,
          traffic: { category: "script" },
        },
      ],
    });
    expect(root.querySelectorAll(".fd-traffic-row script")).toHaveLength(0);
    expect(root.querySelectorAll(".fd-traffic-row")).toHaveLength(3);
    expect(root.querySelector('[data-count="traffic"]')?.textContent).toBe("3");
    expect(root.textContent).toContain("GPTBot");
    expect(root.textContent).toContain("ChatGPT-User");
    expect(root.querySelector(".fd-stat-value")?.textContent).toBe("5");
    expect(root.textContent).not.toContain("Human");
    root.querySelector<HTMLButtonElement>('[data-traffic-category="script"]')!.click();
    expect(root.querySelectorAll(".fd-traffic-row")).toHaveLength(1);
    expect(root.querySelector(".fd-traffic-row")?.textContent).toContain("Script");

    root.querySelector<HTMLButtonElement>('[data-traffic-category="agent"]')!.click();
    expect(root.querySelectorAll(".fd-traffic-row")).toHaveLength(1);
    expect(root.querySelector(".fd-traffic-row")?.textContent).toContain("ChatGPT-User");

    root.querySelector<HTMLButtonElement>('[data-traffic-category="all"]')!.click();
    const filter = root.querySelector<HTMLInputElement>("[data-filter]")!;
    filter.value = "gptbot";
    filter.dispatchEvent(new Event("input"));
    expect(root.querySelectorAll(".fd-traffic-row")).toHaveLength(1);
    expect(root.querySelector(".fd-traffic-row")?.textContent).toContain("/docs/:slug");
  });
});
