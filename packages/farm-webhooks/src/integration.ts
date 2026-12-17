import type { FarmIntegrationHandlerContext, FarmIntegrationLogger } from "@farm.js/core";
import type { FarmIntegrationAPIOperation } from "@farm.js/core/client";
import { authorizeCronRequest, resolveCronConfig } from "@farm.js/core/cron";
import {
  api,
  defineIntegration,
  defineIntegrationAPI,
  defineIntegrationAPIOperation,
  FARM_INTEGRATION_INTERNAL_DISPATCH_CONTEXT_KEY,
  integrationRoute,
} from "@farm.js/core/integrations";
import type { SafeFetchLookup } from "@farm.js/core/safe-fetch";
import {
  normalizeWebhookConfig,
  type FarmWebhookContext,
  type FarmWebhookDefinition,
  type FarmWebhookEvent,
} from "@farm.js/integration-utils";
import {
  DEFAULT_DISABLE_AFTER_FAILURES,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_RETENTION_DAYS,
  DEFAULT_ROTATION_GRACE_SECONDS,
  WebhookDeliveryEngine,
  type WebhookEndpointDisabledEvent,
  type WebhookRetryTickResult,
} from "./delivery.js";
import { validateDestinationUrl, WebhookDestinationError } from "./destination.js";
import {
  defineEvents,
  validateEventData,
  WebhookEventValidationError,
  type InferWebhookEventData,
  type InferWebhookEventType,
  type WebhookEventMap,
} from "./events.js";
import {
  generateSigningSecret,
  randomHex,
  WebhookVerificationError,
  type SchemaOutput,
  type StandardSchemaV1,
  type WebhookScheme,
} from "./shared.js";
import {
  isWebhookStorageObject,
  toPublicDelivery,
  toPublicEndpoint,
  WebhookStore,
  type WebhookDelivery,
  type WebhookDeliveryStatus,
  type WebhookEndpoint,
  type WebhookEndpointRecord,
  type WebhookEndpointWithSecret,
  type WebhookStorageInput,
} from "./store.js";
import { verifyWebhook } from "./verify-sign.js";

export interface WebhookAuthorizeContext {
  operation:
    | "endpoints.create"
    | "endpoints.list"
    | "endpoints.update"
    | "endpoints.rotateSecret"
    | "endpoints.delete"
    | "endpoints.test"
    | "deliveries.list"
    | "deliveries.get"
    | "deliveries.replay";
}

export type WebhookAuthorizeResult = { owner: string } | Response | false | null | undefined;

export type WebhookAuthorize = (
  request: Request,
  context: WebhookAuthorizeContext,
) => WebhookAuthorizeResult | Promise<WebhookAuthorizeResult>;

export interface WebhookReceiveEvent<TData = unknown> extends FarmWebhookEvent<
  string,
  string,
  TData,
  string
> {
  timestamp: Date | undefined;
}

export interface WebhookReceiveDefinition<
  TSchema extends StandardSchemaV1 | undefined = undefined,
> extends Omit<FarmWebhookDefinition<WebhookReceiveEvent<SchemaOutput<TSchema>>>, "secret"> {
  /** Route path mounted to receive signed POST requests from this provider. */
  path: string;
  /** Signing secret (or array of secrets during rotation). */
  secret?: string | readonly string[] | undefined;
  /** Signing scheme preset (`standardWebhooks()`, `github()`, or a custom `WebhookScheme`). */
  scheme?: WebhookScheme | undefined;
  /** Optional Standard Schema validator for the parsed JSON body. */
  schema?: TSchema | undefined;
  /** Timestamp replay tolerance in seconds (default 300). */
  toleranceSeconds?: number | undefined;
  /** How long processed event IDs remain in deduplication storage (default: `retentionDays`). */
  dedupeTtlSeconds?: number | undefined;
}

export type WebhookReceiveMap = Record<string, WebhookReceiveDefinition>;

export interface WebhooksIntegrationInput<TEvents extends WebhookEventMap = WebhookEventMap> {
  /** Outgoing event catalog created with `defineEvents({ ... })`. */
  events?: TEvents | undefined;
  /**
   * Core storage client (e.g. `postgresStorage(...)`, `sqliteStorage(...)`, `memoryStorage()`)
   * or a Farm.js storage mount namespace name (default: `"webhooks"`).
   */
  storage?: WebhookStorageInput | undefined;
  /**
   * Authorize HTTP requests to endpoint management and delivery log routes.
   * Must return `{ owner }` (never sourced from the request) or a `Response`.
   * Without `authorize`, HTTP callers receive `403`.
   */
  authorize?: WebhookAuthorize | undefined;
  /** Incoming webhook receivers verified with `verifyWebhook` and deduped through `storage`. */
  receive?: Record<string, WebhookReceiveDefinition<any>> | undefined;
  /** Base route path for management, delivery, event, and retry routes. Default `"/api/webhooks"`. */
  basePath?: string | undefined;
  /** Override the cron-driven retry route path. Default `"<basePath>/retry"`. */
  retryPath?: string | undefined;
  /**
   * Explicitly allow private, loopback, and link-local destination URLs (e.g. `http://127.0.0.1:...`).
   * Defaults to `false` in all environments, including development.
   */
  allowLocalUrls?: boolean | undefined;
  /** Total delivery attempts before marking a delivery `failed`. Default `6`. */
  maxAttempts?: number | undefined;
  /** HTTP request timeout per attempt in milliseconds. Default `10000`. */
  timeoutMs?: number | undefined;
  /** Backoff schedule in ms between retries, or a function of the failed attempt count (1-based). */
  retryBackoffMs?: readonly number[] | ((attempt: number) => number) | undefined;
  /** Max due deliveries processed per cron retry sweep. Default `50`. */
  retryBatchSize?: number | undefined;
  /** Days to keep finished deliveries and receive dedupe records before pruning. Default `7`. */
  retentionDays?: number | undefined;
  /** Consecutive failed attempts before auto-disabling an endpoint (`0` disables auto-disable). Default `10`. */
  disableAfterFailures?: number | undefined;
  /** Default grace period in seconds during which secret rotation signs with both secrets. Default `86400` (24h). */
  secretRotationGraceSeconds?: number | undefined;
  /** Called when an endpoint is automatically disabled after repeated delivery failures. */
  onEndpointDisabled?: ((event: WebhookEndpointDisabledEvent) => void | Promise<void>) | undefined;
  /** Optional integration lifecycle logger. */
  log?: FarmIntegrationLogger | undefined;
  /** Optional HTTP transport override (primarily for tests). URL and redirect checks still run. */
  fetch?: typeof globalThis.fetch | undefined;
  /** Optional DNS lookup override passed to `@farm.js/core/safe-fetch` on Node. */
  lookup?: SafeFetchLookup | undefined;
  /** Optional clock override (primarily for tests). */
  now?: (() => number) | undefined;
}

export interface WebhookSendEventBody<TData = unknown> {
  owner: string;
  data: TData;
}

export interface WebhookSendEventDeliverySummary {
  id: string;
  endpointId: string;
  endpointUrl: string;
  status: WebhookDeliveryStatus;
}

export interface WebhookSendEventResult<TType extends string = string> {
  event: TType;
  owner: string;
  deliveries: WebhookSendEventDeliverySummary[];
}

export interface WebhookCreateEndpointBody {
  url: string;
  events: string[];
  description?: string | undefined;
  /** Used only for trusted server-side calls; ignored on HTTP requests where `authorize` supplies `owner`. */
  owner?: string | undefined;
}

export interface WebhookListEndpointsQuery {
  /** Used only for trusted server-side calls; ignored on HTTP requests. */
  owner?: string | undefined;
}

export interface WebhookListEndpointsResult {
  endpoints: WebhookEndpoint[];
}

export interface WebhookUpdateEndpointBody {
  id: string;
  url?: string | undefined;
  events?: string[] | undefined;
  description?: string | null | undefined;
  enabled?: boolean | undefined;
  /** Used only for trusted server-side calls; ignored on HTTP requests. */
  owner?: string | undefined;
}

export interface WebhookUpdateEndpointResult {
  endpoint: WebhookEndpoint;
}

export interface WebhookRotateSecretBody {
  id: string;
  gracePeriodSeconds?: number | undefined;
  /** Used only for trusted server-side calls; ignored on HTTP requests. */
  owner?: string | undefined;
}

export interface WebhookDeleteEndpointBody {
  id: string;
  /** Used only for trusted server-side calls; ignored on HTTP requests. */
  owner?: string | undefined;
}

export interface WebhookDeleteEndpointResult {
  deleted: true;
  id: string;
}

export interface WebhookTestEndpointBody {
  id: string;
  /** Used only for trusted server-side calls; ignored on HTTP requests. */
  owner?: string | undefined;
}

export interface WebhookTestEndpointResult {
  delivery: WebhookDelivery;
}

export interface WebhookListDeliveriesQuery {
  endpointId?: string | undefined;
  status?: WebhookDeliveryStatus | undefined;
  limit?: number | undefined;
  /** Used only for trusted server-side calls; ignored on HTTP requests. */
  owner?: string | undefined;
}

export interface WebhookListDeliveriesResult {
  deliveries: WebhookDelivery[];
}

export interface WebhookGetDeliveryQuery {
  id: string;
  /** Used only for trusted server-side calls; ignored on HTTP requests. */
  owner?: string | undefined;
}

export interface WebhookGetDeliveryResult {
  delivery: WebhookDelivery;
}

export interface WebhookReplayDeliveryBody {
  id: string;
  /** Used only for trusted server-side calls; ignored on HTTP requests. */
  owner?: string | undefined;
}

export interface WebhookReplayDeliveryResult {
  delivery: WebhookDelivery;
}

export type WebhooksAPI<TEvents extends WebhookEventMap> = {
  endpoints: {
    create: FarmIntegrationAPIOperation<
      WebhookCreateEndpointBody,
      never,
      WebhookEndpointWithSecret,
      false,
      "POST"
    >;
    list: FarmIntegrationAPIOperation<
      never,
      WebhookListEndpointsQuery,
      WebhookListEndpointsResult,
      false,
      "GET"
    >;
    update: FarmIntegrationAPIOperation<
      WebhookUpdateEndpointBody,
      never,
      WebhookUpdateEndpointResult,
      false,
      "POST"
    >;
    rotateSecret: FarmIntegrationAPIOperation<
      WebhookRotateSecretBody,
      never,
      WebhookEndpointWithSecret,
      false,
      "POST"
    >;
    delete: FarmIntegrationAPIOperation<
      WebhookDeleteEndpointBody,
      never,
      WebhookDeleteEndpointResult,
      false,
      "POST"
    >;
    test: FarmIntegrationAPIOperation<
      WebhookTestEndpointBody,
      never,
      WebhookTestEndpointResult,
      false,
      "POST"
    >;
  };
  deliveries: {
    list: FarmIntegrationAPIOperation<
      never,
      WebhookListDeliveriesQuery,
      WebhookListDeliveriesResult,
      false,
      "GET"
    >;
    get: FarmIntegrationAPIOperation<
      never,
      WebhookGetDeliveryQuery,
      WebhookGetDeliveryResult,
      false,
      "GET"
    >;
    replay: FarmIntegrationAPIOperation<
      WebhookReplayDeliveryBody,
      never,
      WebhookReplayDeliveryResult,
      false,
      "POST"
    >;
  };
} & {
  [TKey in keyof TEvents & string]: {
    send: FarmIntegrationAPIOperation<
      WebhookSendEventBody<InferWebhookEventData<TEvents[TKey]>>,
      never,
      WebhookSendEventResult<InferWebhookEventType<TEvents[TKey]>>,
      true,
      "POST"
    >;
  };
};

export interface WebhooksIntegrationInstance {
  basePath: string;
  retryPath: string;
  events: string[];
  receivers: string[];
  allowLocalUrls: boolean;
  /** Internal storage reference so production builds can collect driver modules when needed. */
  storage: WebhookStorageInput;
  /** Run one retry + prune sweep directly (useful in tests or custom scripts). */
  runRetryTick(): Promise<WebhookRetryTickResult>;
  /** Wait for any detached first-attempt deliveries started outside a request lifecycle. */
  waitForInFlight(): Promise<void>;
}

const VALID_DELIVERY_STATUSES = new Set<WebhookDeliveryStatus>([
  "pending",
  "retrying",
  "delivered",
  "failed",
]);

function normalizeBasePath(raw?: string): string {
  const value = (raw ?? "/api/webhooks").trim();
  if (!value.startsWith("/")) {
    throw new TypeError(
      `webhooks() \`basePath\` must start with "/", received ${JSON.stringify(raw)}.`,
    );
  }
  const stripped = value.replace(/\/+$/, "");
  return stripped || "/api/webhooks";
}

function normalizeComparablePath(pathname: string): string {
  const trimmed = pathname.trim();
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}

function joinPath(base: string, ...segments: string[]): string {
  const cleanBase = base.replace(/\/+$/, "");
  const cleanSegments = segments.map((s) => s.replace(/^\/+|\/+$/g, "")).filter(Boolean);
  return `${cleanBase}/${cleanSegments.join("/")}`;
}

function isInternalDispatch(context: FarmIntegrationHandlerContext): boolean {
  return context.req.get(FARM_INTEGRATION_INTERNAL_DISPATCH_CONTEXT_KEY) === true;
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  const text = await request.text();
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return Response.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 },
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return Response.json(
      { error: "INVALID_BODY", message: "Request body must be a JSON object." },
      { status: 400 },
    );
  }
  return parsed as Record<string, unknown>;
}

async function authorizeHttpOwner(
  authorize: WebhookAuthorize | undefined,
  request: Request,
  context: FarmIntegrationHandlerContext,
  operation: WebhookAuthorizeContext["operation"],
): Promise<{ kind: "internal" } | { kind: "http"; owner: string } | Response> {
  if (isInternalDispatch(context)) {
    return { kind: "internal" };
  }

  if (!authorize) {
    return Response.json(
      {
        error: "FORBIDDEN",
        message:
          "Webhook management routes answer only server calls unless webhooks({ authorize }) is configured.",
      },
      { status: 403 },
    );
  }

  const decision = await authorize(request.clone(), { operation });
  if (decision instanceof Response) return decision;
  if (
    decision &&
    typeof decision === "object" &&
    typeof decision.owner === "string" &&
    decision.owner.trim().length > 0
  ) {
    return { kind: "http", owner: decision.owner.trim() };
  }
  return Response.json({ error: "FORBIDDEN", message: "Forbidden" }, { status: 403 });
}

function resolveAuthorizedOwner(
  auth: { kind: "internal" } | { kind: "http"; owner: string },
  internalOwner: unknown,
): { owner: string } | Response {
  if (auth.kind === "http") {
    return { owner: auth.owner };
  }
  if (typeof internalOwner !== "string" || internalOwner.trim().length === 0) {
    return Response.json(
      { error: "INVALID_OWNER", message: "Server webhook calls must provide a non-empty `owner`." },
      { status: 400 },
    );
  }
  return { owner: internalOwner.trim() };
}

function validateSubscribedEvents(
  rawEvents: unknown,
  allowedEventTypes: ReadonlySet<string>,
): string[] | Response {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
    return Response.json(
      { error: "INVALID_EVENTS", message: "`events` must be a non-empty array of event types." },
      { status: 400 },
    );
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const item of rawEvents) {
    if (typeof item !== "string" || item.trim().length === 0) {
      return Response.json(
        { error: "INVALID_EVENTS", message: "Each entry in `events` must be a non-empty string." },
        { status: 400 },
      );
    }
    const eventType = item.trim();
    if (eventType !== "*" && !allowedEventTypes.has(eventType)) {
      return Response.json(
        {
          error: "UNKNOWN_EVENT",
          message: `Unknown webhook event type ${JSON.stringify(eventType)}. Registered events: ${[...allowedEventTypes].join(", ") || "(none)"}.`,
        },
        { status: 400 },
      );
    }
    if (!seen.has(eventType)) {
      seen.add(eventType);
      unique.push(eventType);
    }
  }
  return unique;
}

function validateOptions(input: WebhooksIntegrationInput<any>): void {
  if (
    input.storage !== undefined &&
    !(typeof input.storage === "string" && input.storage.trim().length > 0) &&
    !isWebhookStorageObject(input.storage)
  ) {
    throw new TypeError(
      "`storage` must be a Farm.js storage client/unstorage object or a non-empty storage namespace name.",
    );
  }
  if (
    input.maxAttempts !== undefined &&
    (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1)
  ) {
    throw new TypeError("`maxAttempts` must be a positive integer.");
  }
  if (
    input.timeoutMs !== undefined &&
    (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0)
  ) {
    throw new TypeError("`timeoutMs` must be a positive number of milliseconds.");
  }
  if (
    input.retentionDays !== undefined &&
    (!Number.isFinite(input.retentionDays) || input.retentionDays <= 0)
  ) {
    throw new TypeError("`retentionDays` must be a positive number of days.");
  }
  if (
    input.disableAfterFailures !== undefined &&
    (!Number.isInteger(input.disableAfterFailures) || input.disableAfterFailures < 0)
  ) {
    throw new TypeError("`disableAfterFailures` must be a non-negative integer.");
  }
  if (
    input.secretRotationGraceSeconds !== undefined &&
    (!Number.isFinite(input.secretRotationGraceSeconds) || input.secretRotationGraceSeconds < 0)
  ) {
    throw new TypeError("`secretRotationGraceSeconds` must be a non-negative number of seconds.");
  }
  if (
    input.retryBatchSize !== undefined &&
    (!Number.isInteger(input.retryBatchSize) || input.retryBatchSize < 1)
  ) {
    throw new TypeError("`retryBatchSize` must be a positive integer.");
  }
}

function createWebhooksApi<TEvents extends WebhookEventMap>(
  events: TEvents,
  paths: {
    endpointsCreate: string;
    endpointsList: string;
    endpointsUpdate: string;
    endpointsRotateSecret: string;
    endpointsDelete: string;
    endpointsTest: string;
    deliveriesList: string;
    deliveriesGet: string;
    deliveriesReplay: string;
    eventSend: (key: string) => string;
  },
): WebhooksAPI<TEvents> {
  const definition: Record<string, unknown> = {
    endpoints: {
      create: api.post<WebhookCreateEndpointBody, WebhookEndpointWithSecret>(
        paths.endpointsCreate,
        { responseFormat: "json" },
      ),
      list: api.get<WebhookListEndpointsQuery, WebhookListEndpointsResult>(paths.endpointsList, {
        responseFormat: "json",
      }),
      update: api.post<WebhookUpdateEndpointBody, WebhookUpdateEndpointResult>(
        paths.endpointsUpdate,
        { responseFormat: "json" },
      ),
      rotateSecret: api.post<WebhookRotateSecretBody, WebhookEndpointWithSecret>(
        paths.endpointsRotateSecret,
        { responseFormat: "json" },
      ),
      delete: api.post<WebhookDeleteEndpointBody, WebhookDeleteEndpointResult>(
        paths.endpointsDelete,
        { responseFormat: "json" },
      ),
      test: api.post<WebhookTestEndpointBody, WebhookTestEndpointResult>(paths.endpointsTest, {
        responseFormat: "json",
      }),
    },
    deliveries: {
      list: api.get<WebhookListDeliveriesQuery, WebhookListDeliveriesResult>(paths.deliveriesList, {
        responseFormat: "json",
      }),
      get: api.get<WebhookGetDeliveryQuery, WebhookGetDeliveryResult>(paths.deliveriesGet, {
        responseFormat: "json",
      }),
      replay: api.post<WebhookReplayDeliveryBody, WebhookReplayDeliveryResult>(
        paths.deliveriesReplay,
        { responseFormat: "json" },
      ),
    },
  };

  for (const key of Object.keys(events)) {
    definition[key] = {
      send: defineIntegrationAPIOperation<
        WebhookSendEventBody<InferWebhookEventData<TEvents[typeof key & keyof TEvents]>>,
        never,
        WebhookSendEventResult<InferWebhookEventType<TEvents[typeof key & keyof TEvents]>>,
        true,
        "POST"
      >({
        path: paths.eventSend(key),
        method: "POST",
        responseFormat: "json",
        isServer: true,
      }),
    };
  }

  return defineIntegrationAPI(definition as any) as unknown as WebhooksAPI<TEvents>;
}

/**
 * Create the `@farm.js/webhooks` Farm.js integration for sending Standard Webhooks signed events
 * to customer endpoints and receiving verified, deduplicated webhooks from any provider.
 */
export function webhooks<const TEvents extends WebhookEventMap = Record<never, never>>(
  input: WebhooksIntegrationInput<TEvents> = {},
) {
  validateOptions(input);

  const eventCatalog = (input.events ? defineEvents(input.events) : {}) as TEvents;
  const eventEntries = Object.entries(eventCatalog);
  const hasOutgoingEvents = eventEntries.length > 0;
  const allowedEventTypes = new Set(eventEntries.map(([, def]) => def.type));

  const basePath = normalizeBasePath(input.basePath);
  const retryPath = input.retryPath
    ? normalizeBasePath(input.retryPath)
    : joinPath(basePath, "retry");
  const allowLocalUrls = input.allowLocalUrls === true;
  const storageInput: WebhookStorageInput = input.storage ?? "webhooks";
  const retentionDays = input.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const defaultGraceSeconds = input.secretRotationGraceSeconds ?? DEFAULT_ROTATION_GRACE_SECONDS;

  const store = new WebhookStore(storageInput);
  const engine = new WebhookDeliveryEngine({
    store,
    maxAttempts: input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    timeoutMs: input.timeoutMs,
    retentionDays,
    disableAfterFailures: input.disableAfterFailures ?? DEFAULT_DISABLE_AFTER_FAILURES,
    retryBatchSize: input.retryBatchSize,
    retryBackoffMs: input.retryBackoffMs,
    allowLocalUrls,
    fetch: input.fetch,
    lookup: input.lookup,
    now: input.now,
    onEndpointDisabled: input.onEndpointDisabled,
  });

  const paths = {
    endpointsCreate: joinPath(basePath, "endpoints", "create"),
    endpointsList: joinPath(basePath, "endpoints", "list"),
    endpointsUpdate: joinPath(basePath, "endpoints", "update"),
    endpointsRotateSecret: joinPath(basePath, "endpoints", "rotate-secret"),
    endpointsDelete: joinPath(basePath, "endpoints", "delete"),
    endpointsTest: joinPath(basePath, "endpoints", "test"),
    deliveriesList: joinPath(basePath, "deliveries", "list"),
    deliveriesGet: joinPath(basePath, "deliveries", "get"),
    deliveriesReplay: joinPath(basePath, "deliveries", "replay"),
    eventSend: (key: string) => joinPath(basePath, "events", key, "send"),
  };

  // Validate and normalize incoming webhook receivers using @farm.js/integration-utils.
  const receiveRecord = input.receive ?? {};
  const receiverNames = Object.keys(receiveRecord);
  const normalizedReceivers =
    receiverNames.length > 0
      ? normalizeWebhookConfig({
          webhooks: Object.fromEntries(
            Object.entries(receiveRecord).map(([name, def]) => [
              name,
              {
                path: def.path,
                onEvent: def.onEvent,
                onError: def.onError,
                ...(typeof def.secret === "string" ? { secret: def.secret } : {}),
              },
            ]),
          ),
          defaultName: "default",
          defaultPath: joinPath(basePath, "receive"),
        })
      : [];

  const routes: Array<
    ReturnType<typeof integrationRoute.get> | ReturnType<typeof integrationRoute.post>
  > = [];

  if (hasOutgoingEvents) {
    // Cron-driven retry and retention-pruning route.
    routes.push(
      integrationRoute.get(retryPath, {
        responseFormat: "json",
        async handler(request) {
          const allowed = await authorizeCronRequest(request);
          if (!allowed) {
            return Response.json({ error: "Unauthorized cron request." }, { status: 401 });
          }
          const result = await engine.runRetryTick();
          return Response.json(result);
        },
      }),
    );

    // Endpoint management routes.
    routes.push(
      integrationRoute.post(paths.endpointsCreate, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "endpoints.create",
          );
          if (caller instanceof Response) return caller;
          const parsed = await parseJsonObject(request);
          if (parsed instanceof Response) return parsed;
          const auth = resolveAuthorizedOwner(caller, parsed["owner"]);
          if (auth instanceof Response) return auth;

          let validatedUrl: URL;
          try {
            validatedUrl = validateDestinationUrl(String(parsed["url"] ?? ""), { allowLocalUrls });
          } catch (error) {
            if (error instanceof WebhookDestinationError) {
              return Response.json(
                { error: error.code, message: error.message },
                { status: error.status },
              );
            }
            throw error;
          }

          const subscribed = validateSubscribedEvents(parsed["events"], allowedEventTypes);
          if (subscribed instanceof Response) return subscribed;

          const description =
            typeof parsed["description"] === "string" && parsed["description"].trim().length > 0
              ? parsed["description"].trim()
              : null;

          const nowIso = new Date(engine.now()).toISOString();
          const secret = generateSigningSecret();
          const record: WebhookEndpointRecord = {
            v: 1,
            id: `wh_ep_${randomHex(12)}`,
            owner: auth.owner,
            url: validatedUrl.href,
            events: subscribed,
            description,
            enabled: true,
            disabledAt: null,
            disabledReason: null,
            consecutiveFailures: 0,
            secret,
            previousSecret: null,
            previousSecretExpiresAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          await store.putEndpoint(record);
          return Response.json(
            { ...toPublicEndpoint(record), secret } satisfies WebhookEndpointWithSecret,
            { status: 201 },
          );
        },
      }),
    );

    routes.push(
      integrationRoute.get(paths.endpointsList, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "endpoints.list",
          );
          if (caller instanceof Response) return caller;
          const url = new URL(request.url);
          const auth = resolveAuthorizedOwner(caller, url.searchParams.get("owner"));
          if (auth instanceof Response) return auth;
          const records = await store.listEndpointsByOwner(auth.owner);
          return Response.json({
            endpoints: records.map(toPublicEndpoint),
          } satisfies WebhookListEndpointsResult);
        },
      }),
    );

    routes.push(
      integrationRoute.post(paths.endpointsUpdate, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "endpoints.update",
          );
          if (caller instanceof Response) return caller;
          const parsed = await parseJsonObject(request);
          if (parsed instanceof Response) return parsed;
          const auth = resolveAuthorizedOwner(caller, parsed["owner"]);
          if (auth instanceof Response) return auth;

          const id = typeof parsed["id"] === "string" ? parsed["id"].trim() : "";
          if (!id) {
            return Response.json(
              { error: "INVALID_ID", message: "`id` is required." },
              { status: 400 },
            );
          }

          const existing = await store.getEndpoint(id);
          if (!existing || existing.owner !== auth.owner) {
            return Response.json(
              {
                error: "NOT_FOUND",
                message: `Webhook endpoint ${JSON.stringify(id)} was not found.`,
              },
              { status: 404 },
            );
          }

          let nextUrl = existing.url;
          if (parsed["url"] !== undefined) {
            try {
              nextUrl = validateDestinationUrl(String(parsed["url"]), { allowLocalUrls }).href;
            } catch (error) {
              if (error instanceof WebhookDestinationError) {
                return Response.json(
                  { error: error.code, message: error.message },
                  { status: error.status },
                );
              }
              throw error;
            }
          }

          let nextEvents = existing.events;
          if (parsed["events"] !== undefined) {
            const subscribed = validateSubscribedEvents(parsed["events"], allowedEventTypes);
            if (subscribed instanceof Response) return subscribed;
            nextEvents = subscribed;
          }

          let nextDescription = existing.description;
          if (parsed["description"] !== undefined) {
            if (parsed["description"] === null) {
              nextDescription = null;
            } else if (typeof parsed["description"] === "string") {
              nextDescription = parsed["description"].trim() || null;
            } else {
              return Response.json(
                {
                  error: "INVALID_DESCRIPTION",
                  message: "`description` must be a string or null.",
                },
                { status: 400 },
              );
            }
          }

          let nextEnabled = existing.enabled;
          let nextDisabledAt = existing.disabledAt;
          let nextDisabledReason = existing.disabledReason;
          let nextConsecutiveFailures = existing.consecutiveFailures;
          const nowIso = new Date(engine.now()).toISOString();

          if (parsed["enabled"] !== undefined) {
            if (typeof parsed["enabled"] !== "boolean") {
              return Response.json(
                { error: "INVALID_ENABLED", message: "`enabled` must be a boolean." },
                { status: 400 },
              );
            }
            nextEnabled = parsed["enabled"];
            if (nextEnabled) {
              nextDisabledAt = null;
              nextDisabledReason = null;
              nextConsecutiveFailures = 0;
            } else if (existing.enabled) {
              nextDisabledAt = nowIso;
              nextDisabledReason = "Disabled manually.";
            }
          }

          const updated: WebhookEndpointRecord = {
            ...existing,
            url: nextUrl,
            events: nextEvents,
            description: nextDescription,
            enabled: nextEnabled,
            disabledAt: nextDisabledAt,
            disabledReason: nextDisabledReason,
            consecutiveFailures: nextConsecutiveFailures,
            updatedAt: nowIso,
          };

          await store.putEndpoint(updated);
          return Response.json({
            endpoint: toPublicEndpoint(updated),
          } satisfies WebhookUpdateEndpointResult);
        },
      }),
    );

    routes.push(
      integrationRoute.post(paths.endpointsRotateSecret, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "endpoints.rotateSecret",
          );
          if (caller instanceof Response) return caller;
          const parsed = await parseJsonObject(request);
          if (parsed instanceof Response) return parsed;
          const auth = resolveAuthorizedOwner(caller, parsed["owner"]);
          if (auth instanceof Response) return auth;

          const id = typeof parsed["id"] === "string" ? parsed["id"].trim() : "";
          if (!id) {
            return Response.json(
              { error: "INVALID_ID", message: "`id` is required." },
              { status: 400 },
            );
          }

          const graceRaw = parsed["gracePeriodSeconds"];
          const graceSeconds = graceRaw === undefined ? defaultGraceSeconds : Number(graceRaw);
          if (!Number.isFinite(graceSeconds) || graceSeconds < 0) {
            return Response.json(
              {
                error: "INVALID_GRACE_PERIOD",
                message: "`gracePeriodSeconds` must be a non-negative number of seconds.",
              },
              { status: 400 },
            );
          }

          const existing = await store.getEndpoint(id);
          if (!existing || existing.owner !== auth.owner) {
            return Response.json(
              {
                error: "NOT_FOUND",
                message: `Webhook endpoint ${JSON.stringify(id)} was not found.`,
              },
              { status: 404 },
            );
          }

          const nowMs = engine.now();
          const nowIso = new Date(nowMs).toISOString();
          const nextSecret = generateSigningSecret();
          const previousSecret = graceSeconds > 0 ? existing.secret : null;
          const previousSecretExpiresAt =
            graceSeconds > 0 ? new Date(nowMs + graceSeconds * 1000).toISOString() : null;

          const updated: WebhookEndpointRecord = {
            ...existing,
            secret: nextSecret,
            previousSecret,
            previousSecretExpiresAt,
            updatedAt: nowIso,
          };

          await store.putEndpoint(updated);
          return Response.json({
            ...toPublicEndpoint(updated),
            secret: nextSecret,
          } satisfies WebhookEndpointWithSecret);
        },
      }),
    );

    routes.push(
      integrationRoute.post(paths.endpointsDelete, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "endpoints.delete",
          );
          if (caller instanceof Response) return caller;
          const parsed = await parseJsonObject(request);
          if (parsed instanceof Response) return parsed;
          const auth = resolveAuthorizedOwner(caller, parsed["owner"]);
          if (auth instanceof Response) return auth;

          const id = typeof parsed["id"] === "string" ? parsed["id"].trim() : "";
          if (!id) {
            return Response.json(
              { error: "INVALID_ID", message: "`id` is required." },
              { status: 400 },
            );
          }

          const existing = await store.getEndpoint(id);
          if (!existing || existing.owner !== auth.owner) {
            return Response.json(
              {
                error: "NOT_FOUND",
                message: `Webhook endpoint ${JSON.stringify(id)} was not found.`,
              },
              { status: 404 },
            );
          }

          await store.deleteEndpoint(existing);
          return Response.json({ deleted: true, id } satisfies WebhookDeleteEndpointResult);
        },
      }),
    );

    routes.push(
      integrationRoute.post(paths.endpointsTest, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "endpoints.test",
          );
          if (caller instanceof Response) return caller;
          const parsed = await parseJsonObject(request);
          if (parsed instanceof Response) return parsed;
          const auth = resolveAuthorizedOwner(caller, parsed["owner"]);
          if (auth instanceof Response) return auth;

          const id = typeof parsed["id"] === "string" ? parsed["id"].trim() : "";
          if (!id) {
            return Response.json(
              { error: "INVALID_ID", message: "`id` is required." },
              { status: 400 },
            );
          }

          const endpoint = await store.getEndpoint(id);
          if (!endpoint || endpoint.owner !== auth.owner) {
            return Response.json(
              {
                error: "NOT_FOUND",
                message: `Webhook endpoint ${JSON.stringify(id)} was not found.`,
              },
              { status: 404 },
            );
          }

          const nowIso = new Date(engine.now()).toISOString();
          const body = JSON.stringify({
            type: "webhook.test",
            timestamp: nowIso,
            data: { endpointId: endpoint.id, test: true },
          });
          const created = await engine.enqueueDelivery({
            owner: auth.owner,
            endpoint,
            eventKey: "__test__",
            eventType: "webhook.test",
            body,
            maxAttempts: 1,
          });
          const attempted = (await engine.attemptDelivery(created.id, { force: true })) ?? created;
          return Response.json({
            delivery: toPublicDelivery(attempted),
          } satisfies WebhookTestEndpointResult);
        },
      }),
    );

    // Delivery log and replay routes.
    routes.push(
      integrationRoute.get(paths.deliveriesList, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "deliveries.list",
          );
          if (caller instanceof Response) return caller;
          const url = new URL(request.url);
          const auth = resolveAuthorizedOwner(caller, url.searchParams.get("owner"));
          if (auth instanceof Response) return auth;

          const endpointId = url.searchParams.get("endpointId")?.trim() || undefined;
          const statusParam = url.searchParams.get("status")?.trim() || undefined;
          if (statusParam && !VALID_DELIVERY_STATUSES.has(statusParam as WebhookDeliveryStatus)) {
            return Response.json(
              {
                error: "INVALID_STATUS",
                message: `Unknown delivery status ${JSON.stringify(statusParam)}.`,
              },
              { status: 400 },
            );
          }
          const limitRaw = url.searchParams.get("limit");
          const limit = limitRaw !== null ? Number(limitRaw) : undefined;
          if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
            return Response.json(
              { error: "INVALID_LIMIT", message: "`limit` must be a positive integer." },
              { status: 400 },
            );
          }

          const records = await store.listDeliveriesByOwner(auth.owner, {
            endpointId,
            status: statusParam as WebhookDeliveryStatus | undefined,
            limit,
          });
          return Response.json({
            deliveries: records.map(toPublicDelivery),
          } satisfies WebhookListDeliveriesResult);
        },
      }),
    );

    routes.push(
      integrationRoute.get(paths.deliveriesGet, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "deliveries.get",
          );
          if (caller instanceof Response) return caller;
          const url = new URL(request.url);
          const auth = resolveAuthorizedOwner(caller, url.searchParams.get("owner"));
          if (auth instanceof Response) return auth;

          const id = url.searchParams.get("id")?.trim() ?? "";
          if (!id) {
            return Response.json(
              { error: "INVALID_ID", message: "`id` query parameter is required." },
              { status: 400 },
            );
          }
          const record = await store.getDelivery(id);
          if (!record || record.owner !== auth.owner) {
            return Response.json(
              {
                error: "NOT_FOUND",
                message: `Webhook delivery ${JSON.stringify(id)} was not found.`,
              },
              { status: 404 },
            );
          }
          return Response.json({
            delivery: toPublicDelivery(record),
          } satisfies WebhookGetDeliveryResult);
        },
      }),
    );

    routes.push(
      integrationRoute.post(paths.deliveriesReplay, {
        responseFormat: "json",
        async handler(request, context) {
          const caller = await authorizeHttpOwner(
            input.authorize,
            request,
            context,
            "deliveries.replay",
          );
          if (caller instanceof Response) return caller;
          const parsed = await parseJsonObject(request);
          if (parsed instanceof Response) return parsed;
          const auth = resolveAuthorizedOwner(caller, parsed["owner"]);
          if (auth instanceof Response) return auth;

          const id = typeof parsed["id"] === "string" ? parsed["id"].trim() : "";
          if (!id) {
            return Response.json(
              { error: "INVALID_ID", message: "`id` is required." },
              { status: 400 },
            );
          }
          const original = await store.getDelivery(id);
          if (!original || original.owner !== auth.owner) {
            return Response.json(
              {
                error: "NOT_FOUND",
                message: `Webhook delivery ${JSON.stringify(id)} was not found.`,
              },
              { status: 404 },
            );
          }
          const endpoint = await store.getEndpoint(original.endpointId);
          if (!endpoint || endpoint.owner !== auth.owner) {
            return Response.json(
              {
                error: "ENDPOINT_NOT_FOUND",
                message: `Webhook endpoint ${JSON.stringify(original.endpointId)} no longer exists.`,
              },
              { status: 404 },
            );
          }
          if (!endpoint.enabled) {
            return Response.json(
              {
                error: "ENDPOINT_DISABLED",
                message: `Webhook endpoint ${JSON.stringify(endpoint.id)} is disabled. Re-enable it before replaying deliveries.`,
              },
              { status: 409 },
            );
          }

          const replayed = await engine.enqueueDelivery({
            owner: auth.owner,
            endpoint,
            eventKey: original.eventKey,
            eventType: original.eventType,
            body: original.body,
            replayedFrom: original.id,
          });
          const attempted =
            (await engine.attemptDelivery(replayed.id, { force: true })) ?? replayed;
          return Response.json({
            delivery: toPublicDelivery(attempted),
          } satisfies WebhookReplayDeliveryResult);
        },
      }),
    );

    // Typed outgoing event send routes (server-only: internal dispatch only).
    for (const [eventKey, eventDef] of eventEntries) {
      routes.push(
        integrationRoute.post(paths.eventSend(eventKey), {
          responseFormat: "json",
          async handler(request, context) {
            if (!isInternalDispatch(context)) {
              return Response.json(
                {
                  error: "FORBIDDEN",
                  message:
                    "Webhook event send routes answer only server calls via `api.webhooks.<event>.send`.",
                },
                { status: 403 },
              );
            }

            const parsed = await parseJsonObject(request);
            if (parsed instanceof Response) return parsed;

            const owner = typeof parsed["owner"] === "string" ? parsed["owner"].trim() : "";
            if (!owner) {
              return Response.json(
                { error: "INVALID_OWNER", message: "`owner` must be a non-empty string." },
                { status: 400 },
              );
            }

            let validatedData: unknown;
            try {
              validatedData = await validateEventData(eventDef, parsed["data"]);
            } catch (error) {
              if (error instanceof WebhookEventValidationError) {
                return Response.json(
                  { error: error.code, message: error.message, issues: error.issues },
                  { status: error.status },
                );
              }
              throw error;
            }

            const endpoints = await store.listEndpointsByOwner(owner);
            const subscribed = endpoints.filter(
              (endpoint) =>
                endpoint.enabled &&
                (endpoint.events.includes(eventDef.type) || endpoint.events.includes("*")),
            );

            const nowIso = new Date(engine.now()).toISOString();
            const body = JSON.stringify({
              type: eventDef.type,
              timestamp: nowIso,
              data: validatedData,
            });

            const created = await Promise.all(
              subscribed.map((endpoint) =>
                engine.enqueueDelivery({
                  owner,
                  endpoint,
                  eventKey,
                  eventType: eventDef.type,
                  body,
                }),
              ),
            );

            engine.scheduleAfterResponse(created.map((item) => item.id));

            return Response.json({
              event: eventDef.type,
              owner,
              deliveries: created.map((item) => ({
                id: item.id,
                endpointId: item.endpointId,
                endpointUrl: item.endpointUrl,
                status: item.status,
              })),
            } satisfies WebhookSendEventResult);
          },
        }),
      );
    }
  }

  // Incoming webhook receive routes with shared storage deduplication.
  for (const normalized of normalizedReceivers) {
    const def = receiveRecord[normalized.name]!;
    const dedupeTtlMs = (def.dedupeTtlSeconds ?? retentionDays * 86_400) * 1000;

    routes.push(
      integrationRoute.post(normalized.path, {
        rawBody: true,
        responseFormat: "json",
        async handler(request, context) {
          const rawBytes = new Uint8Array(await request.arrayBuffer());
          const rawBody = new TextDecoder().decode(rawBytes);
          const webhookContext: FarmWebhookContext = {
            request,
            route: context,
            rawBody,
            headers: request.headers,
            webhook: {
              name: normalized.name,
              path: normalized.path,
            },
          };

          let verified;
          try {
            verified = await verifyWebhook(
              { body: rawBytes, headers: request.headers },
              {
                secret: def.secret ?? "",
                scheme: def.scheme,
                schema: def.schema,
                toleranceSeconds: def.toleranceSeconds,
              },
            );
          } catch (error) {
            if (def.onError) {
              const custom = await def.onError(error, webhookContext);
              if (custom instanceof Response) return custom;
            }
            if (error instanceof WebhookVerificationError) {
              return Response.json(
                {
                  error: error.code,
                  message: error.message,
                  ...(error.issues ? { issues: error.issues } : {}),
                },
                { status: 400 },
              );
            }
            throw error;
          }

          const claim = await store.claimReceivedEvent(
            normalized.name,
            verified.id,
            dedupeTtlMs,
            engine.now(),
          );
          if (claim.duplicate) {
            return Response.json({
              received: true,
              duplicate: true,
              provider: normalized.name,
              webhook: normalized.name,
              eventId: verified.id,
              type: verified.type ?? "",
            });
          }

          const receiveEvent: WebhookReceiveEvent = {
            provider: normalized.name,
            id: verified.id,
            type: verified.type ?? "",
            data: verified.payload,
            raw: verified.body,
            timestamp: verified.timestamp,
          };

          try {
            await def.onEvent?.(receiveEvent, webhookContext);
          } catch (error) {
            // Release dedupe claim so the sender's retry can invoke onEvent again.
            await store.releaseReceivedEvent(claim.key, claim.gcKey);
            if (def.onError) {
              const custom = await def.onError(error, webhookContext);
              if (custom instanceof Response) return custom;
            }
            throw error;
          }

          return Response.json({
            received: true,
            duplicate: false,
            provider: normalized.name,
            webhook: normalized.name,
            eventId: verified.id,
            type: verified.type ?? "",
          });
        },
      }),
    );
  }

  const instance: WebhooksIntegrationInstance = {
    basePath,
    retryPath,
    events: [...allowedEventTypes],
    receivers: receiverNames,
    allowLocalUrls,
    storage: storageInput,
    runRetryTick: () => engine.runRetryTick(),
    waitForInFlight: () => engine.waitForInFlight(),
  };

  return defineIntegration({
    category: "webhooks",
    type: "webhooks",
    instance,
    api: createWebhooksApi(eventCatalog, paths),
    ...(input.log ? { log: input.log } : {}),
    validate(context) {
      if (!context.isProd || !hasOutgoingEvents) return;
      const cronConfig = resolveCronConfig(context.config.cron);
      const expectedPath = normalizeComparablePath(retryPath);
      const hasRetryCron = cronConfig.jobs.some(
        (job) => normalizeComparablePath(job.path) === expectedPath,
      );
      if (!hasRetryCron) {
        throw new Error(
          `@farm.js/webhooks requires a cron entry targeting ${JSON.stringify(retryPath)} for delivery retries in production.\n` +
            `Add this to farm.config.ts:\n\n` +
            `  cron: {\n` +
            `    webhookRetries: { schedule: "* * * * *", path: ${JSON.stringify(retryPath)} },\n` +
            `  }`,
        );
      }
    },
    dispose() {
      return engine.waitForInFlight();
    },
    routes,
  });
}
