#!/usr/bin/env node
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

// The suites that take minutes. Every shard runs part of each with Vitest's own --shard: a whole one
// makes its shard the slowest of the leg. Core's vitest.config.ts decides which files a shard gets.
const SPLIT_BY_FILE = new Set(["@farm.js/core", "@farm.js/react test:unit"]);

// Seconds each suite over 5s takes on a CI runner. They balance the shards and keep these suites
// from running next to another one. An outdated number makes a shard slower, it never skips a suite.
const SUITE_SECONDS = {
  "@farm.js/plugin": 65,
  "@farm.js/cli": 50,
  "@farm.js/react test:stress": 50,
  "@farm.js/mobile": 15,
  "@farm.js/create-app": 12,
  "@farm.js/agent": 10,
  "@farm.js/auth": 9,
  "@farm.js/email": 9,
  "@farm.js/svelte": 9,
  "farmjs-docs": 9,
  "@farm.js/preview-tunnel": 8,
  "@farm.js/preact": 7,
  "@farm.js/mcp": 6,
};
const DEFAULT_SUITE_SECONDS = 3;

const args = new Set(process.argv.slice(2).filter((arg) => arg !== "--"));
const skipIncompatible = args.has("--skip-incompatible");
const onlyWithNodeEngine = args.has("--only-with-node-engine");
const currentNodeVersion = process.versions.node;
const currentNodeMajor = Number(currentNodeVersion.split(".")[0]);

function supportsCurrentNode(range) {
  if (!range) {
    return true;
  }

  const normalized = range.trim();
  if (normalized === "22.x") {
    return currentNodeMajor === 22;
  }

  const minMajorMatch = normalized.match(/^>=\s*(\d+)/);
  if (minMajorMatch) {
    return currentNodeMajor >= Number(minMajorMatch[1]);
  }

  return true;
}

// Every workspace project, not just packages/*. Tests under docs/ and
// examples/ were silently never run: this script only walked packages/, and no
// workflow ran them either, so a regression test placed there read as coverage
// that did not exist. pnpm is the source of truth for what is a workspace
// project, which also handles nested ones such as
// examples/stripe-integrations/prisma-org.
function listWorkspaceProjectDirs() {
  const result = spawnSync("pnpm", ["-r", "list", "--depth", "-1", "--json"], {
    cwd: root,
    env: process.env,
    shell: true,
    encoding: "utf8",
  });

  if (result.status !== 0 || !result.stdout) {
    console.error("\nCould not list workspace projects with pnpm.");
    process.exit(result.status || 1);
  }

  return (
    JSON.parse(result.stdout)
      .map((entry) => entry?.path)
      .filter((dir) => typeof dir === "string" && dir.length > 0)
      .map((dir) => path.resolve(dir))
      // The root project's own test script is what invokes this file.
      .filter((dir) => dir !== root)
      .filter((dir) => fs.existsSync(path.join(dir, "package.json")))
  );
}

function collectTestableProjects() {
  return listWorkspaceProjectDirs()
    .map((packageDir) => {
      const packageJsonPath = path.join(packageDir, "package.json");
      const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));

      return {
        dir: packageDir,
        name: pkg.name,
        nodeEngine: pkg.engines?.node,
        hasTest: Boolean(pkg.scripts?.test),
        scripts: pkg.scripts,
      };
    })
    .filter((pkg) => pkg.hasTest)
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** Reads `--shard=2/3` and `--jobs=2`. A value that would skip or repeat suites is an error. */
function parseOptions(argv) {
  const options = { jobs: 1, shard: undefined };
  for (const arg of argv) {
    const [flag, value = ""] = arg.split("=");
    if (flag === "--shard") {
      const [, index, count] = (value.match(/^([1-9]\d*)\/([1-9]\d*)$/) ?? []).map(Number);
      if (!index || index > count) {
        throw new Error(`Invalid ${arg}. Use --shard=<index>/<count>, for example --shard=2/3.`);
      }
      options.shard = { index, count };
    } else if (flag === "--jobs") {
      if (!/^[1-9]\d*$/.test(value)) throw new Error(`Invalid ${arg}. Use --jobs=<count>.`);
      options.jobs = Number(value);
    }
  }
  return options;
}

/**
 * The suites of a project that can run on different machines: one per step when its test script
 * only chains `pnpm run test:*` scripts, otherwise the whole test script.
 */
function listSuites(project) {
  const steps = (project.scripts?.test ?? "").split("&&").map((step) => step.trim());
  const scripts = steps.map((step) => step.match(/^pnpm run (test:\S+)$/)?.[1]);
  if (!scripts.every(Boolean)) return [project];
  return scripts.map((script) => ({ ...project, script, name: `${project.name} ${script}` }));
}

/** The suites shard `index` of `count` runs. Together the shards run every suite once. */
function selectShard(projects, { index, count }) {
  const seconds = (suite) => SUITE_SECONDS[suite.name] ?? DEFAULT_SUITE_SECONDS;
  const isSplit = (suite) => SPLIT_BY_FILE.has(suite.name);
  const suites = projects.flatMap(listSuites);
  // In Actions run 52913451787 the full build and script tests on shard 3
  // took about 40s more than a scoped build. Include that work in the balance.
  const loads = Array.from({ length: count }, (_, i) => (i === 2 ? 40 : 0));
  const selected = suites
    .filter(isSplit)
    .map((suite) => ({ ...suite, testArgs: [`--shard=${index}/${count}`] }));

  // The longest remaining suite goes to the shard with the least work.
  const whole = suites.filter((suite) => !isSplit(suite));
  whole.sort((a, b) => seconds(b) - seconds(a) || (a.name < b.name ? -1 : 1));
  for (const suite of whole) {
    const target = loads.indexOf(Math.min(...loads));
    loads[target] += seconds(suite);
    if (target === index - 1) selected.push(suite);
  }
  return selected;
}

/**
 * Whether a suite can run next to others. The long ones already use every core, and some of
 * their tests come close to their timeout. Other test scripts first rebuild their package, which
 * empties a dist directory that another suite may be reading.
 */
function canRunInParallel({ name, scripts, testArgs }) {
  if (testArgs || name in SUITE_SECONDS) return false;
  const steps = (scripts?.test ?? "").split("&&").map((step) => step.trim());
  return steps.every((step) => /^(vitest run|node (--\S+ )*--test|echo)\b/.test(step));
}

/** Runs one suite. With `buffer`, its output is returned instead of written as it arrives. */
function runPackageTest(pkg, { buffer = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(
      "pnpm",
      ["--dir", pkg.dir, "run", pkg.script ?? "test", ...(pkg.testArgs ?? [])],
      {
        cwd: root,
        env: process.env,
        shell: true,
        stdio: buffer ? ["ignore", "pipe", "pipe"] : "inherit",
      },
    );
    const output = [];
    child.stdout?.on("data", (chunk) => output.push(chunk));
    child.stderr?.on("data", (chunk) => output.push(chunk));
    child.on("error", (error) => resolve({ status: null, output: `${error}\n` }));
    child.on("close", (status) => resolve({ status, output: Buffer.concat(output).toString() }));
  });
}

/** Drops the projects this run leaves out, or exits when one needs another Node version. */
function selectCompatible(packages) {
  return packages.filter((pkg) => {
    if (onlyWithNodeEngine && !pkg.nodeEngine) return false;
    if (supportsCurrentNode(pkg.nodeEngine)) return true;
    if (!skipIncompatible) {
      console.error(
        `\nPackage ${pkg.name} requires Node ${pkg.nodeEngine}, current Node is ${currentNodeVersion}.`,
      );
      process.exit(1);
    }
    console.log(
      `\n> Skipping ${pkg.name} (requires Node ${pkg.nodeEngine}, current Node is ${currentNodeVersion})`,
    );
    return false;
  });
}

/** Returns the names of the suites whose tests failed. */
async function runProjectTests(
  packages = collectTestableProjects(),
  runTest = runPackageTest,
  { shard, jobs = 1 } = {},
) {
  const compatible = selectCompatible(packages);
  const suites = shard ? selectShard(compatible, shard) : compatible;
  const failed = new Set();

  // Keep going after a failure: stopping here left every project after it untested, so a
  // second regression stayed hidden until the first one was fixed.
  const run = async (pkg, buffer) => {
    if (!buffer) console.log(`\n> Testing ${pkg.name}`);
    const { status, output } = await runTest(pkg, { buffer });
    if (buffer) console.log(`\n> Testing ${pkg.name}\n${output}`);
    if (status !== 0) {
      console.error(`\nPackage tests failed: ${pkg.name}`);
      failed.add(pkg.name);
    }
  };

  const parallel = jobs > 1 ? suites.filter(canRunInParallel) : [];
  for (const pkg of suites) {
    if (!parallel.includes(pkg)) await run(pkg, false);
  }
  const queue = parallel.values();
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (const pkg of queue) await run(pkg, true);
    }),
  );

  const label = shard ? ` in shard ${shard.index}/${shard.count}` : "";
  console.log(
    `\nTested ${suites.length} projects${label}. Skipped ${packages.length - compatible.length} projects.`,
  );
  if (failed.size > 0) {
    console.error(
      `\nTests failed in ${failed.size} of ${suites.length} projects:\n${[...failed].join("\n")}`,
    );
  }
  return suites.map((pkg) => pkg.name).filter((name) => failed.has(name));
}

async function main() {
  const failed = await runProjectTests(undefined, undefined, parseOptions([...args]));
  // Not process.exit(): it can cut off output still being written to a pipe on Windows.
  if (failed.length > 0) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  collectTestableProjects,
  listWorkspaceProjectDirs,
  parseOptions,
  runProjectTests,
  selectCompatible,
  selectShard,
};
