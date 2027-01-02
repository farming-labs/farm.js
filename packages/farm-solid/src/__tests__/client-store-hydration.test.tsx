import { sharedConfig, Show } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, type FarmClientStore } from "@farm.js/core/renderer-client";
import type { ServerQuery } from "@farm.js/core/server-query";
import { useRouter, useServerQuery, useStore } from "../bindings";
import { createElement, createRoot, hydrateRoot } from "../client";

/**
 * A component that hydrates must render what the server did. A query started its read while the
 * component was created, so it rendered "loading" where the server's HTML was idle, and Solid took
 * over the wrong elements or found none.
 */
describe("Farm stores while Solid hydrates", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement("div");
    // Where the server's hydration keys start: inside the component.
    container.dataset.farmSolidRenderId = "0";
    document.body.append(container);
    const bootstrap = { events: [], completed: new WeakSet(), r: {}, fe() {} };
    Object.assign(globalThis, { _$HY: bootstrap });
    Object.assign(window, { _$HY: bootstrap });
  });

  afterEach(() => {
    container.remove();
    const config = sharedConfig as typeof sharedConfig & Record<string, unknown>;
    config.done = false;
    config.events = config.completed = config.registry = undefined;
  });

  it("renders an idle query first, then loads it", async () => {
    const read = vi.fn(async () => ({ name: "wheat" }));
    const hydrated: string[] = [];
    function Crop() {
      const crop = useServerQuery(
        read as unknown as ServerQuery<void, { name: string }>,
        undefined,
      );
      hydrated.push(crop.status);
      return (
        <main>
          <Show when={!crop.pending} fallback={<p>loading</p>}>
            <Show when={crop.data} fallback={<em>{crop.status}</em>}>
              {(data) => <b>{data().name}</b>}
            </Show>
          </Show>
        </main>
      );
    }
    container.innerHTML = '<main data-hk="00"><em data-hk="0100">idle</em></main>';
    const serverElement = container.querySelector("main");

    const root = hydrateRoot(container, createElement(Crop));

    expect(hydrated).toEqual(["idle"]);
    expect(container.querySelector("main")).toBe(serverElement);
    expect(container.querySelector("p")?.textContent).toBe("loading");
    await vi.waitFor(() => expect(container.innerHTML).toContain("<b>wheat</b>"));
    expect(read).toHaveBeenCalledTimes(1);
    root.unmount();
  });

  // Solid does not repair an attribute or a branch that differs, so it stayed on the page.
  it("renders the router without the page state a reload kept, then with it", () => {
    useRouter().replaceState({ modal: "cart" });
    const rendered: unknown[] = [];
    function Cart() {
      const router = useRouter();
      return (
        <main class={router.pageState ? "open" : "closed"}>
          <Show when={(rendered.push(router.pageState), router.pageState)} fallback={<i>closed</i>}>
            <b>open</b>
          </Show>
        </main>
      );
    }
    container.innerHTML = '<main data-hk="00" class="closed"><i data-hk="010">closed</i></main>';
    const serverElement = container.querySelector("main");

    const root = hydrateRoot(container, createElement(Cart));
    expect(rendered[0]).toBeNull();
    expect(container.querySelector("main")).toBe(serverElement);
    expect(serverElement?.className).toBe("open");
    expect(container.textContent).toBe("open");
    root.unmount();
    window.history.replaceState(null, "");
  });

  // Another island, or the page before this one, can change a store before its reader hydrates.
  it("catches up with a store that changed before the component hydrated", async () => {
    const cart = createStore({ open: false });
    function Cart() {
      const state = useStore(cart);
      return (
        <main>
          <Show when={state().open} fallback={<i>closed</i>}>
            <b>open</b>
          </Show>
        </main>
      );
    }
    container.innerHTML = '<main data-hk="00"><i data-hk="010">closed</i></main>';
    const serverElement = container.querySelector("main");
    await Promise.resolve();
    cart.open.set(true);

    const root = hydrateRoot(container, createElement(Cart));
    expect(container.querySelector("main")).toBe(serverElement);
    expect(container.textContent).toBe("open");
    root.unmount();
  });

  it("starts from the server's snapshot and moves on once mounted", () => {
    const unsubscribe = vi.fn();
    const rendered: string[] = [];
    const store: FarmClientStore<string> = {
      getSnapshot: () => "light",
      getServerSnapshot: () => "dark",
      subscribe: vi.fn(() => unsubscribe),
    };
    function Theme() {
      const theme = useStore(store);
      return (
        <i>
          {(() => {
            rendered.push(theme());
            return theme();
          })()}
        </i>
      );
    }
    container.innerHTML = '<i data-hk="00">dark</i>';
    const serverElement = container.firstElementChild;

    const root = hydrateRoot(container, createElement(Theme));
    expect(rendered[0]).toBe("dark");
    expect(container.firstElementChild).toBe(serverElement);
    expect(container.textContent).toBe("light");
    root.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    // A component with no server HTML starts from the current state.
    rendered.length = 0;
    const clientRoot = createRoot(container);
    clientRoot.render(createElement(Theme));
    expect(rendered[0]).toBe("light");
    clientRoot.unmount();
  });
});
