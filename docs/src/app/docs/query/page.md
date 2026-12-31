---
title: "Query and Params"
description: "Parse search params and route params with typed helpers on the server and synchronized state on the client."
section: "Data and APIs"
---

# Query and Params

Parse search params and route params with typed helpers on the server and synchronized state on
the client.

## Server parsing

Page `search` / `searchParams` values are strings for single keys and ordered arrays for repeated
keys, including empty values.

- **Method names are plain keys.** Names such as `toString` and `hasOwnProperty` are ordinary
  query data, not inherited JavaScript methods.
- **Prototype keys are dropped.** Farm.js omits `__proto__`, `constructor`, and `prototype` when
  converting request search parameters to objects.
- **Every environment agrees.** This representation is shared by development rendering,
  production SSR, page-data navigation, and hydration.

`searchParams` is a promise, and its keys also read directly: `(await searchParams).q` and
`searchParams.q` give the same value, in either server components engine, so a page written for
the RSC engine's plain object works unchanged. A key named `then`, `catch` or `finally` reads only
through `await`. The `search` prop is the same values as a plain object.

**src/app/search/page.tsx**

```tsx
import type { PagePropsSafe } from "@farm.js/core/query";
import { asInteger, asString, loadSearchParams } from "@farm.js/core/query/server";

export default async function SearchPage({ searchParams }: PagePropsSafe) {
  const query = await loadSearchParams(searchParams, {
    q: asString.withDefault(""),
    page: asInteger.withDefault(1),
  });

  return <pre>{JSON.stringify(query, null, 2)}</pre>;
}
```

## Client query state

**src/components/search-controls.tsx**

```tsx
"use client";

import { asString, useQueryState } from "@farm.js/core/query/client";

export function SearchControls() {
  const [q, setQ] = useQueryState("q", asString.withDefault(""), {
    throttleMs: 150,
  });
  return <input value={q} onChange={(event) => setQ(event.target.value)} />;
}
```

Repeated keys have the same meaning during server rendering and in client hooks. For example,
`?tag=react&tag=vite` is read as both values by `asArrayOf(asString)`.

### Shallow writes

Writes are shallow by default: only the URL and the client hooks change, and the server does not
render again.

Pass `shallow: false` when server-rendered content depends on the query. Farm.js then navigates to
the new URL as a link to it would (`history: "replaceState"` replaces the entry and `scroll: true`
scrolls to the top), so the page's `searchParams` and route data follow.

The hook shows the new value right away. If the navigation is blocked or fails, it returns to the
value in the URL.

When Farm.js's SPA router is installed, shallow query pushes participate in its normal history
index. Back/forward blockers therefore receive the rendered query location and can restore a
blocked traversal without inserting a duplicate entry.

### Throttled writes

`throttleMs` coalesces rapid writes to the same query key. While writes are queued:

- **Different keys compose.** Updates to different keys are composed against the latest URL.
- **Returning to the URL's value cancels.** Returning a value to the current URL cancels its
  queued write.
- **The latest edit to each key wins** across hook instances and overlapping multi-key updates,
  even with different throttle durations or an immediate writer.
- **Older batches stay queued.** Superseding one key keeps unrelated keys in an older batch
  queued.
- **Superseded values stay gone.** Cancelling the newer edit does not restore an older superseded
  value.

### Pending values

Hook values update immediately while the URL write is queued.

- Inline parsers, inline parser maps, parent rerenders, and other consumers of the same keys
  preserve those pending values; memoizing parsers is not required.
- Each queued key keeps its draft when another key commits.

### Hooks that share a key

- **Each consumer uses its own parser.** Consumers sharing a key parse incoming edits with their
  own parser, including while a URL write is queued. Different parser types therefore retain
  their own output types and defaults; removing a key is parsed like an absent URL value.
- **Writers see each other's edits at once.** Multiple `useQueryState` writers receive each
  other's edits immediately, even when both write in the same event before a throttled URL
  commit. A writer ignores only its own draft notification; there is no time window during which
  peer edits are dropped.

### Key changes, unmounts, and navigation

- **Changing the key or parser.** If a component changes the key or parser it passes to the hook,
  the returned value is immediately re-parsed from the current URL plus active queued values for
  that URL.
- **Changing keys or unmounting.** A queued write is cancelled when its owning hook changes keys
  or unmounts.
- **Navigating away.** Navigation to a different URL also discards its pending edits, including
  in a persistent layout; returning to the old URL does not restore discarded drafts. Writes to
  different query keys still compose across Farm.js's own query updates.

## Multiple query values

Use `useQueryStates` when several controls should update together. This keeps the browser URL as
the source of shareable state for filters, pagination, and tabs.

**src/components/product-filters.tsx**

```tsx
"use client";

import { asInteger, asString, useQueryStates } from "@farm.js/core/query/client";

export function ProductFilters() {
  const [filters, setFilters] = useQueryStates(
    {
      q: asString.withDefault(""),
      page: asInteger.withDefault(1),
      plan: asString,
    },
    {
      history: "replaceState",
      shallow: true,
    },
  );

  return (
    <form>
      <input
        value={filters.q}
        onChange={(event) => {
          setFilters({
            q: event.target.value,
            page: 1,
          });
        }}
      />
    </form>
  );
}
```

### Drafts from other hooks

`useQueryStates` receives drafts from both `useQueryState` and other `useQueryStates` instances
immediately, before a throttled URL write:

- Each changed key is parsed with the receiving map's parser.
- Unrelated local drafts are preserved.
- The writer does not parse its own draft echo.
- Receiving a peer's draft does not take ownership of its URL timer, so unmounting a reader does
  not cancel the writer's queued update.

### Changing the parser map

Changing the parser map replaces the returned object with exactly the newly declared keys. It
also replaces the hook's keyed subscriptions, and unmounting removes them.

## Route params

Use route param parsers when dynamic segments should be typed before they hit your data layer.

**src/app/users/[id]/page.tsx**

```tsx
import type { PageProps } from "@farm.js/core";
import { asString, loadRouteParams } from "@farm.js/core/query/server";

export default async function UserPage({ params }: PageProps) {
  const { id } = await loadRouteParams(params, {
    id: asString,
  });

  return <main>User {id}</main>;
}
```

When `parseRouteParams` or `loadRouteParams` receives `URLSearchParams`, repeated values retain
URL order:

- The default `asArrayOf` format and scalar parsers receive the comma-joined value.
- A structured `asArrayOf` parser keeps every repeated entry as a distinct item, including commas
  within an item.

Object-based route params are unchanged.

## Pagination metadata

`await createPaginationMeta(searchParams, { totalItems, itemsPerPage, pageParam })` returns a safe
page, offset, limit, and next/previous flags for server-rendered lists. It is async, so await it.
`pageParam` defaults to `"page"` and `itemsPerPage` defaults to `10`.

Missing, malformed, zero, negative, or unsafe `page` values fall back to page 1. `totalItems` must
be a non-negative safe integer and `itemsPerPage` must be a positive safe integer; invalid
configuration throws a `RangeError`.

## Pagination and filter hooks

`@farm.js/core/query/client` also exports two convenience hooks built on `useQueryState`.

```tsx
"use client";

import { usePagination, useSearchFilters } from "@farm.js/core/query/client";

export function ProductList() {
  const { page, setPage, limit, offset, resetPagination } = usePagination({ defaultLimit: 20 });
  const { search, setSearch, filters, setFilters, clearFilters } = useSearchFilters({
    defaultFilters: { category: "" },
  });
  // ...
}
```

`usePagination({ defaultPage, defaultLimit, pageKey, limitKey })` reads `page` and `limit` from the
URL. The defaults are `1`, `10`, `"page"`, and `"limit"`. It returns `page`, `limit`, `offset`
(`(page - 1) * limit`), the `setPage` and `setLimit` setters, and `resetPagination()`, which writes
the defaults back. Like `createPaginationMeta`, it falls back to page 1 for a missing, malformed,
zero, negative, or unsafe `page`, and to `defaultLimit` for a missing, malformed, zero, negative, or
unsafe `limit`, so `offset` is never negative.

`useSearchFilters({ searchKey, defaultFilters, filterKeys })` reads a string search value (key
`"search"` by default) and one string value per filter key. `filterKeys` defaults to the keys of
`defaultFilters`. It returns `search`, `setSearch`, `filters`, `setFilters`, and `clearFilters()`,
which removes the search value and every filter from the URL.

## Parser reference

| Parser              | Reads                                                     |
| ------------------- | --------------------------------------------------------- |
| `asString`          | Plain strings.                                            |
| `asInteger`         | Complete, safe integer values for pagination and limits.  |
| `asFloat`           | Complete finite decimal or exponent values.               |
| `asBoolean`         | Boolean flags.                                            |
| `asArrayOf(parser)` | Repeated values serialized through another parser.        |
| `asJson`            | Structured JSON encoded in the URL.                       |
| `asIsoDate`         | Calendar-valid `YYYY-MM-DD` values.                       |
| `asIsoDateTime`     | Calendar-valid ISO date-times with `Z` or numeric offset. |

### Array items that contain commas

`asArrayOf` keeps its existing comma-separated format by default. When items can contain commas,
opt in to the structured format so generated URLs round-trip those values:

```ts
const locations = asArrayOf(asString, { format: "structured" });
```

The item parser still decides how each value is normalized. `asString` trims surrounding
whitespace and treats an empty string as missing. Use an exact string parser when those values
are significant:

```ts
import { asArrayOf, createParser } from "@farm.js/core/query";

const exactString = createParser<string>({
  parse: (value) => value,
  serialize: (value) => value,
});
const labels = asArrayOf(exactString, { format: "structured" });
```

The structured parser still accepts ordinary comma URLs during migration. It emits a versioned
`~farm-array:v1:` representation only when the comma format would lose information.

Because the default parser never reserves that namespace, existing literal values such as
`~farm-array:v1:["legacy"]` retain their comma-format meaning.

## Production notes

- Parse query on the server before passing values to database queries.
- Use defaults for values that should always be present in UI state. A parser with a default never
  returns `null`, and setting its value to `null` removes the parameter and shows the default.
- Use `replaceState` for filters that change often, and `pushState` when each change should be
  browser-history navigable.
- Keep large state out of the URL; store only the values users should be able to share.
