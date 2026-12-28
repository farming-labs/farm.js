/**
 * Publish every public workspace package, verify each version is actually
 * downloadable from the registry, and only then promote betas.
 *
 * `@farm.js/create-app` goes last, once every other package is downloadable. Its
 * starters pin the exact versions of this release, and `npm create` picks it up
 * at once, so publishing it earlier breaks new apps until the rest is out.
 *
 * Each package is published under the dist-tag its own version implies:
 * `0.1.0` goes to `latest`, `0.1.1-beta.0` to `beta`. That lets a stable
 * release of the shared group ship next to independently versioned packages
 * that are still in beta.
 *
 * The npm registry occasionally leaves a publish in a "staged" state: the
 * publish command reports success, but the version is not installable and
 * re-publishing fails with `E409 Cannot publish over previously staged
 * version` until the registry finalizes it (observed repeatedly for the same
 * trailing packages during v0.1.0-beta.52/53). This script absorbs that by
 * polling for visibility and retrying stragglers before promotion.
 *
 * Usage: node scripts/publish-beta.js [--verify-only|--dry-run] [--help]
 *   --verify-only  Skip the initial bulk publish and only verify, retry
 *                  stragglers, and promote. Useful to resume after a failure.
 *   --dry-run      Pack every public package with pnpm's publish dry run and
 *                  stop before contacting the registry or changing tags.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const semver = require("semver");
const { readPublicPackages } = require("./public-packages");

const workspaceRoot = path.resolve(__dirname, "..");

const VERIFY_ATTEMPTS = 30;
const VERIFY_DELAY_MS = 30_000;

const supportedFlags = new Set(["--help", "--verify-only", "--dry-run"]);
const helpText = `Usage: node scripts/publish-beta.js [--verify-only|--dry-run]

Options:
  --verify-only  Skip the bulk publish, retry missing versions, verify
                 tarball downloads, and promote betas.
  --dry-run      Pack every public package without publishing or promoting
                 any package.`;

function parsePublishBetaArgs(args) {
  const unknownFlags = args.filter((arg) => !supportedFlags.has(arg));
  if (unknownFlags.length > 0) {
    throw new Error(`Unknown publish:beta option(s): ${unknownFlags.join(", ")}`);
  }
  if (args.includes("--verify-only") && args.includes("--dry-run")) {
    throw new Error("publish:beta cannot combine --verify-only and --dry-run");
  }
  return {
    help: args.includes("--help"),
    verifyOnly: args.includes("--verify-only"),
    dryRun: args.includes("--dry-run"),
  };
}

/**
 * A publish the registry has accepted but not yet made visible surfaces on
 * retry as either a 409 ("previously staged version") or a 403 ("cannot
 * publish over the previously published versions"). Both mean the version
 * will appear once the registry finishes propagating, so the failure is
 * retryable by waiting; other 403s (auth, policy) are not matched.
 */
function isRetryableStagedPublishError(output) {
  return /previously staged version|previously published versions|E409|409 Conflict/i.test(output);
}

function distTagForVersion(version) {
  const prerelease = /^\d+\.\d+\.\d+-([0-9A-Za-z-]+)/.exec(version);
  return prerelease ? prerelease[1] : "latest";
}

function groupPackagesByDistTag(packages) {
  const groups = new Map();
  for (const pkg of packages) {
    const tag = distTagForVersion(pkg.version);
    groups.set(tag, [...(groups.get(tag) ?? []), pkg]);
  }
  return groups;
}

function publishArgs(packages, tag, extraArgs = []) {
  return [
    "-r",
    ...packages.flatMap((pkg) => ["--filter", pkg.name]),
    "publish",
    "--access",
    "public",
    "--tag",
    tag,
    "--publish-branch",
    "main",
    ...extraArgs,
  ];
}

function run(command, commandArgs, options = {}) {
  execFileSync(command, commandArgs, {
    cwd: workspaceRoot,
    stdio: "inherit",
    ...options,
  });
}

function isVersionVisible(name, version, exec = execFileSync) {
  try {
    exec("npm", ["view", `${name}@${version}`, "version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return true;
  } catch (error) {
    if (isMissingRegistryVersion(error)) return false;
    throw error;
  }
}

function isMissingRegistryVersion(error) {
  const output = `${error?.stdout ?? ""}${error?.stderr ?? ""}${error?.message ?? ""}`;
  // A registry can say "No match found" in a 403 response about credentials.
  const code = /\bnpm (?:error|ERR!) code (\S+)/i.exec(output)?.[1];
  if (code) return code === "E404";
  return /\bE404\b|404 Not Found|No match found for version/i.test(output);
}

function readRegistryManifest(name, version, localManifest) {
  const spec = `${name}@${version}`;
  try {
    execFileSync("npm", ["view", spec, "version", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if (localManifest && isMissingRegistryVersion(error)) {
      return {
        dependencies: localManifest.dependencies,
        peerDependencies: localManifest.peerDependencies,
      };
    }
    throw error;
  }
  const readField = (field) => {
    const value = execFileSync("npm", ["view", spec, field, "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return value ? JSON.parse(value) : undefined;
  };
  return {
    dependencies: readField("dependencies"),
    peerDependencies: readField("peerDependencies"),
  };
}

/** The same alternative must have a stable floor and accept the core being released. */
function acceptsStableCore(range, stableCoreVersion) {
  try {
    return new semver.Range(range).set.some((comparators) => {
      const alternative = comparators.join(" ");
      const lowest = semver.minVersion(alternative);
      return lowest?.prerelease.length === 0 && semver.satisfies(stableCoreVersion, alternative);
    });
  } catch {
    return false;
  }
}

function findStableCoreDependencyMismatches(
  packages,
  getManifest = readRegistryManifest,
  coreName = "@farm.js/core",
) {
  const stableCore = packages.find((pkg) => pkg.name === coreName && !pkg.version.includes("-"));
  if (!stableCore) return [];

  const mismatches = [];
  for (const pkg of packages) {
    if (!pkg.version.includes("-beta.") || pkg.name === coreName) continue;
    let manifest;
    try {
      manifest = getManifest(pkg.name, pkg.version, pkg.manifest);
    } catch {
      mismatches.push({
        package: `${pkg.name}@${pkg.version}`,
        reason: "registry manifest unavailable",
      });
      continue;
    }
    for (const dependency of [
      manifest?.dependencies?.[coreName],
      manifest?.peerDependencies?.[coreName],
    ]) {
      if (typeof dependency === "string" && !acceptsStableCore(dependency, stableCore.version)) {
        mismatches.push({
          package: `${pkg.name}@${pkg.version}`,
          dependency,
          stableCore: stableCore.version,
        });
      }
    }
  }
  return mismatches;
}

function assertStableCoreDependencies(packages, getManifest = readRegistryManifest) {
  const mismatches = findStableCoreDependencyMismatches(packages, getManifest);
  if (mismatches.length === 0) return;
  throw new Error(
    [
      "Refusing stable publication while beta packages resolve a prerelease @farm.js/core:",
      ...mismatches.map(({ package: name, dependency, reason }) =>
        reason ? `- ${name}: ${reason}` : `- ${name}: ${dependency}`,
      ),
      "Republish those packages against the stable core before promoting latest.",
    ].join("\n"),
  );
}

/** Every file a package's manifest promises consumers: main, module, types, bin, and exports. */
function manifestEntryFiles(manifest) {
  const files = new Set();
  const add = (value) => {
    if (typeof value !== "string" || value.includes("*")) return;
    files.add(value.replace(/^\.\//, ""));
  };
  for (const field of ["main", "module", "types", "typings"]) add(manifest[field]);
  if (typeof manifest.bin === "string") add(manifest.bin);
  else if (manifest.bin) Object.values(manifest.bin).forEach(add);
  const walk = (node) => {
    if (typeof node === "string") add(node);
    else if (node && typeof node === "object") Object.values(node).forEach(walk);
  };
  walk(manifest.exports);
  return [...files].sort();
}

/**
 * Entry files missing from disk. `pnpm publish` uploads whatever is there and does not build, so a
 * package whose build failed after clearing `dist/` would otherwise publish with no code in it.
 */
function findMissingEntryFiles(packages, exists = fs.existsSync) {
  const missing = [];
  for (const pkg of packages) {
    for (const file of manifestEntryFiles(pkg.manifest)) {
      if (!exists(path.join(pkg.dir, file))) missing.push({ package: pkg.name, file });
    }
  }
  return missing;
}

function assertPackagesBuilt(packages, exists) {
  const missing = findMissingEntryFiles(packages, exists);
  if (missing.length === 0) return;
  throw new Error(
    [
      "Refusing to publish packages whose entry files are missing (is the workspace built?):",
      ...missing.map(({ package: name, file }) => `- ${name}: ${file}`),
      "Run `pnpm build` (or `pnpm --filter <package> build`) and check it finishes without errors.",
    ].join("\n"),
  );
}

function tryPublishPackage(pkg) {
  try {
    execFileSync(
      "pnpm",
      [
        "publish",
        "--access",
        "public",
        "--tag",
        distTagForVersion(pkg.version),
        "--publish-branch",
        "main",
      ],
      { cwd: pkg.dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    console.log(`Republished ${pkg.name}@${pkg.version}.`);
  } catch (error) {
    const output = `${error.stdout ?? ""}${error.stderr ?? ""}${error.message ?? ""}`;
    if (isRetryableStagedPublishError(output)) {
      console.log(
        `${pkg.name}@${pkg.version} is staged on the registry; waiting for it to finalize.`,
      );
      return;
    }
    throw new Error(`Failed to republish ${pkg.name}@${pkg.version}:\n${output}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits for every version to be visible, and publishes the ones that are missing. A package that
 * npm rejects does not hold back the others: the rest of the release would stay unpublished while
 * packages that are already out depend on it. Returns the rejected packages with their errors.
 */
async function verifyAndRetryPublishes(
  packages,
  { isVisible = isVersionVisible, publish = tryPublishPackage, wait = sleep } = {},
) {
  const rejected = [];
  let missing = packages;
  for (let attempt = 1; attempt <= VERIFY_ATTEMPTS; attempt += 1) {
    missing = missing.filter((pkg) => !isVisible(pkg.name, pkg.version));
    if (missing.length === 0) return rejected;

    console.log(
      `${missing.length} package(s) not yet visible on the registry (attempt ${attempt}/${VERIFY_ATTEMPTS}): ${missing
        .map((pkg) => pkg.name)
        .join(", ")}`,
    );
    for (const pkg of missing) {
      try {
        publish(pkg);
      } catch (error) {
        console.error(error.message);
        rejected.push({ pkg, error });
      }
    }
    missing = missing.filter((pkg) => !rejected.some((entry) => entry.pkg === pkg));
    if (missing.length > 0 && attempt < VERIFY_ATTEMPTS) await wait(VERIFY_DELAY_MS);
  }

  missing = missing.filter((pkg) => !isVisible(pkg.name, pkg.version));
  if (missing.length > 0) {
    throw new Error(
      [
        ...(rejected.length > 0 ? [describeRejectedPackages(rejected), ""] : []),
        `Timed out waiting for ${missing.length} package(s) to become visible on the registry:`,
        ...missing.map((pkg) => `- ${pkg.name}@${pkg.version}`),
        "Once the registry finalizes them, resume with: node scripts/publish-beta.js --verify-only",
      ].join("\n"),
    );
  }
  return rejected;
}

function describeRejectedPackages(rejected) {
  const needsTrustedPublisher = rejected.some(({ error }) => /\bENEEDAUTH\b/.test(error.message));
  return [
    `npm rejected ${rejected.length} package(s):`,
    ...rejected.map(({ pkg, error }) => {
      const code = /\bnpm (?:error|ERR!) code (\S+)/i.exec(error.message)?.[1];
      return `- ${pkg.name}@${pkg.version}${code ? ` (${code})` : ""}`;
    }),
    ...(needsTrustedPublisher
      ? [
          "ENEEDAUTH in the workflow means that the package has no trusted publisher on npm. Add it as RELEASING.md describes, then re-run the workflow.",
        ]
      : []),
  ].join("\n");
}

// A registry can list a version before its tarball is available. Once the version
// exists, retry only the download, never the publish.
async function verifyTarballs(packages, { exec = execFileSync, wait = sleep } = {}) {
  const pending = new Map(packages.map(({ name, version }) => [`${name}@${version}`, undefined]));
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "farm-verify-tarballs-"));
  try {
    for (let attempt = 1; pending.size > 0; attempt++) {
      for (const [spec, previousError] of pending) {
        try {
          // ETARGET means npm cached a version list that predates this release.
          // A missing tarball can reuse the metadata in this run's fresh cache.
          exec(
            "npm",
            [
              "pack",
              spec,
              "--dry-run",
              "--ignore-scripts",
              "--cache",
              cache,
              previousError === "ETARGET" ? "--prefer-online" : "--prefer-offline",
              "--loglevel=error",
              "--fetch-retries=0",
              "--fetch-timeout=30000",
            ],
            { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] },
          );
          pending.delete(spec);
        } catch (error) {
          const code = /\bnpm (?:error|ERR!) code (\S+)/i.exec(error.stderr || error.message)?.[1];
          const unavailable =
            /^(E404|ETARGET|E408|E429|E5\d\d|ECONNRESET|ETIMEDOUT|EAI_AGAIN)$/.test(code);
          if (!unavailable || attempt === VERIFY_ATTEMPTS) {
            throw new Error(
              `Could not download ${spec}. Check the registry and rerun verification with \`--verify-only\`.\n${error.message}`,
              { cause: error },
            );
          }
          pending.set(spec, code);
        }
      }
      if (pending.size > 0) {
        console.warn(
          `Waiting for tarballs (attempt ${attempt}/${VERIFY_ATTEMPTS}): ${[...pending.keys()].join(", ")}`,
        );
        await wait(VERIFY_DELAY_MS);
      }
    }
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
}

/** Publishes every package that is missing from npm. Returns the ones npm rejects. */
async function publishAndVerify(packages, { verifyOnly }) {
  if (!verifyOnly) {
    for (const [tag, group] of groupPackagesByDistTag(packages)) {
      try {
        run("pnpm", publishArgs(group, tag));
      } catch {
        // A partial bulk publish is recoverable: verification below finds the
        // gaps and retries them individually.
        console.warn(
          `Bulk publish for the ${tag} tag exited with an error; verifying per-package state.`,
        );
      }
    }
  }

  const rejected = await verifyAndRetryPublishes(packages);
  await verifyTarballs(packages.filter((pkg) => !rejected.some((entry) => entry.pkg === pkg)));
  return rejected;
}

/** Publishes the starters' package after the packages they install, or not at all without them. */
async function publishInOrder(packages, publishGroup, starterName = "@farm.js/create-app") {
  const starters = packages.filter((pkg) => pkg.name === starterName);
  const rejected = await publishGroup(packages.filter((pkg) => !starters.includes(pkg)));
  if (rejected.length > 0) {
    throw new Error(
      [
        describeRejectedPackages(rejected),
        `This run did not publish ${starterName}, because its starters may install them.`,
      ].join("\n"),
    );
  }
  const rejectedStarters = await publishGroup(starters);
  if (rejectedStarters.length > 0) throw new Error(describeRejectedPackages(rejectedStarters));
}

async function main(args = process.argv.slice(2)) {
  const options = parsePublishBetaArgs(args);
  if (options.help) {
    console.log(helpText);
    return;
  }

  const packages = readPublicPackages();
  if (packages.length === 0) {
    throw new Error("No public packages found under packages/.");
  }

  // Before the dry run too: it is the last look at the tarballs before a real publish.
  if (!options.verifyOnly) assertPackagesBuilt(packages);
  if (!options.dryRun) assertStableCoreDependencies(packages);

  if (options.dryRun) {
    for (const [tag, group] of groupPackagesByDistTag(packages)) {
      run("pnpm", publishArgs(group, tag, ["--dry-run", "--no-git-checks"]));
    }
    return;
  }

  await publishInOrder(packages, (group) => publishAndVerify(group, options));
  run("pnpm", ["run", "dist-tags:promote-betas"]);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}

module.exports = {
  describeRejectedPackages,
  distTagForVersion,
  groupPackagesByDistTag,
  findStableCoreDependencyMismatches,
  assertStableCoreDependencies,
  assertPackagesBuilt,
  findMissingEntryFiles,
  manifestEntryFiles,
  isMissingRegistryVersion,
  isVersionVisible,
  isRetryableStagedPublishError,
  parsePublishBetaArgs,
  publishArgs,
  publishInOrder,
  verifyAndRetryPublishes,
  verifyTarballs,
};
