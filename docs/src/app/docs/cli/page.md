---
title: "CLI"
description: "Use the Farm.js CLI to run, build, generate types, migrate apps, deploy output, and add integrations."
section: "Reference"
---

# CLI

Use the Farm.js CLI to run, build, generate types, migrate apps, deploy output, and add
integrations.

## Create an app

```bash
pnpm create @farm.js/app my-app --template basic
pnpm create @farm.js/app my-preact-app --template basic --renderer preact
pnpm create @farm.js/app my-solid-app --template basic --renderer solid
pnpm create @farm.js/app my-vue-app --template basic --renderer vue
pnpm create @farm.js/app my-svelte-app --template basic --renderer svelte
pnpm create @farm.js/app my-auth-app --template better-auth --renderer vue
pnpm create @farm.js/app stripe-app --template stripe
pnpm create @farm.js/app --list-templates
```

See [Getting Started](/docs/getting-started#choose-a-starter) for the complete create-app template
catalog.

React is the default renderer. `--renderer preact`, `--renderer solid`, `--renderer vue`, and
`--renderer svelte` are available with the Basic and Better Auth starters; the other starters use
React. See [Renderers](/docs/renderers) for setup and feature compatibility.

## Discover commands from an agent

Run `farm agent commands --json` to read the built-in commands and flags from the
installed CLI. Discovery works outside a Farm.js project and does not load project
configuration. For example, list the commands that accept `--json`:

```bash
farm agent commands --json | jq -r '.commands[] | select(any(.options[]; .long == "--json")) | .path | join(" ")'
```

The result contains `schemaVersion` (currently `1`), `cliVersion`, and a flat `commands` array.
Each entry in `commands` has:

- a tokenized `path`, for example `["schema", "check"]`
- a description
- aliases for its final token
- positional arguments, with `required` and `variadic` indicators
- options

Each option includes its flags, description, short or long spelling when available, and whether
its value is required, optional, or absent.

Consumers should accept additional fields in version 1. Project-specific commands such as
`farm <plugin> migrate` are outside the built-in catalog.

Run `farm agent commands` for a plain-text list.

With `--json`, stdout carries only the result, so it can be piped into a parser. Anything your
`farm.config` file, a plugin, or Farm.js logs while the app loads goes to stderr. The same holds for
the JSON that `farm config inspect` prints and the SQL that `farm auth migrate --dry-run` prints.

## Common commands

| Command                               | Purpose                                                               |
| ------------------------------------- | --------------------------------------------------------------------- |
| farm dev                              | Start the dev server.                                                 |
| farm build                            | Build the app for the configured target.                              |
| farm start                            | Run the Node server produced by farm build.                           |
| farm upgrade --latest                 | Upgrade installed Farm.js packages to the latest stable release.      |
| farm upgrade --beta                   | Upgrade installed Farm.js packages to the latest beta release.        |
| farm doctor                           | Inspect a running app, or fall back to project configuration checks.  |
| farm doctor --offline                 | Check project files and config without probing a dev server.          |
| farm doctor --registry                | Verify the public Farm.js beta tags against the npm registry.         |
| farm doctor --fix                     | Apply safe, additive project corrections.                             |
| farm explain /products/42             | Explain the files and runtime behavior for one URL.                   |
| farm agent commands --json            | List the installed CLI commands, arguments, and flags as JSON.        |
| farm agent check                      | Check how AI agents can read and use the running app.                 |
| farm preview                          | Create a public URL for a running local app.                          |
| farm login                            | Sign in to Farm.js Preview without starting a preview.                |
| farm whoami                           | Show which credential farm preview would use.                         |
| farm logout                           | Sign out of Farm.js Preview on this machine.                          |
| farm generate                         | Generate route/API types and integration schema artifacts.            |
| farm generate --check                 | Fail when committed generated types are stale.                        |
| farm deploy --plan                    | Resolve the deployment plan without executing it.                     |
| farm migrate inspect                  | Detect supported framework migration sources.                         |
| farm migrate next --write             | Apply a deterministic Next.js App Router migration.                   |
| farm migrate tanstack --write         | Apply a deterministic TanStack Router file-route migration.           |
| farm migrate                          | Run one-shot schema or provider migration commands.                   |
| farm auth migrate                     | Apply the [auth schema](/docs/auth#database-and-deployment).          |
| farm schema check                     | Check every declared table and reference against the live database.   |
| farm schema migrate --apply           | Create every plugin's tables, dependencies first.                     |
| farm add integration stripe --ui      | Add integration wiring and optional UI.                               |
| farm storage plan                     | List [managed databases](/docs/storage#provision-and-connect).        |
| farm storage apply                    | Provision or reuse [databases](/docs/storage#provision-and-connect).  |
| farm cron list                        | List configured UTC schedules and target routes.                      |
| farm cron run dailyCleanup            | Invoke one cron route on a running app.                               |
| farm cron sync --url `<url>`          | Plan the app's [Infra schedules](/docs/cron#run-by-farmjs-infra).     |
| farm dev --host                       | Listen on every interface, for a phone, emulator, or LAN device.      |
| farm dev --cron                       | Start the dev server with the opt-in in-memory cron scheduler.        |
| farm dev --desktop                    | Open the app in its desktop shell, guarded like the packaged app.     |
| farm build --desktop                  | Build a packaged desktop app ([Desktop Apps](/docs/desktop)).         |
| farm config inspect --desktop         | Print the resolved desktop block for an `--os` and `--profile`.       |
| farm config inspect --mobile          | Print the mobile block and its `farm-routes.json` (preview).          |
| farm config inspect --mobile --report | Report which routes could be native screens (preview).                |
| farm dev --mobile                     | Open the app in its Android shell on an emulator or device (preview). |
| farm build --mobile                   | Build the mobile client and the Android project; `--apk` for an APK.  |
| farm dev --mobile --os ios            | Open the app in its iOS shell on a booted simulator (preview).        |
| farm build --mobile --os ios          | Generate the Xcode project; builds the simulator app with Xcode.      |
| farm telemetry status                 | Show the anonymous product-telemetry preference.                      |
| farm telemetry enable                 | Enable anonymous Farm.js product telemetry.                           |
| farm telemetry disable                | Opt out and delete the local anonymous installation ID.               |
| farm mcp connect [target]             | Discover a Farm.js or standard MCP server and cache its catalog.      |
| farm mcp status                       | Show the active MCP profile and its cached catalog status.            |
| farm mcp search [query]               | Search tools, resources, prompts, and skills locally (0-RTT).         |
| farm mcp help `<tool>`                | Print 0-RTT local `--help` and generated flags for one MCP tool.      |
| farm mcp call `<tool>` [args...]      | Call an MCP tool with `--flags`, `--input`, or stdin JSON.            |
| farm mcp read `<uri>`                 | Lazily fetch and TTL-cache a resource or verified `skill://` URI.     |
| farm mcp mount [target] `<dir>`       | Project an MCP server into a Unix directory (or `--fuse` on Linux).   |
| farm mcp unmount `<dir>`              | Safely remove a directory created by `farm mcp mount`.                |

See [Anonymous telemetry](/docs/telemetry) for the exact event fields, environment overrides, and
privacy guarantees. Telemetry is enabled by default for interactive local commands.

## Upgrade Farm.js packages

```bash
farm upgrade --latest
farm upgrade --beta
farm upgrade --latest --dry-run
```

`--latest` selects the newest stable release published under npm's `latest` tag. `--beta` selects
the newest prerelease published under the `beta` tag. Exactly one release channel is required.

Farm.js reads the app's dependencies and upgrades every published `@farm.js/*` package together:

- **Package manager.** It detects npm, pnpm, Yarn, or Bun from `packageManager` and lockfiles.
- **Dependency type.** It preserves whether each package is a regular, development, optional, or
  peer dependency, including packages repeated across sections.
- **Local references.** It skips local `workspace:`, `file:`, `link:`, `portal:`, and `catalog:`
  references.

Use `--dry-run` to inspect the commands without changing the project.

### pnpm workspaces

In a pnpm workspace, run `farm upgrade` from the app you want to upgrade. A member without
its own `packageManager` or lockfile uses the workspace's package manager. Farm.js runs the
commands in the member directory. It passes `--workspace-root` to `pnpm add` only when
the app itself contains `pnpm-workspace.yaml`, as new starters do.

### Vite version

`@farm.js/core` pins an exact Vite version. When the app declares `vite` in `dependencies` or
`devDependencies`, as new starters do, `farm upgrade` installs the upgraded core first and then
saves `vite` at the exact version that core pins.

An app that kept another Vite version would install core's copy beside its own and load two Vites.

`farm upgrade` leaves `vite` alone when it already matches, is a local reference, or is only a peer
dependency.

### CLI and core versions

`farm dev` runs the web dev server from the app's own `@farm.js/core`, the copy its config and
modules import, even when `@farm.js/cli` was released with another core version. It warns when the
two versions differ.

An app without its own core (or whose core has no `./server` export) uses the CLI's copy, as do
`farm dev --desktop` and `--mobile`. Keep the two on the same release, which `farm upgrade` does.

## Provider names

The integration generator supports ai, stripe, supabase, workos, auth0, clerk, better-auth, authjs,
autumn, polar, resend, sanity, strapi, jobs-trigger, jobs-inngest, and unkey.

## Add integrations

```bash
farm add integration stripe
farm add integration stripe --ui
farm add integration better-auth --ui
farm add integration jobs-trigger
```

Without `--ui`, the CLI installs the selected first-party provider package and its integration
wiring. With `--ui`, it also installs app-owned shadcn-style components for that provider. Farm.js
package versions follow the app's installed `@farm.js/core` version, including beta releases.

## Generate types

```bash
farm generate
farm generate --check
```

`farm dev` refreshes generated route/API types automatically when page and API route files change.
Use `farm generate` when you want to refresh the same files outside the dev server, such as in CI,
before publishing a package, or after moving files while the dev server was stopped.

When integration database schemas are configured, `farm generate` also writes schema artifacts if
Farm.js can detect the data layer. Pass `--orm` and `--output` when you want explicit schema output
for a migration step.

### Check generated files in CI

`farm generate --check` computes the route, API, environment, and i18n declarations without writing
to disk. It exits non-zero and lists every missing, stale, or obsolete generated file. Use it after
a normal generation step when generated types are committed:

```yaml
- run: farm generate --check
```

Schema output flags such as `--orm` and `--output` cannot be combined with `--check`; database
schema generation can depend on migrations and remains an explicit write operation.

### Dev server address and startup

`farm dev` listens on loopback only, on both `127.0.0.1` and `::1`, so an Android emulator
(`10.0.2.2`) and `adb reverse` reach it without exposing it. `farm dev --host` listens on every
interface and prints the LAN URLs; `--host <address>` binds one address. `vite.server.host` sets
the same option in `farm.config.ts`, and the flag wins over it.

`farm dev` opens its port as soon as Vite is ready, then finishes setting up the app: route
discovery, the hydration plan, API routes, and middleware. A request that arrives first waits for
that setup and then gets its normal response. If setup fails, the server reports the error once,
closes, and exits, as before.

Once it runs, an error that your server code doesn't catch, such as a rejected promise that nothing
waits for, is logged and the server keeps running, as a built Node server does.

## Framework migrations

```bash
farm migrate inspect
farm migrate next
farm migrate next --write
farm migrate tanstack --write
```

Framework migrations are deterministic codemods. They inspect the project, print a dry-run plan by
default, and only write when `--write` is passed. Existing target files are skipped unless
`--force` is passed.

Both migrators, Next.js and TanStack, leave source files in place and print manual review notes for
framework-specific APIs. A file that moves to another folder keeps its relative imports working:
their paths are rewritten to reach the same files.

The `farm.config.ts` they create also resolves the import paths in `tsconfig.json` or
`jsconfig.json` that Farm.js does not know, such as `"@/*": ["./*"]`. When the project already has a
config, a review note shows the lines to add.

### Next.js App Router

The Next.js migrator:

- copies `app` or `src/app` into Farm.js's `src/app`, with the images and fonts in it
- copies the favicon, icons, `manifest.json`, `robots.txt`, and `sitemap.xml` at the top of the app
  folder to `public/`, and notes the metadata that links the icons and manifest
- creates `farm.config.ts`, and a minimal root layout when needed
- sets `serverComponents: true` in that config when the app has a `"use server"` function, so its
  server actions keep working in [islands mode](/docs/server-rendering/islands)
- rewrites supported imports from `next`, `next/link`, `next/navigation`, `next/headers`,
  `next/cache`, `next/image`, and `next/font/local`, whose fonts get the `family` that `localFont`
  needs
- names the copies of `.js` files that contain JSX `.jsx`, which Farm.js needs to compile them, and
  lists the files outside `app` to rename
- updates package scripts to `farm dev`, `farm build`, and `node .farm/.output/server/index.mjs`
- adds `@tailwindcss/vite` when the project uses Tailwind CSS 4 without the PostCSS plugin
- points the `components.json` of shadcn/ui at the stylesheet in `src/app`

**Middleware.** It copies the `middleware.*` or Next 16 `proxy.*` file that sits next to the app
directory (project root or `src/`) to `src/app/middleware.*`. It exposes a `proxy` or default
export as the named `middleware` export Farm.js calls. It warns when a `matcher` string uses
regular-expression syntax that needs a `RegExp`.

### TanStack Router

The TanStack migrator:

- converts file routes from `src/routes` or `routes` into `src/app/**/page.tsx`
- maps `$id` to `[id]` and `$` to `[...splat]`, and follows TanStack's other file names, such as
  `posts/route.tsx`, `posts.lazy.tsx`, `posts_.$id.tsx`, and `-components/`
- adds a default export for simple `component: ComponentName` route files
- updates package scripts to `farm dev`, `farm build`, and `node .farm/.output/server/index.mjs`

**Layouts and server routes.** A layout route such as `posts.tsx` with an `<Outlet />`, and a server
route such as `api/users.ts`, are not copied. The migrator names the `layout.tsx` or `route.ts` file
each one belongs in.

**Route guards.** A pathless `_layout` (or `__root`) route whose `beforeLoad` guards child routes
is flattened away, so the migrator warns that the check is not active until it moves into
middleware.

## Run command migrations

```bash
farm migrate
farm migrate --dry-run
farm migrate --command "pnpm prisma migrate deploy"
```

`farm migrate` runs one-shot commands from `migrations.commands` in `farm.config.ts`. Use it for
app-owned database migrations, integration tables, provider setup commands, and CI steps that should
happen before `farm build`.

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  migrations: {
    commands: [
      {
        name: "prisma",
        command: "pnpm prisma migrate deploy",
      },
      {
        name: "integration schema",
        command: "farm generate --orm postgres --output ./schema/farm.sql",
      },
    ],
  },
});
```

Commands run sequentially and stop on the first failure. `--dry-run` prints the commands without
executing them.

## Instant preview

```bash
farm preview
farm preview --port 3000
farm preview --name stripe-webhook
farm preview --url http://localhost:4319
farm preview --dry-run
farm preview --mcp
```

`farm preview` exposes the app that is already running locally. It does not build or deploy the app.
Use it when a teammate, webhook provider, OAuth provider, mobile device, or browser automation tool
needs a public URL for the current `farm dev` session.

Farm.js detects the running app on common local ports, or you can pass `--port` / `--url` when the
app is running somewhere specific.

By default `@farm.js/tunnel` tries to open one outbound WebSocket to the hosted Farm.js Preview
relay and returns a URL such as `https://stripe-webhook.preview.farmjs.dev`. During the relay
rollout, the CLI falls back to compatibility gateway polling if the native connection is
unavailable.

The preview terminal logs forwarded traffic:

```txt
GET /api/hello?name=something -> 200 621ms
POST /api/auth/login -> 200 580ms
```

The local `farm dev` terminal logs the matched page, API route, and middleware work. Client
components hydrate through the same public URL; early button clicks are queued and replayed after
hydration so slow dev-mode module loading does not lose the click.

`farm login`, `farm whoami` and `farm logout` manage the saved Farm.js Preview sign-in without
starting a preview. The key `farm login` saves is for previews only; for
[analytics](/docs/infra-analytics), create a Site analytics key on the
[API keys page](https://app.farmjs.dev/dashboard/settings) and set it as `FARMJS_API_KEY`.

See [Instant Preview](/docs/preview) for webhook setup, custom gateway configuration,
troubleshooting, and security notes.

## Diagnose the app

```bash
farm doctor
farm doctor --port 4319
farm doctor --url http://localhost:4319
farm doctor --offline
farm doctor --offline --registry
farm doctor --fix
farm doctor --json
```

`farm doctor` first probes the running app at `http://localhost:3000`. A live app provides the most
accurate result because Farm.js can report its resolved routes, API methods, middleware,
integrations, storage mounts, schedules, workflows, layers, and deployment runtime. When no app is
running, the command falls back to config and filesystem checks.

These flags change what it checks:

- **`--port` or `--url`.** Pass one when the app runs somewhere else. An explicitly requested
  runtime that cannot be reached is reported as a warning before the project checks.
- **`--offline`.** Skips the runtime probe.
- **`--registry`.** Verifies that the public `@farm.js/core` and `@farm.js/create-app` beta tags
  resolve, and warns when an exact Farm.js dependency is stale.

Project checks cover Node and pnpm support, package-manager and workspace resolution, generated type
freshness, selected renderer and integration entrypoints, routing, deployment, storage, and
schedules.

The command is read-only by default: it does not install dependencies, run package-manager scripts,
update generated files, or contact providers. Registry access is opt-in.

A completed check exits 0 for a ready report or warnings and 1 for failed checks. With `--json`, an
invalid invocation exits 2 and prints an error object with code `DOCTOR_INVALID_ARGUMENTS` on
stdout.

`farm doctor --fix` applies only corrections Farm.js can make without replacing application code.
Today that means creating a missing `src/app/layout.tsx`; an existing file is never overwritten. The
command reruns diagnostics after each correction and reports exactly which files it created.

See [Doctor](/docs/doctor) for diagnostics, the JSON contract, and CI examples, and
[Built-in DevTools](/docs/devtools) for the browser dashboard.

## Check agent readiness

```bash
farm agent check
farm agent check https://acme.com
farm agent check http://localhost:3000/docs --path /getting-started
farm agent check --mcp /api/tools --json
```

`farm agent check` probes a running app over HTTP the way an AI agent meets it, so it works the
same against `farm dev`, `farm start`, or a deployed site. It defaults to `http://localhost:3000`;
a URL with a path is treated as the app's `basePath`, and `--path` picks the page to check.

| Check                   | Passes when                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Page metadata           | The page has a title, description, canonical link, and `lang`; JSON-LD is reported separately.                              |
| Readable HTML           | The server HTML carries at least 500 characters of text, so agents that skip JavaScript read the page.                      |
| Headings and markup     | The page has an H1, heading levels don't skip, and text is at least 5% of the HTML.                                         |
| Markdown mirror         | The page advertises its `.md` mirror, the mirror answers, and a missing `.md` answers a Markdown 404.                       |
| Content negotiation     | `Accept: text/markdown` on the page URL returns Markdown. Prerendered pages report this as info.                            |
| Partial reads           | The mirror serves `?outline`, `?section`, `?max_tokens`, and ETags.                                                         |
| Missing pages           | An unknown page answers 404, and Markdown for `Accept: text/markdown`. A 200 fails.                                         |
| llms.txt                | `/llms.txt` lists pages, and `/llms-full.txt` answers.                                                                      |
| Crawlers                | `/robots.txt` exists and does not block every agent; the sitemap it names (or `/sitemap.xml`) lists pages with `<lastmod>`. |
| Organization            | The JSON-LD Organization has a `contactPoint` and an `address`. Reported as info.                                           |
| About, contact, privacy | Each has a page with at least 500 characters, or a link to one on another site. Reported as info.                           |
| API catalog             | `/.well-known/api-catalog` is an RFC 9727 Linkset, and the OpenAPI spec it lists answers.                                   |
| MCP                     | The MCP endpoint (from the catalog, `--mcp`, or `/api/mcp`) answers a 401 with `WWW-Authenticate`.                          |
| MCP discovery           | `/.well-known/ai-catalog.json`, `<endpoint>/server-card`, or `llms.txt` points clients to the endpoint. Info.               |

Surfaces that are off and surfaces that are broken are reported differently:

- **A surface that is off** is reported as info or a warning, with the config that turns it on,
  such as `agent: { llmsTxt: true }`.
- **A surface that is advertised but broken**, such as an OpenAPI spec listed in the catalog that
  does not answer, fails, and the command exits with code 1.

`--json` prints the report for CI.

**Requests it sends.** The MCP check sends one unauthenticated `initialize` request; every other
check is a `GET` or `HEAD`.

## Explain a route

```bash
farm explain /products/42
farm explain /products/42 --json
```

`farm explain` resolves a URL against the app router without starting the app. It reports:

- the matching page file, route pattern, parameters, and source layer;
- inherited layouts and file- or config-based middleware;
- route-rule and module runtime controls, rendering mode, PPR, and cache settings;
- for a docs page, whether [`docs.prerender`](/docs/docs-engine) makes it static;
- static or generated metadata and the nearest Open Graph and Twitter images;
- the deployment target, preset, runtime compatibility, and actionable warnings.

Request paths are not required to contain valid percent escapes. `farm explain` keeps a malformed
segment raw, matching the runtime router, instead of aborting the diagnostic with a URI error.

Use the text output while debugging and `--json` for tooling. The command is read-only and fails
when no page route matches the supplied URL.

## Build

```bash
farm build
```

`farm build` respects `deploy.target`, `output`, and provider-specific output options from
`farm.config.ts`.

### Reuse an unchanged build

When nothing the last build read has changed and its output is still in place, `farm build` reuses
that build instead of running again:

```text
⚡ Reused the previous build: nothing it read has changed (preset: node-server). Set FARM_BUILD_CACHE=0 to build anyway.
```

The build records what it read in `.farm/cache/build-manifest.json`:

- the app's files outside `node_modules` and output directories
- every module its bundles loaded, including workspace packages and files in `node_modules`, and
  every file Vite read for one, such as a stylesheet's `@import`s
- every folder an `import.meta.glob` lists, so a file added under one, even in a new subfolder,
  rebuilds
- `farm.config` and the files it imports, every config value, and the tsconfig files it extends
- the lockfile and the build's environment variables
- the files in each output directory, except V8's code cache in `.output/server/.compile-cache`,
  which the built Node server adds to when it starts

| `FARM_BUILD_CACHE` | Behavior                                   |
| ------------------ | ------------------------------------------ |
| unset              | Reuse a build that prerendered no pages.   |
| `0`                | Always build.                              |
| `1`                | Also reuse a build that prerendered pages. |

A build that prerendered pages is not reused by default, because a page's HTML can depend on data
no file holds, such as a CMS or database.

**Builds that are never reused.** These always build:

- an app with plugins, Vite plugins, the docs engine, a mobile or desktop target, or a page that
  generates its static paths
- a build whose inputs changed while it ran, or in the two seconds before
- a build with an `import.meta.glob` whose folder the cache cannot name, such as one with a `base`
  option

**Files the record misses.** The record does not see a file the build reads without importing it
from outside the app, such as a Tailwind `@source` directory, or a native package the server output
copies from `node_modules`. If a build depends on one, set `FARM_BUILD_CACHE=0`.

## Plan a deployment

```bash
farm deploy --plan
farm deploy --vercel --prod --plan
```

`farm deploy --plan` resolves the target, Nitro preset, runtime, output directory, and exact build
and provider commands. It does not build, inspect build output, check credentials, or call a
deployment CLI. This makes it safe to use during review and in CI policy checks.

## Cron commands

```bash
farm cron list
farm cron list --json
farm cron run dailyCleanup
farm cron run dailyCleanup --url http://localhost:4319
farm dev --cron
```

`farm cron run` reads the named schedule from `farm.config.ts`, sends GET to its configured route,
and forwards `CRON_SECRET` as bearer authorization. `farm dev --cron` runs the same routes on their
UTC schedules in memory, prevents overlap inside the local process, and stops with the dev server.

See [Cron](/docs/cron) for configuration, production adapters, security, and reliability semantics.

## MCP CLI and filesystem projection

`farm mcp` connects to any Farm.js site (`/mcp`), `@farm.js/mcp` app (`/api/mcp`), or standard
Streamable HTTP MCP server. It gives agents and developers progressive, Unix-native discovery on
macOS, Windows, and Linux.

```bash
# Discover via /.well-known/ai-catalog.json, /api/mcp, or /mcp and cache the catalog
farm mcp connect http://localhost:3000 --bearer-token-env MY_MCP_TOKEN

# 0-RTT local search and --help (zero HTTP requests)
farm mcp search ticket --read-only
farm mcp help open_ticket
farm mcp call open_ticket --help

# Live tool invocation with generated flags, dot-paths, --input JSON, or piped stdin
farm mcp call list_items --filter.tag urgent --no-filter.active
echo '{"email":"ada@example.com","subject":"Order 123"}' | farm mcp call open_ticket
echo '{"email":"ada@example.com"}' | farm mcp call open_ticket - --subject "Order 123"
farm mcp call delete_item --id 42 --yes

# Lazy resource reads with TTL caching (invalidated automatically after tool calls)
farm mcp read app://status
farm mcp read page:///docs/plugins/mcp
farm mcp read skill://triage/SKILL.md

# Cross-platform directory projection (macOS, Windows, Linux)
farm mcp mount http://localhost:3000 ./mnt/app
./mnt/app/tools/open_ticket --help
./mnt/app/search triage
cat ./mnt/app/skills/triage/SKILL.md
farm mcp unmount ./mnt/app

# Optional native Linux FUSE / VirtioFS handoff to OpenAI's mcpfs
farm mcp mount http://localhost:3000 /mnt/app --fuse
farm mcp mount http://localhost:3000 /mnt/app --virtiofs --dry-run
```

See [API MCP](/docs/plugins/mcp) for server configuration, skills, and caching hooks.

### Tokens and profiles

**Bearer tokens stay out of disk.** `--bearer-token-env <ENV_VAR>` stores only the environment
variable name in `~/.farm/mcp/profiles.json` (or `FARM_MCP_HOME`), never the token value. No token
is sent unless a variable is named, so a token meant for one server never reaches another. To use
`FARM_MCP_TOKEN`, name it like any other variable: `--bearer-token-env FARM_MCP_TOKEN`.

**Profiles keep their server.** Without `--profile`, `farm mcp connect` and `farm mcp mount` name
the profile after the server's reported name (`farm-api` for every `@farm.js/mcp` app that keeps
the default).

When that name already belongs to a profile for another endpoint, the command fails with
`MCP_PROFILE_CONFLICT`. It leaves the saved profile, its token variable, and the active profile
unchanged. To continue:

- Pass `--profile <name>` to save the new server under its own name.
- Pass `--profile` with the existing name to replace it.

### Tool calls

**Stdin only without arguments.** `farm mcp call` and mounted `tools/<name>` scripts read a JSON
object from stdin only when you pass no tool flags, positional JSON, or `--input`. A stdin pipe
that stays open, as in agent shells, therefore never blocks a call.

A tool with no parameters sends `{}` without reading stdin, and `-` always reads it, with flags
overriding its fields.

**Safety guardrails.** `--read-only` refuses any tool not marked `readOnlyHint: true`. Tools
marked `destructiveHint: true` require `--yes` to execute.

### Request limits

Each MCP request is bounded:

| Limit                       | Value                 | Past it, the request fails with |
| --------------------------- | --------------------- | ------------------------------- |
| Response body (JSON or SSE) | at most 16 MiB        | `MCP_RESPONSE_TOO_LARGE`        |
| Timeout, including the body | 15 seconds by default | `MCP_TIMEOUT`                   |

When a request runs past its timeout, the CLI sends the server `notifications/cancelled` for it
(except `initialize`, which MCP clients may not cancel). A cancelled tool call may already have
changed remote state.

The discovery documents `farm mcp connect` reads (`/.well-known/ai-catalog.json`, the server card,
and `/.well-known/agent-skills/index.json`) and skills read over HTTP have the same size and time
limits. They fail with `MCP_RESPONSE_TOO_LARGE` or `MCP_TIMEOUT` naming the URL.

**Complete catalogs.** `farm mcp connect` follows `nextCursor` on every list. It fails closed
instead of caching a partial catalog when a server repeats a cursor or one list passes 100,000
entries or 4,096 pages.

### Integrity and output

- **Server text can't drive your terminal.** Tool, resource, and prompt names and descriptions show
  control characters as visible `\xNN` escapes in `help`, `search`, `status`, error messages, and
  the files `mount` writes. This stops a server from rewriting a tool's `[destructive]` badge,
  retitling the terminal, or writing the clipboard. `--json` output and the payloads `read` and
  `call` print are passed through unchanged.
- **Catalog drift detection.** `farm mcp status --check-stale` compares the cached
  `X-Farm-MCP-Catalog-ETag` against the live server.
- **SHA-256 skill integrity.** Reading or projecting `skill://` resources verifies `_meta.digest`
  and fails closed on mismatch.
- **Own files only.** `farm mcp mount` refuses a non-empty directory it did not create and never
  writes through a symlink inside the mount. `farm mcp unmount <dir>` requires the `.mcpfs.json`
  marker, removes only what `mount` wrote, and leaves the directory in place when you added files
  to it.

## Production notes

- Run `farm generate` in CI if generated route/API types are not committed.
- Run `farm migrate` before `farm build` when schema changes are deployed separately from app code.
- Use `farm build` before deployment to catch docs, API, route, and integration wiring issues.
- Prefer `farm add integration <name> --ui` only when you want generated UI files.
- Review generated integration files before committing them.
