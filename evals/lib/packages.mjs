// Where an eval's @farm.js packages come from, shared by the sandbox setup and the fixture check.
//
// - Packed (the default): tarballs of this checkout's built packages, written by
//   `node scripts/pack-packages.mjs` to `.packages/`. This grades the code in the checkout.
// - Published: `FARM_EVAL_VERSION=<version>` installs that version from npm instead.
//
// Neither falls back to the other. Grading a published release when you meant the checkout,
// or the reverse, would report results for code you did not run.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EVALS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPOSITORY_ROOT = resolve(EVALS_DIR, "..");
export const PACKED_DIR = join(EVALS_DIR, ".packages");
/** Where tarballs land inside an app, relative to its root. */
export const APP_PACKAGES_DIR = ".farm-packages";

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * @typedef {{ kind: "packed", dir: string, packages: Record<string, string> }} PackedSource
 * @typedef {{ kind: "published", version: string }} PublishedSource
 * @typedef {PackedSource | PublishedSource} PackageSource
 */

/**
 * @param {{ version?: string, dir?: string }} [options] `version` is usually FARM_EVAL_VERSION.
 * @returns {PackageSource}
 */
export function resolvePackageSource({ version, dir = PACKED_DIR } = {}) {
  if (version) {
    if (!VERSION_PATTERN.test(version)) {
      throw new Error(
        `FARM_EVAL_VERSION must be an exact published version such as 0.2.8, not "${version}".`,
      );
    }
    return { kind: "published", version };
  }
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `No packed @farm.js packages in ${dir}. Run \`pnpm build\` at the repository root, then \`node evals/scripts/pack-packages.mjs\`, or set FARM_EVAL_VERSION to grade a published version.`,
    );
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  return { kind: "packed", dir, packages: manifest.packages };
}

/** The @farm.js packages a manifest declares directly. */
export function farmDependencies(manifest) {
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter((name) =>
    name.startsWith("@farm.js/"),
  );
}

/**
 * Point an app manifest at the package source. Packed sources pin every packed package, direct
 * or transitive, to its tarball through npm `overrides`; npm requires a direct dependency and its
 * override to use the same spec.
 */
export function pinFarmPackages(manifest, source) {
  const next = structuredClone(manifest);
  const declared = farmDependencies(manifest);
  if (source.kind === "published") {
    for (const field of ["dependencies", "devDependencies"]) {
      for (const name of Object.keys(next[field] ?? {})) {
        if (name.startsWith("@farm.js/")) next[field][name] = source.version;
      }
    }
    return next;
  }

  const missing = declared.filter((name) => !source.packages[name]);
  if (missing.length > 0) {
    throw new Error(
      `The app depends on ${missing.join(", ")}, which ${source.dir} does not contain. Re-run \`node evals/scripts/pack-packages.mjs\`.`,
    );
  }
  const specs = Object.fromEntries(
    Object.entries(source.packages).map(([name, file]) => [
      name,
      `file:./${APP_PACKAGES_DIR}/${file}`,
    ]),
  );
  for (const field of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(next[field] ?? {})) {
      if (specs[name]) next[field][name] = specs[name];
    }
  }
  next.overrides = { ...next.overrides, ...specs };
  return next;
}

/** The tarballs a packed source installs, as `{ path, content }` relative to the app root. */
export function packedFiles(source) {
  if (source.kind !== "packed") return [];
  return Object.values(source.packages).map((file) => ({
    path: `${APP_PACKAGES_DIR}/${file}`,
    content: readFileSync(join(source.dir, file)),
  }));
}

/**
 * Pack the built workspace packages the fixtures depend on, plus every @farm.js package they
 * reach, into `dir`. Reuses the packed-app smoke test's packing so both grade the same artifacts.
 * Packages this workspace does not publish, such as @farm.js/islx, install from npm.
 */
export function packWorkspacePackages({
  dir = PACKED_DIR,
  fixtures = listFixtures(),
  root = REPOSITORY_ROOT,
} = {}) {
  const require = createRequire(import.meta.url);
  const { readPublicPackages } = require(join(REPOSITORY_ROOT, "scripts", "public-packages.js"));
  const { collectFarmPackages, packPackage } = require(
    join(REPOSITORY_ROOT, "scripts", "smoke-packed-app.js"),
  );
  const publicPackages = new Map(readPublicPackages(root).map((pkg) => [pkg.name, pkg]));

  const declared = new Set();
  for (const fixture of fixtures) {
    const manifest = JSON.parse(readFileSync(join(fixture.dir, "package.json"), "utf8"));
    for (const name of farmDependencies(manifest)) declared.add(name);
  }
  const unknown = [...declared].filter((name) => !publicPackages.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `Fixtures depend on packages this workspace does not publish: ${unknown.join(", ")}.`,
    );
  }

  const names = collectFarmPackages([...declared], publicPackages);
  const unbuilt = names.filter((name) => {
    const pkg = publicPackages.get(name);
    return pkg.manifest.files?.includes("dist") && !existsSync(join(pkg.dir, "dist"));
  });
  if (unbuilt.length > 0) {
    throw new Error(
      `${unbuilt.join(", ")} ${unbuilt.length === 1 ? "is" : "are"} not built. Run \`pnpm build\` at the repository root first.`,
    );
  }

  // Pack beside the target and swap it in at the end, so a failed pack keeps the last good one.
  const staging = `${dir}.packing-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    const packages = {};
    for (const name of names) {
      packages[name] = basename(packPackage(publicPackages.get(name), staging));
    }
    writeFileSync(join(staging, "manifest.json"), `${JSON.stringify({ packages }, null, 2)}\n`);
    rmSync(dir, { recursive: true, force: true });
    renameSync(staging, dir);
    return { kind: "packed", dir, packages };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * The oldest npm that can install the fixtures. Their grader runs on vitest 5, whose dependency
 * tree crashes npm before 11.6 with "Cannot read properties of null (reading 'edgesOut')". That
 * includes the npm in every Node 22 release; the eval sandbox runs Node 24 with a newer one.
 */
export const MIN_NPM_VERSION = "11.6.0";

/** Whether an `npm --version` output can install the fixtures. */
export function npmCanInstallFixtures(version) {
  const [major, minor] = String(version).trim().split(".").map(Number);
  const [minMajor, minMinor] = MIN_NPM_VERSION.split(".").map(Number);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

/** Every eval fixture: a directory under `evals/evals` with a PROMPT.md. */
export function listFixtures(evalsDir = join(EVALS_DIR, "evals")) {
  return readdirSync(evalsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(evalsDir, entry.name, "PROMPT.md")))
    .map((entry) => ({ name: entry.name, dir: join(evalsDir, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
