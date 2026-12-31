/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it("knows when a popstate stays on the entry it shows", () => {
    const memory = createFarmScrollMemory();
    expect(memory.isShown()).toBe(true);
    // The same URL again, which Back can leave as well.
    history.pushState(null, "", location.href);
    expect(memory.isShown()).toBe(false);
    memory.move();
    expect(memory.isShown()).toBe(true);
  });

  it("saves nothing for an entry whose page is still loading", () => {
    const memory = createFarmScrollMemory();
    const first = history.state;
    scrollAt(900);
    history.pushState(null, "", "/second");
    memory.move();
    // Back to the first entry: the second one's page is on screen until the first one's shows.
    scrollAt(1500);
    history.replaceState(first, "", "/first");
    memory.move();
    memory.waiting = true;
    scrollAt(1600);
    history.pushState(null, "", "/third");
    memory.move();
    memory.waiting = false;
    history.replaceState(first, "", "/first");
    expect(memory.move()).toEqual({ x: 0, y: 900 });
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
    const top = { left: 0, top: 0, behavior: "instant" };
    expect(scrollTo.mock.calls).toEqual([[top], [top]]);
  });
});

describe("the RSC router's scroll memory for elements", () => {
  it("returns a registered element to where each entry left it", () => {
    const memory = createFarmScrollMemory();
    const first = history.state;
    const panel = document.createElement("div");
    const forget = memory.register("panel", panel);
    panel.scrollTop = 700;
    history.pushState(null, "", "/second");
    memory.move();
    // The panel's layout stays on the page: a link leaves it as it is.
    expect(panel.scrollTop).toBe(700);
    panel.scrollTop = 100;
    history.replaceState(first, "", "/first");
    memory.move();
    memory.restoreElements();
    expect(panel.scrollTop).toBe(700);

    // One that comes with the page is put back as it mounts, and one that left is forgotten.
    forget();
    panel.scrollTop = 5;
    memory.restoreElements();
    expect(panel.scrollTop).toBe(5);
    const mounted = document.createElement("div");
    memory.register("panel", mounted);
    expect(mounted.scrollTop).toBe(700);
  });

  it("keeps the position across a reload", () => {
    const panel = document.createElement("div");
    const forget = createFarmScrollMemory().register("panel", panel);
    panel.scrollTop = 300;
    window.dispatchEvent(new Event("pagehide"));
    forget();
    const reloaded = document.createElement("div");
    createFarmScrollMemory().register("panel", reloaded);
    expect(reloaded.scrollTop).toBe(300);
  });
});
