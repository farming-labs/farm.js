// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer, type ProductionServer } from "./production-server";

// An app with a server plugin or an integration compresses in a plugin hook. The hook answered a
// swr rule's cache with `Vary: Accept-Encoding`, a header the rule does not key on, so the cache
// refused every response and each visit rendered again.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const page = (name: string) =>
  `export default function Page() {
  return <main data-at={String(Date.now() + Math.random())}>${name}{" padding".repeat(400)}</main>;
}`;

const FILES: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "farm.config.ts": `
import { defineConfig } from "@farm.js/core";
import { defineIntegration } from "@farm.js/core/integrations";

export default defineConfig({
  srcDir: "src",
  telemetry: false,
  images: { provider: "none" },
  routeRules: { "/news": { swr: 60 }, "/api/feed": { swr: 60 } },
  integrations: { mail: defineIntegration({ category: "email", type: "mail" }) },
  plugins: [
    {
      name: "stamp",
      runtime: {
        after({ response }) {
          response.headers.set("x-stamp", "plugin");
          return response;
        },
      },
    },
  ],
});
`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/news/page.tsx": page("news"),
  "src/app/live/page.tsx": page("live"),
  "src/app/api/feed/route.ts": `
export const GET = () => Response.json({ at: Math.random(), pad: "x".repeat(4000) });`,
};

let root: string | undefined;
let server: ProductionServer;

async function get(pathname: string) {
  const response = await fetch(`${server.origin}${pathname}`, {
    headers: { accept: "text/html", "accept-encoding": "gzip" },
  });
  expect(response.status, server.output()).toBe(200);
  return { headers: response.headers, body: await response.text() };
}

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(packageRoot, ".tmp-cache-route-rules-plugins-"));
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const [file, source] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  const config = await resolveConfig(
    { ...(await loadConfig(root, undefined, "production")), root },
    "production",
  );
  await build(config, { root, preset: "node-server" });
  server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
}, 180_000);

afterAll(async () => {
  await server?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("swr route rules in an app with plugins", () => {
  it.each(["/news", "/api/feed"])("store %s", async (pathname) => {
    const first = await get(pathname);
    const second = await get(pathname);
    expect(second.headers.get("x-cache")).toBe("HIT");
    expect(second.body).toBe(first.body);
    // The plugins still ran on the stored answer, and its bytes are sent as they were stored.
    expect(second.headers.get("x-stamp")).toBe("plugin");
    expect(second.headers.get("content-encoding")).toBeNull();
  });

  it("still compress a page no rule covers", async () => {
    const live = await get("/live");
    expect(live.headers.get("content-encoding")).toBe("gzip");
    expect(live.headers.get("vary")).toContain("Accept-Encoding");
    expect(live.headers.get("x-cache")).toBeNull();
    expect((await get("/live")).body).not.toBe(live.body);
  });
});
