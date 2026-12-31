#!/usr/bin/env node

// `pnpm build`: builds every package in packages/.
//
// Most packages build with plain tsc. A tsc of its own for each parses the same type definitions
// every time (Node.js, the DOM, core and whatever core's types import), and that is most of its
// work. One `tsc --build` over all of them reads those once and writes the same files.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

const CORE = "@farm.js/core";
/** The build script of the packages that can share a compiler. Any other script runs through pnpm. */
const TSC_BUILD = `node -e "require('node:fs').rmSync('dist', { recursive: true, force: true })" && tsc`;

function readPackages() {
  const directory = path.join(root, "packages");
  return fs.readdirSync(directory).flatMap((name) => {
    const manifest = path.join(directory, name, "package.json");
    if (!fs.existsSync(manifest)) return [];
    const { name: id, scripts = {}, ...rest } = JSON.parse(fs.readFileSync(manifest, "utf8"));
    if (!scripts.build) return [];
    const dependencies = Object.keys({
      ...rest.dependencies,
      ...rest.devDependencies,
      ...rest.optionalDependencies,
    });
    return [{ name: id, dir: `packages/${name}`, scripts, dependencies }];
  });
}

/**
 * Splits the packages into steps, so that each is built after the packages it depends on:
 * `first` is core and what core needs, then `shared` (one compiler, in this order) runs next to
 * `alongside`, and `last` holds the packages that need a shared one but cannot join them.
 */
function planBuild(packages, targets) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  /** The package after everything it needs, directly or not. */
  const collect = (name, found = new Set(), visiting = new Set()) => {
    const pkg = byName.get(name);
    if (!pkg || visiting.has(name)) return found;
    visiting.add(name);
    for (const dependency of pkg.dependencies) collect(dependency, found, visiting);
    return found.add(name);
  };
  const needs = (name) => [...collect(name)].filter((other) => other !== name);

  const first = byName.has(CORE) ? collect(CORE) : new Set();
  if (targets) {
    const selected = new Set(first);
    for (const name of targets) collect(name, selected);
    packages = packages.filter((pkg) => selected.has(pkg.name));
  }
  const isShared = ({ name, scripts }) =>
    !first.has(name) && scripts.build === TSC_BUILD && !scripts.prebuild && !scripts.postbuild;
  const canShare = new Set(packages.filter(isShared).map((pkg) => pkg.name));
  const shared = new Set();
  for (const name of canShare) {
    const all = [...collect(name)];
    if (all.every((other) => first.has(other) || canShare.has(other))) {
      for (const other of all) if (!first.has(other)) shared.add(other);
    }
  }

  const rest = packages.map((pkg) => pkg.name).filter((n) => !first.has(n) && !shared.has(n));
  const isLast = (name) => needs(name).some((other) => shared.has(other));
  const toPackages = (names) => [...names].map((name) => byName.get(name));
  return {
    first: toPackages(first),
    shared: toPackages(shared),
    alongside: toPackages(rest.filter((name) => !isLast(name))),
    last: toPackages(rest.filter(isLast)),
  };
}

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("close", (status) => resolve(status === 0));
  });
}

/** pnpm orders the packages by their dependencies and builds up to four at a time. */
function buildWithPnpm(packages) {
  if (packages.length === 0) return true;
  const filters = packages.flatMap((pkg) => ["--filter", pkg.name]);
  return run("pnpm", ["-r", ...filters, "build"], { shell: true });
}

function buildWithSharedCompiler(packages) {
  if (packages.length === 0) return true;
  for (const pkg of packages) {
    fs.rmSync(path.join(root, pkg.dir, "dist"), { recursive: true, force: true });
  }
  console.log(`Building ${packages.length} packages with one TypeScript compiler`);
  const tsc = require.resolve("typescript/bin/tsc", { paths: [root] });
  const directories = packages.map((pkg) => pkg.dir);
  return run(process.execPath, [tsc, "--build", "--force", ...directories]);
}

// Shard 3 checks all public packages and runs the cross-renderer fixture.
// Use the same workspace selection for the install and the build.
function selectBuildProjects(projects, shard) {
  if (!shard || shard.count < 3 || shard.index === 3) return;
  const { selectShard } = require("./test-packages.js");
  const selected = new Set(selectShard(projects, shard).map((suite) => suite.dir));
  return projects.filter((project) => selected.has(project.dir));
}

// Core fixtures link these packages into temporary apps, outside the dependency
// graph in core's own manifest.
function testBuildTargets(projects, shard) {
  const selected = selectBuildProjects(projects, shard);
  if (!selected) return;
  const targets = new Set([
    "@farm.js/auth",
    "@farm.js/auth0",
    "@farm.js/cli",
    // Core imports these forwarding modules from farm-integrations/src.
    // Only their providers need built entries, not every integration.
    "@farm.js/ai",
    "@farm.js/autumn",
    "@farm.js/better-auth",
    "@farm.js/email",
    "@farm.js/jobs",
    "@farm.js/polar",
    "@farm.js/stripe",
    "@farm.js/mcp",
    "@farm.js/mobile",
    "@farm.js/otel",
    "@farm.js/plugin",
    "@farm.js/ui",
  ]);
  for (const project of selected) {
    targets.add(project.name);
    // Docs and nested examples have tests but are not themselves package builds.
    const pkg = JSON.parse(fs.readFileSync(path.join(project.dir, "package.json"), "utf8"));
    for (const name of Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.optionalDependencies,
      ...pkg.peerDependencies,
    }))
      targets.add(name);
  }
  return targets;
}

async function main() {
  const { parseOptions, selectCompatible, collectTestableProjects } = require("./test-packages.js");
  const { shard } = parseOptions(process.argv.slice(2));
  const targets = shard && testBuildTargets(selectCompatible(collectTestableProjects()), shard);
  const { first, shared, alongside, last } = planBuild(readPackages(), targets);
  const succeeded =
    (await buildWithPnpm(first)) &&
    (await Promise.all([buildWithSharedCompiler(shared), buildWithPnpm(alongside)])).every(
      Boolean,
    ) &&
    (await buildWithPnpm(last));
  if (!succeeded) {
    console.error("\nPackage build failed. The errors are above.");
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { TSC_BUILD, planBuild, readPackages, run, selectBuildProjects, testBuildTargets };
