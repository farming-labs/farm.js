export const FARM_DEPLOYMENT_ID_HEADER = "x-farm-deployment-id";
export const FARM_DEPLOYMENT_MISMATCH_HEADER = "x-farm-deployment-mismatch";
export const FARM_DEPLOYMENT_COOKIE = "__farm_deployment";
export const FARM_DEPLOYMENT_MISMATCH_CODE = "FARM_DEPLOYMENT_MISMATCH";
export const FARM_DEPLOYMENT_MISMATCH_STATUS = 409;

export type FarmPresetRuntime = "node" | "edge" | "unknown";

export function getFarmPresetRuntime(preset: string): FarmPresetRuntime {
  if (
    preset === "cloudflare" ||
    preset === "cloudflare-pages" ||
    preset === "cloudflare-module" ||
    preset === "netlify-edge" ||
    preset === "deno"
  ) {
    return "edge";
  }

  if (
    preset === "node-server" ||
    preset === "vercel" ||
    preset === "netlify" ||
    preset === "aws-lambda" ||
    preset === "azure" ||
    preset === "firebase" ||
    preset === "bun" ||
    preset === "self-host" ||
    preset === "farm"
  ) {
    return "node";
  }

  return "unknown";
}

/**
 * Presets whose function returns text responses as a string. Their adapters look at the content type
 * alone and read a compressed page as UTF-8, which destroys it.
 */
const STRING_BODY_PRESETS = new Set(["aws-lambda", "stormkit"]);

/** Whether a response the server compresses reaches the browser intact on this preset. */
export function canSendCompressedResponses(preset: string): boolean {
  return !STRING_BODY_PRESETS.has(preset);
}

export interface FarmDeploymentMismatch {
  clientDeploymentId: string;
  serverDeploymentId: string;
}

export interface FarmDeploymentResponseOptions {
  setCookie?: boolean;
  cookiePath?: string;
  secureCookie?: boolean;
}

export class FarmDeploymentMismatchError extends Error {
  readonly name = "FarmDeploymentMismatchError";
  readonly code = FARM_DEPLOYMENT_MISMATCH_CODE;
  readonly retryable = false;

  constructor(
    readonly clientDeploymentId: string,
    readonly serverDeploymentId: string,
  ) {
    super("The application was updated while this page was open. Refresh before trying again.");
  }
}

export function normalizeFarmDeploymentId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError("Farm deploymentId must be a non-empty string");
  }

  const normalized = value.trim();
  if (normalized.length > 200 || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new TypeError("Farm deploymentId must be at most 200 characters without control bytes");
  }

  return normalized;
}

export function createFarmDeploymentRequestHeaders(
  deploymentId: string | undefined,
  init?: HeadersInit,
): Headers {
  const headers = new Headers(init);
  if (deploymentId) {
    headers.set(FARM_DEPLOYMENT_ID_HEADER, deploymentId);
  }
  return headers;
}

export function getFarmRequestDeploymentId(
  request: Pick<Request, "headers" | "method">,
): string | undefined {
  const headerValue = request.headers.get(FARM_DEPLOYMENT_ID_HEADER)?.trim();
  if (headerValue) return headerValue;

  if (isSafeRequestMethod(request.method)) return undefined;
  return readCookie(request.headers.get("cookie"), FARM_DEPLOYMENT_COOKIE);
}

export function getFarmDeploymentMismatch(
  request: Pick<Request, "headers" | "method">,
  serverDeploymentId: string | undefined,
): FarmDeploymentMismatch | null {
  if (!serverDeploymentId) return null;

  const clientDeploymentId = getFarmRequestDeploymentId(request);
  if (!clientDeploymentId || clientDeploymentId === serverDeploymentId) return null;

  return { clientDeploymentId, serverDeploymentId };
}

export function createFarmDeploymentMismatchResponse(mismatch: FarmDeploymentMismatch): Response {
  return new Response(
    JSON.stringify({
      error: FARM_DEPLOYMENT_MISMATCH_CODE,
      message: "The application deployment changed. Refresh before retrying this request.",
    }),
    {
      status: FARM_DEPLOYMENT_MISMATCH_STATUS,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        [FARM_DEPLOYMENT_ID_HEADER]: mismatch.serverDeploymentId,
        [FARM_DEPLOYMENT_MISMATCH_HEADER]: "1",
      },
    },
  );
}

export function withFarmDeploymentResponse(
  response: Response,
  deploymentId: string | undefined,
  options: FarmDeploymentResponseOptions = {},
): Response {
  if (!deploymentId) return response;

  const headers = new Headers(response.headers);
  headers.set(FARM_DEPLOYMENT_ID_HEADER, deploymentId);
  if (options.setCookie) {
    headers.append(
      "Set-Cookie",
      createFarmDeploymentCookie(
        deploymentId,
        options.cookiePath ?? "/",
        options.secureCookie ?? false,
      ),
    );
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function getFarmResponseDeploymentId(
  response: Pick<Response, "headers">,
): string | undefined {
  return response.headers.get(FARM_DEPLOYMENT_ID_HEADER)?.trim() || undefined;
}

export function isFarmDeploymentMismatchResponse(
  response: Pick<Response, "headers" | "status">,
  clientDeploymentId: string | undefined,
): boolean {
  const serverDeploymentId = getFarmResponseDeploymentId(response);
  if (clientDeploymentId && serverDeploymentId && clientDeploymentId !== serverDeploymentId) {
    return true;
  }

  return (
    response.status === FARM_DEPLOYMENT_MISMATCH_STATUS &&
    response.headers.get(FARM_DEPLOYMENT_MISMATCH_HEADER) === "1"
  );
}

export function createFarmDeploymentMismatchError(
  response: Pick<Response, "headers">,
  clientDeploymentId: string,
): FarmDeploymentMismatchError {
  return new FarmDeploymentMismatchError(
    clientDeploymentId,
    getFarmResponseDeploymentId(response) || "unknown",
  );
}

const deploymentCookieCache = new Map<string, string>();
const MAX_DEPLOYMENT_COOKIE_CACHE_ENTRIES = 64;

export function createFarmDeploymentCookie(
  deploymentId: string,
  path = "/",
  secure = false,
): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const cacheKey = `${deploymentId}\0${normalizedPath}\0${secure ? "1" : "0"}`;
  const cached = deploymentCookieCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const base = `${FARM_DEPLOYMENT_COOKIE}=${encodeURIComponent(deploymentId)}; Path=${normalizedPath}; HttpOnly; SameSite=Lax`;
  const value = secure ? `${base}; Secure` : base;
  if (deploymentCookieCache.size >= MAX_DEPLOYMENT_COOKIE_CACHE_ENTRIES) {
    deploymentCookieCache.clear();
  }
  deploymentCookieCache.set(cacheKey, value);
  return value;
}

/**
 * A request's Cookie header without the deployment cookie, or undefined when no other cookie
 * remains. The deployment cookie names a release, never a visitor, so a request carrying only it
 * may still be answered from, and fill, a shared cache.
 */
export function withoutFarmDeploymentCookie(
  cookieHeader: string | null | undefined,
): string | undefined {
  if (!cookieHeader) return undefined;
  if (!cookieHeader.includes(FARM_DEPLOYMENT_COOKIE)) return cookieHeader;
  const remaining = cookieHeader
    .split(";")
    .filter((part) => {
      const separator = part.indexOf("=");
      const name = (separator === -1 ? part : part.slice(0, separator)).trim();
      return name !== FARM_DEPLOYMENT_COOKIE && part.trim() !== "";
    })
    .join(";")
    .trim();
  return remaining || undefined;
}

function readCookie(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;

  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1 || part.slice(0, separator).trim() !== name) continue;

    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  return undefined;
}

function isSafeRequestMethod(method: string): boolean {
  return ["GET", "HEAD", "OPTIONS", "QUERY"].includes(method.toUpperCase());
}

const CLOUDFLARE_POPULATE_PROCESS_ENV_FLAG = "nodejs_compat_populate_process_env";
const CLOUDFLARE_DO_NOT_POPULATE_PROCESS_ENV_FLAG = "nodejs_compat_do_not_populate_process_env";
/** The compatibility date from which Workers populate `process.env` by default. */
const CLOUDFLARE_POPULATE_PROCESS_ENV_DATE = "2025-04-01";

/**
 * The compatibility flags a generated Wrangler config needs so the worker's vars
 * and secrets reach `process.env`, or undefined when it needs no change.
 *
 * Farm builds Workers at a compatibility date before `process.env` was populated
 * by default, so server code reading it, such as an integration falling back to
 * `process.env.STRIPE_SECRET_KEY`, saw none of them. A config whose date already
 * populates `process.env`, or that opts out, is left as it is, since workerd
 * refuses to start with both flags.
 */
export function resolveCloudflareProcessEnvFlags(wrangler: {
  compatibility_date?: unknown;
  compatibility_flags?: unknown;
}): string[] | undefined {
  const date = wrangler.compatibility_date;
  const flags = wrangler.compatibility_flags;
  if (typeof date !== "string" || date >= CLOUDFLARE_POPULATE_PROCESS_ENV_DATE) return undefined;
  if (!Array.isArray(flags) || !flags.includes("nodejs_compat")) return undefined;
  if (
    flags.includes(CLOUDFLARE_POPULATE_PROCESS_ENV_FLAG) ||
    flags.includes(CLOUDFLARE_DO_NOT_POPULATE_PROCESS_ENV_FLAG)
  ) {
    return undefined;
  }
  return [...flags, CLOUDFLARE_POPULATE_PROCESS_ENV_FLAG];
}

const nodeModules = (names: string): Array<[string, string]> =>
  names.split(" ").map((name) => [`enable_nodejs_${name}`, `disable_nodejs_${name}`]);

/**
 * What packages written for Node.js need of Workers: the flag that turns each on, and the one that
 * turns it off. Workers do it by default from the compatibility date in front.
 */
const CLOUDFLARE_NODE_FLAGS: ReadonlyArray<[date: string, flags: Array<[string, string]>]> = [
  ["2025-05-05", [["enable_weak_ref", "disable_weak_ref"]]],
  ["2025-08-15", [["expose_global_message_channel", "no_expose_global_message_channel"]]],
  ["2025-08-15", nodeModules("http_modules")],
  ["2025-09-01", nodeModules("http_server_modules http2_module")],
  // `node:process` exists before, but without most of its members, such as `cwd()`.
  ["2025-09-15", nodeModules("fs_module os_module process_v2")],
  ["2025-09-21", nodeModules("console_module")],
  ["2025-10-01", nodeModules("vm_module")],
  [
    "2025-12-04",
    nodeModules("cluster_module domain_module punycode_module trace_events_module wasi_module"),
  ],
  // Without it, `require("node:events")` is a module object with the class in its `default`.
  ["2026-01-22", [["require_returns_default_export", "require_returns_namespace"]]],
  ["2026-01-29", nodeModules("dgram_module inspector_module")],
  [
    "2026-03-17",
    nodeModules(
      "child_process_module perf_hooks_module readline_module repl_module tty_module v8_module worker_threads_module",
    ),
  ],
];

/**
 * The compatibility flags a generated Wrangler config needs so that packages written for Node.js
 * run on Workers, or undefined when it needs no change.
 *
 * Farm builds Workers at a compatibility date before Workers had most Node.js modules, and an
 * import of a missing one stops the whole worker, even where the package never uses it. A package
 * that extends the class it gets from `require("events")` stopped it too. What the app turns off
 * stays off, since workerd refuses to start with both flags.
 */
export function resolveCloudflareNodeModuleFlags(wrangler: {
  compatibility_date?: unknown;
  compatibility_flags?: unknown;
}): string[] | undefined {
  const date = wrangler.compatibility_date;
  const flags = wrangler.compatibility_flags;
  if (typeof date !== "string") return undefined;
  if (!Array.isArray(flags) || !flags.includes("nodejs_compat")) return undefined;
  const added = CLOUDFLARE_NODE_FLAGS.filter(([since]) => date < since)
    .flatMap(([, pairs]) => pairs)
    .filter(([on, off]) => !flags.includes(on) && !flags.includes(off))
    .map(([on]) => on);
  return added.length > 0 ? [...flags, ...added] : undefined;
}
