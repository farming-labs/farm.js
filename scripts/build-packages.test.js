const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { TSC_BUILD, planBuild, readPackages } = require("./build-packages.js");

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
