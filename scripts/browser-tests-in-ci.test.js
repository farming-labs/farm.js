const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { parse } = require("yaml");

const root = path.resolve(__dirname, "..");
const workflowPath = path.join(root, ".github", "workflows", "ci.yml");
const requireBrowserEnv = 'FARM_REQUIRE_TEST_BROWSER: "1"';

/** What a test file imports to look for the browser. The module of each skips when there is none. */
const browserHelpers = [
  "resolveInstalledChromiumExecutable", // production-prebuilt-ssr-fixture.ts
  "startBrowserApp", // browser-app.ts
  "resolveChromium", // root-document-app.ts
];

function namesBrowserHelper(source) {
  return browserHelpers.some((name) => new RegExp(`\\b${name}\\b`).test(source));
}

function requiresTestBrowser(file) {
  const source = fs.readFileSync(file, "utf8");
  return source.includes("FARM_REQUIRE_TEST_BROWSER") || namesBrowserHelper(source);
}

/** The source files of every package that `matches` accepts, relative to the repository. */
function listSourceFiles(matches) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (matches(full)) {
        found.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  };
  const packagesDir = path.join(root, "packages");
  for (const name of fs.readdirSync(packagesDir)) {
    const src = path.join(packagesDir, name, "src");
    if (fs.existsSync(src)) walk(src);
  }
  return found.sort();
}

function listBrowserTests() {
  return listSourceFiles((file) => /\.test\.tsx?$/.test(file) && requiresTestBrowser(file));
}

/** Splits ci.yml into steps and keeps the ones that require a test browser. */
function listBrowserSteps(workflow) {
  return workflow
    .split(/^\s*- (?=name:)/m)
    .slice(1)
    .filter((step) => step.includes(requireBrowserEnv));
}

test("finds the test files that opt into FARM_REQUIRE_TEST_BROWSER", () => {
  assert.ok(
    listBrowserTests().includes("packages/farm/src/__tests__/route-use-id.test.ts"),
    "the scan must find a known browser test",
  );
});

test("finds a test file that reads the variable only through the shared fixture", () => {
  // The prebuilt SSR files import their fixtures from one module. Only the files that take the
  // browser lookup from it have a browser half to run in CI.
  const found = listBrowserTests();
  assert.ok(found.includes("packages/farm/src/__tests__/production-prebuilt-ssr-browser.test.ts"));
  assert.ok(!found.includes("packages/farm/src/__tests__/production-prebuilt-ssr-infra.test.ts"));
});

test("knows the helper of every module that looks for the browser", () => {
  // A test file that takes the browser from a module this list lacks would skip in CI unnoticed.
  const exportsHelper = new RegExp(`export async function (?:${browserHelpers.join("|")})\\b`);
  const unknown = listSourceFiles(
    (file) =>
      /\.tsx?$/.test(file) &&
      !/\.test\.tsx?$/.test(file) &&
      requiresTestBrowser(file) &&
      !exportsHelper.test(fs.readFileSync(file, "utf8")),
  );
  assert.deepEqual(unknown, [], "add the function these files export to browserHelpers");
});

test("runs every browser test in a CI step that sets FARM_REQUIRE_TEST_BROWSER", () => {
  // These tests return before any assertion when Chromium is missing, and the
  // Test job has no Chromium. A file that no FARM_REQUIRE_TEST_BROWSER step
  // names passes in CI without checking anything.
  const steps = listBrowserSteps(fs.readFileSync(workflowPath, "utf8"));
  assert.ok(steps.length > 0, `no step in ci.yml sets ${requireBrowserEnv}`);

  const missing = listBrowserTests().filter(
    (file) => !steps.some((step) => step.includes(path.posix.basename(file))),
  );
  assert.deepEqual(
    missing,
    [],
    `add these files to a .github/workflows/ci.yml step that sets ${requireBrowserEnv}`,
  );
});

/** The commands a root package script chains with `&&`. */
function listScriptCommands(name) {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  return scripts[name].split("&&").map((command) => command.trim());
}

// CI splits these two scripts between jobs, so a suite added to one of them does not reach CI
// until ci.yml names it too.
test("runs every suite of test:e2e:apps in a CI step", () => {
  const { jobs } = parse(fs.readFileSync(workflowPath, "utf8"));
  const steps = Object.values(jobs).flatMap((job) => job.steps.map((step) => step.run?.trim()));
  const suites = listScriptCommands("test:e2e:apps").filter(
    (command) => command !== "pnpm test:e2e:build",
  );
  assert.ok(suites.includes("pnpm test:e2e"), "the scan must find a known suite");
  assert.deepEqual(
    suites.filter((suite) => !steps.includes(suite)),
    [],
    "add these suites to a browser job in .github/workflows/ci.yml",
  );
});

test("runs every server components suite once in the CI matrix", () => {
  const { jobs } = parse(fs.readFileSync(workflowPath, "utf8"));
  const suites = jobs["server-components-e2e"].strategy.matrix.include
    .flatMap((entry) => entry.suites.split(" "))
    .map((suite) => `pnpm test:e2e:server-components:${suite}`);
  assert.deepEqual(suites.sort(), listScriptCommands("test:e2e:server-components:run").sort());
});
