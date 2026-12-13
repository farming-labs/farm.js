import path from "node:path";

/**
 * What the production build in progress read and wrote, for the whole-build cache: the files its
 * bundles loaded, the generated files it rewrote in the app, the directories its output went to,
 * and whether it prerendered pages. Only `build()` starts one. Bundles cannot tell which of two
 * overlapping builds in one process they belong to, so each is recorded in every active record and
 * a record that overlapped another is marked so no manifest trusts it.
 */
export interface FarmBuildRecord {
  readonly startedAtMs: number;
  /** Modules the bundles loaded, and files plugins read for them, such as a stylesheet's `@import`s. */
  readonly modules: Set<string>;
  /** Directories an `import.meta.glob` lists: a file added anywhere under one joins the bundle. */
  readonly globDirs: Set<string>;
  readonly generatedFiles: Set<string>;
  readonly outputDirs: Set<string>;
  prerendered: boolean;
  overlapped: boolean;
  /** An `import.meta.glob` listed a directory the record cannot name, so no manifest is trusted. */
  unknownGlob: boolean;
}

const activeRecords = new Set<FarmBuildRecord>();

export function startFarmBuildRecord(): FarmBuildRecord {
  const record: FarmBuildRecord = {
    startedAtMs: Date.now(),
    modules: new Set(),
    globDirs: new Set(),
    generatedFiles: new Set(),
    outputDirs: new Set(),
    prerendered: false,
    overlapped: activeRecords.size > 0,
    unknownGlob: false,
  };
  for (const other of activeRecords) other.overlapped = true;
  activeRecords.add(record);
  return record;
}

export function stopFarmBuildRecord(record: FarmBuildRecord): void {
  activeRecords.delete(record);
}

/** A module id that names a file: absolute, not virtual, without its query. */
function moduleFile(id: string): string | null {
  if (id.startsWith("\0")) return null;
  const file = id.replace(/[?#].*$/, "");
  return path.isAbsolute(file) ? path.resolve(file) : null;
}

const IMPORT_GLOB = "import.meta.glob";
const IMPORT_GLOB_CALL = /import\.meta\.glob\s*\(/g;
/** A call's first argument, a string or an array of strings, then what follows it. */
const IMPORT_GLOB_PATTERNS = /\s*(\[[^\]]*\]|"[^"]*"|'[^']*'|`[^`$]*`)\s*([,)])/y;
const STRING_LITERAL = /"([^"]*)"|'([^']*)'|`([^`]*)`/g;
const GLOB_WILDCARD = /[*?[\]{}()]/;

/** How Vite resolves a glob that is not relative to its importer. */
export interface FarmImportGlobResolution {
  root?: string;
  aliases?: ReadonlyArray<{ find: string | RegExp; replacement: string }>;
}

/** The text of a call's remaining arguments, up to its closing parenthesis. */
function remainingArguments(code: string, start: number): string {
  let depth = 0;
  for (let index = start; index < code.length; index++) {
    const char = code[index];
    if (char === '"' || char === "'" || char === "`") {
      const end = code.indexOf(char, index + 1);
      if (end === -1) break;
      index = end;
    } else if (char === "(" || char === "[" || char === "{") {
      depth++;
    } else if (char === ")" || char === "]" || char === "}") {
      if (depth === 0) return code.slice(start, index);
      depth--;
    }
  }
  return code.slice(start);
}

/** The directory a glob pattern lists: its path up to the first wildcard. */
function globBaseDir(
  pattern: string,
  importer: string,
  { root, aliases = [] }: FarmImportGlobResolution,
): string | null {
  const wildcard = pattern.search(GLOB_WILDCARD);
  const fixed = wildcard === -1 ? pattern : pattern.slice(0, wildcard);
  const dir = fixed.slice(0, fixed.lastIndexOf("/") + 1);
  if (dir.startsWith("./") || dir.startsWith("../")) {
    return path.resolve(path.dirname(importer), dir);
  }
  if (dir.startsWith("/")) return root ? path.resolve(root, `.${dir}`) : null;
  for (const { find, replacement } of aliases) {
    const matches =
      typeof find === "string" ? dir === find || dir.startsWith(`${find}/`) : find.test(dir);
    if (matches) {
      const resolved = dir.replace(find, replacement);
      return path.isAbsolute(resolved) ? path.resolve(resolved) : null;
    }
  }
  return null;
}

/**
 * The directories the `import.meta.glob` calls in `code` list, or `null` when one cannot be
 * named: an argument that is not a literal, a `base` option, or a pattern that is not relative,
 * root-relative or behind an alias.
 */
export function findImportGlobDirs(
  code: string,
  importer: string,
  resolution: FarmImportGlobResolution = {},
): string[] | null {
  const dirs: string[] = [];
  for (const call of code.matchAll(IMPORT_GLOB_CALL)) {
    IMPORT_GLOB_PATTERNS.lastIndex = call.index + call[0].length;
    const match = IMPORT_GLOB_PATTERNS.exec(code);
    if (!match) return null;
    if (
      match[2] === "," &&
      /\bbase\s*:/.test(remainingArguments(code, IMPORT_GLOB_PATTERNS.lastIndex))
    ) {
      return null;
    }
    for (const literal of match[1]!.matchAll(STRING_LITERAL)) {
      const pattern = literal[1] ?? literal[2] ?? literal[3] ?? "";
      // A negative pattern only narrows what the others match.
      if (pattern.startsWith("!")) continue;
      const dir = globBaseDir(pattern, importer, resolution);
      if (!dir) return null;
      dirs.push(dir);
    }
  }
  return dirs;
}

interface WatchFileContext {
  addWatchFile(id: string): void;
}
type PluginHookHandler = (this: WatchFileContext, ...args: unknown[]) => unknown;

/** Hooks that can report a file they read with `this.addWatchFile`. */
const WATCH_FILE_HOOKS = ["buildStart", "resolveId", "load", "transform"] as const;
const reportingPlugins = new WeakSet<object>();
const recordingWatchFileContexts = new WeakMap<WatchFileContext, WatchFileContext>();

/** `context`, with the files its hook reports reading added to every active record. */
function recordingWatchFiles(context: WatchFileContext): WatchFileContext {
  let cached = recordingWatchFileContexts.get(context);
  if (cached) return cached;

  const addWatchFile = (id: string) => {
    const file = moduleFile(id);
    if (file) for (const record of activeRecords) record.modules.add(file);
    context.addWatchFile(id);
  };
  const boundMethods = new Map<PropertyKey, { raw: Function; bound: Function }>();

  cached = new Proxy(context, {
    get(target, key) {
      if (key === "addWatchFile") return addWatchFile;
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      let entry = boundMethods.get(key);
      if (!entry || entry.raw !== value) {
        entry = { raw: value, bound: value.bind(target) };
        boundMethods.set(key, entry);
      }
      return entry.bound;
    },
  });
  recordingWatchFileContexts.set(context, cached);
  return cached;
}

/**
 * Has a plugin's hooks add the files they report reading with `this.addWatchFile` to every active
 * record. Vite reports a stylesheet's `@import`s and `url()` files, a worker's modules, and a
 * `new URL(..., import.meta.url)` asset this way rather than loading them as modules, and Rolldown
 * does not list them to plugins.
 */
function recordPluginWatchFiles(plugin: Record<string, unknown>): void {
  if (reportingPlugins.has(plugin)) return;
  reportingPlugins.add(plugin);
  for (const name of WATCH_FILE_HOOKS) {
    const hook = plugin[name] as PluginHookHandler | { handler?: unknown } | undefined;
    const handler = typeof hook === "function" ? hook : hook?.handler;
    if (typeof handler !== "function") continue;
    const recording: PluginHookHandler = function (...args) {
      return handler.apply(activeRecords.size > 0 ? recordingWatchFiles(this) : this, args);
    };
    plugin[name] = typeof hook === "function" ? recording : { ...hook, handler: recording };
  }
}

/**
 * Records every module a bundle loaded, including ones tree shaking left out of its output, every
 * file a plugin reported reading for one, and the directories its `import.meta.glob` calls list.
 * Added to each bundle the production build runs; it does nothing outside a recorded build. It runs
 * before Vite's glob plugin rewrites the calls.
 */
export function farmBuildRecordPlugin() {
  const resolution: FarmImportGlobResolution = {};
  return {
    name: "farm:build-record",
    configResolved(
      config: FarmImportGlobResolution & {
        resolve?: { alias?: unknown };
        plugins?: readonly unknown[];
      },
    ) {
      resolution.root = config.root;
      const aliases = config.resolve?.alias;
      if (Array.isArray(aliases)) resolution.aliases = aliases;
      // A recorded build runs only Vite's and Farm.js's own plugins: an app with its own disables
      // the cache. Vite builds each bundle from these plugin objects after this hook.
      if (activeRecords.size === 0) return;
      for (const plugin of config.plugins ?? []) {
        if (plugin && typeof plugin === "object") {
          recordPluginWatchFiles(plugin as Record<string, unknown>);
        }
      }
    },
    transform: {
      filter: { code: IMPORT_GLOB },
      handler(code: string, id: string) {
        if (activeRecords.size === 0 || !code.includes(IMPORT_GLOB)) return null;
        const importer = moduleFile(id);
        // A package's files change only through an install, which the lockfile stamps.
        if (!importer || importer.split(path.sep).includes("node_modules")) return null;
        const dirs = findImportGlobDirs(code, importer, resolution);
        for (const record of activeRecords) {
          if (!dirs) record.unknownGlob = true;
          else for (const dir of dirs) record.globDirs.add(dir);
        }
        return null;
      },
    },
    buildEnd(this: { getModuleIds(): Iterable<string> }) {
      if (activeRecords.size === 0) return;
      for (const id of this.getModuleIds()) {
        const file = moduleFile(id);
        if (!file) continue;
        for (const record of activeRecords) record.modules.add(file);
      }
    },
  };
}

/** A generated declaration or client file the build rewrote inside the app. */
export function recordFarmBuildGeneratedFile(file: string): void {
  for (const record of activeRecords) record.generatedFiles.add(path.resolve(file));
}

/** A directory the build wrote its deployable output to. */
export function recordFarmBuildOutputDir(dir: string): void {
  for (const record of activeRecords) record.outputDirs.add(path.resolve(dir));
}

/** The build rendered pages to HTML, whose content can depend on data no file holds. */
export function recordFarmBuildPrerender(): void {
  for (const record of activeRecords) record.prerendered = true;
}
