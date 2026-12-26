// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { init, parse } from "es-module-lexer";
import { describe, expect, it } from "vitest";

// `@farm.js/core/plugin` as published: plugins import it for `definePlugin`, and production
// servers load the plugins.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dist = path.join(packageRoot, "dist");

/** The packages that loading a built entry loads too. */
async function loadedPackages(entry: string): Promise<string[]> {
  await init;
  const packages = new Set<string>();
  const seen = new Set([entry]);
  for (const file of seen) {
    const [imports] = parse(await fs.readFile(path.join(dist, file), "utf8"));
    for (const { n: specifier, d: dynamic } of imports) {
      if (!specifier || dynamic !== -1) continue;
      if (specifier.startsWith(".")) seen.add(path.join(path.dirname(file), specifier));
      else packages.add(specifier);
    }
  }
  return [...packages];
}

describe("@farm.js/core/plugin", () => {
  it("loads neither Vite nor any other package", async () => {
    const packages = await loadedPackages("plugin.mjs");
    expect(packages.filter((name) => !process.getBuiltinModule(name))).toEqual([]);
    // The check sees Vite where it is.
    expect(await loadedPackages("vite.mjs")).toContain("vite");
  });

  it.each([
    ["ES module", "module", `import { farmPlugin } from "@farm.js/core/plugin";`],
    ["CommonJS", "commonjs", `const { farmPlugin } = require("@farm.js/core/plugin");`],
  ])("still has the Vite plugin (%s)", async (_format, type, load) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [`--input-type=${type}`, "--eval", `${load} console.log(farmPlugin().name);`],
      { cwd: packageRoot },
    );
    expect(stdout.trim()).toBe("farm");
  });
});
