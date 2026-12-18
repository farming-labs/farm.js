/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { Link, type LinkProps } from "../client/link";
import { installFarmLinkPrefetch } from "../client/link-prefetch";

type Router = {
  prefetch: ReturnType<typeof vi.fn>;
  observeForPrefetch: ReturnType<typeof vi.fn>;
  unobserveForPrefetch: ReturnType<typeof vi.fn>;
};

let router: Router;
let uninstall: (() => void) | undefined;

function createRouter(): Router {
  return {
    prefetch: vi.fn().mockResolvedValue(undefined),
    observeForPrefetch: vi.fn(),
    unobserveForPrefetch: vi.fn(),
  };
}

/** Server HTML for a `Link`, as a page that never hydrates ships it. */
function serverLink(props: Partial<LinkProps> = {}): string {
  return renderToString(
    createElement(Link, { href: "/about", ...props } as LinkProps, "About") as ReactElement,
  );
}

function mountServerHtml(html: string): HTMLAnchorElement {
  document.body.innerHTML = `<main>${html}</main>`;
  return document.querySelector("a")!;
}

function hover(anchor: Element, from: Element | null = document.body) {
  anchor.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: from }));
}

function leave(anchor: Element, to: Element | null = document.body) {
  anchor.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: to }));
}

/** Lets MutationObserver records reach the installed observer. */
async function flushMutations() {
  await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  router = createRouter();
  (window as any).__FARM_SPA_ROUTER__ = router;
});

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  vi.useRealTimers();
  document.body.innerHTML = "";
  delete (window as any).__FARM_SPA_ROUTER__;
});

describe("Link prefetch on a page that does not hydrate", () => {
  it("checks the current path and query when render and delayed intent prefetch run", () => {
    const initial = location.href;
    try {
      history.replaceState(null, "", "/app/docs?tab=one#old");
      const link = mountServerHtml(
        '<a data-farm-link data-farm-prefetch="render" href="./docs?tab=one">Here</a>' +
          '<a data-farm-link data-farm-prefetch="render" href="?tab=two">Other</a>' +
          '<a data-farm-link data-farm-prefetch="render" href="/app/docs/?tab=one">Slash</a>',
      );
      uninstall = installFarmLinkPrefetch();
      expect(router.prefetch.mock.calls).toEqual([["?tab=two"], ["/app/docs/?tab=one"]]);

      link.removeAttribute("data-farm-prefetch");
      router.prefetch.mockClear();
      hover(link);
      vi.advanceTimersByTime(50);
      expect(router.prefetch).not.toHaveBeenCalled();
      hover(link);
      history.replaceState(null, "", "/app/docs?tab=two");
      vi.advanceTimersByTime(50);
      expect(router.prefetch).toHaveBeenCalledExactlyOnceWith("./docs?tab=one");
    } finally {
      history.replaceState(null, "", initial);
    }
  });

  it("leaves fragment-only anchors out of the viewport queue", () => {
    mountServerHtml(
      '<a data-farm-link href="#top">Top</a><a data-farm-link href="#">Start</a>' +
        '<a data-farm-link href="/other#top">Other</a>',
    );
    uninstall = installFarmLinkPrefetch();
    expect(router.observeForPrefetch).toHaveBeenCalledExactlyOnceWith(document.links[2]);
  });

  it("honors focus that loaded the router, with the declared delay", () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent", prefetchDelay: 120 }));
    anchor.focus();
    uninstall = installFarmLinkPrefetch();

    vi.advanceTimersByTime(119);
    expect(router.prefetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(router.prefetch).toHaveBeenCalledExactlyOnceWith("/about");
    expect(router.observeForPrefetch).not.toHaveBeenCalled();
  });

  it("cancels the initial intent when focus leaves during the delay", () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    anchor.focus();
    uninstall = installFarmLinkPrefetch();
    anchor.blur();
    vi.runAllTimers();
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it.each([
    { prefetch: false },
    { prefetch: "viewport" },
    { target: "_blank", prefetch: "intent" },
    { download: "", prefetch: "intent" },
    { href: "https://example.com/", prefetch: "intent" },
  ] as const)("does not turn initial focus on %o into intent", (props) => {
    mountServerHtml(serverLink(props)).focus();
    uninstall = installFarmLinkPrefetch();
    vi.runAllTimers();
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it.each([
    { download: "" },
    { download: "guide.pdf" },
    { target: "_blank" },
    { target: "report" },
    { target: "_parent" },
    { target: "_top" },
  ])("leaves %j to the browser in every prefetch mode", (props) => {
    const anchor = mountServerHtml(
      serverLink(props) +
        serverLink({ ...props, prefetch: "viewport" }) +
        serverLink({ ...props, prefetch: "render" }),
    );
    uninstall = installFarmLinkPrefetch();
    hover(anchor);
    vi.advanceTimersByTime(50);
    expect(router.observeForPrefetch).not.toHaveBeenCalled();
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it("inherits the first base target unless the Link overrides it", () => {
    mountServerHtml(
      '<base href="/"><base target="_blank"><base target="_self">' +
        serverLink() +
        serverLink({ target: "", prefetch: "render" }) +
        serverLink({ href: "/here", target: "_self" }),
    );
    uninstall = installFarmLinkPrefetch();
    for (const anchor of document.links) hover(anchor);
    vi.advanceTimersByTime(50);
    expect(router.observeForPrefetch).toHaveBeenCalledTimes(1);
    expect(router.observeForPrefetch).toHaveBeenCalledWith(document.links[2]);
    expect(router.prefetch.mock.calls).toEqual([["/here"]]);
  });

  it("rechecks the live target when the intent delay expires", () => {
    const link = mountServerHtml(serverLink({ prefetch: "intent" }));
    uninstall = installFarmLinkPrefetch();
    hover(link);
    link.target = "_blank";
    vi.advanceTimersByTime(50);
    expect(router.prefetch).not.toHaveBeenCalled();
    link.target = "_self";
    hover(link);
    vi.advanceTimersByTime(50);
    expect(router.prefetch).toHaveBeenCalledWith("/about");
  });

  it("prefetches a default Link on hover after Link's 50ms delay", () => {
    const anchor = mountServerHtml(serverLink());
    uninstall = installFarmLinkPrefetch();

    hover(anchor);
    vi.advanceTimersByTime(49);
    expect(router.prefetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(router.prefetch).toHaveBeenCalledTimes(1);
    expect(router.prefetch).toHaveBeenCalledWith("/about");
  });

  it("watches a default Link for the viewport through the router", () => {
    const anchor = mountServerHtml(serverLink());
    uninstall = installFarmLinkPrefetch();

    expect(router.observeForPrefetch).toHaveBeenCalledTimes(1);
    expect(router.observeForPrefetch).toHaveBeenCalledWith(anchor);
  });

  it.each([
    ["intent", { hover: true, viewport: false, render: false }],
    ["hover", { hover: true, viewport: false, render: false }],
    ["viewport", { hover: false, viewport: true, render: false }],
    ["render", { hover: false, viewport: false, render: true }],
    ["none", { hover: false, viewport: false, render: false }],
    [false, { hover: false, viewport: false, render: false }],
  ] as const)("follows prefetch=%s as Link does", (prefetch, expected) => {
    const anchor = mountServerHtml(serverLink({ prefetch } as Partial<LinkProps>));
    uninstall = installFarmLinkPrefetch();

    expect(router.prefetch).toHaveBeenCalledTimes(expected.render ? 1 : 0);
    expect(router.observeForPrefetch).toHaveBeenCalledTimes(expected.viewport ? 1 : 0);
    router.prefetch.mockClear();
    hover(anchor);
    vi.advanceTimersByTime(50);
    expect(router.prefetch).toHaveBeenCalledTimes(expected.hover ? 1 : 0);
  });

  it("waits for the Link's own prefetchDelay", () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent", prefetchDelay: 200 }));
    uninstall = installFarmLinkPrefetch();

    hover(anchor);
    vi.advanceTimersByTime(199);
    expect(router.prefetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(router.prefetch).toHaveBeenCalledTimes(1);
  });

  it("prefetches on focus and touch, as Link does", () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    uninstall = installFarmLinkPrefetch();

    anchor.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    vi.advanceTimersByTime(50);
    expect(router.prefetch).toHaveBeenCalledTimes(1);

    anchor.dispatchEvent(new Event("touchstart", { bubbles: true }));
    vi.advanceTimersByTime(50);
    expect(router.prefetch).toHaveBeenCalledTimes(2);
  });

  it("cancels when the pointer or focus leaves before the delay", () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    uninstall = installFarmLinkPrefetch();

    hover(anchor);
    leave(anchor);
    anchor.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    anchor.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    vi.advanceTimersByTime(100);
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it("keeps the pending prefetch while the pointer moves inside the link", () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    anchor.innerHTML = "<span>About</span>";
    const child = anchor.querySelector("span")!;
    uninstall = installFarmLinkPrefetch();

    hover(anchor);
    vi.advanceTimersByTime(25);
    leave(anchor, child);
    hover(child, anchor);
    vi.advanceTimersByTime(25);
    expect(router.prefetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["href", "/replacement"],
    ["href", "https://example.com/"],
    ["href", null],
    ["data-farm-link", null],
    ["data-farm-prefetch", "none"],
    ["data-farm-prefetch", "viewport"],
    ["data-farm-prefetch", "render"],
  ] as const)("drops pending intent when %s becomes %s", (attribute, value) => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent", prefetchDelay: 0 }));
    uninstall = installFarmLinkPrefetch();
    hover(anchor);
    if (value === null) anchor.removeAttribute(attribute);
    else anchor.setAttribute(attribute, value);
    vi.runAllTimers();
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it.each(["href", "data-farm-link"])("still cancels on leave while %s is absent", (name) => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    const original = anchor.getAttribute(name)!;
    uninstall = installFarmLinkPrefetch();
    hover(anchor);
    anchor.removeAttribute(name);
    leave(anchor);
    anchor.setAttribute(name, original);
    vi.runAllTimers();
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it("gives a new destination its own delay without restarting it for repeated intent", () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    uninstall = installFarmLinkPrefetch();
    hover(anchor);
    vi.advanceTimersByTime(25);
    anchor.setAttribute("href", "/replacement");
    anchor.focus();
    vi.advanceTimersByTime(24);
    hover(anchor);
    vi.advanceTimersByTime(25);
    expect(router.prefetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(router.prefetch).toHaveBeenCalledExactlyOnceWith("/replacement");
  });

  it("drops a detached link even before the mutation observer runs", () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    uninstall = installFarmLinkPrefetch();
    anchor.dispatchEvent(new Event("touchstart", { bubbles: true }));
    anchor.remove();
    vi.runAllTimers();
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it("cancels a removed subtree's timer and accepts fresh intent after reinsertion", async () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    const parent = anchor.parentElement!;
    uninstall = installFarmLinkPrefetch();
    hover(anchor);
    parent.remove();
    await flushMutations();
    expect(vi.getTimerCount()).toBe(0);

    document.body.append(parent);
    await flushMutations();
    vi.runAllTimers();
    expect(router.prefetch).not.toHaveBeenCalled();
    hover(anchor);
    vi.advanceTimersByTime(50);
    expect(router.prefetch).toHaveBeenCalledExactlyOnceWith("/about");
  });

  it("keeps the original delay on a move within the document", async () => {
    const anchor = mountServerHtml(serverLink());
    uninstall = installFarmLinkPrefetch();
    hover(anchor);
    vi.advanceTimersByTime(25);
    document.body.append(anchor);
    await flushMutations();
    vi.advanceTimersByTime(25);
    expect(router.prefetch).toHaveBeenCalledExactlyOnceWith("/about");
  });

  it("does not send the old router a link adopted by another document", async () => {
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    uninstall = installFarmLinkPrefetch();
    hover(anchor);
    document.implementation.createHTMLDocument().body.append(anchor);
    await flushMutations();
    vi.runAllTimers();
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it("picks up links a client navigation adds, and hands back the ones it removes", async () => {
    mountServerHtml("<p>Home</p>");
    uninstall = installFarmLinkPrefetch();

    const main = document.querySelector("main")!;
    main.innerHTML =
      serverLink({ href: "/users/1" }) + serverLink({ href: "/pricing", prefetch: "render" });
    await flushMutations();
    const watched = main.querySelector('a[href="/users/1"]');
    expect(router.observeForPrefetch).toHaveBeenCalledWith(watched);
    expect(router.prefetch).toHaveBeenCalledWith("/pricing");

    main.innerHTML = "<p>Next page</p>";
    await flushMutations();
    expect(router.unobserveForPrefetch).toHaveBeenCalledWith(watched);
  });

  it("leaves a moved link watched", async () => {
    const anchor = mountServerHtml(serverLink());
    uninstall = installFarmLinkPrefetch();

    document.body.append(anchor);
    await flushMutations();
    expect(router.unobserveForPrefetch).not.toHaveBeenCalled();
  });

  it("hands back only the watched links that left the document", async () => {
    mountServerHtml(
      `<nav>${serverLink({ href: "/kept" })}</nav><aside>${serverLink({ href: "/gone" })}</aside>`,
    );
    uninstall = installFarmLinkPrefetch();
    const gone = document.querySelector('a[href="/gone"]')!;

    document.querySelector("aside")!.remove();
    document.body.append(document.createElement("footer"));
    await flushMutations();
    expect(router.unobserveForPrefetch).toHaveBeenCalledTimes(1);
    expect(router.unobserveForPrefetch).toHaveBeenCalledWith(gone);
  });

  it("does not search added or removed content that holds no Link", async () => {
    mountServerHtml(serverLink());
    uninstall = installFarmLinkPrefetch();
    const table = document.createElement("tbody");
    document.body.append(table);
    await flushMutations();

    const search = vi.spyOn(Element.prototype, "querySelectorAll");
    try {
      // A client-rendered table, as React builds and clears one: many rows, none with a Link.
      for (let index = 0; index < 50; index++) {
        const row = document.createElement("tr");
        row.innerHTML = `<td>${index}</td><td><a class="label">Row ${index}</a></td>`;
        table.append(row);
      }
      await flushMutations();
      table.textContent = "";
      await flushMutations();
      expect(search).not.toHaveBeenCalled();
    } finally {
      search.mockRestore();
    }
    expect(router.observeForPrefetch).toHaveBeenCalledTimes(1);
    expect(router.unobserveForPrefetch).not.toHaveBeenCalled();
  });

  it("tracks a page with more Links than a call takes arguments", () => {
    const anchor = mountServerHtml(serverLink());
    // Stands in for a page of 500,000 Links: spreading that many into one call throws.
    const links = Array.from({ length: 500_000 }, () => anchor);
    const query = vi
      .spyOn(document.documentElement, "querySelectorAll")
      .mockReturnValue(links as never);

    try {
      expect(() => {
        uninstall = installFarmLinkPrefetch();
      }).not.toThrow();
      expect(router.observeForPrefetch).toHaveBeenCalledWith(anchor);
    } finally {
      query.mockRestore();
    }
  });

  it("skips absolute URLs and anchors Link did not render", () => {
    document.body.innerHTML = `${serverLink({ href: "https://example.com/" as "/about" })}<a href="/plain">Plain</a>`;
    uninstall = installFarmLinkPrefetch();

    for (const anchor of document.querySelectorAll("a")) hover(anchor);
    vi.advanceTimersByTime(50);
    expect(router.prefetch).not.toHaveBeenCalled();
    expect(router.observeForPrefetch).not.toHaveBeenCalled();
  });

  it("does nothing without a router that prefetches", () => {
    (window as any).__FARM_SPA_ROUTER__ = { navigate: vi.fn() };
    const anchor = mountServerHtml(serverLink({ prefetch: "render" }));
    uninstall = installFarmLinkPrefetch();

    hover(anchor);
    expect(() => vi.advanceTimersByTime(50)).not.toThrow();
  });

  it("uses the router installed when the prefetch runs", () => {
    delete (window as any).__FARM_SPA_ROUTER__;
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    uninstall = installFarmLinkPrefetch();

    hover(anchor);
    (window as any).__FARM_SPA_ROUTER__ = router;
    vi.advanceTimersByTime(50);
    expect(router.prefetch).toHaveBeenCalledWith("/about");
  });

  it("ignores a prefetch that throws or rejects", async () => {
    router.prefetch.mockImplementationOnce(() => {
      throw new Error("offline");
    });
    router.prefetch.mockRejectedValueOnce(new Error("offline"));
    const anchor = mountServerHtml(serverLink({ prefetch: "intent" }));
    uninstall = installFarmLinkPrefetch();

    hover(anchor);
    expect(() => vi.advanceTimersByTime(50)).not.toThrow();
    leave(anchor);
    hover(anchor);
    vi.advanceTimersByTime(50);
    await Promise.resolve();
    expect(router.prefetch).toHaveBeenCalledTimes(2);
  });

  it("removes its listeners, timers and watches when uninstalled", async () => {
    const anchor = mountServerHtml(serverLink());
    const stop = installFarmLinkPrefetch();

    hover(anchor);
    stop();
    vi.advanceTimersByTime(50);
    expect(router.prefetch).not.toHaveBeenCalled();
    expect(router.unobserveForPrefetch).toHaveBeenCalledWith(anchor);

    hover(anchor);
    vi.advanceTimersByTime(50);
    document.body.innerHTML = serverLink({ href: "/later" });
    await flushMutations();
    expect(router.prefetch).not.toHaveBeenCalled();
    expect(router.observeForPrefetch).toHaveBeenCalledTimes(1);
  });
});
