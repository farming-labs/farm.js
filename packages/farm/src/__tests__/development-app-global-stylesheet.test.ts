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

async function startApp(
  config: (root: string) => string = () => "{}",
  extraFiles: Record<string, string> = {},
): Promise<{ origin: string; root: string; server: ViteDevServer }> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-app-global-stylesheet-")),
  );
  temporaryRoots.add(root);

  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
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
    "farm.config.ts": `export default { images: { provider: "none" }, telemetry: false, ...${config(root)} };`,
    "src/app/page.tsx": `import React from "react";
export default function Page() { return <main>home</main>; }`,
    ...extraFiles,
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

describe("development app global stylesheet", () => {
  it("reloads open pages when src/app/globals.css is created or deleted", async () => {
    const { origin, root, server } = await startApp();
    const stylesheetLink = 'href="/src/app/globals.css"';
    const page = async () => (await fetch(`${origin}/`)).text();
    const send = vi.spyOn(server.ws, "send");

    expect(await page()).not.toContain(stylesheetLink);

    // Nothing imports the file, so Vite has no update to send an open page for it. Each change is
    // reported as chokidar would: off macOS, its first scan of a new server can still be running,
    // and it reports nothing for a file that scan finds.
    const file = path.join(root, "src", "app", "globals.css");
    await fs.writeFile(file, "main { color: red; }\n");
    server.watcher.emit("add", file);
    expect(send).toHaveBeenCalledWith({ type: "full-reload", path: "*" });
    expect(await page()).toContain(stylesheetLink);

    send.mockClear();
    await fs.rm(file);
    server.watcher.emit("unlink", file);
    expect(send).toHaveBeenCalledWith({ type: "full-reload", path: "*" });
    expect(await page()).not.toContain(stylesheetLink);
  }, 90_000);

  it("links it on the docs runtime's pages once created, and not once deleted", async () => {
    const { origin, root, server } = await startApp(
      () => `{ docs: { enabled: true, entry: "/docs", contentDir: "docs", adapter: false } }`,
      { "docs/guide.md": "---\ntitle: Guide\n---\n# Guide\n" },
    );
    const linked = async () =>
      (await (await fetch(`${origin}/docs/guide`)).text()).includes(
        'rel="stylesheet" href="/src/app/globals.css"',
      );
    expect(await linked()).toBe(false);

    const file = path.join(root, "src", "app", "globals.css");
    await fs.writeFile(file, "main { color: red; }\n");
    server.watcher.emit("add", file);
    expect(await linked()).toBe(true);

    await fs.rm(file);
    server.watcher.emit("unlink", file);
    expect(await linked()).toBe(false);
  }, 90_000);

  it("gives a docs adapter the stylesheet once created, and not once deleted", async () => {
    const { origin, root, server } = await startApp(
      (root) =>
        `{ docs: { enabled: true, entry: "/docs", contentDir: "docs", adapter: ${JSON.stringify({
          id: "test-docs",
          protocol: 1,
          server: path.join(root, "docs-adapter/server.mjs"),
          ui: path.join(root, "docs-adapter/ui.mjs"),
        })} } }`,
      {
        "docs/guide.md": "---\ntitle: Guide\n---\n# Guide\n",
        // The adapter answers /docs/stylesheets with the stylesheets its handler was created with.
        "docs-adapter/server.mjs": `export function createFarmDocsRuntimeHandler(_config, options) {
  return async (request) =>
    new URL(request.url).pathname === "/docs/stylesheets" ? Response.json(options.stylesheets) : null;
}`,
        "docs-adapter/ui.mjs": "export function hydrateFarmDocs() {}\n",
      },
    );
    const stylesheets = async () => (await fetch(`${origin}/docs/stylesheets`)).json();
    expect(await stylesheets()).not.toContain("/src/app/globals.css");

    const file = path.join(root, "src", "app", "globals.css");
    await fs.writeFile(file, "main { color: red; }\n");
    server.watcher.emit("add", file);
    await expect.poll(stylesheets, { timeout: 10_000 }).toContain("/src/app/globals.css");

    await fs.rm(file);
    server.watcher.emit("unlink", file);
    await expect.poll(stylesheets, { timeout: 10_000 }).not.toContain("/src/app/globals.css");
  }, 90_000);
});
