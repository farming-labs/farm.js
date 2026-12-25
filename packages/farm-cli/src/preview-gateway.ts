import { connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { logger } from "@farm.js/core/internal/cli-runtime";
import type { PreviewFarmOptions, PreviewTarget } from "./preview";
import { formatCompactPreviewDuration } from "./preview-duration";

export interface PreviewGatewayPlan {
  project?: string;
  dashboardUrl?: string;
  provider: "farm-gateway";
  gatewayUrl: string;
  relayUrl: string;
  /** Credential transport negotiated with the gateway control API. */
  controlAuth?: "bearer" | "query";
  /**
   * Credential for the native relay, when one is configured. Kept off
   * `relayUrl` so the displayed and logged relay endpoint stays clean.
   */
  relayToken?: string;
  /** Absolute hosted expiry returned with a session-scoped tunnel grant. */
  expiresAt?: number;
  /** Requested duration sent to compatibility gateways without managed auth. */
  expiresInMs?: number;
  target: PreviewTarget;
  requestedName: string;
  requestedHostname: string;
  requestedPublicUrl: string;
}

export interface PreviewGatewaySession {
  id: string;
  name: string;
  token: string;
  publicUrl: string;
  expiresAt?: number;
}

export interface PreviewGatewayRequest {
  id: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | null;
  encoding?: "base64";
  cancelled?: true;
}

export interface PreviewGatewayResponse {
  status: number;
  headers?: Record<string, string | string[]>;
  body?: string | null;
  encoding?: "base64";
}

export interface RunPreviewGatewayOptions {
  timeoutMs?: number;
  pollTimeoutMs?: number;
  localProbeIntervalMs?: number;
  localProbeTimeoutMs?: number;
  maxRequests?: number;
  maxConcurrentRequests?: number;
  requestTimeoutMs?: number;
  maxResponseBodyBytes?: number;
  /** Called once the public URL is live, without the session's control credential. */
  onReady?: (session: { publicUrl: string; expiresAt?: number }) => void;
  /** Closes the session, like Ctrl+C. */
  signal?: AbortSignal;
}

export interface ForwardGatewayRequestOptions {
  signal?: AbortSignal;
  maxResponseBodyBytes?: number;
}

/** The hosted gateway Farming Labs runs, and the only one trusted with an API key by default. */
export const DEFAULT_GATEWAY_URL = "https://preview.farmjs.dev";
const DEFAULT_PREVIEW_DOMAIN = "preview.farmjs.dev";
const DEFAULT_POLL_TIMEOUT_MS = 15000;
const DEFAULT_LOCAL_PROBE_INTERVAL_MS = 2000;
const DEFAULT_LOCAL_PROBE_TIMEOUT_MS = 1000;
const DEFAULT_MAX_CONCURRENT_REQUESTS = 25;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BODY_BYTES = 5 * 1024 * 1024;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function getHopByHopHeaderNames(headers: Record<string, string | string[]> | Headers): Set<string> {
  const names = new Set(HOP_BY_HOP_HEADERS);
  let connection: string | string[] | null | undefined;
  if (headers instanceof Headers) {
    connection = headers.get("connection");
  } else {
    connection = Object.entries(headers).find(([name]) => name.toLowerCase() === "connection")?.[1];
  }
  const values = Array.isArray(connection) ? connection : connection ? [connection] : [];
  for (const value of values) {
    for (const name of value.split(",")) {
      const normalized = name.trim().toLowerCase();
      if (normalized) names.add(normalized);
    }
  }
  return names;
}

export function createPreviewGatewayPlan(
  target: PreviewTarget,
  options: Pick<PreviewFarmOptions, "gatewayUrl" | "name"> = {},
): PreviewGatewayPlan {
  const requestedName =
    sanitizePreviewName(options.name || process.env.FARM_PREVIEW_NAME) || randomPreviewName();
  const gatewayUrl = resolvePreviewGatewayUrl(options.gatewayUrl);
  const relayUrl = normalizeRelayUrl(process.env.FARM_PREVIEW_RELAY_URL || gatewayUrl);
  const domain = normalizePreviewDomain(process.env.FARM_PREVIEW_DOMAIN || DEFAULT_PREVIEW_DOMAIN);
  const requestedHostname = `${requestedName}.${domain}`;

  return {
    provider: "farm-gateway",
    gatewayUrl,
    relayUrl,
    ...(process.env.FARM_PREVIEW_RELAY_TOKEN
      ? { relayToken: process.env.FARM_PREVIEW_RELAY_TOKEN }
      : {}),
    target,
    requestedName,
    requestedHostname,
    requestedPublicUrl: `https://${requestedHostname}`,
  };
}

export async function runPreviewGateway(
  plan: PreviewGatewayPlan,
  options: RunPreviewGatewayOptions = {},
): Promise<PreviewGatewaySession> {
  const session = await createGatewaySession(plan, options.timeoutMs ?? 30000);
  const controller = new AbortController();
  let handledRequests = 0;
  const inFlightRequests = new Set<Promise<void>>();
  const requestControllers = new Map<string, AbortController>();
  const maxConcurrentRequests = Math.max(
    1,
    options.maxConcurrentRequests ?? DEFAULT_MAX_CONCURRENT_REQUESTS,
  );
  const localTargetWatch = watchLocalPreviewTarget(plan.target, controller, {
    intervalMs: options.localProbeIntervalMs ?? DEFAULT_LOCAL_PROBE_INTERVAL_MS,
    timeoutMs: options.localProbeTimeoutMs ?? DEFAULT_LOCAL_PROBE_TIMEOUT_MS,
  });

  const cleanup = () => controller.abort();
  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);
  if (options.signal?.aborted) cleanup();
  else options.signal?.addEventListener("abort", cleanup, { once: true });

  logger.success("Preview URL ready.");
  logger.info(`Public: ${session.publicUrl}`);
  if (plan.dashboardUrl)
    logger.info(`Dashboard: ${plan.dashboardUrl}/${encodeURIComponent(session.id)}`);
  if (session.expiresAt) {
    logger.info(`Expires: ${new Date(session.expiresAt).toLocaleString()}`);
  }
  logger.info("Forwarding requests until Ctrl+C. Remote traffic will be logged below.");
  options.onReady?.({
    publicUrl: session.publicUrl,
    ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
  });
  let expirationTimer: NodeJS.Timeout | undefined;
  const scheduleExpiration = () => {
    if (!session.expiresAt) return;
    const remainingMs = session.expiresAt - Date.now();
    if (remainingMs <= 0) {
      logger.info("Preview expired. Closing the tunnel.");
      controller.abort();
      return;
    }
    expirationTimer = setTimeout(scheduleExpiration, Math.min(remainingMs, MAX_TIMER_DELAY_MS));
    expirationTimer.unref();
  };
  scheduleExpiration();

  const waitForAvailableRequestSlot = async () => {
    while (!controller.signal.aborted && inFlightRequests.size >= maxConcurrentRequests) {
      await Promise.race(inFlightRequests);
    }
  };

  const handleRequest = async (
    request: PreviewGatewayRequest,
    requestController: AbortController,
  ) => {
    const startedAt = Date.now();
    let response: PreviewGatewayResponse;

    try {
      response = await forwardGatewayRequest(plan.target, request, {
        signal: AbortSignal.any([
          controller.signal,
          requestController.signal,
          AbortSignal.timeout(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
        ]),
        maxResponseBodyBytes: options.maxResponseBodyBytes ?? DEFAULT_MAX_RESPONSE_BODY_BYTES,
      });
    } catch (error) {
      if (controller.signal.aborted || requestController.signal.aborted) return;
      response = createGatewayErrorResponse(error);
    }

    try {
      await sendGatewayResponse(plan, session, request.id, response, controller.signal);
      handledRequests += 1;
      logger.info(
        `${request.method.toUpperCase()} ${formatRequestPath(request.path)} -> ${response.status} ${Date.now() - startedAt}ms`,
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      logger.warn(
        `Could not return preview response for ${request.method.toUpperCase()} ${formatRequestPath(request.path)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  try {
    while (!controller.signal.aborted) {
      await waitForAvailableRequestSlot();
      if (controller.signal.aborted) break;

      const requests = await pollGatewayRequests(plan, session, {
        signal: controller.signal,
        pollTimeoutMs: options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS,
      });

      for (const request of requests) {
        if (request.cancelled) {
          requestControllers.get(request.id)?.abort();
          continue;
        }
        await waitForAvailableRequestSlot();
        if (controller.signal.aborted) break;

        const requestController = new AbortController();
        requestControllers.get(request.id)?.abort();
        requestControllers.set(request.id, requestController);
        const promise = handleRequest(request, requestController);
        inFlightRequests.add(promise);
        promise.finally(() => {
          inFlightRequests.delete(promise);
          if (requestControllers.get(request.id) === requestController) {
            requestControllers.delete(request.id);
          }
        });
      }

      if (options.maxRequests && handledRequests >= options.maxRequests) {
        break;
      }
    }
  } finally {
    process.removeListener("SIGINT", cleanup);
    process.removeListener("SIGTERM", cleanup);
    options.signal?.removeEventListener("abort", cleanup);
    if (expirationTimer) clearTimeout(expirationTimer);
    controller.abort();
    for (const requestController of requestControllers.values()) requestController.abort();
    requestControllers.clear();
    await Promise.allSettled(inFlightRequests);
    await localTargetWatch.catch(() => undefined);
    await closeGatewaySession(plan, session).catch(() => undefined);
  }

  return session;
}

async function watchLocalPreviewTarget(
  target: PreviewTarget,
  controller: AbortController,
  options: { intervalMs: number; timeoutMs: number },
) {
  while (!controller.signal.aborted) {
    try {
      await delay(options.intervalMs, undefined, { signal: controller.signal });
    } catch {
      return;
    }

    if (controller.signal.aborted) return;

    const reachable = await isLocalPreviewTargetReachable(target.localUrl, options.timeoutMs);
    if (!reachable && !controller.signal.aborted) {
      logger.warn(
        `Local preview target ${target.localUrl} is no longer reachable. Closing preview session.`,
      );
      controller.abort(new Error("Local preview target is no longer reachable."));
      return;
    }
  }
}

/**
 * Whether the local target accepts connections. It opens and closes a TCP connection instead of
 * sending a request, so it never runs the app's routes or shows up in the app's analytics, and a
 * page that renders slowly doesn't count as a stopped app.
 */
export function isLocalPreviewTargetReachable(
  targetUrl: string,
  timeoutMs: number,
): Promise<boolean> {
  const url = new URL(targetUrl);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (reachable: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(reachable);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export async function createGatewaySession(
  plan: PreviewGatewayPlan,
  timeoutMs: number,
): Promise<PreviewGatewaySession> {
  const response = await fetch(`${plan.gatewayUrl}/api/sessions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(plan.relayToken ? { authorization: `Bearer ${plan.relayToken}` } : {}),
    },
    body: JSON.stringify({
      name: plan.requestedName,
      hostname: plan.requestedHostname,
      localUrl: plan.target.localUrl,
      ...(plan.expiresInMs ? { expiresInMs: plan.expiresInMs } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(
      `Preview gateway rejected the session (${response.status}): ${await response.text()}`,
    );
  }

  const session = (await response.json()) as PreviewGatewaySession;
  if (!session.id || !session.token || !session.publicUrl) {
    throw new Error("Preview gateway returned an invalid session.");
  }

  return session;
}

function getSetCookies(headers: Headers): string[] {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  return getSetCookie?.call(headers) || [];
}

export async function forwardGatewayRequest(
  target: PreviewTarget,
  request: PreviewGatewayRequest,
  options: ForwardGatewayRequestOptions = {},
): Promise<PreviewGatewayResponse> {
  const headers = new Headers();
  const requestHeaders = request.headers || {};
  const requestHopByHopHeaders = getHopByHopHeaderNames(requestHeaders);
  for (const [key, value] of Object.entries(requestHeaders)) {
    const normalized = key.toLowerCase();
    if (requestHopByHopHeaders.has(normalized) || normalized.startsWith("sec-websocket-")) {
      continue;
    }
    headers.set(key, value);
  }

  headers.set("x-farm-preview", "1");
  // The body crosses the tunnel decoded, so what the visitor accepts is not for this request.
  // fetch would leave an encoding it doesn't know, such as zstd in Node.js 22, as it is.
  headers.set("accept-encoding", "identity");

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD" && Boolean(request.body);
  const response = await fetch(resolveGatewayTargetUrl(target.localUrl, request.path), {
    method,
    headers,
    body: hasBody
      ? Buffer.from(request.body || "", request.encoding === "base64" ? "base64" : "utf8")
      : undefined,
    redirect: "manual",
    signal: options.signal,
  });

  const responseHeaders: Record<string, string | string[]> = {};
  const responseHopByHopHeaders = getHopByHopHeaderNames(response.headers);
  response.headers.forEach((value, key) => {
    const normalized = key.toLowerCase();
    // Set-Cookie is collected separately: Headers.forEach folds repeated
    // headers into one comma-joined value, which corrupts multiple cookies.
    if (
      !responseHopByHopHeaders.has(normalized) &&
      normalized !== "content-encoding" &&
      normalized !== "set-cookie"
    ) {
      responseHeaders[key] = value;
    }
  });
  const setCookies = getSetCookies(response.headers);
  if (setCookies.length > 0) {
    responseHeaders["set-cookie"] = setCookies;
  }

  const responseBody = await readResponseBody(
    response,
    options.maxResponseBodyBytes ?? DEFAULT_MAX_RESPONSE_BODY_BYTES,
  );
  return {
    status: response.status,
    headers: responseHeaders,
    body: responseBody.toString("base64"),
    encoding: "base64",
  };
}

function resolveGatewayTargetUrl(targetUrl: string, requestPath: string): URL {
  if (!requestPath.startsWith("/") || /^[/\\]{2}/.test(requestPath)) {
    throw new Error("Preview request path cannot change the local target authority.");
  }

  const base = new URL(targetUrl);
  base.pathname = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
  base.search = "";
  base.hash = "";
  const resolved = new URL(requestPath.slice(1), base);
  if (resolved.origin !== base.origin || !resolved.pathname.startsWith(base.pathname)) {
    throw new Error("Preview request path cannot leave the local target path.");
  }
  return resolved;
}

async function readResponseBody(response: Response, maxBytes: number) {
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (
    !response.headers.has("content-encoding") &&
    Number.isFinite(contentLength) &&
    contentLength > maxBytes
  ) {
    await response.body?.cancel();
    throw new Error(`The local preview response exceeded the ${maxBytes} byte limit.`);
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error(`The local preview response exceeded the ${maxBytes} byte limit.`);
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return Buffer.concat(chunks, size);
}

async function pollGatewayRequests(
  plan: PreviewGatewayPlan,
  session: PreviewGatewaySession,
  options: { signal: AbortSignal; pollTimeoutMs: number },
) {
  try {
    const control = createGatewayControlRequest(
      `${plan.gatewayUrl}/api/sessions/${session.id}/requests?wait=${options.pollTimeoutMs}`,
      plan,
      session,
    );
    const response = await fetch(control.url, {
      headers: {
        accept: "application/json",
        ...control.headers,
      },
      signal: options.signal,
    });

    if (response.status === 204) {
      return [];
    }
    if (!response.ok) {
      throw new Error(`Preview gateway poll failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { requests?: PreviewGatewayRequest[] };
    return data.requests || [];
  } catch (error) {
    if (options.signal.aborted) return [];
    throw error;
  }
}

async function sendGatewayResponse(
  plan: PreviewGatewayPlan,
  session: PreviewGatewaySession,
  requestId: string,
  responseBody: PreviewGatewayResponse,
  signal: AbortSignal,
) {
  const control = createGatewayControlRequest(
    `${plan.gatewayUrl}/api/sessions/${session.id}/responses/${requestId}`,
    plan,
    session,
  );
  const response = await fetch(control.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...control.headers,
    },
    body: JSON.stringify(responseBody),
    signal,
  });

  if (!response.ok) {
    throw new Error(
      `Preview gateway response upload failed (${response.status}): ${await response.text()}`,
    );
  }
}

async function closeGatewaySession(plan: PreviewGatewayPlan, session: PreviewGatewaySession) {
  const control = createGatewayControlRequest(
    `${plan.gatewayUrl}/api/sessions/${session.id}`,
    plan,
    session,
  );
  await fetch(control.url, {
    method: "DELETE",
    headers: control.headers,
  });
}

function createGatewayControlRequest(
  endpoint: string,
  plan: PreviewGatewayPlan,
  session: PreviewGatewaySession,
): { url: string; headers: Record<string, string> } {
  if (plan.controlAuth === "query") {
    const url = new URL(endpoint);
    url.searchParams.set("token", session.token);
    return { url: url.toString(), headers: {} };
  }
  return {
    url: endpoint,
    headers: { authorization: `Bearer ${session.token}` },
  };
}

export function formatGatewayPlan(plan: PreviewGatewayPlan) {
  return [
    `Gateway: ${plan.gatewayUrl}`,
    `Relay:   ${plan.relayUrl}`,
    `Local:   ${plan.target.localUrl}`,
    ...(plan.project ? [`Project: ${plan.project}`] : []),
    `Public:  ${plan.requestedPublicUrl}`,
    ...(plan.expiresInMs
      ? [`Expires: after ${formatCompactPreviewDuration(plan.expiresInMs)}`]
      : []),
  ].join("\n");
}

function formatRequestPath(path: string) {
  if (path.length <= 96) {
    return path;
  }

  return `${path.slice(0, 93)}...`;
}

function createGatewayErrorResponse(error: unknown): PreviewGatewayResponse {
  const message = error instanceof Error ? error.message : String(error);
  return {
    status: 502,
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: Buffer.from(message).toString("base64"),
    encoding: "base64",
  };
}

/** The gateway farm preview uses: --gateway, then FARM_PREVIEW_GATEWAY_URL, then the hosted one. */
export function resolvePreviewGatewayUrl(gatewayUrl?: string) {
  return normalizeGatewayUrl(
    gatewayUrl || process.env.FARM_PREVIEW_GATEWAY_URL || DEFAULT_GATEWAY_URL,
  );
}

function normalizeGatewayUrl(value: string) {
  const url = new URL(value);
  // Credentials and grants travel to the gateway, so it needs TLS unless it is this machine.
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  ) {
    throw new Error(
      `The Farm Preview gateway must use https (plain http only on localhost), received ${url.protocol}//${url.host}`,
    );
  }
  return value.replace(/\/+$/, "");
}

function normalizeRelayUrl(value: string) {
  const url = new URL(value);
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error(`Preview relay must use ws or wss, received ${url.protocol}`);
  }
  const pathname = url.pathname.replace(/\/+$/, "");
  url.pathname = pathname.endsWith("/agent") ? pathname : `${pathname}/agent`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function normalizePreviewDomain(value: string) {
  return value
    .replace(/^https?:\/\//, "")
    .replace(/^\.*/, "")
    .replace(/\/*$/, "");
}

function sanitizePreviewName(value: string | undefined) {
  if (!value) return undefined;
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function randomPreviewName() {
  return `farm-${Math.random().toString(36).slice(2, 8)}`;
}
