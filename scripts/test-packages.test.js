const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { parse } = require("yaml");

const {
  collectTestableProjects,
  listWorkspaceProjectDirs,
  parseOptions,
  runProjectTests,
  selectShard,
} = require("./test-packages");

const root = path.resolve(__dirname, "..");

test("collects workspace projects outside packages/, not only packages/*", () => {
  // This script used to walk packages/ alone, and no workflow ran anything
  // else, so tests under docs/ and examples/ never executed. Five docs test
  // files covering telemetry origin attestation, dashboard session expiry, and
  // waitlist rate limiting read as coverage that did not exist.
  const names = collectTestableProjects().map((project) => project.name);

  assert.ok(names.includes("farmjs-docs"), "docs must be in the test sweep");
  assert.ok(
    names.some((name) => name.includes("stripe-prisma-org")),
    "a nested example project with tests must be in the test sweep",
  );
});

test("finds projects nested more than one level deep", () => {
  // examples/stripe-integrations/prisma-org sits two levels down, so a
  // single-level readdir would miss it.
  const dirs = listWorkspaceProjectDirs();
  const nested = dirs.filter((dir) => {
    const relative = path.relative(root, dir);
    return relative.split(path.sep).length > 2;
  });

  assert.ok(nested.length > 0, "expected at least one nested workspace project");
});

test("never includes the repository root", () => {
  // The root's own test script is what runs this sweep, so including it would
  // recurse forever.
  assert.ok(!listWorkspaceProjectDirs().includes(root));
});

test("every collected project actually declares a test script", () => {
  for (const project of collectTestableProjects()) {
    const pkg = JSON.parse(fs.readFileSync(path.join(project.dir, "package.json"), "utf8"));
    assert.ok(pkg.scripts?.test, `${project.name} should declare a test script`);
  }
});

test("runs every project after a failing one and returns each failure", async (t) => {
  // The sweep used to exit at the first failing project. When @farm.js/core failed, the 52
  // projects that sort after it never ran in CI, so their regressions stayed hidden until core
  // was fixed. A test process killed by a signal has a null status and counts as failed.
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const ran = [];
  const failed = await runProjectTests(
    ["a", "b", "c", "d"].map((name) => ({ name, dir: name })),
    async (project) => {
      ran.push(project.name);
      const statuses = { b: 1, d: null };
      return { status: project.name in statuses ? statuses[project.name] : 0 };
    },
  );

  assert.deepEqual(ran, ["a", "b", "c", "d"]);
  assert.deepEqual(failed, ["b", "d"]);
});

const splitSuites = ["@farm.js/core", "@farm.js/react test:unit"];

test("the shards run every suite once and split only the longest by file", () => {
  const projects = collectTestableProjects();
  for (const count of [1, 2, 3, 4, 5]) {
    const shards = Array.from({ length: count }, (_, index) =>
      selectShard(projects, { index: index + 1, count }),
    );
    const suites = shards.flat();

    for (const [index, shard] of shards.entries()) {
      const parts = shard.filter((suite) => suite.testArgs);
      assert.deepEqual(parts.map((suite) => suite.name).sort(), splitSuites);
      for (const part of parts) {
        assert.deepEqual(part.testArgs, [`--shard=${index + 1}/${count}`], part.name);
      }
    }

    const whole = suites.filter((suite) => !suite.testArgs);
    const names = whole.map((suite) => suite.name);
    assert.equal(new Set(names).size, names.length, "no suite may run in two shards");
    assert.deepEqual(
      [...new Set(suites.map((suite) => suite.dir))].sort(),
      projects.map((project) => project.dir).sort(),
      "every project must run in some shard",
    );

    // A project split into suites still runs each step of its test script.
    for (const project of projects) {
      const scripts = new Set(
        suites.filter((suite) => suite.dir === project.dir).flatMap((suite) => suite.script ?? []),
      );
      if (scripts.size === 0) continue;
      const steps = project.scripts.test.split("&&").map((step) => step.trim());
      assert.deepEqual([...scripts].map((script) => `pnpm run ${script}`).sort(), steps.sort());
    }
  }
});

test("Convex builds with the full workspace React types wherever its tests land", () => {
  const { installArgs } = require("./install-test-packages");
  const convex = { dir: path.join(root, "packages/farm-convex"), name: "@farm.js/convex" };
  const projects = [convex, { dir: path.join(root, "docs"), name: "farmjs-docs" }];
  for (const count of [4, 5]) {
    for (let index = 1; index <= count; index++) {
      const shard = { index, count };
      const suites = selectShard(projects, shard);
      if (suites.some((suite) => suite.dir === convex.dir)) {
        assert.deepEqual(installArgs(projects, shard), ["install", "--frozen-lockfile"]);
      }
    }
  }
});

test("scoped installs include outside fixtures and the apps assigned to each shard", () => {
  const { installArgs } = require("./install-test-packages");
  const projects = collectTestableProjects();
  const fixtures = [
    "farm-rsc-demo",
    "farm-server-components-example",
    "farm-simple-demo",
    "farm-example-mobile",
    "farm-react-compiler-dashboard-example",
    "farm-api-mcp-demo",
  ];
  const { jobs } = parse(fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8"));
  const step = jobs.test.steps.find((step) => step.name === "Install dependencies");
  assert.equal(
    step.run,
    "node scripts/install-test-packages.js ${{ matrix.test_args }} --shard=${{ matrix.shard }}",
  );

  for (const { shard: label, test_args: options } of jobs.test.strategy.matrix.include) {
    const { shard } = parseOptions([`--shard=${label}`]);
    const leg = projects.filter(
      (p) => p.nodeEngine || !options.includes("--only-with-node-engine"),
    );
    const args = installArgs(leg, shard);
    const suites = selectShard(leg, shard);
    if (shard.index === 3 || suites.some((suite) => suite.name === "@farm.js/convex")) {
      assert.deepEqual(args, ["install", "--frozen-lockfile"]);
      continue;
    }
    assert.deepEqual(args.slice(-2), ["install", "--frozen-lockfile"]);
    assert.ok(args.includes("--config.dedupe-peer-dependents=false"));
    assert.ok(args.includes("--filter=."));
    assert.ok(args.includes("--filter=./packages/*"));
    for (const name of fixtures) assert.ok(args.includes(`--filter=${name}...`), name);
    for (const { dir } of suites) {
      if (dir.startsWith(path.join(root, "packages") + path.sep)) continue;
      const { name } = projects.find((project) => project.dir === dir);
      assert.ok(args.includes(`--filter=${name}...`), name);
    }
  }
});

test("the install follows outside apps between shards and rejects shell syntax", () => {
  const { installArgs } = require("./install-test-packages");
  const docs = { dir: path.join(root, "docs"), name: "farmjs-docs" };
  const shard = { index: 1, count: 4 };
  for (const full of [undefined, { index: 1, count: 2 }, { index: 3, count: 5 }]) {
    assert.deepEqual(installArgs([docs], full), ["install", "--frozen-lockfile"]);
  }
  const args = installArgs([docs], shard);
  assert.ok(args.includes("--filter=farmjs-docs..."));
  assert.ok(args.includes("--filter=farm-example-agent..."));
  const other = installArgs([docs], { ...shard, index: 2 });
  assert.ok(!other.includes("--filter=farmjs-docs..."));
  assert.ok(!other.includes("--filter=farm-example-agent..."));
  assert.throws(() => installArgs([{ ...docs, name: "invalid&name" }], shard), /Invalid workspace/);
});

test("the shard with a full build and script tests takes fewer equal-sized suites", () => {
  const projects = Array.from({ length: 60 }, (_, i) => ({ name: `package-${i}` }));
  for (const count of [3, 4, 5]) {
    const sizes = Array.from(
      { length: count },
      (_, i) => selectShard(projects, { index: i + 1, count }).length,
    );
    assert.equal(
      sizes.reduce((sum, size) => sum + size),
      projects.length,
    );
    assert.ok(sizes.every((size, i) => i === 2 || size > sizes[2]));
  }
});

test("the scripts of the split suites take --shard as their only Vitest run", () => {
  // --shard is appended to the script, so a second step would run whole in every shard.
  const projects = collectTestableProjects();
  for (const suite of splitSuites) {
    const [name, script = "test"] = suite.split(" ");
    const { scripts } = projects.find((project) => project.name === name);
    assert.match(scripts[script], /^vitest run( --config \S+)?$/, suite);
  }
});

test("rejects a shard or job count that would skip or repeat suites", () => {
  assert.deepEqual(parseOptions(["--skip-incompatible", "--shard=2/3", "--jobs=2"]), {
    jobs: 2,
    shard: { index: 2, count: 3 },
  });
  for (const arg of ["--shard", "--shard=0/3", "--shard=4/3", "--shard=1", "--shard=1/3/5"]) {
    assert.throws(() => parseOptions([arg]), /Invalid --shard/, arg);
  }
  assert.throws(() => parseOptions(["--jobs=0"]), /Invalid --jobs/);
});

test("a shard that fails returns its failures, and so exits with an error", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const projects = ["a", "b", "c", "d"].map((name) => ({ name, dir: name }));
  const run = (index) =>
    runProjectTests(projects, async ({ name }) => ({ status: name === "b" ? 1 : 0 }), {
      shard: { index, count: 2 },
    });

  assert.deepEqual([await run(1), await run(2)].flat(), ["b"]);
});

test("--jobs runs only short suites that build nothing side by side", async (t) => {
  t.mock.method(console, "log", () => {});
  let active = 0;
  const alone = [];
  const together = [];
  const suites = {
    "short-a": "vitest run",
    "short-b": "node --experimental-strip-types --test test/*.test.ts",
    "short-c": "vitest run && vitest run --config vitest.client.config.ts",
    builds: "tsdown && node --test test/*.test.mjs",
    "@farm.js/cli": "vitest run",
  };
  await runProjectTests(
    Object.entries(suites).map(([name, script]) => ({
      name,
      dir: name,
      scripts: { test: script },
    })),
    async ({ name }, { buffer }) => {
      active++;
      (buffer ? together : alone).push(name);
      if (!buffer) assert.equal(active, 1, `${name} must run alone`);
      assert.ok(active <= 2);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return { status: 0, output: "" };
    },
    { jobs: 2 },
  );

  assert.deepEqual(alone, ["builds", "@farm.js/cli"]);
  assert.deepEqual(together, ["short-a", "short-b", "short-c"]);
});

test("CI runs every shard of each Test leg", () => {
  // A missing shard would leave its suites unrun while every job stays green.
  const workflow = parse(fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8"));
  const { include } = workflow.jobs.test.strategy.matrix;
  const legs = Map.groupBy(include, (job) => `${job.os} ${job["node-version"]}`);
  assert.equal(legs.size, 3);

  for (const [leg, jobs] of legs) {
    assert.deepEqual(
      jobs.map((job) => job.shard),
      jobs.map((_, index) => `${index + 1}/${jobs.length}`),
      `${leg} must list shards 1/N to N/N`,
    );
    assert.equal(new Set(jobs.map((job) => job.test_args)).size, 1, `${leg} must share test_args`);
  }

  const generated = workflow.jobs.test.steps.find(
    (step) => step.name === "Check committed generated types",
  );
  assert.equal(generated.if, "matrix.node-version == '22.13' && startsWith(matrix.shard, '3/')");
  const scriptTests = workflow.jobs.test.steps.find((step) => step.name === "Run script tests");
  assert.equal(scriptTests.if, "startsWith(matrix.shard, '3/')");
  for (const jobs of legs.values()) {
    assert.equal(jobs.filter((job) => job.shard.startsWith("3/")).length, 1);
  }

  const run = workflow.jobs.test.steps.find((step) => step.name === "Run tests");
  const build = workflow.jobs.test.steps.find((step) => step.name === "Build packages");
  for (const step of [build, run]) {
    assert.ok(step.run.includes("${{ matrix.test_args }} --shard=${{ matrix.shard }}"));
  }
});

test("CI leaves enough runners for every test shard to start together", () => {
  const { jobs } = parse(fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8"));
  const legs = Map.groupBy(jobs.test.strategy.matrix.include, (job) => job.os);
  assert.equal(legs.get("windows-latest").length, 5);
  // The input check releases the matrix while the initial lint job can still be running.
  const ready = Object.entries(jobs).filter(
    ([id, job]) =>
      id !== "app-scale-benchmark" && id !== "inputs" && (!job.needs || job.needs === "inputs"),
  );
  assert.ok(
    ready.some(([, job]) => job === jobs.test),
    "the test matrix starts after the input check",
  );
  const count = ready.reduce((total, [, job]) => {
    const matrix = job.strategy?.matrix;
    if (!matrix) return total + 1;
    return (
      total +
      (matrix.include?.length ?? Object.values(matrix).reduce((n, axis) => n * axis.length, 1))
    );
  }, 0);
  assert.ok(count <= 20, `${count} jobs compete for 20 runners`);
});
