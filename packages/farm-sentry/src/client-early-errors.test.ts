import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as SentryBrowser from "@sentry/browser";
import { sentryClient, type SentryBrowserClientState } from "./client";
import { sentryPlugin } from "./index";

// Sentry's browser SDK installs its global handlers on `globalThis.onerror` and
// `globalThis.onunhandledrejection`, in Node too. This file needs a process
// where they are not installed yet, so it stays apart from client.test.ts.

interface IngestEvent {
  tags?: Record<string, string>;
  exception?: { values?: { value?: string }[] };
}

/** A local stand-in for Sentry's ingest endpoint that records error events. */
async function startIngest() {
  const events: IngestEvent[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    // An envelope is newline-delimited JSON: a header, then item headers and payloads.
    for (const line of Buffer.concat(chunks).toString("utf8").split("\n")) {
      try {
        const item = JSON.parse(line);
        if (item.exception) events.push(item);
      } catch {
        // Not every envelope line is JSON.
      }
    }
    response.writeHead(200, { "access-control-allow-origin": "*" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    dsn: `http://public@127.0.0.1:${port}/2`,
    events,
    /** Events whose exception value is one of `values`, in arrival order. */
    received(...values: string[]) {
      return events.filter((event) => values.includes(event.exception?.values?.[0]?.value ?? ""));
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function browserErrorEvent(state: SentryBrowserClientState, error: unknown, phase: string) {
  return {
    state,
    error,
    phase,
    location: { href: "https://example.com/", pathname: "/", search: "", hash: "" },
  } as never;
}

/** Sentry's own global handlers, as the browser would call them. */
function sentryGlobalHandlers() {
  const target = globalThis as {
    onerror?: (...args: unknown[]) => unknown;
    onunhandledrejection?: (event: unknown) => unknown;
  };
  return { onerror: target.onerror, onunhandledrejection: target.onunhandledrejection };
}

describe("browser errors that happen before the SDK finished loading", () => {
  let ingest: Awaited<ReturnType<typeof startIngest>>;

  beforeAll(async () => {
    ingest = await startIngest();
  });

  afterAll(async () => {
    await SentryBrowser.close(2_000);
    await ingest.close();
  });

  it("reports them once the SDK is ready, since Sentry's handlers never saw them", async () => {
    const client = sentryPlugin({ browserDsn: ingest.dsn }).client;
    if (!client?.setup || !client.error) throw new Error("sentryPlugin must define client hooks");

    const state = await client.setup({
      public: client.public,
      isDev: false,
      isProd: true,
    } as never);
    // Setup does not wait for the download, so the page can already throw.
    expect(state.enabled).toBe(false);
    expect(sentryGlobalHandlers().onerror).toBeUndefined();

    await Promise.all([
      client.error(browserErrorEvent(state, new Error("early window error"), "window")),
      client.error(browserErrorEvent(state, new Error("early rejection"), "unhandled-rejection")),
    ]);
    await SentryBrowser.flush(2_000);

    const received = ingest.received("early window error", "early rejection");
    expect(received.map((event) => event.tags?.["farm.phase"]).sort()).toEqual([
      "unhandled-rejection",
      "window",
    ]);
  });

  it("leaves later window errors to Sentry's handlers, so each is reported once", async () => {
    const client = sentryPlugin({ browserDsn: ingest.dsn }).client;
    if (!client?.setup || !client.error) throw new Error("sentryPlugin must define client hooks");

    const state = await client.setup({ public: client.public } as never);
    await state.ready;
    const handlers = sentryGlobalHandlers();
    expect(handlers.onerror).toBeTypeOf("function");

    // In the browser both Sentry's handler and the Farm.js hook see the error.
    const error = new Error("late window error");
    handlers.onerror?.(error.message, "https://example.com/app.js", 1, 1, error);
    await client.error(browserErrorEvent(state, error, "window"));

    const reason = new Error("late rejection");
    handlers.onunhandledrejection?.({ reason });
    await client.error(browserErrorEvent(state, reason, "unhandled-rejection"));
    await SentryBrowser.flush(2_000);

    expect(ingest.received("late window error")).toHaveLength(1);
    expect(ingest.received("late rejection")).toHaveLength(1);
  });

  it("does the same when the reporter is registered with sentryClient", async () => {
    const plugin = sentryClient({ browserDsn: ingest.dsn });
    const state = (await plugin.setup?.({} as never)) as SentryBrowserClientState;
    expect(state.enabled).toBe(false);

    await plugin.error?.(browserErrorEvent(state, new Error("early client error"), "window"));
    await SentryBrowser.flush(2_000);

    expect(ingest.received("early client error")).toHaveLength(1);

    const late = new Error("late client error");
    sentryGlobalHandlers().onerror?.(late.message, "https://example.com/app.js", 1, 1, late);
    await plugin.error?.(browserErrorEvent(state, late, "window"));
    await SentryBrowser.flush(2_000);

    expect(ingest.received("late client error")).toHaveLength(1);
  });

  it("sends an early error once when Sentry was already running in the page", async () => {
    // The application initialized Sentry itself, so its handlers are installed
    // while this reporter is still loading the SDK.
    const handlers = sentryGlobalHandlers();
    expect(handlers.onerror).toBeTypeOf("function");
    const client = sentryPlugin({ browserDsn: ingest.dsn }).client;
    if (!client?.setup || !client.error) throw new Error("sentryPlugin must define client hooks");
    const state = await client.setup({ public: client.public } as never);
    expect(state.enabled).toBe(false);

    const error = new Error("early error Sentry saw");
    handlers.onerror?.(error.message, "https://example.com/app.js", 1, 1, error);
    await client.error(browserErrorEvent(state, error, "window"));
    await SentryBrowser.flush(2_000);

    // Sentry marks an Error it captured and drops a second capture of it.
    expect(ingest.received("early error Sentry saw")).toHaveLength(1);
  });
});
