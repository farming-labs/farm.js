import { FARM_ROOT_NEUTRAL_ENTRY } from "./client-root-exports";
import { normalizeFarmServerComponentsConfig } from "./server-components-mode";
import { findFarmAppPackageDir } from "./server-components-status";
import { hasManagedMountSchema } from "./storage/mount-schema";
import { logger } from "./utils";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "rolldown";
import type { ConfigLoadDiagnostic, TransformedFarmConfig } from "./config-load-error";
import { init as initModuleLexer, parse as lexModule } from "es-module-lexer";

type OxcTransform = (typeof import("rolldown/utils"))["transform"];

export type FarmLayerEntry = string;

export interface ResolvedFarmLayer {
  /** The value used in `extends`. */
  source: string;
  /** Stable name used by the `#layers/<name>` alias. */
  name: string;
  /** Absolute layer package or directory root. */
  root: string;
  /** Source directory relative to the layer root. */
  srcDir: string;
  /** Resolved layer config file when one exists. */
  configFile?: string;
}

export {
  getFarmAppDirectories,
  getFarmLayerAliases,
  getFarmSourceRoots,
  type FarmSourceRoot,
} from "./source-roots";

export interface ResolveFarmLayersOptions {
  root: string;
  mode: "development" | "production";
  /** Checks merged values and authored keys, including options that layers cannot override. */
  checkUserConfig?: (mergedConfig: Record<string, unknown>, authoredKeys: Iterable<string>) => void;
}

export interface FarmLayerResolution<TConfig extends Record<string, any>> {
  config: TConfig & {
    extends?: readonly FarmLayerEntry[];
    layers: ResolvedFarmLayer[];
  };
  layers: ResolvedFarmLayer[];
}

const FARM_CORE_PACKAGE = "@farm.js/core";
const FARM_CONFIG_ENTRY = "@farm.js/core/config";
const FARM_CORE_REFERENCE_RE = /(["'])@farm.js\/core\1/g;
const FARM_CONFIG_HELPER_IMPORT_RE =
  /(?:^|\n)[\t ]*import[\t ]*\{([^{}]*)\}[\t ]*from[\t ]*(["'])@farm.js\/core\2[\t ]*;?[\t ]*(?:\n|$)/g;
const FARM_CONFIG_HELPER_SPECIFIER_RE =
  /^(?:defineConfig|defineFarmConfig)(?:\s+as\s+[$A-Z_a-z][$\w]*)?$/;
const FARM_SINGLE_HELPER_IMPORT_STATEMENT_RE =
  /^import[\t ]*\{([^{}]*)\}[\t ]*from[\t ]*(["'])@farm\.js\/core(?:\/config)?\2[\t ]*;?$/;
const FARM_UNSAFE_FAST_CONFIG_TOKEN_RE =
  /\b(?:require|import\.meta|__dirname|__filename|module|exports)\b/;

/**
 * The config file names Farm.js accepts in an app or layer root, in the order it picks them.
 * `loadConfig`, layer discovery, the dev restart watcher and the RSC plugin all use this list.
 */
export const FARM_CONFIG_FILENAMES = [
  "farm.config.ts",
  "farm.config.mts",
  "farm.config.js",
  "farm.config.mjs",
  "config.ts",
  "config.mts",
  "config.js",
  "config.mjs",
  "farm.config.tsx",
  "farm.config.cts",
  "farm.config.jsx",
  "farm.config.cjs",
  "config.tsx",
  "config.cts",
  "config.jsx",
  "config.cjs",
] as const;

const FARM_CONFIG_FILENAME_SET: ReadonlySet<string> = new Set(FARM_CONFIG_FILENAMES);

/** Whether `file` is a Farm.js config file directly inside `root`. */
export function isFarmConfigFile(file: string, root: string): boolean {
  const normalized = file.replace(/\\/g, "/");
  const rootSlug = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const relative = normalized.startsWith(`${rootSlug}/`)
    ? normalized.slice(rootSlug.length + 1)
    : normalized;

  return FARM_CONFIG_FILENAME_SET.has(relative);
}

/** The error `farm build` and `farm generate` report when `root` has no Farm.js config. */
export function formatMissingFarmConfigMessage(root: string): string {
  return `No Farm.js config found in ${root}. Farm.js looks for ${FARM_CONFIG_FILENAMES.join(", ")}.`;
}

const LAYER_LOCAL_CONFIG_KEYS = new Set([
  "root",
  "srcDir",
  "outDir",
  "distDir",
  "deploy",
  "output",
  "preset",
  "publicDir",
  "generateBuildId",
]);

type LoadedLayer = ResolvedFarmLayer & {
  config: Record<string, any>;
};

export async function resolveFarmLayers<TConfig extends Record<string, any>>(
  projectConfig: TConfig,
  options: ResolveFarmLayersOptions,
): Promise<FarmLayerResolution<TConfig>> {
  const projectRoot = path.resolve(options.root);
  const entries = normalizeLayerEntries(projectConfig.extends, "project config");

  if (entries.length === 0) {
    options.checkUserConfig?.(projectConfig, Object.keys(projectConfig));
    return {
      config: {
        ...projectConfig,
        layers: [],
      },
      layers: [],
    };
  }

  const loadedLayers: LoadedLayer[] = [];
  const visited = new Set<string>();
  const aliases = new Map<string, string>();

  const visit = async (
    source: string,
    ownerRoot: string,
    stack: Array<{ root: string; source: string }>,
  ): Promise<void> => {
    const resolvedSource = resolveLayerSource(source, ownerRoot);
    const cycleIndex = stack.findIndex((entry) => entry.root === resolvedSource.root);
    if (cycleIndex !== -1) {
      const cycle = [...stack.slice(cycleIndex).map((entry) => entry.source), source];
      throw new Error(`Farm layer cycle detected: ${cycle.join(" -> ")}`);
    }
    if (visited.has(resolvedSource.root)) return;

    const configFile = findFarmConfigFile(resolvedSource.root, resolvedSource.configFile);
    const config = configFile
      ? await loadFarmConfigFile(configFile, {
          cacheRoot: projectRoot,
          root: resolvedSource.root,
        })
      : {};
    const nestedEntries = normalizeLayerEntries(config.extends, `layer ${JSON.stringify(source)}`);
    const nextStack = [...stack, { root: resolvedSource.root, source }];

    for (const nestedSource of nestedEntries) {
      await visit(nestedSource, resolvedSource.root, nextStack);
    }

    if (visited.has(resolvedSource.root)) return;

    const name = getLayerName(source, resolvedSource.root);
    const conflictingRoot = aliases.get(name);
    if (conflictingRoot && conflictingRoot !== resolvedSource.root) {
      throw new Error(
        `Farm layer alias "#layers/${name}" is ambiguous between ${conflictingRoot} and ${resolvedSource.root}`,
      );
    }
    aliases.set(name, resolvedSource.root);

    visited.add(resolvedSource.root);
    loadedLayers.push({
      source,
      name,
      root: resolvedSource.root,
      srcDir: normalizeLayerSrcDir(config.srcDir),
      configFile,
      config,
    });
  };

  for (const source of entries) {
    await visit(source, projectRoot, []);
  }

  let mergedConfig: Record<string, any> = {};
  for (const layer of loadedLayers) {
    // A layer's deprecated `experimental.serverComponents` moves up before merging, like the app's.
    const config = normalizeFarmServerComponentsConfig(layer.config, (message) =>
      logger.warn(message),
    );
    mergedConfig = mergeFarmLayerConfig(mergedConfig, getLayerDefaults(config));
  }
  mergedConfig = mergeFarmLayerConfig(mergedConfig, projectConfig);
  options.checkUserConfig?.(
    mergedConfig,
    new Set([
      ...loadedLayers.flatMap(({ config }) => Object.keys(config)),
      ...Object.keys(projectConfig),
    ]),
  );

  const layers = loadedLayers.map(({ config: _config, ...layer }) => layer);
  return {
    config: {
      ...mergedConfig,
      root: projectConfig.root,
      srcDir: projectConfig.srcDir,
      extends: projectConfig.extends,
      layers,
    } as unknown as FarmLayerResolution<TConfig>["config"],
    layers,
  };
}

// Matches Windows drive-letter (`E:\`, `E:/`) and UNC (`\\server\share`) paths,
// which would otherwise pass the "bare specifier" filter below. `path.isAbsolute`
// only recognizes these on Windows, but the bundler can hand us such paths on any
// platform (e.g. in cross-platform tests), and no valid package name contains
// `:` or starts with `\`.
const WINDOWS_ABSOLUTE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

// External paths are written verbatim into the bundled config's import
// statements. Node's ESM loader accepts `/abs/path` specifiers on POSIX, but a
// raw Windows path like `E:\...` is parsed as a URL with protocol `e:` and
// rejected, so absolute paths must be emitted as file:// URLs.
function toExternalSpecifier(resolvedPath: string): string {
  return path.isAbsolute(resolvedPath) ? pathToFileURL(resolvedPath).href : resolvedPath;
}

const BARE_SPECIFIER_RE = /^[^./]/;

async function isResolvablePackage(
  source: string,
  importer: string,
  kind: string | undefined,
): Promise<boolean> {
  const { resolvePackageWithoutTsconfig } = await import("./build/node-module-bundle");
  try {
    return (await resolvePackageWithoutTsconfig(source, importer, kind)) !== null;
  } catch {
    return false;
  }
}

export function createFarmConfigResolutionPlugin(options: { transform: OxcTransform }): Plugin {
  const configEntryChecks = new Map<string, Promise<boolean>>();

  return {
    name: "farm-config-package-resolution",
    async resolveId(source, importer, extraOptions) {
      // The filter is meant to catch bare package specifiers, but Windows
      // absolute paths (`E:\...`) match it too, including the entry point
      // itself, which must never be marked external.
      if (
        !importer ||
        extraOptions.isEntry ||
        !BARE_SPECIFIER_RE.test(source) ||
        source.startsWith("\0") ||
        isBuiltin(source) ||
        path.isAbsolute(source) ||
        WINDOWS_ABSOLUTE_PATH_RE.test(source)
      ) {
        return null;
      }

      // A tsconfig `paths` entry that points at a declaration file is for the
      // editor only (esbuild ignored those matches); Node loads the package.
      const resolveRuntimePath = async (specifier: string): Promise<string | undefined> => {
        const { isDeclarationFile, resolvePackageWithoutTsconfig } =
          await import("./build/node-module-bundle");
        const resolved = await this.resolve(specifier, importer, {
          kind: extraOptions.kind,
          skipSelf: true,
        });
        if (!resolved?.id || !isDeclarationFile(resolved.id)) return resolved?.id;
        return (
          (await resolvePackageWithoutTsconfig(specifier, importer, extraOptions.kind)) ?? undefined
        );
      };

      if (source === FARM_CORE_PACKAGE && extraOptions.kind === "import-statement") {
        let configEntryCheck = configEntryChecks.get(importer);
        if (!configEntryCheck) {
          configEntryCheck = onlyImportsFarmConfigHelpers(importer, options.transform);
          configEntryChecks.set(importer, configEntryCheck);
        }
        if (await configEntryCheck) {
          const configEntry = await resolveRuntimePath(FARM_CONFIG_ENTRY);
          if (configEntry) {
            return { id: toExternalSpecifier(configEntry), external: true };
          }
        }
        // The rest of the root, such as `definePlugin`, comes with React. An app that doesn't
        // install React gets the same functions from the entry without it.
        const rootEntry = await resolveRuntimePath(FARM_CORE_PACKAGE);
        if (rootEntry && !findFarmAppPackageDir(path.dirname(rootEntry), "react")) {
          const neutralEntry = await resolveRuntimePath(FARM_ROOT_NEUTRAL_ENTRY);
          if (neutralEntry) return { id: toExternalSpecifier(neutralEntry), external: true };
        }
      }

      const resolvedId = await resolveRuntimePath(source);
      if (!resolvedId) {
        return { id: source, external: true };
      }

      // A tsconfig `paths` alias such as `@/lib/site` that lands on a project file is the
      // app's own code, as a relative import would be: bundle it, so `farm dev` watches it and
      // a reload reads the edit. A specifier that also resolves as a package stays external.
      if (
        path.isAbsolute(resolvedId) &&
        !resolvedId.split(/[\\/]/).includes("node_modules") &&
        !(await isResolvablePackage(source, importer, extraOptions.kind))
      ) {
        return { id: resolvedId };
      }

      return { id: toExternalSpecifier(resolvedId), external: true };
    },
  };
}

/**
 * The app root whose config is being evaluated, read by integrations that keep local development
 * state under `<root>/.farm` (`farm dev --root` can differ from the working directory). Set on
 * globalThis because the CLI loads config through core's CommonJS build.
 */
const FARM_CONFIG_ROOT = Symbol.for("farm.configRoot");

function resolveCoreConfigEntryFromFile(configPath: string): string | null {
  try {
    const req = createRequire(configPath);
    const resolved = req.resolve(FARM_CONFIG_ENTRY);
    if (!resolved || resolved.endsWith(".d.ts") || resolved.endsWith(".d.mts")) {
      return null;
    }
    let dir = path.dirname(resolved);
    while (dir !== path.dirname(dir)) {
      const manifestPath = path.join(dir, "package.json");
      if (existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          name?: string;
          exports?: Record<string, unknown>;
        };
        if (manifest.name === FARM_CORE_PACKAGE) {
          const configExport = manifest.exports?.["./config"];
          const importTarget =
            typeof configExport === "string"
              ? configExport
              : typeof configExport === "object" &&
                  configExport !== null &&
                  "import" in configExport &&
                  typeof (configExport as { import?: unknown }).import === "string"
                ? (configExport as { import: string }).import
                : null;
          if (importTarget) {
            const candidate = path.resolve(dir, importTarget);
            if (existsSync(candidate)) return candidate;
          }
        }
        break;
      }
      dir = path.dirname(dir);
    }
    return resolved;
  } catch {
    return null;
  }
}

async function tryTransformSimpleFarmConfig(
  resolvedConfigPath: string,
  transform: OxcTransform,
): Promise<TransformedFarmConfig | null> {
  const ext = path.extname(resolvedConfigPath);
  if (ext !== ".ts" && ext !== ".mts" && ext !== ".tsx" && ext !== ".js" && ext !== ".mjs") {
    return null;
  }
  let source: string;
  try {
    source = readFileSync(resolvedConfigPath, "utf8");
  } catch {
    return null;
  }
  if (FARM_UNSAFE_FAST_CONFIG_TOKEN_RE.test(source)) {
    return null;
  }

  let transformed: Awaited<ReturnType<OxcTransform>>;
  try {
    transformed = await transform(resolvedConfigPath, source, {
      lang: getSourceLang(resolvedConfigPath),
      sourceType: "module",
      jsx: { runtime: "automatic" },
      sourcemap: true,
    });
    if (transformed.errors.length > 0) return null;
  } catch {
    return null;
  }

  const transformedCode = transformed.code;
  const edits: TransformedFarmConfig["edits"] = [];
  await initModuleLexer;
  let imports: ReturnType<typeof lexModule>[0];
  try {
    [imports] = lexModule(transformedCode);
  } catch {
    return null;
  }

  if (imports.length === 0) {
    return { code: transformedCode, map: transformed.map, edits };
  }

  const configEntry = resolveCoreConfigEntryFromFile(resolvedConfigPath);
  if (!configEntry) return null;
  const externalSpecifier = JSON.stringify(toExternalSpecifier(configEntry));

  let rewritten = "";
  let cursor = 0;
  for (const entry of imports) {
    if (entry.d !== -1 || (entry.n !== FARM_CORE_PACKAGE && entry.n !== FARM_CONFIG_ENTRY)) {
      return null;
    }
    const statement = transformedCode.slice(entry.ss, entry.se).trim();
    const match = FARM_SINGLE_HELPER_IMPORT_STATEMENT_RE.exec(statement);
    if (!match) return null;
    const specifiers = match[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (
      specifiers.length === 0 ||
      !specifiers.every((specifier) => FARM_CONFIG_HELPER_SPECIFIER_RE.test(specifier))
    ) {
      return null;
    }
    const openQuote = transformedCode[entry.s - 1];
    if ((openQuote !== '"' && openQuote !== "'") || transformedCode[entry.e] !== openQuote) {
      return null;
    }
    rewritten += transformedCode.slice(cursor, entry.s - 1);
    const start = rewritten.length;
    rewritten += externalSpecifier;
    edits.push({ start, end: rewritten.length, originalLength: entry.e - entry.s + 2 });
    cursor = entry.e + 1;
  }
  rewritten += transformedCode.slice(cursor);
  return { code: rewritten, map: transformed.map, edits };
}

let fastConfigLoadSeq = 0;

// The project files each config file's last load read, by the config file's absolute path.
const farmConfigFileDependencies = new Map<string, readonly string[]>();

/**
 * The project files the last load of `configFile` read: the file and the local modules it
 * imports. `farm dev` restarts when one of them changes. Empty before the first load.
 */
export function getFarmConfigFileDependencies(configFile: string): readonly string[] {
  return farmConfigFileDependencies.get(path.resolve(configFile)) ?? [];
}

/** The config files of an app and its layers, with the project files that loading each one read. */
export function getFarmConfigSourceFiles(
  root: string,
  layers: readonly ResolvedFarmLayer[] = [],
): string[] {
  return [findFarmConfigFile(root), ...layers.map((layer) => layer.configFile)].flatMap((file) =>
    file ? [file, ...getFarmConfigFileDependencies(file)] : [],
  );
}

/** @internal Records the project files a load of another config file, such as the docs config, read. */
export function setFarmConfigFileDependencies(configFile: string, files: readonly string[]): void {
  farmConfigFileDependencies.set(path.resolve(configFile), files);
}

interface FarmConfigFileOptions {
  root: string;
  cacheRoot?: string;
}

export function loadFarmConfigFile<TConfig = Record<string, any>>(
  configPath: string,
  options: FarmConfigFileOptions,
): Promise<TConfig> {
  return evaluateFarmConfigFile<TConfig>(configPath, options);
}

export async function evaluateFarmConfigFile<TConfig>(
  configPath: string,
  options: FarmConfigFileOptions,
  hooks?: {
    normalize: (config: TConfig) => TConfig;
    onError: (diagnostic: ConfigLoadDiagnostic) => void;
  },
): Promise<TConfig> {
  const { transform } = await import("rolldown/utils");
  const cacheRoot = path.resolve(options.cacheRoot || options.root);
  const resolvedEntry = path.resolve(configPath);
  const fastConfig = await tryTransformSimpleFarmConfig(resolvedEntry, transform);

  let modulePath: string | null = null;
  let moduleUrl: string;
  let files = [resolvedEntry];
  if (fastConfig !== null) {
    // Bust Node's ESM module cache across .env or config reloads, matching ?t=... on temp files.
    const taggedCode = `${fastConfig.code}\n// ${++fastConfigLoadSeq}`;
    moduleUrl = `data:text/javascript;base64,${Buffer.from(taggedCode, "utf8").toString("base64")}`;
  } else {
    const configCacheDir = path.join(cacheRoot, ".farm", ".config-loader");
    await mkdir(configCacheDir, { recursive: true });
    modulePath = path.join(
      configCacheDir,
      `farm-config-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`,
    );
    const { bundleNodeModule } = await import("./build/node-module-bundle");
    files = await bundleNodeModule({
      root: path.resolve(options.root),
      entry: resolvedEntry,
      outfile: modulePath,
      target: `node${process.versions.node.split(".")[0]}`,
      plugins: [createFarmConfigResolutionPlugin({ transform })],
      // Node treats relative map sources as URLs, but preserves literal filenames in absolute paths.
      sourcemapPathTransform: (source) => path.resolve(configCacheDir, source),
    });
    moduleUrl = `${pathToFileURL(modulePath).href}?t=${Date.now()}`;
  }
  // Recorded before evaluation so an edit to a module that throws triggers a reload.
  farmConfigFileDependencies.set(resolvedEntry, files);

  const configRootState = globalThis as typeof globalThis & { [FARM_CONFIG_ROOT]?: string };
  const previousConfigRoot = configRootState[FARM_CONFIG_ROOT];
  configRootState[FARM_CONFIG_ROOT] = cacheRoot;
  try {
    let config: TConfig;
    try {
      const loaded = await import(/* @vite-ignore */ moduleUrl);
      config = loaded.default || loaded;
      if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new TypeError(`Farm config ${configPath} must export an object`);
      }
    } finally {
      configRootState[FARM_CONFIG_ROOT] = previousConfigRoot;
    }
    const resolvedConfig = await config;
    return hooks ? await hooks.normalize(resolvedConfig) : resolvedConfig;
  } catch (error) {
    const { mapConfigLoadError } = await import("./config-load-error");
    const diagnostic = mapConfigLoadError(error, {
      moduleUrl,
      modulePath,
      fastConfig,
      files,
      root: cacheRoot,
    });
    hooks?.onError(diagnostic);
    throw error;
  } finally {
    if (modulePath) await unlink(modulePath).catch(() => undefined);
  }
}

async function onlyImportsFarmConfigHelpers(
  importer: string,
  transform: OxcTransform,
): Promise<boolean> {
  try {
    const source = readFileSync(importer, "utf8");
    if (!source.includes(FARM_CORE_PACKAGE)) return false;

    const transformed = await transform(importer, source, {
      lang: getSourceLang(importer),
      sourceType: "module",
      jsx: { runtime: "automatic" },
    });
    if (transformed.errors.length > 0) return false;
    const references = [...transformed.code.matchAll(FARM_CORE_REFERENCE_RE)];
    if (references.length === 0) return false;

    const safeImportRanges: Array<{ start: number; end: number }> = [];
    for (const match of transformed.code.matchAll(FARM_CONFIG_HELPER_IMPORT_RE)) {
      const specifiers = match[1]
        .split(",")
        .map((specifier) => specifier.trim())
        .filter(Boolean);
      if (
        specifiers.length === 0 ||
        !specifiers.every((specifier) => FARM_CONFIG_HELPER_SPECIFIER_RE.test(specifier))
      ) {
        continue;
      }

      const start = match.index ?? 0;
      safeImportRanges.push({ start, end: start + match[0].length });
    }

    return references.every((reference) => {
      const index = reference.index ?? -1;
      return safeImportRanges.some((range) => index >= range.start && index < range.end);
    });
  } catch {
    // Unsupported syntax or non-file importers retain the existing package resolution path.
    return false;
  }
}

function getSourceLang(file: string): "js" | "jsx" | "ts" | "tsx" {
  switch (path.extname(file)) {
    case ".ts":
    case ".mts":
    case ".cts":
      return "ts";
    case ".tsx":
      return "tsx";
    case ".jsx":
      return "jsx";
    default:
      return "js";
  }
}

function normalizeLayerEntries(value: unknown, owner: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new TypeError(`${owner} "extends" must be an array of layer paths or package names`);
  }

  return value.map((entry, index) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new TypeError(`${owner} "extends" entry ${index} must be a non-empty string`);
    }
    return entry.trim();
  });
}

function resolveLayerSource(
  source: string,
  ownerRoot: string,
): { root: string; configFile?: string } {
  if (isPathLayerSource(source)) {
    const target = source.startsWith("file:")
      ? path.resolve(ownerRoot, source.slice("file:".length))
      : path.resolve(ownerRoot, source);
    if (!existsSync(target)) {
      throw new Error(`Cannot resolve Farm layer ${JSON.stringify(source)} from ${ownerRoot}`);
    }

    const stats = statSync(target);
    const root = stats.isDirectory() ? target : path.dirname(target);
    return {
      root: normalizeRealPath(root),
      configFile: stats.isFile() ? normalizeRealPath(target) : undefined,
    };
  }

  const requireFromOwner = createRequire(path.join(ownerRoot, "package.json"));
  let packageJsonPath: string | undefined;
  try {
    packageJsonPath = requireFromOwner.resolve(`${source}/package.json`);
  } catch {
    // Packages with an exports map often hide package.json. Resolve their entry and walk upward.
  }

  if (packageJsonPath) {
    return { root: normalizeRealPath(path.dirname(packageJsonPath)) };
  }

  try {
    const entryPath = requireFromOwner.resolve(source);
    const packageRoot = findNearestPackageRoot(entryPath);
    if (packageRoot) return { root: normalizeRealPath(packageRoot) };
  } catch {
    // Use the common error below so local and package failures have the same shape.
  }

  throw new Error(`Cannot resolve Farm layer package ${JSON.stringify(source)} from ${ownerRoot}`);
}

function findNearestPackageRoot(entryPath: string): string | null {
  let current = statSync(entryPath).isDirectory() ? entryPath : path.dirname(entryPath);
  while (true) {
    if (existsSync(path.join(current, "package.json"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function findFarmConfigFile(root: string, explicitPath?: string): string | undefined {
  if (explicitPath) return explicitPath;
  for (const fileName of FARM_CONFIG_FILENAMES) {
    const candidate = path.join(root, fileName);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function getLayerName(source: string, root: string): string {
  if (!isPathLayerSource(source)) {
    const packageName = source.split("/").filter(Boolean).pop();
    if (packageName) return sanitizeLayerName(packageName);
  }

  try {
    const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    if (typeof packageJson.name === "string") {
      return sanitizeLayerName(packageJson.name.split("/").pop() || packageJson.name);
    }
  } catch {
    // A local layer does not need package metadata.
  }

  return sanitizeLayerName(path.basename(root));
}

function sanitizeLayerName(value: string): string {
  const name = value
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!name) throw new Error(`Cannot derive a name for Farm layer ${JSON.stringify(value)}`);
  return name;
}

function normalizeLayerSrcDir(value: unknown): string {
  if (value === undefined) return "src";
  if (typeof value !== "string" || value.trim() === "" || path.isAbsolute(value)) {
    throw new TypeError("A Farm layer srcDir must be a non-empty relative path");
  }
  const normalized = path.normalize(value.trim());
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new TypeError("A Farm layer srcDir cannot leave the layer root");
  }
  return normalized;
}

function getLayerDefaults(config: Record<string, any>): Record<string, any> {
  return Object.fromEntries(
    Object.entries(config).filter(
      ([key, value]) =>
        key !== "extends" && value !== undefined && !LAYER_LOCAL_CONFIG_KEYS.has(key),
    ),
  );
}

function mergeFarmLayerConfig(
  base: Record<string, any>,
  override: Record<string, any>,
): Record<string, any> {
  const output: Record<string, any> = { ...base };

  for (const [key, value] of Object.entries(override)) {
    if (value === undefined || key === "layers") continue;

    if (key === "plugins") {
      output[key] = [...toArray(output[key]), ...toArray(value)];
      continue;
    }

    if (key === "middleware" && output[key] !== undefined) {
      output[key] = [...toArray(output[key]), ...toArray(value)];
      continue;
    }

    if ((key === "redirects" || key === "rewrites" || key === "headers") && output[key]) {
      output[key] = mergeConfigListResolvers(output[key], value);
      continue;
    }

    if (isPlainObject(output[key]) && isPlainObject(value)) {
      const merged = mergePlainObjects(output[key], value);
      if (key === "storage" && isPlainObject(value.mounts) && isPlainObject(output[key].mounts)) {
        for (const [name, mount] of Object.entries(value.mounts)) {
          const previous = output[key].mounts[name];
          // A mount owns its ORM schema. Replacing it must not inherit another driver's models.
          if (
            mount !== undefined &&
            (hasManagedMountSchema(previous) || hasManagedMountSchema(mount))
          ) {
            merged.mounts[name] = mount;
          }
        }
      }
      if (key === "env") keepEnvParseOverrides(output[key], value, merged);
      output[key] = merged;
      continue;
    }

    output[key] = value;
  }

  return output;
}

/**
 * Env resolution prefers a parser's Standard Schema `~standard` over its `parse()`. When an app
 * overrides a layer's plain-object parser with a parse-only one, the deep merge would otherwise
 * keep the layer's `~standard` and skip the app's `parse()`.
 */
function keepEnvParseOverrides(
  base: Record<string, any>,
  override: Record<string, any>,
  merged: Record<string, any>,
): void {
  for (const scope of ["server", "public"] as const) {
    if (!isPlainObject(base[scope]) || !isPlainObject(override[scope])) continue;
    for (const [name, parser] of Object.entries(override[scope])) {
      if (
        isPlainObject(parser) &&
        isPlainObject(base[scope][name]) &&
        typeof parser.parse === "function" &&
        !("~standard" in parser)
      ) {
        delete merged[scope][name]["~standard"];
      }
    }
  }
}

function mergePlainObjects(base: Record<string, any>, override: Record<string, any>) {
  const output: Record<string, any> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    output[key] =
      isPlainObject(output[key]) && isPlainObject(value)
        ? mergePlainObjects(output[key], value)
        : value;
  }
  return output;
}

function mergeConfigListResolvers(base: unknown, override: unknown) {
  return async () => [...(await resolveConfigList(base)), ...(await resolveConfigList(override))];
}

async function resolveConfigList(value: unknown): Promise<any[]> {
  const resolved = typeof value === "function" ? await value() : value;
  return toArray(resolved);
}

function toArray(value: unknown): any[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function isPlainObject(value: unknown): value is Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPathLayerSource(source: string): boolean {
  return (
    source.startsWith(".") ||
    source.startsWith("/") ||
    source.startsWith("file:") ||
    /^[a-zA-Z]:[\\/]/.test(source)
  );
}

function normalizeRealPath(value: string): string {
  return path.resolve(realpathSync(value));
}
