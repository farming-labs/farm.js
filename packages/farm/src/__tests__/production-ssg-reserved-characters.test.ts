// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer, type ProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

let root: string | undefined;
let server: ProductionServer | undefined;
let origin = "";

// A folder name in UTF-8 longer than a file system allows.
const LONG_ID = "あ".repeat(100);

async function listFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
    );
}

/** The id the page rendered, and whether two requests got the same render (a static file). */
async function visit(pathname: string): Promise<{ status: number; id?: string; static: boolean }> {
  const renders = await Promise.all(
    [0, 1].map(async () => {
      const response = await fetch(`${origin}${pathname}`);
      const html = await response.text();
      return {
        status: response.status,
        id: html.match(/data-id="([^"]*)"/)?.[1],
        at: html.match(/data-at="([^"]*)"/)?.[1],
      };
    }),
  );
  return {
    status: renders[0]!.status,
    id: renders[0]!.id,
    static: renders[0]!.at === renders[1]!.at,
  };
}

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(packageRoot, ".tmp-ssg-reserved-characters-"));
  const write = async (relativePath: string, source: string) => {
    await fs.mkdir(path.dirname(path.join(root!, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root!, relativePath), source);
  };
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await write("package.json", '{"type":"module","private":true}');
  await write(
    "src/app/layout.tsx",
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  );
  await write(
    "src/app/post/[id]/page.tsx",
    `export const dynamic = "force-static";
export function generateStaticParams() {
  return [{ id: "plain" }, { id: "a b" }, { id: "a+b" }, { id: "h#1" }, { id: "x?y" }, { id: "a/b" }, { id: "100%" },
    { id: "日本語" }, { id: "x&y" }, { id: "a<b" }, { id: "秘密" }, { id: "${LONG_ID}" }];
}
export default function Post({ params }) {
  return <main data-id={params.id} data-at={String(Date.now() + Math.random())}>post</main>;
}`,
  );
  await write(
    "src/app/café/page.tsx",
    `export const dynamic = "force-static";
export default () => <main data-id="café" data-at={String(Date.now() + Math.random())}>café</main>;`,
  );
  await write(
    "src/app/middleware.ts",
    `export const config = { matcher: "/post/秘密" };
export default ({ request }, next) =>
  request.headers.has("x-key") ? next() : new Response("denied", { status: 401 });`,
  );
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      images: { provider: "none" },
      headers: async () => [
        { source: "/post/日本語", headers: [{ key: "x-page", value: "configured" }] },
      ],
    },
    "production",
  );
  await build(config, { root, preset: "node-server" });

  server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
  origin = server.origin;
}, 180_000);

afterAll(async () => {
  // Windows refuses to remove the output while the server still holds it as its cwd.
  await server?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("static pages with characters a URL only keeps escaped", () => {
  it("prerenders only the pages whose URL the prerenderer keeps", async () => {
    const files = await listFiles(path.join(root!, ".farm", ".output", "public"));
    const pages = files.filter((file) => /^(?:post|caf)/.test(file) && file.endsWith(".html"));
    expect(pages.sort()).toEqual([
      "café/index.html",
      "post/a b/index.html",
      "post/a+b/index.html",
      "post/plain/index.html",
      "post/x&y/index.html",
      "post/日本語/index.html",
    ]);
  });

  it("serves every page at its own URL with its own param", async () => {
    expect(await visit("/post/plain")).toEqual({ status: 200, id: "plain", static: true });
    expect(await visit("/post/a%2Bb")).toEqual({ status: 200, id: "a+b", static: true });
    expect(await visit("/post/x%26y")).toEqual({ status: 200, id: "x&amp;y", static: true });
    // Requested by an encoded URL, and stored under the decoded name.
    expect(await visit("/post/a%20b")).toEqual({ status: 200, id: "a b", static: true });
    const japanese = `/post/${encodeURIComponent("日本語")}`;
    expect(await visit(japanese)).toEqual({ status: 200, id: "日本語", static: true });
    expect(await visit("/caf%C3%A9")).toEqual({ status: 200, id: "café", static: true });
    // Rendered on request, for the param the URL names.
    const long = `/post/${encodeURIComponent(LONG_ID)}`;
    expect(await visit(long)).toEqual({ status: 200, id: LONG_ID, static: false });
    expect(await visit("/post/a%3Cb")).toEqual({ status: 200, id: "a&lt;b", static: false });
    expect(await visit("/post/h%231")).toEqual({ status: 200, id: "h#1", static: false });
    expect(await visit("/post/x%3Fy")).toEqual({ status: 200, id: "x?y", static: false });
    expect(await visit("/post/a%2Fb")).toEqual({ status: 200, id: "a/b", static: false });
    expect(await visit("/post/100%25")).toEqual({ status: 200, id: "100%", static: false });
    // A two-segment URL is not the [id] page.
    expect((await visit("/post/a/b")).status).toBe(404);
  });

  it("sends such a page's file with the headers of any prerendered page", async () => {
    const page = `/post/${encodeURIComponent("日本語")}`;
    const response = await fetch(`${origin}${page}`);
    expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    expect(response.headers.get("x-page")).toBe("configured");
    expect(response.headers.get("link")).toContain(`<${page}.md>; rel="alternate"`);
    const other = await fetch(`${origin}${page}/?a=1`, { redirect: "manual" });
    expect(other.status).toBe(308);
    expect(other.headers.get("location")).toBe(`${page}?a=1`);
  });

  it("keeps such a page behind the middleware that names it", async () => {
    const page = `${origin}/post/${encodeURIComponent("秘密")}`;
    expect((await fetch(page)).status).toBe(401);
    expect((await fetch(page, { headers: { "x-key": "1" } })).status).toBe(200);
  });
});
