---
title: "Configuration"
description: "Use farm.config.ts as the single project control plane for source paths, integrations, docs, KV storage, database clients, deployment, and framework behavior."
section: "Start"
---

# Configuration

Use farm.config.ts as the single project control plane for source paths, integrations, docs, KV
storage, database clients, deployment, and framework behavior.

## Define config

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  deploy: {
    target: "vercel",
  },
  docs: {
    entry: "/docs",
  },
  md: {
    expose: ["/", "/pricing"],
    cache: 60,
  },
  mdx: {
    components: "./src/markdown-components.tsx",
  },
  theme: {
    default: "system",
  },
});
```

`srcDir` defaults to `"src"`. Set it only when the application source lives somewhere else.

`defineConfig` is the canonical Farm.js helper. `defineFarmConfig` remains available as a
deprecated exact alias for existing applications.

### Config file names

Farm.js reads the first of these files it finds in the app root, in this order, left to right:

1. `farm.config.ts`, `farm.config.mts`, `farm.config.js`, `farm.config.mjs`
2. `config.ts`, `config.mts`, `config.js`, `config.mjs`
3. `farm.config.tsx`, `farm.config.cts`, `farm.config.jsx`, `farm.config.cjs`
4. `config.tsx`, `config.cts`, `config.jsx`, and `config.cjs`

A `.cjs` config may assign `module.exports` instead of using `export default`. When none exists,
`farm build` names the folder it searched and these file names.

### Unknown keys and load errors

When `farm dev`, `farm build`, or another command resolves the config, Farm.js checks the
top-level keys and the keys directly under `experimental` after merging layers. It warns once per
unknown key and suggests a correction when there is one close match. For example,
`trailingSlashes` suggests `trailingSlash`.

A build cache hit can skip config resolution. Use `FARM_BUILD_CACHE=0 farm build` to see the
warnings on stderr.

When the config or a local module it imports throws during loading, `farm dev` and `farm build`
include the first source location they can map in the error message, such as `src/site.ts:3:11`.
The same location appears when a config edit fails to load.

### Paths next to the config

`import.meta.dirname`, `import.meta.filename`, `import.meta.url`, `__dirname`, and `__filename` name
the file they are written in, in the config and in a local module it imports:

```ts title="farm.config.ts"
import path from "node:path";
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  vite: { resolve: { alias: { "~": path.resolve(import.meta.dirname, "src") } } },
});
```

The production server runs the config again when it needs its middleware, plugins, integrations, or
storage. The build output holds the config's imports, but not a file the config reads, and there
`import.meta` names the built server file. Import such a file instead, as in
`import pkg from "./package.json"`.

### Programmatic development servers

Without a config file, `createServer` and `startDevServer` from `@farm.js/core/server`
resolve the supplied config, including plugins, integrations, layers, environment/API
resolvers, redirects, headers, and rewrites:

```ts
import { defineConfig } from "@farm.js/core";
import { startDevServer } from "@farm.js/core/server";

const server = await startDevServer(
  defineConfig({
    root: process.cwd(),
    redirects: () => [{ source: "/old", destination: "/" }],
  }),
  3000,
);

// When the owning process is finished with the server:
await server.close();
```

If Farm.js finds a config file under `root`, that file remains authoritative; the inline
object is not merged over it. An explicit port passed to `startDevServer(config, port)`
or `createServer(config, { port })` still wins. `createServer` returns an unlistened
Vite server; `startDevServer` also listens and starts Farm.js's runtime lifecycle.

You can pass an already-resolved config without rerunning its environment parsers or
generating its integration/layer plugins again. Runtime-form config fields remain
supported. Config callbacks resolve during creation, not on each Vite restart. The
same plugin runtime survives a restart; final `server.close()` owns cleanup.

### Restarts on config edits

`farm dev` applies an edit to the app's or a layer's `farm.config.ts` by starting a new
development server. It uses the same port, or the port an edited `vite.server.port` names when
`--port` was not passed. Open pages on the same port reload when they reconnect.

These edits restart the server the same way:

- **The app root's env files.** An edit to `.env`, `.env.local`, `.env.development`, or
  `.env.development.local` restarts the server, so the config, its `env` parsers, and server code
  see the new values. A variable set in the shell still wins over the file.
- **A local module a config file imports,** such as `./src/lib/integrations.ts`, since the config
  keeps the values it read.
- **Instrumentation.** Creating, editing, or deleting `instrumentation.ts` or a module it imports,
  so `register` runs again.
- **Docs config.** Creating, editing, or deleting a
  [docs config file](/docs/docs-engine#optional-external-config) (`docs.config.ts`, `docs.json`, or
  the file `docs.configPath` names) or a local module it imports.

Apps with `serverComponents` restart the same way. Vite restarts the server itself when a
`vite.config` file in the app root changes, including one created while `farm dev` runs.

During a restart:

- **Requests the old server is still answering finish first,** for up to
  `server.gracefulShutdownTimeout`. An open event stream does not hold the restart, and an
  `EventSource` reconnects to the new server.
- **A config that fails to load** leaves the running server on the previous config. The server
  logs the error, and the next save tries again.
- **An edited `instrumentation.ts` that fails to build or import** keeps the running server the
  same way. One whose `register` throws leaves no server until the next save.

With `farm dev --desktop` and `farm dev --mobile`, the server restarts behind the open window or
app, which keeps its URL. With `--mobile`, Metro keeps serving native screens.

- **A change to the `desktop` block,** such as the window or name, closes the window and reopens
  it with the change on the same URL.
- **An edit that changes the mobile app,** such as its tabs, native routes, or the server's port,
  writes the native project again and installs and opens the app again. Metro restarts only when
  the native screens change.

A server you start yourself restarts the same way with
`startDevServer(config, port, { restartOnConfigChange: true, onRestart(server) {} })`. The
restart closes the server `startDevServer` returned, and `onRestart` receives each new one.
Without the option, `server.restart()` keeps the old config: call `server.close()` and create a
new server.

## TypeScript

Farm.js transpiles TypeScript through the selected renderer and Vite. It reads the project's normal
`tsconfig.json`, but `farm build` does not run a separate project type check. Keep type checking as
an explicit script so the same command runs locally and in CI:

```json title="package.json"
{
  "scripts": {
    "type-check": "tsc --noEmit"
  }
}
```

A top-level `typescript.tsconfigPath` or `typescript.ignoreBuildErrors` setting has no effect in
Farm.js. Configure compiler behavior in `tsconfig.json`; point an explicit `tsc -p` command at a
different file when needed.

To resolve imports through `tsconfig.json` `paths`, set
`vite: { resolve: { tsconfigPaths: true } }`. `farm dev` applies an edit to `tsconfig.json`, such
as a new `paths` target, while it runs: open pages reload, and API routes and middleware load again
with the new imports.

## Renderer

React remains the default renderer, so existing applications and configurations do not need to
change. Select another renderer when you want to author the UI with that library while keeping
Farm.js routing and server features. See [Renderers](/docs/renderers) for the feature matrix and
dedicated [React](/docs/renderers/react), [Preact](/docs/renderers/preact),
[Solid](/docs/renderers/solid), [Vue](/docs/renderers/vue), and
[Svelte](/docs/renderers/svelte) guides.

Set `renderer: false` for an API server with no pages: Farm.js then builds no browser client and
needs no React. See [Backend-Only Apps](/docs/backend).

### Preact

Install Preact and its Farm.js renderer adapter:

```bash
pnpm add @farm.js/preact preact
```

```ts
import { defineConfig } from "@farm.js/core";
import { preact } from "@farm.js/preact";

export default defineConfig({
  renderer: preact(),
});
```

Preact routes use `.tsx` or `.jsx`. The adapter configures Preact JSX, Prefresh, React compatibility
aliases, server rendering and streaming, and browser hydration. See the
[Preact Renderer](/docs/renderers/preact) guide for typed server calls and compatibility boundaries.

Create a ready-to-run Preact application from the CLI:

```bash
pnpm create @farm.js/app my-preact-app --template basic --renderer preact
```

### Svelte

Install the Svelte adapter and runtime:

```bash
pnpm add @farm.js/svelte svelte
```

```ts
import { defineConfig } from "@farm.js/core";
import { svelte } from "@farm.js/svelte";

export default defineConfig({
  renderer: svelte(),
});
```

Routes can then use Svelte 5 components directly:

```text
src/app/layout.svelte
src/app/page.svelte
src/app/products/[id]/page.svelte
```

See [Svelte Renderer](/docs/renderers/svelte) for module route exports, layout snippets, hydration,
typed server calls, and current compatibility boundaries.

Create a ready-to-run Svelte application from the CLI:

```bash
pnpm create @farm.js/app my-svelte-app --template basic --renderer svelte
```

### Vue

Install Vue and its Farm.js renderer adapter:

```bash
pnpm add @farm.js/vue vue
```

```ts
import { defineConfig } from "@farm.js/core";
import { vue } from "@farm.js/vue";

export default defineConfig({
  renderer: vue(),
});
```

Routes can then use Vue Single-File Components directly:

```text
src/app/layout.vue
src/app/page.vue
src/app/products/[id]/page.vue
```

Farm.js compiles the SFCs with Vue's Vite plugin, renders them with `createSSRApp` and
`renderToString`, and hydrates interactive routes in the browser. Layout children are exposed
through Vue's default `<slot />`. See the
[Vue server-rendering guide](https://vuejs.org/guide/scaling-up/ssr) for Vue-specific SSR
constraints.

See [Vue Renderer](/docs/renderers/vue) for SFC route exports, hydration, typed server calls, and
current compatibility boundaries.

Create a ready-to-run Vue application from the CLI:

```bash
pnpm create @farm.js/app my-vue-app --template basic --renderer vue
```

### Solid

Install the Solid adapter and runtime:

```bash
pnpm add @farm.js/solid solid-js
```

```ts
import { defineConfig } from "@farm.js/core";
import { solid } from "@farm.js/solid";

export default defineConfig({
  renderer: solid(),
});
```

The renderer controls component compilation, server rendering, and browser hydration. Farm.js
continues to own routing, layouts, API routes, middleware, data access, observability, and
deployment, so those server features use the same APIs with every renderer. UI code uses the
selected library's native primitives—for example, Solid signals instead of React hooks.

See [Solid Renderer](/docs/renderers/solid) for route conventions, client boundaries, typed server
calls, and current compatibility boundaries.

Create a ready-to-run Solid application directly from the CLI:

```bash
pnpm create @farm.js/app my-solid-app --template basic --renderer solid
```

Omitting `renderer` selects React. The Basic and Better Auth starters accept every renderer; the
other starters use React while their UI packages are migrated individually.

### Docs config

Configure the docs runtime directly in `farm.config.ts`:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  docs: {
    entry: "/docs",
    metadata: {
      description: "Product guides and API reference.",
    },
    nav: {
      title: "Acme Docs",
    },
    search: {
      provider: "simple",
      enabled: true,
    },
    pageActions: {
      copyMarkdown: {
        enabled: true,
      },
    },
    llmsTxt: true,
    sitemap: true,
    robots: true,
  },
});
```

This single property enables human-readable pages, markdown mirrors, search metadata, and
agent-readable docs routes. A separate `docs.config.*` or `docs.json` file is optional and intended
only for large serializable configurations; inline values always take priority. See
[Docs Engine](/docs/docs-engine) for content layout, generated routes, and API overrides.

The same `search` option configures the search provider and the docs interface. When it is enabled,
Farm.js mounts the shared Omni React search from `@farming-labs/theme`. The sidebar control and
`Cmd+K` on macOS or `Ctrl+K` elsewhere open the same search interface used by the other Farming Labs
framework adapters. Set `search: false` or `search.enabled: false` to remove the control, client
mount, and shortcut together.

## Important options

This table lists every top-level option accepted in `farm.config.ts`.

| Option              | Use it for                                                                                                                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| agent               | Agent readiness: llms.txt and JSON-LD by default, crawler rules, and an API catalog.                                                                                                                  |
| analytics           | Turning off request and MCP analytics for an app linked to a Farm.js Infra project.                                                                                                                   |
| api                 | Configuring the public root used by Farm.js's typed browser API client.                                                                                                                               |
| auth                | Enabling Farm.js's built-in email/password auth, sessions, helpers, and hooks.                                                                                                                        |
| basePath            | Serving the app under a [URL prefix](#application-base-path) such as `/console`.                                                                                                                      |
| cache               | Choosing the adapter, namespace, and entry limit for the [shared cache](/docs/cache-ppr#configure-a-shared-cache).                                                                                    |
| compress            | Compressing eligible [production responses](/docs/plugins#built-in-plugins) by default (`true`). Set `false` to leave compression to the platform.                                                    |
| context             | Creating [request-scoped dependencies](/docs/routing#route-context) for route guards and data hooks.                                                                                                  |
| cron                | Mapping portable UTC schedules to ordinary GET API routes.                                                                                                                                            |
| deploy              | Selecting a target, preset, and output directory.                                                                                                                                                     |
| deploymentId        | Detecting stale browser requests during rolling deployments.                                                                                                                                          |
| desktop             | The native desktop app `--desktop` builds ([Desktop Apps](/docs/desktop)).                                                                                                                            |
| devIndicators       | Showing or positioning the [build activity indicator](/docs/devtools#configure-the-build-activity-indicator) during development.                                                                      |
| devtools            | Enabling the [development dashboard](/docs/devtools#configure-devtools) and configuring its keyboard shortcut.                                                                                        |
| distDir             | Choosing where Farm.js writes build artifacts (default `.farm`).                                                                                                                                      |
| docs                | Serving the built-in docs runtime and docs API.                                                                                                                                                       |
| env                 | Declaring schemas for [server and public environment variables](/docs/deployment#environment-variables).                                                                                              |
| experimental        | Auditing or enabling opt-in rendering experiments such as isolated client hydration and PPR.                                                                                                          |
| extends             | Composing local or package Farm.js layers with project-first overrides.                                                                                                                               |
| generateBuildId     | Supplying a function that returns the [production deployment ID](#deployment-identity) when no ID is configured or provided by the platform.                                                          |
| headers             | Adding [response headers](#route-rules) for matching request paths.                                                                                                                                   |
| i18n                | Configuring locale routes, detection, message catalogs, typing, and direction.                                                                                                                        |
| images              | Configuring responsive widths, remote allowlists, formats, and optimizer limits.                                                                                                                      |
| integrations        | Registering built-in or custom integrations.                                                                                                                                                          |
| mcp                 | Composing API routes and standalone tools in one authenticated MCP server.                                                                                                                            |
| md                  | Restricting or disabling automatic markdown mirrors like /pricing.md.                                                                                                                                 |
| mdx                 | Rendering `page.md` and `page.mdx` app routes, plus MDX components.                                                                                                                                   |
| middleware          | Registering [request handlers and path matchers](/docs/middleware#config-middleware).                                                                                                                 |
| migrations          | Running one-shot schema/provider commands with `farm migrate`.                                                                                                                                        |
| mobile              | Preview: the mobile app config ([Mobile Apps](/docs/mobile)).                                                                                                                                         |
| notFound            | Setting `notFound.component` to the project-relative path of the [404 page](/docs/routing#redirect-and-notfound) for unmatched URLs.                                                                  |
| observability       | Tracing requests, logging [framework events](/docs/observability), and subscribing to them with `onEvent`.                                                                                            |
| openapi             | Publishing API reference docs.                                                                                                                                                                        |
| outDir              | Choosing where the server renderer looks for prerendered pages and their manifest (default `dist`).                                                                                                   |
| performance         | Budgeting image and font preload hints without changing the rendered resources.                                                                                                                       |
| plugins             | Registering [Farm.js plugins](/docs/plugins#register-a-plugin) that hook into the framework lifecycle.                                                                                                |
| preset              | Selecting a Nitro preset. This is shorthand for [`deploy.preset`](#deployment-config), which takes precedence when both are set.                                                                      |
| publicDir           | Choosing the directory of static assets served as-is (default `public`).                                                                                                                              |
| publicRuntimeConfig | Passing serializable values to the browser through the `public` field of [client setup](/docs/project-structure#html-first-client-lifecycle).                                                         |
| redirects           | Sending an HTTP redirect for a [matching path](#route-rules).                                                                                                                                         |
| renderer            | Selecting React (default) or an adapter such as Preact, Svelte, Vue, or Solid.                                                                                                                        |
| rewrites            | Serving a [different destination](#route-rules) for an unmatched path while keeping the requested URL.                                                                                                |
| root                | Resolving app paths from a project directory. Defaults to the current working directory.                                                                                                              |
| routeRules          | Applying rendering, cache, redirect, CORS, and header behavior to [route patterns](#route-rules).                                                                                                     |
| schema              | Allowing plugins to add columns (`allowExtend`) and foreign keys (`allowForeignKeys`).                                                                                                                |
| security            | Applying an app-wide CSP with an enforcing or report-only response header.                                                                                                                            |
| server              | Configuring [HTTP request limits, timeouts, trusted proxies, and health checks](#server-http-policy).                                                                                                 |
| serverActions       | Restricting trusted action origins and request body size.                                                                                                                                             |
| serverComponents    | Selecting `true` for [islands](/docs/server-rendering/islands) or `{ mode: "rsc" }` for [React Server Components with Flight](/docs/server-rendering#react-server-components).                        |
| serverRuntimeConfig | Storing server-only application values, available through `app.getConfig().serverRuntimeConfig`.                                                                                                      |
| srcDir              | Changing the app source folder from the default src.                                                                                                                                                  |
| storage             | Configuring KV drivers/mounts and, in the current beta, an integration DB client.                                                                                                                     |
| suppressLintOnLink  | Setting `true` during migration to temporarily allow any string in a [`Link` href](/docs/routing#typed-navigation).                                                                                   |
| telemetry           | Controlling automatic production-site reporting to Farm.js's usage dashboard.                                                                                                                         |
| theme               | Enabling light, dark, and system modes with client and server APIs.                                                                                                                                   |
| trailingSlash       | Choosing the canonical URL shape for application page routes and links.                                                                                                                               |
| vite                | Passing extra Vite options such as plugins, `define`, `resolve.alias`, and `css`.                                                                                                                     |
| workflows           | Configuring [workflow module discovery and HTTP triggers](/docs/cron#cron-jobs-and-post-response-work). For durable steps and retries, see [Durable Workflows](/docs/integrations/durable-workflows). |

## Vite config

The `vite` field applies to `farm dev` and to both production builds in `farm build` (client and
server). Plugins, `define`, `resolve`, `css`, `ssr`, and other Vite options merge with Farm.js's own
config the same way in each.

```ts
export default defineConfig({
  vite: {
    define: { __APP_VERSION__: JSON.stringify(process.env.APP_VERSION) },
    css: { modules: { localsConvention: "camelCase" } },
  },
});
```

In `farm dev`, the default engine and islands mode name the classes of a CSS module after the file's
path, so an edit to its rules updates the page in place. If you set `css.modules.generateScopedName`,
leave the file's content out of the name, or each edit reloads the page.

If file edits go missing in development, try `CHOKIDAR_USEPOLLING=1 farm dev`. The default server
and the RSC plugin pass `usePolling: true` to Vite before it picks a watcher. The value
`true` also enables polling. Farm.js preserves an explicit `vite.server.watch.usePolling`
setting and leaves `vite.server.watch: null` disabled. If a config change prevents a restart,
Farm.js keeps polling for a fix until the server restarts or you close it. Polling reads the
filesystem more often. Unset the variable and restart to return to the default.

Farm.js keeps the options it needs to produce its production output:

- `root`, `base`, `mode`, `appType`, and `publicDir`
- the build's entries and output location: `build.outDir`, `build.emptyOutDir`, `build.ssr`,
  `build.ssrEmitAssets`, `build.write`, `build.lib`, `build.watch`, and
  `build.rollupOptions.input`
- any `build`, `define`, or `esbuild` value Farm.js sets for that build

Use `basePath` and `publicDir` in Farm.js's config instead.

Only the build reads `vite`. When the production server needs another part of the config, such as
its middleware or plugins, `farm build` leaves `vite` out of the server's copy, with the imports and
declarations that only `vite` uses, so a Vite plugin's packages are not needed there. This works for
a `vite` key written in the exported config, or in a `const` that is only exported.

### Conditional Vite config

`vite` can also be a function, as in Vite's own config. It may be async, and it receives Vite's
`{ command, mode, isSsrBuild, isPreview }`: `command` is `"build"` with mode `"production"` in
`farm build`, and `"serve"` with mode `"development"` in `farm dev`. It must return a Vite config
object.

```ts
export default defineConfig({
  vite: async ({ command }) => ({
    define: { __DEV_TOOLS__: JSON.stringify(command === "serve") },
  }),
});
```

### Client output and chunking

`vite.build.rolldownOptions.output` (or its older name `rollupOptions.output`) applies to the
production client build, so an app can choose how the browser bundle is split into chunks:

```ts
export default defineConfig({
  vite: {
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [{ name: "vendor", test: /node_modules/, minShareCount: 2, maxSize: 500_000 }],
          },
        },
      },
    },
  },
});
```

Farm.js keeps the output options the server reads or that would publish private data: `dir`,
`file`, `format`, `entryFileNames`, `chunkFileNames`, `assetFileNames`, `hashCharacters`, and every
`sourcemap*` option (see `vite.build.sourcemap` below).

Every other output option, such as `codeSplitting`, `manualChunks`, `minify`, `banner`, or
`generatedCode`, is used as written. Set `output` to one object; an array of outputs fails the
build. The server build keeps Farm.js's own output options.

#### Small shared chunks are copied

By default, the web client copies small shared code into the chunks that use it.

Without this, the bundler's automatic chunking gives each set of pages that share a module a chunk
of its own. An app whose pages share components in different combinations builds hundreds of tiny
chunks, and each page loads dozens of them, one request each.

Farm.js sets Rolldown's `codeSplitting.experimentalInlineCommonChunks` with a 32 KB limit: a shared
chunk under that size is copied into each chunk that reads it instead of being emitted as a file.

- Rolldown registers each copy once at runtime, so the module still runs once and keeps one state.
- No page downloads code it couldn't reach otherwise.
- Chunks that hold styles stay files.
- The client build runs with `strictExecutionOrder`, which the copies require.

Strict execution order puts Rolldown's runtime in a chunk of its own, which the client entry
imports. When the entry's own code is over the limit, the entry is also a stub that runs the chunk
holding that code. A document preloads both at the entry's priority, and its other chunks at low
priority.

#### Islands mode chunks

In islands mode, a React app's client build also puts React, its JSX runtime, and React DOM in one
chunk.

In islands mode, every island is an entry of its own, so automatic chunking splits the code islands
share into a chunk for each combination of islands, even when those islands always render together.
The web client groups them by route instead:

- **Shared modules** go into one chunk per set of routes that load them
  (`chunks/routes-<id>-h<hash>.js`).
- **Islands that hydrate on load** (the default strategy) and render on the same routes share one
  file too (`chunks/islands-<id>-h<hash>.js`), unless another module imports one of them directly.
- **An island that waits** (`idle`, `visible` or `interaction`) or that a dynamic route's page
  renders keeps its own file.

Farm.js knows each island's routes from the build: the islands that a route's page, layouts and
route slots reach through server imports. A route loads the code of every island its server
components can render, including one that a particular response leaves out, such as an island
inside a conditional branch.

How the build decides which routes load a module:

- A module's set also counts each lazy import and entry that reaches it, so a lazily imported
  module never loads the rest of a merged chunk on a route that doesn't load that chunk already.
- A lazy import that loads only where its importer renders, or an island of a dynamic route's
  page, which renders only on the routes that reach it, doesn't count where those routes' islands
  load the module anyway.
- The build follows the bindings each module imports, as tree shaking does, so an island that
  imports one icon from a package's barrel file does not reach the others.

Shared code that would form the same chunk either way keeps the bundler's chunk and the 32 KB copy.
The exception: a shared chunk stays a file once its extra copies would add 32 KB in all (its size
times the copies beyond the first). A page that loads several islands would otherwise load the
same code in each of their chunks.

See [RFC 0020](https://github.com/farming-labs/farm.js/blob/main/rfcs/0020-route-chunk-groups.md).

#### Replacing the default split

- Setting `codeSplitting`, `advancedChunks`, `manualChunks`, or `inlineDynamicImports`, in
  `vite.build` or from a Vite plugin's `config` hook, replaces all of these with the app's own
  split.
- An islands app that set its own `codeSplitting` only to put React in one chunk can remove it:
  the default already does.
- `codeSplitting: true` restores the bundler's automatic chunking.
- An output that sets `strictExecutionOrder: false` or `preserveModules` keeps automatic chunking
  too.

Rolldown's strict execution order has an open issue with top-level `await` inside a static import
cycle ([rolldown#9548](https://github.com/rolldown/rolldown/issues/9548)); an app with one can set
`codeSplitting: true`.

#### Chunking measurements

- **Client-chunking benchmark.** On the
  [client-chunking benchmark](https://github.com/farming-labs/farm.js/tree/main/benchmarks/client-chunking)'s
  337 pages, a page preloads 6 script files at the median instead of 62 with automatic chunking,
  and every page downloads less JavaScript. The first default, a 4 KB limit, preloaded 12 and
  hydrated pages 47% to 68% faster than automatic chunking; 32 KB hydrates the timed pages another
  5% to 12% faster.
- **A large docs site.** A page loads 68 script files at 32 KB against 122 at 4 KB, for 5% more
  JavaScript.
- **The cost is output size.** Each copy is stored once per chunk that reads it, so the benchmark's
  `chunks/` output grows from 1 MB to 35 MB, and the docs site's client JavaScript from 21 MB at
  4 KB to 26 MB.
- **Route chunks.** On a 765-page docs site, the 32 KB bound on extra copies made 755 pages load
  less JavaScript than they did without route chunks, where 524 had loaded more.

### Module preloads

A production document lists the chunks its page needs before it hydrates as
`<link rel="modulepreload">`. These are the static imports of:

- the client entry (Farm.js's runtime and the hydrating layouts),
- the page's hydrating module, and
- the islands that hydrate at load.

Each chunk in that static closure is one request, which matters most over HTTP/1.1. Dynamically
imported modules, other routes' chunks, and islands with a deferred strategy (`interaction`,
`visible`, or `idle`) are not preloaded; they load when they are needed.

- **Shared chunks.** When the renderer, a hydrating root and the page share a chunk, Farm.js emits
  one preload link for it. On client navigation, the page keeps its own imports even when it
  shares them with the renderer or root.
- **Streamed documents.** A streamed document sends its head before the body has rendered, so the
  islands, server trees and server action references in its body get their links in the body
  instead, without repeating a chunk the document already lists. The links go where the stream is
  outside any markup the client hydrates: after the shell, after each streamed segment, or before
  `</body>`.

### Client route table

The client's route table (every route whose page, layouts, or islands run in the browser) is its
own chunk, `chunks/farm-client-routes-h<hash>.js`. The client entry every page loads keeps only a
loader for each page that hydrates as a whole. So it does not grow with server-rendered pages, such
as Markdown docs pages.

Each document's bootstrap script names its own route's table entry, so the page hydrates without
the table. The client loads the table on the first prefetch (a `Link` in view or under the
pointer, or a pointer or focus on any link) or, at the latest, on the first navigation.

A navigation that cannot load the table, such as one from a page whose deployment no longer serves
it, loads the next page as a document.

### Path aliases

Farm.js's hydration analysis follows path aliases from `tsconfig.json` (or `jsconfig.json`),
including relative `extends` chains. Its alias cache tracks those config files so editing,
removing, or creating an inherited config refreshes the next source analysis.

Farm.js aliases `@/` to `srcDir`. Aliases in `vite.resolve.alias` come before Farm.js's in dev and
in both builds, and Vite uses the first one that matches. So an app alias for part of `@/` wins for
the imports it matches, and Farm.js's `@` handles the rest. For example, this sends
`@/components/ui/*` to a shared workspace package:

```ts
import path from "node:path";

const ui = path.resolve("../../packages/ui/src");

export default defineConfig({
  vite: {
    resolve: {
      alias: [{ find: /^@\/components\/ui\/(.*)$/, replacement: `${ui}/components/ui/$1` }],
    },
  },
});
```

Farm.js leaves out its own `@` only when an app alias matches every `@/` import: `"@"` itself, or
a pattern such as `/^@\/(.*)$/`.

### Client source maps

`vite.build.sourcemap` never publishes client source maps. Any enabled value builds hidden maps
(the JS names no map) and writes them to `.farm/client-sourcemaps/` instead of the public output.
Upload them from there to your error tracker.

This is because a client map carries the original source of each module, including code Farm.js
strips from the browser bundle such as `createServerOnlyFn` bodies and `generateMetadata`.

RSC apps built with `@farm.js/plugin/rsc` do the same for `build.sourcemap` in `vite.config.ts`,
writing the maps to `dist/client-sourcemaps/` beside `dist/client/`.

### Browser targets

Production client JavaScript targets Chrome 87, Edge 88, Firefox 78 and Safari 14.

When Farm.js's client build includes `@tailwindcss/vite`, the stylesheet instead targets
[Tailwind CSS 4's browsers](https://tailwindcss.com/docs/compatibility#browser-support) (Chrome
111, Safari 16.4, Firefox 128), which its output already requires. Lowering it further only adds
bytes, such as a `-webkit-any` and a `-moz-any` copy of every `:is()` rule.

Set `vite.build.cssTarget`, or `vite.build.target` for both, to choose other browsers:

```ts
export default defineConfig({
  vite: { build: { cssTarget: ["chrome87", "safari14"] } },
});
```

### Development module runners

During development, Farm.js loads server modules through Vite's `ssr` environment runner. With
React Server Components enabled, RSC entries use a separate `rsc` runner and resolution conditions;
the browser uses `client`. Vite owns runner caching, hot updates, and cleanup when the server
closes.

Custom server environments must expose an in-process module runner. A fetch-only remote runtime
needs a request/response adapter; selecting the Cloudflare deployment target does not yet run
`farm dev` inside workerd.

## Application base path

Set `basePath` when the complete application is mounted below the origin root. Farm.js applies the
canonical path consistently to routes, links, assets, and runtime endpoints:

```ts title="farm.config.ts"
export default defineConfig({
  basePath: "/console",
});
```

Farm.js accepts a leading-slash or bare pathname and removes duplicate and trailing slashes. It
rejects URLs, query strings, hashes, backslashes, control characters, and `.` or `..` segments
because a browser could otherwise resolve a different path than Farm.js's server router.

A link to the app root, such as `<Link href="/">` or `router.push("/")`, renders as `/console`,
or `/console/` with `trailingSlash: true`, so it points at the URL the server answers instead of
one it redirects.

Apps on the RSC pipeline route the same way: `app/about/page.tsx` answers at `/console/about`.
Pages that earlier RSC apps nested under `app/console/` keep their URLs; see
[React Server Components](/docs/server-rendering#react-server-components) for the precedence.

## Trailing slashes

Application page URLs omit a trailing slash by default. Set `trailingSlash: true` to generate
framework links with a slash and redirect matching page requests to that canonical URL in both
development and production:

```ts title="farm.config.ts"
export default defineConfig({
  trailingSlash: true,
});
```

The redirect uses status 308 and preserves the query string. The root URL remains `/`, and API,
integration, image, and metadata routes keep their own URL contracts. No `redirects()` entry is
needed for it, and one that only adds or removes a trailing slash, such as `/:path*/` to `/:path*`,
is ignored.

A `<Link trailingSlash={false}>` or `<Link trailingSlash>` prop overrides the app default for that
link.

Client navigation goes straight to the canonical URL too. `router.push("/about")` and a plain
`<a href="/about">` open `/about/` with `trailingSlash: true`, and `/about/` opens `/about` without
it, in place and without the redirect.

The generated [`sitemap.xml`](#sitemap) and `llms.txt` list each page at its canonical URL, so none
of their links redirect: `/console/about/` under `basePath: "/console"` with `trailingSlash: true`,
and the home page at `/console` without it. A [Markdown mirror](/docs/markdown) such as `/about.md`
keeps its URL and renders the page at the canonical one.

With [i18n](/docs/internationalization), both list the default locale's URL: `/console/en/about/`
and `/console/en/about.md` under `routing: "prefix-always"`, and the unprefixed URL under the
default `"prefix-except-default"`.

## API client base URL

Farm.js's typed API client uses the current origin and `/api` by default. Configure `api` when the
browser should call a different origin or path:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  api: {
    baseURL: ({ mode }) =>
      process.env.GITHUH_API_URL ?? (mode === "development" ? "http://127.0.0.1:8080" : undefined),
    basePath: "/api",
  },
});
```

How the two fields combine:

- An origin-only `baseURL`, such as `https://api.example.com`, is joined with `basePath`.
- If `baseURL` already contains a path, such as `https://api.example.com/v1`, that path is the API
  root and `basePath` is ignored.

Both fields accept a string or a sync/async resolver receiving `{ root, mode, env }`. Farm.js
resolves the function during configuration and only embeds the resulting public URL in the browser
bundle.

### API routes at a custom root

A root-relative API root is also mounted by Farm.js in development and production. For example,
`api: { basePath: "/v2/api" }` makes a route declared at `app/api/users/route.ts` available at
`/v2/api/users`.

The route still answers at `/api/users` too, and middleware guards both paths:

- `src/app/api/**/middleware.ts` files run for either prefix.
- A middleware `matcher` written for `/api/...` or `/v2/api/...` matches the request at both.
- Integration guards, such as an auth integration's `protectedRoutes`, match both prefixes the same
  way.

Farm.js treats an absolute `baseURL` as external and does not remount the current application's API
routes for it.

Rejected values:

- `basePath` rejects backslashes, control characters, and `.` or `..` segments, including encoded
  path separators.
- Root-relative `baseURL` and `basePath` values must begin with one slash. Network-path references
  such as `//api.example.com` are rejected so the server mount and browser URL cannot resolve to
  different origins or paths.

### Clients and RSC builds

The option configures the HTTP `apiClient` returned by `createApiClients()` automatically (and the
existing `createAPIClient()` factory). The paired server `api` always uses the local app's
registered routes and server mount, never an external browser API origin. An explicit per-client
`baseURL` still takes precedence.

This also applies to RSC builds and their Nitro servers, including apps configured with
`defineConfig` from `@farm.js/plugin/rsc`. API requests at the custom prefix stay on the API
pipeline rather than being decoded as server actions. The canonical `/api` routes remain available;
an external API URL changes the client destination only, not the local server mount.

## MCP transport

Install `@farm.js/mcp`, then configure one authenticated transport directly—no plugin array is
needed:

```ts title="farm.config.ts"
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  mcp: {
    authorize: async ({ request }) => {
      const session = await getSession(request);
      return session ? { subject: session.user.id } : false;
    },
  },
});
```

This mounts `/api/mcp`. Typed API routes are not exposed as MCP tools unless:

- their endpoint config sets `mcp: true` or supplies MCP metadata, or
- you explicitly select endpoint instances in `mcp.tools`.

`authorize` receives `{ request, tool, tools, server }`. Return `{ subject, tools: ["tool_name"] }`
to limit both discovery and invocation for that caller.

You can also add standalone `defineTool()` definitions from `@farm.js/mcp` to the same list. These
validate their own input and receive the authorized principal without creating separate HTTP
routes.

Optional `outputSchema` validates standalone results; endpoint-backed tools reuse a route factory's
`output` validator. Both advertise the validated result shape to MCP clients.

See [API MCP](/docs/plugins/mcp) for mixed declarations, the resolved catalog, and permission
checks.

## Agent readiness

`agent` holds features that help AI agents and crawlers understand a public site, and decide which
of them may use it. The ones that only describe what agents can already read are on by default:

| Option      | What it serves by default                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `jsonLd`    | A schema.org `WebSite` built from your metadata.                                                                          |
| `llmsTxt`   | An index of your static pages, when the [docs engine](/docs/docs-engine) isn't serving its own.                           |
| `sitemap`   | A `/sitemap.xml` of your static pages, when the docs engine isn't serving its own.                                        |
| `mcp`       | A [read-only MCP server](#default-mcp-server) over those same pages at `/mcp`, when the app has no MCP server of its own. |
| `aiCatalog` | Discovery for the [MCP server](/docs/plugins/mcp#discovery) you already serve, when you serve one.                        |
| `manifest`  | The [app manifest](#app-manifest) at `/.well-known/farmjs.json`.                                                          |

The rest, which expose more or change who may crawl, are opt-in. Turn a default off with `false`,
for example on an internal tool:

```ts title="farm.config.ts"
export default defineConfig({
  agent: {
    jsonLd: false,
    llmsTxt: false,
    sitemap: false,
    mcp: false,
    aiCatalog: false,
    manifest: false,
  },
});
```

Pages without Open Graph metadata also get `og:title` and `og:description` from their own title and
description, so social cards and agents citing a page have something to show.

```ts title="farm.config.ts"
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  agent: {
    llmsTxt: {
      title: "Acme",
      summary: "Billing for small teams.",
      exclude: ["/admin/[...path]"],
    },
    noindexPreviews: true,
    jsonLd: true,
    crawlers: { search: "allow", training: "block" },
    apiCatalog: true,
  },
});
```

`noindexPreviews: true` adds `X-Robots-Tag: noindex, nofollow` to every response from Farm.js's
server on a preview deployment; [Preview deployments](/docs/deployment#preview-deployments) covers
how Farm.js detects one.

### llms.txt

Left unset, `llmsTxt` serves `/llms.txt` without `/llms-full.txt` (which renders every page). With
the docs engine enabled it stays off, since the docs engine answers `/llms.txt` itself.

`llmsTxt: true` serves [`/llms.txt`](https://llmstxt.org): a Markdown index of every static page,
with each page's metadata title and description, linking to its [Markdown mirror](/docs/markdown)
when one is exposed.

An options object takes these fields:

| Field                | Effect                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `title`, `summary`   | Set the title and summary. Default: the root layout's metadata.                                                             |
| `details`            | Adds extra Markdown.                                                                                                        |
| `include`, `exclude` | Narrow the list with route patterns, which use the same syntax as `md.expose`.                                              |
| `full`               | `full: false` turns off the generated `/llms-full.txt` (a `public/llms-full.txt` or `llms-full.ts` still serves that path). |
| `revalidate`         | Reuses a render on the server for that many seconds and lets a CDN cache both generated files.                              |

Which pages are listed, and where links point:

- Dynamic routes are left out because they have no single URL.
- Pages a path-specific guard covers are left out too, as for the [sitemap](#sitemap).
- Links use the root layout's `metadataBase`, or the request's origin when it has none, as for the
  sitemap.

`llmsTxt: true`, or an options object without `full: false`, also serves `/llms-full.txt`: the
same header, then a block per listed page with its title, URL, and description, separated by
`---`. Pages with an exposed Markdown mirror get it inlined; a page without one keeps its block but
no body.

Pages are read with a fresh request that carries no cookies or credentials, so a page behind auth
is left out rather than copied into a file anyone can fetch.

Rendering llms-full.txt renders every listed page. The production server shares one render between
concurrent requests and runs one at a time, so a burst of requests does not multiply page renders.

A page whose Markdown takes longer than 30 seconds keeps its block without a body, and that render
is not reused, so the next request reads the page again.

Each file can be overridden on its own:

- A static `public/llms.txt` or `public/llms-full.txt` is served as-is.
- An [`llms.ts` or `llms-full.ts` metadata route](/docs/routing#application-metadata-routes)
  replaces the generated file with whatever it returns, either the complete file as a string or
  the structured format. It receives the generated pages and defaults to build on.
- When the [docs engine](/docs/docs-engine) is enabled too, the app's own files take `/llms.txt`
  and `/llms-full.txt`.

### JSON-LD

`jsonLd` adds a schema.org entity to page heads, built from the site's metadata: the site name or
title, `metadataBase`, and description. A page with none of those gets no JSON-LD.

- Left unset, the entity is a `WebSite`.
- `true` makes it an `Organization`.
- An object sets the `type` (emitted as `@type`) and fields such as `name`, `url`, `logo`, and
  `sameAs`.

Pages and layouts add their own structured data with `metadata.jsonLd`, an object or an array of
objects. It works without `agent.jsonLd`; when both are set, the site script comes first.

```tsx title="src/app/blog/[slug]/page.tsx"
import type { MetadataProps } from "@farm.js/core";

export async function generateMetadata({ params }: MetadataProps<"/blog/[slug]">) {
  const post = await getPost(params.slug);

  return {
    title: post.title,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: post.title,
      datePublished: post.publishedAt,
    },
  };
}
```

Each object renders its own `<script type="application/ld+json">` with `<` escaped, so values
cannot close the tag. Entries from layouts render first and accumulate with the page's instead of
replacing them. Client navigation swaps page and layout JSON-LD for the next route's and leaves
the site script and any `ld+json` script the app renders itself in place.

Instead of writing those objects by hand, use the typed builders in `@farm.js/core/json-ld`:
`article`, `breadcrumbList`, `faqPage`, `product`, and `softwareApplication`. Each returns a plain
object with `@context` and `@type` set and unset fields left out. Pass one, or an array of them, as
`metadata.jsonLd`:

```tsx title="src/app/docs/[slug]/page.tsx"
import type { Metadata } from "@farm.js/core";
import * as jsonLd from "@farm.js/core/json-ld";

export const metadata: Metadata = {
  jsonLd: [
    jsonLd.article({
      type: "TechArticle",
      headline: "Routing",
      datePublished: new Date("2026-10-01"),
      author: { name: "Acme", type: "Organization" },
    }),
    jsonLd.breadcrumbList([{ name: "Docs", url: "https://acme.test/docs" }, { name: "Routing" }]),
  ],
};
```

Values are passed through as written, so use absolute URLs. Spread a result to add schema.org
properties the builder does not model, for example `{ ...jsonLd.product(input), gtin13: "..." }`.

### Sitemap

Left unset, `sitemap` serves `/sitemap.xml` listing every static page with a `<lastmod>`: the time
the page's file last changed, read when the server builds. With the docs engine enabled it stays
off, since the docs engine answers `/sitemap.xml` itself with only the docs pages. Set
`sitemap: true` to list the app's pages and the docs pages under `src/app` instead.

These pages are left out:

- dynamic routes;
- pages whose metadata says `robots: { index: false }` (their own, or a layout's when the page sets
  no `robots`);
- pages behind a route [`guard`](/docs/routing#route-guards);
- pages a guard written for their path covers: a `middleware.ts` in the page's folder or a parent
  below the root, a root `middleware.ts` whose own `config.matcher` names the path (such as
  `matcher: ["/dashboard/:path*"]`), a config middleware `matcher` that names the path, or an
  integration's `protectedRoutes`.

Guards that cover every path hide nothing, since they name no page: a root `middleware.ts` without
such a matcher, middleware without a matcher or with a catch-all or function matcher, a plugin's
`runtime.before` hook. The content behind them stays private, because pages are read as a
signed-out visitor.

URLs use the root layout's `metadataBase`, or the request's origin when it has none, the same
origin the generated `llms.txt` links to. Set `metadataBase` so crawlers and caches always see your
canonical host.

Leave out other pages with `exclude`:

```ts title="farm.config.ts"
export default defineConfig({
  agent: {
    sitemap: { exclude: ["/admin/[...path]", "/settings"] },
  },
});
```

`include` narrows the list the same way, and `sitemap: false` turns it off. `llmsTxt` takes the
same `include` and `exclude`. A `public/sitemap.xml` or a root
[`sitemap.ts`](/docs/routing#application-metadata-routes), which can list dynamic pages, replaces
the generated file.

Apps on the RSC pipeline (`serverComponents: { mode: "rsc" }`) serve the same generated
`/sitemap.xml`, on by default, with the same options in `agent.sitemap`. `farm dev` reads each
page's `<lastmod>` when it starts. A `public/sitemap.xml` or a root
[`sitemap.ts`](/docs/routing#application-metadata-routes) replaces it, as in other apps.

### Default MCP server

Left unset, `mcp` serves a read-only [MCP](https://modelcontextprotocol.io) server at `/mcp`
(Streamable HTTP) with three tools over the app's public pages:

| Tool           | What it does                                                                      |
| -------------- | --------------------------------------------------------------------------------- |
| `list_pages`   | Each page's path, title, URL, and description.                                    |
| `search_pages` | Pages whose title, description, or path matches every word of a `query`.          |
| `read_page`    | One page as Markdown, from its [Markdown mirror](/docs/markdown), by path or URL. |

It names itself after the app's `package.json` (`name` and `version`, or Farm.js's version without
one). It joins the [AI catalog](#ai-catalog), its card at `/mcp/server-card`, the `MCP` section of
`llms.txt`, and the [app manifest](#app-manifest), which lists its tools. It follows the app
`basePath`. The handler loads on the first `/mcp` request; other requests only compare a path.

#### Pages and URLs

The pages are the static pages `llms.txt` and the sitemap list that have a Markdown mirror. These
are left out:

- dynamic routes;
- pages whose metadata says `robots: { index: false }` (or inherits it from a layout);
- pages a path-specific guard covers (see [Sitemap](#sitemap)).

`read_page` answers only for a listed page; `md.expose` leaves out more.

Each page's `url` is the one it answers at, without a redirect, as the sitemap lists it:

- below the app `basePath`,
- spelled as `trailingSlash` says, and
- with [i18n](/docs/internationalization) in the default locale (`/en/about` with
  `routing: "prefix-always"`, `/about` with the default `"prefix-except-default"`).

URLs use the root layout's `metadataBase`, or the request's origin when it has none, the same
origin the sitemap and `llms.txt` link to. `read_page` takes that URL as well as the `path`, and
accepts a URL only on the request's origin or the `metadataBase` origin. It reads the page from
the server that answered, never from the URL's host.

Pages are read the way `llms-full.txt` reads them, as a fresh request without the caller's cookies
or credentials. So a page a root middleware or plugin `runtime.before` hook keeps private answers
as signed out. The server has no write tools and never reaches API routes, server functions,
sessions, or environment values.

#### Resources and skills

The default server also exposes MCP resources for progressive discovery and `mcpfs` / `farm mcp`
clients:

- `resources/list` and `resources/read` serve every listed page as a `page://<path>` Markdown
  resource alongside any skills in `public/.well-known/agent-skills/` as `skill://<name>/SKILL.md`
  (plus supporting files) with SHA-256 digests in `_meta.digest`.
- With at least one skill, the server declares the
  [MCP Skills extension](https://skills.extensions.modelcontextprotocol.io/) and answers
  `skills/list` and `skills/get`, which give each skill file's SHA-256 `digest` and byte `size` so
  `mcpfs` verifies every skill file it opens.
- `resources/templates/list` advertises `page://{+path}` for on-demand reads.
- Responses include `X-Farm-MCP-Catalog-ETag` and `X-Farm-MCP-Cache-Ttl-Ms` so CLI and filesystem
  mount clients can cache reads and detect catalog changes cleanly.

#### When the default steps aside

The app's own MCP always wins, in development and in production alike. The default steps aside
when:

- a route of the app answers `/mcp` (a page, a programmatic route, or a dynamic route that matches
  it);
- an API route is mounted at `/api/mcp`;
- `@farm.js/mcp` is configured, through the top-level [`mcp`](/docs/plugins/mcp) config or
  `apiMcp()`;
- another MCP server is listed with
  [`registerFarmMCPServer`](/docs/plugins/mcp#list-an-mcp-server-farmjs-does-not-serve), as the
  [docs engine](/docs/docs-engine) does for its own MCP endpoint.

With the docs engine enabled, `mcp` is off by default, since the docs engine serves `/mcp` itself.
`mcp: false` turns it off. Apps on the RSC pipeline (`serverComponents: { mode: "rsc" }`) don't
serve it yet.

### AI crawlers

`crawlers` serves a generated `/robots.txt` with a group per category you set:

| Option     | User agents                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| `search`   | `OAI-SearchBot`, `ChatGPT-User`, `Claude-SearchBot`, `Claude-User`, `PerplexityBot`, `Perplexity-User`     |
| `training` | `GPTBot`, `ClaudeBot`, `Google-Extended`, `CCBot`, `Applebot-Extended`, `Meta-ExternalAgent`, `Bytespider` |

`"allow"` writes `Allow: /` for that group and `"block"` writes `Disallow: /`. A category you leave
out gets no group, so those agents follow the `User-agent: *` rules.

- **`search`** covers agents that fetch pages to cite or link them in answers, including ones
  acting on a user's request, which some vendors say may not follow robots.txt.
- **`training`** covers crawlers and tokens that decide whether content trains models; blocking
  them does not affect search engines such as Googlebot.

The file ends with `User-agent: *` / `Allow: /`, then a `Sitemap:` line when the app serves a
sitemap (`sitemap.ts` or the generated one) and the root layout sets `metadataBase`. Farm.js does
not build that URL from the request's `Host` header, since CDNs cache robots.txt. `crawlers: true`
serves only those default lines.

```ts title="farm.config.ts"
export default defineConfig({
  agent: {
    crawlers: {
      search: "allow",
      training: "block",
      // Written after the generated groups. A `*` rule replaces the default allow-all group.
      rules: [{ userAgent: "*", allow: "/", disallow: ["/admin/", "/api/"] }],
      // Absolute URLs. Replaces the sitemap.ts default; [] leaves the line out.
      sitemap: ["https://acme.test/sitemap.xml"],
    },
  },
});
```

Crawlers combine groups that name the same agent, so a rule for `GPTBot` with `allow: "/blog/"`
next to `training: "block"` lets GPTBot read `/blog/` only. A named group replaces the `*` group for
that agent, so the `*` rule's `disallow` paths do not apply to agents in an `"allow"` group.

The app's own file wins. Farm.js serves `/robots.txt` from, in order:

1. `public/robots.txt`, served as-is.
2. A root [`robots.ts` metadata route](/docs/routing#application-metadata-routes) in `src/app`.
3. The generated file from `agent.crawlers`.
4. The [docs engine](/docs/docs-engine)'s robots.txt, when the docs engine is enabled.

[React Server Components](/docs/server-rendering#react-server-components) apps serve the same
generated file from `agent.crawlers`, after middleware and below a `basePath` as in other Farm.js
apps.

### AI catalog

When the app mounts an MCP server, through the top-level [`mcp`](/docs/plugins/mcp) config or
`apiMcp()`, or serves the [default one](#default-mcp-server), Farm.js serves three things:

- `/.well-known/ai-catalog.json` (and the same entries at `/.well-known/ard.json`), listing a server
  card for it;
- the card, at `<endpoint>/server-card`;
- an `MCP` section in the generated `llms.txt` that names the endpoint.

The card carries only the server's identity and URL, never its tools, and listing it does not skip
`authorize`. [MCP discovery](/docs/plugins/mcp#discovery) shows both documents.

MCP servers Farm.js does not serve, such as the [docs engine](/docs/docs-engine)'s endpoint, join
the catalog through
[`registerFarmMCPServer`](/docs/plugins/mcp#list-an-mcp-server-farmjs-does-not-serve).

`aiCatalog: false` turns all three off; an app without an MCP server serves none of them.

### App manifest

Every app serves `/.well-known/farmjs.json` (and, for Farm.js 0.1.34's readers,
`/.well-known/farmjs`) to any client. It contains:

- Farm.js's version and the installed `@farm.js/*` packages;
- the renderer and base path;
- the MCP tools Farm.js serves with their JSON Schemas (and the docs engine's, which Farm.js asks
  for over MCP);
- WebMCP browser tools;
- each integration's category and provider (never its configuration);
- plugin names;
- the site's public origin from `FARM_SITE_URL` or the host's production address.

[Farm.js Infra analytics](/docs/infra-analytics) lists every field, and
[Site URL](/docs/infra-analytics#site-url) shows where the origin comes from.

There is one public document, and everyone gets the same one, Farm.js Infra included. It lists only
what an anonymous client could already find:

- An MCP server that requires `authorize`, or a public one whose path a path-specific guard covers
  (middleware or an integration's `protectedRoutes`, as for the [sitemap](#sitemap)), shows only
  its name, version, path and `authorization: "required"`, with empty `tools`, `resources` and
  `prompts`.
- Endpoint tools never include their HTTP method or route.

`manifest` takes an object to choose what the document shows. Every section is shown by default:

| Option         | Values                                      | Effect                                                                                                                                              |
| -------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`          | `boolean` or `{ version, renderer, build }` | `false` serves `app: null`; a field set to `false` is left out. `basePath` always stays.                                                            |
| `packages`     | `boolean` or `"names"`                      | `"names"` lists the packages with `null` versions.                                                                                                  |
| `mcp`          | `boolean` or `{ schemas, hide }`            | `schemas: false` drops tools' `inputSchema` and `outputSchema`. `hide` leaves out a server (`"store"`) or one of its tools (`"store/list_orders"`). |
| `webmcp`       | `boolean` or `{ hide }`                     | `hide` leaves out browser tools by name.                                                                                                            |
| `integrations` | `boolean`                                   | `false` serves `integrations: null`.                                                                                                                |
| `agent`        | `boolean`                                   | `false` serves `agent: null`.                                                                                                                       |
| `plugins`      | `boolean`                                   | `false` serves `plugins: null`.                                                                                                                     |
| `site`         | `boolean`                                   | `false` serves `site: null`.                                                                                                                        |

A hidden section stays in the document as `null`, so readers can tell "hidden by the app" from an
empty list, which means there is nothing to show:

```ts title="farm.config.ts"
export default defineConfig({
  agent: {
    manifest: {
      app: { build: false },
      packages: "names",
      mcp: { schemas: false, hide: ["internal", "store/refund_order"] },
      webmcp: { hide: ["delete_todo"] },
      plugins: false,
    },
  },
});
```

```json title="/.well-known/farmjs.json"
{
  "schemaVersion": 1,
  "app": { "farm": "0.1.41", "renderer": "react", "basePath": "/" },
  "packages": { "@farm.js/core": null, "@farm.js/mcp": null },
  "mcp": {
    "servers": [
      {
        "name": "store",
        "version": "1.0.0",
        "path": "/api/mcp",
        "authorization": "none",
        "resources": [],
        "prompts": [],
        "tools": [{ "name": "list_orders", "source": "endpoint", "readOnlyHint": true }]
      }
    ]
  },
  "webmcp": { "enabled": true, "tools": [{ "name": "list_todos", "inputSchemaSource": "none" }] },
  "integrations": [{ "key": "billing", "category": "payment", "type": "stripe" }],
  "agent": { "apiCatalog": null, "llmsTxt": true, "openapi": null },
  "plugins": null,
  "site": { "url": "https://acme.com" }
}
```

Unknown options and invalid values fail when the config loads. `manifest: false` turns the
document off at both paths.

Earlier releases gave a request Farm.js Infra signed for the app's `FARMJS_API_KEY` a fuller view,
with protected servers' tools and endpoint routes. That view is gone: Farm.js Infra reads the same
public document, and `analytics: false` no longer changes it.

### API catalog

`apiCatalog: true` serves `/.well-known/api-catalog`
([RFC 9727](https://www.rfc-editor.org/rfc/rfc9727)), so an agent that knows only your origin can
find your APIs. It is a Linkset (`application/linkset+json`) listing:

- the HTTP API, with its OpenAPI spec as `service-desc` and the API reference as `service-doc`,
  when [`openapi`](/docs/openapi) is enabled;
- the MCP endpoint, when the top-level [`mcp`](/docs/plugins/mcp) config is enabled.

```json title="/.well-known/api-catalog"
{
  "linkset": [
    { "anchor": "/.well-known/api-catalog", "item": [{ "href": "/api" }, { "href": "/api/mcp" }] },
    {
      "anchor": "/api",
      "service-desc": [{ "href": "/openapi.json", "type": "application/vnd.oai.openapi+json" }],
      "service-doc": [{ "href": "/docs/reference", "type": "text/html" }]
    }
  ]
}
```

Links are root-relative, so they resolve against the catalog URL and follow the `basePath`. A
`HEAD` request returns the `Link: </.well-known/api-catalog>; rel="api-catalog"` header the RFC
requires.

Listing the MCP endpoint does not open it: its `authorize` check still applies. An MCP server added
through `apiMcp()` in `plugins` is not listed; use the top-level `mcp` config.

## Isolated client hydration

React applications can keep using `"use client"` without enabling React Server Components. By
default, Farm.js preserves its compatible route-wide hydration behavior. This experiment lets an
otherwise server-rendered page or layout ship and hydrate its eligible client components as islands
instead of the complete route module:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  experimental: {
    isolatedClientHydration: "enabled",
  },
});
```

The option has three modes:

| Mode        | Behavior                                                                      |
| ----------- | ----------------------------------------------------------------------------- |
| `"off"`     | Keeps route-wide hydration. This is the default.                              |
| `"analyze"` | Reports eligible boundaries without changing emitted code or runtime work.    |
| `"enabled"` | Hydrates safe client components as islands and keeps unsupported routes safe. |

The mode applies to synchronous pages and layouts, which have a route-wide alternative. An `async`
page or layout has none, so its eligible client components always hydrate as islands, in every
mode. See
[Async pages and client components](/docs/server-rendering#async-pages-and-client-components).

With another renderer, turn islands on with `serverComponents: { mode: "islands" }`. It needs a
renderer that declares `capabilities.islands`, and each island then hydrates through that
renderer; see [Islands](/docs/renderers/custom#islands) for what it implements. `"enabled"` still
works there.

This flag does not enable RSC, change the meaning of `"use client"`, or make Server Components part
of the wire format. On the RSC pipeline (`serverComponents: { mode: "rsc" }`), the RSC transport
remains the owner and Farm.js ignores isolated client hydration.

Treat `"enabled"` as an experimental performance option and measure the route's client JavaScript
and interaction cost before adopting it broadly.

### Eligible boundaries

An eligible boundary is a local, statically analyzable `"use client"` module with a default or
named capitalized component export and serializable props. Farm.js preserves its server-rendered
HTML, emits the client component as a separate browser chunk, and hydrates that island as its own
React root.

- Sibling islands get their own roots.
- Client components imported by another client component stay in their parent's root, so Farm.js
  never creates overlapping roots for one client graph.
- Props travel in an HTML-safe, non-executable JSON payload. Plain objects, arrays, strings,
  booleans, numbers, `null`, `undefined`, `BigInt`, `Date`, `Map`, `Set`, `URL`, `RegExp`,
  `ArrayBuffer` and typed arrays arrive as the server passed them.

### When a route stays route-wide

These keep the route-wide path when Farm.js can identify them statically: package boundaries,
re-export graphs, ambiguous exports, React-element children, functions, symbols, class instances,
circular objects, and routes that still require shared React context.

- **Values found only while rendering.** If an unsupported value is discovered only while
  rendering, Farm.js preserves the SSR output and leaves that boundary inert with a development
  diagnostic.
- **Load and render failures.** Module-load and root-render failures likewise restore the original
  server HTML and report the boundary reference plus the original error in the console. The error
  also reaches [`client.error` hooks](/docs/plugins/client#lifecycle-reference), such as Sentry's.
- **Integration providers.** An integration provider is route-wide by default because an island's
  root cannot inherit its context. A provider that is safe to create again around every island can
  declare `islands: true`; otherwise Farm.js retains route-wide hydration for the app. The older
  name, `supportsIsolatedHydration: true`, still works.

Farm.js also applies a measured graph-cost guard:

- Up to four statically bounded islands can hydrate on their own.
- A page or layout with a larger client graph stays on route-wide hydration and prints the owner,
  detected count, and limit.
- Lists whose boundary count depends on runtime data also stay route-wide because Farm.js cannot
  prove their root cost before streaming.

### Islands across navigations

SPA navigation preserves islands that live in a shared layout, including their state and DOM
identity. Farm.js unmounts roots in the outgoing route subtree before replacing it, then hydrates
only the boundaries introduced by the incoming fragment. Superseded navigation work is aborted
before it can hydrate stale HTML.

### Hydration benchmark

In the maintained 40-sample Chrome browser benchmark, eight independent roots were the first stress
shape to exceed the route-wide hydration budget. See the
[raw samples and full cost table](https://github.com/farming-labs/farm.js/blob/main/benchmarks/isolated-hydration/results/latest.md).

The same report includes compiler-enabled route-wide and isolated controls. It verifies that every
measured island actually compiled, then checks initial hydration and repeated state updates
independently. The maintained benchmark includes equivalent RSC controls rather than assuming the
non-RSC path is faster.

## Partial Prerendering

Partial Prerendering (static-shell caching) is experimental and disabled by default. Enable it
app-wide with `experimental.ppr`, then opt individual routes in with `export const ppr = true`,
the Next-compatible `export const experimental_ppr = true`, or a `"use ppr"` directive. Route
declarations are inert while the flag is off, and those routes render fully dynamically.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  experimental: {
    ppr: true,
  },
});
```

See [Cache and PPR](/docs/cache-ppr) for shell caching, Suspense holes, invalidation, and
observability events.

## Package import optimization

Some packages export everything from one entry module: `lucide-react` re-exports about 4,800 icon
modules, `date-fns` and `lodash-es` hundreds of functions. Farm.js rewrites named imports of such
packages to the module each name comes from, so `import { Zap } from "lucide-react"` loads one icon
module instead of the barrel:

- **`farm build`** rewrites them in the browser and server bundles, including imports made by
  other packages, such as a UI kit that imports `lucide-react`. Otherwise every build parses the
  whole barrel twice, once per bundle, and only then drops the icons the app does not use.
- **`farm dev` on the RSC pipeline** (`serverComponents: { mode: "rsc" }`) rewrites them in the
  server environments. That pipeline runs every package that depends on React through Vite, where
  the barrel otherwise costs seconds on the first request.

Islands and classic apps keep these imports as written in development. Node loads these packages
on the server, where a deep import would load a second copy, and Vite pre-bundles them for the
browser.

Farm.js optimizes the packages Next.js optimizes by default (`lucide-react`, `date-fns`,
`lodash-es`, `ramda`, `@mui/material`, `@mui/icons-material`, `@headlessui/react`,
`@heroicons/react/*`, `@tabler/icons-react`, `react-icons/*`, `recharts`, `rxjs`, `effect`, ...).
It also optimizes the docs engine, `@farming-labs/docs`, whose `defineDocs` every `docs.config.ts`
imports from an entry of more than 300 exports.

Farm.js also follows named imports from `@farm.js/core` in the production server bundle and
when Vite loads a linked workspace copy of the framework as source in `farm dev`. A route can
import `createRoute` without loading the database and docs modules. Browser imports, aliases and
packages loaded directly by Node keep their original imports.

Add your own with `experimental.optimizePackageImports`, or set it to `false` to keep every import
as written:

```ts
export default defineConfig({
  experimental: {
    optimizePackageImports: ["@acme/icons"],
  },
});
```

A package qualifies when its entry is an ES module whose exports are all re-exports, or when it
declares `sideEffects: false`, so skipping the entry changes nothing. The rewrite never changes
which module a name resolves to or which side it runs on.

Farm.js leaves a package alone when:

- its entry resolves through a condition that differs between the browser and the server
  (`browser`, `node`, `react-server`, ...), or
- its barrel starts with `"use client"` or `"use server"`.

It leaves a single import alone when:

- the barrel does not re-export that name, or
- a build would resolve the package to anything but that barrel: an alias, an external, or another
  installed copy. The build keeps that import as written.

## Images

Farm.js optimizes local and allowlisted remote images through the same runtime on development and
production deployments.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.example.com",
        pathname: "/catalog/**",
      },
    ],
    qualities: [75, 90],
    formats: ["image/avif", "image/webp"],
    maximumResponseBody: "10mb",
  },
});
```

Remote sources are denied by default. See [Images](/docs/images) for static imports, responsive
layouts, provider selection, caching, and security behavior.

## Preload budgets

Farm.js keeps one image preload (the explicitly high-priority hint first) and two font preloads by
default. Lower-priority hints above those budgets are removed from buffered HTML and `Link`
response headers. The actual image and font elements remain unchanged and load normally.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  performance: {
    preload: {
      mode: "enforce",
      maxImages: 1,
      maxFonts: 2,
    },
  },
});
```

Farm.js prints one actionable warning when a route exceeds a budget. Use `mode: "warn"` to audit an
existing application without removing any hints. Mark the likely LCP image with `preload` (or
`fetchPriority="high"`) and set `preload: false` on font declarations that are not needed above the
fold.

What the budgets count and leave alone:

- Route scripts, stylesheets, and module preloads are not removed.
- Budgets count resources, not hints: a URL preloaded in both the HTML and the `Link` header counts
  once, and its hints are kept or removed together.
- Preload-looking text inside comments, scripts, and other inert content is left unchanged,
  including when surrounding Unicode text changes length during case conversion.

Production responses reuse buffered HTML without a body decode/re-encode when Farm.js can prove it
contains no preload candidates. `Link` header budgets still apply, and HTML transformed by plugins
is checked after those transforms. Candidate-bearing documents retain the full combined budget.

## Layers

Use `extends` to compose ordinary Farm.js-shaped directories and packages. Entries apply from left
to right, and project files and configuration have final priority.

Farm.js fills in `layers` on the resolved config. Setting `layers` in the app or a layer's own
config file produces an unknown-option warning. A programmatic `createServer` call can pass the
resolved layer graph directly.

Farm.js warns once about the unsupported Next.js `output` option whether the app, a layer, or both
declare it.

```ts
export default defineConfig({
  extends: ["@company/farm-base", "./layers/commerce"],
});
```

A layer may contain an optional plain `farm.config.ts` plus its own `src/app`, components,
middleware, APIs, and programmatic routes. It does not use a separate layer registration function.
See [Layers](/docs/layers) for package structure, merge rules, aliases, generated types, and
override behavior.

## Content Security Policy

Configure an app-wide Content Security Policy under `security.csp`. Farm.js applies it to pages, API
responses, and pre-rendered output through the same response-header pipeline in development and
production.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  security: {
    csp: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:"],
        fontSrc: ["'self'", "data:"],
        connectSrc: ["'self'", "https:", "wss:"],
      },
    },
  },
});
```

Directive names may use camelCase or kebab-case. Farm.js rejects duplicate normalized names,
newlines, and directive values containing semicolons so configuration cannot accidentally create a
second policy directive.

You can also pass an already serialized policy as
`csp: "default-src 'self'; object-src 'none'"`. The longer `contentSecurityPolicy` config name is
intentionally unsupported; use `csp`.

### Report-only mode

Use report-only mode while auditing an existing application:

```ts
security: {
  csp: {
    reportOnly: true,
    directives: {
      defaultSrc: ["'self'"],
      reportTo: ["csp-endpoint"],
    },
  },
}
```

### Nonces for a strict script policy

Farm.js emits small inline hydration, theme, and route-state bootstraps. The first example uses the
compatibility path, so it permits inline scripts. Without `nonce: true`, Farm.js warns when a
configured policy would block its inline framework scripts.

For a strict script policy, enable Farm.js's managed script authorization and remove
`'unsafe-inline'`:

```ts
security: {
  csp: {
    nonce: true,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
    },
  },
}
```

For dynamic HTML, Farm.js generates a fresh nonce for every response before rendering it. It adds
the nonce to the directive that governs script elements (`script-src-elem`, then `script-src`,
then `default-src`).

Only scripts that are given the nonce carry it:

- Farm.js's own bootstrap, hydration, theme, and client entry scripts;
- the renderer's streaming scripts (React, Preact, Solid, and Svelte receive the nonce);
- scripts your app opts in.

Every other script element in the response loses its `nonce` attribute. So markup injected into the
page through `dangerouslySetInnerHTML`, CMS content, or a reflected value cannot run, even when it
brings its own `nonce`. Script contents, including Unicode text, are preserved across streamed
response chunks.

To let an inline script of your own run, give it the response nonce with `getCspNonce()` from
`@farm.js/core` in a server-rendered page or layout. It returns `undefined` when `nonce` is off, so
the same code works without a policy:

```tsx
import { getCspNonce } from "@farm.js/core";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html>
      <body>
        {children}
        <script
          nonce={getCspNonce()}
          dangerouslySetInnerHTML={{ __html: "window.appReady = true" }}
        />
      </body>
    </html>
  );
}
```

A client navigation fetches the next page as a new response, with a nonce of its own, while the
page's policy still trusts the nonce of the response that loaded it. Farm.js runs the scripts the
navigation response gave its nonce (such as React's streaming scripts) with the page's nonce, and
leaves every other script without one, so the same rules hold after a navigation as on a full load.

Libraries that render their own inline script take the nonce as a prop: pass `getCspNonce()` to
next-themes' `ThemeProvider` (`nonce`) or react-wrap-balancer's `Balancer` and `Provider`
(`nonce`).

### Prerendered HTML

For fully prerendered HTML, the same option keeps the page static. Farm.js hashes the exact
contents of the inline scripts that carry the nonce (its own and the ones you opted in) with
SHA-256, removes the build-time nonce, and emits a route-specific policy with those hashes.

- Inline scripts that were not opted in get no hash and do not run.
- External scripts still need their origin in `script-src` or `script-src-elem`.
- A nonce is never cached or reused: in nonce mode Farm.js renders PPR routes per request instead
  of serving a shared shell.

Keep `reportOnly` on while auditing and verify every third-party script and connection before
enforcing the policy.

### Upgrading from earlier nonce mode

Before this release, nonce mode gave the response nonce to every script element in the document,
including app-authored ones, and prerendered pages hashed every inline script. If your app renders
inline scripts of its own under `nonce: true`, add `nonce={getCspNonce()}` to each one. Until then
the policy blocks them, which `reportOnly` shows without breaking the page.

## Server HTTP policy

Farm.js applies one request-body limit to API routes, integrations, workflow HTTP triggers, and
uploads handled by those surfaces. The default is 10 MB.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  server: {
    bodySizeLimit: "10mb",
    trustProxy: false,
    headersTimeout: "60s",
    requestTimeout: "5m",
    keepAliveTimeout: "5s",
    gracefulShutdownTimeout: "30s",
    health: {
      livenessPath: "/_farm/health/live",
      readinessPath: "/_farm/health/ready",
    },
  },
});
```

### Request body limits

Farm.js checks `Content-Length` when present and also counts the received bytes, so chunked
requests cannot bypass `bodySizeLimit`. Oversized requests receive `413 Payload Too Large` before
the route or integration handler runs. Server Actions keep their separate, tighter
`serverActions.bodySizeLimit` setting.

Body rejection initiates stream cancellation without waiting for producer cleanup. This also
applies to cloned requests: an unread original body cannot delay the rejection, and a cleanup
failure does not replace the `413` response.

The RSC development bridge applies these limits too. `POST`, `PUT`, `PATCH`, `DELETE`, and `QUERY`
bodies keep their original bytes, including multipart uploads and binary data. `GET` and `HEAD`
remain bodyless. Action origin validation runs before buffering an action body.

### Trusted proxies

`trustProxy` defaults to `false`. Enable it only when the app is behind a trusted reverse proxy
that removes client-supplied forwarding headers and writes its own `X-Forwarded-For`,
`X-Forwarded-Host`, and `X-Forwarded-Proto` values. Farm.js uses those headers for the client
address and public request URL only when the proxy is trusted.

With `trustProxy` on:

- **The request URL is the public URL.** `request.url` in middleware (and `ctx.url`), pages
  (`getCurrentRequest()`), and API routes is that public URL, in development and production alike.
  So `new URL("/sign-in", request.url)` points at the origin visitors use.
- **The client address is the last `X-Forwarded-For` hop,** the one your proxy appended. A proxy
  that appends (nginx `$proxy_add_x_forwarded_for`, most load balancers) keeps whatever the client
  sent ahead of it, so earlier hops are never trusted.
- **Behind a chain of proxies,** that address is the one the closest proxy saw. Pass a rate-limit
  `keyGenerator` if you need an outer proxy's view.

A directly exposed Farm.js server must leave it disabled so a client cannot spoof the address or
authority used by rate limits, redirects, authentication callbacks, logs, or access policy.

### Workflow runner secrets

Workflow runner secrets are accepted only through `Authorization: Bearer <secret>` or
`X-Farm-Workflow-Secret`. Farm.js does not accept secrets in query strings because URLs are
commonly retained in logs, browser history, and referrer data.

### Connection timeouts

The long-running Node adapter applies `headersTimeout`, `requestTimeout`, and `keepAliveTimeout` to
its HTTP server:

- `headersTimeout` limits how long a client can occupy a connection while sending headers.
- `requestTimeout` limits receipt of the complete request.

These are transport timeouts, not limits on route-handler or database execution. Durations accept
milliseconds or strings such as `"15s"`, `"2m"`, and `"1h"`.

Bun output doesn't use these three. Bun closes a connection that sends nothing for 10 seconds, and
Farm.js keeps that limit only until a request reaches the app. After that, an event stream that
waits between events or a handler that works for a while stays open, as on Node.

### Graceful shutdown

On `SIGTERM` or `SIGINT`, Node and Bun output:

1. immediately fails readiness;
2. stops accepting connections;
3. drains active responses and streams through Nitro;
4. waits for request handlers that already started to return (including one whose client
   disconnected);
5. then runs Farm.js integration and plugin cleanup.

`gracefulShutdownTimeout` is the maximum drain period. Once it elapses, remaining connections are
forced closed and cleanup runs even if a handler is still working. `farm dev` uses the same limit
when an edit restarts it.

The process starts plugin and integration runtime state before it begins listening, so a
successful readiness response means startup completed.

Long-running Node output guarantees the shutdown sequence. Request-driven serverless and edge
environments may not expose a reliable process shutdown event, so cleanup there remains
platform-specific and must not be required for data correctness.

### Health checks

Farm.js exposes two non-cacheable production health handlers by default:

- `GET /_farm/health/live` reports whether the process is alive. It stays successful while the
  process drains.
- `GET /_farm/health/ready` reports whether the instance should receive traffic. It returns `503`
  before startup completes and after shutdown begins.

Customize both paths through `server.health`, or set `health: false` when an adapter supplies its
own probes.

## Server action security

Server actions are same-origin application RPC endpoints. Farm.js rejects cross-origin action
requests by default and limits the encoded request body to 1 MB.

In a React app, server actions run with server components, which `serverComponents` turns on (see
[React Server Components](/docs/server-rendering#react-server-components)). There,
`experimental.serverActions` without `serverComponents` does not make server functions callable
from the browser, and Farm.js keeps rejecting client imports of server-function modules.

Without server actions, a form that uses a `"use server"` function renders and does nothing when
submitted. `farm dev` and `farm build` warn once when an app has such a function.

Apps on the Preact, Solid, Vue, Svelte, or a custom renderer need only
`experimental.serverActions`; see
[callable actions in other renderers](/docs/renderers#native-client-bindings).

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  serverComponents: true,
  experimental: {
    serverActions: true,
  },

  serverActions: {
    allowedOrigins: [],
    bodySizeLimit: "1mb",
  },
});
```

Rejected requests use generic, non-cacheable responses. Detailed parsing or execution errors stay
in server logs.

| Status | Reason                    |
| ------ | ------------------------- |
| `403`  | origin failures           |
| `413`  | oversized bodies          |
| `415`  | unsupported content types |

### Allowed origins

`allowedOrigins` adds trusted origins when a reverse proxy or multi-origin deployment makes the
browser origin differ from the server request origin. Entries can be exact origins, hosts, or
leftmost-subdomain wildcards:

```ts
serverActions: {
  allowedOrigins: [
    "https://app.example.com",
    "proxy.internal:8443",
    "https://*.preview.example.com",
  ],
}
```

Do not use `allowedOrigins` as a replacement for CORS or as a public API allowlist. Browser action
requests must provide a matching `Origin` or `Referer`; Farm.js accepts
`Sec-Fetch-Site: same-origin` when both are unavailable. Explicitly configured origins can cross a
trusted proxy boundary.

With [`server.trustProxy`](#server-http-policy) on, an action's origin is checked against the
public origin the proxy's `X-Forwarded-Host` and `X-Forwarded-Proto` name, in RSC and islands
apps, in development and production. An app behind a TLS-terminating proxy needs no
`allowedOrigins` entry for its own public origin.

### Action body limit

`bodySizeLimit` accepts bytes or strings such as `"500kb"`, `"2mb"`, and `"2MiB"`. Farm.js checks
`Content-Length` when present and also counts streamed bytes, so chunked requests cannot bypass the
limit.

When streamed action input exceeds the limit, Farm.js cancels it without awaiting producer cleanup
or another branch of a cloned request. Cleanup errors do not replace the action's `413` rejection.

### Middleware does not protect actions

An action is addressed by its id, not by the route that renders it. The browser POSTs it to the
current page's URL, and any page URL works, so the action runs under the middleware of whatever URL
the request names. A guard in `src/app/admin/middleware.ts` does not stop a POST to `/` that invokes
an action defined for the admin page. Next.js behaves the same way.

Authorize inside every action that reads or changes protected data:

```ts
"use server";

import { auth } from "@farm.js/auth/server";
import { db } from "@/db";

export async function deleteProject(projectId: string) {
  const user = await auth.user({ required: true });
  const project = await db.project.findUnique({ where: { id: projectId } });
  if (project?.ownerId !== user.id) throw new Error("Forbidden");
  await db.project.delete({ where: { id: projectId } });
}
```

For checks that many actions share, define them as `createServerFn` functions with
`createServerMiddleware` (see [Composable middleware](/docs/api-client#composable-middleware)):
that middleware runs for every call of the function, whichever URL carried it.

## Next-style route exports

Farm.js route modules can expose compact rendering options directly on the page when the behavior
belongs to that route.

**src/app/blog/page.tsx**

```tsx
export const dynamic = "force-static";
export const revalidate = 60;

export default async function BlogPage() {
  return <main>...</main>;
}
```

## Route rules

Farm.js's `redirects()`, `rewrites()`, and `headers()` config functions use the same source pattern
syntax.

### Source patterns

- `:name` captures one path segment, while `:name*` and plain `*` capture the remaining
  characters.
- All other source characters are matched literally, except that a trailing slash makes no
  difference: `/old` and `/old/` both match requests for `/old` and `/old/`.
- Sources must be pathname patterns beginning with `/`. Query strings and hashes belong in redirect
  or rewrite destinations and are rejected in sources because matching operates on the request
  pathname.
- Redirect and rewrite destinations can reuse named captures or use numbered captures such as
  `$1`.
- Captured path segments are decoded and safely re-encoded before interpolation; empty segments in
  catch-all captures are removed consistently in development and production.
- For redirects and rewrites, the incoming query string is preserved when the destination has no
  query. A query written in the destination replaces the incoming query string.

With a `basePath`, sources match the path below it, as routes do: `/old` matches a request for
`/console/old`. An internal redirect destination is sent with the `basePath`, so `/new` redirects
to `/console/new`; a destination that already starts with it is kept.

Put a rule with a literal suffix before the general catch-all. The suffix matches the end of the
last captured segment and stays out of the parameter value. For example, the first rule below
redirects `/old/guide/start.mdx` to `/new/guide/start.md`. An extensionless request for
`/old/guide/start` falls through to the second rule.

```ts
export default defineConfig({
  async redirects() {
    return [
      { source: "/old/:path*.mdx", destination: "/new/:path*.md", permanent: true },
      { source: "/old/:path*", destination: "/new/:path*", permanent: true },
    ];
  },
});
```

Redirect `statusCode` accepts only HTTP redirect statuses `301`, `302`, `303`, `307`, or `308`.
Use `permanent: true` for the default permanent `308`; otherwise Farm.js defaults to temporary
`307`. Invalid values fail config resolution instead of producing a non-redirect response with a
Location header.

### Request order

Development and production handle a request in the same order:

1. redirects, before any route or middleware;
2. rewrites;
3. app middleware;
4. the route.

An internal rewrite is routed as a direct request for its destination would be, so the
destination's middleware and its page or API route answer it, and middleware for the requested path
does not run.

Rewrites use after-files semantics in development and production: an existing Farm.js page, API,
integration, docs, image, or metadata route wins, and the rewrite is considered only as a fallback.

The server renders a rewritten page at the destination, so `usePathname()`, `useSearchParams()` and
`useQueryState()` read the destination's path and query there. In the browser they read the URL in
the address bar, from right after hydration. The same goes for `ctx.rewrite()` in middleware.

A rewrite destination on another origin is proxied: Farm.js forwards the request there and returns
the upstream response, in development and production. As a proxy does, it drops the hop-by-hop
headers (`Connection` and the fields it names, `Keep-Alive`, `Proxy-Authorization`,
`Proxy-Authenticate`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`) in both directions.

### Configured headers

Configured response headers are applied after route handlers in both modes, so they win when the
same header is returned by a handler. They match the requested path and also apply to redirects
and middleware responses.

Two headers are additive:

- **`Link`:** handler and configured link values are merged instead of replacing one another.
- **`Set-Cookie`:** each handler or configured cookie remains a separate response header.

### On the RSC pipeline

Apps on the RSC pipeline (`serverComponents: { mode: "rsc" }`) apply all three the same way in
`farm dev` and in their production server. A page's RSC payload (`/about.rsc`) matches as its page:

- headers for `/about` apply to it,
- a redirect sends it to the destination's payload, and
- a rewrite renders the destination's payload.

A static page that any of them matches is rendered on each request instead of prerendered, because
a prerendered file never reaches the server that applies them.

### Rules for URL patterns

Use `routeRules` when behavior belongs to a URL pattern instead of one page file. Rules are
normalized into Farm.js redirects/headers and passed to Nitro route rules for production adapters.

Prefer route-level exports when one page owns the behavior. Prefer `routeRules` for broad groups,
deployment-facing cache policy, API CORS, static asset headers, and legacy redirects.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  routeRules: {
    "/": { prerender: true },
    "/blog/**": { swr: 3600 },
    "/admin/**": { render: "dynamic" },
    "/api/**": { cors: true },
    "/assets/**": {
      headers: {
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    },
    "/old": { redirect: "/new" },
  },
});
```

| Rule                                  | Effect                                                                                                    |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `prerender: true`, `render: "static"` | [Prerenders pages](#prerendered-pages) that read nothing about the request.                               |
| `render: "dynamic"`                   | Forces a dynamic response.                                                                                |
| `swr`, `isr`                          | Accept `true` or a TTL in seconds.                                                                        |
| `cors: true`                          | Applies permissive API CORS headers; pass an object when you need a specific origin, methods, or headers. |

A pattern matches as Nitro's router does: `:name` matches one segment, and `*`, `**`, `:name*` or
`:name+` match any number of segments. A pattern may have only one of these, so write
`/:locale/docs/**` rather than `/*/docs/**`. Config resolution rejects a pattern with two and
suggests the named form.

Rules can also provide `runtime`, `regions`, and `maxDuration` defaults. File pages, API routes, and
layouts can override them with named exports. See [Route Runtime](/docs/route-runtime) for
inheritance and deployment behavior.

### Prerendered pages

`prerender: true` and `render: "static"` write the pages a pattern covers as files at build time,
like [`experimental.staticPages`](/docs/server-rendering#let-the-build-decide) does for the whole
app. The build renders each page once. It keeps the page on the server, and logs why, when:

- the render reads headers, cookies or the query string,
- middleware, a redirect or a rewrite applies to the path, or
- the page sets its own mode, such as `dynamic = "force-dynamic"` or `revalidate`.

A page with dynamic segments needs `generateStaticParams`. Data the render fetched stays as built
until the next deployment. Use `isr` or `swr` seconds for a page that should refresh.

Only the pages a rule names change. A more specific rule makes an exception:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  routeRules: {
    "/shop/**": { prerender: true },
    "/shop/cart": { prerender: false },
    "/shop/sale": { prerender: false, swr: 60 },
  },
});
```

`/shop/cart` renders on each request, and `/shop/sale` is cached and refreshed after 60 seconds. For
a single page, you can export [`dynamic` or `revalidate`](/docs/server-rendering) from its file
instead.

### Cached responses

On Vercel, an `isr` rule lets the CDN keep a page as if the page exported that `revalidate`. `true`
keeps it until the next deployment. The page's own `revalidate` or `dynamic` wins, and a page that
reads the visitor's cookies or headers renders on each request. For an API route, use a `swr` rule
or send `Cache-Control` from the route.

On a production server, and on Vercel, a `swr` or `cache` rule stores the pages it covers and serves later
requests from that copy with `X-Cache: HIT`. This includes a page that renders on each request
because it sets no `dynamic` or `revalidate`. Nitro renders such a page without the request's
cookies, `Authorization`, query string, or any header the rule does not key on, so one render
serves everyone.

A page whose render is still one visitor's keeps `Cache-Control: private, no-store`, is never
stored, and emits a `cache.bypass` [event](/docs/observability) naming the reason. That is a page
that:

- reads `cookies()`, `headers()` or the request,
- has middleware data or a request `context`,
- has an error status, or
- streams a Suspense boundary.

A path that middleware may guard skips the rule's cache on a production server. The middleware
reads each visitor's own request, cookies and headers included, and what it lets through stays
private, as in [Responses behind middleware](/docs/cache-ppr#responses-behind-middleware). To keep
the stored copy, set `cache: "public"` on middleware that never decides who may read a page.

On Netlify, an `isr` rule caches a response on Netlify's CDN only when Farm.js sends it with a
shared `Cache-Control`. A response Farm.js marks `private` or `no-store` is never stored for other
visitors: a request with cookies or an `Authorization` header, middleware data, a render that read
the request, an error, or a dynamic render with no cache policy such as `revalidate`.

The same holds for any other response of an `isr` route, API routes and middleware responses
included. Only a `200` to a request without `Cookie` or `Authorization`, with no `Set-Cookie` and
no `Vary` on either, is cached on the CDN. The rest are sent `Cache-Control: private, no-store`
unless they set their own.

### CORS

API routes remain same-origin by default in development and production. Add `cors` only to route
patterns that intentionally form a cross-origin browser API.

A `cors` rule admits JSON from another origin, not form or `text/plain` bodies: an endpoint whose
body schema is JSON answers those with `415` when they come from another origin. See
[Body and query input](/docs/api-routes#body-and-query-input).

A `cors` rule answers a browser preflight (`OPTIONS` with `Origin` and
`Access-Control-Request-Method`) with `204` before middleware and routes run. Every other
`OPTIONS` request reaches app middleware and the route: an API route's `OPTIONS` export, or `405`
with an `Allow` header when it has none. `farm dev` behaves the same way.

Vite's own development requests (modules, `/@vite/client`, `/@fs/`) keep Vite's default CORS for
`localhost` origins. An app that sets `vite.server.cors` hands CORS for every development request
back to Vite.

## Minimal project layout

Farm.js keeps the base project small:

```txt
farm.config.ts
src/
  app/
    page.tsx
```

Add optional files only when the app needs them:

```txt
docs.config.ts              # Optional split for a large docs configuration
docs.json                   # Optional serializable docs configuration
src/app/api/**/route.ts
src/app/**/middleware.ts
src/lib/integrations.ts
```

## Cron in config

Cron entries keep timing policy in `farm.config.ts` while application work stays in an ordinary API
route.

```ts
export default defineConfig({
  cron: {
    dailyCleanup: {
      schedule: "0 2 * * *",
      path: "/api/maintenance/cleanup",
    },
  },
});
```

`cron.provider` picks who runs the schedules:

- **`"host"`**, the default, is the platform you deploy to with `deploy.target` or `deploy.preset`
  (Vercel Cron, Cloudflare Cron Triggers, or Nitro tasks).
- **`"farmjs"`** hands them to Farm.js Infra. Use `cron: { provider: "farmjs", jobs: { ... } }`, or
  `cron: { provider: "farmjs" }` with route-local schedules, then run
  `farm cron sync --url https://app.example.com --apply` after deployment.

See [Cron: choose the provider](/docs/cron#choose-the-provider) for credentials, planning, and
cleanup. See [Cron](/docs/cron) for route protection, local commands, UTC syntax, deployment
behavior, and reliability boundaries.

## Integrations in config

```ts
import { defineConfig } from "@farm.js/core";
import { stripe } from "@farm.js/stripe";
import { supabase } from "@farm.js/supabase";

export default defineConfig({
  integrations: {
    billing: stripe({
      secretKey: process.env.STRIPE_SECRET_KEY,
    }),
    auth: supabase({
      url: process.env.SUPABASE_URL,
      anonKey: process.env.SUPABASE_ANON_KEY,
    }),
  },
});
```

The keys become typed namespaces. `billing` becomes `api.billing`, and `auth` becomes `api.auth`.

## One-shot migrations

Use `migrations.commands` when the app needs a predictable command before build or deploy. This
keeps schema setup close to the database and integration config without turning the framework into
a migration engine.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  migrations: {
    commands: [
      "pnpm drizzle-kit migrate",
      {
        name: "integration schema",
        command: "farm generate --orm sqlite --output ./farm-integrations.sql",
        env: {
          FARM_SCHEMA: "integrations",
        },
      },
    ],
  },
});
```

Run them with:

```bash
farm migrate
```

Each command runs from the project root unless it sets `cwd`. Commands run in order and the CLI
stops on the first failure.

## Production-site telemetry

Farm.js production server runtimes automatically detect their public HTTPS origin from incoming
requests and report it to Farm.js's production-sites dashboard. No URL configuration is required.
To disable this product telemetry for a deployment:

```ts title="farm.config.ts"
export default defineConfig({
  telemetry: false,
});
```

Farm.js schedules a small check-in after the first non-health production request and never waits
for it before returning the application response. Only the detected origin, Farm.js version,
renderer, and deployment target are sent. See [Product telemetry](/docs/telemetry) for
validation, privacy, retention, preview-environment, opt-out, and static-export details.

## Farm.js Infra analytics

An app whose server environment sets `FARMJS_API_KEY` to a Site analytics key reports request and
MCP tool analytics to that key's Farm.js Infra project. A key reaching several projects also needs
`FARMJS_PROJECT_ID`. Each request is reported with its route template and the path it asked for
(never its query string). Set `analytics: false` to never send them. See
[Farm.js Infra analytics](/docs/infra-analytics) for what is sent and how.

## Deployment config

```ts
export default defineConfig({
  deploy: {
    target: "vercel",
    outputDir: ".vercel/output",
  },
});
```

`deploy.target` selects the deployment provider: `vercel`, `cloudflare`, `netlify`, or `node`.
Farm.js resolves that to the matching Nitro preset and output shape unless you override it. Set
`deploy.preset` to build with another Nitro preset. See
[First-class targets](/docs/deployment#first-class-targets).

Any other target name, such as a typo, fails when Farm.js resolves the config, so `farm dev`,
`farm build`, `farm start`, and `farm deploy` stop with an error that lists these targets.

### Deployment identity

Farm.js assigns one deployment ID to the server and browser output so requests from an older open
page can be detected safely.

```ts
export default defineConfig({
  deploymentId: process.env.RELEASE_ID,
});
```

When `deploymentId` is omitted, Farm.js checks `FARM_DEPLOYMENT_ID`, `VERCEL_GIT_COMMIT_SHA`, and
`CF_PAGES_COMMIT_SHA`, then calls `generateBuildId` for production builds. Development uses
`"development"`.

For a custom build ID, return one stable value for every instance of the same release:

```ts
export default defineConfig({
  generateBuildId: async () => process.env.GIT_SHA || `build-${Date.now()}`,
});
```

Prefer a CI release or commit identifier when a deployment runs on multiple servers. See
[Deployment](/docs/deployment#rolling-deployment-safety) for mismatch behavior.

## Production notes

- Production route discovery disables filesystem watching, including when `vite.server.watch` is
  configured. That option still applies to development; a one-shot build does not need a live
  watcher.
- Keep secrets in environment variables, not committed config.
- Use `storage.driver` and `storage.mounts` for KV data read through `getStorage()`.
- Use a raw object at `storage.client` only when schema-backed integrations need a database
  client; see [Database and ORM Clients](/docs/integrations/orm-storage).
- Use `migrations.commands` for schema setup that should be explicit in CI.
- Use `docs.entry` when the docs runtime should be mounted automatically.
- Prefer route-level exports such as `dynamic`, `revalidate`, and `ppr` when behavior belongs to
  one page.
- Prefer `routeRules` for broad URL patterns and platform-level cache/header behavior.
- Keep `serverActions.allowedOrigins` empty unless the deployment has a known proxy-origin
  mismatch.
- Give every rolling release one stable `deploymentId`; do not generate a different value per
  server instance.
- Treat every server action as a public endpoint and authorize the current user inside the action
  or its `createServerMiddleware`; route middleware does not run for the action's own route.
- Keep `farm.config.ts` as the single control plane instead of spreading framework behavior across
  many root files.
