const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const repoRoot = path.resolve(__dirname, "..");

test("workspace scripts use the pnpm binary installed by the caller", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));

  for (const [name, script] of Object.entries(manifest.scripts)) {
    assert.doesNotMatch(script, /\bcorepack\s+pnpm\b/, `${name} invokes Corepack from inside pnpm`);
  }

  const playwrightConfigs = fs
    .readdirSync(repoRoot)
    .filter((file) => /^playwright.*\.config\.ts$/.test(file));
  for (const config of playwrightConfigs) {
    const source = fs.readFileSync(path.join(repoRoot, config), "utf8");
    assert.doesNotMatch(
      source,
      /\bcorepack\s+pnpm\b/,
      `${config} invokes Corepack from a Playwright server command`,
    );
  }
});

test("production sites build the WebMCP runtime before the docs client", () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const steps = scripts["test:e2e:production:sites:run"].split("&&").map((step) => step.trim());
  const webmcpBuild = steps.indexOf("pnpm --filter @farm.js/webmcp build:runtime");
  const docsBuild = steps.findIndex((step) => step.includes("pnpm --dir docs exec farm build"));

  assert.ok(webmcpBuild >= 0, "the clean-checkout path must build WebMCP's dist/client.js");
  assert.ok(docsBuild > webmcpBuild, "build WebMCP before bundling the docs client");
  for (const entry of ["test:e2e:production:sites", "test:e2e:framework"]) {
    assert.ok(
      scripts[entry]
        .split("&&")
        .some((step) => step.trim() === "pnpm test:e2e:production:sites:run"),
      `${entry} must use the shared production-sites prerequisites`,
    );
  }
});

test("release:check runs the workspace tests with the heap CI gives them", () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const workflow = fs.readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  const ciHeaps = [...workflow.matchAll(/NODE_OPTIONS:\s*--max-old-space-size=(\d+)/g)].map(
    (match) => Number(match[1]),
  );
  assert.ok(ciHeaps.length > 0, "ci.yml should set a heap size for its jobs");

  // Locally the default V8 heap is a fraction of CI's; the farmjs-plugin RSC
  // build tests exhaust it and crash a vitest worker part-way through.
  const testStep = scripts["release:check"]
    .split("&&")
    .map((step) => step.trim())
    .find((step) => /\bpnpm test\b/.test(step));
  const heap = Number(testStep?.match(/NODE_OPTIONS=--max-old-space-size=(\d+)/)?.[1]);
  assert.ok(heap >= Math.max(...ciHeaps), `release:check test stage needs CI's heap: ${testStep}`);
});

test("every core browser test runs in a CI step that requires Chromium", () => {
  // The Test job has no Chromium, so these tests skip their browser halves
  // there and pass without checking anything. Only a step that sets
  // FARM_REQUIRE_TEST_BROWSER=1 and names the file actually runs them.
  const testsDir = path.join(repoRoot, "packages/farm/src/__tests__");
  const browserTests = fs
    .readdirSync(testsDir)
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) =>
      /from "@playwright\/test"/.test(fs.readFileSync(path.join(testsDir, file), "utf8")),
    );
  assert.ok(browserTests.length > 0, "expected core tests that import @playwright/test");

  const workflow = fs.readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  const browserRuns = workflow
    .split(/^\s*- name:/m)
    .slice(1)
    .filter((step) => /^\s+FARM_REQUIRE_TEST_BROWSER:\s*["']?1["']?\s*$/m.test(step))
    .map(stepRunCommand);

  const missing = browserTests.filter(
    (file) => !browserRuns.some((run) => run.includes(`src/__tests__/${file}`)),
  );
  assert.deepEqual(
    missing,
    [],
    `name these browser tests in a ci.yml step with FARM_REQUIRE_TEST_BROWSER: "1": ${missing.join(", ")}`,
  );
});

/**
 * Returns the `run:` command of one workflow step, including a `|` or `>`
 * block scalar, without its comment lines.
 */
function stepRunCommand(step) {
  const lines = step.split("\n");
  const start = lines.findIndex((line) => /^\s+run:/.test(line));
  if (start === -1) return "";
  const indent = lines[start].search(/\S/);
  const command = [lines[start].replace(/^\s+run:/, "")];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= indent) break;
    command.push(line);
  }
  return command.filter((line) => !/^\s*#/.test(line)).join("\n");
}

/**
 * Runs a package script through pnpm inside a throwaway package that carries
 * the repository's .npmrc, so the test exercises the same script shell the
 * workspace uses rather than whatever the host shell happens to be.
 */
function runScript(script, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "farm-script-shell-"));
  try {
    fs.copyFileSync(path.join(repoRoot, ".npmrc"), path.join(dir, ".npmrc"));
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "script-shell-probe", private: true, scripts: { probe: script } }),
    );
    const childEnv = { ...process.env, ...env };
    // A caller passes `undefined` to leave the variable unset rather than empty.
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete childEnv[key];
    const result = spawnSync("pnpm", ["run", "--silent", "probe"], {
      cwd: dir,
      env: childEnv,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (result.error || result.stdout === null) {
      throw new Error(`pnpm could not be spawned: ${result.error?.message ?? "no output"}`);
    }
    return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const PRINT = 'node -e "process.stdout.write(String(process.env.PROBE_VAR))"';

test("an inline environment prefix reaches the command", () => {
  const result = runScript(`PROBE_VAR=inline ${PRINT}`);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "inline");
});

test("a ${VAR:-default} expansion falls back when the variable is unset", () => {
  // The repository relies on the unset case for local defaults.
  const result = runScript(`PROBE_VAR=\${PROBE_VAR:-fallback} ${PRINT}`, { PROBE_VAR: undefined });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "fallback");
});

test("a ${VAR:-default} expansion keeps an explicit value", () => {
  const result = runScript(`PROBE_VAR=\${PROBE_VAR:-fallback} ${PRINT}`, { PROBE_VAR: "explicit" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "explicit");
});
