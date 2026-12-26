const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const {
  assertPackagesBuilt,
  describeRejectedPackages,
  distTagForVersion,
  findMissingEntryFiles,
  manifestEntryFiles,
  findStableCoreDependencyMismatches,
  groupPackagesByDistTag,
  isMissingRegistryVersion,
  isVersionVisible,
  isRetryableStagedPublishError,
  parsePublishBetaArgs,
  publishArgs,
  publishInOrder,
  verifyAndRetryPublishes,
  verifyTarballs,
} = require("./publish-beta");

test("publishes and verifies by default", () => {
  assert.deepEqual(parsePublishBetaArgs([]), { help: false, verifyOnly: false, dryRun: false });
});

test("supports resuming with --verify-only", () => {
  assert.deepEqual(parsePublishBetaArgs(["--verify-only"]), {
    help: false,
    verifyOnly: true,
    dryRun: false,
  });
});

test("supports a non-publishing dry run", () => {
  assert.deepEqual(parsePublishBetaArgs(["--dry-run"]), {
    help: false,
    verifyOnly: false,
    dryRun: true,
  });
});

test("rejects combining dry run and verification", () => {
  assert.throws(
    () => parsePublishBetaArgs(["--dry-run", "--verify-only"]),
    /cannot combine --verify-only and --dry-run/,
  );
});

test("rejects unknown options", () => {
  assert.throws(() => parsePublishBetaArgs(["--force"]), /Unknown publish:beta option/);
});

test("treats staged-version conflicts as retryable", () => {
  assert.ok(
    isRetryableStagedPublishError(
      'npm error 409 Conflict - PUT https://registry.npmjs.org/@farm.js%2fauth - Cannot publish over previously staged version "0.1.0-beta.53".',
    ),
  );
  assert.ok(isRetryableStagedPublishError("npm error code E409"));
  // The registry reports an accepted-but-unpropagated version as a 403 on
  // republish; observed on the v0.1.0-beta.54 release.
  assert.ok(
    isRetryableStagedPublishError(
      "npm error 403 403 Forbidden - PUT https://registry.npmjs.org/@farm.js%2fauth - You cannot publish over the previously published versions: 0.1.0-beta.54.",
    ),
  );
});

test("does not retry unrelated publish failures", () => {
  assert.equal(isRetryableStagedPublishError("npm error code E403 Forbidden"), false);
  assert.equal(isRetryableStagedPublishError("npm error code ENEEDAUTH"), false);
  assert.equal(
    isRetryableStagedPublishError("npm error 404 Not Found - PUT https://registry.npmjs.org/x"),
    false,
  );
});

test("only falls back to local metadata when the registry reports a missing version", () => {
  assert.equal(isMissingRegistryVersion({ stderr: "npm error E404 No match found" }), true);
  assert.equal(isMissingRegistryVersion({ stderr: "No match found for version 1.0.0" }), true);
  assert.equal(
    isMissingRegistryVersion({
      stderr: "npm ERR! code E403\nnpm ERR! 403 Forbidden - 404 Not Found",
    }),
    false,
  );
  assert.equal(isMissingRegistryVersion({ stderr: "npm error ECONNRESET" }), false);
});

test("only a missing version qualifies for a publish retry", () => {
  const check = (error) =>
    isVersionVisible("@farm.js/core", "1.0.0", () => {
      if (error) throw error;
      return "1.0.0\n";
    });
  assert.equal(check(), true);
  assert.equal(check(new Error("npm error code E404")), false);
  for (const diagnostic of [
    "npm error code E403\nnpm error 403 Forbidden",
    "npm error code E403\nnpm error 403 Forbidden - No match found for provided credentials",
    "npm error code E503\nnpm error 503 Service Unavailable",
    "npm error code ECONNRESET",
    "spawnSync npm ENOENT",
  ]) {
    const error = new Error(diagnostic);
    assert.throws(
      () => check(error),
      (caught) => caught === error,
    );
  }
});

test("derives each package's dist-tag from its version", () => {
  assert.equal(distTagForVersion("0.1.0"), "latest");
  assert.equal(distTagForVersion("1.2.3"), "latest");
  assert.equal(distTagForVersion("0.1.0-beta.108"), "beta");
  assert.equal(distTagForVersion("0.1.1-beta.0"), "beta");
  assert.equal(distTagForVersion("0.2.0-canary.4"), "canary");
});

test("publishes a stable shared group next to independent betas", () => {
  const groups = groupPackagesByDistTag([
    { name: "@farm.js/core", version: "0.1.0", dir: "/w/packages/farm" },
    { name: "@farm.js/vue", version: "0.1.0-beta.29", dir: "/w/packages/farm-vue" },
    { name: "@farm.js/cli", version: "0.1.0", dir: "/w/packages/farm-cli" },
  ]);
  assert.deepEqual([...groups.keys()], ["latest", "beta"]);
  assert.deepEqual(publishArgs(groups.get("latest"), "latest", ["--dry-run"]), [
    "-r",
    "--filter",
    "@farm.js/core",
    "--filter",
    "@farm.js/cli",
    "publish",
    "--access",
    "public",
    "--tag",
    "latest",
    "--publish-branch",
    "main",
    "--dry-run",
  ]);
  assert.deepEqual(
    groups.get("beta").map((pkg) => pkg.name),
    ["@farm.js/vue"],
  );
});

test("detects beta packages that still resolve a prerelease core", () => {
  const packages = [
    { name: "@farm.js/core", version: "0.1.0", manifest: {} },
    { name: "@farm.js/otel", version: "0.1.0-beta.27", manifest: {} },
    { name: "@farm.js/vue", version: "0.1.0-beta.27", manifest: {} },
  ];
  const manifests = {
    "@farm.js/otel": { dependencies: { "@farm.js/core": "0.1.0-beta.109" } },
    "@farm.js/vue": { peerDependencies: { "@farm.js/core": "^0.1.0-beta.109" } },
  };
  assert.deepEqual(
    findStableCoreDependencyMismatches(packages, (name) => manifests[name]),
    [
      {
        package: "@farm.js/otel@0.1.0-beta.27",
        dependency: "0.1.0-beta.109",
        stableCore: "0.1.0",
      },
      {
        package: "@farm.js/vue@0.1.0-beta.27",
        dependency: "^0.1.0-beta.109",
        stableCore: "0.1.0",
      },
    ],
  );
});

test("accepts a core range that admits a beta line beside a stable floor", () => {
  const packages = [
    { name: "@farm.js/core", version: "0.2.9", manifest: {} },
    { name: "@farm.js/hints", version: "0.1.0-beta.57", manifest: {} },
  ];
  const manifest = {
    peerDependencies: { "@farm.js/core": ">=0.1.78 <0.4.0 || >=0.2.0-beta.0 <0.2.0" },
  };
  assert.deepEqual(
    findStableCoreDependencyMismatches(packages, () => manifest),
    [],
  );
});

for (const [range, accepted] of [
  [">=0.1.50 <0.4.0 || >=0.2.0-beta.0 <0.2.0", true],
  [">=0.2.0-beta.0 <0.2.0 || >=0.2.0 <0.4.0", true],
  ["0.1.78 || ^0.2.0-beta.0", false],
  ["^0.2.0 || invalid", false],
]) {
  test(`${accepted ? "accepts" : "rejects"} core peer ${range} for 0.2.9`, () => {
    const packages = [
      { name: "@farm.js/core", version: "0.2.9" },
      { name: "@farm.js/agent", version: "0.1.0-beta.8" },
    ];
    const manifest = { peerDependencies: { "@farm.js/core": range } };
    const mismatches = findStableCoreDependencyMismatches(packages, () => manifest);
    assert.equal(mismatches.length, accepted ? 0 : 1);
  });
}

test("detects a stable core range that does not accept the stable core", () => {
  const packages = [
    { name: "@farm.js/core", version: "0.2.9", manifest: {} },
    { name: "@farm.js/hints", version: "0.1.0-beta.57", manifest: {} },
  ];
  const manifest = { peerDependencies: { "@farm.js/core": ">=0.1.78 <0.2.0" } };
  assert.deepEqual(
    findStableCoreDependencyMismatches(packages, () => manifest),
    [
      {
        package: "@farm.js/hints@0.1.0-beta.57",
        dependency: ">=0.1.78 <0.2.0",
        stableCore: "0.2.9",
      },
    ],
  );
});

test("checks peer dependencies even when a stable runtime dependency is present", () => {
  const packages = [
    { name: "@farm.js/core", version: "0.1.0", manifest: {} },
    {
      name: "@farm.js/webmcp",
      version: "0.1.0-beta.0",
      manifest: {
        dependencies: { "@farm.js/core": "^0.1.0" },
        peerDependencies: { "@farm.js/core": "^0.1.0-beta.109" },
      },
    },
  ];

  assert.deepEqual(
    findStableCoreDependencyMismatches(packages, () => packages[1].manifest),
    [
      {
        package: "@farm.js/webmcp@0.1.0-beta.0",
        dependency: "^0.1.0-beta.109",
        stableCore: "0.1.0",
      },
    ],
  );
});

test("uses the local manifest before a beta version is visible on the registry", () => {
  const packages = [
    { name: "@farm.js/core", version: "0.1.0", manifest: {} },
    {
      name: "@farm.js/new-tool",
      version: "0.1.0-beta.0",
      manifest: { dependencies: { "@farm.js/core": "0.1.0-beta.109" } },
    },
  ];

  assert.deepEqual(
    findStableCoreDependencyMismatches(packages, (_name, _version, localManifest) => {
      if (!localManifest) throw new Error("not visible yet");
      return localManifest;
    }),
    [
      {
        package: "@farm.js/new-tool@0.1.0-beta.0",
        dependency: "0.1.0-beta.109",
        stableCore: "0.1.0",
      },
    ],
  );
});

test("lists every entry file a manifest promises, skipping export patterns", () => {
  assert.deepEqual(
    manifestEntryFiles({
      main: "./dist/index.cjs",
      types: "dist/index.d.ts",
      bin: { farm: "./bin/farm.js" },
      exports: {
        ".": {
          types: "./dist/index.d.ts",
          import: "./dist/index.js",
          "react-native": "./native.js",
        },
        "./client": "./dist/client.js",
        "./themes/*": "./themes/*.css",
      },
    }),
    [
      "bin/farm.js",
      "dist/client.js",
      "dist/index.cjs",
      "dist/index.d.ts",
      "dist/index.js",
      "native.js",
    ],
  );
});

// @farm.js/ui@0.1.0-beta.2 shipped with native.js and no dist/: its build cleared dist/ and did
// not finish, and the publish uploaded what was left.
test("refuses to publish a package whose build output is missing", () => {
  // path.join, as the guard does, so the fake filesystem matches on Windows too.
  const dir = path.join(path.sep, "repo", "packages", "farm-ui");
  const ui = {
    name: "@farm.js/ui",
    dir,
    manifest: {
      exports: {
        ".": {
          types: "./dist/index.d.ts",
          "react-native": "./native.js",
          import: "./dist/index.js",
          default: "./dist/index.js",
        },
      },
    },
  };
  const onDisk = new Set([path.join(dir, "native.js")]);
  const exists = (file) => onDisk.has(file);
  assert.deepEqual(findMissingEntryFiles([ui], exists), [
    { package: "@farm.js/ui", file: "dist/index.d.ts" },
    { package: "@farm.js/ui", file: "dist/index.js" },
  ]);
  assert.throws(
    () => assertPackagesBuilt([ui], exists),
    /entry files are missing[\s\S]*@farm\.js\/ui: dist\/index\.js/,
  );
  onDisk.add(path.join(dir, "dist", "index.js"));
  onDisk.add(path.join(dir, "dist", "index.d.ts"));
  assert.doesNotThrow(() => assertPackagesBuilt([ui], exists));
});

test("publishes the rest of a release when npm rejects a package", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const packages = ["core", "msw", "polar"].map((name) => ({
    name: `@farm.js/${name}`,
    version: "1.0.0",
  }));
  const visible = new Set(["@farm.js/core"]);
  const attempts = [];
  let waits = 0;
  const rejected = await verifyAndRetryPublishes(packages, {
    isVisible: (name) => visible.has(name),
    publish({ name }) {
      attempts.push(name);
      if (name === "@farm.js/msw") {
        throw new Error(`Failed to republish ${name}@1.0.0:\nnpm error code ENEEDAUTH`);
      }
      visible.add(name);
    },
    wait: () => waits++,
  });

  assert.deepEqual(attempts, ["@farm.js/msw", "@farm.js/polar"]);
  assert.equal(waits, 1);
  assert.deepEqual(
    rejected.map(({ pkg }) => pkg.name),
    ["@farm.js/msw"],
  );
  assert.match(
    describeRejectedPackages(rejected),
    /^npm rejected 1 package\(s\):\n- @farm\.js\/msw@1\.0\.0 \(ENEEDAUTH\)\n.*trusted publisher.*RELEASING\.md/,
  );
});

test("names the rejected packages when others stay invisible", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  let waits = 0;
  await assert.rejects(
    verifyAndRetryPublishes(
      [
        { name: "@farm.js/core", version: "1.0.0" },
        { name: "@farm.js/msw", version: "1.0.0" },
      ],
      {
        isVisible: () => false,
        publish({ name }) {
          if (name === "@farm.js/msw") throw new Error("npm error code E403");
        },
        wait: () => waits++,
      },
    ),
    /- @farm\.js\/msw@1\.0\.0 \(E403\)[\s\S]*Timed out waiting for 1 package\(s\)[\s\S]*- @farm\.js\/core@1\.0\.0/,
  );
  assert.equal(waits, 29);
});

test("publishes create-app after the packages its starters install", async () => {
  const packages = ["core", "create-app", "solid"].map((name) => ({
    name: `@farm.js/${name}`,
    version: "1.0.0",
  }));
  const groups = [];
  await publishInOrder(packages, async (group) => {
    groups.push(group.map((pkg) => pkg.name));
    return [];
  });
  assert.deepEqual(groups, [["@farm.js/core", "@farm.js/solid"], ["@farm.js/create-app"]]);
});

test("keeps create-app at the previous release when npm rejects a package", async () => {
  const solid = { name: "@farm.js/solid", version: "1.0.0" };
  const starters = { name: "@farm.js/create-app", version: "1.0.0" };
  const groups = [];
  await assert.rejects(
    publishInOrder([starters, solid], async (group) => {
      groups.push(group);
      return [{ pkg: solid, error: new Error("npm error code ENEEDAUTH") }];
    }),
    /- @farm\.js\/solid@1\.0\.0 \(ENEEDAUTH\)[\s\S]*did not publish @farm\.js\/create-app/,
  );
  assert.deepEqual(groups, [[solid]]);
});

test("retries only the unavailable tarball and cleans up its isolated cache", async () => {
  const packages = [
    { name: "@farm.js/core", version: "1.0.0" },
    { name: "@farm.js/vue", version: "1.0.0-beta.1" },
  ];
  const downloads = [];
  let cache;
  let waits = 0;
  await verifyTarballs(packages, {
    exec(command, args) {
      assert.equal(command, "npm");
      assert.equal(args[0], "pack");
      assert.ok(args.includes("--dry-run"));
      assert.ok(args.includes("--ignore-scripts"));
      cache = args[args.indexOf("--cache") + 1];
      assert.ok(fs.existsSync(cache));
      downloads.push(args[1]);
      if (downloads.length === 2) throw new Error("npm error code E404");
    },
    wait: () => waits++,
  });
  assert.deepEqual(downloads, [
    "@farm.js/core@1.0.0",
    "@farm.js/vue@1.0.0-beta.1",
    "@farm.js/vue@1.0.0-beta.1",
  ]);
  assert.equal(waits, 1);
  assert.equal(fs.existsSync(cache), false);
});

test("refreshes stale version metadata but reuses it for a delayed tarball", async () => {
  const lookups = [];
  await verifyTarballs([{ name: "@farm.js/core", version: "1.0.0" }], {
    exec(_command, args) {
      lookups.push(args.find((arg) => arg.startsWith("--prefer-")));
      if (lookups.length === 1) throw new Error("npm error code ETARGET");
      if (lookups.length === 2) throw new Error("npm error code E404");
    },
    wait: () => {},
  });
  assert.deepEqual(lookups, ["--prefer-offline", "--prefer-online", "--prefer-offline"]);
});

test("stops on authorization or integrity errors and removes the tarball cache", async () => {
  for (const code of ["E403", "EINTEGRITY"]) {
    const error = new Error(`npm error code ${code}`);
    let cache;
    await assert.rejects(
      verifyTarballs([{ name: "@farm.js/core", version: "1.0.0" }], {
        exec(_command, args) {
          cache = args[args.indexOf("--cache") + 1];
          throw error;
        },
        wait: () => assert.fail("fatal download errors must stop verification"),
      }),
      (caught) => caught.cause === error && caught.message.includes("@farm.js/core@1.0.0"),
    );
    assert.equal(fs.existsSync(cache), false);
  }
});

test("a persistent tarball outage stops verification after the last download attempt", async (t) => {
  t.mock.method(console, "warn", () => {});
  const outage = Object.assign(new Error("download failed"), { stderr: "npm error code E503" });
  let downloads = 0;
  let waits = 0;
  await assert.rejects(
    verifyTarballs([{ name: "@farm.js/core", version: "1.0.0" }], {
      exec() {
        downloads++;
        throw outage;
      },
      wait: () => waits++,
    }),
    (caught) => caught.cause === outage && caught.message.includes("--verify-only"),
  );
  assert.equal(downloads, 30);
  assert.equal(waits, 29);
});
