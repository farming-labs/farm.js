import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ResolvedFarmConfig } from "../config";
import { createBundledEnv } from "../env";
import { getFarmSourceRoots } from "../source-roots";
import { FARM_VERSION } from "../version";

const SCHEMA_VERSION = 2;
const MAX_TRACKED_INPUT_FILES = 25_000;
const MAX_TRACKED_OUTPUT_FILES = 25_000;
/**
 * Files modified within this window of build start/completion also record a content SHA-256 so
 * same-size edits made within a coarse filesystem mtime tick cannot produce a false cache hit.
 */
const RECENT_MTIME_WINDOW_MS = 2_500;

/**
 * Process environment variables that never affect build output (runner/telemetry/terminal noise).
 * Every other `process.env` variable is fingerprinted so arbitrary user env reads invalidate.
 */
const IGNORED_ENV_KEYS = new Set([
  "_",
  "COLORTERM",
  "DISPLAY",
  "FARM_BUILD_CACHE",
  "FARM_BUILD_SCALE_RUSAGE",
  "FARM_TELEMETRY_DISABLED",
  "FARM_VERBOSE",
  "FORCE_COLOR",
  "LANG",
  "NO_COLOR",
  "NODE_OPTIONS",
  "OLDPWD",
  "PWD",
  "SHELL",
  "SHLVL",
  "TERM",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "TERM_SESSION_ID",
  "TMPDIR",
]);

const IGNORED_ENV_PREFIXES = ["ITERM_", "LC_", "SSH_", "VSCODE_", "WT_", "__CF"];

const FARM_CONFIG_CANDIDATES = [
  "farm.config.ts",
  "farm.config.mts",
  "farm.config.mjs",
  "farm.config.js",
  "farm.config.cjs",
  "config.ts",
  "config.mts",
  "config.mjs",
  "config.js",
];

const ROOT_CONFIG_FILES = [
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
  ...FARM_CONFIG_CANDIDATES,
  "postcss.config.js",
  "postcss.config.cjs",
  "postcss.config.mjs",
  "postcss.config.ts",
  "tailwind.config.js",
  "tailwind.config.cjs",
  "tailwind.config.mjs",
  "tailwind.config.ts",
  ".env",
  ".env.local",
  ".env.production",
  ".env.production.local",
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];

const HASHED_ROOT_FILES = new Set([
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
  ...FARM_CONFIG_CANDIDATES,
  ".env",
  ".env.local",
  ".env.production",
  ".env.production.local",
]);

const NODE_MODULES_SENTINELS = [
  "node_modules",
  path.join("node_modules", ".modules.yaml"),
  path.join("node_modules", ".package-lock.json"),
  path.join("node_modules", ".pnpm", "lock.yaml"),
];

const SKIPPED_WALK_DIRS = new Set([".git", ".farm", "node_modules", ".turbo", ".next", ".nuxt"]);

const SELF_PACKAGE_NAMES = new Set(["@farm.js/core", "@farm.js/cli", "@farm.js/create-farm"]);

const DYNAMIC_CONFIG_PATTERN =
  /\b(?:Date|Math\.random|fetch|exec|execSync|spawn|spawnSync|readFile|readFileSync|readdir|readdirSync)\b/;
const RELATIVE_IMPORT_PATTERN = /\b(?:from|import|require)\s*\(?\s*["']\./;

type FileStamp = [
  filePath: string,
  size: number,
  mtimeMs: number,
  ctimeMs: number,
  sha256?: string,
];

type DirStamp = [dirPath: string, entryCount: number, mtimeMs: number, ctimeMs: number];

interface StoredCliMetadata {
  fastPath: boolean;
  preset: string | null;
  target: string | null;
  startManifestPath: string;
  startManifestStamp: string;
}

interface StoredBuildManifest {
  schema: number;
  farm: string;
  nodeVersion: string;
  platform: string;
  coreStamp: string;
  preset: string;
  deployOutputDir: string;
  processEnvHash: string;
  configHash: string;
  inputRoots: string[];
  rootSentinels: Array<[target: string, stamp: string]>;
  inputDirs: DirStamp[];
  inputFiles: FileStamp[];
  outputDirs: DirStamp[];
  outputFiles: FileStamp[];
  cli?: StoredCliMetadata;
}

export interface FarmBuildCacheTargets {
  root: string;
  preset: string;
  srcDir: string;
  distDir: string;
  deployTarget?: string;
  outputDir: string;
  deployOutputDir: string;
}

export interface FarmBuildCacheContext {
  config: ResolvedFarmConfig;
  targets: FarmBuildCacheTargets;
  universal: boolean;
}

export interface FarmCliBuildCacheOptions {
  preset?: string;
  target?: string;
}

export interface FarmCliBuildCacheHit {
  preset: string;
  deployOutputDir: string;
}

export function resolveFarmBuildCacheFile(root: string, distDir = ".farm"): string {
  return path.resolve(root, distDir, "cache", "build-manifest.json");
}

function isPlainJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.every((item) => isPlainJsonValue(item, depth + 1));
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  return Object.values(value as Record<string, unknown>).every((item) =>
    isPlainJsonValue(item, depth + 1),
  );
}

/**
 * The whole-build cache is opt-in (`FARM_BUILD_CACHE=1`). A hit skips the entire build, so any
 * input the cache does not stamp leaves stale output in place, and it does not stamp them all
 * yet: files imported from outside the source, public and workspace-package folders, workspace
 * packages hoisted to the workspace root, edits inside `node_modules`, `tsconfig` `extends`
 * chains, config fields outside the hashed set and the files `farm.config` imports.
 */
export function isFarmBuildCacheEnabled(): boolean {
  return process.env.FARM_BUILD_CACHE === "1";
}

/**
 * Determine whether a build is pure enough for the whole-build cache. Any build with custom
 * plugins, Vite plugins, docs adapters, mobile targets, or desktop builds always executes
 * the full pipeline.
 */
export function isFarmBuildCacheEligible(context: FarmBuildCacheContext): boolean {
  if (!isFarmBuildCacheEnabled()) return false;
  if (!context.universal) return false;

  const { config } = context;
  if ((config.plugins?.length ?? 0) > 0) return false;
  if (config.docs?.enabled) return false;
  if (config.mobile || config.mobileShells) return false;
  if (config.desktop) return false;
  if (config.vite) {
    if (Array.isArray(config.vite.plugins) && config.vite.plugins.length > 0) return false;
    if (!isPlainJsonValue(config.vite)) return false;
  }

  return true;
}

function getCurrentModuleFile(): string | undefined {
  if (typeof __filename === "string" && __filename.length > 0) {
    return __filename;
  }
  try {
    if (typeof import.meta?.url === "string" && import.meta.url.length > 0) {
      return fileURLToPath(import.meta.url);
    }
  } catch {
    // Fall through.
  }
  return undefined;
}

function findCorePackageRoot(): string | null {
  try {
    const currentFile = getCurrentModuleFile();
    if (!currentFile) return null;
    let dir = path.dirname(currentFile);
    for (let depth = 0; depth < 6; depth++) {
      const pkgPath = path.join(dir, "package.json");
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { name?: string };
          if (pkg.name === "@farm.js/core") return dir;
        } catch {
          // Keep walking up.
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Ignore resolution failures.
  }
  return null;
}

function stampAny(target: string, includeContentHash = false): string {
  try {
    const stat = fs.statSync(target, { throwIfNoEntry: false });
    if (!stat) return "missing";
    if (stat.isDirectory()) {
      return `d:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    }
    if (includeContentHash && stat.isFile() && stat.size <= 256 * 1024) {
      const hash = hashFileSync(target);
      if (hash) return `f:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${hash}`;
    }
    return `f:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch {
    return "missing";
  }
}

/**
 * Compute an identical stamp for `@farm.js/core` whether called from `config-runtime` (CJS/ESM)
 * or `build-runtime` (ESM), invalidating immediately whenever `@farm.js/core` is rebuilt.
 */
function getCoreDistStamp(): string {
  const pkgRoot = findCorePackageRoot();
  if (!pkgRoot) return `unknown:${FARM_VERSION}`;
  const files = [
    path.join(pkgRoot, "package.json"),
    path.join(pkgRoot, "dist", "internal", "build-runtime.mjs"),
    path.join(pkgRoot, "dist", "internal", "config-runtime.mjs"),
  ];
  return files.map((file) => `${file}=${stampAny(file)}`).join("|");
}

function stableJsonStringify(value: unknown): string {
  if (value === null || value === undefined || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJsonStringify).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJsonStringify(v)}`).join(",")}}`;
}

function fingerprintProcessEnv(): string {
  const keys = Object.keys(process.env)
    .filter(
      (key) =>
        !IGNORED_ENV_KEYS.has(key) &&
        !IGNORED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix)),
    )
    .sort();
  const hash = crypto.createHash("sha256");
  for (const key of keys) {
    hash.update(`${key}=${process.env[key] ?? ""}\0`);
  }
  return hash.digest("hex");
}

async function computeBuildConfigHash(
  context: FarmBuildCacheContext,
  processEnvHash: string,
): Promise<string | null> {
  const { config, targets } = context;
  let redirects: unknown;
  let rewrites: unknown;
  let headers: unknown;
  try {
    [redirects, rewrites, headers] = await Promise.all([
      config.redirects(),
      config.rewrites(),
      config.headers(),
    ]);
  } catch {
    return null;
  }

  const explicitDeploymentId =
    typeof config.deploymentId === "string" && !/^build-\d{13}$/.test(config.deploymentId)
      ? config.deploymentId
      : null;

  const serializableConfig = {
    targets,
    explicitDeploymentId,
    basePath: config.basePath,
    trailingSlash: config.trailingSlash,
    publicDir: config.publicDir,
    publicRuntimeConfig: config.publicRuntimeConfig,
    experimental: config.experimental,
    mdx: config.mdx,
    i18n: config.i18n,
    images: config.images,
    api: config.api,
    server: config.server,
    cache: config.cache,
    openapi: config.openapi,
    agent: config.agent,
    storage: config.storage,
    layers: config.layers,
    integrations: config.integrations,
    renderer: {
      name: config.renderer.name,
      componentExtensions: config.renderer.componentExtensions,
    },
    suppressLintOnLink: config.suppressLintOnLink,
    security: config.security,
    vite: config.vite ?? null,
    bundledEnv: createBundledEnv(config.env),
    redirects,
    rewrites,
    headers,
    processEnvHash,
  };

  if (!isPlainJsonValue(serializableConfig)) return null;

  return crypto.createHash("sha256").update(stableJsonStringify(serializableConfig)).digest("hex");
}

function collectRootSentinels(projectRoot: string): Array<[target: string, stamp: string]> {
  const roots: string[] = [];
  let dir = path.resolve(projectRoot);
  for (let depth = 0; depth < 6; depth++) {
    roots.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    if (
      depth > 0 &&
      (fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) ||
        fs.existsSync(path.join(dir, ".git")))
    ) {
      break;
    }
    dir = parent;
  }

  const sentinels: Array<[string, string]> = [];
  for (const rootDir of roots) {
    for (const rel of ROOT_CONFIG_FILES) {
      const target = path.join(rootDir, rel);
      sentinels.push([target, stampAny(target, HASHED_ROOT_FILES.has(rel))]);
    }
    for (const rel of NODE_MODULES_SENTINELS) {
      const target = path.join(rootDir, rel);
      sentinels.push([target, stampAny(target)]);
    }
  }
  return sentinels;
}

/**
 * Determine whether the project's config file is self-contained and free of non-deterministic
 * runtime calls, so the CLI can safely skip loading Vite and evaluating `farm.config.*` when the
 * config file, environment, inputs, and outputs are all byte-for-byte unchanged.
 */
function isFarmConfigFilePureForCliFastPath(projectRoot: string): boolean {
  for (const rel of FARM_CONFIG_CANDIDATES) {
    const fullPath = path.join(projectRoot, rel);
    if (!fs.existsSync(fullPath)) continue;
    let source: string;
    try {
      source = fs.readFileSync(fullPath, "utf8");
    } catch {
      return false;
    }
    if (DYNAMIC_CONFIG_PATTERN.test(source)) return false;
    if (RELATIVE_IMPORT_PATTERN.test(source)) return false;
    return true;
  }
  return false;
}

/**
 * Discover linked workspace packages inside `<projectRoot>/node_modules` whose real path lives
 * outside `node_modules` (e.g. monorepo packages like `@bench/ui -> ../../packages/ui`).
 */
function discoverLinkedWorkspacePackageDirs(projectRoot: string): string[] {
  const nodeModulesDir = path.join(projectRoot, "node_modules");
  let topEntries: fs.Dirent[];
  try {
    topEntries = fs.readdirSync(nodeModulesDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const linkedDirs = new Set<string>();
  const inspectCandidate = (packageName: string, entryPath: string, entry: fs.Dirent) => {
    if (SELF_PACKAGE_NAMES.has(packageName)) return;
    if (!entry.isSymbolicLink()) return;
    let realDir: string;
    try {
      realDir = fs.realpathSync(entryPath);
    } catch {
      return;
    }
    if (`${realDir}${path.sep}`.includes(`${path.sep}node_modules${path.sep}`)) return;
    const stat = fs.statSync(realDir, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      linkedDirs.add(realDir);
    }
  };

  for (const entry of topEntries) {
    if (entry.name.startsWith(".")) continue;
    const entryPath = path.join(nodeModulesDir, entry.name);
    if (entry.name.startsWith("@") && entry.isDirectory()) {
      let scopedEntries: fs.Dirent[];
      try {
        scopedEntries = fs.readdirSync(entryPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const scoped of scopedEntries) {
        if (scoped.name.startsWith(".")) continue;
        inspectCandidate(`${entry.name}/${scoped.name}`, path.join(entryPath, scoped.name), scoped);
      }
      continue;
    }
    inspectCandidate(entry.name, entryPath, entry);
  }

  return Array.from(linkedDirs).sort();
}

function hashFileSync(filePath: string): string | undefined {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
  } catch {
    return undefined;
  }
}

function walkTreeSnapshot(
  rootDirs: readonly string[],
  options: {
    maxFiles: number;
    skipDirs: ReadonlySet<string>;
    hashRecentBeforeMs?: number;
  },
): { dirs: DirStamp[]; files: FileStamp[] } | null {
  const dirs: DirStamp[] = [];
  const files: FileStamp[] = [];
  const visitedRealDirs = new Set<string>();

  const walk = (dirPath: string, realDir: string, precomputedStat?: fs.Stats): boolean => {
    const dirStat = precomputedStat ?? fs.statSync(dirPath, { throwIfNoEntry: false });
    if (!dirStat || !dirStat.isDirectory()) return true;

    if (visitedRealDirs.has(realDir)) return true;
    visitedRealDirs.add(realDir);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return false;
    }

    dirs.push([dirPath, dirStat.size, dirStat.mtimeMs, dirStat.ctimeMs]);

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (options.skipDirs.has(entry.name)) continue;
        if (!walk(fullPath, path.join(realDir, entry.name))) return false;
        continue;
      }
      if (entry.isFile()) {
        const stat = fs.statSync(fullPath, { throwIfNoEntry: false });
        if (!stat) return false;
        const sha256 =
          options.hashRecentBeforeMs !== undefined &&
          Math.abs(options.hashRecentBeforeMs - stat.mtimeMs) <= RECENT_MTIME_WINDOW_MS
            ? hashFileSync(fullPath)
            : undefined;
        files.push(
          sha256
            ? [fullPath, stat.size, stat.mtimeMs, stat.ctimeMs, sha256]
            : [fullPath, stat.size, stat.mtimeMs, stat.ctimeMs],
        );
        if (files.length > options.maxFiles) return false;
        continue;
      }
      if (entry.isSymbolicLink()) {
        const stat = fs.statSync(fullPath, { throwIfNoEntry: false });
        if (!stat) continue;
        if (stat.isDirectory()) {
          if (options.skipDirs.has(entry.name)) continue;
          let targetRealDir: string;
          try {
            targetRealDir = fs.realpathSync(fullPath);
          } catch {
            continue;
          }
          if (!walk(fullPath, targetRealDir, stat)) return false;
        } else if (stat.isFile()) {
          const sha256 =
            options.hashRecentBeforeMs !== undefined &&
            Math.abs(options.hashRecentBeforeMs - stat.mtimeMs) <= RECENT_MTIME_WINDOW_MS
              ? hashFileSync(fullPath)
              : undefined;
          files.push(
            sha256
              ? [fullPath, stat.size, stat.mtimeMs, stat.ctimeMs, sha256]
              : [fullPath, stat.size, stat.mtimeMs, stat.ctimeMs],
          );
          if (files.length > options.maxFiles) return false;
        }
      }
    }
    return true;
  };

  for (const dir of rootDirs) {
    const dirStat = fs.statSync(dir, { throwIfNoEntry: false });
    if (!dirStat || !dirStat.isDirectory()) continue;
    let realDir: string;
    try {
      realDir = fs.realpathSync(dir);
    } catch {
      continue;
    }
    if (!walk(dir, realDir, dirStat)) return null;
  }

  return { dirs, files };
}

function collectInputRootDirs(context: FarmBuildCacheContext): string[] {
  const dirs = new Set<string>();
  const { config, targets } = context;

  for (const sourceRoot of getFarmSourceRoots(config)) {
    dirs.add(path.resolve(sourceRoot.root, sourceRoot.srcDir));
  }
  const publicDir = path.resolve(targets.root, config.publicDir || "public");
  if (fs.existsSync(publicDir)) {
    dirs.add(publicDir);
  }
  for (const linkedDir of discoverLinkedWorkspacePackageDirs(targets.root)) {
    dirs.add(linkedDir);
  }
  return Array.from(dirs).sort();
}

function collectOutputTargets(targets: FarmBuildCacheTargets): {
  dirs: string[];
  extraFiles: string[];
} {
  const distRoot = path.resolve(targets.root, targets.distDir);
  const dirs = [targets.deployOutputDir];
  const clientDir = path.join(distRoot, "client");
  if (fs.existsSync(clientDir) && !clientDir.startsWith(targets.deployOutputDir)) {
    dirs.push(clientDir);
  }
  const extraFiles = [
    path.join(distRoot, "route-runtime-manifest.json"),
    path.join(distRoot, "client-route-table.json"),
  ];
  return { dirs, extraFiles };
}

function verifyDirsUnchanged(dirs: readonly DirStamp[]): boolean {
  for (const [dirPath, size, mtimeMs, ctimeMs] of dirs) {
    const stat = fs.statSync(dirPath, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory()) return false;
    if (stat.size !== size || stat.mtimeMs !== mtimeMs || stat.ctimeMs !== ctimeMs) return false;
  }
  return true;
}

function verifyFilesUnchanged(files: readonly FileStamp[]): boolean {
  for (const [filePath, size, mtimeMs, ctimeMs, sha256] of files) {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) return false;
    if (stat.size !== size || stat.mtimeMs !== mtimeMs || stat.ctimeMs !== ctimeMs) return false;
    if (sha256 !== undefined) {
      if (hashFileSync(filePath) !== sha256) return false;
    }
  }
  return true;
}

function verifyRootSentinels(sentinels: ReadonlyArray<[string, string]>): boolean {
  for (const [target, expectedStamp] of sentinels) {
    const includeHash = HASHED_ROOT_FILES.has(path.basename(target));
    if (stampAny(target, includeHash) !== expectedStamp) return false;
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStoredManifest(file: string): StoredBuildManifest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.schema !== SCHEMA_VERSION || raw.farm !== FARM_VERSION) {
    return null;
  }
  if (
    typeof raw.nodeVersion !== "string" ||
    typeof raw.platform !== "string" ||
    typeof raw.coreStamp !== "string" ||
    typeof raw.preset !== "string" ||
    typeof raw.deployOutputDir !== "string" ||
    typeof raw.processEnvHash !== "string" ||
    typeof raw.configHash !== "string" ||
    !Array.isArray(raw.inputRoots) ||
    !Array.isArray(raw.rootSentinels) ||
    !Array.isArray(raw.inputDirs) ||
    !Array.isArray(raw.inputFiles) ||
    !Array.isArray(raw.outputDirs) ||
    !Array.isArray(raw.outputFiles)
  ) {
    return null;
  }
  return raw as unknown as StoredBuildManifest;
}

function verifyManifestCommon(manifest: StoredBuildManifest, projectRoot: string): boolean {
  if (
    manifest.nodeVersion !== process.version ||
    manifest.platform !== `${process.platform}-${process.arch}` ||
    manifest.coreStamp !== getCoreDistStamp()
  ) {
    return false;
  }

  if (!verifyRootSentinels(manifest.rootSentinels)) return false;

  // Ensure no newly linked workspace packages appeared under node_modules.
  const manifestInputDirSet = new Set(manifest.inputDirs.map(([dirPath]) => dirPath));
  for (const linkedDir of discoverLinkedWorkspacePackageDirs(projectRoot)) {
    if (!manifestInputDirSet.has(linkedDir)) return false;
  }

  if (!verifyDirsUnchanged(manifest.inputDirs)) return false;
  if (!verifyFilesUnchanged(manifest.inputFiles)) return false;
  if (manifest.outputFiles.length === 0) return false;
  if (!verifyDirsUnchanged(manifest.outputDirs)) return false;
  if (!verifyFilesUnchanged(manifest.outputFiles)) return false;

  return true;
}

/**
 * Lightweight CLI-level fast path called before loading Vite, Rolldown, Nitro, or evaluating
 * `farm.config.*`. Only hits when the previous build recorded a pure, self-contained config file
 * and every config, env, input, workspace-package, and output stamp still matches.
 */
export function checkFarmCliBuildCacheHit(
  root: string,
  options: FarmCliBuildCacheOptions = {},
): FarmCliBuildCacheHit | null {
  if (!isFarmBuildCacheEnabled()) return null;

  const resolvedRoot = path.resolve(root);
  const manifest = readStoredManifest(resolveFarmBuildCacheFile(resolvedRoot));
  if (!manifest?.cli?.fastPath) return null;

  if (
    manifest.cli.preset !== (options.preset ?? null) ||
    manifest.cli.target !== (options.target ?? null)
  ) {
    return null;
  }

  if (manifest.processEnvHash !== fingerprintProcessEnv()) return null;
  if (stampAny(manifest.cli.startManifestPath, true) !== manifest.cli.startManifestStamp) {
    return null;
  }

  if (!verifyManifestCommon(manifest, resolvedRoot)) return null;

  return {
    preset: manifest.preset,
    deployOutputDir: manifest.deployOutputDir,
  };
}

/**
 * Attach CLI flags and the start-manifest stamp to a freshly written build manifest so a
 * subsequent `farm build` invocation can verify and skip loading Vite/Nitro entirely.
 */
export async function finalizeFarmCliBuildCache(
  root: string,
  distDir: string,
  options: FarmCliBuildCacheOptions = {},
): Promise<void> {
  if (!isFarmBuildCacheEnabled()) return;

  const resolvedRoot = path.resolve(root);
  const cacheFile = resolveFarmBuildCacheFile(resolvedRoot, distDir);
  const manifest = readStoredManifest(cacheFile);
  if (!manifest) return;

  const startManifestPath = path.join(resolvedRoot, ".farm", "start.json");
  const startManifestStamp = stampAny(startManifestPath, true);
  if (startManifestStamp === "missing") return;

  const updated: StoredBuildManifest = {
    ...manifest,
    cli: {
      fastPath: distDir === ".farm" && isFarmConfigFilePureForCliFastPath(resolvedRoot),
      preset: options.preset ?? null,
      target: options.target ?? null,
      startManifestPath,
      startManifestStamp,
    },
  };

  const temporary = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.writeFile(temporary, JSON.stringify(updated));
    await fs.promises.rename(temporary, cacheFile);
  } catch {
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
  }
}

/**
 * Check whether the previous production build's outputs on disk are guaranteed identical for the
 * current config, environment, input trees, linked workspace packages, and dependencies.
 */
export async function checkFarmBuildCacheHit(context: FarmBuildCacheContext): Promise<boolean> {
  if (!isFarmBuildCacheEligible(context)) return false;

  const cacheFile = resolveFarmBuildCacheFile(context.targets.root, context.targets.distDir);
  const manifest = readStoredManifest(cacheFile);
  if (!manifest) return false;

  const processEnvHash = fingerprintProcessEnv();
  if (manifest.processEnvHash !== processEnvHash) return false;

  const configHash = await computeBuildConfigHash(context, processEnvHash);
  if (!configHash || manifest.configHash !== configHash) return false;

  // Ensure every configured input root (srcDir, layers, publicDir, linked packages) is tracked.
  const currentInputRoots = collectInputRootDirs(context);
  const manifestInputDirSet = new Set(manifest.inputDirs.map(([dirPath]) => dirPath));
  for (const rootDir of currentInputRoots) {
    if (!manifestInputDirSet.has(rootDir)) return false;
  }

  return verifyManifestCommon(manifest, path.resolve(context.targets.root));
}

/**
 * Snapshot all inputs and outputs of a completed pure production build so an unchanged subsequent
 * build can verify and skip redundant bundling and prerendering.
 */
export async function writeFarmBuildCacheManifest(
  context: FarmBuildCacheContext,
  buildCompletedAtMs = Date.now(),
): Promise<void> {
  if (!isFarmBuildCacheEligible(context)) return;

  const processEnvHash = fingerprintProcessEnv();
  const configHash = await computeBuildConfigHash(context, processEnvHash);
  if (!configHash) return;

  const inputRootDirs = collectInputRootDirs(context);
  const inputSnapshot = walkTreeSnapshot(inputRootDirs, {
    maxFiles: MAX_TRACKED_INPUT_FILES,
    skipDirs: SKIPPED_WALK_DIRS,
    hashRecentBeforeMs: buildCompletedAtMs,
  });
  if (!inputSnapshot) return;

  const { dirs: outputRootDirs, extraFiles: outputExtraFiles } = collectOutputTargets(
    context.targets,
  );
  const outputSnapshot = walkTreeSnapshot(outputRootDirs, {
    maxFiles: MAX_TRACKED_OUTPUT_FILES,
    skipDirs: new Set<string>(),
  });
  if (!outputSnapshot || outputSnapshot.files.length === 0) return;

  const outputFiles = [...outputSnapshot.files];
  for (const extraFile of outputExtraFiles) {
    const stat = fs.statSync(extraFile, { throwIfNoEntry: false });
    if (stat?.isFile()) {
      outputFiles.push([extraFile, stat.size, stat.mtimeMs, stat.ctimeMs]);
    }
  }

  const manifest: StoredBuildManifest = {
    schema: SCHEMA_VERSION,
    farm: FARM_VERSION,
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    coreStamp: getCoreDistStamp(),
    preset: context.targets.preset,
    deployOutputDir: context.targets.deployOutputDir,
    processEnvHash,
    configHash,
    inputRoots: inputRootDirs,
    rootSentinels: collectRootSentinels(context.targets.root),
    inputDirs: inputSnapshot.dirs,
    inputFiles: inputSnapshot.files,
    outputDirs: outputSnapshot.dirs,
    outputFiles,
  };

  const cacheFile = resolveFarmBuildCacheFile(context.targets.root, context.targets.distDir);
  const temporary = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.promises.writeFile(temporary, JSON.stringify(manifest));
    await fs.promises.rename(temporary, cacheFile);
  } catch {
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
  }
}
