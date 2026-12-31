import type { FarmServerComponentsConfig } from "./server-components-mode";
import type { FarmSearchParams } from "./search-params";
import type { FarmRenderer } from "./renderer";
import type { IncomingMessage, ServerResponse } from "http";
import type { FarmAgentUserConfig } from "./agent-config";
import type { FarmStorageUserConfig } from "./storage/types";
import type { FarmSchemaConfig } from "./schema";
import type { FarmIntegrationsUserConfig } from "./integrations";
import type { FarmDocsResolvedConfig, FarmDocsUserConfig } from "./docs/types";
import type { FarmMarkdownResolvedConfig, FarmMarkdownUserConfig } from "./markdown";
import type { FarmMdxResolvedConfig, FarmMdxUserConfig } from "./app-markdown-config";
import type { FarmObservabilityUserConfig } from "./observability";
import type { FarmMiddlewareConfig } from "./middleware/types";
import type { FarmWorkflowsUserConfig } from "./workflows";
import type { FarmCronResolvedConfig, FarmCronUserConfig } from "./cron";
import type { FarmEnvConfig, ResolvedFarmEnv } from "./env";
import type { FarmRouteRules } from "./route-rules";
import type { FarmServerActionsConfig } from "./server-action-security";
import type { FarmServerConfig } from "./server-http";
import type { FarmLayerEntry, ResolvedFarmLayer } from "./layers";
import type { FarmRouteMaxDuration, FarmRouteRegions, FarmRouteRuntime } from "./route-runtime";
import type { FarmDevtoolsUserConfig } from "./devtools-config";
import type { FarmDevIndicatorsConfig } from "./dev-indicators";
import type { FarmImageConfig } from "./image-config";
import type { FarmPlugin } from "./plugin";
import type { FarmI18nUserConfig, ResolvedFarmI18nConfig } from "./i18n/types";
import type { FarmCacheUserConfig } from "./cache";
import type { FarmAuthUserConfig, ResolvedFarmAuthConfig } from "./auth-config";
import type { FarmPerformanceConfig } from "./preload";
import type { FarmLayoutFonts } from "./font";
import type { FarmSecurityConfig, ResolvedFarmSecurityConfig } from "./security";
import type { FarmThemeConfig, ResolvedFarmThemeConfig } from "./theme/types";
import type { FarmAPIConfig } from "./api/config";

declare global {
  namespace FarmJS {
    /** @internal Application route patterns registered by generated types. */
    interface RouteRegistry {}
  }
}

/** A renderer-neutral component accepted by Farm's file-system router. */
export type FarmComponentType<TProps = Record<string, unknown>> =
  | ((props: TProps) => any)
  | (new (props: TProps) => any);

/** All generated route module patterns for the current application. */
export type AppRoutePattern = FarmJS.RouteRegistry extends {
  pattern: infer TPattern extends string;
}
  ? TPattern
  : string;

type FarmRoutePropsDefault = never;

type FarmRoutePropsTarget = AppRoutePattern;

type StripPageRouteSuffix<TRoute extends string> = TRoute extends `${infer TPath}?${string}`
  ? StripPageRouteSuffix<TPath>
  : TRoute extends `${infer TPath}#${string}`
    ? StripPageRouteSuffix<TPath>
    : TRoute;

type SimplifyPageRouteParams<TValue> = { [TKey in keyof TValue]: TValue[TKey] } & {};

type PageRouteSegmentParams<TSegment extends string> = TSegment extends `[[...${infer TParam}]]`
  ? { [TKey in TParam]?: string }
  : TSegment extends `[...${infer TParam}]`
    ? { [TKey in TParam]: string }
    : TSegment extends `[${infer TParam}]`
      ? { [TKey in TParam]: string }
      : {};

type ExtractPageRouteParams<TRoute extends string> =
  TRoute extends `${infer TSegment}/${infer TRest}`
    ? PageRouteSegmentParams<TSegment> & ExtractPageRouteParams<TRest>
    : PageRouteSegmentParams<TRoute>;

/** Infer the decoded params received by a page from a route pattern. */
export type PageRouteParams<TRoute extends string> = string extends TRoute
  ? Record<string, string>
  : TRoute extends string
    ? SimplifyPageRouteParams<ExtractPageRouteParams<StripPageRouteSuffix<TRoute>>>
    : never;

type ResolvePageRouteParams<TRoute extends FarmRoutePropsTarget> = [TRoute] extends [never]
  ? Record<string, string>
  : TRoute extends string
    ? PageRouteParams<TRoute>
    : Record<string, string>;

/** A Nitro preset. The common ones are listed for editors; any name Nitro can resolve works. */
export type NitroPreset =
  | "node-server"
  | "vercel"
  | "cloudflare-pages"
  | "cloudflare-module"
  | "netlify"
  | "netlify-edge"
  | "bun"
  | "deno-server"
  | "deno-deploy"
  | "aws-lambda"
  | "aws-amplify"
  | "azure-swa"
  | "firebase-app-hosting"
  | "github-pages"
  | "gitlab-pages"
  | "zeabur"
  | "zerops"
  // Not `string`, which would swallow the names above.
  | (string & {});

export type FarmMigrationCommand =
  | string
  | {
      /** Shell command to run for this migration step. */
      command: string;
      /** Optional label printed by the CLI before running the command. */
      name?: string;
      /** Working directory for this command, relative to the project root unless absolute. */
      cwd?: string;
      /** Additional environment variables for this command. */
      env?: Record<string, string | undefined>;
      /** Skip this command without removing it from config. */
      skip?: boolean;
    };

export interface FarmMigrationsConfig {
  /** One-shot commands that create or update app/integration schemas. */
  commands?: FarmMigrationCommand[];
}

export type FarmMigrationsUserConfig = FarmMigrationsConfig | FarmMigrationCommand[];

export interface ResolvedFarmMigrationsConfig {
  commands: FarmMigrationCommand[];
}

export interface FarmContextFactoryInput {
  request: Request;
  rawRequest?: FarmRequest;
  params: Record<string, string>;
  search: Record<string, string | string[] | undefined>;
  path: string;
}

export type FarmContextFactory<TContext = unknown> = (
  input: FarmContextFactoryInput,
) => TContext | Promise<TContext>;

export interface FarmAppContext {}

export interface FarmConfig {
  root?: string;
  /** App source directory. @default "src" */
  srcDir?: string;
  extends?: readonly FarmLayerEntry[];
  /** Resolved layer graph. Populated by config resolution. */
  layers?: readonly ResolvedFarmLayer[];
  outDir?: string;
  basePath?: string;
  /** Generate and canonicalize non-root application page URLs with a trailing slash. */
  trailingSlash?: boolean;
  /**
   * Component renderer used for JSX compilation, SSR, and browser hydration.
   * React is used when omitted.
   *
   * Set `false` for a backend-only app: API routes, middleware, and server features with no
   * pages. Farm then builds no browser client, needs no React, and answers unmatched requests
   * with JSON instead of an HTML page.
   */
  renderer?: FarmRenderer | false;
  preset?: NitroPreset;
  deploy?: {
    target?: "vercel" | "cloudflare" | "netlify" | "node" | string;
    preset?: NitroPreset;
    outputDir?: string;
    output?: string;
    projectName?: string;
    vercel?: {
      outputDirectory?: string;
      buildCommand?: string;
      installCommand?: string;
      framework?: string | null;
    };
    cloudflare?: {
      outputDir?: string;
      projectName?: string;
    };
    netlify?: {
      outputDir?: string;
      site?: string;
    };
  };
  storage?: FarmStorageUserConfig;
  /** Rules for the tables plugins and integrations declare, such as which app tables they may add columns to. */
  schema?: FarmSchemaConfig;
  /** Shared application data, route, ISR, and PPR cache. */
  cache?: FarmCacheUserConfig;
  integrations?: FarmIntegrationsUserConfig;
  /** Farm-native authentication. `true` enables email/password auth. */
  auth?: FarmAuthUserConfig | ResolvedFarmAuthConfig;
  plugins?: FarmPlugin[];
  migrations?: FarmMigrationsUserConfig;
  /** Map portable cron schedules to ordinary GET API routes. */
  cron?: FarmCronUserConfig | FarmCronResolvedConfig | false;
  workflows?: FarmWorkflowsUserConfig | boolean;
  /** Public base URL and path used by Farm's browser API clients. */
  api?: FarmAPIConfig;
  env?: FarmEnvConfig<any, any> | ResolvedFarmEnv;
  middleware?: FarmMiddlewareConfig;
  routeRules?: FarmRouteRules;
  context?: FarmContextFactory<any>;
  /** Server ingress and trusted-proxy policy. */
  server?: FarmServerConfig;
  serverActions?: FarmServerActionsConfig;
  /** App-wide HTTP security policy. */
  security?: FarmSecurityConfig | ResolvedFarmSecurityConfig;
  /** Opt-in agent-readiness primitives (JSON-LD and related). Off by default. */
  agent?: FarmAgentUserConfig;
  images?: FarmImageConfig;
  /** Browser resource scheduling and preload budgets. */
  performance?: FarmPerformanceConfig;
  /** Built-in light, dark, and system color-mode runtime. */
  theme?: FarmThemeConfig | ResolvedFarmThemeConfig | false;
  i18n?: FarmI18nUserConfig | ResolvedFarmI18nConfig | false;
  /** Build identifier used to detect stale clients during rolling deployments. */
  deploymentId?: string;
  /** Optional project-relative module used for unmatched page routes. */
  notFound?: {
    component?: string;
  };
  /** Server-only application runtime values. */
  serverRuntimeConfig?: Record<string, unknown>;
  /** Serializable application values exposed to `src/client.ts`. */
  publicRuntimeConfig?: Record<string, unknown>;
  docs?: FarmDocsUserConfig | FarmDocsResolvedConfig;
  md?: FarmMarkdownUserConfig | FarmMarkdownResolvedConfig | boolean;
  mdx?: FarmMdxUserConfig | FarmMdxResolvedConfig;
  observability?: FarmObservabilityUserConfig;
  /** Farm product telemetry for deployed server runtimes. Set to false to disable. */
  telemetry?: boolean;
  /**
   * Request and MCP tool analytics for a Farm Infra project. On only when the server
   * environment sets `FARMJS_API_KEY` (plus `FARMJS_PROJECT_ID` for a key reaching several
   * projects). Each request is reported with its route template and the path it asked for,
   * never its query string. Set to false to never send them.
   */
  analytics?: boolean;
  /**
   * Development-only runtime inspector. Enabled by default during `farm dev`.
   *
   * @deprecated The built-in dashboard is deprecated. Install `@farm.js/devtools` and add
   * `devtools()` to `plugins` instead; it reuses this runtime and owns the maintained UI.
   * `devtools: false` and `shortcut` remain supported for the transition.
   */
  devtools?: FarmDevtoolsUserConfig;
  /** Development-only browser feedback for build and HMR activity. */
  devIndicators?: FarmDevIndicatorsConfig;
  /**
   * When true, Link href is not strictly typed (accepts any string).
   * Use when you want to skip route-type errors on Link or don't use generated route types.
   */
  suppressLintOnLink?: boolean;
  /**
   * Server components: pages and layouts render on the server only, and `"use client"` marks
   * what runs in the browser.
   *
   * - `{ mode: "islands" }`, or `true`: each client component hydrates on its own, as an island.
   *   React runs pages on Farm's own engine (RFC 0003). Another renderer needs
   *   `capabilities.islands`, and its islands hydrate through its `withIsland`.
   * - `{ mode: "rsc" }`: React's Flight pipeline from `@farm.js/plugin/rsc`. React only.
   *
   * @default false
   */
  serverComponents?: FarmServerComponentsConfig;
  experimental?: {
    /**
     * @deprecated Use the top-level `serverComponents`, which takes the same values. Setting both
     * to different engines is an error. https://farmjs.dev/docs/server-rendering/islands
     */
    serverComponents?: FarmServerComponentsConfig;
    serverActions?: boolean;
    /**
     * Enables Partial Prerendering (static-shell caching). Routes still opt in
     * individually with `export const ppr = true`, the Next-compatible
     * `export const experimental_ppr = true`, or a `"use ppr"` directive;
     * without this flag those declarations are inert and the route renders
     * fully dynamically.
     *
     * @experimental
     * @default false
     */
    ppr?: boolean;
    /**
     * Controls non-RSC hydration ownership for server modules that import
     * leaf `"use client"` components.
     *
     * - `"off"` keeps the current route-wide hydration boundary.
     * - `"analyze"` reports eligible boundaries without changing runtime behavior.
     * - `"enabled"` hydrates eligible client leaves independently and falls
     *   back to route-wide hydration for unsupported module graphs.
     *
     * This does not enable React Server Components. `"use client"` remains a
     * valid client-boundary declaration in normal SSR applications. On a renderer
     * besides React, turn islands on with `serverComponents: { mode: "islands" }`.
     *
     * @experimental
     * @default "off"
     */
    isolatedClientHydration?: FarmIsolatedClientHydrationMode;
    /**
     * Automatically optimize eligible server-only host-element subtrees with
     * the native Strata renderer. Unsupported trees keep normal React
     * rendering; no application boundary component is required.
     *
     * @experimental
     * @default false
     */
    optimizedBoundary?: boolean;
    /**
     * Packages whose named imports Farm rewrites to the modules their entry re-exports, on top of
     * Farm's default list (lucide-react, date-fns, lodash-es, the icon sets, ...), so a page loads
     * the icons it renders instead of the package's whole barrel. `false` turns the rewrite off.
     * Applies to production builds, and to `farm dev` on the RSC pipeline
     * (`serverComponents: { mode: "rsc" }`). In development, `false` also disables the server
     * rewrite of named imports from a workspace-linked `@farm.js/core`.
     *
     * @default []
     */
    optimizePackageImports?: string[] | false;
    /**
     * On Vercel, serve the not-found page as a file, with status 404, to a URL no route could
     * answer, as Next.js does, instead of invoking the server function for it. The build renders
     * the page once. Paths the server may answer still reach it: pages, metadata and API routes,
     * Farm's endpoints, and whatever middleware, redirects, rewrites, integrations, plugins and
     * the docs runtime may match. So do `.md` URLs and requests asking for Markdown.
     *
     * The build keeps sending every URL to the server, and logs why, when something may answer
     * any path: i18n, middleware or an integration's middleware without a path `matcher`, a
     * redirect or rewrite like `/:path*`, a server plugin that runs on every request, a docs
     * adapter that doesn't list its paths, or a not-found page that reads cookies, headers or its
     * `pathname`. It does nothing on other targets, with `renderer: false`, or in RSC mode.
     *
     * @experimental
     * @default false
     */
    staticNotFound?: boolean;
    /**
     * Prerender pages that set no rendering mode when their build-time render reads no request
     * state, as Next.js does. A page qualifies when it exports no `ssg`, `revalidate`,
     * `experimental_ppr`, rendering directive, or `dynamic` other than `"auto"`, lists its params
     * if it has dynamic segments, names no request API in its source, and no middleware,
     * redirect, rewrite, i18n, route context, server plugin, route rule or runtime control
     * applies to its path. The build then renders it once:
     *
     * - A render that reads headers or cookies (directly, or through an auth helper, the server
     *   `api` client or an integration client), answers an error status, throws, or gets
     *   middleware data keeps the page server-handled. The build logs why.
     * - Any other render is written as a file and served like a `force-static` page. Data the
     *   render fetched stays as built until the next deploy: export `revalidate` or
     *   `dynamic = "force-dynamic"` for a page that must stay fresh.
     *
     * `"analyze"` runs the same renders, writes no new files, and prints which pages would become
     * static. Development is unchanged. In RSC mode the option does nothing.
     *
     * @experimental
     * @default "off"
     */
    staticPages?: FarmStaticPagesMode;
  };
  /**
   * Vite config merged into Farm.js's own. Also accepts a function, which may be async and
   * receives Vite's `ConfigEnv`: `{ command: "build" | "serve", mode, isSsrBuild, isPreview }`.
   * `command` is `"build"` in `farm build` and `"serve"` in `farm dev`.
   */
  vite?: any;
}

export type FarmIsolatedClientHydrationMode = "off" | "analyze" | "enabled";

export type FarmStaticPagesMode = "off" | "analyze" | "enabled";

/**
 * Middleware data available in page components
 */
export interface MiddlewareProps {
  /**
   * Map containing all data set by middleware via ctx.data.set()
   *
   * @example
   * ```tsx
   * // In middleware.ts
   * ctx.data.set('user', { id: 1, name: 'John' });
   *
   * // In page.tsx
   * const user = props.middleware?.data.get('user');
   * ```
   */
  data: Map<string, any>;
}

/**
 * Plugin context data available in server page components.
 * Only values explicitly exposed by plugins are included.
 */
export interface PluginContextProps {
  data: Map<string, any>;
}

/**
 * Page component props
 *
 * @param params - Dynamic route parameters (e.g., { id: '123' } for /users/[id])
 * @param searchParams - URL search/query parameters
 * @param path - Current pathname
 * @param middleware - Data set by middleware.ts (optional, available if middleware exists)
 * @param context - Data explicitly exposed by plugins for this request (optional)
 */
export interface PageProps<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> {
  params: ResolvePageRouteParams<TRoute>;
  searchParams: FarmSearchParams;
  path: string;
  /**
   * Data from middleware.ts in the same directory or parent directories
   * Access data via props.middleware?.data.get('key')
   *
   * @example
   * ```tsx
   * export default function Page(props: PageProps) {
   *   const user = props.middleware?.data.get('user');
   *   const stats = props.middleware?.data.get('dashboardStats');
   *
   *   return <div>Welcome {user?.name}</div>;
   * }
   * ```
   */
  middleware?: MiddlewareProps;
  /**
   * Request-scoped plugin context values explicitly exposed by plugins.
   * Access data via props.context?.data.get('key').
   */
  context?: PluginContextProps;
}

export interface LoadingProps<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> {
  params: ResolvePageRouteParams<TRoute>;
  searchParams: FarmSearchParams;
  search?: Record<string, string | string[] | undefined>;
  path: string;
  middleware?: MiddlewareProps;
  context?: PluginContextProps;
}

export interface ErrorProps<
  TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault,
> extends LoadingProps<TRoute> {
  error: unknown;
  reset: () => void;
}

/**
 * Helper type to create typed page props with specific middleware data shape
 *
 * @example
 * ```tsx
 * interface MyMiddlewareData {
 *   user: { id: number; name: string };
 *   stats: { views: number };
 * }
 *
 * type MyPageProps = PagePropsWithMiddleware<MyMiddlewareData>;
 *
 * export default function Page(props: MyPageProps) {
 *   const user = props.middleware?.data.get('user');  // Fully typed!
 *   const stats = props.middleware?.data.get('stats');  // Fully typed!
 *
 *   return <div>Welcome {user?.name}</div>;
 * }
 * ```
 */
export type PagePropsWithMiddleware<
  T extends Record<string, any>,
  TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault,
> = PageProps<TRoute> & {
  middleware: {
    data: Map<keyof T, T[keyof T]>;
  };
};

export interface LayoutProps<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> {
  children: any;
  params: ResolvePageRouteParams<TRoute>;
}

/** Props passed to a route's `generateMetadata` function. */
export type MetadataProps<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> =
  PageProps<TRoute>;

/** Props passed to a layout's `generateMetadata` function. */
export interface LayoutMetadataProps<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> {
  params: ResolvePageRouteParams<TRoute>;
}

export type Page<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> = FarmComponentType<
  PageProps<TRoute>
>;
export type Layout<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> = FarmComponentType<
  LayoutProps<TRoute>
>;
export type Loading<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> =
  FarmComponentType<LoadingProps<TRoute>>;
export type ErrorBoundary<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> =
  FarmComponentType<ErrorProps<TRoute>>;
/**
 * Route module exports for pages
 *
 * SSR is the default - pages render on each request
 * SSG is opt-in via `export const ssg = true`, Next-compatible route
 * config exports, or a top-of-file rendering directive.
 *
 * @example SSR Page (default):
 * ```tsx
 * export default async function Page() {
 *   const data = await fetchData();
 *   return <div>{data.title}</div>;
 * }
 * ```
 *
 * @example SSG Page:
 * ```tsx
 * export const ssg = true;
 *
 * export default function AboutPage() {
 *   return <h1>About Us</h1>;
 * }
 * ```
 *
 * @example SSG with Revalidation (ISR):
 * ```tsx
 * export const ssg = true;
 * export const revalidate = 60; // Regenerate every 60 seconds
 *
 * export default async function ProductsPage() {
 *   const products = await fetchProducts();
 *   return <ProductList products={products} />;
 * }
 * ```
 *
 * @example Dynamic SSG Route:
 * ```tsx
 * export const ssg = true;
 *
 * export async function getStaticPaths() {
 *   const posts = await fetchPosts();
 *   return posts.map(post => ({ slug: post.slug }));
 * }
 *
 * export default async function BlogPost({ params }) {
 *   const post = await fetchPost(params.slug);
 *   return <article>{post.title}</article>;
 * }
 * ```
 *
 * @example Next-compatible Route Config:
 * ```tsx
 * export const dynamic = "force-static";
 * export const revalidate = 60;
 *
 * export default function DocsPage() {
 *   return <h1>Docs</h1>;
 * }
 * ```
 *
 * @example Directive Route Config:
 * ```tsx
 * "use ssg; 60";
 *
 * export default function DocsPage() {
 *   return <h1>Docs</h1>;
 * }
 * ```
 */
export interface RouteModule<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> {
  default?: Page<TRoute>;
  /** Execution runtime for this route. Layout values are inherited unless overridden. */
  runtime?: FarmRouteRuntime;
  /** Provider-specific execution regions, or "auto" to clear an inherited value. */
  regions?: FarmRouteRegions;
  /** Maximum execution time in seconds, or "auto" to use the provider default. */
  maxDuration?: FarmRouteMaxDuration;
  /**
   * Mark this page for Static Site Generation (SSG)
   * When true, the page will be pre-rendered at build time
   */
  ssg?: boolean;
  /**
   * Revalidate interval in seconds for Incremental Static Regeneration (ISR)
   * Only applicable when ssg = true
   */
  revalidate?: number | false;
  /**
   * Next.js-compatible rendering mode.
   * - force-static/error: pre-render at build time
   * - force-dynamic: render on each request
   */
  dynamic?: "auto" | "force-static" | "force-dynamic" | "error";
  /**
   * Opt into Partial Prerendering/static-shell caching for this route.
   * Compatible with Farm's `ppr` export and Next.js `experimental_ppr`.
   * Requires `experimental.ppr` in `farm.config.ts`; inert without it.
   */
  ppr?: boolean;
  experimental_ppr?: boolean;
  /**
   * Return all paths to pre-render for dynamic SSG routes
   * Required for dynamic routes (e.g., [slug]) when ssg = true
   */
  getStaticPaths?: GenerateStaticParams<TRoute>;
  /**
   * @deprecated Use getStaticPaths instead
   */
  generateStaticParams?: GenerateStaticParams<TRoute>;
  metadata?: Metadata & Record<string, any>;
  generateMetadata?: (props: MetadataProps<TRoute>) => Promise<Metadata> | Metadata;
  viewport?: Viewport;
  generateViewport?: (props: MetadataProps<TRoute>) => Promise<Viewport> | Viewport;
}

/** A value accepted for one static route parameter. */
export type StaticPathPrimitive = string | number | boolean;

/**
 * Parameters returned by `getStaticPaths` or `generateStaticParams`.
 * Arrays create individual URL segments for catch-all route parameters.
 */
export type StaticPathParams = Record<string, StaticPathPrimitive | readonly StaticPathPrimitive[]>;

type StaticRouteSegmentParams<TSegment extends string> = TSegment extends `[[...${infer TParam}]]`
  ? { [TKey in TParam]?: readonly StaticPathPrimitive[] }
  : TSegment extends `[...${infer TParam}]`
    ? { [TKey in TParam]: readonly StaticPathPrimitive[] }
    : TSegment extends `[${infer TParam}]`
      ? { [TKey in TParam]: StaticPathPrimitive }
      : {};

type ExtractStaticRouteParams<TRoute extends string> =
  TRoute extends `${infer TSegment}/${infer TRest}`
    ? StaticRouteSegmentParams<TSegment> & ExtractStaticRouteParams<TRest>
    : StaticRouteSegmentParams<TRoute>;

/** Infer the values accepted from `getStaticPaths` for a route pattern. */
export type StaticRouteParams<TRoute extends string> = string extends TRoute
  ? StaticPathParams
  : TRoute extends string
    ? SimplifyPageRouteParams<ExtractStaticRouteParams<StripPageRouteSuffix<TRoute>>>
    : never;

type ResolveStaticRouteParams<TRoute extends FarmRoutePropsTarget> = [TRoute] extends [never]
  ? StaticPathParams
  : TRoute extends string
    ? StaticRouteParams<TRoute>
    : StaticPathParams;

/** A route-aware `getStaticPaths` or `generateStaticParams` function. */
export type GenerateStaticParams<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> =
  () => Array<ResolveStaticRouteParams<TRoute>> | Promise<Array<ResolveStaticRouteParams<TRoute>>>;

export interface LayoutModule<TRoute extends FarmRoutePropsTarget = FarmRoutePropsDefault> {
  default: Layout<TRoute>;
  /** Semantic fonts inherited by framework-owned surfaces for this route. */
  fonts?: FarmLayoutFonts;
  runtime?: FarmRouteRuntime;
  regions?: FarmRouteRegions;
  maxDuration?: FarmRouteMaxDuration;
  metadata?: Metadata & Record<string, any>;
  generateMetadata?: (props: LayoutMetadataProps<TRoute>) => Promise<Metadata> | Metadata;
  viewport?: Viewport;
  generateViewport?: (props: LayoutMetadataProps<TRoute>) => Promise<Viewport> | Viewport;
}

/** A schema.org JSON-LD object, such as `{ "@context": "https://schema.org", "@type": "Article" }`. */
export type MetadataJsonLd = object;

/** A `theme-color` entry, optionally for one `prefers-color-scheme` media query. */
export interface ThemeColorDescriptor {
  color: string;
  media?: string;
}

/**
 * The `viewport` export of a layout or page, and the return value of `generateViewport()`, as in
 * Next.js. Layouts and the page merge from root to page over the default
 * `width=device-width, initial-scale=1`.
 */
export interface Viewport {
  width?: string | number;
  height?: string | number;
  initialScale?: number;
  minimumScale?: number;
  maximumScale?: number;
  userScalable?: boolean;
  viewportFit?: "auto" | "cover" | "contain";
  interactiveWidget?: "resizes-visual" | "resizes-content" | "overlays-content";
  themeColor?: string | ThemeColorDescriptor | ThemeColorDescriptor[];
  colorScheme?: string;
}

/** An `openGraph` or `twitter` image. */
export interface MetadataImage {
  url: string | URL;
  width?: number | string;
  height?: number | string;
  alt?: string;
  type?: string;
}

/** An `openGraph.videos` entry. */
export interface MetadataVideo {
  url: string | URL;
  secureUrl?: string | URL;
  width?: number | string;
  height?: number | string;
  type?: string;
}

/** An icon link. `media` picks one per color scheme: `"(prefers-color-scheme: dark)"`. */
export interface MetadataIcon {
  url: string | URL;
  /** For a list of icons and for `icons.other`, such as `"mask-icon"`. Default `"icon"`. */
  rel?: string;
  sizes?: string;
  type?: string;
  media?: string;
  /** For `rel: "mask-icon"`. */
  color?: string;
}

/** One value or a list, each a URL or an object that describes it. */
type MetadataUrls<T> = string | URL | T | Array<string | URL | T>;

export interface MetadataAuthor {
  name?: string;
  url?: string | URL;
}

export interface Metadata {
  metadataBase?: string | URL;
  /** `absolute` names a page exactly, past any parent `template` (as in Next.js). */
  title?: string | { default?: string; template?: string; absolute?: string };
  description?: string;
  keywords?: string | string[];
  /**
   * schema.org structured data rendered as `<script type="application/ld+json">`,
   * one per object. Layout entries come first, then the page's. Renders
   * alongside the site-level `agent.jsonLd`.
   */
  jsonLd?: MetadataJsonLd | MetadataJsonLd[];
  author?: string;
  authors?: MetadataAuthor | MetadataAuthor[];
  creator?: string;
  /** Site ownership tokens for search consoles, one `<meta>` per token. */
  verification?: {
    /** `google-site-verification` */
    google?: string | string[];
    /** `msvalidate.01` */
    bing?: string | string[];
    /** `yandex-verification` */
    yandex?: string | string[];
    /** Any other verification meta name, keyed by name. */
    other?: Record<string, string | string[]>;
  };
  publisher?: string;
  robots?: string | MetadataRobots;
  openGraph?: {
    title?: string;
    description?: string;
    url?: string | URL;
    siteName?: string;
    images?: MetadataUrls<MetadataImage>;
    image?: string;
    /**
     * `og:video` entries. Point `url` at the media file itself (an MP4, for
     * example) rather than a player page; relative URLs resolve against
     * `metadataBase` like `images`. A same-origin video also gets an X Player
     * Card that plays it in Farm's player page; see `twitter.players`.
     */
    videos?: MetadataUrls<MetadataVideo>;
    type?: string;
    locale?: string;
    /** `article:published_time`, rendered when `type` is `"article"`. */
    publishedTime?: string | Date;
    /** `article:modified_time`, rendered when `type` is `"article"`. */
    modifiedTime?: string | Date;
    /** `article:author` profile URLs or names, rendered when `type` is `"article"`. */
    authors?: string | string[];
    /** `article:section`, rendered when `type` is `"article"`. */
    section?: string;
    /** `article:tag`, rendered when `type` is `"article"`. */
    tags?: string | string[];
  };
  twitter?: {
    card?: "summary" | "summary_large_image" | "app" | "player";
    site?: string;
    creator?: string;
    title?: string;
    description?: string;
    images?: MetadataUrls<MetadataImage>;
    /**
     * Player Card entries, rendered as `twitter:player` tags. X plays a link's
     * video only through a Player Card and ignores `og:video`. When this is
     * unset and `card` is unset or `"player"`, Farm plays the first same-origin
     * `openGraph.videos` file in its own player page; `[]` turns that off.
     * Point `playerUrl` at an HTTPS page that X can load in an iframe, and
     * `width` and `height` at that iframe's size. `card` defaults to `"player"`
     * when a player is set; relative URLs resolve against `metadataBase`.
     */
    players?:
      | { playerUrl: string; streamUrl?: string; width: number; height: number }
      | Array<{ playerUrl: string; streamUrl?: string; width: number; height: number }>;
  };
  alternates?: {
    canonical?: string | URL;
    /** One URL per language tag, or a list to give each link a `title`. */
    languages?: Record<string, string | URL | Array<{ url: string | URL; title?: string }>>;
    /**
     * Alternate representations keyed by MIME type, such as an RSS feed.
     * `text/markdown` replaces the link Farm adds for a page's Markdown mirror.
     */
    types?: Record<string, string | URL | Array<{ url: string | URL; title?: string }>>;
  };
  /** One URL, a list of icons, or icons grouped by kind. */
  icons?:
    | string
    | URL
    | Array<string | URL | MetadataIcon>
    | {
        icon?: MetadataUrls<MetadataIcon>;
        shortcut?: MetadataUrls<MetadataIcon>;
        apple?: MetadataUrls<MetadataIcon>;
        /** Any other `rel`, such as `"mask-icon"`. */
        other?: MetadataIcon | MetadataIcon[];
      };
  manifest?: string | URL;
  /** Extra `<meta name content>` tags, keyed by name. An array renders one tag per value. */
  other?: Record<string, string | number | Array<string | number>>;
}

export interface FarmRequest extends IncomingMessage {
  params?: Record<string, string>;
  query?: Record<string, string | string[]>;
  body?: any;
  /** The browser asks for this URL's not-found page (navigation/not-found-request.ts). */
  __FARM_NOT_FOUND__?: boolean;
}

export interface FarmResponse extends ServerResponse {
  json: (data: any) => void;
  status: (code: number) => FarmResponse;
  redirect: (url: string, status?: number) => void;
}

export type ServerAction = (...args: any[]) => Promise<any>;

export interface RouteSegment {
  segment: string;
  isDynamic: boolean;
  isOptional: boolean;
  isCatchAll: boolean;
}

export interface ParsedRoute {
  segments: RouteSegment[];
  filePath: string;
  type: "page" | "layout" | "loading" | "error" | "not-found";
}

export interface BuildOptions {
  mode: "development" | "production";
  ssr: boolean;
  minify: boolean;
  sourcemap: boolean;
}

/**
 * Represents a page to be pre-rendered at build time (SSG)
 */
export interface SSGPage {
  /** The URL path for this page */
  urlPath: string;
  /** The file path to the page module */
  filePath: string;
  /** Route parameters for dynamic routes */
  params: Record<string, string>;
  /** Revalidation interval in seconds (ISR) */
  revalidate?: number;
}

/**
 * Result of SSG page collection
 */
export interface SSGCollectionResult {
  /** Pages to pre-render at build time */
  ssg: SSGPage[];
  /** Routes that will be server-rendered on each request */
  ssr: string[];
  /**
   * Pages among `ssr` that the build may prerender (experimental.staticPages, or a route rule),
   * one entry per URL.
   * Present only when the build asked for them.
   */
  staticCandidates?: SSGPage[];
}

/** Crawler directives for a robots `<meta>` tag. Unset fields are omitted. */
export interface MetadataRobotsDirectives {
  index?: boolean;
  follow?: boolean;
  noarchive?: boolean;
  nosnippet?: boolean;
  noimageindex?: boolean;
  /** Maximum text snippet length; `-1` means no limit and `0` means no snippet. */
  "max-snippet"?: number;
  "max-image-preview"?: "none" | "standard" | "large";
  /** Maximum video preview length in seconds; `-1` means no limit. */
  "max-video-preview"?: number;
  /** Date after which the page should drop out of results, for example an ISO 8601 date. */
  unavailable_after?: string;
}

export interface MetadataRobots extends MetadataRobotsDirectives {
  /** Directives for a separate `<meta name="googlebot">` tag. */
  googleBot?: string | MetadataRobotsDirectives;
}
