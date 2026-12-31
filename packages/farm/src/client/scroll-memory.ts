// The names the SPA routers use, so an app that changes modes keeps its positions.
import { FARM_HISTORY_KEY, FARM_SCROLL_PREFIX } from "./early-traversal";
import { scrollToFarmHash } from "./hash-target";

export interface FarmScrollPosition {
  x: number;
  y: number;
}

export interface FarmScrollMemory {
  /** Set while the current entry's page loads. The one on screen is another's: nothing is saved. */
  waiting: boolean;
  /**
   * Call when `history` names another entry, while the last entry's page is still on screen. Saves
   * where that page is scrolled, unless the browser already scrolled for the new entry (`save:
   * false`, a move within the page), and returns the position saved for the new entry.
   */
  move(options?: { save?: boolean }): FarmScrollPosition | undefined;
  /**
   * Whether `history` is still at the entry whose page is on screen. The browser fires `popstate`
   * without leaving it for a click on a link to the fragment the URL already names.
   */
  isShown(): boolean;
  /**
   * Keeps where `element` is scrolled too, under `key`, and puts it where it was on this entry.
   * Returns a function that forgets the element.
   */
  register(key: string, element: HTMLElement): () => void;
  /** Puts the elements that stayed on the page where they were on this entry. */
  restoreElements(): void;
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
  const elements = new Map<string, HTMLElement>();
  // Without storage the page keeps the positions the browser gives it.
  const write = (name: string, x: number, y: number) => {
    try {
      sessionStorage.setItem(FARM_SCROLL_PREFIX + name, JSON.stringify({ x, y }));
    } catch {}
  };
  const read = (name: string): FarmScrollPosition | undefined => {
    try {
      const saved = sessionStorage.getItem(FARM_SCROLL_PREFIX + name);
      return saved ? (JSON.parse(saved) as FarmScrollPosition) : undefined;
    } catch {
      return undefined;
    }
  };
  const saveElements = () => {
    if (memory.waiting) return;
    for (const [key, { scrollLeft, scrollTop }] of elements) {
      write(`${shown}:${key}`, scrollLeft, scrollTop);
    }
  };
  const restore = (element: HTMLElement, key: string) => {
    const saved = read(`${shown}:${key}`);
    if (!saved) return;
    element.scrollLeft = saved.x;
    element.scrollTop = saved.y;
  };
  const memory: FarmScrollMemory = {
    waiting: false,
    move({ save = true } = {}) {
      if (save && !memory.waiting) {
        write(shown, window.scrollX, window.scrollY);
        saveElements();
      }
      shown = readEntryKey();
      return read(shown);
    },
    isShown() {
      return window.history.state?.[FARM_HISTORY_KEY] === shown;
    },
    register(key, element) {
      // The browser brings back the window's position after a reload, but no element's.
      if (elements.size === 0) window.addEventListener("pagehide", saveElements);
      elements.set(key, element);
      restore(element, key);
      return () => {
        if (elements.get(key) !== element) return;
        elements.delete(key);
        if (elements.size === 0) window.removeEventListener("pagehide", saveElements);
      };
    },
    restoreElements() {
      elements.forEach(restore);
    },
  };
  return memory;
}

/** @internal Scrolls to where a page starts: the element its URL's hash names, or the top. */
export function scrollToFarmPageStart(): void {
  scrollToFarmHash(window.location.hash, true);
}
