// @vitest-environment node

import { createRequire } from "node:module";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { _runWithFarmRequestSpan, startFarmDevtoolsTraffic } from "../tracing";
import {
  configureFarmObservability,
  emitFarmEvent,
  getFarmTrafficSummary,
  onFarmEvent,
  resetFarmObservability,
  runWithFarmRequestSpan,
  type FarmEvent,
} from "../observability";

const exporter = new InMemorySpanExporter();
const processor = new SimpleSpanProcessor(exporter);
const sdk = new NodeSDK({ spanProcessors: [processor] });

describe("observability", () => {
  let traffic: ReturnType<typeof startFarmDevtoolsTraffic> | undefined;

  beforeAll(() => {
    sdk.start();
  });

  afterEach(() => {
    traffic?.dispose();
    traffic = undefined;
    resetFarmObservability();
    exporter.reset();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await sdk.shutdown();
  });

  it("emits events to config and runtime handlers", () => {
    const configEvents: FarmEvent[] = [];
    const runtimeEvents: FarmEvent[] = [];

    configureFarmObservability({ onEvent: (event) => configEvents.push(event) });
    const unsubscribe = onFarmEvent((event) => runtimeEvents.push(event));

    emitFarmEvent({ type: "cache.hit", key: "product:1" });
    unsubscribe();
    emitFarmEvent({ type: "cache.miss", key: "product:2" });

    expect(configEvents.map((event) => event.type)).toEqual(["cache.hit", "cache.miss"]);
    expect(runtimeEvents.map((event) => event.type)).toEqual(["cache.hit"]);
  });

  it("shares listeners, filters and trace configuration across source, ESM and CJS entries", async () => {
    const esm = await import(
      /* @vite-ignore */ new URL("../../dist/observability.mjs", import.meta.url).href
    );
    const cjs = createRequire(import.meta.url)("../../dist/observability.cjs");
    const events: FarmEvent[] = [];
    const listener = vi.fn();
    const unfiltered = vi.fn();
    configureFarmObservability({
      tracing: true,
      events: ["mcp.tool.complete"],
      onEvent: (event) => {
        events.push(event);
      },
    });
    const dispose = esm.onFarmEvent(listener);
    cjs.onFarmEvent(unfiltered, { unfiltered: true });
    const input = {
      type: "mcp.tool.complete" as const,
      route: "/api/mcp",
      server: "tools",
      tool: "search",
      outcome: "error" as const,
      durationMs: 1,
    };
    await runWithFarmRequestSpan(new Request("https://farm.test/api/mcp"), () => {
      cjs.emitFarmEvent(input);
      return new Response("ok");
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ ...input, traceId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(unfiltered).toHaveBeenCalledTimes(3);
    await processor.forceFlush();
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].events.find((event) => event.name === input.type)?.attributes).toMatchObject({
      "farm.tool": "search",
      "farm.outcome": "error",
    });
    dispose();
    emitFarmEvent(input);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(2);
    cjs.resetFarmObservability();
    esm.emitFarmEvent(input);
    expect(events).toHaveLength(2);
    expect(unfiltered).toHaveBeenCalledTimes(4);
    await runWithFarmRequestSpan(
      new Request("https://farm.test/after-reset"),
      () => new Response("ok"),
    );
    await processor.forceFlush();
    expect(exporter.getFinishedSpans()).toHaveLength(1);
    const afterReset = vi.fn();
    onFarmEvent(afterReset);
    cjs.emitFarmEvent({ type: "cache.hit", key: "safe" });
    expect(afterReset).toHaveBeenCalledTimes(1);
  });

  it.each([false, { spans: ["render"] }] as const)(
    "does not parse a tracing URL when request spans are disabled: %j",
    async (tracing) => {
      configureFarmObservability({ tracing });
      const request = new Request("https://farm.test/path?x=1");
      const response = new Response("ok", { status: 201 });
      const NativeURL = globalThis.URL;
      const construct = vi.fn((target, args, newTarget) =>
        Reflect.construct(target, args, newTarget),
      );
      vi.stubGlobal("URL", new Proxy(NativeURL, { construct }));
      const onStart = vi.fn(),
        onComplete = vi.fn(),
        onError = vi.fn();
      const result = await _runWithFarmRequestSpan(request, async () => response, {
        onStart,
        onComplete,
        onError,
      });
      expect(result).toBe(response);
      expect(construct).not.toHaveBeenCalled();
      expect(onStart).toHaveBeenCalledOnce();
      expect(onComplete).toHaveBeenCalledWith(201, expect.any(Number));
      expect(onError).not.toHaveBeenCalled();
      const failure = new Error("handler failure");
      await expect(
        _runWithFarmRequestSpan(
          request,
          () => {
            throw failure;
          },
          { onError },
        ),
      ).rejects.toBe(failure);
      expect(onError).toHaveBeenCalledWith(failure, expect.any(Number));
      expect(construct).not.toHaveBeenCalled();
    },
  );

  it("retains request lifecycle events and status resolution when tracing is off", async () => {
    const events: FarmEvent[] = [];
    configureFarmObservability({ tracing: false, onEvent: (event) => events.push(event) });
    const response = new Response("accepted");
    await runWithFarmRequestSpan(new Request("https://farm.test/rewritten?q=1"), () => response, {
      getStatusCode: () => 202,
    });
    expect(events.map(({ type }) => type)).toEqual(["request.start", "request.complete"]);
    expect(events[1]).toMatchObject({ pathname: "/rewritten", status: 200, method: "GET" });
    await runWithFarmRequestSpan(new Request("https://farm.test/adapter"), () => undefined, {
      getStatusCode: () => 202,
    });
    expect(events[3]).toMatchObject({ pathname: "/adapter", status: 202, method: "GET" });
  });

  it("honors ignored paths and fresh request URLs after tracing is re-enabled", async () => {
    configureFarmObservability({ tracing: false });
    await runWithFarmRequestSpan(new Request("https://farm.test/old"), () => new Response("ok"));
    configureFarmObservability({ tracing: { ignorePaths: ["/ignored"] } });
    await Promise.all([
      runWithFarmRequestSpan(
        new Request("https://farm.test/ignored/path"),
        () => new Response("ignored"),
      ),
      runWithFarmRequestSpan(
        new Request("https://one.test:8443/rewritten?q=1"),
        async () => new Response("one"),
      ),
      runWithFarmRequestSpan(new Request("http://two.test/other"), async () => new Response("two")),
    ]);
    await processor.forceFlush();
    const spans = exporter.getFinishedSpans();
    expect(spans.map(({ name }) => name).sort()).toEqual(["GET /other", "GET /rewritten"]);
    expect(spans.find(({ name }) => name === "GET /rewritten")?.attributes).toMatchObject({
      "url.path": "/rewritten",
      "url.scheme": "https",
      "server.address": "one.test",
      "server.port": 8443,
    });
    expect(spans.find(({ name }) => name === "GET /other")?.attributes).toMatchObject({
      "url.path": "/other",
      "url.scheme": "http",
      "server.address": "two.test",
    });
  });

  it("filters events when event types are configured", () => {
    const events: FarmEvent[] = [];

    configureFarmObservability({
      events: ["ppr.shell.cached"],
      onEvent: (event) => events.push(event),
    });

    emitFarmEvent({ type: "cache.hit", key: "ignored" });
    emitFarmEvent({ type: "ppr.shell.cached", route: "/dashboard", key: "ppr:dashboard" });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "ppr.shell.cached",
      route: "/dashboard",
      level: "info",
    });
  });

  it("allows internal subscribers to receive filtered events without changing user delivery", () => {
    const configEvents: FarmEvent[] = [];
    const runtimeEvents: FarmEvent[] = [];
    const unfilteredEvents: FarmEvent[] = [];

    configureFarmObservability({
      events: ["cache.hit"],
      onEvent: (event) => configEvents.push(event),
    });
    onFarmEvent((event) => runtimeEvents.push(event));
    onFarmEvent((event) => unfilteredEvents.push(event), { unfiltered: true });

    emitFarmEvent({ type: "render.error", error: new Error("render failed") });

    expect(configEvents).toEqual([]);
    expect(runtimeEvents).toEqual([]);
    expect(unfilteredEvents.map((event) => event.type)).toEqual(["render.error"]);
  });

  it("writes compact logs when observability logs are enabled", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    configureFarmObservability({ logs: true });
    emitFarmEvent({
      type: "render.complete",
      route: "/dashboard",
      pathname: "/dashboard",
      status: 200,
      durationMs: 12,
    });

    expect(log).toHaveBeenCalledWith(
      "[farm:info] render.complete route=/dashboard pathname=/dashboard status=200 durationMs=12",
    );
  });

  it("logs a digest of cache and PPR shell keys, never the raw key", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    configureFarmObservability({ logs: true });
    const key = 'unstable_cache:["getUser",["alice@example.com"]]';
    emitFarmEvent({ type: "cache.miss", key });
    emitFarmEvent({ type: "ppr.shell.hit", route: "/p", key: "/p?email=bob@example.com" });

    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).not.toMatch(/alice@example\.com|bob@example\.com/);
    expect(lines[0]).toMatch(/^\[farm:debug\] cache\.miss key_hash=[0-9a-f]{8}$/);
    expect(lines[1]).toMatch(/^\[farm:debug\] ppr\.shell\.hit route=\/p key_hash=[0-9a-f]{8}$/);
    // Same key, same digest: events stay correlatable.
    emitFarmEvent({ type: "cache.dedupe", key });
    expect(String(log.mock.calls[2]?.[0])).toContain(lines[0]!.split(" ").pop());
  });

  it("drops the query and fragment from redirect targets", async () => {
    const events: FarmEvent[] = [];
    configureFarmObservability({ tracing: true, onEvent: (event) => events.push(event) });
    await runWithFarmRequestSpan(new Request("https://farm.test/old"), async () => {
      emitFarmEvent({
        type: "route.redirect",
        from: "/old",
        to: "https://farm.test/verify?token=s3cret#t=1",
        status: 307,
      });
      emitFarmEvent({ type: "route.redirect", from: "/a", to: "/login?next=%2Fme", status: 302 });
      return new Response("ok");
    });
    await processor.forceFlush();

    const redirects = events.filter((event) => event.type === "route.redirect");
    expect(redirects.map((event) => (event as { to?: string }).to)).toEqual([
      "https://farm.test/verify",
      "/login",
    ]);
    const exported = exporter
      .getFinishedSpans()
      .flatMap((span) => span.events)
      .filter((event) => event.name === "route.redirect");
    expect(exported.map((event) => event.attributes?.["farm.to"])).toEqual([
      "https://farm.test/verify",
      "/login",
    ]);
    expect(JSON.stringify(exported)).not.toContain("s3cret");
  });

  it("redacts PPR shell keys from exported span events", async () => {
    configureFarmObservability({ tracing: true });
    await runWithFarmRequestSpan(new Request("https://farm.test/p"), async () => {
      emitFarmEvent({ type: "ppr.shell.miss", route: "/p", key: "/p?email=bob@example.com" });
      return new Response("ok");
    });
    await processor.forceFlush();

    const shellEvent = exporter
      .getFinishedSpans()
      .flatMap((span) => span.events)
      .find((event) => event.name === "ppr.shell.miss");
    expect(shellEvent?.attributes).not.toHaveProperty("farm.key");
    expect(typeof shellEvent?.attributes?.["farm.key_hash"]).toBe("string");
  });

  it("creates correlated request and lifecycle spans with propagated trace context", async () => {
    const events: FarmEvent[] = [];
    configureFarmObservability({
      tracing: true,
      onEvent: (event) => events.push(event),
    });
    const traceId = "0af7651916cd43dd8448eb211c80319c";
    const parentSpanId = "b7ad6b7169203331";

    const response = await runWithFarmRequestSpan(
      new Request("https://farm.test/products/42", {
        headers: { traceparent: `00-${traceId}-${parentSpanId}-01` },
      }),
      async () => {
        emitFarmEvent({
          type: "route.matched",
          pathname: "/products/42",
          route: "/products/:id",
          params: { id: "42" },
        });
        emitFarmEvent({
          type: "middleware.complete",
          route: "/products/:id",
          name: "auth",
          durationMs: 4,
        });
        return new Response("ok", { status: 201 });
      },
    );

    expect(response.status).toBe(201);
    await processor.forceFlush();
    const spans = exporter.getFinishedSpans();
    const requestSpan = spans.find((span) => span.name === "GET /products/:id");
    const middlewareSpan = spans.find((span) => span.name === "farm.middleware auth");
    expect(requestSpan).toBeDefined();
    expect(requestSpan?.spanContext().traceId).toBe(traceId);
    expect(requestSpan?.parentSpanContext?.spanId).toBe(parentSpanId);
    expect(requestSpan?.attributes).toMatchObject({
      "http.request.method": "GET",
      "http.response.status_code": 201,
      "http.route": "/products/:id",
      "url.path": "/products/42",
    });
    expect(requestSpan?.events.map((event) => event.name)).toEqual(
      expect.arrayContaining([
        "request.start",
        "route.matched",
        "middleware.complete",
        "request.complete",
      ]),
    );
    expect(middlewareSpan?.parentSpanContext?.spanId).toBe(requestSpan?.spanContext().spanId);
    expect(events.every((event) => event.traceId === traceId)).toBe(true);
    expect(events.every((event) => Boolean(event.spanId))).toBe(true);
  });

  it("marks errors while tracing even when event delivery is filtered", async () => {
    const delivered: FarmEvent[] = [];
    configureFarmObservability({
      tracing: true,
      events: ["cache.hit"],
      onEvent: (event) => delivered.push(event),
    });

    await expect(
      runWithFarmRequestSpan(new Request("https://farm.test/failure"), async () => {
        emitFarmEvent({
          type: "render.error",
          route: "/failure",
          error: new Error("render failed"),
        });
        throw new Error("request failed");
      }),
    ).rejects.toThrow("request failed");

    await processor.forceFlush();
    const requestSpan = exporter.getFinishedSpans().find((span) => span.name === "GET /failure");
    expect(delivered).toEqual([]);
    expect(requestSpan?.status.code).toBe(SpanStatusCode.ERROR);
    expect(requestSpan?.events.map((event) => event.name)).toContain("render.error");
  });

  it("does not fail the request trace for a recovered render error", async () => {
    configureFarmObservability({ tracing: true });

    await runWithFarmRequestSpan(new Request("https://farm.test/recovered"), async () => {
      emitFarmEvent({
        type: "render.error",
        route: "/recovered",
        error: new Error("an error boundary recovered this"),
      });
      return new Response("ok", { status: 200 });
    });

    await processor.forceFlush();
    const span = exporter.getFinishedSpans().find((s) => s.name === "GET /recovered");
    expect(span).toBeDefined();
    // A 200 response must not be reported as a failed trace just because a
    // render error was caught and recovered by an error boundary mid-stream.
    expect(span?.status.code).not.toBe(SpanStatusCode.ERROR);
    // The error is still recorded on the span for visibility.
    expect(span?.events.map((event) => event.name)).toContain("render.error");
    expect(span?.events.map((event) => event.name)).toContain("exception");
  });

  it("creates completed lifecycle spans outside a request context", async () => {
    configureFarmObservability({ tracing: { spans: ["build"] } });

    const event = emitFarmEvent({
      type: "build.complete",
      target: "server",
      durationMs: 12,
    });

    await processor.forceFlush();
    const buildSpan = exporter.getFinishedSpans().find((span) => span.name === "farm.build server");
    expect(buildSpan).toBeDefined();
    expect(event.traceId).toBe(buildSpan?.spanContext().traceId);
    expect(event.spanId).toBe(buildSpan?.spanContext().spanId);
  });

  it("redacts cache keys from exported span events", async () => {
    configureFarmObservability({ tracing: true });
    await runWithFarmRequestSpan(new Request("https://farm.test/u"), async () => {
      emitFarmEvent({
        type: "cache.hit",
        key: 'unstable_cache:["getUser",["alice@example.com"]]',
        tags: [],
        revalidate: false,
        stale: false,
      });
      return new Response("ok");
    });
    await processor.forceFlush();

    const cacheEvent = exporter
      .getFinishedSpans()
      .flatMap((span) => span.events)
      .find((event) => event.name === "cache.hit");
    expect(cacheEvent).toBeDefined();
    // The raw key (which contains the email argument) must never be exported.
    expect(cacheEvent?.attributes).not.toHaveProperty("farm.key");
    expect(JSON.stringify(cacheEvent?.attributes ?? {})).not.toContain("alice@example.com");
    // A stable digest is exported instead so traces stay correlatable.
    expect(typeof cacheEvent?.attributes?.["farm.key_hash"]).toBe("string");
  });

  it("leaves traffic classification off when tracing is enabled without classifyTraffic", async () => {
    traffic = startFarmDevtoolsTraffic();
    configureFarmObservability({ tracing: true });
    await runWithFarmRequestSpan(
      new Request("https://farm.test/docs", { headers: { "user-agent": "GPTBot/1.2" } }),
      () => new Response("ok"),
      traffic.options,
    );
    await processor.forceFlush();

    const span = exporter.getFinishedSpans()[0];
    expect(span?.attributes).not.toHaveProperty("farm.traffic.category");
    expect(span?.attributes).not.toHaveProperty("farm.traffic.agent");
    expect(getFarmTrafficSummary()).toMatchObject({ enabled: false, recent: [] });
    expect(Object.values(getFarmTrafficSummary().counts).every((count) => count === 0)).toBe(true);
  });

  it.each([
    ["MistralAI-User/1.0", {}, "agent", "MistralAI-User"],
    ["Amazonbot/1.0", {}, "crawler", "Amazonbot"],
    ["Googlebot/2.1", {}, "search", undefined],
    ["curl/8.7.1", {}, "script", undefined],
    ["Claude-User (claude-code/2.1.319)", {}, "harness", "Claude Code"],
    ["node", { "mcp-protocol-version": "2025-06-18" }, "harness", "MCP client"],
    ["Chrome/131", { "signature-agent": '"https://chatgpt.com"' }, "agent", "ChatGPT agent"],
    [
      "Mozilla/5.0 (Macintosh) Chrome/131.0",
      { "sec-fetch-site": "none", "sec-fetch-dest": "document" },
      "browser",
      undefined,
    ],
    ["GPTBot/1.2 ClaudeBot/1.0", {}, "unknown", undefined],
    ["unlisted/1.2", {}, "unknown", undefined],
  ] as const)(
    "uses the declared client of %s for request spans",
    async (ua, headers, category, agent) => {
      configureFarmObservability({ tracing: { classifyTraffic: true } });
      const request = new Request("https://farm.test/docs?private=1", {
        headers: { "user-agent": ua, ...headers },
      });
      await runWithFarmRequestSpan(request, () => new Response("ok"));
      await processor.forceFlush();

      const attributes = exporter.getFinishedSpans()[0]!.attributes;
      expect(attributes["farm.traffic.category"]).toBe(category);
      expect(attributes["farm.traffic.agent"]).toBe(agent);
      expect(JSON.stringify(attributes)).not.toContain(ua);
      expect(JSON.stringify(attributes)).not.toContain("private=1");
    },
  );

  it("does not store request paths without a development server even with NODE_ENV unset", async () => {
    vi.stubEnv("NODE_ENV", undefined);
    configureFarmObservability({ tracing: { classifyTraffic: true } });
    await runWithFarmRequestSpan(
      new Request("https://farm.test/no-devtools"),
      () => new Response(),
    );
    expect(getFarmTrafficSummary().recent).toEqual([]);
  });

  it("keeps each development server's requests separate from other traced requests", async () => {
    configureFarmObservability({ tracing: { classifyTraffic: true } });
    const first = startFarmDevtoolsTraffic();
    const second = startFarmDevtoolsTraffic();
    try {
      const respond = () => new Response();
      await Promise.all([
        runWithFarmRequestSpan(new Request("https://farm.test/one"), respond, first.options),
        runWithFarmRequestSpan(new Request("https://farm.test/two"), respond, second.options),
        runWithFarmRequestSpan(new Request("https://farm.test/outside"), respond),
      ]);
      expect(getFarmTrafficSummary().recent).toEqual([]);
      expect(first.summary().recent.map((row) => row.pathname)).toEqual(["/one"]);
      expect(second.summary().recent.map((row) => row.pathname)).toEqual(["/two"]);
      first.dispose();
      expect(getFarmTrafficSummary().recent.map((row) => row.pathname)).toEqual(["/two"]);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it("excludes DevTools URLs without hiding similarly named app routes", async () => {
    configureFarmObservability({ tracing: { classifyTraffic: true } });
    const server = startFarmDevtoolsTraffic();
    try {
      for (const path of [
        "devtools",
        "devtools.json",
        "devtools/assets/panel.js",
        "devtools-demo",
      ]) {
        await runWithFarmRequestSpan(
          new Request("https://farm.test/__farm/" + path),
          () => new Response(),
          server.options,
        );
      }
      expect(getFarmTrafficSummary().recent.map((row) => row.pathname)).toEqual([
        "/__farm/devtools-demo",
      ]);
    } finally {
      server.dispose();
    }
  });

  it("forgets traffic when tracing stops, including requests finishing after restart", async () => {
    traffic = startFarmDevtoolsTraffic();
    const config = { tracing: { classifyTraffic: true } };
    configureFarmObservability(config);
    await runWithFarmRequestSpan(
      new Request("https://farm.test/past"),
      () => new Response(),
      traffic.options,
    );
    expect(getFarmTrafficSummary().recent).toHaveLength(1);
    await runWithFarmRequestSpan(
      new Request("https://farm.test/running"),
      () => {
        configureFarmObservability({ tracing: true });
        expect(getFarmTrafficSummary().enabled).toBe(false);
        expect(getFarmTrafficSummary().recent).toEqual([]);
        configureFarmObservability(config);
        return new Response();
      },
      traffic.options,
    );
    expect(getFarmTrafficSummary().recent).toEqual([]);
    expect(Object.values(getFarmTrafficSummary().counts).every((count) => count === 0)).toBe(true);
  });

  it("does not report active traffic when request spans are disabled", async () => {
    traffic = startFarmDevtoolsTraffic();
    configureFarmObservability({ tracing: { classifyTraffic: true, spans: ["render"] } });
    await runWithFarmRequestSpan(
      new Request("https://farm.test/"),
      () => new Response(),
      traffic.options,
    );
    expect(getFarmTrafficSummary().enabled).toBe(false);
    expect(getFarmTrafficSummary().recent).toEqual([]);
    expect(exporter.getFinishedSpans()).toEqual([]);
  });

  it("tags request spans and records recent requests when classifyTraffic is enabled", async () => {
    traffic = startFarmDevtoolsTraffic();
    configureFarmObservability({ tracing: { classifyTraffic: true, ignorePaths: ["/ignored"] } });
    const cases: Array<[string, string | null, string, string | undefined]> = [
      ["/train", "GPTBot/1.2", "training-crawler", "GPTBot"],
      ["/search", "OAI-SearchBot/1.0", "search-crawler", "OAI-SearchBot"],
      ["/user?secret=1", "ChatGPT-User/1.0", "agent", "ChatGPT-User"],
      ["/home", "Mozilla/5.0 Chrome/131.0.0.0", "unknown", undefined],
      ["/none", null, "unknown", undefined],
    ];
    for (const [pathname, ua] of cases) {
      await runWithFarmRequestSpan(
        new Request(`https://farm.test${pathname}`, {
          headers: ua ? { "user-agent": ua } : {},
        }),
        () => {
          if (pathname === "/user?secret=1") {
            emitFarmEvent({ type: "route.matched", pathname: "/user", route: "/users/:id" });
          }
          return new Response("ok");
        },
        traffic.options,
      );
    }
    // DevTools and ignored paths should not appear in traffic history.
    await runWithFarmRequestSpan(
      new Request("https://farm.test/__farm/devtools.json", {
        headers: { "user-agent": "GPTBot/1.2" },
      }),
      () => new Response("ok"),
      traffic.options,
    );
    await runWithFarmRequestSpan(
      new Request("https://farm.test/ignored/health", {
        headers: { "user-agent": "GPTBot/1.2" },
      }),
      () => new Response("ok"),
      traffic.options,
    );
    await processor.forceFlush();

    const spans = exporter.getFinishedSpans();
    for (const [pathname, , category, agent] of cases) {
      const pathOnly = pathname.split("?")[0]!;
      const span = spans.find((entry) => entry.attributes["url.path"] === pathOnly);
      expect(span?.attributes["farm.traffic.category"]).toBe(category);
      if (agent) {
        expect(span?.attributes["farm.traffic.agent"]).toBe(agent);
      } else {
        expect(span?.attributes).not.toHaveProperty("farm.traffic.agent");
      }
      expect(span?.attributes).not.toHaveProperty("user_agent.original");
    }

    const summary = getFarmTrafficSummary();
    expect(summary.enabled).toBe(true);
    expect(summary.counts).toMatchObject({
      "training-crawler": 1,
      "search-crawler": 1,
      agent: 1,
      unknown: 2,
    });
    expect(Object.values(summary.counts).reduce((total, count) => total + count, 0)).toBe(5);
    expect(summary.recent.map((entry) => entry.pathname)).toEqual([
      "/none",
      "/home",
      "/user",
      "/search",
      "/train",
    ]);
    const agentEntry = summary.recent.find((entry) => entry.pathname === "/user");
    expect(agentEntry).toMatchObject({
      method: "GET",
      pathname: "/user",
      route: "/users/:id",
      status: 200,
      traffic: { category: "agent", agent: "ChatGPT-User" },
    });
    expect(JSON.stringify(summary)).not.toContain("secret=1");

    resetFarmObservability();
    expect(getFarmTrafficSummary().recent).toEqual([]);
    expect(getFarmTrafficSummary().counts.unknown).toBe(0);
  });

  it("records errors once and isolates restarted servers and snapshot readers", async () => {
    configureFarmObservability({ tracing: { classifyTraffic: true } });
    traffic = startFarmDevtoolsTraffic();
    const request = new Request("https://farm.test/failure?hidden=1", {
      headers: { "user-agent": "Claude-User/1.0" },
    });
    const failure = new Error("failed");
    await expect(
      runWithFarmRequestSpan(
        request,
        () => {
          throw failure;
        },
        traffic.options,
      ),
    ).rejects.toBe(failure);
    const summary = getFarmTrafficSummary();
    expect(summary.counts.agent).toBe(1);
    expect(summary.recent).toHaveLength(1);
    expect(summary.recent[0]).toMatchObject({ pathname: "/failure", status: 500 });
    summary.counts.agent = 2;
    summary.recent[0]!.traffic.agent = "edited";
    expect(getFarmTrafficSummary().counts.agent).toBe(1);
    expect(getFarmTrafficSummary().recent[0]?.traffic.agent).toBe("Claude-User");

    const previous = traffic;
    traffic = startFarmDevtoolsTraffic();
    previous.dispose();
    expect(getFarmTrafficSummary()).toMatchObject({ enabled: true, recent: [] });
    await runWithFarmRequestSpan(
      request,
      () => {
        resetFarmObservability();
        return new Response();
      },
      traffic.options,
    );
    expect(getFarmTrafficSummary()).toMatchObject({ enabled: false, recent: [] });
  });

  it("caps buffered traffic entries at 100 and skips buffering in production", async () => {
    traffic = startFarmDevtoolsTraffic();
    configureFarmObservability({ tracing: { classifyTraffic: true } });
    for (let index = 0; index < 105; index += 1) {
      await runWithFarmRequestSpan(
        new Request(`https://farm.test/items/${index}`, {
          headers: { "user-agent": "PerplexityBot/1.0" },
        }),
        () => new Response("ok"),
        traffic.options,
      );
    }
    const devSummary = getFarmTrafficSummary();
    expect(devSummary.counts["search-crawler"]).toBe(105);
    expect(devSummary.recent).toHaveLength(100);
    expect(devSummary.recent[0]?.pathname).toBe("/items/104");

    traffic.dispose();
    expect(getFarmTrafficSummary()).toMatchObject({ enabled: false, recent: [] });
    resetFarmObservability();
    exporter.reset();
    vi.stubEnv("NODE_ENV", "production");
    configureFarmObservability({ tracing: { classifyTraffic: true } });
    await runWithFarmRequestSpan(
      new Request("https://farm.test/prod", { headers: { "user-agent": "Claude-User/1.0" } }),
      () => new Response("ok"),
    );
    await processor.forceFlush();

    expect(exporter.getFinishedSpans()[0]?.attributes).toMatchObject({
      "farm.traffic.category": "agent",
      "farm.traffic.agent": "Claude-User",
    });
    expect(getFarmTrafficSummary().recent).toEqual([]);
    expect(getFarmTrafficSummary().counts.agent).toBe(0);

    vi.unstubAllEnvs();
    vi.stubGlobal("__env__", {});
    await runWithFarmRequestSpan(
      new Request("https://farm.test/worker", { headers: { "user-agent": "GPTBot/1.2" } }),
      () => new Response("ok"),
    );
    expect(getFarmTrafficSummary().recent).toEqual([]);
  });
});
