---
title: "Rendering Model"
description: "Choose dynamic rendering, static rendering, ISR, or PPR with route-level exports and config."
section: "Core"
---

# Rendering Model

Choose dynamic rendering, static rendering, ISR, or PPR with route-level exports and config.

Rendering controls decide when HTML is produced. [Route Runtime](/docs/route-runtime) separately
decides where a dynamic page or API handler executes and how deployment limits are applied.

Dynamic rendering, static rendering, and revalidation apply to every renderer. The component
examples below use React-compatible TSX; see [Renderers](/docs/renderers) for Preact, Solid, Vue,
and Svelte conventions and the features that remain React-specific.

## Rendering options

| Mode    | How to opt in                                  | Best for                                |
| ------- | ---------------------------------------------- | --------------------------------------- |
| Dynamic | Default for request-bound pages                | Dashboards and personalized UI.         |
| Static  | dynamic = force-static or use static directive | Marketing pages and stable docs.        |
| ISR     | revalidate = seconds                           | Content that can refresh on a schedule. |
| PPR     | experimental_ppr = true                        | Static shells with dynamic holes.       |

RSC page URLs return HTML for document visits and a Flight payload for requests accepting
`text/x-component`. Both representations include `Vary: Accept`.

When you enable shared caching, configure the CDN or reverse proxy to honor `Vary`; do not cache
these responses by URL alone. Farm.js preserves existing `Vary` fields, including `Origin` and
Nitro's `Accept-Encoding`.

## Route-level config

**src/app/pricing/page.tsx**

```tsx
export const dynamic = "force-static";
export const revalidate = 300;

export default async function PricingPage() {
  return <main>Pricing</main>;
}
```

## Use directives when compactness wins

Farm.js also recognizes compact rendering directives at the top of route modules. This keeps small
examples readable while preserving explicit exports for Next-style compatibility.

**src/app/blog/page.tsx**

```tsx
"use ssg; 60";

export default function BlogPage() {
  return <main>Blog</main>;
}
```

`use ssg; 60` statically generates the route and revalidates it every 60 seconds. Farm.js also
accepts `use ssg`, `use dynamic`, and `use ppr; 60` when those rendering modes fit the route.

## Dynamic rendering

Use dynamic rendering for request-specific pages such as dashboards, account settings, and pages
that depend on cookies, headers, or per-user data.

**src/app/dashboard/page.tsx**

```tsx
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  return <main>Dashboard</main>;
}
```

With experimental React Server Components enabled, Farm.js streams HTML while inserting the styles,
hydration payload, and client script. The script goes out with the first part of the page, so the
page is interactive before slow `<Suspense>` content arrives. HTML injection preserves UTF-8 bytes
across stream chunks, including emoji and non-ASCII content, without buffering the entire page.

## Static rendering

Use static rendering for pages that can be built once and served quickly.

**src/app/about/page.tsx**

```tsx
export const dynamic = "force-static";

export default function AboutPage() {
  return <main>About Farm.js</main>;
}
```

### Markdown and MDX pages

A `page.md` or `page.mdx` page opts in the same way, with an ESM export at the top level of its
source. Farm.js reads the literal value without evaluating the page, so write a string, number, or
boolean; an export inside a fenced code block is part of the content, not the page's config.

`dynamic`, `revalidate`, and `ssg` are read this way. Pages the [docs engine](/docs/docs-engine)
renders ignore them and follow `docs.prerender`.

**src/app/docs/installation/page.mdx**

```mdx
---
title: Installation
---

export const dynamic = "force-static";

# Installation
```

### Request reads, redirects and methods

- **Request reads.** If an explicitly static route directly reads request APIs or request props,
  Farm.js reports the unsafe read and keeps the route dynamic instead of freezing request-specific
  HTML into a shared artifact. This check covers the route module itself; continue reviewing
  imported components and data loaders, because request-bound work in transitive imports cannot be
  proven safe from the route source alone.
- **Redirects.** A static page that calls `redirect()` or `permanentRedirect()` while it renders has
  no HTML to save. The build keeps it server-handled, so each request gets its 307 or 308 with the
  `Location` header.
- **URLs with spaces or non-Latin letters.** Such a page, like `/blog/日本語`, is written as a file
  for a server that sends its own files: Node, Bun or Deno. Other targets render it on request, as
  every target does when a `generateStaticParams()` value holds `#`, `?`, `/` or `%`.
- **Request methods.** Farm.js serves generated HTML only for `GET` and `HEAD` requests. Other
  request methods continue through the live route instead of receiving a cached page document.

### Prerender workers and concurrency

Each prerender worker loads the app once and waits up to 60 seconds for the server module to load.
If startup fails, check top-level work in `src/instrumentation.ts` and other server imports. The
build fails for a page marked `force-static`. Pages that `experimental.staticPages` tries
automatically stay on the server if the render fails.

If a worker disconnects before it sends a page or the build cannot write the file, `farm build`
fails and lists the affected URLs. Check the preceding error, fix the cause, and run the build
again. Pages deliberately kept on the server, such as redirects, still count as handled.

The build prerenders up to eight pages at once, or as many as the machine has CPU cores when that
is fewer. Each page renders as its own request, as it would on the production server, so the output
does not depend on this number.

To lower it, for example when pages call a rate-limited API, set Nitro's `prerender.concurrency`
from a plugin's [`build.configure`](/docs/plugins/create-plugin#extend-builds) hook.

### Reuse a static HTML shell

If your build already has a list of pages and a shared HTML file, read the file once and pass it
to `createPrerenderTemplate`. The function splits the shell once. Each call inserts one page's
values without searching the rendered article or running the route loader.

```tsx
import { createPrerenderTemplate } from "@farm.js/core/prerender";
import { renderToString } from "react-dom/server";

const renderPage = createPrerenderTemplate({
  html: `<!doctype html>
    <html lang="en">
      <head>
        <title>{{farm:title}} · Guides</title>
        <meta name="description" content="{{farm:description}}">
      </head>
      <body><main>{{farm:bodyHtml}}</main></body>
    </html>`,
});

for (const guide of guides) {
  const html = renderPage({
    title: guide.title,
    description: guide.summary,
    bodyHtml: renderToString(<Guide guide={guide} />),
  });
  // Write html to this guide's output file.
}
```

Use a trusted shell with exactly one `{{farm:bodyHtml}}` in the body. Farm.js inserts this markup
verbatim, so only pass HTML from a trusted renderer. The optional `{{farm:title}}` and
`{{farm:description}}` slots can repeat. Farm.js escapes each value for HTML text or quoted
metadata attributes. Keep slots out of scripts, styles, URLs and event handlers.

Unknown or incomplete slots and missing or duplicate body slots fail when you prepare the shell.
Each page must supply a string for every slot the shell uses. Prepare a new template when the shell changes.
This helper runs only when you call it. Normal route prerendering is unchanged.

### Reuse compiled page data

A custom build can spend more time turning Markdown into articles than rendering the pages.
In a Node build, `cachePrerenderData` can reuse the result of a deterministic compiler across
runs, even after you empty the site output. The bundler still builds the site and writes every
page. The first build also pays for checking the inputs and saving the data.

```ts
import { cachePrerenderData } from "@farm.js/core/prerender/cache";
import { readdirSync } from "node:fs";
import { compileGuides } from "./compile-guides.ts";

const guides = await cachePrerenderData({
  cacheDir: ".farm/cache/guides",
  key: "guides-v1-en",
  inputs: () => [
    "pnpm-lock.yaml",
    "scripts/compile-guides.ts",
    ...readdirSync("guides")
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => "guides/" + name),
  ],
  build: ({ readFile }) => compileGuides("guides", readFile),
});
```

Pass the callback’s `readFile` to a compiler that accepts a file reader. Use
`readFile(path, "utf8")` for text or `readFile(path)` for a fresh buffer. On the first
build, Farm.js can serve those reads from the bytes it already checked. It keeps up
to 8 MiB for that callback and reads larger inputs from disk as needed. A compiler
that manages its own reads can use `build: () => compileGuides("guides")` instead.

List **every file the compiler depends on** in `inputs`, including its code, templates, data,
and assets. Return the current list in a stable order so additions and removals count. Put
non-file inputs such as locale and compiler options in `key`. Farm.js compares file paths and
contents on each call. If they change during compilation, the build fails so you can rerun it.

Use a dedicated, trusted local `cacheDir` outside the output and input lists. It holds one
`prerender-data.bin` file. Deleting it forces a fresh compile. Set `FARM_BUILD_CACHE=0` to
bypass reads and writes. Missing or damaged data is rebuilt. A compiler error fails the build
without replacing the last good entry.

Return plain data that Node can serialize, such as strings, arrays, maps and byte arrays.
Keep side effects such as emitting assets outside `build` because a hit skips that callback.
Avoid caching personalized data, the current time or responses from a live service.

### Static-rendering candidates

During a production build, Farm.js also scans routes that use the default dynamic mode. If a
non-parameterized route does not read cookies, headers, authentication, search parameters, or
middleware request data, Farm.js reports it as a static-rendering candidate.

The build keeps the route dynamic until you opt in, because request-bound work may be hidden in an
imported component or data loader. Review each suggestion, including its imported code, then add
the static export when it is safe. This keeps personalized pages dynamic while making stable pages
easy to move onto the fastest rendering and caching path.

### Let the build decide

`experimental.staticPages` turns that report into a decision, as Next.js makes it: the build renders
each candidate once and writes it as a file only when the render read no request state.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  experimental: {
    staticPages: "enabled",
  },
});
```

| Mode        | Behavior                                                                    |
| ----------- | --------------------------------------------------------------------------- |
| `"off"`     | Pages without a rendering mode render on each request. This is the default. |
| `"analyze"` | Renders the candidates and prints the verdicts. Writes no new files.        |
| `"enabled"` | Writes the candidates whose render read no request state.                   |

Start with `"analyze"` to see which pages would change.

A page is a candidate when it sets no rendering mode (or sets `dynamic = "auto"`), lists its params
if it has dynamic segments, and passes the source check above.

The build keeps a candidate on the server without rendering it when an intercepting route opens
it, or when any of these applies to its path:

- middleware
- a redirect or rewrite
- i18n
- a route context
- a server plugin
- a route rule or runtime control

The build-time render then decides:

- **Headers and cookies.** A render that reads headers or cookies keeps the page on the server.
  That includes reads in an imported helper, an auth helper, the server `api` client and
  integration clients, which the source check can't see. The build waits for every Suspense
  boundary, so a read after an `await` inside one counts too.
- **The query string.** A file answers every query string, so a render that reads the query keeps
  the page on the server too. That covers the `search` or `searchParams` props of the page, its
  slots or `generateMetadata`, read anywhere they're passed, and `useSearchParams()`,
  `useQueryState()` or a renderer router's `searchParams` in any component it renders. A Farm.js
  link to a route whose `search.preserve` carries a param over from the URL counts too. Reading
  only the path, as `usePathname()` does, keeps the page a candidate.
- **Errors and middleware data.** A render that answers an error status, throws (in a Suspense
  boundary too), or gets middleware data also keeps the page on the server. A page that throws logs
  a warning, and the build carries on.
- **Everything else.** Every other candidate is written and served like a `force-static` page.

```txt
↪ Keeping /account server-handled (the render read cookies through a helper, such as an auth or api client)
📄 Prerendered 12 page(s) that read no request state (experimental.staticPages)
```

Data the render fetched stays as built until the next deploy. Export `revalidate` for a page that
should refresh on a schedule, or `dynamic = "force-dynamic"` for one that must render on every
request.

`farm dev` renders every page on each request in every mode, and the option does nothing on the RSC
pipeline (`experimental.serverComponents: { mode: "rsc" }`).

## ISR-style revalidation

`revalidate` caches a static response and refreshes it after the configured number of seconds.

**src/app/pricing/page.tsx**

```tsx
export const dynamic = "force-static";
export const revalidate = 300;

export default async function PricingPage() {
  const plans = await loadPlans();
  return <PricingTable plans={plans} />;
}
```

In production a page with `revalidate` is sent with
`Cache-Control: public, s-maxage=<revalidate>, stale-while-revalidate=300`, so a CDN or reverse
proxy serves it and refreshes it in the background. A static page the server renders on request
gets `s-maxage=60`.

A render that is one visitor's is sent with `Cache-Control: private, no-store` instead. That
covers:

- a request with a cookie other than Farm.js's deployment cookie, or with an `Authorization` header
- middleware request data
- a render that reads the request or suspends
- a response that middleware let through (see
  [Responses behind middleware](/docs/cache-ppr#responses-behind-middleware))

A `Cache-Control` that middleware sets with `ctx.headers` does not replace the page's. Shareable
responses never set the deployment cookie.

`farm dev` renders these pages on each request without a shared policy. React Server Components
apps follow the same rules, except that a page streams with its policy set up front, as described
under [React Server Components](#react-server-components).

## PPR with Suspense

PPR is for pages with a stable shell and dynamic sections. Put dynamic work behind Suspense
boundaries so the shell can be cached while the slower section resolves independently.

**src/app/dashboard/page.tsx**

```tsx
import { Suspense } from "react";

export const experimental_ppr = true;
export const revalidate = 60;

export default function DashboardPage() {
  return (
    <main>
      <h1>Dashboard</h1>
      <Suspense fallback={<RevenueSkeleton />}>
        <RevenuePanel />
      </Suspense>
    </main>
  );
}
```

## Deferred route islands

Client routes and server routes that import a client boundary can defer their JavaScript while
Farm.js keeps the server-rendered HTML visible. Add an optional static `island` export to the
client module:

```tsx
"use client";

export const island = "interaction";

export function CopyButton({ value }: { value: string }) {
  return <button onClick={() => navigator.clipboard.writeText(value)}>Copy</button>;
}
```

| Strategy      | Hydration trigger                                              |
| ------------- | -------------------------------------------------------------- |
| `load`        | Immediately. The default, except as below in islands mode.     |
| `interaction` | The first button-like click or same-page link; replayed after. |
| `visible`     | When the route boundary approaches the viewport.               |
| `idle`        | During browser idle time, with a timeout fallback.             |

The export must be one of these static string literals so Farm.js can analyze it without executing
application code.

The route-level hydration strategy is shared by renderer adapters. Preact uses the same nested
`"use client"` analysis through its compatibility runtime; Solid, Vue, and Svelte currently hydrate
at the route boundary selected by their adapter.

### How a deferred route hydrates

- **The route chunk waits for its trigger.** Farm.js propagates the strategy to the route hydration
  boundary, emits it in the route manifest, and splits production route modules behind dynamic
  imports. Deferred routes therefore avoid evaluating their route chunk until its trigger while
  preserving the initial SSR output.
- **Early input is replayed.** Until a page hydrates, Farm.js holds clicks on its buttons and its
  form submissions, and replays them once it has, in development and in production builds, also for
  a page that a client navigation opened. An early submit runs the page's own handler instead of
  going to the server as a native form post.
  It does the same for a `lazy()` component in `<Suspense>`, which hydrates after the page around it.
- **Client navigation does not wait.** These strategies control hydration of the initial
  server-rendered document. During client-side navigation, the navigation itself signals user
  intent, so Farm.js loads and renders a route-wide destination immediately instead of leaving the
  previous route visible while waiting for another trigger.

### Strategies per client module

Whether each client module keeps its own strategy depends on how the route hydrates:

- **Route-level root.** Without an explicit route-level `island` export, a route that imports
  client boundaries with different strategies safely falls back to `load`, because its current
  route-level React-compatible root cannot schedule those children independently.
- **[Isolated client hydration](/docs/configuration#isolated-client-hydration).** Each eligible
  client module keeps its own strategy, including after SPA navigation.
- **Islands mode** (`serverComponents: { mode: "islands" }`) keeps each client module's strategy
  the same way. It gives a module without an `island` export `interaction` when its code provably
  does nothing before a click ([React Server Components](#react-server-components) lists the
  checks).
- **React Server Components** (`{ mode: "rsc" }`). React's client hydrates every client component
  on load, and the `island` export has no effect.

Keep interactive leaves small today. Eligible leaves can also use Farm.js's React compiler for
direct state binding updates after their independent roots mount.

### Isolated boundaries

With isolated client hydration:

- **Sibling boundaries can mix all four strategies.** One boundary's trigger never hydrates
  another, and an interaction click is claimed and replayed once by the boundary that contains it.
- **Removing a boundary** cancels its pending observer, idle callback, or interaction listener.
- **Every rendering path uses the same metadata.** Farm.js uses the same isolated boundary metadata
  for Vite development, streamed or buffered SSR, and statically generated HTML.
- **Updates in development.** Updating a client module rerenders every live boundary created from
  that module without importing or replacing its server-owned layout; sibling boundary state stays
  mounted.
- **Route-wide fallback stays on the page.** If one page needs the route-wide fallback, that
  fallback stays on the page boundary, and the islands in its server-owned layout stay islands.

#### Island count limit

Farm.js also keeps graphs above four statically bounded islands route-wide. Data-dependent boundary
lists use the same fallback because their root count is unknown before streaming.

This measured guard prevents request, marker, root, and hydration overhead from growing past the
first observed crossover. The
[benchmark report](https://github.com/farming-labs/farm.js/blob/main/benchmarks/isolated-hydration/results/latest.md)
includes route-wide, isolated, and RSC controls with raw samples. The representative fixtures also
run route-wide and isolated hydration with Farm.js's experimental React compiler enabled, proving
both the initial hydration cost and repeated state-update cost of the combined path.

### Async pages and client components

A page or layout can be an `async` server component and still render `"use client"` components that
work in the browser:

```tsx
import { StarButton } from "./star-button";

export default async function RepoPage() {
  const repo = await getRepo();
  return (
    <main>
      <h1>{repo.name}</h1>
      <StarButton initialCount={repo.stars} />
    </main>
  );
}
```

React cannot run an `async` component in the browser, so the page itself stays server-rendered and
never ships to the client. Each eligible client boundary it renders hydrates as its own island, with
the props the server passed it. Slow content in a `<Suspense>` boundary of the page doesn't hold up
the client components around it: one that hydrates on load does so as soon as it has arrived.

A link opens such a page the same way, in `farm dev` and in production: it shows with its
`<Suspense>` fallbacks as soon as the rest of it has arrived, and the slow content takes their place
when it is ready. A page that hydrates as a whole, renders route slots, or has `defer()` data shows
when all of it has arrived.

This works by default in React apps; it does not need `experimental.isolatedClientHydration`. The
same applies to a page or layout, async or not, that renders an `async` server component: all of its
client components hydrate as islands, inside that component and around it.

It also applies to a page or layout that needs the request, itself or in one of the app's server
components that it imports. Only the server has the request, so their code never runs in the browser:

- `cookies()`, `headers()`, `getCspNonce()`, `getCurrentRequest()` and `after()`
- `getMiddlewareContext()`, `getMiddlewareData()` and `getMiddlewareValue()`, and the helpers that
  take `props.middleware`, such as `getFromMiddleware()`
- `getTheme()` and `getThemeSnapshot()` from `@farm.js/core/theme/server`

A synchronous page still hydrates as a whole when its async components are inside `<Suspense>`, or not
in every render, and the page needs its own code in the browser: it has an event handler or a hook, or
passes a function or JSX to a client component. The async components then stay server HTML, without
their client components. Move that code into a client component, or make the page `async`, to hydrate
those too.

Navigating away cancels pending island work and unmounts its roots without waiting for hydration.
React's early-update diagnostic during that synchronous cancellation is expected; hydration
mismatches, updates to live roots, and other errors are still reported.

#### Under a layout that hydrates as a whole route

Under a layout that hydrates as a whole route, such as one that wraps the app in a client provider,
the async page hydrates inside the layout's React tree instead. So does an async layout around the
same page. The layout with the provider can be `async` itself:

```tsx
export default async function RootLayout({ children }) {
  const session = await getSession();
  return (
    <html lang="en">
      <body>
        <Providers session={session}>{children}</Providers>
      </body>
    </html>
  );
}
```

Farm.js resolves the page or layout on the server into its elements and client-component
references, and embeds that tree in the HTML. The browser rebuilds it in the React tree of the
layouts, so the client components read their context and share their state. In that tree:

- Server JSX passed to a client component, as `children` or any other prop, stays server output.
- A server component can call the hooks that React Server Components support: `use()` with a
  promise, such as `searchParams`, `useId`, `useMemo`, `useCallback` and `useDebugValue`. The React
  Compiler can compile it.
- Suspense content streams in. The layouts and the rest of the page hydrate before slow content
  arrives, so a menu in the header works while part of the page still loads. Route slots, `defer()`
  data and slow content inside a part that stays server HTML make them wait for all of the page.
- A link shows the page before its slow content arrives, with the fallbacks in its place. A layout
  that stays keeps what it shows until its own slow content has arrived. A page without client
  components, which those layouts keep as HTML, shows the same way.
- In [islands mode](/docs/server-rendering/islands), a page under such a layout hydrates, and shows
  after a link, when all of it has arrived.
- The tree is rebuilt after client navigation between pages of that layout.

A synchronous layout can hydrate as a whole and still render an `async` component inside
`<Suspense>`, such as a user menu in the header. React cannot run that component in the browser when
the layout renders for the next page, so the browser rebuilds this layout from its tree, too. That
needs a layout without its own code in the browser: no event handler or hook, no component from a
package, and only strings, numbers, arrays, plain objects and JSX as the props of client components,
written out in the source. In any other layout, the `async` component shows its fallback after a
client navigation. Move such code into a local `"use client"` component, or make the layout `async`.

A part the server cannot describe this way stays server HTML whose own client components hydrate as
islands. Such a part is a server component that reads a context or calls another hook, or a client
component whose props do not serialize. So is a component from a package that calls such a hook:
render a provider from a package in a local `"use client"` module (a `providers.tsx`). When such a
part is around the pages of a layout, the pages do not read its context, and Farm.js logs the
component and the reason.

That HTML sits in an `<f-html>` element with `display: contents`, so it lays out as if the wrapper
were not there. Child selectors on its parent (`> *`, `:first-child`, Tailwind's `divide-x`,
`space-y` and `first:`) match the wrapper instead of the part.

Farm.js's `Link` needs no wrapper: it resolves to the anchor it renders, which the router navigates
and prefetches without hydrating it.

#### Island limits

Islands have the same limits as
[islands without server components](#islands-without-server-components):

- **Props must be serializable.** Plain data crosses, and so do `undefined`, `Date`, `Map`, `Set`,
  `BigInt`, `URL`, typed arrays and promises. So does server-rendered JSX, as `children` or another
  prop (`<Tabs><ServerList /></Tabs>`): it arrives as its rendered elements, and the client
  components in it join the island and read its context. Functions and class instances do not
  cross. A client component that gets one keeps its server HTML, and Farm.js logs it once.
- **Named exports.** A client component must export each component by name
  (`export function Name`, `export { Name }`, `export { Name } from "./name"`, or
  `export default`), not through `export *`.
- **Route-wide providers.** An integration provider that wraps the whole route, and does not
  declare `islands: true`, keeps its routes route-wide.

When one of these applies, the route stays server-rendered, its client components are not
interactive, and Farm.js logs a warning naming the module and the reason. Fix the reason, or render
the interactive part from a synchronous page.

Preact, Solid, Vue, and Svelte keep async pages server-only.

#### Tables, lists, selects and SVG

A client component directly inside `<table>`, `<thead>`, `<tbody>`, `<tfoot>`, `<tr>`,
`<select>`, `<optgroup>`, `<datalist>`, `<svg>`, `<ul>` or `<ol>` cannot have an `<f-island>`
around it. The HTML parser moves or drops it there, and `ul > li` selectors stop matching.

Farm.js makes the outermost such element the island instead, so the browser gets the same table,
options, SVG shapes and list items as under React Server Components. The element's server-rendered
parts travel as a server tree, so moving `"use client"` up to a component that renders the whole
element is still the cheaper choice for a large table.

Inside a `<td>`, `<th>`, `<caption>`, `<li>` or `<foreignObject>`, a client component is an island
of its own.

Farm.js looks through your server components for these elements, such as a `Table` and a `TableBody`
that render a `<table>` and a `<tbody>` around their children. It does not look into installed
packages. Render a table from one, with its rows, in a local `"use client"` component.

#### Whole-page hydration in islands mode

In [islands mode](#react-server-components) every page is a server component, so hydrating a page
whole would ship its module and its server-only imports to the browser. Islands mode never does
that:

- `farm build` fails and names each page, the reason, and how to restructure it.
- `farm dev` logs the same error and serves the page without client JavaScript.

#### Client components from packages

Client components that come from a package, such as the icons in `lucide-react`, cannot be isolated
yet. An async page renders them as static HTML and still hydrates its own client components as
islands, and Farm.js logs which packages it left static.

In islands mode they hydrate as islands too, and a layout can render a provider straight from a
package. See [Islands mode](/docs/server-rendering/islands#providers).

### Islands without server components

`"use client"` also remains available in a normal React SSR application. Set
`experimental.isolatedClientHydration` to `"analyze"` to audit which local client components Farm.js
can split without changing runtime behavior, or to `"enabled"` to hydrate them as islands. See
[Isolated client hydration](/docs/configuration#isolated-client-hydration) for the modes and safety
rules.

Some routes keep the route-wide root:

- Unsupported routes keep the existing route-wide ownership model.
- This experiment is disabled when RSC owns the route.
- So does a layout that gives its pages to a client component, such as
  `<Providers>{children}</Providers>`: the pages read its context.
- Integration providers also keep the route-wide root unless they declare `islands: true`: that
  they can be created again around each island.

## React Server Components

Turn on server components in `farm.config.ts`. Pages and layouts are then server components, and
`"use client"` marks client components.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  serverComponents: true,
});
```

`serverComponents: true` is the same as `serverComponents: { mode: "islands" }`, Farm.js's own
engine. It needs no extra packages. To run React's own engine instead, opt out with
`serverComponents: { mode: "rsc" }`: `farm dev`, `farm build`, and `farm start` then run Farm.js's
RSC pipeline on the official `@vitejs/plugin-rsc`.

Both modes share the authoring rules on this page, so switching between them is a one-line change.
The same contract tests (`tests/e2e-server-components`) run against both, in development and in
production builds. `benchmarks/server-components-payload` compares what each mode sends.

### Upgrading from earlier releases

- **The key moved out of `experimental`.** Before 0.2.0 this key lived under `experimental`.
  `experimental.serverComponents` still works and logs a deprecation warning; setting both to
  different engines is an error.
- **`true` now means islands mode.** Earlier releases read `serverComponents: true` as
  `{ mode: "rsc" }`, and an app without the RSC packages ran without server components. Such an app
  now runs in islands mode: a component that uses state, effects, or event handlers needs
  `"use client"` (or a parent client component) to hydrate. Set `{ mode: "rsc" }` to keep React's
  engine.

### Islands mode

Islands mode is Farm.js's own engine
([RFC 0003](https://github.com/farming-labs/farm.js/blob/main/rfcs/0003-islands-server-components.md)),
built on [islx](https://github.com/farming-labs/islx), its renderer-agnostic wire format. It
renders on Farm.js's normal pipeline, sends static output once as HTML, and hydrates only client
components. See [how islands mode uses islx](/docs/server-rendering/islands), and how it runs
libraries written for RSC.

Islands mode needs none of the RSC packages and is experimental.

- **Client components hydrate while the page streams.** One above slow Suspense content is
  interactive before that content arrives, in `farm dev` and in production.
- **Server output stays in place.** A client component that receives server output (`children`, or
  any element prop) keeps that output as a slot of the existing HTML instead of receiving it again.
- **Client components inside that output are its descendants,** as in RSC. They read its context (a
  client provider in a page, around server content, reaches the consumers in it) and keep their own
  state. Output it does not render at first (a tab, a closed panel) is there when it does.
- **`useId`** returns the ids in the server HTML, unique across client components.
- **Stylesheets.** A stylesheet that a server page, layout or server component imports (plain CSS
  or a CSS module) goes into the app's one stylesheet in production, though the module itself stays
  on the server.

#### When client components hydrate

In islands mode a page loads React and Farm.js's client runtime when it first needs them.

A client component without an `island` export waits for a click when its code provably does nothing
before one:

- it uses no effect, `ref`, form field, or handler other than `onClick` and `onSubmit` (a handled
  link only with a `#` link), and
- it imports nothing but React and the app's own files that pass the same checks.

Copy buttons, like buttons, menu toggles and tables of contents usually qualify. Anything else
hydrates at load, and an explicit `island` export always wins (see
[Deferred route islands](#deferred-route-islands)).

A layout that hydrates as one root (a client provider around the pages) waits the same way when
every client component inside it, on the page too, passes. It hydrates when the pointer reaches
one of its links, so the click's navigation updates it.

A page whose client components all wait, or that has none, starts with a 2.4 KB script. It fetches
the runtime once the page is idle, without running it, and runs it when:

- one of its client components is clicked, pressed or focused
- one that waits for `"visible"` or `"idle"` is due
- the pointer reaches a link
- a form gets focus

A click made before then is held and replayed once the component has hydrated, and a `<form>`
written in a server component posts natively until the runtime runs.

An app with client plugins, a `src/client.ts`, or `docs` loads the runtime on every page.

On `benchmarks/server-components-payload`, with no change to the app, docs, blog, guide and shop
pages run 2.4 KB of JavaScript and fetch 27.6 KB in all (`"rsc"`: 71.0 KB). See
[how the two modes compare](/docs/server-rendering/islands#how-it-compares-with-react-server-components).

#### Layouts that hydrate as one root

A layout hydrates as one root with its pages when it gives them to a client component, such as
`<Providers>{children}</Providers>`. It can be `async`, and the provider can be in one of its
server components.

Pages under such a layout hydrate inside its tree, so their client components read the provider's
context. So do:

- a Markdown page's MDX components
- client components that declare a deferred `island` strategy: inside the tree they hydrate with
  the layout instead of waiting

That layout, and the other server layouts on its pages, render as server trees too. The browser
rebuilds them from the HTML, so their modules and their server-only imports never reach it, and a
navigation keeps the provider's state.

A server tree cannot describe a server component that calls a hook which React Server Components do
not have, such as `useContext`. A layout with such a component around its pages keeps its client
components as islands instead, and the pages do not read the provider's context. Move the hook into
a client component.

#### Client navigation

A client navigation sends only what the browser does not already have:

- **Kept layouts.** A client navigation leaves out the layouts the browser keeps: the server
  renders the page and any layout that changed, so a layout's client state survives and its HTML is
  not sent again. `router.refresh()` and full loads render every layout.
- **Large prop values.** A large prop value (512 bytes of JSON or more, such as a navigation tree)
  travels once, keyed by its content. Client components that share it share one copy, and a client
  navigation leaves out the values the browser already holds.
- **Pages under a layout that hydrates as one root** (a client provider around the pages) send
  their large prop values once too, in the payload their client components rebuild from. When the
  browser already renders that layout, a navigation to such a page carries only that payload: the
  browser rebuilds the page in the layout's React tree, so the server leaves out the page's HTML.

A layout the browser keeps still runs on the server on that navigation, and only its markup is left
out. A `redirect()`, `notFound()` or auth check in it answers the navigation as it would a full
load. The build skips that run only for kept layouts it proves cannot throw or read the request;
see [client navigation in islands mode](/docs/server-rendering/islands#client-navigation).

A client navigation streams too, in `farm dev` and in production. The browser shows the page with
its Suspense fallbacks as soon as the shell arrives, then each boundary as React completes it, and
hydrates the client components inside. Leaving the page drops the rest of the response. A page under
a layout that hydrates arrives whole.

A PPR route caches each segment under its own key next to the full page, and sends every value so
the cached HTML suits any browser; a prerendered page always sends the whole document.

#### Server actions and forms

`"use server"` functions work from forms, with or without JavaScript, and from client components,
in `farm dev` and in production.

- **Passing and declaring actions.** A server component can pass one to a client component as a
  prop, and can declare one inline: an `async` function with `"use server"` as its first statement
  may read the component's variables.
- **Sealed variables.** Those variables travel with the action sealed (AES-GCM, bound to the
  action) rather than as form fields the browser could read or change. Every instance of one build
  shares the sealing key; set `ISLX_ACTIONS_KEY` to keep forms on open pages working across
  deploys.
- **Forms without a page load.** A `<form>` written in a server component posts its action without
  a page load once JavaScript runs.
- **Pending state.** A client component inside that form (a submit button) reads its pending state
  with `useFormStatus` from `react-dom`. Islands mode points that import at islx's, which reports
  the server form's submit and is React's anywhere else. A namespace call
  (`ReactDOM.useFormStatus()`) reads only a form React renders.
- **After the action.** After an action called from JavaScript, the page refreshes, as the form
  posted without JavaScript would show it. Islands still on the page keep their state and get their
  new props, and a `redirect()` from the action becomes a client navigation. A
  [server query](/docs/server-queries) read by `useServerQuery`, `fetchServerQuery` or
  `prefetchServerQuery` only updates its data: the page does not refresh. The not-found page and
  error pages do not refresh after an action either, as they would load again as a document.
- **When the page is gone.** An action may delete what its page shows, or sign the visitor out. A
  component that called it still gets the result, and the page then shows what it renders now: its
  `notFound()`, its `redirect()` or its error page. A form posted without JavaScript leads there
  directly.

#### Props and action arguments

Props and action arguments are not limited to JSON:

| Value                                                                                                | What arrives                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `undefined`, `NaN`, `Infinity`, `-0`, `BigInt`, `Date`, `Map`, `Set`, typed arrays and `ArrayBuffer` | The value itself.                                                                                                                                                                                                   |
| `URL` and `RegExp`                                                                                   | The value itself, in islands mode only. RSC does not support them.                                                                                                                                                  |
| A promise passed unawaited                                                                           | The promise. The client component reads it with `use()` inside a Suspense boundary, works before it settles, and gets the value with its types when it streams in. A rejection arrives without the server's reason. |
| Functions other than server actions, and class instances                                             | Nothing: they do not cross. A client component given one keeps its server HTML and is not hydrated.                                                                                                                 |

### The RSC pipeline

This section covers React's own engine, `serverComponents: { mode: "rsc" }`.

#### Installing the RSC packages

When its packages are missing, `farm dev` and `farm build` install them with the app's package
manager:

- `@farm.js/plugin` at the installed `@farm.js/core` version
- `@vitejs/plugin-rsc`, `react`, `react-dom` and `react-server-dom-webpack` at the exact versions
  the plugin requires

Commit the updated `package.json` and lockfile.

- **pnpm workspaces.** In a pnpm workspace, Farm.js adds these dependencies to the app and passes
  `--workspace-root` only when the app is the workspace root.
- **CI.** In CI (`CI` is set) nothing is installed, and the build fails with the command to run.
- **Anywhere else** the build must not change dependencies, set `FARM_SKIP_RSC_INSTALL=1`.

Fast Refresh works in development without more setup; an app that installs `@vitejs/plugin-react`
gets its own copy instead of Farm.js's.

#### Turning on server actions

`"use server"` functions need `experimental.serverActions: true` here, which islands mode doesn't.
Without it, forms and client components can't call them, and `farm dev` and `farm build` print a
warning that names each file with such a function.

#### Vite config and build output

The app's `vite` options and plugins apply as in other Farm.js apps, and so does built-in Tailwind.
The build goes to the deploy target's output directory, so `farm start` and platform deploys work
unchanged. On the `node` target, the build keeps gzip and also writes Brotli copies of client
scripts, stylesheets, and prerendered pages with their payloads, of 1 KB or more. Scripts and
stylesheets also get Zstandard copies when the build runtime supports them.
The server [selects a copy by `Accept-Encoding`](/docs/deployment#static-file-compression).

A `vite.config.ts` built with `defineConfig` from `@farm.js/plugin/rsc` and the `vite` CLI keeps
working, as in the
[`rsc-demo` example](https://github.com/farming-labs/farm.js/tree/main/examples/rsc-demo).

#### Features the RSC pipeline does not run yet

The RSC pipeline (`serverComponents: { mode: "rsc" }`) does not run every Farm.js feature yet:

- **Request-gating config stops the app.** `auth`, `integrations`, `routeRules`, `context`, and
  `security.csp` decide what a request may see or receive. Running the app without them could
  expose what they protect, so `farm dev` and `farm build` stop with an error that names them,
  including when a layer (`extends`) or a plugin's `configure` sets them.
- **Plugins run only some hooks.** Farm.js `plugins` run only their `configure` hook, in `farm dev`
  and `farm build`, and their [`client` hooks](/docs/plugins/client), in the browser, next to the
  app's `src/client.ts`. The rest of a plugin, from its `runtime` hooks to its routes, is ignored,
  and so are `storage`, `schema`, `cron`, `workflows`, `docs`, `openapi`, `observability`, and
  `notFound.component`, with a warning. For a custom 404 page, add `src/app/not-found.tsx`.
- **Plugins with server hooks still load in production.** The production server still loads the
  plugins that have server hooks, as `farm dev` does, so what such a plugin does when it's created
  runs there: `bot()` keeps its settings for `verifyBot()`, for example. The build takes those
  entries, and only the bindings they use, from the `plugins` array in `farm.config.ts`, so declare
  it directly in `defineConfig({ plugins: [...] })`.

Islands mode renders on Farm.js's own pipeline, so it runs all of these.

Before this flag ran the RSC pipeline it only switched off isolated hydration, so some apps set it
without using React Server Components. If such an app uses `auth`, `integrations` or another
feature above that RSC cannot run yet, nothing is installed and it keeps running without React
Server Components, with a warning that says why. `{ mode: "rsc" }` is always treated as a
deliberate choice. `farm doctor` reports which way an app goes.

#### Route contract

Both setups, `farm.config.ts` with the `farm` CLI and a `vite.config.ts` with the `vite` CLI,
follow the same route contract.

**Static pages.** A page that opts in to static rendering, as in
[Static rendering](#static-rendering), is prerendered at build time together with its RSC payload.
A dynamic route lists its paths with `generateStaticParams()`.

- Client navigation fetches the payload at `<page>.rsc` (`/index.rsc` for `/`), so a prerendered
  page navigates without reaching the server.
- A page that any middleware may handle stays server-rendered, because middleware never sees a
  static file.
- `headers()` rules that match the page apply to its file. Vercel, Netlify and Cloudflare send them,
  and so does a Node.js, Bun or Deno server. On other targets such a page stays server-rendered, as
  does a page whose rule sets a cookie.
- With i18n a static page prerenders at each URL that names its locale (`/fr/about`, below the base
  path). A URL without a locale (the default locale's under `"prefix-except-default"`) redirects
  visitors whose cookie or `Accept-Language` picks another locale, so it stays server-rendered
  unless `detection` is off. `routing: "none"` prerenders nothing.
- A page that asks to be static and fails to render fails the build.

**Revalidation.** Pages with `revalidate` render on each request and get the same `Cache-Control`
as in other Farm.js apps (see [ISR-style revalidation](#isr-style-revalidation)). It applies on the
HTML, on the Flight payload, and on `<page>.rsc` alike, so a CDN serves the page and its client
navigations; the pipeline keeps no revalidating cache of its own. A static page that renders on
request instead of prerendering gets the same policy.

- Unlike other Farm.js apps, which keep a render that suspends private, the page streams with its
  policy set before it does, so Suspense content and an error boundary that catches inside it are
  part of the shared response.
- A request read in `generateMetadata` or in an `async` page or layout makes the page private, as
  in other Farm.js apps, but a read in a component that renders while the page streams is not seen.
- A shared request has no cookie or `Authorization` header to read (either makes it private), but
  its other headers, such as `Accept-Language` or the client address, are one visitor's, so do not
  render them in a page that revalidates.

**Metadata.** Layouts and pages resolve `metadata`, `generateMetadata()`, and viewport exports in
the same order and with the same title templates as other Farm.js apps, and the server renders the
same head tags.

- A client navigation sets the next page's title and replaces the tags Farm.js rendered from
  metadata (description, canonical and alternate links, robots, Open Graph, JSON-LD) with that
  page's, as other Farm.js apps do. Tags your components render (React 19 `<meta>` and `<title>`)
  stay React's.
- [Metadata route files](/docs/routing#application-metadata-routes) (`sitemap.ts`, `robots.ts`,
  `manifest.ts`, `llms.ts`, `llms-full.ts`) and `opengraph-image` and `twitter-image` files are
  served as in other Farm.js apps. The head names the nearest manifest and images unless the
  metadata sets them.

**Images.** `<Image>` follows the app's `images` config. Without `sharp`, `provider: "auto"` keeps
original image URLs, and the optimizer at `images.path` runs only when it can.

**Root layouts.** A root layout that renders `<html>` owns the document, as in Next.js, and the
browser hydrates the whole document.

**Base path.** Under a [`basePath`](/docs/configuration#application-base-path), pages answer below
it as in other Farm.js apps. With `basePath: "/console"`:

- `app/about/page.tsx` serves `/console/about` and its payload `/console/about.rsc`.
- `<Link href="/about">` renders `/console/about`.
- A static page prerenders at its URL below the base path.
- As in other Farm.js apps, the page also answers at `/about`, and `redirect()` sends its target as
  written (with i18n, in the request's locale below the base path).
- With i18n the locale prefix is stripped too, so `/console/fr/about` matches `app/about/page.tsx`,
  which reads its locale with `getLocale()` (see Internationalization below).

Pages nested in folders that spell out the prefix, as RSC apps had to write them before
(`app/console/about/page.tsx`, or `app/[lang]/about/page.tsx` and
`app/console/[lang]/about/page.tsx` with i18n), keep their URLs and win over a page at the stripped
path: with both `app/page.tsx` and `app/console/page.tsx`, `/console` renders the latter.

A dynamic or catch-all folder at the root never takes the base path itself, so
`app/[[...slug]]/page.tsx` sees `/console/guides` as `guides`. When no page matches the stripped
path, the path as received is matched.

**Internationalization.** With [`i18n`](/docs/internationalization), each request resolves its
locale as in other Farm.js apps.

- **Server APIs.** `getLocale()`, `t()` and `format` from `@farm.js/core/i18n/server` work in
  pages, layouts, server actions, route handlers and middleware.
- **Locale redirects.** A page URL without a locale redirects to the one the visitor's cookie or
  `Accept-Language` picks, varying on those headers. With `trailingSlash: true`, a locale redirect
  goes straight to the page's trailing-slash URL.
- **Client components** read the locale the page rendered with: `useLocale()`,
  `useTranslations()`, and `<Link href="/about">`, which renders `/console/fr/about` on a French
  page. A link to another locale loads a new document.
- **`redirect()`.** `redirect("/about")` from a French page, server action or form sends
  `/console/fr/about`, as other Farm.js apps localize it. A target that names a locale, such as
  `redirect("/de/about")`, keeps it.
- **`lang` and `dir`.** Farm.js sets `lang` and `dir` on the document's `<html>`, also on the one a
  root layout returns, in place of the layout's own, as other Farm.js apps do. A root layout that is
  a client component or returns `<html>` inside another component sets them itself, for example
  `<html lang={getLocale()}>`.
- **Alternate links.** The head carries `hreflang` alternate links for each locale and
  `x-default`, absolute on the route's `metadataBase` or the request's origin (forwarded headers
  only with `server.trustProxy`), as in other Farm.js apps. A prerendered page has no request, so
  without `metadataBase` its alternates name paths.
- **Agent files.** `llms.txt` and `sitemap.xml` list each page once, at its unprefixed URL, as in
  other Farm.js apps.

**Trailing slashes.** Pages follow [`trailingSlash`](/docs/configuration#trailing-slashes) as in
other Farm.js apps:

- By default `/about/` redirects (308) to `/about`.
- With `trailingSlash: true`, `/about` redirects to `/about/`, `<Link href="/about">` renders
  `/about/`, and its payload is `/about/index.rsc`.
- A payload request at the other spelling redirects to the canonical page's payload.
- A static page prerenders at its canonical URL, and `sitemap.xml` and `llms.txt` list each page at
  that URL.

**Redirects, rewrites and headers.** The config
[`redirects()`, `rewrites()` and `headers()`](/docs/configuration#route-rules) apply in `farm dev`
and in production as in other Farm.js apps:

- Redirects answer before any route or middleware.
- A rewrite applies only where no page, API route, route file (`sitemap.ts`, `robots.ts`,
  `manifest.ts`, `llms.ts`, `llms-full.ts`), metadata image or generated agent file (`llms.txt`,
  `sitemap.xml`, `robots.txt`) answers.
- Headers apply to whatever answers, API routes, agent files and redirects included; a response
  middleware let through keeps `Cache-Control: private, no-store`.
- A payload request matches as its page, so a client navigation follows a redirect to the
  destination's payload.
- A static page any of them matches renders on each request instead of prerendering.

A client that loaded an older deployment and fetches a prerendered payload from a newer one does not
get the deployment-mismatch reload that a server-rendered payload triggers.

## Automatic optimized boundaries

Automatic optimized boundaries are a React-only experiment and are not applied to Preact, Solid,
Vue, or Svelte routes.

Farm.js can experimentally render large, non-interactive Server Component regions through the
native Strata renderer. Enable the flag once in `farm.config.ts`:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  serverComponents: { mode: "rsc" },
  experimental: {
    optimizedBoundary: true,
  },
});
```

Application components remain ordinary JSX:

```tsx
export default function ArticlePage() {
  return (
    <article className="prose">
      <h1>Representation-aware rendering</h1>
      <p>Farm.js selects this host-only region automatically.</p>
    </article>
  );
}
```

Farm.js evaluates eligible host-element trees on the server and uses Strata only when the region is
large enough to benefit. Trees containing Client Components, event handlers, refs, unsupported
elements or attributes, unsafe URLs, or other uncertain values retain normal React rendering. The
flag does not require an application boundary component or a direct Strata dependency.

The current Strata runtime uses a native Node binding. Keep this experiment on Node deployments
until a Wasm or JavaScript fallback is available for edge and Cloudflare worker targets.

## Standalone HTML responses (local experiment)

[`@farm.js/mini`](https://github.com/farming-labs/farm.js/tree/main/packages/farm-mini)
serves public pages without a client script. Point `pages` at a directory and the
file path gives each page its URL. For example, `src/app/page.jsx` serves `/` and
`src/app/docs/start/page.tsx` serves `/docs/start`.

Install it with `npm install @farm.js/mini@beta`. File routing needs `0.1.0-beta.1` or newer.
The [example](https://github.com/farming-labs/farm.js/tree/main/examples/mini) uses React,
`tsx` and `"jsx": "react-jsx"` in `tsconfig.json`.

```tsx
// src/app/docs/start/page.tsx
export const metadata = { title: "Pages & layouts" };
export const markdown = "# Pages & layouts\n\nCreate a `page.tsx` file.";

export default function Page() {
  return <h1>{metadata.title}</h1>;
}
```

For a fixed set of public docs, let Node.js serve the pages. Mini renders each one
at startup. The same metadata supplies the canonical URL, Open Graph tags, WebPage
JSON-LD, `/sitemap.xml`, `/robots.txt`, `/llms.txt` and `/llms-full.txt`. Mini has no
layouts, so describe the site in `metadata`. It takes your public origin as `url` and the
fields a root layout exports. Each page's own fields go over them.

```ts
// server.ts
import { createServer } from "node:http";
import { createHandler } from "@farm.js/mini/node";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

const docs = await createHandler({
  metadata: {
    url: "https://example.org",
    title: { default: "Example docs", template: "%s | Example docs" },
    openGraph: { images: "/og.png" },
  },
  pages: "./src/app",
  renderer: { createElement, renderToString },
});

createServer(docs).listen(3000, "127.0.0.1");
```

Run `npx tsx watch --include "src/app/**/*" server.ts`. The host compiles JSX.
Mini scans the directory once at startup. It also accepts compiled JavaScript
and plain TypeScript. Relative paths start at `root`, which defaults to the working
directory. Use a file URL to resolve from a module instead.

Route groups such as `(guides)` add no URL segment. Mini skips hidden folders,
`_private` folders, `node_modules` and symlinks inside the tree. Put a shared
`not-found.tsx` at the root for missing pages.

Add a folder named `[id]` to render any user on request. At `/users/ada`, both
functions receive `{ params: { id: "ada" } }`.

```tsx
// src/app/users/[id]/page.tsx
import type { PageProps } from "@farm.js/mini/node";

type Props = PageProps<"/users/[id]">;

export function generateMetadata({ params }: Props) {
  return { title: `User ${params.id}` };
}

export default function User({ params }: Props) {
  return <h1>User {params.id}</h1>;
}
```

A fixed `users/new/page.jsx` wins over `[id]`. Use `[...slug]` for one or more segments
or `[[...slug]]` for zero or more. Mini joins the segments with `/` and uses `""` for
an absent optional slug. A fixed path can also render on every request by exporting
`const dynamic = "force-dynamic"`. Request-time pages are public. Mini sends
`Cache-Control: private, no-store` and leaves them out of its sitemap, agent indexes
and MCP server.

For static export, add `export function generateStaticParams() { return [{ id: "ada" }]; }`
to the user page. This writes `users/ada.html`. The running server still accepts
`/users/grace`. Each parameterized page needs an explicit list for export, and
`force-dynamic` pages are omitted.

An exported `markdown` string adds a discoverable `/docs/start.md` alternate. A reader
can request the same text from `/docs/start` with `Accept: text/markdown`, or through
the read-only MCP server at `/mcp`. `/docs/start.md?outline` lists the headings, and
`?section=<id>` returns one section. Agents can ask the MCP server a question and read
only the section that answers it. Omit `markdown` to serve HTML alone. To preserve
existing URLs use `markdown = { path: "/files/start.md", content }`. Pass the text
of an existing index in `llmsTxt` to keep it.

For a bundled app or a Cloudflare Worker, import your pages and use a map such as
`pages: { "/docs/start": start, "/users/[id]": user }`. This skips filesystem discovery.
In a Worker, `export default { fetch: docs.fetch }` serves the same site. Use it
instead of Cloudflare's `httpServerHandler` bridge, which compresses each page a second time.
With a compatibility date before 2026-12-01, set the `nodejs_compat` flag.
The same handler runs on Bun and Deno.

Use `notFound` instead of a root 404 file and `redirects` for paths that moved.
`robotsTxt` serves your own rules, and `mcp: false` removes the MCP server. A page's
`metadata.lastModified` dates its sitemap entry. Mini compresses fixed pages and generated files
from 1 KiB up for clients that accept Brotli or gzip, once per encoding. For a static host,
`renderFiles` from the same entry takes the same page options and returns file names with
their bytes.

Keep private pages out of `pages`. Setting `metadata.robots` to `{ index: false }`
keeps a public page out of the generated lists and suppresses its Markdown alternate.
The page stays accessible. The host owns access control, any other routes and shutdown.
Mini leaves out Markdown split by token budget, per-crawler policies, generated social
images and localized routes. Use the full framework for those.

After saving a guide, call `await docs.revalidatePath("/docs/start")` in trusted
server code to render that page again. Pass a new page module as the second
argument when replacing its exports. The previous HTML and Markdown stay available
until the update succeeds. Mini also refreshes the generated lists if their entries
change. This affects only the current handler. Refresh dependent pages separately
and recreate the handler for a new shell, asset URLs or route list.

If your host already handles routing or needs access to the request, use `createApp`
to render the page yourself.

```ts
import { createApp } from "@farm.js/mini";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import * as start from "./src/app/docs/start/page.tsx";

const app = createApp({ renderer: { createElement, renderToString } });
export function GET() {
  return app.renderPage(start);
}
```

`createHandler` matches the URL and passes `{ params }` to the page. With `createApp`,
your host matches the URL, chooses the page module and passes any props explicitly,
as in `app.renderPage(user, { params: { id: "ada" } })`.

The renderer turns the component into HTML. For example, Preact apps can pass
`renderer: preact()` from `@farm.js/preact`.
Another UI library can supply its own server module with `renderToString` and
optionally `createElement`. Your build still compiles the component files.
Without a renderer, Mini escapes page text. Mini trusts renderer HTML, including
head markup. Sanitize untrusted content before returning markup.

In the running example, open **Getting started**. Edit a command in
`examples/mini/src/app/docs/start/page.tsx` and refresh `/docs/start`.
The same edit appears at `/docs/start.md`. Visit
`/users/grace` for a dynamic route and `/live` for a fresh request ID.

In the workspace only, build Rust for `@farm.js/mini/rust`
or Blood for `@farm.js/mini/blood`.
Missing bindings fail at app creation. See `packages/farm-mini/native/README.md` for commands.

For a Node.js HTTP server, import `createApp` from `@farm.js/mini/node`.
`await app.renderDocument(start)` returns a UTF-8 `Buffer` ready for `res.end`.
Use its `length` for `Content-Length`. Your host sets the status and
`Content-Type: text/html; charset=utf-8`. The `@farm.js/mini` entry returns an HTML string.
Both run the same page, renderer, validation and escaping on each call.

If your build already owns the HTML around each page, pass a trusted `shell`.
Create the app once and reuse it across pages. The Node writer encodes the fixed
parts of the shell once and writes each new article directly into its own UTF-8
buffer. Each call still runs the page and renderer with the props you supply.

```ts
import { createApp } from "@farm.js/mini/node";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import * as start from "./src/app/docs/start/page.tsx";

const app = createApp({
  renderer: { createElement, renderToString },
  shell: `<!doctype html><html lang="{{farm:lang}}">
    <head><meta charset="utf-8"><title>{{farm:title}}</title>{{farm:headHtml}}</head>
    <body><main>{{farm:bodyHtml}}</main></body>
  </html>`,
});
const html = await app.renderDocument(start);
```

Use `{{farm:bodyHtml}}` once. Put `{{farm:headHtml}}` before it if the renderer emits head
markup. You can repeat the language, title and `{{farm:description}}` slots in text
or quoted attributes. Provide a description if the shell uses it. Keep these values
out of scripts, styles, event handlers and URLs. Mini trusts the shell itself.

When using a shell with `createHandler`, put `{{farm:headHtml}}` in the head even
with a plain renderer. Mini inserts the public metadata there. Keep any existing
styles, scripts, title and description. Remove duplicate canonical and alternate links.

To try the separate Rust listener, run `pnpm --filter farm-mini-example build:server`
and `pnpm --filter farm-mini-example serve:native`. Open `/live` at the printed address.
Rust handles HTTP, routing and document output. Node runs React DOM in the same
process on each request. The example also serves a fixed public page at
`/docs/start` directly from Rust memory. Restart to refresh that page.

To try in-page navigation, use `pnpm --filter farm-mini-example serve:links`.
Follow **Live render**, then go back. The example fetches fresh HTML for those two
pages and lets the host update the visible content. Browsers without the Navigation
API or JavaScript follow ordinary links. Mini itself ships no browser runtime.

For a static-only site, the optional Rust example serves an explicit JSON export
from memory. Build the Rust writer as above, then run `pnpm --filter farm-mini-example export:static`
and `pnpm --filter farm-mini-example serve:static` with Rust installed. Open
`/docs/start` at the printed address. The listener has no live routes. Only export
trusted public content. Rebuild the export and restart the listener after changes.

## Choosing a mode

| Need                                   | Use                                     |
| -------------------------------------- | --------------------------------------- |
| User-specific data on every request    | `dynamic = "force-dynamic"`             |
| Stable docs, marketing, or policy page | `dynamic = "force-static"`              |
| Stable page with scheduled refresh     | `revalidate = 60`                       |
| Static shell plus dynamic holes        | `experimental_ppr = true` with Suspense |
