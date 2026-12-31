// @vitest-environment node
import fs from "fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build as viteBuild, createServer, type InlineConfig, type ViteDevServer } from "vite";
import {
  FARM_OPTIMIZED_PACKAGE_IMPORTS,
  farmPackageImportsPlugin,
  farmLinkedCoreImportsPlugin,
  readFarmPackageBarrel,
  resolveFarmOptimizedPackageImports,
  rewriteFarmPackageImports,
} from "../package-imports";
import { FarmSourceSnapshotStore } from "../utils/source-snapshot";

const roots: string[] = [];
const servers: ViteDevServer[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) await server.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, files: Record<string, string>) {
  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), contents);
  }
}

// An icon package in the shape of lucide-react: an entry that re-exports one module per icon,
// an `export *` sub-barrel, a namespace re-export, and `sideEffects: false`.
function iconPackage(root: string, manifest: Record<string, unknown> = {}) {
  write(root, {
    "node_modules/icons/package.json": JSON.stringify({
      name: "icons",
      sideEffects: false,
      exports: {
        ".": {
          types: "./dist/index.d.ts",
          module: "./dist/index.mjs",
          node: "./dist/index.cjs",
          import: "./dist/index.mjs",
        },
      },
      ...manifest,
    }),
    "node_modules/icons/dist/index.mjs": [
      "import * as index from './icons/index.mjs';",
      "export { index as icons };",
      "export { default as Zap, default as ZapIcon } from './icons/zap.mjs';",
      "export * from './icons/index.mjs';",
      "export { createIcon } from './create-icon.mjs';",
    ].join("\n"),
    "node_modules/icons/dist/icons/index.mjs":
      "export { default as Sun } from './sun.mjs';\nexport { default as Moon } from './moon.mjs';\n",
    "node_modules/icons/dist/icons/zap.mjs": "export default 'zap';\n",
    "node_modules/icons/dist/icons/sun.mjs": "export default 'sun';\n",
    "node_modules/icons/dist/icons/moon.mjs":
      "globalThis.__moonLoaded = true;\nexport default 'moon';\n",
    "node_modules/icons/dist/create-icon.mjs": "export const createIcon = (n) => n;\n",
  });
  return fs.realpathSync(path.join(root, "node_modules/icons"));
}

function tempRoot() {
  const root = fs.realpathSync(mkdtempSync(path.join(tmpdir(), "farm-package-imports-")));
  roots.push(root);
  return root;
}

describe("readFarmPackageBarrel", () => {
  it("maps every export of a re-export barrel to its module", () => {
    const root = tempRoot();
    const dir = iconPackage(root);
    const barrel = readFarmPackageBarrel(root, "icons")!;
    expect(barrel.get("Zap")).toEqual({
      file: path.join(dir, "dist/icons/zap.mjs"),
      name: "default",
    });
    expect(barrel.get("ZapIcon")).toEqual({
      file: path.join(dir, "dist/icons/zap.mjs"),
      name: "default",
    });
    expect(barrel.get("Moon")).toEqual({
      file: path.join(dir, "dist/icons/moon.mjs"),
      name: "default",
    });
    expect(barrel.get("createIcon")).toEqual({
      file: path.join(dir, "dist/create-icon.mjs"),
      name: "createIcon",
    });
    expect(barrel.get("icons")).toEqual({
      file: path.join(dir, "dist/icons/index.mjs"),
      name: "*",
    });
  });

  it("reads the names of an export list that holds comments", () => {
    const root = tempRoot();
    const dir = iconPackage(root);
    write(root, {
      "node_modules/icons/dist/icons/index.mjs":
        "export {\n  default as Sun, // light\n  default as SunIcon, // dark\n} from './sun.mjs';\n",
    });
    const barrel = readFarmPackageBarrel(root, "icons")!;
    const sun = { file: path.join(dir, "dist/icons/sun.mjs"), name: "default" };
    expect(barrel.get("Sun")).toEqual(sun);
    expect(barrel.get("SunIcon")).toEqual(sun);
  });

  it("leaves a package alone when its entry is CommonJS, ambiguous between environments, or impure with side effects", () => {
    const cjs = tempRoot();
    iconPackage(cjs, { exports: undefined, main: "./dist/index.cjs" });
    expect(readFarmPackageBarrel(cjs, "icons")).toBeNull();

    const browser = tempRoot();
    iconPackage(browser, {
      exports: { ".": { browser: "./dist/browser.mjs", import: "./dist/index.mjs" } },
    });
    expect(readFarmPackageBarrel(browser, "icons")).toBeNull();

    const node = tempRoot();
    iconPackage(node, {
      exports: { ".": { node: "./dist/index.cjs", import: "./dist/index.mjs" } },
    });
    expect(readFarmPackageBarrel(node, "icons")).toBeNull();

    const impure = tempRoot();
    iconPackage(impure, { sideEffects: undefined });
    write(impure, {
      "node_modules/icons/dist/index.mjs":
        "export { default as Zap } from './icons/zap.mjs';\nexport const version = '1';\n",
    });
    expect(readFarmPackageBarrel(impure, "icons")).toBeNull();
    // The same local export is fine once the package declares it has no side effects.
    const pure = tempRoot();
    iconPackage(pure);
    write(pure, {
      "node_modules/icons/dist/index.mjs":
        "export { default as Zap } from './icons/zap.mjs';\nexport const version = '1';\n",
    });
    expect(readFarmPackageBarrel(pure, "icons")?.get("Zap")?.name).toBe("default");
    expect(readFarmPackageBarrel(pure, "icons")?.has("version")).toBe(false);
  });

  it("leaves a package alone when its barrel is a client or server boundary", () => {
    // The boundary belongs to the barrel: a deep import of zap.mjs would leave it behind.
    for (const directive of ['"use client";', "'use server'"]) {
      const entry = tempRoot();
      iconPackage(entry);
      write(entry, {
        "node_modules/icons/dist/index.mjs": `${directive}\nexport { default as Zap } from './icons/zap.mjs';\n`,
      });
      expect(readFarmPackageBarrel(entry, "icons")).toBeNull();
    }
    // So does a boundary on a barrel the entry re-exports with `export *`.
    const nested = tempRoot();
    iconPackage(nested);
    write(nested, {
      "node_modules/icons/dist/icons/index.mjs":
        "// Generated.\n'use client';\nexport { default as Sun } from './sun.mjs';\n",
    });
    expect(readFarmPackageBarrel(nested, "icons")).toBeNull();
  });

  it("is not installed: no rewrite", () => {
    expect(readFarmPackageBarrel(tempRoot(), "icons")).toBeNull();
  });
});

describe("rewriteFarmPackageImports", () => {
  it("imports the deep modules and keeps names the barrel does not re-export on the package", () => {
    const root = tempRoot();
    const dir = iconPackage(root);
    const code = [
      'import { Zap, Sun as SunIcon, version } from "icons";',
      "import { other } from 'elsewhere';",
      'import type { Props } from "icons";',
      "export const a = [Zap, SunIcon, version, other];",
    ].join("\n");
    const out = rewriteFarmPackageImports(code, new Set(["icons"]), (name) =>
      readFarmPackageBarrel(root, name),
    );
    // Deep imports are written with forward slashes on every platform.
    const posix = dir.split(path.sep).join("/");
    expect(out).toBe(
      [
        `import Zap from "${posix}/dist/icons/zap.mjs"; import SunIcon from "${posix}/dist/icons/sun.mjs"; import { version } from "icons";`,
        "import { other } from 'elsewhere';",
        'import type { Props } from "icons";',
        "export const a = [Zap, SunIcon, version, other];",
      ].join("\n"),
    );
  });

  it("keeps every later line in place when it rewrites an import that spans lines", () => {
    const root = tempRoot();
    iconPackage(root);
    const code = 'import {\n  Zap,\n  Sun,\n} from "icons";\nexport const a = [Zap, Sun];\n';
    const out = rewriteFarmPackageImports(code, new Set(["icons"]), (name) =>
      readFarmPackageBarrel(root, name),
    )!;
    expect(out.split("\n")).toHaveLength(code.split("\n").length);
    expect(out.split("\n")[4]).toBe("export const a = [Zap, Sun];");
  });

  it("reads the names of an import list that holds comments", () => {
    const root = tempRoot();
    const dir = iconPackage(root).split(path.sep).join("/");
    const code = [
      "import {",
      "  Zap, // the hero",
      "  Sun /* the user's */ as SunIcon,",
      "  version, // not an icon",
      '} from "icons";',
      "export const a = [Zap, SunIcon, version];",
    ].join("\n");
    const out = rewriteFarmPackageImports(code, new Set(["icons"]), (name) =>
      readFarmPackageBarrel(root, name),
    );
    expect(out).toBe(
      [
        `import Zap from "${dir}/dist/icons/zap.mjs"; import SunIcon from "${dir}/dist/icons/sun.mjs"; import { version } from "icons";`,
        ...Array(4).fill(""),
        "export const a = [Zap, SunIcon, version];",
      ].join("\n"),
    );
  });

  it("keeps an import list with a quoted name as written", () => {
    const root = tempRoot();
    const dir = iconPackage(root).split(path.sep).join("/");
    const quoted = 'import { Sun, "a,b" as ab, "c//d" as cd } from "icons";';
    const code = ['import { Zap } from "icons";', quoted, "export const a = [Zap, Sun, ab, cd];"];
    const out = rewriteFarmPackageImports(code.join("\n"), new Set(["icons"]), (name) =>
      readFarmPackageBarrel(root, name),
    );
    expect(out).toBe([`import Zap from "${dir}/dist/icons/zap.mjs";`, ...code.slice(1)].join("\n"));
  });

  it("leaves text that only looks like an import, in a string or a comment, as written", () => {
    const root = tempRoot();
    const dir = iconPackage(root).split(path.sep).join("/");
    const snippets = [
      'export const snippet = `import { Sun } from "icons";`;',
      "export const quoted = 'import { Moon } from \"icons\";';",
      '/* import { Sun } from "icons"; */',
    ];
    const code = ['import { Zap } from "icons";', ...snippets, "export default Zap;"].join("\n");
    const out = rewriteFarmPackageImports(code, new Set(["icons"]), (name) =>
      readFarmPackageBarrel(root, name),
    );
    expect(out).toBe(
      [`import Zap from "${dir}/dist/icons/zap.mjs";`, ...snippets, "export default Zap;"].join(
        "\n",
      ),
    );
  });

  it("keeps the imports of a module it cannot lex on the package", () => {
    const root = tempRoot();
    iconPackage(root);
    // es-module-lexer reads JavaScript only; JSX that reached the hook untransformed is one case.
    const code = 'import { Zap } from "icons";\nexport const a = <span>{Zap}</span>;\n';
    expect(
      rewriteFarmPackageImports(code, new Set(["icons"]), (name) =>
        readFarmPackageBarrel(root, name),
      ),
    ).toBeNull();
  });

  it("returns null when nothing changes", () => {
    const root = tempRoot();
    iconPackage(root);
    expect(
      rewriteFarmPackageImports('import x from "icons";', new Set(["icons"]), (n) =>
        readFarmPackageBarrel(root, n),
      ),
    ).toBeNull();
    expect(
      rewriteFarmPackageImports('import { Zap } from "other";', new Set(["icons"]), () => null),
    ).toBeNull();
  });
});

describe("resolveFarmOptimizedPackageImports", () => {
  it("adds the app's packages to the defaults and turns off with false", () => {
    expect(resolveFarmOptimizedPackageImports(["@acme/icons"]).has("@acme/icons")).toBe(true);
    expect(resolveFarmOptimizedPackageImports(undefined).has("lucide-react")).toBe(true);
    expect(resolveFarmOptimizedPackageImports(false).size).toBe(0);
    expect(FARM_OPTIMIZED_PACKAGE_IMPORTS).toContain("react-icons/fa");
  });

  it("optimizes the docs engine, so a build follows docs.config.ts to defineDocs alone", () => {
    expect(resolveFarmOptimizedPackageImports(undefined).has("@farming-labs/docs")).toBe(true);
    // The installed engine's entry only re-exports, so its imports can be rewritten.
    const barrel = readFarmPackageBarrel(import.meta.dirname, "@farming-labs/docs");
    expect(barrel?.get("defineDocs")?.file).toMatch(/[\\/]define-docs\.mjs$/);
  });

  it("is left out of Farm's own pipeline, whose server loads these packages with Node", async () => {
    // lucide-react's `node` condition is its CommonJS build: there, a deep ES module import would
    // load a second copy of the package next to the one Node loads for every other import.
    const { defineConfig } = await import("../vite");
    const config = await defineConfig({
      experimental: { optimizePackageImports: ["@acme/icons"] },
    });
    const names = (config.plugins as Array<{ name?: string }>).flat(Infinity).map((p) => p?.name);
    expect(names).toContain("farm:server-only-entries");
    expect(names).toContain("farm:linked-core-imports");
    expect(names).not.toContain("farm:package-imports");
  });
});

describe("farmPackageImportsPlugin in a production build", () => {
  /** Builds src/entry.js for the browser and returns the modules it loaded and its code. */
  async function bundle(
    root: string,
    config: InlineConfig = {},
    sourceSnapshot?: FarmSourceSnapshotStore,
  ) {
    let modules: string[] = [];
    const output = (await viteBuild({
      root,
      logLevel: "silent",
      configFile: false,
      ...config,
      build: {
        write: false,
        minify: false,
        rollupOptions: {
          input: path.join(root, "src/entry.js"),
          // An app build drops the entry's exports, and with them the code this test reads.
          preserveEntrySignatures: "strict",
          ...config.build?.rollupOptions,
        },
      },
      plugins: [
        farmPackageImportsPlugin({
          root,
          packages: new Set(["icons"]),
          bundle: true,
          sourceSnapshot,
        }),
        {
          name: "record-modules",
          buildEnd() {
            modules = [...this.getModuleIds()].map((id) => id.split(path.sep).join("/"));
          },
        },
      ],
    })) as { output: Array<{ type: string; code?: string }> };
    const code = output.output.map((chunk) => chunk.code ?? "").join("\n");
    return { modules, code };
  }

  it("loads only the icons that app modules and other packages import", async () => {
    const root = tempRoot();
    const dir = iconPackage(root).split(path.sep).join("/");
    write(root, {
      "package.json": '{"name":"app","type":"module"}',
      "node_modules/ui/package.json": '{"name":"ui","type":"module","exports":"./index.mjs"}',
      "node_modules/ui/index.mjs": 'import { Sun } from "icons";\nexport const sun = Sun;\n',
      "src/entry.js":
        'import { Zap } from "icons";\nimport { sun } from "ui";\nexport default [Zap, sun];\n',
    });
    const { modules, code } = await bundle(root);
    expect(modules.filter((id) => id.startsWith(`${dir}/`)).sort()).toEqual([
      `${dir}/dist/icons/sun.mjs`,
      `${dir}/dist/icons/zap.mjs`,
    ]);
    expect(code).toContain('"zap"');
    expect(code).toContain('"sun"');
  });

  it("reads each barrel once for the browser and server builds of one build", async () => {
    const root = tempRoot();
    const entry = path.join(iconPackage(root), "dist/index.mjs");
    write(root, {
      "package.json": '{"name":"app","type":"module"}',
      "src/entry.js": 'import { Zap } from "icons";\nexport default Zap;\n',
    });
    const icons = async (config: InlineConfig, sourceSnapshot?: FarmSourceSnapshotStore) =>
      (await bundle(root, config, sourceSnapshot)).modules
        .filter((id) => id.includes("/node_modules/icons/"))
        .map((id) => path.basename(id));
    const browser: InlineConfig = {};
    const server: InlineConfig = { build: { ssr: true } };

    const build = new FarmSourceSnapshotStore(false);
    expect(await icons(browser, build)).toEqual(["zap.mjs"]);
    // A client boundary barrel keeps its imports. The build's server bundle reuses the barrel its
    // browser bundle read (no file changes while a build runs), so it does not see the edit...
    fs.writeFileSync(entry, `"use client";\n${fs.readFileSync(entry, "utf8")}`);
    expect(await icons(server, build)).toEqual(["zap.mjs"]);
    // ...while another build, or a plugin given no build snapshot, reads the barrel again.
    expect(await icons(server, new FarmSourceSnapshotStore(false))).toContain("index.mjs");
    expect(await icons(server)).toContain("index.mjs");
  });

  it("follows a package's own copy of the icons from the module that imports it", async () => {
    const root = tempRoot();
    iconPackage(root);
    const nested = iconPackage(path.join(root, "node_modules/ui")).split(path.sep).join("/");
    write(root, {
      "package.json": '{"name":"app","type":"module"}',
      "node_modules/ui/package.json": '{"name":"ui","type":"module","exports":"./index.mjs"}',
      "node_modules/ui/index.mjs": 'import { Sun } from "icons";\nexport const sun = Sun;\n',
      "node_modules/ui/node_modules/icons/dist/icons/sun.mjs": "export default 'nested-sun';\n",
      "src/entry.js": 'import { sun } from "ui";\nexport default sun;\n',
    });
    const { modules, code } = await bundle(root);
    expect(modules.filter((id) => id.startsWith(`${nested}/`))).toEqual([
      `${nested}/dist/icons/sun.mjs`,
    ]);
    expect(code).toContain('"nested-sun"');
  });

  it("builds modules whose import lists hold comments, as tsc leaves them in a package", async () => {
    const root = tempRoot();
    const dir = iconPackage(root).split(path.sep).join("/");
    write(root, {
      "package.json": '{"name":"app","type":"module"}',
      "node_modules/ui/package.json": '{"name":"ui","type":"module","exports":"./index.mjs"}',
      "node_modules/ui/index.mjs":
        'import {\n  Sun, // the footer\n} from "icons";\nexport const sun = Sun;\n',
      "src/entry.js":
        'import {\n  Zap, // the hero\n} from "icons";\nimport { sun } from "ui";\nexport default [Zap, sun];\n',
    });
    const { modules, code } = await bundle(root);
    expect(modules.filter((id) => id.startsWith(`${dir}/`)).sort()).toEqual([
      `${dir}/dist/icons/sun.mjs`,
      `${dir}/dist/icons/zap.mjs`,
    ]);
    expect(code).toContain('"zap"');
    expect(code).toContain('"sun"');
  });

  it("keeps a code sample that shows an import of the package as the app wrote it", async () => {
    const root = tempRoot();
    const dir = iconPackage(root).split(path.sep).join("/");
    write(root, {
      "package.json": '{"name":"app","type":"module"}',
      "src/entry.js":
        'import { Zap } from "icons";\nexport const snippet = `import { Sun } from "icons";`;\nexport default Zap;\n',
    });
    const { modules, code } = await bundle(root);
    expect(modules.filter((id) => id.startsWith(`${dir}/`))).toEqual([`${dir}/dist/icons/zap.mjs`]);
    expect(code).toContain('import { Sun } from "icons";');
    expect(code).not.toContain("sun.mjs");
  });

  it("keeps an import the bundler resolves to something else: an alias or an external", async () => {
    const root = tempRoot();
    const dir = iconPackage(root).split(path.sep).join("/");
    write(root, {
      "package.json": '{"name":"app","type":"module"}',
      "src/entry.js": 'import { Zap } from "icons";\nexport default Zap;\n',
      "src/aliased-icons.js": "export const Zap = 'aliased-zap';\n",
    });

    const aliased = await bundle(root, {
      resolve: { alias: { icons: path.join(root, "src/aliased-icons.js") } },
    });
    expect(aliased.modules.some((id) => id.startsWith(`${dir}/`))).toBe(false);
    expect(aliased.code).toContain('"aliased-zap"');

    const external = await bundle(root, { build: { rollupOptions: { external: ["icons"] } } });
    expect(external.modules.some((id) => id.startsWith(`${dir}/`))).toBe(false);
    expect(external.code).toMatch(/from "icons"/);
  });
});

describe("farmPackageImportsPlugin in a Vite dev server", () => {
  async function serveCore(mode?: "disabled" | "alias" | "external") {
    const root = tempRoot();
    const linked = path.join(root, "linked");
    const entry = path.join(linked, "dist/index.mjs");
    write(root, {
      "package.json": '{"name":"app","type":"module"}',
      "src/entry.js": 'import { route } from "@farm.js/core"; export { route };',
      "src/alias.js": 'export const route = "alias";',
      "linked/package.json":
        '{"name":"@farm.js/core","type":"module","exports":"./dist/index.mjs","sideEffects":false}',
      "linked/dist/index.mjs": 'export { route } from "./before.mjs"; export * from "./other.mjs";',
      "linked/dist/before.mjs": 'export const route = "before";',
      "linked/dist/after.mjs": 'export const route = "after";',
      "linked/dist/other.mjs": 'export const other = "other";',
    });
    mkdirSync(path.join(root, "node_modules/@farm.js"), { recursive: true });
    fs.symlinkSync(linked, path.join(root, "node_modules/@farm.js/core"), "junction");
    const server = await createServer({
      root,
      logLevel: "silent",
      configFile: false,
      server: { middlewareMode: true, watch: null },
      optimizeDeps: { noDiscovery: true },
      plugins: [farmLinkedCoreImportsPlugin(mode === "disabled" ? false : undefined)],
      resolve:
        mode === "alias" ? { alias: { "@farm.js/core": path.join(root, "src/alias.js") } } : {},
      ssr: mode === "external" ? { external: ["@farm.js/core"] } : {},
    });
    servers.push(server);
    return { server, entry };
  }

  it("follows linked core imports only in SSR and follows a rebuilt entry", async () => {
    const { server, entry } = await serveCore();
    const load = async () => (await server.ssrLoadModule("/src/entry.js")).route;
    expect(await load()).toBe("before");
    const graph = server.environments.ssr.moduleGraph;
    expect(graph.getModuleById(entry.split(path.sep).join("/"))?.transformResult).toBeFalsy();
    const browser = await server.environments.client.transformRequest("/src/entry.js");
    expect(browser?.code).toContain("index.mjs");
    expect(browser?.code).not.toContain("before.mjs");
    writeFileSync(entry, 'export { route } from "./after.mjs";');
    server.watcher.emit("change", entry);
    await expect.poll(load).toBe("after");
  });

  it("honors the package import opt-out and keeps external and aliased core imports", async () => {
    const { server, entry } = await serveCore("disabled");
    expect((await server.ssrLoadModule("/src/entry.js")).route).toBe("before");
    expect(
      server.environments.ssr.moduleGraph.getModuleById(entry.split(path.sep).join("/"))
        ?.transformResult,
    ).toBeTruthy();

    const alias = await serveCore("alias");
    expect((await alias.server.ssrLoadModule("/src/entry.js")).route).toBe("alias");
    const external = await serveCore("external");
    const result = await external.server.environments.ssr.transformRequest("/src/entry.js");
    expect(result?.code).toContain("@farm.js/core");
    expect(result?.code).not.toContain("before.mjs");
  });

  it("loads only the icon a module imports, not the package's barrel", async () => {
    const root = tempRoot();
    const dir = iconPackage(root);
    write(root, {
      "package.json": '{"name":"app","type":"module"}',
      "src/entry.js": 'import { Zap } from "icons";\nexport const zap = Zap;\n',
    });
    const server = await createServer({
      root,
      logLevel: "silent",
      configFile: false,
      server: { middlewareMode: true, watch: null },
      resolve: { noExternal: true },
      plugins: [farmPackageImportsPlugin({ root, packages: new Set(["icons"]) })],
    });
    servers.push(server);
    const loaded = await server.ssrLoadModule("/src/entry.js");
    expect(loaded.zap).toBe("zap");
    // Vite keys its module graph by forward-slash paths on every platform.
    const posix = dir.split(path.sep).join("/");
    const files = [...server.environments.ssr.moduleGraph.idToModuleMap.keys()].filter((id) =>
      id.startsWith(posix),
    );
    expect(files).toEqual([`${posix}/dist/icons/zap.mjs`]);
    // The browser keeps the package import, which Vite serves from its pre-bundle.
    const browser = await server.environments.client.transformRequest("/src/entry.js");
    expect(browser?.code).toMatch(/from "\/node_modules\/\.vite\/deps\/icons\.js|from "icons"/);
    expect(browser?.code).not.toContain("zap.mjs");
  });
});
