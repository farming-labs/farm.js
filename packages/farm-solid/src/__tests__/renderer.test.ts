// @vitest-environment node

import { Writable } from "node:stream";
import {
  testDescriptor,
  testNativeTree,
  testServer,
  testServerQuery,
} from "@farm.js/renderer-tests";
import { createFarmNativeTreeResponse } from "@farm.js/core/internal/production-runtime";
import { Suspense, createResource, createSignal, createUniqueId } from "solid-js";
import { createComponent, escape, ssr, ssrAttribute, ssrHydrationKey } from "solid-js/web";
import { describe, expect, it } from "vitest";
import type { ServerQuery } from "@farm.js/core/server-query";
import { useServerQuery } from "../bindings";
import { solid } from "../index";
import * as serverRuntime from "../server";
import {
  createElement,
  generateHydrationScript,
  renderToPipeableStream,
  renderToReadableStream,
  renderToString,
} from "../server";
import {
  ELEMENT_PAGE_LAYOUT_HTML,
  LATE_CONTENT_HTML,
  LATE_CONTENT_SCRIPT,
  ROOT_RENDER_HTML,
  SERVER_LAYOUT_ISLAND_HTML,
  UNIQUE_ID_ISLAND_HTML,
} from "./unique-id-island.fixture";

testDescriptor({
  name: "solid",
  createDescriptor: solid,
  expected: {
    vite: "@farm.js/solid/vite",
    server: "@farm.js/solid/server",
    client: "@farm.js/solid/client",
    jsxImportSource: "solid-js",
    capabilities: {
      streaming: { node: true, web: true },
      functionComponents: true,
    },
  },
});

testServer(serverRuntime);
testNativeTree(serverRuntime, async (html) => {
  // As a mobile app's server answers a native-tier screen: the page's HTML read into a tree.
  const response = await createFarmNativeTreeResponse({
    request: new Request("https://app.example/trails", {
      headers: { accept: "application/vnd.farm.native+json" },
    }),
    renderPage: () =>
      new Response(
        `<!DOCTYPE html><html><head><title>Trails</title></head><body><div id="__farm_page__">${html}</div></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
    loadStylesheet: () => "",
  });
  return response.json();
});

testServerQuery({
  name: "solid",
  renderQuery(query) {
    const Account = () => {
      const account = useServerQuery(
        query as unknown as ServerQuery<undefined, { email: string }>,
        undefined,
      );
      return ssr(["<p>", "</p>"], escape(`account=${account.data?.email ?? "loading"}`));
    };
    return renderToString(createElement(Account, null));
  },
});

describe("Solid renderer", () => {
  it("streams FARMJS elements through Solid's Node adapter", async () => {
    const html = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          callback();
        },
      });
      destination.once("finish", () => resolve(Buffer.concat(chunks).toString("utf8")));
      destination.once("error", reject);

      const stream = renderToPipeableStream(createElement("p", null, "Streamed from Solid"), {
        onShellReady() {
          stream.pipe(destination);
        },
        onShellError: reject,
        onError: reject,
      });
    });

    expect(html).toContain("Streamed from Solid");
  });

  it("streams FARMJS elements through Solid's Web adapter", async () => {
    const stream = renderToReadableStream(createElement("p", null, "Solid Web stream"));

    await expect(new Response(stream).text()).resolves.toContain("Solid Web stream");
  });

  it("writes a layout's document tags so that they end at their first angle bracket", async () => {
    // What Solid compiles <html class="[&>body]:m-0"><body class="[&>main]:p-4">... to.
    const Layout = () =>
      ssr(
        [
          '<html lang="en" class="[&amp;>body]:m-0"><body class="[&amp;>main]:p-4"><main title="1 > 0">',
          "</main></body></html>",
        ],
        escape("2 > 1"),
      );
    const expected =
      '<html lang="en" class="[&amp;&gt;body]:m-0"><body class="[&amp;&gt;main]:p-4"><main title="1 > 0">2 > 1</main></body></html>';

    await expect(renderToString(createElement(Layout, null))).resolves.toBe(expected);
    await expect(
      new Response(renderToReadableStream(createElement(Layout, null))).text(),
    ).resolves.toBe(expected);
    const chunks: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const stream = renderToPipeableStream(createElement(Layout, null), {
        onShellReady() {
          stream.pipe({ write: (chunk: string) => chunks.push(chunk), end: resolve } as never);
        },
        onShellError: reject,
        onError: reject,
      });
    });
    expect(chunks.join("")).toBe(expected);
  });

  it("puts Farm's CSP nonce on the hydration data scripts it emits", async () => {
    function Data() {
      const [data] = createResource(async () => "value");
      return createComponent(Suspense, {
        get children() {
          return ssr(["<p>", "</p>"] as unknown as TemplateStringsArray, escape(data()) as string);
        },
      });
    }
    const scriptTags = (html: string) => html.match(/<script\b[^>]*>/g) ?? [];

    const html = await renderToString(createElement(Data, null), { nonce: "abc123" });
    expect(scriptTags(html).length).toBeGreaterThan(0);
    expect(scriptTags(html).every((tag) => tag.includes('nonce="abc123"'))).toBe(true);

    const streamed = await new Response(
      renderToReadableStream(createElement(Data, null), { nonce: "abc123" }),
    ).text();
    expect(scriptTags(streamed).length).toBeGreaterThan(0);
    expect(scriptTags(streamed).every((tag) => tag.includes('nonce="abc123"'))).toBe(true);

    const unsecured = await renderToString(createElement(Data, null));
    expect(unsecured).not.toContain("nonce=");
  });

  it("provides Solid's hydration bootstrap for server documents", () => {
    expect(generateHydrationScript()).toContain("window._$HY");
  });

  it("renders the elements a layout receives for its route slots", async () => {
    // What vite-plugin-solid compiles `<main><aside>{props.side}</aside>{props.children}</main>` to.
    function Layout(props: { children?: unknown; side?: unknown }) {
      return ssr(
        ["<main><aside>", "</aside>", "</main>"] as unknown as TemplateStringsArray,
        escape(props.side) as string,
        escape(props.children) as string,
      );
    }
    const slot = createElement(
      "div",
      { id: "__farm_slot_side__", "data-farm-route-slot": "side" },
      createElement("p", null, "side page"),
    );

    const html = await renderToString(
      createElement(Layout, { side: slot, children: createElement("p", null, "page body") }),
    );

    expect(html).toContain('data-farm-route-slot="side"');
    expect(html).toContain("side page");
    expect(html).toContain("page body");
    expect(html).not.toContain("undefined");
  });

  it("renders children passed as a prop, as core wraps layouts", async () => {
    // vite-plugin-solid compiles `<main class="shell"><nav>nav</nav>{props.children}</main>`
    // to this ssr()/escape() shape. Core wraps every layout as
    // createElement(Layout, { children: element }), so the child arrives as a
    // prop rather than positionally.
    function Layout(props: { children?: unknown }) {
      return ssr(
        ['<main class="shell"><nav>nav</nav>', "</main>"] as unknown as TemplateStringsArray,
        escape(props.children) as string,
      );
    }

    const page = createElement("p", null, "page body");
    const html = await renderToString(createElement(Layout, { children: page }));

    expect(html).toContain("page body");
    expect(html).not.toContain("undefined");
  });

  it("emits numeric scale without a px unit, matching React's unitless set", async () => {
    const html = await renderToString(
      createElement("div", { style: { scale: 1.5, opacity: 0.5, width: 100, zIndex: 3 } }),
    );

    expect(html).toMatch(/scale:\s*1\.5(?!px)/);
    expect(html).not.toMatch(/scale:\s*1\.5px/);
    expect(html).toMatch(/opacity:\s*0?\.5(?!px)/);
    expect(html).toMatch(/z-index:\s*3(?!px)/);
    expect(html).toMatch(/width:\s*100px/);
  });

  it("keeps translate and rotate unit-bearing, matching React's unitless set", async () => {
    const html = await renderToString(
      createElement("div", { style: { translate: 10, rotate: 45 } }),
    );

    expect(html).toMatch(/translate:\s*10px/);
    expect(html).toMatch(/rotate:\s*45px/);
  });

  it("writes the island root's render id when the root creates an id before its first element", async () => {
    // vite-plugin-solid compiles the island in client-island.test.tsx to this
    // ssr() shape. createUniqueId() takes the first id in the component's
    // context, so its first element's key no longer ends in "00".
    function UniqueIdIsland() {
      const id = createUniqueId();
      const [count] = createSignal(0);
      return ssr(
        [
          "<button",
          ' type="button"',
          ">count: <!--$-->",
          "<!--/--></button>",
        ] as unknown as TemplateStringsArray,
        ssrHydrationKey(),
        ssrAttribute("id", escape(id, true), false),
        escape(count()),
      );
    }

    const html = await renderToString(
      createElement(
        "div",
        { id: "__farm_page__", "data-farm-island": "page" },
        createElement(UniqueIdIsland),
      ),
    );

    expect(html).toBe(UNIQUE_ID_ISLAND_HTML);
  });

  it("keys a root render's outermost element after its children", async () => {
    const html = await renderToString(
      createElement(
        "div",
        { id: "root" },
        ...Array.from({ length: 10 }, (_, index) => createElement("span", null, String(index))),
      ),
    );

    expect(html).toBe(ROOT_RENDER_HTML);
  });

  it("streams late content after the page", async () => {
    const html = (parts: string[], ...values: unknown[]) =>
      ssr(parts as unknown as TemplateStringsArray, ...(values as string[]));
    const Late = (props: { name: string; delay: number; children?: unknown }) => {
      const [text] = createResource(
        () => new Promise<string>((resolve) => setTimeout(resolve, props.delay, props.name)),
      );
      return html(["<b>", "</b>", ""], escape(text()), escape(props.children));
    };
    const late = (name: string, delay: number, inner?: () => unknown) =>
      createComponent(Suspense, {
        fallback: html(["<i>Loading ", "</i>"], name) as never,
        get children() {
          return createComponent(Late, {
            name,
            delay,
            get children() {
              return inner?.();
            },
          }) as never;
        },
      });
    const Page = () => late("outer", 20, () => late("inner", 80));

    const streamed = await new Response(
      renderToReadableStream(
        createElement("main", null, createElement(Page), createElement("p", null, "After")),
      ),
    ).text();

    expect(streamed.replace(/<script>[^]*?<\/script>/g, "")).toBe(LATE_CONTENT_HTML);
    // What the script does with it depends on `_$HY.done`, which client.ts ends with the page load.
    expect(streamed).toContain(LATE_CONTENT_SCRIPT);
    expect(LATE_CONTENT_SCRIPT).toContain("_$HY.done?o.remove():o.replaceWith(n.content)");
  });

  it.each([
    ["an app error", new Error("early failure"), true],
    ["notFound()", Object.assign(new Error("FARM_NOT_FOUND"), { digest: "FARM_NOT_FOUND" }), false],
  ])("reports %s in content that ends before the shell is sent once", async (_, failure, sent) => {
    const Late = () => {
      const [ready] = createResource(
        () => new Promise<boolean>((resolve) => setTimeout(resolve, 0, true)),
      );
      if (ready()) throw failure;
      return ssr(["<b>late content</b>"] as never) as never;
    };
    const Slow = () => {
      // The content's timer is due before Solid gets to send the shell.
      const end = performance.now() + 20;
      while (performance.now() < end);
      return ssr(["<p>shell</p>"] as never) as never;
    };
    const page = createElement(
      "main",
      null,
      createElement(
        () =>
          createComponent(Suspense, {
            fallback: ssr(["<i>waiting</i>"] as never) as never,
            get children() {
              return createComponent(Late, {}) as never;
            },
          }) as never,
      ),
      createElement(() => createComponent(Slow, {}) as never),
    );
    const errors: unknown[] = [];
    const onError = (error: unknown) => void errors.push(error);
    const html = await new Response(renderToReadableStream(page, { onError })).text();
    expect(html).toContain("<p>shell</p>");
    expect(errors).toEqual([failure]);
    // The browser hears about an app error only.
    expect(html.includes(failure.message)).toBe(sent);
  });

  it("reports an error in late content, and finishes the rest of the page", async () => {
    const late = (name: string, delay: number, finish: () => string) => {
      const Late = () => {
        const [ready] = createResource(
          () => new Promise<boolean>((resolve) => setTimeout(resolve, delay, true)),
        );
        return ssr(["<b>", "</b>"] as never, ready() ? finish() : "") as never;
      };
      return createComponent(Suspense, {
        fallback: ssr(["<i>waiting for ", "</i>"] as never, name) as never,
        get children() {
          return createComponent(Late, {}) as never;
        },
      });
    };
    const missing = Object.assign(new Error("FARM_NOT_FOUND"), { digest: "FARM_NOT_FOUND" });
    const failure = new Error("late failure");
    const fail = (error: Error) => () => {
      throw error;
    };
    const page = () =>
      createElement(
        "main",
        null,
        createElement(() => late("missing", 5, fail(missing)) as never),
        createElement(() => late("failure", 10, fail(failure)) as never),
        createElement(() => late("fine", 20, () => "late content") as never),
      );
    const expectFinished = (html: string, errors: unknown[]) => {
      expect(errors).toEqual([missing, failure]);
      expect(html).toContain("<b>late content</b>");
      // The browser hears about an app error, for its error boundaries. Farm answers the other.
      expect(html).toContain("late failure");
      expect(html).not.toContain("FARM_NOT_FOUND");
    };

    const errors: unknown[] = [];
    const onError = (error: unknown) => void errors.push(error);
    expectFinished(await new Response(renderToReadableStream(page(), { onError })).text(), errors);

    errors.length = 0;
    const piped = await new Promise<string>((resolve, reject) => {
      let html = "";
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          html += String(chunk);
          callback();
        },
      });
      destination.once("finish", () => resolve(html));
      const stream = renderToPipeableStream(page(), {
        onShellReady() {
          stream.pipe(destination);
        },
        onShellError: reject,
        onError,
      });
    });
    expectFinished(piped, errors);
  });

  describe("server-only segments", () => {
    const template = (strings: string[]) => strings as unknown as TemplateStringsArray;

    // A layout Farm never ships to the browser, reading request data the way a
    // server-only layout reads middleware context.
    function AccountLayout(props: { children?: unknown }) {
      const [account] = createResource(async () => ({
        email: "a@example.com",
        token: "LAYOUT-SECRET",
      }));
      return createComponent(Suspense, {
        fallback: "loading",
        get children() {
          return ssr(
            template(["<section", "><p>", "</p>", "</section>"]),
            ssrHydrationKey(),
            escape(account()?.email),
            escape(props.children),
          );
        },
      });
    }

    function CounterPage() {
      const [data] = createResource(async () => ({ label: "PAGE-VALUE" }));
      return createComponent(Suspense, {
        fallback: "loading",
        get children() {
          return ssr(
            template(["<button", ' type="button">', "</button>"]),
            ssrHydrationKey(),
            escape(data()?.label),
          );
        },
      });
    }

    // The tree core builds: layout boundary, layout, then the page boundary.
    function document(page: { client: boolean; layoutClient?: boolean }) {
      return createElement(
        "div",
        { "data-farm-layout-boundary": "true", "data-farm-layout-pattern": "/" },
        createElement(AccountLayout, {
          children: createElement(
            "div",
            {
              id: "__farm_page__",
              "data-farm-segment": "page",
              "data-farm-client": page.client ? "true" : "false",
              ...(page.layoutClient ? { "data-farm-layout-client": "true" } : {}),
              "data-farm-island": "page",
            },
            createElement(CounterPage),
          ),
        }),
      );
    }

    const renderers = {
      string: (element: unknown) => renderToString(element),
      stream: (element: unknown) => new Response(renderToReadableStream(element)).text(),
    };

    it.each(Object.entries(renderers))(
      "keeps a server-only layout's resource out of the %s HTML when only the page hydrates",
      async (_name, render) => {
        const html = await render(document({ client: true }));

        expect(html).toContain("<p>a@example.com</p>");
        expect(html).not.toContain("LAYOUT-SECRET");
        // The hydrating page still serializes its resource and names its root.
        expect(html).toContain('{label:"PAGE-VALUE"}');
        expect(html).toMatch(/<div[^>]* id="__farm_page__"[^>]* data-farm-solid-render-id="\w+">/);
        expect(html).toMatch(/<button data-hk="\w+" type="button">PAGE-VALUE<\/button>/);
      },
    );

    it.each(Object.entries(renderers))(
      "serializes nothing into the %s HTML when neither the page nor a layout hydrates",
      async (_name, render) => {
        const html = await render(document({ client: false }));

        expect(html).toContain("<p>a@example.com</p>");
        expect(html).toMatch(/type="button">PAGE-VALUE<\/button>/);
        expect(html).not.toContain("LAYOUT-SECRET");
        expect(html).not.toContain('PAGE-VALUE"');
      },
    );

    it("keeps serializing a hydrating layout chain, which the browser renders", async () => {
      const html = await renderToString(document({ client: false, layoutClient: true }));

      expect(html).toContain('token:"LAYOUT-SECRET"');
      // Its server-only page stays server HTML inside the hydrated chain.
      expect(html).not.toContain('{label:"PAGE-VALUE"}');
    });

    it("renders a hydrating island inside a server-only layout", async () => {
      function Layout(props: { children?: unknown }) {
        const [account] = createResource(() => ({
          email: "a@example.com",
          token: "LAYOUT-SECRET",
        }));
        return ssr(
          template(["<section", "><p>", "</p>", "</section>"]),
          ssrHydrationKey(),
          escape(account()?.email),
          escape(props.children),
        );
      }
      // Compiled form of the island in client-island.test.tsx (see above).
      function UniqueIdIsland() {
        const id = createUniqueId();
        const [count] = createSignal(0);
        return ssr(
          template(["<button", ' type="button"', ">count: <!--$-->", "<!--/--></button>"]),
          ssrHydrationKey(),
          ssrAttribute("id", escape(id, true), false),
          escape(count()),
        );
      }

      const html = await renderToString(
        createElement(Layout, {
          children: createElement(
            "div",
            {
              id: "__farm_page__",
              "data-farm-segment": "page",
              "data-farm-client": "true",
              "data-farm-island": "page",
            },
            createElement(UniqueIdIsland),
          ),
        }),
      );

      expect(html).toBe(SERVER_LAYOUT_ISLAND_HTML);
    });

    it("counts a server page as one id of the layout that hydrates around it", async () => {
      // Compiled form of the layout in client-island.test.tsx (see above).
      function Layout(props: { children?: unknown }) {
        return ssr(
          template(["<section", "><b>Menu</b><!--$-->", "<!--/--></section>"]),
          ssrHydrationKey(),
          escape(props.children),
        );
      }
      // Made of elements, as Farm's own not-found page is.
      function NotFound() {
        return createElement(
          "main",
          null,
          createElement("h1", null, "404"),
          createElement("p", null, "Not found"),
        );
      }

      const html = await renderToString(
        createElement(
          "div",
          { "data-farm-layout-boundary": "true", "data-farm-layout-pattern": "/" },
          createElement(Layout, {
            children: createElement(
              "div",
              {
                id: "__farm_page__",
                "data-farm-segment": "page",
                "data-farm-client": "false",
                "data-farm-layout-client": "true",
                "data-farm-island": "page",
              },
              createElement(NotFound),
            ),
          }),
        ),
      );

      expect(html).toBe(ELEMENT_PAGE_LAYOUT_HTML);
    });
  });
});
