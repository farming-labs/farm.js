// @vitest-environment node

import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The packages an entry loads before it runs: those its published chunks import statically. */
async function packagesLoadedWith(entry: string): Promise<Set<string>> {
  const { metafile } = await build({
    absWorkingDir: packageRoot,
    entryPoints: [entry],
    outdir: "out",
    bundle: true,
    splitting: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "node",
    packages: "external",
    logLevel: "silent",
  });
  const { outputs } = metafile;
  const start = Object.keys(outputs).find((file) => outputs[file]!.entryPoint === entry)!;
  const packages = new Set<string>();
  const chunks = new Set([start]);
  for (const chunk of chunks) {
    for (const imported of outputs[chunk]!.imports) {
      if (imported.kind !== "import-statement") continue;
      if (!imported.external) chunks.add(imported.path);
      else packages.add(imported.path.split("/", imported.path.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  return packages;
}

describe("packages loaded by every start", () => {
  // Each is loaded where an app first needs it: better-call and zod with a plugin's API route.
  // Loading them with the entry cost every app's build and dev start their time.
  it.each([
    ["src/build/index.ts", ["better-call"]],
    ["src/nitro/universal-build.ts", ["better-call"]],
    ["src/dev/dev-server-entry.ts", ["better-call"]],
  ])(
    "%s does not load %j",
    async (entry, deferred) => {
      const loaded = await packagesLoadedWith(entry);
      expect(loaded.size).toBeGreaterThan(0);
      expect(deferred.filter((name) => loaded.has(name))).toEqual([]);
    },
    30_000,
  );
});
