---
title: "Layouts and Route Boundaries"
description: "Wrap routes with root and nested layouts, then use loading, error, and not-found files for route-level UX."
section: "Core"
---

# Layouts and Route Boundaries

Wrap routes with root and nested layouts, then use loading, error, and not-found files for route-level UX.

The examples below use the default React renderer. Preact and Solid use the equivalent `.tsx` files,
Vue uses `.vue` files and exposes layout children through `<slot />`, and Svelte uses `.svelte` files
with a `children` snippet. See [Renderers](/docs/renderers) for renderer-specific conventions.

## Root layout

Farm.js owns the document shell; return application UI or a fragment from a root layout.
The compatibility path for existing full-document layouts preserves Unicode content and
React Suspense reveal payloads in both development and production. When React hydrates a
full-document layout, components inside its body keep their server-rendered `useId()` values,
including components in a nested server-tree layout.

During client navigation, a nested layout or page can read React context from a shared layout.
For example, a header in a new route group can read a provider in the root layout and keep its state.

**src/app/layout.tsx**

```tsx
import type { LayoutProps } from "@farm.js/core";
import "./globals.css";

export default function RootLayout({ children }: LayoutProps) {
  return (
    <main>
      <nav>Farm.js app</nav>
      {children}
    </main>
  );
}
```

A React page can use `useId()` under a server-only layout, and so can a client component of an
`async` page. For example, a label's `htmlFor` and its input's `id` keep the same value when the
page becomes interactive.

## Sizing a page

Farm.js uses `display: contents` on the page boundary. A page with `height: 100%` can
fill the space its layout gives it. In a flex or grid layout, each top-level element
returned by the page participates in that layout. To keep several elements in one
grid cell or scroll them together, wrap them in a container in your page.

## Nested layouts

A layout file wraps every page below its folder. Use this for dashboards, docs, account settings, or any area with shared navigation and chrome.

With experimental React Server Components enabled, layouts compose in the same order: the root layout wraps the nested layout, which wraps the page. Adding a dashboard layout does not remove the root navigation or its Client Component providers. Layouts receive `children` and the matched `params`, following `LayoutProps`; server-only layouts do not require client hydration just because they wrap interactive children.

A layout without `"use client"` or `export const hydrate = true` stays on the server: its module and everything it imports are left out of the browser bundle, even when pages below it hydrate. A hydrating layout is the exception, because the browser renders the whole layout chain of the pages it wraps. The layouts above and below a hydrating layout ship to the browser with it, so keep secrets and server-only imports out of them.

In a production build, the browser downloads a nested layout only on the pages it wraps. Only the root layout ships with every page. A nested layout loads alongside its page, and the server lists its files as module preloads, so it costs no extra round trip.

**src/app/dashboard/layout.tsx**

```tsx
import type { LayoutProps } from "@farm.js/core";

export default function DashboardLayout({ children }: LayoutProps) {
  return (
    <div className="dashboard">
      <aside>Navigation</aside>
      <section>{children}</section>
    </div>
  );
}
```

## Route group layouts

A [route group](/docs/routing#route-groups) folder such as `(auth)` adds no URL segment, but it can
have its own `layout.tsx`. That layout wraps only the pages inside the group, nested inside the
parent layouts. Pages outside the group don't get it.

```txt
src/app/
  layout.tsx            # wraps every page
  (auth)/
    layout.tsx          # wraps /sign-in and /sign-up only
    sign-in/page.tsx
    sign-up/page.tsx
  dashboard/page.tsx    # root layout only
```

`/sign-in` renders the root layout, then the `(auth)` layout, then the page. Sibling groups can each
have their own layout, and a group can have its own `loading.tsx` and `error.tsx`, which take
precedence over the parent's for the pages in that group.

Client navigation keeps every layout the two pages share. Moving from `/sign-in` to `/sign-up` keeps
the `(auth)` layout mounted, so state in a `"use client"` group layout survives the navigation.
Moving from `/sign-in` to a page in another group swaps the group layout and keeps the root layout.

A layout under a dynamic folder belongs to its params. With `teams/[id]/layout.tsx`, moving from
`/teams/1` to `/teams/1/members` keeps the layout, and moving to `/teams/2` renders it for the new
team. A page beside a dynamic folder is not in it: `teams/[id]/[tab]/layout.tsx` does not wrap
`teams/[id]/members/page.tsx`. The same goes for that folder's `loading.tsx` and `error.tsx`.

A URL that matches no page belongs to no group, so the not-found page renders with the ungrouped
layouts only (the root layout, when there is one). An app can skip the top-level `layout.tsx` and
give each group its own layout instead.

A refresh (`router.refresh()`, or a server action) renders every layout again. In a server layout that
renders the `<html>` document, Farm.js changes only the parts of the body whose server output changed,
such as a cart count. What the browser added stays: portals, widgets, class names and typed text. The
attributes of `<html>` and `<body>` stay as they are.

When a layout below the root renders the `<html>` document, such as a group's layout or
`[lang]/layout.tsx`, a link to a page with another document loads that page instead of swapping it
in. Links between pages of the same document stay client navigations.

## Route boundaries

- `loading.*` provides pending UI for a route segment.
- `error.*` catches render failures in that segment.
- `not-found.*` at the root of `src/app` renders when a route calls `notFound()` or no route matches.

The extension follows the selected renderer: `.tsx`/`.jsx` for React, Preact, or Solid, `.vue` for
Vue, and `.svelte` for Svelte.

## Loading UI

Use `loading.tsx` when a segment can suspend during data loading. Farm.js can render the route shell while the segment waits, which pairs well with PPR pages.

**src/app/dashboard/loading.tsx**

```tsx
export default function DashboardLoading() {
  return <div aria-busy="true">Loading dashboard...</div>;
}
```

## Error UI

Error boundaries should be client components because they need to recover in the browser.

**src/app/dashboard/error.tsx**

```tsx
"use client";

export default function DashboardError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <section>
      <h2>Dashboard failed to load</h2>
      {process.env.NODE_ENV !== "production" && <p>{error.message}</p>}
      <button onClick={reset}>Try again</button>
    </section>
  );
}
```

The error page renders inside its folder's layouts and those above. Both run in the browser, as on
any other page. `reset()` loads the page from the server again.

With React, it also takes the page's place when the page fails in the browser, on a click for
example. The layouts around it keep their state, and `reset()` shows the page again without a
request. See [errors in the browser](/docs/routing#errors-in-the-browser).

In production, the browser gets `error.message` only when your error page shows it. Otherwise
`error.message` is `Internal Server Error` there, so a detail from the server stays on the server.
Log the error on the server to see it.

## Not found UI

Add `not-found.tsx` at the root of `src/app` to replace Farm.js's built-in 404 page. It renders inside
the root layout for `notFound()` calls and for URLs that match no route. Farm.js reads only the root
file; a `not-found.tsx` inside a nested folder is ignored, and `farm dev` and `farm doctor` warn
about it.

The 404 page and its layout run in the browser as any other page does, so a `"use client"` search
box or a menu in the layout works there too.

**src/app/not-found.tsx**

```tsx
import { Link } from "@farm.js/core/client";

export default function NotFound() {
  return (
    <main>
      <h1>Page not found</h1>
      <Link href="/">Back home</Link>
    </main>
  );
}
```

For a URL that matches no route, the 404 document takes its title and meta tags from the root layout's metadata, so a title template and description carry over. It is titled `404 - Page Not Found` unless the root `not-found` file exports its own `metadata` (or `generateMetadata`):

**src/app/not-found.tsx**

```tsx
// With a root layout title template of "%s | Acme", the tab reads "Page not found | Acme".
export const metadata = { title: "Page not found" };
```

## Design guidance

- Put global providers in the root layout.
- Put product area navigation in nested layouts.
- Keep route boundaries close to the route that owns the failure or loading state.
- Avoid fetching highly specific page data in a parent layout unless every child needs it.
