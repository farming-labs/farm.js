import { resolveFarmRendererServerComponentsIslands } from "./renderer-islands";
import { warnUnknownConfigOptions } from "./config-warnings";
import {
  normalizeFarmServerComponentsConfig,
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
  type FarmServerComponentsConfig,
} from "./server-components-mode";
import type { FarmSchemaConfig } from "./schema";
import { assertPluginDependencies } from "./plugin-dependencies";
import type {
  FarmConfig as BaseFarmConfig,
  FarmMigrationCommand,
  FarmMigrationsConfig,
  FarmMigrationsUserConfig,
  ResolvedFarmMigrationsConfig,
} from "./types";
import type { DocsConfig } from "@farming-labs/docs";
import type {
  FarmDocsResolvedConfig,
  FarmDocsResolvedRoot,
  FarmDocsUserConfig,
} from "./docs/types";
import type { FarmIntegrationsUserConfig } from "./integrations";
import type { FarmMarkdownResolvedConfig, FarmMarkdownUserConfig } from "./markdown";
import type { FarmObservabilityUserConfig } from "./observability";
import type { FarmMiddlewareConfig } from "./middleware/types";
import type { FarmPlugin } from "./plugin";
import type { FarmWorkflowsResolvedConfig, FarmWorkflowsUserConfig } from "./workflows";
import type { FarmCronResolvedConfig, FarmCronUserConfig } from "./cron";
import type { FarmEnvConfig, ResolvedFarmEnv } from "./env";
import type { UserConfig as ViteUserConfig } from "vite";
import { resolveIntegrationPlugins } from "./integrations";
import { resolveMarkdownConfig } from "./markdown";
import { resolveWorkflowsConfig } from "./workflows";
import { resolveProjectCronJobs } from "./cron-scan";
import { resolveEnv, setEnv } from "./env";
import {
  resolveMdxConfig,
  type FarmMdxResolvedConfig,
  type FarmMdxUserConfig,
} from "./app-markdown-config";
import {
  normalizeRouteRules,
  routeRulesToHeaders,
  routeRulesToRedirects,
  type FarmRouteRules,
} from "./route-rules";
import {
  resolveServerActionsConfig,
  type FarmServerActionsConfig,
  type ResolvedFarmServerActionsConfig,
} from "./server-action-security";
import {
  resolveFarmServerConfig,
  type FarmServerConfig,
  type ResolvedFarmServerConfig,
} from "./server-http";
import {
  evaluateFarmConfigFile,
  FARM_CONFIG_FILENAMES,
  getFarmLayerAliases,
  resolveFarmLayers,
  setFarmConfigFileDependencies,
  type FarmLayerEntry,
  type ResolvedFarmLayer,
} from "./layers";
import { bundleNodeModule } from "./build/node-module-bundle";
import type { ConfigLoadDiagnostic } from "./config-load-error";
import path from "path";
import { logger } from "./utils";
import { setFarmProjectSourceDir } from "./utils/source-dir";
import { normalizeFarmDeploymentId } from "./deployment";
import { normalizeFarmConfigBasePath } from "./base-path";
import { resolveFarmDevtoolsConfig, type ResolvedFarmDevtoolsConfig } from "./devtools-config";
import {
  resolveFarmDevIndicatorsConfig,
  type FarmDevIndicatorsConfig,
  type ResolvedFarmDevIndicatorsConfig,
} from "./dev-indicators";
import {
  resolveFarmImageConfig,
  type FarmImageConfig,
  type ResolvedFarmImageConfig,
} from "./image-config";
import { resolveFarmI18nConfig } from "./i18n/config";
import type { FarmI18nUserConfig, ResolvedFarmI18nConfig } from "./i18n/types";
import type { FarmCacheUserConfig } from "./cache";
import {
  resolveFarmAuthConfig,
  resolveFarmAuthIntegration,
  type FarmAuthUserConfig,
  type ResolvedFarmAuthConfig,
} from "./auth-config";
import {
  resolveFarmMCPConfig,
  resolveFarmMCPPlugin,
  type FarmMCPUserConfig,
  type ResolvedFarmMCPConfig,
} from "./mcp-config";
import { resolveFarmPerformanceConfig, type ResolvedFarmPerformanceConfig } from "./preload";
import { isConfigRedirectToSamePath, validateConfigRouteSource } from "./plugins/route-pattern";
import { compileMiddlewareConfig } from "./middleware/matcher";
import {
  farmCspBlocksFrameworkInlineScripts,
  getFarmSecurityHeader,
  resolveFarmSecurityConfig,
  type FarmCspConfig,
  type FarmCspDirectives,
  type FarmCspDirectiveValue,
  type FarmCspOptions,
  type FarmSecurityConfig,
  type ResolvedFarmCspConfig,
  type ResolvedFarmSecurityConfig,
} from "./security";
import { isFarmRedirectStatus, toFarmRedirectLocation } from "./navigation-errors";
import { resolveFarmThemeConfig } from "./theme/config";
import { resolveFarmAgentConfig, type ResolvedFarmAgentConfig } from "./agent-config";
import type {
  FarmDesktopConfigInput,
  FarmDesktopSetupHost,
  ResolvedFarmDesktopConfig,
} from "./desktop/config";
import type { FarmMobileConfigInput } from "./mobile/config";
import type { ResolvedFarmThemeConfig } from "./theme/types";
import type { OpenAPIPathItemObject, OpenAPISecurityMode } from "./openapi/types";
import { normalizeFarmUserPlugins, type FarmUserPluginOption } from "./plugin-config";
import { isFarmRendererDisabled, isReactRenderer, resolveFarmRenderer } from "./renderer";
import type { FarmRenderer } from "./renderer";
import {
  assertFarmDocsAdapterRenderer,
  getFarmDocsAdapterUIModule,
} from "./docs/adapter-descriptor";
import { applyFarmDocsFrameworkAutoDetection } from "./docs/framework-detect";
import { resolveFarmAPIConfig, type ResolvedFarmAPIConfig } from "./api/config";

const FARM_RESOLVED_CUSTOM_CONTEXT = Symbol.for("farm.resolvedCustomContext");

export type {
  FarmDocsConfigInput,
  FarmDocsNavigationConfig,
  FarmDocsResolvedConfig,
  FarmDocsResolvedRoot,
  FarmDocsRootInput,
  FarmDocsSidebarItem,
  FarmDocsUserConfig,
} from "./docs/types";
export type {
  FarmMarkdownResolvedConfig,
  FarmMarkdownRouteInput,
  FarmMarkdownUserConfig,
} from "./markdown";
export type {
  FarmMdxComponents,
  FarmMdxResolvedConfig,
  FarmMdxUserConfig,
} from "./app-markdown-config";
export type {
  FarmMigrationCommand,
  FarmMigrationsConfig,
  FarmMigrationsUserConfig,
  ResolvedFarmMigrationsConfig,
} from "./types";
export type { FarmWorkflowsResolvedConfig, FarmWorkflowsUserConfig } from "./workflows";
export type {
  FarmDesktopConfigInput,
  FarmDesktopContext,
  FarmDesktopPermission,
  FarmDesktopPermissionsConfig,
  FarmDesktopUserConfig,
  FarmDesktopWindowConfig,
  ResolvedFarmDesktopConfig,
  ResolvedFarmDesktopPermissions,
} from "./desktop/config";
export type {
  FarmMobileBudgets,
  FarmMobileConfigInput,
  FarmMobileContext,
  FarmMobileNativeAuto,
  FarmMobileNativeConfig,
  FarmMobileNativeEngine,
  FarmMobileNativeRouteConfig,
  FarmMobileOS,
  FarmMobilePageConfig,
  FarmMobilePermission,
  FarmMobilePermissionsConfig,
  FarmMobilePrefetch,
  FarmMobilePresentation,
  FarmMobileRouteConfig,
  FarmMobileScreen,
  FarmMobileTab,
  FarmMobileUserConfig,
  ResolvedFarmMobilePermissions,
} from "./mobile/config";
export type {
  FarmBluetoothPermissionOptions,
  FarmCalendarsPermissionOptions,
  FarmContactsPermissionOptions,
  FarmLocalNetworkPermissionOptions,
  FarmLocationPermissionOptions,
  FarmPermissionOptions,
  FarmPhotosPermissionOptions,
} from "./platform-permissions";
export type {
  FarmCronConfig,
  FarmCronProvider,
  FarmCronJobConfig,
  FarmCronResolvedConfig,
  FarmCronUserConfig,
} from "./cron";
export type {
  FarmRouteRule,
  FarmRouteRuleCors,
  FarmRouteRuleRedirect,
  FarmRouteRuleRenderMode,
  FarmRouteRules,
} from "./route-rules";
export type {
  FarmServerActionsConfig,
  ResolvedFarmServerActionsConfig,
} from "./server-action-security";
export type {
  FarmServerConfig,
  FarmServerDuration,
  FarmServerHealthConfig,
  ResolvedFarmServerConfig,
  ResolvedFarmServerHealthConfig,
} from "./server-http";
export type { FarmLayerEntry, ResolvedFarmLayer } from "./layers";
export type {
  FarmDevtoolsConfig,
  FarmDevtoolsUserConfig,
  ResolvedFarmDevtoolsConfig,
} from "./devtools-config";
export type {
  FarmBuildActivityPosition,
  FarmDevIndicatorsConfig,
  ResolvedFarmDevIndicatorsConfig,
} from "./dev-indicators";
export type {
  FarmPerformanceConfig,
  FarmPreloadMode,
  FarmPreloadUserConfig,
  ResolvedFarmPerformanceConfig,
  ResolvedFarmPreloadConfig,
} from "./preload";
export type {
  FarmImageConfig,
  FarmImageFormat,
  FarmImageLocalPattern,
  FarmImageProvider,
  FarmImageRemotePattern,
  ResolvedFarmImageConfig,
} from "./image-config";
export type {
  FarmI18nCookieConfig,
  FarmI18nDetectionSignal,
  FarmI18nDirection,
  FarmI18nRouting,
  FarmI18nUserConfig,
  ResolvedFarmI18nConfig,
} from "./i18n/types";
export type {
  FarmAuthConfig,
  FarmAuthDatabaseConfig,
  FarmAuthEmailAndPasswordConfig,
  FarmAuthSessionConfig,
  FarmAuthUserConfig,
  ResolvedFarmAuthConfig,
} from "./auth-config";
export type {
  FarmMCPAuthorization,
  FarmMCPEndpoint,
  FarmMCPToolDefinition,
  FarmMCPStandaloneTool,
  FarmMCPExecuteContext,
  FarmMCPTool,
  FarmMCPServer,
  FarmMCPAuthorizeContext,
  FarmMCPConfig,
  FarmMCPUserConfig,
  ResolvedFarmMCPConfig,
} from "./mcp-config";
export type {
  FarmCspConfig,
  FarmCspDirectives,
  FarmCspDirectiveValue,
  FarmCspOptions,
  FarmSecurityConfig,
  ResolvedFarmCspConfig,
  ResolvedFarmSecurityConfig,
} from "./security";
export type {
  FarmRenderer,
  FarmRendererCapabilities,
  FarmRendererCapabilitiesInput,
  FarmRendererRuntime,
  FarmRendererStreamingCapabilities,
  FarmRendererStreamingPrimitives,
} from "./renderer";
export { defineRenderer } from "./renderer";
export type {
  FarmAPIConfig,
  FarmAPIConfigResolverContext,
  FarmAPIConfigValue,
  ResolvedFarmAPIConfig,
} from "./api/config";

export interface RedirectConfig {
  source: string;
  destination: string;
  permanent?: boolean;
  statusCode?: import("./navigation-errors").FarmRedirectStatus;
}

export interface HeaderConfig {
  source: string;
  headers: Array<{
    key: string;
    value: string;
  }>;
}

export interface RewriteConfig {
  source: string;
  destination: string;
}

/** @deprecated Use FarmImageConfig. */
export type ImageConfig = FarmImageConfig;

/** @deprecated Use FarmI18nUserConfig. */
export type I18nConfig = FarmI18nUserConfig;

export interface OpenAPIConfig {
  enabled?: boolean;
  route?: string;
  /**
   * Path where the raw OpenAPI spec is served as JSON, so agents and API tools
   * can fetch it at a predictable URL. Set to `false` to disable.
   *
   * @default "/openapi.json"
   */
  specRoute?: string | false;
  title?: string;
  description?: string;
  version?: string;
  /** Default authentication requirement for operations without an endpoint override. */
  security?: OpenAPISecurityMode;
  servers?: Array<{
    url: string;
    description?: string;
  }>;
  contact?: {
    name?: string;
    email?: string;
    url?: string;
  };
  license?: {
    name: string;
    url?: string;
  };
  /**
   * Path items for routes Farm serves without an API route file, such as the docs
   * engine's `/api/docs`. Keys are relative to the API server, like generated paths
   * (`/docs` for `/api/docs`). Describing an operation Farm already generates is an
   * error.
   */
  paths?: Record<`/${string}`, OpenAPIPathItemObject>;
}

export type MiddlewareConfig = FarmMiddlewareConfig;

export interface NotFoundConfig {
  /** Path to a custom 404 page component (e.g., "./src/app/not-found.tsx") */
  component?: string;
}

/**
 * Farm's first-class deploy targets and the Nitro preset each builds with. This is the closed
 * set `deploy.target` accepts; `deploy.preset` passes any other Nitro preset through to Nitro.
 */
const FARM_DEPLOY_TARGET_PRESETS = {
  vercel: "vercel",
  cloudflare: "cloudflare-pages",
  netlify: "netlify",
  node: "node-server",
} as const;

/**
 * Any string type-checks, so a target read from the environment works; config resolution
 * rejects a name outside the first-class targets.
 */
export type FarmDeployTarget = "vercel" | "cloudflare" | "netlify" | "node" | string;

export interface FarmDeployConfig {
  /**
   * Deployment platform: `"vercel"`, `"cloudflare"`, `"netlify"`, or `"node"`. When present,
   * Farm picks the matching Nitro preset and output directory unless explicitly overridden.
   * Config resolution rejects any other name; use `preset` for other Nitro presets.
   */
  target?: FarmDeployTarget;
  /** Nitro preset override. Usually inferred from target. */
  preset?: BaseFarmConfig["preset"];
  /** Deployable output directory, relative to project root unless absolute. */
  outputDir?: string;
  /** Alias for outputDir for terser config. */
  output?: string;
  /** Cloudflare Pages project name used by `farm deploy --cloudflare`. */
  projectName?: string;
  vercel?: {
    outputDirectory?: string;
    buildCommand?: string;
    installCommand?: string;
    framework?: string | null;
    /**
     * Vercel Skew Protection: a page's later requests go to the deployment that rendered it
     * (https://vercel.com/docs/skew-protection). Unset, a build on Vercel follows the project
     * setting. Set `true` for `farm deploy` and other prebuilt uploads, which build before Vercel
     * assigns a deployment ID: each build then writes a new custom deployment ID. `false` turns
     * it off.
     */
    skewProtection?: boolean;
  };
  cloudflare?: {
    outputDir?: string;
    projectName?: string;
  };
  netlify?: {
    outputDir?: string;
    site?: string;
  };
}

export interface ResolvedFarmDeployConfig extends Omit<FarmDeployConfig, "output"> {
  target?: FarmDeployTarget;
  preset: BaseFarmConfig["preset"];
  outputDir: string;
}

export interface FarmUserConfig extends Omit<
  BaseFarmConfig,
  "vite" | "docs" | "env" | "layers" | "plugins"
> {
  /** Reusable Farm directories or installed packages, applied from left to right. */
  extends?: readonly FarmLayerEntry[];
  /** Global plugins. Integration-bound plugins must be contributed through an integration. */
  plugins?: FarmUserPluginOption[];
  integrations?: FarmIntegrationsUserConfig;
  /**
   * Farm-native authentication. `true` enables email/password auth with
   * server helpers from `@farm.js/auth/server` and React APIs from
   * `@farm.js/auth/client`.
   */
  auth?: FarmAuthUserConfig;
  /** Compose opted-in API routes and standalone tools through an authenticated MCP transport. */
  mcp?: FarmMCPUserConfig;
  /** Shared application data, route, ISR, and PPR cache. */
  cache?: FarmCacheUserConfig;
  migrations?: FarmMigrationsUserConfig;
  /** Map portable cron schedules to ordinary GET API routes. */
  cron?: FarmCronUserConfig | FarmCronResolvedConfig | false;
  workflows?: FarmWorkflowsUserConfig | boolean;
  preset?: BaseFarmConfig["preset"];
  deploy?: FarmDeployConfig;
  /**
   * The native desktop app `farm dev --desktop` and `farm build --desktop` produce: a block, or a
   * function of `{ os, mode, command, profile, env, root }` that returns one. A web build checks
   * a static block's shape, never calls the function, and ships neither.
   */
  desktop?: FarmDesktopConfigInput;
  /**
   * Preview: the native mobile app (RFC 0004), as a block or a function of
   * `{ os, mode, command, profile, env, root }`, for `farm dev|build --mobile`. Web builds never
   * call the function or check the block, and ship neither; they also build the mobile client,
   * which pages load when a mobile shell asks for them. A server of an app with the block
   * serves `/__farm/mobile/session` so the app's native screens can sign in with device tokens,
   * and answers the app's native-tier screen requests.
   */
  mobile?: FarmMobileConfigInput;
  docs?: FarmDocsUserConfig;
  md?: FarmMarkdownUserConfig | boolean;
  mdx?: FarmMdxUserConfig;
  observability?: FarmObservabilityUserConfig;
  trailingSlash?: boolean;
  redirects?: () => Promise<RedirectConfig[]> | RedirectConfig[];
  rewrites?: () => Promise<RewriteConfig[]> | RewriteConfig[];
  headers?: () => Promise<HeaderConfig[]> | HeaderConfig[];

  images?: ImageConfig;
  publicDir?: string;

  i18n?: FarmI18nUserConfig | false;
  openapi?: OpenAPIConfig;

  middleware?: FarmMiddlewareConfig;
  routeRules?: FarmRouteRules;
  context?: BaseFarmConfig["context"];
  /** Server ingress and trusted-proxy policy. */
  server?: FarmServerConfig;
  serverActions?: FarmServerActionsConfig;
  /** Build identifier used to detect and recover from deployment version skew. */
  deploymentId?: string;

  notFound?: NotFoundConfig;

  distDir?: string;
  generateBuildId?: () => string | Promise<string>;
  compress?: boolean;

  devIndicators?: FarmDevIndicatorsConfig;

  serverRuntimeConfig?: Record<string, any>;
  publicRuntimeConfig?: Record<string, any>;

  env?: FarmEnvConfig<any, any>;

  vite?: ViteUserConfig | ((config: ViteUserConfig) => ViteUserConfig);

  [key: string]: any;
}

/** Validate the app's schema rules while the config loads. */
function resolveSchemaConfig(config: FarmSchemaConfig | undefined): FarmSchemaConfig {
  if (config === undefined) return {};
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new TypeError("`schema` in farm.config must be an object.");
  }
  for (const key of ["allowExtend", "allowForeignKeys"] as const) {
    const entries = config[key];
    if (entries === undefined) continue;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
      throw new TypeError(
        `\`schema.${key}\` must map a plugin's migrate name to a list of model or table names.`,
      );
    }
    for (const [owner, tables] of Object.entries(entries)) {
      if (!Array.isArray(tables) || tables.some((table) => typeof table !== "string")) {
        throw new TypeError(
          `\`schema.${key}.${owner}\` must be a list of model or table names, such as ["user"].`,
        );
      }
    }
  }
  return config;
}

export interface ResolvedFarmConfig extends Required<
  Omit<
    FarmUserConfig,
    | "extends"
    | "plugins"
    | "vite"
    | "deploy"
    | "docs"
    | "md"
    | "mdx"
    | "migrations"
    | "cron"
    | "workflows"
    | "api"
    | "env"
    | "server"
    | "serverActions"
    | "devtools"
    | "devIndicators"
    | "images"
    | "i18n"
    | "auth"
    | "mcp"
    | "performance"
    | "security"
    | "theme"
    | "renderer"
    | "agent"
    | "desktop"
    | "mobile"
  >
> {
  agent: ResolvedFarmAgentConfig;
  /** Set only in a desktop dev session or build (`--desktop`); `null` on the web. */
  desktop: ResolvedFarmDesktopConfig | null;
  /**
   * @internal True when farm.config has a `mobile` block. A production build then also builds the
   * mobile client, which documents use when a mobile shell asks for them (RFC 0004, 7.2). The
   * block itself is never called or checked here.
   */
  mobileClient?: boolean;
  /**
   * @internal Set only by `farm build --mobile` with `mobile.shells`: the random token its server
   * renders page shells for (`mobile/shell-render.ts`). A web build has none, so its server has no
   * shell mode.
   */
  mobileShells?: { token: string };
  /** @internal Tracks whether `context` came from user/layer config instead of the default noop. */
  [FARM_RESOLVED_CUSTOM_CONTEXT]?: boolean;
  root: string;
  extends: readonly FarmLayerEntry[];
  layers: ResolvedFarmLayer[];
  plugins: FarmPlugin[];
  vite: ViteUserConfig;
  deploy: ResolvedFarmDeployConfig;
  docs: FarmDocsResolvedConfig;
  md: FarmMarkdownResolvedConfig;
  mdx: FarmMdxResolvedConfig;
  migrations: ResolvedFarmMigrationsConfig;
  cron: FarmCronResolvedConfig;
  workflows: FarmWorkflowsResolvedConfig;
  api: ResolvedFarmAPIConfig;
  env: ResolvedFarmEnv;
  server: ResolvedFarmServerConfig;
  serverActions: ResolvedFarmServerActionsConfig;
  devtools: ResolvedFarmDevtoolsConfig;
  devIndicators: ResolvedFarmDevIndicatorsConfig;
  images: ResolvedFarmImageConfig;
  i18n: ResolvedFarmI18nConfig;
  auth: ResolvedFarmAuthConfig;
  mcp: ResolvedFarmMCPConfig;
  performance: ResolvedFarmPerformanceConfig;
  security: ResolvedFarmSecurityConfig;
  theme: ResolvedFarmThemeConfig;
  renderer: FarmRenderer;
  routeRules: FarmRouteRules;
  notFound: NotFoundConfig;
}

export function hasCustomFarmRouteContext(config: ResolvedFarmConfig): boolean {
  return config[FARM_RESOLVED_CUSTOM_CONTEXT] === true;
}

/** @internal Every resolveConfig result carries this marker, including the default context. */
export function isResolvedFarmConfig(config: object): config is ResolvedFarmConfig {
  return Object.prototype.hasOwnProperty.call(config, FARM_RESOLVED_CUSTOM_CONTEXT);
}

export type FarmLayerConfig = Omit<
  FarmUserConfig,
  | "root"
  | "outDir"
  | "distDir"
  | "deploy"
  | "preset"
  | "publicDir"
  | "generateBuildId"
  | "deploymentId"
>;

export { defineConfig, defineFarmConfig } from "./config-entry";

export function normalizeDeployTarget(target?: FarmDeployTarget): FarmDeployTarget | undefined {
  if (!target) return undefined;
  if (target === "cloudflare-pages" || target === "cloudflare_pages") return "cloudflare";
  if (target === "node-server" || target === "nitro") return "node";
  return target;
}

export function getPresetForDeployTarget(
  target?: FarmDeployTarget,
): BaseFarmConfig["preset"] | undefined {
  const normalized = normalizeDeployTarget(target);
  return normalized && Object.prototype.hasOwnProperty.call(FARM_DEPLOY_TARGET_PRESETS, normalized)
    ? FARM_DEPLOY_TARGET_PRESETS[normalized as keyof typeof FARM_DEPLOY_TARGET_PRESETS]
    : undefined;
}

export function getDeployTargetForPreset(preset?: string): FarmDeployTarget | undefined {
  if (!preset) return undefined;
  if (preset === "vercel") return "vercel";
  if (preset === "cloudflare" || preset === "cloudflare-pages" || preset === "cloudflare-module") {
    return "cloudflare";
  }
  if (preset === "netlify" || preset === "netlify-edge") return "netlify";
  if (preset === "node-server") return "node";
  return undefined;
}

/** Netlify's build and CLI pick up functions from this directory without configuration. */
export const NETLIFY_INTERNAL_FUNCTIONS_DIR = ".netlify/functions-internal";

export function getDefaultDeployOutputDir(
  target: FarmDeployTarget | undefined,
  preset: string | undefined,
  distDir: string,
): string {
  const normalizedTarget = normalizeDeployTarget(target) || getDeployTargetForPreset(preset);
  if (normalizedTarget === "vercel") return ".vercel/output";
  // Netlify discovers the server function only in its internal functions directory,
  // so a Git-connected site deploys it without a `netlify.toml` functions setting.
  if (normalizedTarget === "netlify" && (!preset || preset === "netlify")) {
    return NETLIFY_INTERNAL_FUNCTIONS_DIR;
  }
  return `${distDir}/.output`;
}

export function resolveDeployOutputPath(root: string, outputDir: string): string {
  return path.isAbsolute(outputDir) ? outputDir : path.join(root, outputDir);
}

const PLATFORM_BUILD_ENV_TARGETS: ReadonlyArray<[string, FarmDeployTarget]> = [
  ["VERCEL", "vercel"],
  ["NETLIFY", "netlify"],
  ["CF_PAGES", "cloudflare"],
];

/**
 * Deploy target announced by the build environment (VERCEL=1, NETLIFY=true,
 * CF_PAGES=1), or undefined outside platform CI.
 */
export function detectPlatformDeployTarget(
  env: NodeJS.ProcessEnv = process.env,
): FarmDeployTarget | undefined {
  for (const [key, target] of PLATFORM_BUILD_ENV_TARGETS) {
    const value = env[key]?.trim().toLowerCase();
    if (value === "1" || value === "true") return target;
  }
  return undefined;
}

const warnedPlatformMismatches = new Set<string>();

/**
 * Nitro 3 has no `vercel-edge` preset; its migration guide replaces it with `vercel` on Fluid
 * compute. Rejecting the name here, as a preset or a target, replaces a build that either fails
 * deep inside Nitro ("Nitro entry is missing!") or silently falls back to `node-server`.
 */
function assertFarmDeployNameSupported(kind: "preset" | "target", name: string | undefined): void {
  if (name !== "vercel-edge") return;
  throw new Error(
    `Deploy ${kind} "vercel-edge" is not supported: Farm's Nitro version has no vercel-edge ` +
      `preset. Use the "vercel" ${kind} instead, which deploys Vercel Functions on Fluid compute.`,
  );
}

/** Names people try that Nitro has no preset for, and the presets that build for the platform. */
const FARM_PRESETS_TO_USE_INSTEAD = new Map([
  ["azure", '"azure-swa"'],
  ["cloudflare", '"cloudflare-pages" or "cloudflare-module"'],
  ["farm", '"node-server"'],
  ["firebase", '"firebase-app-hosting"'],
  ["self-host", '"node-server"'],
]);

/**
 * Other unknown names go to Nitro, which also resolves presets from the app's folder and packages.
 */
function assertFarmDeployPresetSupported(preset: string | undefined): void {
  assertFarmDeployNameSupported("preset", preset);
  const instead = preset && FARM_PRESETS_TO_USE_INSTEAD.get(preset);
  if (!instead) return;
  throw new Error(
    `Deploy preset "${preset}" is not supported: Nitro has no preset with that name. ` +
      `Use ${instead} instead.`,
  );
}

/**
 * `deploy.target` is a closed set: an unknown name used to fall back to the `node-server`
 * preset and build a Node server instead of the platform that was asked for.
 */
function assertFarmDeployTargetSupported(target: FarmDeployTarget | undefined): void {
  if (!target || getPresetForDeployTarget(target)) return;
  assertFarmDeployNameSupported("target", target);
  const targets = Object.keys(FARM_DEPLOY_TARGET_PRESETS)
    .map((name) => `"${name}"`)
    .join(", ");
  throw new Error(
    `Unknown deploy target "${String(target)}". Farm's deploy targets are ${targets}. ` +
      `To build with another Nitro preset, set deploy.preset instead.`,
  );
}

export function resolveDeployConfig(
  config: Pick<FarmUserConfig, "deploy" | "preset" | "distDir">,
  overrides: {
    target?: FarmDeployTarget;
    preset?: BaseFarmConfig["preset"];
    outputDir?: string;
    /** Build environment consulted for platform detection. Tests inject this. */
    env?: NodeJS.ProcessEnv;
  } = {},
): ResolvedFarmDeployConfig {
  const deploy = config.deploy || {};
  assertFarmDeployTargetSupported(deploy.target);
  assertFarmDeployTargetSupported(overrides.target);
  const distDir = config.distDir || ".farm";
  // An explicit preset override replaces the deployment plan, so the
  // configured platform target must not keep steering the output. Otherwise
  // `farm build --preset node-server` on an app configured for Vercel writes
  // a node server into .vercel/output — a directory Vercel will deploy as
  // Build Output API content.
  const overrideTarget = normalizeDeployTarget(overrides.target);
  let target = overrideTarget
    ? overrideTarget
    : overrides.preset
      ? getDeployTargetForPreset(overrides.preset)
      : normalizeDeployTarget(deploy.target);

  // `FARM_DEPLOY_TARGET=vercel farm build` names the target for a config that names none.
  if (!target && !overrides.preset && !deploy.preset && !config.preset) {
    const named = (overrides.env ?? process.env).FARM_DEPLOY_TARGET?.trim();
    assertFarmDeployTargetSupported(named);
    target = normalizeDeployTarget(named);
  }

  // A platform build environment (Vercel, Netlify, Cloudflare Pages) can only
  // deploy its own output shape. When nothing selects a preset, the
  // node-server fallback would build an artifact the platform cannot serve,
  // so honor the detected platform instead. An explicit configuration always
  // wins; it just gets a warning when it cannot run where it is being built.
  const detectedTarget = detectPlatformDeployTarget(overrides.env);
  if (detectedTarget) {
    const hasExplicitSelection = Boolean(
      target || overrides.preset || deploy.preset || config.preset,
    );
    if (!hasExplicitSelection) {
      target = detectedTarget;
      if (!warnedPlatformMismatches.has(`select:${detectedTarget}`)) {
        warnedPlatformMismatches.add(`select:${detectedTarget}`);
        logger.info(
          `Detected ${detectedTarget} build environment; using the ${detectedTarget} preset. Set deploy.target in farm.config.ts to override.`,
        );
      }
    }
  }
  // A CLI --target override governs the preset too: keep a configured preset
  // only when it targets the same platform, otherwise derive the preset from
  // the override target. Mirrors how a --preset override recomputes the target
  // above, so `farm build --target netlify` never ships Vercel-shaped output.
  const configuredPreset = deploy.preset || config.preset;
  const overrideTargetPreset =
    overrideTarget && getDeployTargetForPreset(configuredPreset) !== overrideTarget
      ? getPresetForDeployTarget(overrideTarget)
      : undefined;
  const preset =
    overrides.preset ||
    overrideTargetPreset ||
    configuredPreset ||
    getPresetForDeployTarget(target) ||
    "node-server";
  const resolvedTarget = target || getDeployTargetForPreset(preset);
  assertFarmDeployPresetSupported(preset);
  if (detectedTarget && resolvedTarget !== detectedTarget) {
    const mismatchKey = `mismatch:${resolvedTarget}:${detectedTarget}`;
    if (!warnedPlatformMismatches.has(mismatchKey)) {
      warnedPlatformMismatches.add(mismatchKey);
      logger.warn(
        `The configured deploy target "${resolvedTarget ?? preset}" cannot be served by ${detectedTarget}, but this build is running in a ${detectedTarget} build environment. Set deploy.target: "${detectedTarget}" in farm.config.ts to deploy there.`,
      );
    }
  }
  const platformOutput =
    resolvedTarget === "vercel"
      ? deploy.vercel?.outputDirectory
      : resolvedTarget === "cloudflare"
        ? deploy.cloudflare?.outputDir
        : resolvedTarget === "netlify"
          ? deploy.netlify?.outputDir
          : undefined;
  const outputDir =
    overrides.outputDir ||
    deploy.outputDir ||
    deploy.output ||
    platformOutput ||
    getDefaultDeployOutputDir(resolvedTarget, preset, distDir);

  return {
    ...deploy,
    target: resolvedTarget,
    preset,
    outputDir,
  };
}

export function resolveMigrationsConfig(
  migrations: FarmMigrationsUserConfig | undefined,
): ResolvedFarmMigrationsConfig {
  if (!migrations) return { commands: [] };
  if (Array.isArray(migrations)) return { commands: migrations };
  return { commands: migrations.commands || [] };
}

export const DOCS_CONFIG_FILENAMES = [
  "docs.config.ts",
  "docs.config.tsx",
  "docs.config.mts",
  "docs.config.cts",
  "docs.config.js",
  "docs.config.jsx",
  "docs.config.mjs",
  "docs.config.cjs",
  "docs.json",
];

function normalizeDocsRoute(value: string | undefined, fallback = "/docs"): string {
  const raw = (value || fallback).trim();
  if (!raw || raw === "/") return "/";
  const normalized = raw
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/?/, "/")
    .replace(/\/+$/, "");
  return normalized || "/";
}

function docsRouteToEntry(route: string): string {
  const entry = route.replace(/^\/+/, "").replace(/\/+$/, "");
  return entry || "docs";
}

function normalizeDocsContentDir(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  return normalized || undefined;
}

async function inferDocsContentDir(
  root: string,
  srcDir: string,
  entry: string,
): Promise<string | undefined> {
  const { existsSync } = await import("fs");
  const contentDir = path.resolve(root, srcDir, "app", entry);
  if (!existsSync(contentDir)) return undefined;

  const relativeContentDir = path.relative(root, contentDir);
  if (relativeContentDir.startsWith("..") || path.isAbsolute(relativeContentDir)) return undefined;

  return normalizeDocsContentDir(relativeContentDir);
}

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cloneSerializable(value: unknown, seen = new WeakSet<object>()): any {
  if (value === null) return null;

  const valueType = typeof value;
  if (valueType === "string" || valueType === "number" || valueType === "boolean") {
    return value;
  }
  if (valueType === "undefined" || valueType === "function" || valueType === "symbol") {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneSerializable(item, seen)).filter((item) => item !== undefined);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (isRecord(value)) {
    if (seen.has(value)) return undefined;
    seen.add(value);

    const output: Record<string, any> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      const clonedValue = cloneSerializable(nestedValue, seen);
      if (clonedValue !== undefined) {
        output[key] = clonedValue;
      }
    }
    return output;
  }

  return undefined;
}

function omitUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

function sanitizeDocsConfig(config: Partial<DocsConfig>): Partial<DocsConfig> {
  return cloneSerializable(config) || {};
}

export async function findDocsConfigPath(
  rootDir: string,
  configPath?: string,
): Promise<string | undefined> {
  const { existsSync } = await import("fs");
  const root = path.resolve(rootDir || process.cwd());

  if (configPath) {
    const resolvedPath = path.isAbsolute(configPath) ? configPath : path.join(root, configPath);
    if (!existsSync(resolvedPath)) {
      throw new Error(`Could not find docs config at ${configPath}.`);
    }
    return path.resolve(resolvedPath);
  }

  for (const filename of DOCS_CONFIG_FILENAMES) {
    const resolvedPath = path.join(root, filename);
    if (existsSync(resolvedPath)) {
      return resolvedPath;
    }
  }

  return undefined;
}

export async function loadDocsConfig(
  rootDir: string,
  configPath?: string,
): Promise<{ config: Partial<DocsConfig>; configPath: string } | undefined> {
  const fs = await import("fs/promises");
  const { pathToFileURL } = await import("url");
  const root = path.resolve(rootDir || process.cwd());
  const resolvedPath = await findDocsConfigPath(root, configPath);

  if (!resolvedPath) return undefined;

  try {
    if (resolvedPath.endsWith(".json")) {
      const content = await fs.readFile(resolvedPath, "utf8");
      return { config: JSON.parse(content), configPath: resolvedPath };
    }

    const configCacheDir = path.join(root, ".farm", ".config-loader");
    await fs.mkdir(configCacheDir, { recursive: true });
    const modulePath = path.join(
      configCacheDir,
      `docs-config-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`,
    );

    // Recorded before the import runs, so `farm dev` also restarts for a fix to an imported module
    // that throws.
    setFarmConfigFileDependencies(
      resolvedPath,
      await bundleNodeModule({
        root,
        entry: resolvedPath,
        outfile: modulePath,
        target: `node${process.versions.node.split(".")[0]}`,
        externalPackages: true,
      }),
    );

    const moduleUrl = pathToFileURL(modulePath).href + `?t=${Date.now()}`;
    let importedConfig: any;

    try {
      importedConfig = await import(/* @vite-ignore */ moduleUrl);
    } finally {
      await fs.unlink(modulePath).catch(() => undefined);
    }

    return {
      config: importedConfig.default || importedConfig,
      configPath: resolvedPath,
    };
  } catch (error: any) {
    const relativePath = path.relative(root, resolvedPath) || resolvedPath;
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to load docs config from ${relativePath}: ${message}`);
  }
}

export async function resolveDocsConfig(
  userDocs: FarmDocsUserConfig | undefined,
  options: {
    root?: string;
    srcDir?: string;
  } = {},
): Promise<FarmDocsResolvedConfig> {
  const root = options.root || process.cwd();

  if (userDocs === false) {
    return {
      enabled: false,
      entry: "/docs",
      config: { entry: "docs", docsPath: "/docs" },
    };
  }

  const docsOptions = isRecord(userDocs) ? userDocs : {};
  if (docsOptions.enabled === false) {
    return {
      enabled: false,
      entry: "/docs",
      config: { entry: "docs", docsPath: "/docs" },
    };
  }

  const loadedConfig = await loadDocsConfig(root, docsOptions.configPath);
  const hasExplicitDocsConfig = userDocs === true || isRecord(userDocs);

  if (!hasExplicitDocsConfig && !loadedConfig) {
    return {
      enabled: false,
      entry: "/docs",
      config: { entry: "docs", docsPath: "/docs" },
    };
  }

  const fileDocsConfig = omitDocsRoots(loadedConfig?.config);
  const inlineRawDocsConfig = omitDocsRoots(docsOptions.config);
  const inlineDocsConfig = sanitizeDocsConfig(inlineRawDocsConfig);
  const directDocsConfig = sanitizeDocsConfig({
    ...docsOptions,
    adapter: undefined,
    enabled: undefined,
    prerender: undefined,
    config: undefined,
    configPath: undefined,
    roots: undefined,
  } as Partial<DocsConfig>);
  const loadedDocsConfig = sanitizeDocsConfig(fileDocsConfig);
  const mergedDocsConfig: Partial<DocsConfig> = {
    ...loadedDocsConfig,
    ...inlineDocsConfig,
    ...directDocsConfig,
  };
  // The adapter runs in this process, so it gets the config as written, React elements
  // and functions included; serializing it is the adapter's call.
  const runtimeDocsConfig: Partial<DocsConfig> = {
    ...fileDocsConfig,
    ...inlineRawDocsConfig,
    ...omitUndefined({
      ...docsOptions,
      adapter: undefined,
      enabled: undefined,
      prerender: undefined,
      config: undefined,
      configPath: undefined,
      roots: undefined,
    }),
  };

  const explicitRoute = typeof docsOptions.entry === "string" ? docsOptions.entry : undefined;
  const configuredDocsPath =
    typeof mergedDocsConfig.docsPath === "string" ? mergedDocsConfig.docsPath : undefined;
  const configuredEntry =
    typeof mergedDocsConfig.entry === "string" ? mergedDocsConfig.entry : undefined;
  const entryRoute = normalizeDocsRoute(
    configuredDocsPath || explicitRoute || (configuredEntry ? `/${configuredEntry}` : undefined),
  );
  const docsEntry =
    explicitRoute && explicitRoute.startsWith("/")
      ? docsRouteToEntry(explicitRoute)
      : docsRouteToEntry(configuredEntry || entryRoute);
  const configuredContentDir = normalizeDocsContentDir(
    docsOptions.contentDir || mergedDocsConfig.contentDir,
  );
  const contentDir =
    configuredContentDir || (await inferDocsContentDir(root, options.srcDir || "src", docsEntry));
  const configOverrides = { ...inlineDocsConfig, ...directDocsConfig };
  const configFileName = loadedConfig
    ? path.relative(root, loadedConfig.configPath) || loadedConfig.configPath
    : "the docs config";
  const roots = await resolveDocsRoots(
    [
      { field: `roots in ${configFileName}`, roots: docsRootsOf(loadedConfig?.config), file: true },
      { field: "docs.config.roots", roots: docsRootsOf(docsOptions.config) },
      { field: "docs.roots", roots: docsOptions.roots },
    ],
    {
      root,
      srcDir: options.srcDir || "src",
      mainEntry: entryRoute,
      mergedDocsConfig,
      runtimeDocsConfig,
      configOverrides,
    },
  );
  const adapter = docsOptions.adapter || undefined;
  if (roots.length > 0 && !(adapter?.server && getFarmDocsAdapterUIModule(adapter))) {
    throw new Error(
      "Docs roots require a docs adapter such as @farming-labs/farmjs; Farm's built-in docs " +
        "renderer serves a single docs root. Install the adapter, or remove the roots from " +
        `${configFileName} and docs.roots.`,
    );
  }

  return {
    enabled: true,
    entry: entryRoute,
    ...(docsOptions.adapter ? { adapter: docsOptions.adapter } : {}),
    ...(docsOptions.prerender === true ? { prerender: true } : {}),
    contentDir,
    configPath: loadedConfig?.configPath,
    config: {
      ...mergedDocsConfig,
      entry: docsEntry,
      docsPath: entryRoute,
      ...(contentDir ? { contentDir } : {}),
    },
    runtimeConfig: {
      ...runtimeDocsConfig,
      entry: docsEntry,
      docsPath: entryRoute,
      ...(contentDir ? { contentDir } : {}),
    },
    configOverrides,
    ...(roots.length > 0 ? { roots } : {}),
  };
}

function docsRootsOf(config: unknown): unknown {
  return isRecord(config) ? config.roots : undefined;
}

function omitDocsRoots(config: unknown): Partial<DocsConfig> {
  if (!isRecord(config)) return {};
  const { roots: _roots, ...rest } = config;
  return rest as Partial<DocsConfig>;
}

function omitKeys(value: Record<string, unknown>, keys: Iterable<string>): Record<string, unknown> {
  const output = { ...value };
  for (const key of keys) delete output[key];
  return output;
}

/**
 * Each docs root in the order first declared, with the main root's merged config under it.
 * Lists merge by entry, and for one root `docs.roots` beats `docs.config.roots`, which beats
 * the config file. A root's own fields beat the main root's, wherever either was set.
 */
async function resolveDocsRoots(
  sources: Array<{ field: string; roots: unknown; file?: boolean }>,
  options: {
    root: string;
    srcDir: string;
    mainEntry: string;
    mergedDocsConfig: Partial<DocsConfig>;
    runtimeDocsConfig: Partial<DocsConfig>;
    configOverrides: Partial<DocsConfig>;
  },
): Promise<FarmDocsResolvedRoot[]> {
  const declared = new Map<
    string,
    { file: Record<string, unknown>; overrides: Record<string, unknown> }
  >();
  for (const source of sources) {
    if (source.roots === undefined) continue;
    if (!Array.isArray(source.roots)) throw new Error(`${source.field} must be an array.`);
    const seen = new Set<string>();
    for (const [index, rootInput] of source.roots.entries()) {
      const field = `${source.field}[${index}].entry`;
      if (!isRecord(rootInput) || typeof rootInput.entry !== "string" || !rootInput.entry.trim()) {
        throw new Error(`${field} must be a route such as "/guides/docs".`);
      }
      const entryRoute = normalizeDocsRoute(rootInput.entry);
      if (entryRoute === "/") {
        throw new Error(
          `${field} cannot be "/"; a docs root at "/" leaves no route for the others.`,
        );
      }
      if (entryRoute === options.mainEntry || seen.has(entryRoute)) {
        throw new Error(
          `${field} ${JSON.stringify(entryRoute)} is already served by another docs root.`,
        );
      }
      seen.add(entryRoute);
      const { entry: _entry, ...fields } = rootInput;
      const layers = declared.get(entryRoute) ?? { file: {}, overrides: {} };
      if (source.file) layers.file = fields;
      else layers.overrides = { ...layers.overrides, ...fields };
      declared.set(entryRoute, layers);
    }
  }

  const roots: FarmDocsResolvedRoot[] = [];
  for (const [entryRoute, { file, overrides }] of declared) {
    const docsEntry = docsRouteToEntry(entryRoute);
    const contentDir =
      normalizeDocsContentDir(
        (typeof overrides.contentDir === "string" && overrides.contentDir) ||
          (typeof file.contentDir === "string" && file.contentDir) ||
          undefined,
      ) || (await inferDocsContentDir(options.root, options.srcDir, docsEntry));
    const routeConfig = {
      entry: docsEntry,
      docsPath: entryRoute,
      contentDir,
    };
    const rootOverrides = sanitizeDocsConfig(overrides as Partial<DocsConfig>);
    roots.push({
      entry: entryRoute,
      contentDir,
      config: omitUndefined({
        ...options.mergedDocsConfig,
        ...sanitizeDocsConfig(file as Partial<DocsConfig>),
        ...rootOverrides,
        ...routeConfig,
      }) as FarmDocsResolvedRoot["config"],
      runtimeConfig: omitUndefined({
        ...options.runtimeDocsConfig,
        ...file,
        ...overrides,
        ...routeConfig,
      }) as FarmDocsResolvedRoot["config"],
      // The adapter reads the config file's own root from the config module, so the main
      // root's overrides leave out whatever that root sets itself.
      configOverrides: {
        ...omitKeys(options.configOverrides, Object.keys(file)),
        ...rootOverrides,
      } as Partial<DocsConfig>,
    });
  }
  return roots;
}

function validateRedirectConfigs(redirects: RedirectConfig[], field: string): RedirectConfig[] {
  for (const [index, redirect] of redirects.entries()) {
    validateConfigRouteSource(redirect.source, `${field}[${index}].source`);
    if (redirect.statusCode !== undefined && !isFarmRedirectStatus(redirect.statusCode)) {
      throw new RangeError(
        `${field}[${index}].statusCode must be one of 301, 302, 303, 307, or 308.`,
      );
    }
  }
  return redirects.map(withFarmRedirectLocation);
}

function withFarmRedirectLocation(redirect: RedirectConfig): RedirectConfig {
  const destination = toFarmRedirectLocation(redirect.destination);
  return destination === redirect.destination ? redirect : { ...redirect, destination };
}

// Compile once while resolving the config so an unsupported matcher string
// fails `farm dev` and `farm build` instead of leaving the gate unmatched.
function validateMiddlewareConfig(middleware: FarmMiddlewareConfig | undefined) {
  for (const entry of Array.isArray(middleware) ? middleware : middleware ? [middleware] : []) {
    compileMiddlewareConfig({ matcher: entry.matcher, exclude: entry.exclude });
  }
  return middleware;
}

function validateConfigRouteSources<T extends { source: string }>(routes: T[], field: string): T[] {
  for (const [index, route] of routes.entries()) {
    validateConfigRouteSource(route.source, `${field}[${index}].source`);
  }
  return routes;
}

/**
 * Resolves the `vite` option of farm.config. A function is called with Vite's `ConfigEnv`
 * and may be async, the same contract as a function-valued `vite.config`.
 */
export async function resolveFarmViteOption(
  value: unknown,
  env: {
    command: "build" | "serve";
    mode: string;
    isSsrBuild: boolean;
    isPreview: boolean;
  },
): Promise<Record<string, any>> {
  if (typeof value !== "function") return (value as Record<string, any>) || {};
  const result = (await value(env)) ?? {};
  if (typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError(
      `[Farm.js] \`vite\` in farm.config is a function that returned ${Array.isArray(result) ? "an array" : typeof result}. Return a Vite config object, for example \`vite: ({ command }) => ({ define: {} })\`.`,
    );
  }
  return result;
}

export async function resolveConfig(
  userConfig: FarmUserConfig,
  mode: "development" | "production",
): Promise<ResolvedFarmConfig> {
  userConfig = normalizeFarmServerComponentsConfig(userConfig, (message) => logger.warn(message));
  const projectRoot = userConfig.root || process.cwd();
  const layerResolution = await resolveFarmLayers(userConfig, {
    root: projectRoot,
    mode,
    checkUserConfig: warnUnknownConfigOptions,
  });
  userConfig = layerResolution.config;
  // Throws for a renderer without islands; see `resolveFarmRendererServerComponentsIslands`.
  const rendererServerComponentsIslands = resolveFarmRendererServerComponentsIslands(userConfig);
  // Another renderer's islands run without Farm's server components engine, which renders React.
  const serverComponents: FarmServerComponentsConfig = rendererServerComponentsIslands
    ? false
    : ((readFarmServerComponentsConfig(userConfig) as FarmServerComponentsConfig | undefined) ??
      false);

  // The detected adapter's UI is React's. An app with another renderer keeps the embedded docs
  // handler without any migration notice, or wires an adapter for its renderer with withDocs().
  if (isReactRenderer(resolveFarmRenderer(userConfig.renderer))) {
    userConfig = await applyFarmDocsFrameworkAutoDetection(userConfig, {
      root: userConfig.root || projectRoot,
    });
  }

  const redirects = validateRedirectConfigs(
    typeof userConfig.redirects === "function"
      ? await userConfig.redirects()
      : userConfig.redirects || [],
    "redirects",
  );

  const rewrites =
    typeof userConfig.rewrites === "function"
      ? await userConfig.rewrites()
      : userConfig.rewrites || [];
  validateConfigRouteSources(rewrites, "rewrites");

  const headers =
    typeof userConfig.headers === "function"
      ? await userConfig.headers()
      : userConfig.headers || [];
  validateConfigRouteSources(headers, "headers");
  const routeRules = normalizeRouteRules(userConfig.routeRules);
  const routeRuleRedirects = routeRulesToRedirects(routeRules).map(withFarmRedirectLocation);
  const routeRuleHeaders = routeRulesToHeaders(routeRules);
  const security = resolveFarmSecurityConfig(userConfig.security);
  const securityHeader = getFarmSecurityHeader(security);
  if (farmCspBlocksFrameworkInlineScripts(security)) {
    logger.warn(
      "security.csp blocks the inline scripts Farm injects for theming and hydration. " +
        "Set security.csp.nonce to true for managed dynamic nonces and prerendered hashes, " +
        "or make the governing script directive allow 'unsafe-inline' without a nonce, " +
        "hash, or 'strict-dynamic' source.",
    );
  }

  const root = userConfig.root || process.cwd();
  // `farm dev|build --desktop` installs this (desktop/config.ts); a web build never loads it.
  const desktopSetup = await (globalThis as FarmDesktopSetupHost)[
    Symbol.for("@farm.js/core/desktop-setup")
  ]?.(userConfig, root, mode);
  if (desktopSetup) userConfig = desktopSetup.userConfig;
  const deploy = resolveDeployConfig(userConfig, desktopSetup?.deploy);
  const srcDir = userConfig.srcDir || "src";
  setFarmProjectSourceDir(root, srcDir, getFarmLayerAliases(layerResolution.layers));
  const docs = await resolveDocsConfig(userConfig.docs, { root, srcDir });
  const renderer = resolveFarmRenderer(userConfig.renderer);
  assertFarmDocsAdapterRenderer(docs, renderer.name);
  const md = resolveMarkdownConfig(userConfig.md);
  const mdx = resolveMdxConfig(userConfig.mdx);
  const env = resolveEnv(userConfig.env, process.env);
  setEnv(env);
  const api = await resolveFarmAPIConfig(userConfig.api, { root, mode, env });
  // Route-level `cronRoute()` schedules merge with `cron` config here, so every consumer of the
  // resolved config (build outputs, the manifest, `farm cron list|run`, `farm dev --cron`) sees
  // one job list.
  const cron = await resolveProjectCronJobs({ root, srcDir, cron: userConfig.cron });
  const auth = resolveFarmAuthConfig(userConfig.auth);
  const mcp = resolveFarmMCPConfig(userConfig.mcp);
  if (auth.enabled && userConfig.integrations?.auth) {
    throw new Error(
      "Choose either the top-level `auth` config or `integrations.auth`; they cannot both own the auth route.",
    );
  }
  const nativeAuthIntegration = await resolveFarmAuthIntegration(auth, {
    root,
    mode,
  });
  const nativeMCPPlugin = await resolveFarmMCPPlugin(mcp, { root });
  const userPlugins = normalizeFarmUserPlugins(userConfig.plugins, logger);
  if (nativeMCPPlugin && userPlugins.some((plugin) => plugin.name === "farm:api-mcp")) {
    throw new Error(
      "Choose either the top-level `mcp` config or `apiMcp()` in `plugins`; they configure the same MCP transport.",
    );
  }
  const integrations = nativeAuthIntegration
    ? { ...userConfig.integrations, auth: nativeAuthIntegration }
    : userConfig.integrations || {};
  const generateBuildId = userConfig.generateBuildId || (() => `build-${Date.now()}`);
  const deploymentId = normalizeFarmDeploymentId(
    userConfig.deploymentId ||
      process.env.FARM_DEPLOYMENT_ID ||
      process.env.VERCEL_GIT_COMMIT_SHA ||
      process.env.CF_PAGES_COMMIT_SHA ||
      (mode === "production" ? await generateBuildId() : "development"),
  );
  const basePath = normalizeFarmConfigBasePath(userConfig.basePath);
  // Device tokens for the mobile shell's native screens (RFC 0004, 7.14), served by the web
  // deployment of an app with a `mobile` block. Without the block, no module, route, or hook.
  const mobileSessionPlugin =
    userConfig.mobile !== undefined && userConfig.mobile !== null
      ? (await import("./mobile/session")).createFarmMobileSessionPlugin({
          basePath,
          integrations: () => integrations,
        })
      : null;
  // Server functions that the app's native screens import, called over HTTP (dev: loaded by the
  // dev server; a production build generates its own list).
  let nativeServerFnAppDirs: readonly string[] = [];
  const nativeServerFnPlugin =
    userConfig.mobile !== undefined && userConfig.mobile !== null
      ? (await import("./mobile/native-server-fn-handler")).createFarmNativeServerFnPlugin({
          resolve: (await import("./mobile/native-server-fns")).createFarmDevNativeServerFnResolver(
            { root, srcDir, appDirs: () => nativeServerFnAppDirs },
          ),
        })
      : null;
  const openapi = {
    enabled: false,
    route: "/docs/reference",
    specRoute: "/openapi.json" as string | false,
    title: "API Documentation",
    description: "Auto-generated API documentation",
    version: "1.0.0",
    ...userConfig.openapi,
  };
  if (openapi.route !== undefined) validateConfigRouteSource(openapi.route, "openapi.route");
  if (openapi.specRoute) validateConfigRouteSource(openapi.specRoute, "openapi.specRoute");

  const resolved: ResolvedFarmConfig = {
    [FARM_RESOLVED_CUSTOM_CONTEXT]: typeof userConfig.context === "function",
    root,
    srcDir,
    extends: userConfig.extends || [],
    layers: layerResolution.layers,
    outDir: userConfig.outDir || "dist",
    basePath,
    renderer,
    preset: deploy.preset || "node-server",
    deploy,
    docs,
    md,
    mdx,
    migrations: resolveMigrationsConfig(userConfig.migrations),
    cron,
    workflows: resolveWorkflowsConfig(userConfig.workflows),
    api,
    observability: userConfig.observability ?? false,
    telemetry: userConfig.telemetry !== false,
    analytics: userConfig.analytics !== false,
    devtools: resolveFarmDevtoolsConfig(userConfig.devtools, mode),
    storage: userConfig.storage || {},
    schema: resolveSchemaConfig(userConfig.schema),
    cache: userConfig.cache || {},
    auth,
    mcp,
    suppressLintOnLink: userConfig.suppressLintOnLink ?? false,
    serverComponents,
    experimental: {
      serverActions: false,
      // Islands mode hydrates client components as islands (RFC 0003); an app can still pick
      // isolatedClientHydration itself.
      isolatedClientHydration:
        resolveFarmServerComponentsMode(readFarmServerComponentsConfig(userConfig)) === "islands"
          ? "enabled"
          : "off",
      ppr: false,
      ...userConfig.experimental,
      // The deprecated spelling mirrors `serverComponents` for code that still reads it.
      serverComponents,
    },
    agent: resolveFarmAgentConfig(userConfig.agent, {
      docs: docs.enabled,
      pages: !isFarmRendererDisabled(userConfig.renderer),
    }),
    desktop: desktopSetup?.desktop ?? null,
    ...(userConfig.mobile !== undefined ? { mobileClient: true } : {}),
    plugins: [
      ...(mobileSessionPlugin ? [mobileSessionPlugin] : []),
      ...(nativeServerFnPlugin ? [nativeServerFnPlugin] : []),
      ...resolveIntegrationPlugins(integrations),
      ...(nativeMCPPlugin ? [nativeMCPPlugin] : []),
      ...userPlugins,
    ],
    integrations,
    trailingSlash: userConfig.trailingSlash ?? false,
    redirects: () => [
      ...redirects.filter((redirect) => !isConfigRedirectToSamePath(redirect, basePath)),
      ...routeRuleRedirects,
    ],
    rewrites: () => rewrites,
    headers: () => [
      ...headers,
      ...routeRuleHeaders,
      ...(securityHeader ? [{ source: "/*", headers: [securityHeader] }] : []),
    ],
    routeRules,
    images: resolveFarmImageConfig(
      userConfig.images,
      isFarmRendererDisabled(userConfig.renderer) ? "none" : undefined,
    ),
    performance: resolveFarmPerformanceConfig(userConfig.performance),
    theme: resolveFarmThemeConfig(userConfig.theme, basePath),
    publicDir: userConfig.publicDir || "public",
    i18n: resolveFarmI18nConfig(userConfig.i18n, {
      root,
      mode,
      basePath,
      trailingSlash: userConfig.trailingSlash ?? false,
    }),
    openapi,
    middleware: validateMiddlewareConfig(userConfig.middleware) || {},
    notFound: userConfig.notFound || {},
    context: userConfig.context || (() => undefined),
    server: resolveFarmServerConfig(userConfig.server),
    serverActions: resolveServerActionsConfig(userConfig.serverActions),
    security,
    deploymentId,
    distDir: userConfig.distDir || ".farm",
    generateBuildId,
    compress: userConfig.compress ?? true,
    devIndicators: resolveFarmDevIndicatorsConfig(userConfig.devIndicators, mode),
    serverRuntimeConfig: userConfig.serverRuntimeConfig || {},
    publicRuntimeConfig: userConfig.publicRuntimeConfig || {},
    env,
    vite: await resolveFarmViteOption(userConfig.vite, {
      command: mode === "production" ? "build" : "serve",
      mode,
      isSsrBuild: false,
      isPreview: false,
    }),
  };

  // Every plugin is known now, including those integrations contribute.
  assertPluginDependencies(resolved.plugins, resolved.integrations as never);
  if (nativeServerFnPlugin) {
    nativeServerFnAppDirs = (await import("./layers")).getFarmAppDirectories(resolved);
  }

  return resolved;
}

function formatConfigLoadError(error: unknown, diagnostic?: ConfigLoadDiagnostic): string {
  const location = diagnostic?.location ? ` (${diagnostic.location})` : "";
  if (error && (typeof error === "object" || typeof error === "function")) {
    for (const property of ["message", "stack", "name"] as const) {
      try {
        const value =
          property === "stack" && diagnostic ? diagnostic.stack : Reflect.get(error, property);
        if (typeof value !== "string" || !value) continue;
        if (property !== "stack") return value + location;
        // A stack stands in for an empty message: the location follows its first line, as it
        // follows a message, rather than its last frame.
        const [first, ...frames] = value.split("\n");
        return [first + location, ...frames].join("\n");
      } catch {
        // Continue to the next diagnostic when an exotic getter throws.
      }
    }
  }
  try {
    return String(error);
  } catch {
    return "Unknown config loader error";
  }
}

/** The `process.env` values `loadConfig` took from .env files, by name. */
const loadedEnvFileValues = new Map<string, string>();

export async function loadConfig(
  rootDir?: string,
  configPath?: string,
  mode = process.env.NODE_ENV === "production" ? "production" : "development",
  loadEnvironment?: (typeof import("vite"))["loadEnv"],
): Promise<FarmUserConfig | undefined> {
  const { existsSync } = await import("fs");
  const root = rootDir || process.cwd();
  // A value an earlier load took from a .env file gives way to the file's current one, or goes
  // with it: `farm dev` loads the config again after a .env edit. Vite's loadEnv prefers
  // process.env, so those values come out of it first. A variable set any other way still wins.
  for (const [key, value] of loadedEnvFileValues) {
    if (process.env[key] === value) delete process.env[key];
    loadedEnvFileValues.delete(key);
  }
  const hasDotEnvFile =
    loadEnvironment !== undefined ||
    existsSync(path.join(root, ".env")) ||
    existsSync(path.join(root, ".env.local")) ||
    existsSync(path.join(root, `.env.${mode}`)) ||
    existsSync(path.join(root, `.env.${mode}.local`));
  if (hasDotEnvFile) {
    const loadEnv = loadEnvironment || (await import("vite")).loadEnv;
    const loadedEnv = loadEnv(mode, root, "");
    for (const [key, value] of Object.entries(loadedEnv)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
        loadedEnvFileValues.set(key, value);
      }
    }
  }
  // An explicitly supplied config path must resolve — silently falling back
  // to the default config would run against the wrong configuration.
  if (configPath) {
    const explicitPath = path.resolve(
      path.isAbsolute(configPath) ? configPath : path.join(root, configPath),
    );
    if (!existsSync(explicitPath)) {
      throw new Error(`Config file not found at ${configPath} (resolved to ${explicitPath}).`);
    }
  }

  const searchPaths = [configPath, ...FARM_CONFIG_FILENAMES].filter(Boolean) as string[];

  for (const relativePath of searchPaths) {
    let diagnostic: ConfigLoadDiagnostic | undefined;
    try {
      // Use path.join for proper path construction
      const absolutePath = path.isAbsolute(relativePath)
        ? relativePath
        : path.join(root, relativePath);

      // Normalize the path to handle any issues
      const normalizedPath = path.resolve(absolutePath);

      // Check if file exists before trying to import
      if (!existsSync(normalizedPath)) {
        continue;
      }

      return await evaluateFarmConfigFile<FarmUserConfig>(
        normalizedPath,
        { root },
        {
          normalize: (config) => (config.root === undefined ? { ...config, root } : config),
          onError: (value) => {
            diagnostic = value;
          },
        },
      );
    } catch (error) {
      const configError = new Error(
        `Failed to load config from ${relativePath}: ${formatConfigLoadError(error, diagnostic)}`,
      );
      (configError as Error & { cause?: unknown }).cause = error;
      throw configError;
    }
  }
  return undefined;
}
