import { assertBrowserStableRoutePath } from "./routing/specificity";
import { copyRequestContext } from "./request-context";
import { toNativeWebRequest } from "./web-request";

interface FarmNodeAbortRequest {
  aborted?: boolean;
  once(event: "aborted", listener: () => void): unknown;
  off(event: "aborted", listener: () => void): unknown;
}

interface FarmNodeAbortResponse {
  writableEnded: boolean;
  once(event: "close" | "finish", listener: () => void): unknown;
  off(event: "close" | "finish", listener: () => void): unknown;
}

/** Share disconnect semantics between development and production Node requests. */
export function createFarmNodeRequestAbortSignal(
  req: FarmNodeAbortRequest,
  res: FarmNodeAbortResponse,
): AbortSignal {
  const controller = new AbortController();
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    req.off("aborted", abort);
    res.off("close", abortOnEarlyClose);
    res.off("finish", dispose);
    controller.signal.removeEventListener("abort", dispose);
  };
  const abort = () => controller.abort();
  const abortOnEarlyClose = () => {
    if (!res.writableEnded) abort();
    dispose();
  };

  if (req.aborted) {
    controller.abort();
    return controller.signal;
  }

  req.once("aborted", abort);
  res.once("close", abortOnEarlyClose);
  res.once("finish", dispose);
  controller.signal.addEventListener("abort", dispose, { once: true });
  return controller.signal;
}

export const DEFAULT_FARM_SERVER_BODY_SIZE_LIMIT = 10_000_000;
export const DEFAULT_FARM_SERVER_HEADERS_TIMEOUT = 60_000;
export const DEFAULT_FARM_SERVER_REQUEST_TIMEOUT = 300_000;
export const DEFAULT_FARM_SERVER_KEEP_ALIVE_TIMEOUT = 5_000;
export const DEFAULT_FARM_SERVER_GRACEFUL_SHUTDOWN_TIMEOUT = 30_000;
const MAX_FARM_SERVER_TIMEOUT = 2_147_483_647;

export type FarmServerDuration = number | `${number}${"ms" | "s" | "m" | "h"}`;

export interface FarmServerHealthConfig {
  /** Liveness endpoint. It remains healthy while a production process drains. */
  livenessPath?: string;
  /** Readiness endpoint. It returns 503 until startup completes and while draining. */
  readinessPath?: string;
}

export interface ResolvedFarmServerHealthConfig {
  enabled: boolean;
  livenessPath: string;
  readinessPath: string;
}

export interface FarmServerConfig {
  /** Maximum request body size for API routes, integrations, workflows, and uploads. */
  bodySizeLimit?: number | string;
  /**
   * Trust proxy-provided client address and request authority headers. Enable only behind a trusted proxy.
   * The client address is the last `X-Forwarded-For` hop, the one the closest proxy appended.
   */
  trustProxy?: boolean;
  /** Maximum time for a Node client to send complete request headers. */
  headersTimeout?: FarmServerDuration;
  /** Maximum time for a Node client to send the complete request. */
  requestTimeout?: FarmServerDuration;
  /** How long an idle Node keep-alive connection remains open after a response. */
  keepAliveTimeout?: FarmServerDuration;
  /** Maximum time the Node adapter drains traffic before forcing shutdown. */
  gracefulShutdownTimeout?: FarmServerDuration;
  /** Production liveness and readiness endpoints. Set to false to disable them. */
  health?: false | FarmServerHealthConfig;
}

export interface ResolvedFarmServerConfig {
  bodySizeLimit: number;
  trustProxy: boolean;
  headersTimeout: number;
  requestTimeout: number;
  keepAliveTimeout: number;
  gracefulShutdownTimeout: number;
  health: ResolvedFarmServerHealthConfig;
}

export type FarmRequestBodyErrorCode = "BODY_TOO_LARGE" | "INVALID_CONTENT_LENGTH";

/** A weak ETag for a body: FNV-1a, since an ETag is opaque and need not be cryptographic. */
export function createFarmWeakETag(body: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < body.length; index++) {
    hash ^= body.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `W/"${(hash >>> 0).toString(16).padStart(8, "0")}"`;
}

/** Apply the weak entity-tag comparison required by If-None-Match. */
export function matchesFarmIfNoneMatch(
  value: string | readonly string[] | null | undefined,
  etag: string,
): boolean {
  const expected = parseEntityTag(trimOptionalWhitespace(etag));
  if (!expected) return false;

  const values = Array.isArray(value) ? value : [value];
  const combined = values
    .filter((header): header is string => typeof header === "string")
    .join(",");
  const fieldValue = trimOptionalWhitespace(combined);
  if (!fieldValue) return false;
  if (fieldValue === "*") return true;

  let matched = false;
  let hasEntityTag = false;
  for (const candidate of splitEntityTags(fieldValue)) {
    const token = trimOptionalWhitespace(candidate);
    if (!token) continue;

    const parsed = parseEntityTag(token);
    if (!parsed) return false;
    hasEntityTag = true;
    if (parsed === expected) matched = true;
  }

  return hasEntityTag && matched;
}

function trimOptionalWhitespace(value: string): string {
  return value.replace(/^[\t ]+|[\t ]+$/g, "");
}

function parseEntityTag(value: string): string | null {
  const opaqueTag = value.startsWith("W/") ? value.slice(2) : value;
  if (opaqueTag.length < 2 || opaqueTag[0] !== '"' || opaqueTag.at(-1) !== '"') return null;

  for (let index = 1; index < opaqueTag.length - 1; index++) {
    const code = opaqueTag.charCodeAt(index);
    if (code === 0x21 || (code >= 0x23 && code <= 0x7e) || code >= 0x80) continue;
    return null;
  }

  return opaqueTag;
}

function splitEntityTags(value: string): string[] {
  const tags: string[] = [];
  let start = 0;
  let quoted = false;

  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      tags.push(value.slice(start, index));
      start = index + 1;
    }
  }

  tags.push(value.slice(start));
  return tags;
}

export class FarmRequestBodyError extends Error {
  readonly code: FarmRequestBodyErrorCode;
  readonly status: number;

  constructor(code: FarmRequestBodyErrorCode, status: number, message: string) {
    super(message);
    this.name = "FarmRequestBodyError";
    this.code = code;
    this.status = status;
  }
}

export function resolveFarmServerConfig(
  config: FarmServerConfig | ResolvedFarmServerConfig | undefined,
): ResolvedFarmServerConfig {
  const headersTimeout = parseFarmServerDuration(
    config?.headersTimeout ?? DEFAULT_FARM_SERVER_HEADERS_TIMEOUT,
    "server.headersTimeout",
  );
  const requestTimeout = parseFarmServerDuration(
    config?.requestTimeout ?? DEFAULT_FARM_SERVER_REQUEST_TIMEOUT,
    "server.requestTimeout",
  );
  if (headersTimeout > requestTimeout) {
    throw new TypeError("server.headersTimeout must not exceed server.requestTimeout");
  }

  return Object.freeze({
    bodySizeLimit: parseBodySizeLimit(
      config?.bodySizeLimit ?? DEFAULT_FARM_SERVER_BODY_SIZE_LIMIT,
      "server.bodySizeLimit",
    ),
    trustProxy: config?.trustProxy === true,
    headersTimeout,
    requestTimeout,
    keepAliveTimeout: parseFarmServerDuration(
      config?.keepAliveTimeout ?? DEFAULT_FARM_SERVER_KEEP_ALIVE_TIMEOUT,
      "server.keepAliveTimeout",
    ),
    gracefulShutdownTimeout: parseFarmServerDuration(
      config?.gracefulShutdownTimeout ?? DEFAULT_FARM_SERVER_GRACEFUL_SHUTDOWN_TIMEOUT,
      "server.gracefulShutdownTimeout",
    ),
    health: resolveFarmServerHealthConfig(config?.health),
  });
}

export function parseFarmServerDuration(
  value: FarmServerDuration,
  optionName = "duration",
): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new TypeError(`${optionName} must be a positive safe integer`);
    }
    if (value > MAX_FARM_SERVER_TIMEOUT) {
      throw new TypeError(`${optionName} must not exceed ${MAX_FARM_SERVER_TIMEOUT} milliseconds`);
    }
    return value;
  }

  const match = value
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/);
  if (!match) {
    throw new TypeError(`${optionName} must be milliseconds or a duration such as "30s" or "2m"`);
  }

  const amount = Number(match[1]);
  const unit = match[2];
  const multiplier = unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000;
  const milliseconds = Math.floor(amount * multiplier);
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw new TypeError(`${optionName} must resolve to a positive safe integer`);
  }
  if (milliseconds > MAX_FARM_SERVER_TIMEOUT) {
    throw new TypeError(`${optionName} must not exceed ${MAX_FARM_SERVER_TIMEOUT} milliseconds`);
  }
  return milliseconds;
}

function resolveFarmServerHealthConfig(
  config: false | FarmServerHealthConfig | ResolvedFarmServerHealthConfig | undefined,
): ResolvedFarmServerHealthConfig {
  if (config === false || (config && "enabled" in config && config.enabled === false)) {
    return Object.freeze({
      enabled: false,
      livenessPath: "/_farm/health/live",
      readinessPath: "/_farm/health/ready",
    });
  }

  const livenessPath = normalizeHealthPath(
    config?.livenessPath ?? "/_farm/health/live",
    "server.health.livenessPath",
  );
  const readinessPath = normalizeHealthPath(
    config?.readinessPath ?? "/_farm/health/ready",
    "server.health.readinessPath",
  );
  if (livenessPath === readinessPath) {
    throw new TypeError("server.health livenessPath and readinessPath must be different");
  }

  return Object.freeze({ enabled: true, livenessPath, readinessPath });
}

function normalizeHealthPath(value: string, optionName: string): string {
  const path = value.trim();
  if (!path.startsWith("/") || path.includes("?") || path.includes("#") || path.includes("*")) {
    throw new TypeError(`${optionName} must be an absolute pathname without a query or wildcard`);
  }
  const normalized = path.length > 1 ? path.replace(/\/+$/, "") || "/" : path;
  assertBrowserStableRoutePath(normalized);
  return normalized;
}

export function parseBodySizeLimit(value: number | string, optionName = "bodySizeLimit"): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new TypeError(`${optionName} must be a positive safe integer`);
    }
    return value;
  }

  const match = value
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|kib|mib|gib)?$/);
  if (!match) {
    throw new TypeError(`${optionName} must be bytes or a size string such as "500kb" or "10mb"`);
  }

  const amount = Number(match[1]);
  const unit = match[2] ?? "b";
  const multiplier: Record<string, number> = {
    b: 1,
    kb: 1_000,
    mb: 1_000_000,
    gb: 1_000_000_000,
    kib: 1_024,
    mib: 1_048_576,
    gib: 1_073_741_824,
  };
  const bytes = Math.floor(amount * multiplier[unit]);

  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new TypeError(`${optionName} must resolve to a positive safe integer`);
  }

  return bytes;
}

/**
 * Attach the caller's address as `request.socket.remoteAddress`, the shape Farm's
 * middleware and integrations read it from.
 *
 * A web Request carries no socket, so the address comes from a trusted proxy or
 * from the server adapter's own connection. Never invent one: reporting
 * `127.0.0.1` used to make every visitor look like the same client, which
 * collapsed per-client rate limiting into one shared bucket. Leave it undefined
 * so a consumer can tell that it does not know.
 */
export function withFarmRequestClientAddress<T extends Request>(
  request: T,
  trustProxy: boolean,
  clientAddress: string | undefined,
): T {
  const requestWithShape = request as T & {
    socket?: { remoteAddress?: string };
  };

  if (!requestWithShape.socket) {
    // The trusted proxy appends the address it saw, so that hop is the last
    // one. Anything before it was sent by the client and can be anything.
    const forwardedFor = trustProxy
      ? request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim()
      : undefined;
    try {
      requestWithShape.socket = { remoteAddress: forwardedFor || clientAddress || undefined };
    } catch {
      // Some Request implementations may not be extensible.
    }
  }

  return requestWithShape;
}

/**
 * Clones of a request, kept alive for as long as the request itself.
 *
 * The undici in Node 22.13 to 22.20 (before undici 6.22.0) and early Node 24 registers a clone for
 * finalization with the original's body stream: once the clone is garbage collected, an original
 * nobody has read yet is cancelled and reads as an empty or already-used body. Farm reads a clone
 * (to parse typed input, or to let a guard see the body) and hands the original on to the route,
 * so a collection in between lost the route's body.
 */
const liveRequestClones = new WeakMap<Request, Request[]>();

/** `request.clone()` whose clone cannot cancel the original's body when it is collected. */
export function cloneFarmRequest(request: Request): Request {
  const cloned = request.clone();
  if (request.body) {
    const clones = liveRequestClones.get(request);
    if (clones) clones.push(cloned);
    else liveRequestClones.set(request, [cloned]);
  }
  return cloned;
}

export function cloneFarmRequestWithContext(request: Request): Request {
  const cloned = cloneFarmRequest(request);
  copyRequestContext(request, cloned);
  return cloned;
}

export async function bufferFarmRequestBody(request: Request, limit: number): Promise<Request> {
  if (request.method === "GET" || request.method === "HEAD" || request.body === null) {
    return request;
  }

  return consumeFarmRequestBody(request, limit, (chunks, total) => {
    const chunk = chunks.length === 1 ? chunks[0] : undefined;
    // A Uint8Array subclass can override the getters for its backing buffer and view bounds.
    const buffer =
      chunk instanceof Uint8Array ? Reflect.get(Uint8Array.prototype, "buffer", chunk) : undefined;
    // Node 22 snapshots the view through the buffer's slice and species constructor.
    // Only a plain, fixed-length ArrayBuffer can use that path.
    const body =
      buffer instanceof ArrayBuffer &&
      Object.getPrototypeOf(buffer) === ArrayBuffer.prototype &&
      Reflect.ownKeys(buffer).length === 0 &&
      !("resizable" in buffer && buffer.resizable) &&
      Reflect.get(Uint8Array.prototype, "byteLength", chunk) === total
        ? new Uint8Array(buffer, Reflect.get(Uint8Array.prototype, "byteOffset", chunk), total)
        : assembleBody(chunks, total).buffer;
    const buffered = new Request(toNativeWebRequest(request), {
      // oxlint-disable-next-line unicorn/no-invalid-fetch-options -- GET and HEAD return above.
      body,
    });
    copyRequestContext(request, buffered);
    return buffered;
  });
}

/** Returns independently owned bytes spanning their entire buffer. */
export function readFarmRequestBody(
  request: Request,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  return consumeFarmRequestBody(request, limit, assembleBody);
}

async function consumeFarmRequestBody<T>(
  request: Request,
  limit: number,
  consume: (chunks: Uint8Array[], total: number) => T,
): Promise<T> {
  try {
    validateContentLength(request.headers.get("content-length"), limit);
  } catch (error) {
    // A cloned Request is a tee branch: its cancellation may wait for the
    // untouched branch. Rejection must not wait for producer-owned cleanup.
    void request.body?.cancel(error).catch(() => {});
    throw error;
  }
  throwIfAborted(request.signal);
  if (!request.body) return consume([], 0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const cancelBodyRead = () => {
    void reader.cancel(request.signal.reason).catch(() => {});
  };
  request.signal.addEventListener("abort", cancelBodyRead, { once: true });

  try {
    while (true) {
      throwIfAborted(request.signal);
      const { done, value } = await reader.read();
      // Cancellation resolves a pending read as EOF, not necessarily an error.
      throwIfAborted(request.signal);
      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > limit) {
        const error = new FarmRequestBodyError("BODY_TOO_LARGE", 413, "Request body is too large");
        void reader.cancel(error).catch(() => {});
        throw error;
      }
      chunks.push(value);
    }
  } catch (error) {
    if (request.signal.aborted) throwIfAborted(request.signal);
    throw error;
  } finally {
    request.signal.removeEventListener("abort", cancelBodyRead);
    reader.releaseLock();
  }

  return consume(chunks, total);
}

function assembleBody(chunks: Uint8Array[], total: number): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * A Node request's body can be read once. A guard that reads it (an integration's
 * protectedRoutes check, say) and the handler that runs next both call readNodeRequestBody,
 * so the bytes are kept per request and the second reader gets the same ones instead of
 * waiting on a stream that already ended.
 */
const nodeRequestBodies = new WeakMap<object, Promise<Buffer>>();

export async function readNodeRequestBody(
  request: Parameters<typeof readNodeRequestBodyOnce>[0],
  limit: number,
): Promise<Buffer> {
  let body = nodeRequestBodies.get(request);
  if (!body) {
    body = readNodeRequestBodyOnce(request, limit);
    nodeRequestBodies.set(request, body);
  }
  const bytes = await body;
  if (bytes.byteLength > limit) {
    throw new FarmRequestBodyError("BODY_TOO_LARGE", 413, "Request body is too large");
  }
  return bytes;
}

/**
 * The body readNodeRequestBody() kept for this request, as a stream, or undefined when nothing
 * read it. A Request made after middleware read the body must stream these bytes: the Node
 * stream has already ended.
 */
export function streamReadNodeRequestBody(request: object): ReadableStream<Uint8Array> | undefined {
  const body = nodeRequestBodies.get(request);
  if (!body) return undefined;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const bytes = await body;
        if (bytes.byteLength > 0) controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

async function readNodeRequestBodyOnce(
  request: {
    headers: Record<string, string | string[] | undefined>;
    on(event: "data", listener: (chunk: unknown) => void): unknown;
    on(event: "end", listener: () => void): unknown;
    on(event: "error", listener: (error: Error) => void): unknown;
    removeListener?(event: string, listener: (...args: any[]) => void): unknown;
    resume?(): unknown;
  },
  limit: number,
): Promise<Buffer> {
  const rawContentLength = request.headers["content-length"];
  const contentLength = Array.isArray(rawContentLength) ? rawContentLength[0] : rawContentLength;
  try {
    validateContentLength(contentLength, limit);
  } catch (error) {
    request.resume?.();
    throw error;
  }

  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      request.removeListener?.("data", onData);
      request.removeListener?.("end", onEnd);
      request.removeListener?.("error", onError);
    };
    const rejectOnce = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      request.resume?.();
      reject(error);
    };
    const onData = (chunk: unknown) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as any);
      total += bytes.byteLength;
      if (total > limit) {
        rejectOnce(new FarmRequestBodyError("BODY_TOO_LARGE", 413, "Request body is too large"));
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, total));
    };
    const onError = (error: Error) => rejectOnce(error);

    request.on("data", onData);
    request.on("end", onEnd);
    request.on("error", onError);
  });
}

/**
 * A Web body over a Node request that reads nothing until it is pulled. It reads through
 * readNodeRequestBody, so whatever reads it first (the handler, or the MCP observer that looks
 * for tools/call messages before it) leaves the same bytes to the routes that run after a
 * handler declines the request.
 */
export function createFarmNodeRequestBodyStream(
  request: Parameters<typeof readNodeRequestBody>[0],
  limit: number,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const bytes = await readNodeRequestBody(request, limit);
        if (bytes.byteLength > 0) controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    },
    // No eager pull: the request stays untouched until something reads the body.
    { highWaterMark: 0 },
  );
}

export function createFarmRequestBodyErrorResponse(error: unknown): Response | null {
  if (!(error instanceof FarmRequestBodyError)) return null;

  return new Response(error.status === 413 ? "Payload Too Large" : "Bad Request", {
    status: error.status,
    headers: {
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
  });
}

function validateContentLength(value: string | null | undefined, limit: number): void {
  const contentLength = value?.trim();
  if (!contentLength) return;
  if (!/^\d+$/.test(contentLength)) {
    throw new FarmRequestBodyError("INVALID_CONTENT_LENGTH", 400, "Invalid content-length header");
  }
  if (Number(contentLength) > limit) {
    throw new FarmRequestBodyError("BODY_TOO_LARGE", 413, "Request body is too large");
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  throw new DOMException("The operation was aborted", "AbortError");
}
