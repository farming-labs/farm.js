# @farm.js/sentry

Sentry error reporting and tracing for Farm.js applications. It maps Farm's request, render and
build lifecycles onto Sentry, so errors arrive with route context and requests are traced.

See [Stability and Support](https://farmjs.dev/docs/stability) for what this package guarantees.

## Install

```bash
pnpm add @farm.js/sentry @sentry/node
```

`@sentry/node` is an optional peer dependency. If a `dsn` is configured and it is not installed,
the plugin logs a clear error and continues without reporting rather than preventing the
application from starting.

For browser reporting, also install the browser SDK:

```bash
pnpm add @sentry/browser
```

## Configure

```ts
import { defineConfig } from "@farm.js/core";
import { sentryPlugin } from "@farm.js/sentry";

export default defineConfig({
  plugins: [
    sentryPlugin({
      dsn: process.env.SENTRY_DSN,
      tracesSampleRate: 0.1,
      sourceMaps: true,
    }),
  ],
});
```

Without a `dsn`, for example when `SENTRY_DSN` is unset in local development, the plugin and
`registerSentry` stay inert: they do not load `@sentry/node`, listen for Farm.js events, or open
request spans. The plugin still reports to a Sentry client the application initialized itself
before the server started, such as with `Sentry.init` in `src/instrumentation.ts`, and to an SDK
passed through `sdk`.

## Initialize early

The Node SDK patches other modules as they load, so it has to run before the rest of the
application. Add an instrumentation file for that:

```ts
// src/instrumentation.ts
import { registerSentry } from "@farm.js/sentry";

export const register = registerSentry({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 0.1,
});
```

Without this the plugin still reports errors, but the SDK's automatic database and HTTP
instrumentation will not attach.

## Browser errors

Errors Farm.js catches on the client, such as hydration failures, reach the client `error` hook, which
has no consumer until a browser DSN is configured:

```ts
sentryPlugin({
  dsn: process.env.SENTRY_DSN,
  browserDsn: process.env.PUBLIC_SENTRY_DSN,
});
```

`browserDsn` must be a separate browser DSN, provided explicitly — never reuse the server DSN. A
browser DSN is public by design (it ships in the browser bundle); a server DSN is a secret. Only
the browser DSN and scalar options cross into the browser bundle. Without `browserDsn` no browser
code is registered and `@sentry/browser` stays out of the browser bundle.

Browser errors are tagged with the Farm.js error phase (`farm.phase`) and the page they happened on,
with the route pattern when the error happened during a navigation. Window errors and unhandled
rejections are left to Sentry's own handlers, so they are reported once, with Sentry's mechanism.
One that happens while the SDK is still loading, before Sentry's handlers exist, is reported by
Farm.js once the SDK is ready, so it is not lost.

Loading starts in the client `setup` hook and hydration does not wait for the SDK download — the
`error` hook awaits the load instead. If a browser DSN is configured but `@sentry/browser` is not
installed, Farm.js logs a clear error telling you to install it, and continues without reporting.

To pass an SDK the application already initialized instead, register the reporter from the app
client entry:

```ts
// src/client.ts
import { defineClient } from "@farm.js/core/client/lifecycle";
import { sentryClient } from "@farm.js/sentry/client";
import * as Sentry from "@sentry/browser";

export default defineClient(sentryClient({ sdk: Sentry }));
```

An already-initialized SDK reports without `browserDsn`; pass `browserDsn` as well only if the SDK
still needs initializing.

## What it does

| Hook              | Behavior                                                                 |
| ----------------- | ------------------------------------------------------------------------ |
| `runtime.start`   | initializes the SDK if nothing has already, and listens for error events |
| `runtime.context` | names the request span by route pattern                                  |
| `runtime.after`   | sets the span status from the response                                   |
| `runtime.error`   | captures the exception with route, kind and request context              |
| `runtime.close`   | flushes pending events on shutdown                                       |
| `client.error`    | captures browser errors with the Farm phase and page context             |
| `build.configure` | enables source maps when `sourceMaps` is set                             |

Spans are named by route pattern rather than pathname, so `/users/[id]` stays one span name
instead of one per user.

Where the SDK's own HTTP instrumentation has already opened a span for the request, the plugin
renames that one rather than starting another, so automatic HTTP and database spans stay nested
under the request. It only creates a span when nothing is active.

## Serverless

Hosts that can terminate a process without a shutdown signal never run `runtime.close`, so
pending events are lost. Flush inside the request instead:

```ts
sentryPlugin({
  dsn: process.env.SENTRY_DSN,
  flushOnResponse: true,
});
```

The flush is handed to `waitUntil`, so the host keeps the invocation alive until it completes.

## Options

| Option             | Default        | Description                                                                                                               |
| ------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `dsn`              |                | Sentry project DSN.                                                                                                       |
| `browserDsn`       |                | Browser project DSN, provided explicitly. Never reuse the server DSN.                                                     |
| `environment`      | Farm.js mode   | Environment name. Without it, `sentryOptions.environment`, then `SENTRY_ENVIRONMENT`, then `development` or `production`. |
| `release`          |                | Release identifier for the deploy.                                                                                        |
| `tracesSampleRate` |                | Fraction of requests traced. Errors are always sent.                                                                      |
| `sendDefaultPii`   | `false`        | Include request headers and user data. `sentryOptions.sendDefaultPii` also works.                                         |
| `enabled`          | `true`         | Set false to register the hooks but report nothing.                                                                       |
| `sdk`              | `@sentry/node` | An SDK module to use instead of importing it.                                                                             |
| `flushOnResponse`  | `false`        | Flush after every response and after a failed request.                                                                    |
| `flushTimeoutMs`   | `2000`         | Flush timeout.                                                                                                            |
| `sourceMaps`       | `false`        | Generate source maps in the production build. Does not upload them, see below.                                            |

`sendDefaultPii` stays off by default because error events can carry request headers and user
data. Set it to `true`, either as an option or in `sentryOptions`, to opt in.

The environment defaults to the mode Farm.js runs in, so errors from `farm dev` are filed under
`development`, with or without `src/instrumentation.ts`. Browser errors follow the same default.

## Source maps

`sourceMaps: true` only generates source maps during the production build. It does not upload
them to Sentry, so production stack traces stay minified until the maps are uploaded separately,
for example with `sentry-cli`. Uploading from the build is not implemented yet.

Farm only uses its fast Oxc minifier while source maps are off, so enabling them moves
minification to Nitro's terser:

```bash
pnpm add -D @rollup/plugin-terser
```

Without it the production build fails with `Cannot find module '@rollup/plugin-terser'`.

## Runtime support

Node presets. `@sentry/node` does not run on Cloudflare Workers, which need `@sentry/cloudflare`
instead, so `registerSentry` is a no-op on `edge` and `bun` runtimes. Edge support is tracked
separately. Browser reporting runs in the browser through `@sentry/browser` and is unaffected by
the server runtime; it only needs `browserDsn`.

## Bring your own SDK

`sdk` accepts anything matching the small structural interface the plugin uses, which is also
how the package is unit tested:

```ts
import * as Sentry from "@sentry/node";

sentryPlugin({ sdk: Sentry });
```
