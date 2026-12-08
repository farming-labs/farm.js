# One Web Request for `middleware().use()`

Status: Implemented. Development and production give `.use()` and config middleware a Web
`Request` whose body stays readable for the route.

## Problem

`ctx.request` in `middleware().use()` and `config.middleware[].handler` is a different object in
development and in production. The type says it is a Node `IncomingMessage`. Production gives
middleware a Web `Request`, and casts it to the type.

The same `.use()` middleware, sent the same `GET /?q=1` with `Cookie: session=abc`, on main
`9492b3ecc`:

| `ctx.request`            | `farm dev`               | production (`node-server`)     |
| ------------------------ | ------------------------ | ------------------------------ |
| instance of              | `IncomingMessage`        | `Request`                      |
| `.url`                   | `/?q=1`                  | `http://127.0.0.1:<port>/?q=1` |
| `.headers.get("cookie")` | throws, `get` is missing | `session=abc`                  |
| `.headers.cookie`        | `session=abc`            | `undefined`                    |
| `.socket.remoteAddress`  | `::1`                    | `127.0.0.1` (set by Farm.js)   |

Two things follow:

- **No header read works in both modes.** The middleware guide's own example,
  `readSession(ctx.request)`, can't be written once. A session check written against the type
  (`ctx.request.headers.cookie`) passes every dev test, then sees no cookie in production and
  sends every signed-in user to the sign-in page. A check written for the Web shape throws in dev.
  `examples/ssr-ssg-demo/src/app/dashboard/middleware.ts` already branches on
  `instanceof Headers` to work in both. Type-checking can't catch any of this, because the type
  matches development.
- **Reading the body in production breaks the route.** A `.use()` middleware that runs
  `await ctx.request.text()` before a `POST` API route makes the route answer `500`. The same
  request without the read answers `200`. The middleware consumed the only body the route had.

Not affected: request-first middleware (`export function middleware(request, ctx)`) and API
routes, which get a Web `Request` in every mode, and `ctx.url`, `ctx.pathname`, `ctx.method`,
`ctx.searchParams`, `ctx.cookies` and `ctx.headers`, which already behave the same in both.

## What Farm.js already has

- Production and edge targets build the middleware context from a Web `Request`
  (`createWebMiddlewareContext` in `packages/farm/src/middleware/production-runtime.ts`). They set
  `socket.remoteAddress` from the trusted client address and give `ctx.response` a
  `ServerResponse`-shaped shim.
- Request-first middleware gets its request from `createFarmMiddlewareRequest`
  (`packages/farm/src/middleware/request-body.ts`) in both modes. In dev it converts the Node
  request and reads the body once through the dev server's per-request cache, under
  `server.bodySizeLimit`. In production it splits the body only when middleware reads it, and
  hands the route the other half.

Every middleware path except `.use()` already gets that request.

## Proposal

Give `.use()` and config middleware the request that request-first middleware gets, in every
mode:

- `ctx.request` is the `Request` from `createFarmMiddlewareRequest`. Reading its body leaves the
  body for later middleware and the route. A middleware that never reads it pays nothing.
- `MiddlewareContext.request` is typed `Request & { readonly socket?: { remoteAddress?: string } }`.
  `socket.remoteAddress` stays because the storage guide and `examples/basic` read it for
  rate-limit keys, and production already provides it.
- `createContext()` from `@farm.js/core/middleware` keeps its signature. The context it returns
  holds the Web request.
- `ctx.response` doesn't change. Dev passes the Node `ServerResponse`, production passes the shim,
  and both cover the methods the type lists.
- The middleware guide shows the portable reads: `ctx.request.headers.get("cookie")`,
  `ctx.cookies.get(name)` and `await ctx.request.json()`.

## What changes for an app

- **Production behavior doesn't change** except that reading the body in `.use()` middleware stops
  breaking the route.
- **Development matches production.** Code that reads a Node-only member now fails in dev, where
  it already failed in production. The type change reports it at type-check time:

  | Node member                         | Use instead                                                |
  | ----------------------------------- | ---------------------------------------------------------- |
  | `ctx.request.headers.cookie`        | `ctx.request.headers.get("cookie")` or `ctx.cookies.get()` |
  | `ctx.request.headers["x-name"]`     | `ctx.request.headers.get("x-name")`                        |
  | `ctx.request.url` as a path         | `ctx.pathname` and `ctx.url.search`                        |
  | `ctx.request.on("data")`, `.pipe()` | `await ctx.request.text()`, `.json()` or `.body`           |
  | `ctx.request.socket.remoteAddress`  | unchanged                                                  |

- Code that already branches on both shapes keeps working.

## Costs

- **A breaking change for dev-only code and for types.** Anything that works in production today
  keeps working.
- **One `Request` per dev request that runs `.use()` middleware.** Request-first middleware
  already pays this in dev. The headers are copied and the body is read only when something reads
  it. The implementation PR measures dev request time before and after.

## Alternatives

1. **A Node-shaped request in production.** A fake `IncomingMessage` over the Web request on Node,
   Vercel, Netlify, Cloudflare, Deno and Bun would mean emulating Node streams and Node's
   path-only `url` on runtimes without Node. Request-first middleware and API routes would still
   use the Web shape.
2. **An honest union type, `IncomingMessage | Request`.** It's accurate, but every reader would
   have to branch on the shape, which is the bug.
3. **Fix only the production body read.** Wrapping each production handler fixes the `500`, but
   dev keeps its own shape and its own body path, and the header mismatch stays.

## Open questions

1. **When it ships.** Production behavior only gets a fix, so the next release with a migration
   note, or the next minor?
2. **A dev warning for one release.** Should dev log a one-time hint when middleware reads a
   Node-only member (`headers.cookie`, `on`, `pipe`)? That needs a proxy over the request, which
   is machinery the type change may make unnecessary.
3. **`ctx.response`.** It stays Node-shaped here. Returning a `Response`, or using `ctx.headers` and
   `ctx.cookies`, already works in both modes. Should a later RFC deprecate `ctx.response`?

As implemented: there's no dev warning, because the type change reports Node-only reads at
type-check time. `ctx.response` is unchanged. A body read over `server.bodySizeLimit` in `.use()`
middleware answers `413`, as it already did for request-first middleware. The standalone
`farmMiddleware()` Vite plugin from `@farm.js/plugin/middleware`, which serves plain Vite apps in
development only, still passes the Node request.

## Verification plan

- A dev and production (`node-server`) parity test with the table above as its assertions:
  `instanceof Request`, the absolute `url`, `headers.get()`, and `socket.remoteAddress` with
  `trustProxy` on and off.
- In both modes, a `.use()` middleware reads the JSON body and the `POST` route still receives it.
  The same holds for a request-first middleware after a `.use()` one, and for a body over
  `server.bodySizeLimit`, which answers `413` as the route would.
- `ctx.rewrite()` after a body read keeps the body for the rewritten route.
- Config middleware (`middleware: [{ handler }]`) and file middleware, with a `basePath`.
- A Vercel Edge build of the same fixture.
- `examples/ssr-ssg-demo` and `examples/basic` in dev and production.
- Dev request time with and without `.use()` middleware, before and after.
