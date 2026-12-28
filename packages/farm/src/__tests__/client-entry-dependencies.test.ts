// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { defineIntegration } from "../integrations";
import { definePlugin } from "../plugin";
import { getFarmClientEntryDependencies } from "../server/client-entry-dependencies";
import { createServer } from "../server/create-server";
import type { FarmConfig } from "../types";

/**
 * Farm's browser entry imports `src/client.*`, plugins' browser halves and more, which no route
 * file does. Vite's dependency scan starts from route files, so it found their packages on the
 * first page request, bundled again, and reloaded the page while it loaded.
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

/** An app with `files`, and with `packages` installed in its node_modules. */
async function createApp(
  files: Record<string, string>,
  packages: readonly string[] = [],
): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-client-entry-dependencies-"));
  roots.push(root);
  const all: Record<string, string> = {
    "package.json": '{"type":"module","private":true}',
    "src/app/page.tsx": "export default function Page() { return <main>home</main>; }\n",
    ...files,
  };
  for (const name of packages) {
    all[`node_modules/${name}/package.json`] = JSON.stringify({
      name,
      type: "module",
      exports: { ".": "./index.js", "./client": "./index.js" },
    });
    all[`node_modules/${name}/index.js`] = "export const start = () => {};\nexport default {};\n";
  }
  for (const [relativePath, source] of Object.entries(all)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  await fs.mkdir(path.join(root, "node_modules/@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules/@farm.js/core"), "junction");
  return root;
}

/** A plugin whose browser half is a module of its own, as `@farm.js/search` has. */
function pluginWithClient(setup: string) {
  return definePlugin({
    name: "test:client",
    client: { setup: new Function(`return ${setup}`)() },
  });
}

describe("the development dependency optimizer", () => {
  it("bundles what the browser entry imports before the first request", async () => {
    const root = await createApp(
      {
        "src/client.ts": 'import "./lib/monitoring";\nexport default {};\n',
        "src/lib/monitoring.ts": 'import { start } from "monitor-kit";\nstart();\n',
      },
      ["monitor-kit", "search-kit"],
    );
    const server = await createServer({
      root,
      images: { provider: "none" },
      plugins: [pluginWithClient('async () => (await import("search-kit/client")).start()')],
    });
    servers.push(server);
    const optimizer = server.environments.client.depsOptimizer;
    if (!optimizer) throw new Error("The client environment has no dependency optimizer.");
    await optimizer.init();
    await optimizer.scanProcessing;
    expect(Object.keys(optimizer.metadata.discovered)).toEqual(
      expect.arrayContaining(["monitor-kit", "search-kit/client"]),
    );
  }, 60_000);
});

describe("getFarmClientEntryDependencies", () => {
  it("finds the renderer's app setup, a provider, the cache adapter, and a docs UI", async () => {
    const root = await createApp(
      {
        "src/vue-app.ts": "export default () => {};\n",
        "src/components/provider.tsx": "export default ({ children }) => children;\n",
        "src/cache-adapter.ts": "export default {};\n",
      },
      ["docs-kit"],
    );
    const dependencies = await getFarmClientEntryDependencies(
      {
        renderer: {
          name: "vue",
          vite: "v",
          server: "s",
          client: "c",
          appSetup: "./src/vue-app.ts",
        },
        integrations: {
          team: defineIntegration({
            name: "team",
            category: "auth",
            providers: [
              { name: "team", type: "custom", component: { module: "@/components/provider" } },
            ],
          }),
        },
        cache: { client: { adapter: "./src/cache-adapter" } },
        docs: { enabled: true, adapter: { server: "docs-kit", ui: "docs-kit/client" } },
      } as unknown as FarmConfig,
      root,
    );
    expect(dependencies.entries.sort()).toEqual([
      "src/cache-adapter.ts",
      "src/components/provider.tsx",
      "src/vue-app.ts",
    ]);
    expect(dependencies.include).toContain("docs-kit/client");
  });

  it("leaves out linked packages and what the app or a plugin excludes", async () => {
    const root = await createApp({ "packages/linked-kit/package.json": '{"name":"linked-kit"}' }, [
      "excluded-kit",
      "plain-kit",
    ]);
    await fs.symlink(
      path.join(root, "packages/linked-kit"),
      path.join(root, "node_modules/linked-kit"),
      "junction",
    );
    const setup = `async () => {
      await import("excluded-kit/client");
      await import("linked-kit/client");
      await import("missing-kit");
      await import("plain-kit");
    }`;
    const config = {
      plugins: [pluginWithClient(setup)],
      vite: { optimizeDeps: { exclude: ["excluded-kit"] } },
    } as unknown as FarmConfig;
    expect(await getFarmClientEntryDependencies(config, root)).toEqual({
      entries: [],
      include: ["plain-kit"],
    });
  });

  it("skips a mistake in the configuration, which the browser entry reports", async () => {
    const root = await createApp({}, ["plain-kit"]);
    const config = {
      plugins: [pluginWithClient('async () => { await import("plain-kit"); }')],
      cache: { client: { adapter: "./src/missing-adapter" } },
      renderer: { name: "vue", vite: "v", server: "s", client: "c", appSetup: "./src/missing.ts" },
    } as unknown as FarmConfig;
    expect(await getFarmClientEntryDependencies(config, root)).toEqual({
      entries: [],
      include: ["plain-kit"],
    });
  });

  it("finds nothing for an app without any, or without a renderer", async () => {
    const root = await createApp({ "src/client.ts": "export default {};\n" });
    const none = { entries: [], include: [] };
    expect(await getFarmClientEntryDependencies({ srcDir: "web" }, root)).toEqual(none);
    expect(await getFarmClientEntryDependencies({ renderer: false }, root)).toEqual(none);
  });
});
