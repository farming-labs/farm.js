/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FARM_HISTORY_KEY,
  FARM_SCROLL_PREFIX,
  loadFarmTraversedPage,
} from "../client/early-traversal";
import { loadFarmIslandsBootTraversedPage, startFarmIslandsBoot } from "../client/islands-boot";

interface Entry {
  key: string;
  index: number;
  url: string;
}

const page = (index: number, path: string): Entry => ({
  key: `entry-${index}`,
  index,
  url: new URL(path, location.origin).href,
});

const browser = window as unknown as {
  __FARM_CLIENT_STARTED__?: boolean;
  navigation?: { activation?: { entry: Entry } | null; currentEntry: Entry | null };
};

/** A document that loaded for `loaded` and is at `current` once the client starts. */
function documentAt(loaded: Entry, current: Entry, state: unknown = null) {
  browser.navigation = { activation: { entry: loaded }, currentEntry: current };
  history.replaceState(state, "", current.url);
}

const reload = vi.fn();
let scroll: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  delete browser.__FARM_CLIENT_STARTED__;
  reload.mockClear();
  scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => {
  delete browser.navigation;
  delete document.documentElement.dataset.farmDocsRuntime;
  document.documentElement.removeAttribute("style");
  sessionStorage.clear();
  history.replaceState(null, "", "/");
  scroll.mockRestore();
});

describe.each([
  ["the client", loadFarmTraversedPage],
  ["the islands boot", loadFarmIslandsBootTraversedPage],
])("Back and Forward before %s starts", (_name, loadTraversedPage) => {
  it("loads the page the address names, where a router left it", () => {
    sessionStorage.setItem(`${FARM_SCROLL_PREFIX}mine`, '{"x":3,"y":900}');
    documentAt(page(2, "/c"), page(1, "/b"), { [FARM_HISTORY_KEY]: "mine" });
    expect(loadTraversedPage(reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenLastCalledWith({ left: 3, top: 900, behavior: "instant" });
    expect(document.documentElement.style.minHeight).toBe(`${900 + innerHeight}px`);
  });

  it("does so for an entry behind it that no router wrote", () => {
    documentAt(page(2, "/c"), page(1, "/b?tab=1"));
    expect(loadTraversedPage(reload)).toBe(true);
    expect(scroll).toHaveBeenLastCalledWith({ left: 0, top: 0, behavior: "instant" });
  });

  it("takes an entry ahead for the router's own, not for one a script pushed", () => {
    documentAt(page(1, "/b"), page(2, "/b?tab=1"));
    expect(loadTraversedPage(reload)).toBe(false);

    delete browser.__FARM_CLIENT_STARTED__;
    documentAt(page(1, "/b"), page(2, "/c"), { [FARM_HISTORY_KEY]: "next" });
    expect(loadTraversedPage(reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps the page the address names", () => {
    const stays = (loaded: Entry, current: Entry) => {
      delete browser.__FARM_CLIENT_STARTED__;
      documentAt(loaded, current);
      expect(loadTraversedPage(reload)).toBe(false);
    };
    // The entry it loaded for, under a URL a script replaced.
    stays(page(2, "/c"), { ...page(2, "/c?clean=1") });
    // Another fragment of the page.
    stays(page(2, "/c#part"), page(1, "/c"));
    // The docs renderer's script swaps its own pages.
    document.documentElement.dataset.farmDocsRuntime = "true";
    stays(page(2, "/docs/c"), page(1, "/docs/b"));
    delete document.documentElement.dataset.farmDocsRuntime;
    // A browser without the Navigation API, or a page still prerendering.
    delete browser.navigation;
    delete browser.__FARM_CLIENT_STARTED__;
    expect(loadTraversedPage(reload)).toBe(false);
    delete browser.__FARM_CLIENT_STARTED__;
    browser.navigation = { activation: null, currentEntry: page(1, "/b") };
    expect(loadTraversedPage(reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("asks once per document: a hot update runs the client again after its own navigations", () => {
    documentAt(page(1, "/b"), page(1, "/b"));
    expect(loadTraversedPage(reload)).toBe(false);
    documentAt(page(1, "/b"), page(2, "/c"), { [FARM_HISTORY_KEY]: "next" });
    expect(loadTraversedPage(reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

it("starts no islands on a page that is about to go", () => {
  documentAt(page(2, "/c"), page(1, "/b"));
  const listen = vi.spyOn(document, "addEventListener");
  const load = vi.fn(async () => {});
  startFarmIslandsBoot(load, true, reload);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(listen).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  listen.mockRestore();
});
