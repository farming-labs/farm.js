# Mini example

**A docs site on [`@farm.js/mini`](../../packages/farm-mini/README.md), served by Node.js without an app build.**

From the repository root, after `pnpm install`, run

```sh
pnpm --filter @farm.js/mini build
pnpm --filter farm-mini-example serve
```

Open the printed URL. [`node.mjs`](./node.mjs) renders `/docs/start` once and serves `/live`
separately with React on each request. Neither path loads a native addon. Stop with Ctrl+C.

- `pnpm --filter farm-mini-example start` prints one document.
- `pnpm --filter farm-mini-example export:files` writes the [static export](./export-files.mjs) to
  `.farm/site`.

The rest of this page covers experiments that need a Rust toolchain. None of them is part of the
npm package.

## Rust listener

Build the two native modules with Rust 1.88 or newer.

```sh
pnpm --filter farm-mini-example build:server
pnpm --filter farm-mini-example serve:native
```

Open `/live` at the printed loopback address. Each request gets a fresh
`data-request` value on `<main>`. The [Rust listener](./server/src/lib.rs)
accepts HTTP connections, matches paths and writes responses. Node runs
[the React component](./src/app/live/page.mjs) and React DOM
in the same process. Mini's Rust writer builds the document. No Bun installation
or second server is needed. React and the listener belong to the example.

The [host](./server.mjs) also renders `/docs/start` once with a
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

## Try in-page navigation

This demo runs on the Rust listener, so build that first.

```sh
pnpm --filter farm-mini-example build:server
pnpm --filter farm-mini-example serve:links
```

Open the printed URL and follow **Run locally**. Use Back to return to the first page.
Both URLs work directly and without JavaScript. No page is prefetched.

The [example browser helper](./links.mjs) uses the Navigation API
only for the two listed public paths. They share one layout, set of scripts and
security policy. Each visit fetches the complete HTML document. The [reader](./reader.mjs)
updates the title, description, article and link synchronously. The browser owns
history and cancels superseded loads. If an update fails, the browser reloads the
destination. With no Navigation API, links keep their native behavior.

Keep unrelated pages, downloads, personalized content and pages with different
head requirements on normal document navigation. The helper returns a function
that removes its listener. It belongs to the example and adds no code to Mini.
To exercise it in Chrome, run
`PLAYWRIGHT_CHANNEL=chrome pnpm --filter farm-mini-example test:links`. Omit the
environment variable to use Playwright's installed Chromium.

## Serve an exported site with Rust

For a small, public, text-only site, you can render once and serve the result without
a JS process. This optional example uses Rust 1.88 or newer. Run from the repository
root with the workspace dependencies installed.

```sh
pnpm --filter @farm.js/mini build:rust
pnpm --filter farm-mini-example export:static
pnpm --filter farm-mini-example serve:static
```

Open `/docs/start` at the printed loopback address. The [exporter](./export-static.mjs)
uses the Rust writer. The [server](./server/src/main.rs) accepts the
same UTF-8 output from any renderer. Decode native writer bytes with
`new TextDecoder("utf-8", { fatal: true }).decode(bytes)` before writing the JSON.

`serve:static` builds a standalone binary and runs it with `.farm/public.json` from the
example. To serve your own export, pass your file instead.

```sh
cargo run --manifest-path examples/mini/server/Cargo.toml --release --locked -- path/to/export.json
```

The file holds an array like this.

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
