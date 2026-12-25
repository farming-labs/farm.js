// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer, type ProductionServer } from "./production-server";

// A prerendered page may read files that only the build machine has. Its Markdown was rendered on
// the server, where those files are missing, so an agent got a 500 for a page visitors could read.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const files = (root: string): Record<string, string> => ({
  "package.json": '{"type":"module","private":true}',
  "farm.config.ts": `
export default {
  srcDir: "src",
  telemetry: false,
  images: { provider: "none" },
  mdx: { components: "./src/mdx.tsx" },
  headers: () => [{ source: "/notes/:slug", headers: [{ key: "x-robots-tag", value: "noarchive" }] }],
};`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "content/first.md": "Read during the build",
  "src/app/plain/page.tsx": `
export const dynamic = "force-static";
export default function Plain() { return <main>Plain page</main>; }`,
  "src/app/notes/[slug]/page.tsx": `
import { readFile } from "node:fs/promises";
export const dynamic = "force-static";
export const generateStaticParams = () => [{ slug: "first" }];
export default async function Note({ params }) {
  const { slug } = await params;
  const text = await readFile(${JSON.stringify(path.join(root, "content"))} + "/" + slug + ".md", "utf8");
  return <main><h1>{text}</h1><p>{"More details. ".repeat(80)}</p>
    <form method="post" action="/reply"><button>Reply</button></form></main>;
}`,
  // The Markdown is this page's own text, once the page opens for an anonymous visitor.
  "src/mdx.tsx": `
import { readFileSync } from "node:fs";
const Note = () => <p>{readFileSync(${JSON.stringify(path.join(root, "content"))} + "/first.md", "utf8")}</p>;
export const components = { Note };`,
  "src/app/manual/page.md": `
export const dynamic = "force-static";

# The __manual__

<Note />`,
  "src/app/guide/page.mdx": `
export const dynamic = "force-static";

# The guide

<Note />`,
  // On Vercel this page is prerendered and its middleware runs in front of the CDN.
  "src/app/members/report/page.tsx": `
export const dynamic = "force-static";
export default function Report() { return <main>members only</main>; }`,
  "src/app/members/middleware.ts": `
export const config = { runtime: "edge", matcher: "/members/report" };
export function middleware(request) {
  if (request.headers.get("cookie") !== "session=1") return new Response("denied", { status: 401 });
}`,
});

type RequestPage = (pathname: string, headers?: Record<string, string>) => Promise<Response>;

async function expectAuthoredMarkdown(get: RequestPage) {
  for (const [path, source] of [
    ["/manual", "\n# The __manual__\n\n<Note />"],
    ["/guide", "\n# The guide\n\n<Note />"],
  ] as const) {
    for (const response of [
      await get(path + ".md"),
      await get(path, { accept: "text/markdown" }),
    ]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/markdown");
      expect(await response.text()).toBe(source);
    }
  }

  const actions = await get("/manual.md?actions");
  expect(actions.status).toBe(200);
  expect(actions.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(await actions.json()).toEqual({ page: "/manual", markdown: "/manual.md", actions: [] });
  const failed = await get("/manual.md", { "if-match": '"unrelated"' });
  expect(failed.status).toBe(412);
  expect(failed.headers.get("cache-control")).toBe("no-store");
  expect(await failed.text()).toBe("");
}

describe.each(["node-server", "vercel"] as const)(
  "Markdown of a prerendered page on %s",
  (preset) => {
    let root: string;
    let server: ProductionServer | undefined;

    afterEach(async () => {
      await server?.stop();
      server = undefined;
      if (root)
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });

    async function start(md: false | { cache: number }): Promise<RequestPage> {
      root = await fs.mkdtemp(path.join(packageRoot, `.tmp-markdown-prerendered-${preset}-`));
      await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
      await fs.symlink(
        packageRoot,
        path.join(root, "node_modules", "@farm.js", "core"),
        "junction",
      );
      for (const [file, source] of Object.entries(files(root))) {
        await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await fs.writeFile(path.join(root, file), source.trim());
      }
      const config = await resolveConfig(
        { ...(await loadConfig(root, undefined, "production")), root, md },
        "production",
      );
      await build(config, { root, preset });
      // The deployed server has its output, not the app's sources.
      await fs.rm(path.join(root, "content"), { recursive: true });

      if (preset === "node-server") {
        server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
        const { origin } = server;
        return (pathname, headers) => fetch(origin + pathname, { headers, redirect: "manual" });
      }
      const entry = path.join(root, ".vercel", "output", "functions", "__nitro.func", "index.mjs");
      const app = (await import(/* @vite-ignore */ pathToFileURL(entry).href)).default;
      return (pathname, headers) =>
        app.fetch(new Request("https://farm.test" + pathname, { headers, redirect: "manual" }));
    }

    it("keeps authored Markdown when generated mirrors are disabled", async () => {
      const get = await start(false);
      await expectAuthoredMarkdown(get);
      expect((await get("/plain.md")).status).toBe(404);
    }, 240_000);

    it("checks authored sources and converts HTML without reading build-time files", async () => {
      const get = await start({ cache: 120 });
      await expectAuthoredMarkdown(get);
      for (const response of [
        await get("/notes/first.md"),
        await get("/notes/first", { accept: "text/markdown" }),
      ]) {
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/markdown");
        expect(response.headers.get("x-robots-tag")).toBe("noarchive");
        expect(response.headers.get("cache-control")).toBe("public, max-age=120, s-maxage=120");
        expect(await response.text()).toContain("Read during the build");
      }

      const actions = await get("/notes/first.md?actions");
      expect(actions.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(await actions.json()).toMatchObject({
        actions: [{ method: "POST", action: "/reply" }],
      });
      const etag = actions.headers.get("etag");
      expect(etag).toMatch(/^W\/"/);
      expect((await get("/notes/first.md?actions", { "if-none-match": etag! })).status).toBe(304);
      expect((await get("/notes/first.md", { "if-match": '"unrelated"' })).status).toBe(412);

      const outline = await get("/notes/first.md?outline");
      expect(await outline.text()).toContain(
        "[Read during the build](/notes/first.md?section=read-during-the-build)",
      );
      const part = await get("/notes/first.md?max_tokens=100");
      expect(part.headers.get("link")).toContain('rel="next"');
      expect(await part.text()).toContain("Continue: /notes/first.md?max_tokens=100&cursor=");

      const anonymous = await get("/members/report.md");
      expect(anonymous.status).toBe(401);
      expect(await anonymous.text()).not.toContain("members only");
      const member = await get("/members/report.md", { cookie: "session=1" });
      expect(member.status).toBe(200);
      expect(await member.text()).toContain("members only");
    }, 240_000);
  },
);
