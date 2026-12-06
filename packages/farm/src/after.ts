import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingMessage, ServerResponse } from "node:http";

export type AfterCallback = () => void | Promise<void>;

/** Runtime hooks supplied by a deployment adapter. */
export interface FarmAfterPlatformContext {
  /** Keep a serverless invocation alive until the scheduled work settles. */
  waitUntil?: (promise: Promise<void>) => void;
  /** Register a callback that runs once the response has finished. */
  onResponseFinished?: (callback: () => void) => void;
}

interface AfterTask {
  result: Promise<void>;
  start: () => void;
}

interface AfterRequestState {
  completion: Promise<void>;
  /** A nested handler joined this request; callbacks wait until it settles. */
  enterHandler: () => void;
  finishResponse: () => void;
  /** One of this request's handlers returned or threw. */
  leaveHandler: () => void;
  phase: "open" | "running" | "closed";
  reportError: (error: unknown) => void;
  tasks: AfterTask[];
}

interface LazyAfterScope {
  kind: "lazy";
  context?: FarmAfterPlatformContext;
  state?: AfterRequestState;
  hasResponseHook?: boolean;
  handlerSettled: boolean;
}

type AfterScope = AfterRequestState | LazyAfterScope;

const AFTER_STORAGE = Symbol.for("@farm.js/core/after-storage");

function getAfterStorage(): AsyncLocalStorage<AfterScope> {
  const runtime = globalThis as typeof globalThis & Record<PropertyKey, unknown>;
  const existing = runtime[AFTER_STORAGE];
  if (existing instanceof AsyncLocalStorage) {
    return existing as AsyncLocalStorage<AfterScope>;
  }

  const storage = new AsyncLocalStorage<AfterScope>();
  runtime[AFTER_STORAGE] = storage;
  return storage;
}

const afterStorage = getAfterStorage();

function defaultAfterErrorReporter(error: unknown): void {
  console.error("[Farm.js] after() callback failed:", error);
}

function reportAfterError(state: AfterRequestState, error: unknown): void {
  try {
    state.reportError(error);
  } catch {
    // Error reporting must never interrupt the remaining post-response work.
  }
}

function createAfterRequestState(
  reportError: (error: unknown) => void = defaultAfterErrorReporter,
  initialHandlers = 1,
): AfterRequestState {
  // Callbacks start once the response has finished and every handler of the request has
  // settled. A Node response closes when the client disconnects, possibly while its handler is
  // still running; that handler may still call after(). The handler that creates the lifecycle
  // counts from the start, so a hook that fires early cannot start the queue under it.
  let runningHandlers = initialHandlers;
  let responseFinished = false;
  let startCallbacks!: () => void;
  const callbacksStarted = new Promise<void>((resolve) => {
    startCallbacks = resolve;
  });
  const startWhenSettled = () => {
    if (!responseFinished || runningHandlers > 0 || state.phase !== "open") return;
    // A handler that enters from here on is post-response work and cannot hold the queue.
    state.phase = "running";
    startCallbacks();
  };

  const state: AfterRequestState = {
    completion: Promise.resolve(),
    enterHandler: () => {
      runningHandlers++;
    },
    finishResponse: () => {
      responseFinished = true;
      startWhenSettled();
    },
    leaveHandler: () => {
      runningHandlers--;
      startWhenSettled();
    },
    phase: "open",
    reportError,
    tasks: [],
  };

  state.completion = callbacksStarted.then(() =>
    afterStorage.run(state, async () => {
      for (let index = 0; index < state.tasks.length; index++) {
        const task = state.tasks[index];
        task.start();
        try {
          await task.result;
        } catch (error) {
          reportAfterError(state, error);
        }
      }

      state.phase = "closed";
    }),
  );

  return state;
}

function registerPlatformLifetime(
  state: AfterRequestState,
  context: FarmAfterPlatformContext | undefined,
): void {
  if (!context?.waitUntil) return;

  try {
    context.waitUntil(state.completion);
  } catch (error) {
    reportAfterError(state, error);
  }
}

function registerResponseFinishedHook(
  state: AfterRequestState,
  context: FarmAfterPlatformContext | undefined,
): boolean {
  if (!context?.onResponseFinished) return false;

  try {
    context.onResponseFinished(state.finishResponse);
    return true;
  } catch (error) {
    reportAfterError(state, error);
    return false;
  }
}

async function runRequestHandler<T>(
  state: AfterRequestState,
  handler: () => T | Promise<T>,
): Promise<T> {
  try {
    return await afterStorage.run(state, handler);
  } finally {
    state.leaveHandler();
  }
}

function materializeAfterState(scope: LazyAfterScope): AfterRequestState {
  if (scope.state) return scope.state;
  const state = createAfterRequestState(defaultAfterErrorReporter, scope.handlerSettled ? 0 : 1);
  scope.state = state;
  registerPlatformLifetime(state, scope.context);
  scope.hasResponseHook = registerResponseFinishedHook(state, scope.context);
  return state;
}

function getActiveAfterState(): AfterRequestState | undefined {
  const store = afterStorage.getStore();
  if (!store) return undefined;
  return "kind" in store ? materializeAfterState(store) : store;
}

/**
 * Run a handler nested in a request that is already tracked, such as a dev middleware reached
 * through next(), in that request's queue. A request whose queue has completed gets its own.
 */
function runNestedRequestHandler<T>(handler: () => T | Promise<T>): Promise<T> | undefined {
  const state = getActiveAfterState();
  if (!state || state.phase === "closed") return undefined;
  state.enterHandler();
  return runRequestHandler(state, handler);
}

function finishSoon(state: AfterRequestState): void {
  setTimeout(state.finishResponse, 0);
}

function wrapResponseBody(
  response: Response,
  request: Request,
  state: AfterRequestState,
): Response {
  if (
    request.method === "HEAD" ||
    response.status < 200 ||
    response.status > 599 ||
    !response.body ||
    response.bodyUsed ||
    response.body.locked
  ) {
    finishSoon(state);
    return response;
  }

  const reader = response.body.getReader();
  let released = false;
  const releaseReader = () => {
    if (released) return;
    released = true;
    reader.releaseLock();
  };

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          releaseReader();
          controller.close();
          finishSoon(state);
          return;
        }
        controller.enqueue(chunk.value);
      } catch (error) {
        releaseReader();
        controller.error(error);
        finishSoon(state);
      }
    },
    cancel(reason) {
      try {
        // Preserve the caller's cleanup promise, but response completion must
        // not depend on whether producer-owned cancellation ever settles.
        return reader.cancel(reason);
      } finally {
        releaseReader();
        finishSoon(state);
      }
    },
  });

  return new Response(body, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
}

/**
 * Schedule non-blocking work for after the current response finishes.
 *
 * Callbacks run in registration order. A callback failure is reported without
 * changing the response or preventing later callbacks from running.
 */
export function after(callback: AfterCallback): void {
  if (typeof callback !== "function") {
    throw new TypeError("after() expects a callback function.");
  }

  const state = getActiveAfterState();
  if (!state) {
    throw new Error("after() can only be used while Farm is handling a server request.");
  }
  if (state.phase === "closed") {
    throw new Error("after() cannot schedule work after the request lifecycle has completed.");
  }

  let start!: () => void;
  const ready = new Promise<void>((resolve) => {
    start = resolve;
  });

  // Registering the continuation here preserves every request AsyncLocalStorage
  // context that is active at the after() call site.
  const result = ready.then(callback);
  state.tasks.push({ result, start });
}

/** @internal Run a Web Request handler inside Farm's post-response lifecycle. */
export async function _runWithAfterRequest(
  request: Request,
  handler: () => Response | Promise<Response>,
  context?: FarmAfterPlatformContext,
): Promise<Response> {
  const nested = runNestedRequestHandler(handler);
  if (nested) return await nested;

  const scope: LazyAfterScope = {
    kind: "lazy",
    context,
    handlerSettled: false,
  };

  try {
    const response = await afterStorage.run(scope, handler);
    scope.handlerSettled = true;
    const state = scope.state;
    if (!state) {
      if (
        context?.onResponseFinished ||
        request.method === "HEAD" ||
        response.status < 200 ||
        response.status > 599 ||
        !response.body ||
        response.bodyUsed ||
        response.body.locked
      ) {
        return response;
      }
      const streamState = materializeAfterState(scope);
      return wrapResponseBody(response, request, streamState);
    }
    state.leaveHandler();
    return scope.hasResponseHook ? response : wrapResponseBody(response, request, state);
  } catch (error) {
    scope.handlerSettled = true;
    const state = scope.state;
    if (state) {
      state.leaveHandler();
      finishSoon(state);
    }
    throw error;
  }
}

/** @internal Run a Node response handler inside Farm's post-response lifecycle. */
export async function _runWithAfterNodeResponse<T>(
  response: ServerResponse,
  handler: () => T | Promise<T>,
  context?: Pick<FarmAfterPlatformContext, "waitUntil">,
): Promise<T> {
  const nested = runNestedRequestHandler(handler);
  if (nested) return await nested;

  const state = createAfterRequestState();
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    response.off("finish", finish);
    response.off("close", finish);
    state.finishResponse();
  };

  response.once("finish", finish);
  response.once("close", finish);
  // Completion events may have fired before this middleware was entered.
  // Use the same cleanup path, deferred so the handler can register its work.
  if (response.writableEnded || response.destroyed) setTimeout(finish, 0);
  registerPlatformLifetime(state, context);

  return await runRequestHandler(state, handler);
}

/** @internal Add Farm's post-response lifecycle to a Node middleware. */
export function _withAfterNodeMiddleware(
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
    next: (error?: unknown) => void,
  ) => void | Promise<void>,
): (
  request: IncomingMessage,
  response: ServerResponse,
  next: (error?: unknown) => void,
) => Promise<void> {
  return async (request, response, next) => {
    await _runWithAfterNodeResponse(response, () => handler(request, response, next));
  };
}
