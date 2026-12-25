import { getInstalledFarmSPARouter } from "./router-runtime";
import type { SPARouter } from "./spa-router";

/** Fired after programmatic history writes that must not start a navigation. */
export const FARM_HISTORY_CHANGE_EVENT = "farm:historychange";

export type FarmHistoryChangeKind = "url-search" | "page-state";

export interface FarmHistoryChangeDetail {
  kind: FarmHistoryChangeKind;
}

/** Write shallow URL history through the installed SPA router when available. */
export function writeFarmURLSearchHistory(action: "push" | "replace", href: string): boolean {
  const router = getInstalledFarmSPARouter();
  if (!router) return false;
  const writeURLSearch = (router as { writeURLSearch?: SPARouter["writeURLSearch"] })
    .writeURLSearch;
  if (typeof writeURLSearch !== "function") return false;
  if (window.history.state !== null && typeof window.history.state !== "object") return false;
  writeURLSearch.call(router, action, href);
  return true;
}

/**
 * Navigate to a URL whose search changed, through the installed SPA router, so the server renders
 * the page for it (a query write that is not shallow). The router writes the history entry and
 * notifies history observers once the page is on screen. `undefined` when no router is installed.
 */
export function navigateFarmURLSearch(
  action: "push" | "replace",
  href: string,
  scroll: boolean,
): Promise<void> | undefined {
  const router = getInstalledFarmSPARouter();
  if (!router || typeof router.navigate !== "function") return undefined;
  return router.navigate(href, { replace: action === "replace", scroll });
}

function dispatchHistoryChange(kind: FarmHistoryChangeKind): void {
  window.dispatchEvent(
    new CustomEvent<FarmHistoryChangeDetail>(FARM_HISTORY_CHANGE_EVENT, {
      detail: { kind },
    }),
  );
}

/**
 * Notify history observers after pushState/replaceState.
 *
 * Farm's SPA router treats `popstate` as real back/forward navigation, so a
 * dedicated event is used instead. `url-search` keeps the nuqs-style synthetic
 * `popstate` when no Farm router is installed, so standalone `useQueryState`
 * consumers still resync; `page-state` is Farm-internal and never falls back.
 *
 * `navigation` marks a move by `useRouter`, which the RSC router handles on that `popstate`:
 * unlike a query write, it scrolls to where the page starts, unless asked not to.
 */
export function notifyHistoryChange(
  kind: FarmHistoryChangeKind,
  navigation?: { scroll: boolean },
): void {
  if (typeof window === "undefined") return;

  setTimeout(() => {
    if (typeof window === "undefined") return;
    if (kind === "url-search" && !getInstalledFarmSPARouter()) {
      const event = new PopStateEvent("popstate");
      if (navigation) Object.assign(event, { farmScroll: navigation.scroll });
      window.dispatchEvent(event);
      return;
    }

    dispatchHistoryChange(kind);
  }, 0);
}

/** Notify observers after a Farm router commit without simulating traversal. */
export function notifyRouterHistoryChange(): void {
  if (typeof window === "undefined") return;
  setTimeout(() => {
    if (typeof window === "undefined") return;
    dispatchHistoryChange("url-search");
  }, 0);
}

export function subscribeHistoryChange(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};

  window.addEventListener("popstate", listener);
  window.addEventListener(FARM_HISTORY_CHANGE_EVENT, listener);

  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(FARM_HISTORY_CHANGE_EVENT, listener);
  };
}
