import { createResource, createSignal, createUniqueId, sharedConfig } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as clientRuntime from "../client";
import {
  ELEMENT_PAGE_LAYOUT_HTML,
  LATE_CONTENT_HTML,
  LATE_CONTENT_SCRIPT,
  ROOT_RENDER_HTML,
  SERVER_LAYOUT_ISLAND_HTML,
  UNIQUE_ID_ISLAND_HTML,
} from "./unique-id-island.fixture";

interface SolidHydrationBootstrap {
  events: Array<[Element, Event]> | null;
  completed: WeakSet<Element>;
  r: Record<string, unknown>;
  fe(): void;
}

declare global {
  // eslint-disable-next-line no-var
  var _$HY: SolidHydrationBootstrap | undefined;
}

// Compiles to the ssr() shape in renderer.test.ts, which renders the fixture.
function UniqueIdIsland() {
  const id = createUniqueId();
  const [count, setCount] = createSignal(0);
  return (
    <button type="button" id={id} onClick={() => setCount(count() + 1)}>
      count: {count()}
    </button>
  );
}

// The same shape: createResource takes the id that createUniqueId takes above.
function ResourceIsland(props: { load(): Promise<string> }) {
  const [count] = createResource(() => props.load());
  return <button type="button">count: {count()}</button>;
}

let removeBootstrap: (() => void) | undefined;

// Mirrors generateHydrationScript(), which production documents include: it
// queues every click whose nearest data-hk element has not hydrated yet. The
// inline script runs before Solid delegates events, so listen in the capture
// phase to keep that order.
function installSolidHydrationScript(): SolidHydrationBootstrap {
  const bootstrap: SolidHydrationBootstrap = {
    events: [],
    completed: new WeakSet(),
    r: {},
    fe() {},
  };
  const queue = (event: Event) => {
    if (!bootstrap.events) return;
    const owner = (event.target as Element).closest("[data-hk]");
    if (owner && !bootstrap.completed.has(owner)) bootstrap.events.push([owner, event]);
  };
  document.addEventListener("click", queue, true);
  removeBootstrap = () => document.removeEventListener("click", queue, true);
  globalThis._$HY = bootstrap;
  Object.assign(window, { _$HY: bootstrap });
  return bootstrap;
}

function mountServerHtml(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host.firstElementChild as HTMLElement;
}

describe("Solid island hydration", () => {
  beforeEach(() => {
    installSolidHydrationScript();
  });

  afterEach(() => {
    removeBootstrap?.();
    document.body.replaceChildren();
    const config = sharedConfig as typeof sharedConfig & Record<string, unknown>;
    config.done = false;
    config.events = config.completed = config.registry = undefined;
  });

  it("hydrates an island whose root creates an id before its first element", () => {
    const container = mountServerHtml(UNIQUE_ID_ISLAND_HTML);
    const serverButton = container.querySelector("button")!;

    const root = clientRuntime.hydrateRoot(container, clientRuntime.createElement(UniqueIdIsland));

    const button = container.querySelector("button")!;
    expect(button).toBe(serverButton);
    button.click();
    expect(button.textContent).toBe("count: 1");

    root.unmount();
  });

  it("hydrates a page island inside a server-only layout", () => {
    const layout = mountServerHtml(SERVER_LAYOUT_ISLAND_HTML);
    const container = layout.querySelector<HTMLElement>("#__farm_page__")!;
    const serverButton = container.querySelector("button")!;

    const root = clientRuntime.hydrateRoot(container, clientRuntime.createElement(UniqueIdIsland));

    const button = container.querySelector("button")!;
    expect(button).toBe(serverButton);
    button.click();
    expect(button.textContent).toBe("count: 1");

    root.unmount();
  });

  it("replaces a server page made of elements in a layout that hydrates", () => {
    function Layout(props: { children?: any }) {
      return (
        <section>
          <b>Menu</b>
          {props.children}
        </section>
      );
    }
    const container = document.createElement("div");
    container.innerHTML = ELEMENT_PAGE_LAYOUT_HTML;
    document.body.append(container);
    const serverPage = container.querySelector("#__farm_page__")!;
    const route = (page: unknown) => ({
      page,
      params: {},
      layouts: [{ pattern: "/", Component: Layout }],
    });
    const { createElement } = clientRuntime;
    // Core keeps the page's server HTML.
    const page = createElement("div", {
      id: "__farm_page__",
      dangerouslySetInnerHTML: { __html: serverPage.innerHTML },
    });

    const root = clientRuntime.hydrateRoot(container, page, route(page) as never);
    expect(container.querySelector("#__farm_page__")).toBe(serverPage);
    expect(container.textContent).toBe("Menu404Not found");

    root.renderRoute(route(createElement("div", null, "Next page")) as never);
    expect(container.textContent).toBe("MenuNext page");

    root.unmount();
    container.remove();
  });

  it("hydrates a root render whose outermost key ends in 00 without naming a render id", () => {
    // a100 is the root context's eleventh id, a10, then its element, 0: not
    // render id a1 followed by 00.
    const host = document.createElement("div");
    host.innerHTML = ROOT_RENDER_HTML;
    document.body.append(host);
    const serverRoot = host.firstElementChild!;
    const serverSpans = [...host.querySelectorAll("span")];

    const root = clientRuntime.hydrateRoot(
      host,
      clientRuntime.createElement(
        "div",
        { id: "root" },
        ...serverSpans.map((_, index) => clientRuntime.createElement("span", null, String(index))),
      ),
    );

    expect(host.firstElementChild).toBe(serverRoot);
    expect([...host.querySelectorAll("span")]).toEqual(serverSpans);
    expect(host.querySelectorAll("span")).toHaveLength(10);

    root.unmount();
  });

  it("loads what the server left out of a page, instead of taking an earlier page's data", async () => {
    // Every page counts its keys from the start, so both pages have data by this one.
    const open = (data?: string) => {
      // A navigation reveals the parsed page, puts it in the document, and runs its scripts.
      clientRuntime.revealStreamedContent(document.createElement("div"));
      const container = mountServerHtml(UNIQUE_ID_ISLAND_HTML);
      const key = container.querySelector("button")!.id;
      if (data) globalThis._$HY!.r[key] = data;
      let loads = 0;
      const load = async () => `${(loads += 1)}, loaded`;
      const root = clientRuntime.hydrateRoot(
        container,
        clientRuntime.createElement(ResourceIsland, { load }),
      );
      return { container, root, loads: () => loads };
    };

    const first = open("0");
    expect(first.container.textContent).toBe("count: 0");
    expect(first.loads()).toBe(0);
    first.root.unmount();
    first.container.remove();

    const second = open();
    await expect.poll(() => second.container.textContent).toBe("count: 1, loaded");
    second.root.unmount();
  });

  it("keeps the data of islands in a layout that stays when it opens a page", () => {
    const attribute = "data-farm-solid-render-id";
    const page = mountServerHtml(
      `<div><header ${attribute}="001"></header><section ${attribute}="002">` +
        `<div data-farm-segment="page" ${attribute}="0020"><p ${attribute}="00201"></p></div>` +
        "</section></div>",
    );
    expect(page.isConnected).toBe(true);
    const data = globalThis._$HY!.r;
    Object.assign(data, {
      "0010": "header",
      "0021": "layout",
      "00200": "page",
      "002010": "island",
    });

    clientRuntime.revealStreamedContent(document.createElement("div"));

    expect(data).toEqual({ "0010": "header" });
  });

  // farm dev renders the page a link opens, inside the element the server rendered for it.
  it.each([
    ["renderRoute", "after"],
    ["render", "after"],
    ["renderRoute", "before"],
  ] as const)("runs a page that %s() puts in %s something hydrated", (method, order) => {
    const hydrateFirstPage = () =>
      clientRuntime.hydrateRoot(
        mountServerHtml(UNIQUE_ID_ISLAND_HTML),
        clientRuntime.createElement(UniqueIdIsland),
      );
    let first = order === "after" ? hydrateFirstPage() : undefined;
    const container = mountServerHtml(UNIQUE_ID_ISLAND_HTML);
    const root = clientRuntime.createRoot(container);
    const page = clientRuntime.createElement(UniqueIdIsland);
    if (method === "render") root.render(page);
    else root.renderRoute({ page, layouts: [], params: {} } as never);
    first ??= hydrateFirstPage();

    const button = container.querySelector("button")!;
    button.click();
    button.click();
    expect(button.textContent).toBe("count: 2");

    root.unmount();
    first.unmount();
  });

  it("lets the content of a page opened after an event show, and runs that page", () => {
    const first = mountServerHtml(UNIQUE_ID_ISLAND_HTML);
    const firstRoot = clientRuntime.hydrateRoot(first, clientRuntime.createElement(UniqueIdIsland));
    // Solid's first event after hydration.
    first.querySelector("button")!.click();
    firstRoot.unmount();
    // Solid's streaming script drops late content while this is set (see renderer.test.ts).
    expect((globalThis._$HY as { done?: boolean }).done).toBeFalsy();

    const container = mountServerHtml(UNIQUE_ID_ISLAND_HTML);
    const root = clientRuntime.hydrateRoot(container, clientRuntime.createElement(UniqueIdIsland));
    expect(container.querySelectorAll("button")).toHaveLength(1);
    const button = container.querySelector("button")!;
    button.click();
    expect(button.textContent).toBe("count: 1");

    root.unmount();
  });

  it("keeps an island interactive when hydration falls back to a client render", () => {
    // Without the server's render id the inferred id misses, so FARMJS
    // renders the island again instead of claiming the server nodes.
    const container = mountServerHtml(
      UNIQUE_ID_ISLAND_HTML.replace(' data-farm-solid-render-id="0"', ""),
    );
    container.querySelector("button")!.click();

    const root = clientRuntime.hydrateRoot(container, clientRuntime.createElement(UniqueIdIsland));

    expect(globalThis._$HY?.events).toHaveLength(0);
    const button = container.querySelector("button")!;
    button.click();
    button.click();
    expect(button.textContent).toBe("count: 2");

    root.unmount();
  });
});

describe("Solid content that arrives late in a parsed page", () => {
  it("replaces each fallback, one inside another too", () => {
    const { body } = new DOMParser().parseFromString(LATE_CONTENT_HTML, "text/html");
    clientRuntime.revealStreamedContent(body);
    const page = '<main data-hk="20"><b>outer</b><b>inner</b><p data-hk="10">After</p></main>';
    expect(body.querySelector("main")!.outerHTML).toBe(page);

    // Solid's script still runs when the page moves into the document, and removes the templates.
    installSolidHydrationScript();
    const host = document.createElement("div");
    host.append(...body.childNodes);
    document.body.append(host);
    new Function(`${LATE_CONTENT_SCRIPT};$df("000");$df("000010")`)();
    expect(host.innerHTML).toBe(page);
    removeBootstrap?.();
    host.remove();
  });

  it("leaves other templates and a fallback whose content is missing", () => {
    const markup =
      '<main><template id="mine"><p>Mine</p></template>' +
      '<template id="pl-000"></template><i>Loading</i><!--pl-000--></main>';
    const { body } = new DOMParser().parseFromString(markup, "text/html");
    clientRuntime.revealStreamedContent(body);
    expect(body.innerHTML).toBe(markup);
  });
});
