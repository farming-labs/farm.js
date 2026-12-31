# Render a public document without an app build

Status: Experimental, private workspace prototype.

## Problem

A docs site or blog may already have a router, content and a server renderer. It needs to
return one HTML document without installing the Farm.js build pipeline or shipping a client.
The first prototype made callers translate pages into `createMini()({ title, body })` and
wire a native module by hand. Can we keep the page authoring model and make a native writer
the default? Which writer pays for its cost once a renderer has produced HTML?

## Design

Keep `@farm.js/mini` separate from core. Keep `defineConfig` and use the shorter `createApp` factory for Mini.
The package root and all runnable examples use the Rust writer. The host may
choose a different writer through an explicit import.
An app exposes `renderPage(page, props?)`, returning a Web `Response`. Pass a page module
with a default function and `metadata` or `generateMetadata`. The host supplies any props.
Accept an installed renderer descriptor such as `preact()` on Node, or pass the buffered
subset of `FarmRendererServerModule` directly. Resolve the descriptor's server module
from the app root at startup. Never load client or Vite entries. When a renderer provides
`createElement`, it owns component execution. A custom serializer can accept a page's
return value instead. Only renderer output can provide trusted head and body markup.

Compare Rust and Blood as the default for the private Node entry. Each gets the same
validated strings in one call, escapes text and writes the entire UTF-8 document. Keep
JavaScript available as an explicit portable entry. Fail clearly on missing or invalid
native code. Never download, compile or switch writers during import or a request.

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

The live example currently needs Bun even when the document writer is Rust.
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

## Alternatives and limits

A core switch would keep the app build dependency. A new JSX runtime would bind the API to a
particular tree. Leave routing, module discovery, content loading, sanitizing renderer output,
caching, streaming and hydration to the host. Existing apps and renderer packages stay unchanged.

## Acceptance and verification

- Pack ESM, declarations and locally built host bindings. Run an isolated typed consumer,
  including JavaScript with native addons disabled. Keep native compilers out of ordinary
  workspace builds and keep the prototype out of public releases.
- Render the same pages through React, Preact and a custom renderer, including async head
  output. Compare all writers byte for byte on escaping, Unicode, empty and large fields.
  Reject malformed input and a missing or broken requested writer without a retry.
- Run the example. Interleave release builds with JavaScript and repeated controls on
  identical synthetic pages. Report sizes, median and p95 including response consumption.
  Choose the private default based on the docs workload, build cost and measured noise.

## Decision

Keep Rust as the private default. It builds from the Cargo lockfile. Blood needs a
separate binding tool. Keep both available for comparisons, with an explicit
[JavaScript entry](../packages/farm-mini/README.md#choose-a-document-writer) for
hosts without addons.

For the Rust writer, encode the body directly in the document buffer. Node-API
can report the UTF-16 length without first encoding the entire string as UTF-8.
Reserve at most three output bytes per code unit plus a terminator for that copy.
For plain text, preserve the safe prefix and escape from the first special byte.
Renderer output still owns its markup. Release spare capacity before returning.
Check large ASCII, multibyte and heavily escaped input against the portable writer.

Before proposing a core change, measure complete requests with actual public pages and
renderers on an idle host. Verify binary delivery and failure behavior on each target.
