// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { rolldown, type OutputChunk, type OutputOptions } from "rolldown";
import { afterEach, describe, expect, it } from "vitest";
import {
  FARM_CLIENT_INLINE_CHUNK_BYTES,
  createFarmClientChunksPlugin,
} from "../nitro/client-chunks";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  delete (globalThis as Record<string, unknown>).__farmChunkTest;
});

const PAGES = { a: ["ab", "ac"], b: ["ab", "bc"], c: ["ac", "bc"] } as const;

/**
 * Three pages, each reading two of three small shared modules, so each shared module is reached by
 * a different pair of pages: automatic chunking makes a chunk of each. A shared module counts its
 * evaluations and holds state its readers change.
 */
function sources(): Record<string, string> {
  const files: Record<string, string> = {
    "entry.mjs": `globalThis.__farmChunkTest = { evaluations: {}, pages: {
${Object.keys(PAGES)
  .map((page) => `  ${page}: () => import("./${page}.mjs"),`)
  .join("\n")}
} };`,
  };
  for (const shared of ["ab", "ac", "bc"]) {
    files[`${shared}.mjs`] = `const counts = globalThis.__farmChunkTest.evaluations;
counts.${shared} = (counts.${shared} ?? 0) + 1;
export const state = { reads: 0, id: ${JSON.stringify(shared)} };`;
  }
  for (const [page, shared] of Object.entries(PAGES)) {
    files[`${page}.mjs`] =
      `${shared.map((name) => `import { state as ${name} } from "./${name}.mjs";`).join("\n")}
${shared.map((name) => `${name}.reads++;`).join("\n")}
export const reads = () => ({ ${shared.map((name) => `${name}: ${name}.reads`).join(", ")} });`;
  }
  return files;
}

/** Bundles `files` with `output` and returns the chunks and the directory they're written to. */
async function bundle(
  output: OutputOptions,
  files: Record<string, string> = sources(),
): Promise<{ chunks: OutputChunk[]; dir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), "farm-client-chunks-"));
  dirs.push(dir);
  await mkdir(path.join(dir, "src"));
  for (const [file, source] of Object.entries(files)) {
    await writeFile(path.join(dir, "src", file), source);
  }
  // A Vite client build passes `preserveEntrySignatures: false`, which inlining requires.
  const build = await rolldown({
    input: path.join(dir, "src", "entry.mjs"),
    platform: "browser",
    preserveEntrySignatures: false,
  });
  const result = await build.write({ ...output, dir: path.join(dir, "out") });
  await build.close();
  return {
    chunks: result.output.filter((chunk): chunk is OutputChunk => chunk.type === "chunk"),
    dir: path.join(dir, "out"),
  };
}

/** The files a page's chunk loads statically, itself included. */
function staticFiles(chunks: OutputChunk[], fileName: string): string[] {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const seen = new Set<string>();
  const pending = [fileName];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (seen.has(name)) continue;
    seen.add(name);
    pending.push(...byName.get(name)!.imports);
  }
  return [...seen];
}

function pageChunk(chunks: OutputChunk[], page: string): OutputChunk {
  return chunks.find((chunk) => chunk.isDynamicEntry && chunk.name === page)!;
}

const webOutput = (output: OutputOptions = {}) =>
  createFarmClientChunksPlugin({
    inlineCommonChunks: true,
    islandsReact: false,
  }).outputOptions.handler({ format: "esm", ...output });

describe("the production client's chunks", () => {
  it("copies small shared chunks into the pages that read them", async () => {
    const automatic = await bundle({ format: "esm" });
    const inlined = await bundle(webOutput()!);

    // Automatically, each page loads its chunk and one chunk per shared module.
    for (const page of Object.keys(PAGES)) {
      expect(
        staticFiles(automatic.chunks, pageChunk(automatic.chunks, page).fileName),
      ).toHaveLength(3);
    }
    // Copied, a page loads its own chunk and at most the runtime the copies register in, which
    // the entry loads anyway.
    const entry = inlined.chunks.find((chunk) => chunk.isEntry)!;
    const withEntry = new Set(staticFiles(inlined.chunks, entry.fileName));
    for (const page of Object.keys(PAGES)) {
      const files = staticFiles(inlined.chunks, pageChunk(inlined.chunks, page).fileName);
      expect(files.filter((file) => !withEntry.has(file))).toEqual([
        pageChunk(inlined.chunks, page).fileName,
      ]);
    }
  });

  it("keeps one evaluation and one state of a shared module across its copies", async () => {
    const { chunks, dir } = await bundle(webOutput()!);
    const entry = chunks.find((chunk) => chunk.isEntry)!;
    await import(pathToFileURL(path.join(dir, entry.fileName)).href);
    const test = (globalThis as Record<string, any>).__farmChunkTest;
    const a = await test.pages.a();
    const b = await test.pages.b();
    const c = await test.pages.c();

    expect(test.evaluations).toEqual({ ab: 1, ac: 1, bc: 1 });
    // Each shared module was read by both of its pages, through one state.
    expect(a.reads()).toEqual({ ab: 2, ac: 2 });
    expect(b.reads()).toEqual({ ab: 2, bc: 2 });
    expect(c.reads()).toEqual({ ac: 2, bc: 2 });
  });

  it("keeps the entry to a few files when a module it imports uses top-level await", async () => {
    // A layout the entry hydrates shares small icon modules with lazy pages, and one module it
    // imports awaits at the top level, which switches off the bundler's merging of shared chunks
    // into the entry: automatically, each set of pages sharing icons with the entry gets a chunk
    // the entry imports.
    const icons = Array.from({ length: 40 }, (_, index) => index);
    const files: Record<string, string> = {
      "source.mjs": `export const source = await Promise.resolve(["intro"]);`,
      "entry.mjs": `import { source } from "./source.mjs";
${icons.map((icon) => `import { Icon${icon} } from "./icon${icon}.mjs";`).join("\n")}
globalThis.__farmChunkTest = { layout: [source, ${icons.map((icon) => `Icon${icon}`).join(", ")}],
  pages: [${icons
    .slice(0, 10)
    .map((page) => `() => import("./page${page}.mjs")`)
    .join(", ")}] };`,
    };
    for (const icon of icons) {
      files[`icon${icon}.mjs`] =
        `export const Icon${icon} = () => "<svg>${"M0 0L1 1".repeat(20)}${icon}</svg>";`;
    }
    for (const page of icons.slice(0, 10)) {
      // Each page reads a different set of four icons.
      const read = [0, 7, 13, 29].map((step) => (page * 3 + step) % icons.length);
      files[`page${page}.mjs`] =
        `${read.map((icon) => `import { Icon${icon} } from "./icon${icon}.mjs";`).join("\n")}
export default () => [${read.map((icon) => `Icon${icon}()`).join(", ")}];`;
    }

    const automatic = await bundle({ format: "esm" }, files);
    const inlined = await bundle(webOutput()!, files);
    const entryFiles = (chunks: OutputChunk[]) =>
      staticFiles(chunks, chunks.find((chunk) => chunk.isEntry)!.fileName);

    expect(entryFiles(automatic.chunks).length).toBeGreaterThan(20);
    expect(entryFiles(inlined.chunks).length).toBeLessThanOrEqual(2);
  });

  it("copies chunks under the size limit and keeps chunks holding styles as files", () => {
    expect(webOutput()).toMatchObject({
      format: "esm",
      codeSplitting: {
        experimentalInlineCommonChunks: { maxSize: FARM_CLIENT_INLINE_CHUNK_BYTES },
      },
    });
    const { exclude } = (webOutput()!.codeSplitting as any).experimentalInlineCommonChunks;
    expect(exclude.test("/app/src/app/globals.css")).toBe(true);
    expect(exclude.test("/app/src/card.module.scss?used")).toBe(true);
    expect(exclude.test("/app/src/card.tsx")).toBe(false);
  });

  it("leaves chunks to an app whose output options split them", () => {
    for (const output of [
      { manualChunks: () => undefined },
      { advancedChunks: { groups: [] } },
      { codeSplitting: true },
      { codeSplitting: false },
      { inlineDynamicImports: true },
    ]) {
      expect(webOutput(output)).toBeNull();
    }
  });

  it("copies no chunk when the output can't have strict execution order or separate chunks", () => {
    for (const output of [
      { strictExecutionOrder: false },
      { preserveModules: true },
      { format: "cjs" as const },
    ]) {
      expect(webOutput(output)).toBeNull();
    }
  });

  it("puts React in one chunk in islands mode, beside the copied chunks", () => {
    const islands = createFarmClientChunksPlugin({ inlineCommonChunks: true, islandsReact: true });
    expect(islands.outputOptions.handler({ format: "esm" })).toMatchObject({
      codeSplitting: {
        groups: [{ debugName: "react" }],
        experimentalInlineCommonChunks: { maxSize: FARM_CLIENT_INLINE_CHUNK_BYTES },
      },
      postBanner: expect.any(Function),
    });
    // The mobile client keeps the bundler's chunks.
    const mobile = createFarmClientChunksPlugin({ inlineCommonChunks: false, islandsReact: true });
    const output = mobile.outputOptions.handler({ format: "esm" })!;
    expect(output.codeSplitting).toEqual({
      groups: [expect.objectContaining({ debugName: "react" })],
    });
    expect(
      createFarmClientChunksPlugin({
        inlineCommonChunks: false,
        islandsReact: false,
      }).outputOptions.handler({ format: "esm" }),
    ).toBeNull();
  });
});

describe("experimental.clientChunkGroups", () => {
  const plugin = createFarmClientChunksPlugin({
    inlineCommonChunks: true,
    islandsReact: true,
    startup: { root: process.cwd(), starts: [["src/reader.tsx", "src/toolbar.tsx"]] },
  });
  it("adds the rule after existing groups without mutating app options", () => {
    const groups = [{ name: "vendor", test: /node_modules/ }];
    const output = plugin.outputOptions.handler({ codeSplitting: { groups } });
    expect(output?.codeSplitting).toMatchObject({
      groups: [groups[0], { debugName: "farm-shared-client" }],
    });
    expect(groups).toHaveLength(1);
    const defaults = plugin.outputOptions.handler({});
    expect(defaults?.codeSplitting).toMatchObject({
      groups: [
        { debugName: "react" },
        { debugName: "farm-shared-client", minModuleSize: FARM_CLIENT_INLINE_CHUNK_BYTES },
      ],
      experimentalInlineCommonChunks: { maxSize: FARM_CLIENT_INLINE_CHUNK_BYTES },
    });
  });
  it("leaves files that already inline to the bundler", () => {
    const output = plugin.outputOptions.handler({
      codeSplitting: { experimentalInlineCommonChunks: { maxSize: 1234 } },
    });
    expect(output?.codeSplitting).toMatchObject({ groups: [{ minModuleSize: 1234 }] });
  });
  it("keeps incompatible outputs under the app's control", () => {
    for (const output of [
      { strictExecutionOrder: false },
      { preserveModules: true },
      { format: "cjs" as const },
      { manualChunks: {} },
      { codeSplitting: false },
      { inlineDynamicImports: true },
    ]) {
      expect(plugin.outputOptions.handler(output)).toBeNull();
    }
  });
});
