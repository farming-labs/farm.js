import { applyFarmBasePath, stripFarmBasePath } from "../base-path";
import { localizeFarmHref, resolveFarmLocalePath } from "../i18n/routing";
import type { ResolvedFarmI18nConfig } from "../i18n/types";
import { assertBrowserStableRoutePath } from "../routing/specificity";
import { canonicalizeRequestPathname } from "../utils/decode";

type ConfigRoutePatternToken =
  | { kind: "param"; name: string; captureIndex: number; catchAll: boolean }
  | { kind: "wildcard"; captureIndex: number };

export interface CompiledConfigRoutePattern {
  regex: RegExp;
  tokens: ConfigRoutePatternToken[];
}

export function validateConfigRouteSource(source: string, field = "Config route source"): string {
  if (typeof source !== "string" || source.length === 0) {
    throw new TypeError(`${field} must be a non-empty pathname pattern.`);
  }
  if (source.trim() !== source) {
    throw new Error(`${field} cannot contain leading or trailing whitespace.`);
  }
  if (!source.startsWith("/")) {
    throw new Error(`${field} must start with "/".`);
  }
  if (source.includes("?") || source.includes("#")) {
    throw new Error(`${field} must be a pathname without a query string or hash.`);
  }
  if (
    source.includes("\\") ||
    Array.from(source).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || (code >= 127 && code <= 159);
    })
  ) {
    throw new Error(`${field} cannot contain backslashes or control characters.`);
  }
  assertBrowserStableRoutePath(source);
  return source;
}

/**
 * The app-relative pathname config sources match, as the production entry's
 * `getFarmRoutePathname` computes it: the basePath (removed by the locale step
 * when i18n is enabled) and any locale prefix are stripped first.
 */
export function resolveConfigRoutePathname(
  pathname: string,
  i18n?: ResolvedFarmI18nConfig,
  basePath?: string,
): { pathname: string; locale?: string } {
  const localizedPathname = i18n?.enabled
    ? resolveFarmLocalePath(pathname, i18n)
    : { pathname: basePath ? stripFarmBasePath(pathname, basePath) : pathname };
  return {
    pathname: normalizeConfigRoutePathname(canonicalizeRequestPathname(localizedPathname.pathname)),
    ...(i18n?.enabled && "locale" in localizedPathname ? { locale: localizedPathname.locale } : {}),
  };
}

/**
 * Drop a trailing slash before matching, mirroring `normalizeRuntimePath` in
 * the generated production matcher. Without this a request for `/old/` misses
 * a `/old` rule in dev while matching it in a built app.
 */
function normalizeConfigRoutePathname(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  return pathname.endsWith("/") ? pathname.replace(/\/+$/, "") || "/" : pathname;
}

export function localizeConfigRouteDestination(
  destination: string,
  locale: string | undefined,
  i18n?: ResolvedFarmI18nConfig,
): string {
  return locale && i18n?.enabled ? localizeFarmHref(destination, locale, i18n) : destination;
}

/**
 * The public URL an app-relative redirect destination sends the browser to. A
 * localized destination already carries the basePath; any other one gets it
 * here, so a redirect never leaves the app mount. Already-prefixed and
 * external destinations are kept.
 */
export function resolveConfigRedirectDestination(
  destination: string,
  locale: string | undefined,
  i18n?: ResolvedFarmI18nConfig,
  basePath?: string,
): string {
  if (locale && i18n?.enabled) return localizeFarmHref(destination, locale, i18n);
  return basePath ? applyFarmBasePath(destination, basePath) : destination;
}

/**
 * Append a catch-all capture, absorbing the separator that precedes it.
 *
 * The production matcher works on split segments and lets a non-terminal
 * catch-all consume zero of them (`minConsume = 0`), so `/x/*` + `/y` matches
 * `/x/y` and `/files/:path*` matches `/files`. Emitting a bare `(.*)` after a
 * literal `/` instead demands at least that separator, so the same rule was
 * inert in dev. Folding the slash into the optional group is how path-to-regexp
 * expresses the same thing, and it keeps one capture group so capture indexes
 * are unchanged (a non-participating group reads back as "").
 */
function appendCatchAll(pattern: string): string {
  return pattern.endsWith("/") ? `${pattern.slice(0, -1)}(?:/(.*))?` : `${pattern}(.*)`;
}

function escapeRegexCharacter(character: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(character) ? `\\${character}` : character;
}

/**
 * The whole-segment parameter forms the production matcher
 * (`matchRuntimePathSegments`) recognises besides `:name`, with its exact
 * name rules: `[[...name]]`, `[...name]`, `[name]`, `*name` and `*name?`.
 */
function matchWholeSegmentParameter(
  segment: string,
): { name: string; catchAll: boolean; required: boolean } | undefined {
  const optionalCatchAll = segment.match(/^\[\[\.\.\.(.+)\]\]$/);
  if (optionalCatchAll) return { name: optionalCatchAll[1], catchAll: true, required: false };
  const catchAll = segment.match(/^\[\.\.\.(.+)\]$/);
  if (catchAll) return { name: catchAll[1], catchAll: true, required: true };
  const dynamic = segment.match(/^\[(.+)\]$/);
  if (dynamic) return { name: dynamic[1], catchAll: false, required: true };
  // A name never starts with `*`, so the `**` glob keeps its zero-or-more meaning.
  const starCatchAll = segment.match(/^\*([^*?][^?]*)(\?)?$/);
  if (starCatchAll) return { name: starCatchAll[1], catchAll: true, required: !starCatchAll[2] };
  return undefined;
}

/**
 * Compiles a source to match the pathname `resolveConfigRoutePathname` returns. That one never
 * ends with a slash, so a source written with one, as `/old/`, matches with or without it, as
 * production's matcher does by comparing segments.
 */
export function compileConfigRoutePattern(source: string): CompiledConfigRoutePattern {
  validateConfigRouteSource(source);
  const tokens: ConfigRoutePatternToken[] = [];
  let pattern = "";
  let captureIndex = 1;

  const end = source.replace(/\/+$/, "").length || source.length;
  for (let index = 0; index < end; ) {
    const rest = source.slice(index, end);
    const segment = source[index - 1] === "/" ? rest.split("/", 1)[0] : undefined;
    const bracket = segment ? matchWholeSegmentParameter(segment) : undefined;
    if (segment && bracket) {
      tokens.push({ kind: "param", name: bracket.name, captureIndex, catchAll: bracket.catchAll });
      if (!bracket.catchAll) {
        pattern += "([^/]+)";
      } else if (bracket.required) {
        // At least one segment, as production's `minConsume = 1`; the slash folds in
        // the same way `appendCatchAll` folds it, so the capture count is unchanged.
        pattern = `${pattern.slice(0, -1)}(?:/(.+))`;
      } else {
        pattern = appendCatchAll(pattern);
      }
      captureIndex += 1;
      index += segment.length;
      continue;
    }

    const parameter = rest.match(/^:([A-Za-z0-9_]+)([*+])?/);
    if (parameter) {
      tokens.push({
        kind: "param",
        name: parameter[1],
        captureIndex,
        catchAll: parameter[2] !== undefined,
      });
      index += parameter[0].length;
      const hasSuffix = parameter[2] !== undefined && index < end && source[index] !== "/";
      if (parameter[2] === "+") {
        // `:name+` needs at least one segment, as production's `minConsume = 1`.
        // Before a literal suffix the capture ends at its last non-empty segment,
        // as production drops an empty stem: /files/a/.json captures "a".
        if (hasSuffix) {
          pattern += "(.*[^/])/?";
        } else if (pattern.endsWith("/")) {
          pattern = `${pattern.slice(0, -1)}(?:/(.+))`;
        } else {
          pattern += "(.+)";
        }
      } else if (parameter[2]) {
        // Only a whole-segment catch-all can omit its slash. In /x/:path*.md
        // the suffix still needs its own segment, even when the capture is empty.
        pattern = hasSuffix ? `${pattern}(.*)` : appendCatchAll(pattern);
      } else {
        pattern += "([^/]+)";
      }
      captureIndex += 1;
      continue;
    }

    if (source[index] === "*") {
      tokens.push({ kind: "wildcard", captureIndex });
      pattern = appendCatchAll(pattern);
      captureIndex += 1;
      index += 1;
      continue;
    }

    pattern += escapeRegexCharacter(source[index]);
    index += 1;
  }

  return { regex: new RegExp(`^${pattern}${end < source.length ? "/?" : ""}$`), tokens };
}

export function interpolateConfigRouteDestination(
  destination: string,
  match: readonly string[],
  tokens: readonly ConfigRoutePatternToken[],
): string {
  const namedCaptures = new Map<string, string>();
  const wildcardCaptures: string[] = [];
  const captures = new Map<number, string>();

  for (const token of tokens) {
    const value = normalizeConfigRouteCapture(
      match[token.captureIndex] || "",
      token.kind === "wildcard" || token.catchAll,
    );
    captures.set(token.captureIndex, value);
    if (token.kind === "param") {
      namedCaptures.set(token.name, value);
    } else {
      wildcardCaptures.push(value);
    }
  }

  let result = "";
  let wildcardIndex = 0;
  for (let index = 0; index < destination.length; ) {
    const rest = destination.slice(index);
    // The bracket references production's `interpolateRedirectDestination` reads.
    const bracket = rest.match(/^(?:\[\[\.\.\.(\w+)\]\]|\[\.\.\.(\w+)\]|\[(\w+)\])/);
    if (bracket) {
      const value = namedCaptures.get(bracket[1] ?? bracket[2] ?? bracket[3]);
      result += value === undefined ? bracket[0] : value;
      index += bracket[0].length;
      continue;
    }

    const parameter = rest.match(/^:([A-Za-z0-9_]+)([*+])?/);
    if (parameter) {
      const value = namedCaptures.get(parameter[1]);
      result += value === undefined ? parameter[0] : value;
      index += parameter[0].length;
      continue;
    }

    const capture = rest.match(/^\$(\d+)/);
    if (capture) {
      result += captures.get(Number(capture[1])) ?? "";
      index += capture[0].length;
      continue;
    }

    if (destination[index] === "*") {
      result += wildcardCaptures[wildcardIndex] || "";
      wildcardIndex += 1;
      index += 1;
      continue;
    }

    result += destination[index];
    index += 1;
  }

  return result;
}

/**
 * Whether a redirect only adds or removes a trailing slash, as `/about/` to `/about` or the same
 * rule for every path does. A source matches both spellings, so the browser would follow it
 * forever. `trailingSlash` already sends pages to the one spelling they answer at.
 */
export function isConfigRedirectToSamePath(
  { source, destination }: { source: string; destination: string },
  basePath?: string,
): boolean {
  if (!destination.startsWith("/") || destination.startsWith("//")) return false;
  const { tokens } = compileConfigRoutePattern(source);
  const captures = Array.from({ length: tokens.length + 1 }, (_, index) => `capture-${index}`);
  const fill = (path: string) =>
    interpolateConfigRouteDestination(path, captures, tokens).replace(/\/+$/, "");
  const [path] = destination.split(/[?#]/, 1);
  return fill(basePath ? stripFarmBasePath(path, basePath) : path) === fill(source);
}

function normalizeConfigRouteCapture(value: string, catchAll: boolean): string {
  const segments = catchAll ? value.split("/").filter(Boolean) : [value];
  return segments
    .map((segment) => encodeConfigRouteSegment(decodeConfigRouteSegment(segment)))
    .join("/");
}

function decodeConfigRouteSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Encode one decoded path segment for a redirect or rewrite destination, as
 * `encodeRuntimePathSegment` does in the generated production server.
 */
export function encodeConfigRouteSegment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
