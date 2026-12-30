// @vitest-environment jsdom

import { testClient } from "@farm.js/renderer-tests";
import { defineComponent, h, nextTick, onMounted, ref, type FunctionalComponent } from "vue";
import { describe, expect, it, vi } from "vitest";
import * as clientRuntime from "../client";
import * as serverRuntime from "../server";

testClient({
  reconcilesRerenders: true,
  name: "vue",
  client: clientRuntime,
  server: serverRuntime,
});

describe("Vue client functional components", () => {
  const Emphasis: FunctionalComponent = (_props, ctx) => h("em", ctx.attrs, ctx.slots.default?.());
  const markup = '<em data-kind="functional" class="native"><span>slotted</span></em>';
  const app = (createElement: typeof clientRuntime.createElement) =>
    createElement(
      Emphasis,
      { className: "native", "data-kind": "functional" },
      createElement("span", null, "slotted"),
    );

  it("mounts a native functional component with its slots and attrs", async () => {
    const container = document.createElement("div");
    const root = clientRuntime.createRoot(container);
    root.render(app(clientRuntime.createElement));
    await nextTick();

    expect(container.innerHTML).toBe(markup);
    root.unmount();
  });

  it("hydrates a native functional component without replacing server markup", async () => {
    const container = document.createElement("div");
    container.innerHTML = await serverRuntime.renderToString(app(serverRuntime.createElement));
    expect(container.innerHTML).toBe(markup);
    const serverElement = container.firstElementChild;

    const root = clientRuntime.hydrateRoot(container, app(clientRuntime.createElement));
    await nextTick();

    expect(container.firstElementChild).toBe(serverElement);
    expect(container.innerHTML).toBe(markup);
    root.unmount();
  });
});

describe("Vue client components that wait in setup", () => {
  // What `await` in `<script setup>` compiles to, with data that arrives when the test says so.
  function createWaitingPage(name: string) {
    let arrive!: (text: string) => void;
    const mounted = vi.fn();
    const data = new Promise<string>((resolve) => (arrive = resolve));
    const Page = defineComponent({
      name,
      async setup() {
        const count = ref(0);
        onMounted(mounted);
        const text = await data;
        return () =>
          h("button", { type: "button", onClick: () => count.value++ }, `${text}: ${count.value}`);
      },
    });
    return { Page, arrive, mounted };
  }
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };

  it("hydrates a page that waits, keeping the server's markup", async () => {
    const page = createWaitingPage("HydratedPage");
    // The page is one part of what the layout shows, not the root itself.
    const app = (createElement: typeof clientRuntime.createElement) =>
      createElement("main", null, createElement("h1", null, "Shop"), createElement(page.Page));
    const container = document.createElement("div");
    const rendered = serverRuntime.renderToString(app(serverRuntime.createElement));
    page.arrive("Cart");
    container.innerHTML = await rendered;
    const button = container.querySelector("button")!;
    expect(button.textContent).toBe("Cart: 0");

    const root = clientRuntime.hydrateRoot(container, app(clientRuntime.createElement));
    expect(container.querySelector("button")).toBe(button);
    await settle();
    expect(page.mounted).toHaveBeenCalledTimes(1);
    button.click();
    await nextTick();

    expect(container.querySelector("button")).toBe(button);
    expect(button.textContent).toBe("Cart: 1");
    root.unmount();
  });

  it("shows the next page once its data has arrived", async () => {
    const page = createWaitingPage("NextPage");
    const container = document.createElement("div");
    const root = clientRuntime.createRoot(container);
    root.render(clientRuntime.createElement("p", null, "First page"));
    await nextTick();

    root.render(clientRuntime.createElement(page.Page));
    await settle();
    expect(container.textContent).toBe("First page");

    page.arrive("Next");
    await settle();
    expect(container.textContent).toBe("Next: 0");
    root.unmount();
  });

  it("renders a route of several elements", async () => {
    const container = document.createElement("div");
    const root = clientRuntime.createRoot(container);
    root.render([
      clientRuntime.createElement("p", null, "one"),
      clientRuntime.createElement("p", null, "two"),
    ]);
    await nextTick();

    expect(container.querySelectorAll("p")).toHaveLength(2);
    root.unmount();
  });
});
