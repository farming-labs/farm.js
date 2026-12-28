import { getFarmLinkHref } from "./link-navigation";

/**
 * `Link` writes its prefetch mode here when it is not the default (intent and viewport):
 * `"intent"`, `"viewport"`, `"render"` or `"none"`.
 */
export const FARM_LINK_PREFETCH_ATTRIBUTE = "data-farm-prefetch";
/** `Link` writes its `prefetchDelay` here when it is not the default. */
export const FARM_LINK_PREFETCH_DELAY_ATTRIBUTE = "data-farm-prefetch-delay";
/** The default `prefetchDelay` of `Link`, in milliseconds. */
export const FARM_LINK_PREFETCH_DELAY = 50;

export function isAnchorInDocument(anchor: HTMLAnchorElement): boolean {
  return anchor.isConnected && anchor.ownerDocument === document;
}

/** The anchor can change while an intent timer or a viewport request is waiting. */
export function getFarmPrefetchHref(
  anchor: HTMLAnchorElement,
  trigger: "intent" | "viewport" | "manual" | undefined,
): string | null {
  // The router can also observe ordinary anchors explicitly, without a Link marker.
  if (trigger !== "manual") {
    if (!trigger || !isAnchorInDocument(anchor) || !anchor.hasAttribute("data-farm-link")) {
      return null;
    }
    const mode = anchor.getAttribute(FARM_LINK_PREFETCH_ATTRIBUTE);
    if (mode !== null && mode !== trigger) return null;
  }
  return getFarmLinkHref(anchor);
}
