// Measure the client generateBundle manifest collector in isolation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const file = "packages/farm/src/nitro/client-module-preloads.ts";
const { buildSync } = createRequire(path.join(root, "packages/farm/package.json"))("esbuild");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const base = git(
  "rev-parse",
  "--verify",
  "--end-of-options",
  (process.argv[2] ?? "33b83db36ca2ab7b69b2bbe95a436e7f258527c8") + "^{commit}",
).trim();

function load(contents) {
  const build = buildSync({
    stdin: { contents, loader: "ts", resolveDir: path.dirname(path.join(root, file)) },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
  });
  const mod = { exports: {} };
  new Function("module", "require", build.outputFiles[0].text)(mod, createRequire(import.meta.url));
  return mod.exports.collectFarmClientModulePreloads;
}

const previous = git("show", base + ":" + file);
const builds = [load(previous), load(readFileSync(path.join(root, file), "utf8")), load(previous)];
const rows = [];
const rounds = 20;
for (const [pages, shared, iterations, islands] of [
  [4, 3, 200],
  [180, 60, 5],
  [750, 160, 1],
  [90, 18, 10, true],
  [750, 160, 1, true],
]) {
  for (const split of [false, true]) {
    const options = { root, entryName: "entry" };
    const bundle = {};
    function add(fileName, imports, extra = {}) {
      bundle[fileName] = {
        type: "chunk",
        fileName,
        imports,
        ...extra,
        viteMetadata: { importedCss: new Set(split ? [fileName + ".css"] : []) },
      };
    }
    add("entry.js", ["runtime.js"], { isEntry: true, name: "entry" });
    add("runtime.js", []);
    const imports = Array.from({ length: shared }, (_, i) => "shared-" + i + ".js");
    imports.forEach((file, i) => add(file, i ? ["runtime.js", imports[i - 1]] : ["runtime.js"]));
    for (let i = 0; i < pages; i++)
      add("page-" + i + ".js", imports, {
        isDynamicEntry: true,
        facadeModuleId: path.join(root, "src", "page-" + i + ".tsx"),
      });
    if (islands) {
      // Six dynamic entries, two renderer modules in a shared chunk, as in the islands build.
      const entry = (name) => {
        const facadeModuleId = path.join(root, "src", name + ".ts");
        add(name + ".js", ["runtime.js"], { isDynamicEntry: true, facadeModuleId });
        return facadeModuleId;
      };
      const renderer = ["react", "react-dom"].map((id) => path.join(root, id, "index.js"));
      options.routerModules = [entry("router"), entry("routes")];
      options.rootModules = [entry("root")];
      options.rendererModules = [...renderer, entry("islands")];
      options.actionModules = [entry("action")];
      options.serverTreeModules = [entry("tree")];
      for (const chunk of Object.values(bundle)) {
        chunk.moduleIds = Array.from({ length: 10 }, (_, i) =>
          path.join(root, "src", chunk.fileName, i + ".ts"),
        );
      }
      add("react.js", [], { moduleIds: renderer });
    }
    const run = builds.map((collect) => () => collect(bundle, options));
    const expected = run[0]();
    assert.equal(Object.keys(expected.modules).length, pages + (islands ? 6 : 0));
    assert.equal(expected.modules["/src/page-0.tsx"].length, shared + 1);
    assert.equal(expected.styles?.["/src/page-0.tsx"].length, split ? shared + 1 : undefined);
    if (islands) {
      assert.deepEqual(
        expected.renderer.map((i) => expected.files[i]),
        ["react.js", "islands.js"],
      );
    }
    for (const fn of run) assert.equal(JSON.stringify(fn()), JSON.stringify(expected));
    const warmups = Math.max(iterations, 3);
    for (const fn of run) for (let i = 0; i < warmups; i++) fn();
    const samples = run.map(() => []);
    for (let round = 0; round < rounds; round++) {
      for (const n of round % 2 ? [2, 1, 0] : [0, 1, 2]) {
        const start = performance.now();
        for (let i = 0; i < iterations; i++) run[n]();
        samples[n].push((performance.now() - start) / iterations);
      }
    }
    const summary = samples.map((values) => {
      const sorted = values.toSorted((a, b) => a - b);
      return {
        median: (sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2,
        p95: sorted[Math.ceil(rounds * 0.95) - 1],
      };
    });
    rows.push({
      name:
        pages +
        " pages, " +
        shared +
        " shared, " +
        (split ? "split" : "single") +
        " CSS" +
        (islands ? ", islands" : ""),
      warmups,
      iterations,
      summary,
      samples,
    });
  }
}
console.log(
  JSON.stringify(
    {
      base,
      node: process.version,
      platform: process.platform,
      cpu: os.cpus()[0].model,
      load: os.loadavg(),
      rounds,
      units: "milliseconds",
      arms: ["base", "candidate", "base control"],
      rows,
    },
    null,
    2,
  ),
);
