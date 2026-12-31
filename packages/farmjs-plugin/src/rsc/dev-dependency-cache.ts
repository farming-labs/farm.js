import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { version as viteVersion, type DevEnvironment, type TransformResult } from "vite";
import { dropReactSourceMap } from "./dev-source-maps.js";

interface CompiledDependency {
  /** The stamp of the pre-bundled file it was compiled from. */
  mtimeMs: number;
  size: number;
  result: TransformResult;
}

/** Lets the modules a start compiles together go into one write. */
const WRITE_DELAY_MS = 500;

/** Changes when results are kept in another form. */
const FORMAT = 2;

/**
 * Keeps what a server environment compiles of its pre-bundled packages for the next dev start.
 * React's Flight runtimes are most of the JavaScript an RSC app's first page needs, and every start
 * parsed and rewrote them again. A pre-bundled file is immutable under its `?v=` version, on which
 * Vite has browsers cache it for good, and the version is part of the id each result is kept under.
 */
export function reuseCompiledDependencies(environment: DevEnvironment): void {
  const { cacheDir, define } = environment.config;
  const file = path.join(cacheDir, `farm-compiled-deps-${environment.name}.json`);
  const key = createHash("sha256")
    .update(JSON.stringify([FORMAT, viteVersion, define]))
    .digest("hex");
  const read = async () => {
    try {
      const stored = JSON.parse(await fs.readFile(file, "utf8"));
      if (stored.key === key) {
        return new Map<string, CompiledDependency>(Object.entries(stored.modules));
      }
    } catch {
      // None yet, or one a stopped process left unfinished.
    }
    return new Map<string, CompiledDependency>();
  };
  const write = async (modules: Map<string, CompiledDependency>) => {
    // Packages pre-bundled again have a new version. The old results are of no use.
    const version = environment.depsOptimizer?.metadata.browserHash;
    const current = [...modules].filter(([id]) => version && id.includes(version));
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify({ key, modules: Object.fromEntries(current) }));
      await fs.rename(temporary, file);
    } catch {
      // The next start compiles them again.
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  };

  let compiled: Promise<Map<string, CompiledDependency>> | undefined;
  let pendingWrite: ReturnType<typeof setTimeout> | undefined;
  const compile = environment.transformRequest.bind(environment);
  environment.transformRequest = async (url, ...options) => {
    if (!environment.depsOptimizer?.isOptimizedDepUrl(url)) return compile(url, ...options);
    const { moduleGraph } = environment;
    const module = await moduleGraph.ensureEntryFromUrl(url);
    if (module.transformResult || !module.id || !module.file) return compile(url, ...options);

    const modules = await (compiled ??= read());
    const kept = modules.get(module.id);
    const stat = await fs.stat(module.file).catch(() => null);
    if (kept && stat && kept.mtimeMs === stat.mtimeMs && kept.size === stat.size) {
      if (!module.transformResult) moduleGraph.updateModuleTransformResult(module, kept.result);
      return kept.result;
    }

    const result = await compile(url, ...options);
    if (result) dropReactSourceMap(result, module.file);
    // The first start pre-bundles the file while it compiles.
    const bundled = stat ?? (await fs.stat(module.file).catch(() => null));
    if (result && bundled) {
      modules.set(module.id, { mtimeMs: bundled.mtimeMs, size: bundled.size, result });
      clearTimeout(pendingWrite);
      pendingWrite = setTimeout(() => void write(modules), WRITE_DELAY_MS);
      pendingWrite.unref();
    }
    return result;
  };
}
