// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFarmCloudflareDevBindings } from "../cloudflare-dev-bindings";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const wranglerPackage = path.join(packageRoot, "../farm-cf-agent/node_modules/wrangler");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function createRoot(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-bindings-"));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  return root;
}

describe("cloudflare:workers in farm dev", () => {
  it("has the vars and local bindings of the app's Wrangler config", async () => {
    const root = await createRoot({
      "package.json": '{"name":"dev-bindings","type":"module","private":true}',
      "wrangler.jsonc": `{
  // As for \`wrangler dev\`.
  "vars": { "GREETING": "hello" },
  "d1_databases": [{ "binding": "DB", "database_name": "app", "database_id": "app-db" }]
}`,
      "src/app/layout.tsx":
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
      "src/app/page.tsx": `import { env } from "cloudflare:workers";
export default async function Page() {
  const row = await env.DB.prepare("select 'page' as name").first();
  return <main>{env.GREETING + " " + row.name}</main>;
}`,
      "src/app/api/users/route.ts": `import { env } from "cloudflare:workers";
export async function GET() {
  return Response.json((await env.DB.prepare("select 'api' as name").all()).results);
}`,
    });
    for (const [name, target] of [
      ["@farm.js/core", packageRoot],
      ["react", path.join(packageRoot, "node_modules/react")],
      ["react-dom", path.join(packageRoot, "node_modules/react-dom")],
      ["wrangler", wranglerPackage],
    ]) {
      const link = path.join(root, "node_modules", name);
      await fs.mkdir(path.dirname(link), { recursive: true });
      await fs.symlink(await fs.realpath(target), link, "junction");
    }
    const errors = vi.spyOn(console, "error");
    cleanups.push(async () => errors.mockRestore());
    const server = await createServer({ root, srcDir: "src", images: { provider: "none" } });
    cleanups.push(() => server.close());
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    const origin = `http://localhost:${address.port}`;

    expect(await (await fetch(origin)).text()).toContain("<main>hello page</main>");
    expect(await (await fetch(`${origin}/api/users`)).json()).toEqual([{ name: "api" }]);
    // Vite's dependency scan reads the page too, and gave up at a module it could not resolve.
    expect(errors.mock.calls.flat().join("\n")).not.toContain("cloudflare:workers");
  }, 120_000);

  it("names what is missing when the app has a Wrangler config and no Wrangler", async () => {
    const root = await createRoot({
      "package.json": "{}",
      // Hides a Wrangler that NODE_PATH reaches, which pnpm sets for these tests.
      "node_modules/wrangler/package.json": '{"name":"wrangler","exports":{}}',
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(async () => warn.mockRestore());

    expect(await createFarmCloudflareDevBindings(root).load()).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    // As in a monorepo, above the app.
    await fs.writeFile(path.join(root, "wrangler.toml"), 'name = "app"\n');
    const bindings = createFarmCloudflareDevBindings(path.join(root, "apps/web"));
    expect(bindings.configFile).toBe(path.join(root, "wrangler.toml"));
    expect(await bindings.load()).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("install wrangler"));
  });
});
