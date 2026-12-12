// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { definePlugin } from "../plugin";
import { createServer, startDevServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];
const servers: ViteDevServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close().catch(() => {})));
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

/** An app with a page, a layout, an API route and a middleware file. */
async function createProject(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-router-")));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await fs.mkdir(path.join(root, "src", "app", "api", "hello"), { recursive: true });
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    "export default function Layout({ children }) { return <>{children}</>; }",
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    "export default function Page() { return <main>home</main>; }",
  );
  await fs.writeFile(
    path.join(root, "src", "app", "api", "hello", "route.ts"),
    'export function GET() { return Response.json({ hello: "world" }); }',
  );
  await fs.writeFile(
    path.join(root, "src", "app", "middleware.ts"),
    "export default function middleware() {}",
  );
  return root;
}

/** The route report plugin from the plugin docs: its router hooks count into setup()'s state. */
function routeReport(events: string[]) {
  return definePlugin({
    name: "test:route-report",
    setup() {
      events.push("setup");
      return { discovered: 0 };
    },
    router: {
      discovered(route, { state }) {
        state.discovered += 1;
        events.push(`discovered:${route.kind}`);
      },
      generated(routes, { state }) {
        events.push(`generated:${routes.pageCount}:${state.discovered}`);
      },
    },
  });
}

describe("router hooks in farm dev", () => {
  it.each([
    ["createServer", false],
    ["startDevServer", true],
  ])(
    "receive setup()'s state from %s",
    async (_name, deferred) => {
      const root = await createProject();
      const events: string[] = [];
      const port = await getAvailablePort();
      const config = { root, plugins: [routeReport(events)] };
      const server = deferred
        ? await startDevServer(config, port)
        : await createServer(config, { port });
      servers.push(server);

      // farm build reports the same routes in the same order once setup() has run.
      expect(events).toEqual([
        "setup",
        "discovered:page",
        "discovered:layout",
        "generated:1:2",
        "discovered:api",
        "discovered:middleware",
      ]);
    },
    60_000,
  );
});
