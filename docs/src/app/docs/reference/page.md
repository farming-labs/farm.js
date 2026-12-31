---
title: "Reference"
description: "A compact map of the main package exports and where to learn more."
section: "Reference"
---

# Reference

A compact map of the main package exports and where to learn more.

## Core exports

| Export area                                                                         | What it covers                                                                                                                                    |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| @farm.js/core                                                                       | Config, app types, plugins, integrations, routing, OpenAPI, docs, cache.                                                                          |
| @farm.js/core/client                                                                | Link, router helpers, callable route actions, API client, integration client.                                                                     |
| @farm.js/core/api/client                                                            | Renderer-neutral typed API clients and integration `api` operation builders.                                                                      |
| @farm.js/core/plugin/client                                                         | Advanced browser lifecycle manager and client plugin event types.                                                                                 |
| @farm.js/core/navigation                                                            | Next-compatible redirect, notFound, and client navigation hooks.                                                                                  |
| @farm.js/core/headers                                                               | Next-compatible request headers and cookies helpers.                                                                                              |
| @farm.js/core/json-ld                                                               | Typed schema.org JSON-LD builders for `metadata.jsonLd`.                                                                                          |
| @farm.js/core/router                                                                | Lightweight route matching, href building, and active-route checks.                                                                               |
| @farm.js/core/query                                                                 | Query and route param types.                                                                                                                      |
| @farm.js/core/storage                                                               | Key/value clients, drivers, mounts, and `getStorage()`.                                                                                           |
| @farm.js/core/cache                                                                 | Data cache, revalidation, cache keys.                                                                                                             |
| @farm.js/cache-redis                                                                | Distributed Redis cache, tag versions, and regeneration leases.                                                                                   |
| @farm.js/convex                                                                     | Convex provider, server-rendered queries, Better Auth forwarding, Convex adapters.                                                                |
| @farm.js/core/after                                                                 | Post-response server work with `after()`.                                                                                                         |
| @farm.js/core/og                                                                    | Server-only `ImageResponse` for PNG images rendered from JSX (install `@vercel/og`).                                                              |
| @farm.js/core/cron                                                                  | Cron route authorization, schedule types, manifests, and deployment adapter helpers.                                                              |
| @farm.js/core/observability                                                         | Farm.js events, request tracing, custom spans, and active trace context.                                                                          |
| @farm.js/core/instrumentation                                                       | Startup and shutdown convention types for development and production runtimes.                                                                    |
| @farm.js/core/config                                                                | `defineRenderer` and the configuration types behind `farm.config.ts`. See [Configuration](/docs/configuration).                                   |
| @farm.js/core/server                                                                | `createServer` and `startDevServer` for running Farm.js without the CLI. See [Configuration](/docs/configuration).                                |
| @farm.js/core/middleware                                                            | `middleware()` and request middleware context helpers. See [Middleware](/docs/middleware).                                                        |
| @farm.js/core/request                                                               | `getCurrentRequest()` for the request being rendered. See [Cache and PPR](/docs/cache-ppr).                                                       |
| @farm.js/core/env                                                                   | Typed `env` schema, parser, and inferred server env types. See [Environment functions](/docs/environment-functions).                              |
| @farm.js/core/environment                                                           | `createServerOnlyFn`, `createClientOnlyFn`, and `createIsomorphicFn`. See [Environment functions](/docs/environment-functions).                   |
| @farm.js/core/safe-fetch                                                            | `safeFetch` and `createSafeFetch` for outbound requests that refuse private addresses. See [Safe fetch](/docs/safe-fetch).                        |
| @farm.js/core/i18n, @farm.js/core/i18n/server, @farm.js/core/i18n/client            | Locale matching and cookies, server translation, and client translation hooks. See [Internationalization](/docs/internationalization).            |
| @farm.js/core/image                                                                 | The `Image` component and `getImageProps`. See [Images](/docs/images).                                                                            |
| @farm.js/core/image/server, @farm.js/core/image/sharp                               | `createFarmImageHandler` and its Cloudflare and sharp transformers for the image endpoint. See [Images](/docs/images#deployment-providers).       |
| @farm.js/core/testing                                                               | Test harness for routes, API routes, and server functions. See [Testing](/docs/testing).                                                          |
| @farm.js/core/server-fn, @farm.js/core/server-fn/client                             | `createServerFn` on the server and `useServerFn` and `useAction` in the browser. See [API Client](/docs/api-client#server-function-form-actions). |
| @farm.js/core/server-query, @farm.js/core/server-query/client                       | `createServerQuery` on the server and `useServerQuery` in the browser. See [Server Queries](/docs/server-queries).                                |
| @farm.js/core/query/server, @farm.js/core/query/client, @farm.js/core/query/parsers | Search param loaders, `useQueryState` hooks, and parsers such as `asInteger`. See [Query](/docs/query).                                           |
| @farm.js/core/routes                                                                | Programmatic routes with `defineRoutes` and `createRoute`. See [Routing](/docs/routing#programmatic-routes).                                      |
| @farm.js/core/client/lifecycle                                                      | `defineClient` for browser lifecycle hooks in `src/client.ts`. See [Project Structure](/docs/project-structure#html-first-client-lifecycle).      |
| @farm.js/core/deferred                                                              | `defer()` for route data that streams after the shell. See [Routing](/docs/routing#deferred-route-data).                                          |
| @farm.js/core/api                                                                   | `createEndpoint` and typed API route helpers. See [API Routes](/docs/api-routes).                                                                 |
| @farm.js/core/integrations                                                          | Integration authoring types and the `api` operation builders. See [Custom integrations](/docs/integrations/custom).                               |
| @farm.js/core/integrations/orm                                                      | Types for the ORM client built from an integration schema. See [ORM storage](/docs/integrations/orm-storage).                                     |
| @farm.js/core/schema                                                                | `defineSchema` and `declareSchemaTables`. See [Schema tables](/docs/plugins/schema-tables).                                                       |
| @farm.js/core/plugin                                                                | Plugin context, lifecycle, and request store types. See [Create a plugin](/docs/plugins/create-plugin).                                           |
| @farm.js/core/prerender                                                             | Prepare a shared HTML shell once per build. See [Reuse a static HTML shell](/docs/server-rendering#reuse-a-static-html-shell).                    |
| @farm.js/core/prerender/cache                                                       | Reuse deterministic compiler output. See [Reuse compiled page data](/docs/server-rendering#reuse-compiled-page-data).                             |
| @farm.js/core/docs                                                                  | Docs engine helpers such as `createDocsAPI`. See [Docs engine](/docs/docs-engine#override-behavior).                                              |
| @farm.js/core/markdown, @farm.js/core/app-markdown                                  | Markdown mirror responses and Markdown app page modules. See [Markdown](/docs/markdown).                                                          |
| @farm.js/core/theme                                                                 | `resolveFarmThemeConfig` and theme config types. See [Themes](/docs/themes).                                                                      |
| @farm.js/core/deployment                                                            | Deployment ID headers and skew detection between client and server. See [Deployment](/docs/deployment#rolling-deployment-safety).                 |
| @farm.js/core/server-action-security                                                | Origin and body-size checks behind `serverActions` config. See [Configuration](/docs/configuration).                                              |
| @farm.js/core/platform                                                              | `platform()` and `appDataDir()` for web, desktop, and mobile code. See [Desktop](/docs/desktop#platform-and-app-data).                            |
| @farm.js/core/desktop                                                               | `defineDesktop` hooks and `defineDesktopShell`. See [Desktop](/docs/desktop#electrobun).                                                          |
| @farm.js/core/mobile                                                                | Mobile shell and permission types. See [Mobile shell](/docs/mobile/shell).                                                                        |
| @farm.js/core/native                                                                | `native` calls from web pages into app modules. See [Mobile modules](/docs/mobile/modules).                                                       |
| @farm.js/otel                                                                       | Node OpenTelemetry SDK, OTLP exporter, auto-instrumentation, and Farm.js event metrics.                                                           |
| @farm.js/react                                                                      | React renderer descriptor and opt-in AOT local-state compiler.                                                                                    |
| @farm.js/preact                                                                     | Preact renderer descriptor, streaming SSR, hydration, and Vite integration.                                                                       |
| @farm.js/solid                                                                      | Solid renderer descriptor, SSR runtime, browser hydration, and Vite integration.                                                                  |
| @farm.js/vue                                                                        | Vue renderer descriptor, SFC compilation, SSR runtime, and browser hydration.                                                                     |
| @farm.js/svelte                                                                     | Svelte renderer descriptor, component compilation, SSR, and browser hydration.                                                                    |
| @farm.js/integrations                                                               | Auth, billing, email, jobs, AI, API keys, provider clients.                                                                                       |

Tooling and renderer-author entries, which most apps never import directly: `@farm.js/core/vite`, `@farm.js/core/renderer`, `@farm.js/core/renderer-client`, `@farm.js/core/renderer/react/server`, `@farm.js/core/renderer/react/client`, `@farm.js/core/renderer/react/vite`, `@farm.js/core/renderer/none/server`, `@farm.js/core/plugin/server`, `@farm.js/core/api/route-manager`, `@farm.js/core/api/runtime`, `@farm.js/core/api/node`, `@farm.js/core/env-types`, `@farm.js/core/environment/vite`, `@farm.js/core/css`, `@farm.js/core/version`, `@farm.js/core/agent-runtime`, and `@farm.js/core/theme/runtime`. See [Custom renderers](/docs/renderers/custom) and [Create a plugin](/docs/plugins/create-plugin).

## Recommended reading path

1. Start with Getting Started and Project Structure.
2. Choose a renderer, then read Routing, Layouts, and Rendering Model.
3. Add API Routes, API Client, and Query.
4. Choose integrations, KV storage, and database ownership once your product needs them.
5. Finish with Deployment, Observability, and Reference.

## Integration exports

| Package                                                                       | Exports                                                                                                    |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `@farm.js/core`                                                               | `defineIntegration`, `integrationRoute`, `defineSchema`, `definePlugin`, `defineConfig`.                   |
| `@farm.js/core/theme/client`                                                  | `useTheme`, `getTheme`, `setTheme`, and `toggleTheme` for browser color-mode state.                        |
| `@farm.js/core/theme/server`                                                  | `getTheme` and `getThemeSnapshot` for cookie-backed server rendering.                                      |
| `@farm.js/core/cron`                                                          | `cronRoute`, cron config types, schedule manifests, and deployment adapter helpers.                        |
| `@farm.js/core/workflows`                                                     | Legacy workflow-module APIs kept for compatibility. New schedules should use `cron` config and API routes. |
| `@farm.js/core/client`                                                        | `useAction`, `createIntegrations`, `createIntegrationClient`, `createIntegrationServerClient`, `endpoint`. |
| `@farm.js/core/plugin/client`                                                 | `createClientPluginManager` and browser lifecycle types for advanced tooling.                              |
| `@farm.js/core/navigation`                                                    | `redirect`, `permanentRedirect`, `notFound`, `useRouter`, `usePathname`, `useSearchParams`.                |
| `@farm.js/core/font`                                                          | Build-time `localFont` and `remoteFont` loaders with generated CSS, hashed assets, and preload hints.      |
| `@farm.js/core/headers`                                                       | `headers`, `cookies`.                                                                                      |
| `@farm.js/core/json-ld`                                                       | `article`, `breadcrumbList`, `faqPage`, `product`, and `softwareApplication` JSON-LD builders.             |
| `@farm.js/core/router`                                                        | `createFarmRouter`, `matchFarmRoute`, `buildFarmRoutePath`, `isFarmRouteActive`.                           |
| `@farm.js/core/storage`                                                       | `sqliteStorage`, `postgresStorage`, `redisStorage`, `createStorageClient`, `defineStorageClient`.          |
| `@farm.js/cache-redis`                                                        | `redisCache` distributed cache adapter.                                                                    |
| `@farm.js/federation`                                                         | `federation` build plugin for browser Module Federation producers and hosts.                               |
| `@farm.js/federation/client`                                                  | Typed `loadRemote` and `preloadRemote` browser helpers.                                                    |
| `@farm.js/health`                                                             | `health` plugin for dependency-aware liveness, readiness, and startup probes.                              |
| `@farm.js/search`                                                             | `search` build plugin and the headless `createSearch` browser client.                                      |
| `@farm.js/core/after`                                                         | `after` for short work that starts after the current response finishes.                                    |
| `@farm.js/stripe`, `@farm.js/polar`, `@farm.js/autumn`                        | Dedicated billing integration packages.                                                                    |
| `@farm.js/auth0`, `@farm.js/authjs`, `@farm.js/better-auth`, `@farm.js/clerk` | Dedicated auth integration packages.                                                                       |
| `@farm.js/convex`                                                             | `convex`, `convexRateLimitStorage`, `convexStorage`; `/server`, `/client`, `/better-auth`, `/functions`.   |
| `@farm.js/supabase`, `@farm.js/workos`                                        | Dedicated auth integration packages with generated typed callers.                                          |
| `@farm.js/email`                                                              | SMTP and Resend email integrations, and the email template helper.                                         |
| `@farm.js/jobs`                                                               | Jobs integration, `task`, `defineTasks`, `local()`, Trigger.dev and Inngest runtimes, `defineJobsRuntime`. |
| `@farm.js/jobs/testing`                                                       | `createJobsRuntimeConformance`, the checks a custom jobs runtime must pass.                                |
| `@farm.js/unkey`                                                              | Unkey API key integration.                                                                                 |
| `@farm.js/integrations/*`                                                     | Compatibility re-exports for older imports; new code should use the dedicated packages above.              |

## Mental model

- Pages and layouts are app UI.
- API routes are app-owned HTTP handlers.
- API clients are typed callers for app routes.
- Integrations are provider or feature packages that can own routes, callers, schemas, providers, config, and lifecycle.
- Plugins are framework-level hooks for server requests, rendering, builds, browser hydration, navigation, and runtime behavior.
- KV storage uses `getStorage()` for values addressed by string keys.
- Application models use an application-owned ORM; schema-backed integrations use `ctx.args.db`.
- The `storage.client` config key also accepts a raw integration database client, but that client is not a KV mount.
- Cron maps a UTC schedule to an app-owned GET API route; it does not add durable workflow state.
