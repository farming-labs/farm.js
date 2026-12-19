import {
  createSafeFetch,
  isPrivateAddress,
  SafeFetchError,
  type SafeFetchLookup,
} from "@farm.js/core/safe-fetch";

export type WebhookDestinationErrorCode =
  | "INVALID_URL"
  | "PROTOCOL_NOT_ALLOWED"
  | "CREDENTIALS_IN_URL"
  | "ADDRESS_BLOCKED"
  | "REDIRECT_NOT_ALLOWED"
  | "DNS_FAILED";

export class WebhookDestinationError extends Error {
  readonly code: WebhookDestinationErrorCode;
  readonly url: string | undefined;
  readonly status = 400 as const;
  declare readonly cause?: unknown;

  constructor(
    code: WebhookDestinationErrorCode,
    message: string,
    options: { url?: string | undefined; cause?: unknown } = {},
  ) {
    super(message);
    if (options.cause !== undefined) this.cause = options.cause;
    this.name = "WebhookDestinationError";
    this.code = code;
    this.url = options.url;
  }
}

export interface DestinationGuardOptions {
  /**
   * Allow loopback, private, and link-local destinations (such as `http://127.0.0.1:...` or
   * `http://localhost:...`). Defaults to `false`, including in development.
   */
  allowLocalUrls?: boolean | undefined;
}

export interface WebhookHttpRequestInit {
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface WebhookHttpDeliveryOptions extends DestinationGuardOptions {
  /** Custom HTTP transport for tests. Destination URL and redirect checks still run. */
  fetch?: typeof globalThis.fetch | undefined;
  /** Custom DNS resolver passed through to `@farm.js/core/safe-fetch` on Node. */
  lookup?: SafeFetchLookup | undefined;
}

export interface WebhookHttpDeliveryResult {
  succeeded: boolean;
  statusCode: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number;
}

const MAX_RESPONSE_SNIPPET_BYTES = 2048;
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);
const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
];

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!normalized) return true;
  if (BLOCKED_HOSTNAMES.has(normalized)) return true;
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return true;
  return isPrivateAddress(normalized);
}

/**
 * Validate a webhook destination URL. Refuses non-HTTP(S) protocols, embedded credentials,
 * loopback/local hostnames, and private/loopback/link-local IP literals unless
 * `allowLocalUrls: true` is explicitly passed.
 */
export function validateDestinationUrl(rawUrl: string, options: DestinationGuardOptions = {}): URL {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new WebhookDestinationError("INVALID_URL", "Webhook URL must be a non-empty string.", {
      url: typeof rawUrl === "string" ? rawUrl : undefined,
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (cause) {
    throw new WebhookDestinationError("INVALID_URL", `Not a valid webhook URL: ${rawUrl}`, {
      url: rawUrl,
      cause,
    });
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new WebhookDestinationError(
      "PROTOCOL_NOT_ALLOWED",
      `Webhook destinations must use http or https, not ${parsed.protocol}`,
      { url: parsed.href },
    );
  }

  if (parsed.username || parsed.password) {
    throw new WebhookDestinationError(
      "CREDENTIALS_IN_URL",
      "Webhook URLs must not include embedded credentials.",
      { url: parsed.href },
    );
  }

  const allowLocalUrls = options.allowLocalUrls === true;
  if (!allowLocalUrls && isBlockedHostname(parsed.hostname)) {
    throw new WebhookDestinationError(
      "ADDRESS_BLOCKED",
      `Webhook destination ${JSON.stringify(parsed.hostname)} points to a private, loopback, or link-local address. Pass \`allowLocalUrls: true\` explicitly to allow local URLs.`,
      { url: parsed.href },
    );
  }

  return parsed;
}

async function readResponseSnippet(response: Response): Promise<string | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength >= MAX_RESPONSE_SNIPPET_BYTES) {
        chunks.push(value.subarray(0, MAX_RESPONSE_SNIPPET_BYTES - total));
        total = MAX_RESPONSE_SNIPPET_BYTES;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    // Ignore stream errors after reading a partial body snippet.
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

function mapSafeFetchError(error: SafeFetchError): WebhookDestinationError {
  switch (error.code) {
    case "INVALID_URL":
    case "PROTOCOL_NOT_ALLOWED":
    case "CREDENTIALS_IN_URL":
    case "ADDRESS_BLOCKED":
    case "REDIRECT_NOT_ALLOWED":
    case "DNS_FAILED":
      return new WebhookDestinationError(error.code, error.message, {
        url: error.url,
        cause: error,
      });
    default:
      return new WebhookDestinationError("ADDRESS_BLOCKED", error.message, {
        url: error.url,
        cause: error,
      });
  }
}

/**
 * Send one webhook delivery HTTP POST request with SSRF and no-redirect enforcement.
 *
 * On Node, uses `@farm.js/core/safe-fetch` so DNS resolution is pinned and private/loopback/link-local
 * addresses are rejected at connect time. On runtimes where `node:http` `lookup` hooks are unavailable
 * (such as Cloudflare Workers / `workerd`), enforces the hostname and literal-IP check and refuses redirects.
 */
export async function deliverHttpRequest(
  rawUrl: string,
  init: WebhookHttpRequestInit,
  options: WebhookHttpDeliveryOptions = {},
): Promise<WebhookHttpDeliveryResult> {
  const started = Date.now();
  let parsedUrl: URL;
  try {
    parsedUrl = validateDestinationUrl(rawUrl, options);
  } catch (error) {
    return {
      succeeded: false,
      statusCode: null,
      responseBody: null,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    };
  }

  const requestHeaders = {
    "content-type": "application/json",
    "user-agent": "farm.js-webhooks/1",
    ...init.headers,
  };
  const signal = AbortSignal.timeout(init.timeoutMs);
  const allowLocalUrls = options.allowLocalUrls === true;

  try {
    let response: Response;
    if (options.fetch) {
      response = await options.fetch(parsedUrl.href, {
        method: "POST",
        headers: requestHeaders,
        body: init.body,
        redirect: "manual",
        signal,
      });
    } else if (allowLocalUrls) {
      response = await globalThis.fetch(parsedUrl.href, {
        method: "POST",
        headers: requestHeaders,
        body: init.body,
        redirect: "manual",
        signal,
      });
    } else {
      const safe = createSafeFetch(options.lookup ? { lookup: options.lookup } : {});
      try {
        response = await safe(parsedUrl.href, {
          method: "POST",
          headers: requestHeaders,
          body: init.body,
          redirect: "error",
          signal,
        });
      } catch (error) {
        if (error instanceof SafeFetchError && error.code === "UNSUPPORTED_RUNTIME") {
          // Workers (workerd) and runtimes without node:http lookup hooks cannot pin DNS;
          // validateDestinationUrl already rejected private/loopback/link-local literals and hostnames.
          response = await globalThis.fetch(parsedUrl.href, {
            method: "POST",
            headers: requestHeaders,
            body: init.body,
            redirect: "manual",
            signal,
          });
        } else if (error instanceof SafeFetchError) {
          throw mapSafeFetchError(error);
        } else {
          throw error;
        }
      }
    }

    if (response.type === "opaqueredirect" || isRedirectStatus(response.status)) {
      await response.body?.cancel().catch(() => {});
      return {
        succeeded: false,
        statusCode: response.status || null,
        responseBody: null,
        error: `Webhook destination ${parsedUrl.href} responded with a redirect (${response.status || "opaque"}); redirects are not followed.`,
        durationMs: Date.now() - started,
      };
    }

    const responseBody = await readResponseSnippet(response);
    const succeeded = response.status >= 200 && response.status < 300;
    return {
      succeeded,
      statusCode: response.status,
      responseBody,
      error: succeeded ? null : `HTTP ${response.status}`,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      succeeded: false,
      statusCode: null,
      responseBody: null,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    };
  }
}
