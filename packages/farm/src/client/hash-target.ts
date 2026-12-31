import { FARM_HISTORY_KEY, FARM_SCROLL_PREFIX } from "./early-traversal";

export function getHashTargetElement(hash: string): Element | null {
  // A fragment is not a CSS selector. Match by decoded id, raw id, then the
  // legacy anchor name so SPA navigation follows native browser semantics.
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!fragment) return null;

  let decoded = fragment;
  try {
    decoded = decodeURIComponent(fragment);
  } catch {
    // Keep the raw fragment when its percent-encoding is malformed.
  }

  return (
    document.getElementById(decoded) ||
    document.getElementById(fragment) ||
    document.getElementsByName(decoded)[0] ||
    null
  );
}

/**
 * @internal Scrolls to the place a URL's fragment names, as the browser does for a plain link: an
 * empty fragment and "#top" are the top of the page. A name that is not on the page leaves it where
 * it is, unless the page was just `opened`: that one starts at the top.
 */
export function scrollToFarmHash(hash: string, opened = false): void {
  const target = getHashTargetElement(hash);
  // CSS can make scrolling smooth, which is for moves within a page.
  const behavior = opened ? "instant" : "auto";
  if (target) target.scrollIntoView({ behavior });
  else if (opened || !hash || hash.toLowerCase() === "#top") {
    window.scrollTo({ left: 0, top: 0, behavior });
  }
}

/**
 * When a navigation scrolls: `shown` as its page shows, `again` once that page's code has run, or
 * `loaded` for a page that shows only then.
 */
export type FarmNavigationScrollStage = "shown" | "again" | "loaded";

export interface FarmNavigationScroll {
  shown(): void;
  loaded(): void;
}

/** Where `keepFarmPageScroll` puts the page that is still on screen back, in the next frame. */
let keptPage: { left: number; top: number; frame: number } | undefined;

function releaseKeptPage(): void {
  if (keptPage) cancelAnimationFrame(keptPage.frame);
  keptPage = undefined;
}

/**
 * @internal Scrolls a page as soon as it shows, not once its code has loaded. The code can add the
 * section that the URL names, or height, so it scrolls again then, unless the reader has by then.
 */
export function createFarmNavigationScroll(
  scroll: (stage: FarmNavigationScrollStage) => void,
): FarmNavigationScroll {
  let left: { x: number; y: number } | undefined;
  const open = (stage: FarmNavigationScrollStage) => {
    // The page that was to stay in its place until now is gone.
    releaseKeptPage();
    scroll(stage);
  };
  return {
    shown() {
      open("shown");
      left = { x: window.scrollX, y: window.scrollY };
    },
    loaded() {
      if (!left) open("loaded");
      else if (left.x === window.scrollX && left.y === window.scrollY) scroll("again");
    },
  };
}

/**
 * @internal Call on `popstate`. The browser scrolls for the new entry right after that event, but
 * the entry's page may have to load first. Puts the page still on screen back where it was, before
 * the next paint. `isWaiting` tells whether that page is on screen then.
 */
export function keepFarmPageScroll(isWaiting: () => boolean): void {
  try {
    const { pathname, search } = window.location;
    const key = window.history.state?.[FARM_HISTORY_KEY] || pathname + search;
    // Without a saved position, the entry's page keeps the one that the browser gives it.
    if (!sessionStorage.getItem(FARM_SCROLL_PREFIX + key)) return;
  } catch {
    return;
  }
  // After another `popstate` in this frame, the browser has scrolled the page for that one.
  const { left, top } = keptPage ?? { left: window.scrollX, top: window.scrollY };
  releaseKeptPage();
  const frame = requestAnimationFrame(() => {
    keptPage = undefined;
    if (isWaiting()) window.scrollTo({ left, top, behavior: "instant" });
  });
  keptPage = { left, top, frame };
}
