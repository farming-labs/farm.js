/** Where the routers keep an entry's key in `history.state`, and the scroll position saved for it. */
export const FARM_HISTORY_KEY = "__farmHistoryKey";
export const FARM_SCROLL_PREFIX = "farm-scroll-";

/** What this reads of the Navigation API, which TypeScript's DOM types may lack. */
interface FarmNavigationEntry {
  url: string | null;
  key: string;
  index: number;
}
export interface FarmStartingWindow {
  __FARM_CLIENT_STARTED__?: boolean;
  navigation?: {
    activation?: { entry: FarmNavigationEntry } | null;
    currentEntry: FarmNavigationEntry | null;
  };
}

/**
 * @internal Loads the page the address names in place of the one on screen. A reload keeps the
 * scroll position on screen, or near the element there (scroll anchoring), so the position a router
 * saved for the entry goes there first, on a page that may be shorter.
 */
export function loadFarmAddressedPage(reload = () => window.location.reload()): void {
  try {
    const { pathname, search } = window.location;
    const saved = sessionStorage.getItem(
      FARM_SCROLL_PREFIX + (history.state?.[FARM_HISTORY_KEY] || pathname + search),
    );
    const { x: left, y: top } = saved ? JSON.parse(saved) : { x: 0, y: 0 };
    const { style } = document.documentElement;
    style.minHeight = `${top + innerHeight}px`;
    style.setProperty("overflow-anchor", "none");
    scrollTo({ left, top, behavior: "instant" });
  } catch {}
  reload();
}

/**
 * @internal Call as the client starts, before it renders or changes history. Back or Forward to an
 * entry a router wrote before this document loaded (before a reload) only changes the address. Until
 * the client starts nothing answers that, so the page still on screen is another entry's. Loads the
 * one the address names then, and returns true: the caller leaves the page alone.
 */
export function loadFarmTraversedPage(reload?: () => void): boolean {
  // Once per document. The client also starts after the islands boot, or again on a hot update, and
  // the page may have moved on by itself since.
  const starting = window as unknown as FarmStartingWindow;
  if (starting.__FARM_CLIENT_STARTED__) return false;
  starting.__FARM_CLIENT_STARTED__ = true;
  // Browsers without the Navigation API don't say which entry the document loaded for.
  const { navigation } = starting;
  const loaded = navigation?.activation?.entry;
  const current = navigation?.currentEntry;
  if (!loaded?.url || !current || loaded.key === current.key) return false;
  // A script on the page may have pushed an entry that keeps the page. That one always comes after
  // the document's, as Forward does, and only a router's entry has the key.
  if (current.index > loaded.index && !history.state?.[FARM_HISTORY_KEY]) return false;
  const { pathname, search } = new URL(loaded.url);
  if (
    pathname + search === location.pathname + location.search ||
    // The docs renderer's script swaps its own pages.
    document.documentElement.dataset.farmDocsRuntime === "true"
  ) {
    return false;
  }
  loadFarmAddressedPage(reload);
  return true;
}
