---
title: "Create a Plugin"
description: "Build a typed Farm.js plugin with private state, request context, Web Request transforms, and framework lifecycle hooks."
section: "Plugin Ecosystem"
---

# Create a Plugin

Build a plugin when behavior belongs to the framework rather than one product integration. Good examples include request tracing, security policy, HTML transforms, route analysis, deployment adapters, development tooling, and global instrumentation.

Import `definePlugin` from `@farm.js/core/plugin`. The package root also loads Farm.js's React
client, so a plugin that imports it fails in a [backend-only app](/docs/backend) without React.
Use `isFarmRendererDisabled(config.renderer)` from `@farm.js/core/renderer` in `configure` when a
plugin only makes sense for rendered pages, and fail with a message that names `renderer: false`.

## Options reference

Every option a plugin can set. The sections below show each one in use.

| Option                                      | Runs in           | What it is for                                                                  |
| ------------------------------------------- | ----------------- | ------------------------------------------------------------------------------- |
| `name` (required)                           | -                 | Unique id, used in errors, devtools, `dependsOn`, and `farm <name> migrate`.    |
| `version`                                   | -                 | The plugin's own version, shown in diagnostics.                                 |
| `enforce`                                   | -                 | `"pre"` or `"post"`: run before or after plugins without `enforce`.             |
| [`options`](#validate-options)              | config load       | A Standard Schema for the app's options; `definePlugin` then returns a factory. |
| [`configure`](#transform-config)            | dev, build        | Change the Farm.js config before the pipeline is created.                       |
| [`setup`](#a-complete-runtime-plugin)       | dev, build, start | Create private state, passed to every hook as `state`.                          |
| [`runtime`](#runtime-hooks)                 | dev, production   | Own endpoints, add request context, rewrite requests and responses.             |
| [`router`](#observe-routes)                 | by hook           | Discovery in dev and build (middleware in dev only). Page matching on requests. |
| [`render`](#transform-rendered-html)        | dev, production   | Run before a page renders, or rewrite its HTML.                                 |
| [`build`](#extend-builds)                   | production build  | Run around the build and change the Nitro build config.                         |
| [`dev`](#development-hooks)                 | development       | Use the Vite dev server and react to file updates.                              |
| [`client`](#add-browser-behavior)           | browser           | Hydration, navigation, browser error, performance, and cleanup hooks.           |
| [`routes`](#typed-api-routes)               | dev, production   | Typed API routes without files in `src/app`.                                    |
| [`schema`](/docs/plugins/schema-tables)     | CLI, runtime      | Tables the plugin stores data in, created by `farm <name> migrate`.             |
| [`database`](/docs/plugins/schema-tables)   | CLI, runtime      | Where those tables live when not in the app's `storage.client`.                 |
| [`dependsOn`](#depend-on-another-plugin)    | config load       | Plugins or integrations this one needs; the config fails without them.          |
| [`migrations`](/docs/plugins/schema-tables) | CLI               | Table changes Farm.js can't infer, such as a renamed column.                    |

Plugins run in three groups: `enforce: "pre"`, then plugins without `enforce`, then `"post"`.
Within a group they run in the order they appear in `plugins`.

### Runtime hooks

Each runtime hook receives one event with `request`, `req` (the shared request store), `state`,
`kind` (`"page"`, `"api"`, `"action"`, `"endpoint"`, ...), `route`, `signal`, `waitUntil()`,
`config`, `isDev`, and `isProd`. `before`, `after`, and `error` also get `ctx`.

| Hook        | Called                                                    | Returns                                                                 |
| ----------- | --------------------------------------------------------- | ----------------------------------------------------------------------- |
| `endpoints` | (an array) exact paths the plugin answers itself          | Each `handler` returns a `Response`                                     |
| `start`     | Once, when the runtime starts                             | Nothing                                                                 |
| `context`   | At the start of each request                              | A plain object merged into `ctx`, or nothing                            |
| `before`    | Before Farm.js's route handler                            | A new `Request` to replace it, a `Response` to answer early, or nothing |
| `after`     | After a response exists, including early answers          | A new `Response` to replace it, or nothing                              |
| `error`     | When the request throws (also gets `error`, `durationMs`) | Nothing                                                                 |
| `close`     | Once, when the runtime shuts down (gets `reason`)         | Nothing                                                                 |

API and integration requests follow the same contract in `farm dev` and in a production build:

- `before` runs before app middleware, and `after` also sees a response middleware answers with.
  Integration routes answer before app middleware.
- A path under the API base path that no route matches still runs `context` and `before`, so a
  guard can answer it, and `after` sees Farm.js's JSON 404 or the guard's early answer.
- When an API or integration route throws, Farm.js answers `500`. `error` runs first with the thrown
  value, then `after` runs with that `500` response. The flat `onError` hook gets the throw once,
  with `phase: "runtime"`.
- A throw from a `context`, `before`, or `after` hook runs `error`, skips the remaining `after`
  hooks, and answers `500` with Farm.js's JSON body `{"error":"Internal Server Error"}`. A page
  request gets a plain-text `Internal Server Error` instead, unless the app sets `renderer: false`.

### Router, render, build, and dev hooks

These hooks receive their payload, then a context with `state`, `config`, `isDev`, and `isProd`.

| Hook                | Receives                                                       | Returns                      |
| ------------------- | -------------------------------------------------------------- | ---------------------------- |
| `router.discovered` | One page, layout, or API route record (middleware in dev only) | Nothing                      |
| `router.generated`  | `{ routes, pageCount, layoutCount }`                           | Nothing                      |
| `router.before`     | `{ pathname, method }` before page-route matching              | Nothing                      |
| `router.after`      | `{ pathname, matched, routePattern, params, layoutPatterns }`  | Nothing                      |
| `render.before`     | `{ pathname, method, routePattern, params }`                   | Nothing                      |
| `render.html`       | The rendered HTML, then the render info                        | New HTML, or nothing         |
| `build.before`      | `{ root, preset, universal, distDir, outputDir }`              | Nothing                      |
| `build.configure`   | The Nitro build config                                         | A changed config, or nothing |
| `build.after`       | The build info plus `success`                                  | Nothing                      |
| `dev.server`        | The Vite dev server                                            | Nothing                      |
| `dev.update`        | `{ file, modules }`                                            | Nothing                      |

### Other supported hooks

| Hook              | Called                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `configResolved`  | In development, once the dev server's config is final                                                     |
| `onError`         | When Farm.js reports an error, with `phase` (such as `"runtime"` or `"render-page"`), `error`, and `meta` |
| `afterNitroBuild` | After the Nitro production build, with `{ root, preset, distDir, outputDir, serverDir }`                  |

`serverDir` is the folder Nitro wrote the server to for the target, such as
`.vercel/output/functions/__nitro.func` on Vercel. Write files the server reads at runtime there.

## Typed API routes

Plugins can own API handlers without creating files in the app's routing directory. Declare
them in `routes`, using the same API request pipeline as file routes:

```ts
import { definePlugin } from "@farm.js/core/plugin";
import { z } from "zod";

export const projectRoutes = definePlugin({
  name: "acme:project-routes",
  routes: ({ route }) => {
    const project = route.scope("/api/projects/[projectId]");

    return [
      project.post("uploads/[uploadId]", {
        input: {
          params: z.object({ projectId: z.string(), uploadId: z.string() }),
          body: z.object({ title: z.string().trim().min(1) }),
          query: z.object({ view: z.enum(["summary", "full"]).default("summary") }),
          headers: z.object({ "x-request-id": z.string().optional() }),
        },
        output: z.object({ id: z.string(), title: z.string() }),
        handler(_request, { input }) {
          return { id: input.params.uploadId, title: input.body.title };
        },
      }),
    ];
  },
});
```

Register `projectRoutes` in `defineConfig({ plugins: [projectRoutes] })`. Farm.js mounts
`POST /api/projects/[projectId]/uploads/[uploadId]`. Scopes are immutable prefix builders;
they do not register a route until you return a method definition. Nested scopes work too.
Paths must be literal, canonical `/api` paths without query strings or trailing slashes.

Use `definePlugin()` and retain its inferred return type: annotating the value as the broad
`FarmPlugin` type erases its route literals. The factory and handlers stay server-only. See
[scoped API callers](/docs/api-client#scoped-dynamic-routes) for the generated browser/server caller.
Existing provider integration route factories are unchanged; `routes` here adds handlers to the
plugin interface, not a second integration registry.

### Input and output schemas

All `input` fields and `output` are optional. Zod and Standard Schema validators are supported,
including asynchronous refinements and transformations. Handlers receive parsed values and
defaults; callers use the schema's input type for bodies, query strings, and headers. URL
parameters remain strings (or arrays of strings for catch-alls) on the caller side. A params
schema must describe the named parameters in the complete composed path.

How validation behaves on each side of the handler:

- **Invalid input** produces a JSON `400` response before endpoint middleware or the handler
  runs. Malformed JSON and the configured request body size limit retain the normal API
  behavior.
- **Plain JSON handler results** are validated and transformed by the optional `output` schema.
  An output validation failure is a server error, not a client `400`.
- **Raw `Response` results** bypass output validation so cookies, files, and streams are not
  consumed or rewritten. Do not use `output` to claim a type for arbitrary raw response bodies.

When [`openapi`](/docs/openapi) is enabled, plugin routes appear in the generated document with
their input schemas. A route definition accepts the same `openapi` metadata as `createEndpoint`,
for example `openapi: { hidden: true }` for a route that should stay out of it.

### Authorization and request handling

Use the existing endpoint `middleware` array for authentication and authorization. A scoped
project ID is routing data, not proof that the caller owns the project. Runtime plugin hooks,
app middleware, HEAD/405 handling, and response headers still apply in development and Nitro
production output.

### When routes are registered

Route factories run synchronously during discovery/build and again at production startup.
Keep paths and methods stable across environments; put per-request decisions in handlers or
middleware. Production checks the runtime table against the build manifest.

- **Shared paths.** File and plugin routes may contribute different methods to the same path;
  duplicate methods and equivalent dynamic shapes fail registration.
- **Universal builds only.** Plugin routes require the default universal production build; the
  legacy `universal: false` build fails with an actionable error instead of silently omitting
  these handlers.
- **After changing a config-owned plugin factory,** restart the dev server and run
  `farm generate` to refresh checked-in artifacts.
- **Not in this initial API:** request-driven registration and hot replacement of config-owned
  plugin state.

## A complete runtime plugin

This plugin creates typed private state, derives typed context for every request, forwards a request ID to the handler, and adds the ID to the response.

**src/plugins/request-tracing.ts**

```ts
import { definePlugin } from "@farm.js/core/plugin";
import { randomUUID } from "node:crypto";

type RequestTracingOptions = {
  header?: string;
};

export function requestTracingPlugin(options: RequestTracingOptions = {}) {
  return definePlugin({
    name: "acme:request-tracing",

    setup() {
      return {
        header: options.header ?? "x-request-id",
      };
    },

    runtime: {
      context({ request, req, state }) {
        const requestId = request.headers.get(state.header) ?? randomUUID();

        req.set("requestId", requestId, { exposeToPage: true });
        return { requestId };
      },

      before({ request, ctx, state }) {
        const headers = new Headers(request.headers);
        headers.set(state.header, ctx.requestId);
        return new Request(request, { headers });
      },

      after({ response, ctx, state }) {
        const headers = new Headers(response.headers);
        headers.set(state.header, ctx.requestId);

        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      },

      error({ error, ctx }) {
        console.error("Request failed", {
          requestId: ctx.requestId,
          error,
        });
      },
    },
  });
}
```

`state.header`, `ctx.requestId`, and their return types are inferred without manually supplying generics.

## Register it

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";
import { requestTracingPlugin } from "./src/plugins/request-tracing";

export default defineConfig({
  plugins: [
    requestTracingPlugin({
      header: "x-acme-request-id",
    }),
  ],
});
```

Use a factory when consumers need options. Return `definePlugin()` directly so inference is preserved.

## Add browser behavior

Add `client` when the same framework plugin needs hydration, navigation, browser error, performance, or cleanup hooks. Define those hooks in the same plugin object.

```ts
export function requestTracingPlugin(options: RequestTracingOptions = {}) {
  return definePlugin({
    name: "acme:request-tracing",

    // Server lifecycle hooks stay here.
    runtime: {
      context() {},
    },

    client: {
      public: {
        header: options.header ?? "x-request-id",
      },

      setup({ public: config }) {
        return { header: config.header, navigations: 0 };
      },

      navigation: {
        rendered({ state, to }) {
          state.navigations += 1;
          console.log(state.header, to.pathname);
        },
      },
    },
  });
}
```

Farm.js extracts the client hooks and generates their runtime registration in development and production. Do not put secrets in `client.public`; it is embedded in application JavaScript. Client hooks cannot close over surrounding server values, so use event data, browser globals, dynamic imports inside a hook, and state returned by `client.setup`. Read [Client Plugins](/docs/plugins/client) for every hook, lifecycle order, cancellation behavior, and packaging rules.

## Choose the plugin's scope

Start local, then package the plugin when more than one application needs the same framework behavior.

| Scope              | Use it for                                                                      |
| ------------------ | ------------------------------------------------------------------------------- |
| Local plugin       | One application's route policy, diagnostics, or temporary framework experiment. |
| Published plugin   | Reusable tracing, security, rendering, build, or development behavior.          |
| Layer plugin       | Organization defaults shipped together with shared config and integrations.     |
| Integration plugin | Low-level framework behavior required internally by one product integration.    |

A published plugin should expose an options factory and keep its setup state private:

**packages/farm-plugin-security/src/index.ts**

```ts
import { definePlugin } from "@farm.js/core/plugin";

export interface SecurityPluginOptions {
  frameAncestors?: string;
}

export function securityPlugin(options: SecurityPluginOptions = {}) {
  return definePlugin({
    name: "acme:security",
    version: "1.0.0",

    setup() {
      return {
        frameAncestors: options.frameAncestors ?? "'none'",
      };
    },

    runtime: {
      after({ response, state }) {
        const headers = new Headers(response.headers);
        headers.set("x-content-type-options", "nosniff");
        headers.set("content-security-policy", `frame-ancestors ${state.frameAncestors}`);

        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      },
    },
  });
}
```

Keep the public surface small: export the factory, its options, and any intentionally shared types. Consumers should not need to understand the plugin's internal state or lifecycle wiring.

## Validate options

A typed factory already gives the app autocomplete. To also check options at runtime, declare them on the plugin with a [Standard Schema](https://standardschema.dev) (Zod, Valibot, ArkType, and others). `definePlugin` then returns the factory for you:

```ts
import { definePlugin } from "@farm.js/core/plugin";
import { z } from "zod";

export const securityPlugin = definePlugin({
  name: "acme:security",
  options: z.object({
    frameAncestors: z.string().default("'none'"),
    reportUri: z.url().optional(),
  }),
  runtime: {
    after({ response, state }) {
      const headers = new Headers(response.headers);
      headers.set("content-security-policy", `frame-ancestors ${state.frameAncestors}`);
      return new Response(response.body, { status: response.status, headers });
    },
  },
});
```

Apps pass typed options as usual:

```ts
plugins: [securityPlugin({ frameAncestors: "'self'" })];
```

One schema gives you three things:

- The app gets the schema's input type: options autocomplete, and wrong or unknown options are type errors.
- The plugin receives the parsed options, with defaults applied. Without a `setup`, they are the plugin's `state`, so every hook reads `state.frameAncestors`.
- Invalid options throw a `FarmPluginOptionsError` while the config loads, listing each problem, instead of failing later inside a hook.

When the plugin needs to build something from its options, `setup` and `configure` receive them, and `setup`'s return value becomes the state:

```ts
export const reporting = definePlugin({
  name: "acme:reporting",
  options: z.object({ endpoint: z.url(), sampleRate: z.number().default(1) }),
  setup({ options }) {
    return { client: createReporter(options.endpoint, options.sampleRate) };
  },
});
```

When every option is optional, the factory can be called without arguments: `securityPlugin()` validates `{}`. Plugins are created while the config loads, so the schema must validate synchronously; asynchronous refinements are rejected.

## Depend on another plugin

A plugin that needs another one says so with `dependsOn`, by name (`farm:teams`
or `teams`) or integration key:

```ts title="src/index.ts"
export function billing() {
  return definePlugin({ name: "farm:billing", dependsOn: ["teams"] /* ... */ });
}
```

The app's config then fails to load, before anything runs, when a dependency is
missing:

```
Plugin "farm:billing" depends on "teams", which is not configured.
Add it to `plugins` (or `integrations`) in farm.config.
```

A plugin that lists itself, or plugins that depend on each other in a cycle,
fail the same way.

## Transform config

`configure` runs after Farm.js loads the app config and before it creates the development or production pipeline. Return only when the plugin needs to replace the current value.

```ts
export const observabilityDefaults = definePlugin({
  name: "acme:observability-defaults",

  configure(config) {
    return {
      ...config,
      observability: config.observability ?? {
        events: true,
        runtime: true,
      },
    };
  },
});
```

Keep config transforms deterministic. Use `enforce: "pre"` or `enforce: "post"` only when another plugin's output is part of your contract.

## Own an exact endpoint

Use `runtime.endpoints` when a plugin owns a small HTTP surface such as a health probe or provider
callback. Paths are application-relative and Farm.js applies `basePath` automatically.

```ts
export const statusPlugin = definePlugin({
  name: "acme:status",

  runtime: {
    endpoints: [
      {
        path: "/status",
        handler({ request }) {
          if (request.method !== "GET") {
            return new Response(null, { status: 405 });
          }
          return Response.json({ status: "ok" });
        },
      },
    ],
  },
});
```

Endpoint paths are exact and cannot contain parameters, wildcards, query strings, or hashes. They
run before ordinary request context and routing, so keep endpoint-specific authorization in the
handler. Responses still pass through `runtime.after`, and failures reach `runtime.error`.

## Short-circuit a request

Return a `Response` from `runtime.before` to skip Farm.js's route handler. The response still passes through every `runtime.after` hook.

```ts
export const maintenancePlugin = definePlugin({
  name: "acme:maintenance",

  runtime: {
    before({ request }) {
      const url = new URL(request.url);

      if (process.env.MAINTENANCE === "1" && !url.pathname.startsWith("/health")) {
        return Response.json({ error: "Service temporarily unavailable" }, { status: 503 });
      }
    },
  },
});
```

Authorization plugins may reject requests here, but handlers should still enforce resource-level permissions close to protected data.

## Background work and cancellation

Every runtime event includes the request `signal` and `waitUntil()`.

```ts
runtime: {
  after({ request, response, durationMs, signal, waitUntil }) {
    if (!signal.aborted) {
      waitUntil(
        metrics.write({
          pathname: new URL(request.url).pathname,
          status: response.status,
          durationMs,
        }),
      );
    }
  },
},
```

Do not use `waitUntil()` for work the response depends on. Await required writes in the hook itself.

## Observe routes

`farm dev` and `farm build` report pages and layouts through `router.discovered`, call
`router.generated` with their counts and records, then report API routes. Both report them after
`setup` has run, so the hooks receive its state. A whole-build cache hit skips discovery. Apps with
configured plugins always run the full build.

```ts
export const routeReportPlugin = definePlugin({
  name: "acme:route-report",

  setup() {
    return { discovered: 0 };
  },

  router: {
    discovered(route, { state }) {
      state.discovered += 1;
      if (route.kind === "page" || route.kind === "layout") {
        console.log(route.kind, route.pattern);
      } else {
        console.log(route.kind, route.path);
      }
    },

    generated(summary, { state }) {
      console.log("Route entries", state.discovered);
      console.log("Pages", summary.pageCount);
    },

    after(result) {
      if (!result.matched) {
        console.log("Page miss", result.pathname);
      }
    },
  },
});
```

Narrow with `route.kind` before reading kind-specific fields. Only the dev server reports
middleware and its handler count. `router.before` and `router.after` run only when the dev or
production server handles a page request.

## Transform rendered HTML

Use `render.before` for route-aware setup and `render.html` to return changed HTML.

```ts
export const htmlMarkerPlugin = definePlugin({
  name: "acme:html-marker",

  render: {
    html(html, render) {
      if (render.pathname.startsWith("/docs")) {
        return html.replace("</head>", '<meta name="docs-runtime" content="farm"></head>');
      }
    },
  },
});
```

HTML transforms require Farm.js to buffer the rendered document before sending it. Keep streaming intact by using `render.before` when no HTML rewrite is required.

## Extend builds

Build hooks receive the state returned by `setup`.

```ts
export const deploymentReportPlugin = definePlugin({
  name: "acme:deployment-report",

  setup() {
    return { startedAt: Date.now() };
  },

  build: {
    before(bundle, { state }) {
      console.log("Building", bundle.preset, state.startedAt);
    },

    configure(nitroConfig) {
      return {
        ...nitroConfig,
        sourceMap: true,
      };
    },

    after(result) {
      console.log("Build complete", result.success);
    },
  },
});
```

`setup` can run in a build manager and again in a deployed runtime. Keep it deterministic and avoid assuming it represents one global process forever.

## Development hooks

```ts
export const devInspectorPlugin = definePlugin({
  name: "acme:dev-inspector",

  dev: {
    server(vite) {
      console.log("Dev server", vite.config.root);
    },

    update(update) {
      console.log("Updated", update.file, update.modules);
    },
  },
});
```

Development hooks are not bundled into the production request lifecycle.

## Start and close resources

Use `runtime.start` for runtime-only startup and `runtime.close` for plugin cleanup. Long-running Node and Bun output completes startup before listening and invokes close after active requests and streams drain, including handlers whose client disconnected, or once `server.gracefulShutdownTimeout` elapses.

```ts
export const queuePlugin = definePlugin({
  name: "acme:queue",

  setup() {
    return { client: createQueueClient() };
  },

  runtime: {
    async start({ state }) {
      await state.client.connect();
    },

    async close({ state, reason }) {
      await state.client.close();
      console.log("Queue closed", reason);
    },
  },
});
```

Use `context.lifecycle.onShutdown()` when setup creates a resource that should be disposed independently of the plugin's structured runtime hooks:

```ts
export const redisPlugin = definePlugin({
  name: "acme:redis",

  setup({ lifecycle }) {
    const redis = createRedisClient();
    lifecycle.onShutdown(() => redis.quit());
    return { redis };
  },
});
```

Farm.js runs registered disposers once, in reverse registration order, after attempting every plugin shutdown hook. One failing hook does not prevent later hooks or resource disposers from running.

Request-driven serverless and edge hosts may initialize lazily and may not expose a reliable shutdown event. Correctness must not depend solely on cleanup hooks there; use transactions, leases, and idempotent queue handling for externally visible work.

## Context rules

- `runtime.context` must return a plain object or nothing.
- Farm.js merges context from all plugins before `runtime.before`.
- Duplicate top-level context keys fail the request and name both owners.
- `ctx` is server-only and read-only at the top level.
- `req` is the shared mutable request store.
- Only `req.set(key, value, { exposeToPage: true })` exposes data to page props.
- Returning a new `Request` preserves both `ctx` and `req` for later hooks.

## Legacy compatibility

Flat hooks continue to work for existing plugins, with the request-hook and `transformPage`
exceptions below:

| Legacy hook                                                       | Structured hook                   |
| ----------------------------------------------------------------- | --------------------------------- |
| `init`                                                            | `setup`                           |
| `config`                                                          | `configure`                       |
| `ready` / `shutdown`                                              | `runtime.start` / `runtime.close` |
| `beforeRequest` / `beforeApiHandler`                              | `runtime.before`                  |
| `afterResponse` / `afterApiHandler`                               | `runtime.after`                   |
| `routeDiscovered` / `middlewareDiscovered` / `apiRouteDiscovered` | `router.discovered`               |
| `routesGenerated`                                                 | `router.generated`                |
| `beforeRouteMatch` / `afterRouteMatch`                            | `router.before` / `router.after`  |
| `beforeRender`                                                    | `render.before`                   |
| `afterRender` / `transformHTML`                                   | `render.html`                     |
| `transformPage` (never runs)                                      | `render.before` or `render.html`  |
| `buildStart` / `beforeBundle`                                     | `build.before`                    |
| `buildEnd` / `afterBundle`                                        | `build.after`                     |
| `beforeNitroBuild`                                                | `build.configure`                 |
| `devServerCreated` / `hmrUpdate`                                  | `dev.server` / `dev.update`       |

`buildStart` runs only when `farm dev` starts and `build.before` runs only in `farm build`, so
moving one to the other changes which command runs it. Move startup work that both commands need
to `setup`, or to `dev.server` when only `farm dev` needs it. `farm build` skips `setup` and
`build.before` when it reuses a cached build.

`beforeRequest`, `afterResponse`, `beforeApiHandler`, and `afterApiHandler` run only in `farm dev`;
the production server never calls them, so move them before you deploy. `runtime.before` and
`runtime.after` run in development and production, for pages and every other response as well as
API handlers.

`transformPage` never runs: Farm.js does not call it when rendering pages, and a plugin that declares
it logs a warning. Move the work to `render.before`, which receives request metadata before a page
renders, or `render.html`, which transforms the rendered HTML. Neither replaces the page component.

Do not define both the legacy and structured form of the same phase in one plugin. Farm.js intentionally executes both for compatibility.

## Testing checklist

`createPluginTestHarness` from `@farm.js/core/testing` runs plugins through the same plugin
runtime the server uses, so hook order, `setup` state, `runtime.context` merging, short circuits,
and error hooks behave as they do in an app. It needs no test runner or server.

```ts
import { createPluginTestHarness } from "@farm.js/core/testing";
import { expect, it } from "vitest";
import { securityPlugin } from "./index";

it("adds security headers to every response", async () => {
  const plugin = securityPlugin({ frameAncestors: "'self'" });
  const harness = createPluginTestHarness({ plugins: [plugin] });

  const response = await harness.fetch("/admin");
  expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
  expect(await harness.state(plugin)).toEqual({ frameAncestors: "'self'" });

  // Runs runtime.close, then lifecycle.onShutdown cleanups in reverse order.
  await harness.close();
});
```

`harness.html(html, render?)` runs `render.before`, the legacy `transformHTML`, and `render.html`
on a page, with `setup` state, and returns the transformed HTML.

`harness.fetch(path, requestOptions?, { handler, kind, route, waitUntil })` takes the same
request options as `createTestRequest`, or a `Request`. Without a `handler`, requests that no
endpoint or `runtime.before` answers get an empty `200`. A hook or handler error is rethrown after
`runtime.error` runs. `harness.state(plugin)` returns what `setup` returned. Pass `dev: true` to
run with `isDev`, and `config` to set `context.config`.

- Verify `setup` state and `runtime.context` inference with a type test.
- Test `pre`, normal, and `post` hook order.
- Test transformed requests, responses, status codes, headers, and bodies.
- Test a `runtime.before` short circuit and confirm `runtime.after` still runs.
- Test context-key collisions and error-hook failures.
- Test page HTML transforms separately from API responses.
- Test client hydration, navigation, cancellation, browser errors, and reverse-order cleanup when the plugin has a client module.
- Run the plugin against both the dev server and a production preset build.
