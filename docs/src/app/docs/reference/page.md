---
title: "Reference"
description: "A compact map of the main package exports and where to learn more."
section: "Reference"
---

# Reference

A compact map of the main package exports and where to learn more.

## Core exports

| Export area                   | What it covers                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| @farm.js/core                 | Config, app types, plugins, integrations, routing, OpenAPI, docs, cache.                |
| @farm.js/core/client          | Link, router helpers, callable route actions, API client, integration client.           |
| @farm.js/core/api/client      | Renderer-neutral typed API clients and integration `api` operation builders.            |
| @farm.js/core/plugin/client   | Advanced browser lifecycle manager and client plugin event types.                       |
| @farm.js/core/navigation      | Next-compatible redirect, notFound, and client navigation hooks.                        |
| @farm.js/core/headers         | Next-compatible request headers and cookies helpers.                                    |
| @farm.js/core/json-ld         | Typed schema.org JSON-LD builders for `metadata.jsonLd`.                                |
| @farm.js/core/router          | Lightweight route matching, href building, and active-route checks.                     |
| @farm.js/core/query           | Query and route param types.                                                            |
| @farm.js/core/storage         | Key/value clients, drivers, mounts, and `getStorage()`.                                 |
| @farm.js/core/cache           | Data cache, revalidation, cache keys.                                                   |
| @farm.js/cache-redis          | Distributed Redis cache, tag versions, and regeneration leases.                         |
| @farm.js/convex               | Convex provider, server-rendered queries, Better Auth forwarding, Convex adapters.      |
| @farm.js/core/after           | Post-response server work with `after()`.                                               |
| @farm.js/core/og              | Server-only `ImageResponse` for PNG images rendered from JSX (install `@vercel/og`).    |
| @farm.js/core/cron            | Cron route authorization, schedule types, manifests, and deployment adapter helpers.    |
| @farm.js/core/observability   | Farm.js events, request tracing, custom spans, and active trace context.                |
| @farm.js/core/instrumentation | Startup and shutdown convention types for development and production runtimes.          |
| @farm.js/otel                 | Node OpenTelemetry SDK, OTLP exporter, auto-instrumentation, and Farm.js event metrics. |
| @farm.js/react                | React renderer descriptor and experimental AOT local-state compiler.                    |
| @farm.js/preact               | Preact renderer descriptor, streaming SSR, hydration, and Vite integration.             |
| @farm.js/solid                | Solid renderer descriptor, SSR runtime, browser hydration, and Vite integration.        |
| @farm.js/vue                  | Vue renderer descriptor, SFC compilation, SSR runtime, and browser hydration.           |
| @farm.js/svelte               | Svelte renderer descriptor, component compilation, SSR, and browser hydration.          |
| @farm.js/integrations         | Auth, billing, email, jobs, AI, API keys, provider clients.                             |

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
- The current beta `storage.client` config name also accepts a raw integration database client, but that client is not a KV mount.
- Cron maps a UTC schedule to an app-owned GET API route; it does not add durable workflow state.
