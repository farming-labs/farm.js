---
title: "Deployment"
description: "Build deployable output with Farm.js's deploy config and Nitro presets, from first-class targets to custom Nitro output."
section: "Runtime"
---

# Deployment

Build deployable output with Farm.js's deploy config and Nitro presets. Farm.js owns route
discovery, framework conventions, and app bundling; Nitro owns the final server output shape.

Scheduled routes are configured through framework [Cron](/docs/cron):

- Vercel builds receive native Build Output API cron entries.
- Cloudflare Worker builds receive Wrangler triggers.
- Other adapters can consume `.farm/cron-manifest.json`.

Dynamic pages and APIs can select their execution runtime, regions, and duration with file exports,
layout defaults, programmatic routes, or route rules. See [Route Runtime](/docs/route-runtime) for
precedence, provider support, and generated deployment output.

## Target-based deploy config

**farm.config.ts**

```ts
export default defineConfig({
  deploy: {
    target: "vercel",
    output: ".vercel/output",
  },
});
```

## First-class targets

| Target     | Preset           | Default output                         |
| ---------- | ---------------- | -------------------------------------- |
| vercel     | vercel           | `.vercel/output`                       |
| cloudflare | cloudflare-pages | `.farm/.output`                        |
| netlify    | netlify          | `dist` + `.netlify/functions-internal` |
| node       | node-server      | `.farm/.output`                        |

These targets get the most polished Farm.js defaults. They map `deploy.target` to a Nitro preset,
output directory, and the matching `farm deploy` command when Farm.js has a deploy wrapper for that
platform.

`deploy.target` accepts only these four names. Farm.js rejects any other target, such as the typo
`"vercell"`, with an error that names the value and lists the targets. It does this when it
resolves the config, before the build starts.

To deploy with a Nitro preset that has no first-class target, such as `bun` or `aws-lambda`, set
`deploy.preset` instead. See [Nitro preset pass-through](#nitro-preset-pass-through).

When no target or preset is configured, `FARM_DEPLOY_TARGET=vercel farm build` picks one of the four
targets for that build. A config with its own target or preset wins; read the variable there, as in
the [preset showcase](#preset-showcase), to switch such an app.

Without the variable, Farm.js recognizes platform CI through `VERCEL`, `NETLIFY`, and `CF_PAGES`.
Detection is enabled only by the values `1` or `true` (case-insensitive); unset, empty, `0`,
`false`, and other values do not select a platform. An explicit target, preset, or CLI override
remains authoritative.

### Client asset caching

A production build serves Farm.js's content-hashed client files with
`Cache-Control: public, max-age=31536000, immutable`. A hashed file's name changes whenever its
bytes do, so a browser keeps it for a year and never asks for it again, on a repeat visit or on a
client navigation that loads a new chunk.

The policy applies on every first-class target (`node`, `vercel`, `netlify`, and `cloudflare`), on
Bun, and on other `deploy.preset` presets wherever Nitro maps public assets and route rules into
the preset's output.

The files are:

- every chunk under `/chunks/` and every asset under `/assets/` whose name carries Farm.js's
  `-h<hash>` fingerprint, such as `/chunks/page-h1a2b3c4d.js`, `/assets/farm-client-h1a2b3c4d.css`,
  and the self-hosted fonts in `/assets/fonts/`
- the hashed client entries at the root: `/farm-client-h<hash>.js`, islands mode's
  `/farm-client-boot-h<hash>.js`, and the mobile client's `/farm-mobile-client-h<hash>.js`

Everything else keeps revalidating with the platform's default:

- files from `public/` such as `/favicon.ico` and `/robots.txt` (including any under
  `public/assets/`)
- the stable `/farm-client.js` and `/farm-client.css` URLs
- HTML, and every page and API response

Hashed client files are served at the origin root, so an app with a `basePath` such as `/console`
still loads them from `/chunks/...`; the policy applies there too.

Apps on the RSC pipeline (`serverComponents: { mode: "rsc" }`) keep all of their hashed files in
`/_farm/assets/`, a directory of their own with the same one-year policy. Set `build.assetsDir` in
the app's Vite config to use another one.

Farm.js sets the policy through Nitro:

- **A directory that holds only hashed files,** usually `chunks/` and `assets/`, becomes a Nitro
  `publicAssets` directory with a one-year `maxAge`. Nitro sends the header from Node and Bun
  servers and writes it to `_headers` on Netlify and Cloudflare. It serves the directory from the
  CDN without the server function, so a chunk an old deployment referenced is a `404` that no
  cache keeps.
- **A directory shared with a file from `public/` or with an app route,** such as a page at
  `/assets/[id]`, gets a header rule for each hashed file instead and stays shared with the app.

On Vercel, a header route matching the same filenames runs before the filesystem handler.

A `routeRules` entry of the app that sets `Cache-Control` for a hashed file wins over this policy,
whether it names the file's directory (`"/assets/**"`) or every path (`"/**"`):

```ts
export default defineConfig({
  routeRules: {
    "/assets/**": { headers: { "cache-control": "public, max-age=600" } },
  },
});
```

`farm dev` is unchanged: Vite serves modules with its own caching.

### Stylesheets per page

A production build gives each page the CSS of the modules it loads, not every route's.

The CSS that `globals.css`, the root layout and the client entry import, including CSS they share
with routes, goes into the app's stylesheet (`/assets/farm-client-h<hash>.css`), which every page
links.

Server-only pages and layouts put their CSS there too, in route order: the root layout's, then
nested layouts', then pages'. A page can therefore override its layouts. The CSS of server-only
slot, error and not-found pages comes between the layouts' and the pages'. When a server-only page
sits in a layout that hydrates, that layout's CSS goes there as well, ahead of the page's. `farm dev`
links stylesheets in the same order. In Vue and Svelte apps, the stylesheet also has the `<style>`
blocks of server-only files and of the components they render.

A page that hydrates, a layout below the root that hydrates, and an island get their own
content-hashed stylesheets under `/assets/`:

- **On a first load:** the server-rendered HTML links them after the app's stylesheet, so the
  page is styled before any script runs. That includes islands that load later (`visible`,
  `idle`, `interaction`).
- **On a client navigation:** the browser adds a page's stylesheets before it renders the page,
  and keeps those it already has. The stylesheets of earlier pages stay in the document.

Because earlier pages' stylesheets stay, two routes whose CSS sets the same property with selectors
of equal specificity can resolve differently after a navigation than on a first load. Scope route
CSS with a class or a CSS module to avoid this.

Some modes split CSS differently:

- **Islands mode** (`serverComponents: true`) puts the CSS that server pages and layouts import in
  the app's stylesheet, so only its islands' CSS is split. A root layout with `"use client"` counts
  as part of the app there, not as an island.
- **The mobile client** keeps one stylesheet.
- **The RSC pipeline** (`serverComponents: { mode: "rsc" }`) builds its CSS separately.

### Prerendered pages on Cloudflare

Cloudflare's asset server answers a directory index such as `about/index.html` at the
trailing-slash URL and redirects the other spelling to it. Farm.js therefore writes a prerendered
page as `about.html`, served at `/about` together with its `headers()` rules from `_headers`.

When `trailingSlash: true` asks for `/about/`, Farm.js writes `about/index.html` instead. Netlify
and Vercel builds write prerendered pages the same way.

Cloudflare Pages reads at most 100 rules from `_headers`, and as many from `_routes.json`, which
names the files it serves without the worker. In a site with more prerendered pages than that, the
worker sends the other pages from their files, with the same headers. Requests for them count as
Functions requests. With the `rsc` server components engine, `headers()` rules then apply to the
pages but not to their payloads (`<page>.rsc`).

The browser posts a server action to the URL of the page it is on, and Cloudflare Pages refuses a
POST to a page it serves without the worker. Farm.js therefore leaves a prerendered page that can
call a server action out of `_routes.json`. The worker sends that page from its file and runs its
actions, and requests for the page count as Functions requests. Prerendered pages without actions
are still served without the worker.

On Cloudflare Workers (the `cloudflare-module` preset), the generated Wrangler config names those
pages in `assets.run_worker_first` for the same reason, after the rules your own config has there.

### Guarded static pages on Vercel

A page that middleware guards renders on request on every target. On Vercel, a middleware file with
`export const config = { runtime: "edge" }` runs as routing middleware in front of the pages it
guards, so those pages prerender and the CDN serves them after the middleware lets a request
through. See [Edge middleware on Vercel](/docs/middleware#edge-middleware-on-vercel).

### Server actions on static pages on Vercel

The browser posts a server action to the URL of the page it is on, and Vercel refuses a POST to a
static file. In an app that uses server actions, Farm.js sends the POST requests for its prerendered
pages to the server function. The CDN still serves the pages themselves.

### Compressed scripts and stylesheets on Vercel

Vercel compresses a static file itself when it serves it, at a lower brotli quality than a build can
afford. A Vercel build writes a brotli copy (quality 10) of every client script and stylesheet of
1 KB or more. It needs no configuration.

Routes send the copy to a browser whose `Accept-Encoding` includes `br`. The response keeps the
file's `Cache-Control` and gets `Vary: Accept-Encoding`. Any other browser gets the original file,
which Vercel compresses as before.

On farmjs.dev this cut a docs page's scripts and stylesheets from 423 KB to 351 KB.

### Server actions on static pages on Azure

Azure Static Web Apps refuses a POST to a static file too. For each prerendered page that can call a
server action, an `azure-swa` build adds a rule to `staticwebapp.config.json` that sends its POST
requests to the server function. Azure takes a config file of 20 KB at most. When the rules don't
fit, the build warns and leaves them out: render those pages on request instead.

### Static 404 page on Vercel

By default every URL that isn't a static file reaches the server function on Vercel, so a
`/wp-login.php` probe or a stale link costs a function invocation just to answer `404`.

With `experimental.staticNotFound`, the build renders the not-found page once. Vercel serves that
file, with status `404`, to any URL no route could answer, as Next.js does:

```ts
export default defineConfig({
  deploy: { target: "vercel" },
  experimental: { staticNotFound: true },
});
```

The build lists every path the server may answer, and those still reach it:

- Pages, metadata files and images, and everything below `/api` and `api.basePath`.
- Farm.js's own paths: `/_farm`, `/__farm`, `/.well-known`, `/mcp`, `/robots.txt`, `/sitemap.xml`,
  `/llms.txt`, `/llms-full.txt`, `images.path`, the health paths, and the OpenAPI routes.
- Whatever middleware folders and matchers, redirects, rewrites, integration routes, plugin
  endpoints, Nitro handlers that plugins add, and the docs runtime may match.
- Any `.md` URL, and any request asking for Markdown, so agents still get a Markdown `404`.
- The server actions of the not-found page and the root layout, which their forms and client
  components post to the missing URL. Vercel tells them by their `F-Action` header or their
  `multipart/form-data` body, so any other form posted with such a body reaches the server too.

When something may answer any path, the build keeps sending every URL to the server and logs why:

```txt
↪ Keeping missing URLs server-handled: experimental.staticNotFound is off because the rewrite source `/:path*` may match any path
```

That happens with:

- `i18n`
- middleware (yours or an integration's) that has no path `matcher`
- a root `middleware.ts` whose `config.matcher` isn't literal
- a redirect or rewrite like `/:path*`
- a catch-all page at the root such as `[...slug]/page.tsx`
- a server plugin that runs on every request, or a Nitro handler it adds for every path
- a docs entry of `/`, or a docs adapter that doesn't list its paths
- a not-found page that reads cookies, headers or its `pathname` prop

The option does nothing on other targets, with `renderer: false`, or in RSC mode.

Known limits:

- Farm.js Infra analytics doesn't count the misses Vercel answers from the file.
- The file is the same for every URL, so a layout that prints the current path shows `/404.html`
  on it.
- The client loads its route table when the page starts, instead of when a link is first pointed
  at.

## Preset showcase

Use `deploy.target` when you want one config file to control the platform output. Farm.js maps that
target to the Nitro preset, default output directory, and deploy command shape.

| Platform         | Config                 | Build command                              | Deploy command                        | Output to inspect                      |
| ---------------- | ---------------------- | ------------------------------------------ | ------------------------------------- | -------------------------------------- |
| Vercel           | `target: "vercel"`     | `FARM_DEPLOY_TARGET=vercel farm build`     | `farm deploy --vercel --prod`         | `.vercel/output`                       |
| Cloudflare Pages | `target: "cloudflare"` | `FARM_DEPLOY_TARGET=cloudflare farm build` | `farm deploy --cloudflare`            | `.farm/.output`                        |
| Netlify          | `target: "netlify"`    | `FARM_DEPLOY_TARGET=netlify farm build`    | `farm deploy --netlify`               | `dist` + `.netlify/functions-internal` |
| Self-hosted Node | `target: "node"`       | `FARM_DEPLOY_TARGET=node farm build`       | `node .farm/.output/server/index.mjs` | `.farm/.output`                        |

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";

const target = process.env.FARM_DEPLOY_TARGET ?? "vercel";

export default defineConfig({
  deploy: {
    target,
    cloudflare: {
      projectName: process.env.CLOUDFLARE_PAGES_PROJECT,
    },
    netlify: {
      site: process.env.NETLIFY_SITE_ID,
    },
  },
});
```

**package.json**

```json
{
  "scripts": {
    "build": "farm build",
    "build:vercel": "FARM_DEPLOY_TARGET=vercel farm build",
    "build:cloudflare": "FARM_DEPLOY_TARGET=cloudflare farm build",
    "build:netlify": "FARM_DEPLOY_TARGET=netlify farm build",
    "build:self-host": "FARM_DEPLOY_TARGET=node farm build",
    "start:self-host": "node .farm/.output/server/index.mjs",
    "deploy:vercel": "farm deploy --vercel --prod",
    "deploy:cloudflare": "farm deploy --cloudflare",
    "deploy:netlify": "farm deploy --netlify"
  }
}
```

The same shape lives in `examples/deployment-presets` so the preset behavior can be tested from a
real app.

## Chunk error recovery

Farm.js installs client-side chunk recovery automatically in the generated browser runtime. When
a module script, an applied stylesheet or an unhandled dynamic import fails to load after a
deployment, Farm.js reloads the current page once to pick up the newest asset manifest.

A failed `preload` or `modulepreload` hint alone leaves the page open. For example, if an optional
formatter fails to load and your app catches the import error, the user can keep editing plain
text without losing a draft. The next unhandled chunk failure can still trigger recovery.

This is meant for stale deploy assets, where a user has an older HTML page open while the server
now points at newer chunks. Farm.js stores a short session guard per page before reloading, so
repeated chunk failures do not trap the user in a reload loop.

Ordinary runtime errors are left alone. They should still be handled with route `error.tsx`,
programmatic `error` components, monitoring, and tests.

Farm.js's browser error overlay and its source-map diagnostics are development-only and are
excluded from production client bundles. Production client-plugin error hooks and chunk recovery
remain available; no configuration change is required.

## Rolling deployment safety

Farm.js embeds a deployment ID in each HTML document and sends it with SPA data, RSC navigation, and
server action requests. The server also stores the ID in an HttpOnly, `SameSite=Lax` cookie, so a
progressively enhanced form action carries the same protection before JavaScript loads.

During a rolling deployment, an open page can belong to release A while its next request reaches
release B. Farm.js handles that mismatch according to whether replay is safe:

| Request                                      | Mismatch behavior                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------ |
| SPA page data, RSC navigation, or HTML fetch | Emit `farm:deployment-mismatch` and perform a full document navigation.        |
| JavaScript server action                     | Return `409 FARM_DEPLOYMENT_MISMATCH`; never retry the mutation automatically. |
| Form server action without JavaScript        | Return the same non-cacheable `409` response using the deployment cookie.      |

Mutation requests are rejected before their action body is decoded or the handler runs. This
prevents a stale action from being replayed against a new release and accidentally creating
duplicate writes. The user can refresh and deliberately submit again.

### How requests are checked

Page responses carry the server's ID in the `x-farm-deployment-id` header, and the cookie's path is
the app's `basePath`. A page request whose header, or for a form post whose cookie, names another
deployment gets the `409`. That happens after app middleware and before the page renders or an
action runs.

- **Docs engine pages and the not-found page** count as page responses here, so a navigation from
  an old page to either is detected too.
- **Outside `@farm.js/plugin/rsc`, only page requests are checked.** API routes answer as usual.
- **A document load reads only the header,** so a stale cookie never refuses opening the app in a
  new tab.

### When the deployment cookie is set

Farm.js sets the cookie on `GET` page responses, never on a refused request, so the stale page's
forms stay refused.

A CDN does not cache a response that sets a cookie, and one that did would hand it to every
visitor. In these cases, Farm.js leaves the cookie off pages a shared cache can store:

- **In a production build,** only a page response that stays out of shared caches (`private` or
  `no-store`, with no CDN cache header) sets it. A prerendered, ISR, PPR, or other publicly cached
  page is sent without the cookie.
- **In apps built with `@farm.js/plugin/rsc`,** only a `GET` page document that stays out of
  shared caches sets it, in `farm dev` and in production. A page that `cache: "public"` middleware
  makes shareable, a prerendered page, a Flight payload, and a refused request are sent without it.

A page sent without the cookie still embeds its deployment ID, so navigations and JavaScript server
actions from it are checked.

### Set the deployment ID

Farm.js resolves the ID from explicit config, `FARM_DEPLOYMENT_ID`, `VERCEL_GIT_COMMIT_SHA`, or
`CF_PAGES_COMMIT_SHA`. Otherwise, production uses `generateBuildId` and development uses
`"development"`.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  deploymentId: process.env.RELEASE_ID,
});
```

Use a commit SHA or CI release ID shared by every server instance in one deployment. A random value
created independently when each process starts will make healthy instances reject one another's
requests.

The deployment ID is a consistency marker, not a secret or an authorization boundary. Continue to
authenticate and authorize every server action.

### Report mismatches

Applications can observe recovery and report it without replacing Farm.js's default behavior:

```ts
window.addEventListener("farm:deployment-mismatch", (event) => {
  const error = (event as CustomEvent).detail;
  sendToMonitoring(error.code, {
    clientDeploymentId: error.clientDeploymentId,
    serverDeploymentId: error.serverDeploymentId,
  });
});
```

### Skew Protection on Vercel

[Vercel Skew Protection](https://vercel.com/docs/skew-protection) keeps earlier deployments
available, so an open page can still fetch its scripts, navigate, and submit actions after a
deploy. Vercel uses the `__vdpl` cookie to route requests to the deployment that rendered the page.

Enable it in the Vercel project settings. Builds on Vercel follow that setting by default.

`farm deploy` builds locally or in CI and uploads with `vercel deploy --prebuilt`. Vercel has not
yet assigned a deployment ID when the build runs. Set `deploy.vercel.skewProtection` to generate
one.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  deploy: {
    target: "vercel",
    vercel: { skewProtection: true },
  },
});
```

Each prebuilt deployment needs a unique ID. Farm.js writes it to `.vercel/output/config.json` and
the cookie route, and skips build cache reuse for these builds. Rebuild before each upload. Set
`skewProtection: false` to disable the cookie route even if the project enables it.

What to expect:

- Full page loads get the current deployment.
- Tabs share the cookie, so opening a newer deployment in another tab can move older tabs' requests
  to it too.
- Once a deployment expires or is removed, the mismatch handling above applies.
- In RSC output, Nitro can emit a terminating header rule before the cookie route. Check the route
  order for pages with custom headers.

### Keep open pages on their release

Mismatch handling stops a stale page from running against the wrong release, but the page reloads
and the user loses what they typed. To keep the page working, keep the previous release running and
send each request to the release that rendered its page.

On your own servers, put [`@farming-labs/skew`](https://github.com/farming-labs/skew) in front of
the releases you keep running. It sends a page load to the current release and sets a cookie naming
it. Every later request goes to the release its `x-farm-deployment-id` header or that cookie names:

```bash
pnpm add @farming-labs/skew srvx
```

```ts
import { createProxy, createSkewRouter } from "@farming-labs/skew";
import { serve } from "srvx";

// Keyed by each release's deployment ID.
const releases = new Map([
  ["a1b2c3", createProxy("http://127.0.0.1:3001")],
  ["d4e5f6", createProxy("http://127.0.0.1:3002")],
]);
let current = "d4e5f6";

serve({
  port: 3000,
  fetch: createSkewRouter({ current: () => current, releases, header: "x-farm-deployment-id" }),
});
```

If a proxy or load balancer terminates TLS, the browser sends an HTTPS `Origin` on server action
requests while the releases above receive HTTP. Farm.js rejects the mismatch with `403` by default.

In each release's `farm.config.ts`, add your exact public origin (including any nonstandard port)
to [`serverActions.allowedOrigins`](/docs/configuration#server-action-security). This works with
`server.trustProxy` off.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  serverActions: { allowedOrigins: ["https://app.example.com"] },
});
```

`createProxy` preserves redirects and cookies. It replaces client-supplied forwarding headers with
the host and scheme from the request URL.

If only the router can reach your releases and you validate the public host at ingress, you can
instead set [`server.trustProxy`](/docs/configuration#server-http-policy) to `true` in each
release. Enable `trustProxy` on srvx itself only behind a trusted load balancer that overwrites
forwarding headers.

To ship a release:

1. Build it with its own `FARM_DEPLOYMENT_ID`, such as the commit SHA.
2. Start it next to the current one.
3. Add it to `releases`.
4. Make it `current`. New page loads get it, and an open page keeps its release's navigations,
   scripts, and server actions.

When you retire a release, delete it from `releases` and stop it. Its open pages reach the current
release on their next request, and the mismatch handling above reloads them.

Keep in mind:

- All tabs share one cookie. Once another tab loads a newer release, an older tab's script loads go
  there too, and [chunk error recovery](#chunk-error-recovery) reloads the page if a script is
  missing.
- Every retained release shares your database, sessions, and caches, so a change to them has to
  work for all of them.
- The router is a Web `Request` handler, so it also runs on Bun, Deno, and Cloudflare Workers. See
  its README for the routing rules and limits.

## Self-host a Farm.js app

Use `target: "node"` when you want to run the app on your own server, VPS, container, or platform
that expects a long-running Node process. Farm.js builds the app with Nitro's Node server preset.

To deploy from GitHub to your own server, with HTTPS, a database, and a deployment for every branch
set up for you, use [Server Deployments](/docs/infra-deployments) in Farm.js Infra.

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  deploy: {
    target: "node",
    output: ".output",
  },
});
```

**package.json**

```json
{
  "scripts": {
    "build": "farm build",
    "start": "node .output/server/index.mjs"
  }
}
```

Build once, then run the generated server:

```bash
pnpm build
HOST=0.0.0.0 PORT=3000 pnpm start
```

### Start commands

New starters use `node .farm/.output/server/index.mjs` for `pnpm start`. The example above uses
`node .output/server/index.mjs` because it sets `deploy.output` to `".output"`.

Both Node commands use the host environment and skip `.env` files. They also work on hosts that
prune devDependencies.

To load the app's [production dotenv files](#environment-variables), run `pnpm exec farm start`
with the CLI devDependency installed:

- It accepts `--port` and `--host`.
- It reports an error if the target has no local server.
- After a build, `farm start` reads the target and output directory from `.farm/start.json` and
  runs the server in its own process. Keep that manifest with custom output directories when moving
  a build. Older builds use config-based output discovery.

For a VPS, run the same start command behind nginx, Caddy, systemd, or a process manager such as
PM2. Environment variables should be provided by the host at runtime, not committed into the
bundle.

### Port and NODE_ENV

The Node and Bun servers read `NITRO_PORT` first, then `PORT`. They ignore blank values and default
to `3000` when neither is set.

`PORT=0` lets the operating system pick a free port, which the server prints in its `Listening on`
line. Scripts and tests that start several servers at once can use it instead of reserving ports
themselves.

The server sets `NODE_ENV=production` when the environment leaves it unset, as `next start` does,
so packages that read it at runtime agree with the browser bundle. A value the host sets wins.

### Static file compression

Node and Bun serve static files compressed at build time:

- Public files of 1 KB or more that compress well (scripts, stylesheets, HTML, JSON, SVG) get a
  gzip copy.
- Client scripts, stylesheets and prerendered pages of 1 KB or more also get a Brotli (`.br`) copy.
- Client scripts and stylesheets also get a `.zst` copy when the build runtime supports Zstandard.

With the `rsc` server components engine, Farm.js writes these copies only for the `node` target
(`node-server` preset). Other RSC builds leave compression to the host.

You can put `.gz`, `.br`, or `.zst` files beside their originals in `public/`. Farm.js keeps those
copies.

In development and on the built Node and Bun servers, Farm.js picks the available copy with the
highest weight in `Accept-Encoding`. Ties favor Zstandard, then Brotli, then gzip. For example,
`gzip;q=1, br;q=0.2` selects gzip when both exist.

Responses for files with compressed copies include `Vary: Accept-Encoding` even when the server
sends the original. Byte ranges use the original file.

A Vercel build writes brotli copies of its scripts and stylesheets too, which Vercel serves in
place of its own compression (see
[Compressed scripts and stylesheets on Vercel](#compressed-scripts-and-stylesheets-on-vercel)). The
other targets leave static compression to the platform's CDN.

### Docker

`farm build` writes a self-contained server, so a multi-stage image installs everything to build
and copies only the output into the runtime stage:

```dockerfile
FROM node:22-slim AS build

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . ./
RUN npm run build

FROM node:22-slim

WORKDIR /app
COPY --from=build /app/.farm/.output ./.farm/.output

ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", ".farm/.output/server/index.mjs"]
```

- The build stage keeps devDependencies because `farm build` runs the CLI.
- The runtime stage does not need `node_modules`.
- The output carries your docs content, so a change to a docs page needs a new build. In Farm.js
  `0.2.20` and earlier, also copy the docs folder to the path it had in the build stage.
- This file uses the default output directory, `.farm/.output`. If you set `deploy.output`, copy
  and start that directory instead.
- Add a `.dockerignore` with `node_modules`, `.farm`, and `.git` so local builds stay out of the
  image.

### Startup code cache

For the `node-server` preset, `.output/server/index.mjs` is a small launcher: it turns on
Node's on-disk code cache and then loads the built server, `farm-server.mjs`, beside it. Keep
starting the server through `index.mjs` as before.

Node otherwise recompiles the whole server bundle from source on every start. `farm build`
compiles the server into V8's bytecode in `.output/server/.compile-cache`, so every start reads
it instead, including the first start of a new container.

On the `examples/basic` app, a first start reaches its first rendered page with 32% fewer CPU
instructions, and the cache adds 3.5 MB to the output.

Node uses an entry only when the server runs:

- on the same Node.js release as the build
- on the same CPU architecture as the build
- as the same user (Node.js 24.23 and 26.8 drop this condition)
- from the same path, on Node.js 22

The Docker image above meets all four. Otherwise the server writes its own entries on its first
start, as it does for code the build could not load ahead of time, and later starts read them. A
read-only output still reads the build's entries; the server just cannot add to them.

Nothing depends on the cache: Node checks each entry against the source and its own version, and
a stale, corrupt or missing cache compiles as before.

- **New builds.** A new build replaces the folder. When `farm build` reuses an unchanged build,
  the cache stays, because the code it was written for did not change.
- **Reproducibility.** V8 writes different bytes for the same code from build to build, so this
  folder is the one part of the output that is not byte-for-byte reproducible. Build with
  `NODE_DISABLE_COMPILE_CACHE=1` to leave it empty.
- **Location.** Set `NODE_COMPILE_CACHE` at runtime to put the cache elsewhere, such as a writable
  volume shared by restarts.

### Run on Ruld

[Ruld](https://ruld.farming-labs.dev) is a JavaScript runtime that runs Node.js programs and refuses
every file, environment variable, and connection you don't grant. It runs the same `node` build, so
only the start command changes. This one is for the config above, which sets `deploy.output` to
`".output"`. Without that setting, write `.farm/.output` in both places:

```bash
HOST=0.0.0.0 PORT=3000 ruld start \
  --allow-fs-read .output \
  --listen 3000 \
  --env HOST --env PORT --env NODE_ENV \
  .output/server/index.mjs
```

- **`--allow-fs-read .output`** lets the server read its code and the public files beside it, and
  write nothing. Without it, Ruld grants only `.output/server`, and the server stops at startup
  because it can't read `.output/public`.
- **`--listen`** takes the port in `PORT`.
- **`--env`** names each variable the server may read. One you don't name reads as unset, and Ruld
  prints its name.

Use `ruld start`, which enforces the grant in every release. Plain `ruld` only reports in
`0.1.0-beta.6` and earlier.

Your app's own access needs flags too:

| The app                                 | Add                                                                 |
| --------------------------------------- | ------------------------------------------------------------------- |
| Reads a secret or a database URL        | `--env DATABASE_URL`                                                |
| Calls an API or connects to a service   | `--net https://api.example.com`                                     |
| Writes files                            | `--grant ./data`                                                    |
| Serves optimized [images](/docs/images) | `--net http://127.0.0.1:3000 --allow-addons --allow-sys`, for Sharp |

The grant is a second line of defense behind the checks in your code. A bug or a dependency in the
server can't:

- read a secret you didn't name, or find it by listing `process.env`
- connect to an origin you didn't grant, or to a private address through a hostname you did
- read a file outside the folders you granted, including through a symlink
- change the server's own code, or start another program

Farm.js bundles dependencies into the server, so they all share one grant. Code that can read a
secret can also send it to any origin you granted.

Versions:

- **Farm.js:** `0.2.20` and earlier also need `--env NITRO_SHUTDOWN_TIMEOUT`, and an app with
  built-in docs needs `--allow-fs-read public --allow-fs-read src/app/docs`.
- **Ruld:** Farm.js is tested on `0.1.0-beta.6`. Ruld is in beta, runs on macOS and glibc-based
  Linux, and has had no independent security review yet. On this version, [`safeFetch`](/docs/safe-fetch)
  refuses every URL with `UNSUPPORTED_RUNTIME`.

### Hosting platforms

Any platform that builds from a Git repository and runs a long-lived Node.js process can host a
Farm.js app, including Coolify, Dokploy, Railway, Render, Fly.io, Zeabur, Clever Cloud, and Heroku.
They need the same settings:

| Setting       | Value                                                                    |
| ------------- | ------------------------------------------------------------------------ |
| Node.js       | 22.13 or later; 22.20 or 24.5 and later for post-quantum TLS             |
| Build command | `npm run build` (runs `farm build`)                                      |
| Start command | `npm start` (runs `node .farm/.output/server/index.mjs` in new starters) |
| Port          | The server reads `PORT` (or `NITRO_PORT`) from the platform, else `3000` |

Buildpack builders such as Nixpacks and Railpack detect a Node.js app and run these scripts without
extra configuration. Platforms that build from a container image can use the Dockerfile above.

A few details decide whether the first deploy works:

- **Install devDependencies for the build.** `farm build` needs `@farm.js/cli`. If the platform
  installs production dependencies only, enable devDependencies for the build step or deploy with
  the Dockerfile.
- **Start with `node`, not `farm start`, when devDependencies are pruned.** Some builders remove
  devDependencies before the app starts, and `farm start` comes from the CLI.
- **Build for Node.js.** If `farm.config.ts` sets `deploy.target` to another platform, such as
  `vercel`, remove it or set it to `node`. A platform target builds output that only that platform
  can serve.

## Nitro preset pass-through

Farm.js can also build for any Nitro preset that Nitro can resolve. Use `deploy.preset` when the
target is not one of Farm.js's first-class shortcuts, or pass `--preset` from the CLI for a one-off
build.

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  deploy: {
    preset: process.env.NITRO_PRESET || "node-server",
    output: ".output",
  },
});
```

**Terminal**

```bash
NITRO_PRESET=aws-lambda farm build
# Or, in an app that does not also set deploy.target:
farm build --preset deno-deploy
farm build --preset my-company-preset
```

For built-in Nitro presets, the generated output follows Nitro's provider shape. For custom
presets, Farm.js passes the preset name through to Nitro, so the preset must be installed or
otherwise resolvable by Nitro in the project.

### Output folder for hosts that expect their own

Farm.js writes a pass-through build to `.farm/.output`. Some of Nitro's presets are for hosts that
read the build from a folder of their own. Set `deploy.outputDir` to that folder:

| Preset          | `deploy.outputDir` |
| --------------- | ------------------ |
| `aws-amplify`   | `.amplify-hosting` |
| `edgeone-pages` | `.edgeone`         |
| `stormkit`      | `.stormkit`        |
| `zeabur`        | `.zeabur/output`   |

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  deploy: { preset: "zeabur", outputDir: ".zeabur/output" },
});
```

If your host lets you choose the folder, you can point it at `.farm/.output` instead. For
`stormkit`, set `outputDir` either way: its public files always go to `.stormkit/public`, so
otherwise the build is split between two folders.

### Bun and Deno presets

A `bun` build writes the same gzip and brotli copies of its static files as a `node` build, and the
Bun server picks one from the browser's `Accept-Encoding`.

A `deno-server` build starts with
`deno run --allow-read --allow-net --allow-env .output/server/index.mjs`. It imports Node's built-in
modules as `node:zlib` rather than `zlib`, and so do `deno-deploy` and `netlify-edge` builds,
because Deno before 2.9 refuses a bare `"zlib"`.

Deno versions:

- **`deno-server`:** `examples/deployment-presets` served its pages and API route on Deno 2.4.0,
  2.8.3, and 2.9.8. On Deno 2.3, the API route answers, but pages fail: they use the
  Node globals `setImmediate` and `Buffer`, which Deno defines from 2.4.
- **`deno-deploy`:** the build imports both globals from `node:timers` and `node:buffer` instead,
  and served the same pages on Deno 2.3.2, 2.4.0, and 2.9.8.

### Nitro version compatibility

Farm.js pins the Nitro and H3 versions used by its production adapters. Do not override either
package independently: Nitro beta releases can change builder exports, runtime entry points, event
shapes, and provider output layouts together.

The current Farm.js dependency uses a patched Nitro v3 beta newer than `3.0.260429-beta`, the first
v3 release containing the wildcard-redirect and encoded proxy-traversal fixes.

Applications upgrading from a Farm.js release that used the Nitro v3 alpha should:

1. Remove any app-level Nitro override or alpha compatibility patch.
2. Reinstall dependencies to refresh the lockfile.
3. Rerun type-checking plus a production build for every deployment target.

Applications without those overrides need no configuration migration.

## Nitro coverage

Nitro's official deploy docs list these runtime and provider families. Farm.js's first-class deploy
commands cover the common Vercel, Cloudflare Pages, and Netlify path, while `deploy.preset` /
`farm build --preset` lets advanced apps target the rest.

| Family                               | Nitro supports                                                                                                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtimes                             | Node.js, Bun, Deno                                                                                                                                                                                        |
| Zero-config providers in Nitro CI/CD | AWS Amplify, Azure, Cloudflare, Firebase App Hosting, Netlify, StormKit, Vercel, Zeabur                                                                                                                   |
| Other Nitro provider docs            | Alwaysdata, AWS Lambda, Cleavr, Deno Deploy, DigitalOcean, EdgeOne Pages, Firebase, Flightcontrol, Genezio, GitHub Pages, GitLab Pages, Heroku, IIS, Koyeb, Platform.sh, Render.com, Zephyr Cloud, Zerops |

Common preset names include `node-server`, `bun`, `deno-server`, `deno-deploy`, `aws-lambda`,
`aws-amplify`, `azure-swa`, `cloudflare-pages`, `cloudflare-module`, `firebase-app-hosting`,
`github-pages`, `gitlab-pages`, `netlify`, `netlify-edge`, `vercel`, `zeabur`, and `zerops`. Nitro
can add or rename presets over time, so check Nitro's deploy docs when targeting a provider
directly.

A few names look like presets and are not: `cloudflare` (a `deploy.target`), `azure`, and `firebase`.
Farm.js stops before the build starts and names the preset to use.

Farm.js's Nitro version has no `vercel-edge` preset: Nitro replaced it with `vercel` on Fluid
compute. Farm.js rejects `vercel-edge` as a `deploy.target`, `deploy.preset`, or `--preset` value
when it resolves the config, before the build starts. Use the `vercel` target instead.

## Files server code reads

Server code can import a local file that it reads at runtime, such as a `.wasm` binary an API route
imports without `@farm.js/wasm`. Farm.js deploys that file with the server code and keeps it out of
the public assets:

- in `server/` for `node-server` and `bun`
- in the function directory for `vercel` and `netlify`
- in the server output of other Nitro presets that run on Node

Edge presets (`cloudflare-pages`, `cloudflare-module`, `netlify-edge`) deploy no file to read, and
Cloudflare Workers also refuse to compile WebAssembly from bytes. On those presets `farm build`
fails and names the file. Load the module in the browser instead, with `@farm.js/wasm` or a `?url`
import, or deploy that server code to a Node target.

From Farm.js `0.2.5` with Polyroute `0.1.0-beta.5` or newer,
[Rust, Go, Python, and Blood API routes](/docs/api-routes#experimental-rust-go-python-and-blood-routes) are the
exception on Cloudflare: their WebAssembly ships as Worker modules instead of files. With an older
Farm.js or Polyroute, their Cloudflare build fails too.

## Build

**Terminal**

```bash
pnpm build
FARM_DEPLOY_TARGET=vercel farm build
farm build --preset aws-lambda
farm deploy --cloudflare
```

## Compact config

Farm.js reads deployment settings from `farm.config.ts`, so a minimal project does not need
`vercel.json`, `wrangler.toml`, or Netlify config just to choose an output target.

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  deploy: {
    target: "vercel",
  },
});
```

Where each build writes its output:

- **Vercel.** When `target` is `vercel`, Farm.js uses the Vercel Nitro preset and writes Build
  Output API output to `.vercel/output`.
- **Netlify** writes the server function to `.netlify/functions-internal`.
- **Other targets** default to `.farm/.output` unless you override `output` or `outputDir`.
- **A direct `preset`.** When `preset` is set directly, Farm.js passes that value through to Nitro.

`farm deploy --vercel` requires `.vercel/output` because the Vercel CLI reads that fixed directory
for `--prebuilt` uploads. Keep the default output for Farm.js-managed Vercel deploys. A custom
Vercel output directory is only suitable when another deployment workflow uploads the build itself.

For Netlify, Nitro writes static assets to `dist` and the server function to
`.netlify/functions-internal`, the directory Netlify reads functions from without configuration:

- **A Git-connected Netlify site** needs only `farm build` as the build command and `dist` as the
  publish directory.
- **`farm deploy --netlify`** uploads the same output with `--no-build`, so the provider deploys
  the exact artifact Farm.js just verified instead of starting a second build.
- **With a custom Netlify `output`,** set `[build] functions` to `<output>/server` in
  `netlify.toml`. `farm deploy --netlify` passes that path for you.

## Override output

Use `output` for the compact form or `outputDir` when you want the explicit option name.

```ts
export default defineConfig({
  deploy: {
    target: "netlify",
    output: ".output",
  },
});
```

Both options belong inside `deploy`. A top-level `output: "standalone"`, `"static"`, or `"export"`
does not select Farm.js rendering behavior. Choose a deployment target here, then configure static
pages with `dynamic = "force-static"` or `routeRules` as described in
[Server Rendering](/docs/server-rendering).

## Platform deploys

| Command                                | What it expects                                               |
| -------------------------------------- | ------------------------------------------------------------- |
| `FARM_DEPLOY_TARGET=vercel farm build` | Builds `.vercel/output` for Vercel prebuilt deploys.          |
| `FARM_DEPLOY_TARGET=node farm build`   | Builds `.farm/.output/server/index.mjs` for self-hosted Node. |
| `farm build --preset <nitro-preset>`   | Builds with any Nitro preset that Nitro can resolve.          |
| `farm deploy --vercel`                 | Uses `vercel deploy --prebuilt`.                              |
| `farm deploy --cloudflare`             | Deploys the Cloudflare Pages output with Wrangler.            |
| `farm deploy --netlify`                | Deploys the Netlify output with Netlify CLI.                  |
| `farm deploy --plan`                   | Prints the resolved build and deploy operations only.         |

For other Nitro presets, use the host's documented deploy command or CI workflow after `farm build`
writes the Nitro output.

Use `farm deploy --plan` before a release when you want to verify the selected target, preset,
runtime, output directory, and exact build and provider commands. Planning is read-only: it does
not run the build, require a provider login, inspect existing output, or deploy anything.

## Environment variables

At startup, `farm start` loads `.env`, `.env.local`, `.env.production`, and `.env.production.local`
from the app root into `process.env`. Values already set by the host take precedence.

When you run the built server directly with Node (the starter's `pnpm start`), supply runtime
values through the shell or the platform's environment manager.

Farm.js config can reference `process.env`, and integrations should validate required provider
keys during setup:

```ts
export default defineConfig({
  integrations: {
    billing: stripe({
      secretKey: process.env.STRIPE_SECRET_KEY,
    }),
  },
});
```

### Validated env values

Server values declared under `env.server` are validated when the app builds and normally stay
out of the build output. The production server reads them from its own environment when code
calls `getEnv` or `serverEnv`, so set them wherever the server runs, and a restart picks up a
rotated secret.
If Farm.js cannot reproduce a parser's transformation at runtime, it stores the parsed value in
the build output and warns once per uncached build that the affected keys won't pick up rotations.

Values declared under `env.public` are part of the client bundle, so never put a secret there.

Each key takes a parser function, a schema with `parse()`, or any Standard Schema validator such as
Zod, Valibot, or ArkType. Standard Schemas must validate synchronously, because env resolves while
the config loads. When several values are invalid, `farm dev` and `farm build` list all of them in
one error:

```ts
import { defineConfig } from "@farm.js/core";
import { z } from "zod";

export default defineConfig({
  env: {
    server: { DATABASE_URL: z.string().url(), PORT: z.coerce.number().int() },
    public: { PUBLIC_APP_URL: z.string().url() },
  },
});
```

```txt
Invalid env:
  - server DATABASE_URL: Invalid input: expected string, received undefined
  - server PORT: Invalid input: expected number, received NaN
  - public PUBLIC_APP_URL: Invalid input: expected string, received undefined
```

A value read at runtime keeps the type its parser produced at build time, such as a number or
boolean. When a parser does more than convert the raw string to a string, number, boolean, or JSON
value, such as splitting a list or scaling a number, Farm.js cannot repeat it at runtime, so that
parsed value stays in the build output.

### Cloudflare environments

A build is for one environment of your Wrangler config. Name it with `CLOUDFLARE_ENV`, the variable
Wrangler reads too:

```bash
CLOUDFLARE_ENV=staging farm build --preset cloudflare-module
npx wrangler deploy
```

The Wrangler config Farm.js generates then has what `env.staging` sets. As with Wrangler, an
environment doesn't inherit `vars` or bindings from the top level, and the build names the ones it
leaves out.

Without `CLOUDFLARE_ENV`, a Workers build is for the top level, and Wrangler refuses to deploy it
with `--env staging`. A Pages build needs the variable when the config has `env.production` or
`env.preview`: Wrangler refuses to deploy the build until you choose one.

### Cloudflare vars and secrets

On Cloudflare Pages and Workers, server code reads the worker's vars and secrets through `getEnv`,
`serverEnv`, and `process.env`, at module scope too. Storage mounts on a binding driver such as
`cloudflare-kv-binding` read their binding.

The Wrangler config Farm.js generates (`_worker.js/wrangler.json` for Pages, `server/wrangler.json`
for Workers) has a compatibility date from before Cloudflare filled `process.env` by default, so
Farm.js adds the `nodejs_compat_populate_process_env` flag to it.

It leaves the flags alone when your own Wrangler config sets a date from `2025-04-01` on, which
fills `process.env` already, or opts out with `nodejs_compat_do_not_populate_process_env`.

That date is also from before Workers had most Node.js modules, such as `node:http`, `node:fs` and
`node:tty`, and before `require("events")` returned the class that packages extend. A package that
needs one of these, as axios, stripe and ioredis do, stops the whole worker. Farm.js therefore adds
the flags that turn them on, such as `enable_nodejs_http_modules` and
`require_returns_default_export`. A config with a date from `2026-03-17` on needs none of them, and
the opposite flag, such as `disable_nodejs_http_modules`, keeps one off.

To preview the build locally, use Wrangler 4.72 or later: an older one refuses to start with flags
it doesn't know.

### Cloudflare bindings

`env` from `cloudflare:workers` holds the worker's bindings: D1 databases, KV namespaces, R2 buckets
and the rest. Pages, API routes, server functions and middleware can import it, and read it at module
scope too.

Name the bindings in a Wrangler config next to `farm.config.ts`, or in a folder above it. The build
adds them to the config it generates.

**wrangler.jsonc**

```json
{
  "d1_databases": [
    { "binding": "DB", "database_name": "app", "database_id": "<the id Wrangler printed>" }
  ]
}
```

**src/app/api/users/route.ts**

```ts
import { env } from "cloudflare:workers";

export async function GET() {
  const { results } = await env.DB.prepare("SELECT id, name FROM users").all();
  return Response.json(results);
}
```

`npx wrangler types` writes the type of `env`.

`farm dev` runs the bindings on your machine when `wrangler` is installed in the app
(`npm install -D wrangler`). They share their data with Wrangler's local commands, so this creates
the tables `farm dev` reads:

```bash
npx wrangler d1 execute app --local --file schema.sql
```

A Workers build takes your own Durable Object and Workflow classes from `exports.cloudflare.ts`, next
to `farm.config.ts`. `farm dev` can't run them, so a call to one fails there. Run `wrangler dev` on a
build instead.

A page that uses a binding needs `export const dynamic = "force-dynamic"`. The build renders static
pages in Node.js, where `env` has the build's environment variables and no bindings.

Only Cloudflare builds have this module. A build for another host stops at the import.

## Preview deployments

Set `agent.noindexPreviews` to keep preview deployments out of search results:

```ts
export default defineConfig({
  agent: { noindexPreviews: true },
});
```

On a preview, every response from Farm.js's server (pages, API routes, docs, errors) gets
`X-Robots-Tag: noindex, nofollow`. Production deployments are unaffected. The option lives with the
other [agent readiness](/docs/configuration#agent-readiness) settings.

A deployment is a preview when:

| Signal                                      | Where                                             |
| ------------------------------------------- | ------------------------------------------------- |
| `FARM_PREVIEW=1` (`0` turns it off)         | Any host, `farm dev`, `farm build`, or the server |
| `VERCEL_ENV=preview`                        | Vercel previews and custom environments           |
| `CONTEXT=deploy-preview` or `branch-deploy` | Netlify, with `NETLIFY` set, read at build time   |
| `IS_PULL_REQUEST=true`                      | Render pull request previews                      |

Farm.js reads these when it builds and again when the server starts, so a preview build stays one
at runtime (Netlify sets `CONTEXT` only during the build). An explicit `FARM_PREVIEW` at runtime
wins over the build. Run `FARM_PREVIEW=1 farm dev` to check the behavior locally.

Cloudflare Pages exposes no variable that tells a preview from production, so set `FARM_PREVIEW=1`
in its preview environment. Cloudflare already sends `X-Robots-Tag: noindex` on `*.pages.dev`
preview URLs.

Files a platform serves straight from its CDN or static file server, such as prerendered pages and
assets, do not pass through Farm.js's server and keep their platform's headers. Vercel, Netlify, and
Cloudflare Pages already mark their generated preview URLs as noindex; a preview on a custom
domain only gets the header on responses from Farm.js's server.

## Production checklist

- Run `farm build` before `farm deploy`.
- For self-hosting, run the generated server (`node .farm/.output/server/index.mjs` with the
  default output directory) behind your process manager or container runtime.
- Confirm the selected target or preset matches `deploy.target`, `deploy.preset`, or the CLI/env
  override.
- For non-first-class platforms, confirm the Nitro preset name and provider deploy command from
  Nitro's docs.
- Check generated output exists at the resolved output directory.
- Run provider-specific login commands such as `vercel login`, `wrangler login`, or
  `netlify login` before deploying.
- Keep provider secrets out of client bundles and UI registry components.
