---
title: "DevTools"
description: "A development workspace for routes, APIs, integrations, runtime diagnostics, and syntax-highlighted browser module inspection."
section: "Plugin Ecosystem"
---

# DevTools

`@farm.js/devtools` is Farm.js's official DevTools. It brings the runtime snapshot into a
development-only workspace: browse routes and their runtime settings, inspect configured
integrations, and compare application source with the JavaScript Vite served. The interface
uses the Farm.js logo, locally bundled Geist fonts, light and dark themes, and syntax-highlighted
code with copy controls. It replaces the deprecated built-in dashboard from
[Built-in DevTools](/docs/devtools).

## Setup

New projects scaffolded with `create @farm.js/app` already include the plugin. For an existing
app:

```bash
pnpm add -D @farm.js/devtools
```

```ts title="farm.config.ts"
import { defineConfig } from "@farm.js/core";
import { devtools } from "@farm.js/devtools";

export default defineConfig({
  plugins: [devtools()],
});
```

Run `farm dev`, then use the **DevTools** button in the lower-left corner. The existing
`Command + Shift + .` shortcut on macOS, or `Ctrl + Shift + .` on Windows and Linux, opens the
same window. `Escape`, the close button, or clicking outside returns to the app.

The launcher matches Hints' compact, rounded trigger, with a small Farm.js logo and a Geist Mono
label. It follows your system's light or dark theme, independently of the window's theme choice.

The window dims and blurs the app behind it. Its content scrolls independently, and closing it
restores the app's scrolling and focus without jumping the page. Use the sun/moon button to
switch themes. DevTools follows your system theme until you choose one, then remembers your choice.

The launcher URL is `/__farm/devtools` on your development origin. The UI loads on demand in
an iframe, isolated from application CSS. Its fonts, code highlighter, and assets are served
locally, without CDN requests. The maintained `examples/hints-demo` combines DevTools with
the separate Hints plugin.

## What you can inspect

| View        | Purpose                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Overview    | Real route/API/integration counts and framework diagnostics.                                                                    |
| Routes      | Filter pages, layouts, loading states, and error boundaries; inspect source paths and effective runtime, regions, and duration. |
| API         | Registered methods and paths, source modules, and server runtime controls. Selecting an endpoint never invokes it.              |
| Systems     | Integration routes, middleware/provider/model counts, request middleware, and KV mount metadata.                                |
| Plugins     | Active Farm.js plugins in execution order, with versions and declared server/client hook names.                                 |
| Runtime     | Deployment target, Nitro preset, output directory, schedules, workflows, layers, feature switches, and environment key names.   |
| Traffic     | Session counts and the last 100 requests, grouped by purpose, named client and route.                                           |
| Inspect     | Source and served JavaScript for already-transformed browser modules, with imports and importers.                               |
| Diagnostics | Runtime configuration checks shared with `farm doctor`. These are not TypeScript or accessibility checks.                       |
| Snapshot    | The current JSON snapshot, with syntax highlighting and copy support.                                                           |

Use **Refresh** to capture the latest workspace state. The footer pairs Hints-style
**Development only** and **Esc to close** labels with the snapshot time and copy feedback.
If the server becomes unavailable, DevTools identifies the stale snapshot instead
of silently presenting it as current. Press `/` in Routes, API or Traffic to focus its filter.

### Inspect local traffic

Set [`observability.tracing.classifyTraffic`](/docs/observability#tag-ai-crawler-and-agent-traffic-in-request-spans)
to `true` and start `farm dev`. To simulate a request from an AI crawler, use your development URL.

```bash
curl -A "GPTBot/1.2" http://localhost:3000/
```

Open **Traffic**, select **Refresh** and choose **Crawler pages**. Select a path to see
which AI crawlers requested it, or select **GPTBot** to see the paths it requested.
The report groups the last 100 requests by exact path and crawler name. It shows
HTTP errors and the latest request time for each pair. Select a count to inspect
those requests. Open one to see its path, matched route when available and start time.

Choose **All traffic** to see other clients, including on-demand fetches like `ChatGPT-User`.
If the request has a trace ID, you can copy it to find the span in your tracing service.

- **This session** shows totals since the development server started tracing.
- **Purpose**, **Named clients** and **Routes** filter the last 100 requests. A request without
  a route uses its path. Select a row again to remove that filter.
- **Errors** shows 4xx and 5xx responses. **> 500 ms** finds requests that took longer than
  half a second. You can also search by method, path, route, client, category or status.
- **Clear filters** restores the recent list for the selected view. Refresh to pick up new requests.

Client names are self-reported. A training crawler label describes a client's usual role.
It cannot tell you whether a model used the page.

The development server skips DevTools requests and ignored paths. It keeps paths in memory
without query strings or raw headers. Reconfiguring tracing or restarting the server clears
the history. Production traces go to your configured exporter. To see production requests in
a dashboard, [connect Farm.js Infra analytics](/docs/infra-analytics#explore-production-traffic).

### Plugin registration

**Plugins** uses the active plugin manager, including integration-contributed plugins, rather
than listing raw configuration. Order is `pre`, normal, then `post`, preserving registration
order within each group. Expand a plugin to see its version, whether it declares API routes,
and separate server/client hook lists. Legacy hooks appear under their original names.

This is not an execution trace: parallel lifecycle hooks can complete in a different order,
and a registered hook may not run for every request. Plugin options, public data, function
source, and private setup state are excluded. Vite-only plugins and the app-owned
`src/client.ts` entry are not Farm.js plugin registrations and are not listed here.

## Inspect source and generated code

Open an application page before opening **Inspect**. Select a module to see its current source
on disk alongside the most recent browser transform cached by Vite. For a TSX component,
this makes removed TypeScript annotations, generated JSX calls, and rewritten imports visible.
Code is highlighted as JavaScript/TypeScript/JSX; other source formats remain readable but do
not have dedicated language grammars. Copy preserves the original text, not highlighting markup.

This is a **source-to-output comparison**, not a per-plugin transform timeline or an exact diff.
It does not instrument transform hooks, run modules, or trigger transformations just to populate
the inspector.

### Live updates

Keep **Inspect** open while editing an already-loaded browser module. DevTools retains your
selected module and refreshes its source and cached output after Vite completes the HMR update.

DevTools labels stale code instead of presenting it as current:

- **While an update is pending,** the previous code stays visible with an explicit stale label.
- **After a failed update, or while the development server is disconnected,** that code is
  labeled too. Fix the error or reconnect to resume updates; **Refresh** is available after an
  error.

This uses the application's existing Vite HMR connection, not polling or a second socket. Other
views keep their filters and selection and indicate when to refresh the workspace snapshot.

A few cases work differently:

- **A full page reload** closes DevTools with the application; reopen it afterward.
- **Standalone access** to `/__farm/devtools` has no parent-app HMR connection, so use
  **Refresh** there.
- **With `inspect: false`,** the HMR listener is not installed. Hiding the launcher does not
  disable it.

### Eligible modules and limits

Only known, already-transformed browser modules inside the project are eligible. Server-only
modules, virtual modules, dependencies, hidden paths, and symlinks escaping the project are
excluded.

Supported source extensions are JS/TS (including JSX, TSX, MJS, CJS, MTS, and CTS), CSS, Vue,
Svelte, and the renderer's own `componentExtensions`, such as a custom renderer's `.leaf`.

Limits:

- The list is capped at 500 modules.
- Source and generated output are each limited to 1 MiB.
- The display shows up to 1,500 lines, while Copy includes the full bounded text.

## Options

Adding the plugin is the opt-in. There is no extra `enabled` flag.

```ts title="farm.config.ts"
devtools({
  launcher: false, // Keep keyboard access, hide the floating button.
  shortcut: "mod+shift+d", // Or false to disable keyboard access.
  inspect: false, // Omit the module inspector and its endpoints.
});
```

All options are optional and typed. `launcher` and `inspect` default to `true`. If `shortcut` is
omitted, Farm.js's existing shortcut configuration is preserved. Register one DevTools instance.

Without this plugin, apps fall back to the deprecated built-in dashboard; the top-level
`devtools` configuration keeps working during the transition. Remove `devtools: false` or
`devtools: { enabled: false }` before adding `devtools()`; contradictory settings fail with
an actionable configuration error.

## Security and production

The plugin removes itself during production configuration. Its UI, launcher, module endpoints,
fonts, and syntax highlighter are not emitted into the application's production output. No
renderer-specific adapter is required.

DevTools is read-only, but source code and route metadata are sensitive. Keep your development
server on a trusted network. Browser requests must use a trusted development host and cannot
come from a different origin. Custom development hostnames must be explicitly listed in Vite's
`server.allowedHosts` (or set as `server.host`). Wildcard `allowedHosts: true` does not disable
this plugin's host checks.

Snapshots contain environment **key names only**, not environment values, credentials, request
bodies, cookies, or application records. Browser source can still contain literals you wrote
into client code; the inspector does not claim to redact source code. The read-only snapshot
endpoint and `farm doctor` retain their existing behavior.

See [Built-in DevTools](/docs/devtools) for the core dashboard, [Doctor](/docs/doctor) for terminal checks, and
[Hints](/docs/plugins/hints) for opt-in accessibility and performance checks.
