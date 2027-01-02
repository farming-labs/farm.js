import { isFarmBlockedNavigationURL } from "./navigation-url";

/** @internal What calls that may change the server's data use of the router on the page. */
interface FarmPageRouter {
  refresh?(options?: { scroll?: boolean }): Promise<void>;
  navigate?(href: string): Promise<void>;
  clearCache?(): void;
}

/** The router of this page: a built app's, `farm dev`'s, or undefined on a server. */
export function getFarmPageRouter(): FarmPageRouter | undefined {
  return (globalThis as { __FARM_SPA_ROUTER__?: FarmPageRouter }).__FARM_SPA_ROUTER__;
}

/** Drops the pages a router fetched before a change: they do not show it. */
export function dropFarmFetchedPages(): void {
  getFarmPageRouter()?.clearCache?.();
}

/** Drops them after an HTTP call with `method`, unless it only reads. */
export function dropFarmPagesFetchedBefore(method: string): void {
  if (!/^(?:GET|HEAD|QUERY|OPTIONS)$/i.test(method)) dropFarmFetchedPages();
}

/** Follows a server action's redirect to a page that shows what the action changed. */
export function followFarmActionRedirect(href: string): Promise<void> | void {
  dropFarmFetchedPages();
  const router = getFarmPageRouter();
  if (router?.navigate) return router.navigate(href);
  const url = new URL(href, location.href);
  if (!isFarmBlockedNavigationURL(url)) location.assign(url.href);
}
