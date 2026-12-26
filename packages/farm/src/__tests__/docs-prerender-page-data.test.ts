// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Answers two pages, and each page's navigation data at the URL it names for it, at the origin
// root alone.
const ADAPTER_SERVER = `const DATA_FILE = "/__farm_docs_data.json";
const PAGES = ["/docs/guide", "/docs/private"];
export function getFarmDocsPageDataPath(pathname) {
  return pathname.replace(/\\/+$/, "") + DATA_FILE;
}
export function listFarmDocsPages(config) {
  return [config.docsPath + "/guide", config.docsPath + "/private"];
}
export function createFarmDocsRuntimeHandler() {
  return async (request) => {
    const { pathname } = new URL(request.url);
    const page = pathname.replace(DATA_FILE, "");
    if (!PAGES.includes(page)) return null;
    if (page !== pathname) return Response.json({ data: { url: page } });
    return new Response("<!doctype html><html><head></head><body><main>" + pathname + "</main></body></html>", {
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
  // Runs on the private page's data URL only, so that file must keep reaching the server.
  await write(
    root,
    "src/app/middleware.ts",
    `export const config = { matcher: ["/docs/private/__farm_docs_data.json"] };
export default function middleware() {}
`,
  );
  return root;
}

function resolveDocsConfig(root: string, options: { basePath?: string } = {}) {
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

describe("docs.prerender with a docs adapter that names its page data", () => {
  it("writes each prerendered page's navigation data beside it", async () => {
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
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("builds an app with a basePath, where the app's own routes render the pages", async () => {
    const root = await createDocsApp();
    try {
      const config = await resolveDocsConfig(root, { basePath: "/app" });
      await build(config, { root, preset: config.deploy.preset });
      const guideDir = path.join(root, ".farm", ".output", "public", "app", "docs", "guide");

      expect(await fs.readFile(path.join(guideDir, "index.html"), "utf8")).toContain("Guide</h1>");
      await expect(fs.access(path.join(guideDir, "__farm_docs_data.json"))).rejects.toThrow();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);
});
