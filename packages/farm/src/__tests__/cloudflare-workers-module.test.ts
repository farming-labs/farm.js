// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";

/**
 * `import { env } from "cloudflare:workers"` is how a Worker reaches its bindings, such as a D1
 * database. Only a Worker has that module, and the build also runs app modules in Node.js: it reads
 * route modules for their exports, and renders static pages.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const FILES: Record<string, string> = {
  "package.json": '{"name":"worker-bindings","type":"module","private":true}',
  "wrangler.jsonc": `{
  // Farm.js adds the rest.
  "vars": { "GREETING": "from wrangler.jsonc" },
  "d1_databases": [{ "binding": "DB", "database_name": "app", "database_id": "app-db" }]
}`,
  "src/db.ts": `import { DurableObject, env } from "cloudflare:workers";
// At module scope, as an ORM is set up.
export const db = { all: async (sql) => (await env.DB.prepare(sql).all()).results };
export class Room extends DurableObject {}`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/page.tsx": `import { db } from "../db";
export const dynamic = "force-dynamic";
export default async function Page() {
  const [row] = await db.all("select 'page' as name");
  return <main>{"hello " + row.name}</main>;
}`,
  "src/app/about/page.tsx": `import { Room } from "../../db";
export const dynamic = "force-static";
export default function About() { return <main>{"about " + typeof Room}</main>; }`,
  "src/app/api/users/route.ts": `import { env } from "cloudflare:workers";
import { db } from "../../../db";
export async function GET() {
  return Response.json({ rows: await db.all("select 'api' as name"), greeting: env.GREETING });
}`,
};

async function createApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-worker-bindings-"));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  for (const [file, source] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  return root;
}

describe("cloudflare:workers", () => {
  it.each([
    ["cloudflare-pages", "_worker.js", ""],
    ["cloudflare-module", "server", "public"],
  ])(
    "gives pages and API routes the bindings of a %s build",
    async (preset, workerDirectory, publicDirectory) => {
      const root = await createApp();
      const config = await resolveConfig(
        { root, srcDir: "src", telemetry: false, images: { provider: "none" } } as any,
        "production",
      );
      await build(config, { root, preset });

      const output = path.join(root, ".farm", ".output");
      const about = await fs.readFile(path.join(output, publicDirectory, "about.html"), "utf8");
      expect(about).toContain("<main>about function</main>");

      const { Miniflare } = await import("miniflare");
      const directory = path.join(output, workerDirectory);
      const wrangler = JSON.parse(await fs.readFile(path.join(directory, "wrangler.json"), "utf8"));
      expect(wrangler.d1_databases).toEqual([
        { binding: "DB", database_name: "app", database_id: "app-db" },
      ]);
      const worker = new Miniflare({
        compatibilityDate: wrangler.compatibility_date,
        compatibilityFlags: wrangler.compatibility_flags,
        modules: true,
        modulesRoot: directory,
        scriptPath: path.join(directory, wrangler.main ?? "index.js"),
        modulesRules: [{ type: "ESModule", include: ["**/*.js", "**/*.mjs"] }],
        bindings: { GREETING: "from the worker" },
        d1Databases: { DB: "app-db" },
      });
      cleanups.push(() => worker.dispose().catch(() => {}));
      await worker.ready;

      const page = await worker.dispatchFetch("http://localhost/");
      expect(await page.text()).toContain("<main>hello page</main>");
      const api = await worker.dispatchFetch("http://localhost/api/users");
      expect(await api.json()).toEqual({ rows: [{ name: "api" }], greeting: "from the worker" });
    },
    240_000,
  );
});
