// @vitest-environment jsdom

import { defineComponent, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FarmClientStore } from "@farm.js/core/renderer-client";
import type { ServerQuery } from "@farm.js/core/server-query";
import { useRouter, useServerQuery, useStore } from "../bindings";
import { createElement, createRoot, hydrateRoot } from "../client";

/**
 * A component that hydrates must render what the server did. A query started its read during setup,
 * so the first render said "pending" where the server's HTML said "idle", and Vue discarded it.
 */
describe("Farm stores while Vue hydrates", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it("renders an idle query first, then loads it", async () => {
    const read = vi.fn(async () => ({ name: "wheat" }));
    const Crop = defineComponent(() => {
      const crop = useServerQuery(
        read as unknown as ServerQuery<void, { name: string }>,
        undefined,
      );
      return () =>
        crop.pending.value
          ? h("p", "loading")
          : crop.data.value
            ? h("b", crop.data.value.name)
            : h("em", crop.status.value);
    });
    container.innerHTML = "<em>idle</em>";
    const serverElement = container.firstElementChild;

    const root = hydrateRoot(container, createElement(Crop));

    expect(container.firstElementChild).toBe(serverElement);
    await vi.waitFor(() => expect(container.innerHTML).toBe("<b>wheat</b>"));
    expect(read).toHaveBeenCalledTimes(1);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    root.unmount();
  });

  it("renders the router without the page state a reload kept, then with it", async () => {
    const Cart = defineComponent(() => {
      const { pageState } = useRouter();
      return () =>
        h("i", { class: pageState.value ? "open" : "closed" }, String(!!pageState.value));
    });
    window.history.replaceState({ __farmPageState: { modal: "cart" } }, "");
    container.innerHTML = '<i class="closed">false</i>';
    const serverElement = container.firstElementChild;

    const root = hydrateRoot(container, createElement(Cart));
    expect(container.innerHTML).toBe('<i class="closed">false</i>');
    await nextTick();
    expect(container.innerHTML).toBe('<i class="open">true</i>');
    expect(container.firstElementChild).toBe(serverElement);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    root.unmount();
    window.history.replaceState(null, "");
  });

  it("starts from the server's snapshot and moves on once mounted", async () => {
    const unsubscribe = vi.fn();
    const store: FarmClientStore<string> = {
      getSnapshot: () => "light",
      getServerSnapshot: () => "dark",
      subscribe: vi.fn(() => unsubscribe),
    };
    const Theme = defineComponent(() => {
      const theme = useStore(store);
      return () => h("i", theme.value);
    });
    container.innerHTML = "<i>dark</i>";

    const root = hydrateRoot(container, createElement(Theme));
    expect(container.innerHTML).toBe("<i>dark</i>");
    await nextTick();
    expect(container.innerHTML).toBe("<i>light</i>");
    expect(console.warn).not.toHaveBeenCalled();
    root.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    // A component with no server HTML starts from the current state.
    const clientRoot = createRoot(container);
    clientRoot.render(createElement(Theme));
    expect(container.innerHTML).toBe("<i>light</i>");
    clientRoot.unmount();
  });
});
