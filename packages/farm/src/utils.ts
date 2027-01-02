import type { RouteSegment, ParsedRoute } from "./types";
import path from "path";
import {
  assertBrowserStableRoutePath,
  assertTerminalCatchAll,
  assertUniqueRouteParameters,
} from "./routing/specificity";
import { searchParamsToObject } from "./search-params";
import { decodeRouteSegment } from "./utils/decode";

export function parseRoutePath(filePath: string): ParsedRoute {
  const segments: RouteSegment[] = [];
  const normalizedPath = filePath.replace(/\\/g, "/");
  const pathParts = normalizedPath.split("/").filter(Boolean);

  const fileName = pathParts.pop() || "";
  const fileType = getRouteType(fileName);
  const routePath = `/${pathParts.join("/")}`;
  assertBrowserStableRoutePath(routePath);
  assertTerminalCatchAll(routePath);
  assertUniqueRouteParameters(routePath);

  for (const part of pathParts) {
    // Route groups like `(marketing)` organize files without adding URL
    // segments. Mirrors isRouteGroup in router.ts for programmatic routes.
    if (part.startsWith("(") && part.endsWith(")")) continue;
    if (part.startsWith("[") && part.endsWith("]")) {
      let segment = part.slice(1, -1);
      const isDynamic = true;
      let isOptional = false;
      let isCatchAll = false;

      if (segment.startsWith("[") && segment.endsWith("]")) {
        isOptional = true;
        segment = segment.slice(1, -1);
        if (segment.startsWith("...")) {
          segment = segment.slice(3);
          isCatchAll = true;
        }
      } else if (segment.startsWith("...")) {
        segment = segment.slice(3);
        isCatchAll = true;
      }

      segments.push({ segment, isDynamic, isOptional, isCatchAll });
    } else {
      segments.push({
        segment: part,
        isDynamic: false,
        isOptional: false,
        isCatchAll: false,
      });
    }
  }

  return {
    segments,
    filePath: normalizedPath,
    type: fileType,
  };
}

function getRouteType(fileName: string): ParsedRoute["type"] {
  // Any extension: a renderer can bring its own (`.leaf`), and an unknown one must not turn
  // `layout.leaf` into a page.
  const baseName = fileName.replace(/\.[^./]+$/, "");

  switch (baseName) {
    case "page":
      return "page";
    case "layout":
      return "layout";
    case "loading":
      return "loading";
    case "error":
      return "error";
    case "not-found":
      return "not-found";
    default:
      return "page";
  }
}

export function segmentsToPattern(segments: RouteSegment[]): string {
  if (segments.length === 0) return "/";

  return (
    "/" +
    segments
      .map((segment) => {
        if (!segment.isDynamic) return segment.segment;

        if (segment.isCatchAll) {
          return segment.isOptional ? `*${segment.segment}?` : `*${segment.segment}`;
        }

        return `:${segment.segment}`;
      })
      .join("/")
  );
}

export function matchRoute(
  url: string,
  segments: RouteSegment[],
): { params: Record<string, string>; matches: boolean } {
  return matchRouteParts(splitRoutePath(url), segments);
}

/** Decode a pathname once when it will be tested against multiple route chains. */
export function splitRoutePath(url: string): string[] {
  const parts = url.split("/").filter(Boolean);
  // decodeURIComponent is the identity for a segment with no escape. Almost every request
  // is in that set, so it does not pay for a try/catch per segment. A `%` still goes through
  // decodeRouteSegment, and a malformed escape stays literal.
  if (!url.includes("%")) return parts;
  return parts.map(decodeRouteSegment);
}

/** Match an already decoded pathname so route-table scans do not repeatedly split it. */
export function matchRouteParts(
  urlParts: readonly string[],
  segments: RouteSegment[],
): { params: Record<string, string>; matches: boolean } {
  const params: Record<string, string> = {};
  if (segments.length === 0) {
    return { params, matches: urlParts.length === 0 };
  }

  let urlIndex = 0;
  let segmentIndex = 0;

  while (segmentIndex < segments.length && urlIndex <= urlParts.length) {
    const segment = segments[segmentIndex];

    if (!segment.isDynamic) {
      if (urlParts[urlIndex] !== segment.segment) {
        return { params: {}, matches: false };
      }
      urlIndex++;
      segmentIndex++;
    } else if (segment.isCatchAll) {
      const remainingParts = urlParts.slice(urlIndex);

      if (remainingParts.length === 0 && !segment.isOptional) {
        return { params: {}, matches: false };
      }

      params[segment.segment] = remainingParts.join("/");
      urlIndex = urlParts.length;
      segmentIndex++;
    } else {
      if (urlIndex >= urlParts.length) {
        return { params: {}, matches: false };
      }

      params[segment.segment] = urlParts[urlIndex];
      urlIndex++;
      segmentIndex++;
    }
  }

  const matches = segmentIndex === segments.length && urlIndex === urlParts.length;

  return { params, matches };
}

/** Match a route segment chain as an owner of the pathname or one of its descendants. */
export function matchRoutePrefix(url: string, segments: RouteSegment[]): boolean {
  return matchRoutePrefixParts(splitRoutePath(url), segments);
}

/** Match an owner chain against an already decoded pathname. */
export function matchRoutePrefixParts(
  urlParts: readonly string[],
  segments: RouteSegment[],
): boolean {
  let urlIndex = 0;

  for (const segment of segments) {
    if (segment.isCatchAll) {
      return segment.isOptional || urlIndex < urlParts.length;
    }

    const urlPart = urlParts[urlIndex];
    if (urlPart === undefined) return false;
    if (!segment.isDynamic && segment.segment !== urlPart) return false;
    urlIndex++;
  }

  return true;
}

export function resolveAppPath(root: string, ...paths: string[]): string {
  return path.resolve(root, ...paths);
}

/**
 * Convert an absolute module path inside the project root to a root-relative
 * URL path with forward slashes (e.g. `/src/app/page.tsx`), for values the
 * client passes to dynamic `import()`. On Windows the naive root-prefix slice
 * yields `\src\app\page.tsx`, which is not a valid module specifier. Returns
 * undefined for paths outside the root so callers keep their own fallbacks.
 */
export function toRootRelativeUrlPath(
  absolutePath: string,
  projectRoot: string,
): string | undefined {
  if (absolutePath === projectRoot) return "";
  if (absolutePath.startsWith(`${projectRoot}/`) || absolutePath.startsWith(`${projectRoot}\\`)) {
    return absolutePath.slice(projectRoot.length).replace(/\\/g, "/");
  }
  return undefined;
}

/**
 * Normalize a filesystem path to forward slashes. Node's fs accepts these on
 * every platform, and module ids handed to bundlers (e.g. Nitro handler and
 * task entries) must not contain backslashes.
 */
export function toPosixPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function toViteModuleId(filePath: string, root: string): string {
  if (!path.isAbsolute(filePath)) return filePath;

  const relativePath = path.relative(root, filePath);
  if (relativePath && !relativePath.startsWith("..") && !path.isAbsolute(relativePath)) {
    return `/${relativePath.split(path.sep).join("/")}`;
  }

  const normalizedPath = filePath.replace(/\\/g, "/");
  return normalizedPath.startsWith("/") ? `/@fs${normalizedPath}` : `/@fs/${normalizedPath}`;
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    const fs = await import("fs/promises");
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Files matching `pattern` under `cwd`, sorted. tinyglobby lists them in the order its crawl finds
 * them, which changes from run to run; routes of equal rank keep the order they were found in, so
 * an unsorted list makes the client route table, and the hashes of every client chunk, change
 * between builds of the same app.
 */
export async function globFiles(pattern: string, cwd: string): Promise<string[]> {
  const { glob } = await import("tinyglobby");
  return (await glob(pattern, { cwd, expandDirectories: false })).sort();
}

export function parseSearchParams(
  searchParams: URLSearchParams,
): Record<string, string | string[]> {
  return searchParamsToObject(searchParams) as Record<string, string | string[]>;
}

export const logger = {
  info: (message: string) => console.log(`[info] ${message}`),
  success: (message: string) => console.log(`[success] ${message}`),
  warn: (message: string) => console.warn(`⚠️  ${message}`),
  error: (message: string) => console.error(`❌ ${message}`),
  ready: (message: string) => console.log(`${message}`),
  event: (message: string) => console.log(`  ${message}`),
};
