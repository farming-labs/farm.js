import { applyFarmBasePath, stripFarmBasePath } from "../base-path";
import type { FarmI18nDirection, FarmI18nRouting, ResolvedFarmI18nConfig } from "./types";

export interface FarmLocalePathConfig {
  locales: readonly string[];
  defaultLocale: string;
  routing: FarmI18nRouting;
  basePath?: string;
  trailingSlash?: boolean;
}

export interface FarmLocalePathMatch {
  locale?: string;
  pathname: string;
  explicit: boolean;
}

const RTL_LANGUAGES = new Set([
  "ar",
  "arc",
  "ckb",
  "dv",
  "fa",
  "he",
  "ku",
  "nqo",
  "ps",
  "sd",
  "syr",
  "ug",
  "ur",
  "yi",
]);

// Case-insensitive prefix lookup, built once per config object. The stored
// string is the config's own spelling: the first locale that lowercases to
// that key, which is what `locales.find` returned.
const localeIndexes = new WeakMap<FarmLocalePathConfig, ReadonlyMap<string, string>>();

function localeIndex(config: FarmLocalePathConfig): ReadonlyMap<string, string> {
  const cached = localeIndexes.get(config);
  if (cached) return cached;

  const index = new Map<string, string>();
  for (const locale of config.locales) {
    const key = locale.toLowerCase();
    if (!index.has(key)) index.set(key, locale);
  }
  localeIndexes.set(config, index);
  return index;
}

export function resolveFarmLocalePath(
  pathname: string,
  config: FarmLocalePathConfig,
): FarmLocalePathMatch {
  const normalized = normalizePathname(stripFarmBasePath(pathname, config.basePath));
  if (config.routing === "none") {
    return { pathname: normalized, explicit: false };
  }

  const segments = normalized.split("/").filter(Boolean);
  const firstSegment = segments[0];
  const locale = firstSegment ? localeIndex(config).get(firstSegment.toLowerCase()) : undefined;
  if (!locale) {
    return { pathname: normalized, explicit: false };
  }

  const remaining = segments.slice(1);
  return {
    locale,
    pathname: remaining.length > 0 ? `/${remaining.join("/")}` : "/",
    explicit: true,
  };
}

export function stripFarmLocaleFromPathname(
  pathname: string,
  config: FarmLocalePathConfig,
): string {
  return resolveFarmLocalePath(pathname, config).pathname;
}

export function localizeFarmPathname(
  pathname: string,
  locale: string,
  config: FarmLocalePathConfig,
): string {
  const internalPathname = resolveFarmLocalePath(pathname, config).pathname;
  let localizedPathname = internalPathname;
  if (
    config.routing === "prefix-always" ||
    (config.routing === "prefix-except-default" && locale !== config.defaultLocale)
  ) {
    localizedPathname = internalPathname === "/" ? `/${locale}` : `/${locale}${internalPathname}`;
  }
  return applyFarmBasePath(localizedPathname, config.basePath, config.trailingSlash);
}

export function localizeFarmHref(
  href: string,
  locale: string,
  config: FarmLocalePathConfig,
): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const url = new URL(href, "http://farm.local");
  const localized = localizeFarmPathname(url.pathname, locale, config);
  // Keep the href's URL shape: under `trailingSlash` a link names "/about/", and dropping the
  // slash here sent every navigation through the 308 to it (a full page load in production).
  url.pathname =
    url.pathname !== "/" && url.pathname.endsWith("/") && !localized.endsWith("/")
      ? `${localized}/`
      : localized;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * @internal The URL an internal `redirect()` target goes to: in the locale it names ("/de/about"),
 * otherwise in `locale`, the request's. Replacing a named locale would send a French page's
 * redirect to its own German version back to the French page.
 */
export function localizeFarmRedirectUrl(
  url: string,
  locale: string | undefined,
  config: FarmLocalePathConfig,
): string {
  if (!locale || !url.startsWith("/") || url.startsWith("//")) return url;
  const { pathname } = new URL(url, "http://farm.local");
  return localizeFarmHref(url, resolveFarmLocalePath(pathname, config).locale ?? locale, config);
}

export function getFarmLocaleDirection(
  locale: string,
  direction: ResolvedFarmI18nConfig["direction"] | undefined,
): FarmI18nDirection {
  const configured = direction?.[locale];
  if (configured) return configured;
  const language = locale.split("-")[0]?.toLowerCase() || locale.toLowerCase();
  return RTL_LANGUAGES.has(language) ? "rtl" : "ltr";
}

function normalizePathname(pathname: string): string {
  const withLeadingSlash = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (withLeadingSlash === "/") return "/";
  return withLeadingSlash.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
}
