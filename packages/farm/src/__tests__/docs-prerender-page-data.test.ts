// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Answers two pages, each page's navigation data at the URL it names for it, and stylesheets, at the
// origin root alone. The pages link one stylesheet with its version, as current adapters do.
const ADAPTER_SERVER = `const DATA_FILE = "/__farm_docs_data.json";
const PAGES = ["/docs/guide", "/docs/private"];
const STYLESHEETS = ["/__docs/versioned.css", "/__docs/plain.css", "/__docs/guarded.css"];
export function getFarmDocsPageDataPath(pathname) {
  return pathname.replace(/\\/+$/, "") + DATA_FILE;
}
export function listFarmDocsPages(config) {
  return [config.docsPath + "/guide", config.docsPath + "/private"];
}
export function listFarmDocsRoutes() {
  return { paths: ["/llms.txt", ...STYLESHEETS], prefixes: ["/docs"] };
}
export function createFarmDocsRuntimeHandler() {
  return async (request) => {
    const { pathname } = new URL(request.url);
    if (STYLESHEETS.includes(pathname)) {
      return new Response("main{color:red}", {
        headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-cache" },
      });
    }
    const isData = pathname.endsWith(DATA_FILE);
    const page = isData ? pathname.slice(0, -DATA_FILE.length) : pathname.replace(/\\/$/, "");
    if (!PAGES.includes(page)) return null;
    if (isData) return Response.json({ data: { url: page } });
    const head = '<link rel="stylesheet" href="/__docs/versioned.css?v=1"><link rel="stylesheet" href="/__docs/plain.css">';
    return new Response("<!doctype html><html><head>" + head + "</head><body><main>" + pathname + "</main></body></html>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  };
}
`;

async function write(root: string, relativePath: string, source: string) {
  await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
  await fs.writeFile(path.join(root, relativePath), source);
}

async function createDocsApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-prerender-data-"));
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  await write(
    root,
    "node_modules/fake-docs-adapter/package.json",
    JSON.stringify({
      name: "fake-docs-adapter",
      type: "module",
      exports: { "./server": "./server.js", "./react": "./react.js" },
    }),
  );
  await write(root, "node_modules/fake-docs-adapter/server.js", ADAPTER_SERVER);
  await write(
    root,
    "node_modules/fake-docs-adapter/react.js",
    "export function hydrateFarmDocs() {}",
  );
  await write(root, "package.json", '{"type":"module","private":true}');
  await write(
    root,
    "src/app/layout.tsx",
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  );
  await write(root, "src/app/docs/guide/page.md", "# Guide\n");
  await write(root, "src/app/docs/private/page.md", "# Private\n");
  // Runs on the private page's data URL and one stylesheet, so those must keep reaching the server.
  await write(
    root,
    "src/app/middleware.ts",
    `export const config = { matcher: ["/docs/private/__farm_docs_data.json", "/__docs/guarded.css"] };
export default function middleware() {}
`,
  );
  return root;
}

function resolveDocsConfig(
  root: string,
  options: { basePath?: string; trailingSlash?: boolean } = {},
) {
  return resolveConfig(
    {
      ...options,
      root,
      srcDir: "src",
      images: { provider: "none" },
      telemetry: false,
      deploy: { target: "node" },
      docs: {
        enabled: true,
        entry: "/docs",
        contentDir: "src/app/docs",
        prerender: true,
        adapter: {
          id: "fake",
          protocol: 1,
          server: "fake-docs-adapter/server",
          react: "fake-docs-adapter/react",
        },
      },
    },
    "production",
  );
}

describe("docs.prerender with a docs adapter that names its page data and stylesheets", () => {
  it("writes each prerendered page's navigation data beside it, and the pages' stylesheets", async () => {
    const root = await createDocsApp();
    try {
      const config = await resolveDocsConfig(root);
      await build(config, { root, preset: config.deploy.preset });
      const publicDir = path.join(root, ".farm", ".output", "public");

      expect(
        JSON.parse(
          await fs.readFile(path.join(publicDir, "docs", "guide", "__farm_docs_data.json"), "utf8"),
        ),
      ).toEqual({ data: { url: "/docs/guide" } });

      // Middleware covers the private page's data URL, so the server answers it.
      await expect(
        fs.access(path.join(publicDir, "docs", "private", "__farm_docs_data.json")),
      ).rejects.toThrow();
      expect(
        await fs.readFile(path.join(publicDir, "docs", "private", "index.html"), "utf8"),
      ).toContain("/docs/private");

      expect((await fs.readdir(path.join(publicDir, "__docs"))).sort()).toEqual([
        "plain.css",
        "versioned.css",
      ]);
      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const cacheControl: Record<string, string | null> = {};
        for (const name of ["versioned", "plain", "guarded"]) {
          const response = await fetch(`${production.origin}/__docs/${name}.css`);
          expect(response.headers.get("content-type")).toContain("text/css");
          expect(await response.text()).toBe("main{color:red}");
          cacheControl[name] = response.headers.get("cache-control");
        }
        expect(cacheControl).toEqual({
          versioned: "public, max-age=31536000, immutable",
          plain: "public, max-age=0, must-revalidate",
          guarded: "private, no-store",
        });
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("builds an app with a basePath, where the app's own routes render the pages", async () => {
    const root = await createDocsApp();
    try {
      const config = await resolveDocsConfig(root, { basePath: "/app" });
      await build(config, { root, preset: config.deploy.preset });
      const publicDir = path.join(root, ".farm", ".output", "public");
      const guideDir = path.join(publicDir, "app", "docs", "guide");

      expect(await fs.readFile(path.join(guideDir, "index.html"), "utf8")).toContain("Guide</h1>");
      await expect(fs.access(path.join(guideDir, "__farm_docs_data.json"))).rejects.toThrow();
      await expect(fs.access(path.join(publicDir, "app", "__docs"))).rejects.toThrow();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("keeps those files at their own URLs in an app with trailingSlash", async () => {
    const root = await createDocsApp();
    try {
      const config = await resolveDocsConfig(root, { trailingSlash: true });
      await build(config, { root, preset: config.deploy.preset });

      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const page = await fetch(`${production.origin}/docs/guide/`);
        expect(await page.text()).toContain("<main>/docs/guide/</main>");
        const data = await fetch(`${production.origin}/docs/guide/__farm_docs_data.json`);
        expect(data.headers.get("content-type")).toContain("application/json");
        expect(await data.json()).toEqual({ data: { url: "/docs/guide" } });
        const stylesheet = await fetch(`${production.origin}/__docs/versioned.css?v=1`);
        expect(stylesheet.headers.get("content-type")).toContain("text/css");
        expect(stylesheet.headers.get("cache-control")).toContain("immutable");
      } finally {
        await production.stop();
      }
      const publicDir = path.join(root, ".farm", ".output", "public");
      await fs.access(path.join(publicDir, "docs", "guide", "__farm_docs_data.json"));
      await fs.access(path.join(publicDir, "__docs", "versioned.css"));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);
});
