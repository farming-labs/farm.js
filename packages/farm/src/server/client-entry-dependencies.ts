import fs from "node:fs";
import path from "node:path";
import { init, parse } from "es-module-lexer";
import { isPackageSpecifier } from "../build/node-module-bundle";
import {
  generateClientCachePersistenceCode,
  resolveFarmClientCacheAdapterEntry,
} from "../client-cache-persistence-build";
import { generateFarmClientPluginEntryCode } from "../client-plugin-build";
import { getFarmDocsAdapterUIModule, hasFarmDocsRuntimeAdapter } from "../docs/adapter-descriptor";
import type { FarmDocsResolvedConfig } from "../docs/types";
import { generateFarmIntegrationProviderClientCode } from "../integration-provider-build";
import { getIntegrationProviders } from "../integrations";
import { isFarmRendererDisabled } from "../renderer";
import type { FarmConfig } from "../types";
import { toPosixPath } from "../utils";
import { isInstalledPackage } from "./vite-config";

const MODULE_EXTENSIONS = ["", ".tsx", ".ts", ".jsx", ".js", ".mts", ".mjs"];

/** What `code` imports. A mistake in the app's configuration is reported when the entry loads. */
function readImports(code: () => string): string[] {
  try {
    // Dynamic imports too: a plugin's hook usually imports its browser runtime when it runs.
    return parse(code())[0].flatMap(({ n: specifier }) => (specifier ? [specifier] : []));
  } catch {
    return [];
  }
}

/**
 * What Farm's browser entry imports because of the app's configuration: `src/client.*`, the
 * renderer's app setup, the browser half of plugins, integration providers, the client cache
 * adapter, and a docs adapter's UI. No route file imports these, and Vite's dependency scan starts
 * from route files. It found their packages when the browser asked for the entry instead, bundled
 * again, and reloaded the first page while it loaded.
 *
 * `entries` are app files for the scan to start from as well, relative to `root`. `include` are
 * packages to bundle. A package linked from the workspace is left out, as Vite serves it as source,
 * and so is one the app or a plugin excludes from bundling.
 */
export async function getFarmClientEntryDependencies(
  config: FarmConfig,
  root: string,
): Promise<{ entries: string[]; include: string[] }> {
  const { renderer } = config;
  if (renderer === false || isFarmRendererDisabled(renderer)) return { entries: [], include: [] };
  const srcDir = config.srcDir || "src";
  const docs = config.docs as FarmDocsResolvedConfig | undefined;
  await init;
  const specifiers = new Set([
    ...readImports(() => {
      const { imports, registrations } = generateFarmClientPluginEntryCode(
        config.plugins,
        root,
        srcDir,
        config.publicRuntimeConfig,
      );
      return `${imports}\nexport default ${registrations};`;
    }),
    ...readImports(
      () =>
        generateFarmIntegrationProviderClientCode(
          getIntegrationProviders(config.integrations),
          root,
        ).imports,
    ),
    ...readImports(
      () =>
        generateClientCachePersistenceCode(resolveFarmClientCacheAdapterEntry(root, config.cache))
          .imports,
    ),
    ...(renderer?.appSetup ? [toPosixPath(path.resolve(root, renderer.appSetup))] : []),
    ...(hasFarmDocsRuntimeAdapter(docs) ? [getFarmDocsAdapterUIModule(docs.adapter)!] : []),
  ]);

  const excluded: string[] = config.vite?.optimizeDeps?.exclude ?? [];
  const entries: string[] = [];
  const include: string[] = [];
  for (const specifier of specifiers) {
    if (isPackageSpecifier(specifier) && !specifier.startsWith("@/")) {
      const isExcluded = excluded.some(
        (name) => specifier === name || specifier.startsWith(`${name}/`),
      );
      if (!isExcluded && isInstalledPackage(root, specifier)) include.push(specifier);
      continue;
    }
    const file = findAppModule(specifier, root, srcDir);
    // Entries are glob patterns, so a path with glob characters would match something else.
    if (file && !/[()[\]{}!*?+@|\\]/.test(file)) entries.push(file);
  }
  return { entries, include };
}

/** The file of an app module the browser entry imports, relative to `root` with `/` separators. */
function findAppModule(specifier: string, root: string, srcDir: string): string | undefined {
  const file = specifier.startsWith("@/")
    ? path.join(root, srcDir, specifier.slice(2))
    : specifier.startsWith("/@fs/")
      ? specifier.slice(path.sep === "\\" ? "/@fs/".length : "/@fs".length)
      : specifier;
  // `/src/provider.tsx` is relative to the app root, as Vite reads it, unless it is a real path.
  for (const candidate of new Set([path.resolve(root, file), path.join(root, file)])) {
    for (const extension of MODULE_EXTENSIONS) {
      if (fs.statSync(candidate + extension, { throwIfNoEntry: false })?.isFile()) {
        return toPosixPath(path.relative(root, candidate + extension));
      }
    }
  }
  return undefined;
}
