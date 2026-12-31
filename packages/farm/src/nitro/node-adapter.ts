import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { NitroConfig } from "nitro/types";
import type { Rollup } from "vite";
import type { ResolvedFarmConfig } from "../config";
import { logger } from "../utils";

/**
 * The Node server adapter, bundled when this package is built.
 *
 * `farm build` puts Nitro's runtime beside the app's own server bundle, which it does not bundle
 * again. For an app that adds nothing of its own to that runtime the result only differs in data:
 * its public files, their cache rules, and the runtime config. So the package ships the runtime
 * already bundled, by the same `farm build` pipeline, with that data left out, and an app's build
 * writes the data instead of loading Nitro and bundling it again.
 *
 * An adapter stands for one exact input. `signFarmNodeAdapter` hashes what an app's build would
 * have given Nitro, and `findFarmNodeAdapter` compares the source files Nitro would have bundled.
 * Any difference, or a Nitro setting from outside Farm.js, leaves the build to Nitro.
 */
interface FarmNodeAdapterManifest {
  /** The adapters by their signature, which also names the folder of their files. */
  adapters: Record<string, { files: string[]; packages: BundledPackage[] }>;
  /** What Nitro wrote in `nitro.json`, apart from the date. */
  buildInfo: Record<string, unknown>;
  /** Nitro's MIME type for each file extension. */
  types: Record<string, string>;
  /** The MIME types Nitro precompresses. */
  compressible: string[];
}

/** A package with modules in the adapter. Nitro is the first, and the others are found from it. */
interface BundledPackage {
  name: string;
  version: string;
  /** Its modules in the adapter, and the hash of what they and the package's entry points are. */
  files: string[];
  digest: string;
  /** The packages that its modules import, as positions in the list. */
  dependencies: number[];
}

export interface FarmNodeAdapter {
  /** The folder of the shipped adapters. */
  dir: string;
  signature: string;
  manifest: FarmNodeAdapterManifest;
  /** The installed files that were compared with what is bundled. */
  sources: string[];
}

/** The modules of a bundle, each with the ones it imports. */
type ModuleGraph = Map<string, readonly string[]>;

interface NodeAdapterInput {
  /** The generated modules that Nitro would bundle, by file name. */
  entries: Record<string, string>;
  /** Absolute module paths written into them, and the import each stands for. */
  modulePaths: Record<string, string>;
  nitroConfig: NitroConfig;
  nativeScreens: boolean;
}

interface NodeAdapterNitro {
  options: {
    rootDir: string;
    noPublicDir: false;
    output: { dir: string; publicDir: string; serverDir: string };
    routeRules: Record<string, { headers?: Record<string, string> } & Record<string, unknown>>;
    publicAssets: { dir: string; baseURL: string; maxAge?: number; fallthrough: boolean }[];
    handlers: NonNullable<NitroConfig["handlers"]>;
  };
}

export const FARM_NODE_ADAPTER_DIR = "node-adapter";
const MANIFEST_FILE = "manifest.json";
const COMPILER_FILE = "compiler.mjs";
const DATA_FILE = "farm-node-data.mjs";
const DATA_IMPORT = "#farm-node-data";
const COMPRESSED_FILE = /\.(?:gz|br|zst)$/;

/**
 * Leaves the app's data out of the adapter while the package bundles it. Each replacement must
 * apply exactly once, so a Nitro release that generates these modules differently fails the
 * package build instead of shipping an adapter that has the package's own data in it.
 */
export function createFarmNodeAdapterTemplatePlugin(): Rollup.Plugin & { modules: ModuleGraph } {
  const pending = new Set<string>();
  const modules: ModuleGraph = new Map();
  const replacements: Record<string, (code: string) => string> = {
    "#nitro/virtual/public-assets-data": () =>
      `import { assets } from "${DATA_IMPORT}";\nexport default assets;\n`,
    "#nitro/virtual/runtime-config": () => `export { runtimeConfig } from "${DATA_IMPORT}";\n`,
    "#nitro/virtual/public-assets": (code) =>
      code.replace(
        /^export const publicAssetBases = .*$/m,
        `import { publicAssetBases } from "${DATA_IMPORT}";\nexport { publicAssetBases };`,
      ),
    "#nitro/virtual/routing": (code) =>
      code.replace(
        /^export const findRouteRules = .*$/m,
        `import { createFindRouteRules } from "${DATA_IMPORT}";\n` +
          "export const findRouteRules = createFindRouteRules(__ruleHandlers__$headers);",
      ),
  };
  return {
    name: "farm-node-adapter-template",
    modules,
    buildStart() {
      for (const id of Object.keys(replacements)) pending.add(id);
    },
    resolveId(source) {
      return source === DATA_IMPORT ? { id: DATA_IMPORT, external: true } : null;
    },
    transform(code, id) {
      const replace = replacements[id.replace(/^\0/, "")];
      if (!replace) return null;
      const replaced = replace(code);
      if (!replaced.includes(DATA_IMPORT)) {
        this.error(`Nitro generates ${id} in a form the Node adapter does not know.`);
      }
      pending.delete(id.replace(/^\0/, ""));
      return { code: replaced, map: null };
    },
    buildEnd(error) {
      if (!error && pending.size > 0) {
        this.error(`Nitro no longer generates ${[...pending].join(", ")}.`);
      }
      for (const id of this.getModuleIds()) {
        const info = this.getModuleInfo(id);
        if (info) modules.set(id, [...info.importedIds, ...info.dynamicallyImportedIds]);
      }
    },
  };
}

/** Hash everything that decides how Nitro would bundle the adapter, apart from the app's data. */
export function signFarmNodeAdapter(input: NodeAdapterInput): string {
  const {
    rootDir: _rootDir,
    buildDir: _buildDir,
    alias: _alias,
    output: _output,
    entry: _entry,
    handlers: _handlers,
    publicAssets: _publicAssets,
    routeRules: _routeRules,
    rollupConfig: _rollupConfig,
    ...settings
  } = input.nitroConfig;
  const entries = Object.entries(input.entries).map(([name, source]) => {
    let portable = source;
    for (const [modulePath, id] of Object.entries(input.modulePaths)) {
      portable = portable.split(JSON.stringify(modulePath)).join(JSON.stringify(id));
    }
    return [name, portable];
  });
  return createHash("sha256")
    .update(JSON.stringify([entries, settings, input.nativeScreens]))
    .digest("hex");
}

/** Nitro also reads its own config files and environment, which only Nitro can apply. */
export function hasOwnNitroConfiguration(root: string, env: NodeJS.ProcessEnv): boolean {
  if (
    Object.keys(env).some(
      (name) =>
        /^(?:NITRO_|SERVER_PRESET$)/.test(name) || /^(?:SERVER_)?COMPATIBILITY_DATE$/.test(name),
    )
  ) {
    return true;
  }
  const list = (dir: string) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  if (list(root).some((file) => file.startsWith("nitro.config."))) return true;
  if (list(path.join(root, ".config")).some((file) => file.startsWith("nitro."))) return true;
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, ".nitrorc"))) return true;
    if (dir === path.dirname(dir)) break;
  }
  return existsSync(path.join(homedir(), ".nitrorc"));
}

/**
 * Whether a build can expect the shipped adapter to cover it, from what is known before the app is
 * read. Loading Nitro is the largest part of what the adapter saves, so the build puts it off then.
 */
export function mayUseFarmNodeAdapter(options: {
  config: ResolvedFarmConfig;
  preset: string;
  root: string;
  changesNitro: boolean;
}): boolean {
  const { config, preset, root, changesNitro } = options;
  return (
    preset === "node-server" &&
    !changesNitro &&
    !config.desktop &&
    !config.docs?.enabled &&
    (config.basePath || "/") === "/" &&
    !hasOwnNitroConfiguration(root, process.env)
  );
}

/** The shipped adapter with this signature, if the app installs exactly what is bundled in it. */
export function findFarmNodeAdapter(options: {
  coreRoot: string | null;
  signature: string;
  nitroEntry: string;
}): FarmNodeAdapter | null {
  const { coreRoot, signature, nitroEntry } = options;
  if (!coreRoot) return null;
  const dir = path.join(coreRoot, "dist", FARM_NODE_ADAPTER_DIR);
  const manifest = readManifest(dir);
  const adapter = manifest?.adapters[signature];
  if (!adapter) return null;
  // Tools that prune node_modules may have removed a file. The build can do without the adapter.
  const shipped = [COMPILER_FILE, ...adapter.files.map((file) => path.join(signature, file))];
  if (!shipped.every((file) => existsSync(path.join(dir, file)))) return null;
  const { packages } = adapter;

  // Another version of a package, or the same version with a patch, has to reach the app's server.
  const sources: string[] = [];
  const checked = new Set<string>();
  const matches = (index: number, root: string | null): boolean => {
    if (!root) return false;
    if (checked.has(`${index} ${root}`)) return true;
    checked.add(`${index} ${root}`);
    const { files, digest, dependencies } = packages[index]!;
    if (digestPackage(root, files) !== digest) return false;
    sources.push(...files.map((file) => path.join(root, file)));
    return dependencies.every((dependency) =>
      matches(dependency, findInstalledPackage(packages[dependency]!.name, root)),
    );
  };
  return matches(0, findPackageRoot(nitroEntry)) ? { dir, signature, manifest, sources } : null;
}

function readManifest(dir: string): FarmNodeAdapterManifest | null {
  try {
    return JSON.parse(readFileSync(path.join(dir, MANIFEST_FILE), "utf8"));
  } catch {
    // Running from source, or from a package build that has not reached the adapter yet.
    return null;
  }
}

/** Add a server that `farm build` bundled with the template plugin to the shipped adapters. */
export async function writeFarmNodeAdapter(options: {
  dir: string;
  outputDir: string;
  serverDir: string;
  signature: string;
  nitroEntry: string;
  /** The app that the adapter was bundled from. */
  root: string;
  modules: ModuleGraph;
}): Promise<void> {
  const { dir, serverDir, signature } = options;
  const nitroRoot = findPackageRoot(options.nitroEntry);
  // Not the app's own page bundle, nor the packages that each build copies from the app, such as
  // sharp. Windows can't move those into a folder that already exists.
  const files = (await listFiles(serverDir)).filter(
    (file) => file.endsWith(".mjs") && !/^(farm-ssr|node_modules)\//.test(file),
  );
  // The app that the package bundles the adapter from must not be in it: every name of its files
  // belongs in the data that each build writes.
  for (const file of files) {
    const source = await fsp.readFile(path.join(serverDir, file), "utf8");
    if (source.includes(path.basename(options.root)) || /-h[0-9a-f]{8}\./.test(source)) {
      throw new Error(`The Node adapter has data of the app it was bundled from in ${file}.`);
    }
  }
  const { date: _date, ...buildInfo } = JSON.parse(
    await fsp.readFile(path.join(options.outputDir, "nitro.json"), "utf8"),
  );
  // Nitro keeps its MIME table private, and the adapter must name the same types.
  const internals = await import(
    /* @vite-ignore */ pathToFileURL(path.join(nitroRoot, "dist/_build/common.mjs")).href
  );
  const types = Object.fromEntries(internals.src_default._getTestState().types);
  const source = readFileSync(path.join(nitroRoot, "dist/_build/common.mjs"), "utf8");
  const compressible = /const COMPRESSIBLE_MIMES_RE = .*?new Set\((\[[^\]]*\])\)/s.exec(source);
  if (!compressible || !types.js) throw new Error("Nitro's MIME tables moved.");
  const modules: ModuleGraph = new Map(options.modules);
  await Promise.all(
    files.map(async (file) => {
      const target = path.join(dir, signature, file);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.copyFile(path.join(serverDir, file), target);
    }),
  );
  // The compiler of the same h3 that the adapter matches route rules with.
  const { build } = await import("rolldown");
  await build({
    input: "farm:compiler",
    platform: "node",
    plugins: [
      {
        name: "farm-compiler-entry",
        resolveId: (id) => (id === "farm:compiler" ? id : null),
        load: (id) =>
          id === "farm:compiler"
            ? 'export { compileFindRouteRules } from "h3/rules/compiler";'
            : null,
        buildEnd() {
          for (const id of this.getModuleIds()) {
            modules.set(id, this.getModuleInfo(id)?.importedIds ?? []);
          }
        },
      },
    ],
    cwd: nitroRoot,
    output: { file: path.join(dir, COMPILER_FILE), format: "esm", minify: true },
    logLevel: "warn",
  });
  const manifest: FarmNodeAdapterManifest = {
    adapters: {
      ...readManifest(dir)?.adapters,
      [signature]: { files, packages: describeBundledPackages(modules, nitroRoot) },
    },
    buildInfo,
    types,
    compressible: JSON.parse(compressible[1]!),
  };
  await fsp.writeFile(path.join(dir, MANIFEST_FILE), JSON.stringify(manifest));
}

/**
 * The part of `nitro/builder` that a build without prerendering calls, for an app the shipped
 * adapter covers. It writes what Nitro would have written.
 */
export function createFarmNodeAdapterBuilder(adapter: FarmNodeAdapter) {
  const { dir: adapterDir, signature, manifest } = adapter;
  // As Nitro's `mime` looks a file up: `.env` and `dir/js` have no extension, and a root `js` does.
  const typeOf = (file: string) => {
    const name = file.replace(/^.*\//s, "").toLowerCase();
    const extension = name.replace(/^.*\./s, "");
    const hasDot = extension.length < name.length - 1;
    return hasDot || name.length === file.length ? manifest.types[extension] : undefined;
  };

  return {
    async createNitro(config: NitroConfig) {
      const dir = path.resolve(config.output!.dir!);
      const publicAssets = config.publicAssets!.map((asset) => {
        const baseURL = `/${(asset.baseURL ?? "").replace(/^\/+|\/+$/g, "")}`;
        return {
          dir: path.resolve(asset.dir!),
          baseURL,
          maxAge: asset.maxAge,
          fallthrough: asset.fallthrough ?? baseURL === "/",
        };
      });
      const rootPublic = path.resolve(config.rootDir!, "public");
      if (existsSync(rootPublic) && !publicAssets.some((asset) => asset.dir === rootPublic)) {
        publicAssets.push({ dir: rootPublic, baseURL: "/", maxAge: undefined, fallthrough: true });
      }
      const routeRules = { ...config.routeRules } as NodeAdapterNitro["options"]["routeRules"];
      for (const { baseURL, maxAge, fallthrough } of publicAssets) {
        if (!maxAge || fallthrough) continue;
        const rule = routeRules[`${baseURL}/**`];
        routeRules[`${baseURL}/**`] = {
          ...rule,
          headers: { "cache-control": `public, max-age=${maxAge}, immutable`, ...rule?.headers },
        };
      }
      return {
        options: {
          rootDir: config.rootDir!,
          noPublicDir: false as const,
          output: {
            dir,
            publicDir: path.resolve(config.output!.publicDir ?? path.join(dir, "public")),
            serverDir: path.resolve(config.output!.serverDir ?? path.join(dir, "server")),
          },
          routeRules,
          publicAssets,
          handlers: config.handlers!,
        },
        // Nitro's hooks change how it bundles and prerenders, and this does neither.
        hooks: { hook() {} },
        routing: { sync() {} },
        async close() {},
      };
    },

    async prepare({ options: { output } }: NodeAdapterNitro) {
      for (const dir of [output.dir, output.publicDir, output.serverDir]) {
        await fsp.rm(dir, { recursive: true, force: true });
        await fsp.mkdir(dir, { recursive: true });
      }
    },

    async copyPublicAssets({ options: { output, publicAssets } }: NodeAdapterNitro) {
      for (const asset of publicAssets) {
        const target = path.join(output.publicDir, asset.baseURL);
        await Promise.all(
          (await listFiles(asset.dir)).map(async (file) => {
            const to = path.join(target, file);
            if (existsSync(to)) return;
            await fsp.mkdir(path.dirname(to), { recursive: true });
            await fsp.cp(path.join(asset.dir, file), to);
          }),
        );
      }
      const compress = promisify(gzip);
      const compressible = new Set(manifest.compressible);
      await mapFiles(await listFiles(output.publicDir), async (file) => {
        if (COMPRESSED_FILE.test(file) || file.endsWith(".map")) return;
        if (!compressible.has(typeOf(file) ?? "text/plain")) return;
        const source = path.join(output.publicDir, file);
        if (existsSync(`${source}.gz`)) return;
        const contents = await fsp.readFile(source);
        if (contents.length < 1024) return;
        await fsp.writeFile(`${source}.gz`, await compress(contents));
      });
      logger.success(`[nitro] Generated public ${displayPath(output.publicDir)}`);
    },

    async build(nitro: NodeAdapterNitro) {
      const { output, rootDir } = nitro.options;
      await Promise.all([
        ...manifest.adapters[signature]!.files.map(async (file) => {
          const target = path.join(output.serverDir, file);
          await fsp.mkdir(path.dirname(target), { recursive: true });
          await fsp.copyFile(path.join(adapterDir, signature, file), target);
        }),
        createNodeAdapterData(nitro, adapterDir, typeOf).then((source) =>
          fsp.writeFile(path.join(output.serverDir, DATA_FILE), source),
        ),
        fsp.writeFile(
          path.join(output.serverDir, "package.json"),
          JSON.stringify({ type: "module", imports: { [DATA_IMPORT]: `./${DATA_FILE}` } }),
        ),
        fsp.writeFile(
          path.join(output.dir, "nitro.json"),
          JSON.stringify({ date: new Date().toJSON(), ...manifest.buildInfo }, null, 2),
        ),
        // Where `nitro preview` finds the build.
        (async () => {
          const lastBuild = path.join(rootDir, "node_modules/.nitro/last-build.json");
          await fsp.mkdir(path.dirname(lastBuild), { recursive: true });
          await fsp.writeFile(
            lastBuild,
            JSON.stringify({ outputDir: toPosix(path.relative(lastBuild, output.dir)) }),
          );
        })(),
      ]);
    },
  };
}

async function createNodeAdapterData(
  { options: { output, publicAssets, routeRules } }: NodeAdapterNitro,
  adapterDir: string,
  typeOf: (file: string) => string | undefined,
): Promise<string> {
  const { compileFindRouteRules } = (await import(
    /* @vite-ignore */ pathToFileURL(path.join(adapterDir, COMPILER_FILE)).href
  )) as typeof import("h3/rules/compiler");
  const encodings: Record<string, string> = { ".gz": "gzip", ".br": "br", ".zst": "zstd" };
  const assets = Object.fromEntries(
    await mapFiles(await listFiles(output.publicDir), async (file) => {
      const fullPath = path.join(output.publicDir, file);
      const [contents, stat] = await Promise.all([fsp.readFile(fullPath), fsp.stat(fullPath)]);
      const type = typeOf(file.replace(COMPRESSED_FILE, "")) ?? "text/plain";
      return [
        `/${decodePublicPath(file)}`,
        {
          type: type.startsWith("text") ? `${type}; charset=utf-8` : type,
          encoding: encodings[path.extname(file)],
          etag: entityTag(contents),
          mtime: stat.mtime.toJSON(),
          size: stat.size,
          path: toPosix(path.relative(output.serverDir, fullPath)),
        },
      ] as const;
    }),
  );
  const publicAssetBases = Object.fromEntries(
    publicAssets
      .filter((asset) => !asset.fallthrough && asset.baseURL !== "/")
      .map((asset) => [`${asset.baseURL}/`, { maxAge: asset.maxAge }]),
  );
  const runtimeConfig = { app: { baseURL: "/" }, nitro: { routeRules } };
  const findRouteRules = compileFindRouteRules(routeRules, { baseURL: "/", preMerge: true });
  return [
    `export const assets = ${JSON.stringify(assets, null, 2)};`,
    `export const publicAssetBases = ${JSON.stringify(publicAssetBases)};`,
    `export const runtimeConfig = ${JSON.stringify(runtimeConfig)};`,
    `export const createFindRouteRules = (__ruleHandlers__$headers) => ${findRouteRules};`,
    "",
  ].join("\n");
}

/** The URL path that serves a public file. A `%` that starts no escape is part of its name. */
function decodePublicPath(file: string): string {
  return file.replace(/(?:%[0-9a-f]{2})+/gi, (escapes) => {
    try {
      return decodeURIComponent(escapes);
    } catch {
      return escapes;
    }
  });
}

/** The strong entity tag that Nitro gives a file, from the `etag` package. */
function entityTag(contents: Uint8Array): string {
  if (contents.length === 0) return '"0-2jmj7l5rSw0yVb/vlWAYkK/YBwk"';
  const hash = createHash("sha1").update(contents).digest("base64").slice(0, 27);
  return `"${contents.length.toString(16)}-${hash}"`;
}

/** Every file below `dir`, dotfiles and linked folders included, as POSIX paths. */
async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = await Promise.all(
    entries.map(async (entry) => {
      const file = prefix + entry.name;
      const full = path.join(dir, entry.name);
      const linked = entry.isSymbolicLink() ? await fsp.stat(full).catch(() => null) : null;
      if ((linked ?? entry).isDirectory()) return listFiles(full, `${file}/`);
      return (linked ?? entry).isFile() ? [file] : [];
    }),
  );
  return files.flat();
}

/** Run `task` for every file, for as many at a time as Nitro, so their contents fit in memory. */
async function mapFiles<T>(files: string[], task: (file: string) => Promise<T>): Promise<T[]> {
  const results: T[] = [];
  const queue = files.entries();
  await Promise.all(
    Array.from({ length: 25 }, async () => {
      for (const [index, file] of queue) results[index] = await task(file);
    }),
  );
  return results;
}

function findPackageRoot(file: string): string {
  let dir = path.dirname(file.startsWith("file:") ? fileURLToPath(file) : file);
  while (!existsSync(path.join(dir, "package.json"))) dir = path.dirname(dir);
  return dir;
}

interface PackageManifest {
  name: string;
  version: string;
  [field: string]: unknown;
}

function readPackage(root: string): PackageManifest | null {
  try {
    return JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Hash the modules of a package, and the fields of its manifest that choose them. */
function digestPackage(root: string, files: readonly string[]): string | null {
  const manifest = readPackage(root);
  if (!manifest) return null;
  const { version, exports, imports, main, module } = manifest;
  const hash = createHash("sha256").update(
    JSON.stringify([version, exports, imports, main, module]),
  );
  try {
    for (const file of files)
      hash.update(`\0${file}\0`).update(readFileSync(path.join(root, file)));
  } catch {
    return null;
  }
  return hash.digest("hex");
}

/** List the packages that the modules of a bundle come from, starting at Nitro. */
function describeBundledPackages(modules: ModuleGraph, nitroRoot: string): BundledPackage[] {
  const nitro = realpathSync(nitroRoot);
  const packages = new Map([
    [nitro, { files: new Set<string>(), dependencies: new Set<string>() }],
  ]);
  const enter = (root: string) => {
    const known = packages.get(root) ?? { files: new Set(), dependencies: new Set() };
    packages.set(root, known);
    return known;
  };
  for (const [id, imported] of modules) {
    // Nitro's generated modules and Farm.js's entries find packages where Nitro does.
    const root = findBundledPackageRoot(id) ?? nitro;
    if (root !== nitro || findBundledPackageRoot(id)) {
      enter(root).files.add(toPosix(path.relative(root, id.split("?", 1)[0]!)));
    }
    for (const dependency of imported) {
      const dependencyRoot = findBundledPackageRoot(dependency);
      if (dependencyRoot && dependencyRoot !== root && dependencyRoot !== nitro) {
        enter(dependencyRoot);
        enter(root).dependencies.add(dependencyRoot);
      }
    }
  }
  const roots = [...packages.keys()];
  return roots.map((root) => {
    const { name, version } = readPackage(root)!;
    const files = [...packages.get(root)!.files].sort();
    const dependencies = [...packages.get(root)!.dependencies].map((dir) => roots.indexOf(dir));
    return { name, version, files, digest: digestPackage(root, files)!, dependencies };
  });
}

/** The directory of the npm package that a bundled module is in. */
function findBundledPackageRoot(id: string): string | null {
  if (!path.isAbsolute(id) || !id.includes("node_modules")) return null;
  // Nitro publishes copies of some packages in its `dist/node_modules`. Those are part of Nitro.
  const file = id.replace(/([\\/]dist)[\\/]node_modules[\\/].*$/, "$1/index.mjs");
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    // A `package.json` that only sets a folder's `type` has no name.
    const manifest = readPackage(dir);
    if (manifest?.name && manifest.version) return realpathSync(dir);
  }
  return null;
}

/** Where Node finds the package `name` for a module of the package at `from`. */
function findInstalledPackage(name: string, from: string): string | null {
  for (let dir = realpathSync(from); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === path.dirname(dir)) return null;
  }
}

function toPosix(file: string): string {
  return file.split(path.sep).join("/");
}

function displayPath(file: string): string {
  return toPosix(path.relative(process.cwd(), file));
}
