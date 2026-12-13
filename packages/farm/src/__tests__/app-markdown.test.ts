import { pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  FARM_MARKDOWN_CONTENT_TYPE,
  createFarmMarkdownErrorBody,
  createFarmMarkdownRouteModule,
  createFarmMarkdownSourceResponse,
  farmRequestWantsMarkdown,
  parseMarkdownFrontmatter,
  resolveMdxConfig,
} from "../app-markdown";
import * as markdown from "../markdown";
import {
  FARM_MARKDOWN_PAGE_CHECK_HEADER,
  _getFarmMarkdownPageCheckToken,
  _isFarmMarkdownPageCheck,
} from "../markdown";
import * as appMarkdownRuntime from "../app-markdown-runtime";

/** Runs `render` with the compiled pages the build gives its prerender server. */
async function withPrecompiledPages<T>(pages: Map<string, string>, render: () => Promise<T>) {
  const key = appMarkdownRuntime.FARM_MARKDOWN_PRECOMPILED_PAGES;
  const scope = globalThis as { [key]?: Map<string, string> };
  scope[key] = pages;
  try {
    return await render();
  } finally {
    delete scope[key];
  }
}

describe("markdown request negotiation and errors", () => {
  it("preserves the response helpers through both existing entry points", () => {
    expect(FARM_MARKDOWN_CONTENT_TYPE).toBe(markdown.FARM_MARKDOWN_CONTENT_TYPE);
    expect(createFarmMarkdownErrorBody).toBe(markdown.createFarmMarkdownErrorBody);
    expect(farmRequestWantsMarkdown).toBe(markdown.farmRequestWantsMarkdown);
    expect(appMarkdownRuntime.FARM_MARKDOWN_CONTENT_TYPE).toBe(markdown.FARM_MARKDOWN_CONTENT_TYPE);
    expect(appMarkdownRuntime.createFarmMarkdownErrorBody).toBe(
      markdown.createFarmMarkdownErrorBody,
    );
    expect(appMarkdownRuntime.farmRequestWantsMarkdown).toBe(markdown.farmRequestWantsMarkdown);
  });

  it("detects Markdown requests by extension or Accept header", () => {
    expect(farmRequestWantsMarkdown("/guide.md", null)).toBe(true);
    expect(farmRequestWantsMarkdown("/guide", "text/markdown")).toBe(true);
    expect(farmRequestWantsMarkdown("/guide", "text/markdown;q=0.9")).toBe(true);
    // A browser Accept header does not count as a Markdown request.
    expect(farmRequestWantsMarkdown("/guide", "text/html,application/xhtml+xml,*/*;q=0.8")).toBe(
      false,
    );
    expect(farmRequestWantsMarkdown("/guide", "text/markdown;q=0")).toBe(false);
    expect(farmRequestWantsMarkdown("/guide", null)).toBe(false);
  });

  it("builds a Markdown error body with an explanation and a link", () => {
    const body = createFarmMarkdownErrorBody(404, "/missing.md", "/");
    expect(body).toContain("# Page not found");
    expect(body).toContain("/missing.md");
    expect(body).toContain("](/)");
    expect(body.length).toBeGreaterThan(20);
    expect(createFarmMarkdownErrorBody(500, "/x")).toContain("Request failed (500)");
  });
});

describe("app markdown pages", () => {
  it("parses frontmatter from markdown sources", () => {
    const parsed = parseMarkdownFrontmatter(
      ["---", 'title: "About"', "description: Static content", "---", "# About"].join("\n"),
    );

    expect(parsed.frontmatter).toEqual({
      title: "About",
      description: "Static content",
    });
    expect(parsed.body).toContain("# About");
  });

  it("handles frontmatter without a trailing body", () => {
    const parsed = parseMarkdownFrontmatter(["---", "title: Empty", "---"].join("\n"));

    expect(parsed.frontmatter).toEqual({ title: "Empty" });
    expect(parsed.body).toBe("");
  });

  it("renders MDX with configured components", async () => {
    const mod = createFarmMarkdownRouteModule({
      filePath: "/app/about/page.mdx",
      source: [
        "---",
        "title: About Farm",
        "---",
        "# About Farm",
        "",
        "<Callout>Markdown-first pages</Callout>",
      ].join("\n"),
      components: {
        Callout: (props) => React.createElement("aside", { className: "callout" }, props.children),
      },
      config: resolveMdxConfig({ className: "content" }),
    });

    const element = await (mod.default as any)({});
    const html = renderToStaticMarkup(element);

    expect(mod.metadata).toMatchObject({
      title: "About Farm",
    });
    expect(html).toContain('class="content"');
    expect(html).toContain("<h1>About Farm</h1>");
    expect(html).toContain('<aside class="callout">Markdown-first pages</aside>');
  });

  it("reads literal route config exports, not ones in a code sample", async () => {
    const source = [
      "---",
      "title: Installation",
      "---",
      'export const dynamic = "force-static";',
      "export const revalidate = 120;",
      "export const ssg = true",
      "",
      "# Installation",
      "",
      "```tsx",
      'export const dynamic = "force-dynamic";',
      "```",
      "",
      "~~~~",
      "export const revalidate = 1;",
      "~~~~",
    ].join("\n");
    const mod = createFarmMarkdownRouteModule({ filePath: "/app/install/page.mdx", source });

    expect(mod).toMatchObject({ dynamic: "force-static", revalidate: 120, ssg: true });
    // The exports stay part of the page's MDX module.
    expect(renderToStaticMarkup(await (mod.default as any)({}))).toContain("<h1>Installation</h1>");

    const computed = createFarmMarkdownRouteModule({
      filePath: "/app/about/page.mdx",
      source: "export const revalidate = 60 * 60;\n\n# About\n",
    });
    expect(computed.revalidate).toBeUndefined();
    expect(computed.dynamic).toBeUndefined();
  });

  it("renders what evaluate from @mdx-js/mdx renders", async () => {
    const [{ evaluate }, jsxRuntime, { default: remarkGfm }] = await Promise.all([
      import("@mdx-js/mdx"),
      import("react/jsx-runtime"),
      import("remark-gfm"),
    ]);
    const Callout = (props: { children?: React.ReactNode; tone?: string }) =>
      React.createElement("aside", { "data-tone": props.tone }, props.children);
    const bodies = [
      "# Title\n\nA paragraph with **bold**, _emphasis_, `code` and a [link](/docs).\n",
      "| a | b |\n| - | :-: |\n| 1 | ~~2~~ |\n\n- [x] done\n- [ ] todo\n\nwww.example.com and a note[^1].\n\n[^1]: The note.\n",
      'export const name = "Farm";\nexport const dynamic = "force-static";\n\n# Hello {name}\n\n{1 + 1} items, {[1, 2].map((n) => <span key={n}>{n}</span>)}\n',
      '<Callout tone="warn">Read **this**</Callout>\n\n```ts\nconst value = 1;\n```\n\n> Quoted <Callout>inline</Callout>\n',
      'export function Local() { return <b>local</b>; }\n\n<Local />\n\n<div className="box">{String(import.meta.url)}</div>\n',
    ];
    for (const body of bodies) {
      const filePath = "/app/guide/page.mdx";
      const source = `---\ntitle: Guide\n---\n${body}`;
      // The page module's render before the build could hand it compiled code.
      const evaluated = await evaluate(body, {
        ...jsxRuntime,
        baseUrl: pathToFileURL(filePath),
        remarkPlugins: [remarkGfm],
      });
      const expected = renderToStaticMarkup(
        React.createElement(
          "article",
          { className: "farm-markdown", "data-farm-markdown-page": "" },
          React.createElement(evaluated.default, { components: { Callout } }),
        ),
      );
      const mod = createFarmMarkdownRouteModule({ filePath, source, components: { Callout } });
      expect(renderToStaticMarkup(await (mod.default as any)({}))).toBe(expected);

      // The code the build compiles for its prerender pass renders the same page.
      const precompiled = createFarmMarkdownRouteModule({
        filePath,
        source,
        components: { Callout },
      });
      const code = await appMarkdownRuntime.compileFarmMarkdownPage(body);
      const html = await withPrecompiledPages(new Map([[body, code]]), async () =>
        renderToStaticMarkup(await (precompiled.default as any)({})),
      );
      expect(html).toBe(expected);
    }
  });

  it("runs the code the build compiled for a page body instead of compiling it", async () => {
    const source = "---\ntitle: Guide\n---\n# Compiled at render time\n";
    const { body } = parseMarkdownFrontmatter(source);
    const code = (await appMarkdownRuntime.compileFarmMarkdownPage(body)).replace(
      "Compiled at render time",
      "Compiled by the build",
    );
    const render = (filePath: string, pageSource: string) =>
      (createFarmMarkdownRouteModule({ filePath, source: pageSource }).default as any)({});
    const [precompiled, other] = await withPrecompiledPages(new Map([[body, code]]), async () => [
      renderToStaticMarkup(await render("/app/guide/page.mdx", source)),
      // A body the build did not compile is compiled when it renders.
      renderToStaticMarkup(await render("/app/other/page.mdx", "# Not precompiled\n")),
    ]);
    expect(precompiled).toContain("<h1>Compiled by the build</h1>");
    expect(other).toContain("<h1>Not precompiled</h1>");
    // Without the build's code, as in a deployed server, the page compiles on its first render.
    expect(renderToStaticMarkup(await render("/app/guide/page.mdx", source))).toContain(
      "<h1>Compiled at render time</h1>",
    );
  });

  it("loads lazily configured components once, on the first render, and retries a failure", async () => {
    let loads = 0;
    const mod = createFarmMarkdownRouteModule({
      filePath: "/app/about/page.mdx",
      source: ["---", "title: About Farm", "---", "<Callout>Lazy</Callout>"].join("\n"),
      components: async () => {
        loads += 1;
        if (loads === 1) throw new Error("components failed to load");
        return {
          Callout: (props) => React.createElement("aside", null, props.children),
        };
      },
    });

    expect(mod.metadata).toMatchObject({ title: "About Farm" });
    expect(loads).toBe(0);
    await expect((mod.default as any)({})).rejects.toThrow("components failed to load");
    for (let render = 0; render < 2; render++) {
      expect(renderToStaticMarkup(await (mod.default as any)({}))).toContain("<aside>Lazy</aside>");
    }
    expect(loads).toBe(2);
  });

  it("serves raw source at the markdown route", async () => {
    const response = await createFarmMarkdownSourceResponse({
      request: new Request("https://farm.test/about.md"),
      config: resolveMdxConfig(undefined),
      resolveSource(pathname) {
        expect(pathname).toBe("/about");
        return {
          filePath: "/app/about/page.mdx",
          source: "# About\n\nRaw source.",
        };
      },
    });

    expect(response?.headers.get("content-type")).toContain("text/markdown");
    expect(response?.headers.get("x-farm-markdown-route")).toBe("/about");
    await expect(response?.text()).resolves.toBe("# About\n\nRaw source.");
  });

  it("leaves a page's route config exports out of its Markdown copy", async () => {
    const source = [
      "---",
      "title: About",
      "---",
      'export const dynamic = "force-static";',
      "export const revalidate = 300;",
      'export const name = "Farm";',
      "",
      "# About {name}",
      "",
      "```tsx",
      'export const dynamic = "force-dynamic";',
      "```",
    ].join("\r\n");
    const response = await createFarmMarkdownSourceResponse({
      request: new Request("https://farm.test/about.md"),
      config: resolveMdxConfig(undefined),
      resolveSource: () => ({ filePath: "/app/about/page.mdx", source }),
    });

    await expect(response?.text()).resolves.toBe(
      [
        "---",
        "title: About",
        "---",
        'export const name = "Farm";',
        "",
        "# About {name}",
        "",
        "```tsx",
        'export const dynamic = "force-dynamic";',
        "```",
      ].join("\r\n"),
    );
  });

  it("serves raw source through markdown content negotiation", async () => {
    const response = await createFarmMarkdownSourceResponse({
      request: new Request("https://farm.test/", {
        headers: {
          Accept: "text/html, text/markdown;q=0.9",
        },
      }),
      config: resolveMdxConfig(undefined),
      resolveSource(pathname) {
        expect(pathname).toBe("/");
        return {
          filePath: "/app/page.md",
          source: "# Curated home",
        };
      },
    });

    expect(response?.headers.get("content-type")).toContain("text/markdown");
    expect(response?.headers.get("content-location")).toBe("/index.md");
    expect(response?.headers.get("vary")).toBe("Accept");
    await expect(response?.text()).resolves.toBe("# Curated home");
  });

  it("checks the page as an outsider for a caller with a client address", async () => {
    const seen: Array<{ headers: string[] }> = [];
    const source = { filePath: "/app/office/page.md", source: "# Office" };
    const respond = (request: Request, clientAddress?: string) =>
      appMarkdownRuntime.createFarmMarkdownSourceResponse({
        request,
        config: resolveMdxConfig(undefined),
        clientAddress,
        resolveSource: () => source,
        renderPage(pageRequest) {
          seen.push({ headers: [...pageRequest.headers.keys()].sort() });
          // Stands in for an office IP allowlist: the anonymous check is refused.
          return new Response("office network only", { status: 403 });
        },
      });
    const negotiated = (headers: Record<string, string> = {}) =>
      new Request("https://farm.test/office", { headers: { accept: "text/markdown", ...headers } });

    for (const [request, clientAddress] of [
      [negotiated({ "x-real-ip": "10.0.0.5" }), undefined],
      [negotiated({ "x-forwarded-for": "10.0.0.5", forwarded: "for=10.0.0.5" }), undefined],
      [negotiated({ via: "1.1 office-proxy" }), undefined],
      [negotiated(), "10.0.0.5"],
      // A page-check header without this process's token marks nothing, and the token
      // vouches for headers only, never for the caller's address.
      [negotiated({ [FARM_MARKDOWN_PAGE_CHECK_HEADER]: "1", "x-real-ip": "10.0.0.5" }), undefined],
      [
        negotiated({ [FARM_MARKDOWN_PAGE_CHECK_HEADER]: _getFarmMarkdownPageCheckToken() }),
        "10.0.0.5",
      ],
    ] as const) {
      expect(await respond(request, clientAddress)).toBeNull();
    }
    expect(
      await (await respond(new Request("https://farm.test/office.md"), "10.0.0.5"))!.status,
    ).toBe(404);
    // Only the anonymous visitor's own headers reach the check, marked as Farm.js's own.
    expect(seen.map((entry) => entry.headers)).toEqual(
      Array(7).fill(["accept", "x-farm-markdown-page-check"]),
    );

    // The check's own request is already the anonymous visitor's: it renders the page's HTML
    // as that visitor, and the allowlist refuses it.
    seen.length = 0;
    const inner = await respond(
      negotiated(),
      appMarkdownRuntime.FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS,
    );
    expect(inner).toBeNull();
    expect(seen).toEqual([{ headers: ["accept", "x-farm-markdown-page-check"] }]);

    // It stays the anonymous visitor's when tracing instrumentation adds headers to it on the
    // way (`farm dev` sends it over HTTP), and only anonymous headers reach the page's render.
    seen.length = 0;
    const instrumented = await respond(
      negotiated({
        [FARM_MARKDOWN_PAGE_CHECK_HEADER]: _getFarmMarkdownPageCheckToken(),
        "sentry-trace": "0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-1",
        baggage: "sentry-trace_id=0af7651916cd43dd8448eb211c80319c,user.id=42",
        "x-datadog-trace-id": "1",
        cookie: "session=staff",
      }),
      appMarkdownRuntime.FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS,
    );
    expect(instrumented).toBeNull();
    expect(seen).toEqual([{ headers: ["accept", "sentry-trace", "x-farm-markdown-page-check"] }]);
  });

  it("serves an anonymous visitor the source only when the page itself renders", async () => {
    const source = { filePath: "/app/staff/page.md", source: "# Staff" };
    const pages: Request[] = [];
    const respond = (request: Request, page: Response) =>
      appMarkdownRuntime.createFarmMarkdownSourceResponse({
        request,
        config: resolveMdxConfig(undefined),
        clientAddress: appMarkdownRuntime.FARM_MARKDOWN_ANONYMOUS_CLIENT_ADDRESS,
        resolveSource: () => source,
        renderPage(pageRequest) {
          pages.push(pageRequest);
          return page;
        },
      });
    const negotiated = () =>
      new Request("https://farm.test/staff", {
        headers: { accept: "text/markdown", "if-none-match": '"v1"', range: "bytes=0-1" },
      });

    // A guard in page.tsx or layout.tsx answers the render with a redirect, a refusal or an
    // error; none of them is the page.
    for (const page of [
      new Response(null, { status: 307, headers: { location: "/sign-in" } }),
      new Response("denied", { status: 403 }),
      new Response("<h1>Error</h1>", { status: 500, headers: { "content-type": "text/html" } }),
      new Response("{}", { headers: { "content-type": "application/json" } }),
      // A layout that shows a sign-in prompt instead of its children answers 200, but
      // the page segment never renders.
      new Response("<main><p>Please sign in</p></main>", {
        headers: { "content-type": "text/html" },
      }),
    ]) {
      expect(await respond(negotiated(), page)).toBeNull();
    }
    const served = await respond(
      negotiated(),
      new Response(
        '<main><div id="__farm_page__" data-farm-segment="page"><h1>Staff</h1></div></main>',
        {
          headers: { "content-type": "text/html" },
        },
      ),
    );
    expect(served?.headers.get("cache-control")).toContain("public");
    await expect(served!.text()).resolves.toBe("# Staff");
    // The page's whole HTML, unredirected, without the caller's validators or range.
    for (const request of pages) {
      expect(new URL(request.url).pathname).toBe("/staff");
      expect(request.method).toBe("GET");
      expect(request.redirect).toBe("manual");
      // Rendered to the end: only Farm's own check carries this process's token.
      expect([...request.headers]).toEqual([
        ["accept", "text/html"],
        [FARM_MARKDOWN_PAGE_CHECK_HEADER, _getFarmMarkdownPageCheckToken()],
      ]);
      expect(_isFarmMarkdownPageCheck(request.headers.get(FARM_MARKDOWN_PAGE_CHECK_HEADER))).toBe(
        true,
      );
    }
  });

  it("ignores a page-check header a client sends", () => {
    for (const value of [undefined, null, "", "1", "true", ["a", "b"]]) {
      expect(_isFarmMarkdownPageCheck(value as never)).toBe(false);
    }
    expect(_isFarmMarkdownPageCheck(`${_getFarmMarkdownPageCheckToken()}x`)).toBe(false);
  });

  it("ignores content negotiation when markdown has zero preference", async () => {
    const response = await createFarmMarkdownSourceResponse({
      request: new Request("https://farm.test/about", {
        headers: {
          Accept: "text/markdown;q=0",
        },
      }),
      config: resolveMdxConfig(undefined),
      resolveSource() {
        throw new Error("resolveSource should not be called");
      },
    });

    expect(response).toBeNull();
  });

  it("allows raw markdown routes to be disabled", async () => {
    const response = await createFarmMarkdownSourceResponse({
      request: new Request("https://farm.test/about.md"),
      config: resolveMdxConfig({ markdownRoutes: false }),
      resolveSource() {
        return {
          filePath: "/app/about/page.mdx",
          source: "# About",
        };
      },
    });

    expect(response).toBeNull();
  });

  it("fast-paths markdown route config extraction when no export keyword is present and keeps module.source intact", async () => {
    const {
      createFarmMarkdownRouteModule,
      readFarmMarkdownRouteConfig,
      withoutFarmMarkdownRouteConfig,
    } = await import("../app-markdown-runtime");
    const plainSource =
      "---\ntitle: Quickstart\ndescription: Get started fast\n---\n\n# Quickstart\n\nPlain body.\n";
    expect(readFarmMarkdownRouteConfig(plainSource)).toEqual({});
    expect(withoutFarmMarkdownRouteConfig(plainSource)).toBe(plainSource);

    const mod = createFarmMarkdownRouteModule({
      source: plainSource,
      filePath: "src/app/docs/page.mdx",
    });
    expect(mod.source).toBe(plainSource);
    expect(mod.metadata).toEqual({
      title: "Quickstart",
      description: "Get started fast",
      source: "src/app/docs/page.mdx",
    });

    const configuredSource = "export const revalidate = 60;\n\n# Cached\n";
    expect(readFarmMarkdownRouteConfig(configuredSource)).toEqual({ revalidate: 60 });
    expect(withoutFarmMarkdownRouteConfig(configuredSource)).toBe("\n# Cached\n");
  });
});
