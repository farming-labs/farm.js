import type { ResolvedFarmServerConfig } from "./server-http";

export type FarmProductionLifecycleState = "starting" | "ready" | "draining" | "failed" | "closed";

export interface FarmProductionLifecycleOptions {
  server: ResolvedFarmServerConfig;
  start?: () => void | Promise<void>;
  close?: (reason: string) => void | Promise<void>;
}

export interface FarmResponseCompletionContext {
  /**
   * The request being answered. Without an `onResponseFinished` hook, completion is read from
   * the response body, so this tells a body no server will read (HEAD) or send (the client
   * disconnected) from one still on its way.
   */
  request?: Request;
  onResponseFinished?: (callback: () => void) => void;
}

export interface FarmProductionLifecycle {
  readonly state: FarmProductionLifecycleState;
  readonly activeRequests: number;
  start(): Promise<void>;
  beginDrain(reason?: string): void;
  waitForIdle(timeoutMs?: number): Promise<boolean>;
  close(reason?: string): Promise<void>;
  forceClose(reason?: string): Promise<void>;
  handleHealthRequest(request: Request, requestUrl?: URL): Promise<Response | null>;
  runRequest(
    handler: () => Response | Promise<Response>,
    context?: FarmResponseCompletionContext,
  ): Promise<Response>;
}

export function createFarmProductionLifecycle(
  options: FarmProductionLifecycleOptions,
): FarmProductionLifecycle {
  let state: FarmProductionLifecycleState = "starting";
  let activeRequests = 0;
  let startPromise: Promise<void> | undefined;
  let closePromise: Promise<void> | undefined;
  let resourceClosePromise: Promise<void> | undefined;
  let resolveForcedCloseWait!: () => void;
  const forcedCloseWait = new Promise<void>((resolve) => {
    resolveForcedCloseWait = resolve;
  });
  const idleWaiters = new Set<() => void>();

  const notifyIdle = () => {
    if (activeRequests !== 0) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  };

  const start = async () => {
    if (state === "ready") return;
    if (startPromise) return startPromise;
    if (state === "draining" || state === "closed") {
      throw new Error("Farm production runtime is shutting down");
    }
    if (state === "failed") {
      throw new Error("Farm production runtime failed to start");
    }

    startPromise = Promise.resolve()
      .then(() => options.start?.())
      .then(
        () => {
          if (state === "starting") state = "ready";
        },
        (error) => {
          if (state !== "closed") state = "failed";
          throw error;
        },
      );
    return startPromise;
  };

  const beginDrain = (_reason = "production-server-draining") => {
    if (state === "closed" || state === "failed") return;
    state = "draining";
  };

  const waitForIdle = async (
    timeoutMs = options.server.gracefulShutdownTimeout,
  ): Promise<boolean> => {
    if (activeRequests === 0) return true;

    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (drained: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        idleWaiters.delete(onIdle);
        resolve(drained);
      };
      const onIdle = () => finish(true);
      const timeout = setTimeout(() => finish(false), timeoutMs);
      timeout.unref?.();
      idleWaiters.add(onIdle);
    });
  };

  const closeResources = async (reason: string) => {
    if (resourceClosePromise) return resourceClosePromise;
    resourceClosePromise = Promise.resolve()
      .then(() => options.close?.(reason))
      .then(
        () => {
          state = "closed";
        },
        (error) => {
          state = "closed";
          throw error;
        },
      );
    return resourceClosePromise;
  };

  const close = async (reason = "production-server-closed") => {
    if (resourceClosePromise) return resourceClosePromise;
    if (closePromise) return closePromise;
    beginDrain(reason);
    closePromise = Promise.race([
      Promise.resolve(startPromise)
        .catch(() => {
          // Startup may have partially initialized resources. The close hook
          // still owns their cleanup, while the original start caller keeps the
          // startup failure.
        })
        // An admitted handler can outlive its connection: one whose client
        // disconnected keeps running after the server has closed. It still uses
        // the runtime, so cleanup waits for it, up to the graceful timeout.
        .then(() => waitForIdle()),
      forcedCloseWait,
    ]).then(() => closeResources(reason));
    return closePromise;
  };

  const forceClose = async (reason = "production-server-closed") => {
    beginDrain(reason);
    resolveForcedCloseWait();
    const forcedClose = closeResources(reason);
    closePromise ??= forcedClose;
    return forcedClose;
  };

  const handleHealthRequest = async (
    request: Request,
    requestUrl?: URL,
  ): Promise<Response | null> => {
    const health = options.server.health;
    if (!health.enabled) return null;

    const pathname = (requestUrl ?? new URL(request.url)).pathname.replace(/\/+$/, "") || "/";
    const isLiveness = pathname === health.livenessPath;
    const isReadiness = pathname === health.readinessPath;
    if (!isLiveness && !isReadiness) return null;

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, {
        status: 405,
        headers: createHealthHeaders({ allow: "GET, HEAD" }),
      });
    }

    if (isReadiness && state === "starting") {
      try {
        await start();
      } catch {
        // The readiness response below intentionally does not expose startup details.
      }
    }

    const healthy = isLiveness ? state !== "failed" && state !== "closed" : state === "ready";
    const body =
      request.method === "HEAD" ? null : JSON.stringify({ status: healthy ? "ok" : "unavailable" });
    return new Response(body, {
      status: healthy ? 200 : 503,
      headers: createHealthHeaders(healthy ? undefined : { retryAfter: "1" }),
    });
  };

  const runRequest = async (
    handler: () => Response | Promise<Response>,
    context: FarmResponseCompletionContext = {},
  ): Promise<Response> => {
    if (state === "failed") return createFailedResponse();
    if (state === "draining" || state === "closed") return createDrainingResponse();
    await start();
    if (state !== "ready") return createDrainingResponse();

    activeRequests++;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      activeRequests--;
      notifyIdle();
    };

    try {
      const response = await handler();
      return trackResponseCompletion(response, finish, context);
    } catch (error) {
      finish();
      throw error;
    }
  };

  return {
    get state() {
      return state;
    },
    get activeRequests() {
      return activeRequests;
    },
    start,
    beginDrain,
    waitForIdle,
    close,
    forceClose,
    handleHealthRequest,
    runRequest,
  };
}

function createHealthHeaders(options: { allow?: string; retryAfter?: string } = {}): Headers {
  const headers = new Headers({
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
  if (options.allow) headers.set("allow", options.allow);
  if (options.retryAfter) headers.set("retry-after", options.retryAfter);
  return headers;
}

function createDrainingResponse(): Response {
  return new Response("Service Unavailable", {
    status: 503,
    headers: {
      "cache-control": "no-store",
      connection: "close",
      "content-type": "text/plain; charset=utf-8",
      "retry-after": "1",
      "x-content-type-options": "nosniff",
    },
  });
}

function createFailedResponse(): Response {
  return new Response("Service Unavailable", {
    status: 503,
    headers: {
      "cache-control": "no-store",
      connection: "close",
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
  });
}

function trackResponseCompletion(
  response: Response,
  finish: () => void,
  { request, onResponseFinished }: FarmResponseCompletionContext,
): Response {
  if (onResponseFinished) {
    try {
      onResponseFinished(finish);
      return response;
    } catch {
      // Fall through to Web Stream tracking when an adapter rejects registration.
    }
  }

  // A server never reads the body of a HEAD response or of an upgrade, and never sends one
  // to a client that disconnected (Bun neither reads nor cancels it), so a wrapped body
  // would keep the request counted forever.
  const signal = request?.signal;
  if (
    request?.method === "HEAD" ||
    signal?.aborted ||
    response.status < 200 ||
    response.status > 599 ||
    !response.body ||
    response.bodyUsed ||
    response.body.locked
  ) {
    finish();
    return response;
  }
  const reader = response.body.getReader();
  let released = false;
  const releaseReader = () => {
    if (released) return;
    released = true;
    reader.releaseLock();
  };
  // A disconnect after the handler returned ends the response too. Bun neither reads nor
  // cancels the body then, so cancel its source here: the producer stops instead of idling.
  const onAbort = () => {
    reader
      .cancel(signal?.reason)
      .catch(() => {
        // The body source's own cancellation failure has no one left to report to.
      })
      // cancel() keeps the lock; release it once the cancelled stream has closed.
      .finally(releaseReader);
    settle();
  };
  const settle = () => {
    signal?.removeEventListener("abort", onAbort);
    finish();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (released) {
        // The client disconnected and the source was cancelled: end the body cleanly.
        controller.close();
        return;
      }
      try {
        const result = await reader.read();
        if (result.done) {
          releaseReader();
          settle();
          controller.close();
          return;
        }
        controller.enqueue(result.value);
      } catch (error) {
        releaseReader();
        settle();
        controller.error(error);
      }
    },
    cancel(reason) {
      // A disconnect already cancelled and released the source.
      if (released) return;
      try {
        // Cancellation closes the response now; producer cleanup may finish later.
        return reader.cancel(reason);
      } finally {
        releaseReader();
        settle();
      }
    },
  });

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
