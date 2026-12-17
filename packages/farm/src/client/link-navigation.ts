import type { FarmViewTransitionMode } from "./spa-router";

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
