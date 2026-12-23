// @vitest-environment node

import fs from "node:fs/promises";
import fsSync, { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginFarmBuildCache,
  checkFarmBuildCacheHit,
  checkFarmCliBuildCacheHit,
  endFarmBuildCache,
  finalizeFarmCliBuildCache,
  isFarmBuildCacheEligible,
  isFarmBuildCacheEnabled,
  resolveFarmBuildCacheFile,
  writeFarmBuildCacheManifest,
  type FarmBuildCacheContext,
} from "../build/build-cache";
import {
  farmBuildRecordPlugin,
  findImportGlobDirs,
  recordFarmBuildOutputDir,
  type FarmBuildRecord,
} from "../build/build-record";
import { loadConfig, resolveConfig } from "../config";
import { writeFileIfChanged } from "../write-file-if-changed";

const createdDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

async function contextFor(root: string): Promise<FarmBuildCacheContext> {
  // Loaded from its file, as `farm build` does, so the cache knows the modules it imports.
  const userConfig = await loadConfig(root, undefined, "production");
  const config = await resolveConfig({ ...userConfig, root }, "production");
  return {
    config,
    universal: true,
    targets: {
      root,
      preset: "node-server",
      srcDir: "src",
      distDir: ".farm",
      deployTarget: "node-server",
      outputDir: ".farm/.output",
      deployOutputDir: path.join(root, ".farm", ".output"),
    },
  };
}

async function makeTempProject(
  farmConfigSource = 'export default { srcDir: "src", telemetry: false, images: { provider: "none" }, deploy: { target: "node-server" } };\n',
): Promise<{
  root: string;
  context: FarmBuildCacheContext;
  pageFile: string;
  outputFile: string;
}> {
  const root = await makeTempDir("farm-build-cache-test-");
  const pageFile = path.join(root, "src", "app", "page.tsx");
  const outputFile = path.join(root, ".farm", ".output", "server", "index.mjs");

  await fs.mkdir(path.dirname(pageFile), { recursive: true });
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  await fs.writeFile(path.join(root, "package.json"), '{"name":"demo","type":"module"}\n', "utf8");
  await fs.writeFile(path.join(root, "farm.config.ts"), farmConfigSource, "utf8");
  await fs.writeFile(pageFile, "export default function Page() { return 'hello-A'; }\n", "utf8");
  await fs.writeFile(outputFile, "export default () => 'ok';\n", "utf8");

  return { root, context: await contextFor(root), pageFile, outputFile };
}

/**
 * Records a build the way `build()` does: the session starts before the bundles run (`during`)
 * and the manifest is written after them.
 */
async function recordBuild(
  context: FarmBuildCacheContext,
  during?: (record: FarmBuildRecord) => unknown,
): Promise<void> {
  const session = beginFarmBuildCache(context);
  expect(session).toBeDefined();
  try {
    await during?.(session!.record);
    await writeFarmBuildCacheManifest(context, session);
  } finally {
    endFarmBuildCache(session);
  }
}

/**
 * Starts the next recorded build a minute from now, so files the test just wrote are not "edited
 * while the build read them". A file's ctime cannot be set back.
 */
function startBuildsLater() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 60_000);
}

beforeEach(() => {
  delete process.env.FARM_BUILD_CACHE;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  delete process.env.FARM_BUILD_CACHE;
  delete process.env.FARM_TEST_CACHE_VAR;
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("whole-build disk cache", () => {
  it("hits when inputs and outputs are unchanged and misses on same-size recent edits, additions, deletions, or output tampering", async () => {
    const { root, context, pageFile, outputFile } = await makeTempProject();

    expect(await checkFarmBuildCacheHit(context)).toBe(false);
    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    // Same-size edit preserving mtime/atime must still invalidate via recent-mtime SHA-256.
    const originalStat = await fs.stat(pageFile);
    await fs.writeFile(pageFile, "export default function Page() { return 'hello-B'; }\n", "utf8");
    await fs.utimes(pageFile, originalStat.atime, originalStat.mtime);
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    // Re-snapshot after edit, then verify adding a new file under src/ invalidates.
    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    const addedFile = path.join(root, "src", "app", "extra.tsx");
    await fs.writeFile(addedFile, "export const x = 1;\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    // Re-snapshot, then verify deleting an output file invalidates.
    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    await fs.rm(outputFile);
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    // Restore output, re-snapshot, then verify FARM_BUILD_CACHE=0 always builds.
    await fs.writeFile(outputFile, "export default () => 'ok';\n", "utf8");
    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    process.env.FARM_BUILD_CACHE = "0";
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
    delete process.env.FARM_BUILD_CACHE;
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    // Verify environment variable changes invalidate.
    process.env.FARM_TEST_CACHE_VAR = "v1";
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("reuses a build that prerendered pages only with FARM_BUILD_CACHE=1", async () => {
    const { root, context } = await makeTempProject();
    const startManifest = path.join(root, ".farm", "start.json");
    await fs.writeFile(startManifest, '{"preset":"node-server"}\n', "utf8");

    await recordBuild(context, (record) => {
      record.prerendered = true;
    });
    await finalizeFarmCliBuildCache(root, ".farm");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
    expect(checkFarmCliBuildCacheHit(root)).toBeNull();

    process.env.FARM_BUILD_CACHE = "1";
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    expect(checkFarmCliBuildCacheHit(root)).not.toBeNull();
  });

  it("rejects a FARM_BUILD_CACHE value other than 0 or 1", () => {
    process.env.FARM_BUILD_CACHE = "true";
    expect(() => isFarmBuildCacheEnabled()).toThrow(
      'FARM_BUILD_CACHE must be "0" to always build or "1" to also reuse builds that prerender pages; got "true".',
    );
  });

  it("misses when a file outside src/ changes", async () => {
    const { root, context } = await makeTempProject();
    const libFile = path.join(root, "lib", "msg.ts");
    await fs.mkdir(path.dirname(libFile), { recursive: true });
    await fs.writeFile(libFile, 'export const msg = "one";\n', "utf8");

    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    await fs.writeFile(libFile, 'export const msg = "two";\n', "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("records no manifest when an input changes while the build runs", async () => {
    const { root, context, pageFile } = await makeTempProject();

    await recordBuild(context, async () => {
      await fs.writeFile(pageFile, "export default function Page() { return 'edited'; }\n");
    });
    expect(existsSync(resolveFarmBuildCacheFile(root))).toBe(false);
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("lists an unchanged input folder once per build, and sees an entry added while it runs", async () => {
    const { root, context, pageFile } = await makeTempProject();
    const appDir = path.dirname(pageFile);
    startBuildsLater();
    const readdir = vi.spyOn(fsSync, "readdirSync");
    await recordBuild(context);
    // The walk as the build ends reuses the listings of the walk as it started.
    expect(readdir.mock.calls.filter(([dir]) => dir === appDir)).toHaveLength(1);
    readdir.mockRestore();
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    const fresh = await makeTempProject();
    const freshAppDir = path.dirname(fresh.pageFile);
    startBuildsLater();
    await recordBuild(fresh.context, async () => {
      await fs.writeFile(path.join(freshAppDir, "about.tsx"), "export const about = 1;\n");
    });
    expect(existsSync(resolveFarmBuildCacheFile(fresh.root))).toBe(false);
    expect(existsSync(resolveFarmBuildCacheFile(root))).toBe(true);
  });

  it("records no manifest for builds that overlapped in one process", async () => {
    const first = await makeTempProject();
    const second = await makeTempProject();

    // Their bundles cannot say which build they belong to.
    await recordBuild(first.context, () => recordBuild(second.context));
    expect(existsSync(resolveFarmBuildCacheFile(first.root))).toBe(false);
    expect(existsSync(resolveFarmBuildCacheFile(second.root))).toBe(false);

    await recordBuild(first.context);
    expect(await checkFarmBuildCacheHit(first.context)).toBe(true);
  });

  it("records a manifest when the build only rewrites its own generated files", async () => {
    const { root, context } = await makeTempProject();
    const declarations = path.join(root, "src", "farm.d.ts");
    await fs.writeFile(declarations, "// routes: /\n", "utf8");

    await recordBuild(context, () => {
      writeFileIfChanged(declarations, "// routes: /, /about\n");
    });
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
  });

  it("stamps modules the bundles loaded from a workspace package outside the app", async () => {
    const { context } = await makeTempProject();
    // A package hoisted to the workspace root, or reached through another package's link.
    const packageRoot = await makeTempDir("farm-hoisted-pkg-");
    const moduleFile = path.join(packageRoot, "src", "index.ts");
    await fs.mkdir(path.dirname(moduleFile), { recursive: true });
    await fs.writeFile(path.join(packageRoot, "package.json"), '{"name":"@demo/ui"}\n', "utf8");
    await fs.writeFile(moduleFile, "export const label = 'one';\n", "utf8");

    startBuildsLater();
    const record = () => recordBuild(context, (build) => build.modules.add(moduleFile));
    await record();
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    await fs.writeFile(moduleFile, "export const label = 'two';\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    startBuildsLater();
    await record();
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    // A file added beside it, which an import glob may match.
    await fs.writeFile(path.join(packageRoot, "src", "extra.ts"), "export {};\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    startBuildsLater();
    await record();
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    // The package's exports decide how its modules resolve.
    await fs.writeFile(
      path.join(packageRoot, "package.json"),
      '{"name":"@demo/ui","type":"module"}\n',
      "utf8",
    );
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("stamps files the bundles loaded from node_modules", async () => {
    const { root, context } = await makeTempProject();
    const dependencyFile = path.join(root, "node_modules", "dep", "index.js");
    await fs.mkdir(path.dirname(dependencyFile), { recursive: true });
    await fs.writeFile(dependencyFile, "export const dep = 1;\n", "utf8");

    startBuildsLater();
    await recordBuild(context, (build) => build.modules.add(dependencyFile));
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    // A patched dependency.
    await fs.writeFile(dependencyFile, "export const dep = 2;\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("records no manifest when a module outside the app changed right before the build read it", async () => {
    const { root, context } = await makeTempProject();
    const outside = await makeTempDir("farm-outside-module-");
    const moduleFile = path.join(outside, "msg.ts");
    await fs.writeFile(moduleFile, "export const msg = 1;\n", "utf8");

    await recordBuild(context, (build) => build.modules.add(moduleFile));
    expect(existsSync(resolveFarmBuildCacheFile(root))).toBe(false);
  });

  it("misses when a directory an import glob lists outside the app gains a file in a new folder", async () => {
    const { root, context } = await makeTempProject();
    const content = await makeTempDir("farm-glob-content-");
    const post = path.join(content, "a", "one.md");
    await fs.mkdir(path.dirname(post), { recursive: true });
    await fs.writeFile(post, "first post\n", "utf8");
    const page = path.join(root, "src", "app", "posts", "page.tsx");
    const pattern = `${path.relative(path.dirname(page), content).split(path.sep).join("/")}/**/*.md`;
    const pageSource = `const posts = import.meta.glob(${JSON.stringify(pattern)}, { eager: true });\n`;

    startBuildsLater();
    const plugin = farmBuildRecordPlugin() as {
      transform?: { handler(code: string, id: string): unknown };
    };
    // The bundle lists the glob's directory as it transforms the page, then loads what matched.
    const record = () =>
      recordBuild(context, (build) => {
        plugin.transform?.handler(pageSource, page);
        build.modules.add(post);
      });
    await record();
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    // Matched by `**`, in a folder no loaded module sits in.
    await fs.mkdir(path.join(content, "b"));
    await fs.writeFile(path.join(content, "b", "two.md"), "second post\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("misses when a stylesheet a bundle inlined from outside the app changes", async () => {
    const { root, context } = await makeTempProject();
    const shared = await makeTempDir("farm-shared-css-");
    const tokens = path.join(shared, "tokens.css");
    await fs.writeFile(tokens, ".brand { color: red; }\n", "utf8");

    // Like Vite's CSS plugin: it inlines a stylesheet's `@import`s and reports them as watch files.
    const watched: string[] = [];
    const css = {
      name: "vite:css",
      transform: {
        filter: { id: /\.css$/ },
        handler(this: { addWatchFile(id: string): void }) {
          this.addWatchFile(tokens);
        },
      },
    };
    startBuildsLater();
    await recordBuild(context, () => {
      const plugin = farmBuildRecordPlugin();
      plugin.configResolved({ root, plugins: [css, plugin] });
      css.transform.handler.call({ addWatchFile: (id: string) => watched.push(id) });
    });
    expect(css.transform.filter).toEqual({ id: /\.css$/ });
    expect(watched).toEqual([tokens]);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    await fs.writeFile(tokens, ".brand { color: blue }\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("misses when a directory an import glob lists is created", async () => {
    const { root, context } = await makeTempProject();
    const outside = await makeTempDir("farm-glob-later-");
    const later = path.join(outside, "later");

    startBuildsLater();
    await recordBuild(context, (build) => build.globDirs.add(later));
    expect(existsSync(resolveFarmBuildCacheFile(root))).toBe(true);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    await fs.mkdir(later);
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("records no manifest for an import glob whose directory it cannot name", async () => {
    const { root, context } = await makeTempProject();
    await recordBuild(context, (build) => {
      build.unknownGlob = true;
    });
    expect(existsSync(resolveFarmBuildCacheFile(root))).toBe(false);
  });

  it("names the directories import globs list", () => {
    const importer = path.join(os.tmpdir(), "app", "src", "app", "page.tsx");
    const from = (relative: string) => path.resolve(path.dirname(importer), relative);
    const resolution = {
      root: path.join(os.tmpdir(), "app"),
      aliases: [{ find: "@", replacement: path.join(os.tmpdir(), "app", "src") }],
    };
    const dirs = (code: string) => findImportGlobDirs(code, importer, resolution);

    expect(dirs('import.meta.glob("../../../content/**/*.md")')).toEqual([
      from("../../../content"),
    ]);
    expect(
      dirs("import.meta.glob(['./posts/*.md', '!./posts/draft-*.md', `../notes/a-*.md`])"),
    ).toEqual([from("./posts"), from("../notes")]);
    expect(
      dirs('import.meta.glob("/content/*.md", { eager: true, query: { raw: true } })'),
    ).toEqual([path.join(resolution.root, "content")]);
    expect(dirs('import.meta.glob("@/content/**/*.md")')).toEqual([
      path.join(resolution.aliases[0]!.replacement, "content"),
    ]);
    expect(dirs("const docs = 'mentions import.meta.glob without calling it';")).toEqual([]);

    // Directories it cannot name.
    expect(dirs('import.meta.glob("./**/*.md", { base: "../content" })')).toBeNull();
    expect(dirs("import.meta.glob(patterns)")).toBeNull();
    expect(dirs('import.meta.glob("~content/*.md")')).toBeNull();
    expect(findImportGlobDirs('import.meta.glob("/content/*.md")', importer)).toBeNull();
  });

  it("follows tsconfig extends outside the app", async () => {
    const workspace = await makeTempDir("farm-tsconfig-workspace-");
    const baseConfig = path.join(workspace, "tsconfig.base.json");
    await fs.writeFile(
      baseConfig,
      '{\n  // Shared settings.\n  "compilerOptions": { "paths": { "@/*": ["./src/*"] }, },\n}\n',
      "utf8",
    );
    const { root } = await makeTempProject();
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ extends: path.relative(root, baseConfig) }),
      "utf8",
    );
    const context = await contextFor(root);

    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    await fs.writeFile(
      baseConfig,
      '{ "compilerOptions": { "paths": { "@/*": ["./app/*"] } } }\n',
      "utf8",
    );
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    // An `extends` the cache cannot resolve leaves nothing to vouch for.
    await fs.rm(resolveFarmBuildCacheFile(root));
    await fs.writeFile(path.join(root, "tsconfig.json"), '{ "extends": "./missing.json" }\n');
    await recordBuild(context);
    expect(existsSync(resolveFarmBuildCacheFile(root))).toBe(false);
  });

  it("misses when any config field changes, not only a known set", async () => {
    const { context } = await makeTempProject();

    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    expect(
      await checkFarmBuildCacheHit({
        ...context,
        config: {
          ...context.config,
          cron: { ...context.config.cron, jobs: [{ path: "/api/tick", schedule: "* * * * *" }] },
        } as typeof context.config,
      }),
    ).toBe(false);
  });

  it("misses when a module farm.config imports changes", async () => {
    const shared = await makeTempDir("farm-shared-config-");
    const siteFile = path.join(shared, "site.ts");
    await fs.writeFile(siteFile, 'export const label = "one";\n', "utf8");
    const { root } = await makeTempProject();
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      `import { label } from ${JSON.stringify(
        path
          .relative(root, siteFile)
          .split(path.sep)
          .join("/")
          .replace(/^(?!\.)/, "./"),
      )};\n` +
        'export default { srcDir: "src", telemetry: false, images: { provider: "none" }, context: () => ({ label }) };\n',
      "utf8",
    );
    const context = await contextFor(root);

    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    // `context` closes over the import, so its source does not change.
    await fs.writeFile(siteFile, 'export const label = "two";\n', "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("records no manifest for a config it cannot describe", async () => {
    const { root, context } = await makeTempProject();

    // Loaded in another process: the modules it imports are unknown here.
    const passedAsObject = {
      ...context,
      targets: { ...context.targets, root: await makeTempDir("farm-unloaded-config-") },
    };
    await fs.writeFile(
      path.join(passedAsObject.targets.root, "farm.config.ts"),
      "export default {};\n",
    );
    await recordBuild(passedAsObject);
    expect(existsSync(resolveFarmBuildCacheFile(passedAsObject.targets.root))).toBe(false);

    class Driver {}
    await recordBuild({
      ...context,
      config: { ...context.config, storage: { driver: new Driver() } } as typeof context.config,
    });
    expect(existsSync(resolveFarmBuildCacheFile(root))).toBe(false);
  });

  it("stamps every output directory the build wrote, including one outside .farm", async () => {
    const { root, context } = await makeTempProject();
    // Netlify publishes `dist/`.
    const publishFile = path.join(root, "dist", "index.html");
    await fs.mkdir(path.dirname(publishFile), { recursive: true });
    await fs.writeFile(publishFile, "<h1>old</h1>\n", "utf8");

    await recordBuild(context, async () => {
      // The build rewrites its output while it runs; that is not an input changing.
      await fs.writeFile(publishFile, "<h1>new</h1>\n", "utf8");
      recordFarmBuildOutputDir(path.join(root, "dist"));
    });
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    await fs.rm(path.join(root, "dist"), { recursive: true });
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("reuses a build after its server wrote V8's compile cache into the output", async () => {
    const { context, outputFile } = await makeTempProject();
    // The build leaves the folder the launcher in index.mjs points Node at.
    const compileCache = path.join(path.dirname(outputFile), ".compile-cache");
    await fs.mkdir(compileCache);

    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    // What Node writes there on the server's first start.
    await fs.mkdir(path.join(compileCache, "v24.0.0-x64-0-501"));
    await fs.writeFile(path.join(compileCache, "v24.0.0-x64-0-501", "entry"), "bytecode");
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    // Any other change to the output still rebuilds.
    await fs.writeFile(path.join(path.dirname(outputFile), "extra.mjs"), "export {};\n");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("tracks linked workspace packages under node_modules and invalidates on edits", async () => {
    const { root, context } = await makeTempProject();
    const workspacePkgRoot = await makeTempDir("farm-linked-pkg-");

    const linkedFile = path.join(workspacePkgRoot, "index.js");
    await fs.writeFile(
      path.join(workspacePkgRoot, "package.json"),
      '{"name":"@demo/ui","main":"index.js"}\n',
      "utf8",
    );
    await fs.writeFile(linkedFile, "export const label = 'one';\n", "utf8");

    const scopeDir = path.join(root, "node_modules", "@demo");
    await fs.mkdir(scopeDir, { recursive: true });
    await fs.symlink(workspacePkgRoot, path.join(scopeDir, "ui"), "junction");

    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    // Edit the linked workspace package outside the project root.
    await fs.writeFile(linkedFile, "export const label = 'two-updated';\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("handles symlink directory cycles safely while tracking nested subdirectories", async () => {
    const { root, context } = await makeTempProject();
    const nestedDir = path.join(root, "src", "components", "nested");
    const nestedFile = path.join(nestedDir, "card.tsx");
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.writeFile(nestedFile, "export const card = 'v1';\n", "utf8");
    await fs.symlink(path.join(root, "src"), path.join(nestedDir, "loop"), "junction");

    await recordBuild(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    await fs.writeFile(nestedFile, "export const card = 'v2-changed';\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("never reuses a build that wrote a new Vercel deployment ID", async () => {
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "");
    const { context } = await makeTempProject();
    context.config.deploy = { ...context.config.deploy, vercel: { skewProtection: true } };
    expect(isFarmBuildCacheEligible(context)).toBe(true);
    context.targets.preset = "vercel";
    expect(isFarmBuildCacheEligible(context)).toBe(false);
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_A");
    expect(isFarmBuildCacheEligible(context)).toBe(true);
  });

  it("enforces fail-closed eligibility gates for plugins, docs, mobile, desktop, and non-universal builds", async () => {
    const { context } = await makeTempProject();
    expect(isFarmBuildCacheEligible(context)).toBe(true);
    expect(isFarmBuildCacheEligible({ ...context, universal: false })).toBe(false);
    expect(
      isFarmBuildCacheEligible({
        ...context,
        config: { ...context.config, plugins: [{ name: "custom" }] as any },
      }),
    ).toBe(false);
    expect(
      isFarmBuildCacheEligible({
        ...context,
        config: { ...context.config, docs: { enabled: true } as any },
      }),
    ).toBe(false);
    expect(
      isFarmBuildCacheEligible({
        ...context,
        config: { ...context.config, vite: { plugins: [{ name: "v" }] } as any },
      }),
    ).toBe(false);
    expect(
      isFarmBuildCacheEligible({
        ...context,
        config: { ...context.config, desktop: { appId: "dev.farm.demo" } as any },
      }),
    ).toBe(false);
  });

  it("supports CLI fast path for pure farm.config.ts and records nothing for a config that reads the clock", async () => {
    const { root, context } = await makeTempProject();
    const startManifest = path.join(root, ".farm", "start.json");
    await fs.mkdir(path.dirname(startManifest), { recursive: true });
    await fs.writeFile(startManifest, '{"preset":"node-server"}\n', "utf8");

    await recordBuild(context);
    await finalizeFarmCliBuildCache(root, ".farm", { preset: "node-server" });

    // Matching CLI options hit without loading Vite or farm.config.ts.
    const hit = checkFarmCliBuildCacheHit(root, { preset: "node-server" });
    expect(hit).toEqual({
      preset: "node-server",
      deployOutputDir: context.targets.deployOutputDir,
    });

    // Different CLI preset misses.
    expect(checkFarmCliBuildCacheHit(root, { preset: "vercel" })).toBeNull();

    // Tampering with .farm/start.json misses.
    await fs.writeFile(startManifest, '{"preset":"vercel"}\n', "utf8");
    expect(checkFarmCliBuildCacheHit(root, { preset: "node-server" })).toBeNull();

    // A config that reads the clock as it loads is never reused.
    const dynamicProject = await makeTempProject(
      "export default { deploymentId: String(Date.now()) };\n",
    );
    const dynamicStart = path.join(dynamicProject.root, ".farm", "start.json");
    await fs.mkdir(path.dirname(dynamicStart), { recursive: true });
    await fs.writeFile(dynamicStart, '{"preset":"node-server"}\n', "utf8");
    await recordBuild(dynamicProject.context);
    await finalizeFarmCliBuildCache(dynamicProject.root, ".farm");
    expect(existsSync(resolveFarmBuildCacheFile(dynamicProject.root))).toBe(false);
    expect(checkFarmCliBuildCacheHit(dynamicProject.root)).toBeNull();
    expect(resolveFarmBuildCacheFile(dynamicProject.root)).toBe(
      path.resolve(dynamicProject.root, ".farm", "cache", "build-manifest.json"),
    );
  });

  it("avoids duplicate root sentinel and linked-package scans during cache write and hit", async () => {
    const { root, context } = await makeTempProject();
    const linkedPkg = await makeTempDir("farm-build-cache-linked-");
    await fs.writeFile(path.join(linkedPkg, "package.json"), '{"name":"@mono/ui"}\n', "utf8");
    await fs.writeFile(path.join(linkedPkg, "index.js"), "export const ui = 1;\n", "utf8");
    await fs.writeFile(path.join(root, "tsconfig.json"), '{"compilerOptions":{}}\n', "utf8");
    const nodeModulesDir = path.join(root, "node_modules");
    const scopeDir = path.join(nodeModulesDir, "@mono");
    await fs.mkdir(scopeDir, { recursive: true });
    await fs.symlink(linkedPkg, path.join(scopeDir, "ui"));

    const pkgJsonPath = path.join(root, "package.json");
    const session = beginFarmBuildCache(context);
    expect(session).toBeDefined();

    const readdirSpy = vi.spyOn(fsSync, "readdirSync");
    const readFileSpy = vi.spyOn(fsSync, "readFileSync");
    try {
      await writeFarmBuildCacheManifest(context, session, Date.now() + 10_000);
      const writeNodeModulesScans = readdirSpy.mock.calls.filter(
        ([dir]) => path.resolve(String(dir)) === path.resolve(nodeModulesDir),
      ).length;
      const writePkgReads = readFileSpy.mock.calls.filter(
        ([file]) => path.resolve(String(file)) === path.resolve(pkgJsonPath),
      ).length;
      expect(writeNodeModulesScans).toBe(1);
      expect(writePkgReads).toBe(1);

      readdirSpy.mockClear();
      readFileSpy.mockClear();

      await expect(checkFarmBuildCacheHit(context)).resolves.toBe(true);
      const hitNodeModulesScans = readdirSpy.mock.calls.filter(
        ([dir]) => path.resolve(String(dir)) === path.resolve(nodeModulesDir),
      ).length;
      expect(hitNodeModulesScans).toBe(1);
    } finally {
      readdirSpy.mockRestore();
      readFileSpy.mockRestore();
      endFarmBuildCache(session);
    }
  });

  it("skips hashing root sentinels on metadata mismatch while still catching same-size same-mtime edits", async () => {
    const { root, context } = await makeTempProject();
    const pkgJsonPath = path.join(root, "package.json");
    await recordBuild(context);
    await expect(checkFarmBuildCacheHit(context)).resolves.toBe(true);

    // Same-size edit with restored mtime: metadata matches on platforms where ctime doesn't differ
    // (or ctime differs on POSIX), and content hash still invalidates the manifest.
    const originalStat = await fs.stat(pkgJsonPath);
    await fs.writeFile(pkgJsonPath, '{"name":"dem0","type":"module"}\n', "utf8");
    await fs.utimes(pkgJsonPath, originalStat.atime, originalStat.mtime);
    await expect(checkFarmBuildCacheHit(context)).resolves.toBe(false);

    // Re-record baseline, then make a size-changing edit: verifySentinel short-circuits before
    // reading the file for SHA-256.
    await recordBuild(context);
    await expect(checkFarmBuildCacheHit(context)).resolves.toBe(true);
    await fs.writeFile(
      pkgJsonPath,
      '{"name":"demo-changed-size","type":"module","version":"1.0.0"}\n',
      "utf8",
    );

    const readFileSpy = vi.spyOn(fsSync, "readFileSync");
    try {
      await expect(checkFarmBuildCacheHit(context)).resolves.toBe(false);
      const pkgReads = readFileSpy.mock.calls.filter(
        ([file]) => path.resolve(String(file)) === path.resolve(pkgJsonPath),
      ).length;
      expect(pkgReads).toBe(0);
    } finally {
      readFileSpy.mockRestore();
    }
  });
});
