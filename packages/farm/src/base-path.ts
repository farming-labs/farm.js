import { getFarmTrailingSlashPreference } from "./trailing-slash";

const FARM_BASE_PATH = Symbol.for("farm.basePath");

function getFarmGlobalState(): Record<PropertyKey, unknown> {
  return globalThis as unknown as Record<PropertyKey, unknown>;
}

/** @internal Configure the app-wide base path for framework link rendering. */
export function setFarmBasePath(basePath: string | undefined): void {
  getFarmGlobalState()[FARM_BASE_PATH] = normalizeFarmBasePath(basePath);
}

/** @internal Read the app-wide base path used by framework links. */
export function getFarmBasePath(): string {
  return (getFarmGlobalState()[FARM_BASE_PATH] as string | undefined) ?? "";
}

/**
 * Prefix an app-relative href with the base path. The app root renders as the base path itself
 * (`/console`), or `/console/` with `trailingSlash`, so a link to it is the URL the server answers
 * rather than the one it 308s.
 */
export function applyFarmBasePath(
  href: string,
  basePath = getFarmBasePath(),
  trailingSlash = getFarmTrailingSlashPreference(),
): string {
  const normalizedBasePath = normalizeFarmBasePath(basePath);
  if (!normalizedBasePath || !href.startsWith("/") || href.startsWith("//")) return href;
  const canonicalHref = canonicalizeAppRelativeHref(href);
  if (
    canonicalHref === normalizedBasePath ||
    canonicalHref.startsWith(`${normalizedBasePath}/`) ||
    canonicalHref.startsWith(`${normalizedBasePath}?`) ||
    canonicalHref.startsWith(`${normalizedBasePath}#`)
  ) {
    return canonicalHref;
  }
  if (!trailingSlash && (canonicalHref === "/" || /^\/[?#]/.test(canonicalHref))) {
    return `${normalizedBasePath}${canonicalHref.slice(1)}`;
  }
  return `${normalizedBasePath}${canonicalHref}`;
}

/** @internal Canonicalize an app-relative href the way `new URL` would, without parsing a clean path. */
export function canonicalizeAppRelativeHref(href: string): string {
  // Framework links are usually already canonical (`/docs/guide?x=1#top`). Parsing every one
  // with `new URL` dominates link rendering, so return that shape unchanged and keep the
  // parser for anything it would rewrite: another origin, backslash, "%", or a "." / ".." segment.
  if (isCanonicalAppRelativeHref(href)) return href;
  const origin = "http://farm.local";
  const resolved = new URL(href, origin);
  if (resolved.origin !== origin) {
    throw new Error("Farm app-relative href cannot change the URL origin.");
  }
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

/**
 * True when `new URL(href, "http://farm.local")` would keep the same origin and emit `href`
 * unchanged (pathname + search + hash). Empty `?` / `#` are not canonical: the serializer drops them.
 */
function isCanonicalAppRelativeHref(href: string): boolean {
  // Scheme URLs and protocol-relative `//host` paths are not app paths.
  if (!href.startsWith("/") || href.startsWith("//")) return false;

  let segmentStart = 1;
  let queryAt = -1;
  let hashAt = -1;

  for (let index = 1; index < href.length; index++) {
    const code = href.charCodeAt(index);
    // C0 controls and spaces are stripped or encoded. The rest are the path/query/fragment
    // percent-encode set, plus "\" (a separator on special URLs), "%" (encoded dots), and "'"
    // (encoded in the query of a special URL). `?` and `#` are structural and handled below.
    if (
      code <= 0x20 ||
      code >= 0x7f ||
      code === 0x22 || // "
      code === 0x25 || // %
      code === 0x27 || // '
      code === 0x3c || // <
      code === 0x3e || // >
      code === 0x5c || // \
      code === 0x60 || // `
      code === 0x7b || // {
      code === 0x7d // }
    ) {
      return false;
    }
    if (hashAt >= 0) continue;

    if (code === 0x3f /* ? */ && queryAt < 0) {
      if (isDotSegment(href, segmentStart, index)) return false;
      queryAt = index;
      continue;
    }
    if (code === 0x23 /* # */) {
      if (queryAt < 0 && isDotSegment(href, segmentStart, index)) return false;
      hashAt = index;
      continue;
    }
    if (queryAt < 0 && code === 0x2f /* / */) {
      if (isDotSegment(href, segmentStart, index)) return false;
      segmentStart = index + 1;
    }
  }

  if (hashAt >= 0) {
    if (hashAt === href.length - 1) return false;
    if (queryAt >= 0 && hashAt === queryAt + 1) return false;
    return true;
  }
  if (queryAt >= 0) return queryAt < href.length - 1;
  return !isDotSegment(href, segmentStart, href.length);
}

function isDotSegment(href: string, start: number, end: number): boolean {
  const length = end - start;
  if (length === 1) return href.charCodeAt(start) === 0x2e; /* . */
  if (length === 2) {
    return href.charCodeAt(start) === 0x2e && href.charCodeAt(start + 1) === 0x2e;
  }
  return false;
}

export function stripFarmBasePath(pathname: string, basePath = getFarmBasePath()): string {
  const normalizedBasePath = normalizeFarmBasePath(basePath);
  if (!normalizedBasePath) return pathname || "/";
  if (pathname === normalizedBasePath) return "/";
  if (!pathname.startsWith(`${normalizedBasePath}/`)) return pathname || "/";
  return pathname.slice(normalizedBasePath.length) || "/";
}

export function normalizeFarmBasePath(basePath: string | undefined): string {
  if (!basePath || basePath === "/") return "";

  const hasUnstableCharacters = (candidate: string) =>
    candidate.includes("\\") ||
    Array.from(candidate).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || (code >= 127 && code <= 159);
    });

  if (hasUnstableCharacters(basePath)) {
    throw new Error("Farm basePath cannot contain backslashes or control characters.");
  }

  const pathname = basePath.trim();
  if (!pathname || pathname === "/") return "";
  if (pathname.includes("?") || pathname.includes("#")) {
    throw new Error("Farm basePath cannot contain a query string or hash.");
  }
  if (pathname.startsWith("//") || /^[a-z][a-z\d+.-]*:\/\//i.test(pathname)) {
    throw new Error('Farm basePath must be a pathname such as "/docs", not a URL.');
  }

  for (const segment of pathname.split("/")) {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // Malformed escapes remain literal in URL pathnames and cannot be dot segments.
    }
    if (hasUnstableCharacters(decoded)) {
      throw new Error("Farm basePath cannot contain backslashes or control characters.");
    }
    if (decoded.includes("/")) {
      throw new Error("Farm basePath cannot contain percent-encoded path separators.");
    }
    if (decoded === "." || decoded === "..") {
      throw new Error('Farm basePath cannot contain "." or ".." path segments.');
    }
  }

  // Request pathnames come from parsed URLs, so spell the base the way the WHATWG URL parser
  // does: spaces and non-ASCII are percent-encoded and existing escapes are left alone.
  // Dot segments were rejected above, so the parser cannot rewrite the path itself.
  const collapsed = `/${pathname}`.replace(/\/{2,}/g, "/");
  return new URL(collapsed, "http://farm.local").pathname.replace(/\/+$/, "");
}

/** Normalize a configured application base path while preserving `/` for root. */
export function normalizeFarmConfigBasePath(basePath: string | undefined): string {
  return normalizeFarmBasePath(basePath) || "/";
}
