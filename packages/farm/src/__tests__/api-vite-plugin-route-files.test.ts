// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";
import { farmApiPlugin } from "../api/vite-plugin";
import { getAvailablePort } from "./dev-server-port";

const temporaryRoots = new Set<string>();
const servers = new Set<ViteDevServer>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.close()));
  servers.clear();
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

const route = (body: string) =>
  `export function GET() { return new Response(${JSON.stringify(body)}); }\n`;

/** A Vite dev server with the standalone API plugin, as the server components pipeline runs it. */
async function startApp(): Promise<{ origin: string; apiDir: string; server: ViteDevServer }> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-api-route-files-")));
  temporaryRoots.add(root);
  const apiDir = path.join(root, "src", "app", "api");
  await fs.mkdir(path.join(apiDir, "start"), { recursive: true });
  await fs.writeFile(path.join(apiDir, "start", "route.ts"), route("start"));

  const port = await getAvailablePort();
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { port, strictPort: true },
    plugins: [farmApiPlugin({ apiDir: "src/app/api" })],
  });
  servers.add(server);
  await server.listen();
  return { origin: `http://localhost:${port}`, apiDir, server };
}

const read = async (url: string) => {
  const response = await fetch(url);
  return `${response.status} ${await response.text()}`;
};

describe("standalone API plugin route files", () => {
  it("serves a route file created or deleted while the dev server runs", async () => {
    const { origin, apiDir, server } = await startApp();
    expect(await read(`${origin}/api/start`)).toBe("200 start");

    // Each change is reported as chokidar would. Off macOS, its first scan of the new server can
    // still be running, and it reports nothing for a file that scan finds.
    // Vite calls `handleHotUpdate` for an edit only: these reach the router through the watcher.
    const freshFile = path.join(apiDir, "fresh", "route.ts");
    await fs.mkdir(path.dirname(freshFile));
    await fs.writeFile(freshFile, route("fresh one"));
    server.watcher.emit("add", freshFile);
    await expect.poll(() => read(`${origin}/api/fresh`), { timeout: 30_000 }).toBe("200 fresh one");

    const startFile = path.join(apiDir, "start", "route.ts");
    await fs.rm(startFile);
    server.watcher.emit("unlink", startFile);
    await expect
      .poll(async () => (await fetch(`${origin}/api/start`)).status, { timeout: 30_000 })
      .toBe(404);

    // An edit still applies, and the route created meanwhile keeps serving.
    await fs.writeFile(freshFile, route("fresh two"));
    server.watcher.emit("change", freshFile);
    await expect.poll(() => read(`${origin}/api/fresh`), { timeout: 30_000 }).toBe("200 fresh two");
  }, 90_000);

  it("serves a routes file created or deleted while the dev server runs", async () => {
    const { origin, apiDir, server } = await startApp();
    // The first request waits for route discovery, which would otherwise find the files below.
    expect(await read(`${origin}/api/start`)).toBe("200 start");
    const srcDir = path.dirname(path.dirname(apiDir));
    const endpoint = (routePath: string, body: string) =>
      `export const endpoint = Object.assign(() => new Response(${JSON.stringify(body)}), ` +
      `{ __path: ${JSON.stringify(routePath)}, __method: "GET" });\n`;

    const routesFile = path.join(srcDir, "routes.js");
    await fs.writeFile(routesFile, endpoint("/api/root", "root"));
    server.watcher.emit("add", routesFile);
    const farmRoutesFile = path.join(srcDir, "farm.routes.js");
    await fs.writeFile(farmRoutesFile, endpoint("/api/farm", "farm"));
    server.watcher.emit("add", farmRoutesFile);
    await expect.poll(() => read(`${origin}/api/root`), { timeout: 30_000 }).toBe("200 root");
    await expect.poll(() => read(`${origin}/api/farm`), { timeout: 30_000 }).toBe("200 farm");

    await fs.rm(routesFile);
    server.watcher.emit("unlink", routesFile);
    await expect
      .poll(async () => (await fetch(`${origin}/api/root`)).status, { timeout: 30_000 })
      .toBe(404);
    // The other routes file and the file routes keep serving.
    expect(await read(`${origin}/api/farm`)).toBe("200 farm");
    expect(await read(`${origin}/api/start`)).toBe("200 start");
  }, 90_000);
});
