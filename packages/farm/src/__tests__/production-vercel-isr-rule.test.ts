// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";

// Nitro's Vercel preset turns an isr route rule into a function Vercel stores the answer of, but
// Farm.js sends every request to its own function, so the rule did nothing and each visit
// rendered the page.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const plain = "export default function Page() { return <main>page</main>; }";
const files: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "farm.config.ts": `
import { defineConfig } from "@farm.js/core";
export default defineConfig({
  srcDir: "src",
  telemetry: false,
  images: { provider: "none" },
  routeRules: { "/**": { isr: 60 }, "/forever": { isr: true }, "/off": { isr: false } },
  middleware: [
    {
      matcher: "/account",
      handler: (ctx, next) => (ctx.request.headers.get("x-key") ? next() : ctx.redirect("/login")),
    },
  ],
});`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/news/page.tsx": plain,
  "src/app/forever/page.tsx": plain,
  "src/app/off/page.tsx": plain,
  "src/app/account/page.tsx": plain,
  "src/app/own/page.tsx": `export const revalidate = 300;\n${plain}`,
  "src/app/live/page.tsx": `export const dynamic = "force-dynamic";\n${plain}`,
  "src/app/profile/page.tsx": `
import { cookies } from "@farm.js/core/headers";
export default function Page() { return <main>{cookies().get("user")?.value ?? "nobody"}</main>; }`,
  "src/app/broken/page.tsx": 'export default function Page() { throw new Error("broken"); }',
};

// The function runs in a process of its own, as it does on Vercel.
const requestSource = `
const { default: server } = await import(process.argv[1]);
const results = [];
for (const [pathname, headers] of JSON.parse(process.argv[2])) {
  const request = new Request("https://farm.test" + pathname, { headers: { accept: "text/html", ...headers } });
  const response = await (server.fetch ?? server)(request, { waitUntil() {} });
  await response.text();
  results.push([response.status, response.headers.get("cache-control")]);
}
process.stdout.write("RESULTS" + JSON.stringify(results), () => process.exit(0));
`;

describe("isr route rules on Vercel", () => {
  let root = "";

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(packageRoot, ".tmp-vercel-isr-rule-"));
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }
    const config = await resolveConfig(
      { ...(await loadConfig(root, undefined, "production")), root },
      "production",
    );
    await build(config, { root, preset: "vercel" });
  }, 180_000);

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function send(
    requests: Array<[pathname: string, headers?: Record<string, string>]>,
  ): Promise<Array<[status: number, cacheControl: string | null]>> {
    const entry = path.join(root, ".vercel/output/functions/__nitro.func/index.mjs");
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--input-type=module",
      "--eval",
      requestSource,
      pathToFileURL(entry).href,
      JSON.stringify(requests.map(([pathname, headers = {}]) => [pathname, headers])),
    ]);
    return JSON.parse(stdout.slice(stdout.indexOf("RESULTS") + "RESULTS".length));
  }

  it("let Vercel's CDN keep a page for the rule's seconds", async () => {
    expect(await send([["/news"], ["/forever"], ["/own"]])).toEqual([
      [200, "public, s-maxage=60, stale-while-revalidate=300"],
      [200, "public, s-maxage=31536000, stale-while-revalidate=300"],
      // The page's own revalidate wins.
      [200, "public, s-maxage=300, stale-while-revalidate=300"],
    ]);
  });

  it("keep a page private that is one visitor's, or that opts out", async () => {
    const results = await send([
      ["/profile"],
      ["/news", { cookie: "user=ann" }],
      ["/news", { authorization: "Bearer token" }],
      ["/account", { "x-key": "ok" }],
      ["/live"],
      ["/off"],
      ["/broken"],
    ]);
    expect(results.map(([, cacheControl]) => cacheControl)).toEqual(
      results.map(() => "private, no-store"),
    );
    const [[status, cacheControl]] = await send([["/account"]]);
    expect(status).toBe(307);
    expect(cacheControl ?? "").not.toContain("s-maxage");
  });
});
