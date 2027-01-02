// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { routeRulesToNitroRouteRules, mapVercelSwrRules } from "../route-rules";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const routeRules = {
  "/blog/**": { swr: 3600 },
  "/news": { swr: 60, isr: 5 },
  "/docs": { isr: 120 },
  "/terms": { swr: true },
};

const page = `export default function Page() { return <main>page</main>; }\n`;
const files: Record<string, string> = {
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "farm.config.ts": `export default ${JSON.stringify({ srcDir: "src", basePath: "/site", images: { provider: "none" }, telemetry: false, routeRules })};\n`,
  "src/app/layout.tsx": `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
  "src/app/page.tsx": page,
  "src/app/blog/[slug]/page.tsx": page,
  "src/app/news/page.tsx": page,
  "src/app/docs/page.tsx": page,
  "src/app/terms/page.tsx": page,
};

describe("swr route rules on Vercel", () => {
  let root = "";

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(packageRoot, ".tmp-vercel-swr-"));
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    // Junctions need no Windows privilege; the type is ignored on POSIX.
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await build(config, { root, preset: "vercel" });
  }, 180_000);

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  // Vercel reads the lifetime from this file: seconds, or false for "until the next deployment".
  async function readExpiration(route: string): Promise<unknown> {
    const file = path.join(root, ".vercel/output/functions", `${route}-isr.prerender-config.json`);
    return JSON.parse(await fs.readFile(file, "utf8")).expiration;
  }

  it.each([
    ["the rule's seconds", "site/blog/[...]", 3600],
    ["isr when the rule sets both", "site/news", 5],
    ["isr seconds", "site/docs", 120],
    ["no end for swr: true", "site/terms", false],
  ])("stores a response for %s", async (_name, route, expiration) => {
    expect(await readExpiration(route)).toBe(expiration);
  });

  it("reads the lifetime of a cache rule and leaves other rules alone", () => {
    const rules = {
      ...routeRulesToNitroRouteRules({ "/headers": { headers: { "x-a": "1" } } }),
      "/cached": { cache: { swr: true, maxAge: 45 } },
      "/no-swr": { cache: { maxAge: 45 } },
      "/off": { swr: false },
      "/uncached": { swr: 60, cache: false },
    };
    expect(mapVercelSwrRules(rules)).toEqual({
      ...rules,
      "/cached": { cache: { swr: true, maxAge: 45 }, isr: 45 },
      "/uncached": { swr: 60, cache: false, isr: false },
    });
  });
});
