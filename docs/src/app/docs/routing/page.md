---
title: "Routing"
description: "Farm.js uses an app directory routing model with static routes, dynamic segments, catch-all routes, and typed navigation."
section: "Core"
---

# Routing

Farm.js uses an app directory routing model with static routes, dynamic segments, catch-all routes,
and typed navigation.

The examples on this page use the default React renderer. Solid uses `.tsx`/`.jsx` route files, Vue
uses `.vue`, and Svelte uses `.svelte`. The route tree and server contracts stay the same; see
[Renderers](/docs/renderers) for component conventions and feature compatibility.

## File routes

Page files under `src/app` map to URLs:

| File                            | URL           |
| ------------------------------- | ------------- |
| src/app/page.tsx                | /             |
| src/app/about/page.tsx          | /about        |
| src/app/about/page.mdx          | /about        |
| src/app/blog/[slug]/page.tsx    | /blog/:slug   |
| src/app/docs/[...slug]/page.tsx | /docs/:slug\* |

With Vue, the same routes use names such as `src/app/page.vue` and
`src/app/blog/[slug]/page.vue`.

With Svelte, use `src/app/page.svelte` and `src/app/blog/[slug]/page.svelte`.

In `farm dev`, the HTML includes the routes and layouts the page needs to start. The first
navigation or link prefetch that needs the full route manifest loads it as a separate module.

For larger apps, Farm.js sends each route's module path once and reuses it for that route's preload
list. When you add or remove a page, Farm.js refreshes the manifest before it reloads open pages.

## Programmatic routes

File routes cover most apps. Define routes in code instead when a URL can't be a folder, or when a
page and the endpoints it needs belong together. Export `defineRoutes` from `src/routes.ts` (or
`routes.tsx`, `farm.routes.ts`, `farm.routes.tsx`, and their `.js`/`.jsx` forms):

**src/routes.tsx**

```tsx
import { createEndpoint, defineRoutes } from "@farm.js/core";
import { z } from "zod";
import { ChangelogPage } from "./features/changelog/page";
import { listReleases, renderReleasesFeed } from "./features/changelog/releases";

export default defineRoutes(({ page, api }) => [
  page("/changelog", { component: ChangelogPage }),
  api("/changelog/feed.xml", {
    GET: async () =>
      new Response(renderReleasesFeed(await listReleases()), {
        headers: { "content-type": "application/rss+xml" },
      }),
  }),
  api("/changelog/releases.json", {
    GET: createEndpoint(
      {
        method: "GET",
        query: z.object({ limit: z.coerce.number().int().positive().default(20) }),
      },
      async ({ query }) => Response.json(await listReleases(query.limit)),
    ),
  }),
]);
```

- `api()` takes the same handlers a `route.ts` exports, one per method (`GET`, `HEAD`, `QUERY`,
  `POST`, `PUT`, `DELETE`, `PATCH`, `OPTIONS`): a plain `(request) => Response` or a
  `createEndpoint(...)` with request validation.
- Paths don't need the `/api` prefix that file API routes live under, and they can end in a file
  extension such as `/feed.xml` or `/data.json`.
- `page()` and `layout()` take a component plus the route options covered below: data, guards,
  search params, pending, error and not-found UI, and
  [route runtime](/docs/route-runtime) settings.
- Programmatic pages join the same route table as file routes, so generated route types,
  `PageProps` and typed links include them. Programmatic API routes are not in the generated API
  client types yet; use a file route under `src/app/api` when you need a typed client.
- `farm dev` applies edits to the routes file and the modules it imports while it runs.
  It reuses unchanged files when refreshing route types and updates `farm.d.ts` even when
  you remove the last `page()` call from a helper.

Prefer a file route when the URL maps to a folder. Reach for `defineRoutes` for colocated
features, URLs a folder can't express, and route lists generated from data or configuration.

### Routes files never reach the browser

A routes file holds server code: guards, `data` hooks, `staticPaths`, `generateMetadata`, API
handlers, and the database clients and credentials they import. The browser never loads it.

When a programmatic page or layout hydrates, its client copy imports only the module that defines
its `component` (and its `pending` component). Give every component its own module and import it
into the routes file:

**src/features/admin/page.tsx**

```tsx
export function AdminPage({ data }: { data: { users: string[] } }) {
  return (
    <ul>
      {data.users.map((user) => (
        <li key={user}>{user}</li>
      ))}
    </ul>
  );
}
```

**src/routes.tsx**

```tsx
import { defineRoutes } from "@farm.js/core";
import { AdminPage } from "./features/admin/page";
import { db } from "./lib/db";
import { requireAdmin } from "./lib/auth";

export default defineRoutes(({ page }) => [
  page("/admin", {
    component: AdminPage,
    guard: requireAdmin,
    data: { main: async () => ({ users: await db.listUsers() }) },
  }),
]);
```

Farm.js finds each component's module from the routes it evaluates on the server, so the route list
can be built any way you like: helpers, lists imported from other modules, definition objects, or
options assigned after `page()` returns.

The page's params, search, guard, and data run on the server, and the page hydrates from the props
the server resolved for the document.

#### What fails the client build

A client build fails when:

- **A hydrating page or layout's component has no module of its own.** It is declared in the
  routes file or another module that defines routes, computed there
  (`component: memo(AdminPage)`), or imported straight from a package. Move the component to its
  own module, or re-export the package component from one.
- **Several unrelated modules export the same component,** unless the routes file imports it from
  one of them.
- **A browser module imports a module that defines routes, or a component's imports reach a Node
  builtin.** Import the component, server function, or helper from its own module instead. The one
  exception is the action-only proxy that [route actions](#route-actions) get with Server Actions
  enabled.

A module defines routes when it holds route definitions in any shape (exported lists, objects or
maps of routes, routes kept behind a function) or calls `page()`, `layout()`, `api()`, or
`defineRoutes()`. A component module that imports one counts too.

Pages and layouts that don't hydrate ship no client code, so these rules don't apply to them.

Farm.js can't trace a route written as a plain object literal that no module exports. While such a
route exists, a component module is only accepted when neither it nor anything it imports could
build a route definition (an object with a route `kind`, or an imported route factory). Build those
routes with `page()` and `layout()`, or export them, if a component module is refused.

> **Migration:** earlier releases loaded the routes file in the browser and stripped its server
> options. Move components declared in a routes file into their own modules, and stop importing
> route definitions from client components. Programmatic pages with `params` or `search` now
> hydrate from server-resolved props, like pages with `guard` or `data`.

## Named slots and intercepted routes

An `@name` directory gives its owning layout another rendered node alongside `children`. Use slots
for independently composed areas such as activity panels, drawers, and modals. The slot name and
interception marker never become part of the public URL.

```text
src/app/feed/
├── layout.tsx
├── page.tsx
├── photo/[id]/page.tsx
└── @modal/
    ├── default.tsx
    └── (.)photo/[id]/page.tsx
```

The layout receives the `@modal` result as `modal`:

```tsx
import type { ReactNode } from "react";

export default function FeedLayout({
  children,
  modal,
}: {
  children: ReactNode;
  modal?: ReactNode;
}) {
  return (
    <main>
      {children}
      {modal}
    </main>
  );
}
```

A Vue layout renders the same slot with `<slot name="modal" />`. A Svelte layout takes it as a
snippet: `let { children, modal } = $props()` and `{@render modal?.()}`.

`default.tsx` renders when no page in that slot matches. When a client navigation keeps the layout on
screen, its slots show their pages for the new URL. A slot that shows the same page keeps its state.

The layout can be a Client Component, which may hide a slot and show it again. A server slot reaches
the browser as the HTML the layout rendered, so show it in the first render, or make its page a
Client Component.

Which page renders for the intercepted URL depends on how it is reached:

- **Client-side navigation.** A navigation from `/feed` to `/feed/photo/42` selects
  `@modal/(.)photo/[id]/page.tsx`, places it in the existing modal slot, and keeps the surrounding
  feed state alive.
- **Direct request or reload.** A direct request or browser reload at `/feed/photo/42` renders the
  canonical `photo/[id]/page.tsx` instead.
- **Refresh and history.** `router.refresh()`, Back and Forward render the entry again as it was
  opened: an open modal stays open over the page it was opened from, and a page stays a page.
- **Closing.** `router.back()`, `router.replace("/feed")`, or a link to the page below closes the
  modal. The address and metadata are that page's again. It keeps its scroll position as a modal
  opens and closes.

Interception markers are relative to the slot's owning route:

| Marker     | Target base            |
| ---------- | ---------------------- |
| `(.)`      | Same route level       |
| `(..)`     | One route level above  |
| `(..)(..)` | Two route levels above |
| `(...)`    | App root               |

Make an intercepting slot a Client Component when it needs event handlers such as closing a modal
with `router.back()`. Farm.js falls back to canonical document navigation if it cannot safely mount
the intercepted slot in the current page.

Apps on the RSC pipeline (`serverComponents: { mode: "rsc" }`) render no named slots yet, so their
layouts get no prop for an `@name` folder. `farm dev`, `farm build` and `farm doctor` name each one.
Islands mode renders slots.

## Dynamic params

**src/app/users/[id]/page.tsx**

```tsx
import type { PageProps } from "@farm.js/core";

export default function UserPage({ params }: PageProps<"/users/[id]">) {
  return <div>User: {params.id}</div>;
}
```

The route literal is checked against the generated application routes and narrows `params` to
`{ id: string }`. The same route-aware generic is available on `LayoutProps`, `LoadingProps`,
`ErrorProps`, `MetadataProps`, and `LayoutMetadataProps`. Omitting the generic keeps the existing
`Record<string, string>` behavior for gradual adoption.

Use `GenerateStaticParams` to check build-time paths against the same route:

```tsx
import type { GenerateStaticParams } from "@farm.js/core";

export const generateStaticParams: GenerateStaticParams<"/users/[id]"> = async () => [
  { id: "ada" },
  { id: "grace" },
];
```

The list is used only when the route renders statically. Add
`export const dynamic = "force-static";` (or a positive `revalidate`) to prerender one page per
entry. Without it, the route still renders on each request.

`farm build` names every route that exports a list and reads no request data (cookies, headers,
search params) as eligible for static rendering. It doesn't change how the route renders, since
imported code it can't inspect may still read the request.

For an optional catch-all such as `/docs/[[...slug]]`, omit `slug` or return `slug: []` to
generate the parent `/docs` page. Farm.js exposes that empty capture as `params.slug === ""`, the
same value produced by request-time routing. JavaScript callers that return `{ slug: undefined }`
or `{ slug: null }` are normalized to the same empty value; typed callers should prefer omission
or an empty array.

## Typed navigation

Farm.js writes the route union into the consolidated `src/farm.d.ts` declaration file. Link hrefs
and route component props accept real routes without widening everything to plain string. Link
hrefs can also include query strings and hash fragments.

### The Link component

**Client navigation**

```tsx
import { Link } from "@farm.js/core/client";

export function Nav() {
  return (
    <>
      <Link href="/about">About</Link>
      <Link href="/blog/farm-routing?from=docs">Routing</Link>
    </>
  );
}
```

- **Base path.** Internal `Link` hrefs stay app-relative: when `basePath: "/console"` is
  configured, `href="/about"` renders and navigates to `/console/about`. Do not add the base path
  to route hrefs yourself.
- **Custom URI scheme types.** For a reusable custom-scheme type, use
  ``ExternalHref<`customapp:${string}`>`` (or declaration-merge
  `LinkExternalUriSchemes` when the scheme should belong to the default `ExternalHref` union).
- **`javascript:` URLs.** A `Link` whose href is a `javascript:` URL renders without an `href`,
  and a click on it is ignored and logged, under React 18, React 19, and Preact alike, so an
  untrusted URL passed to `Link` cannot run script.

#### Link in Solid, Vue, and Svelte

Preact apps use the `Link` above through `preact/compat`. Solid, Vue, and Svelte each have their
own `Link` with the same props: `href` or a route pattern with `params`, `query`, `hash`,
`prefetch`, `prefetchDelay`, `replace`, `scroll`, `viewTransition`, `locale`, and
`trailingSlash`. Other attributes and event handlers go on the `<a>`.

```tsx
// Solid
import { Link } from "@farm.js/solid/bindings";

<Link href="/products/[id]" params={{ id: product.id }} prefetch="intent">
  {product.name}
</Link>;
```

```vue
<!-- Vue -->
<script setup lang="ts">
import { Link } from "@farm.js/vue/bindings";
</script>

<template>
  <Link href="/products/[id]" :params="{ id: product.id }" prefetch="intent">
    {{ product.name }}
  </Link>
</template>
```

```svelte
<!-- Svelte -->
<script lang="ts">
  import Link from "@farm.js/svelte/link";
</script>

<Link href="/products/[id]" params={{ id: product.id }} prefetch="intent">{product.name}</Link>
```

All three render the same anchor as the React `Link`, and the router does the rest: a click
navigates in place, and the anchor prefetches as `prefetch` says, in development and production.
The Solid `Link` checks `params` against the route pattern, as the React one does. Vue and Svelte
components are not generic over their props, so there `href` is typed and `params` is not checked
against it. A `javascript:` href renders without an `href`, so a click on it does nothing.

`@farm.js/svelte/link` is a `.svelte` file that your app's Svelte plugin compiles, so the package
carries a `svelte` export condition. A custom renderer gets the same anchor from
`resolveLinkAttributes`:

```ts
import { resolveLinkAttributes } from "@farm.js/core/renderer-client";

resolveLinkAttributes({ href: "/products/[id]", params: { id: 42 }, replace: true });
// { href: "/products/42", "data-farm-link": "", "data-replace": "", ... }
```

Spread the result onto an `<a>`. Values that are `undefined` mean the attribute is absent.

### Fragment links

Changing only the fragment preserves SPA state, honors push versus replace history, and does not
request route data again.

On `/docs`, both `#settings` and `/docs#settings` scroll to the anchor without loading
route data. Back and Forward between fragments keep the page mounted. Native
`hashchange` listeners still work. A different pathname, query string, or intercepted-route
context still performs route navigation.

Links scroll as they do in the browser. A link to the fragment the URL already has scrolls to it
again, without a new history entry. `#` and `#top` scroll to the top, and a page whose URL names no
element on it opens at its top.

### Native link behavior

Links keep the browser's own anchor behavior where it applies:

- **`<base target>`.** Links inherit the first `<base target>` in the document when the anchor has
  no target or an empty `target`. For example, `<base target="_blank">` opens links in a new tab,
  and `<a href="/about" target="_self">` navigates in the app, including in RSC mode.
- **Cancelled clicks.** A click handler can cancel link navigation with `event.preventDefault()`.
- **Downloads.** Native anchor behavior still takes precedence: links with a `download` attribute
  use the browser's download behavior, including when the attribute has no filename. A `Link` with
  a `download` attribute is handled by the browser instead of Farm.js's SPA router.
- **Other URI schemes.** Absolute URI schemes such as `mailto:`, `tel:`, `sms:`, and same-origin
  `blob:` URLs are passed through unchanged and are never prefetched as app routes. Literal custom
  schemes such as `customapp:open` are validated from their URI grammar and work without
  registration.
- **Relative URLs.** Relative navigation, prefetch, and shallow history URLs resolve against the
  current document in development and production. For example, `?tab=settings` from
  `/users/123?tab=profile` keeps `/users/123`, and `456` from `/users/123` resolves to
  `/users/456`.
- **Search-only `Link`s.** `<Link href="?tab=settings">` keeps the page it is shown on, also in a
  layout that several pages share. `query` and `hash` add to it, and `href="?"` clears the search.
  To change the `locale` as well, give the link a path.
- **Stylesheets and scripts in a React page.** A stylesheet or `<style>` with a `precedence`, and a
  `<script async src>`, also work on a page that a link opens. The page shows when its stylesheets
  have loaded. Both stay for later pages, as React keeps them.

### Prefetching

`Link` prefetches automatically according to its `prefetch` mode. With `useRouter()` from
`@farm.js/core/navigation`, you can call `router.prefetch(href)` explicitly or `router.refresh()`
to reload the current page data. Apps on the RSC pipeline (`serverComponents: { mode: "rsc" }`)
have no router prefetch, so `router.prefetch()` does nothing there.

**Links that skip prefetch.** Farm.js skips automatic prefetch for downloads and links that open in
another tab, window, or frame. This applies to every `Link` prefetch mode, including when the
target comes from `<base>`. `Link` also skips automatic prefetch when its destination has the
current path and query, even if the fragment changes. A different query can still prefetch.

**Viewport prefetch** drops queued work when a link scrolls away or unmounts, unless another
visible link still points to that destination. A link that comes back into view can prefetch
again. A pending viewport request is also cancelled:

- when a link's `href` changes while it waits. The new destination can prefetch when the link
  enters the viewport again.
- when the link switches to `prefetch="intent"` or `prefetch={false}`.
- in development, when the link leaves during the short scroll delay, which cancels the timer too.

Requests already in flight finish so a navigation can reuse them.

**Intent prefetches** are deduplicated while active. After an attempt settles, a later hover,
focus, or touch can retry while successful route data remains deduplicated by the router cache.

**Pages that never hydrate.** A `Link` prefetches the same way on a page that never hydrates, such
as a page with no client component or a server component in islands mode. It writes a mode other
than the default into its HTML (`data-farm-prefetch="intent"`, and `data-farm-prefetch-delay` for
a `prefetchDelay` other than 50ms), and the router follows it.

Its `replace`, `scroll={false}`, and `viewTransition` options apply to a click there too, in
development and production.

**Production islands builds.** In a production islands build, the client router loads when a
viewport-prefetch link in a hydrated island first nears the viewport, or on the first link hover,
focus, tap, or navigation, and then prefetches. `Link`s in server components follow their modes
once the router has loaded.

If a link with `prefetch="intent"` is still hovered or focused at that point, its `prefetchDelay`
starts then. Moving away before the router loads starts no request. When the delay ends, Farm.js
checks that the link is still in the document, still allows intent prefetch, and has the same
`href`. A new destination needs a fresh hover, focus, or touch.

**Plain anchors in production.** In production, hovering, focusing, or pressing a plain `<a>` can
load the route table and router before you click. Farm.js skips this work for downloads, links to
other tabs or frames, absolute URLs, URLs starting with `//`, and fragment-only links like
`#settings`. The next in-app link can still load the routing code before the click.

### Prefetch reuse

**After a change,** the next navigation fetches its page again, as a page fetched before the change
does not show it. This covers `router.refresh()`, server actions, `useMutation`, and calls that
write, such as `POST` or `DELETE`, through the [API client](/docs/api-client) or an integration's
client. After a change made with `fetch` alone, call `router.refresh()`.

**In development,** the page-data router reuses a successfully decoded JSON prefetch response when
navigation overlaps it with the same URL, interception origin, and active layout chain.

- Refreshes and different contexts fetch independently.
- Failed prefetches are retried by navigation.
- Cancelling a waiting navigation does not cancel its background prefetch.
- Deferred streaming responses keep independent requests and cancellation ownership; a waiting
  navigation starts its own request once the prefetch response headers identify a deferred stream.

**In production,** HTML navigation also reuses matching in-flight prefetches.

- Different interception contexts and deployment identities stay separate.
- Failed prefetches are retried by navigation.
- Refresh bypasses pending prefetches, and clearing the cache prevents their late responses from
  repopulating it.
- Cancelling navigation does not abort a shared background prefetch.

### Redirects and non-HTML responses

**Production HTML redirects.** When a production HTML request redirects, Farm.js hands the original
URL to a full document navigation so the browser preserves the redirect destination, fragments,
and push/replace history. Prefetching a redirect never navigates the page or caches destination
HTML under the original URL.

**Non-HTML responses.** A same-origin link whose response is not HTML, such as an RSS feed, JSON,
or a file served by an API route, is handed to the browser the same way, so it opens as its own
document. Prefetching such a link never caches it as page HTML.

**Development page-data redirects.** When development page data redirects (a `redirect()` or
thrown 3xx `Response` from the page, its layouts, metadata, or route data, or route middleware that
redirects), the router continues the navigation at the target instead of reloading the document.

- The target takes the history entry the redirecting URL would have had and inherits its fragment
  unless the target has its own.
- A cross-origin target, or a chain of more than 20 redirects, becomes a document navigation.
- Prefetching such a link neither caches nor reports the redirect.

## Lightweight router helpers

Use the lightweight router when client components, layouts, breadcrumbs, tabs, or tests need to
match app routes without adding a separate routing library.

**src/lib/router.ts**

```ts
import { createFarmRouter } from "@farm.js/core/router";

export const router = createFarmRouter(["/", "/dashboard", "/users/[id]", "/docs/[[...slug]]"]);
```

```ts
const match = router.match("/users/ada?tab=settings");

if (match) {
  console.log(match.route.path); // /users/[id]
  console.log(match.params.id); // ada
}
```

Build hrefs from the same route patterns:

```ts
const href = router.build("/docs/[[...slug]]", {
  slug: ["core", "routing"],
});
```

This returns `/docs/core/routing`.

Client components can pass the same route list to `useRouter` when they want current route params:

```tsx
import { useRouter } from "@farm.js/core/client";

export function CurrentUserTab() {
  const router = useRouter({
    routes: ["/users/[id]", "/users/[id]/settings"],
  });

  return <span>{router.params.id}</span>;
}
```

### Matching rules

- **Optional catch-all params** can be omitted.
- **Static routes win** over dynamic routes.
- **Route groups** such as `(marketing)` do not appear in the URL.
- **Each segment is decoded once.** Route matching decodes each URL path segment once before
  comparing static names or exposing `params`. Route names remain literal (including `%`), and
  malformed percent escapes remain literal instead of aborting the request.
- **Active descendants.** For navigation state,
  `router.isActive(pattern, pathname, { exact: false })` also matches descendants after dynamic
  segments, such as `/users/42/settings` for `/users/[id]`.

These matching rules also apply with experimental React Server Components enabled. Farm.js prepares
page precedence when the route entry initializes, so filesystem discovery order cannot make
`/users/[id]` hide `/users/new`. Optional catch-all pages match both their parent URL and deeper
paths.

### Route pattern rules

Route patterns, and the params you supply for them, must follow these rules:

- **Browser-stable patterns.** Programmatic route patterns must remain stable when a browser parses
  their URLs. Farm.js rejects dot-only segments, encoded path separators or control characters,
  and raw backslashes instead of building a URL that the browser would canonicalize to a different
  route. Ordinary encoded static segments such as `/files/hello%20farm` remain supported. Params
  you pass to `router.build()` or a `Link` follow the same rule: a `.` or `..` value throws.
- **Catch-alls come last.** A required or optional catch-all must be the final URL segment. Farm.js
  reports paths such as `docs/[...slug]/edit/page.tsx` during route discovery because the
  catch-all would otherwise consume the `edit` segment and make the route unreachable.
- **Unique parameter names.** Each dynamic segment in one route must have a unique parameter name.
  Farm.js rejects paths such as `teams/[id]/members/[id]/page.tsx` instead of silently replacing
  the outer `id` value.
- **Reserved names.** The prototype-sensitive names `__proto__`, `constructor`, and `prototype` are
  reserved because JavaScript cannot represent them safely in the plain `params` object.
- **Non-empty params.** Supplied path parameters must contain non-empty segments; omit an optional
  catch-all instead of passing an empty string.

### Imperative navigation

Imperative `push()` and `replace()` calls use SPA navigation for same-origin routes. Absolute
cross-origin URLs use normal document navigation instead of Farm.js's local page-data endpoint.
Internal router paths use the configured application `basePath`, matching `Link`; already-prefixed
paths are preserved.

Router navigation only leaves the page for `http:`, `https:`, `mailto:`, and `tel:` URLs. A
`javascript:`, `data:`, `vbscript:`, or `blob:` target is ignored and logged as a console error,
after the browser's own URL parsing, so leading spaces, mixed case, and embedded tabs are caught
too.

This makes `router.push(searchParams.get("next"))` safe against script URLs, but you should
still check that a redirect target from the query string points somewhere you expect.

## Navigation blocking

Use `useBlocker` when a client component needs to protect unsaved work before SPA navigation
continues.

```tsx
"use client";

import { useBlocker } from "@farm.js/core/client";

export function ProductForm({ isDirty }: { isDirty: boolean }) {
  useBlocker({
    when: isDirty,
    message: "You have unsaved changes.",
  });

  return <form>{/* ... */}</form>;
}
```

Blockers apply to Farm.js SPA navigation and browser unload prompts. They improve UX, but they do
not replace server-side validation or persistence checks.

## Navigation delegates

A host that shows each page on its own screen, such as a native mobile or desktop shell, can take
in-app navigations instead of letting the router navigate in place. Register a delegate in the
app's client entry; return `true` to take the navigation, anything else to let the router go ahead.

```ts
// src/client.ts
import { defineClient } from "@farm.js/core/client/lifecycle";
import { delegateNavigation } from "@farm.js/core/renderer-client";

declare global {
  interface Window {
    nativeShell?: { postMessage(message: unknown): void };
  }
}

export default defineClient({
  setup() {
    const shell = window.nativeShell;
    if (!shell) return;
    delegateNavigation(({ url, action }) => {
      shell.postMessage({ type: "visit", url, action });
      return true;
    });
  },
});
```

The delegate gets:

- the resolved absolute `url`
- `from` and `to` paths as blockers see them
- `action`: `"push"`, or `"replace"` for `Link replace`, `router.replace()` and
  `{ replace: true }`

It runs after blockers, for `Link`, plain same-origin anchors, `navigateTo`, router `push` and
`replace`, and redirects after an islands-mode server action. A taken navigation leaves the page,
URL and navigation state untouched and fires no navigation events.

These navigations are not offered to the delegate:

- back/forward (the host owns its own stack)
- `router.refresh()` and the refresh after a server action
- same-page hash links
- document navigations (other origins, locale switches, routes that need a full page load), which
  a WebView's own navigation callback sees

A delegate that throws is logged and treated as declining. `delegateNavigation` returns a function
that removes the delegate, and it is also exported from `@farm.js/core/client`.

Apps on the RSC pipeline (`serverComponents: { mode: "rsc" }`) run the RSC router, which offers
link clicks, router `push` and `replace`, and redirects after a server action. It has no client
entry, so register the delegate from a client component.

## Page state

Use page state for shallow UI state that belongs in browser history but should not reload route
data: modals, drawers, selected panels, or temporary filters.

```tsx
"use client";

import { usePageState, useRouter } from "@farm.js/core/client";

export function ProductToolbar() {
  const router = useRouter();
  const page = usePageState<{ modal?: "cart"; drawer?: "filters" }>();

  return (
    <>
      <button onClick={() => router.pushState({ modal: "cart" })}>Cart</button>
      <button onClick={() => router.replaceState({ drawer: "filters" })}>Filters</button>
      {page?.modal === "cart" ? <CartModal /> : null}
    </>
  );
}
```

Page state is stored in `history.state`, so back/forward navigation restores the previous state
without changing the URL unless you pass an href.

A reload keeps it too. The server never sees page state, so it renders the page without it, and
`usePageState()` returns the state right after hydration.

## Scroll restoration

Farm.js restores window scroll during SPA navigation. Register nested scroll areas when a layout
owns its own scroll container.

Positions are saved per history entry, like the browser does: Back and Forward return to where you
left each visit, even when the same URL is in history twice, and locations with different query
strings keep independent positions. A link with `scroll={false}` keeps the current scroll.

A page scrolls to its place as soon as it shows, before its code has loaded. If you scroll in the
meantime, the page stays where you put it. `scroll-behavior: smooth` in your CSS applies to
links within a page. A page that opens, or that Back restores, is in its place at once.

```tsx
"use client";

import { useScrollRestoration } from "@farm.js/core/client";

export function DocsSidebar() {
  const ref = useScrollRestoration<HTMLDivElement>("docs-sidebar");
  return <div ref={ref}>{/* links */}</div>;
}
```

Use stable keys per scroll container. If two elements share a key, the latest mounted element owns
that stored position.

## Route announcements

A client navigation does not load a new document, so a screen reader has nothing to read on its
own. Farm.js announces the page instead. After a navigation renders, Farm.js puts the page's title
into a visually hidden live region (`aria-live="assertive"`, `aria-atomic="true"`) at the end of
`<body>`. When the title is empty it reads the first `h1`, then the pathname.

- The first load is not announced: the screen reader reads that document itself.
- A navigation is announced when its pathname or title changed. Back and forward are announced.
  A hash change, or a `router.refresh()` or search-param change that keeps the title, is not.
- The region is created on the first client navigation, never in server HTML, so SSR output and
  hydration are unchanged.
- It works the same in every renderer, in islands mode, and with the RSC pipeline. There is no
  option to configure.
- Focus stays where it was. Farm.js does not move focus after a navigation.
- Pages of the built-in docs engine navigate with their own runtime and are not announced yet.

Give each page its own `metadata.title` so the announcement says where the user landed:

```tsx
export const metadata = { title: "Billing | Acme" };
```

End-to-end tests can read the announcement from `#farm-route-announcer`.

## Route data cache

Programmatic routes can cache the value returned from `data.main`. This is useful for product
pages, docs pages, dashboards, and other route data that should be reused during server rendering
or prefetching.

The first `createRoute` argument is a pathname pattern only; declare typed search parameters with
`search` and add query strings or hashes when building a navigation URL.

```tsx
import { createRoute, invalidate } from "@farm.js/core";
import { z } from "zod";
import { ProductPage } from "./page";

export const ProductRoute = createRoute("/products/[id]", {
  params: z.object({ id: z.string() }),

  data: {
    key: ({ params }) => ["product", params.id],
    staleTime: "30s",

    async main({ params }) {
      return {
        product: await db.product.findUnique({ where: { id: params.id } }),
      };
    },
  },

  component: ProductPage,
});

export async function saveProduct(id: string, name: string) {
  await db.product.update({ where: { id }, data: { name } });
  await invalidate(["product", id]);
}
```

`key` enables caching. When a cached entry is still fresh, Farm.js reuses the previous `data.main`
result. `before` still runs for each request, and `after` still runs with the returned data, so
setup and logging hooks keep their normal behavior.

`staleTime` accepts a number of milliseconds or a duration string such as `"500ms"`, `"30s"`,
`"5m"`, or `"1h"`.

- **Omitted:** data stays cached until invalidated.
- **`0` (or `"0ms"`):** "always revalidate". `data.main` runs for every request and its result is
  never cached or shared, as with `createServerQuery`.
- **Any other value,** such as a negative number or `"5 minutes"`, throws when the route is
  defined.

### Invalidating route data

Farm.js also tags route data by the rendered path, so `revalidatePath("/products/123")` invalidates
the matching route data entry. Below a `basePath` or in a locale, both the route path
(`/products/123`) and the public path (`/console/fr/products/123`) clear it.

Use `tags` or `paths` when one mutation should refresh more than one route:

```tsx
export const ProductRoute = createRoute("/products/[id]", {
  data: {
    key: ({ params }) => ["product", params.id],
    tags: ({ params }) => [`product:${params.id}`, "products"],
    paths: ({ params }) => [`/products/${params.id}`, "/products"],
    async main({ params }) {
      return { product: await getProduct(params.id) };
    },
  },
  component: ProductPage,
});
```

### Cache keys and security

Cache keys are part of your data security model. If data depends on the current user, role,
tenant, locale, or draft mode, include that value in `key` or avoid caching that route.

Route cache invalidation improves freshness, but API routes and server functions still need their
own authorization checks.

## Route actions

An action is a typed server function, not necessarily a URL route. Use a standalone
`createServerFn` when an operation is shared by several pages, belongs to a background job or
integration, or does not have one resource owner:

```ts
import { createServerFn } from "@farm.js/core/server-fn";
import { z } from "zod";

export const sendInvite = createServerFn({
  input: z.object({ email: z.string().email() }),
  async handler({ input }) {
    return { queued: true, email: input.email };
  },
});
```

```tsx
import { useAction } from "@farm.js/core/client";
import { sendInvite as sendInviteFn } from "./actions";

const sendInvite = useAction(sendInviteFn);
await sendInvite({ email: "ada@example.com" });
```

### Attaching actions to a route

Attach actions to a route when they are commands on that route's resource. This:

- gives the page a typed namespace for related mutations
- lets `useAction(route)` select a declared default
- lets Farm.js expose an action-only client proxy without shipping the route loader, component, or
  database code to the browser

The action still uses Farm.js's server-function transport; it does not become a public URL such as
`/products/update`.

With React Server Components and Server Actions enabled, a programmatic route can own named server
functions. Keep the functions in a dedicated server module so Farm.js can replace the route with an
action-only proxy when a Client Component imports it. The proxy contains no loader, component, or
database code.

**src/features/products/actions.ts**

```ts
import { createServerFn } from "@farm.js/core/server-fn";
import { z } from "zod";
import { db } from "./db";

export const updateProduct = createServerFn({
  input: z.object({
    id: z.string(),
    name: z.string().min(2),
  }),
  invalidates: ({ input }) => [{ key: ["product", input.id] }],
  async handler({ input }) {
    return db.product.update({
      where: { id: input.id },
      data: { name: input.name },
    });
  },
});

export const publishProduct = createServerFn({
  input: z.object({ id: z.string() }),
  async handler({ input }) {
    return db.product.update({
      where: { id: input.id },
      data: { published: true },
    });
  },
});
```

Attach the imported functions to the route. `defaultAction` selects the function returned by
`route.action` and used by `useAction(route)`. When the route has one action, or no explicit
default, Farm.js selects the first declared action.

**src/features/products/product.route.tsx**

```tsx
import { createRoute } from "@farm.js/core/routes";
import { ProductPage } from "./product-page";
import { publishProduct, updateProduct } from "./actions";
import { db } from "./db";

export const ProductRoute = createRoute("/products/[id]", {
  data: {
    key: ({ params }) => ["product", params.id],
    async main({ params }) {
      return { product: await db.product.findUniqueOrThrow({ where: { id: params.id } }) };
    },
  },
  actions: {
    update: updateProduct,
    publish: publishProduct,
  },
  defaultAction: "update",
  component: ProductPage,
});
```

Route action entries must be imported identifiers such as `{ update }` or
`{ update: updateProduct }`. Do not create them inline inside `createRoute`; the separate module is
the server boundary Farm.js uses to generate safe browser references. When provided,
`defaultAction` must be a string literal matching one of those entries.

### Calling actions from server code

Server code calls either the default or a named action as a normal typed function. Direct calls run
in process, while input/output validation, middleware, declared errors, and invalidation keep their
server-function behavior.

```ts
await ProductRoute.action({ id: "p1", name: "Keyboard" });
await ProductRoute.actions.publish({ id: "p1" });
```

### Calling actions from Client Components

In a Client Component, `useAction(ProductRoute)` wraps the default function in a callable RPC and
adds React state. Call the wrapper itself; no `.submit()` method is required.

```tsx
"use client";

import { useAction } from "@farm.js/core/client";
import { ProductRoute } from "./product.route";

export function RenameProduct({ id }: { id: string }) {
  const update = useAction(ProductRoute);

  return (
    <button disabled={update.pending} onClick={() => update({ id, name: "Keyboard" })}>
      {update.pending ? "Saving…" : "Rename"}
    </button>
  );
}
```

The wrapper exposes `pending`, `status`, `data`, `error`, `reset`, `formAction`, and `Form`. It
keeps the action's input, result, and declared error types. Choose another named action explicitly
when needed:

```tsx
const publish = useAction(ProductRoute.actions.publish);
const result = await publish({ id: "p1" });
```

### Submission state

For both `useAction` and `useServerFn`:

- `pending` means at least one submission since the last reset is still running.
- `status`, `result` / `data`, and `error` describe the latest submission.
- A new submission sets status back to `pending`, and `reset()` returns it to `idle`.

If the latest submission finishes before an older one, its status becomes `success` or `error`
while `pending` remains `true`. Finishing older work only reduces the pending count; it cannot
replace the latest result, error, or status.

### Progressive forms

The same wrapper supports progressive forms. The form performs a native server action before
hydration and uses the tracked RPC lifecycle after hydration:

```tsx
const update = useAction(ProductRoute);

return (
  <update.Form>
    <input type="hidden" name="id" value={product.id} />
    <input name="name" defaultValue={product.name} />
    <button disabled={update.pending}>Save</button>
  </update.Form>
);
```

`useAction` keeps `Form`'s component identity stable across renders, including when you pass
inline `optimistic` callbacks or change the target action. Existing fields retain their DOM
identity, unsaved input, focus, and selection. Submissions use the latest action and options;
React's normal form reset after a successful function action still applies.

## Deferred route data

Use `defer()` for secondary data that should not delay the route shell. Farm.js returns the value
from `data.main` as soon as its directly awaited work finishes, then streams explicitly deferred
fields into nested React Suspense boundaries.

**src/features/products/page.tsx**

```tsx
import { Suspense, use } from "react";
import type { Deferred } from "@farm.js/core";

export function ProductPage({ data }: ProductPageProps) {
  return (
    <main>
      <h1>{data.product.name}</h1>
      <Suspense fallback={<ReviewsSkeleton />}>
        <Reviews reviews={data.reviews} />
      </Suspense>
    </main>
  );
}

function Reviews({ reviews }: { reviews: Deferred<Review[]> }) {
  const resolvedReviews = use(reviews);
  return resolvedReviews.map((review) => <ReviewRow key={review.id} review={review} />);
}
```

**src/farm.routes.tsx**

```tsx
import { createRoute, defer } from "@farm.js/core";
import { ProductPage } from "./features/products/page";

export const ProductRoute = createRoute("/products/[id]", {
  data: {
    async main({ params }) {
      const reviews = defer(getProductReviews(params.id));
      const product = await getProduct(params.id);

      return {
        product,
        reviews,
      };
    },
  },
  component: ProductPage,
});
```

In this example, both requests start together, but only `getProduct` controls when the route shell
is ready. `getProductReviews` does not block the shell. The component receives `reviews` as
`Deferred<Review[]>`, so React `use()` resolves it with full type inference.

Use `defer()` for independent secondary sections such as reviews, recommendations, activity, or
analytics. Keep data required for the title, authorization decision, redirect, or primary
above-the-fold content directly awaited in `main`. `defer()` is explicit: ordinary nested promises
are not automatically treated as streamed route data.

`data.after` runs after `main` returns and receives the deferred promise without waiting for it.
This keeps logging and request cleanup hooks from extending the stream; await a deferred field
inside `after` only when that delay is intentional.

Farm.js uses a streaming page-data response for SPA navigation and serializes settled deferred
values for hydration. Rejections expose a generic `DeferredDataError` to the browser while the
original error remains in server logs. Deferred values and their resolved results must be
JSON-serializable when they cross into a hydrated component.

## Typed Search Params

Programmatic routes can validate URL search params and define cleanup rules in one place:

| Option          | Use it for                            |
| --------------- | ------------------------------------- |
| `search.schema` | typed route input                     |
| `stripDefaults` | clean URLs                            |
| `preserve`      | params that should carry across links |
| `temporary`     | one-time UI params                    |

```tsx
import { createRoute } from "@farm.js/core";
import { z } from "zod";

export const ProductRoute = createRoute("/products/[id]", {
  search: {
    schema: z.object({
      tab: z.enum(["info", "reviews"]).default("info"),
      locale: z.string().default("en"),
      toast: z.string().optional(),
    }),
    stripDefaults: true,
    preserve: ["locale"],
    temporary: ["toast"],
  },

  data: {
    async main({ params, search }) {
      return {
        product: await getProduct(params.id),
        tab: search.tab,
      };
    },
  },

  component: ProductPage,
});
```

With that route, `/products/123?tab=info&locale=am&toast=saved` gives the component typed search
data:

```ts
{
  tab: "info",
  locale: "am",
  toast: "saved",
}
```

After the route has consumed it, Farm.js can clean the URL to `/products/123?locale=am`.
`tab=info` is removed because it matches the schema default, and `toast=saved` is removed because
it is temporary.

Farm.js writes this canonical URL to the address bar and history on a document load and on client
navigation, in development and production, so Back returns to `/products/123?locale=am` rather
than showing `toast=saved` again. A link's fragment is kept.

`preserve` is used by Farm.js links. If the current page is `/products?locale=am`, then a link to
`/products/[id]` carries `locale=am` unless the link already provides its own `locale`.

The server render applies it from the request URL, so the rendered `href` already carries the
param and the page hydrates with the same one, in development and production builds alike. Only
routes that declare `preserve` are sent to the browser for this, and a build without any sends
nothing.

Use this for tab state, pagination defaults, locale/tenant preservation, preview mode, and one-time
params such as `toast=saved`. Keep security-sensitive values out of search params; they are
user-editable URL state, not trusted server state.

## Route context

Use `context` in `farm.config.ts` for request-scoped dependencies that guards and route data need:
sessions, tenants, feature flags, or database clients. The value is available to programmatic
route `guard`, `data.before`, `data.main`, cache key functions, and `data.after`.

```ts
import { defineConfig } from "@farm.js/core";
import { db } from "./src/db";
import { getSession } from "./src/session";

export default defineConfig({
  context: async ({ request }) => ({
    session: await getSession(request),
    db,
  }),
});
```

Add a module augmentation when you want autocomplete in route files:

```ts
import type { db } from "./src/db";
import type { getSession } from "./src/session";

declare module "@farm.js/core" {
  interface FarmAppContext {
    session: Awaited<ReturnType<typeof getSession>>;
    db: typeof db;
  }
}
```

Route context is server-only. Farm.js passes it to guards and data hooks without serializing it
into browser props, so keep raw database clients and secrets in `context` and return only safe
page data from `data.main`.

## Route guards

Use `guard` when a route should be allowed or blocked before route data loads. Guards run after
params/search validation and before `data.before` or `data.main`.

```tsx
import { createRoute, redirect } from "@farm.js/core";

export const DashboardRoute = createRoute("/dashboard", {
  guard: async ({ context }) => {
    if (!context.session.user) {
      redirect("/login");
    }
  },

  data: {
    async main({ context }) {
      return { stats: await getDashboardStats(context.db) };
    },
  },

  component: DashboardPage,
});
```

Use `guard` for route flow: auth redirects, role gates, tenant checks, and early `notFound()`
decisions. Use `data.before` when you want to prepare values that `data.main` needs.

A guard is not a complete authorization boundary; repeat sensitive authorization inside API routes
and server functions because those can be requested directly.

## Route UI states

Programmatic routes can define local `pending`, `error`, and `notFound` components:

| Option     | Handles                                                 |
| ---------- | ------------------------------------------------------- |
| `pending`  | Used as the Suspense fallback while route data resolves |
| `error`    | Guard/data errors                                       |
| `notFound` | `notFound()` thrown from guard or data hooks            |

```tsx
import { notFound } from "@farm.js/core";

export const ProductRoute = createRoute("/products/[id]", {
  data: {
    async main({ params }) {
      const product = await getProduct(params.id);
      if (!product) notFound();
      return { product };
    },
  },

  pending: ProductSkeleton,
  error: ProductError,
  notFound: ProductNotFound,
  component: ProductPage,
});
```

Redirects are not rendered through `error`; they escape so Farm.js can return a real redirect
response.

When a guard or data hook throws and Farm.js renders `error` or `notFound`, the route's
`generateMetadata` does not run: the document keeps only layout and static metadata, so a refused
request never carries the title or description of the resource it was refused.

## Nested segments

Folders become URL segments. Use normal folders for visible path segments and dynamic folders when
the value comes from the URL.

**Route tree**

```txt
src/app/
  page.tsx
  dashboard/
    page.tsx
    settings/
      page.tsx
  blog/
    [slug]/
      page.tsx
  docs/
    [...slug]/
      page.tsx
```

This creates `/`, `/dashboard`, `/dashboard/settings`, `/blog/:slug`, and `/docs/:slug*`.

## Markdown pages

Use `page.md` or `page.mdx` for static content routes. They behave like app pages, participate in
layouts, and get route types. Both can use MDX syntax. An HTML comment (`<!-- note -->`) is not
rendered, but it stays in the page's exact `.md` source.

Markdown/MDX visual routes currently use the React content renderer. Preact treats this as a
`preact/compat` surface, while Solid, Vue, and Svelte applications can still serve renderer-neutral
API content or ordinary static assets but should use renderer-owned component pages for visual
routes.

**src/app/about/page.mdx**

```mdx
# About

This page renders at `/about` and exposes source at `/about.md`.
```

When `page.tsx` and `page.md` or `page.mdx` share a folder, the React file owns the HTML route and
the markdown file becomes its exact `.md` representation. Without a sidecar, Farm.js derives
markdown from the rendered React page automatically.

## Metadata And OG Images

Export `metadata` for static head tags or `generateMetadata` when the values depend on route
params, search params, middleware data, or route data. Farm.js merges layout metadata from root to
leaf, then applies the page metadata last.

**src/app/products/[id]/page.tsx**

```tsx
import type { MetadataProps } from "@farm.js/core";

export const metadata = {
  description: "Product details",
  openGraph: {
    siteName: "Acme",
    type: "website",
  },
};

export async function generateMetadata({ params }: MetadataProps<"/products/[id]">) {
  const product = await getProduct(params.id);

  return {
    title: product.name,
    openGraph: {
      title: product.name,
      description: product.summary,
    },
    twitter: {
      card: "summary_large_image",
      title: product.name,
    },
  };
}

export default function ProductPage() {
  return <main>Product</main>;
}
```

During HTML-based client navigation, Farm.js reconciles the destination document's title, meta
tags, canonical and alternate links, icons, manifest link, and
[page JSON-LD](/docs/configuration#agent-readiness). Tags omitted by the destination are removed,
so metadata from the previous route cannot remain active.

### Title templates

A layout can define a default title and a `%s` template for child segments. The layout itself uses
the default; a child string title is substituted into the nearest parent template:

```tsx
export const metadata = {
  title: {
    default: "Acme",
    template: "%s | Acme",
  },
};
```

### Dynamic metadata in layouts

Use `generateMetadata` in a layout when the same dynamic metadata flow should apply to every page
in a route subtree. Farm.js passes the matched route params to each layout and merges the result
before applying the page metadata.

A catch-all docs layout can therefore load the current document for every nested docs URL:

**src/app/docs/[...slug]/layout.tsx**

```tsx
import type { LayoutProps } from "@farm.js/core";

export async function generateMetadata({ params }: Pick<LayoutProps, "params">) {
  const slug = params.slug?.split("/") ?? [];
  const document = await getDocument(slug);

  return {
    title: document.title,
    description: document.description,
    openGraph: {
      title: document.title,
      description: document.description,
      type: "article",
    },
    twitter: {
      card: "summary_large_image",
      title: document.title,
      description: document.description,
    },
  };
}

export default function DocsLayout({ children }: LayoutProps) {
  return children;
}
```

Pair this layout with `opengraph-image.tsx` in the same `[...slug]` segment to generate a different
PNG for each document. `generateMetadata` supplies the title, description, and social fields; the
image file renders the PNG described below.

Leave `openGraph.images` and `twitter.images` unset when Farm.js should attach the nearest
generated image automatically. An explicit image value still takes precedence.

### Viewport

Export `viewport` (or `generateViewport`) for the viewport tag, as in Next.js. Layouts and the page
merge from root to page over the default `width=device-width, initial-scale=1`; `themeColor` and
`colorScheme` render their own tags.

```tsx
import type { Viewport } from "@farm.js/core";

export const viewport: Viewport = {
  maximumScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};
```

Every document starts its head with `<meta charset="utf-8">` and the viewport tag, including one a
root layout renders itself, unless that layout writes the tag.

### Article fields

When `openGraph.type` is `"article"`, Farm.js also renders the Open Graph article properties:

```tsx
import type { MetadataProps } from "@farm.js/core";

export async function generateMetadata({ params }: MetadataProps<"/blog/[slug]">) {
  const post = await getPost(params.slug);

  return {
    openGraph: {
      type: "article",
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt,
      authors: ["https://acme.test/team/ada"],
      section: "Engineering",
      tags: post.tags,
    },
  };
}
```

| Field           | Takes                     | Renders                       |
| --------------- | ------------------------- | ----------------------------- |
| `publishedTime` | an ISO string or a `Date` | `article:published_time`      |
| `modifiedTime`  | an ISO string or a `Date` | `article:modified_time`       |
| `authors`       | a string or an array      | one `article:author` per item |
| `tags`          | a string or an array      | one `article:tag` per item    |
| `section`       | a string                  | `article:section`             |

Other `openGraph.type` values ignore these fields.

### Video previews

`openGraph.videos` adds a short loop to the link preview in apps that play one, such as Messages,
Telegram, and Discord. Other apps keep showing `openGraph.images`, so set both:

**src/app/page.tsx**

```tsx
export const metadata = {
  openGraph: {
    type: "video.other",
    videos: [{ url: "/og/home.mp4", type: "video/mp4", width: 2400, height: 1260 }],
  },
};
```

- **Tags.** Each entry renders `og:video`, plus `og:video:secure_url`, `og:video:type`,
  `og:video:width`, and `og:video:height` when set.
- **URLs.** `url` and `secureUrl` resolve against `metadataBase` like image URLs, and a plain
  string is shorthand for `{ url }`.
- **The media file.** Point `url` at the media file itself, such as an MP4 in `public/`, not at a
  player page. Files in `public/` answer `Range` requests with `206 Partial Content` in
  development and from a self-hosted server, which Safari and Messages need before they play a
  video.
- **Discord.** Discord plays the video only when `openGraph.type` is `"video"` or starts with
  `"video."`.

Open Graph merges one level, so `videos` set in a layout applies to every page under it. Set it on
the page that owns the video, or set `videos: []` in a page that should not inherit it.

#### X Player Cards

X ignores `og:video` and plays a link's video only in a Player Card, which loads a player page in
an iframe. Farm.js adds one for you: a page with `openGraph.videos` also gets `twitter:card` set to
`player` and a `twitter:player` that points at `/_farm/video-player.html`.

That is a bare player page Farm.js serves when a renderer is enabled. Backend-only apps with
`renderer: false` do not serve or build this page. With `metadataBase: "https://acme.test"`, the
example above renders:

```html
<meta name="twitter:card" content="player" />
<meta
  name="twitter:player"
  content="https://acme.test/_farm/video-player.html?src=%2Fog%2Fhome.mp4"
/>
<meta name="twitter:player:width" content="2400" />
<meta name="twitter:player:height" content="1260" />
```

The player:

- uses the first entry whose `type` is unset or starts with `video/`, and its `width` and
  `height`, or 1200 by 630 when they are unset.
- uses a first `openGraph.images` entry on the same origin as its poster.
- autoplays muted and loops videos up to 10 seconds long, as X's Player Card policy allows; longer
  videos wait for the play button.

X also asks for `twitter:site` on a Player Card, so set it to your X handle. X shows
`twitter:image`, or `og:image` when that is unset, until someone plays the card. Clients without
Player Card support keep showing the image.

A click on a Player Card plays the video rather than opening your site, so the player links back to
the page when `openGraph.url` is set on the same origin:

- Once a video of 10 seconds or less is autoplaying, the player hides its controls and a click
  opens that page in a new tab.
- Opened directly instead of inside a card, the player page redirects to that page.
- A longer video, or one the browser refuses to autoplay, keeps its controls and no link.

Only videos on the page's own origin get a player, so the player page never plays a URL your app
did not serve: a relative URL, or one on the `metadataBase` origin.

The player page is a static file, so a site-wide `X-Frame-Options: DENY` from `headers()` does not
keep X from framing it. Files in `public/` are served before it, so a
`public/_farm/video-player.html` replaces it.

#### Turning off or replacing the player

A `twitter.card` other than `"player"`, including one a layout sets, keeps that card, and
`twitter: { players: [] }` turns the player off. Set `twitter.players` to use your own player page
instead, such as one your video host provides:

```tsx
export const metadata = {
  twitter: {
    site: "@acme",
    players: [{ playerUrl: "https://video.acme.test/embed/home", width: 1200, height: 630 }],
  },
};
```

Each entry renders `twitter:player`, `twitter:player:width`, and `twitter:player:height`, plus
`twitter:player:stream` when `streamUrl` is set, and `card` defaults to `"player"`. `playerUrl` and
`streamUrl` resolve against `metadataBase`.

The page must load over HTTPS inside X's iframe, so serve it without `X-Frame-Options: DENY` or a
`frame-ancestors` policy that blocks X.

### Favicons

Place the favicon in `public/`. Farm.js links the first of `favicon.svg`, `favicon.ico`, and
`favicon.png` it finds there on every page whose metadata names no icon.

For another file, declare it through the root layout metadata. Files in `public/` are served from
the application root, so `public/logo.svg` is available at `/logo.svg`.

**src/app/layout.tsx**

```tsx
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  icons: "/logo.svg",
};
```

Use the object form when you need multiple browser icons or an Apple touch icon:

```tsx
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml", sizes: "any" }],
    shortcut: "/favicon.ico",
    apple: [{ url: "/apple-touch-icon.png", type: "image/png", sizes: "180x180" }],
  },
};
```

Give an icon a `media` query to follow the visitor's color scheme, and use `other` for a `rel` that
has no key of its own:

```tsx
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  icons: {
    icon: [
      { url: "/favicon-light.svg", media: "(prefers-color-scheme: light)" },
      { url: "/favicon-dark.svg", media: "(prefers-color-scheme: dark)" },
    ],
    other: { rel: "mask-icon", url: "/mask-icon.svg", color: "#16a34a" },
  },
};
```

`icons` can also be a plain list. Each entry is a URL, or an object with an optional `rel` that
defaults to `icon`.

Root layout metadata applies the favicon to every route. Nested layouts and pages can override
individual icon entries through their own metadata.

Do not render a `<link rel="icon">` element from the layout component; declaring `metadata.icons`
lets Farm.js place the tags in the document head in both development and production.

### Site verification

Search consoles confirm site ownership with a meta tag. Set the tokens once in the root layout:

**src/app/layout.tsx**

```tsx
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  verification: {
    google: "google-token",
    bing: "bing-token",
    yandex: "yandex-token",
    other: { "facebook-domain-verification": "facebook-token" },
  },
};
```

`google`, `bing`, and `yandex` render `google-site-verification`, `msvalidate.01`, and
`yandex-verification`. `other` renders one `<meta name content>` per key. Every field accepts an
array when a service needs more than one token. Like `openGraph`, `verification` merges one level
deep, so a nested layout or page adds tokens and replaces the ones it repeats.

### Application metadata routes

Use server-only metadata files when crawlers or browsers need an application-level document rather
than an HTML `<meta>` tag. Farm.js discovers five conventions in `src/app` and route segments:

| File           | Public route            | Default return type      |
| -------------- | ----------------------- | ------------------------ |
| `sitemap.ts`   | `/sitemap.xml`          | `MetadataRoute.Sitemap`  |
| `robots.ts`    | `/robots.txt`           | `MetadataRoute.Robots`   |
| `manifest.ts`  | `/manifest.webmanifest` | `MetadataRoute.Manifest` |
| `llms.ts`      | `/llms.txt`             | `MetadataRoute.LlmsTxt`  |
| `llms-full.ts` | `/llms-full.txt`        | `MetadataRoute.LlmsTxt`  |

The default export can be a literal value or a sync or async function. Functions receive the
matched `params`, the current `Request`, its `URLSearchParams`, and the concrete route-segment
`path`.

Generated metadata routes accept `GET` and `HEAD` and return `405` for other methods. They
revalidate by default. Export `revalidate = 300` for shared CDN caching or `revalidate = false`
only for permanently immutable output. A returned `Response` is an escape hatch for custom XML,
headers, or status codes.

#### Sitemap

Without a root `sitemap.ts`, Farm.js serves a generated `/sitemap.xml` of the app's static pages;
see [`agent.sitemap`](/docs/configuration#sitemap). Add `sitemap.ts` when the sitemap should list
dynamic pages such as products or posts.

**src/app/sitemap.ts**

```ts
import type { MetadataRoute } from "@farm.js/core";

export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const products = await listProducts();

  return [
    {
      url: "https://acme.test",
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 1,
    },
    ...products.map((product) => ({
      url: `https://acme.test/products/${product.id}`,
      lastModified: product.updatedAt,
      priority: 0.8,
    })),
  ];
}
```

Farm.js escapes XML values and supports language alternates through `alternates.languages`.

#### Robots

**src/app/robots.ts**

```ts
import type { MetadataRoute } from "@farm.js/core";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin/", "/preview/"],
    },
    sitemap: "https://acme.test/sitemap.xml",
    host: "https://acme.test",
  };
}
```

A root `robots.ts` replaces the robots.txt that [`agent.crawlers`](/docs/configuration#ai-crawlers)
generates, and a `public/robots.txt` wins over both. All three take `/robots.txt` from the docs
engine.

`robots.txt` controls crawling. Per-page indexing directives belong in `metadata.robots`, which
renders a `<meta name="robots">` tag. Besides `index` and `follow`, it accepts `noarchive`,
`nosnippet`, `noimageindex`, `max-snippet`, `max-image-preview`, `max-video-preview`, and
`unavailable_after`. `googleBot` takes the same directives, or a string, for a separate
`<meta name="googlebot">` tag:

```tsx
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  robots: {
    index: true,
    follow: true,
    "max-snippet": -1,
    "max-image-preview": "large",
    googleBot: { noimageindex: true },
  },
};
```

#### Web app manifest

**src/app/manifest.ts**

```ts
import type { MetadataRoute } from "@farm.js/core";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Acme Store",
    short_name: "Acme",
    description: "The Acme product catalog",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#16a34a",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
```

Farm.js automatically adds the nearest discovered manifest to rendered page heads unless
`metadata.manifest` already supplies an explicit URL.

#### llms.txt and llms-full.txt

**src/app/llms.ts**

```ts
import type { MetadataRoute } from "@farm.js/core";

export default function llms({
  pages,
  defaults,
}: MetadataRoute.LlmsTxtContext): MetadataRoute.LlmsTxt {
  return {
    ...defaults,
    sections: [
      { title: "Docs", links: pages.filter((page) => page.path.startsWith("/docs")) },
      { title: "Optional", links: [{ title: "Changelog", url: "https://acme.test/changelog" }] },
    ],
  };
}
```

`llms.ts` renders the [llmstxt.org](https://llmstxt.org) format:

| Field      | Rendered as                  |
| ---------- | ---------------------------- |
| `title`    | the H1                       |
| `summary`  | a quote                      |
| `details`  | Markdown                     |
| `sections` | an H2 list of links for each |

To write the whole file yourself, return it as a string instead; Farm.js serves it as the complete
file and adds a final newline when it is missing.

Besides the usual arguments, its function receives:

- `pages`, the app's static pages, each linking to its Markdown mirror when `md` exposes one and to
  the page itself otherwise
- `defaults`, the index [`agent.llmsTxt`](/docs/configuration#agent-readiness) would serve, so it
  can extend the generated file instead of starting over

An `llms.ts` replaces `agent.llmsTxt` at its path.

`llms-full.ts` serves `/llms-full.txt` the same way:

- When it returns the structured format, Farm.js inlines the Markdown mirror of every same-origin
  link that has one.
- A string is served as the complete file, with a final newline added when missing.
- Its function also receives `markdown(url)`, which reads a page's mirror without the request's
  cookies and returns `null` when the page is unavailable. The URL can be a path, such as
  `/pricing`.

```ts
// src/app/llms-full.ts: reuse the llms.txt structure and let Farm.js inline each page
export { default } from "./llms";
```

#### Where metadata routes are served

A nested file keeps its route prefix: `src/app/docs/sitemap.ts` is served at `/docs/sitemap.xml`,
and a file under `[tenant]` receives the concrete tenant param.

With the [docs engine](/docs/docs-engine) enabled, a root `sitemap.ts`, `robots.ts`, `llms.ts`, or
`llms-full.ts` takes its path from the docs engine, which keeps serving the ones the app does not
define. An app sitemap replaces the docs engine's instead of extending it, so list the docs pages
in it when crawlers should find them there.

[React Server Components](/docs/server-rendering#react-server-components) apps serve `sitemap.ts`,
`robots.ts`, `manifest.ts`, `llms.ts`, and `llms-full.ts` the same way, after middleware and below
a `basePath`, in place of the generated files, and add the nearest manifest to the page head. A
production build bundles these files only when the app has one; `farm dev` serves a file added
while it runs.

`feed.ts` is not reserved yet because feeds need an explicit RSS, Atom, or JSON Feed contract. Use
an API or programmatic route for feeds until that format is defined.

### Alternate representations

Advertise other formats of a page, such as that feed route, with `alternates.types`. Each MIME
type renders `<link rel="alternate" type href>`, with an optional `title`:

```tsx
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  alternates: {
    types: {
      "application/rss+xml": [{ url: "/blog/feed.xml", title: "Acme blog" }],
      "application/atom+xml": "/blog/atom.xml",
    },
  },
};
```

Relative URLs resolve against `metadataBase`, the same as `alternates.languages`. A page that sets
`alternates.types` replaces its layout's whole `types` object.

When a page has a [Markdown mirror](/docs/markdown), Farm.js adds
`<link rel="alternate" type="text/markdown" href="/blog/hello.md">` to its head next to the `Link`
response header it already sends. Set `alternates.types["text/markdown"]` to advertise a different
URL. Restricting `md.expose` or setting `md: false` removes the link along with the mirror.

### Static metadata images

Place `opengraph-image.png` next to a page or layout segment for a zero-code, route-local social
image. Farm.js supports `.png`, `.jpg`, `.jpeg`, `.gif`, and `.webp` files.

```txt
src/app/
  opengraph-image.png
  products/
    opengraph-image.png
    [id]/
      page.tsx
```

The root image is the application fallback. `/products/opengraph-image.png` applies to product
pages and their descendants, while unrelated routes continue using the root image. Farm.js
automatically reads the image dimensions and content type.

Add accessible preview text with an optional sidecar file:

**src/app/products/opengraph-image.alt.txt**

```txt
Acme product catalog preview
```

Farm.js serves the file through the extensionless `/products/opengraph-image` endpoint and adds a
content fingerprint to the URL emitted in page metadata. Fingerprinted requests receive immutable
caching, while direct unversioned requests revalidate with an `ETag`.

Use `twitter-image.png` when X/Twitter needs a different image. Otherwise, social platforms can use
the Open Graph image. An explicit `metadata.openGraph.images` or `metadata.twitter.images` value
always wins over a matching file.

Static images inside a dynamic segment are shared by every concrete route. Use a generated image
when the preview must depend on route params.

[React Server Components](/docs/server-rendering#react-server-components) apps serve static and
generated `opengraph-image` and `twitter-image` files the same way, at the same URLs, with the same
caching and head tags, after middleware and below a `basePath` and locale prefix. A production
build inlines static images and bundles generated ones only when the app has them; `farm dev`
serves a file added while it runs.

### Generated metadata images

Place `opengraph-image.tsx` or `twitter-image.tsx` next to a route segment when the image needs data
or route params. Return ordinary stateless JSX: Farm.js owns the image endpoint and PNG renderer, so
the component does not import `ImageResponse` or declare an API URL.

The renderer is `@vercel/og`, which the app installs with `pnpm add @vercel/og`; `farm build` fails
with that command when a generated image exists and the package is missing. Farm.js also adds the
nearest matching image to the page head when `openGraph.images` or `twitter.images` is not already
set.

**src/app/products/[id]/opengraph-image.tsx**

```tsx
import type { PageProps } from "@farm.js/core";

export const size = { width: 1200, height: 630 };
export const alt = "Product preview";
export const revalidate = 300;

function ProductCard({ name, id }: { name: string; id: string }) {
  return (
    <div className="flex h-full w-full flex-col justify-between bg-[#09090b] p-20 text-white">
      <span className="text-3xl font-medium text-emerald-400">Acme</span>
      <div className="flex flex-col">
        <span className="text-2xl text-zinc-400">Product {id}</span>
        <span className="mt-3 text-8xl font-bold tracking-tight">{name}</span>
      </div>
    </div>
  );
}

export default async function ProductOpenGraphImage({ params }: PageProps) {
  const product = await getProduct(params.id);
  return <ProductCard id={params.id} name={product.name} />;
}
```

For `/products/42`, Farm.js:

- calls the component with `params.id === "42"`
- serves the generated PNG at `/products/42/opengraph-image`
- emits `og:image`, `og:image:width`, `og:image:height`, and `og:image:alt` tags

A nested page such as `/products/42/reviews` inherits this image until a nearer route segment
defines its own. The component and its data-loading code remain on the server.

Keep only one implementation for each image kind in a segment. For example, defining both
`opengraph-image.png` and `opengraph-image.tsx` produces a build error.

#### Styling image JSX

`className` supports the image renderer's Tailwind utility set, including arbitrary values. Inline
`style` can be used with it and wins when both set the same property.

This is not a browser screenshot:

- **Supported:** flex layout, typography, borders, gradients, absolute positioning, and embedded
  images.
- **Not supported:** CSS Grid, animations, media queries, pseudo-elements, hooks, or stateful and
  class components.

The application stylesheet and custom Tailwind plugins are not executed. Use an absolute URL for an
`<img>` source.

#### Size and fonts

Farm.js uses 1200 by 630 when `size` is omitted. For broad social-platform compatibility, use 1200
by 630; generated JSX routes emit PNG automatically.

Farm.js includes Geist as the default font. Export `fonts` to embed a custom brand font:

```tsx
const brandFont = fetch("https://cdn.example.com/fonts/Brand-Bold.ttf").then((response) =>
  response.arrayBuffer(),
);

export const fonts = [
  { name: "Brand", data: brandFont, weight: 700 as const, style: "normal" as const },
];
```

Satori-compatible TTF, OTF, and WOFF files are supported; WOFF2 is not. Set `fontFamily: "Brand"`
on the element that uses the font.

#### Caching and other return values

Generated images revalidate on every request by default. Export `revalidate = 300` to let a CDN
cache the route for five minutes, or `revalidate = false` only when the output is permanently
immutable. Farm.js emits an `ETag`, supports conditional requests and `HEAD`, and performs
JSX-to-image rendering internally.

For advanced renderers, the default export may still return a `Response`, string, or bytes. To
preserve the earlier React-to-SVG behavior, export `contentType = "image/svg+xml"` and return an
SVG element. A returned `Response` keeps its own status, headers, and body.

#### With Preact, Solid, Vue, and Svelte

Write the image with the app's renderer. Preact and Solid use JSX in `opengraph-image.tsx`, as
above. Vue and Svelte can also use a component in their own file type:

**src/app/products/[id]/opengraph-image.vue**

```vue
<script lang="ts">
export const size = { width: 1200, height: 630 };
export const alt = "Product preview";
</script>

<script setup lang="ts">
const props = defineProps<{ params: { id: string } }>();
</script>

<template>
  <div class="flex h-full w-full flex-col justify-between bg-[#09090b] p-20 text-white">
    <span class="text-3xl font-medium text-emerald-400">Acme</span>
    <span class="text-8xl font-bold tracking-tight">Product {{ props.params.id }}</span>
  </div>
</template>
```

An `opengraph-image.svelte` works the same way, with `params`, `searchParams`, and `path` from
`$props()`. A component file gets those three as props. A default-exported function is called
with them and can be async, so load data there and return the renderer's elements: Vue's `h()`, for
example, in `opengraph-image.ts`.

Farm.js renders the image with the app's renderer, as it renders a page, and draws that markup.
Inline `style` attributes become the image's styles, and `class` takes the same utilities as
`className`. The supported CSS is the same as above, and the image renders once on the server, so
there are no hooks, effects, or client state.

### Image responses in API routes

When an image needs its own URL, such as a share card per record or a badge another site embeds,
return `ImageResponse` from an API route. `@farm.js/core/og` exports the same `@vercel/og` renderer
that generated metadata images use. Install it once for both with `pnpm add @vercel/og`.

**src/app/api/og/route.tsx**

```tsx
import { ImageResponse } from "@farm.js/core/og";

export async function GET(request: Request) {
  const title = new URL(request.url).searchParams.get("title") ?? "Acme";

  return new ImageResponse(
    <div
      style={{
        display: "flex",
        width: "100%",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
        background: "#09090b",
        color: "white",
        fontSize: 72,
      }}
    >
      {title}
    </div>,
    { width: 1200, height: 630 },
  );
}
```

`ImageResponse` is a standard `Response` with a PNG body. Its options take `width`, `height`,
`fonts`, `emoji`, and `debug` alongside the usual `status` and `headers`.

The element goes to the renderer as written, so style it with `style` or the `tw` prop; the
`className` conversion described above applies only to metadata image files. Like generated
metadata images, it takes React JSX.

Outside development the response defaults to
`cache-control: public, immutable, no-transform, max-age=31536000`. Pass a lowercase
`cache-control` header when the image can change, for example
`headers: { "cache-control": "public, max-age=300" }`.

#### Imports and deployment

`@farm.js/core/og` is server-only. Importing it from a client component fails the build, and the
development request, with an error that names the importing module. Importing it from server code
without `@vercel/og` installed fails the same way and names the install command.

How Farm.js ships `@vercel/og` depends on the preset:

| Preset                                                                    | What Farm.js does                                                                                                                                           |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node presets, including `node-server` and Vercel Functions                | Copies `@vercel/og` and its wasm and font files into the server output whenever the server bundle imports it                                                |
| The Cloudflare Worker presets, `cloudflare-pages` and `cloudflare-module` | Bundles the `@vercel/og` edge build into the Worker, loads its wasm files as precompiled modules, and inlines its default font                              |
| `netlify-edge`                                                            | Bundles the same edge build into the edge function and inlines its wasm files and default font, so Netlify does not bundle `@vercel/og` from `node_modules` |

Other edge presets are not supported. Farm.js's Nitro version has no `vercel-edge` preset, so
deploy to Vercel with the `vercel` preset, which runs Node functions.

### Other meta tags

Use `other` for a `<meta name>` tag that has no dedicated metadata field. Each key renders one tag,
and an array value renders one tag per item:

```tsx
import type { Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  other: {
    "apple-itunes-app": "app-id=123456789",
    "format-detection": "telephone=no",
  },
};
```

Names and values are escaped. `other` merges one level deep, so a page can replace a key its layout
set and keep the rest. Client navigation removes the previous page's `other` tags before adding the
next page's.

## File Route States

Use `loading.*` and `error.*` next to a file route to define route-local loading and error states.
Use `.tsx`/`.jsx` with React, Preact, or Solid, `.vue` with Vue, and `.svelte` with Svelte. Farm.js
picks the nearest matching boundary, so `src/app/dashboard/error.tsx` handles `/dashboard` and
nested dashboard pages unless a deeper segment defines its own boundary.

```txt
src/app/
  dashboard/
    page.tsx
    loading.tsx
    error.tsx
```

**src/app/dashboard/loading.tsx**

```tsx
import type { LoadingProps } from "@farm.js/core";

export default function DashboardLoading(props: LoadingProps) {
  return <p>Loading {props.path}</p>;
}
```

`loading.tsx` is used as the Suspense fallback when the page or nested content suspends while
rendering.

**src/app/dashboard/error.tsx**

```tsx
"use client";

import type { ErrorProps } from "@farm.js/core";

export default function DashboardError({ error, reset }: ErrorProps) {
  const message =
    process.env.NODE_ENV !== "production" && error instanceof Error
      ? error.message
      : "Something went wrong";

  return (
    <section>
      <h2>Could not load dashboard</h2>
      <p>{message}</p>
      <button onClick={reset}>Try again</button>
    </section>
  );
}
```

`error.tsx` receives `error`, `reset`, `params`, `path`, `search`, `searchParams`, middleware data,
and plugin context. The closest route error boundary handles normal render/data failures. It renders
inside the layouts of its folder and above, so when one of those is what failed, or the boundary fails
too, the next `error.tsx` above it renders.
Redirects and `notFound()` still escape to Farm.js's redirect and not-found handling.

During server rendering `error` is the original error, in production too, so everything the
component prints reaches the visitor. A failed database call can name hosts, tables, or users. Show
the message only in development, as above, or for errors your app writes for visitors. In `rsc` mode,
production passes a generic error instead.

#### Errors in the browser

A client component can also fail after the page has loaded: while it renders again, or in an effect.
With React, the nearest `error.tsx` then takes the page's place, in development and production:

- The layouts of its folder and above stay on screen and keep their state. A client layout below it
  that fails is replaced too.
- `error` is what the component threw. `reset()` renders the page again, with fresh state.
- The other props are `params`, `path`, `search`, and `searchParams`. Middleware data and plugin
  context stay on the server.
- `window` still gets its `error` event, so error monitoring works as before.
- When the error page fails too, the next `error.tsx` above it shows.

The error page has to run in the browser: add `"use client"`, as above. The browser downloads it only
when a page fails. Errors in event handlers and promises do not reach it, as with any React error
boundary.

Without an `error.tsx` that runs in the browser, a short message with a "Try again" button that loads
the page again takes the page's place, inside its layouts.

A client component that hydrates as an [island](/docs/server-rendering/islands) of its own is not
part of the page, so only that island stops when it fails, and its server HTML stays. The other
renderers leave a failed page as it was. For `{ mode: "rsc" }`, see
[below](#with-react-server-components).

### redirect() and notFound()

Import `redirect()`, `permanentRedirect()`, and `notFound()` from `@farm.js/core` or
`@farm.js/core/navigation`. They work in pages, layouts, server components, route data hooks,
[middleware](/docs/middleware), and [API routes](/docs/api-routes), and a page that hydrates can
import them like any other module. In an API route, `redirect()` answers with its status and
`Location`, and `notFound()` with the JSON `404` an API path that matches no route gets.

```tsx
import { notFound, type PageProps } from "@farm.js/core";

export default async function ProductPage({ params }: PageProps<"/products/[id]">) {
  const product = await getProduct(params.id);
  if (!product) notFound();
  return <Product product={product} />;
}
```

**While the response has not started,** Farm.js answers with the real status: `307` or `308` with
a `Location` header, or `404` with the app's configured not-found page. That includes a synchronous
page under a `loading.tsx` boundary, and an async page in production, which Farm.js awaits before
rendering.

**After a loading boundary already streamed the `200` shell** (a component behind `<Suspense>`
that finishes later, or an async page in development), the status can no longer change. Like
Next.js, Farm.js finishes the document so it recovers in the browser:

- An `http(s)` redirect replaces the location.
- `notFound()` swaps the page for the app's not-found page, marks the document `noindex`, and
  skips hydrating the page that threw.

A page opened with a link recovers the same way. The redirect loads its target as a document.

The layouts are already on screen, so the not-found page renders without them; if it needs context
a layout provides, Farm.js shows its built-in not-found page instead.

**After the page has loaded,** a client component of a React app can still call `redirect()` while it
renders again or in an effect, for example in a layout whose user signed out:

```tsx
"use client";
import { redirect } from "@farm.js/core/navigation";

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  const { user } = useSession();
  if (!user) redirect("/sign-in");
  return children;
}
```

The target opens as with a link, in the page's place in the history, and the layouts above stay on
screen. In an event handler, use [`useRouter()`](#imperative-navigation) instead.

`notFound()` works there too, for example when a data hook finds nothing. The browser loads the
not-found page as a link to a missing page does, with the `404` status and at the same URL. With
`serverComponents: { mode: "rsc" }`, it shows in place, without a page load.

The other renderers do not follow a `redirect()` or a `notFound()` in the browser.

#### Not-found and error pages

Place `not-found.*` at the app root to customize unmatched URLs. When the component lives
elsewhere, set its project-relative path explicitly:

```ts title="farm.config.ts"
export default defineConfig({
  notFound: {
    component: "./src/ui/not-found.tsx",
  },
});
```

Farm.js uses the same file in development and production and fails startup or build when the path
is missing or incompatible with the selected renderer.

The not-found page renders inside the root layouts, and an `error.tsx` page inside its route's
layouts. Neither streams: Farm.js sends each document whole, with its `404` or error status, after
every lazy component, `use()` read, or other Suspense boundary in the page and its layouts has
resolved, in development and production. A document that does not suspend renders in one
synchronous pass.

If no boundary exists, or every one above the page fails during SSR, Farm.js returns a generic
non-cacheable 500 response. Failures after streaming starts cannot change the already-sent status
code and remain subject to React's streaming recovery behavior.

#### With React Server Components

**Errors.** With experimental RSC enabled, failures before the HTML shell is sent render the
nearest `error.tsx` through RSC and SSR with status `500` and `Cache-Control: private, no-store`.

- RSC loading and error boundaries follow the selected page's file ancestors, including route
  groups and catch-all folders. For example, `/users/[id]/error.tsx` does not handle a sibling
  `/users/new/page.tsx`.
- Failures before page selection, such as middleware errors, use only the root error boundary when
  one exists.
- The error page renders inside the layouts of its folder and above, so navigation and styles stay.
  When one of those layouts is what failed, the next `error.tsx` above it renders. With none, the
  nearest one renders in a standalone document, so a broken layout cannot hide the error page.
- An `error.tsx` that itself fails is replaced by the next one above it, too.
- With no matching boundary, or when all of them fail, a browser gets Farm.js's default error
  page. In production, a request that does not accept `text/html` gets a JSON body instead.
- With `{ mode: "rsc" }`, a part that fails after the shell streamed, or a client component that
  throws in the browser outside an error boundary of its own, also shows the page's `error.tsx` in
  its place. The status is already `200` then, and `window` still gets its `error` event. Without
  an `error.tsx`, or a server to render it, a short message with a button to try again shows instead.
- Client boundaries receive a client-owned `reset()` that reloads the current URL.
- Production responses show a generic error message; the original exception stays in server logs.
  Development responses can show the error message.

**Not found.** `{ mode: "rsc" }` answers unmatched URLs and `notFound()` (in a page, in middleware,
or in the action of a form posted without JavaScript) with a `404` and the app's not-found page
inside the root layout, or Farm.js's built-in one when the app has none.

- A client navigation to such a URL renders the not-found page in place without loading a
  document, so Back returns to the previous page.
- When `notFound()` runs after the shell streamed, the browser loads the not-found page for the URL
  in the page's place, inside the root layout, and marks the document `noindex`.
- In an app without a not-found page, a request for neither a page nor a navigation, such as a
  missing image or a plain `fetch()`, gets a plain-text `404`.

**Redirects.** A `redirect()` after the shell streamed replaces the page with its target. A form
posted without JavaScript whose action calls `redirect()` gets a `303`, so the browser loads the
target with a `GET`.

## Catch-all routes

Catch-all routes are useful for docs, CMS content, and nested marketing pages where the page is
resolved from content instead of a fixed file for every URL.

**src/app/docs/[...slug]/page.tsx**

```tsx
import type { PageProps } from "@farm.js/core";

export default function DocsPage({ params }: PageProps<"/docs/[...slug]">) {
  const slug = params.slug.split("/");
  return <main>Docs path: {slug.join(" / ")}</main>;
}
```

## Route groups

Use route groups to organize files without adding URL segments. They are useful when an app has
multiple shells.

**Route groups**

```txt
src/app/
  (marketing)/
    page.tsx
    pricing/
      page.tsx
  (app)/
    dashboard/
      page.tsx
```

The group names are organizational. The URLs are still `/`, `/pricing`, and `/dashboard`.

A group can have its own `layout.tsx`, `loading.tsx`, and `error.tsx`. They apply only to the pages
inside the group, nested inside the parent layouts, so `(marketing)/layout.tsx` wraps `/` and
`/pricing` but not `/dashboard`. See [route group layouts](/docs/layouts#route-group-layouts).

## Pending Navigation UI

Use `useNavigation()` for global route-transition UI: top progress bars, disabled navigation
buttons, optimistic shells, or app-wide busy indicators. It tracks SPA navigations started by
`Link` and `navigateTo`.

```tsx
"use client";

import { useNavigation } from "@farm.js/core/client";

export function TopProgress() {
  const navigation = useNavigation();

  return <div data-pending={navigation.pending} aria-hidden={!navigation.pending} />;
}
```

`navigation.state` is `"loading"` while route data is being fetched and returns to `"idle"` after
the route is committed. `navigation.to` includes the target `pathname`, `search`, `hash`, and full
`href`.

The server renders the indicator as idle. If a link starts a navigation before the indicator
hydrates, React keeps the server HTML and then shows the pending navigation.

Use route `loading.tsx` for segment-level Suspense fallbacks, and `useNavigation()` when the
surrounding app shell should react to a navigation.

## View Transitions

Pass `viewTransition` to `Link` or `navigateTo` when a navigation should use the browser View
Transitions API. Farm.js starts the transition after route data is ready and falls back to normal
SPA navigation when the browser does not support it.

```tsx
import { Link, navigateTo } from "@farm.js/core/client";

export function GalleryLink() {
  return (
    <Link href="/gallery" viewTransition>
      Gallery
    </Link>
  );
}

await navigateTo("/gallery", { viewTransition: true });
```

Use this for image galleries, dashboards that keep the same app shell, settings panes, and
modal-to-page flows. Keep important loading states in `loading.tsx` or `useNavigation()`; view
transitions are visual polish, not a loading boundary.

## Navigation workflow

1. Add or rename route files.
2. Keep `farm dev` running; Farm.js regenerates route and API types when route files change.
3. Use `Link` for internal navigation and plain anchors for external URLs.
4. Keep dynamic route values encoded in the href string, such as `/blog/${slug}`.

Run `farm generate` when you want to refresh generated types outside the dev server, such as in CI
or after a large file move.
