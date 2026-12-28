// @vitest-environment node

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { definePlugin } from "../plugin";
import { logger } from "../utils";
import {
  createProductionFixture,
  linkReact18,
  readAllClientJavaScript,
  readJavaScriptOutput,
  runProductionRequest,
} from "./production-prebuilt-ssr-fixture";

describe("production prebuilt SSR output", () => {
  it("preserves root-to-leaf layout order in a built nested dynamic route", async () => {
    const root = await createProductionFixture();
    try {
      for (const [relative, name] of [
        ["", "root"],
        ["reports", "reports"],
        ["reports/[id]", "item"],
        ["docs/[[...slug]]", "docs"],
      ]) {
        const directory = path.join(root, "src", "app", relative);
        await fs.mkdir(directory, { recursive: true });
        await fs.writeFile(
          path.join(directory, "layout.tsx"),
          `export default function Layout({ children }) { return <section data-layout-order="${name}">{children}</section>; }`,
        );
      }
      // Layout discovery uses this app's renderer extensions in both bundle graphs.
      await fs.writeFile(
        path.join(root, "src/app/reports/layout.vue"),
        "<template><slot /></template>",
      );
      const leaf = path.join(root, "src", "app", "reports", "[id]", "activity");
      await fs.mkdir(leaf, { recursive: true });
      await fs.writeFile(
        path.join(leaf, "page.tsx"),
        `export default function Page({ params }) { return <main data-layout-order="page">{params.id}</main>; }`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "docs", "[[...slug]]", "page.tsx"),
        `export default function Page({ params }) { return <main data-layout-order="page">{params.slug}</main>; }`,
      );
      const config = await resolveConfig(
        { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const serverDir = path.join(root, ".farm", ".output", "server");
      await runProductionRequest(serverDir, async (initial) => {
        await initial.arrayBuffer();
        // Several requests to the same live server exercise reuse without leaking
        // the previous request's URL, params or selected layout array.
        for (const [pathname, order, text] of [
          ["/reports/one/activity", ["root", "reports", "item", "page"], "one"],
          ["/docs", ["root", "docs", "page"], ""],
          ["/%72eports/three/activity", ["root", "reports", "item", "page"], "three"],
          [
            "/reports/two%20items/activity?source=docs",
            ["root", "reports", "item", "page"],
            "two items",
          ],
          ["/docs/a%2Fb/guide", ["root", "docs", "page"], "a/b/guide"],
          ["/reports/a%252Fb/activity", ["root", "reports", "item", "page"], "a%2Fb"],
          ["/", ["root"], undefined],
        ] as const) {
          const response = await fetch(new URL(pathname, initial.url));
          expect(response.status, pathname).toBe(200);
          const html = await response.text();
          expect(
            [...html.matchAll(/data-layout-order="([^"]+)"/g)].map((match) => match[1]),
          ).toEqual(order);
          if (text !== undefined) expect(html).toContain(`>${text}</main>`);
        }
        // The Node adapter rejects malformed escapes before layout selection.
        const malformed = await fetch(new URL("/docs/%ZZ", initial.url));
        expect(malformed.status).toBe(400);
        await malformed.arrayBuffer();
        const missing = await fetch(new URL("/unknown/route", initial.url));
        expect(missing.status).toBe(404);
        await missing.arrayBuffer();
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([false, true])(
    "enforces final preload budgets after HTML transforms (plugin: %s)",
    async (withPlugin) => {
      const root = await createProductionFixture();
      const plugin = definePlugin({
        name: "production-preload-transform",
        transformHTML(html) {
          return html.replace(
            "</head>",
            `<meta name="unicode-preload" content="İstanbul"><script>globalThis.__preloadLiteral = '<link rel="preload" as="image" href="/inert.webp">';</script><link rel="preload" as="image" href="/plugin.webp" fetchpriority="high"></head>`,
          );
        },
      });
      try {
        if (withPlugin)
          await fs.writeFile(
            path.join(root, "farm.config.mjs"),
            `export default { plugins: [{ name: "production-preload-transform", ${plugin.transformHTML!.toString()} }] };`,
          );
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            telemetry: false,
            plugins: withPlugin ? [plugin] : [],
            headers: () => [
              {
                source: "/",
                headers: [
                  {
                    key: "Link",
                    value:
                      "</first.webp>; rel=preload; as=image, </second.webp>; rel=preload; as=image",
                  },
                  { key: "Set-Cookie", value: "a=1; Path=/" },
                  { key: "Set-Cookie", value: "b=2; Path=/" },
                ],
              },
            ],
            generateBuildId: () => "preload-buffered-response-test",
          },
          "production",
        );
        await build(config, { root, preset: "node-server" });
        await runProductionRequest(
          path.join(root, ".farm", ".output", "server"),
          async (response) => {
            expect(response.status).toBe(200);
            expect(response.headers.has("x-farm-preload-buffered")).toBe(false);
            expect(response.headers.has("x-farm-preload-streaming")).toBe(false);
            // The page's deployment cookie follows the configured ones.
            expect(response.headers.getSetCookie()).toEqual([
              "a=1; Path=/",
              "b=2; Path=/",
              "__farm_deployment=preload-buffered-response-test; Path=/; HttpOnly; SameSite=Lax",
            ]);
            const html = await response.text();
            expect(html).toContain("prebuilt SSR output");
            if (withPlugin) {
              expect(html).toContain('href="/plugin.webp"');
              expect(html).toContain(
                `globalThis.__preloadLiteral = '<link rel="preload" as="image" href="/inert.webp">';`,
              );
              expect(response.headers.get("link") || "").not.toContain(".webp");
            } else {
              expect(response.headers.get("link")).toContain("/first.webp");
              expect(response.headers.get("link")).not.toContain("/second.webp");
            }
          },
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it.each([true, false])(
    "keeps the MDX compiler out of TSX-only output (Markdown mirrors: %s)",
    async (markdownMirrors) => {
      const root = await createProductionFixture();
      const emittedModules = new Set<string>();

      try {
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            md: markdownMirrors,
            images: { provider: "none" },
            telemetry: false,
            generateBuildId: () => "markdown-response-boundary-test",
            vite: {
              plugins: [
                {
                  name: "record-emitted-markdown-dependencies",
                  generateBundle(_options, bundle) {
                    for (const output of Object.values(bundle)) {
                      if (output.type !== "chunk") continue;
                      for (const id of Object.keys(output.modules)) {
                        emittedModules.add(id.replace(/\\/g, "/"));
                      }
                    }
                  },
                },
              ],
            },
          },
          "production",
        );

        await build(config, { root, preset: "node-server" });
        const serverDir = path.join(root, ".farm", ".output", "server");
        await fs.access(path.join(serverDir, "farm-ssr"));
        expect([...emittedModules].some((id) => id.includes("virtual:farm-ssr-entry"))).toBe(true);
        // Inspect module provenance in every emitted chunk, including dynamic chunks.
        // A renamed output file must not conceal an accidentally bundled compiler.
        expect(
          [...emittedModules].filter((id) =>
            /\/(?:@mdx-js\/|remark-[^/]+\/|micromark(?:-[^/]+)?\/)/.test(id),
          ),
        ).toEqual([]);

        await runProductionRequest(serverDir, async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain("prebuilt SSR output");
          // The head advertises the mirror exactly when the Link header does.
          const markdownLink = '<link rel="alternate" href="/index.md" type="text/markdown">';
          if (markdownMirrors) {
            expect(response.headers.get("link")).toContain(
              '</index.md>; rel="alternate"; type="text/markdown"',
            );
            expect(html).toContain(markdownLink);
          } else {
            expect(response.headers.get("link") ?? "").not.toContain("text/markdown");
            expect(html).not.toContain('type="text/markdown"');
          }

          for (const [pathname, accept] of [
            ["/missing.md", "text/html"],
            ["/missing", "text/markdown"],
          ]) {
            const missing = await fetch(new URL(pathname, response.url), {
              headers: { accept },
            });
            expect(missing.status).toBe(404);
            expect(missing.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
            const body = await missing.text();
            expect(body).toContain("# Page not found");
            expect(body).toContain(pathname);
            expect(body).toContain("](/)");

            const head = await fetch(new URL(pathname, response.url), {
              method: "HEAD",
              headers: { accept },
            });
            expect(head.status).toBe(404);
            expect(head.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
            expect(await head.text()).toBe("");
          }

          const html404 = await fetch(new URL("/missing", response.url), {
            headers: { accept: "text/html, text/markdown;q=0" },
          });
          expect(html404.status).toBe(404);
          expect(html404.headers.get("content-type")).toContain("text/html");
          expect(await html404.text()).toContain("404");

          if (markdownMirrors) {
            const mirror = await fetch(response.url, { headers: { accept: "text/markdown" } });
            expect(mirror.status).toBe(200);
            expect(mirror.headers.get("content-type")).toContain("text/markdown");
            expect(await mirror.text()).toContain("prebuilt SSR output");
          }
        });
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("renders layout and page JSON-LD next to the site-level script", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "layout.tsx"),
        `
export const metadata = {
  openGraph: { siteName: "Farm Shop" },
  jsonLd: { "@context": "https://schema.org", "@type": "WebSite", name: "Farm Shop" },
};

export default function RootLayout({ children }) {
  return <html><body>{children}</body></html>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
export const metadata = {
  jsonLd: [
    { "@context": "https://schema.org", "@type": "Article", headline: "</script><script>alert(1)</script>" },
  ],
};

export default function Page() {
  return <main>json-ld page</main>;
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          agent: { jsonLd: true },
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "json-ld-production-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          const head = html.slice(0, html.indexOf("</head>"));
          const scripts = [
            ...head.matchAll(/<script type="application\/ld\+json"([^>]*)>(.*?)<\/script>/g),
          ];

          // Site identity first and unmarked, then layout and page entries, marked.
          expect(scripts.map(([, attributes]) => attributes.trim())).toEqual([
            "",
            "data-farm-metadata",
            "data-farm-metadata",
          ]);
          expect(scripts.map(([, , json]) => JSON.parse(json!)["@type"])).toEqual([
            "Organization",
            "WebSite",
            "Article",
          ]);
          expect(JSON.parse(scripts[2]![2]!).headline).toBe("</script><script>alert(1)</script>");
          expect(head).not.toContain("<script>alert(1)");
        },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("lists a page's client modules as modulepreload links in the document head", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "layout.tsx"),
        `
export default function RootLayout({ children }) {
  return <html><head><title>Preloads</title></head><body>{children}</body></html>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "app", "counter.tsx"),
        `
"use client";
import { useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>count {count}</button>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
import { Counter } from "./counter";

export default function Page() {
  return <main><Counter /></main>;
}
`.trim(),
      );
      // An island that hydrates when visible loads its module then, not with the page.
      await fs.writeFile(
        path.join(root, "src", "app", "later.tsx"),
        `
"use client";
import { useState } from "react";

export const island = "visible";

export default function Later() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>later {count}</button>;
}
`.trim(),
      );
      await fs.mkdir(path.join(root, "src", "app", "islands"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "islands", "page.tsx"),
        `
import { Counter } from "../counter";
import Later from "../later";

export default async function IslandsPage() {
  return <main><h1>islands</h1><Counter /><Later /></main>;
}
`.trim(),
      );
      // Two pages whose only shared module is a stylesheet: Rolldown gives it a chunk of its
      // own, which Vite deletes once the CSS is in farm-client.css.
      await fs.writeFile(path.join(root, "src", "app", "styles.css"), ".styled { color: red; }\n");
      for (const name of ["a", "b"]) {
        await fs.mkdir(path.join(root, "src", "app", `styled-${name}`), { recursive: true });
        await fs.writeFile(
          path.join(root, "src", "app", `styled-${name}`, "widget.tsx"),
          `
"use client";
import "../styles.css";
import { useState } from "react";

export function Widget() {
  const [count, setCount] = useState(0);
  return <button className="styled" onClick={() => setCount(count + 1)}>${name} {count}</button>;
}
`.trim(),
        );
        await fs.writeFile(
          path.join(root, "src", "app", `styled-${name}`, "page.tsx"),
          `
import { Widget } from "./widget";

export default function Page() {
  return <main><Widget /></main>;
}
`.trim(),
        );
      }
      const userConfig = {
        root,
        srcDir: "src",
        images: { provider: "none" },
        telemetry: false,
        generateBuildId: () => "client-module-preloads-test",
        // A vendor chunk the entry imports statically, as the shared chunks of a larger app are.
        vite: {
          plugins: [
            {
              name: "react-vendor-chunk",
              applyToEnvironment: (environment: { name: string }) => environment.name === "client",
              outputOptions: (options: Record<string, unknown>) => ({
                ...options,
                codeSplitting: {
                  groups: [
                    {
                      name: "react-vendor",
                      test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                    },
                  ],
                },
              }),
            },
          ],
        },
      };
      const config = await resolveConfig(userConfig, "production");
      await build(config, { root, preset: "node-server" });

      const publicDir = path.join(root, ".farm", ".output", "public");
      const entry = (await fs.readdir(publicDir)).find((name) =>
        /^farm-client-h[0-9a-f]+\.js$/.test(name),
      );
      expect(entry).toBeDefined();
      const entryCode = await fs.readFile(path.join(publicDir, entry!), "utf8");
      const manifest = JSON.parse(
        await fs.readFile(path.join(root, ".farm", "client-module-preloads.json"), "utf8"),
      ) as {
        files: string[];
        entry: number[];
        entryCode?: number[];
        modules: Record<string, number[]>;
      };
      const entryImports = manifest.entry.map((index) => manifest.files[index]!);
      // The app's own chunk groups keep the entry chunk holding its code, so the only preload at
      // the entry's priority is Rolldown's runtime, which the entry imports
      // (production-client-chunks covers a stub entry).
      expect((manifest.entryCode ?? []).map((index) => manifest.files[index])).toEqual([
        expect.stringMatching(/^chunks\/rolldown-runtime-h[0-9a-f]+\.js$/),
      ]);
      const runtime = manifest.files[manifest.entryCode![0]!]!;
      const moduleChunk = (moduleId: string) => manifest.files[manifest.modules[moduleId]![0]!]!;
      expect(entryImports.length).toBeGreaterThan(0);
      // Every file the manifest can list was written, including after Vite removed the
      // stylesheet-only chunk the styled pages shared.
      await Promise.all(manifest.files.map((file) => fs.access(path.join(publicDir, file))));
      expect(manifest.modules["/src/app/styled-a/page.tsx"]).toBeDefined();
      // The entry imports the first one statically.
      expect(entryCode).toMatch(
        new RegExp(
          `(?:import|from)\\s*["'\`]\\./${entryImports[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`,
        ),
      );

      const preloadsIn = async (html: string) => {
        const head = html.slice(0, html.indexOf("</head>"));
        const links = [
          ...head.matchAll(/<link rel="modulepreload" href="\/([^"]+)"( fetchpriority="low")?>/g),
        ];
        expect(head.match(/<link rel="modulepreload"/g) ?? []).toHaveLength(links.length);
        const files = links.map(([, file]) => file!);
        for (const [, file, low] of links) if (!low) expect(file).toBe(runtime);
        expect(new Set(files).size).toBe(files.length);
        expect(files).not.toContain(entry);
        await Promise.all(files.map((file) => fs.access(path.join(publicDir, file))));
        // After the stylesheet, so the first paint's CSS is requested first.
        expect(head.indexOf('rel="stylesheet"')).toBeLessThan(head.indexOf('rel="modulepreload"'));
        return files;
      };

      const serverDir = path.join(root, ".farm", ".output", "server");
      // A hydrating page: the entry's imports, then the page module the entry imports on start.
      await runProductionRequest(serverDir, async (response) => {
        expect(response.status).toBe(200);
        const files = await preloadsIn(await response.text());
        expect(files.slice(0, entryImports.length)).toEqual(entryImports);
        expect(files).toContain(moduleChunk("/src/app/page.tsx"));
      });
      // An async page: the client component its island loads.
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain('<f-island src="/src/app/counter.tsx"');
          expect(html).toMatch(/<f-island src="\/src\/app\/later.tsx"[^>]* strategy="visible"/);
          const files = await preloadsIn(html);
          expect(files).toContain(moduleChunk("/src/app/counter.tsx"));
          expect(files).not.toContain(moduleChunk("/src/app/page.tsx"));
          expect(files).not.toContain(moduleChunk("/src/app/later.tsx"));
        },
        "/islands",
      );
      for (const name of ["a", "b"]) {
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            const files = await preloadsIn(await response.text());
            expect(files).toContain(moduleChunk(`/src/app/styled-${name}/page.tsx`));
          },
          `/styled-${name}`,
        );
      }
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(404);
          expect(await preloadsIn(await response.text())).toEqual(entryImports);
        },
        "/missing",
      );

      // A nonce policy blocks parser-inserted links without the nonce, so nonce mode lists none.
      await build(
        await resolveConfig(
          { ...userConfig, security: { csp: { nonce: true, policy: "script-src 'self'" } } },
          "production",
        ),
        { root, preset: "node-server" },
      );
      await runProductionRequest(serverDir, async (response) => {
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain('data-farm-island="page"');
        expect(html).not.toContain('rel="modulepreload" href="/chunks/');
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("marks streamed navigation flushes with a per-response token page content cannot forge", async () => {
    const root = await createProductionFixture();

    try {
      // A JSON-LD script with user content carrying the old fixed marker, then a Suspense
      // boundary that streams in a later flush.
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
import { Suspense } from "react";

export const dynamic = "force-dynamic";

async function Late() {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return <p>late content</p>;
}

export default async function Page() {
  const jsonLd = { name: "<!--farm-flush--><img src=x onerror=alert(1)>" };
  return (
    <main>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <Suspense fallback={<p>loading</p>}><Late /></Suspense>
    </main>
  );
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "flush-token-test",
          experimental: { serverComponents: { mode: "islands" } },
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const serverDir = path.join(root, ".farm", ".output", "server");

      const tokens: string[] = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            const token = response.headers.get("F-Flush") ?? "";
            expect(token).toMatch(/^[0-9a-f]{32}$/);
            tokens.push(token);
            const flushes = (await response.text()).split(`<!--farm-flush:${token}-->`);
            expect(flushes.length).toBeGreaterThan(1);
            // The forged marker stays inside the shell's JSON-LD script.
            expect(flushes[0]).toContain(
              '<script type="application/ld+json">{"name":"<!--farm-flush--><img src=x onerror=alert(1)>"}</script>',
            );
            expect(flushes[0]).not.toContain("late content");
            expect(flushes.slice(1).join("")).toContain("late content");
          },
          "/",
          { headers: { Accept: "text/html", "F-Stream": "flush" } },
        );
      }
      expect(tokens[0]).not.toBe(tokens[1]);

      // A document request gets no markers and no token.
      await runProductionRequest(serverDir, async (response) => {
        expect(response.status).toBe(200);
        expect(response.headers.has("F-Flush")).toBe(false);
        const html = await response.text();
        expect(html).not.toContain("<!--farm-flush:");
        expect(html).toContain("late content");
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("gives a fresh CSP nonce to Farm's scripts and opted-in app scripts only", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
import { getCspNonce } from "@farm.js/core";
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }) {
  const { bio = "" } = await searchParams;
  return (
    <main data-csp-nonce-page>
      Nonce-protected production output
      <script data-app="stale" nonce="stale-build-nonce" dangerouslySetInnerHTML={{ __html: "window.city='İİİİİİİİ 🌱';" }} />
      <script data-app="opted-in" nonce={getCspNonce()} dangerouslySetInnerHTML={{ __html: "window.appReady=true" }} />
      <div dangerouslySetInnerHTML={{ __html: bio }} />
    </main>
  );
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-csp-nonce-test",
          security: {
            csp: {
              nonce: true,
              policy: "default-src 'self'; script-src 'self'",
            },
          },
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      const injected = encodeURIComponent(
        '<script data-app="injected">window.pwned=1</script>' +
          '<script data-app="guessed" nonce="guessed">window.pwned=2</script>',
      );
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const firstResponse = await fetch(new URL(`/?bio=${injected}`, response.url));
          const firstPolicy = firstResponse.headers.get("content-security-policy") ?? "";
          const firstNonce = firstPolicy.match(/'nonce-([^']+)'/)?.[1];
          const firstHtml = await firstResponse.text();
          const firstScripts = Array.from(firstHtml.matchAll(/<script\b[^>]*>/gi), ([tag]) => tag);
          const appScripts = firstScripts.filter((tag) => tag.includes("data-app="));
          // Data blocks never run, so they need no nonce.
          const frameworkScripts = firstScripts.filter(
            (tag) => !tag.includes("data-app=") && !tag.includes('type="application/json"'),
          );
          const appScript = (name: string) =>
            appScripts.find((tag) => tag.includes(`data-app="${name}"`));

          expect(firstNonce).toBeTruthy();
          expect(firstPolicy).not.toContain("'unsafe-inline'");
          expect(firstHtml).toContain("window.city='İİİİİİİİ 🌱';");
          expect(firstHtml).toContain("window.pwned=1");
          // The inline bootstrap and the client entry.
          expect(frameworkScripts.length).toBeGreaterThanOrEqual(2);
          expect(frameworkScripts.every((tag) => tag.includes(`nonce="${firstNonce}"`))).toBe(true);
          expect(frameworkScripts.some((tag) => /type="module"[^>]*src=/.test(tag))).toBe(true);
          expect(appScript("opted-in")).toContain(`nonce="${firstNonce}"`);
          for (const name of ["stale", "injected", "guessed"]) {
            expect(appScript(name)).toBeDefined();
            expect(appScript(name)).not.toMatch(/\bnonce\s*=/i);
          }

          const secondResponse = await fetch(response.url);
          const secondPolicy = secondResponse.headers.get("content-security-policy") ?? "";
          const secondNonce = secondPolicy.match(/'nonce-([^']+)'/)?.[1];
          const secondHtml = await secondResponse.text();
          const secondScripts = Array.from(
            secondHtml.matchAll(/<script\b[^>]*>/gi),
            ([tag]) => tag,
          );

          expect(secondNonce).toBeTruthy();
          expect(secondNonce).not.toBe(firstNonce);
          expect(secondHtml).not.toContain(firstNonce!);
          expect(secondScripts.find((tag) => tag.includes('data-app="opted-in"'))).toContain(
            `nonce="${secondNonce}"`,
          );
          expect(
            secondScripts
              .filter(
                (tag) => !tag.includes("data-app=") && !tag.includes('type="application/json"'),
              )
              .every((tag) => tag.includes(`nonce="${secondNonce}"`)),
          ).toBe(true);
        },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("hashes only Farm's and opted-in inline scripts in prerendered production HTML", async () => {
    const root = await createProductionFixture();
    try {
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
import { getCspNonce } from "@farm.js/core";
export const ssg = true;
export default function Page() {
  return <main>İstanbul
    <script data-app="opted-in" nonce={getCspNonce()} dangerouslySetInnerHTML={{ __html: "window.city='İİİİİİİİ 🌱';" }} />
    <script data-app="stale" nonce="old" dangerouslySetInnerHTML={{ __html: "window.stale=true" }} />
    <script data-app="cms" dangerouslySetInnerHTML={{ __html: "window.cms=true" }} />
  </main>;
}`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-csp-unicode-hash-test",
          security: { csp: { nonce: true, policy: "script-src 'self'" } },
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          const policy = response.headers.get("content-security-policy");
          expect(html).toContain("window.city='İİİİİİİİ 🌱';");
          expect(html).not.toMatch(/<script\b[^>]*\bnonce\s*=/i);
          expect(policy).not.toContain("'nonce-");
          const hashOf = (content: string) =>
            `'sha256-${createHash("sha256").update(content).digest("base64")}'`;
          const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(
            ([, attributes]) =>
              !/(?:^|\s)src\s*=/i.test(attributes!) && !attributes!.includes("application/json"),
          );
          const framework = inline.filter(([, attributes]) => !attributes!.includes("data-app="));
          expect(framework.length).toBeGreaterThanOrEqual(1);
          for (const [, , content] of framework) expect(policy).toContain(hashOf(content!));
          expect(policy).toContain(hashOf("window.city='İİİİİİİİ 🌱';"));
          expect(policy).not.toContain(hashOf("window.stale=true"));
          expect(policy).not.toContain(hashOf("window.cms=true"));
        },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("matches application routes beneath the configured basePath", async () => {
    const root = await createProductionFixture();

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          basePath: "/workspace",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-base-path-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain("prebuilt SSR output");
          expect(html.match(/<html[\s>]/gi)).toHaveLength(1);
          expect(html.match(/<body[\s>]/gi)).toHaveLength(1);
          expect(html).not.toContain('data-farm-layout-boundary="true"');
        },
        "/workspace",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("applies the app's vite config to the client and server builds", async () => {
    const root = await createProductionFixture();

    try {
      await fs.mkdir(path.join(root, "vendor"), { recursive: true });
      await fs.writeFile(
        path.join(root, "vendor", "user-alias-target.ts"),
        `export const aliasedLabel = "user alias resolved";`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "marker.module.css"),
        `.title { color: rgb(1, 2, 3); }`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "user-vite-marker.tsx"),
        `
"use client";

import { aliasedLabel } from "user-vite-alias";
import styles from "./marker.module.css";

declare const __USER_VITE_FLAG__: string;

export default function UserViteMarker() {
  return <p className={styles.title} data-user-vite={__USER_VITE_FLAG__}>{aliasedLabel}</p>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
import UserViteMarker from "./user-vite-marker";

export default function Page() {
  return <main>prebuilt SSR output <UserViteMarker /></main>;
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-user-vite-config-test",
          vite: {
            define: { __USER_VITE_FLAG__: JSON.stringify("user-define-applied") },
            resolve: {
              alias: { "user-vite-alias": path.join(root, "vendor", "user-alias-target.ts") },
            },
            css: { modules: { generateScopedName: "user-vite-[local]" } },
            // Options Farm owns for the production output stay under Farm's control.
            root: path.join(root, "elsewhere"),
            base: "/elsewhere/",
            mode: "development",
            build: {
              outDir: "elsewhere",
              emptyOutDir: false,
              ssr: true,
              write: false,
              rollupOptions: {
                input: "missing-entry.js",
                output: { format: "cjs", entryFileNames: "elsewhere.js" },
              },
            },
          },
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      const clientJavaScript = await readAllClientJavaScript(root);
      expect(clientJavaScript).toContain("user-define-applied");
      expect(clientJavaScript).toContain("user alias resolved");
      expect(clientJavaScript).not.toContain("__USER_VITE_FLAG__");
      // The page's CSS module is in the page's own stylesheet, which its document links.
      const pageStylesheets: string[] = [];
      for (const file of await fs.readdir(path.join(root, ".farm", "client", "assets"))) {
        // The client's split stylesheets. farm-client-h* is the entry's, and the server build adds
        // one with all of its CSS, which no page links.
        if (
          !/-h[0-9a-f]+\.css$/.test(file) ||
          /^(?:farm-client|_virtual_farm-ssr-entry)-h/.test(file)
        ) {
          continue;
        }
        const css = await fs.readFile(path.join(root, ".farm", "client", "assets", file), "utf8");
        if (css.includes(".user-vite-title")) pageStylesheets.push(`/assets/${file}`);
      }
      expect(pageStylesheets).toHaveLength(1);
      expect(
        await fs.readFile(path.join(root, ".farm", "client", "farm-client.css"), "utf8"),
      ).not.toContain(".user-vite-title");

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain('data-user-vite="user-define-applied"');
          expect(html).toContain("user alias resolved");
          expect(html).toContain('class="user-vite-title"');
          expect(html).toContain(`<link rel="stylesheet" href="${pageStylesheets[0]}">`);
        },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps the stylesheets a server-only page, its layout and server components import", async () => {
    const root = await createProductionFixture("production-server-page-css");
    try {
      const app = path.join(root, "src", "app");
      await fs.mkdir(path.join(app, "plain"), { recursive: true });
      await fs.mkdir(path.join(root, "src", "components"), { recursive: true });
      await fs.writeFile(path.join(app, "layout.css"), ".server-layout-rule { color: red; }\n");
      await fs.writeFile(
        path.join(app, "layout.tsx"),
        `
import "./layout.css";

export default function RootLayout({ children }) {
  return <html><body>{children}</body></html>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "components", "badge.css"),
        ".server-component-rule { color: green; }\n",
      );
      await fs.writeFile(
        path.join(root, "src", "components", "badge.tsx"),
        `
import "./badge.css";

export function Badge() {
  return <span className="server-component-rule">badge</span>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(app, "plain", "plain.css"),
        ".server-page-rule { color: blue; }\n",
      );
      await fs.writeFile(
        path.join(app, "plain", "plain.module.css"),
        ".scoped { color: purple; }\n",
      );
      await fs.writeFile(
        path.join(app, "plain", "page.tsx"),
        `
import "./plain.css";
import styles from "./plain.module.css";
import { Badge } from "../../components/badge";

export default function Page() {
  return <main className={"server-page-rule " + styles.scoped}><Badge /></main>;
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-server-page-css-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      const stylesheet = await fs.readFile(
        path.join(root, ".farm", "client", "farm-client.css"),
        "utf8",
      );
      expect(stylesheet).toContain(".server-layout-rule");
      expect(stylesheet).toContain(".server-page-rule");
      expect(stylesheet).toContain(".server-component-rule");
      // Nothing on the page hydrates, so no page module reaches the client bundle.
      expect(await readAllClientJavaScript(root)).not.toContain("server-page-rule ");

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          // The page links the stylesheet's hashed copy, which holds its rules.
          const href =
            /<link rel="stylesheet" href="\/(assets\/farm-client-h[0-9a-f]+\.css)">/.exec(
              html,
            )?.[1];
          expect(href).toBeTruthy();
          const linked = await fs.readFile(
            path.join(root, ".farm", ".output", "public", href!),
            "utf8",
          );
          expect(linked).toContain(".server-page-rule");
          // The CSS module's hashed class on the page is the one in the stylesheet.
          const scoped = /class="server-page-rule ([^"]+)"/.exec(html)?.[1];
          expect(scoped).toBeTruthy();
          expect(linked).toContain(`.${scoped}`);
        },
        "/plain",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps a Tailwind CSS 4 app's stylesheet at Tailwind's browser floor unless the app sets a target", async () => {
    const roots: string[] = [];
    const buildStylesheet = async (vite?: Record<string, unknown>) => {
      const root = await createProductionFixture();
      roots.push(root);
      await fs.writeFile(
        path.join(root, "src", "app", "globals.css"),
        ".card :is(.title, .label) { color: rgb(1, 2, 3); }\n",
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-tailwind-css-target-test",
          ...(vite ? { vite } : {}),
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      return fs.readFile(path.join(root, ".farm", "client", "farm-client.css"), "utf8");
    };

    try {
      // The fixture has no PostCSS config, so Farm enables the installed @tailwindcss/vite.
      const tailwindFloor = await buildStylesheet();
      expect(tailwindFloor).toContain(":is(.title,.label)");
      expect(tailwindFloor).not.toContain("-webkit-any");

      for (const legacy of [{ cssTarget: ["chrome87"] }, { target: ["es2020", "chrome87"] }]) {
        expect(await buildStylesheet({ build: legacy })).toContain("-webkit-any");
      }
    } finally {
      await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true })));
    }
  }, 180_000);

  it("reads server env where the server runs instead of storing it in the build output", async () => {
    const root = await createProductionFixture();
    const warn = vi.spyOn(logger, "warn");
    vi.stubEnv("FARM_TEST_DATABASE_URL", "postgres://build-time-secret");
    vi.stubEnv("FARM_TEST_TRIMMED_TOKEN", "  trimmed-test-value  ");

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
import { getEnv } from "@farm.js/core/env";

export default function Page() {
  return <main data-env={String(getEnv("FARM_TEST_DATABASE_URL"))}>env</main>;
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          env: {
            server: {
              FARM_TEST_DATABASE_URL: (value: string | undefined) => value,
              FARM_TEST_TRIMMED_TOKEN: (value: string | undefined) => value?.trim(),
            },
          },
          generateBuildId: () => "production-runtime-env-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });
      delete process.env.FARM_TEST_DATABASE_URL;
      delete process.env.FARM_TEST_TRIMMED_TOKEN;

      const warnings = warn.mock.calls.map(([message]) => message);
      const envWarnings = warnings.filter((message) => message.includes("FARM_TEST_TRIMMED_TOKEN"));
      expect(envWarnings).toHaveLength(1);
      expect(envWarnings[0]).toContain("build output");
      expect(envWarnings[0]).toContain("rotated");
      expect(envWarnings[0]).toContain("raw string");
      expect(envWarnings[0]).not.toContain("FARM_TEST_DATABASE_URL");
      expect(warnings.join("\n")).not.toMatch(/build-time-secret|trimmed-test-value/);

      const output = await readJavaScriptOutput(path.join(root, ".farm"), [
        ".mjs",
        ".js",
        ".cjs",
        ".json",
      ]);
      expect(output).not.toContain("build-time-secret");
      expect(output).toContain("trimmed-test-value");

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(await response.text()).toContain('data-env="postgres://rotated-secret"');
        },
        "/",
        undefined,
        { FARM_TEST_DATABASE_URL: "postgres://rotated-secret" },
      );
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps production slot params request-local beneath a basePath", async () => {
    const root = await createProductionFixture();
    const writeRoute = async (name: string, source: string) => {
      const target = path.join(root, "src", "app", name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, source);
    };

    try {
      await writeRoute(
        "layout.tsx",
        `export default function Layout({ children, panel, trail }) {
          return <html><body>{children}<aside>{panel}</aside><nav>{trail}</nav></body></html>;
        }`,
      );
      await writeRoute(
        "items/[id]/page.tsx",
        `export default function Page({ params }) { return <main data-page-id={params.id}>Item</main>; }`,
      );
      await writeRoute(
        "items/layout.tsx",
        `export default function Layout({ children, detail }) { return <section>{children}{detail}</section>; }`,
      );
      // Both entries share a non-root owner. Include and exclude that owner in
      // concurrent requests to exercise the emitted request-local owner cache.
      await writeRoute(
        "items/@detail/[id]/page.tsx",
        `export default async function Detail({ params }) {
          await Promise.resolve();
          return <p data-detail-id={params.id}>Detail</p>;
        }`,
      );
      await writeRoute(
        "items/@detail/default.tsx",
        `export default function Default() { return null; }`,
      );
      await writeRoute(
        "docs/[[...slug]]/page.tsx",
        `export default function Page() { return <main data-docs-page>Docs</main>; }`,
      );
      await writeRoute(
        "@panel/items/[id]/page.tsx",
        `export default async function Panel({ params }) {
          await Promise.resolve();
          return <p data-slot-id={params.id}>Panel</p>;
        }`,
      );
      await writeRoute(
        "@panel/default.tsx",
        `export default function Fallback() { return <p data-slot-fallback>Fallback</p>; }`,
      );
      await writeRoute(
        "@trail/[[...segments]]/page.tsx",
        `export default function Trail({ params }) { return <p data-slot-path={params.segments}>Trail</p>; }`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          basePath: "/workspace",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-slot-request-isolation-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const initial = await response.text();
          expect(initial).toContain("data-slot-fallback");
          expect(initial).toContain('data-slot-path=""');
          const origin = new URL(response.url).origin;
          const cases = [
            { pathname: "/items/first", id: "first", trail: "items/first" },
            { pathname: "/items/second", id: "second", trail: "items/second" },
            { pathname: "/items/a%2Fb", id: "a/b", trail: "items/a/b" },
            { pathname: "/items/a%252Fb", id: "a%2Fb", trail: "items/a%2Fb" },
            { pathname: "/items/%ZZ", id: null, trail: null },
            { pathname: "/items/%E0%A4", id: null, trail: null },
            { pathname: "/docs", id: null, trail: "docs" },
            { pathname: "/docs/a%2Fb/c", id: null, trail: "docs/a/b/c" },
          ];
          // Interleave different fixed/catch-all matches, including repeated
          // requests, so immutable preparation cannot leak mutable params.
          await Promise.all(
            [...cases, ...cases.slice().reverse()].map(async ({ pathname, id, trail }) => {
              const result = await fetch(`${origin}/workspace${pathname}`);
              if (trail === null) {
                // H3 rejects malformed URL encodings before Farm's selector.
                // Preserve that HTTP boundary as well as matcher-level parity.
                expect(result.status, pathname).toBe(400);
                expect(await result.text(), pathname).not.toContain("data-slot-id=");
                return;
              }
              expect(result.status, pathname).toBe(200);
              const html = await result.text();
              expect(html, pathname).toContain(`data-slot-path="${trail}"`);
              if (id === null) {
                expect(html, pathname).toContain("data-docs-page");
                expect(html, pathname).toContain("data-slot-fallback");
                expect(html, pathname).not.toContain("data-slot-id=");
                expect(html, pathname).not.toContain("data-detail-id=");
              } else {
                expect(html, pathname).toContain(`data-page-id="${id}"`);
                expect(html, pathname).toContain(`data-slot-id="${id}"`);
                expect(html, pathname).toContain(`data-detail-id="${id}"`);
                expect(html, pathname).not.toContain("data-slot-fallback");
              }
            }),
          );
          const head = await fetch(`${origin}/workspace/items/first`, { method: "HEAD" });
          expect(head.status).toBe(200);
          expect(await head.text()).toBe("");
        },
        "/workspace",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("runs route middleware for pages beneath the configured basePath", async () => {
    const root = await createProductionFixture();

    try {
      await fs.mkdir(path.join(root, "src", "app", "dashboard"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "dashboard", "page.tsx"),
        `export default function Page() { return <main>dashboard page</main>; }`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "dashboard", "middleware.ts"),
        `export default function middleware(ctx) { ctx.headers.set("x-dashboard-middleware", "ran"); }`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          basePath: "/workspace",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-base-path-middleware-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(await response.text()).toContain("dashboard page");
          expect(response.headers.get("x-dashboard-middleware")).toBe("ran");
        },
        "/workspace/dashboard",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("preserves route-rule redirect status and explicit destination queries", async () => {
    const root = await createProductionFixture();

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          routeRules: {
            "/legacy": { redirect: { to: "/current?view=compact", statusCode: 303 } },
            "/moved": { redirect: { to: "/current", permanent: true } },
          },
          generateBuildId: () => "production-route-rule-redirect-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });
      const serverDir = path.join(root, ".farm", ".output", "server");

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(303);
          expect(response.headers.get("location")).toBe("/current?view=compact");
        },
        "/legacy?view=full&campaign=launch",
        { redirect: "manual" },
      );
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(308);
          expect(response.headers.get("location")).toBe("/current?campaign=launch");
        },
        "/moved?campaign=launch",
        { redirect: "manual" },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([
    { label: "React 18", useReact18: true },
    { label: "React 19", useReact18: false },
  ])(
    "streams $label Suspense and renders the nearest route error boundary",
    async ({ useReact18 }) => {
      const root = await createProductionFixture();

      try {
        if (useReact18) await linkReact18(root);
        const suspenseDir = path.join(root, "src", "app", "suspense");
        const pprSuspenseDir = path.join(root, "src", "app", "ppr-suspense");
        const failureDir = path.join(root, "src", "app", "failure");
        await fs.mkdir(suspenseDir, { recursive: true });
        await fs.mkdir(pprSuspenseDir, { recursive: true });
        await fs.mkdir(failureDir, { recursive: true });
        await fs.writeFile(
          path.join(root, "src", "app", "layout.tsx"),
          `
export default function RootLayout({ children }) {
  return <div data-layout="root">{children}</div>;
}
`.trim(),
        );
        await fs.writeFile(
          path.join(suspenseDir, "content.tsx"),
          `
export default function SuspenseContent() {
  return <p data-suspense="ready">suspense-ready</p>;
}
`.trim(),
        );
        await fs.writeFile(
          path.join(suspenseDir, "page.tsx"),
          `
import React, { lazy, Suspense } from "react";

const SuspenseContent = lazy(() =>
  new Promise((resolve) => {
    setTimeout(() => resolve(import("./content")), 750);
  }),
);

export default function SuspensePage() {
  const renderCount = (globalThis.__farmSuspensePageRenderCount || 0) + 1;
  globalThis.__farmSuspensePageRenderCount = renderCount;

  return (
    <main data-page-render-count={renderCount}>
      <Suspense fallback={<p>suspense-fallback</p>}>
        <SuspenseContent />
      </Suspense>
    </main>
  );
}
`.trim(),
        );
        await fs.writeFile(
          path.join(pprSuspenseDir, "content.tsx"),
          `
export default function PPRSuspenseContent() {
  return <p data-ppr-suspense="ready">ppr-suspense-ready</p>;
}
`.trim(),
        );
        await fs.writeFile(
          path.join(pprSuspenseDir, "page.tsx"),
          `
import React, { lazy, Suspense } from "react";

export const ppr = true;

const PPRSuspenseContent = lazy(() =>
  new Promise((resolve) => {
    setTimeout(() => resolve(import("./content")), 100);
  }),
);

export default function PPRSuspensePage() {
  return (
    <main>
      <Suspense fallback={<p>ppr-suspense-fallback</p>}>
        <PPRSuspenseContent />
      </Suspense>
    </main>
  );
}
`.trim(),
        );
        await fs.writeFile(
          path.join(failureDir, "page.tsx"),
          `
import React, { lazy, Suspense } from "react";

export const ppr = true;

const LateFailure = lazy(() =>
  new Promise((_, reject) => {
    setTimeout(() => reject(new Error("intentional-production-failure")), 100);
  }),
);

export default function FailurePage() {
  return (
    <Suspense fallback={<p>failure-loading</p>}>
      <LateFailure />
    </Suspense>
  );
}
`.trim(),
        );
        await fs.writeFile(
          path.join(failureDir, "error.tsx"),
          `
export default function FailureBoundary({ error, path }) {
  return (
    <section data-error-boundary="route">
      <h1>route-error-boundary</h1>
      <p>{error.message}</p>
      <p>{path}</p>
    </section>
  );
}
`.trim(),
        );
        await fs.writeFile(
          path.join(root, "src", "farm.routes.tsx"),
          `
import { createRoute, defineRoutes, notFound, redirect } from "@farm.js/core";

function ProgrammaticPending() {
  return <p data-programmatic-pending="true">programmatic-data-pending</p>;
}

function ProgrammaticPage({ data }) {
  return (
    <p data-programmatic-ready="true" data-programmatic-count={data.count}>
      programmatic-data-{data.message}
    </p>
  );
}

function ProgrammaticError({ error }) {
  return <p data-programmatic-error="true">{error.message}</p>;
}

function ProgrammaticNotFound() {
  return <p data-programmatic-not-found="true">programmatic-not-found</p>;
}

export const ProgrammaticPendingRoute = createRoute("/programmatic-pending", {
  search: {
    schema: { parse(value) { return value; } },
    temporary: ["toast"],
  },
  data: {
    async main() {
      await new Promise((resolve) => setTimeout(resolve, 750));
      const count = ((globalThis as any).__farmProgrammaticPendingCount || 0) + 1;
      (globalThis as any).__farmProgrammaticPendingCount = count;
      return { message: "ready", count };
    },
  },
  pending: ProgrammaticPending,
  component: ProgrammaticPage,
});

export const ProgrammaticErrorRoute = createRoute("/programmatic-error", {
  data: {
    async main() {
      await Promise.resolve();
      throw new Error("programmatic-load-failed");
    },
  },
  pending: ProgrammaticPending,
  error: ProgrammaticError,
  component: ProgrammaticPage,
});

export const ProgrammaticNotFoundRoute = createRoute("/programmatic-not-found", {
  data: {
    async main() {
      await Promise.resolve();
      notFound();
    },
  },
  pending: ProgrammaticPending,
  notFound: ProgrammaticNotFound,
  component: ProgrammaticPage,
});

export const ProgrammaticGuardedRoute = createRoute("/programmatic-guarded/[id]", {
  guard() {
    notFound();
  },
  generateMetadata({ params }) {
    return {
      title: "guarded-private-title-" + params.id,
      description: "guarded-private-description",
      openGraph: { title: "guarded-private-og" },
    };
  },
  notFound: ProgrammaticNotFound,
  component: ProgrammaticPage,
});

export const ProgrammaticGuardErrorRoute = createRoute("/programmatic-guard-error", {
  guard() {
    throw new Error("guard-refused");
  },
  generateMetadata() {
    return { title: "guard-error-private-title" };
  },
  error: ProgrammaticError,
  component: ProgrammaticPage,
});

export const ProgrammaticRedirectRoute = createRoute("/programmatic-redirect", {
  data: {
    async main() {
      await Promise.resolve();
      redirect("/programmatic-pending");
    },
  },
  pending: ProgrammaticPending,
  component: ProgrammaticPage,
});

export default defineRoutes(() => [
  ProgrammaticPendingRoute,
  ProgrammaticErrorRoute,
  ProgrammaticNotFoundRoute,
  ProgrammaticGuardedRoute,
  ProgrammaticGuardErrorRoute,
  ProgrammaticRedirectRoute,
]);
`.trim(),
        );

        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            experimental: { ppr: true },
            generateBuildId: () => "production-boundaries-test",
          },
          "production",
        );
        await build(config, { root, preset: "node-server" });

        const serverDir = path.join(root, ".farm", ".output", "server");
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            expect(response.headers.get("cache-control")).toBe("private, no-store");
            expect(response.body).not.toBeNull();
            const reader = response.body!.getReader();
            const decoder = new TextDecoder();
            let html = "";

            while (!html.includes("suspense-fallback")) {
              const chunk = await reader.read();
              expect(chunk.done).toBe(false);
              html += decoder.decode(chunk.value, { stream: true });
            }

            expect(html).not.toContain("suspense-ready");

            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              html += decoder.decode(chunk.value, { stream: true });
            }
            html += decoder.decode();
            expect(html).toContain("suspense-ready");
            expect(html).toContain('data-page-render-count="1"');
            expect(html).not.toContain('data-page-render-count="2"');
            expect(html).toMatch(
              /<link rel="modulepreload" href="\/farm-client-h[0-9a-f]{8}\.js">/,
            );
            expect(html).not.toContain("renderToString which does not support Suspense");
          },
          "/suspense",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            expect(response.headers.get("x-farm-ppr")).toBe("bypass");
            await expect(response.text()).resolves.toContain("ppr-suspense-ready");
          },
          "/ppr-suspense",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            const html = await response.text();
            expect(html).toContain('data-programmatic-ready="true"');
            expect(html).toContain('data-programmatic-count="1"');
            expect(html).not.toContain("programmatic-data-pending");
            expect(html).toContain("history.replaceState");
            expect(html).not.toContain("toast=saved");
          },
          "/programmatic-pending?toast=saved",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(500);
            expect(response.headers.get("cache-control")).toBe("private, no-store");
            await expect(response.text()).resolves.toContain("programmatic-load-failed");
          },
          "/programmatic-error",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(404);
            expect(response.headers.get("cache-control")).toBe("private, no-store");
            await expect(response.text()).resolves.toContain("programmatic-not-found");
          },
          "/programmatic-not-found",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(404);
            const html = await response.text();
            expect(html).toContain("programmatic-not-found");
            expect(html).not.toContain("guarded-private");
          },
          "/programmatic-guarded/42",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(500);
            const html = await response.text();
            expect(html).toContain("guard-refused");
            expect(html).not.toContain("guard-error-private-title");
          },
          "/programmatic-guard-error",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(307);
            expect(response.headers.get("location")).toBe("/programmatic-pending");
          },
          "/programmatic-redirect",
          { redirect: "manual" },
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(500);
            expect(response.headers.get("cache-control")).toBe("private, no-store");
            expect(response.headers.get("x-farm-ppr")).not.toBe("hit");
            const html = await response.text();
            expect(html).toContain('id="root"');
            expect(html).toContain("route-error-boundary");
            expect(html).toContain("intentional-production-failure");
            expect(html).toContain("/failure");
          },
          "/failure",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(500);
            expect(response.headers.get("x-farm-ppr")).not.toBe("hit");
            await expect(response.text()).resolves.toContain("route-error-boundary");
          },
          "/failure",
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("titles the not-found page from its own and the root layout's metadata", async () => {
    // Both document shapes: a layout that renders <html> itself, and one that doesn't.
    for (const layout of [
      "export default function Layout({ children }) { return <html><head><title>Hard-coded</title></head><body>{children}</body></html>; }",
      'export default function Layout({ children }) { return <div id="app">{children}</div>; }',
    ]) {
      const root = await createProductionFixture();
      try {
        await fs.writeFile(
          path.join(root, "src", "app", "layout.tsx"),
          'export const metadata = { title: { template: "%s | Acme", default: "Acme" }, description: "Acme app" };\n' +
            layout,
        );
        await fs.writeFile(
          path.join(root, "src", "app", "not-found.tsx"),
          'export const metadata = { title: "Page not found" };\n' +
            "export default function NotFound() { return <main>custom not found</main>; }",
        );
        const config = await resolveConfig(
          { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
          "production",
        );
        await build(config, { root, preset: "node-server" });
        await runProductionRequest(
          path.join(root, ".farm", ".output", "server"),
          async (response) => {
            expect(response.status).toBe(404);
            const html = await response.text();
            expect(html).toContain("custom not found");
            expect(html.match(/<title>[^<]*<\/title>/g)).toEqual([
              "<title>Page not found | Acme</title>",
            ]);
            expect(html).toContain('<meta name="description" content="Acme app"');
          },
          "/missing",
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    }
  }, 240_000);

  it("answers redirect() and notFound() from pages, streams and middleware", async () => {
    const root = await createProductionFixture();
    const write = async (relativePath: string, source: string) => {
      const filePath = path.join(root, "src", "app", relativePath);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, source.trim());
    };
    const navigation = 'import { notFound, redirect } from "@farm.js/core/navigation";';
    const wait = "await new Promise((resolve) => setTimeout(resolve, 50));";

    try {
      // A fragment layout and a root loading boundary: pages stream behind Suspense.
      await write(
        "layout.tsx",
        "export default function Layout({ children }) { return <>{children}</>; }",
      );
      await write("loading.tsx", "export default function Loading() { return <p>loading</p>; }");
      await write(
        "not-found.tsx",
        "export default function NotFound({ pathname }) { return <main>custom not found: {pathname}</main>; }",
      );
      await write(
        "sync-missing/page.tsx",
        `${navigation}\nexport default function Page() { notFound(); }`,
      );
      await write(
        "sync-redirect/page.tsx",
        `${navigation}\nexport default function Page() { redirect("/"); }`,
      );
      // Production awaits an async page before rendering, so its notFound() is
      // early. A nested async component behind its own boundary is late.
      await write(
        "async-missing/page.tsx",
        `${navigation}\nexport default async function Page() { ${wait} notFound(); }`,
      );
      for (const [name, call] of [
        ["late-missing", "notFound()"],
        ["late-redirect", 'redirect("/")'],
      ]) {
        await write(
          `${name}/page.tsx`,
          `import { Suspense } from "react";\n${navigation}\n` +
            `async function Late() { ${wait} ${call}; }\n` +
            "export default function Page() { return <Suspense fallback={<p>loading</p>}><Late /></Suspense>; }",
        );
      }
      for (const [name, call] of [
        ["middleware-missing", "notFound()"],
        ["middleware-redirect", 'redirect("/")'],
      ]) {
        await write(
          `${name}/middleware.ts`,
          `${navigation}\nexport function middleware() { ${call}; }`,
        );
        await write(
          `${name}/page.tsx`,
          "export default function Page() { return <main>should not render</main>; }",
        );
      }
      // A page that hydrates ships its root-entry notFound import to the browser.
      await write(
        "hydrated/counter.tsx",
        '"use client";\nexport function Counter() { return <button>count</button>; }',
      );
      await write(
        "hydrated/page.tsx",
        'import { notFound } from "@farm.js/core";\nimport { Counter } from "./counter";\n' +
          "export default function Page({ params }) { if (params.missing) notFound(); return <Counter />; }",
      );

      const config = await resolveConfig(
        { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const serverDir = path.join(root, ".farm", ".output", "server");
      const manual: RequestInit = { redirect: "manual" };

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(404);
          expect(await response.text()).toMatch(/custom not found: (<!-- -->)?\/sync-missing/);
        },
        "/sync-missing",
      );

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(307);
          expect(response.headers.get("location")).toBe("/");
        },
        "/sync-redirect",
        manual,
      );

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(404);
          expect(await response.text()).toMatch(/custom not found: (<!-- -->)?\/async-missing/);
        },
        "/async-missing",
      );

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(404);
          const html = await response.text();
          expect(html).toContain("custom not found");
          expect(html).not.toContain("should not render");
        },
        "/middleware-missing",
      );

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(307);
          expect(response.headers.get("location")).toBe("/");
        },
        "/middleware-redirect",
        manual,
      );

      // After the 200 shell, the document recovers in the browser.
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toMatch(
            /<template id="__farm_late_not_found__"><main>custom not found: (<!-- -->)?\/late-missing<\/main><\/template>/,
          );
          expect(html).toContain('m.content="noindex"');
        },
        "/late-missing",
      );

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          expect(await response.text()).toContain('window.location.replace("/")');
        },
        "/late-redirect",
        manual,
      );

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          expect(await response.text()).toContain("<button>count</button>");
        },
        "/hydrated",
      );
      // The browser bundle resolved notFound from the root entry.
      expect(await readAllClientJavaScript(root)).toContain("FARM_NOT_FOUND");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);
});
