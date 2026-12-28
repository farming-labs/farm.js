/**
 * `@farm.js/core` for an app whose renderer isn't React, and for a backend-only app. The package
 * root also exports React components and hooks, so it imports React, which such an app doesn't
 * install. Farm resolves the app's server imports of it here instead
 * (`farmRendererNeutralEntriesPlugin`): everything that runs without React, and components and
 * hooks that say where to find the renderer's own. Types come from the package root as before.
 *
 * `root-neutral.test.ts` compares the exports with `index.ts`. Add a new root export to both.
 */
import { reactApi } from "./react-api";

export { defineRenderer, REACT_RENDERER } from "./renderer";
export * from "./utils";
export * from "./storage";
export * from "./schema";
export * from "./schema-sql";
export * from "./schema-migrate";
export * from "./schema-tables";
export { collectSchemaDependencies, orderSchemaOwners } from "./schema-dependencies";
export { FARM_SCHEMA_STEPS_TABLE } from "./schema-steps";
export { FARM_SCHEMA_STATE_TABLE } from "./schema-state";
export { collectSchemaExtensions, isSchemaExtensionAllowed } from "./schema-extend";
export * from "./integrations";
export * from "./integration-orm";
export * from "./integration-api";
export { createFarmApp } from "./app";
export { getCurrentRequest } from "./server/request";
export { renameSchema } from "./schema-rename";
export { checkSchema, collectSchemaOwners, formatSchemaCheck } from "./schema-check";
export { definePlugin, FarmRuntimeShutdownError, PluginManager } from "./plugin";
export { FarmPluginOptionsError } from "./plugin-options";
export {
  defineConfig,
  defineFarmConfig,
  resolveConfig,
  loadConfig,
  resolveDeployConfig,
  resolveMigrationsConfig,
  resolveDeployOutputPath,
  normalizeDeployTarget,
  getDeployTargetForPreset,
  getPresetForDeployTarget,
} from "./config";
export {
  getFarmAppDirectories,
  getFarmLayerAliases,
  getFarmSourceRoots,
  resolveFarmLayers,
} from "./layers";
export { HMRManager } from "./hmr";
export * from "./plugins";
export * from "./api";
export { APITypeGenerator } from "./type-generator";
export { OpenAPIGenerator } from "./openapi/generator";
export { OpenAPIManager } from "./openapi/manager";
export * from "./query";
export * from "./middleware";
export * from "./router";
export * from "./route-rules";
export * from "./route-runtime";
export {
  createLayoutModuleFromProgrammaticLayout,
  createRoute,
  createProgrammaticRouteModuleId,
  createRouteModuleFromProgrammaticPage,
  defineRoutes,
  getProgrammaticRouteManifest,
  isProgrammaticRouteManifest,
  isProgrammaticRoutesFileName,
  layout,
  page,
  parseProgrammaticRouteModuleId,
  parseProgrammaticRoutePath,
  routesBuilder,
  scanProgrammaticPagePaths,
} from "./routes";
export * from "./docs";
export * from "./markdown";
export * from "./app-markdown";
export * from "./observability";
export { classifyFarmAgent, classifyFarmClient } from "./agent-identity";
export { registerFarmMCPServer } from "./mcp-catalog";
export * from "./devtools-config";
export * from "./dev-indicators";
export * from "./workflows";
export * from "./cron";
export * from "./env";
export * from "./env-types";
export * from "./theme";
export * from "./environment";
export * from "./font";
export * from "./type-artifacts";
export { createFarmImageTypeDeclarations, generateFarmImageTypes } from "./image-types";
export * from "./server-fn";
export * from "./server-query";
export {
  beginFarmServerQueryAction,
  completeFarmServerQueryAction,
  shouldApplyFarmServerQueryActionResult,
} from "./server-query-runtime";
export * from "./server-action-security";
export * from "./deployment";
export {
  FARM_RSC_INSTALL_HINT,
  findFarmAppPackageDir,
  formatFarmRscBlockingMessage,
  formatFarmRscFallbackMessage,
  inspectFarmServerComponents,
} from "./server-components-status";
export { generateRouteTypes } from "./routing/generate-route-types";

export async function build(
  ...args: Parameters<typeof import("./build/index").build>
): Promise<ReturnType<typeof import("./build/index").build>> {
  const { build: runBuild } = await import("./build/index");
  return runBuild(...args);
}
export * from "./client-neutral";
export * from "./ssg";
export * from "./cache";
export {
  computeFarmSha256Digest,
  computeFarmSha256DigestSync,
  FARM_AGENT_SKILLS_INDEX_PATH,
  FARM_SKILL_URI_SCHEME,
  parseFarmSkillResourceUri,
  toFarmSkillResourceUri,
  verifyFarmSha256Digest,
} from "./agent-skills";
export * from "./deferred";
export * from "./after";
export {
  getFarmRedirectError,
  isFarmNotFoundError,
  isFarmRedirectError,
  notFound,
  permanentRedirect,
  redirect,
  usePathname,
  useSearchParams,
} from "./navigation-neutral";
export { cookies, getCspNonce, headers } from "./headers";

export const DocsRoute = /* @__PURE__ */ reactApi("DocsRoute");
export const FarmProvider = /* @__PURE__ */ reactApi("FarmProvider");
export const ScalarAPIDocumentation = /* @__PURE__ */ reactApi("ScalarAPIDocumentation");
export const useServerFn = /* @__PURE__ */ reactApi("useServerFn()");
