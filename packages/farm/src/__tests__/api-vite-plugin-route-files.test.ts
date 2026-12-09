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
async function startApp(): Promise<{ origin: string; apiDir: string }> {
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
  return { origin: `http://localhost:${port}`, apiDir };
}

const read = async (url: string) => {
  const response = await fetch(url);
  return `${response.status} ${await response.text()}`;
};

describe("standalone API plugin route files", () => {
  it("serves a route file created or deleted while the dev server runs", async () => {
    const { origin, apiDir } = await startApp();
    expect(await read(`${origin}/api/start`)).toBe("200 start");

    // Vite calls `handleHotUpdate` for an edit only: these reach the router through the watcher.
    const freshDir = path.join(apiDir, "fresh");
    await fs.mkdir(freshDir);
    await fs.writeFile(path.join(freshDir, "route.ts"), route("fresh one"));
    await expect.poll(() => read(`${origin}/api/fresh`), { timeout: 30_000 }).toBe("200 fresh one");

    await fs.rm(path.join(apiDir, "start", "route.ts"));
    await expect
      .poll(async () => (await fetch(`${origin}/api/start`)).status, { timeout: 30_000 })
      .toBe(404);

    // An edit still applies, and the route created meanwhile keeps serving.
    await fs.writeFile(path.join(freshDir, "route.ts"), route("fresh two"));
    await expect.poll(() => read(`${origin}/api/fresh`), { timeout: 30_000 }).toBe("200 fresh two");
  }, 90_000);
});
