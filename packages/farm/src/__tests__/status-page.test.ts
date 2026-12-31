import { describe, expect, it, vi } from "vitest";
import { createFarmStatusPageProps, readFarmStatusRoute } from "../client/status-page";
import {
  generateFarmClientStatusModule,
  type FarmClientStatusPage,
} from "../nitro/client-status-module";
import { generateClientHydrationEntry } from "../nitro/universal-build";
import { REACT_RENDERER, type FarmRenderer } from "../renderer";
import {
  createFarmStatusRoute,
  createFarmStatusTree,
  serializeFarmStatusError,
} from "../server/status-page";

describe("the error an error page's document carries", () => {
  it("holds the message only when the page shows it", () => {
    const error = new TypeError(`postgres://admin:"hunter2"@db <down> & out`);
    expect(serializeFarmStatusError(error, "<h1>Something broke</h1>")).toEqual({
      message: "Internal Server Error",
    });
    // Renderers escape quotes in their own ways.
    for (const [quote, open, close] of [
      ["&quot;", "&lt;", "&gt;"],
      ['"', "&lt;", ">"],
    ]) {
      const html = `<p>postgres://admin:${quote}hunter2${quote}@db ${open}down${close} &amp; out</p>`;
      expect(serializeFarmStatusError(error, html)).toEqual({ message: error.message });
    }
    expect(serializeFarmStatusError(new Error(""), "<p></p>").message).toBe(
      "Internal Server Error",
    );
  });

  it("is whole in development", () => {
    const error = new TypeError("broken");
    expect(serializeFarmStatusError(error, null)).toEqual({
      message: "broken",
      name: "TypeError",
      stack: error.stack,
    });
  });

  it("keeps a digest, and what a page threw instead of an error", () => {
    expect(serializeFarmStatusError(Object.assign(new Error("x"), { digest: "d1" }), "")).toEqual({
      message: "Internal Server Error",
      digest: "d1",
    });
    expect(serializeFarmStatusError("out of stock", "<p>out of stock</p>")).toEqual({
      message: "out of stock",
      thrown: true,
    });
    expect(serializeFarmStatusError(null, "")).toEqual({ message: "Internal Server Error" });
  });
});

describe("the route of an error or not-found page", () => {
  const serverLayout = { pattern: "/", Component: null };

  it("is there only when something on the page runs in the browser", () => {
    expect(createFarmStatusRoute({ key: "not-found" }, [serverLayout])).toBeNull();
    expect(createFarmStatusRoute({ key: "not-found", islands: true }, [serverLayout])).toEqual({
      key: "not-found",
      page: false,
      islands: true,
      strategy: "load",
      layouts: ["/"],
    });
    expect(
      createFarmStatusRoute({ key: "not-found" }, [
        serverLayout,
        { pattern: "/shop", Component: null, shouldHydrate: true, islandStrategy: "idle" },
      ]),
    ).toEqual({
      key: "not-found",
      page: false,
      islands: false,
      strategy: "idle",
      layouts: ["/", "/shop"],
    });
  });

  it("reaches the browser in the page props, which render the page without it", () => {
    const load = async () => () => null;
    const route = createFarmStatusRoute({ key: "error:/shop", shouldHydrate: true }, [
      serverLayout,
    ])!;
    const props = {
      __farmStatus: route,
      params: { id: "1" },
      path: "/shop/1",
      error: serializeFarmStatusError(new Error("broken"), "<p>broken</p>"),
    };
    expect(readFarmStatusRoute(props, "/shop/1", { "error:/shop": load })).toEqual({
      path: "/shop/1",
      layouts: ["/"],
      params: { id: "1" },
      route: {
        pattern: "error:/shop",
        navigation: "html-fragment",
        pageShouldHydrate: true,
        hasIsolatedClientBoundaries: false,
        islandStrategy: "load",
        load,
      },
    });
    expect(readFarmStatusRoute({ params: {} }, "/shop/1", {})).toBeNull();

    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    try {
      const pageProps = createFarmStatusPageProps(props) as {
        error: Error;
        reset: () => void;
      };
      expect(pageProps).toEqual({
        params: { id: "1" },
        path: "/shop/1",
        error: expect.objectContaining({ message: "broken" }),
        reset: expect.any(Function),
      });
      expect(pageProps.error).toBeInstanceOf(Error);
      pageProps.reset();
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders below a hydrating layout as an element any renderer takes, not a promise", async () => {
    const createElement = (type: unknown, props: unknown, ...children: unknown[]) => ({
      type,
      props,
      children,
    });
    const Layout = () => null;
    const plan = { key: "not-found" };
    const layouts = [{ pattern: "/", Component: Layout, shouldHydrate: true }];
    const tree = await createFarmStatusTree(
      {
        createElement,
        wrapClientGraph: (element) => element,
        wrapIslandProviders: async (element) => element,
        // The development server's is asynchronous.
        isolateServerPage: async (element) => element,
        renderServerTree: async (element) => element,
      },
      {
        element: "the page",
        plan,
        route: createFarmStatusRoute(plan, layouts)!,
        layouts,
        params: {},
      },
    );
    expect(tree).toMatchObject({
      props: { "data-farm-layout-pattern": "/" },
      children: [
        {
          type: Layout,
          props: { children: { props: { id: "__farm_page__" }, children: ["the page"] } },
        },
      ],
    });
  });

  it("leaves an app page's props as they are", () => {
    const props = { params: {}, error: "the page's own" };
    expect(createFarmStatusPageProps(props as never)).toBe(props);
  });
});

describe("the client of an app with pages that run in the browser", () => {
  const generate = (statusPages: FarmClientStatusPage[], renderer?: FarmRenderer) => {
    // Everything between the renderer and the status pages.
    const defaults = Array.from({ length: 10 }, () => undefined) as [];
    return generateClientHydrationEntry(
      [
        {
          pattern: "/",
          modulePath: "/app/src/app/page.tsx",
          relativePath: "page.tsx",
          pageShouldHydrate: true,
          islandStrategy: "load",
          hasIsolatedClientBoundaries: false,
          isolatedBoundaries: [],
        },
      ],
      [],
      [],
      "/app",
      "src",
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      [],
      renderer,
      ...defaults,
      statusPages,
    );
  };
  const page = (fields: Partial<FarmClientStatusPage>): FarmClientStatusPage => ({
    key: "error:/shop",
    errorPattern: "/shop",
    modulePath: "/app/src/app/shop/error.tsx",
    pageShouldHydrate: true,
    isolatedBoundaries: [],
    serverTree: false,
    ...fields,
  });

  it("puts the error pages it can render around a page React would remove", () => {
    const entry = generate([page({})]);
    expect(entry).toContain(
      '{ ...{"pattern":"/shop"}, load: farmStatusPageLoaders["error:/shop"] }',
    );
    expect(entry).toContain("createFarmPageBoundaryWrapper(React, {");
    for (const other of [
      generate([page({ key: "not-found", errorPattern: undefined })]),
      // All of it is server HTML; an island or a layout of it runs in the browser.
      generate([page({ pageShouldHydrate: false })]),
      // The other renderers leave a failed page's DOM as it was.
      generate([page({})], { ...REACT_RENDERER, name: "preact" }),
      generate([]),
    ]) {
      expect(other).not.toContain("ErrorPage");
    }
    // A redirect() in the browser needs a boundary in every app, but only React's.
    expect(generate([])).toContain("createFarmPageBoundaryWrapper(React, {");
    expect(generate([page({})], { ...REACT_RENDERER, name: "preact" })).not.toContain(
      "createFarmPageBoundaryWrapper",
    );
  });
});

describe("the client of an app whose pages are server HTML", () => {
  const errorPage = {
    key: "error:/",
    errorPattern: "/",
    modulePath: "/app/src/app/error.tsx",
    pageShouldHydrate: true,
    isolatedBoundaries: [],
    serverTree: false,
  };
  const generate = (statusPages: FarmClientStatusPage[]) => {
    const defaults = Array.from({ length: 13 }, () => undefined) as [];
    return generateClientHydrationEntry(
      [],
      [],
      [],
      "/app",
      "src",
      false,
      undefined,
      undefined,
      undefined,
      ...defaults,
      statusPages,
    );
  };

  it("stays without the renderer, which a module for such a page brings", () => {
    const plain = generate([]);
    expect(plain).not.toContain("react");
    expect(plain).not.toContain("farm-client-status");

    const entry = generate([errorPage]);
    expect(entry).toContain('import("./farm-client-status")');
    expect(entry).not.toContain("react-dom");
    expect(entry).not.toContain("error.tsx");

    const module = generateFarmClientStatusModule({
      pages: [errorPage],
      root: "/app",
      renderer: REACT_RENDERER,
      rendererImports: 'import React from "react";',
      islandsMode: false,
      islandTrees: true,
    });
    expect(module).toContain('"error:/": () => import("/app/src/app/error.tsx")');
    expect(module).not.toContain("internal/isolated-boundary");
  });
});
