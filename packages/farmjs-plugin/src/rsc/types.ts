import type { FarmMarkdownResolvedConfig } from "@farm.js/core/markdown";
import type {
  FarmAgentJsonLd,
  ResolvedFarmAgentCrawlers,
  ResolvedFarmAgentSitemap,
  ResolvedFarmLlmsTxtConfig,
} from "@farm.js/core/internal/production-runtime";
import type { ResolvedFarmThemeConfig } from "@farm.js/core/theme";
import type { FarmI18nCatalogs, ResolvedFarmI18nConfig } from "@farm.js/core/i18n";
import type { createConfigRedirectMatcher } from "@farm.js/core/internal/production-runtime";
import type { createConfigHeadersMatcher } from "@farm.js/core/internal/production-runtime";
import type { createConfigRewriteMatcher } from "@farm.js/core/internal/production-runtime";

/** Core's config `redirects()`, `rewrites()` and `headers()` entries. */
export type RedirectConfig = Parameters<typeof createConfigRedirectMatcher>[0][number];
export type RewriteConfig = Parameters<typeof createConfigRewriteMatcher>[0][number];
export type HeaderConfig = Parameters<typeof createConfigHeadersMatcher>[0][number];
import type {
  FarmServerActionsConfig,
  ResolvedFarmServerActionsConfig,
} from "@farm.js/core/server-action-security";

/**
 * Configuration options for the Farm.js RSC plugin.
 */
export interface FarmRscPluginOptions {
  /** Security policy applied to server action requests. */
  serverActions?: FarmServerActionsConfig;

  /** Build identifier used to reject requests from stale browser deployments. */
  deploymentId?: string;

  /**
   * Override the auto-generated virtual entries with custom files.
   * If not provided, virtual entries are generated automatically based on
   * the user's project structure.
   */
  entries?: {
    /** Custom RSC environment entry file */
    rsc?: string;
    /** Custom SSR environment entry file */
    ssr?: string;
    /** Custom client environment entry file */
    client?: string;
  };

  /**
   * Enable encryption for server action bound arguments.
   * This prevents exposing sensitive closure data in the client bundle.
   * @default true
   */
  encryptActions?: boolean;

  /**
   * Subdirectory within srcDir containing route files.
   * If empty, routes are discovered directly in srcDir.
   * @default 'app'
   */
  routesDir?: string;

  /**
   * Custom CSS injection function.
   * If not provided, uses import.meta.viteRsc.loadCss().
   */
  cssLoader?: string;

  /**
   * Enable verbose logging for debugging.
   * @default false
   */
  debug?: boolean;

  /**
   * @internal Set by `farm dev` and `farm build` for an app with a `mobile` block (RFC 0004).
   * `"entry"`: the build adds a mobile client entry, which the server points the documents a
   * mobile shell asks for (`X-Farm-Shell`) at. `"inline"`: the browser entry itself hands in-app
   * navigations to the shell (`farm dev --mobile`).
   */
  mobileClient?: FarmRscMobileClient;

  /**
   * @internal Set by `farm dev` and `farm build`: the browser half of the app's Farm `plugins`
   * and its `src/client.ts`, as core generates it for every entry.
   */
  clientPlugins?: FarmRscClientPlugins;

  /**
   * @internal Set by `farm build` when some of the app's Farm `plugins` have server hooks: for
   * each config file, by absolute path, where those entries sit in its `plugins` array. The
   * server loads them, so their factories run there.
   */
  serverPlugins?: FarmRscServerPlugins;

  /**
   * @internal Set by `farm build`: the Nitro preset it deploys with. A Cloudflare preset builds
   * the RSC and SSR bundles with their packages included, since Workers have no node_modules.
   */
  preset?: string;
}

/** @internal See `FarmRscPluginOptions.serverPlugins`. */
export type FarmRscServerPlugins = Record<string, { indexes: number[]; count: number }>;

/** @internal See `FarmRscPluginOptions.mobileClient`. */
export type FarmRscMobileClient = "entry" | "inline";

/**
 * @internal Core's `generateFarmClientPluginEntryCode` output: the imports and registrations the
 * browser entry starts the client plugin manager with. `empty` leaves the manager out.
 */
export interface FarmRscClientPlugins {
  empty: boolean;
  imports: string;
  registrations: string;
}

/**
 * Internal context passed to entry generators.
 * Contains resolved configuration values needed to generate entry files.
 */
export interface EntryContext {
  /** User's source directory, e.g. 'src' */
  srcDir: string;

  /** Build output directory, e.g. 'dist' */
  outDir: string;

  /** Base URL path, e.g. '/' */
  basePath: string;

  /**
   * Core's `trailingSlash`: pages answer at `/about/` instead of `/about`, and `<Link>` renders
   * that URL. Either way a page's other spelling redirects (308) to it.
   */
  trailingSlash?: boolean;

  /** Resolved same-origin mount for canonical /api routes. */
  apiBasePath?: string;

  /** The app's favicon in its public folder, for pages whose metadata names no icon. */
  publicFavicon?: string;

  /** Route files subdirectory within srcDir */
  routesDir?: string;

  /** Root-relative Vite URL for an existing global stylesheet. */
  globalCssPath?: string;

  /** Ordered route roots. Modules from later roots override matching earlier modules. */
  routeRoots?: Array<{
    name: string;
    base: string;
    glob: string;
  }>;

  /** How many folders below its route root the app's deepest layout is; set by a build. */
  layoutDepth?: number;

  /**
   * Route-relative keys of the layouts that render the `<html>` document themselves
   * (`/layout.tsx`). Below such a root layout the app owns the document, as in Next.js.
   */
  documentLayouts?: string[];

  /**
   * Route-relative page keys to their parsed rendering directive (`"use ssg"`) and whether the
   * page's source reads request state. The prerender pass merges these with module exports.
   */
  pageRenderingDirectives?: Record<string, unknown>;

  /**
   * Whether the server runs in Cloudflare Workers, where SSR renders to web streams because there
   * are no Node streams.
   */
  workers?: boolean;

  /**
   * The resolved `images` config, its public half for `<Image>`, and the optimizer the server
   * mounts at `images.path` (`none` when Image keeps original URLs).
   */
  images?: {
    config: unknown;
    public: unknown;
    path: string;
    runtime: "none" | "node" | "cloudflare";
  };

  /** Whether server actions are enabled */
  actionsEnabled: boolean;

  /** Normalized server action request security policy. */
  serverActions: ResolvedFarmServerActionsConfig;

  /** Resolved build identifier embedded into the server and browser entries. */
  deploymentId: string;

  /**
   * Resolved i18n configuration. Middleware path matching runs against the
   * locale-stripped pathname, so without this a `/de/dashboard` request never
   * matches a `/dashboard` middleware.
   */
  i18n?: ResolvedFarmI18nConfig;

  /**
   * The i18n catalogs a build inlines, read and validated as core's build reads them, so the
   * server needs no catalog files. Development reads them from disk instead.
   */
  i18nCatalogs?: FarmI18nCatalogs;

  /** Core's resolved `theme` config: light, dark and system modes. Off when it is not enabled. */
  theme?: ResolvedFarmThemeConfig;

  /**
   * The config `redirects()`, `rewrites()` and `headers()`, resolved once as core resolves them.
   * Set only when one of them has an entry, and applied by the production server; the dev server
   * applies them ahead of Vite and the API routes, as core's does.
   */
  configRoutes?: {
    redirects: RedirectConfig[];
    rewrites: RewriteConfig[];
    headers: HeaderConfig[];
  };

  /**
   * Server settings the request path needs. `trustProxy` decides whether
   * forwarded headers are believed when middleware reads the client address.
   */
  server?: { trustProxy: boolean };

  /**
   * Ordered config modules that can contribute live middleware handlers.
   * Layer configs come first and the application config comes last, matching
   * Farm's normal config merge order.
   */
  middlewareConfigPaths?: string[];

  /** Modules that export `{ mcp }`, read from the app's config files, in layer order. */
  mcpConfigPaths?: string[];

  /** Modules that export `{ plugins }`, read from the app's config files, in layer order. */
  pluginsConfigPaths?: string[];

  /** Resolved Markdown mirror settings (core's `md`): `.md` pages and `Accept: text/markdown`. */
  markdown?: FarmMarkdownResolvedConfig;

  /** Resolved `agent.llmsTxt`: the generated `/llms.txt` and `/llms-full.txt`. */
  llmsTxt?: ResolvedFarmLlmsTxtConfig;

  /** Resolved `agent.sitemap`: the generated `/sitemap.xml`. */
  sitemap?: ResolvedFarmAgentSitemap;

  /** Route-relative page keys to their file's last change (ISO), the sitemap's lastmod. */
  pageLastModified?: Record<string, string>;

  /** Resolved `agent.crawlers`: the generated `/robots.txt`, set only when it is on. */
  crawlers?: ResolvedFarmAgentCrawlers;

  /** `agent.jsonLd`: the site-level JSON-LD in each page's head. */
  jsonLd?: boolean | FarmAgentJsonLd;

  /**
   * Serve `sitemap.ts`, `robots.ts`, `manifest.ts`, `llms.ts` and `llms-full.ts` route files, as
   * core does: set when the app has one, and always in development so a new file is picked up.
   */
  appMetadataRoutes?: boolean;

  /**
   * Serve `opengraph-image` and `twitter-image` files (static images and generated modules) and
   * add the nearest one to the page head, as core does. `static` covers image files (`.png`,
   * `.jpg`, `.jpeg`, `.gif`, `.webp`) and `generated` modules rendered with `@vercel/og`; each is
   * set when the app has one, and both always in development so a new file is picked up.
   */
  metadataImages?: { static: boolean; generated: boolean };

  /** Whether debug mode is enabled */
  debug: boolean;

  /** True only for the Vite serve command, never for a production build. */
  development?: boolean;

  /**
   * Compress responses with Brotli or gzip, as core's production servers do: set for a build on a
   * Node target unless the app's `compress` is false.
   */
  compress?: boolean;

  /** Generated import/init fragments for `cache.client.adapter` persistence. */
  clientCachePersistence?: { imports: string; init: string };

  /** The mobile client of an app with a `mobile` block (see `FarmRscPluginOptions`). */
  mobileClient?: FarmRscMobileClient;

  /** Client plugin registrations (see `FarmRscPluginOptions`). Absent or empty: none. */
  clientPlugins?: FarmRscClientPlugins;
}

/**
 * Matched route information from the file-based router.
 */
export interface MatchedRoute {
  /** The page component's default export */
  Page: React.ComponentType<any>;

  /** The file pattern that matched, e.g. '/src/about/page.tsx' */
  pattern: string;

  /** Dynamic route parameters, e.g. { slug: 'my-post' } */
  params: Record<string, string>;
}

/**
 * RSC payload structure sent from server to client.
 */
export interface RscPayload {
  /** The root React element tree (full document for SSR) */
  root: React.ReactElement;

  /** Content for div#root only (for client hydration to avoid double/repeated content) */
  rootContent?: React.ReactElement;

  /** The document title, which client-side navigation sets. */
  metadata?: {
    title?: string;
  };

  /** The head tags rendered from the route's metadata, which client-side navigation swaps in. */
  metadataHead?: string;

  /** Server action return value (if action was executed) */
  returnValue?: {
    ok: boolean;
    data: unknown;
  };

  /** Form state for progressive enhancement */
  formState?: unknown;
}

/**
 * Vite RSC module augmentation for import.meta.
 */
declare global {
  interface ImportMeta {
    readonly viteRsc: {
      /** Load CSS for server components */
      loadCss(): React.ReactElement[];

      /** Load a module from another environment */
      loadModule<T = unknown>(env: string, entry: string): Promise<T>;

      /** Load bootstrap script content for hydration */
      loadBootstrapScriptContent(entry: string): Promise<string>;
    };
  }
}
