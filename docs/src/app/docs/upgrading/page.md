---
title: "Upgrading to 0.2"
description: "Move a Farm.js app from 0.1 to 0.2: the upgrade command, two config keys to rename, behavior changes by release, and deprecated APIs that still work."
section: "Start"
---

# Upgrading to 0.2

Farm.js 0.2.0 follows 0.1.87. It removes no stable API: everything deprecated in 0.1 still works
under the [stability policy](/docs/stability) and logs where to move. Most apps upgrade with one
command and two config renames.

Coming from a 0.1 beta or an early 0.1 release? Read [Upgrading to 0.1](/docs/0.1/upgrading) as
well. It lists the changes within 0.1, each with the release that introduced it, including the
agent surfaces every app now answers and the feature packages an app installs itself.

## Upgrade the packages

Run the upgrade command from the app root:

```bash
farm upgrade --latest
```

It moves every published `@farm.js/*` dependency to its `latest` tag with the app's package
manager. Packages in the shared release group, such as `@farm.js/core`, `@farm.js/cli`,
`@farm.js/devtools`, and the integrations, move to the newest 0.2 release. The renderers
(`@farm.js/react`, `@farm.js/preact`, `@farm.js/solid`, `@farm.js/vue`, and `@farm.js/svelte`) move
to their stable 0.2 line. Preview the commands first with `farm upgrade --latest --dry-run`.

To upgrade by hand, keep every shared-group package on the same version. The integration packages
pin `@farm.js/core` exactly, so mixing versions produces peer conflicts:

```bash
pnpm add @farm.js/core@latest
pnpm add -D @farm.js/cli@latest @farm.js/devtools@latest
```

If the app declares `vite`, set it to the exact version in `dependencies.vite` of the installed
`node_modules/@farm.js/core/package.json`. Another version installs a second Vite beside core's.
`farm upgrade` does this after it installs core.

pnpm 10.16 and newer can hold back versions published in the last day through
`minimumReleaseAge`. Templates add `@farm.js/*` to `minimumReleaseAgeExclude`; add the same entry
to your `pnpm-workspace.yaml` if an upgrade right after a release resolves an older version.

## Rename two config keys

Both old spellings still work in 0.2 and log a deprecation warning that names the new key.

Server components moved out of `experimental`. The top-level key takes the same values: `true` or
`{ mode: "islands" }`, `{ mode: "rsc" }`, or `false`. Setting both spellings to different engines is
an error.

```ts title="farm.config.ts"
export default defineConfig({
  // Before: experimental: { serverComponents: true },
  serverComponents: true,
});
```

The React compiler option moved out of the renderer's `experimental` block. It takes the same
values, and setting both keys is an error. See [the AOT compiler](/docs/renderers/react#aot-compiler).

```ts title="farm.config.ts"
export default defineConfig({
  // Before: renderer: react({ experimental: { compiler: true } }),
  renderer: react({ compiler: true }),
});
```

## Behavior changes in 0.2

Each change names the release that introduced it, so skip anything at or below the version you are
coming from.

### Middleware gets a Web `Request` in development

From 0.2.7, `ctx.request` in `middleware().use()` and in config middleware is a Web `Request` in
`farm dev`, as it already was in production builds. Reading its body leaves the body for later
middleware and the route, and a body over `server.bodySizeLimit` answers `413`.

Middleware written against the Node request that development used to pass worked in `farm dev` but
not in production builds. It now fails the same way in both, so read the request the Web way:

| Node request                        | Web `Request`                                                  |
| ----------------------------------- | -------------------------------------------------------------- |
| `ctx.request.headers.cookie`        | `ctx.request.headers.get("cookie")` or `ctx.cookies.get(name)` |
| `ctx.request.headers["x-name"]`     | `ctx.request.headers.get("x-name")`                            |
| `ctx.request.url` (a path)          | `ctx.pathname` and `ctx.url.search`                            |
| `ctx.request.on("data")`, `.pipe()` | `await ctx.request.text()`, `.json()` or `.body`               |

The type is `FarmMiddlewareRequest`, a `Request` with `socket.remoteAddress` for the caller's
address. Code that already read headers with `.get()` works unchanged.

### `farm build` reuses an unchanged build

From 0.2.8, a second `farm build` with nothing changed reuses the previous output instead of running
the whole pipeline again. Builds that prerender pages, use plugins or Vite plugins, the docs engine,
mobile, desktop, or a `getStaticPaths` page always rebuild.

Set `FARM_BUILD_CACHE=0` when a build reads files it does not import, such as a Tailwind `@source`
directory outside the app, or copies a native package out of `node_modules`. `FARM_BUILD_CACHE`
values other than `0` and `1` now throw; in 0.2.7 and earlier they turned the cache off. See
[Reuse an unchanged build](/docs/cli#reuse-an-unchanged-build).

### API routes answer thrown responses like pages

From 0.2.6, a thrown `Response`, `redirect()`, `permanentRedirect()`, or `notFound()` in an API route
answers the way it does in a page, instead of with a `500`. `notFound()` answers `404` to native
screens and MCP too. A client that treated that `500` as a signal now gets the real status.

### Vite plugin middleware answers its own paths first

From 0.2.3, a Vite plugin in `vite.plugins` that adds middleware in `configureServer` answers its own
paths ahead of Farm.js's routes in `farm dev`, as it does in plain Vite. Before, Farm.js's page
handler answered those paths with its 404 page. `farm preview`'s guard still checks every request
first.

## Deprecated APIs

These still work in 0.2, except `transformPage` (see below), and log where to move. They are
scheduled for removal in a later minor release, so replace them while you upgrade.

### Plugin lifecycle hooks

| Deprecated                                                      | Use instead                      |
| --------------------------------------------------------------- | -------------------------------- |
| `init`                                                          | `setup`                          |
| `config`                                                        | `configure`                      |
| `ready`                                                         | `runtime.start`                  |
| `shutdown`                                                      | `runtime.close`                  |
| `devServerCreated`                                              | `dev.server`                     |
| `hmrUpdate`                                                     | `dev.update`                     |
| `buildStart`, `beforeBundle`                                    | `build.before`                   |
| `buildEnd`, `afterBundle`                                       | `build.after`                    |
| `beforeNitroBuild`                                              | `build.configure`                |
| `routeDiscovered`, `middlewareDiscovered`, `apiRouteDiscovered` | `router.discovered`              |
| `routesGenerated`                                               | `router.generated`               |
| `beforeRouteMatch` / `afterRouteMatch`                          | `router.before` / `router.after` |
| `beforeRender`                                                  | `render.before`                  |
| `afterRender`, `transformHTML`                                  | `render.html`                    |
| `transformPage` (never runs)                                    | `render.before` or `render.html` |
| `beforeApiHandler`, `beforeRequest`                             | `runtime.before`                 |
| `afterApiHandler`, `afterResponse`                              | `runtime.after`                  |
| `requestContext` on the plugin context                          | `ctx.req`                        |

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

### Integrations and schemas

| Deprecated                                               | Use instead                           |
| -------------------------------------------------------- | ------------------------------------- |
| `slot` on integration descriptors, `FarmIntegrationSlot` | `category`, `FarmIntegrationCategory` |
| `requestContext`, `FarmIntegrationRequestContextStore`   | `req`, `FarmRequestStore`             |
| `defineIntegrationSchema`                                | `defineSchema` (an exact alias)       |
| `FarmIntegrationSchema*` types                           | the matching `FarmSchema*` types      |

### Configuration and routes

| Deprecated                                   | Use instead                                          |
| -------------------------------------------- | ---------------------------------------------------- |
| `experimental.serverComponents`              | `serverComponents`, from 0.2.0 (the same values)     |
| `react({ experimental: { compiler } })`      | `react({ compiler })`, from 0.2.0                    |
| The built-in DevTools dashboard (`devtools`) | `devtools()` from `@farm.js/devtools` in `plugins`   |
| `defineCron()`                               | `cron` in `farm.config.ts`, pointing at an API route |
| `generateStaticParams`                       | `getStaticPaths`                                     |
| `md.routes`                                  | `md.expose`                                          |
| `security.contentSecurityPolicy`             | `security.csp`                                       |

## Getting help

If an app behaves differently after upgrading, run `farm doctor` and open an issue with its output,
the renderer, and the deployment target.
