import type {
  FarmImageFormat,
  FarmImageLocalPattern,
  FarmImageRemotePattern,
  ResolvedFarmImageConfig,
} from "./image-config";
import { matchesFarmIfNoneMatch } from "./server-http";
import { matchesImagePathPattern } from "./image-pattern";
import { FARM_ANONYMOUS_CLIENT_ADDRESS } from "./anonymous-client-address";
import { isPrivateAddress } from "./private-address";

export interface FarmImageTransformInput {
  source: Uint8Array;
  sourceUrl: URL;
  sourceType: string;
  width: number;
  quality: number;
  accept: string;
  formats: readonly FarmImageFormat[];
  signal: AbortSignal;
  /**
   * Byte ceiling for any source the transformer fetches itself. Supplied by the
   * image handler; transformers that re-fetch the origin (Cloudflare) must
   * enforce it, since they bypass the handler's bounded read.
   */
  maximumResponseBody?: number;
}

export interface FarmImageTransformResult {
  body: Uint8Array;
  contentType: string;
}

export type FarmImageTransformer = (
  input: FarmImageTransformInput,
) => Promise<FarmImageTransformResult>;

export interface CreateFarmImageHandlerOptions {
  fetch?: typeof globalThis.fetch;
  /** Node-only fetcher that validates the DNS result used for remote connections. @internal */
  fetchRemote?: typeof globalThis.fetch;
  transform: FarmImageTransformer;
  validateRemoteUrl?: (url: URL) => void | Promise<void>;
  /** Adapter-owned origin for local asset fetches. Never derive this from request headers. @internal */
  trustedLocalOrigin?: string | URL | (() => string | URL | undefined);
  onError?: (error: unknown, request: Request) => void;
  /** Most images to keep. By default only their size counts. */
  cacheEntries?: number;
}

export interface FarmImageHandlerContext {
  /** Adapter-owned origin for this request. Never derive this from request headers. @internal */
  trustedLocalOrigin?: string | URL;
}

export type FarmImageHandler = (
  request: Request,
  context?: FarmImageHandlerContext,
) => Promise<Response | null>;

type OptimizedImage = FarmImageTransformResult & {
  etag: string;
  cacheControl: string;
  /** When to read the source again. The image is kept, for when the source is still the same. */
  expiresAt: number;
  sourceHash: string;
};

type FarmImageRequestErrorCode =
  | "BODY_TOO_LARGE"
  | "DISALLOWED_SOURCE"
  | "INVALID_METHOD"
  | "INVALID_PARAMETER"
  | "PRIVATE_SOURCE"
  | "SOURCE_UNAVAILABLE"
  | "TOO_MANY_REDIRECTS"
  | "UNSUPPORTED_IMAGE";

export class FarmImageRequestError extends Error {
  readonly code: FarmImageRequestErrorCode;
  readonly status: number;

  constructor(code: FarmImageRequestErrorCode, status: number, message: string) {
    super(message);
    this.name = "FarmImageRequestError";
    this.code = code;
    this.status = status;
  }
}

export function createFarmImageHandler(
  config: ResolvedFarmImageConfig,
  options: CreateFarmImageHandlerOptions,
): FarmImageHandler {
  const fetcher = options.fetch ?? globalThis.fetch;
  const cache = new FarmImageMemoryCache(options.cacheEntries);
  // Identical concurrent misses share one fetch + transform. Without this a
  // burst for an uncached image (a new page going live, a CDN cold start)
  // fetches the origin and runs the codec once per request.
  const inflight = new Map<string, InflightOptimization>();
  const allowedWidths = new Set([...config.deviceSizes, ...config.imageSizes]);
  const allowedQualities = new Set(config.qualities);
  const reportError = (error: unknown, request: Request) => {
    if (error instanceof FarmImageRequestError || isAbortError(error)) return;
    try {
      options.onError?.(error, request);
    } catch {
      // Error reporting must not replace the optimizer's sanitized response.
    }
  };

  return async function handleFarmImage(request, context): Promise<Response | null> {
    const requestUrl = new URL(request.url);
    if (requestUrl.pathname !== config.path) return null;

    try {
      const trustedLocalOrigin = resolveTrustedLocalOrigin(
        context?.trustedLocalOrigin ?? options.trustedLocalOrigin,
      );
      if (config.provider === "none") {
        throw new FarmImageRequestError(
          "DISALLOWED_SOURCE",
          404,
          "The Farm image optimizer is disabled",
        );
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        throw new FarmImageRequestError(
          "INVALID_METHOD",
          405,
          "The Farm image optimizer only accepts GET and HEAD",
        );
      }

      const sourceUrl = resolveImageSourceUrl(requestUrl, trustedLocalOrigin, config);
      const width = parseAllowedInteger(requestUrl.searchParams.get("w"), allowedWidths, "width");
      const quality = parseAllowedInteger(
        requestUrl.searchParams.get("q"),
        allowedQualities,
        "quality",
      );
      const accept = request.headers.get("accept") ?? "";
      // Key on the format the Accept header negotiates to, not the header text.
      // Both transformers derive their output from `selectOutputFormat(accept,
      // formats)` alone, or its animated form, so every header that negotiates to
      // the same formats produces byte-identical output. Keying on the raw header
      // let a caller vary it freely (`image/webp,*/*;q=0.8`, reordered lists, extra
      // params) and force an uncached fetch and transform each time.
      const negotiatedFormat = selectOutputFormat(accept, config.formats) ?? "";
      const animatedFormat = _selectAnimatedOutputFormat(accept, config.formats) ?? "";
      const cacheKey = `${sourceUrl.href}\n${width}\n${quality}\n${negotiatedFormat}\n${animatedFormat}`;
      const kept = cache.get(cacheKey);
      let optimized = kept && kept.expiresAt > Date.now() ? kept : undefined;

      if (!optimized) {
        optimized = await runCoalesced(inflight, cacheKey, request.signal, async (signal) => {
          try {
            const fetchedSource = await fetchImageSource(
              sourceUrl,
              requestUrl.origin,
              trustedLocalOrigin,
              config,
              fetcher,
              options.fetchRemote,
              options.validateRemoteUrl,
              signal,
            );
            const source = await readResponseWithLimit(
              fetchedSource.response,
              config.maximumResponseBody,
            );
            const sourceType = detectImageContentType(source);
            validateSourceType(sourceType, config);
            const sourceHash = await hashImageSource(source);
            throwIfAborted(signal);
            // Encoding takes far longer than reading the source, and most sources never change.
            if (kept?.sourceHash === sourceHash) {
              const entry = { ...kept, expiresAt: getExpiry(config) };
              cache.set(cacheKey, entry);
              return entry;
            }

            const result = await options.transform({
              source,
              sourceUrl: fetchedSource.url,
              sourceType,
              width,
              quality,
              accept,
              formats: config.formats,
              signal,
              maximumResponseBody: config.maximumResponseBody,
            });
            throwIfAborted(signal);
            validateTransformedResult(result, config);

            const entry = {
              ...result,
              etag: createImageEtag(result.body),
              cacheControl: `public, max-age=${config.minimumCacheTTL}, stale-while-revalidate=${Math.max(
                config.minimumCacheTTL,
                60,
              )}`,
              expiresAt: getExpiry(config),
              sourceHash,
            };
            cache.set(cacheKey, entry);
            return entry;
          } catch (error) {
            if (!kept || signal.aborted) throw error;
            // An answer about the image counts. After any other failure, such as a host that is
            // down, the image that is kept is better than none.
            if (error instanceof FarmImageRequestError && error.code !== "SOURCE_UNAVAILABLE") {
              cache.delete(cacheKey);
              throw error;
            }
            reportError(error, request);
            const entry = { ...kept, expiresAt: getRetryTime(config) };
            cache.set(cacheKey, entry);
            return entry;
          }
        });
      }

      return createOptimizedImageResponse(request, optimized);
    } catch (error) {
      reportError(error, request);
      return createFarmImageErrorResponse(error);
    }
  };
}

/** Mirrors the `images.maximumResponseBody` default ("10mb"). */
const DEFAULT_IMAGE_TRANSFORM_BODY_LIMIT = 10 * 1024 * 1024;

export function createCloudflareImageTransformer(
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): FarmImageTransformer {
  return async ({ sourceUrl, width, quality, accept, formats, signal, maximumResponseBody }) => {
    const format = selectOutputFormat(accept, formats);
    // Cloudflare resizing works by letting the edge fetch the origin, so this
    // request cannot reuse the bytes the handler already read. It still must not
    // be a weaker fetch than the validated one: `redirect: "manual"` keeps it
    // from silently following a hop the handler never validated, and the body is
    // read under the same ceiling as the handler's own read.
    const response = await fetcher(sourceUrl, {
      signal,
      redirect: "manual",
      headers: { accept: "image/*" },
      cf: {
        image: {
          fit: "scale-down",
          width,
          quality,
          ...(format ? { format: format === "image/avif" ? "avif" : "webp" } : {}),
        },
      },
    } as RequestInit);

    if (response.status >= 300 && response.status < 400) {
      void cancelResponseBody(response);
      throw new FarmImageRequestError(
        "UNSUPPORTED_IMAGE",
        502,
        "Source image redirected after validation",
      );
    }

    if (!response.ok) {
      throw new FarmImageRequestError(
        getSourceErrorCode(response.status),
        response.status === 404 ? 404 : 502,
        "Cloudflare could not transform the source image",
      );
    }

    const body = await readResponseWithLimit(
      response,
      maximumResponseBody ?? DEFAULT_IMAGE_TRANSFORM_BODY_LIMIT,
    );
    return {
      body,
      contentType:
        normalizeImageContentType(response.headers.get("content-type")) ||
        detectImageContentType(body),
    };
  };
}

export function selectOutputFormat(
  accept: string,
  formats: readonly FarmImageFormat[],
): FarmImageFormat | undefined {
  const qualityByFormat = new Map<string, number>();

  for (const range of accept.split(",")) {
    const [rawType, ...parameters] = range.split(";");
    const type = rawType.trim().toLowerCase();
    if (!type) continue;

    let quality = 1;
    for (const parameter of parameters) {
      const [rawName, rawValue] = parameter.split("=", 2);
      if (rawName.trim().toLowerCase() !== "q") continue;
      const parsed = Number(rawValue?.trim());
      quality = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
      break;
    }

    qualityByFormat.set(type, Math.max(qualityByFormat.get(type) ?? 0, quality));
  }

  let selected: FarmImageFormat | undefined;
  let selectedQuality = 0;
  for (const format of formats) {
    const quality = qualityByFormat.get(format) ?? 0;
    if (quality > selectedQuality) {
      selected = format;
      selectedQuality = quality;
    }
  }
  return selected;
}

/**
 * @internal The format for a source with more than one frame. Sharp writes AVIF as one still
 * picture, with the frames of an animation below each other.
 */
export function _selectAnimatedOutputFormat(
  accept: string,
  formats: readonly FarmImageFormat[],
): FarmImageFormat | undefined {
  return selectOutputFormat(
    accept,
    formats.filter((format) => format !== "image/avif"),
  );
}

/**
 * @deprecated Use `isPrivateAddress` from `@farm.js/core/safe-fetch`, which classifies the same
 * addresses for any server-side fetch.
 */
export const isPrivateImageAddress: (address: string) => boolean = isPrivateAddress;

function parseAllowedInteger(
  raw: string | null,
  allowed: ReadonlySet<number>,
  name: string,
): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new FarmImageRequestError(
      "INVALID_PARAMETER",
      400,
      `Image ${name} must be an allowed integer`,
    );
  }
  const value = Number(raw);
  if (!allowed.has(value)) {
    throw new FarmImageRequestError("INVALID_PARAMETER", 400, `Image ${name} is not configured`);
  }
  return value;
}

function resolveImageSourceUrl(
  requestUrl: URL,
  trustedLocalOrigin: string | undefined,
  config: ResolvedFarmImageConfig,
): URL {
  const raw = requestUrl.searchParams.get("url");
  if (!raw || raw.length > 4096 || raw.startsWith("//")) {
    throw new FarmImageRequestError("INVALID_PARAMETER", 400, "Invalid image source URL");
  }

  let sourceUrl: URL;
  try {
    sourceUrl = raw.startsWith("/")
      ? new URL(raw, trustedLocalOrigin ?? requestUrl.origin)
      : new URL(raw);
  } catch {
    throw new FarmImageRequestError("INVALID_PARAMETER", 400, "Invalid image source URL");
  }

  validateImageSourceUrl(sourceUrl, requestUrl.origin, trustedLocalOrigin, config);
  return sourceUrl;
}

function validateImageSourceUrl(
  sourceUrl: URL,
  requestOrigin: string,
  trustedLocalOrigin: string | undefined,
  config: ResolvedFarmImageConfig,
): void {
  if (sourceUrl.protocol !== "http:" && sourceUrl.protocol !== "https:") {
    throw new FarmImageRequestError("DISALLOWED_SOURCE", 400, "Unsupported image protocol");
  }
  if (sourceUrl.username || sourceUrl.password || sourceUrl.hash) {
    throw new FarmImageRequestError("DISALLOWED_SOURCE", 400, "Unsafe image source URL");
  }

  // The request's origin comes from its Host header, which the client chooses. Where the adapter
  // knows this server's own origin, only that origin is local: a source that merely matches the
  // Host it was sent is remote and must match remotePatterns. Without one (a platform that routes
  // by Host), the request origin stands in for it.
  const isLocalSource = sourceUrl.origin === (trustedLocalOrigin ?? requestOrigin);
  if (isLocalSource) {
    if (
      sourceUrl.pathname === config.path ||
      !matchesLocalPatterns(sourceUrl, config.localPatterns)
    ) {
      throw new FarmImageRequestError(
        "DISALLOWED_SOURCE",
        400,
        "Local image source is not allowed",
      );
    }
    if (sourceUrl.origin === trustedLocalOrigin) return;
  } else if (!matchesRemoteSource(sourceUrl, config)) {
    throw new FarmImageRequestError("DISALLOWED_SOURCE", 400, "Remote image source is not allowed");
  }
  if (!config.dangerouslyAllowLocalIP && isPrivateAddress(sourceUrl.hostname)) {
    throw new FarmImageRequestError("PRIVATE_SOURCE", 400, "Private image source is not allowed");
  }
}

async function fetchImageSource(
  initialUrl: URL,
  requestOrigin: string,
  trustedLocalOrigin: string | undefined,
  config: ResolvedFarmImageConfig,
  fetcher: typeof globalThis.fetch,
  fetchRemote: typeof globalThis.fetch | undefined,
  validateRemoteUrl: CreateFarmImageHandlerOptions["validateRemoteUrl"],
  signal: AbortSignal,
): Promise<{ response: Response; url: URL }> {
  let currentUrl = initialUrl;

  for (let redirectCount = 0; ; redirectCount += 1) {
    throwIfAborted(signal);
    const isTrustedLocal = currentUrl.origin === trustedLocalOrigin;
    // Resolves the hostname, so only before a request to it, not for an image that is kept.
    if (!isTrustedLocal && !config.dangerouslyAllowLocalIP) await validateRemoteUrl?.(currentUrl);
    const sourceFetcher = isTrustedLocal ? fetcher : (fetchRemote ?? fetcher);
    const response = await sourceFetcher(currentUrl, {
      method: "GET",
      redirect: "manual",
      signal,
      headers: {
        accept: "image/avif,image/webp,image/*,*/*;q=0.8",
        "user-agent": "Farm.js Image Optimizer",
        // This server fetching from itself arrives from a loopback address.
        // Mark it so the app sees an anonymous visitor, not a trusted local one.
        ...(isTrustedLocal ? { [FARM_IMAGE_SOURCE_HEADER]: getFarmImageSourceToken() } : {}),
      },
    });

    if (![301, 302, 303, 307, 308].includes(response.status)) {
      if (!response.ok) {
        await cancelResponseBody(response);
        throw new FarmImageRequestError(
          getSourceErrorCode(response.status),
          response.status === 404 ? 404 : 502,
          "Could not fetch source image",
        );
      }
      return { response, url: currentUrl };
    }

    if (redirectCount >= config.maximumRedirects) {
      await cancelResponseBody(response);
      throw new FarmImageRequestError(
        "TOO_MANY_REDIRECTS",
        400,
        "Source image exceeded the redirect limit",
      );
    }
    const location = response.headers.get("location");
    if (!location || !URL.canParse(location, currentUrl)) {
      await cancelResponseBody(response);
      throw new FarmImageRequestError("UNSUPPORTED_IMAGE", 502, "Invalid image redirect");
    }
    await cancelResponseBody(response);
    currentUrl = new URL(location, currentUrl);
    validateImageSourceUrl(currentUrl, requestOrigin, trustedLocalOrigin, config);
  }
}

// Request Timeout, Too Early and Too Many Requests. Any other 4xx is an answer about the image.
const TEMPORARY_STATUSES = new Set([408, 425, 429]);

function getSourceErrorCode(status: number): "SOURCE_UNAVAILABLE" | "UNSUPPORTED_IMAGE" {
  return status >= 500 || TEMPORARY_STATUSES.has(status)
    ? "SOURCE_UNAVAILABLE"
    : "UNSUPPORTED_IMAGE";
}

const FARM_IMAGE_SOURCE_HEADER = "x-farm-image-source";
const FARM_IMAGE_SOURCE_TOKEN = Symbol.for("farm.image.sourceToken");

// Per process, shared by every copy of this module. Knowing it only lets a
// caller be treated as anonymous, never as trusted.
function getFarmImageSourceToken(): string {
  const state = globalThis as typeof globalThis & { [FARM_IMAGE_SOURCE_TOKEN]?: string };
  return (state[FARM_IMAGE_SOURCE_TOKEN] ??= globalThis.crypto.randomUUID());
}

/**
 * @internal The adapter context for an incoming request. The optimizer's own fetch of a local
 * source acts for any visitor, and its cached result is served to all of them, so it reports
 * an anonymous client address instead of the loopback address it connects from.
 */
export function _withFarmImageSourceClientAddress<T extends { clientAddress?: string }>(
  request: Request,
  context: T | undefined,
): T | undefined {
  const token = (globalThis as { [FARM_IMAGE_SOURCE_TOKEN]?: string })[FARM_IMAGE_SOURCE_TOKEN];
  if (!token || request.headers.get(FARM_IMAGE_SOURCE_HEADER) !== token) return context;
  return { ...context, clientAddress: FARM_ANONYMOUS_CLIENT_ADDRESS } as T;
}

function resolveTrustedLocalOrigin(
  configured: CreateFarmImageHandlerOptions["trustedLocalOrigin"],
): string | undefined {
  const value = typeof configured === "function" ? configured() : configured;
  if (!value) return undefined;

  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("trustedLocalOrigin must use http or https");
  }
  return url.origin;
}

type InflightOptimization = {
  promise: Promise<OptimizedImage>;
  controller: AbortController;
  waiters: number;
};

/**
 * Share one in-flight optimization between identical concurrent requests.
 *
 * The shared work runs under its own AbortController rather than any single
 * request's signal, so one caller going away cannot cancel the image everyone
 * else is waiting for. The controller is aborted only when the last waiter
 * leaves, so an abandoned burst still stops promptly.
 */
async function runCoalesced(
  inflight: Map<string, InflightOptimization>,
  key: string,
  requestSignal: AbortSignal,
  run: (signal: AbortSignal) => Promise<OptimizedImage>,
): Promise<OptimizedImage> {
  let entry = inflight.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: InflightOptimization = {
      controller,
      waiters: 0,
      promise: undefined as unknown as Promise<OptimizedImage>,
    };
    created.promise = run(controller.signal).finally(() => {
      if (inflight.get(key) === created) inflight.delete(key);
    });
    // Every waiter can detach before the shared work settles: an already
    // aborted request returns early without ever attaching to this promise,
    // and the last waiter leaving aborts the controller. Keep one no-op
    // handler so that rejection is never reported as unhandled. Waiters still
    // observe it, because this does not replace the promise they await.
    created.promise.catch(() => {});
    inflight.set(key, created);
    entry = created;
  }

  const pending = entry;
  pending.waiters += 1;
  try {
    return await raceRequestAbort(pending.promise, requestSignal);
  } finally {
    pending.waiters -= 1;
    if (pending.waiters === 0 && inflight.get(key) === pending) {
      inflight.delete(key);
      pending.controller.abort();
    }
  }
}

function raceRequestAbort(
  promise: Promise<OptimizedImage>,
  signal: AbortSignal,
): Promise<OptimizedImage> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("Aborted"));

  return new Promise<OptimizedImage>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function readResponseWithLimit(response: Response, limit: number): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > limit) {
    // Cleanup (including an unread tee branch) must not delay the size rejection.
    void cancelResponseBody(response);
    throw new FarmImageRequestError("BODY_TOO_LARGE", 413, "Source image is too large");
  }

  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > limit) {
        const error = new FarmImageRequestError("BODY_TOO_LARGE", 413, "Source image is too large");
        void reader.cancel(error).catch(() => {});
        throw error;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Cleanup must not replace the request error or redirect result.
  }
}

function detectImageContentType(bytes: Uint8Array): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 6) {
    const signature = new TextDecoder().decode(bytes.slice(0, 6));
    if (signature === "GIF87a" || signature === "GIF89a") return "image/gif";
  }
  if (bytes.length >= 12) {
    const riff = new TextDecoder().decode(bytes.slice(0, 4));
    const webp = new TextDecoder().decode(bytes.slice(8, 12));
    if (riff === "RIFF" && webp === "WEBP") return "image/webp";
    const box = new TextDecoder().decode(bytes.slice(4, 12));
    if (box.startsWith("ftypavif") || box.startsWith("ftypavis")) return "image/avif";
  }

  const prefix = new TextDecoder().decode(bytes.slice(0, 512)).trimStart().toLowerCase();
  if (prefix.startsWith("<svg") || (prefix.startsWith("<?xml") && prefix.includes("<svg"))) {
    return "image/svg+xml";
  }
  return "";
}

function validateSourceType(type: string, config: ResolvedFarmImageConfig): void {
  if (!type || (type === "image/svg+xml" && !config.dangerouslyAllowSVG)) {
    throw new FarmImageRequestError("UNSUPPORTED_IMAGE", 415, "Unsupported source image");
  }
}

function validateTransformedResult(
  result: FarmImageTransformResult,
  config: ResolvedFarmImageConfig,
): void {
  if (!(result.body instanceof Uint8Array) || result.body.byteLength === 0) {
    throw new Error("The image transformer returned an empty response");
  }
  if (result.body.byteLength > config.maximumResponseBody) {
    throw new FarmImageRequestError("BODY_TOO_LARGE", 413, "Optimized image is too large");
  }
  const contentType = normalizeImageContentType(result.contentType);
  if (!contentType || (contentType === "image/svg+xml" && !config.dangerouslyAllowSVG)) {
    throw new Error("The image transformer returned an unsupported content type");
  }
  // The type a transformer claims (for Cloudflare, an upstream header) is not
  // proof. Serve the bytes only as the type they actually are.
  if (detectImageContentType(result.body) !== contentType) {
    throw new Error("The image transformer returned bytes that do not match their content type");
  }
  result.contentType = contentType;
}

const OPTIMIZED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/svg+xml",
]);

/**
 * The single image type `value` names, or "" for anything else. A list such as
 * `image/png, image/svg+xml` is not one type: a browser may render it as the
 * last one, which turns a "png" into a scriptable SVG.
 */
function normalizeImageContentType(value: string | null): string {
  const type = value?.split(";", 1)[0].trim().toLowerCase() ?? "";
  return OPTIMIZED_IMAGE_TYPES.has(type) ? type : "";
}

function matchesRemoteSource(url: URL, config: ResolvedFarmImageConfig): boolean {
  if (config.domains.includes(url.hostname.toLowerCase())) return true;
  return config.remotePatterns.some((pattern) => matchesRemotePattern(url, pattern));
}

function matchesRemotePattern(url: URL, pattern: FarmImageRemotePattern): boolean {
  return (
    (!pattern.protocol || url.protocol === `${pattern.protocol}:`) &&
    matchesHostname(url.hostname, pattern.hostname) &&
    (pattern.port === undefined || url.port === pattern.port) &&
    matchesImagePathPattern(url.pathname, pattern) &&
    (pattern.search === undefined || url.search === pattern.search)
  );
}

function matchesLocalPatterns(url: URL, patterns: readonly FarmImageLocalPattern[]): boolean {
  return patterns.some(
    (pattern) =>
      matchesImagePathPattern(url.pathname, pattern) &&
      (pattern.search === undefined || url.search === pattern.search),
  );
}

function matchesHostname(hostname: string, pattern: string): boolean {
  const normalizedHostname = hostname.toLowerCase();
  const normalizedPattern = pattern.toLowerCase();
  if (normalizedPattern.startsWith("**.")) {
    const suffix = normalizedPattern.slice(3);
    return normalizedHostname === suffix || normalizedHostname.endsWith(`.${suffix}`);
  }
  if (normalizedPattern.startsWith("*.")) {
    const suffix = normalizedPattern.slice(2);
    const prefix = normalizedHostname.slice(0, -(suffix.length + 1));
    return normalizedHostname.endsWith(`.${suffix}`) && !!prefix && !prefix.includes(".");
  }
  return normalizedHostname === normalizedPattern;
}

function createOptimizedImageResponse(request: Request, image: OptimizedImage): Response {
  const headers = new Headers({
    "cache-control": image.cacheControl,
    "content-type": image.contentType,
    "content-length": String(image.body.byteLength),
    "content-disposition": "inline",
    etag: image.etag,
    vary: "Accept",
    "x-content-type-options": "nosniff",
    // Every optimized image, not only SVG: if a response is ever rendered as a
    // document, it still cannot run script or load anything.
    "content-security-policy": "default-src 'none'; sandbox",
  });
  if (matchesFarmIfNoneMatch(request.headers.get("if-none-match"), image.etag)) {
    headers.delete("content-length");
    return new Response(null, { status: 304, headers });
  }
  const body =
    request.method === "HEAD"
      ? null
      : image.body.buffer.slice(
          image.body.byteOffset,
          image.body.byteOffset + image.body.byteLength,
        );
  return new Response(body as ArrayBuffer | null, { status: 200, headers });
}

function createFarmImageErrorResponse(error: unknown): Response {
  const status =
    error instanceof FarmImageRequestError ? error.status : isAbortError(error) ? 499 : 500;
  const headers = new Headers({
    "cache-control": "no-store",
    "content-type": "text/plain; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
  if (status === 405) headers.set("allow", "GET, HEAD");

  const message =
    status === 400
      ? "Invalid image request"
      : status === 404
        ? "Image not found"
        : status === 405
          ? "Method not allowed"
          : status === 413
            ? "Image is too large"
            : status === 415
              ? "Unsupported image"
              : status === 499
                ? "Image request cancelled"
                : "Image optimization failed";
  return new Response(message, { status, headers });
}

function createImageEtag(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return `W/"farm-${bytes.byteLength.toString(16)}-${(hash >>> 0).toString(16)}"`;
}

function getExpiry(config: ResolvedFarmImageConfig): number {
  return Date.now() + config.minimumCacheTTL * 1_000;
}

/** When to ask for a source again that could not be read: in a minute, or sooner. */
function getRetryTime(config: ResolvedFarmImageConfig): number {
  return Math.min(getExpiry(config), Date.now() + 60_000);
}

async function hashImageSource(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("The image request was aborted", "AbortError");
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** Room for several hundred large images, or thousands of small ones. */
const MAXIMUM_CACHE_BYTES = 50_000_000;

/** Keeps the images that were used last, also when they expired. */
class FarmImageMemoryCache {
  private readonly entries = new Map<string, OptimizedImage>();
  private bytes = 0;

  constructor(private readonly capacity: number = Infinity) {}

  get(key: string): OptimizedImage | undefined {
    const value = this.entries.get(key);
    if (!value) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: OptimizedImage): void {
    this.delete(key);
    const size = getCachedSize(key, value);
    if (this.capacity <= 0 || size > MAXIMUM_CACHE_BYTES) return;
    this.entries.set(key, value);
    this.bytes += size;
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.capacity && this.bytes <= MAXIMUM_CACHE_BYTES) break;
      this.delete(oldest);
    }
  }

  delete(key: string): void {
    const value = this.entries.get(key);
    if (!value) return;
    this.entries.delete(key);
    this.bytes -= getCachedSize(key, value);
  }
}

function getCachedSize(key: string, value: OptimizedImage): number {
  // The key and the other fields count, too, so that many tiny images stay within the limit.
  return value.body.byteLength + key.length + 1_000;
}
