// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentModuleNode, HotUpdateOptions, Plugin, ViteDevServer } from "vite";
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

const page = (text: string) => `import React from "react";
export default function Page() { return <main>${text}</main>; }`;

async function startApp(): Promise<{ origin: string; root: string; server: ViteDevServer }> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-deleted-entries-")),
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
  const files: Record<string, string> = {
    "package.json": '{"private":true,"type":"module"}',
    "farm.config.ts": 'export default { images: { provider: "none" }, telemetry: false };',
    "src/lib/shared.ts": 'export const shared = "shared";',
    "src/app/page.tsx": `import React from "react";
import { shared } from "../lib/shared";
export default function Page() { return <main>{shared}</main>; }`,
    "src/app/gone/page.tsx": page("gone one"),
    "src/app/api/gone/route.ts": 'export function GET() { return new Response("gone"); }',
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

/**
 * The modules the SSR environment reloads for a deleted file: Vite runs each plugin's `hotUpdate`
 * hook in order, and a full reload follows only when modules are left. Driving the hooks directly
 * keeps watcher timing out of the assertions.
 */
async function ssrModulesToReload(
  server: ViteDevServer,
  file: string,
): Promise<EnvironmentModuleNode[]> {
  const ssr = server.environments.ssr;
  const hooks = ssr.plugins.flatMap((plugin: Plugin) =>
    plugin.hotUpdate ? [plugin.hotUpdate] : [],
  );
  const order = (hook: (typeof hooks)[number]) =>
    typeof hook === "object" && hook.order === "pre"
      ? 0
      : typeof hook === "object" && hook.order === "post"
        ? 2
        : 1;
  let modules = [...(ssr.moduleGraph.getModulesByFile(file) ?? [])];
  for (const hook of [...hooks].sort((a, b) => order(a) - order(b))) {
    const handler = typeof hook === "function" ? hook : hook.handler;
    const options: HotUpdateOptions = {
      type: "delete",
      file,
      timestamp: Date.now(),
      modules,
      read: async () => "",
      server,
    };
    modules =
      (await handler.call({ ...ssr.pluginContainer.minimalContext, environment: ssr }, options)) ??
      modules;
  }
  return modules;
}

describe("development deleted entries", () => {
  it("drops a deleted page or API route without reloading the server graph", async () => {
    const { origin, root, server } = await startApp();
    const errors: string[] = [];
    const logError = server.environments.ssr.logger.error.bind(server.environments.ssr.logger);
    vi.spyOn(server.environments.ssr.logger, "error").mockImplementation((message, options) => {
      errors.push(String(message));
      logError(message, options);
    });

    expect((await fetch(`${origin}/gone`)).status).toBe(200);
    expect(await (await fetch(`${origin}/api/gone`)).text()).toBe("gone");
    expect(await (await fetch(`${origin}/`)).text()).toContain("shared");

    // Vite keys its module graph by POSIX paths, Windows included.
    const file = (relative: string) => path.join(root, relative).replace(/\\/g, "/");
    const pageFile = file("src/app/gone/page.tsx");
    const routeFile = file("src/app/api/gone/route.ts");
    await fs.rm(pageFile);
    await fs.rm(routeFile);
    // Nothing imports either file: a full reload would only import the deleted file again.
    expect(await ssrModulesToReload(server, pageFile)).toEqual([]);
    expect(await ssrModulesToReload(server, routeFile)).toEqual([]);
    await expect
      .poll(async () => (await fetch(`${origin}/gone`)).status, { timeout: 30_000 })
      .toBe(404);
    await expect
      .poll(async () => (await fetch(`${origin}/api/gone`)).status, { timeout: 30_000 })
      .toBe(404);

    // A module a page imports still reloads that page.
    const sharedFile = file("src/lib/shared.ts");
    expect((await ssrModulesToReload(server, sharedFile)).map((node) => node.file)).toEqual([
      sharedFile,
    ]);

    // A page created at the deleted path loads its own source, not the deleted module.
    await fs.writeFile(pageFile, page("gone two"));
    await expect
      .poll(async () => (await fetch(`${origin}/gone`)).text(), { timeout: 30_000 })
      .toContain("gone two");
    expect(errors.filter((message) => message.includes("full reload"))).toEqual([]);
  }, 90_000);
});
