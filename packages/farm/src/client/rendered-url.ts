import type React from "react";
import { FARM_ISLAND_ELEMENT } from "./island-value-protocol";
import { getSharedReactContext } from "./shared-react-context";

type RenderedUrlWindow = Window & {
  /** The URL the server rendered the HTML on screen with. */
  __FARM_RENDERED_URL__?: string;
  /** Another page took the place of the one the document was sent with (late-navigation-recovery). */
  __FARM_PAGE_LEFT__?: boolean;
  /** An error or not-found page is on screen. */
  __FARM_STATUS_PAGE__?: boolean;
  __FARM_PROPS__?: { __farmStatus?: unknown };
};

/** An island in a layout that stayed while the page changed: the URL its HTML was rendered with. */
type RenderedIsland = Element & { __farmRenderedUrl?: string };

const readShownUrl = () => window.location.pathname + window.location.search;

/**
 * Remembers the URL the server rendered the page on screen with: the one in the address bar, unless
 * a rewrite shows the page at another one. The address bar can change before a component hydrates,
 * which has to read what the server read until then.
 */
export function rememberFarmRenderedUrl(rendered?: string | null): void {
  const shown = window as RenderedUrlWindow;
  const previous = shown.__FARM_RENDERED_URL__;
  const next = rendered || readShownUrl();
  // The next page can keep a layout, whose HTML stays as it is. An island in it that has not
  // hydrated yet still has to read the URL of the page it came with.
  if (previous && previous !== next) {
    shown.__FARM_PAGE_LEFT__ = true;
    for (const island of document.querySelectorAll<RenderedIsland>(FARM_ISLAND_ELEMENT)) {
      island.__farmRenderedUrl ??= previous;
    }
  }
  shown.__FARM_RENDERED_URL__ = next;
}

/** @internal The URL an island's HTML was rendered with, if the page changed around it since. */
export function getFarmIslandUrlContext(ReactRuntime: typeof React): React.Context<string | null> {
  return getSharedReactContext<string | null>(ReactRuntime, "farm.island-rendered-url", null);
}

/** @internal Gives the root of `island` the URL its HTML was rendered with. */
export function withFarmIslandRenderedUrl(
  ReactRuntime: typeof React,
  island: Element | null,
  element: React.ReactNode,
): React.ReactElement {
  return ReactRuntime.createElement(
    getFarmIslandUrlContext(ReactRuntime).Provider,
    { value: (island as RenderedIsland | null)?.__farmRenderedUrl ?? null },
    element,
  );
}

/** The same for a page whose props name its path and search, requested at `requested`. */
export function rememberFarmRenderedPage(
  props:
    | { path?: unknown; search?: unknown; __farmCanonicalPath?: unknown; __farmStatus?: unknown }
    | null
    | undefined,
  requested: string = readShownUrl(),
): void {
  (window as RenderedUrlWindow).__FARM_STATUS_PAGE__ = Boolean(props?.__farmStatus);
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

/** Whether an error or not-found page is on screen, which its document's props say at first. */
export function isFarmStatusPageShown(): boolean {
  const shown = window as RenderedUrlWindow;
  return shown.__FARM_STATUS_PAGE__ ?? Boolean(shown.__FARM_PROPS__?.__farmStatus);
}

/**
 * Null when the address bar shows the URL the server rendered with, and on the server. `island` is
 * the one the HTML of the island around the caller was rendered with, if the page changed since.
 */
export function readFarmRenderedUrl(island?: string | null): string | null {
  if (typeof window === "undefined") return null;
  const rendered = island ?? (window as RenderedUrlWindow).__FARM_RENDERED_URL__;
  return rendered && rendered !== readShownUrl() ? rendered : null;
}
