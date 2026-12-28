import type { ParsedRoute, RouteSegment } from "../types";

// Route groups like `(auth)` organize files without adding a URL segment, so two
// layouts can share a URL ("/" for both `layout.tsx` and `(auth)/layout.tsx`).
// Layouts, loading and error boundaries are therefore identified by their app
// directory with groups kept ("/(auth)"). URL matching still decides whether a
// boundary covers a pathname; a boundary under a group or a dynamic folder
// additionally covers only the pages inside it, like the Next.js app router.

export function isRouteGroupSegment(part: string): boolean {
  return part.startsWith("(") && part.endsWith(")");
}

export function formatRouteSegment(segment: RouteSegment): string {
  if (!segment.isDynamic) return segment.segment;
  if (segment.isCatchAll) {
    return segment.isOptional ? `[[...${segment.segment}]]` : `[...${segment.segment}]`;
  }
  return `[${segment.segment}]`;
}

/**
 * The app directory of a parsed route file in pattern form, groups included:
 * `(auth)/sign-in/page.tsx` -> `/(auth)/sign-in`. Without groups this is the
 * route's URL pattern.
 */
export function createRouteDirectoryPattern(route: ParsedRoute): string {
  const parts = route.filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  parts.pop();
  if (parts.length === 0) return "/";

  let segmentIndex = 0;
  const directory = parts.map((part) => {
    if (isRouteGroupSegment(part)) return part;
    const segment = route.segments[segmentIndex++];
    return segment ? formatRouteSegment(segment) : part;
  });
  return `/${directory.join("/")}`;
}

/** The URL pattern of a directory pattern: `/(shop)/cart` -> `/cart`. */
export function stripRouteGroups(pattern: string): string {
  if (!pattern.includes("(")) return pattern;
  let url = "";
  for (let start = 0; start < pattern.length; ) {
    const slash = pattern.indexOf("/", start);
    const part = pattern.slice(start, slash < 0 ? pattern.length : slash);
    if (part && !isRouteGroupSegment(part)) url += `/${part}`;
    if (slash < 0) break;
    start = slash + 1;
  }
  return url || "/";
}

/**
 * The directory a grouped boundary is confined to (its pattern up to and including
 * the last group), or null when only its URL decides what it covers.
 */
export function getRouteGroupScope(pattern: string): string | null {
  if (!pattern.includes("(")) return null;
  for (let end = pattern.length; end > 0; ) {
    const slash = pattern.lastIndexOf("/", end - 1);
    if (slash < 0) break;
    if (isRouteGroupSegment(pattern.slice(slash + 1, end))) return pattern.slice(0, end);
    end = slash;
  }
  return null;
}

/**
 * Whether a page directory sits inside a group scope. A null scope covers every page;
 * a missing directory (no page matched) is inside no group.
 */
export function isInRouteGroupScope(
  directory: string | null | undefined,
  scope: string | null,
): boolean {
  if (scope === null) return true;
  if (typeof directory !== "string") return false;
  return directory === scope || directory.startsWith(`${scope}/`);
}

/** A pattern without its parameter names: `/teams/[id]/[...path]` -> `/teams/[]/[...]`. */
function stripParameterNames(pattern: string): string {
  return pattern.replace(/\[(\.{3})?[^\]]+/g, "[$1");
}

/**
 * A boundary's URL pattern up to its last dynamic folder, without parameter names, or null when
 * it has none. `/teams/[id]/[tab]` matches the URL of the page `/teams/[id]/members`, which sits
 * beside that folder and not in it.
 */
export function getDynamicFolderScope(pattern: string): string | null {
  const url = stripRouteGroups(pattern);
  const dynamic = url.lastIndexOf("/[");
  if (dynamic < 0) return null;
  const end = url.indexOf("/", dynamic + 1);
  return stripParameterNames(end < 0 ? url : url.slice(0, end));
}

/**
 * Whether a page directory sits inside a dynamic folder. Parameter names may differ, as those of
 * a page defined in code can. Without a directory (no page matched) the URL alone decides.
 */
export function isInDynamicFolderScope(
  directory: string | null | undefined,
  scope: string | null,
): boolean {
  if (scope === null || typeof directory !== "string") return true;
  const page = stripParameterNames(stripRouteGroups(directory));
  return page === scope || page.startsWith(`${scope}/`);
}

/** The folders a layout, loading or error file is confined to, besides what its URL covers. */
export interface RouteFolderScope {
  group: string | null;
  dynamic: string | null;
}

/** Null when the boundary's URL alone decides what it covers. */
export function getRouteFolderScope(pattern: string): RouteFolderScope | null {
  const group = getRouteGroupScope(pattern);
  const dynamic = getDynamicFolderScope(pattern);
  return group === null && dynamic === null ? null : { group, dynamic };
}

export function isInRouteFolderScope(
  directory: string | null | undefined,
  scope: RouteFolderScope,
): boolean {
  return (
    isInRouteGroupScope(directory, scope.group) && isInDynamicFolderScope(directory, scope.dynamic)
  );
}

/** The scope fields of a layout in the development and production client manifests. */
export interface FarmClientLayoutScope {
  /** A route group's layout: its URL without the groups, and the group directory it covers. */
  urlPattern?: string;
  groupScope?: string;
  /** A layout in a dynamic folder: that folder's URL, which its pages are below. */
  dynamicScope?: string;
}

export function getFarmClientLayoutScope(pattern: string): FarmClientLayoutScope {
  const groupScope = getRouteGroupScope(pattern);
  const dynamicScope = getDynamicFolderScope(pattern);
  return {
    ...(groupScope ? { urlPattern: stripRouteGroups(pattern), groupScope } : {}),
    ...(dynamicScope ? { dynamicScope } : {}),
  };
}

/**
 * `isInRouteFolderScope` for the clients: whether the page directory (null when no page matched)
 * is in a layout's scope. Without `dynamic`, for an app with no layout in a dynamic folder.
 */
export function generateFarmLayoutScopeSource(options: { dynamic: boolean }): string {
  return `function isInFarmLayoutScope(layout, directory) {
  if (layout.groupScope && !(directory + '/').startsWith(layout.groupScope + '/')) return false;${
    options.dynamic
      ? `
  if (!layout.dynamicScope || !directory) return true;
  // Its URL pattern, without parameter names.
  const page = directory.replace(/\\/\\([^/]*\\)(?=\\/|$)/g, '').replace(/\\[(\\.{3})?[^\\]]+/g, '[$1');
  return (page + '/').startsWith(layout.dynamicScope + '/');`
      : "\n  return true;"
  }
}`;
}

/** Directory depth, groups included: the order layouts nest in, root first. */
export function getRouteDirectoryDepth(pattern: string): number {
  return pattern.split("/").filter(Boolean).length;
}

/**
 * Build-time check that a layout or boundary pattern covers a page, given the page's
 * directory pattern. Ungrouped patterns keep the URL-prefix rule; a grouped one must
 * also contain the page.
 */
export function routeBoundaryCoversDirectory(boundaryPattern: string, directory: string): boolean {
  if (boundaryPattern === "/" || boundaryPattern === directory) return true;
  const boundaryUrl = stripRouteGroups(boundaryPattern);
  const routeUrl = stripRouteGroups(directory);
  return (
    (boundaryUrl === "/" ||
      routeUrl === boundaryUrl ||
      (routeUrl.startsWith(boundaryUrl) &&
        (boundaryUrl.endsWith("/") || routeUrl[boundaryUrl.length] === "/"))) &&
    isInRouteGroupScope(directory, getRouteGroupScope(boundaryPattern))
  );
}
