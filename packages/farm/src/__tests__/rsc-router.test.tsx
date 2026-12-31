/**
 * @vitest-environment jsdom
 */
import { act, createElement, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBlocker, useNavigation, useRouter, useScrollRestoration } from "../client/router";
import { getActiveFarmSPARouter, loadFarmSPARouter } from "../client/router-runtime";
import { type FarmRscRouter, installFarmRscRouter } from "../client/rsc-router";
import { createFarmScrollMemory } from "../client/scroll-memory";
import { useRouter as useNavigationRouter } from "../navigation";

const page = window as unknown as {
  __FARM_RSC_ROUTER__?: FarmRscRouter;
  navigation?: EventTarget & { currentEntry: { index: number } };
};
const host = { navigate: vi.fn(async () => {}), refresh: vi.fn(async () => {}) };
let root: Root | undefined;
let router: FarmRscRouter;

function render(node: ReactNode) {
  root = createRoot(document.createElement("div"));
  act(() => root!.render(node));
}

/** The Navigation API at entry `index`, with a move to another entry as the browser announces it. */
function installNavigation(index: number) {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { index } });
  page.navigation = navigation;
  return (to: number) => {
    const from = navigation.currentEntry;
    navigation.currentEntry = { index: to };
    navigation.dispatchEvent(Object.assign(new Event("currententrychange"), { from }));
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  history.replaceState(null, "", "/here?tab=1");
  router = installFarmRscRouter(host, createFarmScrollMemory());
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  delete page.__FARM_RSC_ROUTER__;
  delete page.navigation;
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the router hooks where the RSC client is the router", () => {
  it("use its router instead of loading another one", async () => {
    let push!: ReturnType<typeof useRouter>["push"];
    let next!: ReturnType<typeof useNavigationRouter>;
    function Probe() {
      push = useRouter().push;
      next = useNavigationRouter();
      return null;
    }
    render(createElement(Probe));
    expect(getActiveFarmSPARouter()).toBe(router);
    await expect(loadFarmSPARouter()).resolves.toBe(router);

    push("/there");
    expect(host.navigate).toHaveBeenLastCalledWith("/there", "push", { replace: false });
    next.replace("/there", { scroll: false });
    expect(host.navigate).toHaveBeenLastCalledWith("/there", "replace", {
      replace: true,
      scroll: false,
    });
    await next.refresh();
    expect(host.refresh).toHaveBeenCalledOnce();
    await next.prefetch("/there");
    // The client writes history, not the hook.
    expect(location.pathname).toBe("/here");
  });

  it("say when a navigation is on its way", () => {
    const seen: string[] = [];
    function Probe() {
      const { state, pending, from, to, action } = useNavigation();
      seen.push(pending ? `${state} ${action} ${from} ${to?.pathname}${to?.search}` : state);
      return null;
    }
    render(createElement(Probe));
    history.pushState(null, "", "/there?tab=2");
    act(() => router.begin("/here?tab=1", "push"));
    act(() => router.finish());
    act(() => router.finish());
    expect(seen).toEqual(["idle", "loading push /here?tab=1 /there?tab=2", "idle"]);
  });

  it("tells the scroll memory while another page is on screen, not for a refresh", () => {
    const scrollMemory = createFarmScrollMemory();
    router = installFarmRscRouter(host, scrollMemory);
    router.begin("/here?tab=1", "replace");
    expect(scrollMemory.waiting).toBe(false);
    router.finish();
    router.begin("/there", "pop");
    expect(scrollMemory.waiting).toBe(true);
    router.finish();
    expect(scrollMemory.waiting).toBe(false);
  });

  it("hydrates the server's idle indicator when a link is already loading", async () => {
    function Indicator() {
      const { pending, action, to } = useNavigation();
      return createElement("output", null, pending ? `${action} ${to?.pathname}` : "idle");
    }
    const container = document.createElement("div");
    container.innerHTML = renderToString(createElement(Indicator));
    const indicator = container.firstElementChild;
    expect(container.textContent).toBe("idle");

    history.pushState(null, "", "/there");
    router.begin("/here?tab=1", "push");
    const onRecoverableError = vi.fn();
    await act(async () => {
      root = hydrateRoot(container, createElement(Indicator), { onRecoverableError });
    });

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container.firstElementChild).toBe(indicator);
    expect(container.textContent).toBe("push /there");
    act(() => router.finish());
    expect(container.textContent).toBe("idle");
  });

  it("keep an element's scroll position", () => {
    sessionStorage.setItem(
      `farm-scroll-${history.state.__farmHistoryKey}:panel`,
      '{"x":0,"y":120}',
    );
    let panel!: HTMLDivElement | null;
    function Probe() {
      const ref = useScrollRestoration<HTMLDivElement>("panel");
      return createElement("div", {
        ref: (element: HTMLDivElement | null) => {
          ref.current = element;
          panel = element ?? panel;
        },
      });
    }
    render(createElement(Probe));
    expect(panel!.scrollTop).toBe(120);
  });

  it("keep where the page was scrolled when page state pushes an entry", () => {
    let actions!: ReturnType<typeof useRouter>;
    function Probe() {
      actions = useRouter();
      return null;
    }
    render(createElement(Probe));
    const left = history.state.__farmHistoryKey;
    vi.stubGlobal("scrollY", 1500);
    act(() => actions.pushState({ modal: "cart" }));
    expect(sessionStorage.getItem(`farm-scroll-${left}`)).toBe('{"x":0,"y":1500}');
    expect(history.state).toMatchObject({ __farmPageState: { modal: "cart" } });
    expect(history.state.__farmHistoryKey).toEqual(expect.any(String));
    expect(history.state.__farmHistoryKey).not.toBe(left);
  });

  it("write page state without navigating", async () => {
    let actions!: ReturnType<typeof useRouter>;
    function Probe() {
      actions = useRouter();
      return null;
    }
    render(createElement(Probe));
    await act(async () => {
      actions.pushState({ modal: "cart" });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(history.state.__farmPageState).toEqual({ modal: "cart" });
    expect(host.navigate).not.toHaveBeenCalled();
  });
});

describe("useBlocker where the RSC client is the router", () => {
  const leave = { from: "/here?tab=1", to: "/there", action: "push" } as const;

  function block(options: Parameters<typeof useBlocker>[0]) {
    function Probe() {
      useBlocker(options);
      return null;
    }
    render(createElement(Probe));
  }

  function unload(): boolean {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("asks nobody, in the same tick, when nothing blocks", () => {
    expect(router.blocks(leave)).toBe(false);
    expect(router.blocksTraversal("/here")).toBe(false);
    expect(unload()).toBe(false);
  });

  it("is asked before a navigation and before the page unloads, until it unmounts", async () => {
    const shouldBlock = vi.fn(() => true);
    block({ when: true, shouldBlock });
    await expect(router.blocks(leave)).resolves.toBe(true);
    expect(shouldBlock).toHaveBeenLastCalledWith(leave);
    shouldBlock.mockReturnValueOnce(false);
    await expect(router.blocks(leave)).resolves.toBe(false);
    expect(unload()).toBe(true);
    act(() => root!.unmount());
    root = undefined;
    expect(router.blocks(leave)).toBe(false);
    expect(unload()).toBe(false);
  });

  it("keeps the page when a blocker fails or can't answer in time for an unload", () => {
    const failing = router.addBlocker(() => {
      throw new Error("broken");
    });
    expect(unload()).toBe(true);
    failing();
    const late = router.addBlocker(() => Promise.reject(new Error("late")));
    expect(unload()).toBe(true);
    late();
    const open = router.addBlocker(() => false);
    expect(unload()).toBe(false);
    open();
  });

  it("goes back to the entry that Back or Forward left", async () => {
    const move = installNavigation(4);
    router = installFarmRscRouter(host, createFarmScrollMemory());
    const go = vi.spyOn(history, "go").mockImplementation(() => {});
    let answer = true;
    block({ when: true, shouldBlock: async () => answer });

    history.replaceState(null, "", "/earlier");
    move(2);
    await expect(router.blocksTraversal("/here?tab=1")).resolves.toBe(true);
    expect(go).toHaveBeenLastCalledWith(2);
    // The popstate of that move is the router's own, once.
    expect(router.reverted()).toBe(true);
    expect(router.reverted()).toBe(false);

    move(4);
    move(5);
    await expect(router.blocksTraversal("/here?tab=1")).resolves.toBe(true);
    expect(go).toHaveBeenLastCalledWith(-1);
    expect(router.reverted()).toBe(true);

    answer = false;
    go.mockClear();
    await expect(router.blocksTraversal("/here?tab=1")).resolves.toBe(false);
    expect(go).not.toHaveBeenCalled();
    expect(router.reverted()).toBe(false);
  });

  it("gives the page its address back without the Navigation API", async () => {
    block({ when: true });
    history.replaceState(null, "", "/earlier");
    const entries = history.length;
    await expect(router.blocksTraversal("/here?tab=1")).resolves.toBe(true);
    expect(location.pathname + location.search).toBe("/here?tab=1");
    expect(history.length).toBe(entries + 1);
    expect(router.reverted()).toBe(false);
  });
});
