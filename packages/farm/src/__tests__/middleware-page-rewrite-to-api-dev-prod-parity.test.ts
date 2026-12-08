// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer } from "./production-server";

/**
 * A middleware `ctx.rewrite()` from a page URL to an API route is answered by that route, as the
 * production entry routes the rewritten request. Development chose between its API and page
 * handling on the URL as requested, so it rendered the rewritten API path as a page: a 404.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const devServers = new Set<ViteDevServer>();

afterEach(async () => {
  await Promise.all([...devServers].map((server) => server.close()));
  devServers.clear();
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

// The plugin records what runtime.after sees, and serves the record from its own endpoint, which
// runs outside the request hooks. With it, development opens a runtime session for every request.
const RUNTIME_PLUGIN = `[definePlugin({
    name: "acme:rewrite-trace",
    runtime: {
      endpoints: [{ path: "/__trace", handler: () => Response.json(trace.splice(0)) }],
      after(event) {
        const pathname = new URL(event.request.url).pathname;
        if (pathname.startsWith("/__")) return;
        trace.push("after " + pathname + " " + event.kind + " " + event.response.status);
      },
    },
  })]`;

function files(withRuntimePlugin: boolean): Record<string, string> {
  return {
    "package.json": '{"type":"module","private":true}',
    "farm.config.ts": `import { definePlugin } from "@farm.js/core";
const trace: string[] = ((globalThis as any).__farmPageRewriteToApiTest ??= []);
export default {
  images: { provider: "none" },
  telemetry: false,
  plugins: ${withRuntimePlugin ? RUNTIME_PLUGIN : "[]"},
};`,
    "src/app/layout.tsx":
      "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
    "src/app/page.tsx": "export default function Home() { return <h1>home</h1>; }",
    "src/app/middleware.ts": `import { middleware } from "@farm.js/core/middleware";
export default middleware().use(async (ctx, next) => {
  if (ctx.request.headers.get("x-rewrite")) {
    ctx.headers.set("x-middleware", "ran");
    ctx.rewrite("/api/rewritten");
  }
  await next();
});`,
    "src/app/api/rewritten/route.ts": `export async function POST(request: Request) {
  return new Response("rewritten: " + (await request.text()) + " " + new URL(request.url).pathname);
}`,
  };
}

async function createApp(prefix: string, withRuntimePlugin: boolean): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  temporaryRoots.add(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  for (const [relativePath, source] of Object.entries(files(withRuntimePlugin))) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  return root;
}

type Run = (origin: string) => Promise<void>;

async function runInDevelopment(withRuntimePlugin: boolean, run: Run): Promise<void> {
  const server = await createServer({
    root: await createApp("farm-page-rewrite-api-dev-", withRuntimePlugin),
  });
  devServers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  await run(`http://localhost:${address.port}`);
}

async function runInProduction(withRuntimePlugin: boolean, run: Run): Promise<void> {
  const root = await createApp("farm-page-rewrite-api-prod-", withRuntimePlugin);
  const config = await resolveConfig(
    { ...(await loadConfig(root, undefined, "production")), root, srcDir: "src" },
    "production",
  );
  await build(config, { root, preset: "node-server" });
  const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
  try {
    await run(server.origin);
  } finally {
    await server.stop();
  }
}

async function send(origin: string, pathname: string, init: RequestInit = {}) {
  const response = await fetch(`${origin}${pathname}`, init);
  const body = await response.text();
  return {
    status: response.status,
    middleware: response.headers.get("x-middleware"),
    body: body.includes("<h1>")
      ? body.slice(body.indexOf("<h1>"), body.indexOf("</h1>") + 5)
      : body,
  };
}

const rewrite = { "x-rewrite": "1" };

describe.each([
  ["development", runInDevelopment],
  ["production", runInProduction],
] as const)("a middleware rewrite from a page to an API route in %s", (_mode, runIn) => {
  it("is answered by the API route", async () => {
    await runIn(false, async (origin) => {
      expect(await send(origin, "/")).toEqual({
        status: 200,
        middleware: null,
        body: "<h1>home</h1>",
      });
      expect(await send(origin, "/", { method: "POST", body: "hello", headers: rewrite })).toEqual({
        status: 200,
        middleware: "ran",
        body: "rewritten: hello /api/rewritten",
      });
      // A URL no page matches is rewritten too.
      expect(
        await send(origin, "/missing", { method: "POST", body: "hello", headers: rewrite }),
      ).toEqual({ status: 200, middleware: "ran", body: "rewritten: hello /api/rewritten" });
      // The route exports only POST.
      expect((await send(origin, "/", { headers: rewrite })).status).toBe(405);
    });
  }, 180_000);

  it("is answered by the API route inside the page's runtime request", async () => {
    await runIn(true, async (origin) => {
      const trace = async () => (await (await fetch(`${origin}/__trace`)).json()) as string[];
      expect(await send(origin, "/", { method: "POST", body: "hello", headers: rewrite })).toEqual({
        status: 200,
        middleware: "ran",
        body: "rewritten: hello /api/rewritten",
      });
      expect(await trace()).toEqual(["after / page 200"]);
      expect((await send(origin, "/", { headers: rewrite })).status).toBe(405);
      expect(await trace()).toEqual(["after / page 405"]);
    });
  }, 180_000);
});
