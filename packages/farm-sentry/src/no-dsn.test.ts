import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  emitFarmEvent,
  hasActiveFarmEvents,
  resetFarmObservability,
} from "@farm.js/core/observability";
import { registerSentry, sentryPlugin, type SentrySpanLike } from "./index";

// This file needs a process where no Sentry SDK has loaded yet, so it keeps
// its own module state apart from index.test.ts, which imports @sentry/node.
// The tests run in order: the last one initializes the real SDK.

afterEach(() => {
  resetFarmObservability();
});

function sentryGlobal(): unknown {
  return (globalThis as { __SENTRY__?: unknown }).__SENTRY__;
}

function createPlugin(options: Parameters<typeof sentryPlugin>[0] = {}) {
  const plugin = sentryPlugin(options);
  const state = plugin.setup?.({} as never) as ReturnType<
    NonNullable<ReturnType<typeof sentryPlugin>["setup"]>
  >;
  return { plugin, state };
}

/** A local stand-in for Sentry's ingest endpoint that records error events. */
async function startIngest() {
  const events: { exception?: { values?: { value?: string }[] } }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    let body = Buffer.concat(chunks);
    if (request.headers["content-encoding"] === "gzip") body = gunzipSync(body);
    // An envelope is newline-delimited JSON: a header, then item headers and payloads.
    for (const line of body.toString("utf8").split("\n")) {
      try {
        const item = JSON.parse(line);
        if (item.exception) events.push(item);
      } catch {
        // Not every envelope line is JSON.
      }
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    dsn: `http://public@127.0.0.1:${port}/1`,
    events,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe("without a DSN", () => {
  it("does not load the SDK, listen for events, or open request spans", async () => {
    expect(sentryGlobal(), "a Sentry SDK loaded before the test").toBeUndefined();

    // `dsn: process.env.SENTRY_DSN` in local development, where it is unset.
    const { plugin, state } = createPlugin({ dsn: undefined });
    await plugin.runtime?.start?.({ state, isDev: true, isProd: false } as never);

    // Importing @sentry/node takes hundreds of milliseconds and sets this global.
    expect(state.sdk).toBeUndefined();
    expect(sentryGlobal()).toBeUndefined();
    // A listener turns on event building for the whole framework.
    expect(hasActiveFarmEvents()).toBe(false);

    const ctx = plugin.runtime?.context?.({
      request: new Request("http://localhost/products"),
      route: { pathname: "/products", pattern: "/products" },
      state,
    } as never) as { sentry: { span?: SentrySpanLike } };
    expect(ctx.sentry.span).toBeUndefined();

    await plugin.runtime?.close?.({ state, reason: "test" } as never);
  });

  it("does not load the SDK from registerSentry either", async () => {
    const cleanup = await registerSentry({ dsn: undefined })({
      root: "/app",
      mode: "development",
      runtime: "nodejs",
    });

    expect(cleanup).toBeUndefined();
    expect(sentryGlobal()).toBeUndefined();
  });

  it("still reports to a client the application initialized itself", async () => {
    const ingest = await startIngest();
    try {
      // What an application's own src/instrumentation.ts does.
      const Sentry = await import("@sentry/node");
      Sentry.init({ dsn: ingest.dsn, defaultIntegrations: false });

      const { plugin, state } = createPlugin();
      await plugin.runtime?.start?.({ state, isDev: true, isProd: false } as never);

      emitFarmEvent({ type: "render.error", route: "/broken", error: new Error("app client") });
      // Closing flushes, which resolves once the ingest server answered.
      await plugin.runtime?.close?.({ state, reason: "test" } as never);

      expect(ingest.events.map((event) => event.exception?.values?.[0]?.value)).toEqual([
        "app client",
      ]);
      await Sentry.close(2_000);
    } finally {
      await ingest.close();
    }
  }, 30_000);
});
