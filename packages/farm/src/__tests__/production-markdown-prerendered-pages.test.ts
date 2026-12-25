// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";

// A prerendered page may read files that only the build machine has. Its Markdown was rendered on
// the server, where those files are missing, so an agent got a 500 for a page visitors could read.
// A mobile app that asked for the page's native views got its HTML file, and showed a web screen.

const NATIVE = "application/vnd.farm.native+json";
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const files = (root: string): Record<string, string> => ({
  "package.json": '{"type":"module","private":true}',
  "farm.config.ts": `
export default {
  srcDir: "src",
  telemetry: false,
  images: { provider: "none" },
  mdx: { components: "./src/mdx.tsx" },
  mobile: { id: "com.example.notes", server: "https://farm.test" },
  headers: () => [{ source: "/notes/:slug", headers: [{ key: "x-robots-tag", value: "noarchive" }] }],
};`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "content/first.md": "Read during the build",
  "src/app/notes/[slug]/page.tsx": `
import { readFile } from "node:fs/promises";
export const dynamic = "force-static";
export const generateStaticParams = () => [{ slug: "first" }];
export default async function Note({ params }) {
  const { slug } = await params;
  const text = await readFile(${JSON.stringify(path.join(root, "content"))} + "/" + slug + ".md", "utf8");
  return <main>{text}</main>;
}`,
  // The Markdown is this page's own text, once the page opens for an anonymous visitor.
  "src/mdx.tsx": `
import { readFileSync } from "node:fs";
const Note = () => <p>{readFileSync(${JSON.stringify(path.join(root, "content"))} + "/first.md", "utf8")}</p>;
export const components = { Note };`,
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

// The server runs in a process of its own, away from the app's folder.
const requestSource = `
const [entry, kind, requests] = process.argv.slice(1);
let send;
if (kind === "vercel") {
  const { default: server } = await import(entry);
  send = (url, init) => (server.fetch ?? server)(new Request(url, init), { waitUntil() {} });
} else {
  const { createServer } = await import("node:net");
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  process.env.PORT = String(probe.address().port);
  process.env.HOST = "127.0.0.1";
  await new Promise((resolve) => probe.close(resolve));
  await import(entry);
  send = async (url, init) => {
    const local = url.replace("https://farm.test", "http://127.0.0.1:" + process.env.PORT);
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetch(local, init);
      } catch (error) {
        if (attempt === 100) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  };
}
const results = [];
for (const [pathname, headers] of JSON.parse(requests)) {
  const response = await send("https://farm.test" + pathname, { headers, redirect: "manual" });
  results.push({
    status: response.status,
    type: response.headers.get("content-type"),
    robots: response.headers.get("x-robots-tag"),
    body: await response.text(),
  });
}
process.stdout.write("RESULTS" + JSON.stringify(results), () => process.exit(0));
`;

describe.each([
  ["vercel", ".vercel/output/functions/__nitro.func/index.mjs"],
  ["node-server", ".farm/.output/server/index.mjs"],
])("Markdown and native views of a prerendered page on %s", (preset, entry) => {
  let root = "";

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(packageRoot, `.tmp-markdown-prerendered-${preset}-`));
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const [file, source] of Object.entries(files(root))) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }
    const config = await resolveConfig(
      { ...(await loadConfig(root, undefined, "production")), root },
      "production",
    );
    await build(config, { root, preset });
    // The deployed server has its output, not the app's sources.
    await fs.rm(path.join(root, "content"), { recursive: true });
  }, 240_000);

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function send(
    requests: Array<[pathname: string, headers?: Record<string, string>]>,
  ): Promise<Array<{ status: number; type: string; robots: string | null; body: string }>> {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--input-type=module",
      "--eval",
      requestSource,
      pathToFileURL(path.join(root, entry)).href,
      preset,
      JSON.stringify(requests.map(([pathname, headers = {}]) => [pathname, headers])),
    ]);
    return JSON.parse(stdout.slice(stdout.indexOf("RESULTS") + "RESULTS".length));
  }

  it("comes from the page's file", async () => {
    const answers = await send([
      ["/notes/first.md"],
      ["/notes/first", { accept: "text/markdown" }],
    ]);
    for (const { status, type, robots, body } of answers) {
      expect(status).toBe(200);
      expect(type).toContain("text/markdown");
      expect(body).toContain("Read during the build");
      expect(robots).toBe("noarchive");
    }
  }, 60_000);

  it("is the source of a page.mdx", async () => {
    const answers = await send([["/guide.md"], ["/guide", { accept: "text/markdown" }]]);
    for (const { status, type, body } of answers) {
      expect(status).toBe(200);
      expect(type).toContain("text/markdown");
      expect(body).toContain("# The guide");
      expect(body).toContain("<Note />");
    }
  }, 60_000);

  it("draws a native screen from the page's file", async () => {
    const [screen, page] = await send([
      ["/notes/first", { accept: NATIVE }],
      ["/notes/first", { accept: "text/html" }],
    ]);
    expect(screen!.status).toBe(200);
    expect(screen!.type).toBe(`${NATIVE}; charset=utf-8`);
    const tree = JSON.parse(screen!.body);
    expect(tree.unsupported).toEqual([]);
    expect(tree.root.children[0]).toMatchObject({ tag: "main" });
    expect(screen!.body).toContain("Read during the build");
    // Vercel answers browsers with the file, so its function never sees this request.
    if (preset !== "vercel") {
      expect(page!.type).toContain("text/html");
      expect(page!.body).toContain("Read during the build");
      return;
    }
    const { routes } = JSON.parse(
      await fs.readFile(path.join(root, ".vercel/output/config.json"), "utf8"),
    ) as { routes: Array<{ src?: string; has?: Array<{ key: string; value: string }> }> };
    const toServer = (accept: string) =>
      routes.some(
        ({ src, has }) =>
          has?.[0]?.key === "accept" &&
          new RegExp(src!).test("/notes/first") &&
          new RegExp(`^(?:${has[0].value})$`).test(accept),
      );
    expect(toServer(NATIVE)).toBe(true);
    expect(toServer("text/html,*/*;q=0.8")).toBe(false);
  }, 60_000);

  it.each([
    ["Markdown", "/members/report.md", "*/*"],
    ["native views", "/members/report", NATIVE],
  ])(
    "keeps the page's %s behind its middleware",
    async (_name, url, accept) => {
      const [anonymous, member] = await send([
        [url, { accept }],
        [url, { accept, cookie: "session=1" }],
      ]);
      expect(anonymous!.status).toBe(401);
      expect(anonymous!.body).not.toContain("members only");
      expect(member!.status).toBe(200);
      expect(member!.body).toContain("members only");
      if (accept === NATIVE) expect(member!.type).toContain(NATIVE);
    },
    60_000,
  );
});
