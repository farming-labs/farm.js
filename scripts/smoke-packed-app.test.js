const assert = require("node:assert/strict");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { collectFarmPackages, pinToArchives, readSmokeOptions } = require("./smoke-packed-app");

test("keeps the basic packed starter check as the default", () => {
  assert.deepEqual(readSmokeOptions([]), { template: "basic", renderer: "react" });
});

test("selects the compiler starter explicitly without changing the default", () => {
  assert.deepEqual(readSmokeOptions(["--template", "react-compiler"]), {
    template: "react-compiler",
    renderer: "react",
  });
  assert.deepEqual(readSmokeOptions(["--template=basic"]), {
    template: "basic",
    renderer: "react",
  });
});

test("checks the basic starter with another renderer", () => {
  for (const renderer of ["preact", "solid", "vue", "svelte"]) {
    assert.deepEqual(readSmokeOptions(["--renderer", renderer]), { template: "basic", renderer });
  }
});

test("rejects unknown templates or arguments before creating artifacts", () => {
  assert.throws(() => readSmokeOptions(["--template", "missing"]), /Unsupported smoke template/);
  assert.throws(() => readSmokeOptions(["--template"]), /argument|value/i);
  assert.throws(() => readSmokeOptions(["--skip-browser"]), /Unknown option/);
  assert.throws(() => readSmokeOptions(["react-compiler"]), /Unexpected argument/);
  assert.throws(() => readSmokeOptions(["--renderer", "lit"]), /Unsupported smoke renderer/);
  assert.throws(
    () => readSmokeOptions(["--template", "react-compiler", "--renderer", "vue"]),
    /React-only/,
  );
});

test("fails before packing when the compiler browser is unavailable", () => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "farm-packed-browser-preflight-"));
  try {
    const result = spawnSync(
      process.execPath,
      [path.join(__dirname, "smoke-packed-app.js"), "--template", "react-compiler"],
      {
        cwd: temporaryRoot,
        encoding: "utf8",
        env: {
          ...process.env,
          FARM_EXPERIMENT_BROWSER_PATH: path.join(temporaryRoot, "missing-browser"),
        },
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Install Chromium.*FARM_EXPERIMENT_BROWSER_PATH/);
    assert.doesNotMatch(result.stdout, /Packing|Installing/);
    assert.deepEqual(fs.readdirSync(temporaryRoot), []);
  } finally {
    fs.rmSync(temporaryRoot, { force: true, recursive: true });
  }
});

test("packs only workspace packages reachable from the template", () => {
  const packages = new Map(
    ["@farm.js/core", "@farm.js/cli", "@farm.js/devtools", "@farm.js/react", "@farm.js/vue"].map(
      (name) => [name, { name, dir: path.join(__dirname, "..", "packages", dirFor(name)) }],
    ),
  );
  const collected = collectFarmPackages(["@farm.js/cli", "@farm.js/devtools", "react"], packages);
  assert.ok(collected.includes("@farm.js/core"), "cli and devtools depend on core");
  assert.ok(!collected.includes("@farm.js/vue"));
  assert.ok(!collected.includes("react"));
  const compilerPackages = collectFarmPackages(["@farm.js/react", "@farm.js/cli"], packages);
  assert.ok(compilerPackages.includes("@farm.js/react"));
  assert.ok(compilerPackages.includes("@farm.js/core"));
  assert.ok(!compilerPackages.includes("@farm.js/vue"));
});

test("pins direct and transitive Farm packages to local archives", () => {
  const archives = new Map([
    ["@farm.js/core", "/tmp/archives/farm.js-core-0.1.0.tgz"],
    ["@farm.js/cli", "/tmp/archives/farm.js-cli-0.1.0.tgz"],
  ]);
  const pinned = pinToArchives(
    {
      dependencies: { "@farm.js/core": "0.1.0", react: "^19.0.0" },
      devDependencies: { "@farm.js/cli": "0.1.0" },
      pnpm: { overrides: { esbuild: "0.25.0" } },
    },
    archives,
  );
  assert.equal(pinned.dependencies["@farm.js/core"], "file:/tmp/archives/farm.js-core-0.1.0.tgz");
  assert.equal(pinned.dependencies.react, "^19.0.0");
  assert.equal(pinned.devDependencies["@farm.js/cli"], "file:/tmp/archives/farm.js-cli-0.1.0.tgz");
  assert.equal(pinned.pnpm.overrides.esbuild, "0.25.0");
  assert.equal(pinned.pnpm.overrides["@farm.js/core"], "file:/tmp/archives/farm.js-core-0.1.0.tgz");
});

function dirFor(name) {
  return {
    "@farm.js/core": "farm",
    "@farm.js/cli": "farm-cli",
    "@farm.js/devtools": "farm-devtools",
    "@farm.js/vue": "farm-vue",
    "@farm.js/react": "farm-react",
  }[name];
}
