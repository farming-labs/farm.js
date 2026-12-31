import type IntlMessageFormat from "intl-messageformat";
import { stripFarmBasePath } from "../base-path";
import { resolveFarmNavigationURL } from "../client/navigation-url";
import { getActiveFarmI18nSnapshot } from "./bridge";
import { createFarmLocaleCookie } from "./resolver";
import { localizeFarmHref, localizeFarmRedirectUrl, resolveFarmLocalePath } from "./routing";
import type { FarmI18nClientSnapshot, FarmI18nLocale } from "./types";

type Listener = () => void;

const listeners = new Set<Listener>();
// State owns invalidation so a locale change clears formatters before notifying
// subscribers, even if they translate synchronously. The type-only import keeps
// ICU parsing/formatting out of navigation-only bundles.
export const compiledFarmI18nMessages = new Map<string, IntlMessageFormat>();
let currentSnapshot: FarmI18nClientSnapshot | undefined;

export function getFarmI18nClientState(): FarmI18nClientSnapshot | undefined {
  return currentSnapshot || getActiveFarmI18nSnapshot();
}

export function subscribeFarmI18n(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function _hydrateFarmI18n(snapshot: FarmI18nClientSnapshot | undefined): void {
  if (!snapshot) return;
  const changed = currentSnapshot?.locale !== snapshot.locale;
  currentSnapshot = snapshot;
  if (typeof window !== "undefined") window.__FARM_I18N__ = snapshot;
  if (typeof document !== "undefined") {
    document.documentElement.lang = snapshot.locale;
    document.documentElement.dir = snapshot.direction;
  }
  if (changed) compiledFarmI18nMessages.clear();
  for (const listener of listeners) listener();
}

export function localizeActiveFarmHref(
  href: string,
  locale?: FarmI18nLocale,
  trailingSlash?: boolean,
): string {
  const snapshot = getFarmI18nClientState();
  if (!snapshot) return href;
  const config =
    trailingSlash !== undefined && trailingSlash !== snapshot.trailingSlash
      ? { ...snapshot, trailingSlash }
      : snapshot;
  return localizeFarmHref(href, locale || snapshot.locale, config);
}

/** The route path of a document URL: without the base path and the locale. */
export function getActiveFarmRoutePathname(pathname: string): string {
  const snapshot = getFarmI18nClientState();
  return snapshot
    ? resolveFarmLocalePath(pathname, snapshot).pathname
    : stripFarmBasePath(pathname);
}

/** The target of a redirect() in the browser, as the server localizes the ones it answers. */
export function localizeActiveFarmRedirect(url: string): string {
  const snapshot = getFarmI18nClientState();
  return snapshot ? localizeFarmRedirectUrl(url, snapshot.locale, snapshot) : url;
}

export function isFarmLocaleChangeHref(href: string): boolean {
  const snapshot = getFarmI18nClientState();
  if (!snapshot || typeof window === "undefined") return false;
  if (snapshot.routing === "none") return false;
  const target = resolveFarmNavigationURL(href, window.location.href);
  const match = resolveFarmLocalePath(target.pathname, snapshot);
  const targetLocale = match.locale || snapshot.defaultLocale;
  return targetLocale !== snapshot.locale;
}

/** Remembers the locale the visitor chose and loads the page in it (`setLocale()`). */
export function openFarmLocale(locale: string, snapshot: FarmI18nClientSnapshot): void {
  if (!snapshot.locales.includes(locale)) {
    throw new Error(`Unsupported Farm i18n locale "${locale}".`);
  }
  if (typeof window === "undefined") return;
  document.cookie = createFarmLocaleCookie(locale, { cookie: snapshot.cookie });

  const { pathname, search, hash } = window.location;
  const current = pathname + search + hash;
  const next = localizeFarmHref(current, locale, snapshot);
  // Without prefixes the URL stays the same, and opening it again only scrolls when it has a hash.
  if (hash && next === current) window.location.reload();
  else window.location.assign(next);
}

/**
 * Remember the locale a `<Link locale>` moves to, as setLocale() does: `Link` writes it into its
 * anchor as `data-farm-locale`. The default locale's unprefixed URL names no locale, so without
 * the cookie the visitor's earlier choice (or Accept-Language) sends them straight back to the
 * locale they left. Other anchors are left to the locale the visitor already chose.
 */
export function rememberFarmLinkLocale(anchor: Element): void {
  const locale = anchor.getAttribute("data-farm-locale");
  const snapshot = getFarmI18nClientState();
  if (!locale || !snapshot || typeof document === "undefined") return;
  if (locale === snapshot.locale || !snapshot.locales.includes(locale)) return;
  document.cookie = createFarmLocaleCookie(locale, { cookie: snapshot.cookie });
}
