import { notifyHistoryChange } from "./history-sync";
import {
  type FarmInstalledSPARouter,
  IDLE_NAVIGATION_STATE,
  writeFallbackPageState,
} from "./router-runtime";
import type { FarmScrollMemory } from "./scroll-memory";
import type {
  FarmNavigationBlocker,
  FarmNavigationBlockerContext,
  FarmNavigationListener,
} from "./spa-router";

type Action = FarmNavigationBlockerContext["action"];

/** What the RSC client does itself: it writes history and renders the pages. */
export interface FarmRscRouterHost {
  navigate(href: string, action: "push" | "replace", options?: { scroll?: boolean }): Promise<void>;
  refresh(): Promise<void>;
}

/** The part of the Navigation API used here, which TypeScript's DOM types may lack. */
interface EntryHistory extends EventTarget {
  currentEntry: { index: number } | null;
}

/**
 * @internal What `useNavigation`, `useBlocker`, `useScrollRestoration` and the rest of the router
 * hooks work with where the RSC client is the router. It installs itself as
 * `window.__FARM_RSC_ROUTER__`, so those hooks don't load a router of their own.
 */
export interface FarmRscRouter extends FarmInstalledSPARouter {
  /** Whether a blocker keeps the page. `false` at once when nothing blocks. */
  blocks(context: FarmNavigationBlockerContext): false | Promise<boolean>;
  /**
   * The same for Back or Forward, which already changed the address from `from`: a page that is
   * kept gets its address back. That move is one the caller must ignore (`reverted`).
   */
  blocksTraversal(from: string): false | Promise<boolean>;
  /** Whether the current `popstate` only gave a kept page its address back. */
  reverted(): boolean;
  /** A navigation from `from` to the current address started, or its page is on screen. */
  begin(from: string, action: Action): void;
  finish(): void;
}

const currentPath = () => window.location.pathname + window.location.search;

export function installFarmRscRouter(
  host: FarmRscRouterHost,
  scrollMemory: FarmScrollMemory,
): FarmRscRouter {
  let state = IDLE_NAVIGATION_STATE;
  const listeners = new Set<FarmNavigationListener>();
  const setState = (next: typeof state) => {
    state = next;
    for (const listener of listeners) listener(state);
  };

  const blockers = new Map<FarmNavigationBlocker, (() => boolean) | undefined>();
  const { navigation } = window as unknown as { navigation?: EntryHistory };
  // Which entry the last history change left, to go back to.
  let leftIndex: number | undefined;
  let reverting = false;
  const onEntryChange = (event: Event) => {
    leftIndex = (event as Event & { from?: { index: number } }).from?.index;
  };
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    const path = currentPath();
    for (const [blocker, blocksUnload] of blockers) {
      let blocked: unknown = true;
      try {
        blocked = blocksUnload
          ? blocksUnload()
          : blocker({ from: path, to: path, action: "replace" });
        // An answer that isn't there yet comes too late.
        if (blocked instanceof Promise) blocked.catch(() => {});
      } catch {
        // A blocker that fails keeps the page.
      }
      if (!blocked) continue;
      event.preventDefault();
      event.returnValue = "";
      return;
    }
  };

  const blocks: FarmRscRouter["blocks"] = (context) => {
    if (blockers.size === 0) return false;
    return (async () => {
      for (const blocker of blockers.keys()) {
        if (await blocker(context)) return true;
      }
      return false;
    })();
  };

  const router: FarmRscRouter = {
    navigate: (href, options) =>
      host.navigate(href, options?.replace ? "replace" : "push", options),
    refresh: () => host.refresh(),
    // The RSC client has no page cache to fill.
    prefetch: () => Promise.resolve(),
    pushState(pageState, href) {
      writeFallbackPageState("push", pageState, href);
      // The entry it leaves keeps where the page is scrolled now.
      scrollMemory.move();
      notifyHistoryChange("page-state");
    },
    replaceState(pageState, href) {
      writeFallbackPageState("replace", pageState, href);
      notifyHistoryChange("page-state");
    },
    getNavigationState: () => state,
    subscribeNavigation(listener) {
      listeners.add(listener);
      listener(state);
      return () => {
        listeners.delete(listener);
      };
    },
    addBlocker(blocker, blocksUnload) {
      // Only while something blocks: a page with a `beforeunload` listener may load again on Back
      // instead of coming back as it was.
      if (blockers.size === 0) {
        window.addEventListener("beforeunload", onBeforeUnload);
        navigation?.addEventListener("currententrychange", onEntryChange);
      }
      blockers.set(blocker, blocksUnload);
      return () => {
        if (!blockers.delete(blocker) || blockers.size > 0) return;
        window.removeEventListener("beforeunload", onBeforeUnload);
        navigation?.removeEventListener("currententrychange", onEntryChange);
      };
    },
    registerScrollElement: scrollMemory.register,
    blocks,
    blocksTraversal(from) {
      const back = (leftIndex ?? NaN) - (navigation?.currentEntry?.index ?? NaN);
      const blocked = blocks({ from, to: currentPath(), action: "pop" });
      return (
        blocked &&
        blocked.then((kept) => {
          if (!kept) return false;
          if (back) {
            reverting = true;
            window.history.go(back);
          } else {
            // Which entry it was isn't known: a new one gives the page its address back.
            window.history.pushState(null, "", from);
          }
          return true;
        })
      );
    },
    reverted() {
      const wasReverting = reverting;
      reverting = false;
      return wasReverting;
    },
    begin(from, action) {
      const { href, pathname, search, hash } = window.location;
      // A refresh renders the page on screen again.
      if (from !== pathname + search) scrollMemory.waiting = true;
      setState({
        state: "loading",
        pending: true,
        from,
        to: { href, pathname, search, hash },
        action,
        startedAt: Date.now(),
      });
    },
    finish() {
      scrollMemory.waiting = false;
      if (state.pending) setState(IDLE_NAVIGATION_STATE);
    },
  };
  (window as Window & { __FARM_RSC_ROUTER__?: FarmRscRouter }).__FARM_RSC_ROUTER__ = router;
  return router;
}
