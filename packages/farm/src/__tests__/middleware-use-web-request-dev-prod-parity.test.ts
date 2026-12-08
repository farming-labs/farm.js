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
 * `middleware().use()` reads a Web Request in development, as it does in production, and reading
 * its body leaves the body for later middleware and the route. Development used to pass the Node
 * request, and production used to give the route a body the middleware had already read.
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

const files: Record<string, string> = {
  "farm.config.ts": `export default {
  images: { provider: "none" },
  telemetry: false,
  server: { bodySizeLimit: "1kb" },
};`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/middleware.ts": `import { middleware } from "@farm.js/core/middleware";
export default middleware().use(async (ctx, next) => {
  const request = ctx.request;
  ctx.headers.set("x-kind", request instanceof Request ? "web" : "other");
  ctx.headers.set("x-url", request.url);
  ctx.headers.set("x-cookie", request.headers.get("cookie") ?? "none");
  ctx.headers.set("x-address", request.socket.remoteAddress ? "set" : "missing");
  if (request.headers.get("x-read-body")) {
    ctx.headers.set("x-middleware-body", await request.text());
  }
  if (request.headers.get("x-rewrite")) ctx.rewrite("/api/rewritten");
  await next();
});`,
  "src/app/api/middleware.ts": `export async function middleware(request: Request, ctx: { headers: Headers }) {
  if (request.headers.get("x-nested-read")) ctx.headers.set("x-nested-body", await request.text());
}`,
  "src/app/api/echo/route.ts":
    "export const POST = async (request: Request) => new Response('echo: ' + (await request.text()));",
  "src/app/api/rewritten/route.ts":
    "export const POST = async (request: Request) => new Response('rewritten: ' + (await request.text()));",
  "src/app/page.tsx": "export default function Home() { return <main>home</main>; }",
};

async function createApp(prefix: string): Promise<string> {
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
  await fs.writeFile(path.join(root, "package.json"), '{"type":"module","private":true}');
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  return root;
}

type Run = (origin: string) => Promise<void>;

async function runInDevelopment(run: Run): Promise<void> {
  const server = await createServer({ root: await createApp("farm-mw-web-request-dev-") });
  devServers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  await run(`http://localhost:${address.port}`);
}

async function runInProduction(run: Run): Promise<void> {
  const root = await createApp("farm-mw-web-request-prod-");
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

describe.each([
  ["development", runInDevelopment],
  ["production", runInProduction],
] as const)("middleware().use() in %s", (_mode, run) => {
  it("reads a Web Request whose body stays readable for later middleware and the route", async () => {
    await run(async (origin) => {
      const page = await fetch(`${origin}/?q=1`, { headers: { cookie: "session=abc" } });
      expect(page.status).toBe(200);
      expect(page.headers.get("x-kind")).toBe("web");
      expect(page.headers.get("x-url")).toBe(`${origin}/?q=1`);
      expect(page.headers.get("x-cookie")).toBe("session=abc");
      expect(page.headers.get("x-address")).toBe("set");

      const post = (headers: Record<string, string>) =>
        fetch(`${origin}/api/echo`, {
          method: "POST",
          headers: { "content-type": "text/plain", ...headers },
          body: "hello",
        });

      const read = await post({ "x-read-body": "1" });
      expect(read.status).toBe(200);
      expect(read.headers.get("x-middleware-body")).toBe("hello");
      expect(await read.text()).toBe("echo: hello");

      const nested = await post({ "x-read-body": "1", "x-nested-read": "1" });
      expect(nested.status).toBe(200);
      expect(nested.headers.get("x-middleware-body")).toBe("hello");
      expect(nested.headers.get("x-nested-body")).toBe("hello");
      expect(await nested.text()).toBe("echo: hello");

      const rewritten = await post({ "x-read-body": "1", "x-rewrite": "1" });
      expect(rewritten.status).toBe(200);
      expect(await rewritten.text()).toBe("rewritten: hello");

      // A body over server.bodySizeLimit answers as the route would. It is streamed without a
      // Content-Length, so only reading it finds the size.
      const tooLarge = await fetch(`${origin}/api/echo`, {
        method: "POST",
        headers: { "content-type": "text/plain", "x-read-body": "1" },
        body: new Blob(["x".repeat(2048)]).stream(),
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      expect(tooLarge.status).toBe(413);
    });
  }, 180_000);
});
