/**
 * @vitest-environment jsdom
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyHistoryChange } from "../client/history-sync";
import { useRouter } from "../client/router";
import { createFarmScrollMemory, scrollToFarmPageStart } from "../client/scroll-memory";

function scrollAt(y: number, x = 0) {
  Object.assign(window, { scrollX: x, scrollY: y });
}

beforeEach(() => {
  sessionStorage.clear();
  history.replaceState(null, "", "/first");
  scrollAt(0);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("the RSC router's scroll memory", () => {
  it("returns each entry to where its page was, also after the document loads again", () => {
    const memory = createFarmScrollMemory();
    const first = history.state;
    scrollAt(900, 5);
    history.pushState(null, "", "/second");
    expect(memory.move()).toBeUndefined();
    const second = history.state;
    expect(second.__farmHistoryKey).not.toBe(first.__farmHistoryKey);

    scrollAt(1500);
    history.replaceState(first, "", "/first");
    expect(memory.move()).toEqual({ x: 5, y: 900 });

    // A reload of the first page, then Forward.
    const reloaded = createFarmScrollMemory();
    expect(history.state).toEqual(first);
    scrollAt(40);
    history.replaceState(second, "", "/second");
    expect(reloaded.move()).toEqual({ x: 0, y: 1500 });
  });

  it("keeps an entry's own state, and doesn't save a page the browser already scrolled", () => {
    history.replaceState({ mine: 1 }, "", "/first");
    const memory = createFarmScrollMemory();
    const first = history.state;
    expect(first).toEqual({ mine: 1, __farmHistoryKey: expect.any(String) });
    scrollAt(700);
    history.pushState("a string", "", "/first#part");
    memory.move({ save: false });
    expect(history.state).toBe("a string");
    history.replaceState(first, "", "/first");
    expect(memory.move()).toBeUndefined();
  });

  it("leaves scrolling to the browser without storage", () => {
    const denied = () => {
      throw new DOMException("denied", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
    const memory = createFarmScrollMemory();
    history.pushState(null, "", "/second");
    expect(memory.move()).toBeUndefined();
  });

  it("starts a page at the element its hash names, or at the top", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const target = document.createElement("h2");
    target.id = "é";
    target.scrollIntoView = vi.fn();
    document.body.append(target);
    history.replaceState(null, "", "/first#%C3%A9");
    scrollToFarmPageStart();
    expect(target.scrollIntoView).toHaveBeenCalledOnce();
    expect(scrollTo).not.toHaveBeenCalled();
    for (const url of ["/first#missing", "/first"]) {
      history.replaceState(null, "", url);
      scrollToFarmPageStart();
    }
    expect(scrollTo.mock.calls).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });
});

describe("useRouter without an SPA router", () => {
  it("tells the RSC router whether to scroll, which a query write doesn't", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let router!: ReturnType<typeof useRouter>;
    function Probe() {
      router = useRouter();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    const seen: unknown[] = [];
    const listener = (event: Event) => seen.push((event as { farmScroll?: boolean }).farmScroll);
    window.addEventListener("popstate", listener);
    await act(async () => {
      router.push("/second");
      router.replace("/third", { scroll: false });
      notifyHistoryChange("url-search");
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    window.removeEventListener("popstate", listener);
    act(() => root.unmount());
    vi.unstubAllGlobals();
    expect(seen).toEqual([true, false, undefined]);
  });
});
