import React, {
  act,
  createContext,
  use,
  useCallback,
  useContext,
  useDebugValue,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToReadableStream } from "react-dom/server";
import * as islands from "../client/islands-runtime";
import { createIsland } from "../islx/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFarmIsolatedClientBoundary,
  createFarmIsolatedHydrationRuntime,
  createFarmServerPageBoundary,
  isolateFarmServerPageGraph,
  wrapFarmIsolatedClientGraph,
} from "../client/isolated-boundary";
import { getFarmIslandValueStore } from "../client/island-value-store";
import { installFarmIslandValues } from "../client/island-values";
import { installFarmIslandsServer } from "../client/islands-server";
import { Link } from "../client/link";
import { createFarmServerTreeElement, type FarmServerTreeRest } from "../client/server-tree";
import { renderFarmServerTreePage } from "../client/server-tree-render";
import { _setCurrentRequestResolver } from "../server/request-bridge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- client modules ("use client"), compiled the way the isolated-boundary transform does ------

/** Read by server components, which a tree cannot describe then. */
const IconSize = createContext("16");

const Panel = createContext<{ open: boolean; toggle(): void } | null>(null);
function PanelProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Panel.Provider value={{ open, toggle: () => setOpen((value) => !value) }}>
      {children}
    </Panel.Provider>
  );
}
function usePanel() {
  const panel = useContext(Panel);
  if (!panel) throw new Error("usePanel must be used within PanelProvider");
  return panel;
}
function HeaderButton() {
  const panel = usePanel();
  return (
    <button id="header" onClick={panel.toggle}>
      {panel.open ? "open" : "closed"}
    </button>
  );
}

function PageButtonSource({ label }: { label: string }) {
  const panel = usePanel();
  const id = useId();
  return (
    <button id="page" data-uid={id} onClick={panel.toggle}>
      {label}:{panel.open ? "open" : "closed"}
    </button>
  );
}
function CardSource({ title, children }: { title: string; children: ReactNode }) {
  const [count, setCount] = useState(0);
  return (
    <section>
      <h2>{title}</h2>
      <button id="card" onClick={() => setCount((value) => value + 1)}>
        {count}
      </button>
      {children}
    </section>
  );
}
function StarsSource({ stars }: { stars: Promise<number> }) {
  return <output id="stars">{use(stars)}</output>;
}
function CallbackSource({ onPick }: { onPick: () => void }) {
  return (
    <button id="callback" onClick={onPick}>
      pick
    </button>
  );
}
function CounterSource() {
  const [count, setCount] = useState(0);
  return (
    <button id="island" onClick={() => setCount((value) => value + 1)}>
      {count}
    </button>
  );
}
function DisclosureSource({ icon }: { icon: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <button id="disclosure" onClick={() => setOpen((value) => !value)}>
      {open ? icon : "closed"}
    </button>
  );
}

const modules: Record<string, Record<string, unknown>> = {
  "/src/page-button.tsx": {
    PageButton: PageButtonSource,
    __farm_client_boundary_originals__: { PageButton: PageButtonSource },
  },
  "/src/card.tsx": { Card: CardSource, __farm_client_boundary_originals__: { Card: CardSource } },
  "/src/stars.tsx": {
    Stars: StarsSource,
    __farm_client_boundary_originals__: { Stars: StarsSource },
  },
  "/src/callback.tsx": {
    Callback: CallbackSource,
    __farm_client_boundary_originals__: { Callback: CallbackSource },
  },
  "/src/counter.tsx": {
    Counter: CounterSource,
    __farm_client_boundary_originals__: { Counter: CounterSource },
  },
  "/src/disclosure.tsx": {
    Disclosure: DisclosureSource,
    __farm_client_boundary_originals__: { Disclosure: DisclosureSource },
  },
};
const PageButton = createFarmIsolatedClientBoundary(
  React,
  PageButtonSource,
  "/src/page-button.tsx",
  "PageButton",
  "load",
);
const Card = createFarmIsolatedClientBoundary(React, CardSource, "/src/card.tsx", "Card", "load");
const Stars = createFarmIsolatedClientBoundary(
  React,
  StarsSource,
  "/src/stars.tsx",
  "Stars",
  "load",
);
const Callback = createFarmIsolatedClientBoundary(
  React,
  CallbackSource,
  "/src/callback.tsx",
  "Callback",
  "load",
);
const Counter = createFarmIsolatedClientBoundary(
  React,
  CounterSource,
  "/src/counter.tsx",
  "Counter",
  "load",
);
const Disclosure = createFarmIsolatedClientBoundary(
  React,
  DisclosureSource,
  "/src/disclosure.tsx",
  "Disclosure",
  "load",
);

// --- server components --------------------------------------------------------------------------

function Layout({ children }: { children: ReactNode }) {
  return (
    <PanelProvider>
      <header>
        <HeaderButton />
      </header>
      {children}
    </PanelProvider>
  );
}

async function Highlight() {
  await new Promise((resolve) => setTimeout(resolve, 1));
  return <strong>42</strong>;
}

function Frame({ children }: { children: ReactNode }) {
  return <main className="frame">{children}</main>;
}

async function HomePage() {
  const heading = await Promise.resolve("Hello");
  return (
    <Frame>
      <h1>{heading}</h1>
      <PageButton label="page" />
      <Card title="card">
        <p>
          server child <Highlight />
        </p>
      </Card>
      <ul>
        {["a", "b"].map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </Frame>
  );
}

// --- harness ------------------------------------------------------------------------------------

const load = async (reference: string) => {
  const module = modules[reference];
  if (!module) throw new Error(`missing test module ${reference}`);
  return module;
};

function createClientRuntime() {
  const runtime = createFarmIsolatedHydrationRuntime({
    ReactRuntime: React,
    hydrateRoot,
    load,
    schedule: async ({ hydrate }) => hydrate(),
  });
  return { runtime, ServerHtml: createFarmServerPageBoundary(React, runtime) };
}

function routeTree(page: ReactNode) {
  return wrapFarmIsolatedClientGraph(
    React,
    <Layout>
      <div id="__farm_page__">{page}</div>
    </Layout>,
  );
}

async function renderPage(element: ReactNode) {
  const page = await renderFarmServerTreePage(React, element, {
    isolate: (node) => isolateFarmServerPageGraph(React, node),
  });
  const stream = await renderToReadableStream(routeTree(page));
  await stream.allReady;
  return new Response(stream).text();
}

async function hydratePage(html: string, rest?: FarmServerTreeRest) {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  const { runtime, ServerHtml } = createClientRuntime();
  const page = await createFarmServerTreeElement(
    React,
    container.querySelector("#__farm_page__")!,
    { load, ServerHtml, rest },
  );
  expect(page).not.toBeNull();
  const errors: unknown[] = [];
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(container, routeTree(page), {
      onRecoverableError: (error) => errors.push(error),
    });
  });
  mountedRoots.push(root);
  return { container, errors, root, runtime, ServerHtml };
}

const mountedRoots: Array<ReturnType<typeof hydrateRoot>> = [];

const click = (container: Element, selector: string) =>
  act(async () => (container.querySelector(selector) as HTMLButtonElement).click());

describe("server tree pages", () => {
  afterEach(() => {
    for (const root of mountedRoots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("hydrates an async page's client components inside the layout's React tree", async () => {
    const html = await renderPage(<HomePage />);
    expect(html).not.toContain("f-island");
    expect(html).toContain("<strong>42</strong>");

    const serverUid = /data-uid="([^"]+)"/.exec(html)?.[1];
    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    expect(container.querySelector("#page")!.getAttribute("data-uid")).toBe(serverUid);

    // One provider instance: the layout's header and the page's button share its state.
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("page:open");
    await click(container, "#page");
    expect(container.querySelector("#header")!.textContent).toBe("closed");

    // Server JSX passed as children reaches the client component and stays server output.
    await click(container, "#card");
    expect(container.querySelector("#card")!.textContent).toBe("1");
    expect(container.querySelector("section p")!.innerHTML).toBe(
      "server child <strong>42</strong>",
    );
    expect(container.querySelectorAll("li")).toHaveLength(2);
  });

  it("passes resolved promises to client components without suspending hydration", async () => {
    async function Page() {
      return <Stars stars={Promise.resolve(7)} />;
    }
    const { container, errors } = await hydratePage(await renderPage(<Page />));
    expect(errors).toEqual([]);
    expect(container.querySelector("#stars")!.textContent).toBe("7");
  });

  it("streams Suspense content after its fallback and hydrates it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function Slow() {
      await gate;
      return <PageButton label="slow" />;
    }
    async function Page() {
      return (
        <React.Suspense fallback={<p id="fallback">loading</p>}>
          <Slow />
        </React.Suspense>
      );
    }

    const page = await renderFarmServerTreePage(React, <Page />, {
      isolate: (node) => isolateFarmServerPageGraph(React, node),
    });
    const stream = await renderToReadableStream(routeTree(page));
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const first = decoder.decode((await reader.read()).value);
    expect(first).toContain('id="fallback"');
    expect(first).not.toContain("slow:");
    release();
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      rest += decoder.decode(chunk.value);
    }
    expect(rest).toContain("slow<!-- -->:<!-- -->closed");
    expect(rest).toContain('type="f/chunk"');

    // A completed render, as the browser has it once the stream ends.
    const { container, errors } = await hydratePage(await renderPage(<Page />));
    expect(errors).toEqual([]);
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("slow:open");
  });

  it("reads late content that React has not moved into the page yet", async () => {
    async function Slow() {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const Icon = () => <svg data-icon={useContext(IconSize)} />;
      return (
        <>
          <PageButton label="slow" />
          <Icon />
        </>
      );
    }
    async function Page() {
      return (
        <React.Suspense fallback={<p id="fallback">loading</p>}>
          <Slow />
        </React.Suspense>
      );
    }
    const page = await renderFarmServerTreePage(React, <Page />, {
      isolate: (node) => isolateFarmServerPageGraph(React, node),
    });
    const container = document.createElement("div");
    // Its inline scripts do not run, so the content stays where the server sent it.
    container.innerHTML = await new Response(await renderToReadableStream(routeTree(page))).text();
    const source = container.querySelector("#__farm_page__")!;
    expect(source.querySelector("#fallback")).not.toBeNull();
    expect(source.querySelector("#page")).toBeNull();
    expect(container.querySelector("[hidden] #page")).not.toBeNull();

    const { ServerHtml } = createClientRuntime();
    expect(await createFarmServerTreeElement(React, source, { load, ServerHtml })).not.toBeNull();
  });

  // A page whose tree cannot wait for the rest is read again once the document is whole.
  it("leaves content that arrives before the page hydrated for another read", async () => {
    async function Slow() {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return <PageButton label="slow" />;
    }
    async function Page() {
      return (
        <React.Suspense fallback={<p id="fallback">loading</p>}>
          <Slow />
        </React.Suspense>
      );
    }
    const page = await renderFarmServerTreePage(React, <Page />, {
      isolate: (node) => isolateFarmServerPageGraph(React, node),
    });
    const html = await new Response(await renderToReadableStream(routeTree(page))).text();
    const at = html.indexOf('<div hidden id="S:0">');
    expect(at).toBeGreaterThan(0);
    expect(html.slice(0, at)).toContain("<!--$?-->");
    const container = document.createElement("div");
    // As React's script for the content, which does not run here, leaves it.
    container.innerHTML = html.slice(0, at).replace("<!--$?-->", "<!--$~-->");
    document.body.append(container);
    const source = container.querySelector("#__farm_page__")!;
    const { ServerHtml } = createClientRuntime();
    let read!: (ended: boolean) => void;
    const options = { load, ServerHtml };
    await createFarmServerTreeElement(React, source, {
      ...options,
      rest: { follow: (reader) => (read = reader), arrived: () => true },
    });
    container.insertAdjacentHTML("beforeend", html.slice(at));
    read(true);
    await new Promise((resolve) => setTimeout(resolve));
    expect(await createFarmServerTreeElement(React, source, options)).not.toBeNull();
    container.remove();
  });

  // React would show its HTML later, and hydrate that with a context that changed meanwhile.
  it("renders content that arrived before the page hydrated from its tree", async () => {
    async function Slow() {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return <PageButton label="slow" />;
    }
    async function Page() {
      return (
        <React.Suspense fallback={<p id="fallback">loading</p>}>
          <Slow />
        </React.Suspense>
      );
    }
    const page = await renderFarmServerTreePage(React, <Page />, {
      isolate: (node) => isolateFarmServerPageGraph(React, node),
    });
    const html = await new Response(await renderToReadableStream(routeTree(page))).text();
    // Its inline scripts do not run here. This is what the one for the content does first.
    const { container, errors } = await hydratePage(html.replace("<!--$?-->", "<!--$~-->"));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelector("#__farm_page__ #page")).not.toBeNull();
    });
    expect(container.querySelectorAll("#fallback, [hidden] #page")).toHaveLength(0);
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("slow:open");
    expect(errors.map((error) => (error as { digest?: string }).digest)).toEqual([
      "FARM_LATE_PAGE",
    ]);
  });

  it("does not ask for keys in children that JSX wrote out", async () => {
    function Titled({ title, children }: { title: string; children: ReactNode }) {
      return (
        <article>
          {title}
          {children}
        </article>
      );
    }
    async function Page() {
      return (
        <Titled title="title">
          <em>one</em>
          <PageButton label="two" />
        </Titled>
      );
    }
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await hydratePage(await renderPage(<Page />));
    const messages = logged.mock.calls.map(([message]) => String(message));
    logged.mockRestore();
    expect(messages.filter((message) => message.includes('unique "key"'))).toEqual([]);
  });

  it("describes a server component that calls the hooks of React Server Components", async () => {
    const calls: string[] = [];
    const load = async (name: string) => {
      calls.push(name);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return name;
    };
    // The React Compiler gives every component a memo cache.
    const { c } = (React as unknown as Record<string, { c(size: number): unknown[] }>)[
      "__COMPILER_RUNTIME"
    ]!;
    function Field({ label, children }: { label: Promise<string>; children: ReactNode }) {
      const [id, hint] = [useId(), useId()];
      const cache = c(1);
      if (cache[0] !== Symbol.for("react.memo_cache_sentinel")) throw new Error("a used cache");
      // Another call makes another promise. React reads the first one.
      const unit = use(load("unit"));
      const text = useMemo(() => `${use(label)} (${unit})`, [label, unit]);
      const same = useCallback(() => text, [text]);
      useDebugValue(text);
      return (
        <p>
          <label htmlFor={id}>{same()}</label>
          <input id={id} aria-describedby={hint} />
          <span id={hint}>{children}</span>
        </p>
      );
    }
    // As `searchParams` of "?status=open".
    const query = Object.defineProperty(Promise.resolve("open"), "status", { value: "open" });
    const Query = () => <u>{use(query)}</u>;
    async function Name({ label }: { label: Promise<string> }) {
      const text = use(label);
      await Promise.resolve();
      return <b>{text}</b>;
    }
    async function Page() {
      const label = load("size");
      return (
        <>
          <Field label={label}>
            <PageButton label="one" />
          </Field>
          <Field label={label}>
            <PageButton label="two" />
          </Field>
          <Name label={label} />
          <Query />
        </>
      );
    }
    const html = await renderPage(<Page />);
    expect(html).not.toContain("<f-html");
    expect(calls).toEqual(["size", "unit", "unit", "unit", "unit"]);

    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    expect([...container.querySelectorAll("label")].map((label) => label.textContent)).toEqual([
      "size (unit)",
      "size (unit)",
    ]);
    expect(container.querySelector("b")!.textContent).toBe("size");
    expect(container.querySelector("u")!.textContent).toBe("open");
    const ids = Array.from(container.querySelectorAll('[id^="_S_"]'), ({ id }) => id);
    expect(ids).toEqual(["_S_1_", "_S_2_", "_S_3_", "_S_4_"]);
    expect(container.querySelector("label")!.control!.id).toBe("_S_1_");
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("one:open");
  });

  it("fails where a server component reads a promise that rejects", async () => {
    const Broken = ({ data }: { data: Promise<string> }) => <p>{use(data)}</p>;
    const Page = async () => <Broken data={Promise.reject(new Error("no data"))} />;
    await expect(renderPage(<Page />)).rejects.toThrow("no data");
  });

  it("handles every promise that a server component makes for use()", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const load = async (name: string) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (name === "stock") throw new Error("no stock");
      return name;
    };
    // Called again after each promise, it makes them again.
    const Product = () => <p>{`${use(load("name"))}: ${use(load("stock"))}`}</p>;
    try {
      await expect(renderPage(<Product />)).rejects.toThrow("no stock");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("keeps a server component that reads a context as server HTML whose client components are islands", async () => {
    function UsesHooks() {
      return (
        <div data-size={useContext(IconSize)}>
          <Counter />
        </div>
      );
    }
    async function Page() {
      return (
        <>
          <UsesHooks />
          <PageButton label="tree" />
        </>
      );
    }
    const html = await renderPage(<Page />);
    expect(html).toContain("<f-html");
    expect(html).toContain('<f-island src="/src/counter.tsx"');

    const { container, errors, runtime } = await hydratePage(html);
    expect(errors).toEqual([]);
    await vi.waitFor(() => expect(runtime.rootCount()).toBe(1));
    await click(container, "#island");
    expect(container.querySelector("#island")!.textContent).toBe("1");
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("tree:open");
  });

  it("hydrates when a client component does not render a server HTML prop until later", async () => {
    // Its context makes the icon server HTML, like one of an icon library.
    function Icon() {
      return <svg data-icon={useContext(IconSize)} />;
    }
    async function Page() {
      return (
        <>
          <Disclosure icon={<Icon />} />
          <PageButton label="tree" />
        </>
      );
    }
    const html = await renderPage(<Page />);
    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("tree:open");

    await click(container, "#disclosure");
    expect(container.querySelector("#disclosure svg[data-icon]")).not.toBeNull();
  });

  // Its context makes it server HTML, like a component of a library.
  function Skeleton() {
    return <i data-skeleton={useContext(IconSize)}>skeleton</i>;
  }
  async function Late({ children }: { children: ReactNode }) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return <em>{children}</em>;
  }

  it("hydrates when a client component does not render Suspense content until later", async () => {
    async function Page() {
      return (
        <>
          <Disclosure
            icon={
              <React.Suspense fallback={<Skeleton />}>
                <Late>first </Late>
                <Skeleton />
                <React.Suspense fallback="loading">
                  <Late> second</Late>
                </React.Suspense>
              </React.Suspense>
            }
          />
          <PageButton label="tree" />
        </>
      );
    }
    const html = await renderPage(<Page />);
    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    // The rest of the page works, and nothing of the content shows before the component opens.
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("tree:open");
    expect(container.querySelector("em")).toBeNull();

    await click(container, "#disclosure");
    const content = container.querySelector("#disclosure")!.cloneNode(true) as Element;
    for (const script of content.querySelectorAll("script")) script.remove();
    expect(content.textContent).toBe("first skeleton second");
  });

  it("hydrates before content that a client component does not render has arrived", async () => {
    async function Slow() {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return <PageButton label="slow" />;
    }
    async function Page() {
      return (
        <Disclosure
          icon={
            <React.Suspense fallback="loading">
              <Slow />
            </React.Suspense>
          }
        />
      );
    }
    const page = await renderFarmServerTreePage(React, <Page />, {
      isolate: (node) => isolateFarmServerPageGraph(React, node),
    });
    const html = await new Response(await renderToReadableStream(routeTree(page))).text();
    // What the page has at first, and what comes later.
    const at = html.indexOf('<div hidden id="S:0">');
    expect(at).toBeGreaterThan(0);
    vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    let read!: (ended: boolean) => void;
    const { container, errors } = await hydratePage(html.slice(0, at), {
      follow: (reader) => (read = reader),
      arrived: () => true,
    });
    expect(errors).toEqual([]);
    await click(container, "#disclosure");
    expect(container.querySelector("#disclosure")!.textContent).toBe("loading");

    container.insertAdjacentHTML("beforeend", html.slice(at));
    await vi.waitFor(async () => {
      await act(async () => read(true));
      expect(container.querySelector("#disclosure")!.textContent).toContain("closed");
    });
    await click(container, "#header");
    expect(container.querySelector("#disclosure #page")!.textContent).toBe("slow:open");
    expect(errors.map((error) => (error as { digest?: string }).digest)).toEqual([
      "FARM_LATE_PAGE",
    ]);
  });

  it("hydrates when Suspense content that a client component does not render fails", async () => {
    async function Broken(): Promise<never> {
      throw new Error("broken");
    }
    async function Page() {
      return (
        <>
          <Disclosure
            icon={
              <React.Suspense fallback="loading">
                <Broken />
              </React.Suspense>
            }
          />
          <PageButton label="tree" />
        </>
      );
    }
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = await renderPage(<Page />);
    expect(log.mock.calls).toEqual([[new Error("broken")]]);
    // What failed on the server stays there.
    expect(html).not.toContain("broken");
    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("tree:open");
  });

  it("hydrates when Suspense content is ready and its fallback never rendered", async () => {
    async function Page() {
      return (
        <>
          <React.Suspense fallback={<Skeleton />}>
            <p id="ready">ready</p>
          </React.Suspense>
          <PageButton label="tree" />
        </>
      );
    }
    const html = await renderPage(<Page />);
    expect(html).not.toContain("skeleton");
    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("tree:open");
    expect(container.querySelector("#ready")!.textContent).toBe("ready");
  });

  it("keeps a client component whose props do not serialize as server HTML", async () => {
    async function Page() {
      return (
        <>
          <Callback onPick={() => {}} />
          <PageButton label="tree" />
        </>
      );
    }
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const html = await renderPage(<Page />);
    expect(html).toMatch(/<f-html[^>]*><button id="callback"/);
    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("tree:open");
  });

  it("gives client components the values the server passed", async () => {
    const values = {
      createdAt: new Date(0),
      image: undefined,
      roles: new Set(["admin"]),
      prices: new Map([["a", 12n]]),
      // Data of the app that looks like a part of the tree.
      data: [{ $: ".script", $c: "alert(1)" }, { $: "L" }, { $c: "text" }],
      names: JSON.parse('{ "__proto__": { "admin": true }, "last": 1 }') as object,
    };
    const seen: unknown[] = [];
    function SessionSource(props: typeof values) {
      seen.push(props);
      return <p>{props.createdAt.toISOString()}</p>;
    }
    const reference = "/src/session.tsx";
    modules[reference] = { __farm_client_boundary_originals__: { Session: SessionSource } };
    const Session = createFarmIsolatedClientBoundary(
      React,
      SessionSource,
      reference,
      "Session",
      "load",
    );
    async function Page() {
      return <Session {...values} />;
    }
    const html = await renderPage(<Page />);
    seen.length = 0;
    const { errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    expect(html).not.toContain("<f-html");
    expect(seen[0]).toStrictEqual(values);
    expect(Object.keys((seen[0] as typeof values).names)).toEqual(["__proto__", "last"]);
  });

  it("writes host elements with their props beside their tag", async () => {
    const Row = ({ name }: { name: string }) => <li className="row">{name}</li>;
    const html = await renderPage(
      <ul hidden={undefined} {...{ $c: "no attribute", $k: "nor this" }}>
        {["a", "b"].map((name) => (
          <Row key={name} name={name} />
        ))}
        <li key="last">
          <br />
        </li>
      </ul>,
    );
    const payload = html.match(/<script type="f\/tree">(.*?)<\/script>/)?.[1];
    const row = (name: string) => ({
      $: "f",
      k: name,
      c: { $: ".li", className: "row", $c: name },
    });
    expect(JSON.parse(payload ?? "")).toEqual({
      v: 2,
      t: { $: ".ul", $c: [[row("a"), row("b")], { $: ".li", $k: "last", $c: { $: ".br" } }] },
    });
    const { errors } = await hydratePage(html);
    expect(errors).toEqual([]);
  });

  it("passes an object that a prop holds twice", async () => {
    const user = { name: "Ada" };
    type Users = { users: Record<"author" | "editor", typeof user> };
    const Names = createFarmIsolatedClientBoundary(
      React,
      ({ users }: Users) => <p>{`${users.author.name} ${users.editor.name}`}</p>,
      "/src/names.tsx",
      "Names",
      "load",
    );
    const html = await renderPage(<Names users={{ author: user, editor: user }} />);
    expect(html).not.toContain("<f-html");
    expect(html).toContain('{"author":{"name":"Ada"},"editor":{"name":"Ada"}}');
  });

  it("writes a promise in Suspense content once", async () => {
    const later = (node: ReactNode) =>
      new Promise<ReactNode>((resolve) => setTimeout(() => resolve(node), 1));
    const html = await renderPage(
      <React.Suspense fallback="loading">
        <div>
          {later(<b>first</b>)}
          <i>second</i>
        </div>
      </React.Suspense>,
    );
    const page = html.replace(/<script.*?<\/script>/g, "").replace(/<!--.*?-->/g, "");
    expect(page).toContain('<div id="__farm_page__"><div><b>first</b><i>second</i></div></div>');
  });

  it("keeps an error in Suspense content away from the page", async () => {
    function Broken(): ReactNode {
      throw new Error("broken");
    }
    const page = await renderFarmServerTreePage(
      React,
      <main>
        <h1>title</h1>
        <React.Suspense fallback={<p>loading</p>}>
          <Broken />
        </React.Suspense>
      </main>,
      { isolate: (node) => isolateFarmServerPageGraph(React, node) },
    );
    const errors: unknown[] = [];
    const stream = await renderToReadableStream(routeTree(page), {
      onError: (error) => void errors.push(error),
    });
    const html = await new Response(stream).text();
    expect(html).toContain("<h1>title</h1>");
    // The browser renders the content again.
    expect(html).toMatch(/<!--\$!-->.*<p>loading<\/p>/s);
    expect(errors).toEqual([new Error("broken")]);
  });

  it("reports only the error of the page when a part beside it fails later", async () => {
    async function Later() {
      await new Promise((resolve) => setTimeout(resolve, 1));
      throw new Error("later");
    }
    function Now(): ReactNode {
      throw new Error("now");
    }
    await expect(
      renderPage(
        <>
          <Later />
          <Now />
        </>,
      ),
    ).rejects.toThrow("now");
    // Vitest fails on a rejection that nothing handles.
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it("holds a Link as its anchor, with no server HTML wrapper between it and its parent", async () => {
    async function Page() {
      return (
        <>
          <nav className="grid divide-x">
            <Link href="/docs" className="first:ps-0">
              Docs
            </Link>
            <Link href="/blog" prefetch="intent" replace>
              <strong>Blog</strong>
            </Link>
          </nav>
          <PageButton label="tree" />
        </>
      );
    }
    const html = await renderPage(<Page />);
    expect(html).not.toContain("<f-html");
    expect(html).toContain(
      '<nav class="grid divide-x"><a class="first:ps-0" href="/docs" data-farm-link=""',
    );

    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    const links = Array.from(container.querySelectorAll("nav > a[data-farm-link]"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/docs", "/blog"]);
    expect(links[1]!.getAttribute("data-farm-prefetch")).toBe("intent");
    expect(links[1]!.hasAttribute("data-replace")).toBe(true);
    expect(links[1]!.innerHTML).toBe("<strong>Blog</strong>");
    await click(container, "#header");
    expect(container.querySelector("#page")!.textContent).toBe("tree:open");
  });

  it("keeps a Link given an event handler as server HTML", async () => {
    async function Page() {
      return (
        <>
          <Link href="/docs" onClick={() => {}}>
            Docs
          </Link>
          <PageButton label="tree" />
        </>
      );
    }
    const html = await renderPage(<Page />);
    expect(html).toMatch(/<f-html[^>]*><a href="\/docs" data-farm-link=""/);
    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    expect(container.querySelector("a[data-farm-link]")!.textContent).toBe("Docs");
  });

  it("wraps the nearest element outside a table when a cell cannot be represented", async () => {
    function Cell() {
      useState(0);
      return <td>cell</td>;
    }
    async function Page() {
      return (
        <section>
          <table>
            <tbody>
              <tr>
                <Cell />
              </tr>
            </tbody>
          </table>
          <PageButton label="tree" />
        </section>
      );
    }
    const html = await renderPage(<Page />);
    expect(html).toContain("<section><f-html");
    expect(html).toMatch(/<f-html[^>]*><table>/);
    const { container, errors } = await hydratePage(html);
    expect(errors).toEqual([]);
    expect(container.querySelector("td")!.textContent).toBe("cell");
  });

  it("propagates errors thrown by the page", async () => {
    const control = Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NOT_FOUND" });
    async function Missing(): Promise<ReactNode> {
      throw control;
    }
    async function Page() {
      return (
        <Frame>
          <Missing />
        </Frame>
      );
    }
    await expect(
      renderFarmServerTreePage(React, <Page />, {
        isolate: (node) => isolateFarmServerPageGraph(React, node),
      }),
    ).rejects.toBe(control);
  });

  it("rebuilds a page from navigation HTML and re-renders it on a module update", async () => {
    const html = await renderPage(<HomePage />);
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const { runtime, ServerHtml } = createClientRuntime();
    const page = await createFarmServerTreeElement(
      React,
      container.querySelector("#__farm_page__")!.innerHTML,
      { load, ServerHtml, key: "/" },
    );
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      root = hydrateRoot(container, routeTree(page));
    });
    mountedRoots.push(root);
    expect(container.querySelector("#page")!.textContent).toBe("page:closed");

    function NextPageButton({ label }: { label: string }) {
      return <button id="page">{label}:updated</button>;
    }
    await act(async () => {
      expect(
        runtime.updateModule("/src/page-button.tsx", {
          __farm_client_boundary_originals__: { PageButton: NextPageButton },
        }),
      ).toBe(1);
    });
    expect(container.querySelector("#page")!.textContent).toBe("page:updated");
  });

  it("returns null for a page without a server tree", async () => {
    const { ServerHtml } = createClientRuntime();
    expect(await createFarmServerTreeElement(React, "<p>static</p>", { load, ServerHtml })).toBe(
      null,
    );
  });

  describe("with island values (islands mode)", () => {
    // Islands mode runs on islx: the functions its generated code imports.
    const islandsTree = (page: ReactNode) =>
      islands.wrapFarmIsolatedClientGraph(
        React,
        <Layout>
          <div id="__farm_page__">{page}</div>
        </Layout>,
      );
    const islandsServerHtml = () =>
      islands.createFarmServerPageBoundary(
        React,
        islands.createFarmIsolatedHydrationRuntime({
          load,
          schedule: async ({ hydrate }) => hydrate(),
        }),
      );
    const items = Array.from({ length: 120 }, (_, index) => ({
      id: `item-${index}`,
      label: `Catalog entry ${index} with a description long enough to matter`,
    }));
    function CatalogSource({ items }: { items: Array<{ id: string; label: string }> }) {
      const panel = usePanel();
      return <p id="catalog">{`${items.length} items, ${panel.open ? "open" : "closed"}`}</p>;
    }
    modules["/src/catalog.tsx"] = {
      Catalog: CatalogSource,
      __farm_client_boundary_originals__: { Catalog: CatalogSource },
    };
    // Islands mode compiles client components to islx islands.
    const Catalog = createIsland(CatalogSource, "/src/catalog.tsx", "Catalog", "load");
    async function ShopPage() {
      await Promise.resolve();
      return (
        <main>
          <h1>Shop</h1>
          <Catalog items={items} />
        </main>
      );
    }
    installFarmIslandValues();
    installFarmIslandsServer();
    const valueKeys = (html: string) =>
      [...html.matchAll(/<script type="f\/value" name="([0-9a-z]{14})"/g)].map(
        (match) => match[1]!,
      );
    async function renderValuesPage(
      headers: Record<string, string> = {},
      element: ReactNode = <ShopPage />,
    ) {
      const request = new Request("http://localhost/shop", { headers });
      _setCurrentRequestResolver(() => request);
      try {
        const page = await islands.renderFarmServerTreePage(React, element, {
          isolate: (node) => islands.isolateFarmServerPageGraph(React, node),
        });
        const stream = await renderToReadableStream(islandsTree(page));
        await stream.allReady;
        return await new Response(stream).text();
      } finally {
        _setCurrentRequestResolver(undefined);
      }
    }

    afterEach(() => {
      delete (globalThis as Record<symbol, unknown>)[Symbol.for("islx.values")];
    });

    it("sends a large prop once, before the payload, and hydrates with it", async () => {
      const html = await renderValuesPage();
      const payload = /<script type="f\/tree">([^<]*)<\/script>/.exec(html)![1]!;
      expect(payload).toContain('"$":"r"');
      expect(payload).not.toContain("Catalog entry 7 with");
      expect(valueKeys(html).length).toBeGreaterThan(0);
      expect(html.lastIndexOf('type="f/value"')).toBeLessThan(html.indexOf('type="f/tree"'));

      const container = document.createElement("div");
      container.innerHTML = html;
      document.body.append(container);
      const page = await islands.createFarmServerTreeElement(
        React,
        container.querySelector("#__farm_page__")!,
        { load, ServerHtml: islandsServerHtml() },
      );
      const errors: unknown[] = [];
      let root!: ReturnType<typeof hydrateRoot>;
      await act(async () => {
        root = hydrateRoot(container, islandsTree(page), {
          onRecoverableError: (error) => errors.push(error),
        });
      });
      mountedRoots.push(root);
      expect(errors).toEqual([]);
      expect(container.querySelector("#catalog")!.textContent).toBe("120 items, closed");
      // The page's client component reads the layout's context.
      await click(container, "#header");
      expect(container.querySelector("#catalog")!.textContent).toBe("120 items, open");
    });

    it("holds a Link as its anchor, with no server HTML wrapper between it and its parent", async () => {
      async function NavPage() {
        await Promise.resolve();
        return (
          <nav className="grid divide-x">
            <Link href="/docs" className="first:ps-0">
              Docs
            </Link>
            <Link href="/blog" prefetch="intent">
              Blog
            </Link>
          </nav>
        );
      }
      const html = await renderValuesPage({}, <NavPage />);
      expect(html).not.toContain("<f-html");
      expect(html).toMatch(
        /<nav class="grid divide-x"[^>]*><a class="first:ps-0" href="\/docs" data-farm-link=""/,
      );

      const container = document.createElement("div");
      container.innerHTML = html;
      document.body.append(container);
      const page = await islands.createFarmServerTreeElement(
        React,
        container.querySelector("#__farm_page__")!,
        { load, ServerHtml: islandsServerHtml() },
      );
      const errors: unknown[] = [];
      let root!: ReturnType<typeof hydrateRoot>;
      await act(async () => {
        root = hydrateRoot(container, islandsTree(page), {
          onRecoverableError: (error) => errors.push(error),
        });
      });
      mountedRoots.push(root);
      expect(errors).toEqual([]);
      const links = Array.from(container.querySelectorAll("nav > a[data-farm-link]"));
      expect(links.map((link) => link.getAttribute("href"))).toEqual(["/docs", "/blog"]);
      expect(links[1]!.getAttribute("data-farm-prefetch")).toBe("intent");
    });

    it("rebuilds navigation HTML that leaves out the values the browser holds", async () => {
      const first = await renderValuesPage();
      const keys = valueKeys(first);
      const store = getFarmIslandValueStore();
      store.ingest(Object.assign(document.createElement("div"), { innerHTML: first }));

      const navigation = await renderValuesPage({ "f-values": keys.join(",") });
      expect(valueKeys(navigation)).toEqual([]);
      expect(navigation.length).toBeLessThan(first.length - 5000);

      const page = await islands.createFarmServerTreeElement(
        React,
        Object.assign(document.createElement("div"), { innerHTML: navigation }).querySelector(
          "#__farm_page__",
        )!,
        { load, ServerHtml: islandsServerHtml() },
      );
      const container = document.createElement("div");
      document.body.append(container);
      const { createRoot } = await import("react-dom/client");
      const root = createRoot(container);
      await act(async () => root.render(islandsTree(page)));
      mountedRoots.push(root as unknown as ReturnType<typeof hydrateRoot>);
      expect(container.querySelector("#catalog")!.textContent).toBe("120 items, closed");
    });
  });

  describe("payload-only navigations", () => {
    async function renderRoute(element: ReactNode, payloadOnly: boolean) {
      const page = await renderFarmServerTreePage(React, element, {
        isolate: (node) => isolateFarmServerPageGraph(React, node),
        payloadOnly,
      });
      const stream = await renderToReadableStream(routeTree(page));
      await stream.allReady;
      return new Response(stream).text();
    }
    async function rebuild(html: string) {
      const source = Object.assign(document.createElement("div"), { innerHTML: html });
      const page = await createFarmServerTreeElement(
        React,
        source.querySelector("#__farm_page__")!,
        {
          load,
          ServerHtml: createClientRuntime().ServerHtml,
        },
      );
      expect(page).not.toBeNull();
      const container = document.createElement("div");
      document.body.append(container);
      const { createRoot } = await import("react-dom/client");
      const root = createRoot(container);
      await act(async () => root.render(routeTree(page)));
      mountedRoots.push(root as unknown as ReturnType<typeof hydrateRoot>);
      return container;
    }

    it("sends the payload without the page's HTML, and the browser rebuilds the same page", async () => {
      const full = await renderRoute(<HomePage />, false);
      const payloadOnly = await renderRoute(<HomePage />, true);
      expect(full).toContain("<h1>Hello</h1>");
      expect(payloadOnly).not.toContain("<h1>Hello</h1>");
      expect(payloadOnly).not.toContain('id="card"');
      expect(payloadOnly).toContain('type="f/tree" partial');

      const fromFull = await rebuild(full);
      const fromPayload = await rebuild(payloadOnly);
      // The same page, but for useId, which counts per root.
      const page = (container: Element) =>
        container.querySelector("#__farm_page__")!.innerHTML.replace(/data-uid="[^"]+"/g, "");
      expect(page(fromPayload)).toBe(page(fromFull));
      // Client components still read the layout's context.
      await click(fromPayload, "#header");
      expect(fromPayload.querySelector("#page")!.textContent).toBe("page:open");
    });

    it("waits for Suspense chunks and sends their payloads", async () => {
      async function Slow() {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return <PageButton label="slow" />;
      }
      async function Page() {
        return (
          <React.Suspense fallback={<p id="fallback">loading</p>}>
            <Slow />
          </React.Suspense>
        );
      }
      const payloadOnly = await renderRoute(<Page />, true);
      expect(payloadOnly).toContain('type="f/chunk"');
      // The fallback travels in the payload, not as HTML.
      expect(payloadOnly).not.toContain('<p id="fallback">');
      const container = await rebuild(payloadOnly);
      expect(container.querySelector("#page")!.textContent).toBe("slow:closed");
    });

    it("renders the page whole when a chunk fails, so its error boundary applies", async () => {
      async function Broken(): Promise<never> {
        throw new Error("chunk failed");
      }
      async function Page() {
        return (
          <React.Suspense fallback={<p>loading</p>}>
            <Broken />
          </React.Suspense>
        );
      }
      vi.spyOn(console, "error").mockImplementation(() => {});
      const page = await renderFarmServerTreePage(React, <Page />, {
        isolate: (node) => isolateFarmServerPageGraph(React, node),
        payloadOnly: true,
      });
      const stream = await renderToReadableStream(routeTree(page), { onError: () => {} });
      await stream.allReady;
      const html = await new Response(stream).text();
      expect(html).not.toContain('type="f/tree" partial');
    });
  });
});
