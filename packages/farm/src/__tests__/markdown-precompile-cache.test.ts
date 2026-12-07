// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileMarkdownPageBody } from "../app-markdown-compiler";
import { precompileFarmMarkdownPages } from "../build/markdown-precompile";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function createStubCoreRoot(dir: string, marker: string, countFile: string): Promise<string> {
  const runtimePath = path.join(dir, "dist", "internal", "app-markdown-runtime.mjs");
  await fs.mkdir(path.dirname(runtimePath), { recursive: true });
  await fs.writeFile(
    runtimePath,
    [
      'import fs from "node:fs";',
      "export async function compileFarmMarkdownPage(body) {",
      `  fs.appendFileSync(${JSON.stringify(countFile)}, body + "\\n");`,
      `  return ${JSON.stringify(marker)} + ":" + body;`,
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  return dir;
}

describe("precompileFarmMarkdownPages disk cache and worker pool", () => {
  it("persists compiled pages to disk and reuses them without spawning workers on warm runs", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-mdx-cache-warm-"));
    const countFile = path.join(tmpRoot, "compiled.log");
    const cacheFile = path.join(tmpRoot, "cache", "mdx-precompile.json");
    const bodies = ["# Page A", "# Page B", "# Page C"];

    try {
      const stubRoot = await createStubCoreRoot(path.join(tmpRoot, "core"), "v1", countFile);

      const first = precompileFarmMarkdownPages(bodies, stubRoot, { cacheFile });
      const firstPages = await first.pages;
      expect(firstPages.size).toBe(3);
      expect(firstPages.get("# Page A")).toBe("v1:# Page A");
      expect((await fs.readFile(countFile, "utf8")).trim().split("\n")).toHaveLength(3);

      // Second run with identical bodies must hit disk cache and not invoke the worker runtime.
      await fs.writeFile(countFile, "", "utf8");
      const second = precompileFarmMarkdownPages(bodies, stubRoot, { cacheFile });
      const secondPages = await second.pages;
      expect(secondPages).toEqual(firstPages);
      expect(await fs.readFile(countFile, "utf8")).toBe("");
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("leaves no temp file behind when the cache cannot be written", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-mdx-cache-unwritable-"));
    const countFile = path.join(tmpRoot, "compiled.log");
    const cacheDir = path.join(tmpRoot, "cache");
    // A non-empty directory where the cache file belongs: the rename into place fails.
    const cacheFile = path.join(cacheDir, "mdx-precompile.json");
    await fs.mkdir(path.join(cacheFile, "occupied"), { recursive: true });

    try {
      const stubRoot = await createStubCoreRoot(path.join(tmpRoot, "core"), "v1", countFile);

      const pages = await precompileFarmMarkdownPages(["# A"], stubRoot, { cacheFile }).pages;
      expect(pages.get("# A")).toBe("v1:# A");
      expect(await fs.readdir(cacheDir)).toEqual(["mdx-precompile.json"]);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("recompiles only changed bodies and invalidates all entries when the runtime changes", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-mdx-cache-invalidate-"));
    const countFile = path.join(tmpRoot, "compiled.log");
    const cacheFile = path.join(tmpRoot, "cache", "mdx-precompile.json");
    const stubDir = path.join(tmpRoot, "core");

    try {
      await createStubCoreRoot(stubDir, "v1", countFile);

      const first = await precompileFarmMarkdownPages(["# One", "# Two"], stubDir, {
        cacheFile,
      }).pages;
      expect(first.get("# One")).toBe("v1:# One");
      expect(first.get("# Two")).toBe("v1:# Two");

      // Edit only the second page: only "# Two edited" should compile.
      await fs.writeFile(countFile, "", "utf8");
      const second = await precompileFarmMarkdownPages(["# One", "# Two edited"], stubDir, {
        cacheFile,
      }).pages;
      expect(second.get("# One")).toBe("v1:# One");
      expect(second.get("# Two edited")).toBe("v1:# Two edited");
      expect((await fs.readFile(countFile, "utf8")).trim().split("\n")).toEqual(["# Two edited"]);

      // Update the runtime module: cache stamp changes so both pages recompile.
      await fs.writeFile(countFile, "", "utf8");
      await createStubCoreRoot(stubDir, "v2", countFile);
      const third = await precompileFarmMarkdownPages(["# One", "# Two edited"], stubDir, {
        cacheFile,
      }).pages;
      expect(third.get("# One")).toBe("v2:# One");
      expect(third.get("# Two edited")).toBe("v2:# Two edited");
      expect((await fs.readFile(countFile, "utf8")).trim().split("\n").sort()).toEqual([
        "# One",
        "# Two edited",
      ]);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("recovers cleanly from corrupt cache files and matches compileMarkdownPageBody across workers", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-mdx-cache-real-"));
    const cacheFile = path.join(tmpRoot, "cache", "mdx-precompile.json");
    // 28 unique pages triggers multi-worker sharding on multi-core hosts.
    const bodies = Array.from(
      { length: 28 },
      (_, idx) => `# Doc ${idx}\n\n| key | val |\n| --- | --- |\n| item-${idx} | {${idx} + 1} |\n`,
    );

    try {
      await fs.mkdir(path.dirname(cacheFile), { recursive: true });
      await fs.writeFile(cacheFile, "{not valid json", "utf8");

      const precompiled = await precompileFarmMarkdownPages(bodies, packageRoot, {
        cacheFile,
      }).pages;
      expect(precompiled.size).toBe(bodies.length);

      // Verify exact output parity with the shared single-process processor.
      const sampleIndices = [0, 7, 15, 27];
      for (const idx of sampleIndices) {
        const expected = await compileMarkdownPageBody(bodies[idx]!);
        expect(precompiled.get(bodies[idx]!)).toBe(expected);
      }

      // Warm read from the freshly repaired cache matches byte-for-byte.
      const warm = await precompileFarmMarkdownPages(bodies, packageRoot, {
        cacheFile,
      }).pages;
      expect(warm).toEqual(precompiled);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
