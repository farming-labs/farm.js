import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { init, parse } from "es-module-lexer";
import { describe, expect, it } from "vitest";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

const { FARM_CLIENT_ROOT_ID, FARM_CLIENT_ROOT_MODULES } = createRequire(import.meta.url)(
  "@farm.js/core/server",
) as typeof import("@farm.js/core/server");

const plugin = (name: string) => farmRsc().find((candidate) => candidate.name === name)! as any;

describe("@farm.js/core imports in an rsc app", () => {
  it("gives browser code the root entry's browser exports", () => {
    const { applyToEnvironment, resolveId, load } = plugin("@farm.js/plugin/rsc:client-core-root");
    expect(["client", "ssr", "rsc"].filter((name) => applyToEnvironment({ name }))).toEqual([
      "client",
    ]);
    expect(resolveId("@farm.js/core")).toBe(FARM_CLIENT_ROOT_ID);
    // What the dev server's alias makes of it.
    const entry = createRequire(import.meta.url).resolve("@farm.js/core");
    expect(resolveId(path.join(path.dirname(entry), "index.mjs"))).toBe(FARM_CLIENT_ROOT_ID);
    expect(resolveId("@farm.js/core/client")).toBeNull();
    expect(load(FARM_CLIENT_ROOT_ID)).toContain('from "@farm.js/core/client"');
  });

  it("pre-bundles those exports, and never the root entry", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-core-root-"));
    try {
      linkRscFixtureDependencies(root);
      const file = path.join(root, "src/app/link.tsx");
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, '"use client";\nexport { Link } from "@farm.js/core";\n');
      const resolved = await plugin("@farm.js/plugin/rsc:config").config(
        { root, experimental: { serverComponents: true } },
        { command: "serve", mode: "development" },
      );
      const { include, rolldownOptions } = resolved.environments.client.optimizeDeps;
      expect(include).toEqual(expect.arrayContaining([...FARM_CLIENT_ROOT_MODULES]));
      expect(include).not.toContain("@farm.js/core");
      // A package that imports the root entry is bundled with its browser exports too.
      const [bundled] = rolldownOptions.plugins;
      expect(bundled.resolveId("@farm.js/core")).toBe(FARM_CLIENT_ROOT_ID);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("pre-bundles the packages a linked @farm.js/core loads as source", async () => {
    // A linked package is served as source where a server component refers to its client module.
    const dist = path.dirname(createRequire(import.meta.url).resolve("@farm.js/core"));
    const packages = new Set<string>();
    const files = new Set([path.join(dist, "client.react-server.mjs")]);
    await init;
    for (const file of files) {
      const [imports] = parse(readFileSync(file, "utf8"));
      for (const { n: specifier } of imports) {
        if (!specifier) continue;
        if (specifier.startsWith(".")) files.add(path.resolve(path.dirname(file), specifier));
        else if (!specifier.startsWith("@farm.js/core/")) packages.add(specifier);
      }
    }
    expect(packages).toContain("@farm.js/islx/react");

    const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-linked-core-"));
    try {
      linkRscFixtureDependencies(root);
      const resolved = await plugin("@farm.js/plugin/rsc:config").config(
        { root, experimental: { serverComponents: true } },
        { command: "serve", mode: "development" },
      );
      const included = resolved.environments.client.optimizeDeps.include.map((entry: string) =>
        entry.replace("@farm.js/core > ", ""),
      );
      expect([...packages].filter((name) => !included.includes(name))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("gives server code in development each name from its subpath, as a build does", async () => {
    const { applyToEnvironment, transform } = plugin("@farm.js/plugin/rsc:core-runtime-dev");
    expect(["client", "ssr", "rsc"].filter((name) => applyToEnvironment({ name }))).toEqual([
      "ssr",
      "rsc",
    ]);
    const rewrite = async (code: string) =>
      (await transform.call({ environment: { name: "rsc" } }, code, "/src/app/page.tsx"))?.code;
    expect(await rewrite('import { Link } from "@farm.js/core";\nLink;\n')).toBe(
      'import { Link } from "@farm.js/core/client";\nLink;\n',
    );
    expect(await rewrite('import { after, Link as A } from "@farm.js/core";\nA;\n')).toBe(
      'import { after } from "@farm.js/core/after"; import { Link as A } from "@farm.js/core/client";\nA;\n',
    );
    // The dev server can load what a standalone server cannot.
    expect(await rewrite('import { after, createStorageClient } from "@farm.js/core";\n')).toBe(
      'import { after } from "@farm.js/core/after"; import { createStorageClient } from "@farm.js/core/storage";\n',
    );
    expect(await rewrite('import { after, defineConfig } from "@farm.js/core";\n')).toBe(
      'import { after } from "@farm.js/core/after"; import { defineConfig } from "@farm.js/core";\n',
    );
    expect(await rewrite('import { defineConfig } from "@farm.js/core";\n')).toBeUndefined();
    expect(await rewrite('import * as core from "@farm.js/core";\n')).toBeUndefined();
  });

  it("gives server code API callers it can call, and references to the rest of the client", async () => {
    const callers = "@farm.js/core/internal/client-callers";
    const source =
      'import { createApiClients as clients, Link } from "@farm.js/core/client";\nclients();\n';
    const rewritten = `import { createApiClients as clients } from "${callers}"; import { Link } from "@farm.js/core/client";\nclients();\n`;
    const development = plugin("@farm.js/plugin/rsc:core-runtime-dev").transform;
    const develop = async (name: string) =>
      (await development.call({ environment: { name } }, source, "/src/lib/api.ts"))?.code;
    expect(await develop("rsc")).toBe(rewritten);
    expect(await develop("ssr")).toBeUndefined();

    const { transform } = plugin("@farm.js/plugin/rsc:core-runtime");
    const build = async (name: string, code: string) =>
      (await transform.call({ environment: { name } }, code, "/src/lib/api.ts"))?.code;
    expect(await build("rsc", source)).toBe(rewritten);
    // Rendering client components to HTML runs the client entry itself.
    expect(await build("ssr", source)).toBeUndefined();
    expect(await build("client", source)).toBeUndefined();
    expect(await build("rsc", 'import { Link } from "@farm.js/core/client";\n')).toBeUndefined();
    expect(await build("rsc", 'import * as c from "@farm.js/core/client";\n')).toBeUndefined();
    // The root entry has the same names.
    expect(await build("rsc", 'import { createIntegrations } from "@farm.js/core";\n')).toBe(
      `import { createIntegrations } from "${callers}";\n`,
    );
    expect(await build("ssr", 'import { createIntegrations } from "@farm.js/core";\n')).toBe(
      'import { createIntegrations } from "@farm.js/core/client";\n',
    );
  });
});
