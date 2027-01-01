# @farm.js/mini

**Serve public docs and blog posts on Node.js with one page module per URL.**

This Farm.js experiment has no runtime dependencies, Markdown parser, client script,
hydration or streaming. It leaves `@farm.js/core` unchanged. It is in beta, so the API can
change in any release.

```sh
npm install @farm.js/mini@beta
```

## Serve public docs on Node.js

Use Node 22.13 or newer. To try the example, install the workspace, then run from the
repository root

```sh
pnpm --filter @farm.js/mini build
pnpm --filter farm-mini-example serve
```

Open the printed URL. The [Node example](../../examples/mini/node.mjs) renders
`/docs/start` once and serves `/live` separately with React on each request.
Neither path loads a native addon. Stop with Ctrl+C.

```ts
import { createServer } from "node:http";
import { createHandler } from "@farm.js/mini/node";
import * as start from "./src/app/docs/start/page";

const docs = await createHandler({
  metadata: { url: "https://example.org" },
  pages: { "/docs/start": start },
});

createServer(docs).listen(3000, "127.0.0.1");
```

```ts
// src/app/docs/start/page.ts
export const metadata = { title: "Start a blog", description: "Run the dev server." };
export const markdown = "# Start a blog\n\nRun `pnpm dev`.";
export default function Page() {
  return "Run pnpm dev.";
}
```

### What search engines and agents get

Mini derives every URL below from the same page modules. The conventions match a
Farm.js app, so a site can move to the full framework later and keep its URLs.

| URL                                                   | Content                                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `/docs/start`                                         | HTML with the title, description, canonical URL, Open Graph tags and WebPage JSON-LD |
| `/docs/start.md`                                      | The `markdown` you export. `/docs/start` also returns it for `Accept: text/markdown` |
| `/docs/start.md?outline`                              | Its headings with their sizes. `?section=<id>` returns the text under one of them    |
| `/sitemap.xml`                                        | Every indexed page                                                                   |
| `/robots.txt`                                         | Allows every crawler and links the sitemap                                           |
| `/llms.txt`                                           | A linked index for AI agents. Each link goes to the Markdown when a page has it      |
| `/llms-full.txt`                                      | Every Markdown page in one file                                                      |
| `/mcp`                                                | A read-only MCP server with `list_pages`, `search_pages` and `read_page`             |
| `/mcp/server-card` and `/.well-known/ai-catalog.json` | Lead an agent from your origin to the MCP server. So does `/.well-known/ard.json`    |

`farm agent check https://example.org --path /docs/start` from `@farm.js/cli` tests
them on a running site.

An agent can ask the MCP server a question. `search_pages` takes keywords or a sentence such
as "How do I deploy?" and ranks pages by the words they share with it. A rare word counts for
more, and words such as "how" and "the" count only when the query has nothing else. The first
ten results have an excerpt, unless only the title, description or path matches. They have a
`section` too, unless the whole page is about the query.
`read_page` takes that section, or `outline: true` for the headings with their sizes, so an
agent can read one part of a long page. Mini builds the search index on the first search and
after an edit reads only the changed page again. It knows words, not their meaning: "cancel"
does not find "stop".

A section's id is the one GitHub gives the heading. If your site makes its own, such as
`what-s-new` for "What's new", Mini finds that section too.

Each page controls its own entry.

- **`markdown`** is served verbatim, so include only text you want to publish. The
  alternate for `/` is `/index.md`. To keep an existing URL, export
  `markdown = { path: "/files/start.md", content }`. The HTML head and the HTTP `Link`
  header advertise it. Without `markdown` a page stays out of `/llms-full.txt` and MCP.
- **`metadata.lastModified`** sets the sitemap's `lastmod` and the JSON-LD `dateModified`.
  Pass a Date or a string such as `"2026-12-31"`. Mini never guesses one.
- **`metadata.robots: { index: false }`** adds a noindex tag and keeps the page out of
  every list, its Markdown included. The HTML stays public.

### Describe the site once

`metadata` holds the site's `url` and the fields a Farm.js root layout exports, with the same
rules. Every page's own `metadata` goes over it.

```ts
import * as notFound from "./src/app/not-found";

const docs = await createHandler({
  metadata: {
    url: "https://example.org",
    title: { default: "Example docs", template: "%s | Example docs" },
    description: "Guides for Example.",
    openGraph: { siteName: "Example", images: "/og.png" },
    twitter: { card: "summary_large_image" },
    icons: "/favicon.ico",
  },
  pages: { "/docs/start": start },
  notFound,
  redirects: { "/docs/begin": "/docs/start" },
});
```

- **`url`** is your public HTTP(S) origin, without a path. Mini builds every URL from it, so
  never take it from a request. Only the site has one. A Farm.js app calls it `metadataBase`,
  and Mini accepts that name too, so a root layout's object works unchanged.
- **The other fields** are `title`, `description`, `keywords`, `author`, `authors`, `creator`,
  `publisher`, `robots`, `openGraph`, `twitter`, `alternates`, `icons`, `manifest`,
  `verification`, `jsonLd` and `other`. A wrong or unknown one is an error that names it.
- **Merging** replaces a field, except that `openGraph`, `twitter`, `alternates`, `icons`,
  `verification` and `other` merge one level deep and `jsonLd` adds up. A page can set
  `title: { absolute: "…" }` to skip the template. What you set on the site, such as
  `openGraph.title`, reaches every page that doesn't set its own.
- **Addresses** come from `pages`. Mini writes each page's canonical link and `og:url`, so
  leave both out of the site's metadata. `og:site_name` defaults to the site's title.
- **Files** such as `/og.png` and `/favicon.ico` are yours to serve. Mini has no image
  generation and, unlike the full framework, no player page for `openGraph.videos`.

The title and description also open `/llms.txt`, and `openGraph.siteName`, the title or the
host name names the site there, in JSON-LD and in MCP.

| Option                              | Default        | What it does                                                                              |
| ----------------------------------- | -------------- | ----------------------------------------------------------------------------------------- |
| `metadata`                          | Required       | The site's metadata. Only `url` is required                                               |
| `pages`                             | Required       | Page modules keyed by public path                                                         |
| `notFound`                          | A line of text | The page module behind every 404, with its own title. It gets a noindex tag               |
| `redirects`                         | None           | Sends each old path to a served one with a 301 and keeps the query                        |
| `llmsTxt`, `robotsTxt`              | Generated      | Serves your own text instead, unchanged                                                   |
| `mcp`                               | `true`         | `false` removes the MCP server, its card and catalogs and its generated `/llms.txt` entry |
| `renderer`, `root`, `lang`, `shell` |                | The same as for `createApp`                                                               |

Use explicit paths such as `/docs/getting-started` with ASCII letters, digits, dots,
underscores, hyphens or tildes in each segment. A page path can't end in `.md` or take
a URL from the first table. An invalid page, path, date or redirect rejects
`createHandler` before your server listens, with an error that names the page or option.

The handler answers GET and HEAD and ignores any other query. A trailing slash redirects
to the page. Each page and file has an ETag, and clients that accept Brotli or gzip get a
compressed copy from 1 KiB up. Mini compresses it once per encoding, when somebody first
asks, and keeps the copy in memory. Outlines, sections and MCP replies stay uncompressed.

With your own [shell](#use-your-own-html-shell), include `{{farm:headHtml}}` once inside
the head. Mini leaves out a meta tag that the shell already names. It does not look for a
second icon, canonical link, Markdown alternate or JSON-LD script, so keep each in one place.

The MCP server is public, stateless and has no rate limit. It speaks the 2026-07-28 revision,
which needs no handshake, and the four before it. It accepts bodies up to 64 KiB and refuses
requests from pages on another host. Handle authentication, limits,
live rendering and any other path in your host before you pass a request on.

Mini leaves out Markdown split by token budget, per-crawler policies, generated social
images, localized routes and a base path. Use the full [Farm.js SEO features](../../docs/src/app/docs/seo/page.md)
when you need those, route discovery or Markdown generated from HTML.

### Serve the docs from Cloudflare, Bun or Deno

The handler also answers Web Requests. `docs.fetch` gives the same pages, redirects, Markdown
and MCP server as the Node listener.

```ts
// worker.ts
import { createHandler } from "@farm.js/mini/node";
import { metadata, pages } from "./site";

const docs = await createHandler({ metadata, pages });
export default { fetch: docs.fetch };
```

Mini renders the pages when the Worker starts, so bundle their content and load nothing over
the network there. This was tested in `workerd` with the compatibility date `2026-12-01` and no
flags. An earlier date can need the `nodejs_compat` flag for `node:crypto` and `node:zlib`.

`docs.fetch` never compresses a body, because Cloudflare does. **Don't pass the listener to
`httpServerHandler` from `cloudflare:node`.** That bridge compresses an already compressed page
again, and browsers show garbage.

Bun and Deno run the Node example unchanged, and its listener compresses there too.
`Bun.serve({ fetch: docs.fetch })` and `Deno.serve(docs.fetch)` also work, as does any Node.js
function that receives a Web Request. Compress in front of those if the host doesn't. The
package's tests serve a site from Bun, Deno and a Worker. The oldest versions tested are Bun
1.4.4 and Deno 2.4.0. Runtimes without `node:crypto` and `node:zlib`, such as Vercel's
deprecated Edge runtime, can't load the handler. Use [the static export](#export-for-a-static-host)
there.

To add the docs to a Worker that serves other pages, send Mini only its own paths. Leave out any
file below that the site already has. `revalidatePath` reaches one running copy of the Worker, so
deploy again to change a page.

```ts
const files = new Set([
  "/llms.txt",
  "/llms-full.txt",
  "/robots.txt",
  "/sitemap.xml",
  "/.well-known/ai-catalog.json",
  "/.well-known/ard.json",
]);

export default {
  fetch(request: Request, env: Env) {
    const { pathname } = new URL(request.url);
    return files.has(pathname) || /^\/(?:docs|mcp)(?:\/|$)/.test(pathname)
      ? docs.fetch(request)
      : env.ASSETS.fetch(request);
  },
};
```

### Export for a static host

`renderFiles` takes the same page options and returns file names with their bytes.

```ts
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { renderFiles } from "@farm.js/mini/node";

const files = await renderFiles({ metadata, pages, notFound });
for (const [name, body] of files) {
  const file = join("out", name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, body);
}
```

`/docs/start` becomes `docs/start.html` and `notFound` becomes `404.html`. Your host maps
the clean URLs, compresses the files and owns redirects. The export leaves out MCP,
because nothing would answer there. Readers get each Markdown file whole, from its own URL.
Run `pnpm --filter farm-mini-example export:files` to write the [example](../../examples/mini/export-files.mjs).

### Refresh one guide

After saving a content change, call the handler from trusted server code. If the
page reads current data when it renders, call `await docs.revalidatePath("/docs/start")`.
For a page with new static exports, pass the updated module as well.

```ts
await docs.revalidatePath("/docs/start", {
  metadata: { title: "Start a blog", description: "Preview the production build." },
  markdown: "# Start a blog\n\nRun `pnpm build`.",
  default: () => "Run pnpm build.",
});
```

Mini renders that page once. The HTML, Markdown and generated discovery files
change together. Removing or moving the alternate retires its old URL. A failed
refresh rejects and leaves the previous responses and page module in place.
Edits to the same path run in order. A successful replacement becomes the source
for the next refresh.

Use a registered HTML path. The call affects one handler in one Node process.
The host owns refresh triggers and any other caches. Refresh dependent pages such
as a guide listing separately. Recreate the handler when routes, redirects, the
not-found page, shared HTML, asset URLs or other options change.

## Run a page

To render a single page on demand, use `createApp()` from `@farm.js/mini`.
Run `pnpm --filter farm-mini-example start` to print one document.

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
or `generateMetadata(props)`. The host owns route params, data loading, cache policy and
status changes.

A page gets a tag for each metadata field it sets. To share fields between pages, give
`createApp` the [site's `metadata`](#describe-the-site-once). Mini writes those tags once, and
every page then gets the full set. A live page has no fixed address, so it gets a canonical
link only if it sets `alternates.canonical`, and a relative URL needs the site's `url`.

## Write a file or send HTML directly

Use `renderDocument` when your host accepts a string or UTF-8 bytes. It runs the same
page, metadata, validation and escaping as `renderPage`. Each call renders the page
again. Use `renderPage` when the host expects a Web `Response`.

On Node.js, import `createApp` from `@farm.js/mini/node`. It returns a UTF-8
`Buffer` from `renderDocument` without a native addon. Pass it straight to
`res.end` or `writeFile`. Its `length` is the HTTP content length in bytes.
With a custom shell, Mini encodes the fixed HTML once when you create the app.
It writes the article directly into a fresh document buffer. When the article
needs more space, it keeps the encoded prefix and finishes the remaining text
in a larger buffer. Every call still runs the page and renderer with fresh props.
Mini rejects NUL and unpaired surrogates before returning HTML. A literal
replacement character (`U+FFFD`) is valid. The public `createHandler` uses the
same writer at startup and on `revalidatePath`.

```ts
import { writeFile } from "node:fs/promises";
import { createApp } from "@farm.js/mini/node";
import * as guide from "./src/app/guide/page";

const app = createApp();
await writeFile("guide.html", await app.renderDocument(guide));
```

For HTTP, finish rendering before sending headers so the host can handle errors.
Set `Content-Type` to `text/html; charset=utf-8`. See the [live React route](../../examples/mini/node.mjs).
Use `@farm.js/mini` if the host needs an HTML string.

### Use your own HTML shell

If your build already generates the document around an article, pass that HTML as
`shell`. Mini prepares it once when you create the app. Reuse the app across pages.
Write each result directly to its file. Recreate the app when the shell changes.

```ts
const app = createApp({
  shell: `<!doctype html><html lang="{{farm:lang}}">
    <head>
      <meta charset="utf-8">
      <title>{{farm:title}} · Guides</title>
      <meta property="og:title" content="{{farm:title}}">
      <meta name="description" content="{{farm:description}}">
      {{farm:headHtml}}
    </head>
    <body><main>{{farm:bodyHtml}}</main></body>
  </html>`,
});
await writeFile("guide.html", await app.renderDocument(guide));
```

Both output methods use the shell exactly as supplied. Mini adds no surrounding tags.

- Include `{{farm:bodyHtml}}` once. It receives escaped page text or trusted renderer HTML.
- Place `{{farm:headHtml}}` at most once, before the body. The site's `metadata`, a page that
  sets more than a title and description, and renderers with `renderToStringWithHead` require
  this slot. Otherwise it expands to an empty string.
- Repeat `{{farm:lang}}`, `{{farm:title}}` and `{{farm:description}}` as needed.
  Provide a description when the shell uses it. These fields use decimal HTML
  references for `&`, `<`, `>` and both quotes.

Use only app-owned HTML for `shell`. Put metadata in text or quoted, non-executable
attributes. Keep it out of scripts, styles, URLs and event handlers. Mini checks slot
names and counts, but does no HTML parsing or sanitization. The prefix `{{farm:`
is reserved. Slot-like text in page content stays literal.

### Optional Rust listener

For the earlier listener experiment, build the two native modules with Rust 1.88 or newer.

```sh
pnpm --filter farm-mini-example build:server
pnpm --filter farm-mini-example serve:native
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
uses the Rust writer. The [server](../../examples/mini/server/src/main.rs) accepts the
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
Use `pnpm --filter farm-mini-example test:static` to test both standalone release binaries.

## Use a renderer

Use the same `renderer` setting as a Farm.js app if the adapter is already installed.

```ts
// farm.config.ts
import { defineConfig } from "@farm.js/mini";
import { preact } from "@farm.js/preact";

export default defineConfig({ renderer: preact() });
```

Pass that default export to `createApp(config)`. For React, use `react()` from
`@farm.js/react`. Mini resolves the descriptor's `server` entry from `root` (default
`process.cwd()`) with Node's `createRequire`. Only synchronous module loading is supported.
For a renderer that needs `appSetup`, pass an initialized server module directly.

A standalone app can use the UI library it already has. Pick one of these configs.

```ts
import { defineConfig } from "@farm.js/mini";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

export default defineConfig({ renderer: { createElement, renderToString: renderToStaticMarkup } });
```

```ts
import { defineConfig } from "@farm.js/mini";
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

The Node handler always uses JavaScript. For individual pages the entry point selects
the writer. Pages and renderer config stay the same. JavaScript runs the page, validates
the fields and creates the Web `Response` for `renderPage`. For a custom shell, it escapes
each metadata value once. Each native writer escapes plain body text and assembles the
UTF-8 output in one synchronous addon call.

| Import                | Local workspace build                     | `renderDocument` output |
| --------------------- | ----------------------------------------- | ----------------------- |
| `@farm.js/mini`       | `pnpm --filter @farm.js/mini build`       | `string`                |
| `@farm.js/mini/node`  | `pnpm --filter @farm.js/mini build`       | `Buffer`                |
| `@farm.js/mini/rust`  | `pnpm --filter @farm.js/mini build:rust`  | `Uint8Array`            |
| `@farm.js/mini/blood` | `pnpm --filter @farm.js/mini build:blood` | `Uint8Array`            |

The ordinary workspace build compiles only TypeScript. Native builds also compile the
TypeScript entry points. No install or request compiles or downloads an addon. A missing
or incompatible native writer throws `MiniError` with code `WRITER_UNAVAILABLE` at app
creation. A failed native render rejects the request. `@farm.js/mini` and
`@farm.js/mini/node` never load native code.

For Blood, use Blood 0.0.27, Clang, Node headers and a built
[blood-js checkout](https://github.com/farming-labs/blood-js/tree/1fae54d7f9dd802e0bfeb48187f1a1c811f61f8f).
Put `blood` on PATH and set `BLOOD_JS` to that checkout. Fetch the locked HTML library once.

```sh
(cd packages/farm-mini/native && blood pkg fetch && blood check && blood lint && blood test)
pnpm --filter @farm.js/mini build:blood
```

A local pack contains the ESM files, types, Blood source and any built addons in `dist`.
Build for the target host before packing. The native files are named by writer, OS and
architecture. A plain `build` clears `dist`, addons included, so run it last for a JS-only
pack. The npm package has no addons, so the two native entry points need a local build.

## Check the boundary

For the optional benchmark, use Node with `process.threadCpuUsage()` (tested on
Node 24.21). The package itself supports Node 22.13 and newer.

After `pnpm --filter @farm.js/mini build`, run the two JavaScript writers without
native dependencies. This checks byte parity first, then compares Web responses
and direct UTF-8 output. The shared shell case uses a fixed list of navigation
links and a prepared article. It measures the writer only, excluding React and HTTP.

```sh
NODE_ENV=production node --no-addons packages/farm-mini/bench.mjs --node --compare
```

For live React rendering, build Core once and run `--react`. This uses the
same React DOM component on every call. A handwritten shell, the Core template
helper and Mini must produce identical UTF-8 documents. The benchmark checks
the render count and reports median and p95 batch averages with a second run
of each case interleaved to show noise. It excludes routing and HTTP.

```sh
pnpm --filter @farm.js/core build
NODE_ENV=production node --no-addons packages/farm-mini/bench.mjs --react
```

To compare whole servers, routing and HTTP included, run
[`benchmarks/mini-ssr`](../../benchmarks/mini-ssr/README.md). It renders one page in Mini,
Hono, SvelteKit, Astro, TanStack Start, Nuxt, Next.js and Farm.js.

For the complete package and optional native checks, run

```sh
pnpm --filter @farm.js/core build
pnpm --filter @farm.js/mini type-check
pnpm --filter @farm.js/mini test
pnpm --filter farm-mini-example test:node
(cd packages/farm-mini/native/rust && cargo fmt --all --check && cargo clippy --all-targets -- -D warnings && cargo test --locked)
pnpm --filter @farm.js/mini test:native
# With the workspace React and Preact adapters built
pnpm --filter @farm.js/mini test:renderers
NODE_ENV=production pnpm --filter @farm.js/mini bench
NODE_ENV=production pnpm --filter @farm.js/mini bench --compare
```

The portable tests compile a separate TypeScript consumer against a packed tarball
and run it with native addons disabled. They also compare each page's head with the one
`@farm.js/core` writes for the same metadata. The native suite builds both writers in release
mode, tests their packed entries and checks byte equality against JavaScript. The
renderer suite checks real Farm.js descriptors separately from the standalone libraries.
