import { toNativeWebRequest } from "../web-request";
import type { IncomingMessage } from "node:http";
import { createWebRequestFromFarmRequest } from "../server/request";
import {
  createFarmRequestBodyErrorResponse,
  DEFAULT_FARM_SERVER_BODY_SIZE_LIMIT,
  parseBodySizeLimit,
  readNodeRequestBody,
  withFarmRequestClientAddress,
} from "../server-http";
import type {
  FarmMiddlewareRequest,
  MiddlewareContext,
  MiddlewareFunction,
  MiddlewareResult,
  NextFunction,
} from "./types";

/** The development server's body size limit for each request, for middleware that reads a body. */
const nodeRequestBodyLimits = new WeakMap<object, number>();

/** @internal Record the body size limit development middleware reads a request's body under. */
export function setFarmMiddlewareRequestBodyLimit(
  request: object,
  limit: number | string | undefined,
): void {
  if (limit === undefined) return;
  try {
    nodeRequestBodyLimits.set(request, parseBodySizeLimit(limit));
  } catch {
    // The server reports an invalid limit itself; middleware reads under the default.
  }
}

/** A ReadableStream that starts its source only when something reads it. */
function createLazyStream(
  open: () => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>,
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        reader ??= (await open()).getReader();
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel(reason) {
        return reader?.cancel(reason);
      },
    },
    // No read ahead: the source opens on the first read, not when the stream is made.
    { highWaterMark: 0 },
  );
}

/** Carry Farm's own properties on a request (the client address `socket`) to its copy. */
function withOwnProperties(copy: Request, original: Request): Request {
  for (const key of Reflect.ownKeys(original)) {
    const descriptor = Object.getOwnPropertyDescriptor(original, key);
    if (descriptor && !Object.prototype.hasOwnProperty.call(copy, key)) {
      Object.defineProperty(copy, key, descriptor);
    }
  }
  return copy;
}

function copyRequest(request: Request, body: ReadableStream<Uint8Array>): Request {
  return withOwnProperties(
    new Request(toNativeWebRequest(request), { body, duplex: "half" } as RequestInit & {
      duplex: "half";
    }),
    request,
  );
}

/** The request a body-preserving copy was made from, and the tee once something read it. */
interface PreservedBody {
  source: Request;
  branches?: [ReadableStream<Uint8Array>, ReadableStream<Uint8Array>];
  unread?: Request;
}

const preservedBodies = new WeakMap<Request, PreservedBody>();

/** The request each middleware request was made from, so one request keeps one identity. */
const requestOrigins = new WeakMap<object, object>();

/** @internal The request a middleware request was made from, to key state for the whole request. */
export function getFarmMiddlewareRequestOrigin(request: object): object {
  return requestOrigins.get(request) ?? request;
}

/**
 * A copy of `source` that middleware can read without taking the body from the route, as reading a
 * clone would. The body is split only when something reads it, so middleware that never does costs
 * nothing. takeFarmUnreadRequest() gives later readers the other half.
 */
export function preserveFarmMiddlewareRequestBody(source: Request): Request {
  if (!source.body || preservedBodies.has(source)) return source;
  const state: PreservedBody = { source };
  const request = copyRequest(
    source,
    createLazyStream(() => (state.branches ??= source.body!.tee())[0]),
  );
  preservedBodies.set(request, state);
  requestOrigins.set(request, getFarmMiddlewareRequestOrigin(source));
  return request;
}

/**
 * The request later middleware and the route read after middleware had `request`. For a copy from
 * preserveFarmMiddlewareRequestBody() that is the source while nothing read the body, and a copy
 * holding the unread half once something did. Any other request is passed through.
 */
export function takeFarmUnreadRequest(request: Request): Request {
  const state = preservedBodies.get(request);
  if (!state) return request;
  if (!state.branches) return state.source;
  if (!state.unread) {
    state.unread = copyRequest(state.source, state.branches[1]);
    requestOrigins.set(state.unread, getFarmMiddlewareRequestOrigin(state.source));
  }
  return state.unread;
}

/**
 * The Web Request development middleware gets for a Node request, as production middleware gets
 * one. Its body is read once through the server's per-request cache, under its body size limit,
 * which the route and every later reader share, so reading it here leaves the body for them.
 */
export function createFarmNodeMiddlewareRequest(
  node: IncomingMessage,
  url: URL,
  trustProxy: boolean,
): FarmMiddlewareRequest {
  const limit = nodeRequestBodyLimits.get(node) ?? DEFAULT_FARM_SERVER_BODY_SIZE_LIMIT;
  const request = withFarmRequestClientAddress(
    createWebRequestFromFarmRequest(node, {
      origin: url.origin,
      body: createLazyStream(async () => {
        const bytes = await readNodeRequestBody(node, limit);
        return new ReadableStream<Uint8Array>({
          start(controller) {
            if (bytes.byteLength > 0) controller.enqueue(new Uint8Array(bytes));
            controller.close();
          },
        });
      }),
    }),
    trustProxy,
    node.socket?.remoteAddress,
  ) as FarmMiddlewareRequest;
  requestOrigins.set(request, node);
  return request;
}

/**
 * The request a request-first `middleware(request, context)` receives: `ctx.request` with its body
 * preserved, and `release()` hands the context the request later readers get.
 */
export function createFarmMiddlewareRequest(ctx: MiddlewareContext): {
  request: Request;
  release(): void;
} {
  const source = ctx.request as Request;
  const request = preserveFarmMiddlewareRequestBody(source);
  return {
    request,
    release() {
      if (request !== source) {
        ctx.request = takeFarmUnreadRequest(request) as FarmMiddlewareRequest;
      }
    },
  };
}

/**
 * Run one middleware handler. A body it reads over the server's size limit answers as the route
 * would (`413`), not as a crash.
 */
export async function runMiddlewareHandler(
  handler: MiddlewareFunction,
  ctx: MiddlewareContext,
  next: NextFunction,
): Promise<MiddlewareResult> {
  try {
    return await handler(ctx, next);
  } catch (error) {
    const response = createFarmRequestBodyErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
