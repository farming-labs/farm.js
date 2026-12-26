import { isManagedMount } from "./storage/mount-schema";
import type { FarmRenderer } from "./renderer";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "fs";
import { dirname, isAbsolute, join, relative, resolve } from "path";
import { APITypeGenerator, type APIRouteInfo } from "./type-generator";
import {
  createRouteTypeDeclarations,
  generateRouteTypes,
  type GenerateRouteTypesOptions,
} from "./routing/generate-route-types";
import { createEnvTypeDeclarations, generateEnvTypes } from "./env-types";
import { createFarmImageTypeDeclarations, generateFarmImageTypes } from "./image-types";
import { createContentTypeDeclarations } from "./content-types";
import { generateFarmI18nTypes, renderFarmI18nTypes } from "./i18n/type-generator";
import { readFarmI18nCatalogs } from "./i18n/catalog";
import type { ResolvedFarmI18nConfig } from "./i18n/types";
import type { FarmStorageUserConfig } from "./storage/types";
import {
  findFarmConfigFile,
  getFarmAppDirectories,
  getFarmSourceRoots,
  type ResolvedFarmLayer,
} from "./layers";
import { isGeneratedFileCurrent, writeFileIfChanged } from "./write-file-if-changed";
import type { FarmPlugin } from "./plugin";
import { createSyncModelTypeDeclarations } from "./schema-model-types";
import { FARM_NATIVE_SERVER_FN_PLUGIN } from "./mobile/native-server-fn-names";
import type { FarmSourceSnapshotStore } from "./utils/source-snapshot";
import type { ResolvedFarmConfig } from "./config";
import type { ProgrammaticRouteCache } from "./routes.server";
import { logger } from "./utils";

export { generateFarmI18nTypes };

export interface GenerateFarmTypeArtifactsOptions {
  root: string;
  srcDir?: string;
  configPath?: string;
  plugins?: readonly FarmPlugin[];
  storage?: FarmStorageUserConfig;
  extraRoutes?: string[];
  layers?: readonly ResolvedFarmLayer[];
  suppressLintOnLink?: boolean;
  componentExtensions?: readonly string[];
  /** The renderer, whose `routes()` (when it has one) decides which files are routes. */
  renderer?: Pick<FarmRenderer, "name" | "routes" | "componentExtensions">;
  routeTypesOutFile?: string;
  apiTypesOutFile?: string;
  envTypesOutFile?: string;
  imageTypesOutFile?: string;
  i18nTypesOutFile?: string;
  i18nConfig?: ResolvedFarmI18nConfig;
  /** The app loads Polyroute, so its Rust, Go, Python, and Blood API routes join the typed client. */
  polyroute?: boolean;
  routes?: boolean;
  api?: boolean;
  env?: boolean;
  images?: boolean;
  i18n?: boolean;
  /** Compare generated content with disk without writing files. */
  check?: boolean;
  /** @internal Reuse the build's directory listings and raw source text. */
  sourceSnapshot?: FarmSourceSnapshotStore;
  /** @internal Only the dev server reuses page literals between unified declaration updates. */
  programmaticRoutes?: ProgrammaticRouteCache;
}

export interface GenerateFarmTypeArtifactsResult {
  typesPath?: string;
  routeTypesPath?: string;
  apiTypesPath?: string;
  envTypesPath?: string;
  imageTypesPath?: string;
  i18nTypesPath?: string;
  apiRoutes: APIRouteInfo[];
  /** Generated files whose checked-in content is missing or stale. */
  stalePaths: string[];
}

export async function generateFarmTypeArtifacts(
  options: GenerateFarmTypeArtifactsOptions,
): Promise<GenerateFarmTypeArtifactsResult> {
  const root = resolve(options.root);
  const srcDir = options.srcDir || "src";
  const shouldGenerateRoutes = options.routes !== false;
  const shouldGenerateApi = options.api !== false;
  const shouldGenerateEnv = options.env !== false;
  const shouldGenerateImages = options.images !== false;
  const shouldGenerateI18n = options.i18n !== false && options.i18nConfig?.enabled;
  const sourceRoots = getFarmSourceRoots({ root, srcDir, layers: options.layers });
  const appDirs = getFarmAppDirectories({ root, srcDir, layers: options.layers });

  const result: GenerateFarmTypeArtifactsResult = {
    apiRoutes: [],
    stalePaths: [],
  };
  const unifiedTypesPath = join(root, srcDir, "farm.d.ts");
  const shouldRefreshUnifiedTypes =
    (shouldGenerateRoutes && !options.routeTypesOutFile) ||
    (shouldGenerateEnv && !options.envTypesOutFile) ||
    (shouldGenerateI18n && !options.i18nTypesOutFile);
  const unifiedSections: string[] = [];

  if (shouldRefreshUnifiedTypes && !options.routeTypesOutFile) {
    const routeOptions: GenerateRouteTypesOptions = {
      root,
      srcDir,
      extraRoutes: options.extraRoutes || [],
      suppressLintOnLink: options.suppressLintOnLink,
      componentExtensions: options.componentExtensions,
      renderer: options.renderer,
      sourceRoots,
      sourceSnapshot: options.sourceSnapshot,
    };
    unifiedSections.push(
      await createRouteTypeDeclarations(routeOptions, unifiedTypesPath, options.programmaticRoutes),
    );
    result.routeTypesPath = unifiedTypesPath;
  } else if (shouldGenerateRoutes) {
    const routeOptions = {
      root,
      srcDir,
      outFile: options.routeTypesOutFile,
      extraRoutes: options.extraRoutes || [],
      suppressLintOnLink: options.suppressLintOnLink,
      componentExtensions: options.componentExtensions,
      renderer: options.renderer,
      sourceRoots,
      sourceSnapshot: options.sourceSnapshot,
    } satisfies GenerateRouteTypesOptions;
    if (options.check) {
      const routeTypesPath = resolveGeneratedPath(root, srcDir, options.routeTypesOutFile!);
      const content = await createRouteTypeDeclarations(routeOptions, routeTypesPath);
      checkGeneratedFile(routeTypesPath, content, result.stalePaths);
      result.routeTypesPath = routeTypesPath;
    } else {
      result.routeTypesPath = await generateRouteTypes(routeOptions);
    }
  }

  if (shouldGenerateApi) {
    const generator = new APITypeGenerator(appDirs, {
      polyroute: options.polyroute,
      sourceSnapshot: options.sourceSnapshot,
    });
    const apiRoutes = generator.scanAPIRoutes();
    const apiTypesPath = options.apiTypesOutFile
      ? resolve(root, options.apiTypesOutFile)
      : join(root, srcDir, "lib", "api.generated.ts");
    // The native server function endpoint is Farm's transport for native screens, not part of the
    // app's API: it stays out of the typed client.
    const routePlugins = options.plugins?.filter(
      (plugin) => plugin.routes && plugin.name !== FARM_NATIVE_SERVER_FN_PLUGIN,
    );
    // The route factory loads better-call and all of zod: only for plugins that declare routes.
    const pluginRoutes = routePlugins?.length
      ? (await import("./api/route")).resolvePluginRoutes(routePlugins)
      : [];
    const configFiles = [
      ...(options.layers ?? [])
        .map((layer) => layer.configFile)
        .filter((file): file is string => Boolean(file)),
      options.configPath ? resolve(root, options.configPath) : findFarmConfigFile(root),
    ].filter((file): file is string => Boolean(file));
    if (pluginRoutes.length && !configFiles.length) {
      throw new Error(
        "Cannot generate plugin API types without a Farm config file. Pass configPath.",
      );
    }
    // An app without API routes gets no API client file. Once one exists, keep it
    // current even when the routes go away, so imports of it never go stale.
    if (apiRoutes.length > 0 || pluginRoutes.length > 0 || existsSync(apiTypesPath)) {
      const content = generator.generateAPIRouter(apiRoutes, {
        outFile: apiTypesPath,
        pluginConfigs: pluginRoutes.length ? [...new Set(configFiles)] : [],
        pluginRoutes,
      });

      writeOrCheckGeneratedFile(apiTypesPath, content, options.check, result.stalePaths);

      result.apiTypesPath = apiTypesPath;
    }
    result.apiRoutes = apiRoutes;
  }

  if (shouldRefreshUnifiedTypes && !options.envTypesOutFile) {
    unifiedSections.push(
      createEnvTypeDeclarations(
        {
          root,
          srcDir,
          configPath: options.configPath,
          layerConfigPaths: (options.layers ?? [])
            .map((layer) => layer.configFile)
            .filter((configFile): configFile is string => Boolean(configFile)),
        },
        unifiedTypesPath,
      ),
    );
    result.envTypesPath = unifiedTypesPath;
  } else if (shouldGenerateEnv) {
    const envOptions = {
      root,
      srcDir,
      outFile: options.envTypesOutFile,
      configPath: options.configPath,
      layerConfigPaths: (options.layers ?? [])
        .map((layer) => layer.configFile)
        .filter((configFile): configFile is string => Boolean(configFile)),
    };
    if (options.check) {
      const envTypesPath = resolveGeneratedPath(root, srcDir, options.envTypesOutFile!);
      checkGeneratedFile(
        envTypesPath,
        createEnvTypeDeclarations(envOptions, envTypesPath),
        result.stalePaths,
      );
      result.envTypesPath = envTypesPath;
    } else {
      result.envTypesPath = await generateEnvTypes(envOptions);
    }
  }

  // Static image modules are declared by @farm.js/core itself. Keep the
  // explicit output option for callers that need a standalone declaration.
  if (shouldGenerateImages && options.imageTypesOutFile) {
    const imageTypesPath = resolveGeneratedPath(root, srcDir, options.imageTypesOutFile, false);
    if (options.check) {
      checkGeneratedFile(imageTypesPath, createFarmImageTypeDeclarations(), result.stalePaths);
      result.imageTypesPath = imageTypesPath;
    } else {
      result.imageTypesPath = generateFarmImageTypes({
        root,
        srcDir,
        outFile: options.imageTypesOutFile,
      });
    }
  }

  if (shouldRefreshUnifiedTypes && options.i18nConfig?.enabled && !options.i18nTypesOutFile) {
    const { signatures } = await readFarmI18nCatalogs(options.i18nConfig);
    unifiedSections.push(renderFarmI18nTypes(options.i18nConfig.locales, signatures));
    result.i18nTypesPath = unifiedTypesPath;
  } else if (shouldGenerateI18n && options.i18nConfig) {
    if (options.check) {
      const i18nTypesPath = resolveGeneratedPath(root, srcDir, options.i18nTypesOutFile!, false);
      const { signatures } = await readFarmI18nCatalogs(options.i18nConfig);
      checkGeneratedFile(
        i18nTypesPath,
        renderFarmI18nTypes(options.i18nConfig.locales, signatures),
        result.stalePaths,
      );
      result.i18nTypesPath = i18nTypesPath;
    } else {
      result.i18nTypesPath = await generateFarmI18nTypes({
        root,
        srcDir,
        config: options.i18nConfig,
        outFile: options.i18nTypesOutFile,
      });
    }
  }

  if (shouldRefreshUnifiedTypes) {
    const storageTypes = createStorageMountDeclarations(options, unifiedTypesPath);
    if (storageTypes) unifiedSections.push(storageTypes);
    const syncModelTypes = createSyncModelTypeDeclarations(options.plugins);
    if (syncModelTypes) unifiedSections.push(syncModelTypes);
  }

  // Only an app with native module specs loads the mobile code, so other apps never pay for it.
  if (shouldRefreshUnifiedTypes && existsSync(join(root, srcDir, "native"))) {
    const [{ scanFarmMobileAppModules }, { createFarmNativeModuleTypeDeclarations }] =
      await Promise.all([import("./mobile/modules"), import("./mobile/native-specs")]);
    const appModules = scanFarmMobileAppModules({ root, srcDir });
    const nativeTypes =
      appModules && createFarmNativeModuleTypeDeclarations(appModules.specs, { root });
    if (nativeTypes) unifiedSections.push(nativeTypes);
  }

  if (shouldRefreshUnifiedTypes) {
    unifiedSections.push(
      createContentTypeDeclarations(
        {
          root,
          configPath: options.configPath,
          layerConfigPaths: (options.layers ?? [])
            .map((layer) => layer.configFile)
            .filter((configFile): configFile is string => Boolean(configFile)),
        },
        unifiedTypesPath,
      ),
    );
  }

  if (shouldRefreshUnifiedTypes) {
    writeOrCheckGeneratedFile(
      unifiedTypesPath,
      `/**
 * Generated by Farm.js. Do not edit.
 * Contains project-specific route, environment, content, and internationalization types.
 */

import "@farm.js/core/image";
import "@farm.js/core/css";

${unifiedSections.map(normalizeUnifiedTypeSection).join("\n\n")}
`,
      options.check,
      result.stalePaths,
    );
    result.typesPath = unifiedTypesPath;
    if (options.check) {
      collectLegacyTypeArtifacts(root, srcDir, result.stalePaths);
    } else {
      removeLegacyTypeArtifacts(root, srcDir);
    }
  }

  return result;
}

/**
 * Writes an app's route and API types from its resolved config, with the options `farm generate`
 * passes. Farm's Vite plugin and build write them for other apps; the RSC pipeline that serves and
 * builds an app with `serverComponents` has neither. A failure is reported, not thrown: the types
 * are for the editor and type checks, and the server or build goes on without them.
 */
export async function writeFarmTypeArtifactsForConfig(
  config: ResolvedFarmConfig | Promise<ResolvedFarmConfig>,
  polyroute: boolean,
): Promise<void> {
  try {
    const farmConfig = await config;
    const docsRoutes = farmConfig.docs?.enabled
      ? (await import("./docs")).getFarmDocsRouteTypeEntries(farmConfig.docs)
      : [];
    await generateFarmTypeArtifacts({
      root: farmConfig.root,
      srcDir: farmConfig.srcDir,
      layers: farmConfig.layers,
      storage: farmConfig.storage,
      plugins: farmConfig.plugins,
      extraRoutes: [
        ...(farmConfig.openapi?.enabled && farmConfig.openapi.route
          ? [farmConfig.openapi.route]
          : []),
        ...docsRoutes,
      ],
      suppressLintOnLink: farmConfig.suppressLintOnLink,
      componentExtensions: farmConfig.renderer.componentExtensions,
      renderer: farmConfig.renderer,
      i18nConfig: farmConfig.i18n,
      polyroute,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`Route type generation failed (farm.d.ts may be stale): ${message}`);
  }
}

function createStorageMountDeclarations(
  options: GenerateFarmTypeArtifactsOptions,
  outPath: string,
) {
  const storage = options.storage;
  if (
    !storage ||
    !("mounts" in storage) ||
    !Object.values(storage.mounts ?? {}).some(isManagedMount)
  )
    return;

  const project = findFarmConfigFile(
    options.root,
    options.configPath && resolve(options.root, options.configPath),
  );
  const configs = [...(options.layers ?? []).map((layer) => layer.configFile), project].filter(
    (file): file is string => Boolean(file),
  );
  if (!configs.length) return;
  const lines = ["type FarmMountsOf<C> = C extends { storage: { mounts: infer M } } ? M : {};"];
  let mounts = "{}";
  for (const [index, file] of configs.entries()) {
    const path = relative(dirname(outPath), file)
      .replace(/\\/g, "/")
      .replace(/\.([cm]?)tsx?$/, ".$1js");
    const specifier = JSON.stringify(path.startsWith(".") ? path : "./" + path);
    const next = `FarmStorageMounts${index}`;
    lines.push(`type ${next} = FarmMountsOf<typeof import(${specifier}).default>;`);
    mounts = index === 0 ? next : `Omit<${mounts}, keyof ${next}> & ${next}`;
  }
  lines.push(`declare global {
  namespace FarmJS {
    interface StorageRegistry {
      mounts: ${mounts};
    }
  }
}`);
  return lines.join("\n");
}

function normalizeUnifiedTypeSection(section: string): string {
  // The unified artifact already imports Farm's asset types, so it is a module.
  // Individual generators add this marker for standalone declaration files, but
  // formatters remove the now-redundant export and make `farm generate --check`
  // report a false stale-file failure.
  return section.trimEnd().replace(/\n+export \{\};$/, "");
}

function resolveGeneratedPath(
  root: string,
  srcDir: string,
  outFile: string,
  relativeToSrc = true,
): string {
  if (isAbsolute(outFile)) return resolve(outFile);
  return resolve(root, relativeToSrc ? join(srcDir, outFile) : outFile);
}

function writeOrCheckGeneratedFile(
  filePath: string,
  content: string,
  check: boolean | undefined,
  stalePaths: string[],
): void {
  if (check) {
    checkGeneratedFile(filePath, content, stalePaths);
    return;
  }

  mkdirSync(dirname(filePath), { recursive: true });
  writeFileIfChanged(filePath, content);
}

function checkGeneratedFile(filePath: string, content: string, stalePaths: string[]): void {
  if (!existsSync(filePath) || !isGeneratedFileCurrent(readFileSync(filePath, "utf8"), content)) {
    stalePaths.push(filePath);
  }
}

const LEGACY_TYPE_ARTIFACTS = [
  ["farm-routes.d.ts", "Auto-generated route types"],
  ["farm-env.d.ts", "Auto-generated env types"],
  ["farm-images.d.ts", "Generated by Farm.js"],
  ["farm-i18n.d.ts", "Generated by Farm.js"],
] as const;

function removeLegacyTypeArtifacts(root: string, srcDir: string): void {
  for (const [fileName, marker] of LEGACY_TYPE_ARTIFACTS) {
    const filePath = join(root, srcDir, fileName);
    if (!existsSync(filePath)) continue;
    const source = readFileSync(filePath, "utf8");
    if (source.includes(marker)) {
      unlinkSync(filePath);
    }
  }
}

function collectLegacyTypeArtifacts(root: string, srcDir: string, stalePaths: string[]): void {
  for (const [fileName, marker] of LEGACY_TYPE_ARTIFACTS) {
    const filePath = join(root, srcDir, fileName);
    if (!existsSync(filePath)) continue;
    if (readFileSync(filePath, "utf8").includes(marker)) stalePaths.push(filePath);
  }
}
