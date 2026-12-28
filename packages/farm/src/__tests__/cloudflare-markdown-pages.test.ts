// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";

// A server compiles a Markdown page when it first renders and runs the code with `new Function`.
// Cloudflare's runtime refuses that, so each page.md and page.mdx that wasn't prerendered
// answered 500 there. The build now puts their compiled code in the worker.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function buildForCloudflare(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-cloudflare-markdown-"));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  const sources = {
    "package.json": '{"name":"cf-markdown","type":"module","private":true}',
    "src/app/layout.tsx":
      "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
    ...files,
  };
  for (const [file, source] of Object.entries(sources)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      images: { provider: "none" },
      mdx: { components: "./src/mdx.tsx" },
      deploy: { target: "cloudflare" },
    },
    "production",
  );
  await build(config, { root, preset: "cloudflare-pages" });
  return path.join(root, ".farm", ".output");
}

const mdxComponents =
  "export const components = { Note: ({ children }) => <aside>{children}</aside> };";

describe("Markdown pages on Cloudflare", () => {
  it("render on request, with their expressions and the app's components", async () => {
    const output = await buildForCloudflare({
      "src/mdx.tsx": mdxComponents,
      "src/app/plain/page.md": "---\ntitle: Plain\n---\n\n# Plain page\n\nIts text.\n",
      "src/app/rich/page.mdx":
        "export const total = 40 + 2;\n\n# Rich page\n\n<Note>{total}</Note>\n",
      // The same text as another page: both read one module.
      "src/app/copy/page.md": "# Plain page\n\nIts text.\n",
    });
    const { Miniflare } = await import("miniflare");
    const workerDirectory = path.join(output, "_worker.js");
    const wrangler = JSON.parse(
      await fs.readFile(path.join(workerDirectory, "wrangler.json"), "utf8"),
    );
    const worker = new Miniflare({
      compatibilityDate: wrangler.compatibility_date,
      compatibilityFlags: wrangler.compatibility_flags,
      modules: true,
      modulesRoot: workerDirectory,
      scriptPath: path.join(workerDirectory, "index.js"),
      modulesRules: [{ type: "ESModule", include: ["**/*.js", "**/*.mjs"] }],
    });
    cleanups.push(() => worker.dispose());
    await worker.ready;

    const get = async (pathname: string) => {
      const response = await worker.dispatchFetch(`http://localhost${pathname}`);
      return { status: response.status, body: await response.text() };
    };
    for (const pathname of ["/plain", "/copy"]) {
      const page = await get(pathname);
      expect(page.body).toContain("<h1>Plain page</h1>");
      expect(page.status).toBe(200);
    }
    const rich = await get("/rich");
    expect(rich.body).toContain("<aside>42</aside>");
    expect(rich.status).toBe(200);
    // The worker has every page's code, so it has no compiler, which would double its size.
    for (const file of await fs.readdir(workerDirectory, { recursive: true })) {
      if (!/\.m?js$/.test(file)) continue;
      const code = await fs.readFile(path.join(workerDirectory, file), "utf8");
      expect(code.includes("mdxJsxFlowElement"), file).toBe(false);
    }
    // The source is served only when the page itself opens.
    const markdown = await get("/plain.md");
    expect(markdown.body).toContain("# Plain page");
    expect(markdown.status).toBe(200);
  }, 240_000);

  it("stop the build when they do not compile, and name the file", async () => {
    await expect(
      buildForCloudflare({
        "src/mdx.tsx": mdxComponents,
        "src/app/broken/page.mdx": "# Broken\n\n<Note>\n",
      }),
    ).rejects.toThrow(/src[\\/]app[\\/]broken[\\/]page\.mdx does not compile/);
  }, 240_000);
});
