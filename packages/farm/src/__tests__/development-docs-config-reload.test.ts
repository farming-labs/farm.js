// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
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

async function writeModule(root: string, relativePath: string, source: string): Promise<void> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, source);
}

const sidebar = (title: string) =>
  `export const sidebar = [{ title: ${JSON.stringify(title)} }];\n`;

/**
 * A docs adapter app whose docs config takes its sidebar from another module, as an app with a
 * long sidebar keeps it in its own file. The adapter answers /docs/sidebar with the config it got.
 */
async function startDocsAdapterApp(): Promise<{
  origin: string;
  root: string;
  server: ViteDevServer;
}> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-docs-config-")),
  );
  temporaryRoots.add(root);

  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  for (const pkg of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
      path.join(root, "node_modules", pkg),
      "junction",
    );
  }
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await writeModule(root, "docs/guide.md", "---\ntitle: Guide\n---\n# Guide\n");
  await writeModule(root, "src/sidebar.ts", sidebar("Before"));
  await writeModule(
    root,
    "docs.config.ts",
    `import { sidebar } from "./src/sidebar";
export default { entry: "docs", navigation: { sidebar } };
`,
  );
  const adapterServer = path.join(root, "docs-adapter/server.mjs");
  await writeModule(
    root,
    "docs-adapter/server.mjs",
    `export function createFarmDocsRuntimeHandler(config) {
  return async (request) => {
    if (new URL(request.url).pathname !== "/docs/sidebar") return null;
    return Response.json(config.navigation.sidebar);
  };
}`,
  );
  await writeModule(root, "docs-adapter/ui.mjs", "export function hydrateFarmDocs() {}\n");
  await fs.writeFile(
    path.join(root, "farm.config.ts"),
    `export default {
  docs: {
    enabled: true,
    entry: "/docs",
    contentDir: "docs",
    configPath: "docs.config.ts",
    adapter: {
      id: "test-docs",
      protocol: 1,
      server: ${JSON.stringify(adapterServer)},
      ui: ${JSON.stringify(path.join(root, "docs-adapter/ui.mjs"))},
    },
  },
  images: { provider: "none" },
};`,
  );
  // An API route that reads the same sidebar module as the docs config.
  await writeModule(
    root,
    "src/app/api/sidebar/route.ts",
    `import { sidebar } from "../../../sidebar";
export function GET() { return Response.json(sidebar); }`,
  );
  await writeModule(
    root,
    "src/app/page.tsx",
    `import React from "react";
export default function Page() { return <main>home</main>; }`,
  );

  const server = await createServer({ root });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return { origin: `http://localhost:${address.port}`, root, server };
}

describe("development docs config", () => {
  it("serves an edit to a module the docs config imports without a restart", async () => {
    const { origin, root } = await startDocsAdapterApp();
    const readSidebar = async () => (await fetch(`${origin}/docs/sidebar`)).json();

    expect(await readSidebar()).toEqual([{ title: "Before" }]);

    await fs.writeFile(path.join(root, "src/sidebar.ts"), sidebar("After"));
    await expect.poll(readSidebar, { timeout: 10_000 }).toEqual([{ title: "After" }]);
    // An API route importing the same module serves the edit too.
    await expect
      .poll(async () => (await fetch(`${origin}/api/sidebar`)).json(), { timeout: 10_000 })
      .toEqual([{ title: "After" }]);

    // The config module itself.
    await fs.writeFile(
      path.join(root, "docs.config.ts"),
      `export default { entry: "docs", navigation: { sidebar: [{ title: "Inline" }] } };\n`,
    );
    await expect.poll(readSidebar, { timeout: 10_000 }).toEqual([{ title: "Inline" }]);
  }, 60_000);

  it("keeps serving after a docs config edit that fails to load", async () => {
    const { origin, root, server } = await startDocsAdapterApp();
    const status = async () => (await fetch(`${origin}/docs/sidebar`)).status;
    expect(await status()).toBe(200);

    const configFile = path.join(root, "docs.config.ts");
    await fs.writeFile(configFile, `throw new Error("mid-edit");\n`);
    await expect.poll(status, { timeout: 10_000 }).toBe(500);

    await fs.writeFile(
      configFile,
      `export default { entry: "docs", navigation: { sidebar: [{ title: "Fixed" }] } };\n`,
    );
    // The watcher drops a second change to a file within 50 ms of the first, and the error above
    // can arrive sooner than that, as it does on Linux and Windows.
    server.watcher.emit("change", configFile);
    await expect
      .poll(async () => (await fetch(`${origin}/docs/sidebar`)).json(), { timeout: 10_000 })
      .toEqual([{ title: "Fixed" }]);
  }, 60_000);
});
