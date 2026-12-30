// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

/** Builds an app with an own Markdown page and a docs adapter that leaves /docs/plain to Farm.js. */
async function buildApp(guide: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-adapter-markdown-"));
  temporaryRoots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  for (const [file, source] of Object.entries({
    "package.json": '{"type":"module","private":true}',
    "node_modules/fake-docs-adapter/package.json": JSON.stringify({
      name: "fake-docs-adapter",
      type: "module",
      exports: { "./server": "./server.js", "./react": "./react.js" },
    }),
    "node_modules/fake-docs-adapter/server.js": `export function createFarmDocsRuntimeHandler() {
  return async (request) => {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/docs") || pathname === "/docs/plain") return null;
    return new Response("from the adapter");
  };
}`,
    "node_modules/fake-docs-adapter/react.js": "export function hydrateFarmDocs() {}",
    "src/app/layout.tsx":
      "export default function Layout({ children }) { return <main>{children}</main>; }",
    "src/app/about/page.md": "# About marker\n",
    "src/app/docs/page.md": "# Docs\n",
    "src/app/docs/guide/page.md": guide,
    "src/app/docs/plain/page.md": "# Plain marker\n",
  })) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }

  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      images: { provider: "none" },
      telemetry: false,
      deploy: { target: "vercel" },
      docs: {
        enabled: true,
        entry: "/docs",
        contentDir: "src/app/docs",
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
  await build(config, { root, preset: "vercel" });

  const functionRoot = path.join(root, ".vercel", "output", "functions", "__nitro.func");
  let code = "";
  for (const file of await fs.readdir(functionRoot, { recursive: true })) {
    if (/\.m?js$/.test(file)) code += await fs.readFile(path.join(functionRoot, file), "utf8");
  }
  const { default: handler } = await import(
    /* @vite-ignore */ pathToFileURL(path.join(functionRoot, "index.mjs")).href
  );
  return {
    /** Whether the server has the compiled code of the page with this heading. */
    hasCompiled: (heading: string) => new RegExp(`children:\\s*["\`]${heading}`).test(code),
    request: async (pathname: string) =>
      (await handler.fetch(new Request(`https://farm.test${pathname}`))).text(),
  };
}

describe("Markdown pages that a docs adapter answers", () => {
  it("are not compiled for the server a second time", async () => {
    const { hasCompiled, request } = await buildApp(
      `# Guide marker\n\n${"Some documentation. ".repeat(30_000)}\n`,
    );
    expect(hasCompiled("About marker")).toBe(true);
    expect(hasCompiled("Guide marker")).toBe(false);
    expect(await request("/docs/guide")).toBe("from the adapter");
    // A page the adapter leaves to Farm.js is compiled by the server when it renders.
    expect(await request("/docs/plain")).toContain("<h1>Plain marker</h1>");
  }, 180_000);

  it("are compiled when their code is shorter than the compiler", async () => {
    const { hasCompiled, request } = await buildApp("# Guide marker\n");
    expect(hasCompiled("Guide marker")).toBe(true);
    expect(await request("/docs/plain")).toContain("<h1>Plain marker</h1>");
  }, 180_000);
});
