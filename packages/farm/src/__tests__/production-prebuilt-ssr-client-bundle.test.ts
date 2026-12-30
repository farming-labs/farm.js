// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { loadFarmProductionVite, type FarmProductionViteRuntime } from "../build/production-vite";
import { resolveConfig } from "../config";
import { defineIntegration } from "../integrations";
import {
  createProductionFixture,
  readAllClientJavaScript,
  readClientBundle,
  readClientRouteTableChunk,
  runProductionRequest,
} from "./production-prebuilt-ssr-fixture";

describe("production prebuilt SSR output", () => {
  it.each([
    { label: "from programmatic config", runtimeProviders: null },
    { label: "when runtime config omits providers", runtimeProviders: "" },
    {
      label: "when runtime config sets providers to undefined",
      runtimeProviders: "providers: undefined,",
    },
  ])(
    "renders custom integration providers in production $label",
    async ({ runtimeProviders }) => {
      const root = await createProductionFixture();

      try {
        await fs.mkdir(path.join(root, "src", "components"), { recursive: true });
        await fs.writeFile(
          path.join(root, "src", "components", "acme-provider.tsx"),
          `
"use client";

export function AcmeProvider({ children, label }) {
  return <section data-acme-provider={label}>{children}</section>;
}
`.trim(),
        );
        if (runtimeProviders !== null) {
          await fs.writeFile(
            path.join(root, "farm.config.ts"),
            `
import { defineConfig, defineIntegration } from "@farm.js/core";

const acme = defineIntegration({
  category: "custom",
  type: "acme",
  instance: {},
  ${runtimeProviders}
});

export default defineConfig({ integrations: { acme } });
`.trim(),
          );
        }
        const acme = defineIntegration({
          category: "custom",
          type: "acme",
          instance: {},
          providers: [
            {
              name: "acme",
              type: "client",
              props: { label: "production-provider" },
              component: { module: "@/components/acme-provider", export: "AcmeProvider" },
            },
          ],
        });
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            telemetry: false,
            integrations: { acme },
            generateBuildId: () => "programmatic-integration-provider-test",
          },
          "production",
        );

        await build(config, { root, preset: "node-server" });

        const clientJavaScript = await readAllClientJavaScript(root);
        expect(clientJavaScript).toContain("data-acme-provider");
        await runProductionRequest(
          path.join(root, ".farm", ".output", "server"),
          async (response) => {
            expect(response.status).toBe(200);
            await expect(response.text()).resolves.toContain(
              'data-acme-provider="production-provider"',
            );
          },
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("rejects opaque integration provider components in production", async () => {
    const root = await createProductionFixture();

    try {
      const acme = defineIntegration({
        category: "custom",
        type: "acme",
        instance: {},
        providers: [
          {
            name: "acme",
            type: "client",
            component: ({ children }) => children,
          },
        ],
      });
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          integrations: { acme },
          generateBuildId: () => "opaque-integration-provider-test",
        },
        "production",
      );

      await expect(build(config, { root, preset: "node-server" })).rejects.toThrow(
        "Integration provider components in production must use an importable component reference",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  async function buildWithIncompleteClientAttempts(root: string, incompleteAttempts: number) {
    await fs.writeFile(
      path.join(root, "src", "app", "globals.css"),
      ".client-output-marker { color: red; }",
    );
    await fs.writeFile(
      path.join(root, "src", "app", "page.tsx"),
      `
"use client";

export default function Page() {
  return <main className="client-output-marker">client output retry</main>;
}
`.trim(),
    );

    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        images: { provider: "none" },
        generateBuildId: () => "client-output-retry-test",
      },
      "production",
    );
    const productionVite = await loadFarmProductionVite();
    let clientBuildAttempts = 0;
    const buildWithIncompleteClient = (async (inlineConfig: any) => {
      if (!inlineConfig.build?.ssr) {
        clientBuildAttempts++;
        if (clientBuildAttempts <= incompleteAttempts) {
          const outputDir = path.resolve(inlineConfig.root, inlineConfig.build.outDir);
          await fs.mkdir(outputDir, { recursive: true });
          await fs.writeFile(path.join(outputDir, "farm-client.js"), "");
          return { output: [] };
        }
      }

      return productionVite.build(inlineConfig);
    }) as FarmProductionViteRuntime["build"];

    const result = build(config, {
      root,
      preset: "node-server",
      productionVite: { ...productionVite, build: buildWithIncompleteClient },
    });
    return { result, attempts: () => clientBuildAttempts };
  }

  it("recovers an incomplete Rolldown client bundle after the parallel SSR build", async () => {
    const root = await createProductionFixture();

    try {
      const { result, attempts } = await buildWithIncompleteClientAttempts(root, 1);
      await result;

      expect(attempts()).toBe(2);
      await expect(
        fs.readFile(path.join(root, ".farm", "client", "farm-client.js"), "utf8"),
      ).resolves.not.toBe("");
      await expect(
        fs.readFile(path.join(root, ".farm", "client", "farm-client.css"), "utf8"),
      ).resolves.toContain(".client-output-marker");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("fails instead of shipping a client bundle that stays incomplete after the retry", async () => {
    const root = await createProductionFixture();

    try {
      const { result, attempts } = await buildWithIncompleteClientAttempts(root, 2);
      await expect(result).rejects.toThrow(
        "The client bundle was still incomplete after a sequential rebuild",
      );
      expect(attempts()).toBe(2);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("builds the client entry when the project path contains a blocked package name", async () => {
    // The client entry is imported by absolute path. Matching blocked packages as substrings
    // emptied it on every attempt whenever mkdtemp happened to name a fixture `...-Wnf3nE`.
    const root = await createProductionFixture("nf3-fsevents-node-pre-gyp");

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          vite: {
            plugins: [
              {
                name: "import-blocked-packages-from-client-entry",
                transform(code, id) {
                  if (!id.endsWith("farm-client-entry.tsx")) return null;
                  // None of these resolve from the fixture, so the build fails unless the
                  // client guard still stubs each package and its subpaths.
                  return `import "nf3";\nimport "fsevents/fsevents.js";\nimport "@mapbox/node-pre-gyp";\n${code}`;
                },
              },
            ],
          },
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const clientDir = path.join(root, ".farm", "client");
      const entry = (await fs.readdir(clientDir)).find((name) =>
        /^farm-client-h[0-9a-f]+\.js$/.test(name),
      );
      expect(entry).toBeDefined();
      await expect(fs.readFile(path.join(clientDir, entry!), "utf8")).resolves.toContain(
        "__farmPageState",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("stubs API route modules but keeps a client page whose path holds api and route", async () => {
    // Only an API route module (a route file under api/) is server-only. The client entry imports
    // pages by absolute path, so a page such as /docs/api/router has both strings in its path.
    const root = await createProductionFixture("api-route-page");

    try {
      const routeDir = path.join(root, "src", "app", "api", "secret");
      await fs.mkdir(routeDir, { recursive: true });
      await fs.writeFile(
        path.join(routeDir, "route.ts"),
        `export function GET() { return new Response("server-only-api-route-sentinel"); }`,
      );
      const pageDir = path.join(root, "src", "app", "docs", "api", "router");
      await fs.mkdir(pageDir, { recursive: true });
      await fs.writeFile(
        path.join(pageDir, "page.tsx"),
        `"use client";

import { useState } from "react";
import { GET } from "../../../api/secret/route";

export default function RouterDocs() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>router docs page {typeof GET} {count}</button>;
}`,
      );
      const config = await resolveConfig(
        { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const clientDir = path.join(root, ".farm", "client");
      const clientFiles = await fs.readdir(clientDir, { recursive: true });
      const clientCode = (
        await Promise.all(
          clientFiles
            .filter((name) => name.endsWith(".js"))
            .map((name) => fs.readFile(path.join(clientDir, name), "utf8")),
        )
      ).join("\n");
      expect(clientCode).toContain("router docs page");
      expect(clientCode).not.toContain("server-only-api-route-sentinel");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("leaves a section layout out of the entry and preloads it only on the pages it wraps", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "layout.tsx"),
        `export default function RootLayout({ children }) {
  return <div data-layout="root">{children}</div>;
}`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `export default function Page() { return <main>home page</main>; }`,
      );
      await fs.mkdir(path.join(root, "src", "app", "blog"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "blog", "layout.tsx"),
        `"use client";

import { useEffect } from "react";

export default function BlogLayout({ children }) {
  useEffect(() => {
    document.documentElement.dataset.blogLayout = "blog-layout-effect-fired";
  }, []);
  return <section data-layout="blog">{children}</section>;
}`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "blog", "page.tsx"),
        `export default function BlogPage() { return <main>blog page</main>; }`,
      );

      const config = await resolveConfig(
        { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      // The entry, and what it imports, leave the section layout's code to its own chunk.
      expect(await readClientBundle(root)).not.toContain("blog-layout-effect-fired");
      const chunksDir = path.join(root, ".farm", "client", "chunks");
      const chunks = await fs.readdir(chunksDir);
      const layoutChunk = (
        await Promise.all(
          chunks.map(async (name) =>
            (await fs.readFile(path.join(chunksDir, name), "utf8")).includes(
              "blog-layout-effect-fired",
            )
              ? name
              : null,
          ),
        )
      ).find(Boolean);
      expect(layoutChunk).toBeTruthy();

      const serverDir = path.join(root, ".farm", ".output", "server");
      // A page the layout wraps lists its chunk with the entry's, so it loads without a round trip.
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain('data-layout="blog"');
          expect(html).toContain(`<link rel="modulepreload" href="/chunks/${layoutChunk}"`);
        },
        "/blog",
      );
      await runProductionRequest(serverDir, async (response) => {
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain("home page");
        expect(html).not.toContain(`/chunks/${layoutChunk}`);
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("includes package client boundaries imported by a server layout in route hydration", async () => {
    const root = await createProductionFixture();

    try {
      const analyticsRoot = path.join(root, "node_modules", "@fixture", "analytics");
      await fs.mkdir(path.join(analyticsRoot, "dist", "react"), { recursive: true });
      await fs.writeFile(
        path.join(analyticsRoot, "package.json"),
        JSON.stringify(
          {
            name: "@fixture/analytics",
            type: "module",
            exports: {
              "./react": {
                import: "./dist/react/index.mjs",
              },
            },
          },
          null,
          2,
        ),
      );
      await fs.writeFile(
        path.join(analyticsRoot, "dist", "react", "index.mjs"),
        `export { AnalyticsBoundary } from "./boundary.mjs";`,
      );
      await fs.writeFile(
        path.join(analyticsRoot, "dist", "react", "boundary.mjs"),
        `
"use client";

import { useEffect } from "react";

export function AnalyticsBoundary() {
  useEffect(() => {
    document.documentElement.dataset.layoutEffect = "layout-effect-fired";
  }, []);
  return null;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "app", "layout.tsx"),
        `
import "./globals.css";
import { AnalyticsBoundary } from "@fixture/analytics/react";

export default function RootLayout({ children }) {
  return <div data-layout="root"><AnalyticsBoundary />{children}</div>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "app", "globals.css"),
        "h1 { font-family: monospace; font-weight: 400; }",
      );
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `export default function Page() { return <main>layout boundary page</main>; }`,
      );
      await fs.mkdir(path.join(root, "src", "app", "docs"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "docs", "page.md"),
        `# Layout boundary docs\n\nServer-rendered documentation content.`,
      );

      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          docs: { entry: "/docs", search: false },
          images: { provider: "none" },
          generateBuildId: () => "layout-client-boundary-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const clientBundle = await readClientBundle(root);
      expect(clientBundle).toContain("layout-effect-fired");
      // The docs routes are in the route table, which the entry leaves to its own chunk.
      expect(await readClientRouteTableChunk(root)).toContain("/docs/[...slug]");
      expect(clientBundle).not.toContain("/docs/[...slug]");

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain('data-layout="root"');
          expect(html).toContain("layout boundary page");
          expect(html).toContain('id="__farm_page__"');
          expect(html).toContain('data-farm-client="false"');
          expect(html).toContain('data-farm-layout-client="true"');
        },
      );
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain("Layout boundary docs");
          expect(html).toContain('id="root"');
          expect(html).toContain('id="__farm_page__"');
          expect(html).toContain('data-farm-client="false"');
          expect(html).toContain('data-farm-layout-client="true"');
          expect(html).toContain('id="__farm_route_slots_data__"');
          const scriptPattern = /src="\/farm-client-h[0-9a-f]{8}\.js"/g;
          expect(html.match(scriptPattern)).toHaveLength(1);
          // The stylesheet href carries a content fingerprint so browsers
          // cannot serve stale CSS against fresh HTML.
          const stylesheetPattern = /href="\/assets\/farm-client-h[0-9a-f]{8}\.css"/g;
          expect(html.match(stylesheetPattern)).toHaveLength(1);
          const clientStylesheetIndex = html.search(
            /<link rel="stylesheet" href="\/assets\/farm-client-h[0-9a-f]{8}\.css">/,
          );
          expect(clientStylesheetIndex).toBeGreaterThan(-1);
          expect(clientStylesheetIndex).toBeLessThan(html.indexOf("</head>"));
          expect(html).not.toContain("<style>");
        },
        "/docs",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);
  // Programmatic routes load through a virtual id that ends in the route path
  // (`routes.tsx?farm-route=api:%2Ffeed.xml`). A path ending in a file extension
  // used to make the production transform read the id as an .xml or .json file.
  it.each(["rolldown"] as const)(
    "builds programmatic routes whose path ends in a file extension with %s",
    async (builder) => {
      const root = await createProductionFixture();

      try {
        await fs.writeFile(
          path.join(root, "src", "routes.tsx"),
          `
import { defineRoutes } from "@farm.js/core";

function Guide() {
  return <main data-dotted-page="true">guide v2</main>;
}

export default defineRoutes(({ api, page }) => [
  api("/feed.xml", {
    GET: () =>
      new Response("<rss><channel><title>feed</title></channel></rss>", {
        headers: { "content-type": "application/rss+xml" },
      }),
  }),
  api("/data.json", { GET: () => Response.json({ ok: true }) }),
  page("/guide.v2", { component: Guide }),
]);
`.trim(),
        );

        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            generateBuildId: () => `dotted-programmatic-routes-${builder}`,
          },
          "production",
        );
        await build(config, {
          root,
          preset: "node-server",
          productionVite: await loadFarmProductionVite(),
        });

        const serverDir = path.join(root, ".farm", ".output", "server");
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toContain("application/rss+xml");
            await expect(response.text()).resolves.toContain("<title>feed</title>");
          },
          "/feed.xml",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            await expect(response.json()).resolves.toEqual({ ok: true });
          },
          "/data.json",
        );
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            await expect(response.text()).resolves.toContain('data-dotted-page="true"');
          },
          "/guide.v2",
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    180_000,
  );
});
