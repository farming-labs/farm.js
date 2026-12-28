import { normalizeFarmTrailingSlashPathname } from "../trailing-slash";
import { decodeCookieName } from "../request-cookies";
import { localizeFarmPathname, resolveFarmLocalePath } from "./routing";
import { stripFarmBasePath } from "../base-path";
import type { FarmI18nLocaleSource, ResolvedFarmI18nConfig } from "./types";

export interface FarmLocaleResolution {
  locale: string;
  source: FarmI18nLocaleSource;
  pathname: string;
  redirect?: string;
  persist: boolean;
}

export function getFarmLocaleVaryHeaders(
  config: ResolvedFarmI18nConfig,
  resolution: FarmLocaleResolution,
): string[] {
  if (!config.enabled || resolution.source === "url") return [];
  // A locale-neutral file is never resolved from request signals, so it does not vary on them.
  if (isFarmLocaleNeutralPathname(resolution.pathname)) return [];

  const headers: string[] = [];
  if (config.detection.includes("cookie")) headers.push("Cookie");
  if (config.detection.includes("accept-language")) headers.push("Accept-Language");
  return headers;
}

/**
 * @internal Whether the locale of `pathname` depends on the visitor: the URL names none, and their
 * cookie or `Accept-Language` may. Such a response is never stored for others.
 */
export function _farmPathDetectsLocale(pathname: string, config: ResolvedFarmI18nConfig): boolean {
  if (!config.enabled) return false;
  const match = resolveFarmLocalePath(pathname, config);
  const source = match.explicit ? "url" : "default";
  return (
    getFarmLocaleVaryHeaders(config, {
      locale: match.locale ?? config.defaultLocale,
      source,
      pathname: match.pathname,
      persist: false,
    }).length > 0
  );
}

export function resolveFarmLocaleRequest(
  request: Request,
  config: ResolvedFarmI18nConfig,
  options: { redirect?: boolean } = {},
): FarmLocaleResolution {
  const url = new URL(request.url);
  if (!config.enabled) {
    return {
      locale: config.defaultLocale,
      source: "default",
      pathname: url.pathname,
      persist: false,
    };
  }

  const pathMatch = resolveFarmLocalePath(url.pathname, config);
  if (pathMatch.explicit && pathMatch.locale) {
    const canonicalPath = localizeFarmPathname(pathMatch.pathname, pathMatch.locale, config);
    // The locale canonical is always trailing-slash-free, but the app's dedicated
    // trailing-slash redirect owns that normalization. When the only difference is
    // a trailing slash, defer to it: otherwise, under trailingSlash: true, the i18n
    // redirect (strip) and the trailing-slash redirect (add) bounce a locale URL
    // between 307 and 308 forever and every locale page becomes unreachable.
    const differsOnlyByTrailingSlash =
      canonicalPath !== url.pathname &&
      (url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname) === canonicalPath;
    const redirect =
      options.redirect !== false && canonicalPath !== url.pathname && !differsOnlyByTrailingSlash
        ? `${canonicalPath}${url.search}${url.hash}`
        : undefined;
    return {
      locale: pathMatch.locale,
      source: "url",
      pathname: pathMatch.pathname,
      redirect,
      // Locale-prefixed pages are canonical and can be cached publicly. Locale
      // switchers persist the same choice before navigating in the browser.
      persist: false,
    };
  }

  // Agents and crawlers fetch site-level files at fixed URLs, and robots.txt is only read at the
  // origin root. They answer where they are asked for, in the default locale: no redirect to a
  // detected locale, no cookie, and no Vary on request signals. A locale URL still selects it.
  if (isFarmLocaleNeutralPathname(pathMatch.pathname)) {
    return {
      locale: config.defaultLocale,
      source: "default",
      pathname: pathMatch.pathname,
      persist: false,
    };
  }

  const detected = detectLocale(request, config);
  const shouldRedirect =
    options.redirect !== false &&
    !isInternalOrApiPath(stripFarmBasePath(url.pathname, config.basePath)) &&
    config.routing !== "none" &&
    (config.routing === "prefix-always" || detected.locale !== config.defaultLocale);

  return {
    locale: detected.locale,
    source: detected.source,
    pathname: pathMatch.pathname,
    // Straight to the locale page's canonical URL, with the app's trailingSlash, not a second hop.
    redirect: shouldRedirect
      ? `${normalizeFarmTrailingSlashPathname(
          localizeFarmPathname(pathMatch.pathname, detected.locale, config),
          config.trailingSlash === true,
        )}${url.search}${url.hash}`
      : undefined,
    persist: detected.source !== "default",
  };
}

export function createFarmLocaleCookie(
  locale: string,
  config: Pick<ResolvedFarmI18nConfig, "cookie">,
): string {
  const cookie = config.cookie;
  let value = `${encodeURIComponent(cookie.name)}=${encodeURIComponent(locale)}`;
  value += `; Max-Age=${cookie.maxAge}`;
  value += `; Path=${cookie.path}`;
  value += `; SameSite=${capitalize(cookie.sameSite)}`;
  if (cookie.secure) value += "; Secure";
  return value;
}

export function matchFarmLocale(
  requested: string | null | undefined,
  locales: readonly string[],
): string | undefined {
  if (!requested) return undefined;
  let canonical: string;
  try {
    canonical = Intl.getCanonicalLocales(requested)[0]!;
  } catch {
    return undefined;
  }

  const exact = locales.find((locale) => locale.toLowerCase() === canonical.toLowerCase());
  if (exact) return exact;

  const language = canonical.split("-")[0]?.toLowerCase();
  const base = locales.find((locale) => locale.toLowerCase() === language);
  if (base) return base;
  return locales.find((locale) => locale.split("-")[0]?.toLowerCase() === language);
}

function detectLocale(
  request: Request,
  config: ResolvedFarmI18nConfig,
): { locale: string; source: FarmI18nLocaleSource } {
  for (const signal of config.detection) {
    if (signal === "url") continue;

    if (signal === "cookie") {
      const locale = matchFarmLocale(
        readCookie(request.headers.get("cookie"), config.cookie.name),
        config.locales,
      );
      if (locale) return { locale, source: "cookie" };
    }

    if (signal === "accept-language") {
      const locale = resolveAcceptLanguage(request.headers.get("accept-language"), config.locales);
      if (locale) return { locale, source: "accept-language" };
    }
  }

  return { locale: config.defaultLocale, source: "default" };
}

function resolveAcceptLanguage(
  header: string | null,
  locales: readonly string[],
): string | undefined {
  if (!header) return undefined;

  const byRange = new Map<string, { locale: string; quality: number; index: number }>();
  for (const [index, entry] of header.split(",").entries()) {
    const [rawLocale = "", ...parameters] = entry.trim().split(";");
    const locale = rawLocale.trim();
    if (!locale) continue;

    let quality = 1;
    for (const parameter of parameters) {
      const [rawName, rawValue] = parameter.trim().split("=", 2);
      if (rawName?.trim().toLowerCase() !== "q") continue;
      const value = rawValue?.trim() ?? "";
      quality = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0;
    }

    const key = locale.toLowerCase();
    const previous = byRange.get(key);
    if (!previous || quality > previous.quality) {
      byRange.set(key, { locale, quality, index: previous?.index ?? index });
    }
  }

  const candidates = [...byRange.values()]
    .filter((candidate) => candidate.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  const explicitRanges = [...byRange.values()].filter(({ locale }) => locale !== "*");

  for (const candidate of candidates) {
    if (candidate.locale === "*") {
      const wildcardMatch = locales.find(
        (locale) =>
          !explicitRanges.some((range) => matchFarmLocale(range.locale, [locale]) !== undefined),
      );
      if (wildcardMatch) return wildcardMatch;
      continue;
    }

    const locale = matchFarmLocale(candidate.locale, locales);
    if (locale) return locale;
  }
  return undefined;
}

function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (decodeCookieName(part.slice(0, separator).trim()) !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return part.slice(separator + 1).trim();
    }
  }
  return undefined;
}

/** Application metadata route files, at the root or nested (`/blog/sitemap.xml`). */
const FARM_LOCALE_NEUTRAL_FILE_NAMES = new Set([
  "robots.txt",
  "sitemap.xml",
  "manifest.webmanifest",
  "llms.txt",
  "llms-full.txt",
]);

/**
 * Whether a path below the base path and locale names a site-level file that does not vary by
 * locale: an application metadata route (generated or a route file), an RFC 8615
 * `/.well-known/` URI (the AI catalog and app manifest among them), or an MCP server card at
 * `<endpoint>/server-card`, the suffix the AI catalog answers.
 */
function isFarmLocaleNeutralPathname(pathname: string): boolean {
  if (pathname.startsWith("/.well-known/") || pathname.endsWith("/server-card")) return true;
  return FARM_LOCALE_NEUTRAL_FILE_NAMES.has(pathname.slice(pathname.lastIndexOf("/") + 1));
}

function isInternalOrApiPath(pathname: string): boolean {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/__farm/") ||
    pathname.startsWith("/_farm/")
  );
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
