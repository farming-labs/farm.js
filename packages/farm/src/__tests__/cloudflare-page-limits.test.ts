// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { fitFarmCloudflareHeaderRules, fitFarmCloudflareOutput } from "../nitro/cloudflare-pages";

/**
 * Cloudflare Pages applies 100 rules of `_headers` and serves the files that 100 rules of
 * `_routes.json` name without the worker. A site with more prerendered pages than that lost the
 * headers of `/` and of its scripts, and rendered the other pages on each request, where a page
 * that reads files of the build machine failed.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function createDir(parent: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(parent, ".tmp-cloudflare-limits-"));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  return root;
}

const rulePaths = (headers: string) => headers.match(/^\S+/gm) ?? [];
const blogPages = Array.from({ length: 120 }, (_, index) => `/blog/p${index}`);
const pageRule = (page: string) => `${page}\n  x-frame-options: DENY`;

describe("Cloudflare's limit on header rules", () => {
  it("keeps the rules of scripts, of the app and of the pages served without the worker", () => {
    const app = "# The app's own\n/blog/p1\n  x-app: 1\nhttps://preview.example.com/*\n  x-app: 2";
    const rules = [...blogPages, "/"].map(pageRule);
    const script =
      "/farm-client-h1a2b3c4d.js\n  cache-control: public, max-age=31536000, immutable";
    const isStatic = (page: string) => page === "/" || page === "/blog/p119";
    const fitted = fitFarmCloudflareHeaderRules(
      [app, ...rules, script].join("\n"),
      new Set([...blogPages, "/"]),
      isStatic,
    )!;

    const kept = rulePaths(fitted.source.replace(/^#.*\n/, ""));
    expect(kept).toHaveLength(100);
    expect(fitted.source.startsWith(app)).toBe(true);
    expect(kept.slice(-3)).toEqual(["/blog/p119", "/", "/farm-client-h1a2b3c4d.js"]);
    expect(kept.slice(2, 5)).toEqual(["/blog/p0", "/blog/p1", "/blog/p2"]);
    expect(fitted).toMatchObject({ unlisted: [], otherRules: 3 });
  });

  it("changes nothing within the limit", () => {
    const pages = blogPages.slice(0, 100);
    expect(
      fitFarmCloudflareHeaderRules(pages.map(pageRule).join("\n"), new Set(pages), () => true),
    ).toBeNull();
  });

  it("leaves a page whose rule finds no room to the worker, or says so on Workers", async () => {
    const outputDir = await createDir(os.tmpdir());
    const pages = [...blogPages.slice(0, 80), "/docs/"];
    const assets = Array.from({ length: 25 }, (_, index) => `/assets/${index}.js`);
    const writeHeaders = () =>
      fs.writeFile(
        path.join(outputDir, "_headers"),
        [...pages, ...assets].map(pageRule).join("\n"),
      );
    const warnings: string[] = [];
    const fit = () =>
      fitFarmCloudflareOutput({
        outputDir,
        serverDir: outputDir,
        pages,
        fs,
        warn: (text) => warnings.push(text),
      });

    await writeHeaders();
    await fs.writeFile(
      path.join(outputDir, "_routes.json"),
      JSON.stringify({
        version: 1,
        include: ["/*"],
        exclude: [...blogPages.slice(0, 80), "/docs"],
      }),
    );
    await fit();
    const listed = rulePaths(await fs.readFile(path.join(outputDir, "_headers"), "utf8"));
    const routes = JSON.parse(await fs.readFile(path.join(outputDir, "_routes.json"), "utf8"));
    expect(listed).toEqual([...blogPages.slice(0, 75), ...assets]);
    expect(routes).toEqual({ version: 1, include: ["/*"], exclude: blogPages.slice(0, 75) });
    expect(warnings).toEqual([]);

    await writeHeaders();
    await fs.rm(path.join(outputDir, "_routes.json"));
    await fit();
    expect(warnings).toEqual([
      expect.stringContaining("6 prerendered page(s) without the headers"),
    ]);
  });
});

describe("a Cloudflare Pages build with more pages than its limits", () => {
  it("serves every page from its file, with its headers", async () => {
    const root = await createDir(packageRoot);
    const write = async (file: string, source: string) => {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    };
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    await write("package.json", '{"name":"cf-limits","type":"module","private":true}');
    await write(
      "src/app/layout.tsx",
      "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
    );
    await write(
      "src/app/page.tsx",
      `export const dynamic = "force-static";
export default function Home() { return <main>home</main>; }`,
    );
    // The post's file exists where the site is built, not in the worker.
    await write(
      "src/app/blog/[slug]/page.tsx",
      `import { readFile } from "node:fs/promises";
export const dynamic = "force-static";
export const generateStaticParams = () =>
  Array.from({ length: ${blogPages.length} }, (_, index) => ({ slug: "p" + index }));
export default async function Post({ params }) {
  const { slug } = await params;
  return <main>{slug + await readFile(${JSON.stringify(path.join(root, "post.md"))}, "utf8")}</main>;
}`,
    );
    await write("post.md", " from its file");
    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        telemetry: false,
        images: { provider: "none" },
        deploy: { target: "cloudflare" },
        headers: () => [
          { source: "/:path*", headers: [{ key: "x-frame-options", value: "DENY" }] },
        ],
      } as any,
      "production",
    );
    await build(config, { root, preset: "cloudflare-pages" });

    const output = path.join(root, ".farm", ".output");
    const headers = await fs.readFile(path.join(output, "_headers"), "utf8");
    const { exclude } = JSON.parse(await fs.readFile(path.join(output, "_routes.json"), "utf8"));
    const listed = rulePaths(headers);
    expect(listed.length).toBeLessThanOrEqual(100);
    expect(listed).toContainEqual(expect.stringMatching(/^\/farm-client-h[0-9a-f]+\.js$/));
    const staticPages = ["/", ...blogPages].filter((page) => exclude.includes(page));
    expect(staticPages).toContain("/");
    expect(listed).toEqual(expect.arrayContaining(staticPages));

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
      // Every request reaches the worker, as those `_routes.json` does not name do.
      assets: {
        directory: output,
        binding: "ASSETS",
        routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
      },
    });
    cleanups.push(() => worker.dispose());
    await worker.ready;
    const page = blogPages.find((pathname) => !exclude.includes(pathname))!;
    const response = await worker.dispatchFetch(`http://localhost${page}?utm=1`);
    expect(await response.text()).toContain(`${page.slice("/blog/".length)} from its file`);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("link")).toContain(`<${page}.md>`);
    // The page's Markdown comes from the same file, for a page served without the worker too.
    for (const pathname of [page, staticPages.at(-1)!]) {
      const markdown = await worker.dispatchFetch(`http://localhost${pathname}.md`);
      expect(await markdown.text()).toContain(`${pathname.slice("/blog/".length)} from its file`);
      expect(markdown.status).toBe(200);
    }
  }, 240_000);
});
