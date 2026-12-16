// @vitest-environment node

import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFarmProductionLifecycle } from "../production-lifecycle";
import { resolveFarmServerConfig } from "../server-http";

const hasBun = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0;

type ResponseFinishedHook = (callback: () => void) => void;

// The completion hook the production Nitro entry hands Farm for a Node response, evaluated
// from the template exactly as the build emits it.
function productionResponseFinishedHook(): (event: {
  node?: { res?: ServerResponse };
}) => ResponseFinishedHook | undefined {
  const source = readFileSync(new URL("../nitro/universal-build.ts", import.meta.url), "utf8");
  const start = source.indexOf("function createResponseFinishedHook(event)");
  const end = source.indexOf("// The peer address the server adapter already knows.", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const generated = new Function("return `" + source.slice(start, end) + "`;")() as string;
  return new Function(`${generated}; return createResponseFinishedHook;`)();
}

// One turn of the event loop: every microtask an un-awaited close could chain has run.
const flushEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Admit a request whose handler never returns, and resolve once it is running. */
function admitHungRequest(lifecycle: ReturnType<typeof createFarmProductionLifecycle>) {
  return new Promise<void>((resolve) => {
    void lifecycle.runRequest(() => {
      resolve();
      return new Promise<Response>(() => {});
    });
  });
}

/**
 * A real Node server whose requests go through the lifecycle with the production hook, and a
 * client that disconnects while the handler still works. Resolves once the server saw the
 * disconnect, with the handler still running until `release` is called.
 */
async function disconnectDuringHandler(
  lifecycle: ReturnType<typeof createFarmProductionLifecycle>,
  disconnect: "fin" | "reset",
  onHandler: { start?: () => void; end?: () => void } = {},
) {
  const createResponseFinishedHook = productionResponseFinishedHook();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let handlerStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    handlerStarted = resolve;
  });
  let resolveReceived!: (value: { response: ServerResponse; handled: Promise<Response> }) => void;
  const received = new Promise<{ response: ServerResponse; handled: Promise<Response> }>(
    (resolve) => {
      resolveReceived = resolve;
    },
  );
  const server = createServer((_request, response) => {
    const handled = lifecycle.runRequest(
      async () => {
        onHandler.start?.();
        handlerStarted();
        await released;
        onHandler.end?.();
        return new Response("too late");
      },
      { onResponseFinished: createResponseFinishedHook({ node: { res: response } }) },
    );
    resolveReceived({ response, handled });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const client = httpRequest({
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
  });
  client.on("error", () => {
    // The client is the one that hangs up.
  });
  client.end();
  const { response, handled } = await received;
  await started;
  const closed = once(response, "close");
  if (disconnect === "reset") client.socket!.resetAndDestroy();
  else client.destroy();
  await closed;
  expect(response.destroyed).toBe(true);
  expect(response.writableEnded).toBe(false);

  return {
    handled,
    release,
    closeServer: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

describe("Farm production lifecycle", () => {
  it("starts once and exposes separate liveness and readiness responses", async () => {
    const start = vi.fn(async () => {});
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      start,
    });

    const liveness = await lifecycle.handleHealthRequest(
      new Request("https://example.com/_farm/health/live"),
    );
    expect(liveness?.status).toBe(200);
    expect(start).not.toHaveBeenCalled();

    const readiness = await lifecycle.handleHealthRequest(
      new Request("https://example.com/_farm/health/ready"),
    );
    expect(readiness?.status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);
    expect(lifecycle.state).toBe("ready");

    await lifecycle.start();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("records synchronous startup failures and does not retry them", async () => {
    const startError = new Error("synchronous startup failed");
    const start = vi.fn(() => {
      throw startError;
    });
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      start,
    });

    await expect(lifecycle.start()).rejects.toBe(startError);
    await expect(lifecycle.start()).rejects.toBe(startError);
    expect(start).toHaveBeenCalledTimes(1);
    expect(lifecycle.state).toBe("failed");

    const liveness = await lifecycle.handleHealthRequest(
      new Request("https://example.com/_farm/health/live"),
    );
    expect(liveness?.status).toBe(503);
  });

  it("serves a controlled 503 (no retry-after) for traffic once the runtime has failed", async () => {
    const startError = new Error("db connection failed");
    const start = vi.fn(() => {
      throw startError;
    });
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      start,
    });

    const firstHandler = vi.fn(() => new Response("should not run"));
    await expect(lifecycle.runRequest(firstHandler)).rejects.toBe(startError);
    expect(firstHandler).not.toHaveBeenCalled();
    expect(lifecycle.state).toBe("failed");

    const secondHandler = vi.fn(() => new Response("should not run"));
    const response = await lifecycle.runRequest(secondHandler);
    expect(secondHandler).not.toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(response.headers.get("connection")).toBe("close");
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe("Service Unavailable");
    expect(lifecycle.activeRequests).toBe(0);

    const liveness = await lifecycle.handleHealthRequest(
      new Request("https://example.com/_farm/health/live"),
    );
    expect(liveness?.status).toBe(503);
  });

  it("checks the parsed pathname without reading the request URL again", async () => {
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig({ health: { livenessPath: "/live" } }),
    });
    for (const path of ["/api/go?next=/live", "/live///?check=1"]) {
      const request = new Request("https://example.com" + path);
      const url = new URL(request.url);
      const readUrl = vi.spyOn(request, "url", "get");
      const response = await lifecycle.handleHealthRequest(request, url);
      expect(response?.status).toBe(path.startsWith("/live") ? 200 : undefined);
      expect(readUrl).not.toHaveBeenCalled();
    }
  });

  it("fails readiness and rejects new work while draining", async () => {
    const handler = vi.fn(async () => new Response("should not run"));
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
    });
    lifecycle.beginDrain("SIGTERM");

    const readiness = await lifecycle.handleHealthRequest(
      new Request("https://example.com/_farm/health/ready"),
    );
    const liveness = await lifecycle.handleHealthRequest(
      new Request("https://example.com/_farm/health/live"),
    );
    const response = await lifecycle.runRequest(handler);

    expect(readiness?.status).toBe(503);
    expect(readiness?.headers.get("retry-after")).toBe("1");
    expect(liveness?.status).toBe(200);
    expect(response.status).toBe(503);
    expect(response.headers.get("connection")).toBe("close");
    expect(handler).not.toHaveBeenCalled();
  });

  it("tracks a streaming response until it closes", async () => {
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
    });
    const response = await lifecycle.runRequest(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("hello"));
              controller.close();
            },
          }),
        ),
    );

    expect(lifecycle.activeRequests).toBe(1);
    await expect(response.text()).resolves.toBe("hello");
    expect(lifecycle.activeRequests).toBe(0);
    await expect(lifecycle.waitForIdle(10)).resolves.toBe(true);
  });

  it("uses adapter completion notifications without consuming the response body", async () => {
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
    });
    let finishResponse: (() => void) | undefined;
    const response = await lifecycle.runRequest(() => new Response("hello"), {
      onResponseFinished(callback) {
        finishResponse = callback;
      },
    });

    expect(lifecycle.activeRequests).toBe(1);
    await expect(response.text()).resolves.toBe("hello");
    expect(lifecycle.activeRequests).toBe(1);
    finishResponse?.();
    expect(lifecycle.activeRequests).toBe(0);
  });

  it("finishes tracking when a returned response body is already consumed or locked", async () => {
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
    });
    const consumedResponse = new Response("consumed");
    await consumedResponse.text();

    await expect(lifecycle.runRequest(() => consumedResponse)).resolves.toBe(consumedResponse);
    expect(lifecycle.activeRequests).toBe(0);

    const lockedResponse = new Response("locked");
    const reader = lockedResponse.body!.getReader();
    await expect(lifecycle.runRequest(() => lockedResponse)).resolves.toBe(lockedResponse);
    expect(lifecycle.activeRequests).toBe(0);
    reader.releaseLock();
  });

  it("closes the underlying runtime exactly once", async () => {
    const close = vi.fn(async () => {});
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      close,
    });
    await lifecycle.start();

    await Promise.all([lifecycle.close("SIGTERM"), lifecycle.close("SIGINT")]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith("SIGTERM");
    expect(lifecycle.state).toBe("closed");
  });

  it("waits for an in-progress startup before closing its resources", async () => {
    let finishStartup!: () => void;
    const startup = new Promise<void>((resolve) => {
      finishStartup = resolve;
    });
    const calls: string[] = [];
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      async start() {
        calls.push("start:begin");
        await startup;
        calls.push("start:end");
      },
      async close() {
        calls.push("close");
      },
    });

    const starting = lifecycle.start();
    const closing = lifecycle.close("SIGTERM");
    await Promise.resolve();
    expect(calls).toEqual(["start:begin"]);

    finishStartup();
    await Promise.all([starting, closing]);

    expect(calls).toEqual(["start:begin", "start:end", "close"]);
    expect(lifecycle.state).toBe("closed");
  });

  it("deduplicates forced cleanup when startup does not settle", async () => {
    let finishStartup!: () => void;
    const startup = new Promise<void>((resolve) => {
      finishStartup = resolve;
    });
    const close = vi.fn(async () => {});
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      start: () => startup,
      close,
    });

    const starting = lifecycle.start();
    const closing = lifecycle.close("SIGTERM");
    await lifecycle.forceClose("SIGTERM");
    await expect(closing).resolves.toBeUndefined();

    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith("SIGTERM");
    expect(lifecycle.state).toBe("closed");

    finishStartup();
    await Promise.all([starting, closing]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("stays closed when startup rejects after forced cleanup", async () => {
    let failStartup!: (error: Error) => void;
    const startup = new Promise<void>((_resolve, reject) => {
      failStartup = reject;
    });
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      start: () => startup,
      close: async () => {},
    });

    const starting = lifecycle.start();
    await lifecycle.forceClose("SIGTERM");
    const startupError = new Error("late startup failure");
    failStartup(startupError);

    await expect(starting).rejects.toBe(startupError);
    expect(lifecycle.state).toBe("closed");
    await expect(lifecycle.runRequest(() => new Response("unexpected"))).resolves.toMatchObject({
      status: 503,
    });
  });

  it("memoizes synchronous close failures and still reaches closed", async () => {
    const closeError = new Error("synchronous close failed");
    const close = vi.fn(() => {
      throw closeError;
    });
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      close,
    });
    await lifecycle.start();

    await expect(lifecycle.close("SIGTERM")).rejects.toBe(closeError);
    await expect(lifecycle.close("SIGINT")).rejects.toBe(closeError);
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith("SIGTERM");
    expect(lifecycle.state).toBe("closed");
  });

  it("finishes a HEAD response at once when no adapter reports completion", async () => {
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
    });
    const original = new Response("hello", { headers: { "content-length": "5" } });

    // Bun has no completion hook and never reads a HEAD response's body.
    const response = await lifecycle.runRequest(() => original, {
      request: new Request("https://example.com/", { method: "HEAD" }),
    });

    expect(lifecycle.activeRequests).toBe(0);
    // Nothing reads it, so the body is not wrapped.
    expect(response).toBe(original);
  });

  it("finishes a response whose client disconnected when no adapter reports completion", async () => {
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
    });

    // Bun neither reads nor cancels the body of a request whose client already left.
    const beforeReturn = new AbortController();
    const abandoned = new Response("too late");
    const response = await lifecycle.runRequest(
      () => {
        beforeReturn.abort();
        return abandoned;
      },
      { request: new Request("https://example.com/", { signal: beforeReturn.signal }) },
    );
    expect(lifecycle.activeRequests).toBe(0);
    expect(response).toBe(abandoned);

    // A client that leaves once the body is on its way ends the response too.
    const afterReturn = new AbortController();
    await lifecycle.runRequest(() => new Response("streaming"), {
      request: new Request("https://example.com/", { signal: afterReturn.signal }),
    });
    expect(lifecycle.activeRequests).toBe(1);
    afterReturn.abort();
    expect(lifecycle.activeRequests).toBe(0);
  });

  it("cancels an unread body and drops its abort listener when no adapter reports completion", async () => {
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
    });

    // The client leaves while the body is unread; Bun neither reads nor cancels it.
    let sourceCancelled = false;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        // A chunk is ready, so the tracked body's first pull completes and no read stays
        // pending: only the abort handler can release the source's reader.
        controller.enqueue(new Uint8Array([1]));
      },
      cancel() {
        sourceCancelled = true;
      },
    });
    const leaving = new AbortController();
    const tracked = await lifecycle.runRequest(() => new Response(source), {
      request: new Request("https://example.com/", { signal: leaving.signal }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    leaving.abort();
    expect(lifecycle.activeRequests).toBe(0);
    await vi.waitFor(() => expect(sourceCancelled).toBe(true));
    await vi.waitFor(() => expect(source.locked).toBe(false));
    // Reading the tracked body after the disconnect still ends cleanly: the buffered chunk,
    // then done, never an error from the released source.
    const trackedReader = tracked.body!.getReader();
    expect((await trackedReader.read()).value).toEqual(new Uint8Array([1]));
    expect((await trackedReader.read()).done).toBe(true);

    // Cancelling a tracked body after the disconnect resolves too.
    const leavingAgain = new AbortController();
    const cancelled = await lifecycle.runRequest(
      () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([2])) })),
      { request: new Request("https://example.com/", { signal: leavingAgain.signal }) },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    leavingAgain.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(cancelled.body!.cancel()).resolves.toBeUndefined();

    // A body read to its end leaves no abort listener on the request's signal.
    const listeners = new Set<unknown>();
    const signal = {
      aborted: false,
      reason: undefined,
      addEventListener: (_type: string, listener: unknown) => listeners.add(listener),
      removeEventListener: (_type: string, listener: unknown) => listeners.delete(listener),
    };
    const response = await lifecycle.runRequest(() => new Response("done"), {
      request: { method: "GET", signal } as unknown as Request,
    });
    expect(listeners.size).toBe(1);
    expect(await response.text()).toBe("done");
    expect(listeners.size).toBe(0);
    expect(lifecycle.activeRequests).toBe(0);
  });

  it.each(["fin", "reset"] as const)(
    "stops counting a Node request whose client disconnected (%s) before its handler returned",
    async (disconnect) => {
      const lifecycle = createFarmProductionLifecycle({
        server: resolveFarmServerConfig(undefined),
      });
      await lifecycle.start();
      const { handled, release, closeServer } = await disconnectDuringHandler(
        lifecycle,
        disconnect,
      );
      try {
        expect(lifecycle.activeRequests).toBe(1);
        release();
        await handled;
        // Node already emitted 'close' and emits neither event again.
        await expect(lifecycle.waitForIdle(1_000)).resolves.toBe(true);
        expect(lifecycle.activeRequests).toBe(0);
      } finally {
        release();
        await closeServer();
      }
    },
  );
});

describe("Farm production lifecycle shutdown", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes runtime resources only after admitted handlers return", async () => {
    const calls: string[] = [];
    let finishHandler!: () => void;
    const handlerWork = new Promise<void>((resolve) => {
      finishHandler = resolve;
    });
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      close: async (reason) => {
        calls.push(`close:${reason}:${lifecycle.activeRequests}`);
      },
    });
    await lifecycle.start();

    let handlerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      handlerStarted = resolve;
    });
    const responding = lifecycle.runRequest(async () => {
      calls.push("handler:start");
      handlerStarted();
      await handlerWork;
      calls.push("handler:end");
      return new Response(null, { status: 204 });
    });
    await started;

    const closing = lifecycle.close("production-server-closed");
    await flushEventLoop();
    expect(calls).toEqual(["handler:start"]);
    expect(lifecycle.state).toBe("draining");

    finishHandler();
    await responding;
    await closing;
    expect(calls).toEqual(["handler:start", "handler:end", "close:production-server-closed:0"]);
    expect(lifecycle.state).toBe("closed");
  });

  it("closes runtime resources once the graceful timeout elapses under a hung handler", async () => {
    vi.useFakeTimers();
    const close = vi.fn(async () => {});
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig({ gracefulShutdownTimeout: "5s" }),
      close,
    });
    await lifecycle.start();
    await admitHungRequest(lifecycle);
    expect(lifecycle.activeRequests).toBe(1);

    const closing = lifecycle.close("SIGTERM");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await closing;
    expect(close).toHaveBeenCalledOnce();
    expect(lifecycle.activeRequests).toBe(1);
    expect(lifecycle.state).toBe("closed");
  });

  it("skips the wait for admitted handlers on a forced close", async () => {
    const close = vi.fn(async () => {});
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      close,
    });
    await lifecycle.start();
    await admitHungRequest(lifecycle);

    const closing = lifecycle.close("SIGTERM");
    await flushEventLoop();
    expect(close).not.toHaveBeenCalled();

    await lifecycle.forceClose("SIGTERM");
    await expect(closing).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledOnce();
    expect(lifecycle.activeRequests).toBe(1);
  });

  it("closes at once when nothing was admitted, as after a startup failure", async () => {
    vi.useFakeTimers();
    const startError = new Error("startup failed");
    const close = vi.fn(async () => {});
    const lifecycle = createFarmProductionLifecycle({
      server: resolveFarmServerConfig(undefined),
      start: () => Promise.reject(startError),
      close,
    });
    await expect(lifecycle.start()).rejects.toBe(startError);

    // No timer has to fire for the close to settle.
    await lifecycle.close("production-start-failed");
    expect(close).toHaveBeenCalledWith("production-start-failed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps runtime resources until a disconnected Node request's handler returns", async () => {
    const calls: string[] = [];
    const lifecycle = createFarmProductionLifecycle({
      // Short enough that a request counted forever fails the assertion, not the test timeout.
      server: resolveFarmServerConfig({ gracefulShutdownTimeout: "5s" }),
      close: async () => {
        calls.push(`close:${lifecycle.activeRequests}`);
      },
    });
    await lifecycle.start();
    const { handled, release, closeServer } = await disconnectDuringHandler(lifecycle, "fin", {
      start: () => calls.push("handler:start"),
      end: () => calls.push("handler:end"),
    });

    // The production entry's graceful path: drain, close the server (no connection is left to
    // wait for), then Nitro's close hook closes the lifecycle.
    lifecycle.beginDrain("SIGTERM");
    await closeServer();
    const closing = lifecycle.close("production-server-closed");
    await flushEventLoop();
    expect(calls).toEqual(["handler:start"]);

    release();
    await handled;
    await closing;
    expect(calls).toEqual(["handler:start", "handler:end", "close:0"]);
  });
});

describe.skipIf(!hasBun)("Farm production lifecycle on Bun", () => {
  it("stops counting HEAD requests and requests whose client disconnected", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "farm-lifecycle-bun-"));
    const lifecycleModule = new URL("../production-lifecycle.ts", import.meta.url).href;
    // Bun.serve with the lifecycle as the production Bun entry runs it: no Node response, so
    // completion is read from the response body.
    const script = `
import { connect } from "node:net";
import { createFarmProductionLifecycle } from ${JSON.stringify(lifecycleModule)};

const lifecycle = createFarmProductionLifecycle({
  server: { gracefulShutdownTimeout: 2000, health: { enabled: false } },
});
await lifecycle.start();
let handlerStarted;
const started = new Promise((resolve) => (handlerStarted = resolve));
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) =>
    lifecycle.runRequest(async () => {
      if (new URL(request.url).pathname === "/disconnect") {
        const aborted = new Promise((resolve) =>
          request.signal.addEventListener("abort", resolve, { once: true }),
        );
        handlerStarted();
        await aborted;
      }
      return new Response("hello");
    }, { request }),
});
const result = {};
const head = await fetch(\`http://127.0.0.1:\${server.port}/\`, { method: "HEAD" });
result.headStatus = head.status;
result.headIdle = await lifecycle.waitForIdle(2000);

const socket = connect(server.port, "127.0.0.1");
socket.on("error", () => {});
socket.write("GET /disconnect HTTP/1.1\\r\\nHost: farm.test\\r\\n\\r\\n");
await started;
socket.destroy();
result.disconnectIdle = await lifecycle.waitForIdle(2000);
result.activeRequests = lifecycle.activeRequests;
server.stop(true);
console.log(JSON.stringify(result));
`;
    try {
      const file = path.join(dir, "lifecycle.ts");
      await writeFile(file, script);
      const run = spawnSync("bun", [file], { encoding: "utf8", timeout: 20_000 });
      expect(run.stderr).toBe("");
      expect(JSON.parse(run.stdout.trim().split("\n").at(-1)!)).toEqual({
        headStatus: 200,
        headIdle: true,
        disconnectIdle: true,
        activeRequests: 0,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
