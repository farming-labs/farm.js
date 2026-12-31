/**
 * Pure, DOM-free decisions for the view-transitions runtime: capability
 * detection, the reduced-motion preference, and route-pattern matching
 * for the per-route opt-out.
 *
 * Pattern semantics mirror core's `farmRouteRuleMatches`
 * (`packages/farm/src/route-runtime.ts`): literals, `:param` / `[param]`
 * for exactly one segment, `[...rest]` for the rest of the path (at least
 * one segment), `[[...rest]]` for an optional rest (zero or more
 * segments), and core's wildcards: a mid-pattern `*` is exactly one
 * segment and a mid-pattern `**` is one or more segments. The plugin
 * additionally keeps its original trailing `*` (or `**`) as the rest of the
 * path, so existing `exclude` entries keep working.
 */

/** The smallest document surface capability detection needs. */
export interface ViewTransitionCapability {
  startViewTransition?: unknown;
}

/** True when the document offers the View Transitions API. Never throws:
 * a hostile or partial document reads as "unsupported". */
export function supportsViewTransitions(doc: ViewTransitionCapability | null | undefined): boolean {
  try {
    return typeof doc?.startViewTransition === "function";
  } catch {
    return false;
  }
}

/** The smallest window surface the reduced-motion check needs. */
export interface ReducedMotionWindow {
  matchMedia?: unknown;
}

/** True when the user prefers reduced motion. A missing or throwing
 * `matchMedia` reads as "no preference", so the feature still runs. */
export function prefersReducedMotion(win: ReducedMotionWindow | null | undefined): boolean {
  try {
    if (typeof win?.matchMedia !== "function") return false;
    const query = (win.matchMedia as (q: string) => { matches?: unknown }).call(
      win,
      "(prefers-reduced-motion: reduce)",
    );
    return query?.matches === true;
  } catch {
    return false;
  }
}

function segments(path: string): string[] {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return trimmed.split("/").filter((segment) => segment.length > 0);
}

type SegmentKind = "literal" | "param" | "catchAll" | "optionalCatchAll" | "rest" | "wildcard";

/** `*` and `**` mean the rest of the path only as the last segment. In the
 * middle of a pattern `*` is one segment and `**` is one or more, as in
 * core's `farmRouteRuleMatches`. */
function segmentKind(segment: string, isLast = true): SegmentKind {
  if (segment === "*" || segment === "**") {
    if (isLast) return "rest";
    return segment === "*" ? "param" : "wildcard";
  }
  if (/^\[\[\.\.\..+\]\]$/.test(segment)) return "optionalCatchAll";
  if (/^\[\.\.\..+\]$/.test(segment)) return "catchAll";
  if (/^\[.+\]$/.test(segment) || /^:.+$/.test(segment)) return "param";
  return "literal";
}

/**
 * Match a pathname against one route pattern. A pattern segment is a
 * literal, `:param` / `[param]` (exactly one segment), `[...rest]` (the
 * rest of the path, at least one segment), `[[...rest]]` (the rest of the
 * path, zero or more segments), a mid-pattern `*` (exactly one segment),
 * a mid-pattern `**` (one or more segments), or a trailing `*` (the rest of
 * the path). The whole pathname must match unless the pattern ends with a rest.
 */
export function matchRoutePattern(pattern: string, pathname: string): boolean {
  const wanted = segments(pattern);
  const actual = segments(pathname);
  return matchSegments(wanted, actual, false);
}

/**
 * Match one route pattern against another route pattern, as when the
 * router supplies the matched route (`event.route.pattern`) and the
 * opt-out list holds route patterns too. A parameter or catch-all segment
 * on EITHER side matches what the other side puts there: `"/users/[id]"`
 * matches `"/users/[id]"` and `"/users/123"`, and `"/docs/[...slug]"`
 * matches `"/docs/*"`. Two literals must be equal.
 */
export function matchRoutePatternAgainstRoute(pattern: string, routePattern: string): boolean {
  return matchSegments(segments(pattern), segments(routePattern), true);
}

function matchSegments(wanted: string[], actual: string[], actualIsPattern: boolean): boolean {
  for (let i = 0; i < wanted.length; i++) {
    const part = wanted[i]!;
    const kind = segmentKind(part, i === wanted.length - 1);
    if (kind === "rest") return true;
    if (kind === "wildcard") {
      const tail = wanted.slice(i + 1);
      for (let next = i + 1; next <= actual.length; next++) {
        if (matchSegments(tail, actual.slice(next), actualIsPattern)) return true;
      }
      return false;
    }
    if (kind === "catchAll") return actual.length > i;
    if (kind === "optionalCatchAll") return true;
    if (i >= actual.length) return false;
    if (kind === "param") continue;
    // A literal matches a literal, or a parameter on the other side when
    // the value being matched is itself a route pattern.
    if (actualIsPattern && segmentKind(actual[i]!) !== "literal") continue;
    if (part !== actual[i]) return false;
  }
  if (wanted.length === actual.length) return true;
  // An optional catch-all at the end of the value covers the missing tail.
  return (
    actual.length === wanted.length + 1 &&
    segmentKind(actual[wanted.length]!) === "optionalCatchAll"
  );
}

/**
 * The app-relative path a route pattern matched, rebuilt from the route's
 * params, or undefined when a dynamic segment has no param value.
 */
function resolveRoutePath(
  routePattern: string,
  params: Record<string, string>,
): string | undefined {
  const resolved: string[] = [];
  for (const segment of segments(routePattern)) {
    if (segmentKind(segment) === "literal") {
      resolved.push(segment);
      continue;
    }
    const name = segment.replace(/^\[{1,2}(?:\.\.\.)?|\]{1,2}$|^:/g, "");
    const value = params[name];
    if (typeof value !== "string") return undefined;
    // A catch-all's value is its segments joined with "/"; an optional one
    // may be empty.
    if (value) resolved.push(value);
  }
  return `/${resolved.join("/")}`;
}

/**
 * True when any opt-out pattern matches the destination. Patterns match the
 * app-relative path (the base path and locale prefix are NOT part of the
 * match). Where the router supplies the matched route pattern, that path is
 * rebuilt from the route's params when it has them, so `"/users/admin"`
 * excludes only that user and not every `/users/[id]` page; otherwise the
 * route pattern itself is matched. Without a route pattern they match
 * `pathname`, which the runtime has already made app-relative.
 */
export function isRouteExcluded(
  patterns: readonly string[],
  pathname: string,
  routePattern?: string | null,
  routeParams?: Record<string, string>,
): boolean {
  if (routePattern) {
    const routePath = routeParams ? resolveRoutePath(routePattern, routeParams) : undefined;
    if (routePath !== undefined) {
      return patterns.some((pattern) => matchRoutePattern(pattern, routePath));
    }
    return patterns.some((pattern) => matchRoutePatternAgainstRoute(pattern, routePattern));
  }
  return patterns.some((pattern) => matchRoutePattern(pattern, pathname));
}
