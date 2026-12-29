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
 * What middleware stores with `context.set()` and `context.data.set()` reaches an API route, as it
 * reaches a page. API routes used to read empty stores in the default engine and in islands mode.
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
  "farm.config.ts": 'export default { images: { provider: "none" }, telemetry: false };',
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/middleware.ts": `export async function middleware(request: Request, context: any) {
  const user = request.headers.get("x-user");
  if (!user) return;
  context.set("session", { user });
  context.data.set("requestId", "id-" + user);
}`,
  "src/app/api/team/middleware.ts": `import { middleware } from "@farm.js/core/middleware";
export default middleware().use(async (ctx, next) => {
  ctx.locals.set("team", "team of " + ctx.locals.get("session")?.user);
  await next();
});`,
  "src/app/api/me/route.ts": `import {
  getMiddlewareContext,
  getMiddlewareData,
  getMiddlewareValue,
} from "@farm.js/core/middleware";
export async function GET() {
  // Another request runs while this one waits.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return Response.json({
    session: getMiddlewareContext().get("session") ?? null,
    data: getMiddlewareData().get("requestId") ?? null,
    value: getMiddlewareValue("requestId") ?? null,
  });
}`,
  "src/app/api/team/route.ts": `import { getMiddlewareContext } from "@farm.js/core/middleware";
export const POST = () => Response.json(Object.fromEntries(getMiddlewareContext().entries()));`,
  "src/app/page.tsx": `import { getMiddlewareContext } from "@farm.js/core/middleware";
export const dynamic = "force-dynamic";
export default function Home() {
  return <main>{getMiddlewareContext().get("session")?.user ?? "nobody"}</main>;
}`,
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
  const server = await createServer({ root: await createApp("farm-mw-api-data-dev-") });
  devServers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  await run(`http://localhost:${address.port}`);
}

async function runInProduction(run: Run): Promise<void> {
  const root = await createApp("farm-mw-api-data-prod-");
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
] as const)("middleware data in %s", (_mode, run) => {
  it("reaches API routes as it reaches pages, one store per request", async () => {
    await run(async (origin) => {
      const get = async (pathname: string, user?: string, init?: RequestInit) =>
        (
          await fetch(origin + pathname, { ...init, headers: user ? { "x-user": user } : {} })
        ).text();

      expect(await get("/", "ada")).toContain("<main>ada</main>");
      const [ada, grace, nobody] = await Promise.all([
        get("/api/me", "ada"),
        get("/api/me", "grace"),
        get("/api/me"),
      ]);
      expect(JSON.parse(ada)).toEqual({
        session: { user: "ada" },
        data: "id-ada",
        value: "id-ada",
      });
      expect(JSON.parse(grace)).toEqual({
        session: { user: "grace" },
        data: "id-grace",
        value: "id-grace",
      });
      expect(JSON.parse(nobody)).toEqual({ session: null, data: null, value: null });

      // A middleware below adds to the store of the one above.
      expect(JSON.parse(await get("/api/team", "ada", { method: "POST" }))).toEqual({
        session: { user: "ada" },
        team: "team of ada",
      });
    });
  }, 60_000);
});
