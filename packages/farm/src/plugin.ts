export { loadFarmDevModule, FarmDevEnvironmentError, type FarmDevModuleServer } from "./dev-module";
/** @internal For `@farm.js/plugin`'s RSC dev server. */
export { invalidateFailedFarmDevModules as _invalidateFailedFarmDevModules } from "./dev-module";
/** @internal For `@farm.js/plugin`'s RSC dev server. */
export { createFarmDevViteCorsMiddleware as _createFarmDevViteCorsMiddleware } from "./server/dev-cors";
import type { PluginRoutes, PluginRoutesFactory } from "./api/route";
// Plugin factories must emit declarations through public exports, never bundled
// declaration chunk paths, even when they only import @farm.js/core/plugin.
export type {
  PluginLocalAPI,
  PluginLocalAPIEndpoint,
  PluginRoutes,
  PluginRoutesFactory,
  RouteDefinition,
  RouteMethod,
} from "./api/route";
export type { RouteSchema } from "./api/route-schema";
// Here as well as on the main entry: a plugin that reads Farm's devtools settings must not
// import the main entry, which loads React and breaks Preact, Solid, Vue, and Svelte apps
// that don't install it.
export {
  resolveFarmDevtoolsConfig,
  type ResolvedFarmDevtoolsConfig,
  type FarmDevtoolsUserConfig,
} from "./devtools-config";
export type { EndpointMCPMetadata, EndpointMCPOptions } from "./api/endpoint";
// Reachable from every route a plugin declares (each endpoint carries its
// OpenAPI metadata), so it must be nameable from this entry the same way
// RouteDefinition is. Otherwise a plugin package's declaration emit falls back to
// a private dist chunk path.
export type { EndpointOpenAPIMetadata } from "./openapi/types";
import type { FarmConfig, FarmRequest, FarmResponse } from "./types";
import type { ViteDevServer } from "vite";
import type { FarmClientPlugin } from "./client/plugin";
import { getResolvedEnv, type ResolvedFarmEnv } from "./env";
import {
  clearRequestContext,
  copyRequestContext,
  deleteRequestContext,
  getRequestContext,
  getRequestContextSnapshot,
  hasRequestContext,
  setRequestContext,
} from "./request-context";
import { getFarmPluginIntegrationContext } from "./plugin-integration-context";
import type { FarmSchema } from "./schema";
import type { FarmSqlDialect } from "./schema-sql";
import { declareSchemaTables, readSchemaTables } from "./schema-owner";
import { pluginShortName } from "./plugin-dependencies";
import { collectSchemaExtensions } from "./schema-extend";
import { validateSchemaSteps, type FarmSchemaMigrationStep } from "./schema-step-types";
import { resolveSchemaModels } from "./schema-resolve";
import {
  isPluginOptionsSchema,
  parsePluginOptions,
  type FarmPluginFactory,
  type FarmPluginOptionsSchema,
  type InferPluginOptionsInput,
  type InferPluginOptionsOutput,
} from "./plugin-options";
import { normalizeFarmBasePath, stripFarmBasePath } from "./base-path";
import {
  normalizeFarmPluginRuntimeEndpointPath,
  normalizeRuntimeEndpointRequestPath,
} from "./plugin-runtime-endpoint";

type MaybePromise<T> = T | Promise<T>;
/** @internal Marks a Node response whose intercepted end is awaiting response hooks. */
export const FARM_NODE_RESPONSE_END_PENDING = Symbol.for("farm.nodeResponseEndPending");
declare const FARM_PLUGIN_INTEGRATION_INSTANCE: unique symbol;
declare const FARM_PLUGIN_INTEGRATION_BOUND: unique symbol;

export interface FarmPluginIntegrationContext<TInstance = unknown> {
  /** Key used to register the integration in farm.config.ts. */
  readonly key: string;
  readonly category: string;
  readonly type: string;
  readonly instance: TInstance;
  readonly serverRuntime: boolean;
}

export class FarmRuntimeShutdownError extends Error {
  readonly errors: readonly unknown[];

  constructor(message: string, errors: readonly unknown[]) {
    super(message);
    this.name = "FarmRuntimeShutdownError";
    this.errors = errors;
  }
}

export interface PluginRequestContext {
  set: (
    target: FarmRequest | Request,
    key: string,
    value: any,
    options?: { exposeToPage?: boolean },
  ) => void;
  get: <T = any>(target: FarmRequest | Request, key: string) => T | undefined;
  has: (target: FarmRequest | Request, key: string) => boolean;
  delete: (target: FarmRequest | Request, key: string) => boolean;
  clear: (target: FarmRequest | Request) => void;
  getAll: (target: FarmRequest | Request, options?: { exposedOnly?: boolean }) => Map<string, any>;
}

export interface FarmRequestStore {
  set(key: string, value: unknown, options?: { exposeToPage?: boolean }): void;
  get<T = unknown>(key: string): T | undefined;
  has(key: string): boolean;
  delete(key: string): boolean;
  clear(): void;
  snapshot(options?: { exposedOnly?: boolean }): Map<string, unknown>;
}

export interface FarmPluginContext<TIntegrationInstance = unknown> {
  config: FarmConfig;
  viteServer?: ViteDevServer;
  isDev: boolean;
  isProd: boolean;
  /** The owning integration when this plugin is contributed through `integration.plugins`. */
  readonly integration?: Readonly<FarmPluginIntegrationContext<TIntegrationInstance>>;
  /** Register resource cleanup that must run when the application runtime closes. */
  lifecycle: FarmPluginLifecycle;
  /** @deprecated Use `ctx.req` inside request hooks. */
  requestContext: PluginRequestContext;
}

type FarmPluginHookContext<
  TContext,
  TIntegrationInstance,
  TIntegrationBound extends boolean,
> = TIntegrationBound extends true
  ? Omit<TContext, "integration"> & {
      /** The owning integration bound by `definePlugin.forIntegration<T>()`. */
      readonly integration: Readonly<FarmPluginIntegrationContext<TIntegrationInstance>>;
    }
  : TContext;

export interface FarmPluginLifecycle {
  /**
   * Register a database, storage, queue, or other resource disposer.
   * Disposers run once in reverse registration order after plugin shutdown hooks.
   */
  onShutdown(dispose: () => void | Promise<void>): () => void;
}

export interface FarmRequestPluginContext<
  TIntegrationInstance = unknown,
> extends FarmPluginContext<TIntegrationInstance> {
  /** Request-scoped values for the current hook invocation. */
  readonly req: FarmRequestStore;
}

export interface RouteDiscoveredPayload {
  kind: "page" | "layout";
  pattern: string;
  modulePath: string;
}

export interface RoutesGeneratedPayload {
  routes: RouteDiscoveredPayload[];
  pageCount: number;
  layoutCount: number;
}

export interface MiddlewareDiscoveredPayload {
  path: string;
  filePath: string;
  handlerCount: number;
}

export interface APIRouteDiscoveredPayload {
  path: string;
  filePath: string;
  methods: string[];
}

export interface RouteMatchPayload {
  pathname: string;
  method?: string;
}

export interface RouteMatchResultPayload {
  pathname: string;
  matched: boolean;
  routePattern: string | null;
  params: Record<string, string>;
  layoutPatterns: string[];
}

export interface RenderLifecyclePayload {
  pathname: string;
  method: string;
  routePattern: string | null;
  params: Record<string, string>;
}

export interface APIHandlerLifecyclePayload {
  pathname: string;
  method: string;
  routePath?: string;
}

export interface ErrorLifecyclePayload {
  phase: string;
  error: unknown;
  meta?: Record<string, unknown>;
}

export interface HMRUpdatePayload {
  file: string;
  modules: string[];
}

export interface BundleLifecyclePayload {
  root: string;
  preset: string;
  universal: boolean;
  distDir: string;
  outputDir?: string;
}

export interface BundleResultPayload extends BundleLifecyclePayload {
  success: boolean;
}

export interface NitroBuildLifecyclePayload {
  root: string;
  preset: string;
  distDir: string;
  outputDir: string;
  /**
   * Where Nitro wrote the server bundle for this preset, such as `<outputDir>/server` for
   * `node-server` or `<outputDir>/functions/__nitro.func` for Vercel. Files a plugin adds here
   * ship with the server.
   */
  serverDir: string;
}

export interface ShutdownPayload {
  reason: string;
}

export type FarmPluginRuntimeKind =
  | "request"
  | "endpoint"
  | "page"
  | "api"
  | "action"
  | "integration"
  | "docs"
  | "asset"
  | (string & {});

export interface FarmPluginRouteRuntimePayload {
  pathname: string;
  pattern?: string | null;
  params?: Record<string, string>;
}

export interface FarmPluginSetupContext<
  TIntegrationInstance = unknown,
> extends FarmPluginContext<TIntegrationInstance> {
  env: ResolvedFarmEnv;
}

export interface FarmPluginStateContext<
  TState = unknown,
  TIntegrationInstance = unknown,
> extends FarmPluginContext<TIntegrationInstance> {
  state: TState;
}

export interface FarmPluginRuntimeBaseEvent<
  TState = unknown,
  TIntegrationInstance = unknown,
> extends FarmPluginStateContext<TState, TIntegrationInstance> {
  request: Request;
  /** Request-scoped values shared by plugin hooks. */
  req: FarmRequestStore;
  kind: FarmPluginRuntimeKind;
  route?: FarmPluginRouteRuntimePayload;
  signal: AbortSignal;
  waitUntil(promise: Promise<unknown>): void;
}

export type FarmPluginRuntimeContextEvent<
  TState = unknown,
  TIntegrationInstance = unknown,
> = FarmPluginRuntimeBaseEvent<TState, TIntegrationInstance>;

export interface FarmPluginRuntimeEndpointEvent<
  TState = unknown,
  TIntegrationInstance = unknown,
> extends FarmPluginRuntimeBaseEvent<TState, TIntegrationInstance> {
  /** Normalized application-relative path registered by the endpoint. */
  path: string;
}

export interface FarmPluginRuntimeEndpoint<
  TState = unknown,
  TIntegrationInstance = unknown,
  TIntegrationBound extends boolean = false,
> {
  /** Exact application-relative pathname, before Farm's configured basePath. */
  path: string;
  handler(
    event: FarmPluginRuntimeEventFor<
      FarmPluginRuntimeEndpointEvent<TState, TIntegrationInstance>,
      TIntegrationInstance,
      TIntegrationBound
    >,
  ): MaybePromise<Response>;
}

export interface FarmPluginRuntimeBeforeEvent<
  TState = unknown,
  TRequestContext extends object = Record<string, unknown>,
  TIntegrationInstance = unknown,
> extends FarmPluginRuntimeBaseEvent<TState, TIntegrationInstance> {
  ctx: Readonly<TRequestContext>;
}

export interface FarmPluginRuntimeAfterEvent<
  TState = unknown,
  TRequestContext extends object = Record<string, unknown>,
  TIntegrationInstance = unknown,
> extends FarmPluginRuntimeBeforeEvent<TState, TRequestContext, TIntegrationInstance> {
  response: Response;
  durationMs: number;
}

export interface FarmPluginRuntimeErrorEvent<
  TState = unknown,
  TRequestContext extends object = Record<string, unknown>,
  TIntegrationInstance = unknown,
> extends FarmPluginRuntimeBeforeEvent<TState, TRequestContext, TIntegrationInstance> {
  error: unknown;
  durationMs: number;
}

export type FarmPluginRuntimeStartEvent<
  TState = unknown,
  TIntegrationInstance = unknown,
> = FarmPluginStateContext<TState, TIntegrationInstance>;

export interface FarmPluginRuntimeCloseEvent<TState = unknown, TIntegrationInstance = unknown>
  extends FarmPluginStateContext<TState, TIntegrationInstance>, ShutdownPayload {}

type FarmPluginContextFor<
  TIntegrationInstance,
  TIntegrationBound extends boolean,
> = FarmPluginHookContext<
  FarmPluginContext<TIntegrationInstance>,
  TIntegrationInstance,
  TIntegrationBound
>;

type FarmRequestPluginContextFor<
  TIntegrationInstance,
  TIntegrationBound extends boolean,
> = FarmPluginHookContext<
  FarmRequestPluginContext<TIntegrationInstance>,
  TIntegrationInstance,
  TIntegrationBound
>;

type FarmPluginSetupContextFor<
  TIntegrationInstance,
  TIntegrationBound extends boolean,
> = FarmPluginHookContext<
  FarmPluginSetupContext<TIntegrationInstance>,
  TIntegrationInstance,
  TIntegrationBound
>;

type FarmPluginStateContextFor<
  TState,
  TIntegrationInstance,
  TIntegrationBound extends boolean,
> = FarmPluginHookContext<
  FarmPluginStateContext<TState, TIntegrationInstance>,
  TIntegrationInstance,
  TIntegrationBound
>;

type FarmPluginRuntimeEventFor<
  TEvent,
  TIntegrationInstance,
  TIntegrationBound extends boolean,
> = FarmPluginHookContext<TEvent, TIntegrationInstance, TIntegrationBound>;

export interface FarmPluginRuntimeHooks<
  TState = unknown,
  TRequestContext extends object = Record<string, unknown>,
  TIntegrationInstance = unknown,
  TIntegrationBound extends boolean = false,
> {
  /** Exact request endpoints owned by this plugin. */
  endpoints?: readonly FarmPluginRuntimeEndpoint<TState, TIntegrationInstance, TIntegrationBound>[];
  /**
   * Whether a response `before` lets through may be stored by a shared cache (a CDN). `before`
   * runs for every request and may be a guard, so by default (`"private"`) Farm sends those
   * responses with `Cache-Control: private, no-store`. Set `"public"` when `before` never
   * decides who may read a response, as for logging or analytics.
   */
  cache?: "private" | "public";
  start?(
    event: FarmPluginRuntimeEventFor<
      FarmPluginRuntimeStartEvent<TState, TIntegrationInstance>,
      TIntegrationInstance,
      TIntegrationBound
    >,
  ): MaybePromise<void>;
  context?(
    event: FarmPluginRuntimeEventFor<
      FarmPluginRuntimeContextEvent<TState, TIntegrationInstance>,
      TIntegrationInstance,
      TIntegrationBound
    >,
  ): MaybePromise<TRequestContext>;
  before?(
    event: FarmPluginRuntimeEventFor<
      FarmPluginRuntimeBeforeEvent<TState, TRequestContext, TIntegrationInstance>,
      TIntegrationInstance,
      TIntegrationBound
    >,
  ): MaybePromise<Request | Response | void>;
  after?(
    event: FarmPluginRuntimeEventFor<
      FarmPluginRuntimeAfterEvent<TState, TRequestContext, TIntegrationInstance>,
      TIntegrationInstance,
      TIntegrationBound
    >,
  ): MaybePromise<Response | void>;
  error?(
    event: FarmPluginRuntimeEventFor<
      FarmPluginRuntimeErrorEvent<TState, TRequestContext, TIntegrationInstance>,
      TIntegrationInstance,
      TIntegrationBound
    >,
  ): MaybePromise<void>;
  close?(
    event: FarmPluginRuntimeEventFor<
      FarmPluginRuntimeCloseEvent<TState, TIntegrationInstance>,
      TIntegrationInstance,
      TIntegrationBound
    >,
  ): MaybePromise<void>;
}

export interface FarmPluginRuntimeRequestOptions {
  kind?: FarmPluginRuntimeKind;
  route?: FarmPluginRouteRuntimePayload;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface FarmPluginRuntimeRequestScope {
  /**
   * Runs `runtime.error` for a failure the handler answers itself, such as an API route that
   * threw and became a 500. `runtime.after` still runs on the response the handler returns.
   */
  reportError(error: unknown): Promise<void>;
}

export type FarmPluginRuntimeRequestHandler = (
  request: Request,
  scope: FarmPluginRuntimeRequestScope,
) => MaybePromise<Response>;

export interface FarmPluginRuntimeSession {
  request: Request;
  response?: Response;
  ctx: Readonly<Record<string, unknown>>;
  startedAt: number;
  options: FarmPluginRuntimeRequestOptions;
  waitUntil(promise: Promise<unknown>): void;
}

export type FarmPluginDiscoveredRoute =
  | RouteDiscoveredPayload
  | ({ kind: "middleware" } & MiddlewareDiscoveredPayload)
  | ({ kind: "api" } & APIRouteDiscoveredPayload);

export interface FarmPluginRouterHooks<
  TState = unknown,
  TIntegrationInstance = unknown,
  TIntegrationBound extends boolean = false,
> {
  discovered?(
    route: FarmPluginDiscoveredRoute,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
  generated?(
    routes: RoutesGeneratedPayload,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
  before?(
    route: RouteMatchPayload,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
  after?(
    result: RouteMatchResultPayload,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
}

export interface FarmPluginRenderHooks<
  TState = unknown,
  TIntegrationInstance = unknown,
  TIntegrationBound extends boolean = false,
> {
  /**
   * Runs for every page request, before Farm resolves it: a request a page route matches, or a
   * GET or HEAD request that no API route, integration route, docs page, or app metadata route
   * (such as `sitemap.ts` or a metadata image) answers. That includes a config redirect, a
   * route-file `redirect()`, a config rewrite (once, for the URL as requested), the generated
   * `llms.txt`, `sitemap.xml` and `robots.txt`, a Markdown mirror, and the not-found page, so the
   * response may not be a rendered page. `render.routePattern` is `null` when no page route
   * matches the URL. It describes the requested URL even when `runtime.before` returned a
   * replacement `Request`, which Farm routes and renders. It does not run when a
   * `runtime.before` hook answered the request.
   */
  before?(
    render: RenderLifecyclePayload,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
  /**
   * Whether these hooks do the same for every request of a page, whoever sends it. By default the
   * server renders each page per request, so that they run each time. With `true`, a static page
   * stays a file: the hooks run once, while the build renders it. Set it when they use nothing but
   * the page's own URL and HTML.
   */
  static?: boolean;
  /** Transforms the HTML document a page request answers with; see `before`. */
  html?(
    html: string,
    render: RenderLifecyclePayload,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<string | void>;
}

export interface FarmPluginBuildHooks<
  TState = unknown,
  TIntegrationInstance = unknown,
  TIntegrationBound extends boolean = false,
> {
  before?(
    bundle: BundleLifecyclePayload,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
  configure?(
    buildConfig: any,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<any>;
  after?(
    result: BundleResultPayload,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
}

export interface FarmPluginDevHooks<
  TState = unknown,
  TIntegrationInstance = unknown,
  TIntegrationBound extends boolean = false,
> {
  server?(
    viteServer: ViteDevServer,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
  update?(
    update: HMRUpdatePayload,
    context: FarmPluginStateContextFor<TState, TIntegrationInstance, TIntegrationBound>,
  ): MaybePromise<void>;
}

export interface FarmPluginClientConfig<
  TState = unknown,
  TPublic = undefined,
> extends FarmClientPlugin<TState, TPublic> {
  /** Explicitly public, JSON-safe data embedded in the browser bundle. */
  public?: TPublic;
}

export interface FarmPlugin<
  TState = any,
  TRequestContext extends object = Record<string, unknown>,
  TClientState = any,
  TClientPublic = any,
  TIntegrationInstance = unknown,
  TIntegrationBound extends boolean = false,
  TRoutes extends PluginRoutes = PluginRoutes,
> {
  name: string;
  version?: string;
  enforce?: "pre" | "post";
  /** Declarative API routes, mounted through the normal dev and production API pipeline. */
  routes?: PluginRoutesFactory<TRoutes>;

  /** Transform Farm config before the development or production pipeline is created. */
  configure?: (
    config: FarmConfig,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => MaybePromise<FarmConfig | void>;
  /** Initialize private plugin state once for this plugin manager. */
  setup?: (
    context: FarmPluginSetupContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => MaybePromise<TState>;

  runtime?: FarmPluginRuntimeHooks<
    TState,
    TRequestContext,
    TIntegrationInstance,
    TIntegrationBound
  >;
  router?: FarmPluginRouterHooks<TState, TIntegrationInstance, TIntegrationBound>;
  render?: FarmPluginRenderHooks<TState, TIntegrationInstance, TIntegrationBound>;
  build?: FarmPluginBuildHooks<TState, TIntegrationInstance, TIntegrationBound>;
  dev?: FarmPluginDevHooks<TState, TIntegrationInstance, TIntegrationBound>;
  /** Optional browser lifecycle for this logical plugin. */
  client?: FarmPluginClientConfig<TClientState, TClientPublic>;
  /**
   * Tables this plugin stores data in. Farm creates them with
   * `farm <name> migrate` (the part of the plugin name after its last `:` or
   * `/`), includes them in `farm generate` and `farm schema check`, and
   * reaches them through the app's `storage.client`. Mark tables the plugin
   * only reads, such as the app's `user`, with `external: true`.
   */
  schema?: FarmSchema;
  /** Where the `schema` tables live, when not in the app's `storage.client`. */
  database?: FarmPluginDatabase;
  /**
   * Plugins this one needs, by name (`farm:teams` or `teams`) or integration
   * key. The config fails to load when one is missing or they form a cycle,
   * and migrations run dependencies first.
   */
  dependsOn?: readonly string[];
  /**
   * Ordered steps for what a release changes in its tables that Farm will not
   * infer, such as a renamed column. Each runs once per database, through
   * `farm <name> migrate`. Additions need no step.
   */
  migrations?: readonly FarmSchemaMigrationStep[];

  /** @internal Carries the expected integration instance type without runtime data. */
  readonly [FARM_PLUGIN_INTEGRATION_INSTANCE]?: (instance: TIntegrationInstance) => void;
  /** @internal Prevents integration-bound plugins from being registered globally. */
  readonly [FARM_PLUGIN_INTEGRATION_BOUND]?: TIntegrationBound;

  /** @deprecated Use `setup` instead. */
  init?: (
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `runtime.start` instead. */
  ready?: (
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `dev.server` instead. */
  devServerCreated?: (
    viteServer: ViteDevServer,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;

  /** @deprecated Use `configure` instead. */
  config?: (
    config: FarmConfig,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => FarmConfig | Promise<FarmConfig>;
  configResolved?: (
    config: FarmConfig,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /**
   * @deprecated Only `farm dev` calls `buildStart`, once when the dev server starts, while
   * `build.before` runs only in `farm build`. Use `setup` for startup work both commands need,
   * or `dev.server` for dev-only work.
   */
  buildStart?: (
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /**
   * @deprecated Use `build.after` instead. Only `farm build` calls `buildEnd`, after the bundle
   * is written.
   */
  buildEnd?: (
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;

  /** @deprecated Use `router.discovered` instead. */
  routeDiscovered?: (
    route: RouteDiscoveredPayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `router.generated` instead. */
  routesGenerated?: (
    routes: RoutesGeneratedPayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `router.discovered` instead. */
  middlewareDiscovered?: (
    middleware: MiddlewareDiscoveredPayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `router.discovered` instead. */
  apiRouteDiscovered?: (
    route: APIRouteDiscoveredPayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `router.before` instead. */
  beforeRouteMatch?: (
    route: RouteMatchPayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `router.after` instead. */
  afterRouteMatch?: (
    result: RouteMatchResultPayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `render.before` instead. */
  beforeRender?: (
    render: RenderLifecyclePayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `render.html` instead. */
  afterRender?: (
    html: string,
    render: RenderLifecyclePayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => string | Promise<string> | void | Promise<void>;
  /**
   * @deprecated Use `runtime.before` instead. Only `farm dev` calls this hook; the production
   * server never does.
   */
  beforeApiHandler?: (
    request: Request,
    api: APIHandlerLifecyclePayload,
    context: FarmRequestPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => Request | Promise<Request> | void | Promise<void>;
  /**
   * @deprecated Use `runtime.after` instead. Only `farm dev` calls this hook; the production
   * server never does.
   */
  afterApiHandler?: (
    response: Response,
    api: APIHandlerLifecyclePayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => Response | Promise<Response> | void | Promise<void>;
  onError?: (
    error: ErrorLifecyclePayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `dev.update` instead. */
  hmrUpdate?: (
    update: HMRUpdatePayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `build.before` instead. */
  beforeBundle?: (
    bundle: BundleLifecyclePayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `build.after` instead. */
  afterBundle?: (
    result: BundleResultPayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `build.configure` instead. */
  beforeNitroBuild?: (
    nitroConfig: any,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => any | Promise<any>;
  afterNitroBuild?: (
    payload: NitroBuildLifecyclePayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /** @deprecated Use `runtime.close` instead. */
  shutdown?: (
    payload: ShutdownPayload,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;

  /**
   * @deprecated Use the Web Request based `runtime.before` hook instead. Only `farm dev` calls
   * this hook; the production server never does, on Node or any other target.
   */
  beforeRequest?: (
    req: FarmRequest,
    res: FarmResponse,
    context: FarmRequestPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;
  /**
   * @deprecated Use the Web Response based `runtime.after` hook instead. Only `farm dev` calls
   * this hook; the production server never does, on Node or any other target.
   */
  afterResponse?: (
    req: FarmRequest,
    res: FarmResponse,
    context: FarmRequestPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => void | Promise<void>;

  // Transform hooks
  /** @deprecated Use `render.html` instead. */
  transformHTML?: (
    html: string,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => string | Promise<string>;
  /**
   * @deprecated Farm.js never calls this hook, and a plugin in the top-level `plugins` config that
   * declares it logs a warning. Use `render.before` to read request metadata before a page renders,
   * or `render.html` to transform the rendered HTML. Neither replaces the page component.
   */
  transformPage?: (
    component: any,
    context: FarmPluginContextFor<TIntegrationInstance, TIntegrationBound>,
  ) => any | Promise<any>;
}

function getPluginEnforceRank({ enforce }: FarmPlugin) {
  return enforce === "pre" ? 0 : enforce === "post" ? 2 : 1;
}

export class PluginManager {
  private static readonly defaultGetSortedPlugins = PluginManager.prototype.getSortedPlugins;
  private plugins: FarmPlugin[] = [];
  private pluginOrder?: { plugins: FarmPlugin[]; ranks: number[] };
  private hookPresence = new Map<keyof FarmPlugin, boolean>();
  private runtimeHookPresence = new Map<"context" | "before" | "after" | "error", boolean>();
  private runtimeEndpoints?: Array<{
    plugin: FarmPlugin;
    endpoint: FarmPluginRuntimeEndpoint;
    path: string;
  }>;
  private context: FarmPluginContext;
  private pluginStates = new Map<FarmPlugin, unknown>();
  private setupComplete = false;
  private initialized = false;
  private runtimeReady = false;
  private runtimeClosed = false;
  private runtimeStartPromise?: Promise<void>;
  private runtimeClosePromise?: Promise<void>;
  private runtimeShutdownHooksRunning = false;
  private runtimeDisposers: Array<() => void | Promise<void>> = [];
  private runtimeRequestContexts = new WeakMap<Request, Readonly<Record<string, unknown>>>();
  private failedRuntimeSessions = new WeakSet<FarmPluginRuntimeSession>();

  constructor(context: Omit<FarmPluginContext, "requestContext" | "lifecycle">) {
    this.context = {
      ...context,
      lifecycle: {
        onShutdown: (dispose) => {
          if (typeof dispose !== "function") {
            throw new TypeError("Farm lifecycle.onShutdown requires a cleanup function");
          }
          // Shutdown never waits for startup, because a plugin whose
          // runtime.start() hangs still has to be able to stop. Setup can
          // therefore finish after the runtime is already closed, and the only
          // way not to leak what it just opened is to release it now. This is
          // what the disposer would have done moments earlier.
          if (this.runtimeClosed) {
            void (async () => {
              try {
                await dispose();
              } catch (error) {
                console.error("Farm runtime cleanup registered after shutdown failed:", error);
              }
            })();
            return () => {};
          }

          this.runtimeDisposers.push(dispose);
          let registered = true;
          return () => {
            if (!registered) return;
            registered = false;
            const index = this.runtimeDisposers.indexOf(dispose);
            if (index >= 0) this.runtimeDisposers.splice(index, 1);
          };
        },
      },
      requestContext: {
        set(target, key, value, options) {
          setRequestContext(target as object, key, value, options);
        },
        get(target, key) {
          return getRequestContext(target as object, key);
        },
        has(target, key) {
          return hasRequestContext(target as object, key);
        },
        delete(target, key) {
          return deleteRequestContext(target as object, key);
        },
        clear(target) {
          clearRequestContext(target as object);
        },
        getAll(target, options) {
          return getRequestContextSnapshot(target as object, options);
        },
      },
    };
  }

  private createPluginHookContext(
    plugin: FarmPlugin,
    context: FarmPluginContext = this.context,
  ): FarmPluginContext {
    const integration = getFarmPluginIntegrationContext(plugin);
    return integration ? { ...context, integration } : context;
  }

  private createRequestHookContext(
    target: FarmRequest | Request,
    plugin: FarmPlugin,
  ): FarmRequestPluginContext {
    const requestContext = this.context.requestContext;

    return {
      ...this.createPluginHookContext(plugin),
      req: {
        set(key, value, options) {
          requestContext.set(target, key, value, options);
        },
        get(key) {
          return requestContext.get(target, key);
        },
        has(key) {
          return requestContext.has(target, key);
        },
        delete(key) {
          return requestContext.delete(target, key);
        },
        clear() {
          requestContext.clear(target);
        },
        snapshot(options) {
          return requestContext.getAll(target, options);
        },
      },
    };
  }

  private copyRequestStore(source: FarmRequest | Request, target: FarmRequest | Request): void {
    copyRequestContext(source, target);
  }

  private copyRuntimeRequestContext(source: Request, target: Request): void {
    const runtimeContext = this.runtimeRequestContexts.get(source);
    if (runtimeContext) {
      this.runtimeRequestContexts.set(target, runtimeContext);
    }
  }

  private createRuntimeBaseEvent(
    plugin: FarmPlugin,
    request: Request,
    options: FarmPluginRuntimeRequestOptions,
    waitUntil: (promise: Promise<unknown>) => void,
  ): FarmPluginRuntimeBaseEvent {
    return {
      ...this.createStateHookContext(plugin),
      request,
      req: this.createRequestHookContext(request, plugin).req,
      kind: options.kind ?? "request",
      route: options.route,
      signal: request.signal,
      waitUntil,
    };
  }

  private getRuntimeEndpoints(): Array<{
    plugin: FarmPlugin;
    endpoint: FarmPluginRuntimeEndpoint;
    path: string;
  }> {
    if (this.runtimeEndpoints) return this.runtimeEndpoints;

    const endpoints: Array<{
      plugin: FarmPlugin;
      endpoint: FarmPluginRuntimeEndpoint;
      path: string;
    }> = [];
    const owners = new Map<string, string>();

    for (const plugin of this.getPluginsForHooks()) {
      const configured = plugin.runtime?.endpoints;
      if (configured === undefined) continue;
      if (!Array.isArray(configured)) {
        throw new TypeError(`Farm plugin "${plugin.name}" runtime.endpoints must be an array`);
      }

      for (const endpoint of configured) {
        if (!endpoint || typeof endpoint !== "object") {
          throw new TypeError(
            `Farm plugin "${plugin.name}" runtime.endpoints must contain endpoint objects`,
          );
        }
        const path = normalizeFarmPluginRuntimeEndpointPath(
          endpoint.path,
          `Farm plugin "${plugin.name}" runtime endpoint`,
        );
        if (typeof endpoint.handler !== "function") {
          throw new TypeError(
            `Farm plugin "${plugin.name}" runtime endpoint ${path} requires a handler`,
          );
        }
        const owner = owners.get(path);
        if (owner) {
          throw new Error(
            `Farm plugin runtime endpoint ${path} from "${plugin.name}" conflicts with "${owner}"`,
          );
        }
        owners.set(path, plugin.name);
        endpoints.push({ plugin, endpoint, path });
      }
    }

    this.runtimeEndpoints = endpoints;
    return endpoints;
  }

  private matchRuntimeEndpoint(requestPathname: string) {
    const endpoints = this.getRuntimeEndpoints();
    if (endpoints.length === 0) return undefined;

    const basePath = normalizeFarmBasePath(this.context.config.basePath);
    if (basePath && requestPathname !== basePath && !requestPathname.startsWith(`${basePath}/`)) {
      return undefined;
    }
    const pathname = normalizeRuntimeEndpointRequestPath(
      stripFarmBasePath(requestPathname, basePath),
    );
    return endpoints.find((entry) => entry.path === pathname);
  }

  /** @internal Whether a plugin runtime endpoint answers this request path (with the base path). */
  _hasRuntimeEndpoint(requestPathname: string): boolean {
    return this.matchRuntimeEndpoint(requestPathname) !== undefined;
  }

  private async runRuntimeEndpoint(
    request: Request,
    options: FarmPluginRuntimeRequestOptions,
    waitUntil: (promise: Promise<unknown>) => void,
    onMatch: (options: FarmPluginRuntimeRequestOptions) => void,
  ): Promise<Response | undefined> {
    const requestPathname = new URL(request.url).pathname;
    const match = this.matchRuntimeEndpoint(requestPathname);
    if (!match) return undefined;

    const endpointOptions: FarmPluginRuntimeRequestOptions = {
      ...options,
      kind: "endpoint",
      route: {
        pathname: requestPathname,
        pattern: match.path,
        params: {},
      },
    };
    onMatch(endpointOptions);
    const response = await match.endpoint.handler({
      ...this.createRuntimeBaseEvent(match.plugin, request, endpointOptions, waitUntil),
      path: match.path,
    });
    if (!(response instanceof Response)) {
      throw new TypeError(
        `Farm plugin "${match.plugin.name}" runtime endpoint ${match.path} must return a Response`,
      );
    }
    return response;
  }

  private async createRuntimeRequestContext(
    request: Request,
    options: FarmPluginRuntimeRequestOptions,
    waitUntil: (promise: Promise<unknown>) => void,
  ): Promise<Readonly<Record<string, unknown>>> {
    const values: Record<string, unknown> = {};
    const owners = new Map<string, string>();

    for (const plugin of this.getPluginsForHooks()) {
      const createContext = plugin.runtime?.context;
      if (!createContext) continue;

      const result = await createContext(
        this.createRuntimeBaseEvent(plugin, request, options, waitUntil),
      );
      if (result === undefined) continue;
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw new TypeError(`Farm plugin "${plugin.name}" runtime.context must return an object`);
      }

      for (const [key, value] of Object.entries(result)) {
        const owner = owners.get(key);
        if (owner) {
          throw new Error(
            `Farm plugin context key "${key}" from "${plugin.name}" conflicts with "${owner}"`,
          );
        }
        owners.set(key, plugin.name);
        values[key] = value;
      }
    }

    const runtimeContext = Object.freeze(values);
    this.runtimeRequestContexts.set(request, runtimeContext);
    return runtimeContext;
  }

  private async runRuntimeErrorHooks(
    request: Request,
    error: unknown,
    ctx: Readonly<Record<string, unknown>>,
    durationMs: number,
    options: FarmPluginRuntimeRequestOptions,
    waitUntil: (promise: Promise<unknown>) => void,
  ): Promise<void> {
    for (const plugin of this.getPluginsForHooks()) {
      const onError = plugin.runtime?.error;
      if (!onError) continue;

      try {
        await onError({
          ...this.createRuntimeBaseEvent(plugin, request, options, waitUntil),
          ctx,
          error,
          durationMs,
        });
      } catch (hookError) {
        console.error(`Farm plugin "${plugin.name}" runtime.error failed:`, hookError);
      }
    }

    try {
      await this.runHookParallel("onError", {
        phase: "runtime",
        error,
        meta: {
          kind: options.kind ?? "request",
          pathname: new URL(request.url).pathname,
          durationMs,
        },
      });
    } catch (hookError) {
      console.error("Farm plugin onError hook failed:", hookError);
    }
  }

  private createStateHookContext(
    plugin: FarmPlugin,
    context: FarmPluginContext = this.context,
  ): FarmPluginStateContext {
    return {
      ...this.createPluginHookContext(plugin, context),
      state: this.pluginStates.get(plugin),
    };
  }

  private getPluginHooks(
    plugin: FarmPlugin,
    hookName: keyof FarmPlugin,
  ): Array<(...args: any[]) => any> {
    const hooks: Array<(...args: any[]) => any> = [];
    const legacyHook = plugin[hookName];
    if (typeof legacyHook === "function") {
      hooks.push(legacyHook);
    }

    const withState = (context: FarmPluginContext) => this.createStateHookContext(plugin, context);

    switch (hookName) {
      case "config":
        if (plugin.configure) {
          hooks.push((config: FarmConfig, context: FarmPluginContext) =>
            plugin.configure?.(config, context),
          );
        }
        break;
      case "ready":
        if (plugin.runtime?.start) {
          hooks.push((context: FarmPluginContext) => plugin.runtime?.start?.(withState(context)));
        }
        break;
      case "shutdown":
        if (plugin.runtime?.close) {
          hooks.push((payload: ShutdownPayload, context: FarmPluginContext) =>
            plugin.runtime?.close?.({
              ...withState(context),
              reason: payload.reason,
            }),
          );
        }
        break;
      case "routeDiscovered":
        if (plugin.router?.discovered) {
          hooks.push((route: RouteDiscoveredPayload, context: FarmPluginContext) =>
            plugin.router?.discovered?.(route, withState(context)),
          );
        }
        break;
      case "middlewareDiscovered":
        if (plugin.router?.discovered) {
          hooks.push((route: MiddlewareDiscoveredPayload, context: FarmPluginContext) =>
            plugin.router?.discovered?.({ kind: "middleware", ...route }, withState(context)),
          );
        }
        break;
      case "apiRouteDiscovered":
        if (plugin.router?.discovered) {
          hooks.push((route: APIRouteDiscoveredPayload, context: FarmPluginContext) =>
            plugin.router?.discovered?.({ kind: "api", ...route }, withState(context)),
          );
        }
        break;
      case "routesGenerated":
        if (plugin.router?.generated) {
          hooks.push((routes: RoutesGeneratedPayload, context: FarmPluginContext) =>
            plugin.router?.generated?.(routes, withState(context)),
          );
        }
        break;
      case "beforeRouteMatch":
        if (plugin.router?.before) {
          hooks.push((route: RouteMatchPayload, context: FarmPluginContext) =>
            plugin.router?.before?.(route, withState(context)),
          );
        }
        break;
      case "afterRouteMatch":
        if (plugin.router?.after) {
          hooks.push((result: RouteMatchResultPayload, context: FarmPluginContext) =>
            plugin.router?.after?.(result, withState(context)),
          );
        }
        break;
      case "beforeRender":
        if (plugin.render?.before) {
          hooks.push((render: RenderLifecyclePayload, context: FarmPluginContext) =>
            plugin.render?.before?.(render, withState(context)),
          );
        }
        break;
      case "afterRender":
        if (plugin.render?.html) {
          hooks.push((html: string, render: RenderLifecyclePayload, context: FarmPluginContext) =>
            plugin.render?.html?.(html, render, withState(context)),
          );
        }
        break;
      case "beforeBundle":
        if (plugin.build?.before) {
          hooks.push((bundle: BundleLifecyclePayload, context: FarmPluginContext) =>
            plugin.build?.before?.(bundle, withState(context)),
          );
        }
        break;
      case "beforeNitroBuild":
        if (plugin.build?.configure) {
          hooks.push((buildConfig: any, context: FarmPluginContext) =>
            plugin.build?.configure?.(buildConfig, withState(context)),
          );
        }
        break;
      case "afterBundle":
        if (plugin.build?.after) {
          hooks.push((result: BundleResultPayload, context: FarmPluginContext) =>
            plugin.build?.after?.(result, withState(context)),
          );
        }
        break;
      case "devServerCreated":
        if (plugin.dev?.server) {
          hooks.push((server: ViteDevServer, context: FarmPluginContext) =>
            plugin.dev?.server?.(server, withState(context)),
          );
        }
        break;
      case "hmrUpdate":
        if (plugin.dev?.update) {
          hooks.push((update: HMRUpdatePayload, context: FarmPluginContext) =>
            plugin.dev?.update?.(update, withState(context)),
          );
        }
        break;
    }

    return hooks;
  }

  private getHookContext(
    plugin: FarmPlugin,
    hookName: keyof FarmPlugin,
    args: any[],
  ): FarmPluginContext {
    if (
      hookName === "beforeRequest" ||
      hookName === "afterResponse" ||
      hookName === "beforeApiHandler"
    ) {
      const target = args[0];
      if (target && typeof target === "object") {
        return this.createRequestHookContext(target, plugin);
      }
    }

    return this.createPluginHookContext(plugin);
  }

  addPlugin(plugin: FarmPlugin) {
    this.plugins.push(plugin);
    this.pluginOrder = undefined;
    this.hookPresence.clear();
    this.runtimeHookPresence.clear();
    this.runtimeEndpoints = undefined;
  }

  addPlugins(plugins: FarmPlugin[]) {
    for (const plugin of plugins) {
      this.addPlugin(plugin);
    }
  }

  getPlugins(): FarmPlugin[] {
    return [...this.plugins];
  }

  /** @internal The value `plugin.setup` returned, for `createPluginTestHarness`. */
  getPluginState(plugin: FarmPlugin): unknown {
    return this.pluginStates.get(plugin);
  }

  getSortedPlugins(): FarmPlugin[] {
    return [...this.getCachedSortedPlugins()];
  }

  private getPluginsForHooks(): readonly FarmPlugin[] {
    const getSortedPlugins = this.getSortedPlugins;
    return getSortedPlugins === PluginManager.defaultGetSortedPlugins
      ? this.getCachedSortedPlugins()
      : getSortedPlugins.call(this);
  }

  private getCachedSortedPlugins(): readonly FarmPlugin[] {
    const cached = this.pluginOrder;
    if (
      cached &&
      this.plugins.every((plugin, index) => getPluginEnforceRank(plugin) === cached.ranks[index])
    ) {
      return cached.plugins;
    }

    const groups: FarmPlugin[][] = [[], [], []];
    const ranks: number[] = [];
    for (const plugin of this.plugins) {
      const rank = getPluginEnforceRank(plugin);
      groups[rank].push(plugin);
      ranks.push(rank);
    }
    const plugins = groups.flat();
    this.pluginOrder = { plugins, ranks };
    return plugins;
  }

  hasHook(hookName: keyof FarmPlugin): boolean {
    const cached = this.hookPresence.get(hookName);
    if (cached !== undefined) return cached;

    const present = this.plugins.some((plugin) => this.getPluginHooks(plugin, hookName).length > 0);
    this.hookPresence.set(hookName, present);
    return present;
  }

  hasRuntimeHook(hookName: "context" | "before" | "after" | "error"): boolean {
    const cached = this.runtimeHookPresence.get(hookName);
    if (cached !== undefined) return cached;

    const present = this.plugins.some((plugin) => typeof plugin.runtime?.[hookName] === "function");
    this.runtimeHookPresence.set(hookName, present);
    return present;
  }

  hasRuntimeRequestHooks(): boolean {
    return (
      this.getRuntimeEndpoints().length > 0 ||
      this.hasRuntimeHook("context") ||
      this.hasRuntimeHook("before") ||
      this.hasRuntimeHook("after") ||
      this.hasRuntimeHook("error")
    );
  }

  copyRequestContext(source: FarmRequest | Request, target: FarmRequest | Request): void {
    this.copyRequestStore(source, target);
    if (source instanceof Request && target instanceof Request) {
      this.copyRuntimeRequestContext(source, target);
    }
  }

  async setupPlugins(): Promise<void> {
    if (this.setupComplete) return;

    for (const plugin of this.getPluginsForHooks()) {
      if (!plugin.setup) continue;
      const state = await plugin.setup({
        ...this.createPluginHookContext(plugin),
        env: getResolvedEnv(),
      });
      this.pluginStates.set(plugin, state);
    }

    this.setupComplete = true;
  }

  async startRuntime(): Promise<void> {
    if (this.runtimeReady) return;
    if (this.runtimeStartPromise) return this.runtimeStartPromise;

    this.runtimeStartPromise = (async () => {
      // Validate endpoint ownership before setup can create resources or the
      // production server begins accepting requests.
      this.getRuntimeEndpoints();
      if (!this.initialized) {
        await this.runHookParallel("init");
      }
      await this.setupPlugins();
      if (!this.runtimeReady) {
        await this.runHookParallel("ready");
      }
    })();

    try {
      await this.runtimeStartPromise;
    } catch (error) {
      this.runtimeStartPromise = undefined;
      throw error;
    }
  }

  async closeRuntime(reason = "runtime-closed"): Promise<void> {
    if (this.runtimeClosePromise) return this.runtimeClosePromise;
    if (this.runtimeClosed) return;

    this.runtimeClosePromise = (async () => {
      const errors: unknown[] = [];
      this.runtimeShutdownHooksRunning = true;
      try {
        await this.runHookParallel("shutdown", { reason });
      } catch (error) {
        if (error instanceof FarmRuntimeShutdownError) errors.push(...error.errors);
        else errors.push(error);
      } finally {
        this.runtimeShutdownHooksRunning = false;
      }

      // Shutdown deliberately does not wait for startup: a plugin whose
      // runtime.start() never resolves still has to be able to stop. Setup can
      // therefore finish while disposal is already running, so keep draining
      // until nothing new is registered instead of splicing once and stranding
      // whatever arrived late.
      while (this.runtimeDisposers.length > 0) {
        const batch = this.runtimeDisposers.splice(0).reverse();
        for (const dispose of batch) {
          try {
            await dispose();
          } catch (error) {
            errors.push(error);
          }
        }
      }

      this.runtimeClosed = true;
      if (errors.length > 0) {
        throw new FarmRuntimeShutdownError("Farm runtime shutdown failed", errors);
      }
    })();
    return this.runtimeClosePromise;
  }

  private async runBeforeHooks(
    request: Request,
    options: FarmPluginRuntimeRequestOptions,
    waitUntil: (promise: Promise<unknown>) => void,
    ctx: Readonly<Record<string, unknown>>,
  ): Promise<{ request: Request; response?: Response }> {
    let activeRequest = request;
    for (const plugin of this.getPluginsForHooks()) {
      const before = plugin.runtime?.before;
      if (!before) continue;

      const result = await before({
        ...this.createRuntimeBaseEvent(plugin, activeRequest, options, waitUntil),
        ctx,
      });

      if (result instanceof Request) {
        this.copyRequestStore(activeRequest, result);
        this.copyRuntimeRequestContext(activeRequest, result);
        activeRequest = result;
        continue;
      }
      if (result instanceof Response) {
        return { request: activeRequest, response: result };
      }
      if (result !== undefined) {
        throw new TypeError(
          `Farm plugin "${plugin.name}" runtime.before must return a Request, Response, or undefined`,
        );
      }
    }
    return { request: activeRequest };
  }

  /**
   * Runs only `runtime.before` for a request Farm re-routed internally, such as
   * a configured rewrite, so guards also see the destination URL. The session
   * opened for `source` keeps its context; context and after hooks don't rerun.
   * `options` describe the destination; the session keeps the source's route.
   */
  async runRuntimeBeforeForRewrite(
    source: Request,
    request: Request,
    options: FarmPluginRuntimeRequestOptions = {},
  ): Promise<Request | Response> {
    if (!this.hasRuntimeHook("before")) return request;
    this.copyRequestContext(source, request);
    const waitUntil = options.waitUntil
      ? (promise: Promise<unknown>) => options.waitUntil?.(Promise.resolve(promise))
      : (promise: Promise<unknown>) => {
          void Promise.resolve(promise).catch(() => {});
        };
    const result = await this.runBeforeHooks(
      request,
      options,
      waitUntil,
      this.runtimeRequestContexts.get(request) ?? Object.freeze({}),
    );
    return result.response ?? result.request;
  }

  async beginRuntimeRequest(
    request: Request,
    options: FarmPluginRuntimeRequestOptions = {},
  ): Promise<FarmPluginRuntimeSession> {
    await this.startRuntime();

    const startedAt = Date.now();
    const waitUntil = options.waitUntil
      ? (promise: Promise<unknown>) => options.waitUntil?.(Promise.resolve(promise))
      : (promise: Promise<unknown>) => {
          void Promise.resolve(promise).catch(() => {});
        };
    let activeRequest = request;
    let activeOptions = options;
    let runtimeContext: Readonly<Record<string, unknown>> = Object.freeze({});

    try {
      const endpoint = await this.runRuntimeEndpoint(
        activeRequest,
        activeOptions,
        waitUntil,
        (nextOptions) => {
          activeOptions = nextOptions;
        },
      );
      if (endpoint) {
        return {
          request: activeRequest,
          response: endpoint,
          ctx: runtimeContext,
          startedAt,
          options: activeOptions,
          waitUntil,
        };
      }

      runtimeContext = await this.createRuntimeRequestContext(
        activeRequest,
        activeOptions,
        waitUntil,
      );

      const before = await this.runBeforeHooks(
        activeRequest,
        activeOptions,
        waitUntil,
        runtimeContext,
      );
      activeRequest = before.request;

      return {
        request: activeRequest,
        response: before.response,
        ctx: runtimeContext,
        startedAt,
        options: activeOptions,
        waitUntil,
      };
    } catch (error) {
      await this.runRuntimeErrorHooks(
        activeRequest,
        error,
        runtimeContext,
        Date.now() - startedAt,
        activeOptions,
        waitUntil,
      );
      throw error;
    }
  }

  async endRuntimeRequest(
    session: FarmPluginRuntimeSession,
    initialResponse: Response,
  ): Promise<Response> {
    let response = initialResponse;

    try {
      for (const plugin of this.getPluginsForHooks()) {
        const after = plugin.runtime?.after;
        if (!after) continue;

        const result = await after({
          ...this.createRuntimeBaseEvent(
            plugin,
            session.request,
            session.options,
            session.waitUntil,
          ),
          ctx: session.ctx,
          response,
          durationMs: Date.now() - session.startedAt,
        });
        if (result !== undefined) {
          if (!(result instanceof Response)) {
            throw new TypeError(
              `Farm plugin "${plugin.name}" runtime.after must return a Response or undefined`,
            );
          }
          response = result;
        }
      }

      return response;
    } catch (error) {
      await this.failRuntimeRequest(session, error);
      throw error;
    }
  }

  async failRuntimeRequest(session: FarmPluginRuntimeSession, error: unknown): Promise<void> {
    if (this.failedRuntimeSessions.has(session)) return;
    this.failedRuntimeSessions.add(session);
    await this.runRuntimeErrorHooks(
      session.request,
      error,
      session.ctx,
      Date.now() - session.startedAt,
      session.options,
      session.waitUntil,
    );
  }

  /**
   * @internal Reports an error the handler answered to `runtime.error` and `onError`, as the
   * runtime scope's `reportError` does, without failing the session: `after` still runs, and a
   * later throw in it is reported too.
   */
  async reportRuntimeRequestError(
    session: FarmPluginRuntimeSession,
    error: unknown,
  ): Promise<void> {
    await this.runRuntimeErrorHooks(
      session.request,
      error,
      session.ctx,
      Date.now() - session.startedAt,
      session.options,
      session.waitUntil,
    );
  }

  async runRuntimeRequest(
    request: Request,
    handler: FarmPluginRuntimeRequestHandler,
    options: FarmPluginRuntimeRequestOptions = {},
  ): Promise<Response> {
    return this.completeRuntimeRequest(await this.beginRuntimeRequest(request, options), handler);
  }

  /**
   * Finishes a session `beginRuntimeRequest` opened, as `runRuntimeRequest` does: the handler
   * answers unless `before` already did, then `after` runs. A server that has work between
   * `before` and the handler (the dev server runs app middleware there) splits the two.
   */
  async completeRuntimeRequest(
    session: FarmPluginRuntimeSession,
    handler: FarmPluginRuntimeRequestHandler,
  ): Promise<Response> {
    try {
      const response =
        session.response ??
        (await handler(session.request, {
          // Not a failed session: the handler answers, so `after` runs and a later throw in it
          // is still reported.
          reportError: (error) => this.reportRuntimeRequestError(session, error),
        }));
      if (!(response instanceof Response)) {
        throw new TypeError("Farm plugin runtime handlers must return a Response");
      }
      return await this.endRuntimeRequest(session, response);
    } catch (error) {
      await this.failRuntimeRequest(session, error);
      throw error;
    }
  }

  async runHook<K extends keyof FarmPlugin>(hookName: K, ...args: any[]): Promise<any> {
    const plugins = this.getPluginsForHooks();

    for (const plugin of plugins) {
      for (const hook of this.getPluginHooks(plugin, hookName)) {
        const hookContext = this.getHookContext(plugin, hookName, args);
        const result = await (hook as any).apply(plugin, [...args, hookContext]);
        if (result !== undefined) {
          return result;
        }
      }
    }
  }

  async runHookSerial<K extends keyof FarmPlugin>(
    hookName: K,
    initialValue: any,
    ...args: any[]
  ): Promise<any> {
    const plugins = this.getPluginsForHooks();
    let value = initialValue;

    for (const plugin of plugins) {
      for (const hook of this.getPluginHooks(plugin, hookName)) {
        const hookArgs = [value, ...args];
        const hookContext = this.getHookContext(plugin, hookName, hookArgs);
        const result = await (hook as any).apply(plugin, [...hookArgs, hookContext]);
        if (result !== undefined) {
          if (
            hookName === "beforeApiHandler" &&
            result !== value &&
            value &&
            result &&
            typeof value === "object" &&
            typeof result === "object"
          ) {
            this.copyRequestStore(value as FarmRequest | Request, result as FarmRequest | Request);
          }
          value = result;
        }
      }
    }

    return value;
  }

  async runHookParallel<K extends keyof FarmPlugin>(hookName: K, ...args: any[]): Promise<boolean> {
    return this.runHookParallelFiltered(hookName, () => true, ...args);
  }

  /** @internal Runs hooks for only the plugins selected by the runtime adapter. */
  async runHookParallelFiltered<K extends keyof FarmPlugin>(
    hookName: K,
    include: (plugin: FarmPlugin) => boolean,
    ...args: any[]
  ): Promise<boolean> {
    if (hookName === "shutdown" && !this.runtimeShutdownHooksRunning) {
      await this.closeRuntime(args[0]?.reason);
      return false;
    }

    const plugins = this.getPluginsForHooks().filter((plugin) => include(plugin));

    if (hookName === "onError") {
      // Reporters must not suppress each other or let cleanup race a pending
      // report. Keep invocation order/concurrency, then surface the first
      // observed reporter failure only after every started report has settled.
      const failures: unknown[] = [];
      const reports: Promise<void>[] = [];
      for (const plugin of plugins) {
        for (const hook of this.getPluginHooks(plugin, hookName)) {
          reports.push(
            (async () => {
              try {
                const hookContext = this.getHookContext(plugin, hookName, args);
                await hook.apply(plugin, [...args, hookContext]);
              } catch (error) {
                failures.push(error);
              }
            })(),
          );
        }
      }
      await Promise.all(reports);
      if (failures.length > 0) throw failures[0];
      return false;
    }

    // Run selected hooks sequentially for deterministic execution and short-circuiting.
    const sequentialHooks = new Set<keyof FarmPlugin>([
      "ready",
      "shutdown",
      "beforeRequest",
      "afterResponse",
      "beforeApiHandler",
      "afterApiHandler",
      "beforeRouteMatch",
      "afterRouteMatch",
      "beforeRender",
      "afterRender",
    ]);

    if (sequentialHooks.has(hookName)) {
      const shutdownErrors: unknown[] = [];
      for (const plugin of plugins) {
        for (const hook of this.getPluginHooks(plugin, hookName)) {
          // Check if response is already sent (only for beforeRequest)
          if (hookName === "beforeRequest") {
            const res = args[1];
            if (res && (res.writableEnded || res[FARM_NODE_RESPONSE_END_PENDING])) {
              return true;
            }
          }

          const hookContext = this.getHookContext(plugin, hookName, args);
          try {
            await (hook as any).apply(plugin, [...args, hookContext]);
          } catch (error) {
            if (hookName !== "shutdown") throw error;
            shutdownErrors.push(error);
          }

          // Check again after plugin execution (only for beforeRequest)
          if (hookName === "beforeRequest") {
            const res = args[1];
            if (res && res.writableEnded) {
              return true;
            }
          }
        }
      }
      if (hookName === "shutdown" && shutdownErrors.length > 0) {
        throw new FarmRuntimeShutdownError("Farm plugin shutdown hooks failed", shutdownErrors);
      }
    } else {
      // Run other hooks in parallel
      const promises: Promise<any>[] = [];
      try {
        for (const plugin of plugins) {
          for (const hook of this.getPluginHooks(plugin, hookName)) {
            const hookContext = this.getHookContext(plugin, hookName, args);
            promises.push((hook as any).apply(plugin, [...args, hookContext]));
          }
        }
      } catch (error) {
        // A synchronous failure skips the normal Promise.all below. Observe
        // already-started work without waiting for it or invoking later hooks.
        void Promise.all(promises).catch(() => {});
        throw error;
      }
      await Promise.all(promises);
    }

    if (hookName === "init") this.initialized = true;
    if (hookName === "ready") this.runtimeReady = true;

    return false;
  }

  updateContext(updates: Partial<FarmPluginContext>) {
    this.context = {
      ...this.context,
      ...updates,
      requestContext: this.context.requestContext,
    };
  }
}

type PluginOptionsSchemaInput = FarmPluginOptionsSchema<any, any>;

/** Parsed options, available to `setup` and `configure` when a plugin declares `options`. */
type WithPluginOptions<TContext, TSchema> = TSchema extends PluginOptionsSchemaInput
  ? TContext & { readonly options: InferPluginOptionsOutput<TSchema> }
  : TContext;

/**
 * A plugin's state. When it declares `options` and `setup` returns nothing (or
 * there is no `setup`), the parsed options are its state.
 */
type ResolvedPluginState<TState, TSchema> = TSchema extends PluginOptionsSchemaInput
  ? [TState] extends [undefined | void]
    ? InferPluginOptionsOutput<TSchema>
    : TState
  : TState;

/** What `definePlugin` accepts: a plugin, optionally with an `options` schema. */
export type FarmPluginDefinition<
  TState = undefined,
  TRequestContext extends object = Record<string, never>,
  TClientState = unknown,
  TClientPublic = undefined,
  TIntegrationInstance = unknown,
  TRoutes extends PluginRoutes = PluginRoutes,
  TSchema extends PluginOptionsSchemaInput | undefined = undefined,
> = Omit<
  FarmPlugin<
    ResolvedPluginState<TState, TSchema>,
    TRequestContext,
    TClientState,
    TClientPublic,
    TIntegrationInstance,
    false,
    TRoutes
  >,
  "configure" | "setup"
> & {
  /**
   * Describe the plugin's options with a Standard Schema (Zod, Valibot,
   * ArkType, ...). `definePlugin` then returns a factory: the app passes typed
   * options, invalid ones fail while the config loads, and the plugin receives
   * the parsed result in `setup` and `configure`, and as its state.
   */
  options?: TSchema;
  /** Transform Farm config before the development or production pipeline is created. */
  configure?: (
    config: FarmConfig,
    context: WithPluginOptions<FarmPluginContextFor<TIntegrationInstance, false>, TSchema>,
  ) => MaybePromise<FarmConfig | void>;
  /** Initialize private plugin state once for this plugin manager. */
  setup?: (
    context: WithPluginOptions<FarmPluginSetupContextFor<TIntegrationInstance, false>, TSchema>,
  ) => MaybePromise<TState>;
};

type DefinedPlugin<
  TState,
  TRequestContext extends object,
  TClientState,
  TClientPublic,
  TIntegrationInstance,
  TRoutes extends PluginRoutes,
  TSchema,
> = FarmPlugin<
  ResolvedPluginState<TState, TSchema>,
  TRequestContext,
  TClientState,
  TClientPublic,
  TIntegrationInstance,
  false,
  TRoutes
>;

/**
 * Define a plugin. Declaring `options` turns the result into a factory:
 *
 * ```ts
 * export const security = definePlugin({
 *   name: "acme:security",
 *   options: z.object({ frameAncestors: z.string().default("'none'") }),
 *   runtime: {
 *     after({ state, response }) {
 *       // state.frameAncestors: string
 *       return response;
 *     },
 *   },
 * });
 *
 * // farm.config.ts
 * plugins: [security({ frameAncestors: "'self'" })]
 * ```
 */
export function definePlugin<
  TState = undefined,
  TRequestContext extends object = Record<string, never>,
  TClientState = unknown,
  TClientPublic = undefined,
  TIntegrationInstance = unknown,
  const TRoutes extends PluginRoutes = PluginRoutes,
  TSchema extends PluginOptionsSchemaInput | undefined = undefined,
>(
  plugin: FarmPluginDefinition<
    TState,
    TRequestContext,
    TClientState,
    TClientPublic,
    TIntegrationInstance,
    TRoutes,
    TSchema
  >,
): TSchema extends PluginOptionsSchemaInput
  ? FarmPluginFactory<
      InferPluginOptionsInput<TSchema>,
      DefinedPlugin<
        TState,
        TRequestContext,
        TClientState,
        TClientPublic,
        TIntegrationInstance,
        TRoutes,
        TSchema
      >
    >
  : DefinedPlugin<
      TState,
      TRequestContext,
      TClientState,
      TClientPublic,
      TIntegrationInstance,
      TRoutes,
      TSchema
    > {
  // Only a schema turns the plugin into a factory. An untyped plugin that
  // already carries some other `options` value keeps working as before.
  if (!isPluginOptionsSchema(plugin.options)) return declarePluginSchema(plugin) as never;
  return createPluginFactory(
    plugin as FarmPluginDefinition<any, any, any, any, any, any, any>,
  ) as never;
}

function createPluginFactory(
  definition: FarmPluginDefinition<any, any, any, any, any, any, PluginOptionsSchemaInput>,
) {
  const { options: schema, configure, setup, ...plugin } = definition;
  return (input?: unknown): FarmPlugin => {
    const options = parsePluginOptions(schema!, input);
    // When setup returns nothing, the parsed options are the plugin's state.
    const resolveState = (state: unknown) => (state === undefined ? options : state);
    return declarePluginSchema({
      ...plugin,
      ...(configure
        ? {
            configure: (config: FarmConfig, context: FarmPluginContextFor<unknown, false>) =>
              configure(config, { ...context, options }),
          }
        : {}),
      setup(context: FarmPluginSetupContextFor<unknown, false>) {
        const state = setup?.({ ...context, options });
        return state instanceof Promise ? state.then(resolveState) : resolveState(state);
      },
    } as FarmPlugin);
  };
}

/** The database a plugin's `schema` tables live in, when not `storage.client`. */
export interface FarmPluginDatabase {
  /**
   * A pg, mysql2, or sqlite connection the app chose for this plugin, or a
   * function returning one. Left undefined, the app's `storage.client` is used,
   * so a plugin can forward an optional app setting as is.
   */
  client?: unknown;
  /** Only when the dialect cannot be detected from the connection. */
  dialect?: FarmSqlDialect;
}

/** The `farm <name> migrate` namespace for a plugin: `farm:teams` → `teams`. */
function pluginSchemaName(pluginName: string): string {
  const name = pluginShortName(pluginName);
  if (!/^[a-z0-9][a-z0-9_-]*$/iu.test(name)) {
    throw new Error(
      `Plugin "${pluginName}" declares a schema, so its name must end in a word made of letters, numbers, "-" or "_": that word becomes \`farm <name> migrate\`.`,
    );
  }
  return name;
}

/**
 * Record the tables a plugin's `schema` describes, so migrate, generate, and
 * check find them. Farm's own packages that record ownership themselves keep
 * their declaration.
 */
function declarePluginSchema<
  TPlugin extends {
    name: string;
    version?: string;
    schema?: FarmSchema;
    database?: FarmPluginDatabase;
    dependsOn?: readonly string[];
    migrations?: readonly FarmSchemaMigrationStep[];
  },
>(plugin: TPlugin): TPlugin {
  if (plugin.migrations && !plugin.schema) {
    throw new Error(
      `Plugin "${plugin.name}" sets \`migrations\` without a \`schema\`: its steps change the schema's tables.`,
    );
  }
  if (plugin.database && !plugin.schema) {
    throw new Error(
      `Plugin "${plugin.name}" sets \`database\` without a \`schema\`: it only says where the schema's tables live.`,
    );
  }
  if (!plugin.schema || readSchemaTables(plugin)) return plugin;
  const name = pluginSchemaName(plugin.name);
  // Fail while the config loads, not at the first migrate or query.
  const models = resolveSchemaModels(name, plugin.schema);
  collectSchemaExtensions(name, plugin.schema);
  validateSchemaSteps(name, plugin.schema, plugin.migrations);
  const database = plugin.database;
  return declareSchemaTables(plugin, {
    name,
    schema: plugin.schema,
    // Also listed by key, which tooling from before `external` existed reads.
    models: Object.keys(models).filter((key) => !models[key]!.external),
    ...(plugin.dependsOn ? { dependsOn: plugin.dependsOn.map(pluginShortName) } : {}),
    ...(plugin.version ? { version: plugin.version } : {}),
    ...(plugin.migrations?.length ? { migrations: plugin.migrations } : {}),
    dialect: database?.dialect,
    resolveClient: async (config) => {
      if (database?.client !== undefined && database.client !== null) {
        const client =
          typeof database.client === "function"
            ? await (database.client as () => unknown)()
            : database.client;
        if (client === undefined || client === null) {
          throw new Error(`The ${name} plugin's \`database.client\` returned no connection.`);
        }
        return client;
      }
      const { resolveIntegrationOrmRuntimeClient } = await import("./integration-orm");
      const client = await resolveIntegrationOrmRuntimeClient({ config: config as never });
      if (client === undefined || client === null) {
        throw new Error(
          `The ${name} plugin keeps its tables in the app's database: set \`storage.client\` in farm.config.`,
        );
      }
      return client;
    },
  });
}

export namespace definePlugin {
  /** Bind an integration instance type while preserving inference for plugin state and context. */
  export function forIntegration<TIntegrationInstance>() {
    return function defineBoundPlugin<
      TState = undefined,
      TRequestContext extends object = Record<string, never>,
      TClientState = unknown,
      TClientPublic = undefined,
    >(
      plugin: FarmPlugin<
        TState,
        TRequestContext,
        TClientState,
        TClientPublic,
        TIntegrationInstance,
        true
      >,
    ): FarmPlugin<
      TState,
      TRequestContext,
      TClientState,
      TClientPublic,
      TIntegrationInstance,
      true
    > {
      return declarePluginSchema(plugin);
    };
  }
}
