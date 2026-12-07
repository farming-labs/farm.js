// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkFarmBuildCacheHit,
  checkFarmCliBuildCacheHit,
  finalizeFarmCliBuildCache,
  isFarmBuildCacheEligible,
  resolveFarmBuildCacheFile,
  writeFarmBuildCacheManifest,
  type FarmBuildCacheContext,
} from "../build/build-cache";
import { resolveConfig } from "../config";

const createdDirs: string[] = [];

async function makeTempProject(
  farmConfigSource = 'export default { srcDir: "src", telemetry: false };\n',
): Promise<{
  root: string;
  context: FarmBuildCacheContext;
  pageFile: string;
  outputFile: string;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-build-cache-test-"));
  createdDirs.push(root);

  const pageFile = path.join(root, "src", "app", "page.tsx");
  const deployOutputDir = path.join(root, ".farm", ".output");
  const outputFile = path.join(deployOutputDir, "server", "index.mjs");

  await fs.mkdir(path.dirname(pageFile), { recursive: true });
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  await fs.writeFile(path.join(root, "package.json"), '{"name":"demo","type":"module"}\n', "utf8");
  await fs.writeFile(path.join(root, "farm.config.ts"), farmConfigSource, "utf8");
  await fs.writeFile(pageFile, "export default function Page() { return 'hello-A'; }\n", "utf8");
  await fs.writeFile(outputFile, "export default () => 'ok';\n", "utf8");

  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      images: { provider: "none" },
      deploy: { target: "node-server" },
    },
    "production",
  );

  const context: FarmBuildCacheContext = {
    config,
    universal: true,
    targets: {
      root,
      preset: "node-server",
      srcDir: "src",
      distDir: ".farm",
      deployTarget: "node-server",
      outputDir: ".farm/.output",
      deployOutputDir,
    },
  };

  return { root, context, pageFile, outputFile };
}

beforeEach(() => {
  process.env.FARM_BUILD_CACHE = "1";
});

afterEach(async () => {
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
    await writeFarmBuildCacheManifest(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    // Same-size edit preserving mtime/atime must still invalidate via recent-mtime SHA-256.
    const originalStat = await fs.stat(pageFile);
    await fs.writeFile(pageFile, "export default function Page() { return 'hello-B'; }\n", "utf8");
    await fs.utimes(pageFile, originalStat.atime, originalStat.mtime);
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    // Re-snapshot after edit, then verify adding a new file under src/ invalidates.
    await writeFarmBuildCacheManifest(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    const addedFile = path.join(root, "src", "app", "extra.tsx");
    await fs.writeFile(addedFile, "export const x = 1;\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    // Re-snapshot, then verify deleting an output file invalidates.
    await writeFarmBuildCacheManifest(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    await fs.rm(outputFile);
    expect(await checkFarmBuildCacheHit(context)).toBe(false);

    // Restore output, re-snapshot, then verify the cache only hits when FARM_BUILD_CACHE=1.
    await fs.writeFile(outputFile, "export default () => 'ok';\n", "utf8");
    await writeFarmBuildCacheManifest(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);
    process.env.FARM_BUILD_CACHE = "0";
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
    delete process.env.FARM_BUILD_CACHE;
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
    process.env.FARM_BUILD_CACHE = "1";

    // Verify environment variable changes invalidate.
    process.env.FARM_TEST_CACHE_VAR = "v1";
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
  });

  it("tracks linked workspace packages under node_modules and invalidates on edits", async () => {
    const { root, context } = await makeTempProject();
    const workspacePkgRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-linked-pkg-"));
    createdDirs.push(workspacePkgRoot);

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

    await writeFarmBuildCacheManifest(context);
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

    await writeFarmBuildCacheManifest(context);
    expect(await checkFarmBuildCacheHit(context)).toBe(true);

    await fs.writeFile(nestedFile, "export const card = 'v2-changed';\n", "utf8");
    expect(await checkFarmBuildCacheHit(context)).toBe(false);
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

  it("supports CLI fast path for pure farm.config.ts and disables it for dynamic config files", async () => {
    const { root, context } = await makeTempProject();
    const startManifest = path.join(root, ".farm", "start.json");
    await fs.mkdir(path.dirname(startManifest), { recursive: true });
    await fs.writeFile(startManifest, '{"preset":"node-server"}\n', "utf8");

    await writeFarmBuildCacheManifest(context);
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

    // Dynamic config file (Date.now()) disables CLI fast path completely.
    const dynamicProject = await makeTempProject(
      "export default { deploymentId: String(Date.now()) };\n",
    );
    const dynamicStart = path.join(dynamicProject.root, ".farm", "start.json");
    await fs.mkdir(path.dirname(dynamicStart), { recursive: true });
    await fs.writeFile(dynamicStart, '{"preset":"node-server"}\n', "utf8");
    await writeFarmBuildCacheManifest(dynamicProject.context);
    await finalizeFarmCliBuildCache(dynamicProject.root, ".farm");
    expect(checkFarmCliBuildCacheHit(dynamicProject.root)).toBeNull();
    expect(resolveFarmBuildCacheFile(dynamicProject.root)).toBe(
      path.resolve(dynamicProject.root, ".farm", "cache", "build-manifest.json"),
    );
  });
});
