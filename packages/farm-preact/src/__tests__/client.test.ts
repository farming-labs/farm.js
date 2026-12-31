// @vitest-environment jsdom

import { testClient } from "@farm.js/renderer-tests";
import { useState } from "preact/hooks";
import { describe, expect, it } from "vitest";
import * as clientRuntime from "../client";
import * as serverRuntime from "../server";

testClient({
  reconcilesRerenders: true,
  name: "preact",
  client: clientRuntime,
  server: serverRuntime,
});

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("preact roots", () => {
  it("renders a new root in place of the markup a throwing hydration left", async () => {
    // Farm's development entry does this when hydrateRoot() throws, and so does a production entry
    // for a renderer that sets capabilities.hydrationFallback.
    let browserRenders = 0;
    function Counter() {
      const [count, setCount] = useState(0);
      if (browserRenders++ === 0) throw new Error("The first browser render threw.");
      return clientRuntime.createElement(
        "button",
        { onClick: () => setCount((n: number) => n + 1) },
        `Clicked ${count} times`,
      );
    }
    const tree = () =>
      clientRuntime.createElement("main", null, clientRuntime.createElement(Counter, null));
    const container = document.createElement("div");
    container.innerHTML = "<main><button>Clicked 0 times</button></main>";
    document.body.append(container);

    expect(() => clientRuntime.hydrateRoot(container, tree())).toThrow(
      "The first browser render threw.",
    );
    const root = clientRuntime.createRoot(container);
    root.render(tree());

    expect(container.querySelectorAll("main")).toHaveLength(1);
    expect(container.querySelectorAll("button")).toHaveLength(1);
    container.querySelector("button")!.click();
    await nextTask();
    expect(container.textContent).toBe("Clicked 1 times");

    root.unmount();
    container.remove();
  });
});

describe("Preact content that waits outside every Suspense", () => {
  const { createElement } = clientRuntime;

  it("keeps the server's markup until it is ready, and then its state", async () => {
    let load!: () => void;
    let code: typeof Late | undefined;
    const loading = new Promise<void>((resolve) => {
      load = () => {
        code = Late;
        resolve();
      };
    });
    function Counter({ name }: { name: string }) {
      const [count, setCount] = useState(0);
      return createElement(
        "button",
        { onClick: () => setCount((n: number) => n + 1) },
        `${name} ${count}`,
      );
    }
    function Late() {
      return createElement(Counter, { name: "late" });
    }
    // A component whose code the browser has yet to load.
    function Lazy() {
      if (!code) throw loading;
      return createElement(code, null);
    }
    const page = () =>
      createElement("main", null, createElement(Counter, { name: "page" }), createElement(Lazy));
    const container = document.createElement("div");
    // As the server writes content it waited for.
    container.innerHTML =
      "<main><button>page 0</button><!--$s--><button>late 0</button><!--/$s--></main>";
    const markup = container.textContent;

    const root = clientRuntime.hydrateRoot(container, page());
    await nextTask();
    expect(container.textContent).toBe(markup);
    load();
    await nextTask();
    await nextTask();
    const [first, late] = container.querySelectorAll("button");
    first!.click();
    late!.click();
    await nextTask();
    expect(container.textContent).toBe("page 1late 1");
    root.render(page());
    expect(container.textContent).toBe("page 1late 1");
    root.unmount();
  });
});

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

describe("Preact content that arrives late in the document", () => {
  const { createElement, Fragment, Suspense } = serverRuntime;

  it("shows once when the page hydrates before Preact moves it", async () => {
    // The data loads on the server, and the browser already has it.
    let data: string | undefined;
    const load = new Promise<void>((resolve) => setTimeout(resolve, 5)).then(() => {
      data = "ready";
    });
    const Data = () => {
      if (!data) throw load;
      return createElement("b", null, data);
    };
    const Counter = () => {
      const [count, setCount] = useState(0);
      return createElement("button", { onClick: () => setCount((n: number) => n + 1) }, count);
    };
    const page = () =>
      createElement(
        Fragment,
        null,
        createElement(Suspense, { fallback: createElement("i", null, "Loading") }, [
          createElement(Data, null),
        ]),
        createElement(Counter, null),
      );
    const html = await new Response(serverRuntime.renderToReadableStream(page())).text();
    const streamed = html.indexOf("<div hidden>");
    const container = document.createElement("div");
    container.innerHTML = html.slice(0, streamed);
    const late = document.createElement("div");
    late.innerHTML = html.slice(streamed);
    expect(container.textContent).toBe("Loading0");
    // Defines Preact's own element, which moves the content in the frame after it connects.
    new Function(late.querySelector("script")!.textContent!)();
    document.body.append(container, late);
    expect(container.textContent).toBe("Loading0");

    const root = clientRuntime.hydrateRoot(container, page());
    await nextFrame();
    await nextFrame();
    expect(container.textContent).toBe("ready0");
    expect(document.querySelector("preact-island")).toBeNull();
    container.querySelector("button")!.click();
    await nextTask();
    expect(container.textContent).toBe("ready1");

    root.unmount();
    container.remove();
    late.remove();
  });
});

describe("Preact content that arrives late in a parsed page", () => {
  const { createElement, Suspense } = serverRuntime;

  it("replaces each fallback, one inside another too", async () => {
    // Content that suspends once, as with a data library's cache.
    const late = (name: string, delay: number, inner?: unknown) => {
      let ready = false;
      let wait: Promise<void> | undefined;
      const Late = () => {
        if (!ready) {
          wait ??= new Promise((resolve) => setTimeout(resolve, delay)).then(() => {
            ready = true;
          });
          throw wait;
        }
        return createElement(serverRuntime.Fragment, null, createElement("b", null, name), inner);
      };
      const fallback = createElement("i", null, `Loading ${name}`);
      return createElement(Suspense, { fallback }, createElement(Late, null));
    };
    const page = createElement(
      "main",
      null,
      late("outer", 5, late("inner", 20)),
      createElement("p", null, "After"),
    );

    const html = await new Response(serverRuntime.renderToReadableStream(page)).text();
    const { body } = new DOMParser().parseFromString(html, "text/html");
    expect(body.querySelector("main")!.textContent).toBe("Loading outerAfter");
    expect(body.querySelectorAll("preact-island")).toHaveLength(2);

    clientRuntime.revealStreamedContent(body);
    expect(body.querySelector("main")!.innerHTML.replace(/<!--.*?-->/g, "")).toBe(
      "<b>outer</b><b>inner</b><p>After</p>",
    );
    expect(body.querySelector("preact-island")).toBeNull();
  });

  it("leaves a fallback whose content is missing", () => {
    const markup = "<main><!--$s:1--><i>Loading</i><!--/$s:1--></main>";
    const { body } = new DOMParser().parseFromString(markup, "text/html");
    clientRuntime.revealStreamedContent(body);
    expect(body.innerHTML).toBe(markup);
  });
});
