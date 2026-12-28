import { getFarmRedirectError, isFarmNotFoundError } from "../navigation-errors";
import { toFarmNotFoundPathname } from "../navigation/not-found-request";

type FarmWindow = Window & {
  __FARM_SPA_ROUTER__?: { navigate(url: string, options: { replace: true }): Promise<void> };
  /** The document is the not-found page that a notFound() in the browser loaded. */
  __FARM_NOT_FOUND__?: boolean;
};

let localize: ((url: string) => string) | undefined;

/** With i18n: puts a target in the locale it names, or else the page's, as the server does. */
export function setFarmRedirectLocalizer(localizer: (url: string) => string): void {
  localize = localizer;
}

/** Whether a redirect() or notFound() threw the error, which is then no failure. */
export function isFarmNavigationControl(error: unknown): boolean {
  return Boolean(getFarmRedirectError(error)) || isFarmNotFoundError(error);
}

/**
 * Does what a redirect() or notFound() thrown in the browser asks for. Null for any other error, and
 * for a notFound() on the not-found page itself, which would load it forever.
 */
export function followFarmNavigationControl(error: unknown): Promise<void> | null {
  const redirect = getFarmRedirectError(error);
  if (redirect) return openRedirectTarget(redirect.url);
  if (!isFarmNotFoundError(error) || (window as FarmWindow).__FARM_NOT_FOUND__) return null;
  const { pathname, search, hash } = window.location;
  // As a link to a page that does not exist: the server's 404 document, in the page's place.
  window.location.replace(toFarmNotFoundPathname(pathname) + search + hash);
  return Promise.resolve();
}

/** Opens the target in the page's place in the history. */
async function openRedirectTarget(url: string): Promise<void> {
  const target = localize?.(url) ?? url;
  await (window as FarmWindow).__FARM_SPA_ROUTER__?.navigate(
    // As in a document load, the target keeps the requested fragment unless it names one.
    target.includes("#") ? target : target + window.location.hash,
    { replace: true },
  );
}

/** A navigation leaves the not-found page: the next page can ask for it again. */
export function leaveFarmNotFoundPage(): void {
  (window as FarmWindow).__FARM_NOT_FOUND__ = undefined;
}
