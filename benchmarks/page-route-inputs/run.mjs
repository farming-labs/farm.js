// Generated page-selector diagnostic, not HTTP/SSR or a framework comparison.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../../", import.meta.url));
const source = readFileSync(
  new URL("../../packages/farm/src/nitro/universal-build.ts", import.meta.url),
  "utf8",
);
const emit = (raw) => new Function("return `" + raw + "`;")();
const generation = source.indexOf("export function generateRuntimePathMatcherSource(): string");
const matcherStart = source.indexOf("return `", generation) + 8;
const matcherEnd = source.indexOf("`.trim();", matcherStart);
const tableStart = source.indexOf("const exactPageRoutes = new Map();");
const tableEnd = source.indexOf("// Layout routes bundled", tableStart);
const selectorStart = source.indexOf("function matchPageRoute(pathname) {");
const selectorEnd = source.indexOf("\n}", selectorStart) + 2;
assert.ok(
  generation > 0 &&
    matcherEnd > matcherStart &&
    tableEnd > tableStart &&
    selectorEnd > selectorStart,
);
const matcher = emit(source.slice(matcherStart, matcherEnd));
const table = emit(source.slice(tableStart, tableEnd));
const selector = emit(source.slice(selectorStart, selectorEnd));
const baselineKind = process.env.FARM_PAGE_ROUTE_BASELINE ?? "inputs";
assert.ok(["inputs", "segments", "indexed"].includes(baselineKind), "Unknown page-route baseline");
const aa = process.env.FARM_PAGE_ROUTE_AA === "1";
assert.ok(process.env.FARM_PAGE_ROUTE_AA === undefined || aa, "FARM_PAGE_ROUTE_AA must be 1");
const preparedStart = matcher.indexOf("function prepareRuntimePageSegments(segments) {");
const genericStart = matcher.indexOf("function matchRuntimePathPattern(pattern, pathname) {");
assert.ok(preparedStart > 0 && genericStart > preparedStart);
const unpreparedMatcher = matcher.slice(0, preparedStart) + matcher.slice(genericStart);
const preparedRegistration = `const segments = splitRuntimePath(route.pattern);
    patternPageRoutes.push({ route, segments, prepared: prepareRuntimePageSegments(segments) });`;
const unpreparedRegistration =
  "patternPageRoutes.push({ route, segments: splitRuntimePath(route.pattern) });";
const preparedSelection = `for (const { route, segments, prepared } of patternPageRoutes) {
    const params = prepared
      ? matchPreparedRuntimePageSegments(prepared, pathnameSegments)
      : matchRuntimePathSegments(segments, pathnameSegments);`;
const unpreparedSelection = `for (const { route, segments } of patternPageRoutes) {
    const params = matchRuntimePathSegments(segments, pathnameSegments);`;
// Restore the prepared flat table before deriving either historical comparison.
// Keep both exact lookups, request decoding and the two matchers in sync with production.
function replaceSection(source, start, end, replacement) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing generated section: ${start}`);
  return source.slice(0, from) + replacement + source.slice(to);
}
const flatTable = replaceSection(
  replaceSection(
    table,
    "const pageRoutesByFirstSegment",
    "for (const route of pageRoutes)",
    "const patternPageRoutes = [];\n",
  ),
  "const segments = splitRuntimePath(route.pattern);",
  "\n  } else {",
  preparedRegistration,
);
const flatSelector = replaceSection(
  selector,
  "// Merge the two ordered lists",
  "\n    if (params !== null)",
  preparedSelection,
).replaceAll("patternPageRouteCount", "patternPageRoutes.length");
const unpreparedTable = flatTable.replace(preparedRegistration, unpreparedRegistration);
const unpreparedSelector = flatSelector.replace(preparedSelection, unpreparedSelection);
const boundary =
  "  return matchRuntimePathSegments(patternSegments, pathnameSegments);\n}\n\nfunction matchRuntimePathSegments(patternSegments, pathnameSegments) {\n";
assert.ok(matcher.includes(boundary));
// Restore the pre-change preparation boundary, leaving the matching algorithm
// identical and avoiding an extra wrapper call in the baseline. Keep this older
// input-preparation comparison independent of the fixed-length segment fast path.
const baselineMatcher = unpreparedMatcher.replace(boundary, "");
assert.ok(!baselineMatcher.includes("matchRuntimePathSegments"));
const baselineTable = unpreparedTable.replace(
  unpreparedRegistration,
  "patternPageRoutes.push(route);",
);
const baselineSelector = `function matchPageRoute(pathname) {
  const exactRoute = exactPageRoutes.get(normalizeRuntimePath(pathname));
  if (exactRoute) return { route: exactRoute, params: {} };
  for (const route of patternPageRoutes) {
    const params = matchRuntimePathPattern(route.pattern, pathname);
    if (params !== null) return { route, params };
  }
  return null;
}`;
const split = unpreparedMatcher + unpreparedTable + unpreparedSelector;
const flat = matcher + flatTable + flatSelector;
const code = {
  inputs: { baseline: baselineMatcher + baselineTable + baselineSelector, candidate: split },
  segments: { baseline: split, candidate: flat },
  indexed: { baseline: flat, candidate: matcher + table + selector },
}[baselineKind];
if (aa) code.candidate = code.baseline;
const factories = Object.fromEntries(
  Object.entries(code).map(([arm, code]) => [
    arm,
    new Function(
      "pageRoutes",
      "genericPattern",
      code +
        `;
      if (genericPattern === undefined) return matchPageRoute;
      return pathname => {
        const params = matchRuntimePathPattern(genericPattern, pathname);
        return params === null ? null : { route: pageRoutes[0], params };
      };`,
    ),
  ]),
);
const routes = (patterns) => patterns.map((pattern, id) => ({ pattern, id }));
const dynamic100 = routes(Array.from({ length: 100 }, (_, i) => `/route${i}/[id]`));
const scenarios = {
  staticHit: { routes: routes(["/", "/about"]), paths: ["/", "/about/"] },
  staticMiss: { routes: routes(["/", "/about"]), paths: ["/missing", "/missing/child"] },
  singleDynamic: { routes: routes(["/users/[id]"]), paths: ["/users/a%252Fb", "/users/%ZZ"] },
  late100: { routes: dynamic100, paths: ["/route99/a%252Fb", "/route98/value"] },
  miss100: { routes: dynamic100, paths: ["/missing/value", "/missing/other"] },
  malformedMiss100: { routes: dynamic100, paths: ["/missing/%ZZ", "/missing/%E0%A4"] },
  catchAll: {
    routes: routes(["/docs/:a*/x/:b*/end", "/docs/[[...slug]]"]),
    paths: ["/docs/a%2Fb/x/c/end", "/docs/a/b/missing"],
  },
  genericControl: {
    routes: routes(["/users/[id]"]),
    paths: ["/users/a%252Fb", "/users/value"],
    genericPattern: "/users/[id]",
  },
};
if (baselineKind !== "inputs") {
  scenarios.singleDynamicValid = {
    routes: routes(["/users/[id]"]),
    paths: ["/users/a%252Fb", "/users/value"],
  };
  scenarios.early100 = { routes: dynamic100, paths: ["/route0/value", "/route1/value"] };
  scenarios.lengthMiss100 = { routes: dynamic100, paths: ["/route99", "/route99/one/two"] };
}
if (baselineKind === "indexed") {
  scenarios.shared100 = {
    routes: routes(Array.from({ length: 100 }, (_, i) => `/shared/route${i}/[id]`)),
    paths: ["/shared/route99/value", "/shared/missing/value"],
  };
  scenarios.interleaved = {
    routes: routes([
      "/[group]/first",
      "/docs/[id]/end",
      "/:group/last",
      "/docs/[id]",
      "/docs/[[...parts]]",
    ]),
    paths: ["/docs/last", "/%64ocs/value", "/docs/a%2Fb/c", "/%ZZ/first"],
  };
}
const scenarioName = process.env.FARM_PAGE_ROUTE_SCENARIO;
assert.ok(scenarioName === undefined || Object.hasOwn(scenarios, scenarioName), "Unknown scenario");
const selectedScenarios = scenarioName ? { [scenarioName]: scenarios[scenarioName] } : scenarios;
const count = (name, fallback) => {
  const value = process.env[name] === undefined ? fallback : Number(process.env[name]);
  assert.ok(Number.isSafeInteger(value) && value > 0, `${name} must be a positive integer`);
  return value;
};
const signature = (result) =>
  result && {
    route: result.route,
    params: result.params,
    captures: Object.getOwnPropertySymbols(result.params).map((key) => [
      key.description,
      Object.getOwnPropertyDescriptor(result.params, key),
    ]),
  };
const warmups = count("FARM_PAGE_ROUTE_WARMUPS", 1000),
  iterations = count("FARM_PAGE_ROUTE_ITERATIONS", 10000);
const arm = process.argv[2];
const heapTables = 256;
function retainedBytes(create, { routes, paths, genericPattern }) {
  for (let i = 0; i < 20; i++) create(routes, genericPattern);
  const keep = Array.from({ length: heapTables });
  global.gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < heapTables; i++) keep[i] = create(routes, genericPattern);
  global.gc();
  const bytes = process.memoryUsage().heapUsed - before;
  // Keep every selector live through GC without populating lazy tables before sampling.
  const expected = signature(factories.baseline(routes, genericPattern)(paths[0]));
  for (const select of keep) assert.deepEqual(signature(select(paths[0])), expected);
  return bytes / heapTables;
}
if (process.argv[3] === "heap") {
  const results = {};
  for (const [name, scenario] of Object.entries(selectedScenarios)) {
    results[name] = retainedBytes(factories[arm], scenario);
  }
  console.log(JSON.stringify(results));
} else if (arm === "baseline" || arm === "candidate") {
  const results = {};
  for (const [name, { routes, paths, genericPattern }] of Object.entries(selectedScenarios)) {
    assert.equal(iterations % paths.length, 0, "Iterations must cover complete path cycles");
    const before = factories.baseline(routes, genericPattern),
      after = factories.candidate(routes, genericPattern);
    for (const pathname of paths) {
      assert.deepEqual(signature(after(pathname)), signature(before(pathname)));
      if (before(pathname)) assert.equal(after(pathname).route, before(pathname).route);
    }
    const expected =
      (iterations / paths.length) *
      paths.reduce((sum, pathname) => sum + (before(pathname)?.route.id ?? -1), 0);
    const select = arm === "baseline" ? before : after;
    for (let i = 0; i < warmups; i++) select(paths[i % paths.length]);
    let checksum = 0;
    const threadCpu = process.threadCpuUsage?.();
    const cpu = process.cpuUsage(),
      begin = performance.now();
    for (let i = 0; i < iterations; i++)
      checksum += select(paths[i % paths.length])?.route.id ?? -1;
    const wall = performance.now() - begin,
      used = process.cpuUsage(cpu);
    const threadUsed = threadCpu && process.threadCpuUsage(threadCpu);
    assert.equal(checksum, expected);
    for (let i = 0; i < 20; i++) factories[arm](routes, genericPattern);
    const setupCpu = process.cpuUsage(),
      setupBegin = performance.now();
    let fresh;
    for (let i = 0; i < 100; i++) fresh = factories[arm](routes, genericPattern);
    const setupWall = performance.now() - setupBegin,
      setupUsed = process.cpuUsage(setupCpu);
    assert.deepEqual(signature(fresh(paths[0])), signature(before(paths[0])));
    results[name] = {
      wallMsPerLookup: wall / iterations,
      cpuMsPerLookup: (used.user + used.system) / 1000 / iterations,
      ...(threadUsed && {
        threadCpuMsPerLookup: (threadUsed.user + threadUsed.system) / 1000 / iterations,
      }),
      wallMsPerSetup: setupWall / 100,
      cpuMsPerSetup: (setupUsed.user + setupUsed.system) / 1000 / 100,
    };
  }
  console.log(JSON.stringify(results));
} else {
  const require = createRequire(new URL("../../packages/farm/package.json", import.meta.url));
  const { transformSync } = require("esbuild");
  const helperBytes = Object.fromEntries(
    Object.entries(code).map(([arm, code]) => {
      const compact = transformSync(
        `export function create(pageRoutes) { ${code}; return matchPageRoute; }`,
        { format: "esm", minify: true },
      ).code;
      return [arm, { minified: Buffer.byteLength(compact), gzip: gzipSync(compact).length }];
    }),
  );
  const loadBefore = os.loadavg(),
    pairs = [];
  function run(name, heap = false) {
    const script = fileURLToPath(import.meta.url);
    const child = spawnSync(
      process.execPath,
      heap ? ["--expose-gc", script, name, "heap"] : [script, name],
      {
        encoding: "utf8",
      },
    );
    if (child.status !== 0) throw new Error(child.stderr || child.stdout);
    return JSON.parse(child.stdout);
  }
  for (let i = 0; i < 7; i++) {
    const pair = {};
    for (const name of i % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"]) {
      pair[name] = run(name);
      if (baselineKind === "indexed") {
        for (const [scenario, bytes] of Object.entries(run(name, true))) {
          pair[name][scenario].retainedBytesPerTable = bytes;
        }
      }
    }
    pairs.push(pair);
  }
  const summarize = (quantile) =>
    Object.fromEntries(
      Object.keys(selectedScenarios).map((scenario) => [
        scenario,
        Object.fromEntries(
          ["baseline", "candidate"].map((arm) => [
            arm,
            Object.fromEntries(
              Object.keys(pairs[0][arm][scenario]).map((metric) => [
                metric,
                pairs.map((pair) => pair[arm][scenario][metric]).sort((a, b) => a - b)[
                  Math.ceil(quantile * pairs.length) - 1
                ],
              ]),
            ),
          ]),
        ),
      ]),
    );
  const comparison = aa
    ? "A/A control using the baseline in both arms."
    : {
        inputs: "Split/decode preparation with fixed-length preparation disabled in both arms.",
        segments: "Fixed-length preparation versus the split-segment matcher, both flat.",
        indexed: "Emitted prefix index versus the prepared flat selector.",
      }[baselineKind];
  console.log(
    JSON.stringify(
      {
        revision: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: root,
          encoding: "utf8",
        }).trim(),
        baselineRuntimeHash: createHash("sha256").update(code.baseline).digest("hex"),
        generatedRuntimeHash: createHash("sha256").update(code.candidate).digest("hex"),
        runnerHash: createHash("sha256")
          .update(readFileSync(fileURLToPath(import.meta.url)))
          .digest("hex"),
        node: process.version,
        platform: process.platform,
        cpu: os.cpus()[0]?.model,
        loadBefore,
        loadAfter: os.loadavg(),
        scenarios: Object.keys(selectedScenarios),
        baselineKind,
        aa,
        warmups,
        iterations,
        methodology: `Seven alternating fresh-process pairs. ${warmups} warmups and ${iterations} lookups per arm/scenario. ${comparison} Route identity, params and hidden capture descriptors checked outside timing. Setup (100 creations after 20 warmups) measured separately. Summary and p95 are the median and nearest-rank p95 across seven process means per arm. Selector only.`,
        ...(baselineKind === "indexed" && { heapTables }),
        helperBytes,
        summary: summarize(0.5),
        p95: summarize(0.95),
        pairs,
      },
      null,
      2,
    ),
  );
}
