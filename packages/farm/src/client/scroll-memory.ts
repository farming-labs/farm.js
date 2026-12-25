import { getHashTargetElement } from "./hash-target";

// The names the SPA routers use, so an app that changes modes keeps its positions.
const FARM_HISTORY_KEY = "__farmHistoryKey";
const FARM_SCROLL_PREFIX = "farm-scroll-";

export interface FarmScrollPosition {
  x: number;
  y: number;
}

export interface FarmScrollMemory {
  /**
   * Call when `history` names another entry, while the last entry's page is still on screen. Saves
   * where that page is scrolled, unless the browser already scrolled for the new entry (`save:
   * false`, a move within the page), and returns the position saved for the new entry.
   */
  move(options?: { save?: boolean }): FarmScrollPosition | undefined;
}

/** The current entry's key in `history.state`, written there when it has none. */
function readEntryKey(): string {
  const state: unknown = window.history.state;
  const path = window.location.pathname + window.location.search;
  // An app's own state that isn't an object has no room for a key.
  if (state !== null && typeof state !== "object") return path;
  const existing = (state as Record<string, unknown> | null)?.[FARM_HISTORY_KEY];
  if (typeof existing === "string" && existing) return existing;
  const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    window.history.replaceState({ ...state, [FARM_HISTORY_KEY]: key }, "");
    return key;
  } catch {
    return path;
  }
}

/** @internal Where each history entry's page is scrolled, for a router that renders the pages itself. */
export function createFarmScrollMemory(): FarmScrollMemory {
  let shown = readEntryKey();
  return {
    move({ save = true } = {}) {
      try {
        if (save) {
          sessionStorage.setItem(
            FARM_SCROLL_PREFIX + shown,
            JSON.stringify({ x: window.scrollX, y: window.scrollY }),
          );
        }
      } catch {
        // Without storage the page keeps the position the browser gives it.
      }
      shown = readEntryKey();
      try {
        const saved = sessionStorage.getItem(FARM_SCROLL_PREFIX + shown);
        return saved ? (JSON.parse(saved) as FarmScrollPosition) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/** @internal Scrolls to where a page starts: the element its URL's hash names, or the top. */
export function scrollToFarmPageStart(): void {
  const target = window.location.hash ? getHashTargetElement(window.location.hash) : null;
  if (target) target.scrollIntoView();
  else window.scrollTo(0, 0);
}
