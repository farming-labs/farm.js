// @vitest-environment node

import { realpathSync } from "node:fs";
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config";
import {
  createFarmConfigResolutionPlugin,
  FARM_CONFIG_FILENAMES,
  findFarmConfigFile,
  formatMissingFarmConfigMessage,
  getFarmConfigFileDependencies,
  isFarmConfigFile,
  loadFarmConfigFile,
} from "../layers";

const temporaryRoots = new Set<string>();

afterEach(async () => {
  await Promise.all([...temporaryRoots].map((root) => rm(root, { recursive: true, force: true })));
  temporaryRoots.clear();
});

describe("config evaluation errors", () => {
  it("ignores unrelated options passed to the public config file loader", async () => {
    const { loadFarmConfigFile: loadPublicConfigFile } = await import("../server");
    const root = await createProject();
    const configPath = path.join(root, "farm.config.ts");
    const options = {
      root,
      normalize: () => ({ changed: true }),
      onErrorLocation: () => {
        throw new Error("unexpected callback");
      },
    };
    await writeFile(configPath, "export default { value: 1 };");
    await expect(loadPublicConfigFile(configPath, options)).resolves.toEqual({ value: 1 });

    await writeFile(configPath, 'throw new TypeError("bad config");');
    await expect(loadPublicConfigFile(configPath, options)).rejects.toMatchObject({
      name: "TypeError",
      message: "bad config",
    });
  });

  it("points through a rewritten helper import and removed TypeScript to the config", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        'import { defineConfig } from "@farm.js/core";',
        "type Label = string;",
        "",
        "function label(): Label { throw new Error('bad label'); }",
        "export default defineConfig({ label: label() });",
      ].join("\n"),
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toContain("bad label (farm.config.ts:4:33)");
    expect(error.cause.stack).toContain("farm.config.ts:5:38");
    expect(error.cause.stack).not.toContain("data:text/javascript");
    await expect(readdir(path.join(root, ".farm", ".config-loader"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("maps the throwing frame when the method name contains parentheses", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        "const checks = {",
        '  "check (dev)"() {',
        '    throw new Error("invalid config");',
        "  }",
        "};",
        'checks["check (dev)"]();',
      ].join("\n"),
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toBe(
      "Failed to load config from farm.config.ts: invalid config (farm.config.ts:3:11)",
    );
    expect(error.cause.stack).toContain(`check (dev) (${path.join(root, "farm.config.ts")}:3:11)`);
    expect(error.cause.stack).not.toContain("data:text/javascript");
  });

  it("points to the throwing local module and its caller after the bundle is removed", async () => {
    const root = await createProject();
    await mkdir(path.join(root, "src"));
    await writeFile(
      path.join(root, "src", "site.ts"),
      "export function site(): string {\n\n    throw new Error('bad site');\n}",
    );
    await writeFile(
      path.join(root, "farm.config.ts"),
      "import { site } from './src/site';\nexport default { site: site() };",
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toContain("bad site (src/site.ts:3:11)");
    expect(error.cause.stack).toContain("farm.config.ts:2:24");
    expect(error.cause.stack).not.toContain(".config-loader");
    expect(await readdir(path.join(root, ".farm", ".config-loader"))).toEqual([]);
  });

  it("maps a getter invoked while copying a config with no root", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        "type Env = string;",
        "export default {",
        "  get env(): Env {",
        '    throw new Error("missing env");',
        "  }",
        "};",
      ].join("\n"),
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toBe(
      "Failed to load config from farm.config.ts: missing env (farm.config.ts:4:11)",
    );
    expect(error.cause.stack).toContain("farm.config.ts:4:11");
    expect(error.cause.stack).not.toContain("data:text/javascript");
  });

  it("maps a root getter from an imported config before removing its bundle", async () => {
    const root = await createProject();
    await writeFile(path.join(root, "farm.config.ts"), 'export { default } from "./site";');
    await writeFile(
      path.join(root, "site.ts"),
      'export default {\n  get root(): string {\n    throw new Error("missing root");\n  }\n};',
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toBe(
      "Failed to load config from farm.config.ts: missing root (site.ts:3:11)",
    );
    expect(error.cause.stack).toContain("site.ts:3:11");
    expect(error.cause.stack).not.toContain(".config-loader");
    expect(await readdir(path.join(root, ".farm", ".config-loader"))).toEqual([]);
  });

  it("includes the location of a frozen error and preserves the original cause", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      "type Label = string;\nthrow Object.freeze(new TypeError('frozen'));",
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toContain("frozen (farm.config.ts:2:21)");
    expect(error.cause.name).toBe("TypeError");
    expect(Object.isFrozen(error.cause)).toBe(true);
  });

  it("keeps the original failure when the thrown value has an unreadable stack", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      'throw { message: "bad config", get stack() { throw new Error("unreadable stack"); } };',
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toBe("Failed to load config from farm.config.ts: bad config");
    expect(error.cause.message).toBe("bad config");
  });

  it("reports a location without invoking a custom stack setter", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        'const error = new Error("original failure");',
        "const stack = error.stack;",
        'Object.defineProperty(error, "stack", {',
        "  get() { return stack; },",
        '  set() { error.message = "stack setter ran"; }',
        "});",
        "throw error;",
      ].join("\n"),
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toBe(
      "Failed to load config from farm.config.ts: original failure (farm.config.ts:1:15)",
    );
    expect(error.cause.message).toBe("original failure");
    expect(Object.getOwnPropertyDescriptor(error.cause, "stack")?.set).toBeTypeOf("function");
  });

  it("formats a structured error from the first read of its stack", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        "throw {",
        '  name: "ConfigError",',
        "  reads: 0,",
        "  get stack() {",
        '    if (++this.reads === 1) return "missing config value";',
        '    throw new Error("stack already read");',
        "  }",
        "};",
      ].join("\n"),
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toBe("Failed to load config from farm.config.ts: missing config value");
    expect(error.cause.reads).toBe(1);
  });

  it("puts the location after the first line of a stack that stands in for an empty message", async () => {
    const root = await createProject();
    await writeFile(path.join(root, "farm.config.ts"), "type Label = string;\nthrow new Error();");

    const error = await loadConfig(root).catch((error) => error);
    const [first, ...frames] = error.message.split("\n");
    // Node prints the header of an error with no message as "Error", Vitest as "Error: ".
    expect(first).toMatch(
      /^Failed to load config from farm\.config\.ts: Error(?:: )? \(farm\.config\.ts:2:7\)$/,
    );
    expect(frames[0]).toContain("farm.config.ts:2:7");
    expect(frames.at(-1)).not.toContain("(farm.config.ts:2:7)");
  });
});

describe("Farm config file location", () => {
  it("keeps import.meta and __dirname on the file they are written in", async () => {
    const root = realpathSync(await createProject());
    await mkdir(path.join(root, "config"));
    await writeFile(path.join(root, "package.json"), JSON.stringify({ version: "1.2.3" }));
    await writeFile(
      path.join(root, "config", "paths.ts"),
      [
        'import { fileURLToPath } from "node:url";',
        'const __dirname = fileURLToPath(new URL(".", import.meta.url));',
        "export const own = __dirname;",
        "export const file: string = import.meta.filename;",
      ].join("\n"),
    );
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        'import { readFileSync } from "node:fs";',
        'import { fileURLToPath } from "node:url";',
        'import { file, own } from "./config/paths";',
        'const manifest = readFileSync(new URL("./package.json", import.meta.url), "utf8");',
        "export default {",
        "  version: JSON.parse(manifest).version,",
        '  alias: fileURLToPath(new URL("./src", import.meta.url)),',
        "  meta: [import.meta.dirname, import.meta.filename],",
        "  common: [__dirname, __filename],",
        "  imported: [own, file],",
        "};",
      ].join("\n"),
    );

    const configFile = path.join(root, "farm.config.ts");
    await expect(loadConfig(root)).resolves.toMatchObject({
      version: "1.2.3",
      alias: path.join(root, "src"),
      meta: [root, configFile],
      common: [root, configFile],
      imported: [path.join(root, "config") + path.sep, path.join(root, "config", "paths.ts")],
    });
  });

  it("keeps __dirname in a CommonJS config", async () => {
    for (const fileName of ["farm.config.cts", "farm.config.cjs", "farm.config.js"]) {
      const root = realpathSync(await createProject());
      await writeFile(
        path.join(root, fileName),
        'const path = require("node:path");\nmodule.exports = { content: path.join(__dirname, "content") };\n',
      );

      await expect(loadConfig(root)).resolves.toMatchObject({
        content: path.join(root, "content"),
      });
    }
  });

  it("still points a load error at the line that throws", async () => {
    const root = realpathSync(await createProject());
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        "interface Label { text: string }",
        "const here: string = import.meta.url; function fail(): Label { throw new Error('bad'); }",
        "export default { here, label: fail() };",
      ].join("\n"),
    );

    const error = await loadConfig(root).catch((error) => error);
    expect(error.message).toContain("bad (farm.config.ts:2:70)");
  });
});

describe("Farm config file names", () => {
  it("loads farm.config.cts with an ES default export", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.cts"),
      [
        'import { defineConfig } from "@farm.js/core";',
        "const srcDir: string = 'app';",
        "export default defineConfig({ srcDir });",
      ].join("\n"),
    );

    await expect(loadConfig(root)).resolves.toMatchObject({ srcDir: "app", root });
  });

  it("loads farm.config.cjs that assigns module.exports", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.cjs"),
      "module.exports = { srcDir: 'app', port: 4321 };\n",
    );

    await expect(loadConfig(root)).resolves.toMatchObject({ srcDir: "app", port: 4321, root });
  });

  it("loads farm.config.tsx and farm.config.jsx", async () => {
    for (const fileName of ["farm.config.tsx", "farm.config.jsx"]) {
      const root = await createProject();
      await writeFile(path.join(root, fileName), "export default { srcDir: 'app' };\n");

      await expect(loadConfig(root)).resolves.toMatchObject({ srcDir: "app" });
    }
  });

  it("agrees across loadConfig, findFarmConfigFile and the dev watcher on every name", async () => {
    for (const fileName of FARM_CONFIG_FILENAMES) {
      const root = await createProject();
      const configPath = path.join(root, fileName);
      const source = fileName.endsWith(".cjs")
        ? `module.exports = { srcDir: ${JSON.stringify(fileName)} };\n`
        : `export default { srcDir: ${JSON.stringify(fileName)} };\n`;
      await writeFile(configPath, source);

      expect(isFarmConfigFile(configPath, root), fileName).toBe(true);
      expect(findFarmConfigFile(root), fileName).toBe(configPath);
      await expect(loadConfig(root), fileName).resolves.toMatchObject({ srcDir: fileName });
    }
  });

  it("picks the same file as loadConfig when a root has more than one config", async () => {
    const root = await createProject();
    await writeFile(path.join(root, "farm.config.cts"), "export default { srcDir: 'cts' };\n");
    await writeFile(path.join(root, "farm.config.mjs"), "export default { srcDir: 'mjs' };\n");

    expect(findFarmConfigFile(root)).toBe(path.join(root, "farm.config.mjs"));
    await expect(loadConfig(root)).resolves.toMatchObject({ srcDir: "mjs" });
  });

  it("names the folder and every accepted file when no config exists", async () => {
    const root = await createProject();

    await expect(loadConfig(root)).resolves.toBeUndefined();
    const message = formatMissingFarmConfigMessage(root);
    expect(message).toBe(
      `No Farm.js config found in ${root}. Farm.js looks for farm.config.ts, farm.config.mts, ` +
        "farm.config.js, farm.config.mjs, config.ts, config.mts, config.js, config.mjs, " +
        "farm.config.tsx, farm.config.cts, farm.config.jsx, farm.config.cjs, config.tsx, " +
        "config.cts, config.jsx, config.cjs.",
    );
  });
});

describe("Farm config helper import fast path", () => {
  it("loads defineConfig from the config-only entry", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        'import { defineConfig, type FarmUserConfig } from "@farm.js/core";',
        "const config = { srcDir: 'app' } satisfies FarmUserConfig;",
        "export default defineConfig(config);",
      ].join("\n"),
    );

    await expect(loadProjectConfig(root)).resolves.toEqual({
      helperEntry: "config",
      srcDir: "app",
    });
  });

  it("supports multiline helper imports and local aliases", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        "import {",
        "  type FarmUserConfig,",
        "  defineFarmConfig as configure,",
        '} from "@farm.js/core";',
        "const config = { distDir: '.output' } satisfies FarmUserConfig;",
        "export default configure(config);",
      ].join("\n"),
    );

    await expect(loadProjectConfig(root)).resolves.toEqual({
      distDir: ".output",
      helperEntry: "config",
    });
  });

  it("keeps the root entry when any other runtime export is imported", async () => {
    const root = await createProject();
    await installReact(root);
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        'import { defineConfig } from "@farm.js/core";',
        'import { runtimeValue } from "@farm.js/core";',
        "export default defineConfig({ runtimeValue });",
      ].join("\n"),
    );

    await expect(loadProjectConfig(root)).resolves.toEqual({
      helperEntry: "root",
      runtimeValue: "root-runtime",
    });
  });

  it("loads the root entry without React when the app does not install React", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        'import { defineConfig, runtimeValue } from "@farm.js/core";',
        "export default defineConfig({ runtimeValue });",
      ].join("\n"),
    );

    await expect(loadProjectConfig(root)).resolves.toEqual({
      helperEntry: "root-neutral",
      runtimeValue: "root-neutral-runtime",
    });

    await installReact(root);
    await expect(loadProjectConfig(root)).resolves.toEqual({
      helperEntry: "root",
      runtimeValue: "root-runtime",
    });
  });

  it("uses the config-only entry for helpers imported by transitive config modules", async () => {
    const root = await createProject();
    await writeFile(
      path.join(root, "shared-config.ts"),
      [
        'import { defineConfig } from "@farm.js/core";',
        "export const sharedConfig = defineConfig({ extends: ['./base'] });",
      ].join("\n"),
    );
    await writeFile(
      path.join(root, "farm.config.ts"),
      ['import { sharedConfig } from "./shared-config";', "export default sharedConfig;"].join(
        "\n",
      ),
    );

    await expect(loadProjectConfig(root)).resolves.toEqual({
      extends: ["./base"],
      helperEntry: "config",
    });
  });
});

describe("Farm config workspace packages", () => {
  it("loads a symlinked workspace package that tsconfig paths map to its declarations", async () => {
    const root = await createProject();
    await createWorkspacePackage(root);
    await writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@farm.js/workspace-lib": ["./packages/workspace-lib/dist/index.d.ts"] },
        },
      }),
    );
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        'import { workspaceValue } from "@farm.js/workspace-lib";',
        "export default { workspaceValue };",
      ].join("\n"),
    );

    await expect(loadProjectConfig(root)).resolves.toEqual({ workspaceValue: "runtime" });
  });

  it("bundles a local module that a tsconfig paths alias maps to, so its edits apply", async () => {
    const root = await createProject();
    await createWorkspacePackage(root);
    const site = path.join(root, "src", "lib", "site.ts");
    await mkdir(path.dirname(site), { recursive: true });
    await writeFile(site, 'export const label = "one";\n');
    await writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } } }),
    );
    await writeFile(
      path.join(root, "farm.config.ts"),
      [
        'import { label } from "@/lib/site";',
        'import { workspaceValue } from "@farm.js/workspace-lib";',
        "export default { label, workspaceValue };",
      ].join("\n"),
    );

    await expect(loadProjectConfig(root)).resolves.toEqual({
      label: "one",
      workspaceValue: "runtime",
    });
    // `farm dev` restarts on edits to these files; a workspace package stays a package.
    const dependencies = getFarmConfigFileDependencies(path.join(root, "farm.config.ts")).map(
      (file) => realpathSync(file),
    );
    expect(dependencies).toContain(realpathSync(site));
    expect(dependencies.some((file) => file.includes("workspace-lib"))).toBe(false);

    await writeFile(site, 'export const label = "two";\n');
    await expect(loadProjectConfig(root)).resolves.toMatchObject({ label: "two" });
  });
});

describe("Farm config resolution plugin", () => {
  type ResolveResult = { id: string; external?: boolean } | null;

  async function resolveWithPlugin(
    source: string,
    importer: string | undefined,
    options: { isEntry?: boolean; resolve?: (specifier: string) => ResolveResult } = {},
  ): Promise<unknown> {
    const plugin = createFarmConfigResolutionPlugin({
      transform: (async () => ({ code: "", errors: [], warnings: [] })) as never,
    });
    const context = {
      async resolve(specifier: string) {
        return options.resolve
          ? options.resolve(specifier)
          : { id: `/resolved/${specifier}`, external: false };
      },
    };
    const resolveId = plugin.resolveId as (
      this: typeof context,
      source: string,
      importer: string | undefined,
      extraOptions: { kind: string; isEntry: boolean },
    ) => Promise<unknown>;
    return resolveId.call(context, source, importer, {
      kind: options.isEntry ? "entry-point" : "import-statement",
      isEntry: options.isEntry ?? false,
    });
  }

  it("does not mark Windows entry points as external", async () => {
    // Windows absolute paths match the bare-specifier filter (/^[^./]/); the
    // entry point must not be externalized or the bundle has nothing to build.
    await expect(
      resolveWithPlugin("E:\\farming\\stacklens\\farm.config.ts", undefined, { isEntry: true }),
    ).resolves.toBeNull();
  });

  it("does not externalize Windows absolute import paths", async () => {
    for (const importPath of [
      "E:\\farming\\stacklens\\shared-config.ts",
      "E:/farming/stacklens/shared-config.ts",
      "\\\\server\\share\\shared-config.ts",
    ]) {
      await expect(
        resolveWithPlugin(importPath, "E:\\farming\\stacklens\\farm.config.ts"),
      ).resolves.toBeNull();
    }
  });

  it("externalizes bare package specifiers as file:// URLs", async () => {
    // Raw absolute paths are written verbatim into the compiled config's
    // import statements; on Windows, Node's ESM loader parses `E:\...` as a
    // URL with protocol "e:" and rejects it, so externals must be file:// URLs.
    await expect(resolveWithPlugin("picocolors", "/project/farm.config.ts")).resolves.toMatchObject(
      {
        external: true,
        id: pathToFileURL(path.resolve("/resolved/picocolors")).href,
      },
    );
  });

  it("keeps unresolvable bare specifiers external without rewriting them", async () => {
    await expect(
      resolveWithPlugin("some-missing-package", "/project/farm.config.ts", {
        resolve: () => null,
      }),
    ).resolves.toMatchObject({ external: true, id: "some-missing-package" });
  });

  it("leaves Node built-ins to the bundler", async () => {
    await expect(resolveWithPlugin("node:fs", "/project/farm.config.ts")).resolves.toBeNull();
    await expect(resolveWithPlugin("path", "/project/farm.config.ts")).resolves.toBeNull();
  });
});

async function createProject(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "farm-config-loader-"));
  temporaryRoots.add(root);

  const packageRoot = path.join(root, "node_modules", "@farm.js", "core");
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    path.join(packageRoot, "package.json"),
    JSON.stringify({
      name: "@farm.js/core",
      version: "0.0.0-test",
      type: "module",
      exports: {
        ".": "./index.js",
        "./config": "./config.js",
        "./internal/root-neutral": "./root-neutral.js",
      },
    }),
  );
  await writeFile(
    path.join(packageRoot, "root-neutral.js"),
    [
      'export const runtimeValue = "root-neutral-runtime";',
      'export const defineConfig = (config) => ({ helperEntry: "root-neutral", ...config });',
    ].join("\n"),
  );
  await writeFile(
    path.join(packageRoot, "index.js"),
    [
      'export const runtimeValue = "root-runtime";',
      'export const defineConfig = (config) => ({ helperEntry: "root", ...config });',
      "export const defineFarmConfig = defineConfig;",
    ].join("\n"),
  );
  await writeFile(
    path.join(packageRoot, "config.js"),
    [
      'export const defineConfig = (config) => ({ helperEntry: "config", ...config });',
      "export const defineFarmConfig = defineConfig;",
    ].join("\n"),
  );

  return root;
}

async function installReact(root: string): Promise<void> {
  const packageRoot = path.join(root, "node_modules", "react");
  await mkdir(packageRoot);
  await writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ name: "react" }));
}

// A pnpm workspace package: linked into node_modules from outside it, with a
// `types` condition listed before `import` and a declaration file that cannot run.
async function createWorkspacePackage(root: string): Promise<void> {
  const packageRoot = path.join(root, "packages", "workspace-lib");
  await mkdir(path.join(packageRoot, "dist"), { recursive: true });
  await writeFile(
    path.join(packageRoot, "package.json"),
    JSON.stringify({
      name: "@farm.js/workspace-lib",
      type: "module",
      types: "./dist/index.d.ts",
      exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
    }),
  );
  await writeFile(
    path.join(packageRoot, "dist", "index.js"),
    'export const workspaceValue = "runtime";\n',
  );
  await writeFile(
    path.join(packageRoot, "dist", "index.d.ts"),
    "export declare const workspaceValue: string;\n",
  );
  await symlink(
    packageRoot,
    path.join(root, "node_modules", "@farm.js", "workspace-lib"),
    "junction",
  );
}

async function loadProjectConfig(root: string): Promise<Record<string, unknown>> {
  return loadFarmConfigFile(path.join(root, "farm.config.ts"), { root });
}
