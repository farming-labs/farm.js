/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeFarmURLSearchHistory } from "../client/history-sync";
import {
  generateUniversalRouterCoreProperties,
  generateUniversalRouterStateRuntime,
  splitFarmClientEntry,
} from "../nitro/universal-build";

type Observer = { callback: IntersectionObserverCallback; observed: Element[] };

function createStandIn() {
  const observers: Observer[] = [];
  class FakeIntersectionObserver {
    record: Observer;
    constructor(callback: IntersectionObserverCallback) {
      this.record = { callback, observed: [] };
      observers.push(this.record);
    }
    observe(element: Element) {
      this.record.observed.push(element);
    }
    unobserve(element: Element) {
      this.record.observed = this.record.observed.filter((item) => item !== element);
    }
    disconnect() {
      this.record.observed = [];
    }
  }
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);

  const realRouter = {
    currentPath: "/loaded",
    fetchPage: vi.fn(async () => "html"),
    prefetch: vi.fn(async () => {}),
    observeForPrefetch: vi.fn(),
    // Like the router's own, it records the page through the object it is called on.
    writeURLSearch(this: { currentPath: string }, _action: string, href: string) {
      this.currentPath = href;
    },
  };
  // The router module installs itself as the global when it runs.
  const load = vi.fn(async () => {
    (window as any).__FARM_SPA_ROUTER__ = realRouter;
    return { spaRouter: realRouter };
  });
  const { entry } = splitFarmClientEntry("/*farm-router-stub*/\n");
  const code = entry
    .replace('import("./farm-client-router")', "__load()")
    .replace(/\nexport \{[^}]*\};\n$/, "\n");
  // The entry's route table loader (generateFarmClientRouteTableRuntime).
  const prefetchRouteTable = vi.fn();
  const standIn = new Function(
    "__load",
    "IDLE_NAVIGATION_STATE",
    "hasAbsoluteNavigationHref",
    "prefetchFarmClientRouteTable",
    // The entry is a module, so its code is strict.
    `"use strict";\n${code}\nreturn spaRouter;`,
  )(load, {}, () => false, prefetchRouteTable);
  return { standIn, realRouter, load, observers, prefetchRouteTable };
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as any).__FARM_SPA_ROUTER__;
});

describe("the lazy router stand-in", () => {
  it("fetches the client route table with the router, once", async () => {
    const { standIn, load, prefetchRouteTable } = createStandIn();
    expect(prefetchRouteTable).not.toHaveBeenCalled();
    await Promise.all([standIn.prefetch("/a"), standIn.prefetch("/b")]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
  });

  it("stays the global router after the router loads, keeping wrapped methods", async () => {
    const { standIn, realRouter } = createStandIn();
    expect((window as any).__FARM_SPA_ROUTER__).toBe(standIn);
    expect(standIn.currentPath).toBe(window.location.pathname + window.location.search);

    const calls: string[] = [];
    const original = standIn.prefetch.bind(standIn);
    standIn.prefetch = (href: string) => {
      calls.push(href);
      return original(href);
    };
    await (window as any).__FARM_SPA_ROUTER__.prefetch("/a");

    expect((window as any).__FARM_SPA_ROUTER__).toBe(standIn);
    expect(standIn.currentPath).toBe("/loaded");
    await (window as any).__FARM_SPA_ROUTER__.prefetch("/b");
    expect(calls).toEqual(["/a", "/b"]);
    expect(realRouter.prefetch).toHaveBeenCalledWith("/b");
  });

  it("reads and writes the router's own members through the stand-in once it loads", async () => {
    const { standIn, realRouter } = createStandIn();
    expect("fetchPage" in standIn).toBe(false);
    await standIn.prefetch("/a");

    expect("fetchPage" in standIn).toBe(true);
    expect(standIn.fetchPage).toBe(realRouter.fetchPage);
    const wrapped = vi.fn();
    standIn.fetchPage = wrapped;
    expect(realRouter.fetchPage).toBe(wrapped);
  });

  it("loads the router when a watched link nears the viewport, then hands the link over", async () => {
    const { standIn, realRouter, load, observers } = createStandIn();
    const link = document.createElement("a");
    link.href = "/next";
    standIn.observeForPrefetch(link);
    expect(load).not.toHaveBeenCalled();

    const observer = observers[0]!;
    expect(observer.observed).toEqual([link]);
    observer.callback([{ isIntersecting: false, target: link }] as any, {} as any);
    expect(load).not.toHaveBeenCalled();
    observer.callback([{ isIntersecting: true, target: link }] as any, {} as any);
    await vi.waitFor(() => expect(realRouter.observeForPrefetch).toHaveBeenCalledWith(link));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("loads the router at once when the link that loaded the entry is still focused", async () => {
    // The boot script loads the entry on that focus, before the entry listens for it.
    const link = document.createElement("a");
    link.href = "/next";
    document.body.append(link);
    link.focus();
    try {
      const { standIn, load, prefetchRouteTable } = createStandIn();
      expect(load).toHaveBeenCalledTimes(1);
      expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(standIn.currentPath).toBe("/loaded"));
    } finally {
      link.remove();
    }
  });

  it("leaves the router unloaded when no link is focused or under the pointer", () => {
    const button = document.createElement("button");
    const hashLink = document.createElement("a");
    hashLink.setAttribute("href", "#section");
    document.body.append(button, hashLink);
    try {
      button.focus();
      expect(createStandIn().load).not.toHaveBeenCalled();
      hashLink.focus();
      expect(createStandIn().load).not.toHaveBeenCalled();
    } finally {
      button.remove();
      hashLink.remove();
    }
  });

  it("stops watching a link that is unobserved before the router loads", () => {
    const { standIn, load, observers } = createStandIn();
    const link = document.createElement("a");
    link.href = "/next";
    standIn.observeForPrefetch(link);
    standIn.unobserveForPrefetch(link);
    expect(observers[0]!.observed).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });
});

describe("the lazy router stand-in, once the router loads", () => {
  it("records the path a router method writes through it", async () => {
    const { standIn, realRouter, load } = createStandIn();
    await standIn.prefetch("/next");
    expect(load).toHaveBeenCalledTimes(1);
    expect((window as any).__FARM_SPA_ROUTER__).toBe(standIn);
    expect(writeFarmURLSearchHistory("push", "/loaded?q=1")).toBe(true);
    expect(realRouter.currentPath).toBe("/loaded?q=1");
    expect(standIn.currentPath).toBe("/loaded?q=1");
  });
});

describe("the lazy router stand-in, when the router cannot load", () => {
  // The stand-in in front of a router module that fails to load, with a window whose location
  // records what the stand-in asks of it. A classic entry's router core last recorded /start.
  function createFailingStandIn(mode: "islands" | "classic", pathname: string) {
    const location = { pathname, search: "", reload: vi.fn(), assign: vi.fn() };
    const { entry } = splitFarmClientEntry("/*farm-router-stub*/\n", mode);
    const code = entry
      .replace('import("./farm-client-router")', "__load()")
      .replace(/\nexport \{[^}]*\};\n$/, "\n");
    const standIn = new Function(
      "__load",
      "IDLE_NAVIGATION_STATE",
      "hasAbsoluteNavigationHref",
      "prefetchFarmClientRouteTable",
      "farmRouterCore",
      "window",
      `"use strict";\n${code}\nreturn spaRouter;`,
    )(
      () => Promise.reject(new Error("The router chunk is gone.")),
      {},
      () => false,
      vi.fn(),
      { currentPath: "/start" },
      { location },
    );
    return { standIn, location };
  }

  it("loads the page Back or Forward moved to in a classic app", async () => {
    const { standIn, location } = createFailingStandIn("classic", "/previous");
    await standIn.handlePopState({ state: null });
    expect(location.reload).toHaveBeenCalledTimes(1);
  });

  it("keeps the page when Back or Forward stays on it in a classic app", async () => {
    // A fragment or page-state entry of the page on screen.
    const { standIn, location } = createFailingStandIn("classic", "/start");
    await standIn.handlePopState({ state: null });
    expect(location.reload).not.toHaveBeenCalled();
  });

  it("loads the page a navigation asked for", async () => {
    for (const mode of ["islands", "classic"] as const) {
      const { standIn, location } = createFailingStandIn(mode, "/start");
      await standIn.navigate("/next");
      expect(location.assign).toHaveBeenCalledWith("/next");
    }
  });
});

describe("the lazy router stand-in of a classic app", () => {
  function createClassicStandIn() {
    vi.stubGlobal("IntersectionObserver", class {});
    // The page goes idle when a test says so.
    const idle: Array<() => void> = [];
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => idle.push(callback));
    // The entry's router core (farmRouterCore), which the router module builds on.
    const core: Record<string, any> = {
      currentPath: "/booted",
      pushState: vi.fn(),
      replaceState: vi.fn(),
      pendingPrefetches: new Map(),
      prefetch: vi.fn(async () => {}),
      observeForPrefetch: vi.fn(),
      unobserveForPrefetch: vi.fn(),
      clearCache: vi.fn(),
    };
    const navigate = vi.fn(async () => {});
    const load = vi.fn(async () => {
      const router = Object.assign(core, { currentPath: "/loaded", navigate });
      (window as any).__FARM_SPA_ROUTER__ = router;
      return { spaRouter: router };
    });
    const prefetchRouteTable = vi.fn();
    const { entry } = splitFarmClientEntry("/*farm-router-stub*/\n", "classic");
    const code = entry
      .replace('import("./farm-client-router")', "__load()")
      .replace(/\nexport \{[^}]*\};\n$/, "\n");
    const standIn = new Function(
      "__load",
      "IDLE_NAVIGATION_STATE",
      "hasAbsoluteNavigationHref",
      "prefetchFarmClientRouteTable",
      "farmRouterCore",
      `"use strict";\n${code}\nreturn spaRouter;`,
    )(load, {}, () => false, prefetchRouteTable, core);
    const goIdle = () => {
      for (const callback of idle.splice(0)) callback();
    };
    return { standIn, core, load, navigate, goIdle, prefetchRouteTable };
  }

  it("prefetches a page through the router core, without loading the router", async () => {
    const { standIn, core, load } = createClassicStandIn();
    await standIn.prefetch("/a");
    expect(core.prefetch).toHaveBeenCalledWith("/a");
    expect(load).not.toHaveBeenCalled();
  });

  it("watches and releases a link for viewport prefetch without loading the router", () => {
    const { standIn, core, load } = createClassicStandIn();
    const link = document.createElement("a");
    link.href = "/next";
    standIn.observeForPrefetch(link);
    standIn.unobserveForPrefetch(link);
    expect(core.observeForPrefetch).toHaveBeenCalledWith(link);
    expect(core.unobserveForPrefetch).toHaveBeenCalledWith(link);
    expect(load).not.toHaveBeenCalled();
  });

  it("reads and writes the router core's members before the router loads", () => {
    const { standIn, core, load } = createClassicStandIn();
    expect("pendingPrefetches" in standIn).toBe(true);
    expect(standIn.pendingPrefetches).toBe(core.pendingPrefetches);
    standIn.clearCache();
    expect(core.clearCache).toHaveBeenCalledTimes(1);
    const wrapped = vi.fn();
    standIn.fetchPage = wrapped;
    expect(core.fetchPage).toBe(wrapped);
    expect(standIn.currentPath).toBe("/booted");
    standIn.currentPath = "/written";
    expect(core.currentPath).toBe("/written");
    expect(load).not.toHaveBeenCalled();
  });

  it("writes page state through the router core at once, without loading the router", () => {
    const { standIn, core, load } = createClassicStandIn();
    standIn.pushState({ step: 1 }, "/a");
    standIn.replaceState({ step: 2 });
    expect(core.pushState).toHaveBeenCalledWith({ step: 1 }, "/a");
    expect(core.replaceState).toHaveBeenCalledWith({ step: 2 }, undefined);
    expect(load).not.toHaveBeenCalled();
  });

  it("navigates with the router built on the router core once it loads", async () => {
    const { standIn, core, load, navigate } = createClassicStandIn();
    await standIn.navigate("/next");
    expect(load).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/next", undefined);
    expect((window as any).__FARM_SPA_ROUTER__).toBe(standIn);
    expect(standIn.currentPath).toBe("/loaded");
    await standIn.prefetch("/b");
    expect(core.prefetch).toHaveBeenCalledWith("/b");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("loads the router once the loaded page is idle, and leaves the route table to a navigation", async () => {
    const { standIn, load, navigate, goIdle, prefetchRouteTable } = createClassicStandIn();
    expect(load).not.toHaveBeenCalled();
    goIdle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(prefetchRouteTable).not.toHaveBeenCalled();
    await standIn.navigate("/next");
    expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/next", undefined);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("waits for the page to load before it waits for idle", () => {
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("interactive");
    try {
      const { load, goIdle } = createClassicStandIn();
      goIdle();
      expect(load).not.toHaveBeenCalled();
      window.dispatchEvent(new Event("load"));
      goIdle();
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      readyState.mockRestore();
    }
  });
});

describe("the router core of a classic app", () => {
  // The entry's router core as generated and the stand-in in front of it, run as the entry runs
  // them: strict, with the page's history entry recorded at boot.
  function createClassicEntry() {
    vi.stubGlobal("IntersectionObserver", class {});
    const idle: Array<() => void> = [];
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => idle.push(callback));
    window.history.replaceState(null, "", "/start");
    const navigation = { navigate: vi.fn(async () => {}) };
    const load = vi.fn();
    const { entry } = splitFarmClientEntry("/*farm-router-stub*/\n", "classic");
    const stub = entry
      .replace('import("./farm-client-router")', "__load()")
      .replace(/\nexport \{[^}]*\};\n$/, "\n");
    const standIn = new Function(
      "__navigation",
      "__loaded",
      "prefetchFarmClientRouteTable",
      `"use strict";
      ${generateUniversalRouterStateRuntime()}
      const farmRouterCore = {
        ${generateUniversalRouterCoreProperties()}
        prefetchCache: new Map(),
      };
      // The router module: the router core with navigation added.
      function __load() {
        __loaded();
        return Promise.resolve({ spaRouter: Object.assign(farmRouterCore, __navigation) });
      }
      ${stub}
      farmRouterCore.initializeHistory();
      return spaRouter;`,
    )(navigation, load, vi.fn());
    const goIdle = async () => {
      for (const callback of idle.splice(0)) callback();
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      await Promise.resolve();
    };
    return { standIn, load, goIdle };
  }

  const historyIndex = () => window.history.state?.__farmHistoryIndex;

  it("records the page's history entry at boot", () => {
    const { load } = createClassicEntry();
    expect(historyIndex()).toBe(0);
    expect(window.history.state.__farmHistoryKey).toEqual(expect.any(String));
    expect(load).not.toHaveBeenCalled();
  });

  it("writes page state and shallow URL changes in order before the router loads", () => {
    const { standIn, load } = createClassicEntry();
    standIn.pushState({ step: 1 }, "/start?step=1");
    expect(historyIndex()).toBe(1);
    expect(window.history.state.__farmPageState).toEqual({ step: 1 });
    expect(writeFarmURLSearchHistory("push", "/start?step=1&q=shoes")).toBe(true);
    expect(historyIndex()).toBe(2);
    expect(window.history.state.__farmPageState).toEqual({ step: 1 });
    expect(standIn.currentPath).toBe("/start?step=1&q=shoes");
    expect(load).not.toHaveBeenCalled();
  });

  it("keeps writing shallow URL changes once the router loads", async () => {
    const { standIn, goIdle } = createClassicEntry();
    await goIdle();
    expect((window as any).__FARM_SPA_ROUTER__).toBe(standIn);
    expect(writeFarmURLSearchHistory("push", "/start?q=hats")).toBe(true);
    expect(standIn.currentPath).toBe("/start?q=hats");
    expect(historyIndex()).toBe(1);
  });
});
