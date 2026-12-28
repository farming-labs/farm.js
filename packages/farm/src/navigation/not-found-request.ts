/**
 * How the browser gets the 404 page of a page on screen whose component called notFound(): it loads
 * the page's URL with one more segment. The server drops the segment, runs middleware for the page's
 * URL, and answers its not-found document. A header or a cookie would not do: a prerendered page, or
 * one a CDN cached, answers its URL whatever the request carries.
 */

const NOT_FOUND_SEGMENT = "__farm_not_found";
/** Keeps the page's trailing slash, which a server can redirect to add or to drop. */
const NOT_FOUND_PATHNAME = new RegExp(`^(.*)/${NOT_FOUND_SEGMENT}(/?)$`);

export function toFarmNotFoundPathname(pathname: string): string {
  return pathname.replace(/\/?$/, (slash) => `/${NOT_FOUND_SEGMENT}${slash}`);
}

/** The page's pathname, or null for any other request. */
export function readFarmNotFoundPathname(pathname: string): string | null {
  const match = pathname.includes(NOT_FOUND_SEGMENT) && NOT_FOUND_PATHNAME.exec(pathname);
  return match ? `${match[1]}${match[2]}` || "/" : null;
}

/**
 * Puts the page's own URL back in the address bar, before anything on the not-found page reads it.
 * `window.__FARM_NOT_FOUND__` says the browser asked for this page (client/navigation-control.ts).
 */
export const FARM_NOT_FOUND_LOCATION_SCRIPT =
  `<script>(function(l,m){if(m=${NOT_FOUND_PATHNAME}.exec(l.pathname)){` +
  `window.__FARM_NOT_FOUND__=true;` +
  `history.replaceState(history.state,"",(m[1]+m[2]||"/")+l.search+l.hash)}})(location)</script>`;
