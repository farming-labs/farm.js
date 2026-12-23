import { getFarmLinkHref, readBaseTarget } from "./link-navigation";
import {
  FARM_LINK_PREFETCH_ATTRIBUTE,
  FARM_LINK_PREFETCH_DELAY,
  FARM_LINK_PREFETCH_DELAY_ATTRIBUTE,
  getFarmPrefetchHref,
  isAnchorInDocument,
} from "./link-prefetch-href";
import { isFarmCurrentPage, resolveFarmNavigationURL } from "./navigation-url";

export {
  FARM_LINK_PREFETCH_ATTRIBUTE,
  FARM_LINK_PREFETCH_DELAY,
  FARM_LINK_PREFETCH_DELAY_ATTRIBUTE,
  getFarmPrefetchHref,
};

const LINK = "a[data-farm-link][href]";
const INTENT_EVENTS = ["mouseover", "focusin", "touchstart"] as const;
const LEAVE_EVENTS = ["mouseout", "focusout"] as const;

type IntentTimers = Map<HTMLAnchorElement, { href: string; timer: ReturnType<typeof setTimeout> }>;
const documentIntents = /* @__PURE__ */ new WeakMap<Document, IntentTimers>();

/** The document captures the event before a hydrated Link handles it. */
export function hasPendingFarmLinkIntent(anchor: HTMLAnchorElement): boolean {
  return documentIntents.get(anchor.ownerDocument)?.has(anchor) === true;
}

interface LinkPrefetchRouter {
  prefetch(href: string): unknown;
  getNavigationState?(): { pending: boolean };
  observeForPrefetch?(element: HTMLAnchorElement): void;
  unobserveForPrefetch?(element: HTMLAnchorElement): void;
}

function readRouter(): LinkPrefetchRouter | undefined {
  const router = (window as { __FARM_SPA_ROUTER__?: LinkPrefetchRouter }).__FARM_SPA_ROUTER__;
  if (router && typeof router.prefetch === "function") return router;
}

/** Only automatic prefetch skips the current page. A pending navigation may leave it. */
export async function prefetchFarmLink(
  router: LinkPrefetchRouter | undefined,
  href: string,
): Promise<void> {
  if (!router) return;
  try {
    const current = window.location;
    const url = resolveFarmNavigationURL(href, current.href);
    if (isFarmCurrentPage(url, current) && !router.getNavigationState?.().pending) return;
    await router.prefetch(href);
  } catch {
    // The click can still fetch the page if speculative loading fails.
  }
}

/**
 * Prefetches `Link` anchors whose component never hydrated: on a page that ships no client
 * component, or in a server component in islands mode. `Link` writes its mode into the HTML, and
 * this follows it as `Link` would: intent after `prefetchDelay`, viewport through the router's
 * queue, render once the anchor is in the document. A hydrated `Link` leaves a pending intent
 * with the document so removing it can cancel the timer. Every prefetch goes through
 * `window.__FARM_SPA_ROUTER__` at call time, as `Link`'s does.
 *
 * @internal Installed once by each generated client entry. Returns the reverse, for tests.
 */
export function installFarmLinkPrefetch(): () => void {
  const timers: IntentTimers = new Map();
  documentIntents.set(document, timers);
  const observed = new Set<HTMLAnchorElement>();

  const intentLink = (event: Event): HTMLAnchorElement | null => {
    // A leave still cancels the timer if the app has since removed the href or Link marker.
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (!anchor) return null;
    // Moving between an anchor's own children neither starts nor cancels anything.
    const related = (event as MouseEvent | FocusEvent).relatedTarget;
    return related instanceof Node && anchor.contains(related) ? null : anchor;
  };

  const cancelIntent = (anchor: HTMLAnchorElement | null) => {
    if (!anchor) return;
    const pending = timers.get(anchor);
    if (!pending) return;
    clearTimeout(pending.timer);
    timers.delete(anchor);
  };

  const scheduleIntent = (anchor: HTMLAnchorElement | null) => {
    if (!anchor) return;
    const href = getFarmPrefetchHref(anchor, "intent");
    const pending = timers.get(anchor);
    if (pending?.href === href) return;
    if (pending) cancelIntent(anchor);
    if (!href) return;
    const delay = Number(
      anchor.getAttribute(FARM_LINK_PREFETCH_DELAY_ATTRIBUTE) ?? FARM_LINK_PREFETCH_DELAY,
    );
    const timer = setTimeout(() => {
      timers.delete(anchor);
      if (getFarmPrefetchHref(anchor, "intent") === href) void prefetchFarmLink(readRouter(), href);
    }, delay);
    timers.set(anchor, { href, timer });
  };

  const schedule = (event: Event) => scheduleIntent(intentLink(event));
  const cancel = (event: Event) => cancelIntent(intentLink(event));

  const trackLink = (anchor: HTMLAnchorElement, baseTarget?: string) => {
    if (!anchor.isConnected) return;
    const href = getFarmLinkHref(anchor, baseTarget);
    if (!href) return;
    const mode = anchor.getAttribute(FARM_LINK_PREFETCH_ATTRIBUTE);
    if (mode === "render") {
      void prefetchFarmLink(readRouter(), href);
    } else if (mode === null || mode === "viewport") {
      const router = readRouter();
      if (!router?.observeForPrefetch) return;
      router.observeForPrefetch(anchor);
      observed.add(anchor);
    }
  };

  const track = (node: Node) => {
    if (!(node instanceof Element)) return;
    if (node.matches(LINK)) trackLink(node as HTMLAnchorElement);
    // Most added subtrees contain no Link. Check first to avoid building an empty list.
    if (node.firstElementChild && node.querySelector(LINK)) {
      // Share the lookup only for this scan. Dispatch checks the live target again.
      const baseTarget = readBaseTarget(node.ownerDocument);
      node
        .querySelectorAll<HTMLAnchorElement>(LINK)
        .forEach((anchor) => trackLink(anchor, baseTarget));
    }
  };

  // A page that changes without hydrating (a client navigation, streamed content) adds and
  // removes anchors; the router holds the ones it watches until they are handed back.
  const release = (all = false) => {
    for (const anchor of timers.keys()) {
      if (all || !isAnchorInDocument(anchor)) cancelIntent(anchor);
    }
    for (const anchor of observed) {
      if (!all && isAnchorInDocument(anchor)) continue;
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
    if (removedElement && (observed.size || timers.size)) release();
  });

  for (const type of INTENT_EVENTS) {
    document.addEventListener(type, schedule, { capture: true, passive: true });
  }
  for (const type of LEAVE_EVENTS) document.addEventListener(type, cancel, true);
  mutations.observe(document.documentElement, { childList: true, subtree: true });
  track(document.documentElement);
  // The hover or focus that loaded the router happened before these listeners existed.
  for (const anchor of document.querySelectorAll<HTMLAnchorElement>(
    `${LINK}:hover, ${LINK}:focus`,
  )) {
    scheduleIntent(anchor);
  }

  return () => {
    if (documentIntents.get(document) === timers) documentIntents.delete(document);
    mutations.disconnect();
    for (const type of INTENT_EVENTS) document.removeEventListener(type, schedule, true);
    for (const type of LEAVE_EVENTS) document.removeEventListener(type, cancel, true);
    release(true);
  };
}
