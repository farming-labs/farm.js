---
title: "Farm.js Documentation"
description: "The complete Farm.js framework guide, powered by @farming-labs/docs."
---

# Farm.js Documentation

Farm.js docs are served from the Farm.js docs runtime. The same markdown files power human pages, markdown routes, llms.txt, sitemap output, search, and agent discovery through `/api/docs`.

### Start

Create an app and learn the files that matter.

- [Getting Started](/docs/0.1/getting-started): Create a Farm.js app, understand the files that matter, and run the development server.
- [Project Structure](/docs/0.1/project-structure): The compact file layout Farm.js expects, plus the optional files you add only when the app needs them.
- [Configuration](/docs/0.1/configuration): Use farm.config.ts as the single project control plane for source paths, integrations, docs, KV storage, database clients, deployment, and framework behavior.
- [Renderers](/docs/0.1/renderers): Choose React, Preact, Solid, Vue, or Svelte and review the cross-renderer feature-support matrix.

### Core

Routes, rendering, layouts, and request flow.

- [Routing](/docs/0.1/routing): Farm.js uses an app directory routing model with static routes, dynamic segments, catch-all routes, and typed navigation.
- [Fonts](/docs/0.1/fonts): Compile local or remote fonts into self-hosted, hashed assets with generated CSS and no loader runtime.
- [Themes](/docs/0.1/themes): Configure light, dark, and system color modes with a pre-paint selector, Tailwind variants, and typed client and server APIs.
- [Layouts and Route Boundaries](/docs/0.1/layouts): Wrap routes with root and nested layouts, then use loading, error, and not-found files for route-level UX.
- [Rendering Model](/docs/0.1/server-rendering): Choose dynamic rendering, static rendering, ISR, or PPR with route-level exports and config.
- [React Renderer](/docs/0.1/renderers/react): Use the default renderer with the complete FARMJS client API, integrations, and experimental Server Components.
- [Preact Renderer](/docs/0.1/renderers/preact): Use Preact hooks, streaming SSR, hydration, and React-compatible FARMJS client APIs.
- [Solid Renderer](/docs/0.1/renderers/solid): Use Solid signals, SSR, hydration, and renderer-neutral FARMJS server primitives.
- [Vue Renderer](/docs/0.1/renderers/vue): Use Vue SFCs, SSR, hydration, and typed FARMJS server calls.
- [Svelte Renderer](/docs/0.1/renderers/svelte): Use Svelte 5 components, runes, SSR, hydration, and typed FARMJS server calls.
- [Custom Renderers](/docs/0.1/renderers/custom): Render pages with another UI library: the descriptor, its three modules, streaming, client hooks, and the conformance suite.
- [Built-in Authentication](/docs/0.1/auth): Enable email/password auth, sessions, server helpers, and React APIs with the top-level `auth` framework config.
- [Middleware](/docs/0.1/middleware): Run request behavior before routes, pass request-scoped data to pages, and short-circuit with redirects or responses.
- [Environment Functions](/docs/0.1/environment-functions): Remove server-only or client-only implementations from the opposite bundle while preserving one typed interface.

### Data and APIs

Typed params, API routes, API callers, KV storage, SQL databases, and hosted storage.

- [Query and Params](/docs/0.1/query): Parse search params and route params with typed helpers on the server and synchronized state on the client.
- [API Routes](/docs/0.1/api-routes): Expose HTTP handlers from src/app/api and validate input with schemas before handler code runs.
- [API Client](/docs/0.1/api-client): Define one shared `{ api, apiClient }` pair for typed local server calls and HTTP calls, with cache policies, invalidation, retries, callbacks, and optimistic updates.
- [Server Queries](/docs/0.1/server-queries): Define typed server reads once, deduplicate requests, prefetch browser data, use SWR, and share invalidation keys with routes and APIs.
- [Storage](/docs/0.1/storage): Store key/value data with `getStorage()`, query SQL models with `@farming-labs/orm` on PostgreSQL, MySQL, or SQLite, and let Farm.js Infra host the database.

### Integrations

Provider integrations and custom integration contracts.

- [Integrations](/docs/0.1/integrations): Register services once, get owned routes, typed callers, providers, middleware, database models, lifecycle hooks, and validation.
- [Stripe Integration](/docs/0.1/integrations/stripe): Add checkout, portal sessions, billing status, webhooks, product catalogs, metering, and database-backed billing snapshots.
- [Autumn Integration](/docs/0.1/integrations/autumn): Add subscription, entitlement, and usage billing with schema-backed database records through the integration ORM.
- [Polar Integration](/docs/0.1/integrations/polar): Use Polar for products, checkout, customer portals, subscriptions, webhooks, and entitlement-aware app flows.
- [Auth Integrations](/docs/0.1/integrations/auth): Choose built-in Farm.js Auth or an explicit Better Auth, Auth.js, Clerk, Auth0, WorkOS, or Supabase integration.
- [Email Integration](/docs/0.1/integrations/email): Render React Email templates, send with Resend, schedule messages, preview templates, and receive webhooks.
- [Jobs Integration](/docs/0.1/integrations/jobs): Define typed tasks once and run them through Trigger.dev or Inngest with trigger, schedule, batch, status, and cancel APIs.
- [Unkey Integration](/docs/0.1/integrations/unkey): Create, verify, revoke, update, and delete API keys, plus protect routes with key verification and rate-limit checks.
- [UI Registry](/docs/0.1/integrations/ui-registry): Opt into shadcn-style UI scaffolds for built-in integrations when you want working screens with the integration setup.
- [Database and ORM Clients](/docs/0.1/integrations/orm-storage): Use application-owned ORM models, schema-backed integration databases, and adapter-owned data without confusing them with KV storage.

### Runtime

Cache, PPR, observability, instant preview, and deployment output.

- [Post-response Work](/docs/0.1/after): Schedule short server work with after() without delaying the response.
- [Cache and PPR](/docs/0.1/cache-ppr): Use shared runtime cache helpers, tag/path invalidation, ISR-style revalidation, and static shell caching for PPR pages.
- [Observability](/docs/0.1/observability): Export OpenTelemetry traces and consume correlated Farm.js runtime events in development and production.
- [Built-in DevTools](/docs/0.1/devtools): Inspect the resolved app runtime in the browser during development.
- [Doctor](/docs/0.1/doctor): Run the same runtime diagnostics from the terminal or CI, against a live app or offline.
- [Cron](/docs/0.1/cron): Map portable UTC schedules to ordinary API routes, run them locally, and compile them to deployment-native triggers.
- [Instant Preview](/docs/0.1/preview): Expose the current local app through a public URL for sharing, webhooks, OAuth callbacks, and external testing.
- [Deployment](/docs/0.1/deployment): Build deployable output with Farm.js's deploy config and Nitro presets, from first-class targets to custom Nitro output.

### Content

Docs runtime, markdown mirrors, and OpenAPI.

- [Docs Engine](/docs/0.1/docs-engine): Serve a @farming-labs/docs-inspired docs runtime from Farm.js config, including human pages and agent-readable API routes.
- [Markdown Mirrors](/docs/0.1/markdown): Expose markdown versions of app pages so agents, crawlers, docs tools, and support workflows can read rendered content as text.
- [OpenAPI Reference](/docs/0.1/openapi): Generate and publish API reference docs from Farm.js API route metadata, with Scalar-style presentation.

### Plugin ecosystem

Plugin system and lifecycle hooks.

- [Plugin Ecosystem](/docs/0.1/plugins): Extend server and browser behavior across config, requests, routing, rendering, hydration, navigation, builds, and HMR.
- [API MCP Plugin](/docs/0.1/plugins/mcp): Expose opted-in typed API routes as authenticated MCP tools over Streamable HTTP.
- [Hints Plugin](/docs/0.1/plugins/hints): Find accessibility, Web Vitals, HTML, and third-party script problems on the route you are developing.
- [Content Plugin](/docs/0.1/plugins/content): Validate local Markdown, MDX, JSON, and YAML as typed server collections without a second config file.
- [Federation Plugin](/docs/0.1/plugins/federation): Publish and load independently deployed browser modules while Farm.js keeps server code and credentials isolated.
- [Health Plugin](/docs/0.1/plugins/health): Expose dependency-aware liveness, readiness, and startup probes to hosting platforms.
- [Partytown Plugin](/docs/0.1/plugins/partytown): Move explicitly opted-in analytics and tag-manager scripts into a web worker with typed callers.
- [PWA Plugin](/docs/0.1/plugins/pwa): Generate a route-aware service worker with offline navigation, update prompts, and concise SWR image caching.
- [Search Plugin](/docs/0.1/plugins/search): Build a chunked index from static pages and query it through a typed, renderer-neutral browser client.
- [Scripts Plugin](/docs/0.1/plugins/scripts): Load external browser SDKs with typed handles, deliberate timing, consent gates, dependencies, and retries.
- [Sentry Plugin](/docs/0.1/plugins/sentry): Report server errors with route context and trace Farm.js requests with `@sentry/node`.
- [StyleX Plugin](/docs/0.1/plugins/stylex): Compile StyleX with pre-paint development styles, CSS HMR, and extracted production CSS.
- [WebAssembly Plugin](/docs/0.1/plugins/wasm): Import prebuilt Wasm modules in browser code and module workers.
- [WebMCP Plugin](/docs/0.1/plugins/webmcp): Expose a small, explicit, typed browser tool surface to agents using the experimental WebMCP API.
- [Create a Plugin](/docs/0.1/plugins/create-plugin): Build a plugin with definePlugin when app behavior belongs in reusable framework lifecycle hooks.
- [Client Plugin API](/docs/0.1/plugins/client): Attach typed hydration, navigation, error, performance, and cleanup hooks to a plugin through a browser-safe module.

### Migrations

Move an existing framework app to Farm.js with inspectable, dry-run-first migrations.

- [Migration Overview](/docs/0.1/migrations): Choose a source framework, distinguish automated from manual migrations, and follow a safe migration workflow.
- [Migrate from Next.js](/docs/0.1/migrations/nextjs): Move App Router files, common Next.js imports, middleware, scripts, and Farm.js setup.
- [Migrate from SvelteKit](/docs/0.1/migrations/sveltekit): Map SvelteKit routes, layouts, load functions, endpoints, hooks, environment variables, and adapters into Farm.js.
- [Migrate from Nuxt](/docs/0.1/migrations/nuxt): Map Nuxt pages, layouts, server routes, data composables, middleware, runtime configuration, and Nitro output into Farm.js.
- [Migrate from TanStack Start](/docs/0.1/migrations/tanstack): Convert TanStack Router file routes, route paths, component exports, scripts, and Farm.js setup.

### Reference

CLI, testing, examples, and package map.

- [CLI](/docs/0.1/cli): Use the Farm.js CLI to run, build, generate types, migrate apps, deploy output, and add integrations.
- [Examples](/docs/0.1/examples): Use the examples folder as executable docs for routing, RSC, docs, markdown, auth, billing, email, jobs, and API keys.
- [Reference](/docs/0.1/reference): A compact map of the main package exports and where to learn more.
