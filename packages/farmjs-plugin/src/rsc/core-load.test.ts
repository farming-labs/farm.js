import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { init, parse } from "es-module-lexer";
import { describe, expect, it } from "vitest";
import * as productionRuntime from "@farm.js/core/internal/production-runtime";
import { coreAPI } from "./core-api.js";
import "./index.js";

const require_ = createRequire(import.meta.url);
const coreDist = path.dirname(realpathSync(require_.resolve("@farm.js/core")));

/** The packages an ES module of core's build imports when it loads. */
function packagesLoadedBy(entry: string): Set<string> {
  const files = [path.join(coreDist, entry)];
  const packages = new Set<string>();
  for (const file of files) {
    for (const { n: imported, d: dynamic } of parse(readFileSync(file, "utf8"))[0]) {
      if (imported === undefined || dynamic !== -1) continue;
      if (!imported.startsWith(".")) packages.add(imported);
      const target = path.resolve(path.dirname(file), imported);
      if (imported.startsWith(".") && !files.includes(target)) files.push(target);
    }
  }
  return packages;
}

describe("the RSC plugin's imports of core", () => {
  it("does not load core's CommonJS build beside its ES modules", () => {
    // The CommonJS build is a second copy of the framework, with module state of its own.
    const commonJS = Object.keys(require_.cache).filter((file) => file.startsWith(coreDist));
    expect(commonJS).toEqual([]);
  });

  it("reads the API path helpers without the endpoint builders", async () => {
    await init;
    expect(coreAPI).toBe(productionRuntime);
    for (const entry of ["internal/production-runtime.mjs", "server.mjs"]) {
      const packages = packagesLoadedBy(entry);
      expect(packages.has("better-call"), entry).toBe(false);
      expect(packages.has("zod"), entry).toBe(false);
    }
  });
});
