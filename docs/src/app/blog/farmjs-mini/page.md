---
title: "Farm.js Mini. Lightweight SSR, the fastest."
description: "A 48 KB server renderer for docs, blogs, and live pages. One file per page gives you the HTML, Markdown, sitemap, llms.txt, and MCP server, with no app build."
---

export const dynamic = "force-static";

# Farm.js Mini. Lightweight SSR, the fastest.

KinfeMichael Tariku · Jan 2027

You have a docs page. It has no buttons and no state. To serve it, you install a few hundred megabytes, wait for a build, and send a hydration script to a page with nothing to hydrate.

The part you needed is small: call a function, get HTML, send it.

**Farm.js Mini is that part. You write one file per page, and one handler serves it to people, search engines, and agents, with less CPU than any framework I tested.**

<span id="the-short-version" className="blog-heading-anchor" />

## The short version

- **Fast.** Next.js used 25× the CPU to render the same page. Hono, the runner-up, used 1.7×.
- **Small.** 48 KB packed, no dependencies, and no JavaScript in the browser.
- **No app build.** Run `node server.ts`.
- **Runs on more than Node.js.** The same handler works on Cloudflare Workers, Deno, and Bun.
- **One file per page.** The sitemap, `llms.txt`, Markdown for agents, and a read-only MCP server all come from it.
- **Metadata like the full framework.** One object holds the title template, Open Graph, Twitter cards, icons, and JSON-LD.
- **Your HTML.** Bring a Markdown parser, React, Preact, or a plain string.
- **Static by design.** React `onClick` and `useState` don't run in the browser. Add your own script for small things, or use Farm.js for an app.

<span id="measured-not-claimed" className="blog-heading-anchor" />

## Measured, not claimed

I rendered one page in eight frameworks: the same heading, 120-item list, and CSS, written the way each framework writes it. Each one ran its own production build and rendered the page again for every request.

| Server               | vs. Mini | CPU per request |
| -------------------- | -------: | --------------: |
| **Mini with React**  |   **1×** |      **161 µs** |
| **Mini with Preact** |   **1×** |      **172 µs** |
| Hono JSX             |     1.7× |          254 µs |
| SvelteKit            |     2.1× |          340 µs |
| Farm.js 0.2          |     2.3× |          375 µs |
| Astro                |     2.6× |          419 µs |
| TanStack Start       |     4.4× |          664 µs |
| Nuxt                 |     5.2× |          909 µs |
| Next.js              |      25× |        3,771 µs |

Less is better. This is the CPU time the server spent on one request, the median of 33 rounds of 500 requests, with the order rotated each round. The harness checked every response, so a cached or broken page would have stopped the run. A second copy of Mini came out about 5% behind the first, so call a gap that small a tie.

Two things explain the gaps:

- **Some of it is work Mini doesn't do.** Next.js, Nuxt, TanStack Start, SvelteKit, and Farm.js also send the scripts and data that make a page interactive. If your page needs that, the time is well spent. Hono and Astro send plain HTML here, like Mini does, so they're the closer comparison.
- **Mini adds almost nothing of its own.** I also wrote the server by hand, with `node:http`, React DOM, and no framework. It tied with Mini. The page files, the metadata, and the checks cost about nothing, so what's left is Node.js and React.

It installs less than most of them, too. Mini's `node_modules` is 21 MB, with React, Preact, and the esbuild that compiles the JSX. SvelteKit's is 44 MB, Nuxt's 173 MB, and Next.js's 333 MB. Hono's is the smallest at 12 MB, because it has its own JSX and doesn't need React.

The laptop was busy, an M1 with a load average between 21 and 40. That's why I measured CPU time and not requests per second. The ratios hold up: three earlier runs put Hono between 1.5× and 1.7×, and Next.js between 21× and 24×. The microseconds won't match your machine. [The harness](https://github.com/farming-labs/farm.js/tree/main/benchmarks/mini-ssr) pins every version and keeps every sample:

```bash
pnpm --filter @farm.js/mini build
node benchmarks/mini-ssr/run.mjs
```

<span id="one-file-is-the-page" className="blog-heading-anchor" />

## One file is the page

Here is a whole guide:

```ts
// src/app/docs/start/page.ts
export const metadata = {
  title: "Start a blog",
  description: "Create the app, then run it on your machine.",
  lastModified: "2027-01-01",
};

export const markdown = `# Start a blog

You need Node.js 22.13 or newer.

## Create it

    pnpm create @farm.js/app my-blog

## Run it

    cd my-blog
    pnpm dev
`;

export default () => markdown;
```

And here is the server:

```ts
// server.ts
import { createServer } from "node:http";
import { createHandler } from "@farm.js/mini/node";
import { marked } from "marked";
import * as start from "./src/app/docs/start/page.ts";

const docs = await createHandler({
  metadata: {
    url: "https://docs.example.com",
    title: { default: "Example docs", template: "%s · Example docs" },
    openGraph: { images: "https://cdn.example.com/docs.png" },
    twitter: { card: "summary_large_image" },
  },
  renderer: { renderToString: (source: string) => marked.parse(source) },
  pages: { "/docs/start": start },
});

createServer(docs).listen(3000);
```

That's the site. Run it with `node server.ts`. Node 22.18 and newer strip the types themselves, so there is nothing to build.

The default export returns whatever your renderer takes. Here that's Markdown, and `marked` turns it into HTML. Mini doesn't parse Markdown, so you pick the parser.

`createHandler` renders every page before the server starts. After that, a request is a lookup in memory.

`metadata` describes the whole site. `url` is its address. The rest are the fields a Farm.js app exports from its root layout: a title template, Open Graph, Twitter cards, icons, robots, verification, JSON-LD. Each page's own fields go over it. Here is part of the head `/docs/start` gets:

```html
<title>Start a blog · Example docs</title>
<meta name="description" content="Create the app, then run it on your machine." />
<meta property="og:title" content="Start a blog · Example docs" />
<link rel="canonical" href="https://docs.example.com/docs/start" />
<meta property="og:url" content="https://docs.example.com/docs/start" />
<meta property="og:image" content="https://cdn.example.com/docs.png" />
<meta name="twitter:card" content="summary_large_image" />
```

If your docs are already a folder of Markdown, you don't need a file per page on top. A page is a plain object, so a loop can make them:

```ts
// pages.ts
import { readdir, readFile } from "node:fs/promises";
import type { PublicPage } from "@farm.js/mini/node";

export const pages: Record<string, PublicPage> = {};
for (const file of await readdir("content")) {
  const markdown = await readFile(`content/${file}`, "utf8");
  const title = markdown.match(/^# (.+)/m)?.[1] ?? file;
  pages[`/docs/${file.replace(".md", "")}`] = {
    metadata: { title },
    markdown,
    default: () => markdown,
  };
}
```

<span id="what-each-reader-gets" className="blog-heading-anchor" />

## What each reader gets

Serving the HTML is the easy part. Then comes the rest: a sitemap, `llms.txt`, a Markdown copy of each page for agents, an MCP server so they can search. Each one needs the list of your pages. Count the router, and that list lives in five places.

Mini keeps it in one and works out the rest:

| Who asks       | What they open                | What they get                                                          |
| -------------- | ----------------------------- | ---------------------------------------------------------------------- |
| People         | `/docs/start`                 | HTML with a title, description, canonical URL, Open Graph, and JSON-LD |
| Search engines | `/sitemap.xml`, `/robots.txt` | The pages to index, with the dates you gave them                       |
| Agents         | `/docs/start.md`              | Your Markdown, unchanged                                               |
| Agents         | `/llms.txt`, `/llms-full.txt` | A linked index, or every page in one file                              |
| MCP clients    | `/mcp`                        | `list_pages`, `search_pages`, and `read_page`                          |

The Markdown also answers at the page's own URL, for agents that ask for it:

```bash
curl -H "Accept: text/markdown" localhost:3000/docs/start
```

When a page is long, an agent can ask for the outline and then read one section:

```bash
curl "localhost:3000/docs/start.md?outline"
```

```text
# Outline of /docs/start.md

About 36 tokens in total. Request one section with `?section=<id>`.

- [Start a blog](/docs/start.md?section=start-a-blog) ~35 tokens
  - [Create it](/docs/start.md?section=create-it) ~13 tokens
  - [Run it](/docs/start.md?section=run-it) ~10 tokens
```

And because the site is also an MCP server, your readers can add your docs to their own agent:

```json
{
  "mcpServers": {
    "docs": { "url": "https://docs.example.com/mcp" }
  }
}
```

You didn't write any of those lists, so there is nothing to keep in step. Add a page and it's in all of them. Set its `metadata.robots` to `{ index: false }` and it leaves all of them, while the HTML stays up.

I ran Farm.js's own `farm agent check` on that one-page site. It passed 13 checks and failed none. It did warn me that the page has only 115 characters of text. Fair.

<span id="bring-your-own-html" className="blog-heading-anchor" />

## Bring your own HTML

For React, pass the two functions Mini needs:

```ts
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const renderer = { createElement, renderToString: renderToStaticMarkup };
```

Your component runs on the server and arrives as HTML. Mini adds no script to the page. For JSX or TSX, run the server with `tsx` or compile the files to JavaScript first.

To own the document around it, pass a shell. Mini fills the slots and leaves the rest as you wrote it:

```ts
const shell = `<!doctype html>
<html lang="{{farm:lang}}">
  <head>
    <meta charset="utf-8">
    <title>{{farm:title}}</title>
    <style>body { max-width: 40rem; margin: auto }</style>
    {{farm:headHtml}}
  </head>
  <body><main>{{farm:bodyHtml}}</main></body>
</html>`;
```

Some pages have to render on every request. `createApp` takes the same metadata, renderer, and shell, and the same kind of file, and gives you the document to send:

```ts
import { createApp } from "@farm.js/mini/node";
import * as status from "./pages/status.ts";

const app = createApp({ metadata, renderer, shell });
const html = await app.renderDocument(status, { region: "iad1" });
```

<span id="run-it-on-cloudflare-deno-or-bun" className="blog-heading-anchor" />

## Run it on Cloudflare, Deno, or Bun

The handler also answers Web Requests, so Mini isn't tied to Node.js. Here is the same site as a Cloudflare Worker:

```ts
// worker.ts
import { createHandler } from "@farm.js/mini/node";
import { marked } from "marked";
import * as start from "./src/app/docs/start/page.ts";

const docs = await createHandler({
  metadata: { url: "https://docs.example.com", title: "Example docs" },
  renderer: { renderToString: (source: string) => marked.parse(source) },
  pages: { "/docs/start": start },
});

export default { fetch: docs.fetch };
```

Wrangler bundles all of this, the Markdown parser included, to under 60 KB gzipped.

On Deno or Bun, only the last line changes:

```ts
Deno.serve(docs.fetch); // Deno
Bun.serve({ fetch: docs.fetch }); // Bun
```

All of them serve the same HTML, Markdown, sitemap, `llms.txt`, and MCP server. Deno and Bun also run the `server.ts` from earlier as it is:

```bash
deno run --allow-net server.ts
bun server.ts
```

Before you pick one:

- **Compression.** `docs.fetch` leaves it to the host, and Cloudflare does it for you. On Deno and Bun, `server.ts` compresses pages itself.
- **Edits on Cloudflare.** `revalidatePath`, below, reaches one running copy of a Worker. Deploy again to change a page everywhere.
- **Other hosts.** Any Node.js function that receives a Web Request can call `docs.fetch`. A runtime without `node:crypto` and `node:zlib` can't, so give it the static files instead.

<span id="refresh-a-page-or-export-the-site" className="blog-heading-anchor" />

## Refresh a page, or export the site

Fixed a typo? Hand the new version of the page to the running handler:

```ts
await docs.revalidatePath("/docs/start", updatedPage);
```

Mini renders it, then swaps the HTML, the Markdown, and its entry in every list together. If the new version fails to render, readers keep the old one.

If you'd rather use a static host, `renderFiles` takes the same options and returns the files to write:

```ts
import { renderFiles } from "@farm.js/mini/node";

const files = await renderFiles(options);
// docs/start.html, docs/start.md, robots.txt, sitemap.xml, llms.txt, llms-full.txt
```

<span id="a-mistake-names-its-page" className="blog-heading-anchor" />

## A mistake names its page

Give one page out of fifty the date `2027-02-30`, and the error says which one:

```text
MiniError: Set `metadata.lastModified` to a Date or an ISO 8601 date such as 2026-12-31. Check "/docs/deploy".
```

Misspell a field in your metadata, and it says which one too:

```text
MiniError: Correct or remove unknown fields: `metadata.openGraph.image_url`.
```

Both stop `createHandler` before the server listens. A broken page stops the deploy, not the reader.

<span id="when-you-need-the-full-framework" className="blog-heading-anchor" />

## When you need the full framework

From `0.1.0-beta.1`, `pages: "./src/app"` picks up [public file routes](/docs/server-rendering#standalone-html-responses-local-experiment) on Node.js. A file at `users/[id]/page.tsx` can read `params.id` on each request. For hydration, server functions or auth, use [Farm.js](/docs/getting-started).

You can move later and keep your URLs. A Farm.js page also exports `metadata` and a default component, its Markdown goes in a `page.md` beside it, and Farm.js serves the same `/docs/start.md`, `/llms.txt`, `/sitemap.xml`, and `/mcp`.

<span id="try-it" className="blog-heading-anchor" />

## Try it

The Farm.js repository includes a working docs site. Try it with the local Mini package.

```bash
git clone https://github.com/farming-labs/farm.js && cd farm.js
pnpm install
pnpm --filter farm-mini-example dev
```

Edit a command in `examples/mini/src/app/docs/start/page.tsx`. Refresh `/docs/start` and `/docs/start.md` to see the change in both. The [example](https://github.com/farming-labs/farm.js/tree/main/examples/mini) also has a JSX home page, a live React page, redirects, a 404 page and a static export. The [README](https://github.com/farming-labs/farm.js/tree/main/packages/farm-mini#readme) covers every option.

The list of your pages lives in one place now. You can delete the other four.
