import React, { act, createContext, useContext, useId, useState, type ReactNode } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFarmIsolatedClientBoundary,
  isolateFarmServerPageGraph,
  wrapFarmIsolatedClientGraph,
} from "../client/isolated-boundary";
import { createFarmServerTreeLayout } from "../client/server-tree";
import { renderFarmServerTreeLayout } from "../client/server-tree-render";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Read by server components, which a tree cannot describe then. */
const Time = createContext("noon");

const Session = createContext<{ name: string; visits: number; visit(): void } | null>(null);

// Client modules, compiled the way the isolated-boundary transform does.
function ProviderSource({
  name,
  children,
}: {
  name: string;
  since?: unknown;
  children: ReactNode;
}) {
  const [visits, setVisits] = useState(0);
  const value = { name, visits, visit: () => setVisits(visits + 1) };
  return <Session.Provider value={value}>{children}</Session.Provider>;
}
function VisitsSource() {
  const session = useContext(Session);
  if (!session) throw new Error("Visits needs a Provider");
  return <button onClick={session.visit}>{`${session.name} ${session.visits}`}</button>;
}
const modules: Record<string, Record<string, unknown>> = Object.fromEntries(
  Object.entries({ Provider: ProviderSource, Visits: VisitsSource }).map(([name, Component]) => [
    `/src/${name}.tsx`,
    { [name]: Component, __farm_client_boundary_originals__: { [name]: Component } },
  ]),
);
const boundary = <Props,>(Component: React.ComponentType<Props>, name: string) =>
  createFarmIsolatedClientBoundary(
    React,
    Component as React.ComponentType<any>,
    `/src/${name}.tsx`,
    name,
    "load",
  ) as unknown as React.ComponentType<Props>;
const Provider = boundary(ProviderSource, "Provider");

async function renderLayout(
  Layout: React.ComponentType<any>,
  children: ReactNode,
  pattern = "/",
): Promise<React.ReactElement> {
  return renderFarmServerTreeLayout(React, Layout, { params: {} }, { children }, pattern, {
    isolate: (element) => isolateFarmServerPageGraph(React, element),
  });
}

async function toHtml(element: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(wrapFarmIsolatedClientGraph(React, element));
  await stream.allReady;
  return new Response(stream).text();
}

const options = {
  load: async (reference: string) => modules[reference]!,
  ServerHtml: ({ as: Tag, ...props }: { as: string }) => React.createElement(Tag, props),
};

describe("server tree layouts", () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  /** Hydrates `html` with what `render` returns, and reports what React had to correct. */
  async function hydrate(html: string, render: (container: HTMLElement) => Promise<ReactNode>) {
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = html;
    const element = await render(container);
    const errors: unknown[] = [];
    await act(async () => {
      root = hydrateRoot(container, wrapFarmIsolatedClientGraph(React, element), {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    return { container, errors };
  }

  it("hydrates an async layout from its tree, with the page below its provider", async () => {
    async function Layout({ children }: { children: ReactNode }) {
      const name = await Promise.resolve("Ada");
      return (
        <section>
          <h1>{name}</h1>
          <Provider name={name}>{children}</Provider>
        </section>
      );
    }
    const page = (Button: React.ComponentType) => (
      <main>
        <Button />
      </main>
    );
    const html = await toHtml(await renderLayout(Layout, page(VisitsSource)));
    // The payload names its layout, and comes right before the page.
    expect(html).toMatch(/<h1>Ada<\/h1><script type="f\/tree" name="\/">[^<]*<\/script><main>/);

    const { container, errors } = await hydrate(html, async (source) => {
      const layout = await createFarmServerTreeLayout(React, source, "/", options);
      return layout!.render({ children: page(VisitsSource) }) as ReactNode;
    });
    expect(errors).toEqual([]);
    const button = container.querySelector("button")!;
    expect(button.textContent).toBe("Ada 0");
    await act(async () => button.click());
    expect(button.textContent).toBe("Ada 1");
  });

  it("keeps the rest of a document's tree when the browser cannot rebuild a part of it", async () => {
    function Clock() {
      return <time>{useContext(Time)}</time>;
    }
    const Layout = ({ children }: { children: ReactNode }) => (
      <html lang="en">
        <body>
          <Provider name="Ada">{children}</Provider>
          <Clock />
        </body>
      </html>
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const html = await toHtml(await renderLayout(Layout, <main>page</main>));
    expect(html).toContain(
      '<f-html name="/:0" style="display:contents"><time>noon</time></f-html>',
    );
    expect(html.indexOf("<main>")).toBeLessThan(html.indexOf("<f-html"));
    // The pages are not in that part.
    expect(warn).not.toHaveBeenCalled();
  });

  it("shows the pages in its HTML, and says why, when it cannot rebuild what is around them", async () => {
    const Layout = ({ children }: { children: ReactNode }) => (
      <html lang="en">
        <body>
          <h1>app</h1>
          <Provider name="Ada" since={new (class Clock {})()}>
            {children}
          </Provider>
        </body>
      </html>
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const render = async () => toHtml(await renderLayout(Layout, <main>page</main>, "/shop"));
    const html = await render();
    expect(html).toMatch(/<h1>app<\/h1><f-html name="\/shop:0"[^>]*><main>page<\/main><\/f-html>/);
    // The payload is in the body that the browser hydrates.
    expect(html).toMatch(/<\/f-html><script type="f\/tree" name="\/shop">[^<]*<\/script><\/body>/);

    await render();
    const reasons = warn.mock.calls.map(([message]) => String(message));
    expect(reasons.filter((message) => message.includes("around its pages"))).toEqual([
      expect.stringContaining("the layout /shop around its pages: Provider gets a class instance."),
    ]);

    const source = new DOMParser().parseFromString(html, "text/html").body;
    const layout = (await createFarmServerTreeLayout(React, source, "/shop", options))!;
    const document = layout.render({ children: <main>next page</main> }) as React.ReactElement<any>;
    expect(document.type).toBe("html");
    expect(await toHtml(document)).toBe(html);
  });

  it("has its payload in a document that does not show the page", async () => {
    // Such as one that asks for a sign-in instead. It is markup alone.
    const Layout = () => (
      <html lang="en">
        <body>
          <p>Please sign in</p>
        </body>
      </html>
    );
    const html = await toHtml(await renderLayout(Layout, <main>page</main>, "/account"));
    expect(html).toMatch(
      /<p>Please sign in<\/p><script type="f\/tree" name="\/account">[^<]*<\/script><\/body>/,
    );
    const source = new DOMParser().parseFromString(html, "text/html").body;
    const layout = (await createFarmServerTreeLayout(React, source, "/account", options))!;
    expect(await toHtml(layout.render({ children: <main>page</main> }) as ReactNode)).toBe(html);
  });

  it("gives the trees of a page ids of their own", async () => {
    const Field = ({ name }: { name: string }) => <input id={useId()} name={name} />;
    const Layout = ({ children }: { children: ReactNode }) => (
      <form>
        <Field name="layout" />
        {children}
      </form>
    );
    const inner = await renderLayout(Layout, <i />, "/shop-a");
    const html = await toHtml(await renderLayout(Layout, inner, "/shop/a"));
    const ids = Array.from(html.matchAll(/<input id="([^"]+)"/g), ([, id]) => id);
    expect(ids).toEqual(["__2fshop_2faS_1_", "__2fshop_2daS_1_"]);
  });

  it("reads its own payload and parts from a page with several trees", async () => {
    const Part = ({ of }: { of: string }) => <b>{useContext(Time) && of}</b>;
    const Outer = ({ children }: { children: ReactNode }) => (
      <div>
        <Part of="outer" />
        {children}
      </div>
    );
    const Inner = ({ children }: { children: ReactNode }) => (
      <p>
        <Part of="inner" />
        {children}
      </p>
    );
    const inner = await renderLayout(Inner, "page", "/shop");
    const html = await toHtml(await renderLayout(Outer, inner, "/"));
    const source = new DOMParser().parseFromString(html, "text/html").body;
    const rebuild = async (pattern: string, children: ReactNode) =>
      (await createFarmServerTreeLayout(React, source, pattern, options))!.render({ children });
    expect(await toHtml(await rebuild("/", await rebuild("/shop", "page")))).toBe(html);
    expect(await createFarmServerTreeLayout(React, source, "/other", options)).toBeNull();
  });
});
