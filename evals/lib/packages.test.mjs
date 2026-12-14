import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  listFixtures,
  npmCanInstallFixtures,
  pinFarmPackages,
  resolvePackageSource,
} from "./packages.mjs";

const app = {
  name: "app",
  dependencies: { "@farm.js/core": "^0.2.8", react: "19.3.1" },
  devDependencies: { "@farm.js/cli": "^0.2.8", vitest: "5.0.5" },
};

test("a published source pins every @farm.js dependency to that version", () => {
  const pinned = pinFarmPackages(app, { kind: "published", version: "0.2.8" });
  assert.equal(pinned.dependencies["@farm.js/core"], "0.2.8");
  assert.equal(pinned.devDependencies["@farm.js/cli"], "0.2.8");
  assert.equal(pinned.dependencies.react, "19.3.1");
  assert.equal(pinned.overrides, undefined);
  assert.equal(app.dependencies["@farm.js/core"], "^0.2.8", "the input manifest is not changed");
});

test("a packed source pins direct and transitive packages to the same tarball spec", () => {
  const source = {
    kind: "packed",
    dir: "/packed",
    packages: {
      "@farm.js/core": "farm.js-core-0.2.8.tgz",
      "@farm.js/cli": "farm.js-cli-0.2.8.tgz",
      "@farm.js/hints": "farm.js-hints-0.2.8.tgz",
    },
  };
  const pinned = pinFarmPackages({ ...app, overrides: { lodash: "4.17.21" } }, source);
  assert.equal(
    pinned.dependencies["@farm.js/core"],
    "file:./.farm-packages/farm.js-core-0.2.8.tgz",
  );
  assert.equal(
    pinned.devDependencies["@farm.js/cli"],
    "file:./.farm-packages/farm.js-cli-0.2.8.tgz",
  );
  // npm refuses an override that differs from the direct dependency's spec.
  assert.equal(pinned.overrides["@farm.js/core"], pinned.dependencies["@farm.js/core"]);
  assert.equal(pinned.overrides["@farm.js/hints"], "file:./.farm-packages/farm.js-hints-0.2.8.tgz");
  assert.equal(pinned.overrides.lodash, "4.17.21");
});

test("a packed source without a package the app needs fails instead of using npm", () => {
  const source = { kind: "packed", dir: "/packed", packages: { "@farm.js/core": "core.tgz" } };
  assert.throws(() => pinFarmPackages(app, source), /@farm\.js\/cli.*pack-packages/s);
});

test("the package source never falls back between packed and published", () => {
  const dir = mkdtempSync(join(tmpdir(), "farm-eval-source-"));
  try {
    assert.throws(
      () => resolvePackageSource({ dir }),
      /No packed @farm\.js packages.*FARM_EVAL_VERSION/s,
    );
    assert.throws(
      () => resolvePackageSource({ version: "latest", dir }),
      /exact published version/,
    );
    assert.deepEqual(resolvePackageSource({ version: "0.2.9-beta.1", dir }), {
      kind: "published",
      version: "0.2.9-beta.1",
    });
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({ packages: { "@farm.js/core": "core.tgz" } }),
    );
    assert.deepEqual(resolvePackageSource({ dir }), {
      kind: "packed",
      dir,
      packages: { "@farm.js/core": "core.tgz" },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every fixture has a prompt, a grader, a reference solution, and npm-installable Farm.js deps", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  const fixtures = listFixtures();
  assert.ok(fixtures.length > 0);
  for (const fixture of fixtures) {
    assert.ok(existsSync(join(fixture.dir, "EVAL.ts")), `${fixture.name} has EVAL.ts`);
    assert.ok(
      existsSync(join(fixture.dir, "..", "..", "solutions", fixture.name)),
      `${fixture.name} has a solution`,
    );
    const manifest = JSON.parse(readFileSync(join(fixture.dir, "package.json"), "utf8"));
    assert.equal(
      manifest.type,
      "module",
      `${fixture.name} is an ES module package, as agent-eval requires`,
    );
    assert.ok(manifest.devDependencies?.vitest, `${fixture.name} installs vitest for its grader`);
  }
});

test("only npm 11.6 or later can install the fixtures", () => {
  // Node 22.13 ships npm 10.9.2, Node 24.0 ships 11.3.0; both crash on vitest 5's tree.
  for (const version of ["10.9.2", "10.9.11", "11.0.0", "11.5.2", "", "not a version"]) {
    assert.equal(npmCanInstallFixtures(version), false, version);
  }
  for (const version of ["11.6.0", "11.21.3\n", "12.0.0"]) {
    assert.equal(npmCanInstallFixtures(version), true, version);
  }
});
