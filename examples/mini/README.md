# Farm.js Mini

**Add a JSX or TSX page and its directory becomes the URL.** Mini renders public
pages on the server and sends no client script.

After `pnpm install`, run this from the repository root on Node.js 22.13 or newer.

```sh
pnpm --filter farm-mini-example dev
```

Open the printed URL. Edit a command in [`page.tsx`](./src/app/docs/start/page.tsx),
save and refresh. The same edit appears at `/docs/start.md`. Stop with Ctrl+C.

| File                                                               | URL                          |
| ------------------------------------------------------------------ | ---------------------------- |
| [`src/app/page.jsx`](./src/app/page.jsx)                           | `/`                          |
| [`src/app/docs/start/page.tsx`](./src/app/docs/start/page.tsx)     | `/docs/start`                |
| [`src/app/users/[id]/page.tsx`](./src/app/users/%5Bid%5D/page.tsx) | `/users/ada`, `/users/grace` |
| [`src/app/live/page.tsx`](./src/app/live/page.tsx)                 | `/live`                      |
| [`src/app/not-found.tsx`](./src/app/not-found.tsx)                 | Any missing page             |

Try adding `src/app/about/page.tsx`, then visit `http://127.0.0.1:3000/about`.

```tsx
export const metadata = { title: "About" };

export default function About() {
  return <h1>About</h1>;
}
```

Visit `/users/grace`. Mini matches `[id]` and passes `params.id` to the page and
`generateMetadata`. Change `grace` to any other name and refresh. Only the static
export uses `generateStaticParams()`, which lists `ada` here.

[`src/site.ts`](./src/site.ts) points Mini at the public directory and tells it how
to render React components. You can [supply a different renderer](../../packages/farm-mini/README.md#use-a-renderer)
without changing the route names. [`server.ts`](./server.ts) renders fixed pages at
startup. `/live` exports `dynamic = "force-dynamic"` for a fresh request ID on every
visit. Keep private content outside `src/app`.

The dev command compiles the local Mini package and runs the app with `tsx` in watch
mode. Set `PORT` to change the port. Once Mini is built, run these commands from this
directory.

| Command                                        | Result                                                               |
| ---------------------------------------------- | -------------------------------------------------------------------- |
| `pnpm serve`                                   | Run the source without watching for edits.                           |
| `pnpm build` then `node .farm/build/server.js` | Type-check and run compiled JavaScript without a JSX loader.         |
| `pnpm start`                                   | Print one HTML document and exit.                                    |
| `pnpm export:files`                            | Write the [public files](./scripts/export-files.ts) to `.farm/site`. |

The remaining experiments need a Rust toolchain. They live only in this workspace.

## Rust listener

Build the two native modules with Rust 1.88 or newer.

```sh
pnpm --filter farm-mini-example build:server
pnpm --filter farm-mini-example serve:native
```

Open `/live` at the printed loopback address. Each request gets a fresh
`data-request` value on `<main>`. The [Rust listener](./server/src/lib.rs)
accepts HTTP connections, matches paths and writes responses. Node runs
[the React component](./src/app/live/page.tsx) and React DOM
in the same process. Mini's Rust writer builds the document. No Bun installation
or second server is needed. React and the listener belong to the example.

The [host](./server/index.js) also renders `/docs/start` once with a
React renderer. Rust serves that page directly from memory, ignoring cookies and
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

The [example browser helper](./server/links.js) uses the Navigation API
only for the two listed public paths. They share one layout, set of scripts and
security policy. Each visit fetches the complete HTML document. The [reader](./server/reader.js)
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

Open `/docs/start` at the printed loopback address. The [exporter](./server/export.ts)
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
