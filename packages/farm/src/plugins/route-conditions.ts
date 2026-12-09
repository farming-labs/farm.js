import type { FarmRouteCondition, RedirectConfig, RewriteConfig } from "../config";

/**
 * `has`/`missing` conditions on config `redirects()` and `rewrites()` entries.
 *
 * This is the single source of truth for condition semantics, shared by the dev
 * plugins (`plugins/config-routes.ts`), the RSC pipeline (`@farm.js/plugin/rsc`),
 * and the generated Nitro entry (`nitro/universal-build.ts`, which imports
 * `matchesFarmRouteConditions` from `@farm.js/core/internal/production-runtime`):
 * a rule applies only when every `has` condition holds and no `missing`
 * condition holds. A path-matching rule whose conditions fail is skipped, so
 * the next rule for the same source is tried.
 *
 * - `cookie`: the named cookie's value, from the request `Cookie` header.
 * - `header`: the named request header (matched case-insensitively).
 * - `query`: a query parameter of the request URL.
 * - `host`: the request URL's hostname.
 *
 * Without `value` a condition is a presence check. With `value` it is an
 * anchored regular-expression test, `^(?:value)$` as in Next.js `has`
 * conditions: `value: "on"` matches exactly `on`, not `none`. A `host` value
 * matches case-insensitively, since hostnames are. Capture groups in `value`
 * are not supported: a `value` is only tested, never interpolated into the
 * destination.
 *
 * Each `value` is compiled once, when the matcher is created
 * (`compileFarmRouteConditions`); matching reuses the compiled pattern.
 */

export interface CompiledFarmRouteCondition extends FarmRouteCondition {
  /**
   * The `value` as an anchored `^(?:value)$` test (case-insensitive for
   * `host`), or `undefined` for a presence check.
   */
  pattern: RegExp | undefined;
}

/** Compile each condition `value` once; presence checks have no pattern. */
export function compileFarmRouteConditions(
  conditions: readonly FarmRouteCondition[] | undefined,
): readonly CompiledFarmRouteCondition[] {
  return (conditions ?? []).map((condition) => ({
    ...condition,
    pattern:
      condition.value === undefined
        ? undefined
        : new RegExp(`^(?:${condition.value})$`, condition.type === "host" ? "i" : undefined),
  }));
}

export function matchesFarmRouteConditions(
  has: readonly CompiledFarmRouteCondition[] | undefined,
  missing: readonly CompiledFarmRouteCondition[] | undefined,
  url: URL,
  headers: Headers,
): boolean {
  for (const condition of has ?? []) {
    if (!matchesFarmRouteCondition(condition, url, headers)) return false;
  }
  for (const condition of missing ?? []) {
    if (matchesFarmRouteCondition(condition, url, headers)) return false;
  }
  return true;
}

export function matchesFarmRouteCondition(
  condition: CompiledFarmRouteCondition,
  url: URL,
  headers: Headers,
): boolean {
  if (condition.type === "query") {
    // A repeated parameter satisfies the condition when any value does.
    const values = url.searchParams.getAll(condition.key ?? "");
    if (condition.pattern === undefined) return values.length > 0;
    return values.some((value) => condition.pattern!.test(value));
  }
  const actual = readFarmRouteConditionValue(condition, url, headers);
  if (actual === undefined) return false;
  if (condition.pattern === undefined) return true;
  return condition.pattern.test(actual);
}

function readFarmRouteConditionValue(
  condition: CompiledFarmRouteCondition,
  url: URL,
  headers: Headers,
): string | undefined {
  switch (condition.type) {
    case "cookie":
      return readFarmCookieValue(headers.get("cookie"), condition.key ?? "");
    case "header":
      return headers.get(condition.key ?? "") ?? undefined;
    case "host":
      return url.hostname.toLowerCase();
    case "query":
      // Handled in matchesFarmRouteCondition so a repeated parameter can match
      // on any of its values; unreachable here.
      return url.searchParams.get(condition.key ?? "") ?? undefined;
  }
}

/** The first cookie with `name`; its value percent-decoded when possible. */
function readFarmCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    const cookieName = (separator === -1 ? part : part.slice(0, separator)).trim();
    if (cookieName !== name) continue;
    const raw = separator === -1 ? "" : part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

/** An RFC 9110 field name (token). */
const HTTP_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Fail fast on a malformed condition list, so `farm dev` and `farm build`
 * reject it at config resolution instead of leaving the rule unmatched.
 * `host` needs a `value`: a host is always present, so a presence-only host
 * condition would match every request.
 */
export function validateFarmRouteConditions(
  conditions: readonly FarmRouteCondition[] | undefined,
  field: string,
): void {
  if (conditions !== undefined && !Array.isArray(conditions)) {
    throw new TypeError(`${field} must be an array`);
  }
  for (const [index, condition] of (conditions ?? []).entries()) {
    const label = `${field}[${index}]`;
    if (!condition || typeof condition !== "object") {
      throw new TypeError(`${label} must be an object with a "type".`);
    }
    if (
      condition.type !== "cookie" &&
      condition.type !== "header" &&
      condition.type !== "query" &&
      condition.type !== "host"
    ) {
      throw new TypeError(`${label}.type must be one of "cookie", "header", "query", or "host".`);
    }
    if (condition.type === "host") {
      if (condition.value === undefined || condition.value === "") {
        throw new TypeError(
          `${label}.value is required for a "host" condition: a host is always present, so a presence-only host condition would match every request.`,
        );
      }
    } else if (typeof condition.key !== "string" || condition.key === "") {
      throw new TypeError(
        `${label}.key must be a non-empty string for a "${condition.type}" condition.`,
      );
    } else if (condition.type === "header" && !HTTP_HEADER_NAME.test(condition.key)) {
      // `Headers.get` throws on an invalid name, which would turn every
      // request the rule's source matches into an error.
      throw new TypeError(
        `${label}.key ${JSON.stringify(condition.key)} is not a valid HTTP header name.`,
      );
    }
    if (condition.value !== undefined) {
      if (typeof condition.value !== "string") {
        throw new TypeError(`${label}.value must be a string regular expression.`);
      }
      try {
        new RegExp(condition.value);
      } catch {
        throw new Error(
          `${label}.value ${JSON.stringify(condition.value)} is not a valid regular expression.`,
        );
      }
    }
  }
}

/**
 * The Nitro cache keys a conditional rule's conditions depend on. A `swr` or
 * `cache` route rule strips everything the cache key does not cover before
 * the handler runs, so a condition on a cached path would see none of it and
 * the wrong result would be cached for everyone. Header conditions vary the
 * cache on the header name, cookie conditions on the cookie name, and query
 * conditions on the parameter name; a `host` condition needs nothing, since
 * the cache key already covers the request origin. Nitro strips
 * `authorization` and `proxy-authorization` regardless of `varies`, so a
 * condition on either sets `allowAuthorization`.
 */
export interface FarmRouteConditionCacheKeys {
  /** Request header names, for a Nitro cache rule's `varies`. */
  varies: string[];
  /** Cookie names, for a Nitro cache rule's `allowCookies`. */
  allowCookies: string[];
  /** Query parameter names, for a Nitro cache rule's `allowQuery`. */
  allowQuery: string[];
  /** Whether a condition reads `authorization` or `proxy-authorization`. */
  allowAuthorization: boolean;
}

export function collectFarmRouteConditionCacheKeys(
  redirects: readonly RedirectConfig[] | undefined,
  rewrites: readonly RewriteConfig[] | undefined,
): FarmRouteConditionCacheKeys {
  const varies = new Set<string>();
  const allowCookies = new Set<string>();
  const allowQuery = new Set<string>();
  let allowAuthorization = false;
  for (const rule of [...(redirects ?? []), ...(rewrites ?? [])]) {
    for (const condition of [...(rule.has ?? []), ...(rule.missing ?? [])]) {
      if (!condition || typeof condition !== "object") continue;
      if (condition.type === "header" && condition.key) {
        const name = condition.key.toLowerCase();
        varies.add(name);
        if (name === "authorization" || name === "proxy-authorization") allowAuthorization = true;
      } else if (condition.type === "cookie" && condition.key) allowCookies.add(condition.key);
      else if (condition.type === "query" && condition.key) allowQuery.add(condition.key);
    }
  }
  return {
    varies: [...varies],
    allowCookies: [...allowCookies],
    allowQuery: [...allowQuery],
    allowAuthorization,
  };
}

/**
 * A Node request's headers as a `Headers` object for condition matching.
 * Multi-valued headers are joined as one comma-separated value, as HTTP
 * defines for every header conditions read except `Set-Cookie`, which a
 * request never carries.
 */
export function toFarmRouteConditionHeaders(
  headers: Record<string, string | string[] | undefined> | undefined,
): Headers | undefined {
  if (!headers) return undefined;
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return result;
}
