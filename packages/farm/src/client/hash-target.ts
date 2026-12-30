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
  if (target) target.scrollIntoView();
  else if (opened || !hash || hash.toLowerCase() === "#top") window.scrollTo(0, 0);
}
