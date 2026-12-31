# @farm.js/mini

**Render one Farm.js page module to HTML or a Web response.**

This private experiment is for public docs and blog posts. It has no runtime dependencies,
router, Markdown parser, client script, hydration or streaming. It does not change
`@farm.js/core`. There is no npm release.

## Run a page

Use Node 22.13 or newer. `createApp()` from `@farm.js/mini` uses Rust to write the HTML.
Install Rust 1.88 or newer and the host linker. From the repository root after
`pnpm install --frozen-lockfile`, run

```sh
pnpm --filter @farm.js/mini build:rust
pnpm --filter farm-mini-example start
```

Write a page as you would in a Farm.js app. With no renderer, its return value is text.

```ts
// src/app/guide/page.ts
export const metadata = { title: "Pages & layouts", description: "A short guide." };

export default function Page() {
  return "Put <main> in your layout.";
}
```

Your host imports the page and decides when to serve it. Mini does no file discovery.

```ts
// server.ts
import { createApp } from "@farm.js/mini";
import * as guide from "./src/app/guide/page";

const app = createApp();

export function GET() {
  return app.renderPage(guide);
}
```

The reader sees the literal text `<main>`. The response includes a doctype, language
(`lang` defaults to `"en"`), charset, viewport, title and optional description.

For a dynamic page, pass the props as the second argument to `app.renderPage(page, props)`.
Mini passes that same input to `generateMetadata` and the page. Export one of `metadata`
or `generateMetadata(props)`, with a string title and optional string description.
The host owns route params, data loading, cache policy and status changes.

## Write a file or send HTML directly

Use `renderDocument` when your host accepts a string or UTF-8 bytes. It runs the same
page, metadata, validation and escaping as `renderPage`. The JavaScript writer returns
a string. The Rust and Blood writers return a `Uint8Array`. Each call renders the page
again. Use `renderPage` when the host expects a Web `Response`.

Both methods produce a complete document. If your site already owns the HTML shell
and needs only an article, use your renderer directly. Extracting the body from a
Mini document makes the build assemble the page twice.

```ts
import { writeFile } from "node:fs/promises";
import { createApp } from "@farm.js/mini";
import * as guide from "./src/app/guide/page";

const app = createApp();
await writeFile("guide.html", await app.renderDocument(guide));
```

For a Node HTTP response, set `Content-Type` to `text/html; charset=utf-8` and pass
the result to `res.end(html)`. If you set `Content-Length`, use `Buffer.byteLength(html)`.
Finish rendering before sending headers so your host can handle errors.

### Try the local server

Build the two native modules with Rust and run the example with Node.

```sh
pnpm --filter farm-mini-example build:server
pnpm --filter farm-mini-example serve
```

Open `/live` at the printed loopback address. Each request gets a fresh
`data-request` value on `<main>`. The [Rust listener](../../examples/mini/server/src/lib.rs)
accepts HTTP connections, matches paths and writes responses. Node runs
[the React component](../../examples/mini/src/app/live/page.mjs) and React DOM
in the same process. Mini's Rust writer builds the document. No Bun installation
or second server is needed. React and the listener belong to the example.

The [host](../../examples/mini/server.mjs) also renders `/docs/start` once with a
custom renderer. Rust serves that page directly from memory, ignoring cookies and
query strings. Use this only for content every visitor may see. Restart after edits.

In the example, `await serve({ files, paths, render })` reads each public `Response`
in the `files` map before listening. List literal live paths in `paths`. If omitted,
`render(request)` handles every path outside the public map. Return document bytes,
a string, a buffered Web response or `null` for a 404. GET and HEAD run the same
handler. Rust sets the body length and omits the bytes on HEAD. The host rejects
connection-specific response headers and reports render failures as a generic 500.
It provides no authentication, compression, request body or streaming support.

Stop with Ctrl+C or `await server.stop()`. The listener caps both connections and
pending renders at 256. It waits up to 30 seconds for a render and five seconds to
drain connections on shutdown. A timeout does not cancel application work.
Run `pnpm --filter farm-mini-example test:server` to exercise the listener.

### Try in-page navigation

Run `pnpm --filter farm-mini-example serve:links`. Open the printed URL and follow
**Run locally**. Use Back to return to the first page. Both URLs work directly and
without JavaScript. No page is prefetched.

The [example browser helper](../../examples/mini/links.mjs) uses the Navigation API
only for the two listed public paths. They share one layout, set of scripts and
security policy. Each visit fetches the complete HTML document. The [reader](../../examples/mini/reader.mjs)
updates the title, description, article and link synchronously. The browser owns
history and cancels superseded loads. If an update fails, the browser reloads the
destination. With no Navigation API, links keep their native behavior.

Keep unrelated pages, downloads, personalized content and pages with different
head requirements on normal document navigation. The helper returns a function
that removes its listener. It belongs to the example and adds no code to Mini.
To exercise it in Chrome, run
`PLAYWRIGHT_CHANNEL=chrome pnpm --filter farm-mini-example test:links`. Omit the
environment variable to use Playwright's installed Chromium.

### Serve an exported site with Rust

For a small, public, text-only site, you can render once and serve the result without
a JS process. This optional example uses Rust 1.88 or newer. Run from the repository
root with the workspace dependencies installed.

```sh
pnpm --filter @farm.js/mini build:rust
pnpm --filter farm-mini-example export:static
pnpm --filter farm-mini-example serve:static
```

Open `/docs/start` at the printed loopback address. The [exporter](../../examples/mini/export-static.mjs)
uses the default Rust writer. The [server](../../examples/mini/server/src/main.rs) accepts the
same UTF-8 output from any renderer. Decode native writer bytes with
`new TextDecoder("utf-8", { fatal: true }).decode(bytes)` before writing the JSON.

The command builds a standalone binary and runs it with `.farm/public.json` from the
example. To serve your own export, run `mini-static <file.json>` with an array like this.

```json
[
  { "path": "/", "kind": "html", "body": "<!doctype html><title>Guide</title>" },
  { "path": "/reader.css", "kind": "css", "body": "body { margin: auto }", "revalidate": true }
]
```

Use `html`, `css`, `js` or `svg`. Enter each path once. Use `/` or literal path segments
made of ASCII letters, digits, underscores and hyphens, with optional dotted extensions.
The server validates the entire export before listening. It holds the responses in
memory, accepts GET and HEAD and ignores query strings and cookies. Only include
trusted content that every visitor may see. Responses use identity encoding and
`Cache-Control: private, no-store` by default. Set `revalidate: true` on a public file
to allow storage with `Cache-Control: public, max-age=0, must-revalidate`. The
listener sends the full file on each GET. It has no validators, filesystem lookup,
live route or renderer on a request. Stop with Ctrl+C, export again and restart
to update content. The release build uses link-time optimization, which adds
compilation work the first time you build the optional server.
Use `pnpm --filter farm-mini-example test:static` to test the release binary.

## Use a renderer

Use the same `renderer` setting as a Farm.js app if the adapter is already installed.

```ts
// farm.config.ts
import { defineConfig } from "@farm.js/mini/config";
import { preact } from "@farm.js/preact";

export default defineConfig({ renderer: preact() });
```

Pass that default export to `createApp(config)`. For React, use `react()` from
`@farm.js/react`. Mini resolves the descriptor's `server` entry from `root` (default
`process.cwd()`) with Node's `createRequire`. Only synchronous module loading is supported.
For a renderer that needs `appSetup`, pass an initialized server module directly.

A standalone app can use the UI library it already has. Pick one of these configs.

```ts
import { defineConfig } from "@farm.js/mini/config";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

export default defineConfig({ renderer: { createElement, renderToString: renderToStaticMarkup } });
```

```ts
import { defineConfig } from "@farm.js/mini/config";
import { h } from "preact";
import { renderToStringAsync } from "preact-render-to-string";

export default defineConfig({
  renderer: { createElement: h, renderToString: renderToStringAsync },
});
```

With `createElement`, the renderer runs the component and its hooks. Without it, Mini
awaits the page and passes the result to the renderer. The [example](../../examples/mini)
uses a plain object. TypeScript infers the page result from the renderer.

```ts
import { createApp, escapeHtml } from "@farm.js/mini";

const app = createApp({
  renderer: {
    renderToString(post: { heading: string }) {
      return `<article><h1>${escapeHtml(post.heading)}</h1></article>`;
    },
  },
});
```

**Only use trusted renderer code.** Mini escapes metadata and plain text. It inserts
`renderToString` output verbatim. If present, `renderToStringWithHead` supplies both
`{ html, head }` in one call. Sanitize untrusted HTML before returning it. `escapeHtml`
covers text and quoted HTML attributes. URLs, scripts and styles need their own policies.
NUL and unpaired surrogates are rejected. Page and renderer exceptions propagate.

## Choose a document writer

The entry point selects the writer. Pages and renderer config stay the same. JavaScript
runs the page, validates the fields and creates the Web `Response` for `renderPage`. Each native writer
escapes text and assembles the complete UTF-8 document in one synchronous Node addon call.

| Import                                  | Local workspace build                     | Writer     |
| --------------------------------------- | ----------------------------------------- | ---------- |
| `@farm.js/mini` or `@farm.js/mini/rust` | `pnpm --filter @farm.js/mini build:rust`  | Rust       |
| `@farm.js/mini/blood`                   | `pnpm --filter @farm.js/mini build:blood` | Blood      |
| `@farm.js/mini/js`                      | `pnpm --filter @farm.js/mini build`       | JavaScript |

The ordinary workspace build compiles only TypeScript. Native builds also compile the
TypeScript entry points. No install or request compiles or downloads an addon. A missing
or incompatible native writer throws `MiniError` with code `WRITER_UNAVAILABLE` at app
creation. A failed native render rejects the request. To run without native code, use
the JavaScript entry explicitly.

For Blood, use Blood 0.0.27, Clang, Node headers and a built
[blood-js checkout](https://github.com/farming-labs/blood-js/tree/1fae54d7f9dd802e0bfeb48187f1a1c811f61f8f).
Put `blood` on PATH and set `BLOOD_JS` to that checkout. Fetch the locked HTML library once.

```sh
(cd packages/farm-mini/native && blood pkg fetch && blood check && blood lint && blood test)
pnpm --filter @farm.js/mini build:blood
```

A local pack contains the ESM files, types, Blood source and any built addons in `dist`.
Build for the target host before packing. The native files are named by writer, OS and
architecture. For a JS-only pack, start with a fresh output directory. This experiment
has no binary distribution or cross-platform installation mechanism.

## Check the boundary

For the optional benchmark, use Node with `process.threadCpuUsage()` (tested on
Node 24.21). The package itself supports Node 22.13 and newer.

```sh
pnpm --filter @farm.js/mini type-check
pnpm --filter @farm.js/mini test
(cd packages/farm-mini/native/rust && cargo fmt --all --check && cargo clippy --all-targets -- -D warnings && cargo test --locked)
pnpm --filter @farm.js/mini test:native
# With the workspace core, React and Preact adapters built
pnpm --filter @farm.js/mini test:renderers
NODE_ENV=production pnpm --filter @farm.js/mini bench
NODE_ENV=production pnpm --filter @farm.js/mini bench --compare
```

The portable tests compile a separate TypeScript consumer against a packed tarball
and run it with native addons disabled. The native suite builds both writers in release
mode, tests their packed entries and checks byte equality against JavaScript. The
renderer suite checks real Farm.js descriptors separately from the standalone libraries.
