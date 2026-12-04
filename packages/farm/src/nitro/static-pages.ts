import type { FarmStaticPagesMode } from "../types";

/**
 * experimental.staticPages: the content type the server answers the build's own request for a
 * candidate page with when its render read request state. Nitro's prerenderer sees only the body
 * and content type, so this carries the verdict (the body says why) without a new channel. Only
 * the build ever requests a page this way.
 */
export const FARM_STATIC_PAGE_REFUSAL_TYPE = "application/x-farm-static-page-refusal";

/** `experimental.staticPages` as the build applies it. Anything else fails the build. */
export function resolveFarmStaticPagesMode(value: unknown): FarmStaticPagesMode {
  if (value === undefined || value === "off") return "off";
  if (value === "analyze" || value === "enabled") return value;
  throw new TypeError(
    `\`experimental.staticPages\` must be "off", "analyze" or "enabled", got ${JSON.stringify(
      value,
    )}. Use "analyze" to see which pages would be written as files.`,
  );
}

/** Why the build kept a candidate page on the server, from its prerender result. */
export function getFarmStaticPageRefusal(route: {
  contentType?: string;
  contents?: string;
  error?: { status?: number; message?: string };
}): string | null {
  if (route.error) {
    return route.error.status
      ? `its build-time render answered ${route.error.status}`
      : `its build-time render failed: ${route.error.message ?? "unknown error"}`;
  }
  const contentType = route.contentType?.toLowerCase() ?? "";
  if (contentType.includes(FARM_STATIC_PAGE_REFUSAL_TYPE)) {
    return route.contents || "its render read request state";
  }
  if (!contentType.includes("html")) return "it does not render HTML";
  return null;
}
