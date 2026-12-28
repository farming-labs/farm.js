---
name: farmjs
description: Build, debug, migrate, document, test, and deploy Farm.js applications and integrations. Use for Farm.js config, file routing, React/Preact/Solid/Vue/Svelte renderers, typed APIs and server queries, auth, storage, jobs, docs, themes, i18n, plugins, previews, observability, migrations, and deployment targets.
---

# Farm.js

Farm.js is a full-stack application framework in active development. Treat the checked-out repository as the source of truth; do not infer current APIs from an older beta or another framework:

- Docs: `README.md`, `docs/src/app/docs/**`
- Core package: `packages/farm/src/**`
- CLI: `packages/cli/src/**`
- Integration package: `packages/farm-integrations/src/**`
- Examples: `examples/**`
- Current version: read `packages/farm/package.json` and keep all `@farm.js/*` packages aligned

Use `rg` first when locating files. Read the closest example before adding new code.

## Default Workflow

1. Inspect `package.json`, the lockfile, `farm.config.ts`, and `src/app`:
   - App config: `farm.config.ts`
   - Pages/layouts: `src/app/**`
   - Integration setup: `src/lib/integrations.ts`
   - Typed client export: `src/lib/api.ts`
   - Generated project types: `src/farm.d.ts`
2. Identify the selected renderer and deployment target before generating component code.
3. Preserve the app's package manager, source layout, config, renderer, and deployment contract.
4. Match existing patterns in the nearest current example.
5. For provider integrations, verify both static types and the target-specific production build.
6. If touching Prisma, run `prisma generate` immediately before `tsc` or `farm build`.
7. Use `farm doctor` or `farm explain <path>` instead of guessing resolved runtime behavior.

## App Structure

Farm.js uses an app directory:

```text
src/app/
  layout.tsx          # Root or nested layout
  page.tsx            # Route page
  loading.tsx         # Optional loading boundary
  error.tsx           # Optional error boundary
  users/[id]/page.tsx # Dynamic route
```

Core imports:

```ts
import type { PageProps, LayoutProps } from "@farm.js/core";
import { Link, createApiClients } from "@farm.js/core/client";
```

Use `"use client"` when a component uses React hooks, browser APIs, or client-only integration calls.

## Create, Upgrade, and Renderers

Scaffold with `pnpm create`, not `pnpm add`:

```bash
pnpm create @farm.js/app my-app --template basic
pnpm create @farm.js/app my-app --template basic --renderer vue
pnpm create @farm.js/app --list-templates
```

React is the default renderer. The Basic and Better Auth starters support `react`, `preact`,
`solid`, `vue`, and `svelte`; other integration starters may remain React-specific. Select a
non-default renderer through its adapter in `farm.config.ts`:

```ts
import { defineConfig } from "@farm.js/core";
import { vue } from "@farm.js/vue";

export default defineConfig({ renderer: vue() });
```

React and Preact routes use `.tsx`/`.jsx`, Solid uses `.tsx`/`.jsx`, Vue uses `.vue`, and Svelte
uses `.svelte`. Do not mix renderer component formats in one route tree. Use renderer-native client
bindings from `@farm.js/solid/bindings`, `@farm.js/vue/bindings`, or
`@farm.js/svelte/bindings`; keep APIs, middleware, secrets, storage, and deployment renderer-neutral.
Shared client state uses `createStore` from `@farm.js/core/renderer-client`, bound with `useStore`
(Solid, Vue) or `createReadable` (Svelte); React and Preact import it from `@farm.js/core/client`,
which adds `store.use()`.

Upgrade every published Farm package together:

```bash
farm upgrade --beta
farm upgrade --latest
farm upgrade --beta --dry-run
```

Preserve local `workspace:`, `file:`, `link:`, `portal:`, and `catalog:` dependencies. A `vite` the
app declares follows the exact version the upgraded `@farm.js/core` pins, so the app keeps one Vite.

## Config Spec

Farm apps use `defineConfig`. The older `defineFarmConfig` name remains available as a deprecated exact alias:

```ts
import { defineConfig } from "@farm.js/core";
import { appIntegrations } from "./src/lib/integrations.ts";

export default defineConfig({
  serverComponents: true,
  integrations: appIntegrations,
});
```

Common config fields:

- `extends`: compose local or package layers with project-first overrides
- `srcDir`: app source directory; omit it to use the default `src`
- `renderer`: React by default or a Preact, Solid, Vue, or Svelte adapter
- `api`: typed browser API origin and base path
- `serverComponents`: server components, `true` for islands or `{ mode: "rsc" }` for React's Flight pipeline (`experimental.serverComponents` is the deprecated spelling)
- `integrations`: provider integrations object
- `auth`: built-in email/password auth and sessions
- `mcp`: authenticated MCP transport for opted-in typed API routes
- `agent`: agent readiness: an `llmsTxt` index, `sitemap`, and read-only `mcp` server of static
  pages and schema.org `jsonLd` (on by default), AI `crawlers` robots.txt rules (opt-in)
- `theme`: light, dark, and system behavior
- `storage.mounts`: named storage instances
- `migrations`: one-shot schema and provider commands
- `i18n`: locale routes, detection signals, typed ICU catalogs, formatting, and RTL
- `cron`: named portable UTC schedules mapped to GET API routes
- `docs`, `md`, `mdx`: docs runtime, markdown mirrors, and MDX components
- `deploy`: first-class target, Nitro preset, and output
- `desktop`: native desktop app for `farm dev|build --desktop` (`name`, `id`, `icon`, `window`, `permissions` as sentences or `{ description }`, no options on macOS yet, `shell`; install `@farm.js/desktop electrobun`);
  use `platform()` and `appDataDir()` from `@farm.js/core/platform` for platform-specific server code
- `mobile`: preview (`name`, `id`, `icon`, `server`, `tabs`, `routes` with `presentation`, `native`
  with `engine`, `auto`, `routes` tiers, `islands`, `prefetch`, `budgets`); `icon` is a 1024×1024
  PNG for the iOS app icon and Android launcher icon (iOS drops an all-opaque alpha channel and
  fails on transparent pixels); a route is native with
  `page.native.tsx` (or `page.ios.tsx`/`page.android.tsx`, `page.kt`/`page.swift`) next to its
  required `page.tsx`; precedence: `page.tsx` `export const mobile` > `native.routes` > native
  files > analyzer > web; `farm config inspect --mobile` prints each route's screen and source plus
  `farm-routes.json`; `--report` runs the build-time analyzer (report only) and writes
  `.farm/output/mobile/native-report.json` with each route's blockers as file:line:column;
  `farm dev|build --mobile` generates the Android shell into `.farm/output/mobile/android` (install
  `@farm.js/mobile`) and `farm build --mobile` prints the report unless `native.auto` is `"off"`;
  `farm build` of an app with `mobile` also builds the mobile client (`.farm/mobile-client.json`),
  which documents load when the shell sends `X-Farm-Shell`, and `farm build --mobile` bundles its
  hashed files into the APK (iOS loads them from the server; SSG pages keep the web client;
  server components apps get it too: islands mode as any app, the RSC pipeline as one
  `farm-mobile-client` entry that runs the web entry, with `clientDir` in the manifest, and
  without device tokens since it refuses `auth`/`integrations`); the RSC router offers link
  clicks, `router.push`/`replace` and server action redirects to `delegateNavigation`;
  `--os ios` generates the iOS shell (Xcode project, Swift + UIKit) into `.farm/output/mobile/ios`
  and builds and opens it on a booted simulator when Xcode is installed (Xcode with the iOS 16+ SDK; built and launched in simulator CI with Xcode 16.4;
  `--apk` is Android only); both shells share `templates/shared/farm-bridge.js`; on Android
  `page.native.tsx`/`page.android.tsx` build as React Native screens, verified in
  `farm dev --mobile` on an Android emulator (not in production bytecode builds or on real
  devices), signed in through device tokens after a sign-in on a web or native screen (`/__farm/mobile/session`:
  the shell keeps tokens in the Keystore/Keychain, `serverFetch` sends `Authorization: Bearer` and
  refreshes once on 401, the server runs a valid bearer as the cookie session; covered for
  `@farm.js/auth` and `@farm.js/better-auth` through an integration's `session(request)`; mount
  persistent storage at `farm-mobile` in production; with `@farm.js/auth`, native screens import
  `signIn`, `signUp`, `getSession`, `useAuth` and `signOut` from `@farm.js/auth/client` like web
  pages (Metro resolves its `react-native` build; web bundles unchanged; native sign-in is posted by
  the shell, only under `auth.basePath`, and signs web screens in too; social sign-in rejects
  natively); `signOut()` from `@farm.js/native` is the low-level forget-this-device call) (install
  `@farm.js/native react-native @react-native/metro-config` as dev deps, React 19.2.8 or later;
  needs NDK 27.1.12297006 and CMake 3.22.1; hooks `useNavigate`, `useRouteParams`,
  `useServerQuery`, `serverFetch`; Metro in dev, Hermes bytecode in builds; a screen that throws
  while loading shows the web twin `page.tsx` in builds and React Native's error screen in dev;
  keep native files out of the web tsconfig; React Native modules in the app's own `dependencies`
  with Android code are autolinked from a Farm-written `autolinking.json`, never devDependencies or
  transitive packages, and must have `codegenConfig` (new architecture) or generation fails naming
  the package; an app that links one builds through React Native's Gradle plugin, AGP 9.2.1 and
  Gradle 9.4.1, apps without one are unchanged; verified on an Android emulator, not on devices); on iOS `native` screens show a placeholder;
  `platform` screens show a placeholder on both
- App native modules: `src/native/Native<Name>.ts` Codegen specs
  (`TurboModuleRegistry.getEnforcing<Spec>("<Name>")`) plus one Kotlin class per spec that extends
  `dev.farmjs.mobile.specs.Native<Name>Spec` and takes a `ReactApplicationContext`; with a React
  Native screen on Android, Farm copies them into a `farm-app-modules` library linked through
  `autolinking.json` like a community module (Codegen by React Native's Gradle plugin, a generated
  `FarmAppModulesPackage`); a spec without exactly one class, or a `.kt` without `package`, fails
  naming the file; Swift files are copied outside the Xcode target (no iOS React Native host);
  keep `src/native` out of the web tsconfig; not yet built into an APK
- `mobile.modules`: per module (an app module's registered name or a React Native package in
  `dependencies`), `permissions` (full Android names, added to `AndroidManifest.xml` after
  `INTERNET`) and `usage` (`NS...UsageDescription` keys into `Info.plist`); every problem reported
  at once with the key and fix; no permission table, community modules merge their own manifests;
  `web: true` (app modules only, a community module is an error) lets web screens call the module
- `mobile.permissions`: what the app may ask for (`microphone`, `camera`, `location`, `photos`,
  `savePhotos`, `speechRecognition`, `bluetooth`, `contacts`, `calendars`, `reminders`, `music`,
  `motion`, `notifications`, `biometrics`, `localNetwork`, `tracking`), each the sentence iOS shows
  or `{ description, ...options }`; options only where a platform has a choice (`location.background`
  and `.precision`, `photos.media`, `bluetooth.scan`/`.connect`/`.advertise`/`.neverForLocation`,
  `contacts.write`, `calendars.access`, `localNetwork.bonjour`); iOS gets the `Info.plist` keys,
  Android the manifest permissions (with `maxSdkVersion`/`usesPermissionFlags`); only microphone,
  camera and location have web APIs, and the Android shell grants `getUserMedia` and geolocation to
  `mobile.server` pages only, asking for what the manifest declares; the rest are for native code;
  a module's `usage` for the same key must have the same sentence; types `FarmMobilePermission`,
  `FarmMobilePermissionsConfig`, `Farm*PermissionOptions` from `@farm.js/core`
- `native.DeviceKey` (built into the shells only with `mobile.permissions.biometrics`, typed by
  `@farm.js/core/native` with no spec): `status()` → `{ biometry, enrolled }` (`faceID`,
  `touchID`, `opticID`, `biometric` on Android, or `none`), `create(name)` → base64url DER SPKI of
  a new P-256 key (replaces), `publicKey(name)` → that or `null`, `sign(name, data, reason)` →
  system prompt, then base64url DER ECDSA SHA-256 over base64url `data`, `remove(name)`; Secure
  Enclave with `.biometryCurrentSet` on iOS (Simulator builds ask for Face ID before signing
  instead), Keystore with a strong biometric per use on Android; codes `canceled`, `unavailable`,
  `locked_out`, `no_key` (missing or biometrics changed), `invalid_args`; an app module for web
  screens can't be named `DeviceKey` then
- Web screens calling app modules: `import { native, NativeUnavailableError, NativeCallError } from
"@farm.js/core/native"`; `native.<Name>.available()` first, then `native.<Name>.<method>(...args)`
  for the spec's Promise methods only; Android and iOS (each needs a React Native screen in the
  app; iOS also the module's Objective-C++ class, else `available()` is false); arguments are
  checked against the Codegen spec in generated Kotlin or Swift before the module runs (`invalid_args`, `unknown_method`, `native_error`, or the
  module's own reject code); calls run on the module instance native screens use; types come from
  the specs into `src/farm.d.ts` (`FarmNativeModules`); large results by reference, Android only: the module
  writes into `cacheDir/farm-files` (by name: app modules cannot import shell classes) and resolves the `file://`
  URI, the page gets `/__farm/files/<id>` (served by its own WebView, scoped to that page, deleted
  when the screen closes, passed back as an argument it is the `file://` URI again); `PhotoPicker`
  from `@farm.js/ui` takes `pick` (such as `native.Device.pickPhoto`) or opens the browser's file
  input; no event subscriptions yet
- `routeRules`: rendering, cache, redirects, CORS, and headers by route pattern
- `security`: application CSP policy
- `serverActions`: trusted origins and action body limits
- `images`, `performance`: image policy and preload budgets
- `openapi`: generated API reference
- `plugins`: Farm plugins
- `redirects()`, `headers()`, `rewrites()`: route behavior
- `vite`: underlying Vite config
- `suppressLintOnLink`: relax generated route typing for `Link href`

Read `docs/src/app/docs/configuration/page.md` before adding an unfamiliar option.

## Routing Spec

- `src/app/page.tsx` maps to `/`
- `src/app/about/page.tsx` maps to `/about`
- `src/app/users/[id]/page.tsx` maps to `/users/:id`
- `src/app/docs/[...slug]/page.tsx` maps to catch-all docs paths
- `[[...slug]]` is optional catch-all; route groups do not appear in URLs
- A route group's `layout`, `loading`, and `error` files apply only to the pages inside that group,
  nested inside the parent layouts
- Named slots and intercepted routes are supported
- Farm writes typed `Link href` declarations into `src/farm.d.ts`
- Typed `href` supports query strings and hashes, for example `/users/123?tab=profile`
- File boundaries include `loading`, `error`, and `not-found`
- Metadata route files `sitemap.ts`, `robots.ts`, `manifest.ts`, `llms.ts`, and `llms-full.ts`
  serve `/sitemap.xml`, `/robots.txt`, `/manifest.webmanifest`, `/llms.txt`, and `/llms-full.txt`
- Route exports or route rules select dynamic, static, ISR, PPR, runtime, and cache behavior
- Client navigations announce the new page's title (else its first `h1`, else the pathname) to
  screen readers in a live region created on the first navigation (`#farm-route-announcer`); give
  each page a distinct `metadata.title`; focus is not moved

Page shape:

```tsx
import type { PageProps } from "@farm.js/core";

export default function UserPage({ params, searchParams }: PageProps) {
  return <div>User: {params?.id}</div>;
}
```

Layout shape:

```tsx
import type { LayoutProps } from "@farm.js/core";

export default function RootLayout({ children }: LayoutProps) {
  return <main>{children}</main>;
}
```

Farm.js owns the `<html>`, `<head>`, and `<body>` document shell. Root layouts return application
UI or a fragment; metadata exports and framework configuration control the managed document.

## Internationalization Spec

Configure i18n directly in `farm.config.ts`; do not add a second i18n config file:

```ts
export default defineConfig({
  i18n: {
    locales: ["en", "fr", "ar"],
    defaultLocale: "en",
    fallbackLocale: "en",
    routing: "prefix-except-default",
    strict: true,
  },
});
```

Put nested JSON catalogs at `src/messages/<locale>.json`. Farm writes their declarations into
`src/farm.d.ts`, so message keys and ICU variables are checked by TypeScript.

Server modules import from `@farm.js/core/i18n/server`:

```ts
import { getLocale, t } from "@farm.js/core/i18n/server";

const locale = getLocale();
const label = t("cart.items", { count: 3 });
```

Client components import from `@farm.js/core/i18n/client`:

```tsx
"use client";

import { useLocale, useTranslations } from "@farm.js/core/i18n/client";

const { locale, locales, setLocale } = useLocale();
const t = useTranslations();
```

Explicit locale URLs win over the locale cookie and weighted `Accept-Language`. Farm preserves the
active locale in `Link`, redirects, middleware matching, page-data navigation, cache keys, metadata
image URLs, and generated `lang`, `dir`, and `hreflang` markup. API routes stay available at their
normal `/api/**` paths and can call the same server APIs. Read
`docs/src/app/docs/internationalization/page.md` and `examples/i18n` before changing this feature.

## Caller header defaults

`createApiClients`, `createAPIClient`, `createIntegrations`, and integration-only factories accept
`headers` as a string-valued object or a sync/async function returning one. Resolve once per call
before cache lookup/dispatch; retries reuse the snapshot. Per-call headers stay objects and
override defaults case-insensitively. Integration operation headers override instance defaults;
`integrations.headers` and separate integration server header options replace shared defaults.
Resolvers are not a server-only boundary: keep secrets and provider imports out of shared caller
modules. See `docs/src/app/docs/api-client/page.md#header-defaults` and the integrations guide.

## Typed APIs and Server Data

Caller instances support `onRequest`, `onResponse`, and `onError` observers. Shared hooks are
invoked before per-call hooks; their return values are ignored and failures are reported without
breaking calls. Attempt hooks skip cache hits and deduplicated transports; final error hooks run
per logical call, including background failures. Integration/server overrides replace the
corresponding default hook, not per-call composition. Shared data is unknown; per-call data stays
typed. Do not use non-awaited observers for required work or import server secrets into them.

Caller `fetch` options replace HTTP only, including integration server fallback. Local route and
registered integration dispatch remain local. Forward the supplied RequestInit/signal and return
a Web Response. Custom-transport route caches are instance-private even with shared scope;
reflect hidden identity changes in header defaults or create a new caller instance.

Caller instances accept `timeoutMs` (0 disables it); individual calls accept `signal` and a
deadline override. The budget includes header resolution, dispatch, decoding, and retry waits.
Cancelled app routes return `aborted`/`timeout` errors without retries or optimistic commits;
cancellable requests do not share in-flight work. Server dispatch combines the incoming and
per-call signals. Handlers must cooperate: abort cannot undo external side effects. Streams/raw
responses end the deadline at handoff, while the caller signal still reaches HTTP body reads.

API routes live under `src/app/api/**/route.ts`. Prefer `createEndpoint` from
`@farm.js/core/api` when input validation and generated caller types matter; plain HTTP method
exports remain supported. Endpoint input accepts Zod or standard-schema validators for body, query,
and headers. Farm also supports typed HTTP `QUERY`, multipart uploads, and streamed JSON results.

Use one shared `src/lib/api.ts` with `createApiClients<APIRouter>({ routes: apiRoutes })` from
`@farm.js/core/client`, returning `{ api, apiClient }`. Import the generated schema-free manifest,
not server endpoint modules. `api` dispatches locally during Farm server requests; `apiClient`
uses HTTP. Both call the same route definition and return `{ data, error, key }`. Local calls run
endpoint validation/middleware, not outer HTTP/plugin lifecycle middleware; put shared
authorization in endpoint middleware. Server caches are request-local and there is no HTTP
fallback. The older `createAPIClient` and `createServerAPIClient` factories remain supported.
Calls such as `apiClient.products.get(...)` resolve to `{ data, error, key }` results for HTTP failures and support caching,
invalidation, retries, callbacks, optimistic updates, `useMutation`, and `useFetcher`.

If the app also uses integrations, add the registry type to the same factory instead of creating
a second pair:

```ts
import { createApiClients } from "@farm.js/core/client";
import { apiRoutes, type APIRouter } from "./api.generated";
import type { AppIntegrations } from "./integrations";

export const { api, apiClient } = createApiClients<APIRouter, AppIntegrations>({
  routes: apiRoutes,
});
```

Integration calls use `api.integrations.billing` / `apiClient.integrations.billing`. They retain
their existing `{ data, error }` results and server-side HTTP fallback; the app-route cache and
no-fallback guarantees above do not apply to integrations. Keep the registry value and provider
SDKs server-only; import only `AppIntegrations` into the shared module. Shared integration
defaults belong under the factory's `integrations` option and must be browser-safe.

`createIntegrations<AppIntegrations>()` remains supported and is not deprecated. No migration is
required. Use it for integration-only callers or deliberately separate modules; in the latter
case, set `integrations: false` on the app-route `createApiClients()` setup. This only disables
that caller namespace, not the configured integration or its HTTP routes.
The separate factory exposes `api.billing` / `apiClient.billing` directly. Do not mix
its call paths with the paired route factory's reserved `.integrations` namespace.

Keep `createIntegrations()` when explicit source maps or separate setup-level server options
(`request`, `forwardHeaders`, or server defaults) are needed. Shared `baseURL`, `headers`,
`credentials`, and `data` defaults alone do not require it; the paired factory accepts those
under `integrations` and supports server integration overrides per call. Keep request-bound
callers inside server request scope. A separate server-options argument does not make an import
server-only or protect secrets placed in a browser-reachable module.

Use `createServerFn` for typed mutations/actions and `createServerQuery` for typed reads,
deduplication, prefetch, stale-while-revalidate, focus/reconnect refresh, and structured invalidation.
Browser server query/action references require Farm's documented server-function transform. Without
it, keep the handler server-only and expose an API route instead.

Parse route and search values with `loadRouteParams`, `loadSearchParams`, and the parsers in
`@farm.js/core/query/server`. React client URL state uses `useQueryState` or `useQueryStates` from
`@farm.js/core/query/client`. Preserve repeated values with `asArrayOf`.

## Integration Spec

Define integrations in a server-only module and attach the registry in `farm.config.ts`:

```ts
import { stripe } from "@farm.js/stripe";

export const appIntegrations = {
  billing: stripe({
    secretKey: process.env.STRIPE_SECRET_KEY,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  }),
} as const;

export type AppIntegrations = typeof appIntegrations;
```

The object key is the application namespace, so `billing` becomes `api.integrations.billing`
with `createApiClients`, or `api.billing` with integration-only `createIntegrations`. An integration
may contribute routes/endpoints, typed callers, middleware, React providers, database schemas,
validated config, plugins, setup/ready/dispose hooks, and runtime logs. Prefer `integrationRoute.*`
or `endpoint.*` when the integration owns handlers and should generate caller types. An explicit
`api` field describes callers only; it does not mount HTTP routes.

## Provider Integrations and Auth

New apps import dedicated adapter packages such as `@farm.js/stripe`, `@farm.js/clerk`,
`@farm.js/resend`, or `@farm.js/jobs`. The older `@farm.js/integrations/*` paths are
compatibility re-exports, not the preferred authoring surface.

Use the CLI to keep package versions and wiring aligned:

```bash
farm add integration --list
farm add integration stripe
farm add integration stripe --ui
farm add integration jobs-trigger
```

Current integration families include AI, Stripe, Autumn, Polar, email (`smtp()` from
`@farm.js/email/smtp` for any provider, or `resend()`), Trigger.dev, Inngest,
Unkey, Cloudflare agents, Eve, Auth0, Auth.js, Better Auth, Clerk, Supabase, WorkOS, Convex
(`@farm.js/convex`, installed with `pnpm add`, not `farm add`), custom integrations, UI
registries, and ORM-backed data. Auth, billing or email that runs inside Convex is detected from
`convex/convex.config.ts` by `convex()`, or listed with `component()` in `convex({ use })`; never
a second Farm integration. Auth that stays in Farm gives `convex()` a `token` reader and `tokenPath`.
Durable agents (`@farm.js/agent`, `pnpm add @farm.js/agent agent-unit`) mount as
`integrations: { agent: agent({ framework, storage, authorize }) }` and serve `src/agents` under
`/api/agent`; agent-unit builds them into the Nitro output for every target. Its settings evaluate in
the server, so never move them into a separate agent-unit.config.ts.

Provider adapters support two ownership modes: pass credentials so the adapter constructs its
default SDK, or pass an app-owned vendor client through `instance`. Keep the vendor instance in a
server-only module. Export the integration registry type so the shared caller factory can infer
integration operations without importing provider code at runtime.

For ordinary email/password auth, install `@farm.js/auth` and use top-level `auth: true`. Read
sessions through `auth.session()` or `auth.user()` from `@farm.js/auth/server`, and run
`farm auth migrate` before production traffic. Use an explicit auth integration when the app must
own Better Auth plugins/adapters or a provider-specific SDK. Never configure top-level `auth` and
`integrations.auth` together.

Custom integrations use `defineIntegration`, `integrationRoute` or `endpoint`, schema-validated
config, lifecycle hooks, middleware, providers, database schemas, and typed caller contracts. Read
`docs/src/app/docs/integrations/custom/page.md` and the closest dedicated provider guide before
implementing one.

## Storage Spec

Storage helpers live under `@farm.js/core/storage`:

```ts
import { getStorage, sqliteStorage, redisStorage } from "@farm.js/core/storage";

const sqlite = sqliteStorage({
  path: "./.farm/storage/app.sqlite",
  tableName: "app_store",
});

export default defineConfig({
  storage: {
    mounts: {
      app: sqlite,
    },
  },
});

const appStore = getStorage("app");
await appStore.setItem("settings", { theme: "light" });
```

Use `farmStorage({ type: "kv" })` for a Farm-hosted key-value mount read with `getStorage(name)`, and `farmStorage({ type: "sql", schema })` for a hosted SQL mount read with `getDatabase(name)`. A mount holds one kind: the other API throws. `farmStorage()` without `type` is deprecated. Use `farmStorage({ type: "sql", namespace: "drafts" })` to keep the hosted resource name when renaming the mount. `@farm.js/core` includes the hosted client, so do not add `@libsql/client` for a Farm-hosted mount; only the self-hosted `libsql` drivers need it.

Named provider helpers opt into the same Farm-hosted SQLite service with `managed: true`, and the driver decides the kind: database drivers such as `postgresStorage({ managed: true })` make SQL mounts, and other drivers such as `redisStorage({ managed: true })` make key-value mounts. Pass a Farming Labs ORM schema once to a SQL mount, e.g. `farmStorage({ type: "sql", schema })`. In a server handler, `await getDatabase(name)` returns its typed models and `await getDatabase(name, { raw: true })` returns its SQL client. The hosted service provides SQLite SQL or Farm KV, one per mount. Omit the flag to use the native driver and its connection options. Run `farm storage apply` to update the project dashboard with each namespace’s declared mount names and drivers.

## Cron Spec

Framework Cron maps portable five-field UTC schedules to ordinary GET API routes. Keep timing in `farm.config.ts` and business logic in the route:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  cron: {
    dailyCleanup: {
      schedule: "0 2 * * *",
      path: "/api/maintenance/cleanup",
    },
  },
});
```

```ts
import { cronRoute } from "@farm.js/core/cron";

export const GET = cronRoute(async () => {
  await deleteExpiredSessions();
  return Response.json({ ok: true });
});
```

Use `farm cron list`, `farm cron run dailyCleanup`, or the opt-in local scheduler `farm dev --cron`. `cronRoute()` verifies `CRON_SECRET` when configured and fails closed outside development and test when it is missing.

Builds always emit `.farm/cron-manifest.json`. Vercel compiles entries to Build Output API crons, Cloudflare Workers using `cloudflare-module` get Wrangler triggers, and Node/Bun/Deno targets use Nitro scheduling. Treat delivery as at least once: make handlers idempotent and use uniqueness keys or distributed locks where overlap matters. Use the Jobs integration for durable retries, steps, queues, status, or long-running work. The older `defineCron()` API is compatibility-only; new apps use config plus a route.

## Plugin Spec

Use `definePlugin` for custom behavior:

```ts
import { definePlugin } from "@farm.js/core";

export const plugin = definePlugin({
  name: "acme:request-context",
  runtime: {
    context({ request, req }) {
      const path = new URL(request.url).pathname;
      req.set("demo.path", path, { exposeToPage: true });
      return { path };
    },
  },
});
```

Hooks are grouped: `runtime` (`endpoints`, `start`, `context`, `before`, `after`, `error`, `close`), `router`, `render` (`before`, `html`), `build`, `dev`, and `client`. Flat hooks such as `beforeRequest`, `afterResponse`, and `transformHTML` are deprecated; see `PLUGIN_SYSTEM.md` for every option.

Built-in server plugins are imported from `@farm.js/core/plugin/server`, including logger and compression helpers. Plugins run in order; use `enforce: "pre"` or `enforce: "post"` when order matters.

## Content, Runtime, and Deployment

- Configure fonts through Farm so local or remote assets are self-hosted and hashed.
- Configure `theme` for no-flash light/dark/system rendering and typed client/server access.
- Use Farm image helpers plus the `images` allowlist and format policy for optimization.
- Use `docs` for human docs, shared search, markdown, `llms.txt`, sitemap, robots, and agent APIs.
  A root `sitemap.ts`, `robots.ts`, `llms.ts`, or `llms-full.ts` (or the same file in `public/`)
  takes its path from the docs engine.
- Docs pages render on request. `docs.prerender: true` writes them as static files on Node and
  serverless targets: every built-in renderer page (pages with social images need
  `socialImage.baseUrl`) or the pages a docs adapter lists. A docs `page.mdx` takes no
  `force-static` export; an app `page.md`/`page.mdx` outside the docs engine prerenders with a
  literal top-level `export const dynamic = "force-static";` (or `revalidate`).
- Use `agent.llmsTxt` for an app's own `/llms.txt` and `/llms-full.txt` (`full: false` skips the
  second). A static `public/llms.txt` or `public/llms-full.txt` overrides each, and so do
  `src/app/llms.ts` and `src/app/llms-full.ts`, which return the whole file as a string or the
  structured format and receive the generated `pages` and `defaults`.
- Apps without docs serve a generated `/sitemap.xml` of static pages (`agent.sitemap`, with
  `include`/`exclude`; `false` turns it off). `public/sitemap.xml` or `src/app/sitemap.ts` wins.
- Apps without docs serve a read-only MCP server at `/mcp` (`agent.mcp`): `list_pages`,
  `search_pages`, and `read_page` over the public static pages, read anonymously as Markdown. It
  steps aside for an app route at `/mcp`, an API route at `/api/mcp`, `@farm.js/mcp`, or a
  `registerFarmMCPServer` entry (the docs MCP); `agent: { mcp: false }` turns it off.
- Use `agent.crawlers: { search, training }` (`"allow"` or `"block"`, plus `rules` and `sitemap`)
  for a generated `/robots.txt` naming AI search and training crawlers. `public/robots.txt`, then
  `src/app/robots.ts`, win over it; it wins over the docs engine's robots.txt.
- Use `md`/`mdx` for page mirrors and content routes; use `openapi` for API references. It
  documents every mounted API route, plugin routes included; keep internal routes out with
  `openapi: { hidden: true }` (endpoint option or route-file export).
- Every app serves a public `/.well-known/farmjs.json` manifest (Farm version and packages, MCP
  tools and schemas, WebMCP tools, integration providers, plugin names; never config or env), the
  same document for every reader, Farm Infra included. MCP servers with `authorize` or behind a
  guard are listed without their tools. `agent.manifest: { packages: "names", mcp: { schemas:
false, hide: ["server", "server/tool"] }, webmcp: { hide }, app: { build: false }, plugins:
false }` trims it (a hidden section is `null`); `agent.manifest: false` turns it off.
- Use `agent.noindexPreviews: true` to send `X-Robots-Tag: noindex, nofollow` on preview
  deployments (`FARM_PREVIEW=1`, `VERCEL_ENV=preview`, Netlify deploy-preview/branch-deploy at
  build time, Render PR previews). Test locally with `FARM_PREVIEW=1 farm dev`.
- Use `after()` only for short post-response work and a jobs integration for durable work.
  `runtime: local()` runs tasks in the app (give the `jobs` storage namespace a persistent mount;
  schedule `/api/jobs/_runtime/local/tick` with cron on serverless). `trigger(...)` and
  `inngest(...)` call code deployed to the provider. `defineJobsRuntime()` adds a runtime; check it
  with `createJobsRuntimeConformance` from `@farm.js/jobs/testing`.
- Configure OpenTelemetry and Farm runtime events for correlated traces.

`farm preview` exposes an already-running local app; it does not build or deploy. Bind remote
sandbox development servers with `farm dev --host 0.0.0.0 --port <port>`. For deployment,
prefer `deploy.target` for first-class targets and `deploy.preset` only for Nitro pass-through. A
preset overrides a target. `deploy.target` must be `vercel`, `cloudflare`, `netlify`, or `node`;
config resolution rejects any other name. Use `farm deploy --plan` before shipping and run the
exact target build.
A static page any middleware guards renders on request. On Vercel, a middleware file with
`export const config = { runtime: "edge" }` runs in front of the pages it guards, so they prerender;
it may import only web APIs and the Edge runtime's Node modules (`async_hooks`, `events`, `buffer`,
`assert`, `util`), and the build stops on any other Node import.

Use `farm agent commands --json` to discover the installed CLI's built-in commands before
choosing flags. For example, look up `["doctor"]` in `commands[].path` for its options.

Current diagnostic and migration commands include:

```bash
farm doctor
farm doctor --offline
farm doctor --fix
farm explain /products/42
farm generate --check
farm migrate inspect
farm migrate next --write
farm migrate tanstack --write
farm telemetry status
```

## Verification Commands

For an application, use its declared package manager and scripts:

```bash
pnpm farm generate --check
pnpm typecheck
pnpm build
```

Run the target-specific build when deployment behavior matters. For framework work, start focused
and then broaden:

```bash
pnpm --filter @farm.js/core test
pnpm --filter @farm.js/cli test
pnpm build
pnpm lint
```

Use the nearest current example's scripts instead of remembered example paths. If Prisma is involved,
run its client generation immediately before type checking or building.

## Common Pitfalls

- Import `Link`, `createApiClients`, and `createIntegrations` from current documented client entries.
- Do not put server SDKs or secrets in `"use client"` modules.
- Keep `AppIntegrations` exported so `createApiClients<APIRouter, AppIntegrations>()` can infer integration types.
- For Supabase/custom route APIs, method calls may be nested, for example `.login.post(...)`, not `.login(...)`.
- Do not mix renderer component formats, top-level auth with `integrations.auth`, or mismatched Farm package versions.
- Do not import server query handlers into the browser without the server-function transform.
- Do not use compatibility `@farm.js/integrations/*` imports for new code when a dedicated adapter exists.
- Cron is not a durable workflow engine; protect production routes with `CRON_SECRET` and design handlers for repeated or overlapping delivery.
- In monorepos with pnpm and Prisma, generated clients can be stale or shared; run `prisma generate` immediately before builds.
- Feature packages are optional peers of `@farm.js/core`; install the ones the app uses:
  `@tailwindcss/vite` for built-in Tailwind CSS, `@vercel/og` for generated metadata images and
  `@farm.js/core/og`, `sharp` for image optimization, `@farming-labs/docs` for the docs engine.
  `farm doctor` reports a missing one.
- Run `pnpm format` before `pnpm lint` if `oxfmt --check` fails.
- Existing lint warnings may be present; treat nonzero exit codes as failures.
