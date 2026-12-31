/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { getFarmRoutedHref } from "../client/link-navigation";
import { getFarmPrefetchHref } from "../client/link-prefetch";
import {
  generateFarmClientRouteTableRuntime,
  generateUniversalRouterStateRuntime,
  splitFarmClientEntry,
} from "../nitro/universal-build";
import { createFarmRouter } from "../router";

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
    handlePopState: vi.fn(),
  };
  // The router module installs itself as the global when it runs.
  const load = vi.fn(async () => {
    (window as any).__FARM_SPA_ROUTER__ = realRouter;
    return { spaRouter: realRouter };
  });
  // Clean up only the entry's listeners. jsdom also registers its own to track :hover.
  const entryDocument = {
    addEventListener(
      type: string,
      listener: EventListener,
      options: AddEventListenerOptions | boolean,
    ) {
      document.addEventListener(type, listener, options);
      onTestFinished(() => document.removeEventListener(type, listener, options));
    },
    removeEventListener: document.removeEventListener.bind(document),
    querySelector: document.querySelector.bind(document),
    querySelectorAll: document.querySelectorAll.bind(document),
  };
  vi.stubGlobal("__FARM_CLIENT_ROUTES__", {
    path: location.pathname,
    routes: [],
    params: {},
    layouts: [],
  });
  const table = generateFarmClientRouteTableRuntime({
    table: true,
    docs: false,
    lazyMatcher: true,
    streamNavigations: true,
  });
  const { entry } = splitFarmClientEntry(
    [table, generateUniversalRouterStateRuntime(true), "/*farm-router-stub*/", ""].join("\n"),
  );
  const code = entry
    .replace('import("./farm-client-router")', "__load()")
    .replace('import("./farm-client-routes")', "__loadTable()")
    .replace(/\nexport \{[^}]*\};\n$/, "\n");
  const prefetchRouteTable = vi.fn(async () => ({ default: [], createFarmRouter }));
  const keepPageScroll = vi.fn((_isWaiting: () => boolean) => {});
  const standIn = new Function(
    "document",
    "__load",
    "__loadTable",
    "getFarmRoutePathname",
    "getFarmRoutedHref",
    "getFarmPrefetchHref",
    "keepFarmPageScroll",
    `${code}\nreturn spaRouter;`,
  )(
    entryDocument,
    load,
    prefetchRouteTable,
    (path: string) => path,
    getFarmRoutedHref,
    getFarmPrefetchHref,
    keepPageScroll,
  );
  return { standIn, realRouter, load, observers, prefetchRouteTable, keepPageScroll };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete (window as any).__FARM_SPA_ROUTER__;
});

describe("the lazy router stand-in", () => {
  it.each(["pointerover", "touchstart", "mouseover", "pointerdown", "focusin"])(
    "keeps %s available for the first routed link after native links",
    (type) => {
      const { load, prefetchRouteTable } = createStandIn();
      const link = document.createElement("a");
      const child = link.appendChild(document.createElement("span"));
      document.body.append(link);
      const signal = () => child.dispatchEvent(new Event(type, { bubbles: true }));
      signal();
      for (const href of [
        "",
        "#here",
        "//example.org/",
        "mailto:a@example.org",
        "custom2app:open",
        "https://example.org/",
        location.origin + "/same",
      ]) {
        link.setAttribute("href", href);
        signal();
      }
      link.href = "/download";
      link.download = "";
      signal();
      link.removeAttribute("download");
      link.target = "preview";
      signal();
      link.target = "_blank";
      signal();
      const base = document.createElement("base");
      base.target = "preview";
      document.head.append(base);
      try {
        link.target = "";
        signal();
        link.removeAttribute("target");
        signal();
        expect(load).not.toHaveBeenCalled();
        expect(prefetchRouteTable).not.toHaveBeenCalled();

        link.target = "_self";
        link.href = type === "focusin" ? "?tab=2#here" : "next#here";
        signal();
        expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
        if (type === "pointerover" || type === "touchstart") {
          expect(load).not.toHaveBeenCalled();
          child.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        }
        expect(load).toHaveBeenCalledTimes(1);
        expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
      } finally {
        base.remove();
      }
    },
  );

  it("waits for the docs client to release the page before warming a link", () => {
    const { load, prefetchRouteTable } = createStandIn();
    const link = document.createElement("a");
    link.href = "/next";
    document.body.append(link);
    document.documentElement.dataset.farmDocsRuntime = "true";
    try {
      link.dispatchEvent(new Event("pointerdown"));
      expect(load).not.toHaveBeenCalled();
      expect(prefetchRouteTable).not.toHaveBeenCalled();
    } finally {
      delete document.documentElement.dataset.farmDocsRuntime;
    }
    link.dispatchEvent(new Event("pointerdown"));
    expect(load).toHaveBeenCalledTimes(1);
    expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
  });

  it("ignores a download focused before the entry ran and warms on the next focus", () => {
    document.body.innerHTML = '<a href="/file" download="file">Get</a><a href="/next">Next</a>';
    const [file, next] = document.links;
    file!.focus();
    const { load, prefetchRouteTable } = createStandIn();
    expect(load).not.toHaveBeenCalled();
    expect(prefetchRouteTable).not.toHaveBeenCalled();
    next!.focus();
    expect(load).toHaveBeenCalledTimes(1);
    expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
  });

  it("finds the focused link when a native link earlier in the document is hovered", () => {
    document.body.innerHTML = '<a href="#here">Here</a><a href="/next">Next</a>';
    const [fragment, next] = document.links;
    // jsdom starts tracking hover when the selector is first used.
    expect(fragment!.matches(":hover")).toBe(false);
    fragment!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    next!.focus();
    expect(fragment!.matches(":hover")).toBe(true);
    const { load, prefetchRouteTable } = createStandIn();
    expect(load).toHaveBeenCalledTimes(1);
    expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
  });

  it("releases both listeners on a routed press and retries failed imports on demand", async () => {
    const { standIn, load, prefetchRouteTable, realRouter } = createStandIn();
    load.mockRejectedValueOnce(new Error("router unavailable"));
    prefetchRouteTable.mockRejectedValueOnce(new Error("table unavailable"));
    const link = document.createElement("a");
    link.href = "/next";
    document.body.append(link);
    link.dispatchEvent(new Event("pointerdown"));
    await expect(standIn.prefetch("/next")).rejects.toThrow("router unavailable");

    link.dispatchEvent(new Event("pointerdown"));
    expect(load).toHaveBeenCalledTimes(1);
    expect(prefetchRouteTable).toHaveBeenCalledTimes(1);
    await standIn.prefetch("/next");
    expect(load).toHaveBeenCalledTimes(2);
    expect(prefetchRouteTable).toHaveBeenCalledTimes(2);
    expect(realRouter.prefetch).toHaveBeenCalledWith("/next");
  });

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

  it("keeps only live listeners through a failed load and returns their cleanup", async () => {
    const { standIn, realRouter, load } = createStandIn();
    const cleanup = vi.fn();
    const subscribeNavigation = vi.fn(() => cleanup);
    Object.assign(realRouter, { subscribeNavigation });
    const listen = vi.fn();
    standIn.subscribeNavigation(vi.fn())();
    const stop = standIn.subscribeNavigation(listen);
    expect(load).not.toHaveBeenCalled();
    load.mockRejectedValueOnce(new Error("router unavailable"));
    await expect(standIn.prefetch("/control")).rejects.toThrow("router unavailable");
    expect(subscribeNavigation).not.toHaveBeenCalled();
    await standIn.prefetch("/control");
    expect(subscribeNavigation).toHaveBeenCalledExactlyOnceWith(listen);
    expect(subscribeNavigation.mock.contexts[0]).toBe(realRouter);
    stop();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(standIn.subscribeNavigation(listen)).toBe(cleanup);
  });

  it("tells a router that Back or Forward loads which page is still on screen", async () => {
    const entry = { __farmHistoryKey: "shown" };
    history.replaceState(entry, "", "/shown?tab=1");
    onTestFinished(() => history.replaceState(null, "", "/"));
    const { standIn, realRouter, keepPageScroll } = createStandIn();
    // The browser has changed the address by the time the event fires.
    history.replaceState(null, "", "/previous");
    const event = new PopStateEvent("popstate");
    const handled = standIn.handlePopState(event);
    // It scrolls for the new entry right after, while the router is yet to load.
    expect(keepPageScroll).toHaveBeenCalledOnce();
    expect(keepPageScroll.mock.calls[0][0]()).toBe(true);
    await handled;
    expect(realRouter.handlePopState.mock.calls).toEqual([
      [event, { path: "/shown?tab=1", state: entry }],
    ]);

    // The loaded router tracks the page itself.
    await standIn.handlePopState(event);
    expect(realRouter.handlePopState).toHaveBeenLastCalledWith(event);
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

  // `useQueryState()` calls the router's `writeURLSearch` with the global router as `this`.
  it("lets a method of the loaded router set the path it is on", async () => {
    const { standIn, realRouter } = createStandIn();
    const writeURLSearch = vi.fn(function (this: { currentPath: string }, path: string) {
      this.currentPath = path;
    });
    Object.assign(realRouter, { writeURLSearch });
    expect(standIn.writeURLSearch).toBeUndefined();
    await standIn.prefetch("/next");
    standIn.writeURLSearch("/loaded?q=wheat");
    expect(realRouter.currentPath).toBe("/loaded?q=wheat");
    expect(standIn.currentPath).toBe("/loaded?q=wheat");
  });

  it("ignores an ineligible Link before loading and rechecks the marker during handoff", async () => {
    const { standIn, realRouter, load, observers } = createStandIn();
    const link = document.createElement("a");
    link.href = "/report";
    link.setAttribute("data-farm-link", "");
    document.body.append(link);
    standIn.observeForPrefetch(link);
    const intersect = () =>
      observers[0]!.callback(
        [{ isIntersecting: true, target: link }] as IntersectionObserverEntry[],
        {} as IntersectionObserver,
      );
    link.setAttribute("data-farm-prefetch", "intent");
    intersect();
    expect(load).not.toHaveBeenCalled();
    link.setAttribute("data-farm-prefetch", "viewport");
    intersect();
    expect(load).toHaveBeenCalledOnce();
    link.removeAttribute("data-farm-link");
    await standIn.prefetch("/control");
    expect(realRouter.observeForPrefetch).not.toHaveBeenCalled();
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
    observers[0]!.callback(
      [{ isIntersecting: true, target: link }] as IntersectionObserverEntry[],
      {} as IntersectionObserver,
    );
    expect(load).not.toHaveBeenCalled();
  });
});
