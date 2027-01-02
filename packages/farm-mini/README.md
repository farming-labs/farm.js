# @farm.js/mini

**Serve docs and blog posts, with one file per page.**

> [!WARNING]
> Mini is experimental. Its API can change before `1.0`, so pin the version you install.

## Install

To try file routing before it ships, use the workspace package. Run `pnpm install` and
`pnpm --filter farm-mini-example dev` from the Farm.js repository. The example includes
both JSX and TSX pages.

For the published beta, use these commands.

```sh
npm install @farm.js/mini@beta
npm pkg set type=module
```

The second command makes Node.js treat your files as ES modules. Mini needs Node.js 22.13 or newer
and has no dependencies. It also runs on [Cloudflare, Bun and Deno](#serve-the-docs-from-cloudflare-bun-or-deno).

The following examples use the workspace build. Write a page. Its directory gives it
the URL `/docs/start`.

```ts
// src/app/docs/start/page.ts
export const metadata = { title: "Start a blog", description: "Run the dev server." };
export const markdown = "# Start a blog\n\nRun `pnpm dev`.";
export default () => "Run pnpm dev.";
```

Serve it.

```ts
// server.ts
import { createServer } from "node:http";
import { createHandler } from "@farm.js/mini/node";

const docs = await createHandler({
  metadata: { url: "https://example.org" },
  pages: "./src/app",
});

createServer(docs).listen(3000);
```

Run `node server.ts` and open `http://localhost:3000/docs/start`. Node.js 22.18 and newer strip the
types themselves. On earlier supported releases run `node --experimental-strip-types server.ts`.

This page returns text, and Mini escapes it. To return Markdown, React or Preact, add a
[renderer](#use-a-renderer).

## Use JSX or TSX

For React, install `react` and `react-dom` and add `tsx` as a dev dependency.
Replace the text page above with `page.tsx` or `page.jsx`. Keep one page per URL.

```tsx
// src/app/docs/start/page.tsx
import * as React from "react";

export const metadata = { title: "Start a blog" };

export default function Page() {
  return <h1>{metadata.title}</h1>;
}
```

```ts
// server.ts
import { createServer } from "node:http";
import { createHandler } from "@farm.js/mini/node";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

const docs = await createHandler({
  metadata: { url: "https://example.org" },
  pages: "./src/app",
  renderer: { createElement, renderToString },
});

createServer(docs).listen(3000);
```

Run `npx tsx watch --include "src/app/**/*" server.ts`. With `"jsx": "react-jsx"` in
`tsconfig.json` you can omit the React import in the page. For production you can
compile to `.js` and point `pages` at the output directory. The
[example](https://github.com/farming-labs/farm.js/tree/main/examples/mini) runs both ways.

### File routes

| Inside the public directory | Result                                             |
| --------------------------- | -------------------------------------------------- |
| `page.jsx`                  | `/`                                                |
| `docs/start/page.tsx`       | `/docs/start`                                      |
| `users/[id]/page.tsx`       | `/users/ada` gives `params.id` the value `"ada"`   |
| `posts/[...slug]/page.jsx`  | `/posts/a/b` gives `params.slug` the value `"a/b"` |
| `help/[[...topic]]/page.ts` | `/help` gives `params.topic` the value `""`        |
| `(guides)/install/page.ts`  | `/install`                                         |
| `not-found.tsx`             | The site's 404 and the exported `404.html`         |

`createHandler` and `renderFiles` scan the directory once at setup. A relative path starts at
`root` (the working directory by default). Use `new URL("./src/app/", import.meta.url)`
to resolve it next to your server file. Mini imports `.js`, `.ts`, `.jsx`, `.tsx`, `.mjs`
and `.mts` modules using the host's loader. It skips hidden folders, folders starting
with `_`, `node_modules` and symlinks inside the directory. Restart after adding or
removing files. Don't supply both `notFound` and a root `not-found` file.

**Every discovered page is public.** Keep private pages outside this directory.
To select the exact pages or bundle them for a Worker, import the modules yourself
and pass a map such as `pages: { "/docs/start": start }`. A map loads no scanner.

### Dynamic routes

Add a page at `src/app/users/[id]/page.tsx`. Visit `/users/ada` and the heading reads
“User ada”. Change the URL to `/users/grace` to see a different user.

```tsx
import type { PageProps } from "@farm.js/mini/node";

type Props = PageProps<"/users/[id]">;

export function generateMetadata({ params }: Props) {
  return { title: `User ${params.id}` };
}

export default function User({ params }: Props) {
  return <h1>User {params.id}</h1>;
}
```

The same pattern works in a map, `pages: { "/users/[id]": user }`. Mini infers the
parameter names from the keys of inline maps. Fixed pages win over single parameters,
then required and optional catch-alls. A catch-all joins the decoded segments with
`/`. An optional catch-all also matches its parent. Mini rejects malformed escapes
and encoded path separators.

Mini loads the matcher only for parameterized routes. It renders the matched page on
each GET or HEAD, with the same props for `generateMetadata` and the page. To do this
for a fixed URL, export `const dynamic = "force-dynamic"`. Responses use
`Cache-Control: private, no-store`. These pages can export a `markdown` string at the
default alternate URL. They never enter the running handler's sitemap, agent indexes,
MCP server or `revalidatePath` cache. A failed render returns 500 and the next request
tries again. Use `createApp` if your host needs to authorize a request or supply more props.

## Why Mini?

A docs page has no buttons and no state, but serving one often takes a framework, a build and a
hydration script. Then its sitemap, `llms.txt`, Markdown copy and MCP server each need the list of
your pages. Mini renders the page files and writes all of those lists from them. The
[launch post](https://farmjs.dev/blog/farmjs-mini) measures it against seven frameworks.

## What it does not do

Mini has no layouts, Markdown parser, HTML sanitizer, hydration, streaming or authentication.
Every page you give `createHandler` is public. It also leaves out Markdown
split by token budget, per-crawler policies, generated social images, localized routes and a base
path.

When you need those or Markdown generated from HTML, use
[Farm.js](https://farmjs.dev/docs/seo). Your URLs stay the same.

## Serve public docs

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
import * as start from "./src/app/docs/start/page.ts";
import * as notFound from "./src/app/not-found.ts";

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
  and Mini accepts that name too, so you can pass a root layout's object.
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
| `pages`                             | Required       | A public directory path, a file URL or page modules keyed by public path                  |
| `notFound`                          | A line of text | The page module behind every 404, with its own title. It gets a noindex tag               |
| `redirects`                         | None           | Sends each old path to a served one with a 301 and keeps the query                        |
| `llmsTxt`, `robotsTxt`              | Generated      | Serves your own text instead, unchanged                                                   |
| `mcp`                               | `true`         | `false` removes the MCP server, its card and catalogs and its generated `/llms.txt` entry |
| `renderer`, `root`, `lang`, `shell` |                | The same as for `createApp`                                                               |

Use explicit paths such as `/docs/getting-started` with ASCII letters, digits, dots,
underscores, hyphens or tildes in each segment. A page path can't end in `.md` or take
a URL from the first table. An invalid fixed page, path, date or redirect rejects
`createHandler` before your server listens, with an error that names the page or option.
Redirects can point to an encoded parameter such as `/users/%E9%9B%AA`. Leave the query
and fragment out of the destination. Mini keeps the original request's query.

The handler answers GET and HEAD and ignores any other query. A trailing slash redirects
to the page. Each page and file has an ETag. For fixed pages and generated files, clients that accept Brotli or gzip get a
compressed copy from 1 KiB up. Mini compresses it once per encoding, when somebody first
asks, and keeps the copy in memory. Outlines, sections and MCP replies stay uncompressed.

With your own [shell](#use-your-own-html-shell), include `{{farm:headHtml}}` once inside
the head. Mini leaves out a meta tag that the shell already names. It does not look for a
second icon, canonical link, Markdown alternate or JSON-LD script, so keep each in one place.

The MCP server is public, stateless and has no rate limit. It speaks the 2026-07-28 revision,
which needs no handshake, and the four before it. It accepts bodies up to 64 KiB and refuses
requests from pages on another host. Handle authentication, limits and any other
path in your host before you pass a request on.

### Serve the docs from Cloudflare, Bun or Deno

The handler also answers Web Requests. `docs.fetch` gives the same pages, redirects, Markdown
and MCP server as the Node listener.

```ts
// worker.ts
import { createHandler } from "@farm.js/mini/node";
import { metadata, pages } from "./site.ts";

const docs = await createHandler({ metadata, pages });
export default { fetch: docs.fetch };
```

On a Worker, use a map of imported modules for `pages`. Bundle their content and load nothing over
the network there. This was tested in `workerd` with the compatibility date `2026-12-01` and no
flags. An earlier date can need the `nodejs_compat` flag for `node:crypto` and `node:zlib`.

`docs.fetch` never compresses a body, because Cloudflare does. **Don't pass the listener to
`httpServerHandler` from `cloudflare:node`.** That bridge compresses an already compressed page
again, and browsers show garbage.

Bun and Deno run the [`server.ts`](#install) above unchanged, and its listener compresses there too.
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
The [example](https://github.com/farming-labs/farm.js/blob/main/examples/mini/scripts/export-files.ts) has a complete export script.

For each parameterized page, tell `renderFiles` which files to write. For example,
add this export to the user page to write `users/ada.html` and add it to the sitemap.

```ts
export function generateStaticParams() {
  return [{ id: "ada" }];
}
```

Use strings for single segments and arrays such as `{ slug: ["a", "b"] }` for
catch-alls. Generated paths follow the same ASCII rules as fixed pages. Missing
generators, duplicate paths and paths that match a different page fail the export.
An empty array exports no instances. Mini omits fixed pages marked `force-dynamic`.
`createHandler` never calls the generator and still serves any matching URL.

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

Write a page as you would in a Farm.js app. With no renderer, its return value is text.

```ts
// pages/guide.ts
export const metadata = { title: "Pages & layouts", description: "A short guide." };

export default function Page() {
  return "Put <main> in your layout.";
}
```

With `createApp`, your host imports the page and decides when to serve it.

```ts
// server.ts
import { createApp } from "@farm.js/mini";
import * as guide from "./pages/guide.ts";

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
every page then gets the full set. A page rendered through `createApp` has no fixed address, so it gets a canonical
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
import * as guide from "./pages/guide.ts";

const app = createApp();
await writeFile("guide.html", await app.renderDocument(guide));
```

For HTTP, finish rendering before sending headers so the host can handle errors.
Set `Content-Type` to `text/html; charset=utf-8`.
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

## Use a renderer

A renderer turns what your page returns into HTML. `createHandler`, `renderFiles` and `createApp`
all take one. For Markdown, pass the parser you like.

```ts
import { marked } from "marked";

const renderer = { renderToString: (source: string) => marked.parse(source) };
```

For React, add `createElement`. Mini then lets React run the component and its hooks.

```ts
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const renderer = { createElement, renderToString: renderToStaticMarkup };
```

For Preact, do the same with its functions.

```ts
import { h } from "preact";
import { renderToStringAsync } from "preact-render-to-string";

const renderer = { createElement: h, renderToString: renderToStringAsync };
```

Node.js doesn't run JSX, so compile those files first. Without `createElement`, Mini awaits the page
and passes its result to `renderToString`. TypeScript infers what a page must return from there.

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

The router supplies the same props to every UI library. With `createElement`, Mini
asks the library to construct the component from the page and its props. Otherwise
Mini calls the page directly. The library's `renderToString` turns the result into HTML.
Your build compiles JSX or framework-specific files. Mini sends no hydration script.

A Farm.js adapter works too. Use the same `renderer` setting as in a Farm.js app.

```ts
import { createApp } from "@farm.js/mini";
import { preact } from "@farm.js/preact";

const app = createApp({ renderer: preact() });
```

Mini resolves the adapter's `server` entry from `root` (default `process.cwd()`) with Node's
`createRequire`. Only synchronous module loading is supported. For an adapter that needs `appSetup`,
pass an initialized server module directly.

**Only use trusted renderer code.** Mini escapes metadata and plain text. It inserts
`renderToString` output verbatim. If present, `renderToStringWithHead` supplies both
`{ html, head }` in one call. Sanitize untrusted HTML before returning it. `escapeHtml`
covers text and quoted HTML attributes. URLs, scripts and styles need their own policies.
NUL and unpaired surrogates are rejected. Page and renderer exceptions propagate
from `createApp`, setup and static export. A request-time failure in `createHandler`
is logged on the server and returns 500 without the error details.

## More

- The [example](https://github.com/farming-labs/farm.js/tree/main/examples/mini) is a docs site with a live React page, redirects, a 404 page
  and a static export.
- The [benchmark](https://github.com/farming-labs/farm.js/tree/main/benchmarks/mini-ssr) renders one page in Mini and seven frameworks.
- [Native writers](https://github.com/farming-labs/farm.js/tree/main/packages/farm-mini/native) in Rust and Blood assemble the document in an
  addon. They need a local build, so they stay in the repository.
- [Stability and Support](https://farmjs.dev/docs/stability) says what each Farm.js package promises.
