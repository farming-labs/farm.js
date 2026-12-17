// Production redirect and rewrite selection, measured separately from rendering and I/O.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import { gzipSync } from "node:zlib";

const root = new URL("../../", import.meta.url);
const file = "packages/farm/src/nitro/universal-build.ts";
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
const base = git(
  "rev-parse",
  "--verify",
  "--end-of-options",
  (process.argv[2] ?? "f649c84f32bb34df7e82999807343d6faf903eda") + "^{commit}",
).trim();

function compile(source) {
  function emit(name) {
    const start = source.indexOf("export function " + name + "(");
    const body = source.indexOf("return `", start);
    const end = source.indexOf("`.trim();", body);
    assert.ok(start > 0 && body > start && end > body, name);
    return new Function("hasI18nRuntime", source.slice(body, end + 9))(false);
  }
  const code = [
    "generateRuntimePathMatcherSource",
    "generateRedirectInterpolationSource",
    "generateConfiguredRouteMatchersSource",
  ]
    .map(emit)
    .join("\n");
  const make = new Function(
    "redirectRoutes",
    "configuredRewriteRoutes",
    "applyFarmBasePath",
    "appendFarmRedirectQuery",
    code + "\nreturn { matchRedirectRoute,matchRewriteRoute };",
  );
  return {
    bytes: Buffer.byteLength(code),
    gzip: gzipSync(code).length,
    create: (routes) =>
      make(
        routes,
        routes,
        (x) => x,
        (path, query) => path + query,
      ),
  };
}

const previous = git("show", base + ":" + file);
const builds = [
  compile(previous),
  compile(readFileSync(new URL(file, root), "utf8")),
  compile(previous),
];
const rounds = 20;
const rows = [];
function measure(name, runs, iterations) {
  const warmups = iterations;
  for (const run of runs) for (let i = 0; i < warmups; i++) run(i);
  const samples = runs.map(() => []);
  for (let r = 0; r < rounds; r++) {
    for (const n of r % 2 ? [2, 1, 0] : [0, 1, 2]) {
      const start = performance.now();
      for (let i = 0; i < iterations; i++) runs[n](i);
      samples[n].push(((performance.now() - start) * 1000) / iterations);
    }
  }
  const summary = samples.map((values) => {
    const sorted = values.toSorted((a, b) => a - b);
    return {
      median: (sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2,
      p95: sorted[Math.ceil(rounds * 0.95) - 1],
    };
  });
  rows.push({ name, iterations, warmups, summary, samples });
}

for (const count of [1, 16, 32, 320, 1500]) {
  const routes = Array.from({ length: count }, (_, i) => ({
    source: "/old/" + i,
    destination: "/new/" + i,
  }));
  if (count > 32)
    routes.splice(
      7,
      0,
      { source: "/rank/:n", destination: "/list/:n" },
      { source: "/legacy/*", destination: "/new/*" },
    );
  const runtimes = builds.map((build) => build.create(routes));
  const cases = {
    miss: ["/other/2", "/old/missing"],
    hit: ["/old/" + (count - 1), "/old/" + Math.floor(count / 2)],
  };
  if (count > 32) cases.pattern = ["/legacy/a%2Fb/c", "/rank/9"];
  for (const [name, paths] of Object.entries(cases)) {
    for (const path of paths) {
      const expected = runtimes[0].matchRedirectRoute(path, undefined, "?k");
      assert.equal(Boolean(expected), name !== "miss");
      for (const runtime of runtimes) {
        assert.deepEqual(runtime.matchRedirectRoute(path, undefined, "?k"), expected);
        assert.equal(
          runtime.matchRewriteRoute(path, undefined),
          runtimes[0].matchRewriteRoute(path, undefined),
        );
      }
    }
    measure(
      count + " " + name,
      runtimes.map((runtime) => (i) => runtime.matchRedirectRoute(paths[i % 2], undefined, "?k")),
      count === 1 ? 10000 : 2000,
    );
  }
  measure(
    count + " setup",
    builds.map((build) => () => build.create(routes)),
    count === 1 ? 1000 : 12,
  );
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
      arms: ["base", "candidate", "base control"],
      units: "microseconds",
      builds,
      rows,
    },
    null,
    2,
  ),
);
