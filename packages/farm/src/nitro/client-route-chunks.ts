import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { initSync as initModuleLexer, parse as lexModule } from "es-module-lexer";
import type { ChunkingContext, CodeSplittingGroup } from "rolldown";
import { specifiers } from "../package-imports";

/**
 * The routes each island can render on, by the island's module path: every route whose page,
 * layouts or route slots reach the island through server imports (the build's hydration plans,
 * which stop at `"use client"` boundaries). Plain data, so it can cross process and cache
 * boundaries.
 */
export type FarmIslandRoutes = Record<string, readonly string[]>;

/**
 * The routes each island renders on, from the client routes' islands (their pages', layouts' and
 * route slots' hydration plans). `unknown` are islands that also render where the build has no
 * client route, which keep no routes: the chunk group treats them as lazy entries.
 */
export function collectFarmIslandRoutes(
  clientRoutes: ReadonlyArray<{
    pattern: string;
    isolatedBoundaries: ReadonlyArray<{ modulePath: string }>;
  }>,
  unknown: ReadonlyArray<{ modulePath: string }> = [],
): FarmIslandRoutes {
  const routes = routesByIsland(clientRoutes);
  for (const { modulePath } of unknown) routes.delete(modulePath);
  return toIslandRoutes(routes);
}

/**
 * The routes each of `partial`'s islands can render on: islands that render on some responses of
 * their routes and not others, such as the islands a dynamic route's page reaches, of which each
 * URL renders its own. They stay lazy entries, but one that renders only on routes that load a
 * module anyway doesn't keep that module out of the routes' chunks. Islands in `unknown`, which
 * also render outside the client routes, are left out.
 */
export function collectFarmPartialIslandRoutes(
  clientRoutes: ReadonlyArray<{
    pattern: string;
    isolatedBoundaries: ReadonlyArray<{ modulePath: string }>;
  }>,
  partial: ReadonlyArray<{ modulePath: string }>,
  unknown: ReadonlyArray<{ modulePath: string }> = [],
): FarmIslandRoutes {
  const all = routesByIsland(clientRoutes);
  const routes = new Map<string, Set<string>>();
  for (const { modulePath } of partial) {
    const islandRoutes = all.get(modulePath);
    if (islandRoutes) routes.set(modulePath, islandRoutes);
  }
  for (const { modulePath } of unknown) routes.delete(modulePath);
  return toIslandRoutes(routes);
}

function routesByIsland(
  clientRoutes: ReadonlyArray<{
    pattern: string;
    isolatedBoundaries: ReadonlyArray<{ modulePath: string }>;
  }>,
): Map<string, Set<string>> {
  const routes = new Map<string, Set<string>>();
  for (const route of clientRoutes) {
    for (const { modulePath } of route.isolatedBoundaries) {
      let islandRoutes = routes.get(modulePath);
      if (!islandRoutes) routes.set(modulePath, (islandRoutes = new Set()));
      islandRoutes.add(route.pattern);
    }
  }
  return routes;
}

function toIslandRoutes(routes: ReadonlyMap<string, ReadonlySet<string>>): FarmIslandRoutes {
  const result: FarmIslandRoutes = {};
  for (const [modulePath, islandRoutes] of routes) {
    const sorted = [...islandRoutes].sort();
    result[modulePath] = sorted;
    // The bundler names a module by its real path.
    let real: string | undefined;
    try {
      real = fs.realpathSync.native(modulePath);
    } catch {
      // Not a file on disk: the bundler keeps the path as given.
    }
    if (real && real !== modulePath) result[real] = sorted;
  }
  return result;
}

/**
 * The islands that hydrate as soon as their page loads (`load`) wherever they render, by module
 * path and real path, as {@link collectFarmIslandRoutes} keys them.
 */
export function collectFarmEagerIslands(
  clientRoutes: ReadonlyArray<{
    isolatedBoundaries: ReadonlyArray<{ modulePath: string; islandStrategy?: string | null }>;
  }>,
): Set<string> {
  const eager = new Set<string>();
  const deferred = new Set<string>();
  for (const route of clientRoutes) {
    for (const { modulePath, islandStrategy } of route.isolatedBoundaries) {
      (islandStrategy === "load" ? eager : deferred).add(modulePath);
    }
  }
  const result = new Set<string>();
  for (const modulePath of eager) {
    if (deferred.has(modulePath)) continue;
    result.add(modulePath);
    try {
      result.add(fs.realpathSync.native(modulePath));
    } catch {
      // Not a file on disk: the bundler keeps the path as given.
    }
  }
  return result;
}

/** React's packages, which islands mode's React chunk owns (islands-react-chunk.ts). */
const REACT_MODULE = /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/;

/**
 * Chunks holding styles stay files of their own: Vite's CSS plugin emits a style module's CSS from
 * every chunk that lists it.
 */
const STYLE_MODULE = /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss|sss)(?:\?|$)/;

/** The runtime Rolldown puts in a chunk of its own under strict execution order. */
const ROLLDOWN_RUNTIME_MODULE = "\0rolldown/runtime.js";

/** Rolldown keys a Windows module graph by native or forward-slash paths; Vite uses the latter. */
const moduleKey = (id: string) => id.replace(/\\/g, "/");

/** What loads a module: the start points that reach it through the bindings they use. */
interface ModuleReaders {
  /** Indexes of the routes of the islands that reach it. */
  routes: Set<number>;
  /** The islands that reach it. */
  islands: Set<string>;
  /** Other dynamic entries (lazy imports, the client's own runtime chunks) that reach it. */
  lazy: Set<string>;
  /** Entries (the client entry, islands mode's boot) that reach it. */
  entries: Set<string>;
}

/**
 * A chunk group that puts the modules islands share into one chunk per set of routes that load
 * them, instead of one per set of islands.
 *
 * Automatic chunking makes a chunk for each set of entries that reach a module. In islands mode
 * every island is an entry of its own, so islands that always render together on the same routes
 * still split their shared code into a chunk per combination, and a page loads hundreds of small
 * files. A module's signature here is:
 *
 * - the union of the routes of the islands that reach it;
 * - each other dynamic entry (a lazy import, the client's own runtime chunks) that reaches it, so
 *   loading one never pulls in modules it doesn't import, unless it can load only on routes in
 *   that union: a lazy import loads only where a module that imports it runs, and an island of a
 *   dynamic route's page only on that route. Those routes load the module anyway; and
 * - each entry that reaches it.
 *
 * Modules with equal signatures share a chunk, so a route loads a merged chunk only when its
 * islands reach every module in it. A route can still load code of an island it reaches statically
 * but doesn't render in a particular response.
 *
 * Reaching follows the bindings a module imports, as tree shaking does, not every module it names:
 * an island that imports one icon through a package's barrel reaches that icon's module, not the
 * other icons the barrel re-exports (see {@link collectReaders}).
 *
 * Captured modules don't bring their dependencies along (`includeDependenciesRecursively: false`):
 * a module shared by more routes keeps its own signature instead of joining a smaller set's chunk.
 * That needs strict execution order, which the caller checks.
 *
 * Left to automatic chunking: entry and dynamic-entry modules, style modules, React, Rolldown's
 * runtime, modules no island reaches, and signatures whose modules all have the same start points,
 * which automatic chunking puts in one chunk anyway and the 32 KB copy can still inline. An island
 * without known routes counts as a lazy entry: a chunk it loads holds only modules it reaches.
 */
export function createFarmRouteChunkGroup(
  islandRoutes: FarmIslandRoutes,
  root: string,
  eagerIslands: ReadonlySet<string> = new Set(),
  partialIslandRoutes: FarmIslandRoutes = {},
): CodeSplittingGroup {
  const eager = new Set([...eagerIslands].map(moduleKey));
  const routeIndexes = new Map<string, number>();
  const indexes = (routes: readonly string[]) =>
    routes.map((route) => {
      let index = routeIndexes.get(route);
      if (index === undefined) routeIndexes.set(route, (index = routeIndexes.size));
      return index;
    });
  const islands = new Map<string, number[]>();
  for (const [island, routes] of Object.entries(islandRoutes)) {
    if (routes.length > 0) islands.set(moduleKey(island), indexes(routes));
  }
  const partial = new Map<string, number[]>();
  for (const [island, routes] of Object.entries(partialIslandRoutes)) {
    const key = moduleKey(island);
    if (routes.length > 0 && !islands.has(key)) partial.set(key, indexes(routes));
  }

  // The modules the bundler keeps: it asks `test` about each before the first `name`.
  const included = new Set<string>();
  let names: Map<string, string> | undefined;

  return {
    debugName: "farm-route-shared",
    includeDependenciesRecursively: false,
    test(moduleId) {
      // A new chunking pass (another output) starts from the modules it keeps.
      if (names) {
        names = undefined;
        included.clear();
      }
      included.add(moduleId);
      return true;
    },
    name(moduleId, context) {
      names ??= planChunkNames(
        context,
        islands,
        partial,
        included,
        [...routeIndexes.keys()],
        root,
        eager,
      );
      return names.get(moduleId) ?? null;
    },
  };
}

/**
 * The chunk of each module the group captures. A signature whose modules automatic chunking would
 * put in one chunk anyway (they have the same start points) is left to it, so copying common
 * chunks into their readers still applies to it.
 */
function planChunkNames(
  context: ChunkingContext,
  islands: ReadonlyMap<string, number[]>,
  partial: ReadonlyMap<string, number[]>,
  included: ReadonlySet<string>,
  routePatterns: readonly string[],
  root: string,
  eager: ReadonlySet<string>,
): Map<string, string> {
  const islandGroups = new Map<string, string[]>();
  const readers = new Map<string, ModuleReaders>();
  const signatures = new Map<string, { modules: string[]; startSets: Set<string> }>();
  const factsOf = createModuleFacts(context);
  const readersOf = (id: string) => {
    if (!readers.has(id)) collectReaders(id, factsOf, islands, included, readers);
    return readers.get(id);
  };
  // The routes a lazy entry can load on, or null where it can load on any page. An island with
  // partial routes loads only on them; a module imported with `import()` loads only where a
  // module that imports it runs.
  const possible = new Map<string, number[] | null>();
  const possibleRoutes = (start: string): number[] | null => {
    const known = possible.get(start);
    if (known !== undefined) return known;
    const own = partial.get(moduleKey(start));
    if (own) {
      possible.set(start, own);
      return own;
    }
    // A cycle of lazy entries can load anywhere one of them can.
    possible.set(start, null);
    const facts = factsOf(start);
    const routes = new Set<number>();
    let bounded = facts !== null && !facts.isEntry && facts.dynamicImporters.length > 0;
    for (const importer of bounded ? facts!.dynamicImporters : []) {
      const islandRoutes = islands.get(moduleKey(importer));
      if (islandRoutes) {
        for (const route of islandRoutes) routes.add(route);
        continue;
      }
      const importerFacts = factsOf(importer);
      const importerReaders = readersOf(importer);
      if (!importerFacts || importerFacts.isEntry || !importerReaders) {
        bounded = false;
        break;
      }
      const starts = importerFacts.startPoint
        ? [importer, ...importerReaders.lazy]
        : [...importerReaders.lazy];
      if (importerReaders.entries.size > 0) bounded = false;
      for (const route of importerReaders.routes) routes.add(route);
      for (const other of starts) {
        const otherRoutes = possibleRoutes(other);
        if (!otherRoutes) bounded = false;
        else for (const route of otherRoutes) routes.add(route);
      }
      if (!bounded) break;
    }
    const result = bounded && routes.size > 0 ? [...routes] : null;
    possible.set(start, result);
    return result;
  };
  for (const id of included) {
    if (id === ROLLDOWN_RUNTIME_MODULE || STYLE_MODULE.test(id) || REACT_MODULE.test(id)) continue;
    const facts = factsOf(id);
    const key = moduleKey(id);
    if (facts && !facts.isEntry && eager.has(key) && islands.has(key)) {
      // An island only the client's island loader imports: islands that hydrate as soon as the
      // page loads on the same routes load together, so they can share a file.
      if (facts.importerCount === 0 && facts.dynamicImporterCount === 1) {
        const routes = [...new Set(islands.get(key))].sort((a, b) => a - b).join(",");
        let group = islandGroups.get(routes);
        if (!group) islandGroups.set(routes, (group = []));
        group.push(id);
      }
      continue;
    }
    if (!facts || facts.startPoint) continue;
    const reached = readersOf(id);
    if (!reached || reached.islands.size === 0) continue;
    const lazy = [...reached.lazy].sort();
    const entries = [...reached.entries].sort().join("\n");
    // A lazy entry that loads only on routes that load the module anyway adds no reader.
    const lazyReaders = lazy
      .filter((start) => !possibleRoutes(start)?.every((route) => reached.routes.has(route)))
      .join("\n");
    const signature = [
      [...reached.routes].sort((a, b) => a - b).join(","),
      lazyReaders,
      entries,
    ].join("\0");
    let group = signatures.get(signature);
    if (!group) signatures.set(signature, (group = { modules: [], startSets: new Set() }));
    group.modules.push(id);
    group.startSets.add(
      [[...reached.islands].sort().join("\n"), lazy.join("\n"), entries].join("\0"),
    );
  }
  const names = new Map<string, string>();
  for (const [routes, group] of islandGroups) {
    if (group.length < 2) continue;
    const key = routes
      .split(",")
      .map((index) => routePatterns[Number(index)])
      .sort()
      .join("\n");
    const name = `islands-${createHash("sha256").update(key).digest("hex").slice(0, 8)}`;
    for (const id of group) names.set(id, name);
  }
  // Route patterns and paths from the app's root, so a build names a chunk the same on every
  // machine and keeps its name when other routes change.
  const portable = (id: string) => moduleKey(path.relative(root, id));
  for (const [signature, group] of signatures) {
    if (group.startSets.size < 2) continue;
    const [routes, lazy, entries] = signature.split("\0") as [string, string, string];
    const key = [
      routes
        .split(",")
        .map((index) => routePatterns[Number(index)])
        .sort()
        .join("\n"),
      ...[lazy, entries].map((ids) => (ids ? ids.split("\n").map(portable).sort().join("\n") : "")),
    ].join("\0");
    const name = `routes-${createHash("sha256").update(key).digest("hex").slice(0, 8)}`;
    for (const id of group.modules) names.set(id, name);
  }
  return names;
}

/** What the planner needs to know of a module, read once from the bundler's module info. */
interface ModuleFacts {
  id: string;
  isEntry: boolean;
  /** An entry or a dynamically imported module: a chunk starts with it. */
  startPoint: boolean;
  /** How many modules import it statically. */
  importerCount: number;
  /** How many modules import it with `import()`. */
  dynamicImporterCount: number;
  /** The modules that import it with `import()`. */
  dynamicImporters: readonly string[];
  /** Declared free of side effects (`moduleSideEffects: false`). */
  sideEffectFree: boolean;
  /** Every module it is linked to: what it imports and what imports it, statically or not. */
  linked: readonly string[];
  shape: ModuleShape;
}

/**
 * Reads each module's info from the bundler at most once.
 *
 * Each `getModuleInfo` call builds a new object, with the module's code, across the bundler's
 * native boundary, and the chunking callback that plans the names keeps every one of them alive
 * until it returns. Asking for a module on each edge of each start point's walk ran a large app's
 * build out of memory; this keeps only the facts the plan uses, one set per module.
 */
function createModuleFacts(context: ChunkingContext): (id: string) => ModuleFacts | null {
  const facts = new Map<string, ModuleFacts | null>();
  return (id) => {
    let known = facts.get(id);
    if (known !== undefined) return known;
    const info = context.getModuleInfo(id);
    if (info) {
      // Each property of the info is a getter that copies its value out of the bundler again, the
      // module's whole code for `code`: read each one once.
      const isEntry = info.isEntry;
      const importedIds = info.importedIds;
      const dynamicImporters = info.dynamicImporters;
      const importers = info.importers;
      known = {
        id,
        isEntry,
        startPoint: isEntry || dynamicImporters.length > 0,
        importerCount: importers.length,
        dynamicImporterCount: dynamicImporters.length,
        dynamicImporters,
        sideEffectFree: info.moduleSideEffects === false,
        linked: [...importedIds, ...info.dynamicallyImportedIds, ...importers, ...dynamicImporters],
        shape: readModuleShape(info.code, importedIds, info.exports),
      };
    } else known = null;
    facts.set(id, known);
    return known;
  };
}

/** The names a module asks of another: some, all of them (a namespace), or none (`import "x"`). */
type Names = readonly string[] | "all" | "none";

/** A binding another module provides: its module and the name it has there (`*`: a namespace). */
interface Binding {
  id: string;
  name: string;
}

/** What a module imports and re-exports, read from its code with es-module-lexer. */
interface ModuleShape {
  /** Its import declarations: what its own code uses. */
  imports: Array<{ id: string; names: Names }>;
  /** Exports it takes from another module, by exported name. */
  reexports: Map<string, Binding>;
  /** The modules it re-exports every name of (`export * from`). */
  stars: string[];
  /** The names it exports, `*` re-exports aside. */
  exports: ReadonlySet<string>;
}

let moduleLexerReady = false;

const unquote = (name: string) => name.replace(/^(["'])(.*)\1$/, "$2");

/**
 * Reads a module's import and export declarations and pairs each with the module the bundler
 * resolved it to: `importedIds` lists them in the order the code first names their specifiers.
 * A module the lexer can't read, or whose specifiers don't pair up, imports all it names.
 */
function readModuleShape(
  code: string | null,
  importedIds: readonly string[],
  exportNames: readonly string[],
): ModuleShape {
  const opaque: ModuleShape = {
    imports: importedIds.map((id) => ({ id, names: "all" })),
    reexports: new Map(),
    stars: [],
    exports: new Set(exportNames.filter((name) => name !== "*")),
  };
  if (code == null) return opaque;
  if (!moduleLexerReady) {
    initModuleLexer();
    moduleLexerReady = true;
  }
  let lexed: ReturnType<typeof lexModule>;
  try {
    lexed = lexModule(code);
  } catch {
    return opaque;
  }
  const [imports, exports] = lexed;
  const declarations = imports.filter((entry) => entry.d === -1 && entry.n !== undefined);
  const specifierIds = new Map<string, string>();
  for (const { n } of declarations) {
    if (!specifierIds.has(n!)) specifierIds.set(n!, importedIds[specifierIds.size]!);
  }
  if (specifierIds.size !== importedIds.length) return opaque;

  const shape: ModuleShape = {
    imports: [],
    reexports: new Map(),
    stars: [],
    exports: opaque.exports,
  };
  // Local names of imported bindings, for `export { name }` of one.
  const locals = new Map<string, Binding>();
  for (const declaration of declarations) {
    const id = specifierIds.get(declaration.n!)!;
    const statement = code.slice(declaration.ss, declaration.se);
    const star = /^export\s*\*\s*(?:as\s+([\w$]+|"[^"]*"|'[^']*')\s*)?from\b/.exec(statement);
    if (star) {
      if (star[1]) shape.reexports.set(unquote(star[1]), { id, name: "*" });
      else shape.stars.push(id);
      continue;
    }
    const exported = /^export\s*\{([^}]*)\}\s*from\b/.exec(statement);
    if (exported) {
      for (const { imported, local } of specifiers(exported[1]!)) {
        shape.reexports.set(unquote(local), { id, name: unquote(imported) });
      }
      continue;
    }
    const imported =
      /^import\s*(?:([\w$]+)\s*,?\s*)?(?:\*\s*as\s+([\w$]+)|\{([^}]*)\})?\s*(from\b)?/.exec(
        statement,
      );
    if (!imported || (!imported[4] && (imported[1] || imported[2] || imported[3]))) {
      // Not a form this reads: everything it could name.
      shape.imports.push({ id, names: "all" });
      continue;
    }
    if (!imported[4]) {
      shape.imports.push({ id, names: "none" });
      continue;
    }
    const names: string[] = [];
    if (imported[1]) {
      names.push("default");
      locals.set(imported[1], { id, name: "default" });
    }
    if (imported[2]) locals.set(imported[2], { id, name: "*" });
    for (const name of specifiers(imported[3] ?? "")) {
      names.push(unquote(name.imported));
      locals.set(name.local, { id, name: unquote(name.imported) });
    }
    shape.imports.push({ id, names: imported[2] ? "all" : names });
  }
  // `import { a } from "x"; export { a }` passes `a` through like `export { a } from "x"`.
  for (const entry of exports) {
    const binding = entry.ln === undefined ? undefined : locals.get(entry.ln);
    if (binding && !shape.reexports.has(entry.n)) shape.reexports.set(entry.n, binding);
  }
  return shape;
}

/**
 * Collects the readers of every module linked to `seed`: the bundler's graph through `seed`'s
 * entries, walked once. A graph with an unlinked part (an entry that shares no module with the
 * others) is collected when the group first asks for one of its modules.
 *
 * From each entry and dynamic entry, the walk follows the bindings each module uses, as tree
 * shaking does: a module the bundler keeps (`included`) runs and imports what its declarations
 * name; a name asked of a module passes through its re-exports to the module that declares it. A
 * module the bundler drops, such as a side-effect-free barrel, adds only the names asked of it.
 * Where the code can't say which bindings a name passes through, the walk follows all of them, so a
 * module's readers are never fewer than the bundler's.
 */
function collectReaders(
  seed: string,
  factsOf: (id: string) => ModuleFacts | null,
  islands: ReadonlyMap<string, number[]>,
  included: ReadonlySet<string>,
  readers: Map<string, ModuleReaders>,
): void {
  const linked = new Set<string>();
  const startPoints: ModuleFacts[] = [];
  const pending = [seed];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (linked.has(id) || readers.has(id)) continue;
    linked.add(id);
    const facts = factsOf(id);
    if (!facts) continue;
    if (facts.startPoint) startPoints.push(facts);
    for (const other of facts.linked) if (!linked.has(other)) pending.push(other);
  }
  for (const id of linked) {
    readers.set(id, { routes: new Set(), islands: new Set(), lazy: new Set(), entries: new Set() });
  }

  const shapeOf = (id: string) => factsOf(id)?.shape ?? null;
  const sideEffectFree = (id: string) => factsOf(id)?.sideEffectFree === true;
  // The names a module exports through `export *` too, for finding which star provides a name.
  const allExports = new Map<string, Set<string>>();
  const exportsOf = (id: string): ReadonlySet<string> => {
    let names = allExports.get(id);
    if (names) return names;
    allExports.set(id, (names = new Set()));
    const shape = shapeOf(id);
    if (!shape) return names;
    for (const name of shape.exports) names.add(name);
    for (const star of shape.stars) {
      for (const name of exportsOf(star)) if (name !== "default") names.add(name);
    }
    return names;
  };

  for (const start of startPoints) {
    const routes = start.isEntry ? undefined : islands.get(moduleKey(start.id));
    const reach = (id: string) => {
      const reached = readers.get(id);
      if (!reached || id === start.id) return;
      if (start.isEntry) reached.entries.add(start.id);
      else if (routes) {
        reached.islands.add(start.id);
        for (const route of routes) reached.routes.add(route);
      } else reached.lazy.add(start.id);
    };
    const running = new Set<string>();
    const evaluated = new Set<string>();
    const asked = new Map<string, Set<string> | "all">();
    const requests: Array<{ id: string; names: Names }> = [{ id: start.id, names: "none" }];
    // The module runs: it is reached, and so is what its own code imports.
    const run = (id: string) => {
      if (running.has(id)) return;
      running.add(id);
      reach(id);
      for (const declaration of shapeOf(id)?.imports ?? []) requests.push(declaration);
      evaluate(id);
    };
    // Importing a module evaluates its dependencies, and the bundler keeps the side effects of
    // each that may have some: the module's own code says whether it does, so any module not
    // declared free of them counts. A module declared free of them doesn't evaluate its own.
    const evaluate = (id: string) => {
      const pending = [id];
      for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        if (evaluated.has(next)) continue;
        evaluated.add(next);
        const shape = shapeOf(next);
        if (!shape) continue;
        for (const dependency of [
          ...shape.imports.map((declaration) => declaration.id),
          ...[...shape.reexports.values()].map((binding) => binding.id),
          ...shape.stars,
        ]) {
          if (evaluated.has(dependency) || sideEffectFree(dependency)) continue;
          if (included.has(dependency)) run(dependency);
          pending.push(dependency);
        }
      }
    };
    // A name asked of a module that declares none it passes on: what its code imports provides it.
    // A dropped module's imports are asked once, however many of its names are.
    const provided = new Set<string>();
    const provide = (id: string) => {
      if (included.has(id) || id === start.id) run(id);
      else if (!provided.has(id)) {
        provided.add(id);
        for (const declaration of shapeOf(id)?.imports ?? []) requests.push(declaration);
      }
    };
    for (let request = requests.pop(); request; request = requests.pop()) {
      const { id, names } = request;
      if (included.has(id) || id === start.id) run(id);
      else if (!sideEffectFree(id)) evaluate(id);
      if (names === "none") continue;
      const shape = shapeOf(id);
      if (!shape) continue;
      const before = asked.get(id);
      if (before === "all") continue;
      if (names === "all") {
        asked.set(id, "all");
        for (const binding of shape.reexports.values()) {
          requests.push({ id: binding.id, names: binding.name === "*" ? "all" : [binding.name] });
        }
        for (const star of shape.stars) requests.push({ id: star, names: "all" });
        provide(id);
        continue;
      }
      const seen = before ?? new Set<string>();
      asked.set(id, seen);
      for (const name of names) {
        if (seen.has(name)) continue;
        seen.add(name);
        const binding = shape.reexports.get(name);
        if (binding) {
          requests.push({ id: binding.id, names: binding.name === "*" ? "all" : [binding.name] });
          continue;
        }
        const stars =
          name === "default" ? [] : shape.stars.filter((star) => exportsOf(star).has(name));
        if (!shape.exports.has(name) && stars.length > 0) {
          for (const star of stars) requests.push({ id: star, names: [name] });
          continue;
        }
        provide(id);
      }
    }
  }
}
