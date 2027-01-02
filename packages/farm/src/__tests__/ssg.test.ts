// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFarmMarkdownRouteModuleFromFile } from "../app-markdown";
import {
  analyzeStaticRouteCandidate,
  collectSSGPages,
  indexSSGPages,
  matchSSGPage,
  parseRouteRenderingDirective,
  resolveRouteRenderingConfig,
  createRouteRenderingConfigResolver,
} from "../ssg";
import type { RouteModule, StaticPathParams } from "../types";

const tempDirs = new Set<string>();

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

describe("route rendering config", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
      [...tempDirs].map(async (dir) => {
        await rm(dir, { recursive: true, force: true });
        tempDirs.delete(dir);
      }),
    );
  });

  it("keeps existing Farm SSG exports working", () => {
    expect(resolveRouteRenderingConfig({ ssg: true }).ssg).toBe(true);
    expect(resolveRouteRenderingConfig({ ssg: true, revalidate: 60 })).toMatchObject({
      ssg: true,
      revalidate: 60,
    });
  });

  it("supports Next-compatible dynamic and revalidate exports", () => {
    expect(resolveRouteRenderingConfig({ dynamic: "force-static" })).toMatchObject({
      ssg: true,
      dynamic: "force-static",
    });
    expect(resolveRouteRenderingConfig({ revalidate: 30 })).toMatchObject({
      ssg: true,
      revalidate: 30,
    });
    expect(
      resolveRouteRenderingConfig({
        ssg: true,
        revalidate: 30,
        dynamic: "force-dynamic",
      }),
    ).toMatchObject({
      ssg: false,
      dynamic: "force-dynamic",
    });
  });

  it("supports PPR and Next-compatible experimental_ppr without forcing SSG", () => {
    const experimentalPPR = { experimentalPPR: true };
    expect(
      resolveRouteRenderingConfig(
        { experimental_ppr: true, revalidate: 60 },
        undefined,
        experimentalPPR,
      ),
    ).toMatchObject({
      ssg: false,
      ppr: true,
      revalidate: 60,
    });
    expect(resolveRouteRenderingConfig({ ppr: true }, undefined, experimentalPPR)).toMatchObject({
      ssg: false,
      ppr: true,
    });
    expect(
      resolveRouteRenderingConfig(
        { ppr: true, dynamic: "force-dynamic" },
        undefined,
        experimentalPPR,
      ),
    ).toMatchObject({
      ssg: false,
      ppr: false,
      dynamic: "force-dynamic",
    });
  });

  it("keeps route PPR opt-ins inert unless experimental.ppr is enabled", () => {
    // Default (no options) matches a config without the flag.
    expect(resolveRouteRenderingConfig({ ppr: true })).toMatchObject({
      ssg: false,
      ppr: false,
    });
    expect(resolveRouteRenderingConfig({ experimental_ppr: true })).toMatchObject({
      ssg: false,
      ppr: false,
    });
    expect(
      resolveRouteRenderingConfig({ ppr: true }, undefined, { experimentalPPR: false }),
    ).toMatchObject({
      ssg: false,
      ppr: false,
    });
    // A disabled PPR route stays fully dynamic: revalidate must not silently
    // convert a page with Suspense holes into an ISR artifact.
    expect(resolveRouteRenderingConfig({ ppr: true, revalidate: 60 })).toMatchObject({
      ssg: false,
      ppr: false,
      revalidate: undefined,
    });
    // The "use ppr" directive is gated the same way as the exports.
    expect(resolveRouteRenderingConfig({}, `"use ppr; 30";`)).toMatchObject({
      ssg: false,
      ppr: false,
      revalidate: undefined,
    });
    expect(
      resolveRouteRenderingConfig({}, `"use ppr; 30";`, { experimentalPPR: true }),
    ).toMatchObject({
      ssg: false,
      ppr: true,
      revalidate: 30,
    });
  });

  it("parses top-of-file rendering directives", () => {
    expect(
      parseRouteRenderingDirective(`
        // leading comment
        "use client";
        "use ssg; 60;";

        export default function Page() {
          return null;
        }
      `),
    ).toMatchObject({
      ssg: true,
      revalidate: 60,
      dynamic: "force-static",
    });

    expect(parseRouteRenderingDirective(`'use ssr';`)).toMatchObject({
      ssg: false,
      ppr: false,
      dynamic: "force-dynamic",
    });

    expect(parseRouteRenderingDirective(`"use ppr; 30";`)).toMatchObject({
      ssg: false,
      ppr: true,
      revalidate: 30,
    });
  });

  it("lets explicit module exports override source directives", () => {
    expect(resolveRouteRenderingConfig({ ssg: false }, `"use ssg; 60";`)).toMatchObject({
      ssg: false,
      revalidate: undefined,
    });
  });

  it("detects request-independent static route candidates", () => {
    const source = `
      import type { PageProps } from "@farm.js/core";

      export default function AboutPage(_props: PageProps) {
        return <main>About Farm</main>;
      }
    `;

    expect(analyzeStaticRouteCandidate({}, source)).toEqual({
      candidate: true,
      blockers: [],
    });
  });

  it("keeps request-bound and explicitly configured routes out of suggestions", () => {
    expect(
      analyzeStaticRouteCandidate(
        {},
        `import { cookies } from "@farm.js/core";
         export default async function Account() { return (await cookies()).get("session"); }`,
      ),
    ).toMatchObject({
      candidate: false,
      blockers: ["the route reads request cookies"],
    });

    expect(
      analyzeStaticRouteCandidate(
        { dynamic: "force-dynamic" },
        `export const dynamic = "force-dynamic"; export default function Dashboard() {}`,
      ),
    ).toMatchObject({ candidate: false });

    expect(
      analyzeStaticRouteCandidate({}, `export default function Search({ searchParams }) {}`),
    ).toMatchObject({ candidate: false });

    expect(
      analyzeStaticRouteCandidate(
        {},
        `import { cookies as readCookies, useSearchParams } from "@farm.js/core";
         export default function Account(props: PageProps) {
           readCookies(); useSearchParams(); return props.middleware?.data ?? props.context;
         }`,
      ),
    ).toMatchObject({
      candidate: false,
      blockers: expect.arrayContaining([
        "the route reads request cookies",
        "the route reads URL search parameters",
        "the route reads middleware request data",
        "the route reads request context",
      ]),
    });

    expect(
      analyzeStaticRouteCandidate(
        {},
        `// cookies() and auth() are examples, not request reads.
         export default function Static() {
           const text = "searchParams cookies()";
           function auth() { return true; }
           return <Child searchParams={text} authenticated={auth()} />;
         }`,
      ),
    ).toEqual({ candidate: true, blockers: [] });

    expect(
      analyzeStaticRouteCandidate(
        {},
        `import Farm, { /* request API */ headers as readHeaders, cookies } from "@farm.js/core";
         const Page = (props) => {
           const { searchParams, middleware } = props;
           const value = \`https://farmjs.dev/${'${readHeaders?.().get("host")}'}\`;
           cookies?.();
           return value + searchParams.get("q") + middleware.data;
         };
         export default Page;`,
      ),
    ).toMatchObject({
      candidate: false,
      blockers: expect.arrayContaining([
        "the route reads request headers",
        "the route reads request cookies",
        "the route reads URL search parameters",
        "the route reads middleware request data",
      ]),
    });

    // Characters outside the BMP are two UTF-16 units: masking must stay aligned past them.
    expect(
      analyzeStaticRouteCandidate(
        {},
        `import { cookies } from "@farm.js/core";
         export default function Launch() {
           const label = "🚀🚀🚀🚀"; cookies(); // 🌾
           return \`${"${label}"} 🌱\` + headers();
         }`,
      ),
    ).toMatchObject({ candidate: false, blockers: ["the route reads request cookies"] });

    expect(
      analyzeStaticRouteCandidate(
        {},
        `import * as request from "https://example.test/request.js";
         const Page = function (props) {
           return request?.headers?.().get("x-demo") + props.context;
         };
         export { Page as default };`,
      ),
    ).toMatchObject({
      candidate: false,
      blockers: expect.arrayContaining([
        "the route reads request headers",
        "the route reads request context",
      ]),
    });
  });

  it("suggests static rendering without changing the route mode", async () => {
    const dir = await createTempDir("farm-static-candidate-");
    const pagePath = path.join(dir, "page.tsx");
    await writeFile(pagePath, `export default function About() { return <main>About</main>; }`);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await collectSSGPages(
      [
        {
          path: "/about",
          filePath: pagePath,
          isDynamic: false,
          pattern: "/about",
        },
      ],
      async () => ({}) as RouteModule,
    );

    expect(result).toEqual({ ssg: [], ssr: ["/about"] });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toContain("/about");
    expect(warn.mock.calls[0]?.[0]).toContain('dynamic = "force-static"');
  });

  it("suggests static rendering for a dynamic route that lists its params", async () => {
    const source = `export function generateStaticParams() { return [{ slug: ["intro"] }]; }
export default function Docs({ params }) { return <main>{params.slug}</main>; }`;
    const listed = { generateStaticParams: () => [{ slug: ["intro"] }] } as RouteModule;

    expect(analyzeStaticRouteCandidate(listed, source, { isDynamic: true })).toEqual({
      candidate: true,
      blockers: [],
    });
    expect(
      analyzeStaticRouteCandidate(
        { getStaticPaths: () => [{ slug: ["intro"] }] } as RouteModule,
        source,
        { isDynamic: true },
      ),
    ).toEqual({ candidate: true, blockers: [] });
    // Without the list there is nothing to prerender.
    expect(analyzeStaticRouteCandidate({}, source, { isDynamic: true })).toMatchObject({
      candidate: false,
      blockers: ["the route has dynamic path segments"],
    });
    // A dynamic route that reads request data is still left alone.
    expect(
      analyzeStaticRouteCandidate(
        listed,
        `import { cookies } from "@farm.js/core";
export default async function Docs() { return (await cookies()).get("theme"); }`,
        { isDynamic: true },
      ),
    ).toMatchObject({ candidate: false, blockers: ["the route reads request cookies"] });

    const dir = await createTempDir("farm-static-candidate-dynamic-");
    const pagePath = path.join(dir, "page.tsx");
    await writeFile(pagePath, source);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await collectSSGPages(
      [
        {
          path: "/docs/[[...slug]]",
          filePath: pagePath,
          isDynamic: true,
          pattern: "/docs/[[...slug]]",
        },
      ],
      async () => listed,
    );

    // A suggestion only: the route keeps rendering per request until it opts in.
    expect(result).toEqual({ ssg: [], ssr: ["/docs/[[...slug]]"] });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toContain("/docs/[[...slug]]");
    expect(warn.mock.calls[0]?.[0]).toContain('dynamic = "force-static"');
  });

  it("lists the pages experimental.staticPages may prerender, one per URL", async () => {
    const dir = await createTempDir("farm-static-pages-candidates-");
    const write = async (name: string, source: string) => {
      const filePath = path.join(dir, name);
      await writeFile(filePath, source);
      return filePath;
    };
    const home = await write("home.tsx", `export default function Home() { return <main />; }`);
    const auto = await write(
      "auto.tsx",
      `export const dynamic = "auto";
export default function About() { return <main />; }`,
    );
    const posts = await write(
      "posts.tsx",
      `export function generateStaticParams() { return [{ slug: "a" }, { slug: "b" }]; }
export default function Post({ params }) { return <main>{params.slug}</main>; }`,
    );
    const live = await write(
      "live.tsx",
      `export const dynamic = "force-dynamic";
export default function Live() { return <main />; }`,
    );
    const reads = await write(
      "reads.tsx",
      `import { cookies } from "@farm.js/core";
export default async function Reads() { return (await cookies()).get("theme"); }`,
    );
    const broken = await write(
      "broken.tsx",
      `export function generateStaticParams() { throw new Error("offline"); }
export default function Broken() { return <main />; }`,
    );
    const modules: Record<string, RouteModule> = {
      [auto]: { dynamic: "auto" } as RouteModule,
      [posts]: { generateStaticParams: () => [{ slug: "a" }, { slug: "b" }] } as RouteModule,
      [live]: { dynamic: "force-dynamic" } as RouteModule,
      [broken]: {
        generateStaticParams: () => {
          throw new Error("offline");
        },
      } as RouteModule,
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await collectSSGPages(
      [
        { path: "/", filePath: home, isDynamic: false, pattern: "/" },
        { path: "/about", filePath: auto, isDynamic: false, pattern: "/about" },
        { path: "/blog/[slug]", filePath: posts, isDynamic: true, pattern: "/blog/[slug]" },
        { path: "/live", filePath: live, isDynamic: false, pattern: "/live" },
        { path: "/reads", filePath: reads, isDynamic: false, pattern: "/reads" },
        { path: "/broken/[id]", filePath: broken, isDynamic: true, pattern: "/broken/[id]" },
      ],
      async (filePath) => modules[filePath] ?? ({} as RouteModule),
      { staticCandidates: true },
    );

    expect(result.ssg).toEqual([]);
    expect(result.staticCandidates?.map((page) => page.urlPath)).toEqual([
      "/",
      "/about",
      "/blog/a",
      "/blog/b",
    ]);
    expect(result.staticCandidates?.[2]).toMatchObject({ filePath: posts, params: { slug: "a" } });
    // Candidates replace the hint. A list that fails to load keeps its route on the server.
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toContain('Keeping "/broken/[id]" server-handled');
    expect(warn.mock.calls[0]?.[0]).toContain("offline");
  });

  it("can suppress static suggestions when locale routing must remain dynamic", async () => {
    const dir = await createTempDir("farm-static-candidate-i18n-");
    const pagePath = path.join(dir, "page.tsx");
    await writeFile(pagePath, `export default function About() { return <main>About</main>; }`);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await collectSSGPages(
      [{ path: "/about", filePath: pagePath, isDynamic: false, pattern: "/about" }],
      async () => ({}) as RouteModule,
      { suggestStaticRendering: false },
    );

    expect(result).toEqual({ ssg: [], ssr: ["/about"] });
    expect(warn).not.toHaveBeenCalled();
  });

  it("points docs adapter pages at docs.prerender instead of route config", async () => {
    const dir = await createTempDir("farm-static-candidate-docs-");
    const docsPage = path.join(dir, "docs-page.mdx");
    const appPage = path.join(dir, "page.tsx");
    await writeFile(docsPage, "# Guide\n");
    await writeFile(appPage, `export default function About() { return <main>About</main>; }`);
    const routes = [
      { path: "/docs/guide", filePath: docsPage, isDynamic: false, pattern: "/docs/guide" },
      { path: "/about", filePath: appPage, isDynamic: false, pattern: "/about" },
    ];
    const owns = (routePath: string) => routePath.startsWith("/docs/");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await collectSSGPages(routes, async () => ({}) as RouteModule, {
      docsAdapterRoutes: { owns, prerender: false },
    });

    const messages = warn.mock.calls.map(([message]) => String(message));
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("/about");
    expect(messages[0]).not.toContain("/docs/guide");
    expect(messages[1]).toBe(
      "[Farm.js] 1 docs page renders on each request. Set `docs.prerender: true` in farm.config.ts to prerender docs pages on Node and serverless targets.",
    );

    warn.mockClear();
    await collectSSGPages(routes, async () => ({}) as RouteModule, {
      docsAdapterRoutes: { owns, prerender: true },
    });
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("docs");
  });

  it("collects a Markdown page that exports static route config", async () => {
    const dir = await createTempDir("farm-ssg-markdown-");
    const page = async (name: string, source: string) => {
      const filePath = path.join(dir, name, "page.mdx");
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, source);
      return { path: `/${name}`, filePath, isDynamic: false, pattern: `/${name}` };
    };
    const routes = [
      await page("installation", 'export const dynamic = "force-static";\n\n# Installation\n'),
      await page("changelog", "export const revalidate = 300;\n\n# Changelog\n"),
      await page("about", "# About\n"),
      await page(
        "account",
        [
          'import { cookies } from "@farm.js/core/headers";',
          'export const dynamic = "force-static";',
          "",
          '# Hello {cookies().get("user")?.value}',
        ].join("\n"),
      ),
      await page("docs", 'export const dynamic = "force-static";\n\n# Docs\n'),
    ];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await collectSSGPages(
      routes,
      (filePath) => createFarmMarkdownRouteModuleFromFile(filePath),
      {
        docsAdapterRoutes: { owns: (routePath) => routePath === "/docs", prerender: false },
      },
    );

    expect(result.ssg).toEqual([
      { urlPath: "/installation", filePath: routes[0].filePath, params: {}, revalidate: undefined },
      { urlPath: "/changelog", filePath: routes[1].filePath, params: {}, revalidate: 300 },
    ]);
    // A page that reads cookies stays per request, and the docs runtime renders its own pages.
    expect(result.ssr).toEqual(["/about", "/account", "/docs"]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Static rendering disabled for "/account"'),
    );
  });

  it("keeps explicitly static routes dynamic when they read request data", async () => {
    const dir = await createTempDir("farm-request-bound-static-");
    const pagePath = path.join(dir, "page.tsx");
    const source = `
      import { getCurrentRequest } from "@farm.js/core/request";

      export const dynamic = "force-static";
      export default function TenantPage() {
        return <main>{getCurrentRequest().headers.get("x-tenant")}</main>;
      }
    `;
    await writeFile(pagePath, source);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(resolveRouteRenderingConfig({ dynamic: "force-static" }, source)).toMatchObject({
      ssg: false,
      dynamic: "force-static",
    });
    await expect(
      collectSSGPages(
        [{ path: "/tenant", filePath: pagePath, isDynamic: false, pattern: "/tenant" }],
        async () => ({ dynamic: "force-static" }) as RouteModule,
      ),
    ).resolves.toEqual({ ssg: [], ssr: ["/tenant"] });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Static rendering disabled for "/tenant"'),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("the current Request"));
  });

  it("collects static pages marked by source directives", async () => {
    const dir = await createTempDir("farm-ssg-directive-");
    const pagePath = path.join(dir, "page.tsx");
    await writeFile(
      pagePath,
      `
        "use ssg; 45";
        export default function Page() {
          return null;
        }
      `,
    );

    const result = await collectSSGPages(
      [
        {
          path: "/about",
          filePath: pagePath,
          isDynamic: false,
          pattern: "/about",
        },
      ],
      async () => ({}) as RouteModule,
    );

    expect(result.ssg).toEqual([
      {
        urlPath: "/about",
        filePath: pagePath,
        params: {},
        revalidate: 45,
      },
    ]);
    expect(result.ssr).toEqual([]);
  });
});

describe("dynamic SSG path materialization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const route = (pathPattern: string, filePath = `/virtual${pathPattern}/page.tsx`) => ({
    path: pathPattern,
    filePath,
    isDynamic: true,
    pattern: pathPattern,
  });

  it("normalizes every empty optional catch-all representation and preserves non-empty segments", async () => {
    const result = await collectSSGPages([route("/docs/[[...slug]]")], async () => ({
      ssg: true,
      getStaticPaths: () =>
        [
          {},
          { slug: undefined },
          { slug: null },
          { slug: [] },
          { slug: ["guides", "farm js", "café"] },
        ] as unknown as StaticPathParams[],
    }));

    expect(result).toEqual({
      ssg: [
        {
          urlPath: "/docs",
          filePath: "/virtual/docs/[[...slug]]/page.tsx",
          params: { slug: "" },
          revalidate: undefined,
        },
        {
          urlPath: "/docs",
          filePath: "/virtual/docs/[[...slug]]/page.tsx",
          params: { slug: "" },
          revalidate: undefined,
        },
        {
          urlPath: "/docs",
          filePath: "/virtual/docs/[[...slug]]/page.tsx",
          params: { slug: "" },
          revalidate: undefined,
        },
        {
          urlPath: "/docs",
          filePath: "/virtual/docs/[[...slug]]/page.tsx",
          params: { slug: "" },
          revalidate: undefined,
        },
        {
          urlPath: "/docs/guides/farm%20js/caf%C3%A9",
          filePath: "/virtual/docs/[[...slug]]/page.tsx",
          params: { slug: "guides/farm js/café" },
          revalidate: undefined,
        },
      ],
      ssr: [],
    });
  });

  it("materializes a required catch-all array as individually encoded segments", async () => {
    const result = await collectSSGPages([route("/manual/[...parts]")], async () => ({
      ssg: true,
      getStaticPaths: () => [{ parts: ["api", "routing & links", "v2"] }],
    }));

    expect(result.ssg[0]).toMatchObject({
      urlPath: "/manual/api/routing%20%26%20links/v2",
      params: { parts: "api/routing & links/v2" },
    });
    expect(result.ssr).toEqual([]);
  });

  it.each([
    ["omitted", {}],
    ["undefined", { parts: undefined }],
    ["null", { parts: null }],
    ["an empty array", { parts: [] }],
  ])("rejects a required catch-all when its value is %s", async (_label, params) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await collectSSGPages([route("/manual/[...parts]")], async () => ({
      ssg: true,
      getStaticPaths: () => [params] as unknown as StaticPathParams[],
    }));

    expect(result).toEqual({ ssg: [], ssr: ["/manual/[...parts]"] });
    expect(error.mock.calls.flat().map(String).join("\n")).toContain(
      'required parameter "parts" is missing or empty',
    );
  });

  it("encodes scalar values without allowing slashes to create path segments", async () => {
    const result = await collectSSGPages([route("/users/[id]/[label]")], async () => ({
      ssg: true,
      getStaticPaths: () => [{ id: "team/admin", label: "farm! (β)" }],
    }));

    expect(result.ssg[0]?.urlPath).toBe("/users/team%2Fadmin/farm%21%20%28%CE%B2%29");
  });

  it("treats a scalar catch-all value as one encoded segment", async () => {
    const result = await collectSSGPages([route("/files/[...path]")], async () => ({
      ssg: true,
      getStaticPaths: () => [{ path: "folder/file name" }],
    }));

    expect(result.ssg[0]?.urlPath).toBe("/files/folder%2Ffile%20name");
  });

  it("keeps dot-only scalar and catch-all segments out of SSG output", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const scalarFile = "/virtual/users/[id]/page.tsx";
    const catchAllFile = "/virtual/docs/[...slug]/page.tsx";

    const result = await collectSSGPages(
      [route("/users/[id]", scalarFile), route("/docs/[...slug]", catchAllFile)],
      async (filePath) => ({
        ssg: true,
        getStaticPaths:
          filePath === scalarFile
            ? () => [{ id: "safe" }, { id: ".." }]
            : () => [{ slug: ["guide", "."] }],
      }),
    );

    expect(result).toEqual({
      ssg: [],
      ssr: ["/users/[id]", "/docs/[...slug]"],
    });
    expect(error.mock.calls.flat().map(String).join("\n")).toContain(
      "dot-only segments are unsafe to prerender",
    );
  });

  it("rejects missing scalar params without partial SSG output", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const scalarFile = "/virtual/products/[id]/page.tsx";

    const result = await collectSSGPages([route("/products/[id]", scalarFile)], async () => ({
      ssg: true,
      getStaticPaths: () => [{ id: "valid" }, {}],
    }));

    expect(result).toEqual({
      ssg: [],
      ssr: ["/products/[id]"],
    });
    const messages = error.mock.calls.flat().map(String).join("\n");
    expect(messages).toContain('required parameter "id" is missing or empty');
  });

  it("remembers a module's rendering config until the module is evaluated again", async () => {
    const dir = await createTempDir("farm-ssg-rendering-cache-");
    const pagePath = path.join(dir, "page.tsx");
    await writeFile(pagePath, '"use ssg; 30";\nexport default function Page() { return null; }\n');
    const resolve = createRouteRenderingConfigResolver();
    const firstModule = { default: () => null };

    expect(await resolve(firstModule, pagePath)).toMatchObject({ ssg: true, revalidate: 30 });

    await writeFile(pagePath, "export default function Page() { return null; }\n");
    // The same module object reads nothing new: the request path stays off the disk.
    expect(await resolve(firstModule, pagePath)).toMatchObject({ ssg: true, revalidate: 30 });
    // An edit makes Vite evaluate a new module object, which reads the edited file.
    expect(await resolve({ default: () => null }, pagePath)).toMatchObject({ ssg: false });
    // The PPR option is part of the key.
    expect(await resolve(firstModule, pagePath, { experimentalPPR: true })).toMatchObject({
      ssg: false,
    });
  });
});

describe("SSG page lookup", () => {
  it("indexes a trailing slash to the same page a scan finds", () => {
    const pages = [
      { urlPath: "/docs", filePath: "docs.tsx", params: {} },
      { urlPath: "/", filePath: "page.tsx", params: {} },
    ];
    const index = indexSSGPages(pages);
    expect(index.get("/docs")).toBe(pages[0]);
    expect(index.get("/")).toBe(pages[1]);
    expect(matchSSGPage("/docs/", pages)).toBe(pages[0]);
    expect(index.get("/docs")).toBe(matchSSGPage("/docs/", pages));
  });
});
