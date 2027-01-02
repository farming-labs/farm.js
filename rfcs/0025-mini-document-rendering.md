# Render a public document without an app build

Status: Experimental. `@farm.js/mini` publishes beta versions.

## Problem

A docs site or blog may already have a router, content and a server renderer. It needs to
return one HTML document without installing the Farm.js build pipeline or shipping a client.
The first prototype made callers translate pages into `createMini()({ title, body })` and
wire a native module by hand. Can we keep the page authoring model and let a host choose its
writer? Which writer pays for its cost once a renderer has produced HTML?

## Design

Keep `@farm.js/mini` separate from core. Keep `defineConfig` and use the shorter `createApp` factory for Mini.
The package root uses the JavaScript writer, so it works right after an install. The host may
choose a native writer through an explicit import.
An app exposes `renderPage(page, props?)`, returning a Web `Response`. Pass a page module
with a default function and `metadata` or `generateMetadata`. The host supplies any props.
Accept an installed renderer descriptor such as `preact()` on Node, or pass the buffered
subset of `FarmRendererServerModule` directly. Resolve the descriptor's server module
from the app root at startup. Never load client or Vite entries. When a renderer provides
`createElement`, it owns component execution. A custom serializer can accept a page's
return value instead. Only renderer output can provide trusted head and body markup.

Compare Rust and Blood as optional writers. Each gets the same validated strings in one
call, escapes text and writes the entire UTF-8 document. Never load an addon from the
package root or `@farm.js/mini/node`. Fail clearly on missing or invalid native code. Never
download, compile or switch writers during import or a request.

## Buffered output for hosts

A host that writes files or sends a complete document over HTTP currently has to turn
the writer result into a Web response and read its stream back. The page and renderer
have already finished. Let the host call `app.renderDocument(page, props?)` to get the
same validated HTML directly as a string or UTF-8 bytes. Either representation is valid
input for a file write or an HTTP body. Treat the result as immutable. The caller owns
status and headers, including the HTML content type. Keep `renderPage` for Web handlers.

Use one implementation for both paths. Keep validation, escaping, renderer ownership,
error identity and native writer selection identical. Never cache a live page. Do not
shortcut the renderer, expose a raw HTML input or install a listener on import.

For fixed public documents, test a separate opt-in host in the example. Give it only
explicit public URLs and completed documents. Bind to loopback, allow GET and HEAD,
return 404 for unknown paths and 405 for unsupported methods, and close on shutdown.
Keep serving, routing, request-specific logic and asset policy outside the package.
Recreate the host after a rebuild. Do not serve private or personalized output this way.

Check byte parity through the packed package, run the renderer and failure suites,
and compare production HTTP, file writes and browser behavior. Test a native listener
before adding a new native implementation or a compiler dependency.

### Live rendering on the Rust listener

The first live example needed Bun even when the document writer was Rust.
Use the same Rust HTTP implementation for live and static requests. Build the
live host as a separate, optional Node-API binding in the example. Keep HTTP
dependencies out of Mini's writer and JavaScript entry. The static executable
must still work on its own.

Let Rust bind loopback, enforce the connection limit, check the method, match
public paths and send the complete response. Keep fixed public responses in
Rust memory. A live request invokes the app's renderer in the same process.
Node runs component code and React DOM. The page still receives fresh props
and the selected Mini writer still generates the HTML. This avoids a second
HTTP hop and preserves normal React hooks and escaping.

Accept only buffered GET and HEAD responses. Preserve the request path,
query, headers, response status and repeated cookies. The listener owns HTTP
framing. Do not expose renderer failures to the browser. Stop accepting
connections on shutdown and bound the time spent draining them. Prove this
with concurrent React requests, error recovery, shutdown and port reuse,
then compare the same live workload with the previous host.

### Serve a public export

For a site that needs only static files, try a separate, optional Rust listener in
the example. Render an explicit list of public text resources at build time. Pass
the resulting JSON file to the listener. Each entry contains a literal path, a
known media type and the completed body. Reject invalid input, duplicate paths
and an empty list before binding. No request resolves a filename or runs JS.

Keep connections on their original worker and share the immutable responses.
Listen only on loopback, use the same GET, HEAD, error and cache behavior as
the example, and drain connections on shutdown. Rebuild the export and restart
to refresh it. There is no live rendering, automatic fallback or runtime compiler
in this path. Check the full HTTP workload against the existing host before
keeping the extra binary. Measure CPU and memory alongside throughput and latency.

### Explicit navigation within a shared layout

For a host with two public pages that share scripts, styles and security policy, try
an opt-in browser example. Keep native links and their full HTML responses. Fetch
a fresh document only on activation. Let the host update its own UI synchronously
after checking the destination and response. Keep this outside Mini's exports.
Use the browser Navigation API for cancellation and history. Without support, or
on other pages, let the browser navigate normally. A failed update must load the
destination normally. Check navigation, history, cancellation and reading without
scripts against the actual host. Compare the user action through visible new content.

For public assets on the static host, let the export producer explicitly request
revalidation on each visit. Keep the default private no-store response. Never opt
pages into shared caching automatically. Verify headers and body bytes before
comparing worker and write strategies for different resource sizes.

### Write into a host shell

A host with its own HTML document used to decode Mini's output, extract the article
and assemble the page again. Let the host configure a trusted `shell` on `createApp`.
Prepare it once and reuse it across pages. Both output methods fill that shell.
Omit the option to keep the default document and its exact escaping.

Use the same slots as `createPrerenderTemplate` from `@farm.js/core/prerender`.
Require exactly one `{{farm:bodyHtml}}`. Escape plain body text. Insert only trusted
renderer markup verbatim. Allow repeated `{{farm:title}}` and `{{farm:description}}`
slots, require the referenced metadata and escape it once with decimal references.
Mini also accepts `{{farm:lang}}` and one `{{farm:headHtml}}` before the body.
Require the head slot for a head-aware renderer. Reject malformed and unknown
slots at startup. Never rescan substituted values. The app owns the HTML and slot
placement. Recreate the app when the shell changes.

Keep the package independent of core and reuse the Rust writer's Node-API
body encoding. Compare with the matching standalone `createApp` build, the original
React prerenderer and the core template on the same 88 public pages. Include setup
and file writes. Interleave identical controls. Compare all bytes in the packed,
renderer and production paths. Test simultaneous pages, invalid input, missing
writers and escapes. Measure HTTP delivery separately from the rendering work.
Keep the host adapter and its pages outside this repository.

### Public docs on Node.js

Rendering a guide and publishing its machine-readable versions independently can
leave stale links or inconsistent metadata. Make the Node example the primary host.
Keep the Rust listeners as separate experiments. The Node path uses no addons.

Add `createHandler({ metadata, pages, ...config })` under `@farm.js/mini/node`.
The host supplies a trusted origin as `metadata.url` and an explicit map of public page
modules.
Render them once before listening. Derive a canonical URL, WebPage JSON-LD,
sitemap and Markdown index from the same validated metadata. Require a head slot
in custom shells. Keep authored Markdown optional and preserve existing Markdown
paths and curated indexes. Do not synthesize content by stripping HTML. Omit
noindex pages from generated discovery. Keep personalized data out of the map.
The host owns the socket, access policy and shutdown. Rebuild the
handler to replace the snapshot. Keep ordinary document rendering unchanged.

Verify the packed types and ESM with addons disabled, actual Node GET and HEAD,
Accept preferences, shared cache separation, invalid inputs, escaping, duplicate
paths, renderer output and rebuilding. Compare plain and enhanced responses on
the same public docs, including an identical control, request timing, body sizes,
discovery coverage and startup work. Assert all original page bytes outside the
added head markup and all supplied Markdown match. This measures delivery and
discoverability. It cannot predict rankings or citations.

### Discover public pages on Node.js

Adding a JSX page currently takes an import and a second declaration of its URL.
Let `createHandler` and `renderFiles` accept a directory in `pages`. Resolve a path
relative to `root` or take a file URL. Only scan when the host names a directory.
Keep the explicit map for bundled apps, Workers and hosts that already own routing.

Map `page.tsx` to `/`, `docs/start/page.jsx` to `/docs/start` and a root
`not-found` module to the existing 404. Accept compiled JavaScript and plain
TypeScript too. Omit route groups from URLs. Skip private, hidden and dependency
folders and never follow symlinks inside the tree. Reject conflicting pages and
unsupported paths before importing modules. This directory contains only public
documents. Keep authorization and access to the raw request with the host.

Load the modules once when building the snapshot and reuse the map implementation.
The app supplies its JSX transform and server renderer. The package gains no
runtime dependencies, compiler, watcher or per-request filesystem work. Restart
after file changes. Test both JSX extensions, compiled output, excluded files,
conflicts, 404 export, revalidation and byte parity with explicit maps. Compare
packed size, cold setup and steady-state serving separately.

### Match public pages with parameters

A directory of fixed URLs cannot serve a new post until the server restarts.
Accept `[id]`, `[...slug]` and `[[...slug]]` in a directory or an explicit map.
Package the Farm.js router with Mini. Load it only for patterns and compile the
table once, before importing directory pages. Keep the existing lookup for fixed
pages, Markdown, redirects and generated files. Reserve those paths even when
their content is unavailable. Reject ambiguous patterns and unsafe path segments.

On a match, give the page and `generateMetadata` the same `{ params }` through the
existing renderer. Use a fresh object for each GET or HEAD. A catch-all is a
slash-separated string and an absent optional capture is the empty string.
Derive canonical links from the configured origin and the concrete path. Serve
request-time results with `private, no-store`. Never add a visited URL to the
published map, the sitemap, agent indexes or the revalidation queue.

For a literal URL with a changing body, accept `dynamic = "force-dynamic"` on
the module. Give it the same per-request behavior with empty params. This lets
the example serve `/live` through the handler, including proxy requests, without
a second path check. Exclude explicitly request-only pages from static export.

For `renderFiles`, require `generateStaticParams()` on each pattern. Publish only
the listed public paths, with the same params as the live router. Reject invalid,
duplicate or shadowed paths before writing files. An explicit empty list exports
no instances. A running handler stays live even when the module supplies a list.

Check Node and Fetch parity, independent concurrent renders, failures followed by
recovery, typed renderer inputs, the packed package, export and exact-path costs.

### Regenerate one public page on Node.js

Editing one guide currently means rendering every guide again. Let a trusted
host call `await docs.revalidatePath("/docs/start")` after its data changes, or
pass a replacement page as the second argument. Keep the handler callable by
`node:http`. Only registered HTML paths can be refreshed. Adding or removing a
route, changing the shell or replacing a curated index requires a new handler.
Keep this explicit and local to one process. Do not add an HTTP mutation route,
timer or filesystem watcher.

Prepare the new page before replacing anything. Publish HTML, Markdown, links,
validators and generated discovery together. Reuse unchanged lists on body edits.
Readers keep the previous snapshot on failure. Order edits to a page by arrival
and check Markdown ownership after rendering so independent edits cannot collide.

Exercise the packed API, noindex transitions, moved alternates, stale validators,
concurrent edits and failed updates followed by retries. Compare the same public
React pages on Node with the original shell writer, Mini and the core prerender
template. Measure all pages and a single changed guide separately, including a
one-page control for each writer. Check the output against a clean rebuild.

### Write UTF-8 documents on Node.js

On a live request the host currently encodes the entire string after rendering,
including the same HTML shell on every page. The previous public handler benchmark
also included discovery and snapshot work. It could not isolate the cost of SSR.

Expose the existing `createApp` contract on `@farm.js/mini/node` with a JavaScript
writer that returns a Node Buffer. Encode shell literals at app creation. Encode
the changing fields once where possible, then copy the pieces into an independent
document. Use the same writer for `createHandler` and edits. Keep `/js` string
output, renderer ownership, Unicode checks, escaping and discovery unchanged.
Do not memoize a page, a renderer result or request data.

Compare fresh renders of all 88 public pages through the packed Node entry, the
previous string path, the original writer and the core template. Start with the
same page function and end with the same UTF-8 bytes. Count renderer calls, compare
every result to the production build and exercise long multilingual inputs. Time
whole-site preparation separately, including the public metadata. Interleave
duplicate controls and record wall and CPU time, median and p95.

### Write a live page into one buffer

The Node shell writer allocates a buffer for each field and copies the article
into a second allocation. Encode the article directly into a fresh output
buffer. Reserve space for every literal and metadata slot, including fields
after the article. Bound spare space and preserve the complete UTF-8 prefix
when the body needs more room.

Keep the input type check before encoding. A Node writer can detect NUL in
the finished bytes and check the original string for unpaired surrogates if
the encoder emitted a replacement character. Reject invalid output before
returning or publishing anything. Keep plain text, metadata, renderer head,
portable and native validation intact. Never cache a rendered article.

Check allocation count, replacement characters, overflow, failure recovery
and byte parity. Compare packed Mini before and after with the standalone
core helper on the same public React pages. Measure both the small live shell
and the site's own shell. Separate document rendering from HTTP and record
duplicate controls, tail latency and regressions.

### Search and agent conventions

A Farm.js app gets a sitemap, Open Graph tags, `llms.txt`, Markdown errors and a
read-only MCP server without configuration. A site on Mini still writes most of
them by hand, along with its not-found page and redirects. Derive them from the
`pages` map the handler already validates. Keep Core's URLs, tool names and file
layouts so a site can move either way. Add no dependency and no work to
`createApp`. Load this code on the first call to `createHandler` or `renderFiles`,
so a host that only renders live pages never imports it.

Every indexed page gets `og:type`, `og:title` and `og:url` next to its canonical
link, and `og:description` when it has a description. Skip any tag the custom
shell already names, because a second one would compete with it. The site's own
[metadata](#site-metadata) names it in Open Graph, structured data, `llms.txt` and MCP.
Publish `metadata.lastModified` as `<lastmod>` and `dateModified`. Never guess a date
from a build or a file.

Serve `/robots.txt` with every crawler allowed and the sitemap linked. Accept
`robotsTxt` as literal text, like `llmsTxt`, instead of a policy language. Write
`/llms-full.txt` from the authored Markdown. Answer a missing page with the
`notFound` page, or with Markdown for a `.md` path or a Markdown preference.
Send `redirects` and a trailing slash to the page with a 301. Reject a redirect to
a path the handler does not serve.

Serve `/mcp` with `list_pages`, `search_pages` and `read_page` over pages that have
Markdown, and list it in `llms.txt`, a server card and the AI catalog at both of
its well-known paths. Keep it stateless and read-only, without the MCP SDK,
sessions, resources or skills. Follow the specification on origins, protocol
versions, body limits and notifications. `mcp: false` removes the endpoint and
everything Mini generates about it. A supplied `llmsTxt` stays as written.

Let an agent read part of a guide. `?outline` on a Markdown URL lists the headings
with their sizes, and `?section=<id>` returns the text under one. Use Core's heading
ids. Leave out `?max_tokens`, its cursors and the code that reopens a split block.
Sections already divide a guide, and the budget would be most of the work.

Compress a finished page or generated file once per encoding, on its first request,
with an ETag of its own. Build the generated files on their first request too. A
refresh drops them, so editing one page never rebuilds a list nobody reads.
Outlines, sections and MCP replies depend on the request, so build them each time
and send them uncompressed.

A static host has no handler to ask. Add `renderFiles` with the same page options.
It returns file names and bytes, including `404.html`, and leaves writing them to
the build. It omits MCP, because nothing would answer there.

Leave out crawler policies, social images, localized URLs and a base path. An app that
needs them should use Core.

Accept this when `farm agent check` reports no failure or warning on a packed
handler, a client built on the MCP SDK can list, search and read pages, and an
existing docs site keeps every URL, article, Markdown file and curated index while
gaining only head markup. Invalid dates, redirects and reserved paths must fail
before listening. `createApp` output must stay byte for byte the same, and its
render time must stay within measured noise.

### Site metadata

A core app describes itself once, in the `metadata` its root layout exports. Mini split
that into a `metadataBase` option and a `metadata` option with only a title and a
description. Icons, a share image and a title template had to go into the shell by hand.

Take one `metadata` object with core's fields and merging rules. A page's field replaces
the site's. `openGraph`, `twitter`, `alternates`, `icons`, `verification` and `other`
merge one level deep, a title goes into the site's template, and JSON-LD adds up. Write
the tags core writes. Require the site's `url` in `createHandler` and `renderFiles`, and
keep filling in each page's canonical link, `og:url`, `og:site_name` and WebPage JSON-LD.
Take the same object in `createApp`, where a page has no known address to fill in.

Call the site's address `url`. Core's `metadataBase` names what the address does to relative
links. In Mini it also starts every canonical link, sitemap entry and MCP address, and `url`
says that to somebody who has never used core. Accept `metadataBase` in its place, so a root
layout's object works unchanged, and refuse both at once. Only the site has an address. A
page's comes from its path, and a page that lives elsewhere sets `alternates.canonical`.

Refuse a wrong value, an unknown field and a relative URL without a site `url`, and name
the field. Core drops the first two. Check the site's object at startup. Keep a 404 out of
every index whatever the site says. Leave out core's generated images and its player page
for `openGraph.videos`, because Mini serves neither.

Write the site's tags once, so a live page with only a title and a description repeats none
of that work. Without site metadata or other fields, `createApp` output must stay byte for
byte the same.

Accept this when Mini and core write the same tags for the same objects in every field,
core's `Metadata` type fits Mini's, and every writer puts the tags in the same place.

### Answer Web Requests and questions

The docs handler spoke only `node:http`. Cloudflare can run that through `httpServerHandler`, but
the bridge compresses a body that Mini has already compressed, so a browser gets Brotli inside
gzip. Give the handler a `fetch(request)` that shares one answer function with the listener.
Leave compression and the content length to the platform. Keep the closures that only MCP
needs out of the listener, so a page on Node costs what it did.

Serve the 2026-07-28 revision of MCP next to the versions with a handshake. A request that
names the new version gets its rules: matching headers, one message per request, a 404 for an
unknown method and cacheable lists. Name the supported versions in the error for any other.

`search_pages` required every word of the query, so a question found nothing. Rank pages with
BM25 over their words, with more weight for titles, headings and descriptions. Keep a page that
has only some of the words, below those that have more. Return the best section of the first ten and a line
from it, and let `read_page` take that section. Cap the words, related words and excerpts of one
query, because the endpoint is public. Add no dependency, model or network call.

Accept this when every response of the previous handler keeps its status, headers and bytes on
the 88 public pages, `fetch` agrees with the listener on all of them, an official MCP client
connects in each negotiation mode, and a fixed set of questions written before the change
finds its pages more often. Score a second set once, after the ranking is final. Serve the
same site from Bun, Deno and `workerd` in the package's tests, and read the bytes on the wire.

## Alternatives and limits

A core switch would keep the app build dependency. A new JSX runtime would bind the API to a
particular tree. Leave content loading, sanitizing renderer output,
caching, streaming and hydration to the host. Existing apps and renderer packages stay unchanged.

## Acceptance and verification

- Pack ESM and declarations. Run an isolated typed consumer with native addons disabled.
  Keep native compilers out of ordinary workspace builds and native writers out of the
  npm package.
- Render the same pages through React, Preact and a custom renderer, including async head
  output. Compare all writers byte for byte on escaping, Unicode, empty and large fields.
  Reject malformed input and a missing or broken requested writer without a retry.
- Run the example. Interleave release builds with JavaScript and repeated controls on
  identical synthetic pages. Report sizes, median and p95 including response consumption.
  Choose the package root based on the docs workload, build cost and measured noise.

## Decision

Make JavaScript the package root. An install contains no addon, so a native default would
fail on the first `createApp` unless someone had compiled it for that machine. Keep Rust and
Blood available for comparisons behind an
[explicit import](../packages/farm-mini/native/README.md). Rust builds from the Cargo
lockfile. Blood needs a separate binding tool.

Publish the two JavaScript entries to npm on their own version line, starting at
`0.1.0-beta.0`. An addon only works on the platform it was compiled for, and this package
ships none, so a native import could never work from there. Leave those entries and their
sources out of the package, and check that on the packed tarball.

An independent Mini beta uses the repository's trusted npm publisher. Accept only a
manual request on `main` for the exact beta in Mini's manifest. Keep it separate from
the shared release job, which can publish other packages and promote their tags.
Verify the registry download before reporting success.

For the Rust writer, encode the body directly in the document buffer. Node-API
can report the UTF-16 length without first encoding the entire string as UTF-8.
Reserve at most three output bytes per code unit plus a terminator for that copy.
For plain text, preserve the safe prefix and escape from the first special byte.
Renderer output still owns its markup. Release spare capacity before returning.
Check large ASCII, multibyte and heavily escaped input against the portable writer.

Keep the reusable shell optional. Across 88 public pages, writing the final HTML
directly reduced rendering work compared with extracting the article from a
second document. All 299 production files matched. Use the core template helper
if the host already has rendered HTML. Use Mini when the host also wants the page,
metadata and renderer contracts. Measure whole builds separately from rendering.

Before proposing a core change, measure complete requests with actual public pages and
renderers on an idle host. Verify binary delivery and failure behavior on each target.
