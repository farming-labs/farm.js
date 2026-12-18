import type { FarmViewTransitionMode } from "./spa-router";

export function hasAbsoluteNavigationHref(href: string): boolean {
  return href.startsWith("//") || /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(href);
}

/** A fragment alone never needs page data, even before the router has loaded. */
export function getFarmLinkHref(anchor: HTMLAnchorElement, baseTarget?: string): string | null {
  const href = anchor.getAttribute("href");
  if (!href || href.startsWith("#") || hasAbsoluteNavigationHref(href)) return null;
  return targetsCurrentContext(anchor, baseTarget) ? href : null;
}

/** Warm the route table and router only for anchors the production click handler takes. */
export function getFarmRoutedHref(anchor: HTMLAnchorElement | null): string | null {
  const href = anchor && getFarmLinkHref(anchor);
  return href && document.documentElement.dataset.farmDocsRuntime !== "true" ? href : null;
}

/** Downloads stay in the browser. An absent or empty target inherits the first base target. */
export function targetsCurrentContext(anchor: HTMLAnchorElement, baseTarget?: string): boolean {
  if (anchor.hasAttribute("download")) return false;
  const target = anchor.target || (baseTarget ?? readBaseTarget(anchor.ownerDocument));
  return !target || target === "_self";
}

export function readBaseTarget(doc: Document): string {
  for (const base of doc.getElementsByTagName("base")) {
    if (base.hasAttribute("target")) return base.target;
  }
  return "";
}

/** The navigation options `Link` writes into its anchor. */
export interface FarmLinkNavigateOptions {
  replace: boolean;
  scroll: boolean;
  viewTransition: FarmViewTransitionMode;
}

/**
 * Reads the options `Link` wrote into an anchor (`data-replace`, `data-no-scroll`,
 * `data-view-transition`), so the router's document click handler navigates a `Link` that never
 * hydrated the way `Link`'s own click handler would.
 */
export function readFarmLinkNavigateOptions(anchor: Element): FarmLinkNavigateOptions {
  const viewTransition = anchor.getAttribute("data-view-transition");
  return {
    replace: anchor.hasAttribute("data-replace"),
    scroll: !anchor.hasAttribute("data-no-scroll"),
    viewTransition: viewTransition === "auto" ? "auto" : viewTransition === "true",
  };
}
