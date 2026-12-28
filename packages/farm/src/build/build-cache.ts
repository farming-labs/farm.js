import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ResolvedFarmConfig } from "../config";
import { createBundledEnv } from "../env";
import { FARM_COMPILE_CACHE_DIR } from "../nitro/node-server-entry";
import { generatesFarmVercelDeploymentId } from "../nitro/vercel-skew-protection";
import { getFarmSourceRoots } from "../source-roots";
import { readFarmStampedDirectoryEntries } from "../utils/source-snapshot";
import { FARM_VERSION } from "../version";
import { startFarmBuildRecord, stopFarmBuildRecord, type FarmBuildRecord } from "./build-record";

const SCHEMA_VERSION = 3;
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

/** Directories that never hold build input, skipped wherever a walk meets them. */
const SKIPPED_WALK_DIRS = new Set([
  ".git",
  ".farm",
  "node_modules",
  ".turbo",
  ".next",
  ".nuxt",
  ".output",
  ".vercel",
  ".netlify",
  ".wrangler",
]);

/** Files the operating system writes beside the app's own. */
const SKIPPED_WALK_FILES = new Set([".DS_Store", "Thumbs.db"]);

/** How a module in a project directory is resolved and compiled, by the nearest of each. */
const ANCESTOR_CONFIG_FILES = ["package.json", "tsconfig.json", "jsconfig.json"];
const TSCONFIG_FILE = /^[jt]sconfig(?:\..+)?\.json$/;

/**
 * A module outside the walked app whose stamp is this recent may have changed after the bundle
 * read it, so the build that read it records no manifest.
 */
const MODULE_EDIT_WINDOW_MS = 2_000;

const SELF_PACKAGE_NAMES = new Set(["@farm.js/core", "@farm.js/cli", "@farm.js/create-farm"]);

const DYNAMIC_CONFIG_PATTERN =
  /\b(?:Date|Math\.random|fetch|exec|execSync|spawn|spawnSync|readFile|readFileSync|readdir|readdirSync)\b/;
const IMPORT_SPECIFIER_PATTERN = /\b(?:from|import|require)\s*\(?\s*["'`]([^"'`]+)["'`]/g;

type FileStamp = [
  filePath: string,
  size: number,
  mtimeMs: number,
  ctimeMs: number,
  sha256?: string,
];

/**
 * A file inside `node_modules`. Installing the same package elsewhere links its files again and
 * changes their ctime, so only size and mtime describe its content.
 */
type PackageFileStamp = [filePath: string, size: number, mtimeMs: number];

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
  prerendered: boolean;
  inputRoots: string[];
  rootSentinels: Array<[target: string, stamp: string]>;
  inputDirs: DirStamp[];
  inputFiles: FileStamp[];
  packageFiles: PackageFileStamp[];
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

interface WalkSnapshot {
  dirs: DirStamp[];
  files: FileStamp[];
}

/** A production build the cache watches: what it read, and the app's files before it started. */
export interface FarmBuildCacheSession {
  readonly record: FarmBuildRecord;
  readonly before: WalkSnapshot | null;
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

type FarmBuildCacheMode = "off" | "default" | "all";

/**
 * `FARM_BUILD_CACHE`: unset reuses an unchanged build that prerendered no pages, `1` also reuses
 * one that did, and `0` always builds. A prerendered page can show what no file holds (a CMS, a
 * database, the date), so reusing it is the app's call.
 */
function readFarmBuildCacheMode(): FarmBuildCacheMode {
  const value = process.env.FARM_BUILD_CACHE;
  if (value === undefined || value === "") return "default";
  if (value === "0") return "off";
  if (value === "1") return "all";
  throw new Error(
    `FARM_BUILD_CACHE must be "0" to always build or "1" to also reuse builds that prerender ` +
      `pages; got "${value}".`,
  );
}

/**
 * Whether `farm build` may reuse the previous build. A hit skips the entire build, so the cache
 * stamps what the build read: the app's files outside `node_modules` and its output directories,
 * every module its bundles loaded (workspace packages and files in `node_modules` included) and
 * every file Vite read for one, such as a stylesheet's `@import`s, the folders its
 * `import.meta.glob` calls list, the files `farm.config` imports, `tsconfig` `extends` chains, the
 * whole resolved config, the environment, and the lockfiles. It does not see a native package the server output copies
 * from `node_modules`, or a file outside the app that the build reads without importing it.
 */
export function isFarmBuildCacheEnabled(): boolean {
  return readFarmBuildCacheMode() !== "off";
}

function canReuse(manifest: StoredBuildManifest): boolean {
  return !manifest.prerendered || readFarmBuildCacheMode() === "all";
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
  // Vercel fails a deployment whose custom ID the project has already used.
  if (
    generatesFarmVercelDeploymentId(context.targets.preset, config.deploy?.vercel?.skewProtection)
  ) {
    return false;
  }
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

let cachedCorePackageRoot: string | null | undefined;

function findCorePackageRoot(): string | null {
  if (cachedCorePackageRoot !== undefined) return cachedCorePackageRoot;
  try {
    const currentFile = getCurrentModuleFile();
    if (!currentFile) {
      cachedCorePackageRoot = null;
      return null;
    }
    let dir = path.dirname(currentFile);
    for (let depth = 0; depth < 6; depth++) {
      const pkgPath = path.join(dir, "package.json");
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { name?: string };
          if (pkg.name === "@farm.js/core") {
            cachedCorePackageRoot = dir;
            return dir;
          }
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
  cachedCorePackageRoot = null;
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

const NATIVE_FUNCTION_SOURCE = /\{\s*\[native code\]\s*\}\s*$/;

/**
 * A stable fingerprint of a config value, or `null` for one it cannot describe: a class
 * instance, a native or bound function, a cycle. A function counts by its source; what it closes
 * over comes from the config file and the modules it imports, which are stamped beside the hash.
 */
function fingerprintConfigValue(value: unknown, ancestors: object[] = []): string | null {
  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "boolean":
    case "number":
    case "bigint":
      return `${typeof value}:${String(value)}`;
    case "string":
      return JSON.stringify(value);
    case "symbol":
      return `symbol:${JSON.stringify(value.description ?? "")}`;
    case "function": {
      const source = Function.prototype.toString.call(value);
      return NATIVE_FUNCTION_SOURCE.test(source) ? null : `function:${JSON.stringify(source)}`;
    }
  }
  if (value === null) return "null";
  const object = value as object;
  if (ancestors.includes(object)) return null;
  if (object instanceof RegExp) return `regexp:${JSON.stringify(String(object))}`;
  if (object instanceof Date) return `date:${object.getTime()}`;
  if (object instanceof URL) return `url:${JSON.stringify(object.href)}`;

  ancestors.push(object);
  try {
    const parts: string[] = [];
    let kind: string;
    if (Array.isArray(object)) {
      kind = "array";
      for (const item of object) {
        const part = fingerprintConfigValue(item, ancestors);
        if (part === null) return null;
        parts.push(part);
      }
    } else if (object instanceof Map || object instanceof Set) {
      kind = object instanceof Map ? "map" : "set";
      for (const entry of object.entries()) {
        const part = fingerprintConfigValue(entry, ancestors);
        if (part === null) return null;
        parts.push(part);
      }
    } else {
      const proto = Object.getPrototypeOf(object);
      if (proto !== Object.prototype && proto !== null) return null;
      kind = "object";
      for (const key of Object.keys(object).sort()) {
        const item = (object as Record<string, unknown>)[key];
        if (item === undefined) continue;
        const part = fingerprintConfigValue(item, ancestors);
        if (part === null) return null;
        parts.push(`${JSON.stringify(key)}=${part}`);
      }
    }
    return `${kind}(${parts.join(",")})`;
  } catch {
    // A getter that throws.
    return null;
  } finally {
    ancestors.pop();
  }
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

  // A deployment id Farm.js generated names the build, not an input to it.
  const deploymentId =
    typeof config.deploymentId === "string" && /^build-\d{13}$/.test(config.deploymentId)
      ? undefined
      : config.deploymentId;

  const fingerprint = fingerprintConfigValue({
    config: { ...config, deploymentId },
    targets,
    bundledEnv: createBundledEnv(config.env),
    redirects,
    rewrites,
    headers,
    processEnvHash,
  });
  if (fingerprint === null) return null;
  return crypto.createHash("sha256").update(fingerprint).digest("hex");
}

/**
 * The config files the app loaded and the modules they import, stamped with their content.
 * `null` when they are unknown in this process (a config passed to `build()` as an object) or
 * read the clock, the network or other files as they load.
 */
async function collectConfigFileSentinels(
  context: FarmBuildCacheContext,
): Promise<Array<[target: string, stamp: string]> | null> {
  const { findFarmConfigFile, getFarmConfigFileDependencies } = await import("../layers");
  const configFiles = [
    findFarmConfigFile(context.targets.root),
    ...(context.config.layers ?? []).map((layer) => layer.configFile),
  ].filter((file): file is string => typeof file === "string" && file.length > 0);

  const sentinels: Array<[string, string]> = [];
  for (const configFile of configFiles) {
    const files = getFarmConfigFileDependencies(configFile);
    if (files.length === 0) return null;
    for (const file of files) {
      let source: string;
      try {
        source = fs.readFileSync(file, "utf8");
      } catch {
        return null;
      }
      if (DYNAMIC_CONFIG_PATTERN.test(source)) return null;
      sentinels.push([file, stampAny(file, true)]);
    }
  }
  return sentinels;
}

/** Whether `dir` holds a workspace or repository root, where package resolution stops. */
function isWorkspaceBoundary(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) || fs.existsSync(path.join(dir, ".git"))
  );
}

function collectRootSentinels(projectRoot: string): Array<[target: string, stamp: string]> {
  const roots: string[] = [];
  let dir = path.resolve(projectRoot);
  for (let depth = 0; depth < 6; depth++) {
    roots.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    if (depth > 0 && isWorkspaceBoundary(dir)) break;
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

/** A `tsconfig.json`: JSON with comments and trailing commas. */
function parseJsonWithComments(text: string): unknown {
  let json = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (char === '"') {
      const start = index;
      for (index++; index < text.length && text[index] !== '"'; index++) {
        if (text[index] === "\\") index++;
      }
      json += text.slice(start, index + 1);
    } else if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index++;
      json += "\n";
    } else if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end === -1 ? text.length : end + 1;
    } else if (char === ",") {
      // A trailing comma: the next token closes the object or array.
      let next = index + 1;
      while (next < text.length && /\s/.test(text[next]!)) next++;
      if (text[next] !== "}" && text[next] !== "]") json += char;
    } else {
      json += char;
    }
  }
  return JSON.parse(json);
}

function resolveTsconfigExtends(dir: string, specifier: string): string | null {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const target = path.resolve(dir, specifier);
    for (const candidate of [target, `${target}.json`, path.join(target, "tsconfig.json")]) {
      if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
    }
    return null;
  }
  const require = createRequire(path.join(dir, "tsconfig.json"));
  for (const candidate of [specifier, `${specifier}.json`, `${specifier}/tsconfig.json`]) {
    try {
      return require.resolve(candidate);
    } catch {
      // Try the next form TypeScript accepts.
    }
  }
  return null;
}

/**
 * Every config `tsconfig` files reach through `extends` and `references`, the starting files
 * included. `null` when one cannot be read or resolved, so the cache cannot vouch for it.
 */
function collectTsconfigChains(start: Iterable<string>): string[] | null {
  const seen = new Set<string>();
  const queue = [...start];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    let config: unknown;
    try {
      config = parseJsonWithComments(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) return null;
    const dir = path.dirname(file);
    const { extends: extended, references } = config as { extends?: unknown; references?: unknown };
    for (const specifier of extended === undefined ? [] : [extended].flat()) {
      if (typeof specifier !== "string") return null;
      const target = resolveTsconfigExtends(dir, specifier);
      if (!target) return null;
      queue.push(target);
    }
    for (const reference of Array.isArray(references) ? references : []) {
      const referencePath = (reference as { path?: unknown } | null)?.path;
      if (typeof referencePath !== "string") continue;
      const target = path.resolve(dir, referencePath);
      const referenced = fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()
        ? path.join(target, "tsconfig.json")
        : target;
      if (fs.existsSync(referenced)) queue.push(referenced);
    }
  }
  return [...seen];
}

/**
 * Whether every module `source` imports is a Farm.js package. Any other module, such as a package
 * whose `redirects()` fetches from a CMS, can return a new value while every file the cache
 * stamps stays the same.
 */
function importsOnlyFarmPackages(source: string): boolean {
  for (const [, specifier] of source.matchAll(IMPORT_SPECIFIER_PATTERN)) {
    if (!specifier!.startsWith("@farm.js/")) return false;
  }
  return true;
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
    if (!importsOnlyFarmPackages(source)) return false;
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

function isInsideAny(target: string, dirs: Iterable<string>): boolean {
  for (const dir of dirs) {
    if (target === dir || target.startsWith(`${dir}${path.sep}`)) return true;
  }
  return false;
}

function isInsideNodeModules(target: string): boolean {
  return target.split(path.sep).includes("node_modules");
}

function walkTreeSnapshot(
  rootDirs: readonly string[],
  options: {
    maxFiles: number;
    skipDirs: ReadonlySet<string>;
    skipPaths?: ReadonlySet<string>;
    hashRecentBeforeMs?: number;
    /**
     * Reuse a directory's listing while its stamp holds: the app's inputs, which route discovery
     * lists between the walk as the build starts and the one as it ends. Never output, which the
     * build rewrites.
     */
    reuseListings?: boolean;
  },
): WalkSnapshot | null {
  const dirs: DirStamp[] = [];
  const files: FileStamp[] = [];
  const visitedRealDirs = new Set<string>();
  const skipPaths = options.skipPaths ?? new Set<string>();

  const stampFile = (fullPath: string, stat: fs.Stats): boolean => {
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
    return files.length <= options.maxFiles;
  };

  const walk = (dirPath: string, realDir: string, precomputedStat?: fs.Stats): boolean => {
    const dirStat = precomputedStat ?? fs.statSync(dirPath, { throwIfNoEntry: false });
    if (!dirStat || !dirStat.isDirectory()) return true;

    if (visitedRealDirs.has(realDir)) return true;
    visitedRealDirs.add(realDir);

    let entries: readonly fs.Dirent[];
    if (options.reuseListings) {
      const listed = readFarmStampedDirectoryEntries(dirPath, dirStat);
      if (!listed) return false;
      entries = listed;
    } else {
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        return false;
      }
    }

    dirs.push([dirPath, dirStat.size, dirStat.mtimeMs, dirStat.ctimeMs]);

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (options.skipDirs.has(entry.name) || skipPaths.has(fullPath)) continue;
        if (!walk(fullPath, path.join(realDir, entry.name))) return false;
        continue;
      }
      if (entry.isFile()) {
        if (SKIPPED_WALK_FILES.has(entry.name)) continue;
        const stat = fs.statSync(fullPath, { throwIfNoEntry: false });
        if (!stat) return false;
        if (!stampFile(fullPath, stat)) return false;
        continue;
      }
      if (entry.isSymbolicLink()) {
        const stat = fs.statSync(fullPath, { throwIfNoEntry: false });
        if (!stat) continue;
        if (stat.isDirectory()) {
          if (options.skipDirs.has(entry.name) || skipPaths.has(fullPath)) continue;
          let targetRealDir: string;
          try {
            targetRealDir = fs.realpathSync(fullPath);
          } catch {
            continue;
          }
          if (!walk(fullPath, targetRealDir, stat)) return false;
        } else if (stat.isFile()) {
          if (!stampFile(fullPath, stat)) return false;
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

/**
 * The directories walked for input: the app's root, every source root (layers included), the
 * public directory, and workspace packages linked into the app's `node_modules`.
 */
function collectInputRootDirs(context: FarmBuildCacheContext): string[] {
  const dirs = new Set<string>([path.resolve(context.targets.root)]);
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

/** The directories the build writes, which are never input. */
function collectSkippedInputPaths(
  targets: FarmBuildCacheTargets,
  outputDirs: Iterable<string> = [],
): Set<string> {
  return new Set([
    path.resolve(targets.root, targets.distDir),
    path.resolve(targets.deployOutputDir),
    ...outputDirs,
  ]);
}

function snapshotInputs(
  inputRootDirs: readonly string[],
  skipPaths: ReadonlySet<string>,
  hashRecentBeforeMs?: number,
): WalkSnapshot | null {
  return walkTreeSnapshot(inputRootDirs, {
    maxFiles: MAX_TRACKED_INPUT_FILES,
    skipDirs: SKIPPED_WALK_DIRS,
    skipPaths,
    hashRecentBeforeMs,
    reuseListings: true,
  });
}

function collectOutputTargets(
  targets: FarmBuildCacheTargets,
  recordedDirs: Iterable<string> = [],
): {
  dirs: string[];
  extraFiles: string[];
} {
  const distRoot = path.resolve(targets.root, targets.distDir);
  const candidates = [
    path.resolve(targets.deployOutputDir),
    path.join(distRoot, "client"),
    ...recordedDirs,
  ].filter((dir) => fs.existsSync(dir));
  // A directory inside another one is walked with it.
  const dirs = [...new Set(candidates)].filter(
    (dir) => !candidates.some((other) => other !== dir && dir.startsWith(`${other}${path.sep}`)),
  );
  const extraFiles = [
    path.join(distRoot, "route-runtime-manifest.json"),
    path.join(distRoot, "client-route-table.json"),
  ];
  return { dirs, extraFiles };
}

/**
 * Whether an app file changed while the build ran: the output may hold its old content under
 * its new stamp. A generated file the build rewrote itself does not count.
 */
function changedDuringBuild(
  before: WalkSnapshot,
  after: WalkSnapshot,
  generatedFiles: ReadonlySet<string>,
  skipPaths: ReadonlySet<string>,
): boolean {
  const relevant = (snapshot: WalkSnapshot) =>
    new Map(
      snapshot.files
        .filter(([file]) => !generatedFiles.has(file) && !isInsideAny(file, skipPaths))
        .map(([file, size, mtimeMs, ctimeMs]) => [file, `${size}:${mtimeMs}:${ctimeMs}`]),
    );
  const previous = relevant(before);
  const current = relevant(after);
  if (previous.size !== current.size) return true;
  for (const [file, stamp] of current) {
    if (previous.get(file) !== stamp) return true;
  }
  return false;
}

interface ModuleStamps {
  files: FileStamp[];
  packageFiles: PackageFileStamp[];
  dirs: DirStamp[];
  sentinels: Array<[target: string, stamp: string]>;
}

function resolveWalkedDirSet(walkedDirs: readonly string[]): Set<string> {
  const walked = new Set(walkedDirs);
  for (const dir of walkedDirs) {
    try {
      walked.add(fs.realpathSync(dir));
    } catch {
      // A missing root holds no modules or glob files.
    }
  }
  return walked;
}

/**
 * Stamps the modules the build's bundles loaded from outside the walked app: workspace packages,
 * files imported from beside it, and packages in `node_modules`. A project module's directory
 * and the `package.json` and `tsconfig.json` files above it decide how it resolves and compiles,
 * so they are stamped too. `null` when one changed so recently the bundle may have read an
 * older version.
 */
function stampRecordedModules(
  record: FarmBuildRecord,
  walked: ReadonlySet<string>,
  skipPaths: ReadonlySet<string>,
): ModuleStamps | null {
  const editedAfter = record.startedAtMs - MODULE_EDIT_WINDOW_MS;
  const stamps: ModuleStamps = { files: [], packageFiles: [], dirs: [], sentinels: [] };
  const stampedDirs = new Set<string>();
  const sentinelDirs = new Set<string>();

  for (const file of [...record.modules].sort()) {
    if (isInsideNodeModules(file)) {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      if (stat.mtimeMs >= editedAfter) return null;
      stamps.packageFiles.push([file, stat.size, stat.mtimeMs]);
      continue;
    }
    if (isInsideAny(file, walked) || isInsideAny(file, skipPaths)) continue;
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    // A virtual module named by an absolute path is generated from inputs stamped elsewhere.
    if (!stat?.isFile()) continue;
    if (Math.max(stat.mtimeMs, stat.ctimeMs) >= editedAfter) return null;
    stamps.files.push([file, stat.size, stat.mtimeMs, stat.ctimeMs]);

    const dir = path.dirname(file);
    if (!stampedDirs.has(dir)) {
      stampedDirs.add(dir);
      const dirStat = fs.statSync(dir, { throwIfNoEntry: false });
      if (dirStat) stamps.dirs.push([dir, dirStat.size, dirStat.mtimeMs, dirStat.ctimeMs]);
    }
    for (let ancestor = dir; !sentinelDirs.has(ancestor); ) {
      sentinelDirs.add(ancestor);
      for (const name of ANCESTOR_CONFIG_FILES) {
        const target = path.join(ancestor, name);
        stamps.sentinels.push([target, stampAny(target, true)]);
      }
      const parent = path.dirname(ancestor);
      if (parent === ancestor || isWorkspaceBoundary(ancestor)) break;
      ancestor = parent;
    }
  }
  return stamps;
}

/** The directories an `import.meta.glob` listed outside the walked app. */
function externalGlobDirs(record: FarmBuildRecord, walked: ReadonlySet<string>): string[] {
  if (record.globDirs.size === 0) return [];
  return [...record.globDirs]
    .filter((dir) => !isInsideAny(dir, walked) && !isInsideNodeModules(dir))
    .sort();
}

/**
 * Walks the directories an `import.meta.glob` listed outside the app like the app's own: a file
 * added anywhere under one, even in a new folder, changes what the glob matches. `null` when one
 * changed so recently the bundle may have listed an older version.
 */
function snapshotGlobDirs(
  record: FarmBuildRecord,
  dirs: readonly string[],
  skipPaths: ReadonlySet<string>,
): WalkSnapshot | null {
  const snapshot = walkTreeSnapshot(dirs, {
    maxFiles: MAX_TRACKED_INPUT_FILES,
    skipDirs: SKIPPED_WALK_DIRS,
    skipPaths,
  });
  if (!snapshot) return null;
  const editedAfter = record.startedAtMs - MODULE_EDIT_WINDOW_MS;
  for (const [, , mtimeMs, ctimeMs] of [...snapshot.dirs, ...snapshot.files]) {
    if (Math.max(mtimeMs, ctimeMs) >= editedAfter) return null;
  }
  return snapshot;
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

function verifyPackageFilesUnchanged(files: readonly PackageFileStamp[]): boolean {
  for (const [filePath, size, mtimeMs] of files) {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.size !== size || stat.mtimeMs !== mtimeMs) return false;
  }
  return true;
}

function verifySentinel(target: string, expectedStamp: string): boolean {
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(target, { throwIfNoEntry: false });
  } catch {
    return expectedStamp === "missing";
  }
  if (!stat) return expectedStamp === "missing";
  if (stat.isDirectory()) {
    return expectedStamp === `d:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  }
  const metaPrefix = `f:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  if (expectedStamp === metaPrefix) return true;
  // A stamp that recorded the content hash is checked with one only after metadata matches.
  if (!expectedStamp.startsWith(`${metaPrefix}:`)) return false;
  if (!stat.isFile() || stat.size > 256 * 1024) return false;
  const hash = hashFileSync(target);
  return hash !== undefined && expectedStamp === `${metaPrefix}:${hash}`;
}

function verifyRootSentinels(sentinels: ReadonlyArray<[string, string]>): boolean {
  for (const [target, expectedStamp] of sentinels) {
    if (!verifySentinel(target, expectedStamp)) return false;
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
    typeof raw.prerendered !== "boolean" ||
    !Array.isArray(raw.inputRoots) ||
    !Array.isArray(raw.rootSentinels) ||
    !Array.isArray(raw.inputDirs) ||
    !Array.isArray(raw.inputFiles) ||
    !Array.isArray(raw.packageFiles) ||
    !Array.isArray(raw.outputDirs) ||
    !Array.isArray(raw.outputFiles)
  ) {
    return null;
  }
  return raw as unknown as StoredBuildManifest;
}

function verifyManifestCommon(
  manifest: StoredBuildManifest,
  projectRoot: string,
  linkedDirsVerified = false,
): boolean {
  if (
    manifest.nodeVersion !== process.version ||
    manifest.platform !== `${process.platform}-${process.arch}` ||
    manifest.coreStamp !== getCoreDistStamp()
  ) {
    return false;
  }

  if (!verifyRootSentinels(manifest.rootSentinels)) return false;

  if (!linkedDirsVerified) {
    // Ensure no newly linked workspace packages appeared under node_modules.
    const manifestInputDirSet = new Set(manifest.inputDirs.map(([dirPath]) => dirPath));
    for (const linkedDir of discoverLinkedWorkspacePackageDirs(projectRoot)) {
      if (!manifestInputDirSet.has(linkedDir)) return false;
    }
  }

  if (!verifyDirsUnchanged(manifest.inputDirs)) return false;
  if (!verifyFilesUnchanged(manifest.inputFiles)) return false;
  if (!verifyPackageFilesUnchanged(manifest.packageFiles)) return false;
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
  if (!manifest?.cli?.fastPath || !canReuse(manifest)) return null;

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
  if (!manifest || !canReuse(manifest)) return false;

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

  return verifyManifestCommon(manifest, path.resolve(context.targets.root), true);
}

/**
 * Starts recording a build the cache may reuse later: the app's files as the build starts, and
 * what its bundles read as it runs. `undefined` for a build the cache never reuses.
 */
export function beginFarmBuildCache(
  context: FarmBuildCacheContext,
): FarmBuildCacheSession | undefined {
  if (!isFarmBuildCacheEligible(context)) return undefined;
  const record = startFarmBuildRecord();
  const before = snapshotInputs(
    collectInputRootDirs(context),
    collectSkippedInputPaths(context.targets),
  );
  return { record, before };
}

export function endFarmBuildCache(session: FarmBuildCacheSession | undefined): void {
  if (session) stopFarmBuildRecord(session.record);
}

/**
 * Snapshot all inputs and outputs of a completed pure production build so an unchanged subsequent
 * build can verify and skip redundant bundling and prerendering. Writes nothing when an input
 * changed while the build ran or cannot be stamped.
 */
export async function writeFarmBuildCacheManifest(
  context: FarmBuildCacheContext,
  session: FarmBuildCacheSession | undefined,
  buildCompletedAtMs = Date.now(),
): Promise<void> {
  if (!session?.before || !isFarmBuildCacheEligible(context)) return;
  const { record } = session;
  // Another build ran in this process at the same time, and its modules, generated files and
  // outputs landed in this record too.
  if (record.overlapped) return;

  const processEnvHash = fingerprintProcessEnv();
  const configHash = await computeBuildConfigHash(context, processEnvHash);
  if (!configHash) return;
  const configSentinels = await collectConfigFileSentinels(context);
  if (!configSentinels) return;

  const { dirs: outputRootDirs, extraFiles: outputExtraFiles } = collectOutputTargets(
    context.targets,
    record.outputDirs,
  );
  const skipPaths = collectSkippedInputPaths(context.targets, outputRootDirs);
  const inputRootDirs = collectInputRootDirs(context);
  const inputSnapshot = snapshotInputs(inputRootDirs, skipPaths, buildCompletedAtMs);
  if (!inputSnapshot) return;
  if (changedDuringBuild(session.before, inputSnapshot, record.generatedFiles, skipPaths)) return;

  const walkedDirs =
    record.modules.size > 0 || record.globDirs.size > 0
      ? resolveWalkedDirSet(inputRootDirs)
      : undefined;
  const moduleStamps = walkedDirs
    ? stampRecordedModules(record, walkedDirs, skipPaths)
    : { files: [], packageFiles: [], dirs: [], sentinels: [] };
  if (!moduleStamps) return;
  if (record.unknownGlob) return;
  const globDirs = walkedDirs ? externalGlobDirs(record, walkedDirs) : [];
  const globSnapshot =
    globDirs.length > 0 ? snapshotGlobDirs(record, globDirs, skipPaths) : { dirs: [], files: [] };
  if (!globSnapshot) return;

  const baseRootSentinels = collectRootSentinels(context.targets.root);
  const tsconfigFiles = collectTsconfigChains([
    ...inputSnapshot.files
      .map(([file]) => file)
      .filter((file) => TSCONFIG_FILE.test(path.basename(file))),
    ...moduleStamps.sentinels
      .filter(
        ([target, stamp]) => stamp.startsWith("f:") && TSCONFIG_FILE.test(path.basename(target)),
      )
      .map(([target]) => target),
    ...baseRootSentinels
      .filter(
        ([target, stamp]) => stamp.startsWith("f:") && TSCONFIG_FILE.test(path.basename(target)),
      )
      .map(([target]) => target),
  ]);
  if (!tsconfigFiles) return;

  const outputSnapshot = walkTreeSnapshot(outputRootDirs, {
    maxFiles: MAX_TRACKED_OUTPUT_FILES,
    // The built server writes V8's code cache there each time it starts, and Node checks every
    // entry against the code it compiles, so a reused build may keep it.
    skipDirs: new Set([FARM_COMPILE_CACHE_DIR]),
  });
  if (!outputSnapshot || outputSnapshot.files.length === 0) return;

  const outputFiles = [...outputSnapshot.files];
  for (const extraFile of outputExtraFiles) {
    const stat = fs.statSync(extraFile, { throwIfNoEntry: false });
    if (stat?.isFile()) {
      outputFiles.push([extraFile, stat.size, stat.mtimeMs, stat.ctimeMs]);
    }
  }

  const rootSentinels = new Map(baseRootSentinels);
  for (const [target, stamp] of [...configSentinels, ...moduleStamps.sentinels]) {
    rootSentinels.set(target, stamp);
  }
  for (const file of tsconfigFiles) {
    const existing = rootSentinels.get(file);
    if (!existing || !existing.startsWith("f:") || existing.split(":").length !== 5) {
      rootSentinels.set(file, stampAny(file, true));
    }
  }
  // A glob directory that does not exist yet matches files once it does.
  for (const dir of globDirs) rootSentinels.set(dir, stampAny(dir));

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
    prerendered: record.prerendered,
    inputRoots: inputRootDirs,
    rootSentinels: [...rootSentinels],
    inputDirs: [...inputSnapshot.dirs, ...moduleStamps.dirs, ...globSnapshot.dirs],
    inputFiles: [...inputSnapshot.files, ...moduleStamps.files, ...globSnapshot.files],
    packageFiles: moduleStamps.packageFiles,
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
