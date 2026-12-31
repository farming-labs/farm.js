const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { TSC_BUILD, planBuild, readPackages } = require("./build-packages.js");
const { planTypeChecks } = require("./type-check-packages.js");
const { listWorkspaceProjectDirs } = require("./test-packages.js");

const root = path.resolve(__dirname, "..");
const names = (packages) => packages.map((pkg) => pkg.name);
const pkg = (name, build, dependencies = [], scripts = {}) => ({
  name,
  dir: `packages/${name}`,
  scripts: { build, ...scripts },
  dependencies,
});

/** Fails unless each package comes after the packages it depends on. */
function assertOrder(plan) {
  const all = new Set(names(Object.values(plan).flat()));
  // pnpm orders the packages of its own steps, so only what an earlier step built counts there.
  const built = new Set();
  const step = (packages, ordered) => {
    const own = new Set(names(packages));
    for (const { name, dependencies } of packages) {
      for (const dependency of dependencies.filter((other) => all.has(other))) {
        const ready = built.has(dependency) || (!ordered && own.has(dependency));
        assert.ok(ready, `${name} is built before ${dependency}`);
      }
      if (ordered) built.add(name);
    }
  };
  step(plan.first, false);
  names(plan.first).forEach((name) => built.add(name));
  // These two run at the same time, so neither may count on the other.
  step(plan.alongside, false);
  step(plan.shared, true);
  names(plan.alongside).forEach((name) => built.add(name));
  step(plan.last, false);
}

test("builds every package once, after what it depends on", () => {
  const packages = readPackages();
  const plan = planBuild(packages);
  assert.deepEqual(names(Object.values(plan).flat()).sort(), names(packages).sort());
  assert.ok(plan.shared.length > 40, `only ${plan.shared.length} packages share a compiler`);
  assertOrder(plan);
});

test("the packages that share a compiler would use the same one alone", () => {
  // The shared build runs the root's TypeScript, so a package on another version must not join it.
  const { typescript } = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ).devDependencies;
  for (const { dir } of planBuild(readPackages()).shared) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, dir, "package.json"), "utf8"));
    const own = manifest.devDependencies?.typescript ?? manifest.dependencies?.typescript;
    assert.ok(own === undefined || own === typescript, `${dir} uses TypeScript ${own}`);
  }
});

test("keeps a package out of the shared compiler when it needs another build", () => {
  const plan = planBuild([
    pkg("tests", TSC_BUILD),
    pkg("@farm.js/core", "tsup", ["tests"]),
    pkg("plain", TSC_BUILD, ["@farm.js/core"]),
    pkg("on-plain", TSC_BUILD, ["plain"]),
    pkg("bundled", "tsup", ["@farm.js/core"]),
    pkg("on-bundled", TSC_BUILD, ["bundled"]),
    pkg("bundles-plain", "tsup", ["on-plain"]),
    pkg("hooked", TSC_BUILD, [], { postbuild: "node copy.js" }),
  ]);
  assert.deepEqual(names(plan.first), ["tests", "@farm.js/core"]);
  assert.deepEqual(names(plan.shared), ["plain", "on-plain"]);
  assert.deepEqual(names(plan.alongside), ["bundled", "on-bundled", "hooked"]);
  assert.deepEqual(names(plan.last), ["bundles-plain"]);
  assertOrder(plan);
});

test("CI type checks each workspace project once and preserves custom scripts", () => {
  const dirs = listWorkspaceProjectDirs();
  const { packages, apps, custom } = planTypeChecks(dirs);
  assert.ok(packages.includes(path.join(root, "packages/farm-react")));
  assert.ok(apps.includes(path.join(root, "examples/server-components")));
  const shared = [...packages, ...apps];
  const manifests = dirs.map((dir) => require(path.join(dir, "package.json")));
  const expected = manifests
    .filter((project) => project.scripts?.["type-check"])
    .map((project) => project.name);
  const batched = shared.map((dir) => require(path.join(dir, "package.json")).name);
  assert.deepEqual([...batched, ...custom].sort(), expected.sort());
  assert.ok(batched.includes("@farm.js/react"));
  assert.ok(batched.includes("farm-server-components-example"));
  assert.ok(custom.includes("@farm.js/core"));
  assert.ok(custom.includes("@farm.js/svelte"));
  assert.ok(custom.includes("farm-example-stripe-prisma-integration"));
});

test("example workers build every project once and serialize shared Prisma clients", async () => {
  const { buildExamples } = require("./build-examples.js");
  const projects = ["first", "second", "third", "fourth", "fifth"].map((dir, index) => ({
    dir,
    prisma: index < 2,
  }));
  let active = 0;
  let peak = 0;
  let generators = 0;
  const built = [];
  await buildExamples(projects, 2, async (example) => {
    built.push(example.dir);
    peak = Math.max(peak, ++active);
    if (example.prisma) assert.equal(++generators, 1);
    await new Promise((resolve) => setImmediate(resolve));
    if (example.prisma) generators--;
    active--;
    return true;
  });
  assert.equal(peak, 2);
  assert.deepEqual(built.sort(), projects.map((example) => example.dir).sort());
  await assert.rejects(
    buildExamples(projects, 2, async ({ dir }) => dir !== "second"),
    /second/,
  );
});

test("a test shard builds its dependencies once and leaves unrelated builds to the full shard", () => {
  const packages = [
    pkg("harness", TSC_BUILD),
    pkg("@farm.js/core", "tsup", ["harness"]),
    pkg("library", TSC_BUILD, ["@farm.js/core"]),
    pkg("adapter", "tsup", ["library"]),
    pkg("unrelated", "tsup"),
  ];
  const plan = planBuild(packages, new Set(["adapter"]));
  assert.deepEqual(names(Object.values(plan).flat()).sort(), [
    "@farm.js/core",
    "adapter",
    "harness",
    "library",
  ]);
  assertOrder(plan);
  assert.deepEqual(names(Object.values(planBuild(packages)).flat()).sort(), names(packages).sort());
});

test("core fixtures build the providers behind source re-exports without the entire catalog", () => {
  const { testBuildTargets } = require("./build-packages.js");
  const plan = planBuild(readPackages(), testBuildTargets([], { index: 1, count: 3 }));
  const built = new Set(names(Object.values(plan).flat()));
  for (const name of ["ai", "auth0", "autumn", "better-auth", "email", "jobs", "polar", "stripe"]) {
    assert.ok(built.has(`@farm.js/${name}`), name);
  }
  assert.ok(!built.has("@farm.js/integrations"));
  // The production not-found fixture runs on the full build.
  for (const name of ["preact", "svelte", "vue"]) assert.ok(!built.has(`@farm.js/${name}`));
});

test("each CI leg includes a full build and every shard builds its own suites and fixture dependencies", () => {
  const { testBuildTargets } = require("./build-packages.js");
  const { collectTestableProjects, selectShard } = require("./test-packages.js");
  const projects = collectTestableProjects();
  const packages = readPackages();
  const namesWithBuild = new Set(names(packages));
  for (const count of [3, 4, 5]) {
    for (let index = 1; index <= count; index++) {
      const shard = { index, count };
      const plan = planBuild(packages, testBuildTargets(projects, shard));
      const built = new Set(names(Object.values(plan).flat()));
      assertOrder(plan);
      if (index === 3) assert.deepEqual(built, namesWithBuild);
      else assert.ok(built.size < namesWithBuild.size);
      const tested = new Set(selectShard(projects, shard).map((suite) => suite.dir));
      for (const { dir, name } of projects) {
        if (tested.has(dir) && namesWithBuild.has(name)) assert.ok(built.has(name), name);
      }
      for (const name of [
        "jobs",
        "renderer-tests",
        "native",
        "plugin",
        "mcp",
        "otel",
        ...(index === 3 ? ["preact", "svelte", "vue"] : []),
      ]) {
        assert.ok(built.has(`@farm.js/${name}`), name);
      }
    }
  }
});
