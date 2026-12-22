// @vitest-environment node

import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  rolldown,
  type ChunkingContext,
  type CodeSplittingOptions,
  type OutputChunk,
  type OutputOptions,
} from "rolldown";
import { afterEach, describe, expect, it } from "vitest";
import { createFarmClientChunksPlugin } from "../nitro/client-chunks";
import {
  collectFarmEagerIslands,
  collectFarmIslandRoutes,
  collectFarmPartialIslandRoutes,
  type FarmIslandRoutes,
} from "../nitro/client-route-chunks";

/**
 * In islands mode every island is an entry of its own, so automatic chunking split the modules
 * islands share into a chunk per set of islands that reach them, even when those islands always
 * render together on the same routes: a page loaded one small file per combination.
 */

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  delete (globalThis as Record<string, unknown>).__farmRouteChunkTest;
});

/** Each island and the shared modules it imports; each lazy module and the shared ones it imports. */
interface Fixture {
  islands: Record<string, string[]>;
  lazy?: Record<string, { importer: string; imports: string[] }>;
  /**
   * Shared modules islands import through a barrel module that re-exports each of them: the app's
   * own, or a package's that declares them free of side effects (`pure`).
   */
  barrel?: { names: string[]; pure?: boolean };
  /** Islands an island imports directly, as a client component renders another. */
  islandImports?: Record<string, string[]>;
}

/**
 * An islands client: the entry imports each island dynamically, as islands mode's loader table
 * does. A shared module counts its evaluations and is large enough that copying never applies.
 */
function sources({
  islands,
  lazy = {},
  barrel,
  islandImports = {},
}: Fixture): Record<string, string> {
  const shared = new Set([
    ...Object.values(islands).flat(),
    ...Object.values(lazy).flatMap((module) => module.imports),
  ]);
  const files: Record<string, string> = {
    "entry.mjs": `globalThis.__farmRouteChunkTest = { evaluations: {}, islands: {
${Object.keys(islands)
  .map((island) => `  ${island}: () => import("./${island}.mjs"),`)
  .join("\n")}
} };`,
  };
  const kit = barrel?.pure ? "node_modules/kit/" : "";
  for (const name of shared) {
    const value = `export const ${name} = ${JSON.stringify(`${name}:`.padEnd(40 * 1024, name))};`;
    files[`${barrel?.names.includes(name) ? kit : ""}${name}.mjs`] =
      kit && barrel!.names.includes(name)
        ? value
        : `const counts = globalThis.__farmRouteChunkTest.evaluations;
counts.${name} = (counts.${name} ?? 0) + 1;
${value}`;
  }
  if (barrel) {
    // Star and named re-exports, as a component library's index mixes them.
    files[`${kit}barrel.mjs`] = barrel.names
      .map((name, index) =>
        index % 2 ? `export { ${name} } from "./${name}.mjs";` : `export * from "./${name}.mjs";`,
      )
      .join("\n");
    if (kit) {
      files[`${kit}package.json`] = JSON.stringify({
        name: "kit",
        type: "module",
        main: "barrel.mjs",
        sideEffects: false,
      });
    }
  }
  const from = (name: string) =>
    !barrel?.names.includes(name) ? `./${name}.mjs` : kit ? "kit" : "./barrel.mjs";
  for (const [island, imports] of Object.entries(islands)) {
    const lazyImports = Object.entries(lazy).filter(([, module]) => module.importer === island);
    files[`${island}.mjs`] =
      `${imports.map((name) => `import { ${name} } from "${from(name)}";`).join("\n")}
${(islandImports[island] ?? []).map((other) => `export { values as ${other}Values } from "./${other}.mjs";`).join("\n")}
export const values = () => [${imports.map((name) => `${name}.length`).join(", ")}];
${lazyImports.map(([name]) => `export const ${name} = () => import("./${name}.mjs");`).join("\n")}`;
  }
  for (const [name, module] of Object.entries(lazy)) {
    files[`${name}.mjs`] =
      `${module.imports.map((shared) => `import { ${shared} } from "./${shared}.mjs";`).join("\n")}
export const values = () => [${module.imports.map((shared) => `${shared}.length`).join(", ")}];`;
  }
  return files;
}

interface Bundle {
  chunks: OutputChunk[];
  dir: string;
  /** The files a dynamic entry loads: its chunk and every chunk it imports statically. */
  loads(module: string): string[];
  /** The files holding a module. */
  filesOf(module: string): string[];
}

/** Bundles the fixture with the islands web client's output options for `routes`. */
async function bundle(
  fixture: Fixture,
  routes: Record<string, string[]> | undefined,
  output: OutputOptions = {},
  moduleInfoReads?: Map<string, number>,
  eager: string[] = [],
  partial: Record<string, string[]> = {},
): Promise<Bundle> {
  // Real paths, as the bundler names modules.
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "farm-route-chunks-")));
  dirs.push(dir);
  await mkdir(path.join(dir, "src"));
  for (const [file, source] of Object.entries(sources(fixture))) {
    await mkdir(path.dirname(path.join(dir, "src", file)), { recursive: true });
    await writeFile(path.join(dir, "src", file), source);
  }
  const islandRoutes: FarmIslandRoutes | undefined = routes && {};
  for (const [route, islands] of Object.entries(routes ?? {})) {
    for (const island of islands) {
      const id = path.join(dir, "src", `${island}.mjs`);
      islandRoutes![id] = [...(islandRoutes![id] ?? []), route];
    }
  }
  // Islands without known routes that render only on some of these routes.
  const partialIslandRoutes: FarmIslandRoutes = {};
  for (const [route, islands] of Object.entries(partial)) {
    for (const island of islands) {
      const id = path.join(dir, "src", `${island}.mjs`);
      partialIslandRoutes[id] = [...(partialIslandRoutes[id] ?? []), route];
    }
  }
  const plugin = createFarmClientChunksPlugin({
    inlineCommonChunks: true,
    islandsReact: false,
    ...(islandRoutes ? { islandRoutes } : {}),
    eagerIslands: new Set(eager.map((island) => path.join(dir, "src", `${island}.mjs`))),
    partialIslandRoutes,
  });
  const options = plugin.outputOptions.handler({ format: "esm", ...output });
  if (moduleInfoReads) {
    // Count the route group's module info reads: each crosses the bundler's native boundary.
    const groups = (options?.codeSplitting as CodeSplittingOptions | undefined)?.groups ?? [];
    const group = groups.find((candidate) => candidate.debugName === "farm-route-shared")!;
    const name = group.name as (id: string, context: ChunkingContext) => string | null;
    group.name = (id, context) =>
      name(id, {
        getModuleInfo(moduleId: string) {
          moduleInfoReads.set(moduleId, (moduleInfoReads.get(moduleId) ?? 0) + 1);
          const info = context.getModuleInfo(moduleId);
          // Each property is a getter that copies its value out of the bundler, `code` included.
          return (
            info &&
            new Proxy(info, {
              get(target, property) {
                const key = `${moduleId}#${String(property)}`;
                moduleInfoReads.set(key, (moduleInfoReads.get(key) ?? 0) + 1);
                return Reflect.get(target, property);
              },
            })
          );
        },
      } as ChunkingContext);
  }
  const build = await rolldown({
    input: path.join(dir, "src", "entry.mjs"),
    platform: "browser",
    preserveEntrySignatures: false,
    // The hooks that read which modules the client imports dynamically.
    plugins: [{ name: plugin.name, buildStart: plugin.buildStart, buildEnd: plugin.buildEnd }],
  });
  const result = await build.write({ ...(options ?? output), dir: path.join(dir, "out") });
  await build.close();
  const chunks = result.output.filter((chunk): chunk is OutputChunk => chunk.type === "chunk");
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const moduleFile = (module: string) => path.join(dir, "src", `${module}.mjs`).replace(/\\/g, "/");
  return {
    chunks,
    dir: path.join(dir, "out"),
    loads(module) {
      const start = chunks.find(
        (chunk) => chunk.facadeModuleId?.replace(/\\/g, "/") === moduleFile(module),
      )!;
      const seen = new Set<string>();
      const pending = [start.fileName];
      for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
        if (seen.has(name)) continue;
        seen.add(name);
        pending.push(...byName.get(name)!.imports);
      }
      return [...seen];
    },
    filesOf(module) {
      return chunks
        .filter((chunk) =>
          chunk.moduleIds.some((id) =>
            [moduleFile(module), moduleFile(`node_modules/kit/${module}`)].includes(
              id.replace(/\\/g, "/"),
            ),
          ),
        )
        .map((chunk) => chunk.fileName);
    },
  };
}

/** The shared modules whose code a set of loaded files holds. */
function modulesIn(result: Bundle, files: Iterable<string>, modules: string[]): string[] {
  const loaded = new Set(files);
  return modules.filter((module) => result.filesOf(module).some((file) => loaded.has(file)));
}

/** What a route loads: the files of each of its islands. */
function routeLoads(result: Bundle, islands: string[]): Set<string> {
  return new Set(islands.flatMap((island) => result.loads(island)));
}

// Three islands that always render together, each pair sharing a module.
const TOGETHER: Fixture = { islands: { a: ["ab", "ac"], b: ["ab", "bc"], c: ["ac", "bc"] } };

describe("islands mode's route chunks", () => {
  it("puts the code of islands that always render together in one file", async () => {
    const automatic = await bundle(TOGETHER, undefined, {
      codeSplitting: true,
      strictExecutionOrder: true,
    });
    const merged = await bundle(TOGETHER, { "/": ["a", "b", "c"], "/docs": ["a", "b", "c"] });

    // Automatically, one file per pair.
    const pairs = ["ab", "ac", "bc"];
    expect(new Set(pairs.flatMap((pair) => automatic.filesOf(pair))).size).toBe(3);
    // Merged, one file the three islands share, and nothing else is copied.
    const files = new Set(pairs.flatMap((pair) => merged.filesOf(pair)));
    expect(files.size).toBe(1);
    for (const island of ["a", "b", "c"]) {
      expect(merged.loads(island)).toContain([...files][0]);
    }
    expect(routeLoads(merged, ["a", "b", "c"]).size).toBeLessThan(
      routeLoads(automatic, ["a", "b", "c"]).size,
    );
  });

  it("runs each merged module once and keeps one state", async () => {
    const { chunks, dir } = await bundle(TOGETHER, { "/": ["a", "b", "c"] });
    const entry = chunks.find((chunk) => chunk.isEntry)!;
    await import(pathToFileURL(path.join(dir, entry.fileName)).href);
    const test = (globalThis as Record<string, any>).__farmRouteChunkTest;
    const a = await test.islands.a();
    expect(test.evaluations).toEqual({ ab: 1, ac: 1 });
    expect(a.values()).toEqual([40 * 1024, 40 * 1024]);
    await test.islands.b();
    await test.islands.c();
    expect(test.evaluations).toEqual({ ab: 1, ac: 1, bc: 1 });
  });

  it("loads no module of another route's islands", async () => {
    // a and b render on one route, c and d on another; ac and x are shared across them.
    const fixture: Fixture = {
      islands: { a: ["ab", "ac", "x"], b: ["ab", "x"], c: ["cd", "ac", "x"], d: ["cd", "x"] },
    };
    const routes = { "/one": ["a", "b"], "/two": ["c", "d"] };
    const result = await bundle(fixture, routes);
    const modules = ["ab", "ac", "cd", "x"];

    // Each route loads every module its islands import, and none only the other route's do.
    expect(modulesIn(result, routeLoads(result, routes["/one"]), modules)).toEqual([
      "ab",
      "ac",
      "x",
    ]);
    expect(modulesIn(result, routeLoads(result, routes["/two"]), modules)).toEqual([
      "ac",
      "cd",
      "x",
    ]);
    // The modules both routes load share a file.
    expect(result.filesOf("ac")).toEqual(result.filesOf("x"));
  });

  it("keeps a lazily imported module from loading code its importer's routes don't", async () => {
    // A search dialog island a imports lazily reads `bc`, which only /'s islands load: a also
    // renders on /other.
    const fixture: Fixture = {
      ...TOGETHER,
      lazy: { search: { importer: "a", imports: ["bc"] } },
    };
    const result = await bundle(fixture, { "/": ["a", "b", "c"], "/other": ["a"] });

    expect(modulesIn(result, result.loads("search"), ["ab", "ac", "bc"])).toEqual(["bc"]);
    // The modules only islands read still share a file.
    expect(result.filesOf("ab")).toEqual(result.filesOf("ac"));
    expect(result.filesOf("ab")).not.toEqual(result.filesOf("bc"));
  });

  it("puts what a lazily imported module reads in its route's file where the route loads it", async () => {
    // a, which imports the search dialog, renders only on /, whose islands load `bc` anyway.
    const fixture: Fixture = {
      ...TOGETHER,
      lazy: { search: { importer: "a", imports: ["bc"] } },
    };
    const result = await bundle(fixture, { "/": ["a", "b", "c"] });

    expect(result.filesOf("bc")).toHaveLength(1);
    expect(result.filesOf("ab")).toEqual(result.filesOf("bc"));
    expect(result.filesOf("ac")).toEqual(result.filesOf("bc"));
    // Opening the dialog loads its own file and none the route didn't load.
    const route = routeLoads(result, ["a", "b", "c"]);
    expect(result.loads("search").filter((file) => !route.has(file))).toHaveLength(1);
  });

  it("merges what a dynamic route's page islands share with islands on all its URLs", async () => {
    // a and b render on every URL of /posts/[slug] (its layout's islands); d is one of its page's.
    const fixture: Fixture = { islands: { a: ["ab", "ad"], b: ["ab"], d: ["ad"] } };
    const routes = { "/posts/[slug]": ["a", "b"] };

    const result = await bundle(fixture, routes, {}, undefined, [], { "/posts/[slug]": ["d"] });
    expect(result.filesOf("ad")).toEqual(result.filesOf("ab"));

    // A page island that also renders on /about, where nothing else loads `ad`, keeps it apart.
    const wider = await bundle(fixture, routes, {}, undefined, [], {
      "/posts/[slug]": ["d"],
      "/about": ["d"],
    });
    expect(wider.filesOf("ad")).not.toEqual(wider.filesOf("ab"));
    expect(modulesIn(wider, wider.loads("d"), ["ab", "ad"])).toEqual(["ad"]);
  });

  it("follows the names an island imports through a package's barrel", async () => {
    // a and b render on one route, c on another; each imports one module through the barrel.
    const fixture: Fixture = {
      islands: { a: ["w1"], b: ["w2"], c: ["w3"] },
      barrel: { names: ["w1", "w2", "w3"], pure: true },
    };
    const result = await bundle(fixture, { "/one": ["a", "b"], "/two": ["c"] });

    // Every island names the barrel, which names every module, but /two reaches w3 only.
    expect(modulesIn(result, result.loads("c"), ["w1", "w2", "w3"])).toEqual(["w3"]);
    expect(result.filesOf("w1")).toHaveLength(1);
    expect(result.filesOf("w2")).toEqual(result.filesOf("w1"));
  });

  it("counts the modules a barrel runs for their side effects", async () => {
    // The app's own barrel: importing it runs every module it re-exports.
    const fixture: Fixture = {
      islands: { a: ["w1", "ab"], b: ["w2", "ab"], c: ["w3"] },
      barrel: { names: ["w1", "w2", "w3"] },
    };
    const result = await bundle(fixture, { "/one": ["a", "b"], "/two": ["c"] });

    // c loads every module the barrel runs, and none that only a and b import.
    expect(modulesIn(result, result.loads("c"), ["ab", "w1", "w2", "w3"])).toEqual([
      "w1",
      "w2",
      "w3",
    ]);
  });

  it("reads each module's info and code from the bundler once", async () => {
    // Each read copies the module's info, or its code, out of the bundler, and the planning callback
    // keeps every copy alive until it returns: a read per import edge per island, or of the code per
    // re-export, ran a large app out of memory.
    const fixture: Fixture = {
      islands: { a: ["w1", "ab", "ac"], b: ["w2", "ab", "bc"], c: ["w3", "ac", "bc"] },
      lazy: { la: { importer: "a", imports: ["ab", "w1"] } },
      barrel: { names: ["w1", "w2", "w3"] },
    };
    const reads = new Map<string, number>();
    const result = await bundle(fixture, { "/one": ["a", "b"], "/two": ["c"] }, {}, reads);

    expect([...reads.keys()].filter((key) => key.endsWith("#code")).length).toBeGreaterThan(8);
    expect(Math.max(...reads.values())).toBe(1);
    expect(modulesIn(result, result.loads("c"), ["ab", "w1", "w2", "w3"])).toEqual([
      "w1",
      "w2",
      "w3",
    ]);
  });

  it("merges no module of an island without known routes into another one's file", async () => {
    // u renders where the build has no client route: it is in no route's islands.
    const fixture: Fixture = {
      islands: { a: ["ab", "au"], b: ["ab", "bu"], c: ["ac"], u: ["au", "bu"] },
    };
    const result = await bundle(fixture, { "/": ["a", "b", "c"] });

    expect(modulesIn(result, result.loads("u"), ["ab", "ac", "au", "bu"])).toEqual(["au", "bu"]);
    expect(result.filesOf("ab")).not.toEqual(result.filesOf("au"));
  });

  it("puts islands that hydrate on load on the same routes in one file", async () => {
    // a, b and c render on every route, d on one; c waits for an interaction.
    const fixture: Fixture = {
      islands: { a: ["ab"], b: ["ab"], c: ["ab"], d: ["ab"] },
    };
    const routes = { "/": ["a", "b", "c", "d"], "/docs": ["a", "b", "c"] };
    const result = await bundle(fixture, routes, {}, undefined, ["a", "b", "d"]);

    // Without the eager list, every island keeps a file of its own.
    const separate = await bundle(fixture, routes);
    expect(new Set(["a", "b"].flatMap((island) => separate.filesOf(island))).size).toBe(2);

    expect(result.filesOf("a")).toHaveLength(1);
    expect(result.filesOf("b")).toEqual(result.filesOf("a"));
    // A deferred island and one on other routes keep their own files.
    expect(result.filesOf("c")).not.toEqual(result.filesOf("a"));
    expect(result.filesOf("d")).not.toEqual(result.filesOf("a"));

    // Each island's import still gives its own exports, and running one runs neither the other's
    // code nor its own twice.
    const entry = result.chunks.find((chunk) => chunk.isEntry)!;
    await import(pathToFileURL(path.join(result.dir, entry.fileName)).href);
    const test = (globalThis as Record<string, any>).__farmRouteChunkTest;
    const a = await test.islands.a();
    const b = await test.islands.b();
    expect(a).not.toBe(b);
    expect(a.values()).toEqual([40 * 1024]);
    expect(b.values()).toEqual([40 * 1024]);
    expect(await test.islands.a()).toBe(a);
    expect(test.evaluations).toEqual({ ab: 1 });
  });

  it("keeps an island another module imports in a file of its own", async () => {
    // a imports b's module directly as well: b's code belongs with a, not with b's routes.
    const fixture: Fixture = { islands: { a: ["ab"], b: ["ab"], c: ["ab"] } };
    const result = await bundle(fixture, { "/": ["a", "b", "c"] }, {}, undefined, ["a", "b", "c"]);
    const withImport = await bundle(
      { islands: { a: ["ab"], b: ["ab"], c: ["ab"] }, islandImports: { a: ["b"] } },
      { "/": ["a", "b", "c"] },
      {},
      undefined,
      ["a", "b", "c"],
    );

    expect(result.filesOf("b")).toEqual(result.filesOf("a"));
    expect(withImport.filesOf("c")).toEqual(withImport.filesOf("a"));
    // b keeps one file of its own instead of joining a and c's.
    expect(withImport.filesOf("b")).toHaveLength(1);
    expect(withImport.filesOf("b")).not.toEqual(withImport.filesOf("a"));
  });

  it("leaves chunks to an app whose output options split them", () => {
    const plugin = createFarmClientChunksPlugin({
      inlineCommonChunks: true,
      islandsReact: true,
      islandRoutes: { "/app/src/island.tsx": ["/"] },
    });
    expect(plugin.outputOptions.handler({ format: "esm" })).toMatchObject({
      strictExecutionOrder: true,
      codeSplitting: {
        groups: [
          { debugName: "react" },
          { debugName: "farm-route-shared", includeDependenciesRecursively: false },
        ],
      },
    });
    for (const output of [
      { codeSplitting: true },
      { codeSplitting: { groups: [{ name: "react", test: /react/ }] } },
      { manualChunks: () => undefined },
    ]) {
      expect(plugin.outputOptions.handler({ format: "esm", ...output })).toBeNull();
    }
    // Strict execution order, separate chunks and ES modules are required.
    for (const output of [
      { strictExecutionOrder: false },
      { preserveModules: true },
      { format: "cjs" as const },
    ]) {
      const result = plugin.outputOptions.handler({ format: "esm", ...output });
      expect(JSON.stringify(result?.codeSplitting ?? {})).not.toContain("farm-route-shared");
    }
  });
});

describe("collectFarmEagerIslands", () => {
  it("lists the islands that hydrate on load wherever they render", () => {
    const island = (name: string, islandStrategy: string) => ({
      modulePath: `/app/src/${name}.tsx`,
      islandStrategy,
    });
    const eager = collectFarmEagerIslands([
      { isolatedBoundaries: [island("header", "load"), island("chart", "visible")] },
      { isolatedBoundaries: [island("header", "load"), island("menu", "load")] },
      // The same module waits elsewhere: loading it early there would change when it downloads.
      { isolatedBoundaries: [island("menu", "idle")] },
    ]);
    expect([...eager]).toEqual(["/app/src/header.tsx"]);
  });
});

describe("collectFarmPartialIslandRoutes", () => {
  it("lists the routes of islands that render on some of their routes' URLs", () => {
    const island = (name: string) => ({ modulePath: `/app/${name}.tsx` });
    const routes = collectFarmPartialIslandRoutes(
      [
        { pattern: "/posts/[slug]", isolatedBoundaries: [island("header"), island("sample")] },
        { pattern: "/", isolatedBoundaries: [island("header"), island("search")] },
        { pattern: "/docs/[...path]", isolatedBoundaries: [island("search")] },
      ],
      [island("sample"), island("search")],
      // The docs adapter renders the search island outside client routes.
      [island("search")],
    );
    expect(routes).toEqual({ [island("sample").modulePath]: ["/posts/[slug]"] });
  });
});

describe("collectFarmIslandRoutes", () => {
  it("lists each island's routes and drops islands that render outside client routes", async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "farm-island-routes-")));
    dirs.push(dir);
    const island = (name: string) => ({ modulePath: path.join(dir, `${name}.tsx`) });
    for (const name of ["header", "card", "search"]) {
      await writeFile(island(name).modulePath, "");
    }
    // A link to an island resolves to its real path in the client build.
    await symlink(island("card").modulePath, path.join(dir, "card-link.tsx"));

    const routes = collectFarmIslandRoutes(
      [
        { pattern: "/b", isolatedBoundaries: [island("header"), island("card-link")] },
        { pattern: "/a", isolatedBoundaries: [island("header"), island("search")] },
      ],
      // The docs adapter renders the layout's search island on its own routes.
      [island("search")],
    );
    expect(routes).toEqual({
      [island("header").modulePath]: ["/a", "/b"],
      [island("card-link").modulePath]: ["/b"],
      [island("card").modulePath]: ["/b"],
    });
  });
});
