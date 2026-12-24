import { applyFarmBasePath, normalizeFarmBasePath } from "./base-path";
import type { HeaderConfig, RedirectConfig } from "./config";
import { isFarmRedirectStatus, type FarmRedirectStatus } from "./navigation-errors";
import type { FarmRouteRuntimeConfig } from "./route-runtime";
import { compareFarmRouteRuleSpecificity, normalizeFarmRouteRuntimeConfig } from "./route-runtime";
import { compileConfigRoutePattern, validateConfigRouteSource } from "./plugins/route-pattern";

export type FarmRouteRuleRenderMode = "static" | "dynamic";

export type FarmRouteRuleRedirect =
  | string
  | {
      to: string;
      statusCode?: FarmRedirectStatus;
      permanent?: boolean;
    };

export type FarmRouteRuleCors =
  | boolean
  | {
      origin?: string;
      methods?: string | readonly string[];
      headers?: string | readonly string[];
    };

export interface FarmRouteRule extends FarmRouteRuntimeConfig {
  prerender?: boolean;
  render?: FarmRouteRuleRenderMode;
  ssr?: boolean;
  swr?: boolean | number;
  isr?: boolean | number;
  cors?: FarmRouteRuleCors;
  headers?: Record<string, string>;
  redirect?: FarmRouteRuleRedirect;
}

export type FarmRouteRules = Record<string, FarmRouteRule>;

/** Whether a rule asks the build to write the pages it covers as files. */
export function isPrerenderRouteRule(rule: FarmRouteRule): boolean {
  return rule.render === undefined ? rule.prerender === true : rule.render === "static";
}

export function normalizeRouteRules(routeRules: FarmRouteRules | undefined): FarmRouteRules {
  if (!routeRules) return {};

  const normalized: FarmRouteRules = {};
  const normalizedSources = new Map<string, string>();
  for (const [source, rule] of Object.entries(routeRules)) {
    if (!rule) continue;
    const normalizedSource = normalizeRuleSource(source);
    validateConfigRouteSource(normalizedSource, `Route rule "${source}" source`);
    assertSingleCatchAll(normalizedSource);
    const existingSource = normalizedSources.get(normalizedSource);
    if (existingSource !== undefined) {
      throw new Error(
        `Route rules "${existingSource}" and "${source}" both normalize to "${normalizedSource}".`,
      );
    }
    normalizedSources.set(normalizedSource, source);
    if (
      typeof rule.redirect === "object" &&
      rule.redirect.statusCode !== undefined &&
      !isFarmRedirectStatus(rule.redirect.statusCode)
    ) {
      throw new RangeError(
        `Route rule "${normalizedSource}" redirect.statusCode must be one of 301, 302, 303, 307, or 308.`,
      );
    }
    normalized[normalizedSource] = {
      ...rule,
      ...normalizeFarmRouteRuntimeConfig(rule, `Route rule "${normalizedSource}"`),
    };
  }
  return normalized;
}

export function routeRulesToRedirects(routeRules: FarmRouteRules): RedirectConfig[] {
  return Object.entries(routeRules)
    .filter((entry): entry is [string, FarmRouteRule & { redirect: FarmRouteRuleRedirect }] =>
      Boolean(entry[1].redirect),
    )
    .map(([source, rule]) => {
      const redirect = typeof rule.redirect === "string" ? { to: rule.redirect } : rule.redirect;
      return {
        source,
        destination: redirect.to,
        permanent: redirect.permanent,
        statusCode: redirect.statusCode ?? (redirect.permanent === true ? 308 : undefined),
      };
    });
}

export function routeRulesToHeaders(routeRules: FarmRouteRules): HeaderConfig[] {
  const configs: HeaderConfig[] = [];

  for (const [source, rule] of Object.entries(routeRules)) {
    const headers = {
      ...normalizeCorsHeaders(rule.cors),
      ...rule.headers,
    };

    const entries = Object.entries(headers);
    if (entries.length === 0) continue;

    configs.push({
      source,
      headers: entries.map(([key, value]) => ({ key, value })),
    });
  }

  return configs;
}

export function routeRulesToNitroRouteRules(routeRules: FarmRouteRules): Record<string, any> {
  const nitroRules: Record<string, any> = {};

  for (const [source, rule] of Object.entries(routeRules)) {
    const nitroRule: Record<string, any> = { ...rule };

    if (rule.render === "static") {
      nitroRule.prerender = true;
    } else if (rule.render === "dynamic") {
      nitroRule.prerender = false;
    }

    if (rule.redirect) {
      const redirect = typeof rule.redirect === "string" ? { to: rule.redirect } : rule.redirect;
      if (hasExplicitQuery(redirect.to)) {
        // Nitro merges the incoming query into redirect targets, including when
        // the target already declares one. Farm's redirect contract replaces
        // the incoming query in that case, so let the bundled Farm handler own
        // these redirects instead of changing their meaning in production.
        delete nitroRule.redirect;
      } else {
        nitroRule.redirect = {
          to: redirect.to,
          status: redirect.statusCode ?? (redirect.permanent === true ? 308 : 307),
        };
      }
    }

    if (rule.cors) {
      nitroRule.cors = resolveNitroCorsOptions(rule);
      nitroRule.headers = {
        ...normalizeCorsHeaders(rule.cors),
        ...rule.headers,
      };
    }

    delete nitroRule.render;
    delete nitroRule.runtime;
    delete nitroRule.regions;
    delete nitroRule.maxDuration;
    nitroRules[source] = nitroRule;
  }

  return nitroRules;
}

/**
 * Keeps the responses of `swr` rules in Vercel's CDN. Nitro's Vercel preset reads only `isr`, so
 * without it the function would render these routes on every request. `isr: true` has no end, as
 * `swr: true` has none on Vercel. A rule that sets `isr` itself keeps it.
 */
export function mapVercelSwrRules(nitroRules: Record<string, any>): Record<string, any> {
  return Object.fromEntries(
    Object.entries(nitroRules).map(([source, rule]) => {
      if (rule.isr !== undefined) return [source, rule];
      if (rule.cache === false) return [source, { ...rule, isr: false }];
      const swr = rule.swr ?? rule.cache?.swr;
      if (!swr) return [source, rule];
      const seconds = typeof swr === "number" ? swr : rule.cache?.maxAge;
      return [source, { ...rule, isr: seconds > 0 ? seconds : true }];
    }),
  );
}

/**
 * Nitro matches route rules against the full request path, and a Farm app is served below its
 * basePath, so each rule also applies at `basePath + source`: a `swr`, `cache`, `cors` or
 * `redirect` rule written for `/about` must cover the `/console/about` visitors request. The app
 * path keeps its rule, as before. Local API routes are not served below the basePath, so a rule for
 * the API path is not copied, and an app-relative redirect target moves below the basePath as
 * Farm's own redirects do. A target of `/` becomes the base path spelled as the app answers it,
 * which depends on `trailingSlash`.
 */
export function nitroRouteRulesBelowBasePath(
  nitroRules: Record<string, any>,
  basePath: string | undefined,
  apiServerBasePath: string,
  trailingSlash = false,
): Record<string, any> {
  const prefix = normalizeFarmBasePath(basePath);
  if (!prefix) return nitroRules;
  const isAPISource = (source: string) =>
    source === apiServerBasePath || source.startsWith(`${apiServerBasePath}/`);

  const rules: Record<string, any> = { ...nitroRules };
  for (const [source, rule] of Object.entries(nitroRules)) {
    if (isAPISource(source)) continue;
    const publicSource = applyFarmBasePath(source, prefix, true);
    // A rule the app wrote for the public path itself is kept as written.
    if (publicSource in nitroRules) continue;
    const to = rule.redirect?.to;
    rules[publicSource] =
      typeof to === "string" && to.startsWith("/") && !to.startsWith("//")
        ? {
            ...rule,
            redirect: { ...rule.redirect, to: applyFarmBasePath(to, prefix, trailingSlash) },
          }
        : rule;
  }
  return rules;
}

/**
 * The headers a production server answers a CORS preflight (`OPTIONS` with `Origin` and
 * `Access-Control-Request-Method`) for `pathname` with, before app middleware or routes run, or
 * `undefined` when no `cors` rule covers the path. Matching rules merge from broadest to most
 * specific, as Nitro merges them, so a more specific `cors: false` turns a broader rule off.
 */
export function resolveRouteRuleCorsPreflightHeaders(
  routeRules: FarmRouteRules | undefined,
  pathname: string,
): Record<string, string> | undefined {
  if (!routeRules) return undefined;
  let cors: FarmRouteRuleCors | undefined;
  let headers: Record<string, string> = {};
  const matches = Object.entries(routeRules)
    // The matcher the development `routeRules` headers use (routeRulesToHeaders).
    .filter(([source]) => compileConfigRoutePattern(source).regex.test(pathname))
    .sort(([left], [right]) => compareFarmRouteRuleSpecificity(left, right));
  for (const [, rule] of matches) {
    if (rule.cors !== undefined) cors = rule.cors;
    headers = { ...headers, ...normalizeCorsHeaders(rule.cors), ...rule.headers };
  }
  return cors ? headers : undefined;
}

/**
 * A `cors` rule as options for the rule Nitro answers preflights with (h3's `CorsOptions`), so a
 * preflight allows what the response's headers allow. Nitro merges matching rules option by option:
 * each one is set here, so a more specific rule replaces all of a broader one.
 */
function resolveNitroCorsOptions(rule: FarmRouteRule): Record<string, unknown> {
  const headers = new Headers(normalizeCorsHeaders(rule.cors));
  for (const [name, value] of Object.entries(rule.headers ?? {})) headers.set(name, value);
  const list = (name: string) => {
    const value = headers.get(name) ?? "*";
    return value === "*" ? value : value.split(",").map((item) => item.trim());
  };
  const origin = headers.get("access-control-allow-origin") ?? "*";
  return {
    origin: origin === "*" ? origin : [origin],
    methods: list("access-control-allow-methods"),
    allowHeaders: list("access-control-allow-headers"),
    // Browsers refuse credentials with a wildcard origin, and Nitro fails to start with both.
    credentials: origin !== "*" && headers.get("access-control-allow-credentials") === "true",
    maxAge: headers.get("access-control-max-age") ?? false,
  };
}

function normalizeCorsHeaders(cors: FarmRouteRuleCors | undefined): Record<string, string> {
  if (!cors) return {};

  if (cors === true) {
    return {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "*",
      "Access-Control-Allow-Headers": "*",
    };
  }

  return {
    "Access-Control-Allow-Origin": cors.origin ?? "*",
    "Access-Control-Allow-Methods": normalizeList(cors.methods) ?? "*",
    "Access-Control-Allow-Headers": normalizeList(cors.headers) ?? "*",
  };
}

function normalizeList(value: string | readonly string[] | undefined): string | undefined {
  if (!value || typeof value === "string") return value;
  return value.join(", ");
}

/**
 * Nitro matches route rules with rou3, where `*` spans any number of segments as `**` does, and a
 * pattern may hold only one of `*`, `**`, `:name*` or `:name+`. Its own error names neither the
 * rule nor the fix, and only once the build reaches Nitro, so check here and name both.
 */
function assertSingleCatchAll(source: string): void {
  let catchAlls = 0;
  for (const segment of source.split("/")) {
    if (/^:[A-Za-z_]\w*[*+]$/.test(segment)) {
      catchAlls += 1;
      continue;
    }
    const withoutDoubleStars = segment.replace(/\*\*/g, () => {
      catchAlls += 1;
      return "";
    });
    catchAlls += withoutDoubleStars.split("*").length - 1;
  }
  if (catchAlls <= 1) return;

  const segments = source.split("/");
  let last = segments.length - 1;
  while (last > 0 && !segments[last].includes("*")) last -= 1;
  let names = 0;
  const suggestion = segments
    .map((segment, index) =>
      segment === "*" && index !== last ? `:segment${++names === 1 ? "" : names}` : segment,
    )
    .join("/");
  throw new Error(
    `Route rule "${source}" has more than one catch-all. A route rule may use one "*", "**", ` +
      `":name*" or ":name+", and "*" matches any number of segments, as "**" does. Match one ` +
      `segment with a named parameter instead` +
      (suggestion !== source ? `: "${suggestion}".` : `, as in "/:locale/docs/**".`),
  );
}

function normalizeRuleSource(source: string): string {
  const trimmed = source.trim();
  if (!trimmed) {
    throw new TypeError("Route rule source must be a non-empty pathname pattern.");
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function hasExplicitQuery(destination: string): boolean {
  const queryIndex = destination.indexOf("?");
  if (queryIndex === -1) return false;
  const hashIndex = destination.indexOf("#");
  return hashIndex === -1 || queryIndex < hashIndex;
}
