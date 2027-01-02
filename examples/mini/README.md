# Farm.js Mini

**One file per route, with React on the server and plain HTML in the browser.**
The example uses the workspace build of Mini. It sends no client JavaScript.

## Run it

From the Farm.js repository root, use Node.js 22.13 or newer.

```sh
pnpm install
pnpm --filter farm-mini-example dev
```

Open the printed URL. The home page links to each example. Edit a file and
refresh to see the change. Use `PORT` to change the port and Ctrl+C to stop.

| File in [`src/app`](./src/app)                             | Try it                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------- |
| [`page.jsx`](./src/app/page.jsx)                           | Open `/` to see the routes.                                               |
| [`docs/start/page.tsx`](./src/app/docs/start/page.tsx)     | Edit a command and refresh `/docs/start` and `/docs/start.md`.            |
| [`users/[id]/page.tsx`](./src/app/users/%5Bid%5D/page.tsx) | Switch between `/users/ada` and `/users/grace` to see `params.id` change. |
| [`live/page.tsx`](./src/app/live/page.tsx)                 | Open `/live` and select **Render again** for a new request ID.            |
| [`not-found.tsx`](./src/app/not-found.tsx)                 | Visit `/missing` for the shared 404.                                      |

## Add a page

Create `src/app/posts/[slug]/page.tsx` and open `/posts/hello`.

```tsx
import type { PageProps } from "@farm.js/mini/node";

export const metadata = { title: "Post" };

export default function Post({ params }: PageProps<"/posts/[slug]">) {
  return <h1>{params.slug}</h1>;
}
```

The directory registers the route. The links on the home page are ordinary
anchors. You can add a link there if you want this page in the list.

## How it works

[`server.ts`](./server.ts) gives the Node server a single request handler.

```ts
import { createServer } from "node:http";
import { createHandler } from "@farm.js/mini/node";
import { site } from "./src/site.ts";

const docs = await createHandler(site);
createServer(docs).listen(3000);
```

[`src/site.ts`](./src/site.ts) points Mini at the pages directory, sets the
public origin and supplies React's `createElement` and `renderToString`. Mini
matches the URL and passes the props. [Your renderer](../../packages/farm-mini/README.md#use-a-renderer)
turns the component into HTML. [`src/shell.html`](./src/shell.html) holds the
shared navigation and CSS. Keep private content outside the pages directory.

## Build and export

Run these commands in `examples/mini` after building the workspace package
with `pnpm --filter @farm.js/mini build` or starting the dev server once.

| Command                    | Result                                                                |
| -------------------------- | --------------------------------------------------------------------- |
| `pnpm dev`                 | Run the source with file watching.                                    |
| `pnpm build && pnpm start` | Type-check, then serve compiled JavaScript without a JSX loader.      |
| `pnpm render`              | Print the guide as one HTML document.                                 |
| `pnpm export:files`        | Write the [static export](./scripts/export-files.ts) to `.farm/site`. |

Mini prepares fixed pages once. Bracket routes and pages marked
`dynamic = "force-dynamic"` render on demand. For static export, each bracket
route needs a list of public paths. Add this to the post above to write
`posts/hello.html`.

```ts
export function generateStaticParams() {
  return [{ slug: "hello" }];
}
```

The running server still matches other slugs. The export includes only
`/users/ada` for the user example and omits `/live`. The export script supplies
an `exporting` prop to hide links that require a server. Configure the host
to serve clean URLs and use `404.html` for missing pages.

The [optional Rust examples](./server/README.md) cover a native listener,
in-page navigation and a standalone static server.
