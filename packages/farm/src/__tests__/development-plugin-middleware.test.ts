// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import type { FarmUserConfig } from "../config";
import { createServer, startDevServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];
const servers = new Set<ViteDevServer>();

afterEach(async () => {
  for (const server of servers) await server.close();
  servers.clear();
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

/** An app whose Vite plugin adds middleware the plain way: no `order`, in its configureServer. */
async function createProject(): Promise<FarmUserConfig> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-plugin-mw-")));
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
  await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    "export default function Page() { return <main>farm page</main>; }",
  );
  return {
    root,
    images: { provider: "none" },
    vite: {
      plugins: [
        {
          name: "app-dev-endpoint",
          configureServer(server) {
            servers.add(server);
            server.middlewares.use("/__notes/ping", (_req, res) => res.end("pong"));
            // A path farm preview keeps to the developer: Farm's guard still runs first.
            server.middlewares.use("/__farm/devtools/probe", (_req, res) => res.end("tool"));
          },
        },
      ],
    },
  };
}

async function get(port: number, pathname: string, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, { headers });
  return { status: response.status, body: await response.text() };
}

describe("a Vite plugin's configureServer middleware in farm dev", () => {
  for (const [name, start] of [
    ["farm dev", (config: FarmUserConfig, port: number) => startDevServer(config, port)],
    [
      "createServer",
      async (config: FarmUserConfig, port: number) => {
        const server = await createServer(config, { port });
        await server.listen(port);
        return server;
      },
    ],
  ] as const) {
    it(`answers its own paths before Farm's routes (${name})`, async () => {
      const port = await getAvailablePort();
      const server = await start(await createProject(), port);
      servers.add(server);

      expect(await get(port, "/__notes/ping")).toEqual({ status: 200, body: "pong" });
      const page = await get(port, "/");
      expect(page.status).toBe(200);
      expect(page.body).toContain("farm page");
      expect((await get(port, "/missing")).status).toBe(404);

      expect(await get(port, "/__farm/devtools/probe")).toEqual({ status: 200, body: "tool" });
      expect((await get(port, "/__farm/devtools/probe", { "x-farm-preview": "1" })).status).toBe(
        403,
      );
    });
  }
});
