// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { init, parse } from "es-module-lexer";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { createFarmHoistedTagsSource } from "../client/navigation-scripts";
import type { FarmRenderer } from "../renderer";
import { createServer } from "../server/create-server";
import { getFarmClientOptimizeDepsInclude } from "../server/vite-config";

/**
 * The first page of a new `farm dev` loaded twice. Farm's browser entry imports runtimes that no
 * app file imports, so Vite's dependency scan cannot see them. The ones React's islands use were
 * not listed for it either: Vite found them on the first request, bundled again, and reloaded the
 * page. In islands mode the entry also had its router import rewritten to a client reference, a
 * new file in the app, and Vite reloaded the page for that too.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];
const servers: ViteDevServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(
    roots
      .splice(0)
      .map((root) =>
        fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
      ),
  );
});

/** A React app whose async page hydrates its counter as an island. */
async function createApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-dev-client-entry-prebundle-"));
  roots.push(root);
  const files: Record<string, string> = {
    "package.json": '{"type":"module","private":true}',
    "src/app/page.tsx": `import { Counter } from "../components/counter";
export default async function Page() { return <Counter />; }
`,
    "src/components/counter.tsx": `"use client";
import { useState } from "react";
export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}
`,
  };
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  // The app resolves Farm from its own node_modules, as an installed app does.
  await fs.mkdir(path.join(root, "node_modules/@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules/@farm.js/core"), "junction");
  return root;
}

async function startServer(mode?: "islands"): Promise<{ root: string; server: ViteDevServer }> {
  const root = await createApp();
  const server = await createServer({
    root,
    images: { provider: "none" },
    ...(mode ? { serverComponents: { mode } } : {}),
  });
  servers.push(server);
  return { root, server };
}

/** The code of a browser module Farm generates. */
async function loadModule(server: ViteDevServer, id: string): Promise<string> {
  const loaded = await server.environments.client.pluginContainer.load(id);
  return typeof loaded === "string" ? loaded : (loaded?.code ?? "");
}

/**
 * The Farm modules a browser module Farm generates imports, before it runs or later: Vite finds a
 * dynamic import on the first request too.
 */
async function farmImports(code: string): Promise<string[]> {
  await init;
  const [imports] = parse(code);
  return imports
    .map((entryImport) => entryImport.n)
    .filter((specifier): specifier is string => !!specifier?.startsWith("@farm.js/core"));
}

describe("the development client entry of a React app", () => {
  it.each([
    [
      "with islands on an async page",
      undefined,
      ["/@farm/client.js"],
      [
        "@farm.js/core/internal/hoisted-tags",
        "@farm.js/core/internal/isolated-boundary",
        "@farm.js/core/internal/server-tree",
      ],
    ],
    [
      "in islands mode",
      "islands" as const,
      ["/@farm/client-boot.js", "/@farm/client.js"],
      ["@farm.js/core/internal/islands-boot", "@farm.js/core/internal/islands-runtime"],
    ],
  ])(
    "imports only modules Vite bundled before the first request, %s",
    async (_name, mode, entries, runtimes) => {
      const { server } = await startServer(mode);
      const optimizer = server.environments.client.depsOptimizer;
      if (!optimizer) throw new Error("The client environment has no dependency optimizer.");
      await optimizer.init();
      await optimizer.scanProcessing;
      const bundled = Object.keys(optimizer.metadata.discovered);

      const imported = (
        await Promise.all(entries.map(async (id) => farmImports(await loadModule(server, id))))
      ).flat();
      expect(imported).toEqual(expect.arrayContaining(runtimes));
      expect(imported.filter((specifier) => !bundled.includes(specifier))).toEqual([]);
    },
    60_000,
  );

  it("lists what the entry of another renderer imports for its head tags", async () => {
    const renderer = { name: "svelte", client: "@farm.js/svelte/client" } as FarmRenderer;
    const imported = await farmImports(createFarmHoistedTagsSource(false));
    expect(imported).toContain("@farm.js/core/internal/rendered-head");
    expect(getFarmClientOptimizeDepsInclude(renderer)).toEqual(expect.arrayContaining(imported));
  });

  it("writes no client reference for its own imports in islands mode", async () => {
    const { root, server } = await startServer("islands");
    const client = server.environments.client;
    // Farm's own transform: Vite's would wait for the bundled dependencies as well.
    const farm = client.plugins.find((plugin) => plugin.name === "farm");
    const transform = farm?.transform as (
      this: unknown,
      code: string,
      id: string,
      options: { ssr: boolean },
    ) => Promise<{ code?: string } | string | null | undefined>;
    const code = await loadModule(server, "/@farm/client.js");
    expect(code).toContain("SPARouter");
    const result = await transform.call(
      client.pluginContainer.minimalContext,
      code,
      "/@farm/client.js",
      {
        ssr: false,
      },
    );
    const transformed = typeof result === "string" ? result : (result?.code ?? code);
    expect(transformed).not.toContain("/.farm/client-references/");
    await expect(fs.stat(path.join(root, ".farm/client-references"))).rejects.toThrow("ENOENT");
  }, 60_000);
});
