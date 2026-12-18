/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { SPARouter } from "../client/spa-router";

describe("SPA router viewport prefetch", () => {
  const callbacks: IntersectionObserverCallback[] = [];
  const disconnect = vi.fn();
  const observe = vi.fn();
  const unobserve = vi.fn();

  class MockIntersectionObserver {
    constructor(callback: IntersectionObserverCallback) {
      callbacks.push(callback);
    }
    observe = observe;
    unobserve = unobserve;
    disconnect = disconnect;
  }

  beforeEach(() => {
    callbacks.length = 0;
    disconnect.mockClear();
    observe.mockClear();
    unobserve.mockClear();
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function intersect(target: Element, index = 0) {
    callbacks[index]?.(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  }

  function leave(target: Element) {
    callbacks[0]?.(
      [{ isIntersecting: false, target } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  }

  function intersectMany(targets: Element[], index = 0) {
    callbacks[index]?.(
      targets.map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry),
      {} as IntersectionObserver,
    );
  }

  function watch(router: SPARouter, href: string) {
    const link = document.createElement("a");
    link.href = href;
    link.setAttribute("data-farm-link", "");
    document.body.append(link);
    onTestFinished(() => link.remove());
    router.observeForPrefetch(link);
    return link;
  }

  it("cancels a repurposed link and lets a fresh intersection prefetch its new href", () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    onTestFinished(() => router.destroy());
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    const link = watch(router, "/first");
    link.href = "/second";
    intersect(link);
    vi.advanceTimersByTime(49);
    expect(prefetch).not.toHaveBeenCalled();
    link.href = "/third?view=grid";
    vi.advanceTimersByTime(1);
    expect(prefetch).not.toHaveBeenCalled();
    leave(link);
    intersect(link);
    vi.advanceTimersByTime(49);
    expect(prefetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(prefetch).toHaveBeenCalledExactlyOnceWith("/third?view=grid");
  });

  it.each([
    ["data-farm-link", null],
    ["data-farm-prefetch", "none"],
    ["data-farm-prefetch", "intent"],
    ["data-farm-prefetch", "render"],
    ["href", null],
    ["href", "#section"],
    ["href", "//example.org/"],
    ["href", "https://example.org/"],
    ["target", "_blank"],
  ])("rechecks %s set to %s during the delay", (name, value) => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    onTestFinished(() => router.destroy());
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    const link = watch(router, "/report");
    intersect(link);
    if (value === null) link.removeAttribute(name);
    else link.setAttribute(name, value);
    vi.advanceTimersByTime(50);
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("keeps the other owner's place when queued links diverge", async () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    onTestFinished(() => router.destroy());
    const releases: Array<() => void> = [];
    const prefetch = vi
      .spyOn(router, "prefetch")
      .mockImplementation(() => new Promise<void>((resolve) => releases.push(resolve)));
    const links = ["/a", "/b", "/c", "/d", "/report", "/report", "/later", "/pair"].map((href) =>
      watch(router, href),
    );
    intersectMany(links);
    vi.advanceTimersByTime(50);
    expect(prefetch).toHaveBeenCalledTimes(4);
    links[4].href = "/pair";
    releases[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(prefetch).toHaveBeenCalledTimes(5);
    expect(prefetch).toHaveBeenLastCalledWith("/report");
    releases[1]();
    await vi.advanceTimersByTimeAsync(0);
    expect(prefetch).toHaveBeenLastCalledWith("/later");
    releases[4]();
    await vi.advanceTimersByTimeAsync(0);
    expect(prefetch.mock.calls.flat()).toEqual([
      "/a",
      "/b",
      "/c",
      "/d",
      "/report",
      "/later",
      "/pair",
    ]);
  });

  it("checks the current base target and document membership when a slot opens", async () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    onTestFinished(() => router.destroy());
    const pending = Promise.withResolvers<void>();
    const prefetch = vi.spyOn(router, "prefetch").mockReturnValue(pending.promise);
    const links = ["/a", "/b", "/c", "/d", "/gone", "/new-tab", "/self"].map((href) =>
      watch(router, href),
    );
    intersectMany(links);
    vi.advanceTimersByTime(50);
    links[4].target = "_self";
    links[4].remove();
    const base = document.createElement("base");
    base.target = "_blank";
    document.head.append(base);
    onTestFinished(() => base.remove());
    links[6].target = "_self";
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(prefetch.mock.calls.flat()).toEqual(["/a", "/b", "/c", "/d", "/self"]);
  });

  it("keeps a repurposed link observable when an earlier owner starts the request", async () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    onTestFinished(() => router.destroy());
    const pending = Promise.withResolvers<void>();
    const prefetch = vi.spyOn(router, "prefetch").mockReturnValue(pending.promise);
    const links = ["/a", "/b", "/c", "/d", "/report", "/report", "/off"].map((href) =>
      watch(router, href),
    );
    intersectMany(links);
    vi.advanceTimersByTime(50);
    links[5].href = "/pair";
    links[6].setAttribute("data-farm-prefetch", "none");
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(prefetch.mock.calls.flat()).toEqual(["/a", "/b", "/c", "/d", "/report"]);
    expect(unobserve).not.toHaveBeenCalledWith(links[5]);
    leave(links[5]);
    intersect(links[5]);
    vi.advanceTimersByTime(50);
    expect(prefetch).toHaveBeenLastCalledWith("/pair");
  });

  it("does not restart queued work when a request settles after teardown", async () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const pending = Promise.withResolvers<void>();
    const prefetch = vi.spyOn(router, "prefetch").mockReturnValue(pending.promise);
    const links = ["/a", "/b", "/c", "/d", "/queued"].map((href) => watch(router, href));
    intersectMany(links);
    vi.advanceTimersByTime(50);
    expect(prefetch).toHaveBeenCalledTimes(4);
    router.destroy();
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(prefetch).toHaveBeenCalledTimes(4);
  });

  it("checks the live location after the viewport delay", () => {
    const initial = location.href;
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    try {
      history.replaceState(null, "", "/products?tab=one");
      const links = ["?tab=one", "?tab=two"].map((href) => {
        const link = document.createElement("a");
        link.setAttribute("href", href);
        router.observeForPrefetch(link);
        return link;
      });
      intersectMany(links);
      history.replaceState(null, "", "/products?tab=two#top");
      vi.advanceTimersByTime(50);
      expect(prefetch).toHaveBeenCalledExactlyOnceWith("?tab=one");
    } finally {
      router.destroy();
      history.replaceState(null, "", initial);
    }
  });

  it("prefetches after the viewport delay while the link remains mounted", () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    const link = document.createElement("a");
    link.setAttribute("href", "/products");

    router.observeForPrefetch(link);
    intersect(link);
    vi.advanceTimersByTime(50);

    expect(prefetch).toHaveBeenCalledWith("/products");
    router.destroy();
  });

  it("requires a fresh delay after scrolling past a link and back", () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    const link = document.createElement("a");
    link.href = "/products";
    router.observeForPrefetch(link);
    intersect(link);
    vi.advanceTimersByTime(40);
    leave(link);
    vi.advanceTimersByTime(50);
    expect(prefetch).not.toHaveBeenCalled();

    intersect(link);
    vi.advanceTimersByTime(49);
    expect(prefetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(prefetch).toHaveBeenCalledExactlyOnceWith("/products");
    expect(unobserve).toHaveBeenCalledWith(link);
    router.destroy();
  });

  it("rechecks native links after the viewport delay and allows a later observation", () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    const link = document.createElement("a");
    link.href = "/guide";
    router.observeForPrefetch(link);
    intersect(link);
    link.download = "";
    vi.advanceTimersByTime(50);
    expect(prefetch).not.toHaveBeenCalled();

    link.removeAttribute("download");
    router.observeForPrefetch(link);
    intersect(link);
    vi.advanceTimersByTime(50);
    expect(prefetch).toHaveBeenCalledWith("/guide");
    router.destroy();
  });

  it("cancels a scheduled prefetch when the link is unobserved", () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    const link = document.createElement("a");
    link.setAttribute("href", "/removed");

    router.observeForPrefetch(link);
    intersect(link);
    router.unobserveForPrefetch(link);
    vi.advanceTimersByTime(50);

    expect(prefetch).not.toHaveBeenCalled();
    router.destroy();
  });

  it("ignores an observer callback queued before the link was unobserved", () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    const link = document.createElement("a");
    link.setAttribute("href", "/removed-before-callback");

    router.observeForPrefetch(link);
    router.unobserveForPrefetch(link);
    intersect(link);
    vi.advanceTimersByTime(50);

    expect(prefetch).not.toHaveBeenCalled();
    router.destroy();
  });

  it("disconnects observers and cancels scheduled prefetches on destroy", () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const prefetch = vi.spyOn(router, "prefetch").mockResolvedValue();
    const pending = document.createElement("a");
    pending.setAttribute("href", "/pending");
    const observed = document.createElement("a");
    observed.setAttribute("href", "/observed");

    router.observeForPrefetch(pending);
    intersect(pending);
    router.observeForPrefetch(observed);
    router.destroy();
    vi.advanceTimersByTime(50);

    expect(prefetch).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("shares one observer across every viewport-prefetched link", () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const first = document.createElement("a");
    first.setAttribute("href", "/first");
    const second = document.createElement("a");
    second.setAttribute("href", "/second");

    router.observeForPrefetch(first);
    router.observeForPrefetch(second);

    expect(callbacks).toHaveLength(1);
    expect(observe).toHaveBeenCalledTimes(2);
    router.destroy();
  });

  it("drops an offscreen target while a visible duplicate keeps its place", async () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const releases: Array<() => void> = [];
    const prefetch = vi
      .spyOn(router, "prefetch")
      .mockImplementation(() => new Promise<void>((resolve) => releases.push(resolve)));
    const links = [0, 1, 2, 3, 4, 5, 5].map((id) => {
      const link = document.createElement("a");
      link.href = `/products/${id}`;
      router.observeForPrefetch(link);
      return link;
    });
    intersectMany(links);
    vi.advanceTimersByTime(50);
    leave(links[4]);
    leave(links[5]);
    releases[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(prefetch).toHaveBeenCalledTimes(5);
    expect(prefetch).toHaveBeenLastCalledWith("/products/5");

    intersect(links[4]);
    vi.advanceTimersByTime(50);
    releases[1]();
    await vi.advanceTimersByTimeAsync(0);
    expect(prefetch).toHaveBeenLastCalledWith("/products/4");
    router.destroy();
  });

  it("limits viewport prefetch concurrency and drops an unmounted queued link", async () => {
    const router = new SPARouter({ prefetchTimeout: 50, scrollRestoration: false });
    const releases: Array<() => void> = [];
    const prefetch = vi.spyOn(router, "prefetch").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const links = Array.from({ length: 6 }, (_, index) => {
      const link = document.createElement("a");
      link.setAttribute("href", `/products/${index}`);
      router.observeForPrefetch(link);
      return link;
    });
    const duplicateQueuedLink = document.createElement("a");
    duplicateQueuedLink.setAttribute("href", "/products/5");
    router.observeForPrefetch(duplicateQueuedLink);

    intersectMany([...links, duplicateQueuedLink]);
    vi.advanceTimersByTime(50);
    expect(prefetch).toHaveBeenCalledTimes(4);

    router.unobserveForPrefetch(links[4]);
    releases[0]();
    await Promise.resolve();
    await Promise.resolve();

    expect(prefetch).toHaveBeenCalledTimes(5);
    expect(prefetch).not.toHaveBeenCalledWith("/products/4");
    expect(prefetch).toHaveBeenLastCalledWith("/products/5");
    expect(prefetch.mock.calls.filter(([href]) => href === "/products/5")).toHaveLength(1);
    router.destroy();
  });
});
