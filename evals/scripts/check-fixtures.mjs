#!/usr/bin/env node
// Check every eval's grader without a model:
//
// 1. The untouched fixture must fail EVAL.ts, and not because it failed to build or start.
// 2. The fixture with its reference solution (`solutions/<name>/`) applied must pass.
//
// A grader that passes the starter app measures nothing, and one that fails a correct solution
// marks good agent work as wrong. Both are cheaper to catch here than in a paid model run.
//
// Usage: node evals/scripts/check-fixtures.mjs [options] [eval-name...]
//   (no option)         pack this checkout's built packages (run `pnpm build` first)
//   --packages <dir>    use packages already packed by scripts/pack-packages.mjs
//   --version <version> install a published version from npm (or set FARM_EVAL_VERSION)
//   --concurrency <n>   fixtures checked at once (default 3)
//   --keep              keep each fixture's app directory for inspection
import { execFile } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FARM_EVAL_SETUP_FAILURE } from "../lib/farm-test-utils.mjs";
import {
  EVALS_DIR,
  listFixtures,
  MIN_NPM_VERSION,
  npmCanInstallFixtures,
  packWorkspacePackages,
  packedFiles,
  pinFarmPackages,
  resolvePackageSource,
} from "../lib/packages.mjs";

// The config agent-eval writes before it runs EVAL.ts, minus its judge helper.
const VITEST_CONFIG = `import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { include: ["EVAL.ts"], globals: false, testTimeout: 900000, hookTimeout: 900000 },
});
`;

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

function run(command, args, cwd) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd,
        env: { ...process.env, FARM_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" },
        maxBuffer: 64 * 1024 * 1024,
        shell: process.platform === "win32",
      },
      (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

async function timed(timings, step, work) {
  const started = Date.now();
  try {
    return await work();
  } finally {
    timings.push(`${step} ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
}

function copyFixture(fixture, appDir) {
  cpSync(fixture.dir, appDir, {
    recursive: true,
    filter: (source) => !/[\\/](node_modules|\.farm|\.output)([\\/]|$)/.test(source),
  });
  rmSync(join(appDir, "PROMPT.md"), { force: true });
  mkdirSync(join(appDir, "__agent_eval__"), { recursive: true });
  cpSync(
    join(EVALS_DIR, "lib", "farm-test-utils.mjs"),
    join(appDir, "__agent_eval__", "farm-test-utils.mjs"),
  );
  writeFileSync(join(appDir, "vitest.config.ts"), VITEST_CONFIG);
}

async function grade(appDir, label) {
  const reportPath = join(appDir, `vitest-${label}.json`);
  const result = await run(
    npx,
    ["vitest", "run", "EVAL.ts", "--reporter=json", `--outputFile=${reportPath}`],
    appDir,
  );
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : undefined;
  return { code: result.code, report, output: result.stdout + result.stderr };
}

function failureMessages(report) {
  const messages = [];
  for (const file of report?.testResults ?? []) {
    if (file.message) messages.push(file.message);
    for (const test of file.assertionResults ?? []) messages.push(...(test.failureMessages ?? []));
  }
  // Stack frames point into the temporary app and node_modules; the assertion is the useful part.
  return messages.map((message) =>
    message
      .split("\n")
      .filter((line) => !/^\s+at /.test(line))
      .join("\n"),
  );
}

async function checkFixture(fixture, source, { keep }) {
  const timings = [];
  const solutionDir = join(EVALS_DIR, "solutions", fixture.name);
  if (!existsSync(solutionDir)) {
    return {
      timings,
      problems: [
        `has no reference solution. Add the files a correct agent would write under evals/solutions/${fixture.name}/.`,
      ],
    };
  }

  const appDir = mkdtempSync(join(tmpdir(), `farm-eval-${fixture.name}-`));
  const problems = [];
  try {
    copyFixture(fixture, appDir);
    const manifestPath = join(appDir, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    writeFileSync(manifestPath, `${JSON.stringify(pinFarmPackages(manifest, source), null, 2)}\n`);
    for (const file of packedFiles(source)) {
      mkdirSync(join(appDir, file.path, ".."), { recursive: true });
      writeFileSync(join(appDir, file.path), file.content);
    }

    const install = await timed(timings, "install", () =>
      run(npm, ["install", "--no-audit", "--no-fund", "--loglevel=error"], appDir),
    );
    if (install.code !== 0) {
      problems.push(`npm install failed:\n${install.stdout}${install.stderr}`);
      return { timings, problems };
    }

    const starter = await timed(timings, "starter", () => grade(appDir, "starter"));
    const starterFailures = failureMessages(starter.report);
    if (starter.code === 0) {
      problems.push("the untouched starter passes EVAL.ts, so the eval measures nothing.");
    } else if (!starter.report || starter.report.numTotalTests === 0) {
      problems.push(`EVAL.ts did not run against the starter:\n${starter.output}`);
    } else if (starterFailures.some((message) => message.includes(FARM_EVAL_SETUP_FAILURE))) {
      problems.push(
        `the starter app failed to build or start, so its failure says nothing about the grader:\n${starterFailures.join("\n")}`,
      );
    }

    cpSync(solutionDir, appDir, { recursive: true });
    const solved = await timed(timings, "solution", () => grade(appDir, "solution"));
    if (solved.code !== 0 || !solved.report || solved.report.numPassedTests === 0) {
      problems.push(
        `the reference solution fails EVAL.ts:\n${failureMessages(solved.report).join("\n") || solved.output}`,
      );
    }
    return { timings, problems };
  } finally {
    if (keep) timings.push(`kept ${appDir}`);
    else rmSync(appDir, { recursive: true, force: true });
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      version: { type: "string" },
      packages: { type: "string" },
      concurrency: { type: "string", default: "3" },
      keep: { type: "boolean", default: false },
    },
  });
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    console.error(`--concurrency must be a positive integer, not "${values.concurrency}".`);
    process.exit(2);
  }
  const version = values.version ?? process.env.FARM_EVAL_VERSION;
  if (version && values.packages) {
    console.error("Pass --version or --packages, not both.");
    process.exit(2);
  }
  const fixtures = listFixtures().filter(
    (fixture) => positionals.length === 0 || positionals.includes(fixture.name),
  );
  const unknown = positionals.filter((name) => !fixtures.some((fixture) => fixture.name === name));
  if (unknown.length > 0) {
    console.error(`Unknown eval: ${unknown.join(", ")}. See evals/evals/ for the list.`);
    process.exit(2);
  }

  const npmVersion = (await run(npm, ["--version"], EVALS_DIR)).stdout.trim();
  if (!npmCanInstallFixtures(npmVersion)) {
    console.error(
      `npm ${npmVersion || "was not found"}: the fixtures need npm ${MIN_NPM_VERSION} or later to install vitest 5. Run this check with Node 24, as the eval sandbox does.`,
    );
    process.exit(2);
  }

  let packDir;
  let source;
  if (version) {
    source = resolvePackageSource({ version });
  } else if (values.packages) {
    source = resolvePackageSource({ dir: resolve(values.packages) });
  } else {
    packDir = mkdtempSync(join(tmpdir(), "farm-eval-packages-"));
    source = packWorkspacePackages({ dir: packDir, fixtures });
  }
  console.log(
    source.kind === "published"
      ? `Checking ${fixtures.length} eval(s) against @farm.js/*@${source.version} from npm.`
      : `Checking ${fixtures.length} eval(s) against packed ${Object.keys(source.packages).join(", ")}.`,
  );

  const results = Array.from({ length: fixtures.length });
  let next = 0;
  async function worker() {
    while (next < fixtures.length) {
      const index = next++;
      results[index] = await checkFixture(fixtures[index], source, { keep: values.keep });
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, fixtures.length) }, worker));
  } finally {
    if (packDir) rmSync(packDir, { recursive: true, force: true });
  }

  let failed = 0;
  fixtures.forEach((fixture, index) => {
    const { problems, timings } = results[index];
    const mark = problems.length === 0 ? "✓" : "✗";
    console.log(`${mark} ${fixture.name}${timings.length ? ` (${timings.join(", ")})` : ""}`);
    for (const problem of problems) console.log(`  ${problem.replaceAll("\n", "\n  ")}`);
    if (problems.length > 0) failed += 1;
  });
  if (failed > 0) {
    console.error(`${failed} of ${fixtures.length} eval(s) failed the fixture check.`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
