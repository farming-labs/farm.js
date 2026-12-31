/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepFarmPageScroll, scrollToFarmHash } from "../client/hash-target";
import { getHashTargetElement } from "../client/spa-router";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("getHashTargetElement", () => {
  it("finds ids that are invalid CSS selectors", () => {
    document.body.innerHTML = `<h2 id="2-installation">Installation</h2><p id="a.b">dots</p>`;

    expect(getHashTargetElement("#2-installation")?.id).toBe("2-installation");
    expect(getHashTargetElement("#a.b")?.id).toBe("a.b");
  });

  it("decodes percent-encoded fragments", () => {
    document.body.innerHTML = `<h2 id="é">accent</h2>`;

    expect(getHashTargetElement("#%C3%A9")?.id).toBe("é");
  });

  it("keeps the raw fragment when percent-encoding is malformed", () => {
    document.body.innerHTML = `<h2 id="100%">raw</h2>`;

    expect(getHashTargetElement("#100%")?.id).toBe("100%");
  });

  it("falls back to anchor names", () => {
    document.body.innerHTML = `<a name="legacy-anchor">old-style</a>`;

    expect(getHashTargetElement("#legacy-anchor")).not.toBeNull();
  });

  it("returns null without throwing when nothing matches", () => {
    expect(getHashTargetElement("#missing")).toBeNull();
    expect(getHashTargetElement("#")).toBeNull();
  });
});

describe("scrollToFarmHash", () => {
  it("scrolls where the browser does for a link to the fragment", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    document.body.innerHTML = `<h2 id="install">Install</h2>`;
    const install = document.getElementById("install")!;
    install.scrollIntoView = vi.fn();

    scrollToFarmHash("#install");
    expect(install.scrollIntoView).toHaveBeenCalledOnce();
    scrollToFarmHash("#missing");
    expect(scrollTo).not.toHaveBeenCalled();
    // The top of the page, unless an element has the name.
    scrollToFarmHash("");
    scrollToFarmHash("#top");
    scrollToFarmHash("#TOP");
    const top = { left: 0, top: 0, behavior: "auto" };
    expect(scrollTo.mock.calls).toEqual([[top], [top], [top]]);
    // A page just opened has no position to keep, or to scroll smoothly from.
    scrollToFarmHash("#missing", true);
    expect(scrollTo).toHaveBeenLastCalledWith({ ...top, behavior: "instant" });
    scrollToFarmHash("#install", true);
    expect(install.scrollIntoView).toHaveBeenLastCalledWith({ behavior: "instant" });
    scrollTo.mockRestore();
  });
});

describe("keepFarmPageScroll", () => {
  it("leaves the page to the browser when no position is saved for the entry", () => {
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
      run(0);
      return 0;
    });
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    window.history.replaceState({ __farmHistoryKey: "entry" }, "", "/kept");
    try {
      keepFarmPageScroll(() => true);
      expect(scrollTo).not.toHaveBeenCalled();

      sessionStorage.setItem("farm-scroll-entry", JSON.stringify({ x: 0, y: 900 }));
      keepFarmPageScroll(() => false);
      expect(scrollTo).not.toHaveBeenCalled();
      keepFarmPageScroll(() => true);
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 0, behavior: "instant" });

      // A browser that blocks storage throws.
      const blocked = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
      keepFarmPageScroll(() => true);
      blocked.mockRestore();
      expect(scrollTo).toHaveBeenCalledOnce();
    } finally {
      sessionStorage.clear();
      frame.mockRestore();
      scrollTo.mockRestore();
    }
  });
});
