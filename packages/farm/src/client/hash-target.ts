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

/**
 * @internal Scrolls a page as soon as it shows, not once its code has loaded. The code can add the
 * section that the URL names, or height, so it scrolls again then, unless the reader has by then.
 */
export function createFarmNavigationScroll(
  scroll: (stage: FarmNavigationScrollStage) => void,
): FarmNavigationScroll {
  let left: { x: number; y: number } | undefined;
  return {
    shown() {
      scroll("shown");
      left = { x: window.scrollX, y: window.scrollY };
    },
    loaded() {
      if (!left) scroll("loaded");
      else if (left.x === window.scrollX && left.y === window.scrollY) scroll("again");
    },
  };
}
