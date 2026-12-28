import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emitFarmEvent, resetFarmObservability } from "@farm.js/core/observability";
import { PluginManager } from "@farm.js/core/plugin";
import { sentryPlugin } from "./index";

/** A local stand-in for Sentry's ingest endpoint that records error events. */
async function startIngest() {
  const events: { environment?: string; exception?: { values?: { value?: string }[] } }[] = [];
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

describe("the plugin alone, with the real @sentry/node", () => {
  let ingest: Awaited<ReturnType<typeof startIngest>>;
  const previousEnvironment = process.env.SENTRY_ENVIRONMENT;

  beforeAll(async () => {
    delete process.env.SENTRY_ENVIRONMENT;
    ingest = await startIngest();
  });

  afterAll(async () => {
    if (previousEnvironment !== undefined) process.env.SENTRY_ENVIRONMENT = previousEnvironment;
    resetFarmObservability();
    await ingest.close();
  });

  it("files development errors under the development environment", async () => {
    // No src/instrumentation.ts, so the plugin initializes the SDK itself.
    const manager = new PluginManager({ config: {}, isDev: true, isProd: false });
    manager.addPlugin(sentryPlugin({ dsn: ingest.dsn }) as never);
    await manager.startRuntime();

    emitFarmEvent({ type: "render.error", route: "/broken", error: new Error("dev failure") });
    // Closing flushes, which resolves once the ingest server answered.
    await manager.closeRuntime("test");

    expect(ingest.events.map((event) => event.exception?.values?.[0]?.value)).toEqual([
      "dev failure",
    ]);
    expect(ingest.events[0]?.environment).toBe("development");
  }, 30_000);
});
