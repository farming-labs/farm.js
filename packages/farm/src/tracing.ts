import type { Attributes, Context, Span, SpanKind } from "@opentelemetry/api";
import type { FarmEvent } from "./observability";

type OtelApiModule = typeof import("@opentelemetry/api");

interface SharedOtelState {
  api?: OtelApiModule;
  promise?: Promise<OtelApiModule>;
  requestMethodContextKey?: ReturnType<OtelApiModule["createContextKey"]>;
}

const OTEL_SPAN_KIND_INTERNAL = 0 as SpanKind;
const OTEL_SPAN_KIND_SERVER = 1 as SpanKind;
const OTEL_SPAN_STATUS_ERROR = 2;

const OTEL_RUNTIME = Symbol.for("@farm.js/core/otel-api/v1");
const otelRuntime = ((globalThis as typeof globalThis & { [OTEL_RUNTIME]?: SharedOtelState })[
  OTEL_RUNTIME
] ??= {});

function ensureOtelState(api: OtelApiModule): OtelApiModule {
  otelRuntime.api = api;
  otelRuntime.requestMethodContextKey ??= api.createContextKey("@farm.js/core/request-method");
  return api;
}

function getLoadedOtelApi(): OtelApiModule | undefined {
  return otelRuntime.api;
}

function loadOtelApi(): Promise<OtelApiModule> {
  if (otelRuntime.api) return Promise.resolve(otelRuntime.api);
  otelRuntime.promise ??= import("@opentelemetry/api").then(ensureOtelState, (error) => {
    otelRuntime.promise = undefined;
    throw error;
  });
  return otelRuntime.promise;
}

export const FARM_TRACER_NAME = "@farm.js/core";

export type FarmTraceSpanKind =
  | "request"
  | "render"
  | "middleware"
  | "api"
  | "integration"
  | "storage"
  | "ppr"
  | "build"
  | "plugin";

export interface FarmTracingConfig {
  /** Enable Farm's OpenTelemetry spans. */
  enabled?: boolean;
  /** Span families to record. All families are enabled by default. */
  spans?: readonly FarmTraceSpanKind[];
  /** Add Farm lifecycle events to the active span. Defaults to true. */
  recordEvents?: boolean;
  /** Static attributes added to every Farm-created span. */
  attributes?: Attributes;
  /** Path prefixes that should not create request spans. */
  ignorePaths?: readonly string[];
}

export type FarmTracingUserConfig = boolean | FarmTracingConfig;

export interface FarmResolvedTracingConfig {
  enabled: boolean;
  spans: ReadonlySet<FarmTraceSpanKind>;
  recordEvents: boolean;
  attributes: Attributes;
  ignorePaths: readonly string[];
}

export interface FarmTraceContext {
  traceId: string;
  spanId: string;
  traceSampled: boolean;
}

export interface FarmRequestSpanOptions {
  getStatusCode?: () => number | undefined;
  onStart?: () => void;
  onComplete?: (status: number, durationMs: number) => void;
  onError?: (error: unknown, durationMs: number) => void;
}

export interface FarmSpanOptions {
  kind?: FarmTraceSpanKind;
  attributes?: Attributes;
  spanKind?: SpanKind;
}

const ALL_SPAN_KINDS: readonly FarmTraceSpanKind[] = [
  "request",
  "render",
  "middleware",
  "api",
  "integration",
  "storage",
  "ppr",
  "build",
  "plugin",
];

const DEFAULT_IGNORED_PATHS = [
  "/@vite/",
  "/@fs/",
  "/@id/",
  "/@react-refresh",
  "/node_modules/",
  "/__vite",
  "/.well-known/appspecific/",
];

const TRACING_RUNTIME = Symbol.for("@farm.js/core/tracing-runtime/v1");
const runtime = globalThis as typeof globalThis & {
  [TRACING_RUNTIME]?: FarmResolvedTracingConfig;
};
// Match the shared event bus across separately loaded core entries. Otherwise an
// external plugin's events would reach listeners but silently lose trace context.
const tracingState = (runtime[TRACING_RUNTIME] ??= normalizeFarmTracingConfig(false));

export function normalizeFarmTracingConfig(
  config: FarmTracingUserConfig | undefined,
): FarmResolvedTracingConfig {
  if (!config) {
    return {
      enabled: false,
      spans: new Set(ALL_SPAN_KINDS),
      recordEvents: true,
      attributes: {},
      ignorePaths: DEFAULT_IGNORED_PATHS,
    };
  }

  if (config === true) {
    return {
      enabled: true,
      spans: new Set(ALL_SPAN_KINDS),
      recordEvents: true,
      attributes: {},
      ignorePaths: DEFAULT_IGNORED_PATHS,
    };
  }

  return {
    enabled: config.enabled ?? true,
    spans: new Set(config.spans ?? ALL_SPAN_KINDS),
    recordEvents: config.recordEvents ?? true,
    attributes: { ...config.attributes },
    ignorePaths: [...DEFAULT_IGNORED_PATHS, ...(config.ignorePaths ?? [])],
  };
}

export function configureFarmTracing(
  config: FarmTracingUserConfig | FarmResolvedTracingConfig | undefined,
): void {
  if (isResolvedFarmTracingConfig(config)) {
    Object.assign(tracingState, {
      ...config,
      spans: new Set(config.spans),
      attributes: { ...config.attributes },
      ignorePaths: [...config.ignorePaths],
    });
    if (tracingState.enabled) void loadOtelApi();
    return;
  }
  Object.assign(
    tracingState,
    normalizeFarmTracingConfig(config as FarmTracingUserConfig | undefined),
  );
  if (tracingState.enabled) void loadOtelApi();
}

function isResolvedFarmTracingConfig(
  config: FarmTracingUserConfig | FarmResolvedTracingConfig | undefined,
): config is FarmResolvedTracingConfig {
  return (
    !!config &&
    typeof config === "object" &&
    typeof config.enabled === "boolean" &&
    config.spans instanceof Set &&
    typeof config.recordEvents === "boolean" &&
    Array.isArray(config.ignorePaths)
  );
}

export function getFarmTracingConfig(): FarmResolvedTracingConfig {
  return tracingState;
}

export function hasActiveFarmTracing(): boolean {
  return tracingState.enabled;
}

export function resetFarmTracing(): void {
  Object.assign(tracingState, normalizeFarmTracingConfig(false));
}

// Where @opentelemetry/api 1.x registers its globals, and the context key of the active span. Both
// are Symbol.for keys so every copy of the API shares them.
const OTEL_GLOBAL_API = Symbol.for("opentelemetry.js.api.1");
const OTEL_SPAN_CONTEXT_KEY = Symbol.for("OpenTelemetry Context Key SPAN");

/**
 * The active OpenTelemetry span's IDs, for log correlation. It reads the app's own OpenTelemetry
 * setup too, with Farm.js tracing off: then Farm.js has not loaded `@opentelemetry/api`, so the
 * span is read through the context manager the app registered.
 */
export function getFarmTraceContext(): FarmTraceContext | undefined {
  const otel = getLoadedOtelApi();
  if (otel) return getSpanTraceContext(otel, otel.trace.getSpan(otel.context.active()));
  const contextManager = (
    globalThis as typeof globalThis & {
      [OTEL_GLOBAL_API]?: { context?: { active?: () => Context | undefined } };
    }
  )[OTEL_GLOBAL_API]?.context;
  const span = contextManager?.active?.()?.getValue(OTEL_SPAN_CONTEXT_KEY) as Span | undefined;
  return getSpanTraceContext(undefined, span);
}

export async function runWithFarmSpan<T>(
  name: string,
  handler: () => T | Promise<T>,
  options: FarmSpanOptions = {},
): Promise<T> {
  const spanFamily = options.kind;
  if (!tracingState.enabled || (spanFamily !== undefined && !tracingState.spans.has(spanFamily))) {
    return await handler();
  }

  const otel = await loadOtelApi();
  const tracer = otel.trace.getTracer(FARM_TRACER_NAME);
  return await tracer.startActiveSpan(
    name,
    {
      kind: options.spanKind ?? OTEL_SPAN_KIND_INTERNAL,
      attributes: {
        ...tracingState.attributes,
        ...options.attributes,
      },
    },
    async (span) => {
      try {
        return await handler();
      } catch (error) {
        recordSpanError(span, error);
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

export async function _runWithFarmRequestSpan<T>(
  request: Request,
  handler: () => T | Promise<T>,
  options: FarmRequestSpanOptions = {},
): Promise<T> {
  const startedAt = Date.now();
  const url =
    tracingState.enabled && tracingState.spans.has("request") ? new URL(request.url) : undefined;
  const shouldTrace =
    url && !tracingState.ignorePaths.some((prefix) => url.pathname.startsWith(prefix));

  if (!shouldTrace) {
    options.onStart?.();
    try {
      const result = await handler();
      options.onComplete?.(resolveResultStatus(result, options), Date.now() - startedAt);
      return result;
    } catch (error) {
      options.onError?.(error, Date.now() - startedAt);
      throw error;
    }
  }

  const otel = await loadOtelApi();
  const extractedContext = otel.propagation.extract(otel.context.active(), request.headers, {
    keys(carrier) {
      return Array.from(carrier.keys());
    },
    get(carrier, key) {
      return carrier.get(key) ?? undefined;
    },
  });
  const requestContext = extractedContext.setValue(
    otelRuntime.requestMethodContextKey!,
    request.method,
  );
  const tracer = otel.trace.getTracer(FARM_TRACER_NAME);
  const attributes: Attributes = {
    ...tracingState.attributes,
    "http.request.method": request.method,
    "url.path": url.pathname,
    "url.scheme": url.protocol.replace(/:$/, ""),
    "server.address": url.hostname,
  };
  if (url.port) attributes["server.port"] = Number(url.port);

  return await tracer.startActiveSpan(
    `${request.method} ${url.pathname}`,
    { kind: OTEL_SPAN_KIND_SERVER, attributes },
    requestContext,
    async (span) => {
      options.onStart?.();
      try {
        const result = await handler();
        const status = resolveResultStatus(result, options);
        setResponseStatus(span, status);
        options.onComplete?.(status, Date.now() - startedAt);
        return result;
      } catch (error) {
        recordSpanError(span, error);
        options.onError?.(error, Date.now() - startedAt);
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

export function recordFarmEventTrace(event: FarmEvent): FarmTraceContext | undefined {
  if (!tracingState.enabled) return undefined;
  const otel = getLoadedOtelApi();
  if (!otel) return undefined;

  const activeContext = otel.context.active();
  const activeSpan = otel.trace.getSpan(activeContext);
  const traceContext = getSpanTraceContext(otel, activeSpan);
  if (activeSpan && traceContext) {
    if (event.type === "route.matched") {
      const method =
        (activeContext.getValue(otelRuntime.requestMethodContextKey!) as string | undefined) ??
        "HTTP";
      activeSpan.updateName(`${method} ${event.route}`);
      activeSpan.setAttribute("http.route", event.route);
      activeSpan.setAttribute("farm.route", event.route);
    }

    if (tracingState.recordEvents) {
      activeSpan.addEvent(event.type, toEventAttributes(event), event.timestamp);
    }

    const error = event.type === "request.error" ? undefined : getEventError(event);
    if (error !== undefined) {
      // A recoverable render error (caught by an error boundary) still fires
      // React's onError while the request returns a valid response, so record
      // the exception for visibility but let the actual response status
      // (setResponseStatus) decide the span status instead of forcing the whole
      // request trace to ERROR. A genuinely fatal render error surfaces through
      // the request outcome (a thrown handler or a >= 500 status) and is marked
      // there.
      if (event.type === "render.error") {
        recordSpanException(activeSpan, error);
      } else {
        recordSpanError(activeSpan, error);
      }
    }
  }

  const completedTraceContext = recordCompletedEventSpan(otel, event, activeContext);
  return traceContext ?? completedTraceContext;
}

function recordCompletedEventSpan(
  otel: OtelApiModule,
  event: FarmEvent,
  parentContext: Context,
): FarmTraceContext | undefined {
  const descriptor = getCompletedSpanDescriptor(event);
  if (!descriptor || !tracingState.spans.has(descriptor.kind)) return undefined;

  const tracer = otel.trace.getTracer(FARM_TRACER_NAME);
  const span = tracer.startSpan(
    descriptor.name,
    {
      kind: OTEL_SPAN_KIND_INTERNAL,
      startTime: event.timestamp - descriptor.durationMs,
      attributes: {
        ...tracingState.attributes,
        ...toEventAttributes(event),
        "farm.event.type": event.type,
      },
    },
    parentContext,
  );

  const status = "status" in event && typeof event.status === "number" ? event.status : undefined;
  if (status !== undefined) setResponseStatus(span, status);
  const error = getEventError(event);
  if (error !== undefined) recordSpanError(span, error);
  const traceContext = getSpanTraceContext(otel, span);
  span.end(event.timestamp);
  return traceContext;
}

function getCompletedSpanDescriptor(
  event: FarmEvent,
): { kind: FarmTraceSpanKind; name: string; durationMs: number } | undefined {
  if (!("durationMs" in event) || typeof event.durationMs !== "number") return undefined;

  switch (event.type) {
    case "render.complete":
      return { kind: "render", name: `farm.render ${event.route}`, durationMs: event.durationMs };
    case "render.stream.shellReady":
      return {
        kind: "render",
        name: `farm.render.shell ${event.route}`,
        durationMs: event.durationMs,
      };
    case "render.stream.complete":
      return {
        kind: "render",
        name: `farm.render.stream ${event.route}`,
        durationMs: event.durationMs,
      };
    case "middleware.complete":
      return {
        kind: "middleware",
        name: `farm.middleware ${event.name ?? event.route ?? "anonymous"}`,
        durationMs: event.durationMs,
      };
    case "api.request.complete":
    case "api.error":
      return {
        kind: "api",
        name: `farm.api ${event.method} ${event.route}`,
        durationMs: event.durationMs,
      };
    case "integration.api.call.complete":
      return {
        kind: "integration",
        name: `farm.integration ${event.integration}.${event.operation}`,
        durationMs: event.durationMs,
      };
    case "storage.query.complete":
      return {
        kind: "storage",
        name: `farm.storage ${event.operation}`,
        durationMs: event.durationMs,
      };
    case "ppr.refresh.complete":
      return {
        kind: "ppr",
        name: `farm.ppr.refresh ${event.route}`,
        durationMs: event.durationMs,
      };
    case "build.complete":
      return {
        kind: "build",
        name: `farm.build${event.target ? ` ${event.target}` : ""}`,
        durationMs: event.durationMs,
      };
    case "plugin.hook.complete":
      return {
        kind: "plugin",
        name: `farm.plugin ${event.plugin}.${event.hook}`,
        durationMs: event.durationMs,
      };
    default:
      return undefined;
  }
}

// A runtime-agnostic, non-cryptographic digest (FNV-1a). This module is bundled
// into browser and edge runtimes, so it must not import node:crypto; the digest
// only needs to redact the raw cache key while keeping cache events correlatable,
// which does not require a cryptographic hash. Logs print the same digest.
/** @internal */
export function hashFarmCacheKey(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function toEventAttributes(event: FarmEvent): Attributes {
  const attributes: Attributes = {};
  // A cache event's `key` embeds the serialized arguments of the cached call
  // (e.g. `unstable_cache(getUser)(email)` serializes the email into the key),
  // and a PPR shell's key embeds the query string, so it must never be exported
  // verbatim to a tracing backend. Emit a stable digest under `farm.key_hash`
  // instead, preserving cross-event correlation without shipping the payload.
  for (const [key, value] of Object.entries(event)) {
    if (
      key === "timestamp" ||
      key === "level" ||
      key === "error" ||
      key === "traceId" ||
      key === "spanId" ||
      key === "traceSampled" ||
      value === undefined
    ) {
      continue;
    }
    if (key === "key" && typeof value === "string") {
      attributes["farm.key_hash"] = hashFarmCacheKey(value);
      continue;
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      attributes[`farm.${key}`] = value;
    } else if (Array.isArray(value)) {
      if (value.every((entry) => typeof entry === "string")) {
        attributes[`farm.${key}`] = value as string[];
      } else if (value.every((entry) => typeof entry === "number")) {
        attributes[`farm.${key}`] = value as number[];
      } else if (value.every((entry) => typeof entry === "boolean")) {
        attributes[`farm.${key}`] = value as boolean[];
      }
    }
  }
  return attributes;
}

function getEventError(event: FarmEvent): unknown {
  return "error" in event ? event.error : undefined;
}

function recordSpanException(span: Span, error: unknown): Error {
  const normalized = error instanceof Error ? error : new Error(String(error));
  span.recordException(normalized);
  return normalized;
}

function recordSpanError(span: Span, error: unknown): void {
  const normalized = recordSpanException(span, error);
  span.setStatus({ code: OTEL_SPAN_STATUS_ERROR, message: normalized.message });
}

function setResponseStatus(span: Span, status: number): void {
  span.setAttribute("http.response.status_code", status);
  if (status >= 500) {
    span.setStatus({ code: OTEL_SPAN_STATUS_ERROR });
  }
}

function resolveResultStatus<T>(result: T, options: FarmRequestSpanOptions): number {
  if (result instanceof Response) return result.status;
  return options.getStatusCode?.() ?? 200;
}

const VALID_TRACE_ID = /^(?!0{32}$)[0-9a-f]{32}$/i;
const VALID_SPAN_ID = /^(?!0{16}$)[0-9a-f]{16}$/i;

function getSpanTraceContext(
  otel: OtelApiModule | undefined,
  span: Span | undefined,
): FarmTraceContext | undefined {
  if (typeof span?.spanContext !== "function") return undefined;
  const spanContext = span.spanContext();
  const valid = otel
    ? otel.isSpanContextValid(spanContext)
    : VALID_TRACE_ID.test(spanContext.traceId) && VALID_SPAN_ID.test(spanContext.spanId);
  if (!valid) return undefined;
  return {
    traceId: spanContext.traceId,
    spanId: spanContext.spanId,
    traceSampled: (spanContext.traceFlags & 0x01) === 0x01,
  };
}
