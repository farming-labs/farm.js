// @vitest-environment node

import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import * as typeArtifacts from "../type-artifacts";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURE_PREFIX = ".tmp-configure-hook-";
const created: string[] = [];

/** Writes a minimal app whose farm.config.ts is `configSource`. */
async function createFixture(configSource: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, FIXTURE_PREFIX));
  created.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // Junctions need no Windows privilege; the type is ignored on POSIX.
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
  await fs.writeFile(path.join(root, "src", "app", "globals.css"), "body{margin:0}");
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    `export default function Page() { return <div>hi</div>; }`,
  );
  await fs.writeFile(path.join(root, "farm.config.ts"), configSource);
  return root;
}

async function buildFixture(
  root: string,
  options: { preset?: string; universal?: boolean } = { preset: "vercel" },
): Promise<void> {
  const userConfig = await loadConfig(root, undefined, "production");
  const config = await resolveConfig({ ...userConfig, root }, "production");
  await build(config, { root, ...options });
}

async function exists(target: string): Promise<boolean> {
  return fs
    .access(target)
    .then(() => true)
    .catch(() => false);
}

afterEach(async () => {
  await Promise.all(
    created
      .splice(0)
      .map((root) =>
        fs
          .rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
          .catch(() => {}),
      ),
  );
});

describe("plugin configure hook during build", () => {
  it("runs the hook", async () => {
    const marker = "configure-ran.txt";
    const root = await createFixture(
      `import fs from "node:fs";
import path from "node:path";
import { definePlugin } from "@farm.js/core";

export default {
  srcDir: "src",
  plugins: [
    definePlugin({
      name: "test:ran",
      configure(config) {
        fs.writeFileSync(path.join(config.root, ${JSON.stringify(marker)}), "ran");
        return config;
      },
    }),
  ],
};
`,
    );

    await buildFixture(root);

    expect(await exists(path.join(root, marker))).toBe(true);
  }, 300000);

  it("derives build output from the config the hook returns", async () => {
    const root = await createFixture(
      `import { definePlugin } from "@farm.js/core";

export default {
  srcDir: "src",
  plugins: [
    definePlugin({
      name: "test:dist-dir",
      configure(config) {
        return { ...config, distDir: ".farm-from-plugin" };
      },
    }),
  ],
};
`,
    );

    await buildFixture(root, {});

    // distDir is read while the build computes its output paths. Running the
    // hook after that point would leave the build writing to the original
    // directory even though the returned config asked for another one.
    const manifest = "route-runtime-manifest.json";
    expect(await exists(path.join(root, ".farm-from-plugin", manifest))).toBe(true);
    expect(await exists(path.join(root, ".farm", manifest))).toBe(false);
    expect(await exists(path.join(root, ".farm-from-plugin", ".output"))).toBe(true);
    expect(await exists(path.join(root, ".farm", ".output"))).toBe(false);
  }, 300000);

  it("keeps the current config when the hook returns nothing", async () => {
    // `configure` is documented as returning a value only when the plugin needs
    // to replace one, so a void return has to leave the build on the config it
    // already had rather than on undefined.
    const root = await createFixture(
      `import { definePlugin } from "@farm.js/core";

export default {
  srcDir: "src",
  distDir: ".farm-configured",
  plugins: [
    definePlugin({
      name: "test:void-return",
      configure() {},
    }),
  ],
};
`,
    );

    await buildFixture(root);

    expect(await exists(path.join(root, ".farm-configured", "route-runtime-manifest.json"))).toBe(
      true,
    );
  }, 300000);

  it("passes the returned config to later hooks", async () => {
    const seen = "seen-dist-dir.txt";
    const root = await createFixture(
      `import fs from "node:fs";
import path from "node:path";
import { definePlugin } from "@farm.js/core";

export default {
  srcDir: "src",
  deploy: { outputDir: ".custom-output" },
  plugins: [
    definePlugin({
      name: "test:later-hooks",
      configure(config) {
        return { ...config, distDir: ".farm-from-plugin" };
      },
      build: {
        before(bundle, context) {
          fs.writeFileSync(
            path.join(context.config.root, ${JSON.stringify(seen)}),
            JSON.stringify({ bundle: bundle.distDir, context: context.config.distDir }),
          );
        },
      },
    }),
  ],
};
`,
    );

    await buildFixture(root);

    const seenValues = JSON.parse(await fs.readFile(path.join(root, seen), "utf8"));
    expect(seenValues).toEqual({
      bundle: ".farm-from-plugin",
      context: ".farm-from-plugin",
    });
    expect(await exists(path.join(root, ".custom-output"))).toBe(true);
  }, 300000);
});

describe("plugin router hooks during build", () => {
  async function createRouterFixture(configSource: string) {
    const root = await createFixture(configSource);
    const app = path.join(root, "src", "app");
    await fs.writeFile(path.join(app, "layout.tsx"), "export default ({ children }) => children;");
    await fs.mkdir(path.join(app, "api", "hello"), { recursive: true });
    await fs.writeFile(
      path.join(app, "api", "hello", "route.ts"),
      'export function GET() { return new Response("hello"); }',
    );
    return root;
  }

  it("reports pages and layouts, their summary, then API routes", async () => {
    const root = await createRouterFixture(`import fs from "node:fs/promises";
import path from "node:path";

export default {
  plugins: [{
    name: "test:route-report",
    setup() { return []; },
    router: {
      discovered(route, { state }) { state.push(route); },
      generated(summary, { state }) { state.push(summary); },
    },
    build: {
      async after(bundle, { state }) {
        await fs.writeFile(path.join(bundle.root, "routes.json"), JSON.stringify(state));
      },
    },
  }],
};`);
    await buildFixture(root);

    const app = path.join(root, "src", "app");
    const page = { kind: "page", pattern: "/", modulePath: path.join(app, "page.tsx") };
    const layout = { kind: "layout", pattern: "/", modulePath: path.join(app, "layout.tsx") };
    expect(JSON.parse(await fs.readFile(path.join(root, "routes.json"), "utf8"))).toEqual([
      page,
      layout,
      { routes: [page, layout], pageCount: 1, layoutCount: 1 },
      {
        kind: "api",
        path: "/api/hello",
        filePath: path.join(app, "api", "hello", "route.ts"),
        methods: ["GET"],
      },
    ]);
  }, 300000);

  it("finishes pending type writes before reporting a route discovery failure", async () => {
    const root = await createFixture("export default {};");
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const failure = new Error("Route report rejected");
    let typesPresentOnError: boolean | undefined;
    const config = await resolveConfig(
      {
        root,
        plugins: [
          {
            name: "test:reject-route-report",
            router: {
              async generated() {
                await started.promise;
                // Reject the route while type generation is still paused.
                setImmediate(release.resolve);
                throw failure;
              },
            },
            onError() {
              typesPresentOnError = existsSync(path.join(root, "src", "farm.d.ts"));
            },
          },
        ],
      },
      "production",
    );
    const generate = typeArtifacts.generateFarmTypeArtifacts;
    const generation = vi
      .spyOn(typeArtifacts, "generateFarmTypeArtifacts")
      .mockImplementationOnce(async (options) => {
        started.resolve();
        await release.promise;
        return generate(options);
      });
    try {
      await expect(build(config, { root })).rejects.toBe(failure);
      expect(typesPresentOnError).toBe(true);
    } finally {
      release.resolve();
      await generation.mock.results[0]?.value;
      generation.mockRestore();
    }
  });

  it.each([true, false])(
    "rejects when a route guard throws (universal: %s)",
    async (universal) => {
      const root = await createRouterFixture(`export default {
  plugins: [{
    name: "test:route-guard",
    router: {
      discovered(route) {
        if (route.kind === "api" && route.path === "/api/hello") {
          throw new Error("Reserved API route: " + route.path);
        }
      },
    },
  }],
};`);

      await expect(buildFixture(root, { universal })).rejects.toThrow(
        "Reserved API route: /api/hello",
      );
    },
    300000,
  );
});
