/**
 * @vitest-environment jsdom
 */
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBlocker, useScrollRestoration } from "../client/router";
import { getActiveFarmSPARouter, loadFarmSPARouter } from "../client/router-runtime";
import { useRouter } from "../navigation";

// Anything that embeds these hooks without a Farm.js client installs no router: neither
// `window.__FARM_SPA_ROUTER__` nor the RSC client's. The hooks that need a router load the SPA
// router on first use.
describe("router hooks on a page without an installed router", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | undefined;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    window.history.replaceState(null, "", "/start");
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    container.remove();
    vi.restoreAllMocks();
    delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  });

  function render(element: ReturnType<typeof createElement>) {
    root = createRoot(container);
    act(() => root!.render(element));
  }

  function dispatchBeforeUnload() {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("loads the SPA router to refresh and prefetch", async () => {
    // Importing the module creates no router; the first refresh does.
    const { SPARouter } = await import("../client/spa-router");
    const refresh = vi.spyOn(SPARouter.prototype, "refresh").mockResolvedValue();
    const prefetch = vi.spyOn(SPARouter.prototype, "prefetch").mockResolvedValue();
    let navigation: ReturnType<typeof useRouter> | undefined;
    function Probe() {
      const value = useRouter();
      const once = useRef(false);
      if (!once.current) {
        once.current = true;
        navigation = value;
      }
      return null;
    }
    render(createElement(Probe));
    expect(getActiveFarmSPARouter()).toBeUndefined();

    await navigation!.refresh();
    await navigation!.prefetch("/next");

    expect(getActiveFarmSPARouter()).toBeInstanceOf(SPARouter);
    expect(refresh).toHaveBeenCalledOnce();
    expect(prefetch).toHaveBeenCalledWith("/next");
  });

  it("blocks unload for an active blocker, and stops once it unmounts", async () => {
    function Form() {
      useBlocker({ when: true, message: "Discard changes?" });
      return null;
    }
    render(createElement(Form));

    await vi.waitFor(() => expect(dispatchBeforeUnload()).toBe(true));

    act(() => root!.unmount());
    root = undefined;
    expect(dispatchBeforeUnload()).toBe(false);
  });

  it("registers a scroll container with the loaded router", async () => {
    const router = await loadFarmSPARouter();
    const register = vi.spyOn(router, "registerScrollElement");
    function Panel() {
      const ref = useScrollRestoration<HTMLDivElement>("panel");
      return createElement("div", { ref });
    }
    render(createElement(Panel));

    expect(register).toHaveBeenCalledWith("panel", expect.any(HTMLDivElement));
  });
});
