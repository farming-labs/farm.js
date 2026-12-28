type RenderedUrlWindow = Window & {
  /** The URL the server rendered the HTML on screen with. */
  __FARM_RENDERED_URL__?: string;
};

const readShownUrl = () => window.location.pathname + window.location.search;

/**
 * Remembers the URL the server rendered the page on screen with: the one in the address bar, unless
 * a rewrite shows the page at another one. The address bar can change before a component hydrates,
 * which has to read what the server read until then.
 */
export function rememberFarmRenderedUrl(rendered?: string | null): void {
  (window as RenderedUrlWindow).__FARM_RENDERED_URL__ = rendered || readShownUrl();
}

/** The same for a page whose props name its path and search, requested at `requested`. */
export function rememberFarmRenderedPage(
  props: { path?: unknown; search?: unknown; __farmCanonicalPath?: unknown } | null | undefined,
  requested: string = readShownUrl(),
): void {
  const { pathname, search: requestedSearch } = new URL(requested, window.location.href);
  const path = props?.path;
  // A page at its canonical path is not behind a rewrite, and its search can be parsed values.
  if (typeof path !== "string" || props!.__farmCanonicalPath || path === pathname) {
    rememberFarmRenderedUrl(pathname + requestedSearch);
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
  const rendered = (window as RenderedUrlWindow).__FARM_RENDERED_URL__;
  return rendered && rendered !== readShownUrl() ? rendered : null;
}
