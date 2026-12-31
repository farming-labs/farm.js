/**
 * Nitro-based production build for RSC (React Server Components).
 * Wraps the built RSC entry (fetch handler) in a Nitro server for Vercel etc.
 * Based on: https://github.com/hi-ogawa/vite-plugins (packages/nitro), vite-plugin-rsc-deploy-example.
 */

import path from "path";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import {
  writeFileSync,
  readFileSync,
  mkdirSync,
  copyFileSync,
  existsSync,
  readdirSync,
  lstatSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "fs";
import type { Nitro, NitroConfig } from "nitro/types";
import {
  FARM_NODE_ENV_MODULE_FILE,
  FARM_NODE_ENV_MODULE_SOURCE,
  type PrerenderCompressionQueue,
} from "@farm.js/core/internal/production-node-env";
import { hasFarmRscActions, readFarmRscActionCallers } from "./action-callers.js";
import { resolveRscBuildOutputPath } from "./build-paths.js";
import { isRscWorkersPreset } from "./presets.js";
import { standInForWorkerModules } from "./worker-modules.js";
import {
  farmRscMobileClientManifestPath,
  finalizeFarmRscMobileClient,
  patchFarmRscMobileShellClient,
  patchFarmRscNativeStylesheets,
} from "./mobile-client.js";

const MANIFEST_FILENAME = "__vite_rsc_assets_manifest.js";
const MIN_MANIFEST_BYTES = 100; // real manifest is ~500+, stub is 64
const POLL_INTERVAL_MS = 50;
const POLL_TIMEOUT_MS = 15_000;
const BUNDLED_RSC_RUNTIMES = ["@farming-labs/strata"] as const;
const runtimeRequire = createRequire(import.meta.url);
const runtimePackagesByRoot = new Map<string, Map<string, string>>();

/**
 * Register a server runtime owned by the Farm plugin so production output is
 * self-contained even when the application does not install it directly.
 */
export function registerRscNitroRuntimePackage(
  root: string,
  packageName: string,
  packageRoot: string,
): void {
  const resolvedRoot = path.resolve(root);
  const packages = runtimePackagesByRoot.get(resolvedRoot) ?? new Map<string, string>();
  packages.set(packageName, path.resolve(packageRoot));
  runtimePackagesByRoot.set(resolvedRoot, packages);
}

function copyDir(src: string, dest: string, ignoredNames = new Set<string>()): void {
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src)) {
    if (ignoredNames.has(name)) continue;
    const srcPath = path.join(src, name);
    const destPath = path.join(dest, name);
    if (statSync(srcPath).isDirectory()) copyDir(srcPath, destPath, ignoredNames);
    else copyFileSync(srcPath, destPath);
  }
}

/** @internal */
export function rewriteRscEntryImports(serverDir: string, serverDistDir: string): void {
  const entryChunkPaths: string[] = [];
  const findEntryChunks = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const candidate = path.join(dir, name);
      if (statSync(candidate).isDirectory()) findEntryChunks(candidate);
      else if (name === "rsc-entry.mjs") entryChunkPaths.push(candidate);
    }
  };
  for (const chunksDir of ["chunks", "_chunks", "_build"]) {
    findEntryChunks(path.join(serverDir, chunksDir));
  }
  // Node resolves a relative import from the importer's real location, so both ends are real paths:
  // a server dir reached through a link (macOS's /var -> /private/var) would otherwise climb too far.
  const realServerDistDir = realpathSync(serverDistDir);
  for (const entryChunkPath of entryChunkPaths) {
    let code = readFileSync(entryChunkPath, "utf-8");
    const entryDir = realpathSync(path.dirname(entryChunkPath));
    const relativeImport = (target: string) => {
      const relative = path.relative(entryDir, target).replace(/\\/g, "/");
      return relative.startsWith(".") ? relative : `./${relative}`;
    };
    // Match any path that ends with dist/rsc/index.js, dist/ssr/index.js or the NODE_ENV module
    // (minified, no spaces)
    for (const [environment, file] of [
      ["rsc", "index.js"],
      ["rsc", FARM_NODE_ENV_MODULE_FILE],
      ["ssr", "index.js"],
    ] as const) {
      const pattern = new RegExp(
        `(["'\`])[^"'\`]*?dist/${environment}/${file.replace(/\./g, "\\.")}\\1`,
        "g",
      );
      code = code.replace(
        pattern,
        JSON.stringify(relativeImport(path.join(realServerDistDir, environment, file))),
      );
    }
    writeFileSync(entryChunkPath, code, "utf-8");
  }
}

function detectBundledRscRuntimes(rendererPath: string): Map<string, string> {
  const packages = new Map<string, string>();
  const rendererDir = path.dirname(path.resolve(rendererPath));
  const files: string[] = [];
  const collectJavaScript = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const candidate = path.join(dir, name);
      if (statSync(candidate).isDirectory()) collectJavaScript(candidate);
      else if (/\.(?:c|m)?js$/.test(name)) files.push(candidate);
    }
  };
  collectJavaScript(rendererDir);

  const source = files.map((file) => readFileSync(file, "utf-8")).join("\n");
  for (const packageName of BUNDLED_RSC_RUNTIMES) {
    if (!source.includes(packageName)) continue;
    try {
      const manifestPath = runtimeRequire.resolve(`${packageName}/package.json`);
      packages.set(packageName, path.dirname(manifestPath));
    } catch {
      throw new Error(
        `[Farm.js] The RSC bundle uses ${packageName}, but Farm could not locate its bundled runtime.`,
      );
    }
  }
  return packages;
}

/**
 * The prerender server runs the Vite output in place, before the runtime packages are copied next
 * to the server output, and a strict install (pnpm) does not expose a package the plugin depends
 * on from the app root. Links them where the Vite output resolves from; returns the cleanup.
 */
function linkRuntimePackages(viteDistDir: string, packages: ReadonlyMap<string, string>) {
  const nodeModules = path.join(viteDistDir, "node_modules");
  const ownsNodeModules = !existsSync(nodeModules);
  const links: string[] = [];
  for (const [packageName, packageRoot] of packages) {
    const link = path.join(nodeModules, ...packageName.split("/"));
    try {
      lstatSync(link);
      continue;
    } catch {}
    mkdirSync(path.dirname(link), { recursive: true });
    // A junction needs no privileges on Windows; elsewhere the type is ignored.
    symlinkSync(packageRoot, link, "junction");
    links.push(link);
  }
  return () => {
    // Removes the links, never what they point at.
    if (ownsNodeModules) rmSync(nodeModules, { recursive: true, force: true });
    else for (const link of links) rmSync(link, { force: true });
  };
}

function copyRuntimePackages(serverDir: string, packages: ReadonlyMap<string, string>): void {
  if (packages.size === 0) return;

  const outputPackagePath = path.join(serverDir, "package.json");
  const outputPackage = JSON.parse(readFileSync(outputPackagePath, "utf-8")) as {
    dependencies?: Record<string, string>;
  };
  outputPackage.dependencies ??= {};

  const copiedPackages = new Set<string>();
  const copyPackage = (packageName: string, packageRoot: string) => {
    if (copiedPackages.has(packageName)) return;
    const manifestPath = path.join(packageRoot, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
      version?: string;
      optionalDependencies?: Record<string, string>;
    };

    copyDir(
      packageRoot,
      path.join(serverDir, "node_modules", ...packageName.split("/")),
      new Set(["node_modules"]),
    );
    outputPackage.dependencies![packageName] = manifest.version ?? "0.0.0";
    copiedPackages.add(packageName);

    const packageRequire = createRequire(manifestPath);
    for (const optionalDependency of Object.keys(manifest.optionalDependencies ?? {})) {
      try {
        const optionalManifestPath = packageRequire.resolve(`${optionalDependency}/package.json`);
        copyPackage(optionalDependency, path.dirname(optionalManifestPath));
      } catch {
        // Package managers only install optional dependencies for the current
        // build platform. Missing platform packages are expected.
      }
    }
  };

  for (const [packageName, packageRoot] of packages) {
    copyPackage(packageName, packageRoot);
  }

  writeFileSync(outputPackagePath, JSON.stringify(outputPackage, null, 2), "utf-8");
}

/**
 * Wait for the RSC plugin to write the assets manifest to dist/rsc (it may run after closeBundle(ssr)).
 * Polls until the file exists and size > MIN_MANIFEST_BYTES or timeout.
 */
export function waitForRscManifest(
  root: string,
  outDir: string,
  options: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? POLL_TIMEOUT_MS;
  const manifestPath = resolveRscBuildOutputPath(root, outDir, "rsc", MANIFEST_FILENAME);
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      try {
        if (existsSync(manifestPath)) {
          const size = statSync(manifestPath).size;
          if (size >= MIN_MANIFEST_BYTES) {
            resolve();
            return;
          }
        }
      } catch {
        // ignore
      }
      if (Date.now() >= deadline) {
        reject(new Error(`Timeout waiting for RSC manifest at ${manifestPath}`));
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

/**
 * Wait until all RSC build outputs exist (rsc index, ssr index, manifest). Use in buildEnd(ssr) after a short delay.
 */
export function waitForRscOutputs(
  root: string,
  outDir: string,
  options: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const rendererPath = resolveRscBuildOutputPath(root, outDir, "rsc", "index.js");
  const ssrPath = resolveRscBuildOutputPath(root, outDir, "ssr", "index.js");
  const manifestInRsc = resolveRscBuildOutputPath(root, outDir, "rsc", MANIFEST_FILENAME);
  const manifestInSsr = resolveRscBuildOutputPath(root, outDir, "ssr", MANIFEST_FILENAME);
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      try {
        const manifestPath = existsSync(manifestInRsc) ? manifestInRsc : manifestInSsr;
        if (
          existsSync(rendererPath) &&
          existsSync(ssrPath) &&
          existsSync(manifestPath) &&
          statSync(manifestPath).size >= MIN_MANIFEST_BYTES
        ) {
          resolve();
          return;
        }
      } catch {
        // ignore
      }
      if (Date.now() >= deadline) {
        reject(new Error(`Timeout waiting for RSC outputs under ${path.join(root, outDir)}`));
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

/** Write a physical entry file. Use relative imports so we can externalize and copy dist into output. */
function writeRscEntryFile(
  buildDir: string,
  rendererPath: string,
  ssrPath?: string,
  prerenderedPagesModule?: string,
): string {
  const resolvedRenderer = path.resolve(rendererPath);
  const resolvedSsr = ssrPath ? path.resolve(ssrPath) : null;
  // Relative to buildDir (.nitro) -> e.g. ../dist/rsc/index.js
  const relRenderer = path.relative(buildDir, resolvedRenderer).replace(/\\/g, "/");
  const relSsr = resolvedSsr ? path.relative(buildDir, resolvedSsr).replace(/\\/g, "/") : null;
  const setSsLoader = relSsr
    ? `globalThis.__VITE_RSC_LOAD_SSR__ = () => import("./${relSsr}");`
    : "";
  // Imported first and kept external like the bundles, so it runs before React picks its
  // development or production build from NODE_ENV. Inlined, it would run after them.
  const relNodeEnv = path
    .relative(buildDir, path.join(path.dirname(resolvedRenderer), FARM_NODE_ENV_MODULE_FILE))
    .replace(/\\/g, "/");
  const code = `
import "./${relNodeEnv}";
${setSsLoader}
import * as entryExports from "./${relRenderer}";
import { defineEventHandler } from "h3";${
    prerenderedPagesModule
      ? `
import { readFarmPrerenderedPage } from ${JSON.stringify(prerenderedPagesModule)};`
      : ""
  }

function getFetchHandler(exports) {
  const def = exports?.default;
  if (def && typeof def === "object" && "fetch" in def && typeof def.fetch === "function") return def.fetch;
  if (typeof def === "function") return def;
  throw new Error("Invalid RSC server handler: expected default.fetch or default function");
}

const handler = getFetchHandler(entryExports);

function createRscRequest(event) {
  const node = event.node;
  const request = event.req?._request || event.req;
  if (!node?.req || !node?.res) return request;

  const controller = new AbortController();
  const cleanup = () => {
    node.req.off("aborted", abort);
    node.res.off("close", close);
    node.res.off("finish", cleanup);
  };
  const abort = () => {
    if (!controller.signal.aborted) controller.abort();
    cleanup();
  };
  const close = () => {
    if (!node.res.writableEnded) abort();
    else cleanup();
  };

  node.req.once("aborted", abort);
  node.res.once("close", close);
  node.res.once("finish", cleanup);
  if (node.req.aborted) abort();

  return new Request(request, { signal: controller.signal });
}

// The peer address the server adapter already knows; the rebuilt Request has
// no socket. Mirrors h3's getRequestIP without the forwarded header, which only
// trustProxy may honor.
function resolveClientAddress(event) {
  try {
    return event.req?.context?.clientAddress || event.req?.ip ||
      event.node?.req?.socket?.remoteAddress || undefined;
  } catch {
    return undefined;
  }
}

// Tells after() when Node sent the response, as core's Node entries do. Without it, the runtime
// passes every body through one more stream to see it end.
function createResponseFinishedHook(res) {
  if (typeof res?.once !== "function") return undefined;
  return (callback) => {
    // Node emits neither event again for a response that ended or whose client disconnected.
    if (res.writableEnded || res.destroyed) {
      queueMicrotask(callback);
      return;
    }
    const finish = () => {
      res.off("finish", finish);
      res.off("close", finish);
      callback();
    };
    res.once("finish", finish);
    res.once("close", finish);
  };
}

export default defineEventHandler(async (event) => {
  const response = await handler(createRscRequest(event), {
    waitUntil: (promise) => event.waitUntil(promise),
    onResponseFinished: createResponseFinishedHook(event.node?.res),
    clientAddress: resolveClientAddress(event),${
      prerenderedPagesModule ? "\n    readPrerenderedPage: readFarmPrerenderedPage," : ""
    }
  });
  // H3 appends the event's Vary (e.g. Accept-Encoding from static middleware) to the response's
  // own, which the app and the runtime both add to. Name each field once, on the response.
  const vary = [event.res.headers.get('vary'), response.headers.get('vary')]
    .filter(Boolean).join(',').split(',').map(value => value.trim()).filter(Boolean);
  if (!vary.length) return response;
  const fields = new Map(vary.map(value => [value.toLowerCase(), value]));
  const merged = fields.has('*') ? '*' : [...fields.values()].join(', ');
  event.res.headers.delete('vary');
  if (response.headers.get('vary') === merged) return response;
  // Copied, because the app may return the same Response again.
  const headers = new Headers(response.headers);
  headers.set('vary', merged);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
});
`.trim();
  const entryPath = path.join(buildDir, "rsc-entry.mjs");
  mkdirSync(buildDir, { recursive: true });
  writeFileSync(entryPath, code, "utf-8");
  return entryPath;
}

/**
 * Where a build writes its hashed files, and their URL. The server caches this whole directory for
 * a year and answers every miss below it, so it is not Vite's `assets`, where an app may have pages
 * and files from its public directory.
 */
export const RSC_ASSETS_DIR = "_farm/assets";

export type BuildRscNitroOptions = {
  /** Options Farm.js resolves from the app's config, such as Vercel Skew Protection's. */
  nitro?: Pick<NitroConfig, "manifest" | "vercel">;
  rendererPath: string;
  publicDir: string;
  ssrPath?: string;
  /** An app's own `build.assetsDir`. */
  assetsDir?: string;
  root: string;
  outputDir?: string;
  preset?: string;
};

function listModuleFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listModuleFiles(full));
    else if (/\.(?:m|c)?js$/.test(entry.name)) files.push(full);
  }
  return files;
}

/**
 * Copy the packages the RSC and SSR bundles load into the server output. Nitro traces only its own
 * bundle, and these are copied in afterwards; their code-split chunks and dynamic imports (such as
 * shiki's WebAssembly engine) reach package files the entry files alone do not. The RSC bundle
 * resolves packages with the react-server condition, the SSR bundle without it.
 */
async function traceRscBundleDependencies(
  root: string,
  serverDir: string,
  rscDir: string,
  ssrDir: string | null,
  traceCache: DependencyTraceCache,
): Promise<void> {
  const { traceNodeModules } = await import("nf3");
  const traces: Array<[string[], string[]]> = [
    [listModuleFiles(rscDir), ["react-server", "node", "import", "default"]],
    [ssrDir ? listModuleFiles(ssrDir) : [], ["node", "import", "default"]],
  ];
  let cache = traceCache;
  for (const [files, conditions] of traces) {
    if (files.length === 0) continue;
    cache = await nextDependencyTraceCache(cache);
    await traceNodeModules(files, { rootDir: root, outDir: serverDir, conditions, nft: { cache } });
  }
}

/** What `@vercel/nft` keeps in the `cache` object a trace is given. */
interface DependencyTraceCache {
  analysisCache?: Map<string, { isESM: boolean }>;
  fileCache?: Map<string, unknown>;
}

/**
 * Whether a CommonJS file may call `require.resolve()`: directly, or after it passes `require` on
 * under another name.
 */
function mayCallRequireResolve(source: string): boolean {
  return (
    /\brequire\s*\.\s*resolve\b/.test(source) ||
    (/\bcreateRequire\b|\brequire\b(?!\s*[(.\w])/.test(source) && /\bresolve\b/.test(source))
  );
}

/**
 * The cache for the next trace of the same files. Parsing them is most of a trace, and what they
 * import doesn't depend on the trace's conditions: each trace resolves that again. Only a CommonJS
 * file with a `require.resolve()` is analyzed again, because the analyzer resolves that itself,
 * with the conditions of its trace.
 */
async function nextDependencyTraceCache(
  cache: DependencyTraceCache,
): Promise<DependencyTraceCache> {
  const analysisCache: DependencyTraceCache["analysisCache"] = new Map();
  for (const [file, analysis] of cache.analysisCache ?? []) {
    if (!analysis.isESM) {
      const source = await cache.fileCache?.get(file);
      if (typeof source !== "string" && !Buffer.isBuffer(source)) continue;
      if (mayCallRequireResolve(source.toString())) continue;
    }
    analysisCache.set(file, analysis);
  }
  return { ...cache, analysisCache };
}

/**
 * Give the SSR bundle the browser entry's stylesheets and bootstrap script, so its HTML has styles
 * and hydrates. Runs on the Vite output before Nitro, so the prerender pass and the copies in the
 * server output render the same document. Only placeholders are replaced, so it is idempotent.
 */
function patchRscServerBundles(
  root: string,
  rscDir: string,
  ssrDir: string,
  publicDir: string,
): void {
  const ssrIndexPath = path.join(ssrDir, "index.js");
  const manifestPath = path.join(rscDir, MANIFEST_FILENAME);
  let bootstrapScriptContent = "";
  let clientEntryHref = "";
  let clientEntryStylesheets: string[] = [];
  let serverStylesheets: string[] = [];
  const RSC_CALL_SERVER_PLACEHOLDER =
    "(function(){if(typeof globalThis.__viteRscCallServer!=='function'){globalThis.__viteRscCallServer=function(){return Promise.reject(new Error(\"Farm.js: server actions not ready\"));}}})();\n";
  if (existsSync(manifestPath)) {
    try {
      const manifestContent = readFileSync(manifestPath, "utf-8");
      const start = manifestContent.indexOf("{");
      const end = manifestContent.lastIndexOf("}") + 1;
      if (start >= 0 && end > start) {
        // @vitejs/plugin-rsc records the client entry's URL and stylesheets, and those the server
        // modules import. Its SSR code builds the bootstrap script, `import(<url>)`, from that URL
        // at runtime.
        const manifest = JSON.parse(manifestContent.slice(start, end)) as {
          clientEntryUrl?: unknown;
          clientEntryDeps?: { css?: string[] };
          serverResources?: Record<string, { css?: string[] }>;
        };
        clientEntryStylesheets = manifest.clientEntryDeps?.css ?? [];
        serverStylesheets = Object.values(manifest.serverResources ?? {}).flatMap(
          (resources) => resources.css ?? [],
        );
        if (typeof manifest.clientEntryUrl === "string") {
          clientEntryHref = manifest.clientEntryUrl;
          bootstrapScriptContent = `import(${JSON.stringify(clientEntryHref)})`;
        }
      }
    } catch {
      // ignore
    }
  }
  const fullBootstrap = bootstrapScriptContent
    ? RSC_CALL_SERVER_PLACEHOLDER + bootstrapScriptContent
    : "";
  // An app with a `mobile` block: the server learns the mobile entry its shell documents load.
  // Only a build with the mobile entry has the placeholder, so other apps are left as they are.
  patchFarmRscMobileShellClient(rscDir, () =>
    finalizeFarmRscMobileClient({
      root,
      clientDir: publicDir,
      webEntry: clientEntryHref,
      stylesheets: [...serverStylesheets, ...clientEntryStylesheets],
    }),
  );
  patchFarmRscNativeStylesheets(rscDir, publicDir);
  if (existsSync(ssrIndexPath)) {
    try {
      let ssrCode = readFileSync(ssrIndexPath, "utf-8");
      ssrCode = ssrCode.replace(
        /(CLIENT_ENTRY_STYLESHEETS\s*=\s*)"__FARM_CLIENT_ENTRY_STYLESHEETS__"/,
        (_match, assignment: string) => assignment + JSON.stringify(clientEntryStylesheets),
      );
      // Only the assignment: the bundle also compares against the placeholder, and a second
      // run over an already patched bundle must leave that comparison intact.
      if (clientEntryHref && ssrCode.includes("__FARM_CLIENT_ENTRY_HREF__")) {
        ssrCode = ssrCode.replace(
          /(CLIENT_ENTRY_HREF\s*=\s*)"__FARM_CLIENT_ENTRY_HREF__"/,
          "$1" + JSON.stringify(clientEntryHref),
        );
      }
      if (fullBootstrap && ssrCode.includes("__FARM_BOOTSTRAP_SCRIPT__")) {
        ssrCode = ssrCode.replace(
          /=\s*["']__FARM_BOOTSTRAP_SCRIPT__["']/,
          "= " + JSON.stringify(fullBootstrap),
        );
      }
      writeFileSync(ssrIndexPath, ssrCode, "utf-8");
    } catch {
      // ignore
    }
  }
}

/** A file the prerender pass wrote: a page's HTML or its payload. */
interface PrerenderedFile {
  /** The URL that asks for it. */
  pathname: string;
  fileName: string;
}

/** What the RSC entry tells the build about a static page. */
interface PrerenderedPage {
  /** The URL of its Markdown, or null without one. */
  markdown: string | null;
  /** The config `headers()` that apply to it. */
  headers: { key: string; value: string }[];
}

/** The route the RSC entry answers, during the prerender pass only, with its static pages. */
const FARM_PRERENDER_ROUTES_PATH = "/__farm/rsc-prerender-routes";

/**
 * Prerender the app's static pages and their RSC payloads into the public output with Nitro's
 * prerenderer, which serves them before the server on every preset. The RSC entry lists the pages
 * (it has the route modules and their generateStaticParams), through Nitro's x-nitro-prerender
 * header on a seed route that is removed afterwards. Returns the pages it wrote by URL path, and
 * every file, payloads included.
 */
async function prerenderRscPages(
  nitro: Nitro,
  prerender: (nitro: Nitro) => Promise<void>,
  viteDistDir: string,
  compression: PrerenderCompressionQueue | undefined,
): Promise<{ pages: Map<string, PrerenderedPage>; files: PrerenderedFile[] }> {
  nitro.options.prerender = {
    ...nitro.options.prerender,
    routes: [FARM_PRERENDER_ROUTES_PATH],
    crawlLinks: false,
    // Failures are judged below: a seed that cannot run only skips prerendering.
    failOnError: false,
  };
  // The prerender server is a separate Nitro build of the same renderer entry. Point its imports of
  // the prebuilt bundles at the Vite output, as the server output's are pointed at their copies.
  nitro.hooks.hook("prerender:init", (prerenderer) => {
    prerenderer.hooks.hook("compiled", () => {
      const { serverDir } = prerenderer.options.output;
      rewriteRscEntryImports(serverDir, viteDistDir);
      if (isRscWorkersPreset(nitro.options.preset)) {
        standInForWorkerModules(path.join(serverDir, "index.mjs"));
      }
    });
  });
  let seedError: { message?: string } | undefined;
  let seedAnswered = false;
  let listed: Record<string, PrerenderedPage> = {};
  const failedPages: string[] = [];
  const pagePaths: string[] = [];
  const files: PrerenderedFile[] = [];
  nitro.hooks.hook("prerender:route", (route) => {
    if (route.route !== FARM_PRERENDER_ROUTES_PATH) {
      if (route.error) failedPages.push(`${route.route} (${route.error.message})`);
      else if (route.fileName) {
        // Nitro names the route decoded (/café); requests come for the encoded URL.
        const { pathname } = new URL(route.route, "http://localhost");
        files.push({ pathname, fileName: route.fileName });
        if (route.fileName.endsWith(".html")) pagePaths.push(pathname);
        compression?.enqueue(route);
      }
      return;
    }
    seedAnswered = true;
    seedError = route.error;
    listed = readListedPages(route.contents);
    removeSeedOutput(nitro, route.fileName);
  });
  nitro.hooks.hook("prerender:done", () => compression?.flush());
  const restoreEnv = setEnv({
    FARM_RSC_PRERENDER: "1",
    // Without it the entry lists no page that config headers apply to.
    FARM_RSC_PRERENDER_HEADERS: sendsStaticFileHeaders(nitro) ? "1" : undefined,
  });
  // Nitro throws when no route rendered, also with `failOnError: false`.
  let failure: unknown;
  try {
    await prerender(nitro);
  } catch (error) {
    failure = error;
  } finally {
    restoreEnv();
  }
  if (failure && !seedAnswered) seedError = failure as { message?: string };
  if (seedError) {
    // The server could not start in place (for example, a runtime package only the server output
    // carries). Every page still renders on request, so the build goes on without static files.
    console.warn(
      `[FARM] Prerendering skipped: the server could not list its static pages (${seedError.message}). Pages render on each request.`,
    );
    return { pages: new Map(), files: [] };
  }
  if (failedPages.length > 0) {
    // A page that asks to be static and fails to render fails the build, as in Next.js.
    throw new Error(`[FARM] Prerendering failed for:\n  ${failedPages.join("\n  ")}`);
  }
  if (failure) throw failure;
  const pages = new Map(
    pagePaths.map((page) => [page, listed[page] ?? { markdown: null, headers: [] }]),
  );
  await addPrerenderedPageHeaders(nitro, pages);
  return { pages, files };
}

/** Sets these environment variables, or removes the undefined ones, until the returned call. */
function setEnv(values: Record<string, string | undefined>): () => void {
  const previous = Object.keys(values).map((name) => [name, process.env[name]] as const);
  const apply = (entries: Iterable<readonly [string, string | undefined]>) => {
    for (const [name, value] of entries) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  apply(Object.entries(values));
  return () => apply(previous);
}

/** The static pages by URL path, from the seed route's answer. */
function readListedPages(contents: string | undefined): Record<string, PrerenderedPage> {
  const json = contents?.match(/<!--(\{.*\})-->/s)?.[1];
  return json ? (JSON.parse(json) as Record<string, PrerenderedPage>) : {};
}

/**
 * Whether static files are sent with the headers of Nitro's route rules: by the server itself, or by
 * a host whose preset writes them to its configuration.
 */
function sendsStaticFileHeaders({ options }: Nitro): boolean {
  return (
    Boolean(options.serveStatic) ||
    options.preset === "vercel" ||
    options.preset === "netlify" ||
    isRscWorkersPreset(options.preset)
  );
}

/**
 * The headers Farm.js's own build sends with a prerendered page and its payload: the page's link to
 * its Markdown, as when the server renders it, and the config `headers()` for both.
 *
 * Where the server sends the files, both must be revalidated too: without `Cache-Control`, a browser
 * may keep them by their `Last-Modified` date, and a page kept over a deployment names script files
 * the new one no longer has. The hosts do that by default, and limit the rules a site can have.
 */
async function addPrerenderedPageHeaders(
  nitro: Nitro,
  pages: Map<string, PrerenderedPage>,
): Promise<void> {
  if (!sendsStaticFileHeaders(nitro)) return;
  // Past Cloudflare's limit the worker sends a page with its headers, but a payload without them:
  // Nitro's worker sends a file under its own name before any rule. Leave the room to the pages.
  const { FARM_CLOUDFLARE_HEADER_RULE_LIMIT: limit = 0 } =
    await import("@farm.js/core/internal/production-node-env");
  const payloadHeaders =
    !isRscWorkersPreset(nitro.options.preset) ||
    Object.keys(nitro.options.routeRules).length + pages.size * 2 < limit;
  const defaults: Record<string, string> = nitro.options.serveStatic
    ? { "cache-control": "public, max-age=0, must-revalidate" }
    : {};
  for (const [page, { markdown, headers }] of pages) {
    const link = markdown
      ? { link: `<${markdown}>; rel="alternate"; type="text/markdown"` }
      : undefined;
    addRouteHeaders(nitro, page, { ...defaults, ...link }, headers);
    if (payloadHeaders) addRouteHeaders(nitro, payloadPathname(page), defaults, headers);
  }
  nitro.routing.sync();
}

/** The URL a client navigation to a page asks for. */
function payloadPathname(page: string): string {
  return `${page.endsWith("/") ? `${page}index` : page}.rsc`;
}

/** Adds a route rule, with config headers applied as the server applies them to a response. */
function addRouteHeaders(
  nitro: Nitro,
  pathname: string,
  defaults: Record<string, string>,
  configured: PrerenderedPage["headers"],
): void {
  const headers = new Headers(defaults);
  for (const { key, value } of configured) {
    if (key.toLowerCase() === "link") headers.append(key, value);
    else headers.set(key, value);
  }
  const added: Record<string, string> = {};
  headers.forEach((value, key) => (added[key] = value));
  if (Object.keys(added).length === 0) return;
  const rule = nitro.options.routeRules[pathname];
  nitro.options.routeRules[pathname] = { ...rule, headers: { ...added, ...rule?.headers } };
}

/**
 * The files that tell whether a page can post an action: its HTML, and its payload, which names its
 * modules. Actions are posted to the page, never to the payload's own URL.
 */
function actionPageFiles(page: string, fileNames: ReadonlyMap<string, string>): string[] {
  if (page.endsWith(".rsc")) return [];
  return [page, payloadPathname(page)].flatMap((name) => fileNames.get(name) ?? []);
}

/**
 * Fits the header rules of the prerendered pages into Cloudflare's limits, as Farm.js's own build
 * does: the worker sends a page whose rule found no room, with its headers, and a page that posts
 * server actions, which a file refuses. Loaded here, not with this module, because it came to
 * @farm.js/core with the worker's handler for those pages.
 */
async function fitCloudflarePageHeaders(
  nitro: Nitro,
  files: readonly PrerenderedFile[],
  root: string,
): Promise<void> {
  const { createFarmActionPageTest, fitFarmCloudflareOutput } =
    await import("@farm.js/core/internal/production-node-env");
  if (typeof fitFarmCloudflareOutput !== "function") return;
  const { dir, publicDir, serverDir } = nitro.options.output;
  const fileNames = new Map(files.map(({ pathname, fileName }) => [pathname, fileName]));
  await fitFarmCloudflareOutput({
    // Pages reads the rules beside its worker, and Workers from the assets directory.
    outputDir: nitro.options.preset === "cloudflare-pages" ? dir : publicDir,
    serverDir,
    pages: [...fileNames.keys()],
    postsActions:
      typeof createFarmActionPageTest === "function"
        ? createFarmActionPageTest({
            callers: await readFarmRscActionCallers(root),
            publicDir,
            filesOf: (page) => actionPageFiles(page, fileNames),
          })
        : undefined,
    fs,
    warn: (message) => console.warn(message),
  });
}

/**
 * Azure Static Web Apps answers every method of a prerendered page's URL from its file, which
 * refuses a POST. As in Farm.js's own build, send the server the actions such a page posts.
 */
async function routeAzureActionsAsCore(
  nitro: Nitro,
  files: readonly PrerenderedFile[],
  root: string,
): Promise<void> {
  const { createFarmActionPageTest, routeFarmAzureActions } =
    await import("@farm.js/core/internal/production-node-env");
  if (typeof routeFarmAzureActions !== "function") return;
  const fileNames = new Map(files.map(({ pathname, fileName }) => [pathname, fileName]));
  await routeFarmAzureActions({
    rootDir: nitro.options.rootDir,
    files: fileNames,
    postsActions: createFarmActionPageTest({
      callers: await readFarmRscActionCallers(root),
      publicDir: nitro.options.output.publicDir,
      filesOf: (page) => actionPageFiles(page, fileNames),
    }),
    fs,
    warn: (message) => console.warn(message),
  });
}

/**
 * Where the server sends the static files itself, serve them as Farm.js's own build does: byte
 * ranges, which seeking in a video needs, one URL per prerendered page, and a page's Markdown or
 * native views for a request that asks for them. Other presets' hosts serve the files. Loaded here, not with this
 * module: versions of @farm.js/core without the handler keep Nitro's.
 */
async function serveStaticFilesAsCore(
  nitro: Nitro,
  pages: Iterable<string>,
  nativeScreens: boolean,
): Promise<void> {
  if (!nitro.options.serveStatic) return;
  const { createNitroStaticRangePlugin } =
    await import("@farm.js/core/internal/production-node-env");
  if (typeof createNitroStaticRangePlugin !== "function") return;
  const plugin = createNitroStaticRangePlugin(runtimeRequire.resolve("nitro"), [...pages], {
    nativeScreens,
  });
  nitro.hooks.hook("rollup:before", (_nitro, config) => {
    config.plugins = [config.plugins, plugin];
  });
}

/**
 * Names Nitro's chunk groups in the server's build and the prerenderer's, as Farm.js's own build
 * does: the bundler prints a notice about unnamed ones. An older @farm.js/core has no such helper.
 */
async function nameChunkGroupsAsCore(nitro: Nitro): Promise<void> {
  const { nameCodeSplittingGroups } = await import("@farm.js/core/internal/production-node-env");
  if (typeof nameCodeSplittingGroups !== "function") return;
  const nameGroups = (build: Nitro) => {
    build.hooks.hook("rollup:before", (_nitro, config) => nameCodeSplittingGroups(config));
  };
  nameGroups(nitro);
  nitro.hooks.hook("prerender:init", nameGroups);
}

interface PrerenderedFilesModule {
  /** The import the server's entry reads a prerendered page through. */
  id: string;
  /** Lists the files, which the build knows only after its prerender pass. */
  setFiles(files: PrerenderedFile[]): void;
  /** Gives a function that can't reach its static files a copy of the pages it reads. */
  copyPages(nitro: Nitro, pages: PrerenderedFile[]): Promise<void>;
}

/**
 * The module Farm.js's own build reads prerendered pages with, for their Markdown. Loaded here, not
 * with this file: with versions of @farm.js/core that have no such module, pages render again.
 */
async function writePrerenderedFilesModule(
  buildDir: string,
  preset: string,
): Promise<PrerenderedFilesModule | undefined> {
  const core = await import("@farm.js/core/internal/production-node-env");
  if (typeof core.createFarmPrerenderedPagesModule !== "function") return undefined;
  const setFiles = (files: PrerenderedFile[]) =>
    writeFileSync(
      path.join(buildDir, core.FARM_PRERENDERED_PAGES_MODULE_FILE),
      core.createFarmPrerenderedPagesModule(preset, files),
      "utf-8",
    );
  mkdirSync(buildDir, { recursive: true });
  setFiles([]);
  return {
    id: `./${core.FARM_PRERENDERED_PAGES_MODULE_FILE}`,
    setFiles,
    async copyPages(nitro, pages) {
      if (!core.needsFarmPrerenderedPageCopies(preset)) return;
      const { publicDir, serverDir } = nitro.options.output;
      const left = await core.writeFarmPrerenderedPageCopies({
        pages,
        publicDir,
        functionDir: serverDir,
        fs,
      });
      if (left === 0) return;
      console.log(
        `[FARM] Rendering the Markdown of ${left} prerendered page(s) on request: copies of their HTML would make the server function too large`,
      );
    },
  };
}

/**
 * Cloudflare Pages serves a file without the worker only when `_routes.json` names its URL, and
 * that file holds 100 rules, which an app with 50 prerendered pages and their payloads fills. As in
 * Farm.js's own build, the worker answers the others from their files too, instead of rendering
 * them. So it does on Workers for the pages that post server actions, which alone reach the worker
 * there. The handler reads their list from the module above.
 */
async function writeCloudflarePagesHandler(buildDir: string): Promise<string> {
  const { FARM_CLOUDFLARE_PAGES_HANDLER_SOURCE } =
    await import("@farm.js/core/internal/production-node-env");
  const handler = path.join(buildDir, "farm-cloudflare-pages.mjs");
  writeFileSync(handler, FARM_CLOUDFLARE_PAGES_HANDLER_SOURCE, "utf-8");
  // Nitro takes handler paths with forward slashes, on Windows too.
  return handler.replace(/\\/g, "/");
}

/**
 * Vercel answers a prerendered page's URL with its file before the server runs. As in Farm.js's own
 * build, send the server the requests a file can't answer: one that asks for the page's Markdown
 * or native views, one that posts a server action, and one for the page's other slash spelling,
 * which redirects.
 */
async function routeVercelPagesAsCore(
  nitro: Nitro,
  pages: Map<string, PrerenderedPage>,
  nativeScreens: boolean,
  root: string,
): Promise<void> {
  if (nitro.options.preset !== "vercel" || pages.size === 0) return;
  const {
    createFarmVercelActionRoutes,
    createFarmVercelCanonicalSlashRoutes,
    createFarmVercelMarkdownRoutes,
    orderFarmVercelSourceRoutes,
  } = await import("@farm.js/core/internal/production-node-env");
  const configPath = path.join(nitro.options.output.dir, "config.json");
  if (typeof createFarmVercelMarkdownRoutes !== "function" || !existsSync(configPath)) return;
  const config = JSON.parse(readFileSync(configPath, "utf-8")) as {
    routes: { handle?: string; dest?: string }[];
  };
  const files = config.routes.findIndex((route) => route.handle === "filesystem");
  // The last route sends every request without a file to the server.
  const dest = config.routes.at(-1)?.dest;
  if (files < 0 || !dest) return;
  // A native screen can be any page's; without them, only pages with Markdown need the server.
  const negotiatedPages = [...pages].flatMap(([page, { markdown }]) =>
    markdown || nativeScreens ? [page] : [],
  );
  const toServer = <T extends object>(route: T) => ({ ...route, dest });
  const sourceRoutes = config.routes.slice(0, files);
  const actionRoutes =
    typeof createFarmVercelActionRoutes === "function" && (await hasFarmRscActions(root))
      ? createFarmVercelActionRoutes([...pages.keys()])
      : [];
  const markdownRoutes = [
    ...createFarmVercelMarkdownRoutes(negotiatedPages, { nativeScreens }),
    ...actionRoutes,
  ].map(toServer);
  const canonicalSlashRoutes = createFarmVercelCanonicalSlashRoutes([...pages.keys()]).map(
    toServer,
  );
  config.routes = [
    ...(typeof orderFarmVercelSourceRoutes === "function"
      ? orderFarmVercelSourceRoutes({
          sourceRoutes,
          prerenderedPages: [...pages.keys(), ...[...pages.keys()].map(payloadPathname)],
          markdownRoutes,
          canonicalSlashRoutes,
        })
      : [...markdownRoutes, ...sourceRoutes, ...canonicalSlashRoutes]),
    ...config.routes.slice(files),
  ];
  writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
}

/** Remove the seed route's file, and the directories it created, from the public output. */
function removeSeedOutput(nitro: Nitro, fileName: string | undefined): void {
  const publicDir = path.resolve(nitro.options.output.publicDir);
  const prerendered = (nitro as Nitro & { _prerenderedRoutes?: { route: string }[] })
    ._prerenderedRoutes;
  const index = prerendered?.findIndex((entry) => entry.route === FARM_PRERENDER_ROUTES_PATH) ?? -1;
  if (index >= 0) prerendered!.splice(index, 1);
  if (!fileName) return;
  let target = path.join(publicDir, fileName);
  rmSync(target, { force: true });
  for (
    target = path.dirname(target);
    target.startsWith(publicDir + path.sep) &&
    existsSync(target) &&
    readdirSync(target).length === 0;
    target = path.dirname(target)
  ) {
    rmSync(target, { recursive: true });
  }
}

/**
 * Starts a self-hosted Node server from V8's code cache, as Farm.js's own build does: a launcher at
 * `index.mjs` enables it, and the build fills it. Loaded here, not with this module: versions of
 * @farm.js/core without the launcher keep Nitro's entry.
 */
async function startFromCodeCacheAsCore(serverDir: string): Promise<void> {
  const { installFarmCompileCacheLauncher, prewarmFarmCompileCache } =
    await import("@farm.js/core/internal/production-node-env");
  if (typeof installFarmCompileCacheLauncher !== "function") return;
  if (!(await installFarmCompileCacheLauncher(serverDir, fs))) return;
  const warmed = await prewarmFarmCompileCache(serverDir, fs);
  if (warmed.status === "failed") {
    console.warn(
      `[FARM] Could not write V8's code cache for the server, so it compiles on its first start instead: ${warmed.reason}`,
    );
  }
}

/**
 * Makes the Wrangler config one for the environment the build is for, as core's Cloudflare builds
 * do. Loaded here, not with this module: older versions of @farm.js/core don't have it.
 */
async function writeWorkerEnvironmentAsCore(nitro: Nitro): Promise<void> {
  const core = await import("@farm.js/core/internal/production-node-env");
  await core.writeFarmCloudflareEnvironment?.(nitro.options, {
    info: (message) => console.log(`[FARM] ${message}`),
    warn: (message) => console.warn(message),
  });
}

/**
 * Adds the compatibility flags core's Cloudflare builds add, since Nitro writes a compatibility date
 * from before Workers did these by default: the worker's vars and secrets in `process.env`, and the
 * Node.js modules that packages import. Loaded here, not with this module: older versions of
 * @farm.js/core have fewer of them.
 */
async function addWorkerCompatibilityFlagsAsCore(serverDir: string): Promise<void> {
  const wranglerPath = path.join(serverDir, "wrangler.json");
  // `cloudflare.deployConfig: false` writes no Wrangler config.
  if (!existsSync(wranglerPath)) return;
  const core = await import("@farm.js/core/deployment");
  const wrangler = JSON.parse(readFileSync(wranglerPath, "utf-8")) as Record<string, unknown>;
  let flags: string[] | undefined;
  for (const resolve of [
    core.resolveCloudflareProcessEnvFlags,
    core.resolveCloudflareNodeModuleFlags,
  ]) {
    if (typeof resolve !== "function") continue;
    flags = resolve({ ...wrangler, ...(flags ? { compatibility_flags: flags } : {}) }) ?? flags;
  }
  if (!flags) return;
  writeFileSync(
    wranglerPath,
    JSON.stringify({ ...wrangler, compatibility_flags: flags }, null, 2),
    "utf-8",
  );
}

/**
 * Write the Azure Static Web Apps function entry Farm.js's own build writes, in place of Nitro's,
 * which fails every request. It is loaded here, not with this module: this plugin also works with
 * versions of @farm.js/core that have no such entry, whose other builds must not fail over it.
 */
async function writeAzureEntry(buildDir: string): Promise<Pick<NitroConfig, "entry" | "azure">> {
  const core = await import("@farm.js/core/internal/production-node-env");
  if (typeof core.createFarmAzureEntry !== "function") {
    throw new Error(
      "[FARM] A React Server Components build for Azure Static Web Apps needs a newer @farm.js/core. " +
        "Update @farm.js/core to the version of @farm.js/plugin.",
    );
  }
  const entry = path.join(buildDir, "farm-azure-entry.mjs");
  const nitroAzureUtils = core.resolveNitroAzureUtils(runtimeRequire.resolve("nitro"));
  writeFileSync(entry, core.createFarmAzureEntry({ nitroAzureUtils }), "utf-8");
  return {
    entry,
    // Farm.js's entry exports the `handle` function that Azure's version 3 model calls.
    azure: { functionsVersion: 3, config: { platform: { apiRuntime: core.AZURE_API_RUNTIME } } },
  };
}

export async function buildRscNitro(options: BuildRscNitroOptions): Promise<void> {
  const { rendererPath, publicDir, ssrPath, root, preset = "vercel" } = options;
  // A post-build script may pass Vite's default, or nothing.
  const assetsDir = existsSync(path.join(publicDir, RSC_ASSETS_DIR))
    ? RSC_ASSETS_DIR
    : options.assetsDir;
  const outputDir = options.outputDir ?? path.join(root, ".output");

  const { build, copyPublicAssets, createNitro, prepare, prerender } =
    await import("nitro/builder");

  console.log(`[FARM] Building RSC server with Nitro (preset: ${preset})...`);

  const buildDir = path.join(root, ".nitro");
  // Each preset lays the output out for its host: Netlify publishes dist/, and Vercel, AWS Amplify,
  // Azure and Zeabur look for their own function and static folders. The preset's layout applies
  // when the caller names the deployment directory (`farm build`). Without one, the output keeps
  // the server/ and public/ layout that hand-written post-build scripts copy from, except on
  // Cloudflare Pages, which runs `_worker.js` beside the static files.
  const workers = isRscWorkersPreset(preset);
  const presetOwnsLayout = options.outputDir !== undefined || workers;

  // The server sets NODE_ENV to "production" unless the deployment chose one, as the core
  // node-server output does. The RSC and SSR bundles read it at runtime: left unset, React loads
  // its development builds and Flight responses carry server component props, stacks and paths.
  writeFileSync(
    path.join(path.dirname(path.resolve(rendererPath)), FARM_NODE_ENV_MODULE_FILE),
    FARM_NODE_ENV_MODULE_SOURCE,
    "utf-8",
  );
  const prerenderedFiles = await writePrerenderedFilesModule(buildDir, preset);
  const entryPath = writeRscEntryFile(buildDir, rendererPath, ssrPath, prerenderedFiles?.id);
  const azure = preset === "azure-swa" ? await writeAzureEntry(buildDir) : undefined;
  const cloudflarePagesHandler =
    prerenderedFiles && workers ? await writeCloudflarePagesHandler(buildDir) : undefined;
  const registeredRuntimePackages = new Map(runtimePackagesByRoot.get(path.resolve(root)) ?? []);
  for (const [packageName, packageRoot] of detectBundledRscRuntimes(rendererPath)) {
    registeredRuntimePackages.set(packageName, packageRoot);
  }

  const publicAssets: NitroConfig["publicAssets"] = [
    { dir: publicDir, baseURL: "/", maxAge: 31536000 },
  ];
  if (assetsDir) {
    publicAssets.push({
      dir: path.join(publicDir, assetsDir),
      baseURL: `/${assetsDir}`,
      maxAge: 31536000,
    });
  }

  const config: NitroConfig = {
    preset,
    ...options.nitro,
    // The RSC plugin supports Vite 6+, while Nitro's beta Vite builder follows
    // its own Vite 8 peer range. The prebuilt renderer works with Rolldown and
    // keeps the app's Vite version out of Nitro's production build contract.
    builder: "rolldown",
    rootDir: root,
    serverDir: root,
    buildDir,
    dev: false,
    alias: {
      h3: runtimeRequire.resolve("h3"),
      // The Azure entry is written beside the app, which may not depend on Nitro itself.
      ...(azure ? { "nitro/app": runtimeRequire.resolve("nitro/app") } : {}),
    },
    ...azure,
    output: presetOwnsLayout
      ? { dir: outputDir }
      : {
          dir: outputDir,
          serverDir: path.join(outputDir, "server"),
          publicDir: path.join(outputDir, "public"),
        },
    publicAssets,
    // Nitro writes gzip copies during prerendering. Brotli copies of scripts, stylesheets and
    // prerendered pages are written below. Other presets leave compression to the CDN.
    ...(preset === "node-server" ? { compressPublicAssets: { gzip: true } } : {}),
    // Cloudflare's asset server answers a directory index (about/index.html) at the trailing-slash URL
    // and redirects the other spelling to it, so /about is written as about.html, as in Farm's core
    // build. A page of an app with `trailingSlash` is listed as /about/, which stays a directory.
    ...(workers ? { prerender: { autoSubfolderIndex: false } } : {}),
    renderer: { handler: entryPath },
    ...(cloudflarePagesHandler
      ? { handlers: [{ route: "/**", middleware: true, handler: cloudflarePagesHandler }] }
      : {}),
    // The prebuilt RSC/SSR bundles are copied after Nitro finishes, so Nitro's
    // module graph cannot otherwise see their bare package imports. Trace both
    // entry points explicitly to keep node-server output self-contained.
    traceDeps: [rendererPath, ...(ssrPath ? [ssrPath] : [])],
    // Kept for the traces that follow the build, which read the same bundles again.
    traceOpts: { nft: { cache: {} } },
    // Externalize rsc/ssr so we don't bundle (they reference Vite-generated manifest). We copy dist into server output after build.
    rollupConfig: {
      external: (id: string) => {
        // Ids reach this predicate in both separator forms on Windows, and matching
        // only the POSIX one makes the same module external in one pass and not in
        // the next, which Rollup rejects.
        const normalized = id.split("\\").join("/");
        return (
          normalized.includes("../dist/") ||
          normalized.includes("dist/rsc") ||
          normalized.includes("dist/ssr")
        );
      },
    },
    compatibilityDate: "2024-12-01",
    // Nitro's minifier prints the entry's import() specifier as a template literal, and workerd
    // only follows string-literal module specifiers. The entry is small, and the RSC and SSR
    // bundles aren't minified either way.
    minify: !workers,
  };

  if (ssrPath) {
    patchRscServerBundles(
      path.resolve(root),
      path.dirname(path.resolve(rendererPath)),
      path.dirname(path.resolve(ssrPath)),
      publicDir,
    );
  }

  const viteDistDir = path.dirname(path.dirname(path.resolve(rendererPath)));
  // Overlap compression with Nitro setup and prerendering. Older cores keep gzip alone.
  let pendingClientBrotli;
  let createPrerenderCompression: ((publicDir: string) => PrerenderCompressionQueue) | undefined;
  if (preset === "node-server") {
    const { createPrerenderCompressionQueue, startFarmClientBrotliAssets } =
      await import("@farm.js/core/internal/production-node-env");
    createPrerenderCompression = createPrerenderCompressionQueue;
    if (typeof startFarmClientBrotliAssets === "function") {
      pendingClientBrotli = await startFarmClientBrotliAssets(publicDir, undefined, {
        cacheDir: path.join(viteDistDir, "cache", "brotli"),
        concurrency: 2,
        zstd: true,
      });
    }
  }

  let nitro: Nitro;
  try {
    nitro = await createNitro(config);
    await nameChunkGroupsAsCore(nitro);
    if (azure) {
      // The prerender server takes requests from the build, not from Azure.
      nitro.hooks.hook("prerender:config", (prerendererConfig) => {
        delete prerendererConfig.entry;
      });
    }
    await prepare(nitro);
    await copyPublicAssets(nitro);
    const unlinkRuntimePackages = linkRuntimePackages(viteDistDir, registeredRuntimePackages);
    let prerendered: Awaited<ReturnType<typeof prerenderRscPages>>;
    try {
      prerendered = await prerenderRscPages(
        nitro,
        prerender,
        viteDistDir,
        createPrerenderCompression?.(nitro.options.output.publicDir),
      );
    } finally {
      unlinkRuntimePackages();
    }
    const { pages, files } = prerendered;
    prerenderedFiles?.setFiles(files);
    // Only an app with a `mobile` block has the manifest.
    const nativeScreens = existsSync(farmRscMobileClientManifestPath(root));
    await serveStaticFilesAsCore(nitro, pages.keys(), nativeScreens);
    // The final build indexes the files in Nitro's public output.
    await pendingClientBrotli?.writeTo([nitro.options.output.publicDir]);
    await build(nitro);
    await routeVercelPagesAsCore(nitro, pages, nativeScreens, root);
    if (workers) {
      await fitCloudflarePageHeaders(nitro, files, root);
    }
    if (azure) await routeAzureActionsAsCore(nitro, files, root);
    // Only pages with a Markdown URL are read there.
    await prerenderedFiles?.copyPages(
      nitro,
      files.filter(({ pathname }) => pages.get(pathname)?.markdown),
    );
    await nitro.close();
  } catch (error) {
    pendingClientBrotli?.discard();
    throw error;
  }
  const serverDir = nitro.options.output.serverDir;
  // A Workers build includes its packages in the bundles, and Workers can't read node_modules.
  if (!workers) copyRuntimePackages(serverDir, registeredRuntimePackages);

  // Copy dist into server so runtime relative imports resolve. Handle missing dir (e.g. buildApp order).
  const serverDistDir = path.join(serverDir, "dist");
  const rscSrc = path.dirname(path.resolve(rendererPath));
  const ssrSrc = ssrPath ? path.dirname(path.resolve(ssrPath)) : null;
  mkdirSync(serverDistDir, { recursive: true });
  copyDir(rscSrc, path.join(serverDistDir, "rsc"));
  if (ssrSrc) copyDir(ssrSrc, path.join(serverDistDir, "ssr"));
  if (!workers) {
    // Nitro copies its config, so the cache it filled is the one on its own options.
    const traceCache = nitro.options.traceOpts?.nft?.cache ?? {};
    await traceRscBundleDependencies(root, serverDir, rscSrc, ssrSrc, traceCache);
  }
  // Stub manifest if missing (RSC plugin may write it after our hook runs)
  const rscDestDir = path.join(serverDistDir, "rsc");
  const manifestDest = path.join(rscDestDir, "__vite_rsc_assets_manifest.js");
  if (!existsSync(manifestDest)) {
    mkdirSync(rscDestDir, { recursive: true });
    writeFileSync(
      manifestDest,
      "export default { serverResources: {}, clientReferenceDeps: {} };",
      "utf-8",
    );
  }

  // Nitro may group the entry differently by builder. Make copied-dist imports
  // relative to the emitted chunk so output survives moving away from the project.
  rewriteRscEntryImports(serverDir, serverDistDir);
  if (workers) {
    await writeWorkerEnvironmentAsCore(nitro);
    await addWorkerCompatibilityFlagsAsCore(serverDir);
  }
  // Last, once the server's files are as they will run.
  if (preset === "node-server") await startFromCodeCacheAsCore(serverDir);

  console.log("[FARM] RSC Nitro build completed");
  console.log(`[FARM] Output: ${outputDir}`);
}
