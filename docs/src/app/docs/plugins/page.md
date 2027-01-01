---
title: "Plugin Ecosystem"
description: "Extend Farm.js's server and browser lifecycle with typed runtime, router, render, build, navigation, and development hooks."
section: "Plugin Ecosystem"
---

# Plugin Ecosystem

Plugins are Farm.js's framework extension surface. Use a plugin to change how Farm.js configures
an app, handles requests, discovers routes, renders HTML, builds output, observes browser hydration
and navigation, or responds to development events.

Use an [integration](/docs/integrations) for a product or service such as authentication,
payments, email, analytics, or a database. Integrations own product config, endpoints, typed
callers, and providers. Plugins own framework lifecycle behavior.

## Farm.js plugins and Vite plugins

Farm.js plugins go in the top-level `plugins` array. Vite plugins, such as `@tailwindcss/vite` or
`vite-plugin-svgr`, go in `vite.plugins`:

```ts title="farm.config.ts"
import { analyzer } from "@farm.js/analyzer";
import { defineConfig } from "@farm.js/core";
import { health } from "@farm.js/health";
import svgr from "vite-plugin-svgr";

export default defineConfig({
  plugins: [health(), process.env.ANALYZE === "1" && analyzer()],
  vite: {
    plugins: [svgr()],
  },
});
```

Like Vite, `plugins` skips `false`, `null`, and `undefined` entries, so `condition && plugin()`
works, and flattens nested arrays. Any other entry must be a plugin object with a `name`.

A Vite plugin placed in `plugins` is skipped with a warning that points to `vite.plugins`. Farm.js
skips it because it does not run Vite's transform hooks, and it calls hooks with shared names, such
as `config`, with the Farm.js config instead.

## Official plugins

| Plugin                                                 | Purpose                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| [API MCP](/docs/plugins/mcp)                           | Expose opted-in typed API routes as authenticated Streamable HTTP tools.                          |
| [Analyzer](/docs/plugins/analyzer)                     | Explain page, client, and server build size and enforce readable CI limits.                       |
| [Bot Protection](/docs/plugins/bot)                    | Stop bots at your forms with a captcha or your own checker, verified on the server.               |
| [Content](/docs/plugins/content)                       | Validate local Markdown, MDX, JSON, and YAML as typed server collections.                         |
| [DevTools](/docs/plugins/devtools)                     | Inspect routes, runtime configuration, diagnostics, and browser module output during development. |
| [Federation](/docs/plugins/federation)                 | Publish and load independently deployed browser modules while server capabilities stay local.     |
| [Health](/docs/plugins/health)                         | Expose dependency-aware liveness, readiness, and startup probes to hosting platforms.             |
| [Hints](/docs/plugins/hints)                           | Find accessibility, performance, HTML, and third-party problems in the live development page.     |
| [MSW](/docs/plugins/msw)                               | Share request handlers across development SSR and the browser without shipping production mocks.  |
| [Partytown](/docs/plugins/partytown)                   | Move explicitly opted-in third-party scripts from the main thread into a web worker.              |
| [Prefetch](/docs/plugins/prefetch)                     | Prefetch plain links in HTML, Markdown, and CMS content using the same rules as `Link`.           |
| [PWA](/docs/plugins/pwa)                               | Generate a route-aware service worker for offline navigation, caching, and safe updates.          |
| [Progress](/docs/plugins/progress)                     | Show a top progress bar while a client navigation is in flight.                                   |
| [Search](/docs/plugins/search)                         | Generate a chunked browser search index from emitted static pages.                                |
| [Scripts](/docs/plugins/scripts)                       | Load external browser SDKs with typed handles, timing, consent, dependencies, and retries.        |
| [Scroll Restoration](/docs/plugins/scroll-restoration) | Restore the scroll position after the page renders on Back and Forward.                           |
| [Sentry](/docs/plugins/sentry)                         | Report server errors with Farm.js event and route context, trace requests, and flush on shutdown. |
| [StyleX](/docs/plugins/stylex)                         | Compile StyleX with pre-paint development styles, CSS HMR, and extracted production CSS.          |
| [Sync](/docs/plugins/sync)                             | Sync browser collections with your database, apply edits immediately, and queue offline writes.   |
| [View Transitions](/docs/plugins/view-transitions)     | Animate client navigation with the browser’s View Transitions API.                                |
| [WebAssembly](/docs/plugins/wasm)                      | Import prebuilt Wasm modules in browser code and module workers.                                  |
| [WebMCP](/docs/plugins/webmcp)                         | Expose explicit, typed browser tools to agents through the experimental WebMCP API.               |

Each published plugin has its own setup page in this section. Use
[Create a Plugin](/docs/plugins/create-plugin) when the behavior is specific to your application or
package.

## Community plugins

Community plugins are maintained by their authors outside the Farm.js project.

| Plugin                     | Purpose                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| [Blyp](/docs/plugins/blyp) | Record request-scoped logs, propagate traces, and collect lifecycle and browser telemetry. |

## Plugin authoring

Start with [Create a Plugin](/docs/plugins/create-plugin) for the server and build lifecycle. Add
the [Client Plugin API](/docs/plugins/client) only when the plugin also needs browser hydration,
navigation, error, performance, or cleanup hooks. Client plugins are an authoring capability, not a
separately installed package.

## What framework-focused means

A framework-focused plugin changes **how Farm.js operates**, rather than adding one application's
business feature. It runs at stable framework boundaries and can be reused across unrelated
applications.

| Question                                                                                    | Usually choose |
| ------------------------------------------------------------------------------------------- | -------------- |
| Does it observe or transform every request, response, route, render, or build?              | Plugin         |
| Does it wrap a product and expose config, endpoints, storage, providers, or a typed client? | Integration    |
| Is it request policy owned by one application or route tree?                                | Middleware     |
| Is it a shared application foundation containing config, routes, integrations, and plugins? | Layer          |

For example, request tracing is framework-focused because it should work for pages, APIs, actions,
docs, and integrations without knowing their business logic. A Stripe checkout extension is
product-focused because it owns Stripe config, webhook endpoints, and a typed API.

## What plugins can build

The lifecycle is intentionally broad enough for infrastructure and tooling without turning plugins
into product modules.

| Category             | Example plugin                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------- |
| Observability        | Create trace IDs, record latency, export spans, or report route failures.                     |
| Security             | Apply CSP and security headers, enforce request policy, or attach nonces.                     |
| Traffic              | Implement global redirects, rewrites, compression, maintenance mode, or response tagging.     |
| Routing              | Generate route manifests, enforce route conventions, or report conflicting patterns.          |
| Rendering            | Inject metadata, transform final HTML, or measure server rendering.                           |
| Browser runtime      | Observe hydration, navigation, errors, performance entries, and cleanup.                      |
| Deployment           | Configure Nitro output, add platform metadata, or validate runtime capabilities.              |
| Development          | Add a route inspector, HMR diagnostics, performance reporting, or custom dev-server behavior. |
| Organization tooling | Package shared logging, security, and build policy for every company application.             |

A plugin can cover several lifecycle phases, but focused plugins are easier to order, test, and
reuse. Product endpoints and typed product callers should remain in an integration even when that
integration contributes a plugin internally.

## Register a plugin

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";
import { requestTracingPlugin } from "./src/plugins/request-tracing";

export default defineConfig({
  plugins: [requestTracingPlugin()],
});
```

## Interface

`definePlugin()` infers private setup state and request context across the plugin.

```ts
import { definePlugin } from "@farm.js/core";

export const frameworkPlugin = definePlugin({
  name: "framework-plugin",
  enforce: "pre",

  configure(config) {},
  setup({ env }) {
    return { startedAt: Date.now() };
  },

  runtime: {
    start({ state }) {},
    context({ request, state, req }) {
      return { pathname: new URL(request.url).pathname };
    },
    before({ request, ctx, state }) {},
    after({ response, ctx, state }) {},
    error({ error, ctx, state }) {},
    close({ reason, state }) {},
  },

  router: {
    discovered(route, { state }) {},
    generated(routes, { state }) {},
    before(route, { state }) {},
    after(result, { state }) {},
  },

  render: {
    before(render, { state }) {},
    html(html, render, { state }) {},
  },

  build: {
    before(bundle, { state }) {},
    configure(buildConfig, { state }) {},
    after(result, { state }) {},
  },

  dev: {
    server(viteServer, { state }) {},
    update(update, { state }) {},
  },

  client: {
    public: { release: "2026.07" },
    setup({ public: config }) {
      return { release: config.release };
    },
    navigation: {
      rendered({ state, to }) {
        console.log(state.release, to.pathname);
      },
    },
  },
});
```

Only define the groups your plugin needs.

| Surface     | Purpose                                                                            |
| ----------- | ---------------------------------------------------------------------------------- |
| `configure` | Transform Farm.js config before the development or production pipeline is created. |
| `setup`     | Create private, typed plugin state for one plugin manager.                         |
| `runtime`   | Wrap Web `Request` and `Response` handling.                                        |
| `router`    | Observe route discovery, generation, and matching.                                 |
| `render`    | Observe rendering or transform final HTML.                                         |
| `build`     | Run around bundling and configure the Nitro build.                                 |
| `dev`       | Access the Vite server and HMR updates.                                            |
| `client`    | Define browser setup, hydration, navigation, errors, performance, and cleanup.     |

## Complete lifecycle reference

### Plugin definition

| Property    | Required | Behavior                                                                               |
| ----------- | -------- | -------------------------------------------------------------------------------------- |
| `name`      | Yes      | Stable plugin identity. Package authors should namespace it, such as `acme:security`.  |
| `version`   | No       | Optional plugin version metadata for package authors and tooling.                      |
| `enforce`   | No       | Places the plugin in the `pre` or `post` ordering group. Omit it for normal order.     |
| `configure` | No       | Receives Farm.js config before pipeline creation and may return replacement config.    |
| `setup`     | No       | Runs once per plugin manager and returns private state inferred by every grouped hook. |
| `runtime`   | No       | Handles portable Web `Request` and `Response` lifecycle work.                          |
| `router`    | No       | Observes route discovery, route graph generation, and page matching.                   |
| `render`    | No       | Observes page rendering and may transform final HTML.                                  |
| `build`     | No       | Observes bundling and may configure the Nitro build.                                   |
| `dev`       | No       | Accesses the Vite development server and HMR updates.                                  |
| `client`    | No       | Defines the browser lifecycle and explicitly public client data.                       |

`configure` and `setup` both receive Farm.js's plugin context. `setup` additionally receives the
resolved `env`. Its returned state is private to that plugin instance and is not serialized to the
browser.

### Error reporters and parallel hooks

Farm.js dispatches `onError` differently from other parallel hooks:

- **`onError` waits for every reporter.** Framework `onError` dispatch invokes every selected
  reporter in plugin order and awaits all returned promises, even if another reporter throws or
  rejects. Reporters can run concurrently. After all settle, the first observed reporter failure is
  surfaced to the dispatch caller; startup and request handling report it separately from the
  original failure.
- **Other parallel hooks fail fast.** A synchronous throw stops dispatch before later hooks are
  invoked and rejects with the same thrown value. Farm.js still observes promises from
  already-started hooks so their later rejections are handled. This does not wait for or cancel
  that work; asynchronous failures retain normal `Promise.all` behavior.

Keep error reporters finite: they are awaited before the caller continues.

### Development server lifecycle

In development, a native Vite restart keeps the same Farm.js plugin runtime and instrumentation
alive. It does not rerun `setup` or dispose resources registered with `lifecycle.onShutdown()`.

Awaiting the Farm.js dev server's `close()` shuts it down in this order:

1. It waits for an in-progress restart.
2. It closes the current Vite server.
3. It awaits plugin cleanup and instrumentation shutdown, exactly once.

Cleanup errors reject `close()`. New restart requests are rejected once final shutdown begins.

#### When development startup fails

Development startup failures are sent to `onError` before cleanup. The phase says where startup
failed:

| Failure                                                                            | Reported with             |
| ---------------------------------------------------------------------------------- | ------------------------- |
| An error during creation                                                           | `phase: "createServer"`   |
| An error when listening (such as an occupied port) or when running `runtime.start` | `phase: "startDevServer"` |

A creation failure is not reported again by the startup wrapper. Async error hooks are awaited
while plugin resources are still available; a failed error hook does not prevent cleanup or replace
the startup error.

If initial development-server creation fails, including in `configureServer`, its returned post
hook, or middleware-mode `buildStart`, Farm.js awaits cleanup of the resources it has created
before rejecting:

- Vite's server, once `configureServer` begins, even if a Vite hook fails before the server is
  returned
- registered plugin shutdown hooks and disposers
- instrumentation

A failing `onError` hook or cleanup step is reported separately and does not replace the original
startup error or skip the remaining cleanup.

### Runtime hooks

| Hook                | Runs                                                         | May return                                                       |
| ------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------- |
| `runtime.start`     | Once when the runtime manager starts.                        | Nothing.                                                         |
| `runtime.endpoints` | On an exact application-relative path owned by the plugin.   | A Web `Response`.                                                |
| `runtime.context`   | At the start of every request.                               | A plain object merged into typed request `ctx`.                  |
| `runtime.before`    | Before Farm.js invokes the matched handler.                  | A replacement `Request`, a short-circuit `Response`, or nothing. |
| `runtime.after`     | After a handler or short circuit produces a response.        | A replacement `Response` or nothing.                             |
| `runtime.error`     | When runtime context, before, handler, or after work throws. | Nothing.                                                         |
| `runtime.close`     | During graceful shutdown in long-running Node output.        | Nothing.                                                         |

#### Which requests runtime hooks see

Runtime request hooks apply in development and production to:

- page, API, server-action, integration, docs, asset, and general requests
- Farm.js's built-in endpoints: `/.well-known/farmjs.json`, the API and AI catalogs, `/mcp`,
  `llms.txt`, `sitemap.xml`, Markdown mirrors, and OpenAPI routes

Direct `api` calls from [`createApiClients()`](/docs/api-client#server-callers) invoke an endpoint
inside the current request; they do not create another plugin request lifecycle. Endpoint
`middleware` still runs. Use endpoint middleware for authorization needed by both direct and HTTP
callers.

#### Plugin-owned endpoints

Use `runtime.endpoints` when a plugin owns a small exact URL and should not make unrelated static
pages dynamic:

- Endpoint paths are application-relative and automatically honor `basePath`.
- They do not accept route parameters or wildcards.
- If an endpoint shadows an app page or API route with a fixed path, route discovery warns with the
  plugin name, public path, and source file. If different files supply the API route's methods,
  each gets one warning. The endpoint still answers that URL.

### Runtime event values

| Value         | Available in                            | Meaning                                                                 |
| ------------- | --------------------------------------- | ----------------------------------------------------------------------- |
| `request`     | Endpoint, context, before, after, error | Current Web `Request`, including transformations from earlier plugins.  |
| `response`    | After                                   | Current Web `Response`, including transformations from earlier plugins. |
| `state`       | Every grouped hook                      | Private value returned by this plugin's `setup`.                        |
| `ctx`         | Before, after, error                    | Read-only merge of all plugin request-context results.                  |
| `req`         | Endpoint, context, before, after, error | Mutable request store shared with middleware and server rendering.      |
| `kind`        | Runtime request hooks                   | Request category such as `endpoint`, `page`, `api`, or `action`.        |
| `route`       | Runtime request hooks                   | Matched pathname, route pattern, and params when Farm.js has them.      |
| `path`        | Endpoint                                | Normalized application-relative endpoint path registered by the plugin. |
| `signal`      | Runtime request hooks                   | Abort signal for cancelled or disconnected requests.                    |
| `waitUntil()` | Runtime request hooks                   | Registers non-blocking work with hosts that support background tasks.   |
| `durationMs`  | After, error                            | Elapsed request time at that lifecycle phase.                           |

An app metadata route (`sitemap.ts`, `robots.ts`, `manifest.ts`, `llms.ts`, or a metadata image)
is an `asset` request whose `route.pattern` is the metadata route's, in development and production.

### Router hooks

| Hook                | Purpose                                                                      |
| ------------------- | ---------------------------------------------------------------------------- |
| `router.discovered` | Observe each page, layout, middleware, or API route as Farm.js discovers it. |
| `router.generated`  | Inspect the completed page/layout route summary.                             |
| `router.before`     | Observe a pathname and method before page-route matching.                    |
| `router.after`      | Inspect the match result, params, route pattern, and layouts.                |

Router hooks are useful for diagnostics, conventions, manifests, and instrumentation. They should
not silently replace application authorization or handler-level validation.

### Render hooks

| Hook            | Purpose                                           | May return                   |
| --------------- | ------------------------------------------------- | ---------------------------- |
| `render.before` | Observe the matched page before rendering starts. | Nothing.                     |
| `render.html`   | Inspect or transform the completed HTML document. | Replacement HTML or nothing. |

Adding `render.html` requires Farm.js to buffer the final document. Prefer `render.before` when
observation is enough and preserving streaming matters.

#### When render hooks run

Render hooks run for every page request, in development and production. A page request is either:

- a request a page route matches, or
- a `GET` or `HEAD` request that no API route, integration route, docs page, or app metadata route
  (`sitemap.ts`, `robots.ts`, `manifest.ts`, a metadata image) answers.

That includes:

- a config redirect and a route-file `redirect()` from `defineRoutes`
- a config rewrite, once, for the URL as requested, not again for its destination
- the generated `llms.txt`, `sitemap.xml`, and `robots.txt`
- the app manifest
- a Markdown mirror, and the page it reads
- the not-found page

Render hooks do not run when a `runtime.before` hook answers the request, and `render.html` sees
only HTML responses. The React Server Components pipeline does not run render hooks yet; see
[Server rendering](/docs/server-rendering#react-server-components).

#### Keep static pages static

A render hook may do something else for each visitor, so a plugin with one makes the server render
every page per request, also a page with `ssg = true`. When the hooks use nothing but the page's URL
and its HTML, declare `static: true`:

```ts
definePlugin({
  name: "acme:badge",
  render: {
    static: true,
    html: (html) => html.replace("</body>", '<script src="/badge.js" async></script></body>'),
  },
});
```

Static pages then stay files: the hooks run once, while the build renders the page. They still run
for each request of a dynamic page. Any other hook of the plugin that runs per request, such as
`runtime.before` or a `router` hook, keeps the pages on the server.

#### What render hooks see

- **The response may not be a page.** `render.before` runs before Farm.js resolves the request, so
  the response may be a redirect or a text file rather than a rendered page.
- **Check `routePattern` before page-only work.** The `routePattern` and `params` that
  `render.before` receives describe the page route the requested URL matches. `routePattern` is
  `null` when none does.
- **Hooks describe the requested URL.** The router and render hooks describe the requested URL
  even when a `runtime.before` hook returns a replacement `Request`. Farm.js routes and renders the
  replacement, and `runtime.after` sees it.

### Build hooks

| Hook              | Purpose                                                                           | May return                           |
| ----------------- | --------------------------------------------------------------------------------- | ------------------------------------ |
| `build.before`    | Observe the root, preset, output paths, and universal-build mode before bundling. | Nothing.                             |
| `build.configure` | Read or transform the Nitro build configuration.                                  | Replacement build config or nothing. |
| `build.after`     | Observe build success and resolved output information.                            | Nothing.                             |

### Development hooks

| Hook         | Purpose                                                      |
| ------------ | ------------------------------------------------------------ |
| `dev.server` | Access the created Vite development server.                  |
| `dev.update` | Observe changed files and invalidated module IDs during HMR. |

Development hooks do not run as part of the deployed request lifecycle.

## Client lifecycle

The optional `client` property keeps browser behavior under the same plugin identity and ordering
as its server hooks. Farm.js extracts the known lifecycle hooks into its generated browser runtime
without copying the server plugin, server setup state, or private environment values.

```ts
client: {
  public: {
    release: "2026.07",
  },
  setup({ public: config }) {
    return { release: config.release };
  },
  navigation: {
    rendered({ state, to }) {
      console.log(state.release, to.pathname);
    },
  },
},
```

Farm.js runs `client.setup` once, surrounds initial hydration, emits navigation phases from the
active router, isolates hook failures, aborts superseded navigation sessions, and closes plugins
during page hide or HMR disposal.

Only JSON-safe values in `client.public` enter the browser bundle. Server setup state, request
context, and private environment values never cross this boundary. See
[Client Plugins](/docs/plugins/client) for the complete interface and security model.

## Runtime flow

For each application request, Farm.js runs the runtime hooks in this order:

1. An exact `runtime.endpoints` match runs before ordinary request context and routing.
2. Otherwise, every `runtime.context` creates request-local values.
3. Every `runtime.before` runs in plugin order, before app
   [middleware](/docs/middleware). A `Response` returned here skips middleware.
4. App middleware runs, then Farm.js calls the page, API route, or integration handler.
   Integration routes answer before app middleware. A path under the API base path that no route
   matches gets Farm.js's JSON 404 here.
5. Every `runtime.after` can transform the response, including an endpoint response and a
   response app middleware answered with.
6. `runtime.error` observes an error if any preceding phase throws. See
   [Errors in the runtime flow](#errors-in-the-runtime-flow).

This order is the same in `farm dev` and in a production build. Runtime hooks use Web APIs, so the
same plugin works in development and universal production builds. The event includes `kind`, route
metadata, the request `AbortSignal`, and `waitUntil()` for background work supported by the host.

`runtime.before` may return a new `Request`, return a `Response` to short-circuit, or return
nothing. A short-circuit response still passes through `runtime.after`. `runtime.after` may return
a new `Response` or return nothing.

### Errors in the runtime flow

What happens depends on what throws:

- **A route throws.** When an API or integration route throws, `runtime.error` observes the throw,
  Farm.js answers `500`, and every `runtime.after` still sees that response.
- **A runtime hook throws.** A throw from `runtime.context`, `runtime.before`, or `runtime.after`
  skips the remaining `runtime.after` hooks and fails the request with a `500`.

A thrown route error reaches the flat `onError` hook once, with `phase: "runtime"` and `meta.kind`
naming the request kind (such as `"api"` or `"integration"`).

The `500` from a throwing hook is a new response. It carries your `headers()` config, but no header
or cookie that middleware or the route had set. Its body depends on the request:

| Request                                                | Body                                              |
| ------------------------------------------------------ | ------------------------------------------------- |
| Under the API base path, or in a `renderer: false` app | The JSON body `{"error":"Internal Server Error"}` |
| A page                                                 | A plain-text `Internal Server Error`              |

In production, a `500` from a hook that runs after the app answered (such as `runtime.after` or an
HTML transform) is sent with `Cache-Control: private, no-store` when middleware or a
`runtime.before` hook let the request through, as the response it replaces would be.

### Guards and shared caching

`runtime.before` runs for every request and may be a guard, so in production a response it lets
through is sent with `Cache-Control: private, no-store` instead of a shared policy, as for
[middleware](/docs/middleware#caching).

A plugin whose `before` decides nothing about access, such as logging or analytics, declares
`runtime: { cache: "public", before() {} }` to keep the app's shared caching.

### Rewritten requests

When a configured rewrite sends the request to an internal destination, every `runtime.before`
runs again with the destination `Request` and the same `ctx`. A guard on `/admin/*` therefore also
covers a rewrite that lands there.

`runtime.context` and `runtime.after` run once per request. Only that second `runtime.before` gets
the destination's `route`; every other runtime hook gets the `route` of the URL as requested.

### Endpoints and static files

An endpoint is intentionally isolated from `runtime.context` and `runtime.before`. Perform any
endpoint-specific authentication inside its handler. Global `runtime.after` and `runtime.error`
hooks still observe endpoint responses and failures.

Runtime hooks don't run for files in `public/`, which are served as static assets first; serve a
protected file from a route instead.

## State and context

There are three different kinds of plugin data:

| Value   | Lifetime       | Use                                                                                     |
| ------- | -------------- | --------------------------------------------------------------------------------------- |
| `state` | Plugin manager | Clients, compiled matchers, loggers, or other resources returned by `setup`.            |
| `ctx`   | One request    | Typed values returned by `runtime.context`.                                             |
| `req`   | One request    | A shared key/value store for plugins, middleware, integrations, and optional page data. |

Farm.js merges all `runtime.context` results before running `runtime.before`. Context keys must be
unique; Farm.js throws and names both plugins when two plugins return the same key.

`ctx` remains server-only. To expose a safe value to a page, write it to `req` explicitly:

```ts
runtime: {
  context({ req }) {
    const traceId = crypto.randomUUID();

    req.set("traceId", traceId, { exposeToPage: true });
    req.set("internalToken", "server-only");

    return { traceId };
  },
},
```

Only values marked `exposeToPage: true` appear in `props.context?.data`. Farm.js preserves the
request store when a plugin returns a transformed `Request`, buffers a request body, or clones a
request for production dispatch. Private values stay private; these replacements do not expose
them to page props or another request.

## Ordering

Set `enforce` only when hook order is part of the plugin contract:

```ts
definePlugin({ name: "auth-context", enforce: "pre" });
definePlugin({ name: "metrics" });
definePlugin({ name: "response-reporting", enforce: "post" });
```

Farm.js runs `pre` plugins first, normal plugins second, and `post` plugins last. Hooks that
transform a shared value run serially in that order.

Omit `enforce` for normal order. If a plugin supplies another value, such as `"normal"`, Farm.js
warns when loading the config and runs it with the normal plugins in registration order.

## Plugin or integration

| Choose      | When                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Integration | The extension represents a product or service and needs validated config, endpoints, typed callers, storage, or providers.                     |
| Plugin      | The extension changes framework requests, rendering, routing, builds, HMR, or global instrumentation.                                          |
| Both        | A product integration also needs framework hooks. Keep the product API in the integration and expose its framework behavior through `plugins`. |

## How the ecosystem composes

Plugins can be local to one repository, published as packages, bundled by a
[Farm.js layer](/docs/layers), or contributed internally by an integration. They all enter the same
ordered lifecycle.

```ts
import { defineConfig } from "@farm.js/core";
import { securityPlugin } from "@acme/farm-plugin-security";
import { tracingPlugin } from "@acme/farm-plugin-tracing";
import { routePolicyPlugin } from "./src/plugins/route-policy";

export default defineConfig({
  plugins: [
    securityPlugin({ csp: true }),
    tracingPlugin({ service: "storefront" }),
    routePolicyPlugin,
  ],
});
```

Each plugin owns its private `state`. At runtime, `ctx` is the read-only aggregate of plugin
context results, while `req` is the explicit mutable request store shared with other server
lifecycle code. Use stable, namespaced plugin names and context keys so independently published
plugins compose without hidden shared globals or collisions.

## Built-in plugins

Farm.js includes plugins for logging, compression, redirects, rewrites, headers, and environment
helpers. Register them from `@farm.js/core/plugin/server`.

### Compression

The production compression plugin negotiates Zstandard (`zstd`, feature-detected on Node runtimes
with built-in zstd support), Brotli, or gzip from `Accept-Encoding`. It runs on Node and Bun
servers; on edge runtimes such as Cloudflare Workers the platform compresses responses instead.
It is off on `aws-lambda` and `stormkit`, whose functions return text as a string and can't carry
compressed bytes in it. Let the CDN in front of the function, such as CloudFront, compress there.

When it compresses a response, the plugin streams the encoded response body, adds
`Vary: Accept-Encoding`, and removes the identity `Content-Length`.

#### Which responses are compressed

Compression applies to media types that actually shrink:

- every `text/*` type
- `application/json`, `application/javascript`, `application/xml`, `application/wasm`,
  `application/ndjson`, and `application/x-ndjson`
- any `+json` or `+xml` type, such as `image/svg+xml` or `application/manifest+json`
- the uncompressed font formats: `font/ttf`, `font/otf`, and `application/vnd.ms-fontobject`

The plugin leaves these responses unchanged:

- **Already compressed payloads.** Images, video, audio, archives, PDFs, Office documents,
  `font/woff`, `font/woff2` and `application/octet-stream` are streamed through untouched, with
  their identity `Content-Length` and strong `ETag` intact.
- **No `Content-Type`.** A response with no `Content-Type` is left alone, since its bytes may
  already be compressed. Set a `Content-Type` when a route returns text that should be compressed.
- **Small bodies.** A body under 1 KB is sent as it is, with its `Content-Length`: compressing a
  small JSON answer costs more CPU than the bytes it saves.
- **Encoded, partial, `no-transform` and event-stream responses.** Responses that are already
  encoded, partial, marked `no-transform`, or sent as server-sent events are left unchanged.

#### Compression levels and streaming

A body that is already complete when the route returns, such as `Response.json()` or a string, is
compressed in one call. A streamed body is compressed chunk by chunk. Zstandard, Brotli, and gzip
all flush each chunk so streaming content can arrive before the response finishes.

Dynamic Brotli responses use compression quality 5 and dynamic Zstandard responses use level 3 to
balance response latency and transfer size. Gzip keeps its existing compression level. These
settings do not change precompressed static assets or compression managed by a deployment
platform.

### Request logging

`createLoggerPlugin` writes one line per request through the portable `runtime.after` hook, so it
behaves the same in development, Node output, and edge runtimes. The development server already
prints its own `[FARM]` line for every request, so Farm.js does not register the logger for you;
add it when you want structured output, redaction, or sampling.

```ts
import { defineConfig } from "@farm.js/core";
import { createLoggerPlugin } from "@farm.js/core/plugin/server";

export default defineConfig({
  plugins: [
    createLoggerPlugin({
      headers: ["user-agent", "x-request-id"],
      redact: ["x-session"],
      sample: 0.25,
    }),
  ],
});
```

| Option    | Default                           | Description                                                                                                                                               |
| --------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`  | `"text"` in dev, `"json"` in prod | `text` prints `GET /about 200 12ms`; `json` prints one `{ time, level, method, path, status, durationMs, headers? }` object per line for log collectors.  |
| `headers` | none                              | Request headers to include in each entry. Nothing is logged from the request unless it is listed here.                                                    |
| `redact`  | built-in list                     | Header and query-string names, matched case-insensitively, whose values are logged as `[redacted]`. These add to the built-in list below.                 |
| `sample`  | `1`                               | Fraction of requests to log, from `0` to `1`. Responses with a `5xx` status are always logged, so sampling thins routine traffic without hiding failures. |

The built-in redaction list is `authorization`, `cookie`, `set-cookie`, `proxy-authorization`,
`x-api-key`, `api_key`, `apikey`, `access_token`, `token`, `password`, and `secret`. It applies to
query-string values in the logged path and to any header you select with `headers`; repeated keys
and the original encoding of other query values are preserved.

`4xx` responses log at level `warn` and `5xx` responses at `error` (written to `stderr`);
everything else is `info`.

The `beforeRequest` and `afterResponse` callback options are deprecated. They register the flat
hooks of the same names, which only `farm dev` calls; a production build never runs them. Write a
plugin with `runtime.before` or `runtime.after` instead.

## Legacy hooks

The flat request hooks `beforeRequest`, `afterResponse`, `beforeApiHandler`, and `afterApiHandler`
run only in `farm dev`, where the Vite development server calls them. Move that work to
`runtime.before` and `runtime.after`.

The production server never calls the flat request hooks, on Node or any other target, so a plugin
that relies on them does nothing once deployed. It runs `runtime.before` and `runtime.after` for
pages, API routes, and other responses, not only API handlers.

An app on React's own server components engine (`serverComponents: { mode: "rsc" }`) runs neither
the flat request hooks nor the `runtime` hooks; see
[Server rendering](/docs/server-rendering#react-server-components).

Other flat hooks such as `afterRender`, `beforeBundle`, and `shutdown` remain supported. They are
deprecated where a structured equivalent exists. New plugins should use the grouped interface; do
not define both versions of the same phase in one plugin because Farm.js will run both.

## Production checklist

- Give every plugin a stable, namespaced `name`.
- Keep per-request hooks fast and cancellation-aware.
- Return a new `Request` or `Response` instead of mutating Web objects.
- Never place credentials or secrets in page-exposed request data.
- Use `waitUntil()` only for work that may safely outlive the response.
- Make `runtime.error` resilient; an error reporter must not hide the original failure.
- Release timers, sockets, and watchers in `runtime.close`. Long-running Node output invokes it for
  handled shutdown signals; serverless and edge hosts remain platform-specific.
- Test server and client hook ordering, short circuits, transformed bodies and headers, context
  collisions, hydration, SPA navigation, and production output.

Continue with [Create a Plugin](/docs/plugins/create-plugin) for complete examples.
