// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViteDevServer } from "vite";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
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

async function startApp(): Promise<{ origin: string; root: string; server: ViteDevServer }> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-app-client-entry-")),
  );
  temporaryRoots.add(root);

  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // The entry imports the client plugin runtime from @farm.js/core once an app client entry exists.
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const pkg of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
      path.join(root, "node_modules", pkg),
      "junction",
    );
  }
  const files: Record<string, string> = {
    "package.json": '{"private":true,"type":"module"}',
    "farm.config.ts": 'export default { images: { provider: "none" }, telemetry: false };',
    "src/app/page.tsx": `import React from "react";
export default function Page() { return <main>home</main>; }`,
  };
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }

  const server = await createServer({ root });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return { origin: `http://localhost:${address.port}`, root, server };
}

describe("development app client entry", () => {
  it("loads src/client.ts created while the server runs, and drops it when deleted", async () => {
    const { origin, root, server } = await startApp();
    const appClientImport = 'import farmAppClientDefinition from "/src/client.ts"';
    const clientEntry = async () => (await fetch(`${origin}/@farm/client.js`)).text();
    const send = vi.spyOn(server.ws, "send");

    expect((await fetch(`${origin}/`)).status).toBe(200);
    expect(await clientEntry()).not.toContain(appClientImport);

    // Each change is reported as chokidar would: off macOS, its first scan of a new server can
    // still be running, and it reports nothing for a file that scan finds.
    const file = path.join(root, "src", "client.ts");
    await fs.writeFile(file, "export default { setup() {} };\n");
    server.watcher.emit("add", file);
    await expect.poll(clientEntry, { timeout: 30_000 }).toContain(appClientImport);
    expect(send).toHaveBeenCalledWith({ type: "full-reload", path: "*" });

    // The entry no longer imports a file the browser would fail to load.
    await fs.rm(file);
    server.watcher.emit("unlink", file);
    await expect.poll(clientEntry, { timeout: 30_000 }).not.toContain(appClientImport);
    expect((await fetch(`${origin}/@farm/client.js`)).status).toBe(200);
  }, 90_000);
});
