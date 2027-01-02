---
title: "API Client"
description: "Call app API routes with apiClient.hello.get style inference, cache policies, invalidation, retries, callbacks, and optimistic updates."
section: "Data and APIs"
---

# API Client

Call app API routes with apiClient.hello.get style inference, cache policies, invalidation,
retries, callbacks, and optimistic updates.

## Create both callers once

**src/lib/api.ts**

```ts
import { createApiClients } from "@farm.js/core/api/client";
import { apiRoutes, type APIRouter } from "./api.generated";

export const { api, apiClient } = createApiClients<APIRouter>({ routes: apiRoutes });
```

`@farm.js/core/api/client` is the renderer-neutral entry for typed API callers. The existing
`@farm.js/core/client` export remains supported for React apps that also use Farm.js's client
hooks.

Define each endpoint once in a file route or plugin.

- **Which caller where.** Import `api` in server code and `apiClient` in browser code. Do not
  create another caller in either component.
- **No server code or secrets.** This shared module imports only generated paths/methods and
  types, never server handlers or credentials. Keep secrets out of it, including its options.
- **Same results.** Both app-route callers return `{ data, error, key }` and preserve the same
  input, output, method, and dynamic-parameter inference.

If the app also has integrations, add `AppIntegrations` as the second type argument to this same
factory. You do not need a second caller setup. See [Integration callers](#integration-callers).

### Base URL and path

The HTTP client uses the current origin and `/api` by default. To point every default client at
another API, configure it once in `farm.config.ts`:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  api: {
    baseURL: () => process.env.API_ORIGIN,
    basePath: "/api",
  },
});
```

`https://api.example.com` becomes `https://api.example.com/api`. A URL that already has a path,
such as `https://api.example.com/v1`, uses that path directly.

`baseURL` and `basePath` may be sync or async resolver functions. Farm.js evaluates them during
config resolution and embeds only the resulting public URL.

### Cross-origin credentials

For a cross-origin API that uses cookies or HTTP authentication, pass the browser fetch credential
mode when creating the client:

```ts
export const { api, apiClient } = createApiClients<APIRouter>({
  baseURL: "https://api.example.com/v1",
  credentials: "include",
});
```

Farm.js forwards `credentials` to every route request from that client. The API must also allow
the calling origin and credentialed requests through its CORS policy.

## Header defaults

Instance `headers` accepts a string-valued object or a function returning one. The function can
be synchronous or asynchronous; Farm.js calls it when an operation is called, not when the client
is created.

```ts
import { createApiClients } from "@farm.js/core/client";
import { apiRoutes, type APIRouter } from "./api.generated";

export const { api, apiClient } = createApiClients<APIRouter>({
  routes: apiRoutes,
  headers: () => ({
    "Accept-Language":
      typeof document === "undefined" ? "en" : document.documentElement.lang || "en",
  }),
});

// This call overrides the instance language without changing later calls.
await apiClient.hello.get({ headers: { "accept-language": "fr" } });
```

Use `headers: async () => ({ ... })` when obtaining defaults requires asynchronous work. The
exported `ClientHeaders` type describes all three forms. Static objects remain supported; per-call
`headers` remain objects, not resolver functions.

### Merge order

Header names are case-insensitive. App routes merge headers in this order:

1. Forwarded server request headers.
2. Instance defaults.
3. Per-call headers.

Thus the example explicitly chooses English on the server. Omit its `Accept-Language` default when
you want `api` to preserve the incoming request's language. The existing server forwarding
allowlist is unchanged.

### When headers resolve

Farm.js snapshots the resolved defaults once per operation call, before cache lookup or dispatch.

- **Cache hits** still resolve headers. Changed effective headers isolate the route client's cache
  and in-flight deduplication.
- **Retries** reuse the same snapshot.
- **Failures.** A thrown error, rejected promise, or invalid header produces the normal error
  result without fetching or returning cached data.

### Defaults for integration calls

These defaults also apply to `api.integrations` and `apiClient.integrations` when enabled.
Providing `integrations.headers` replaces the shared header defaults for integration calls only;
it does not merge the two resolvers. See
[integration header defaults](/docs/integrations#header-defaults) for integration-specific
precedence and separate server defaults.

### Keep secrets out of resolvers

A resolver is not a server-only boundary. Anything imported into this shared module may reach the
browser, and the resolver runs wherever its caller runs. Do not put provider credentials or
private environment values here.

Read request-specific values inside the resolver or a request-scoped server module, never by
mutating a shared singleton with one user's credentials.

## Cancellation and deadlines

Set `timeoutMs` on `createApiClients` for a default deadline, or override it per call:

```ts
export const { api, apiClient } = createApiClients<APIRouter>({
  routes: apiRoutes,
  timeoutMs: 10_000,
});

const controller = new AbortController();
const pending = apiClient.hello.get({}, { signal: controller.signal, timeoutMs: 2_000 });
controller.abort();
const result = await pending;
// result.error.code is "aborted" (or "timeout" when Farm.js's deadline expires).
```

### The deadline budget

The budget starts at call time and includes asynchronous header resolution, transport, response
decoding, and retry waits.

- **`0` disables the deadline,** and is also the default. A per-call `0` disables an instance
  deadline.
- **Accepted values** are integers from `0` to `2147483647`.
- **Keep `signal` per call,** not on a shared long-lived instance.

These defaults also reach integration callers; `integrations.timeoutMs` overrides the shared
deadline. See [integration cancellation](/docs/integrations#cancellation-and-deadlines).

### What cancellation does

Cancellation returns `{ data: undefined, error, key }` with status `0`. It also:

- stops retries;
- skips cached results when already aborted;
- rolls back pending optimistic updates, even when `rollbackOnError` is false.

Cancellation also interacts with deduplication, background revalidation, and streams:

- **Deduplication.** Calls with a signal or deadline do not participate in in-flight
  deduplication, so one caller cannot cancel another. Completed results can still use the cache.
- **Background revalidation** retains its call budget until it finishes.
- **Streams.** A returned stream is handed to the caller: the deadline ends at that handoff, not
  at the end of stream consumption. The caller's signal still reaches the underlying HTTP request.

### Local server calls

Local `api` dispatch combines the call signal with the incoming request signal. Handlers can pass
`request.signal` to cancellable work.

Farm.js stops waiting when cancelled, but a handler or custom transport that ignores the signal may
continue running. Cancellation cannot undo completed writes or external side effects.

## Custom HTTP transport

Pass a fetch-compatible function when a caller needs an HTTP wrapper for testing or tracing:

```ts
export const { api, apiClient } = createApiClients<APIRouter>({
  routes: apiRoutes,
  fetch: async (url, init) => {
    const response = await globalThis.fetch(url, init);
    return response;
  },
});
```

The function has the same type as `globalThis.fetch`. It receives Farm.js's resolved URL and
`RequestInit`, including headers, credentials, body, and cancellation signal. When you write one:

- Return a normal `Response`.
- Forward the signal in wrappers.
- Supply a bound function if your implementation requires a particular `this` value.

Farm.js still handles decoding, errors, retries, and deadlines. Without this option, Farm.js uses
global fetch as before.

### Which calls use it

This replaces HTTP only:

| Caller                                                 | Transport                                                      |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| `apiClient`                                            | uses it                                                        |
| Server `api`                                           | still dispatches app routes locally                            |
| Integration HTTP calls, including server HTTP fallback | inherit it; `integrations.fetch` overrides it for integrations |
| Registered local integration handlers                  | do not use HTTP and are unchanged                              |

### Caching with a custom transport

App-route caches stay private to instances with a custom transport, even with
`cache.scope: "shared"` or `credentials: "omit"`: wrappers can add identity that Farm.js cannot
see.

If a wrapper changes users internally, also reflect that identity in the caller's header resolver
or create a new instance. Farm.js cannot detect hidden identity changes.

## Shared lifecycle hooks

Set `onRequest`, `onResponse`, or `onError` on the caller instance for shared logging or error
reporting. These are ordinary callbacks, not React hooks:

```ts
export const { api, apiClient } = createApiClients<APIRouter>({
  routes: apiRoutes,
  onRequest(event) {
    console.debug(event.method, event.path);
  },
  onResponse(_data, _error, event) {
    console.debug("Status:", event.status);
  },
  onError(error) {
    console.error(error.message);
  },
});

await apiClient.hello.get(
  {},
  {
    onError(error) {
      // Handle this call's error in the UI as well as shared reporting.
      console.debug("Could not load greeting:", error.message);
    },
  },
);
```

### Order, types, and errors

- **Order.** Shared hooks run first, then the corresponding per-call hook. Asynchronous work may
  finish out of order even though callbacks are invoked shared-first.
- **Types.** Per-call route response types remain inferred. Shared hooks use `unknown` data
  because one instance covers many routes. `ClientLifecycleHooks`, `ClientRequestEvent`, and
  `ClientResponseEvent` are exported for reusable observers.
- **Return values and errors.** Return values are ignored. Promises are not awaited, and
  thrown/rejected shared hooks are reported through `globalThis.reportError` (or console) without
  failing the call.

### What the hooks observe

- **`onRequest`/`onResponse`** observe execution attempts, including retries and background
  refreshes, not cache hits. Deduplicated requests share attempt events.
- **`onError`** runs once on final failure for each logical call, including background failures.
  It does not run for each failed retry.
- **Failures before dispatch.** An attempt can fail before HTTP dispatch, such as header
  resolution or cancellation.
- **Completed attempts.** A response event observes a completed attempt; aborting inside it cannot
  retroactively cancel that result.

These hooks do not add retries or replace existing per-call success, settlement, or status hooks.

### Integrations and where hooks run

Shared defaults apply to integration callers too. `integrations.onRequest`, `onResponse`, and
`onError` replace the corresponding shared default for integrations; per-call hooks still compose.

Local server calls run their hooks on the server; HTTP callers run them where invoked. Keep shared
observers browser-safe and avoid logging credentials, request bodies, or personal data.

## Call a route

**Browser usage**

```ts
const result = await apiClient.hello.post({
  body: { name: "Ada" },
});

if (result.error) {
  console.error(result.error);
} else {
  console.log(result.data.message);
}
```

### Paths with method names

If a route path contains a lowercase HTTP method segment such as `get`, `post`, or `delete` that
collides with a method on its parent route, the generated client exposes a leading-slash literal
alias so the two cannot be confused:

```ts
// Both src/app/api/users/route.ts and src/app/api/users/get/route.ts export GET.
const result = await apiClient["/users/get"].get();
```

The leading slash marks the whole key as a literal API path. This also works when the method-named
segment is in the middle of a colliding route, for example
`apiClient["/users/get/profile"].post(...)`. Non-conflicting paths keep their ordinary nested form.

### HEAD routes

A typed `HEAD` route is called with `.head()`. Its result keeps the same `{ data, error, key }`
shape, with `data` set to `undefined` because HTTP HEAD responses do not have a body.

### Query parameters

Array-valued query inputs use repeated URL parameters. For example:

```ts
await apiClient.posts.get({ query: { tag: ["react", "vite"] } });
// GET /api/posts?tag=react&tag=vite
```

This is the same array representation that API route query schemas receive.

- **One-element arrays** are sent as a single parameter (`?tag=react`). A field the route's query
  schema declares as an array (`z.array(...)`, optional or with a default) receives it as
  `["react"]`.
- **Empty arrays** send no parameter, so give such a field `.default([])` or `.optional()`.
- **Allowed values.** Query values must be strings, numbers, booleans, bigints, or arrays of those
  scalar values. `null` and `undefined` entries are omitted.
- **Nested objects** are rejected instead of being silently encoded as `[object Object]`.
- **`URLSearchParams`.** Untyped callers may also pass `URLSearchParams` directly when they need
  its native ordering, duplicate-key, and encoding semantics.

## Scoped dynamic routes

Once an app has API routes, `farm generate`, development startup, and production builds emit
`apiRoutes` alongside `APIRouter` in `src/lib/api.generated.ts`. An app without API routes gets no
such file. Pass that manifest to enable parameter resolution:

```ts
import { createApiClients } from "@farm.js/core/client";
import { apiRoutes, type APIRouter } from "./api.generated";

export const { api, apiClient } = createApiClients<APIRouter>({ routes: apiRoutes });
```

The generated types describe registered methods, required parameters, validated input, and JSON
response data. The runtime manifest contains only paths and methods; importing it never imports
the config, server handlers, validators, or credentials into the browser. Existing static clients
without a manifest remain supported.

### Bind parameters

For `POST /api/projects/[projectId]/uploads/[uploadId]`:

```ts
const project = apiClient.projects.$params({ projectId: "project-123" });

const result = await project.uploads.post({
  params: { uploadId: "upload-456" },
  body: { title: "Design draft" },
});

if (result.error) throw result.error;
console.log(result.data?.title);
```

`$params()` returns a reusable, immutable caller and sends no request. Only the explicit HTTP
method executes the call. Bound parameters do not have to be repeated and cannot be overwritten
by a descendant call. You can bind the final parameter as well:

```ts
const upload = project.uploads.$params({ uploadId: "upload-456" });
await upload.post({ body: { title: "Updated draft" } });
```

### Parameter positions and catch-alls

- **Binding preserves position.** `/files/[id]/versions` uses
  `apiClient.files.$params({ id }).versions.get()`, while `/files/versions/[id]` uses
  `apiClient.files.versions.get({ params: { id } })`.
- **Catch-all parameters use arrays:**
  `apiClient.docs.$params({ parts: ["guides", "start"] }).get()` for `/api/docs/[...parts]`.
  Optional catch-alls can bind an empty object.
- **Intermediate parameters** must be bound before accessing their children through the
  shorthand; existing bracket-pattern access remains available.
- **Method names in plugin paths.** Plugin paths containing HTTP method names use a literal alias
  such as `apiClient["/projects/get"].get()`. `$params` is reserved for the scope helper.

### Validation before fetching

The client encodes parameter values, respects the configured API base URL/path, and rejects
missing/unknown parameters, unsafe values, unregistered methods, and ambiguous calls before
fetching. A supplied `undefined` ID never falls back to a collection request.

Static server routes still win: if `/api/uploads/stats` exists, calling `/api/uploads/[id]` with
`id: "stats"` throws a shadowing error rather than calling the wrong endpoint. Choose
non-conflicting IDs or paths.

### Caching bound routes

Resolved URLs participate in caching and invalidation, so different bound IDs remain separate.
Bind the final parameter before passing a route reference to a hook or invalidation helper when
you need one concrete resource; collection/detail overloads otherwise describe multiple inputs.

### Scopes on both callers

Both callers returned by `createApiClients()` support these scopes. Use `api` for local calls
during a Farm.js server request and `apiClient` for HTTP calls.

For standalone HTTP calls from server code, give `apiClient` a trusted absolute `baseURL` and
explicitly forward only the credentials the target needs. See [Server callers](#server-callers)
for local-dispatch boundaries.

## Type-safe QUERY requests

A route that exports `QUERY` becomes a `.query()` caller. Its body and response are inferred from
the endpoint, just like the existing `.get()` and `.post()` callers:

```ts
const result = await apiClient.products.search.query(
  {
    body: {
      filters: [{ field: "category", value: "tools" }],
      limit: 20,
    },
  },
  {
    cache: {
      policy: "stale-while-revalidate",
      staleTime: 30_000,
    },
  },
);

if (!result.error) {
  // Inferred from the QUERY handler response.
  console.log(result.data.products, result.data.total);
}
```

TypeScript reports an error if `body` is missing or a filter has the wrong shape. Farm.js sends the
body as JSON and uses the `QUERY` method on the wire.

Opt-in cache keys include the API origin, path, URL query parameters, request body,
`Content-Type`, and `Content-Encoding`. Multipart QUERY requests need an explicit cache key
because a generated multipart boundary cannot be represented reliably before `fetch` sends the
request.

Farm.js adds `Content-Type: application/json` when it serializes a JSON request body. Bodyless
requests do not receive that header, and an explicitly configured content type takes precedence
regardless of header casing.

## Upload files and consume progress streams

`toFormData()` retains the endpoint's body shape while sending files as real multipart fields.
When an endpoint returns `jsonStream()`, the generated client exposes a typed, single-consumer
async iterable:

```ts
import { toFormData } from "@farm.js/core/api";

const result = await apiClient.imports.post({
  body: toFormData({
    title: "Quarterly report",
    file,
  }),
});

if (result.error) {
  throw result.error;
}

for await (const event of result.data) {
  if (event.phase === "accepted") {
    console.log(`Uploading ${event.bytes} bytes`);
  } else {
    console.log(`Imported ${event.imported} rows`);
  }
}
```

### Sending files

Farm.js passes the `FormData` object directly to `fetch`, allowing the runtime to generate the
required multipart boundary. Do not set `Content-Type` manually.

### Reading progress

- **Decoding.** Stream items are decoded only as the consumer advances the iterator.
- **Concurrent reads.** Concurrent `next()` calls on the same iterator are served in order,
  including items already buffered in a transport chunk.
- **Stopping.** `result.data.cancel()` aborts the response reader when the UI no longer needs
  progress. Cancellation interrupts outstanding reads without waiting for another chunk;
  `cancel()` itself still waits for producer cleanup.

### Stream cleanup

`jsonStream()` closes its source iterator at most once when cancelled or when a
source/serialization error occurs. A pending source read that finishes after cancellation is
discarded.

Explicit cancellation waits for that cleanup and exposes cleanup failures; a source/serialization
failure keeps its original error even if cleanup also fails.

## Track mutations in React

`useMutation` gives generated API methods and Farm.js server functions the same pending, result,
and error lifecycle. API methods keep using the typed HTTP client underneath; they are not
converted into React Server Actions.

```tsx
"use client";

import { useMutation } from "@farm.js/core/client";
import { apiClient } from "@/lib/api";

export function CreateProductButton() {
  const createProduct = useMutation(apiClient.products.post, {
    request: {
      invalidate: [[apiClient.products.get]],
    },
  });

  return (
    <button
      disabled={createProduct.pending}
      onClick={() =>
        createProduct.mutate({
          body: { name: "Strata", category: "tools" },
        })
      }
    >
      {createProduct.pending ? "Creating..." : "Create product"}
    </button>
  );
}
```

Use `mutate` for event handlers and `mutateAsync` when later code needs the resolved value:

```ts
const product = await createProduct.mutateAsync({
  body: { name, category },
});
```

The return value includes `data`, `error`, `variables`, `status`, `pending`, and `reset`.

### Request options

Pass the existing API-client cache, retry, invalidation, and optimistic options through
`request`.

A server-function target honors `request.retry`, `request.optimistic`, and `request.invalidate`
with the same shapes. The remaining `request` options describe API-route transport and continue
to apply to API routes only.

Local `optimistic` state on `useMutation` is separate from an API cache update: it controls
`mutation.data`, while `request.optimistic` updates shared cached queries.

### Server-function targets

For a server-function target, optimistic updates and invalidations name explicit structured cache
keys, since the shared cache is the surface a server function can reach:

```tsx
const rename = useMutation(renameProduct, {
  request: {
    optimistic: {
      update: [[["product", id], (current) => ({ ...current, name })]],
      rollbackOnError: true,
    },
    invalidate: [["product", id]],
  },
});
```

The updater applies to the shared client cache before the server function runs, so a
`useServerQuery` watching `["product", id]` renders the new name immediately.

- **On success,** the update commits and the invalidation travels the shared invalidation bus,
  exactly like a server-declared `invalidates`.
- **On failure,** `rollbackOnError` restores the previous entry. Without it, the touched entry is
  marked stale.
- **Route-reference tuples** such as `[apiClient.products.get]` need an API caller's route
  identity and are skipped for server-function targets. Server-side keys the client cannot know
  about belong in the server function's own `invalidates`.

### Pause offline submissions

By default a mutation dispatches regardless of connectivity and a submission with no network
fails after its retries. Opt into offline awareness with `networkMode: "online"`:

```tsx
const createProduct = useMutation(apiClient.products.post, {
  networkMode: "online",
});

// createProduct.paused is true while the browser is offline;
// the submission dispatches automatically on the `online` event.
```

While the browser reports offline:

- A new submission waits in a `paused` state instead of dispatching.
- A dispatch that failed with a connectivity error while offline pauses and rides the next
  reconnect instead of surfacing that error.
- Optimistic state applied before the pause stays visible while waiting.

`pending` stays true and `status` stays `"pending"` for a paused submission. The new `paused`
flag distinguishes "waiting for connection" from "on the wire" so the UI can say so.

Paused submissions resume in submission order on the `online` event. `reset()` rejects paused
submissions immediately rather than leaving them waiting, and a disowned submission never
dispatches after a later reconnect.

The pause window is in-memory: a reload drops paused submissions, so keep them short-lived and
surface `paused` to the user. `useFetcher` accepts the same option and exposes the same flag.
The default `networkMode: "always"` preserves existing behavior exactly.

### Overlapping submissions

For overlapping submissions, `status`, `data`, and `error` describe the latest submission.
Older completions do not replace its result or run completion callbacks. `pending` separately
tracks whether any submission is still running, so it can remain `true` after the latest one
succeeds or fails. `useFetcher` follows the same rules.

Each local optimistic callback receives the latest scheduled mutation data, even when multiple
submissions occur before React rerenders. With `rollbackOnError: true`, a failed latest submission
restores the snapshot captured immediately before that submission's optimistic update.

### Mutation callbacks

Mutation `onSuccess`, `onError`, and `onSettled` callbacks are non-awaited observers. A thrown
error or rejected promise is reported through `reportError` (or `console.error` as a fallback),
without changing the target result, rolling back a successful mutation, or decrementing pending
work again.

Use the awaited `mutateAsync` result for required follow-up work. If a callback resets the hook or
submits again, the older submission does not run a stale `onSettled` callback.

### Reset mutation state

`reset()` clears the displayed mutation state; it does not cancel the underlying work. Calls
started before reset still settle their own promises, but cannot change the new state or run its
completion callbacks. If you submit again, `pending` counts only calls started after reset.
`useFetcher.reset()` follows the same rule.

## Submit without navigation

Use `useFetcher` when a button or form should run an operation without changing the current route.
It accepts generated API methods, Farm.js server functions, and ordinary async functions:

```tsx
"use client";

import { useFetcher } from "@farm.js/core/client";
import { apiClient } from "@/lib/api";

export function CreateProductForm() {
  const createProduct = useFetcher(apiClient.products.post, {
    request: {
      invalidate: [[apiClient.products.get]],
    },
  });

  return (
    <createProduct.Form>
      <input name="name" required />
      <input name="category" required />
      <button disabled={createProduct.pending}>
        {createProduct.pending ? "Creating..." : "Create product"}
      </button>

      {createProduct.error ? <p role="alert">{createProduct.error.message}</p> : null}
      {createProduct.data ? <p>Created {createProduct.data.name}</p> : null}
    </createProduct.Form>
  );
}
```

The fetcher exposes `state` (`idle` or `submitting`), `status`, `pending`, `paused`, `data`,
`error`, `variables`, the active `formData`, `submit`, `submitAsync`, `Form`, and `reset`. It uses
the same optimistic updates, rollback, callbacks, typed errors, and API-client request options as
`useMutation`.

### Before and after hydration

After hydration, `<fetcher.Form>` prevents navigation and submits through the typed target. Before
hydration, the form has a native fallback:

- **Server functions.** The function itself remains the native form action, preserving React's
  progressive-enhancement path before JavaScript loads.
- **Generated GET and POST API forms** use the real endpoint URL as their native fallback. A
  native fallback navigates to the endpoint response, while the hydrated fetcher stays on the
  page.
- **File uploads.** Native file-upload forms should declare `encType="multipart/form-data"` so
  their pre-hydration fallback also transmits files.

### How form fields map to input

- **Text fields.** Generated API forms map text fields to a JSON `{ body: ... }` by default, or
  `{ query: ... }` for GET/HEAD routes.
- **Multipart forms.** For body methods, `<fetcher.Form encType="multipart/form-data">` preserves
  the FormData body, including repeated fields and files. A submit button's `formEncType` can
  override the form encoding.
- **Imperative submits.** `submit(formData)` / `submitAsync(formData)` also preserve multipart
  data when it contains a File or Blob; text-only imperative input keeps the JSON default.
- **Text-only multipart endpoints.** Pass `{ body: toFormData(values) }` directly or use a mapper
  that returns `{ body: formData }`.

Unsafe field names are filtered without mutating the original FormData. `mapFormData` overrides
these defaults, and server functions still receive FormData directly.

### Custom form mapping

Use `mapFormData` when the validated input needs coercion or a different shape:

```tsx
const quantity = useFetcher(apiClient.cart.post, {
  mapFormData(formData) {
    return {
      body: {
        productId: String(formData.get("productId")),
        quantity: Number(formData.get("quantity")),
      },
    };
  },
});
```

If `mapFormData` throws, the target and optimistic callback are not called:

- The fetcher reports `status: "error"`, updates `error`, and runs `onError`/`onSettled` with
  `variables: undefined`. This also applies to `<fetcher.Form>` and fire-and-forget `submit`.
- `submitAsync` rejects with the same error.
- `formData` is cleared when submission finishes.
- Older work still contributes to `pending`, but cannot overwrite this newer error; `reset()`
  clears it as usual.

Local mapping failures are wrapped in `FetcherInputError` from `@farm.js/core/client`, with:

- `code: "input_error"`;
- `status: 0` (no HTTP response);
- the original thrown value in `cause`.

Its message preserves an original Error message or thrown string.

Fetcher error types and callbacks include this case alongside the target's existing errors.
Narrow with `error instanceof FetcherInputError` before handling provider-specific errors.
Request-level callbacks under `request` still receive only API-client errors, not local mapping
failures.

## Client options

| Option                                                                     | Use it to                                                                                                                                                         |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cache`                                                                    | Choose cache-first, network-only, or stale-while-revalidate. `persist` allows the configured [client cache adapter](#persist-the-client-cache) to store the read. |
| `retry`                                                                    | Retry transient failures with a non-negative integer count and a finite delay from 0 through 2,147,483,647 milliseconds.                                          |
| `invalidate`                                                               | Mark typed route keys stale after mutations.                                                                                                                      |
| `optimistic`                                                               | Update cached query data before the server response returns.                                                                                                      |
| `onRequest`, `onResponse`, `onSuccess`, `onError`, `onSettled`, `onStatus` | Observe the full client lifecycle.                                                                                                                                |

Lifecycle callbacks are non-awaited observers. Farm.js reports synchronous throws and rejected
promises without changing the request result, retry decision, optimistic update, or settlement.

`onResponse` is a transport observer. If it throws or returns a rejected promise, Farm.js reports
that failure through the platform `reportError` hook (or the console fallback) without retrying or
changing the completed API result.

### Structured cache keys

Use a structured cache key when an API response intentionally shares data with route data or a
[`createServerQuery`](/docs/server-queries):

```ts
const { apiClient: publicApi } = createApiClients<APIRouter>({ credentials: "omit" });

const product = await publicApi.products.get(
  { query: { id } },
  {
    cache: {
      key: ["product", id],
      scope: "shared",
      policy: "stale-while-revalidate",
      staleTime: 30_000,
    },
  },
);
```

Structured keys use Farm.js's route-data key contract. Default API cache keys include the API
origin.

A key can also be a plain string. `"products"` and `["products"]` name the same entry in the browser and on
the server, so `invalidates: () => [{ key: "products" }]` refreshes a read that uses either.

### Private and shared scope

Same-origin and otherwise credentialed requests keep their cache private to the created client,
and changing explicit headers or credentials clears that private cache.

This prevents a new client from reusing a response produced under an earlier cookie identity
without placing credential values in a public cache key. Invalidate session-specific reads when
the same client logs in or out.

Use `scope: "shared"` only for public data requested with `credentials: "omit"` and no custom
headers that intentionally shares a structured key with route data or another API client:

```ts
cache: {
  key: ["catalog", "featured"],
  scope: "shared",
  policy: "cache-first",
}
```

Requests with `credentials: "omit"` and no custom headers may share by default because they carry
no browser identity. `scope: "client"` can keep those requests private as well. Credentialed or
header-carrying requests, and those of a caller with its own `fetch`, remain client-scoped even if
`scope: "shared"` is supplied.

### Deduplication and ownership

Set `cache.dedupeMs` to join identical requests started within that window. If an older request is
still running after the window expires, the newer request becomes the cache owner; the older result
still returns to its original caller but cannot replace the newer cached value.

A [`jsonStream()` response](#upload-files-and-consume-progress-streams) can be read once and is never
cached, so a call that joined one sends its own request.

The same ownership rule applies across different caller instances using a shared cache key.
The newest network read owns that entry even if it fails or is cancelled; an older pending
response cannot restore superseded data. Transport deduplication remains per caller, and private,
credentialed, custom-transport, and request-local server caches remain isolated.

### Invalidation and in-flight reads

Invalidation also protects against reads already in flight: their results still return to their
callers, but cannot become fresh cache entries after that key is invalidated. The next read can
fetch current data, even when invalidation and request startup happen in the same millisecond.
Unrelated cache keys are unaffected.

This includes mutation `invalidate` targets whose first read has not populated the cache yet.
Explicit keys and typed route references receive the same protection in private, shared, and
request-local server caches. Failed mutations leave those reads unchanged.

### Cache lifetime and cleanup

- **Private caches follow the lifetime of their caller.** On runtimes with `WeakRef`, the shared
  invalidation channel does not keep an abandoned cache alive. Cleanup occurs during finalization
  or a later invalidation, not on a guaranteed schedule. Keep reusable callers at module scope.
- **Older runtimes** without `WeakRef` retain the existing strong subscription, so avoid
  repeatedly creating callers there.
- **Entry expiry.** `gcTime` controls expiration of individual entries, not caller disposal. An
  expired entry is evicted on its next read, and a periodic background sweep also removes expired
  entries that no consumer is watching, so unread keys do not accumulate in long-lived sessions.
- **Request-local server caches** do not subscribe to the global invalidation channel.
- **Lazy expiry** checks ownership only for the expired key and its aliases. Unrelated
  subscriptions and requests are not scanned on each expired read; aliases and invalidation
  metadata remain available while a related consumer or request still owns them.
- **Explicit entry deletion** follows the same metadata cleanup rules: unowned aliases and
  invalidation marks are released, while observed keys retain them until their last owner leaves.
  Deleting a key that has never held an entry does not discard an explicit invalidation made
  before its first write.

## Optimistic cache updates

Farm.js's cache lifecycle is intentionally familiar to React Query and TanStack Query users, but it
is implemented by Farm.js's own typed API client and shared cache. A mutation can update an
existing query result immediately, roll it back after an error, and invalidate it after the server
responds.

```ts
const products = await apiClient.products.get(
  { query: { category } },
  {
    cache: {
      key: ["products", category],
      policy: "stale-while-revalidate",
      staleTime: 30_000,
    },
  },
);

const createProduct = apiClient.products.post(
  {
    body: {
      name,
      category,
    },
  },
  {
    optimistic: {
      update: [
        [
          products.key,
          (current) => ({
            ...current,
            products: [{ id: "optimistic", name, category }, ...(current?.products ?? [])],
          }),
        ],
      ],
      rollbackOnError: true,
    },
    invalidate: [products.key],
  },
);

await createProduct;
```

The updater runs synchronously before the POST finishes. `products.key` preserves the cached
response type, so `current` is inferred from `apiClient.products.get`. You can also target a
generated route directly with `[apiClient.products.get, { query: { category } }, updater]`.

### Rollback and invalidation

- **Success.** Invalidation marks the key stale so mounted consumers or the next read can load the
  canonical server result. It reaches every cache of the page that holds the key: this caller's,
  those of other callers, and the one of `useServerQuery`. Other tabs follow when
  [cross-tab invalidation](#cross-tab-invalidation) is enabled.
- **Failure with `rollbackOnError: true`.** Farm.js restores the exact previous cache entry.
- **Failure with rollback disabled.** Only cache entries changed optimistically are marked stale so
  the next read loads canonical data.

Failed mutations do not invalidate known-good cached reads.

A route target names one read. `[apiClient.products.get]` is the read without input, and
`[apiClient.products.get, { query: { category } }]` the read with that input. List each read that
should refresh.

### Refetch after success

Use `invalidate: { targets: [[apiClient.products.get, input]], refetch: true }` to refresh a
previously cached API read in the background after a successful mutation. Farm.js reuses that
read's resolved route, input, key, cache policy settings, retry settings, and deadline, forcing a
fresh read instead of replaying the mutation.

- **Duplicate targets** refresh once.
- **Explicit cache keys** work too. Expired/missing entries or keys populated outside the API
  client are only invalidated, because they have no retained API read to replay.
- **Request state.** Background refetch resolves current header defaults, does not reuse the old
  caller's abort signal or per-call callbacks, and never repeats optimistic updates or mutation
  invalidations. Shared lifecycle hooks still observe it.
- **Failures.** A failed refetch leaves the entry stale and does not fail the already successful
  mutation.
- **Read recipes** expire or are removed with their cache entries.

## Cross-tab invalidation

By default, invalidations stay inside the tab that produced them: a mutation in one tab marks
keys stale there, while a second tab keeps its cached reads until its own focus or reconnect
refresh fires. Opt into same-origin cross-tab propagation with
`enableCrossTabCacheInvalidation`:

```ts
"use client";

import { enableCrossTabCacheInvalidation } from "@farm.js/core/client";

// Call once during client startup; returns a disposer.
enableCrossTabCacheInvalidation();
```

Invalidations from mutations, server functions, and explicit cache invalidation are posted to a
`BroadcastChannel` and applied in every other tab through the normal invalidation path, so
mounted stale queries there refetch on their own.

Only invalidation keys cross the channel, never cached data or responses, which leaves private and
credentialed cache scoping untouched. Each tab refetches through its own credentials.

The call is idempotent, safe during server rendering, and a no-op in environments without
`BroadcastChannel`. Pass `channelName` to isolate multiple Farm.js apps served from one origin;
enabling two different channel names in the same tab is an error.

## Live invalidation across clients

Cross-tab propagation stays inside one browser. To make a write in one user's session invalidate
mounted reads in other connected sessions, expose an app-owned server-sent event route.
Authenticate the request before creating the stream, and filter every key to the tenant or user
allowed to observe it:

```ts title="src/app/api/cache-events/route.ts"
import { createFarmCacheInvalidationStream, createRouteDataCacheKey } from "@farm.js/core/cache";
import { requireSession } from "../../../auth/server";

export async function GET(request: Request) {
  const session = await requireSession(request);
  // `["org","acme"]` itself, and every longer key, which starts with `["org","acme",`.
  const org = createRouteDataCacheKey(["org", session.orgId]);
  const scope = `${org.slice(0, -1)},`;

  return createFarmCacheInvalidationStream({
    signal: request.signal,
    filter: (key) => key === org || key.startsWith(scope),
  });
}
```

The filter receives serialized keys: `["org", "acme", "orders"]` arrives as the string
`["org","acme","orders"]`, and a string key as an array of that one string.

Connect once during browser startup:

```ts
"use client";

import { enableLiveCacheInvalidation } from "@farm.js/core/client";

const dispose = enableLiveCacheInvalidation({
  url: "/api/cache-events",
});
```

Farm.js batches invalidations emitted in the same microtask, sends only encoded cache keys, and
applies them through the ordinary client invalidation path. Mounted stale queries therefore
refetch using their existing inputs, cache policy, and current browser credentials.

Native `EventSource` reconnection handles transient disconnects; Farm.js's existing focus and
reconnect revalidation covers events missed while the browser was offline.

### Shared connections

`enableLiveCacheInvalidation` shares one `EventSource` for repeated calls with the same URL and
credentials and closes it after the final disposer. Live events are not echoed through the optional
cross-tab bridge, because every connected tab receives the server event directly.

Set `withCredentials: true` only for a cross-origin endpoint that accepts credentialed EventSource
requests.

### Delivery and memory limits

The stream is best-effort, not a durable event log: reconnects do not replay missed keys. Apps
requiring guaranteed delivery should use a durable event source and explicitly resynchronize reads
after reconnecting.

To bound memory for slow clients, Farm.js limits:

- queued encoded output to 64 KiB;
- each pending microtask batch to 1,024 distinct keys / 64 KiB of UTF-16 key data.

Overflow (including an oversized key or encoded batch) errors the stream and releases its listener
and heartbeat; EventSource can reconnect normally. Heartbeats are skipped while output is queued.

### Deployment and key privacy

- **One process.** The stream forwards events from the current server process. A multi-instance
  deployment needs a shared pub/sub backplane feeding each instance's invalidation bus. That is
  intentionally outside the first version of this API.
- **Streaming support.** The selected deployment target must also support a long-lived streaming
  response.
- **Key privacy.** Do not expose a broad stream or put sensitive tenant data in unscoped cache
  keys: event payloads contain keys, not cached values, but key names can still reveal
  information.

## Persist the client cache

The browser cache is in memory: a reload starts cold. Opt into persistence by pointing
`cache.client.adapter` at a client module and marking the reads that may be stored:

```ts title="farm.config.ts"
export default defineConfig({
  cache: {
    client: {
      adapter: "./src/cache-adapter",
    },
  },
});
```

The path resolves from the project root and the module is bundled into the browser entry — the
server never imports it. Its default export implements five callbacks over any storage:

```ts title="src/cache-adapter.ts"
import { defineClientCacheAdapter, type PersistedEntry } from "@farm.js/core/client";

const PREFIX = "farm-cache:";

export default defineClientCacheAdapter({
  async keys() {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length));
  },
  async get(key) {
    const raw = localStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as PersistedEntry) : null;
  },
  async set(key, entry) {
    localStorage.setItem(PREFIX + key, JSON.stringify(entry));
  },
  async delete(key) {
    localStorage.removeItem(PREFIX + key);
  },
  async clear() {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  },
});
```

Farm.js owns every policy decision — what may be stored, when writes flush, how entries load — and
the adapter is plain keyed storage. `set` is an upsert; there is no separate create.

An adapter can store entries as JSON, as this one does. A `Date`, `Map`, `Set` or `BigInt` in the result
of a server query is still one after a reload.

- **Other storage.** An adapter over IndexedDB, OPFS, or a native bridge has the same shape, and
  the optional `setMany`/`getMany` batch methods let it use one transaction per flush.
- **Key-value clients.** `storageClientCacheAdapter` wraps any Farm.js/unstorage-style key-value
  client into this contract, mirroring the server's `storageCacheAdapter`, so one KV
  implementation can serve both caches — against two physically separate stores.

### Nothing persists without opting in

Persisted data lives on the device, so persistence is allowlist-only. Mark reads where they are
declared:

```ts
export const catalogQuery = createServerQuery({
  key: () => ["catalog", "featured"],
  staleTime: "5m",
  persist: true,
  async handler() {
    return loadCatalog();
  },
});
```

```ts
await apiClient.products.get(
  { query: { category } },
  {
    cache: {
      key: ["products", category],
      policy: "stale-while-revalidate",
      staleTime: 30_000,
      persist: true,
    },
  },
);
```

Only successful, `persist`-flagged entries in the shared cache are written, debounced in the
background. Private and credentialed API caches never reach the adapter regardless of the flag.

`cache.client` also accepts:

- `version` — a build or deploy id salted into every entry so a deploy drops incompatible data;
- an optional coarse `persistKey` filter on the engine.

### Lifecycle and limits

- **Startup.** Persisted entries load **stale-but-visible**: the data renders immediately and the
  normal stale-while-revalidate path refreshes it on first read, so freshness semantics do not
  change. Expired and version-mismatched entries are dropped during load.
- **Server queries.** A stored result shows as soon as the query makes its first request, and stays
  until the answer comes. When the request fails, for example offline, the component has the stored
  `data` beside the `error`.
- **Deletes.** Deletes, garbage collection, and `clear()` mirror to the adapter.
- **Adapter failures.** If the adapter fails — quota, private browsing, a broken driver —
  persistence disables itself for the session and the app continues memory-only; the cache is
  disposable by design.

Call `clearPersistedCache()` on logout or any session change so the next visitor on a shared
device cannot warm-start into another user's data:

```ts
import { clearPersistedCache } from "@farm.js/core/client";

await clearPersistedCache();
```

Persistence stores confirmed reads only. Pending optimistic updates and in-flight mutations are
never written; a reload drops them.

## Result shape

App-route and integration callers both expose `data` and `error`, so callers can branch on
`result.error`. App-route results also include a typed cache `key`; integration results retain
their own error contract and do not include that cache key.

```ts
const result = await apiClient.hello.post({
  body: {
    name: "Ada",
  },
});

if (result.error) {
  console.error(result.error.status);
  return;
}

console.log(result.data.message);
```

This makes client components easier to write because failed responses do not need to be caught
with `try/catch` unless you want that behavior.

The message of an `http_error` names the status, such as `HTTP 409: Conflict`. It is `HTTP 409` when
the response has no status text, which is always the case over HTTP/2. Show people your own text, or
declare [typed errors](/docs/api-routes#typed-expected-errors) and use their messages.

For app routes, if an HTTP error body is malformed, Farm.js still returns an `http_error` with the
real status and `Response`; the decoding failure is available as `error.cause`.

## Server callers

Import `api` from the same shared module. No endpoint imports, second factory, or request-bound
instance are needed:

```tsx
import { api } from "@/lib/api";

export default async function Page() {
  const result = await api.hello.post({ body: { name: "Ada" } });
  if (result.error) throw result.error;
  return <p>{result.data?.message}</p>;
}
```

`api` resolves the current request and that app's registered routes at call time. It works in
Farm.js server pages, queries, actions, and API handlers in development and the default universal
production runtime. Constructing the pair at module scope is safe.

Calling `api` in the browser or outside an active Farm.js request throws an actionable error; it
never silently falls back to HTTP.

### Base paths and forwarded headers

The local caller uses the app's server API mount, including custom base paths. A public `baseURL`
pointing at another origin affects `apiClient`, not local dispatch.

The current request's `Cookie`, `Authorization`, and `Accept-Language` headers are inherited;
shared options and per-call headers can override them. Other headers are not implicitly
forwarded. Do not place private tokens in the shared module: read them in server code and pass
them per call where needed.

### What local calls share with HTTP routes

- **Endpoint behavior.** Local calls use the same route matching, params, input/output
  validation, endpoint middleware, body limits, and response decoding as HTTP routes.
- **Serialization.** They still serialize request/response data; they avoid a network round trip,
  not all serialization.
- **Cancellation.** Request cancellation is inherited.
- **Caches.** Opt-in caches and in-flight requests are isolated by request and credentials, never
  shared between users.
- **Scopes.** Dynamic `$params()` scopes work identically for both callers.

### Direct-call boundaries

`api` is a direct endpoint caller, **not a replay of the full HTTP request pipeline**. It does not
run path-level HTTP middleware, redirects/rewrites, plugin request/response lifecycle hooks, or
deployment-layer checks. Put authorization and other rules required for both transports in the
endpoint's `middleware`. Use `apiClient` when an operation must go through HTTP middleware.

Response cookies and headers from a local endpoint do not automatically become headers on the
outer page response. Post-response work scheduled by an endpoint uses the enclosing request's
lifecycle. Integrations remain available under `api.integrations` and `apiClient.integrations`,
using their existing integration-dispatch semantics.

### Existing factories

- `createAPIClient()` remains supported for an HTTP-only caller, including standalone scripts with
  an absolute `baseURL`.
- `createServerAPIClient({ hello: { get: GET } })` remains supported for explicit
  endpoint-function maps in server-only modules. It returns the supplied functions and their raw
  results; passing only `{ request }` does **not** discover routes.

Prefer the paired factory for a shared module and a consistent `{ data, error, key }` app-route
result.

The HTTP-only factory retains the same route and integration inference:

```ts
import { createAPIClient } from "@farm.js/core/client";
import type { APIRouter } from "./api.generated";
import type { AppIntegrations } from "./integrations";

const http = createAPIClient<APIRouter, AppIntegrations>();
// Integration callers are under http.integrations.<configured namespace>.

const routesOnly = createAPIClient<APIRouter>({ integrations: false });
// Only the app's route tree is exposed; no reserved integration caller namespace.
```

`integrations: false` disables only the caller namespace, not the configured providers or their
HTTP routes. These overloads are available from the published `@farm.js/core/client` entry;
there is no need to import framework internals or cast the options.

## Integration callers

Use the same shared module for file routes, plugin routes, and configured integrations:

**src/lib/api.ts**

```ts
import { createApiClients } from "@farm.js/core/client";
import { apiRoutes, type APIRouter } from "./api.generated";
import type { AppIntegrations } from "./integrations";

export const { api, apiClient } = createApiClients<APIRouter, AppIntegrations>({
  routes: apiRoutes,
});
```

Export `AppIntegrations = typeof appIntegrations` from the server-only module containing the
registry passed to `farm.config.ts`'s `integrations` field. Import only its type here, not the
registry value or provider SDKs. The type describes existing integrations; it does not register
them. Farm.js supplies their caller metadata at runtime.

File and plugin routes keep their generated paths, such as `apiClient.hello.post(...)`.
Integrations live under the reserved `.integrations` namespace on both callers. For example, with
the `billing` integration from the
[custom integration guide](/docs/integrations/custom#shared-registration):

```ts
// Browser code
const checkout = await apiClient.integrations.billing.checkout.post({
  body: { priceId: "price_123" },
});

// Server code
const serverCheckout = await api.integrations.billing.checkout.post({
  body: { priceId: "price_123" },
});
```

Integration-specific defaults belong in `integrations: { data, headers, ... }` in the shared
factory options. Only put browser-safe values there. Set `integrations: false` if the app does
not need the reserved namespace.

The shared factory does not change integration execution semantics:

- **Result.** Integration calls return `{ data, error }`, not the app-route `{ data, error, key }`
  cache contract.
- **Server dispatch.** Server integration calls dispatch to a registered handler when possible and
  can fall back to HTTP when local dispatch is unavailable. App-route `api` calls instead require
  an active Farm.js server request and never fall back to HTTP.
- **Server-only operations.** Operations marked `isServer: true` remain available only through
  `api.integrations`, not `apiClient.integrations`.

### Integration-only callers

`createIntegrations<AppIntegrations>()` remains supported and is not deprecated. Existing apps do
not need to migrate. Use it when only integration callers are needed, or when you prefer to keep
them separate from app-route callers.

It returns integration namespaces directly: `apiClient.billing.checkout.post(...)` and
`api.billing.checkout.post(...)`. With `createApiClients`, those same calls need the
`.integrations` segment. Choose one setup for the shared module; do not create both pairs for the
same integrations.

**Options** are another reason to choose the separate factory:

- Shared `baseURL`, `headers`, `credentials`, and `data` defaults work with either setup: put them
  under `integrations` when using `createApiClients()`.
- Keep `createIntegrations()` when you want setup-level `request` or `forwardHeaders`, separate
  server defaults, or explicit source maps. The paired factory discovers configured integrations;
  it does not accept the integration-only factory's explicit source map or separate
  server-options argument.
- The paired factory's server integration calls still accept per-call overrides.

See the [options comparison and request-scoped example](/docs/integrations#integration-only-setup).
Keep request-bound callers and private server options in server-only code, not in the shared
browser module.

**Switching factories** requires updating the namespace and moving shared integration defaults
into the `integrations` option; it is not a drop-in rename.

**Separate modules.** For deliberately separate modules, use
`createApiClients<APIRouter>({ routes: apiRoutes, integrations: false })` for app routes and
`createIntegrations<AppIntegrations>()` for integration callers. Disabling the paired factory's
namespace does not unregister integrations or their HTTP routes; it only leaves integration access
to the separate caller module.

## Server Function Form Actions

`createServerFn` pairs with `useServerFn` when a mutation is naturally a form action. Use
`optimistic` to show the next UI state immediately, then let the server result replace it when
the action completes.

**src/actions/todos.ts**

```ts
import { createServerFn } from "@farm.js/core/server-fn";
import { z } from "zod";

export const addTodo = createServerFn({
  input: z.object({
    title: z.string().min(1),
  }),
  output: z.object({
    todos: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
      }),
    ),
  }),
  async handler({ input, signal }) {
    signal.throwIfAborted();
    return {
      todos: await db.todo.create({ data: input }),
    };
  },
});
```

### Input and output validation

`input` validates values before the handler runs. An optional `output` schema validates the
resolved handler result before it crosses the server-function boundary. Its parsed type becomes
the function's return type, and schema transforms are supported:

```ts
const PublicUser = z.object({
  id: z.string(),
  email: z.string().email(),
});

export const getUser = createServerFn({
  input: z.object({ id: z.string() }),
  output: PublicUser,
  async handler({ input }) {
    // PublicUser strips passwordHash before this result can reach the browser.
    return db.user.findUniqueOrThrow({ where: { id: input.id } });
  },
});
```

Output parsing also runs for direct server calls, form actions, and browser calls. Invalid results
reject the function just like invalid input. Keep the output contract narrow for private data;
do not rely on TypeScript alone to prevent an extra database field from being returned at runtime.

### Call it from a form

**src/components/todo-form.tsx**

```tsx
"use client";

import { useServerFn } from "@farm.js/core/server-fn/client";
import { addTodo } from "../actions/todos";

export function TodoForm() {
  const action = useServerFn(addTodo, {
    initialResult: { todos: [] },
    rollbackOnError: true,
    optimistic({ current, formData }) {
      return {
        todos: [
          ...(current?.todos ?? []),
          { id: "draft", title: String(formData?.get("title") ?? "") },
        ],
      };
    },
  });

  return (
    <form action={action.formAction}>
      <input name="title" />
      <button disabled={action.pending}>Add</button>
    </form>
  );
}
```

The optimistic callback receives the raw input, `formData` for form submissions, and the current
result. Return `undefined` when a submission should not change the optimistic result.

Use `rollbackOnError` for reversible UI state; keep authorization and validation on the server
function itself.

For `useServerFn` and `useAction`, `current` includes earlier optimistic transitions from the same
React batch. Three submissions that each return `(current ?? 0) + 1` from an initial result of `0`
therefore show `3`, even before React rerenders.

- The callback runs once per submission, including in Strict Mode.
- A failed latest submission with `rollbackOnError` restores the result immediately before that
  submission, including a previous optimistic value.
- A same-batch `reset()` restores the initial snapshot for subsequent submissions.
- If an optimistic callback itself resets or starts new work, the older transition cannot replace
  the reset or newer result.
- Reset still does not cancel execution of an already-started submission.

### Request and signal

- **Called from the browser,** `request` is the underlying Web `Request`, and `signal` aborts with
  that request.
- **A direct call made while rendering** can inherit the current render request.
- **A background or direct call outside request scope** has no `request` and receives a stable,
  non-aborted signal.

The same values are available to middleware. Pass `signal` to database or network clients that
support cancellation.

### Retries

`useServerFn` and `useAction` both accept `retry` with the API client's shape, `{ count, delay }`,
where `delay` is a fixed wait or an `(attempt) => ms` backoff starting at attempt `1`. The default
remains a single attempt.

Retries rerun the whole submission against the server function, so keep retried handlers
idempotent. `reset()` stops a waiting retry: the submission rejects with its last error and no
further attempts start.

### Reset and callbacks

For both `useServerFn` and `useAction`, `reset()` restores `initialResult` (or `null`), clears
the error, and returns the hook to idle.

It does not cancel server work: promises from earlier submissions still resolve or reject, but
their completions no longer change hook state or invoke completion callbacks. Requests started
after the reset have their own pending count, so older work cannot clear their pending state.

The `onSuccess`, `onError`, and `onSettled` options on these hooks are notification callbacks:

- **Errors.** Thrown errors and rejected promises from them are reported through `reportError`,
  or the console when unavailable, without replacing the server result/error or changing the
  pending count.
- **Not awaited.** Put required work in the server function or explicitly await it after the
  call.
- **Superseded submissions.** If `onSuccess` or `onError` synchronously resets the hook or starts
  another submission, the superseded submission's `onSettled` callback is skipped.
- **`throwOnFormError`** still controls whether `formAction` rethrows the server error, not a
  notification error.

### Which exports become actions

In the RSC renderer, Farm.js adds the React server boundary for exported `createServerFn` and
`createServerQuery` functions, and only those become callable actions. Other exports of the same
module, such as a plain `async function loadAccount(userId)` helper, stay ordinary server code: the
browser cannot call them, so they cannot skip the server function's middleware. Client components
can import only the server functions from that module.

A file that starts with `"use server"` keeps React's rule instead: every exported async function in
it is a callable action that anyone can invoke by id, without the middleware of the server
functions beside it. Authorize inside each of those functions, or keep helpers in a module without
the directive.

### Composable middleware

Use `createServerMiddleware` for server-only behavior shared by several functions, such as session
loading, authorization, transactions, rate limits, and auditing. Middleware can depend on other
middleware, and every context value is inferred by functions that install it.

```ts
import { createServerFn, createServerMiddleware } from "@farm.js/core/server-fn";

const withSession = createServerMiddleware({
  async handler({ request, next }) {
    if (!request) throw new Error("A request is required");

    const session = await getSession(request);
    if (!session.user) throw new UnauthorizedError();

    return next({ context: { session } });
  },
});

const withTransaction = createServerMiddleware({
  middleware: [withSession],
  async handler({ context, next }) {
    return db.transaction((tx) => next({ context: { tx } }));
  },
});

export const renameProject = createServerFn({
  middleware: [withTransaction],
  input: z.object({ projectId: z.string(), name: z.string().min(1) }),
  async handler({ input, context }) {
    // context.session and context.tx are both typed.
    await requireProjectEditor(context.session, input.projectId);
    return context.tx.project.update({
      where: { id: input.projectId },
      data: { name: input.name },
    });
  },
});
```

- **Dependencies** run first and are de-duplicated by middleware identity. For
  `middleware: [withTransaction, withAudit]`, a shared `withSession` dependency runs once.
- **Ordering.** The chain uses onion ordering: code before `await next()` runs from outer to
  inner, and code after it unwinds from inner to outer.
- **`next()`.** Every middleware must call `next()` exactly once and return its result. Throw to
  reject a request; middleware cannot silently skip the handler.
- **Validation.** Input validation finishes before the chain starts, while output validation runs
  after the whole chain unwinds.
- **Context** is created on the server, shallowly frozen, and never accepted from the browser.

Keep shared authentication in middleware, but still perform resource-specific authorization where
the resource is loaded. Derive identities, roles, tenant IDs, and rate-limit keys from the trusted
request or server state, never from unvalidated client fields. Middleware errors use the same
sanitized server-action error boundary as handler errors.

### Typed server function errors

Declare expected failures next to the input contract. `error` accepts only declared codes, validates
the public payload, and preserves the code, status, and data across the RSC action transport:

```ts
export const updateProduct = createServerFn({
  input: updateProductSchema,

  errors: {
    NOT_FOUND: {
      status: 404,
      data: z.object({ id: z.string() }),
    },
  },

  handler({ input, error }) {
    const product = findProduct(input.id);

    if (!product) {
      return error("NOT_FOUND", { id: input.id });
    }

    return product;
  },
});
```

`useServerFn`, `useMutation`, and `useFetcher` infer the declared error union. Narrow by `name` and
`code` to recover the exact payload:

```tsx
const update = useServerFn(updateProduct);

if (update.error?.name === "ServerFnFailure" && update.error.code === "NOT_FOUND") {
  // id is inferred as string.
  showMissingProduct(update.error.data.id);
}
```

- **Messages.** Add an optional `message` only when it is safe to display publicly.
- **Schemas.** Declared error data schemas must support synchronous `parse()` or `safeParse()`
  because `error()` throws immediately.
- **Status.** Hydrated calls carry `status` inside the Flight error envelope; progressive form
  submissions also use it as the HTTP status.
- **Unexpected exceptions** remain sanitized as a generic `ServerActionError`, without their
  message, stack, or custom properties.

### Action security

Farm.js validates action origin metadata, accepted form/RSC content types, action ID shape, and
request size before decoding an action. Browser calls use same-origin credentials and refuse
redirects.

Unexpected thrown values are logged on the server but become a generic `ServerActionError` in the
browser, so secrets and stack traces are not serialized.

Action references identify which function to execute; they are not authorization tokens. Check
authentication, roles, tenant ownership, and resource access inside every action that reads or
changes private data.

### Call server functions from agents

Add `mcp: { name: "..." }` to a server function or query and list it in `mcp.tools` to make it an
[MCP tool](/docs/plugins/mcp#server-functions-and-queries). Agents then call the same function as
your UI, through its own schema and middleware, without the browser action transport.

## Production notes

- Keep generated API types committed or generated during CI.
- Prefer typed body/query schemas for mutations.
- Use server callers for secrets, auth cookies, and internal-only provider actions.
- Use invalidation after mutations that change cached route data.
- Keep optimistic updates scoped to UI state you can confidently roll back.
- Keep `serverActions.allowedOrigins` narrow and use API routes for intentionally cross-origin
  callers.
- Return typed expected failures; reserve thrown errors for unexpected failures.
- Add narrow output schemas to functions that return private database records.
