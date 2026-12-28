type RenderedUrlWindow = Window & {
  /** The URL the server rendered with, and the one in the address bar then, when they differ. */
  __FARM_RENDERED_URL__?: { rendered: string; shown: string };
};

const readShownUrl = () => window.location.pathname + window.location.search;

/**
 * Remembers the URL the server rendered the page on screen with. A rewrite shows a page at another
 * URL than its own: until its components hydrated, they have to read what the server read.
 */
export function rememberFarmRenderedUrl(rendered: string | null | undefined): void {
  const shown = readShownUrl();
  (window as RenderedUrlWindow).__FARM_RENDERED_URL__ =
    rendered && rendered !== shown ? { rendered, shown } : undefined;
}

/** The same for a page whose props name its path and search. */
export function rememberFarmRenderedPage(
  props: { path?: unknown; search?: unknown; __farmCanonicalPath?: unknown } | null | undefined,
): void {
  const path = props?.path;
  // A page at its canonical path is not behind a rewrite, and its search can be parsed values.
  if (typeof path !== "string" || props!.__farmCanonicalPath || path === window.location.pathname) {
    rememberFarmRenderedUrl(null);
    return;
  }
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(props!.search ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) search.append(name, String(item));
  }
  const query = search.toString();
  rememberFarmRenderedUrl(query ? `${path}?${query}` : path);
}

/** Null when the address bar shows the URL the server rendered with, and on the server. */
export function readFarmRenderedUrl(): string | null {
  if (typeof window === "undefined") return null;
  const url = (window as RenderedUrlWindow).__FARM_RENDERED_URL__;
  return url && url.shown === readShownUrl() ? url.rendered : null;
}
