import { FARM_THEME_SCRIPT_ID, type FarmThemePreference } from "./types";

/** @internal The preference the server rendered `document` with, for `_hydrateFarmTheme`. */
export function readFarmDocumentTheme(document: Document): string | undefined {
  return document.getElementById(FARM_THEME_SCRIPT_ID)?.dataset.serverTheme;
}

/**
 * @internal Client navigation puts another page's server HTML in this document. `useTheme` hydrates
 * it with `theme`, the preference it was rendered with: the document's own may have changed since.
 */
export function _hydrateFarmTheme(theme: string | undefined): void {
  const runtime = window.__FARM_THEME__;
  if (!runtime || !theme || runtime.serverSnapshot.theme === theme) return;
  runtime.serverSnapshot = {
    theme: theme as FarmThemePreference,
    resolvedTheme: theme === "light" || theme === "dark" ? theme : undefined,
    mounted: false,
  };
}
