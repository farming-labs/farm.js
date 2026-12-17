import { readBaseTarget, targetsCurrentContext } from "./link-navigation";

/**
 * `Link` writes its prefetch mode here when it is not the default (intent and viewport):
 * `"intent"`, `"viewport"`, `"render"` or `"none"`.
 */
export const FARM_LINK_PREFETCH_ATTRIBUTE = "data-farm-prefetch";
/** `Link` writes its `prefetchDelay` here when it is not the default. */
export const FARM_LINK_PREFETCH_DELAY_ATTRIBUTE = "data-farm-prefetch-delay";
/** The default `prefetchDelay` of `Link`, in milliseconds. */
export const FARM_LINK_PREFETCH_DELAY = 50;

const LINK = "a[data-farm-link][href]";
const INTENT_EVENTS = ["mouseover", "focusin", "touchstart"] as const;
const LEAVE_EVENTS = ["mouseout", "focusout"] as const;

interface LinkPrefetchRouter {
  prefetch(href: string): unknown;
  observeForPrefetch?(element: HTMLAnchorElement): void;
  unobserveForPrefetch?(element: HTMLAnchorElement): void;
}

function readRouter(): LinkPrefetchRouter | null {
  const router = (window as { __FARM_SPA_ROUTER__?: LinkPrefetchRouter }).__FARM_SPA_ROUTER__;
  return router && typeof router.prefetch === "function" ? router : null;
}

/** `Link`'s default, intent and viewport, writes no attribute, so `null` is that mode. */
function readMode(anchor: Element): string | null {
  return anchor.getAttribute(FARM_LINK_PREFETCH_ATTRIBUTE);
}

/** As `Link`, which never prefetches an absolute URL (`https:`, `mailto:`, `//host`). */
function isRouted(anchor: Element): anchor is HTMLAnchorElement {
  const href = anchor.getAttribute("href");
  return !!href && !href.startsWith("//") && !/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(href);
}

function ignore(): void {}

/**
 * Prefetches `Link` anchors whose component never hydrated: on a page that ships no client
 * component, or in a server component in islands mode. `Link` writes its mode into the HTML, and
 * this follows it as `Link` would: intent after `prefetchDelay`, viewport through the router's
 * queue, render once the anchor is in the document. A hydrated `Link` schedules the same prefetch
 * itself, and the router drops the duplicate. Every prefetch goes through
 * `window.__FARM_SPA_ROUTER__` at call time, as `Link`'s does.
 *
 * @internal Installed once by each generated client entry. Returns the reverse, for tests.
 */
export function installFarmLinkPrefetch(): () => void {
  const timers = new Map<HTMLAnchorElement, ReturnType<typeof setTimeout>>();
  const observed = new Set<HTMLAnchorElement>();

  const prefetch = (anchor: HTMLAnchorElement) => {
    const href = anchor.getAttribute("href");
    const router = readRouter();
    if (!href || !router || !targetsCurrentContext(anchor)) return;
    try {
      // A failed prefetch is not an error: the click fetches the page, as with `Link`.
      void Promise.resolve(router.prefetch(href)).catch(ignore);
    } catch {}
  };

  const intentLink = (event: Event): HTMLAnchorElement | null => {
    const anchor = event.target instanceof Element ? event.target.closest(LINK) : null;
    if (!anchor || !isRouted(anchor)) return null;
    // Moving between an anchor's own children neither starts nor cancels anything.
    const related = (event as MouseEvent | FocusEvent).relatedTarget;
    return related instanceof Node && anchor.contains(related) ? null : anchor;
  };

  const scheduleIntent = (anchor: HTMLAnchorElement | null) => {
    if (!anchor || timers.has(anchor) || !targetsCurrentContext(anchor)) return;
    const mode = readMode(anchor);
    if (mode !== null && mode !== "intent") return;
    const delay = Number(
      anchor.getAttribute(FARM_LINK_PREFETCH_DELAY_ATTRIBUTE) ?? FARM_LINK_PREFETCH_DELAY,
    );
    const timer = setTimeout(() => {
      timers.delete(anchor);
      prefetch(anchor);
    }, delay);
    timers.set(anchor, timer);
  };

  const schedule = (event: Event) => scheduleIntent(intentLink(event));

  const cancel = (event: Event) => {
    const anchor = intentLink(event);
    if (!anchor) return;
    const timer = timers.get(anchor);
    if (timer === undefined) return;
    clearTimeout(timer);
    timers.delete(anchor);
  };

  const trackLink = (anchor: Element, baseTarget?: string) => {
    if (!anchor.isConnected || !isRouted(anchor)) return;
    const mode = readMode(anchor);
    if (mode === "render") {
      prefetch(anchor);
    } else if (mode === null || mode === "viewport") {
      const router = readRouter();
      if (!router?.observeForPrefetch || !targetsCurrentContext(anchor, baseTarget)) return;
      router.observeForPrefetch(anchor);
      observed.add(anchor);
    }
  };

  const track = (node: Node) => {
    if (!(node instanceof Element)) return;
    if (node.matches(LINK)) trackLink(node);
    // Most added subtrees contain no Link. Check first to avoid building an empty list.
    if (node.firstElementChild && node.querySelector(LINK)) {
      // Share the lookup only for this scan. Dispatch checks the live target again.
      const baseTarget = readBaseTarget(node.ownerDocument);
      node.querySelectorAll(LINK).forEach((anchor) => trackLink(anchor, baseTarget));
    }
  };

  // A page that changes without hydrating (a client navigation, streamed content) adds and
  // removes anchors; the router holds the ones it watches until they are handed back.
  const release = (all = false) => {
    for (const anchor of observed) {
      if (!all && anchor.isConnected) continue;
      observed.delete(anchor);
      readRouter()?.unobserveForPrefetch?.(anchor);
    }
  };

  const mutations = new MutationObserver((records) => {
    let removedElement = false;
    for (const record of records) {
      if (!removedElement) {
        for (const node of record.removedNodes) {
          if (node instanceof Element) {
            removedElement = true;
            break;
          }
        }
      }
      record.addedNodes.forEach(track);
    }
    // An anchor leaves the document only inside a removed element, so the watched anchors are
    // checked once per batch rather than searching every removed subtree for them.
    if (removedElement && observed.size > 0) release();
  });

  for (const type of INTENT_EVENTS) {
    document.addEventListener(type, schedule, { capture: true, passive: true });
  }
  for (const type of LEAVE_EVENTS) document.addEventListener(type, cancel, true);
  mutations.observe(document.documentElement, { childList: true, subtree: true });
  track(document.documentElement);
  // The hover or focus that loaded the router happened before these listeners existed.
  for (const anchor of document.querySelectorAll(`${LINK}:hover, ${LINK}:focus`)) {
    if (isRouted(anchor)) scheduleIntent(anchor);
  }

  return () => {
    mutations.disconnect();
    for (const type of INTENT_EVENTS) document.removeEventListener(type, schedule, true);
    for (const type of LEAVE_EVENTS) document.removeEventListener(type, cancel, true);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    release(true);
  };
}
