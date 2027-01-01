---
title: "Stability and Support"
description: "What Farm.js 0.2 treats as stable, beta, and experimental, which renderers and deployment targets are verified, and how breaking changes are introduced."
section: "Start"
---

# Stability and Support

Farm.js 0.2 is the current release line with a compatibility promise. This page states what the promise covers, how each package, renderer, deployment target, and feature is classified, and how changes are introduced.

## Stability levels

| Level            | What you can rely on                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stable**       | Covered by the versioning policy below. Breaking changes follow a deprecation in an earlier minor release.                                                        |
| **Beta**         | Supported and tested, but the API can still change in a minor release without a deprecation cycle. Beta packages publish prerelease (`-beta.N`) versions.         |
| **Experimental** | Opt-in only, behind an `experimental` option or an explicit flag. It can change or be removed in any release. Disabled experimental features add no runtime cost. |

## Versioning policy

Farm.js follows semantic versioning with the usual rules for `0.x` releases:

- **Patch releases** (`0.2.1`, `0.2.2`) fix bugs and security issues. They do not remove or change stable APIs, configuration, generated route types, or production output contracts.
- **Minor releases** (`0.3.0`) may change stable APIs. A stable API is deprecated in an earlier minor release first, keeps working with a runtime or type-level warning, and the release notes include migration steps.
- **Experimental APIs** can change in any release. The release notes call out those changes.
- Security fixes may tighten behavior in a patch release when the previous behavior was unsafe. The release notes say so explicitly.

The integration packages pin `@farm.js/core` to the exact version they were released with, so keep every package in the shared release group on the same version. `farm upgrade` does this for you.

Independently versioned beta plugins must also be republished against a stable core before a
stable release is promoted. The release publisher checks registry manifests and stops if a beta
package still resolves a prerelease core, preventing two Farm.js runtimes from being installed.

## Packages

**Stable, released together at the same version:**

- `@farm.js/core`, `@farm.js/cli`, `@farm.js/create-app`, `@farm.js/plugin`, `@farm.js/devtools`
- `@farm.js/integration-utils` and the `@farm.js/integrations` compatibility re-exports
- The first-party integrations: `@farm.js/ai`, `@farm.js/auth`, `@farm.js/auth0`, `@farm.js/authjs`, `@farm.js/autumn`, `@farm.js/better-auth`, `@farm.js/cf-agent`, `@farm.js/clerk`, `@farm.js/contentful`, `@farm.js/email`, `@farm.js/eve`, `@farm.js/jobs`, `@farm.js/polar`, `@farm.js/preview-gateway`, `@farm.js/sanity`, `@farm.js/sentry`, `@farm.js/strapi`, `@farm.js/stripe`, `@farm.js/supabase`, `@farm.js/unkey`, `@farm.js/workos`

An integration's stable surface is its Farm.js API: the factory, options, mounted routes, generated client bindings, and documented request and response shapes. Provider behavior follows the provider SDK version declared in the package's peer dependencies.

**Stable, versioned independently:**

- `@farm.js/react`, the React compiler and runtime package (the default React path lives in core)
- Renderer packages, stable as of 0.2.0: `@farm.js/preact`, `@farm.js/solid`, `@farm.js/vue`, `@farm.js/svelte`
- Integrations, stable as of 0.2.0: `@farm.js/convex` (its browser provider needs the React renderer) and `@farm.js/webhooks`

**Beta, versioned independently:**

- Plugins: `@farm.js/analyzer`, `@farm.js/bot`, `@farm.js/cache-redis`, `@farm.js/content`, `@farm.js/health`, `@farm.js/hints`, `@farm.js/msw`, `@farm.js/otel`, `@farm.js/partytown`, `@farm.js/prefetch`, `@farm.js/preview-tunnel`, `@farm.js/progress`, `@farm.js/pwa`, `@farm.js/scripts`, `@farm.js/scroll-restoration`, `@farm.js/search`, `@farm.js/stylex`, `@farm.js/sync`, `@farm.js/view-transitions`
- Integrations: `@farm.js/agent` and `@farm.js/webhook` (the Farm.js Infra webhook client, separate from the stable `@farm.js/webhooks`)
- Testing: `@farm.js/renderer-tests`, the shared renderer conformance suite

**Experimental packages:** `@farm.js/desktop`, `@farm.js/federation`, `@farm.js/mcp`, `@farm.js/mini`, `@farm.js/mobile`, `@farm.js/native`, `@farm.js/ui`, `@farm.js/wasm`, `@farm.js/webmcp`.

## Renderers

| Renderer | Level  | Package                    | Notes                                                                 |
| -------- | ------ | -------------------------- | --------------------------------------------------------------------- |
| React    | Stable | built into `@farm.js/core` | Default renderer. Used by every template unless you pick another one. |
| Preact   | Stable | `@farm.js/preact`          |                                                                       |
| Solid    | Stable | `@farm.js/solid`           |                                                                       |
| Vue      | Stable | `@farm.js/vue`             |                                                                       |
| Svelte   | Stable | `@farm.js/svelte`          | Buffered server rendering (no streaming).                             |

Framework-level behavior (routing, APIs, actions, queries, middleware, deployment) is renderer-neutral and covered by the shared renderer conformance suite. See [Renderers](/docs/renderers) for the per-renderer capability matrix.

A renderer package's stable surface is its `vite`, `server`, and `client` entries, its bindings, and its documented options. Features the capability matrix marks experimental, such as callable actions and server queries outside React, stay experimental.

### React compiler

The compiler is stable as of `@farm.js/react` 0.2.0. Its package is versioned independently from the
shared release group. Its application API is `react({ compiler: true })`; the former
`experimental.compiler` spelling is a deprecated compatibility alias. The compiler is disabled by
default, and unsupported components retain the normal React path.

The stable-release contract covers the documented compiler options and `@farm.js/react/list`.
Generated compiler definitions and their runtime must use the same package version: rebuild both
server and browser output when upgrading. The compiler's internal representation and the exact
set of optimized components are not a cross-version API. See the
[compiler compatibility guide](/docs/renderers/react#compatibility-and-release-status).

## Deployment targets

| Target                       | Preset             | Level        | How it is verified                                                                             |
| ---------------------------- | ------------------ | ------------ | ---------------------------------------------------------------------------------------------- |
| `node`                       | `node-server`      | Stable       | Production browser suites in CI run against a built `node-server` output.                      |
| `vercel`                     | `vercel`           | Stable       | Build Output tests in CI; the Farm.js documentation site is deployed with it.                  |
| `cloudflare`                 | `cloudflare-pages` | Stable       | Built output runs in `workerd` on every supported Node.js version in CI.                       |
| `netlify`                    | `netlify`          | Stable       | Built output runs through Netlify's request pipeline on every supported Node.js version in CI. |
| Direct Nitro `preset` values | any                | Pass-through | Farm.js passes the preset to Nitro. Output is not tested by Farm.js unless it appears above.   |

`deploy.target` values get Farm.js's defaults and deploy commands. A raw Nitro `preset` such as `netlify-edge`, `cloudflare-module`, `deno`, or `bun` is supported on a best-effort basis. Farm.js's Nitro version has no `vercel-edge` preset, so Farm.js rejects it; use `vercel`. See [Deployment](/docs/deployment).

## Experimental features

These are off by default and outside the stability promise:

| Feature                   | How to enable                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Server components         | `serverComponents` (before 0.2.0, `experimental.serverComponents`): `true` (islands), `{ mode: "rsc" }` or `@farm.js/plugin/rsc` RSC |
| Server Actions under RSC  | `experimental.serverActions`                                                                                                         |
| Partial Prerendering      | `experimental.ppr`, then opt routes in                                                                                               |
| Isolated client hydration | `experimental.isolatedClientHydration: "analyze" \| "enabled"`                                                                       |
| API route MCP server      | `apiMcp()` from `@farm.js/mcp`                                                                                                       |
| WebMCP browser tools      | `@farm.js/webmcp`                                                                                                                    |
| Module federation         | `@farm.js/federation`                                                                                                                |
| WebAssembly components    | `@farm.js/wasm`                                                                                                                      |

## Known limits in 0.2

- **Runtime-only docs features on edge.** Farm.js can precompile the built-in renderer and external adapters that publish an edge compiler, but adapter features that require live server callbacks or mutable sessions still need a Node target. The official adapter reports the exact unsupported features during the build.
- **Node.js 22.13 or newer** is required for development and for Node deployment targets.

## Reporting problems

Open an issue at [github.com/farming-labs/farm.js](https://github.com/farming-labs/farm.js/issues) with the Farm.js version (`farm doctor` prints it), the renderer, and the deployment target.
