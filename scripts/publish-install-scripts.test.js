const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { parse } = require("yaml");

const workflow = path.resolve(__dirname, "../.github/workflows/publish.yml");
const { jobs } = parse(fs.readFileSync(workflow, "utf8"));

test("npm publishing skips install scripts in jobs with id-token: write", () => {
  const installs = Object.values(jobs)
    .filter((job) => job.permissions?.["id-token"] === "write")
    .flatMap((job) => job.steps)
    .flatMap(({ run = "" }) => run.split("\n"))
    .flatMap((line) => line.split("#", 1)[0].split(/[;&|]/))
    .filter((command) => /^\s*pnpm\s+install(?:\s|$)/.test(command));

  assert.ok(installs.length > 0, "Expected a pnpm install step in the npm publishing job");
  for (const install of installs) {
    const args = install.trim().split(/\s+/);
    assert.ok(args.includes("--frozen-lockfile"), `Missing --frozen-lockfile in ${install}`);
    assert.ok(args.includes("--ignore-scripts"), `Missing --ignore-scripts in ${install}`);
  }
});

test("a Mini release cannot start the shared publish job", () => {
  assert.equal(jobs.publish.if, "${{ !inputs.mini_version }}");
  const mini = jobs["publish-mini"];
  assert.equal(mini.if, "github.event_name == 'workflow_dispatch' && inputs.mini_version != ''");
  assert.equal(mini.permissions["id-token"], "write");
  assert.equal(mini.env.MINI_VERSION, "${{ inputs.mini_version }}");
  assert.equal(mini.env.RELEASE_TAG, "${{ inputs.tag }}");
  const commands = mini.steps.map((step) => step.run).join("\n");
  assert.doesNotMatch(commands, /node scripts\/publish-beta\.js|dist-tags:promote-betas/);
  assert.match(commands, /npm publish .*--access public --tag beta/);
});

test("only the requested Mini beta on main can pass the publish guard", (t) => {
  const { version } = require("../packages/farm-mini/package.json");
  const guard = jobs["publish-mini"].steps.find((step) => step.name === "Check the Mini beta");
  assert.equal(guard.shell, "node {0}");
  const root = path.resolve(__dirname, "..");
  const check = (input, ref = "refs/heads/main", tag = "", cwd = root) =>
    spawnSync(process.execPath, ["-e", guard.run], {
      cwd,
      env: { ...process.env, MINI_VERSION: input, GITHUB_REF: ref, RELEASE_TAG: tag },
      encoding: "utf8",
    });
  const valid = check(version);
  assert.equal(valid.status, 0, valid.stderr || valid.stdout);
  for (const args of [
    [version, "refs/heads/feature"],
    [version, "refs/tags/main"],
    [version, "refs/heads/main", "v0.2.9"],
    ["0.0.0-beta.999"],
    ["latest"],
    [""],
  ]) {
    assert.equal(check(...args).status, 1, JSON.stringify(args));
  }

  // These ask for the version in the manifest, so only its name or format can be wrong.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "farm-mini-guard-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const manifest = path.join(cwd, "packages/farm-mini/package.json");
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  for (const [name, requested, status] of [
    ["@farm.js/mini", "0.1.0-beta.2", 0],
    ["@farm.js/core", "0.1.0-beta.2", 1],
    ["@farm.js/mini", "0.1.0", 1],
    ["@farm.js/mini", "0.1.0-rc.1", 1],
  ]) {
    fs.writeFileSync(manifest, JSON.stringify({ name, version: requested }));
    const result = check(requested, undefined, undefined, cwd);
    assert.equal(result.status, status, `${name}@${requested}\n${result.stderr}`);
  }
});
