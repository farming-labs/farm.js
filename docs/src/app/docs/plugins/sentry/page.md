---
title: "Sentry"
description: "Report Farm.js server errors with route context, trace requests, and flush pending Sentry events safely."
section: "Plugin Ecosystem"
---

# Sentry

`@farm.js/sentry` connects Farm.js's request, render, build, and shutdown lifecycle to Sentry. It reports server errors with Farm.js event and route context, names request spans by route pattern, and safely flushes pending events without letting monitoring failures stop the application.

## Install

Install the Farm.js plugin and the Sentry Node SDK:

```bash
pnpm add @farm.js/sentry @sentry/node
```

`@farm.js/sentry` provides the Farm.js lifecycle integration. `@sentry/node` collects and sends the events. The SDK is an optional peer dependency so applications can control its version or supply a compatible SDK explicitly.

## Configure

Add the Sentry project DSN to the application environment:

```bash
SENTRY_DSN=https://examplePublicKey@o0.ingest.sentry.io/0
```

Register the plugin in `farm.config.ts`:

```ts
import { defineConfig } from "@farm.js/core";
import { sentryPlugin } from "@farm.js/sentry";

export default defineConfig({
  plugins: [
    sentryPlugin({
      dsn: process.env.SENTRY_DSN,
      tracesSampleRate: 0.1,
    }),
  ],
});
```

The DSN is the only credential needed to report runtime events. A Sentry auth token is only needed for a separate source-map upload workflow.

Without a DSN, for example when `SENTRY_DSN` is unset in local development, the plugin and `registerSentry` stay inert: they do not load `@sentry/node`, listen for Farm.js events, or open request spans. The plugin still reports to a Sentry client the application initialized itself before the server started, such as with `Sentry.init` in `src/instrumentation.ts`, and to an SDK passed through `sdk`.

## Initialize before application modules

The Node SDK instruments modules as they load. Initialize it from `src/instrumentation.ts` so HTTP and database instrumentation attaches before the rest of the application starts:

```ts
import { registerSentry } from "@farm.js/sentry";

export const register = registerSentry({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 0.1,
});
```

The plugin still captures Farm.js errors without this file, but automatic HTTP and database instrumentation will not attach.

## What it captures

| Farm.js lifecycle         | Sentry behavior                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Runtime start             | Resolves and initializes the SDK once.                                                                           |
| Request context           | Names the request span by route pattern, such as `GET /users/[id]`.                                              |
| Response                  | Records the response status and finishes plugin-owned spans.                                                     |
| Runtime and render errors | Captures the exception with the Farm.js event, request kind, and route context.                                  |
| Browser errors            | Captures errors Farm.js catches on the client with the Farm.js phase and page context, when `browserDsn` is set. |
| Runtime shutdown          | Flushes pending events without allowing a flush failure to stop shutdown.                                        |
| Production build          | Generates source maps when `sourceMaps` is enabled.                                                              |

When the Sentry SDK already created an HTTP span, Farm.js renames that span instead of creating a competing request span. Automatic HTTP and database spans therefore remain correctly nested.

## Serverless deployments

Some serverless hosts terminate an invocation without running the normal shutdown lifecycle. Enable response flushing on those deployments:

```ts
sentryPlugin({
  dsn: process.env.SENTRY_DSN,
  flushOnResponse: true,
});
```

Farm.js hands the flush promise to `waitUntil`, allowing supported hosts to keep the invocation alive long enough to deliver pending events. Rejected flushes are logged and do not replace the application response or original error.

## Pass an existing SDK

Applications can pass the Sentry SDK module instead of letting the plugin import it:

```ts
import * as Sentry from "@sentry/node";
import { sentryPlugin } from "@farm.js/sentry";

sentryPlugin({
  sdk: Sentry,
  dsn: process.env.SENTRY_DSN,
});
```

The `sdk` option accepts the module's structural API, not a separately constructed client. If the application already initialized Sentry, the plugin detects the active client and does not initialize it again.

## Options

| Option             | Default        | Description                                                                                                                  |
| ------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `dsn`              |                | Sentry project DSN.                                                                                                          |
| `browserDsn`       |                | Browser project DSN, provided explicitly. Never reuse the server DSN.                                                        |
| `environment`      | Farm.js mode   | Environment name. Without it, `sentryOptions.environment`, then `SENTRY_ENVIRONMENT`, then `development` or `production`.    |
| `release`          |                | Release identifier for the deployment.                                                                                       |
| `tracesSampleRate` |                | Fraction of requests traced. Errors are always reported.                                                                     |
| `sendDefaultPii`   | `false`        | Include request headers and user data. `sentryOptions.sendDefaultPii` also works.                                            |
| `enabled`          | `true`         | Set to `false` to keep the hooks registered without reporting.                                                               |
| `sdk`              | `@sentry/node` | Compatible SDK module to use instead of importing `@sentry/node`.                                                            |
| `flushOnResponse`  | `false`        | Flush after successful and failed requests for serverless deployments.                                                       |
| `flushTimeoutMs`   | `2000`         | Maximum time allowed for each flush.                                                                                         |
| `sourceMaps`       | `false`        | Generate production source maps. This does not upload them.                                                                  |
| `sentryOptions`    | `{}`           | Extra `Sentry.init` options such as `beforeSend`, `ignoreErrors`, or `debug`. The options above win over the same keys here. |

`sendDefaultPii` remains disabled by default because error events can contain request headers and user information. Set it to `true`, either as an option or in `sentryOptions`, to opt in.

The environment defaults to the mode Farm.js runs in, so errors from `farm dev` are filed under `development`, with or without `src/instrumentation.ts`. Browser errors follow the same default.

## Source maps

`sourceMaps: true` generates production source maps but does not upload them to Sentry. Upload the generated maps separately with Sentry's tooling. Enabling source maps moves minification to Nitro's terser, so install its build dependency too:

```bash
pnpm add -D @rollup/plugin-terser
```

## Runtime support

The default SDK integration currently supports Node presets. Cloudflare Workers require `@sentry/cloudflare`, so early `registerSentry` initialization is a no-op for `edge` and `bun` runtimes.

If a DSN is configured but no SDK resolves, Farm.js logs a clear error and continues without reporting. Monitoring failures must not prevent the application from starting, responding, or shutting down.

## Browser errors

Errors Farm.js catches on the client reach the client `error` hook, which has no consumer until a browser DSN is configured:

```ts
sentryPlugin({
  dsn: process.env.SENTRY_DSN,
  browserDsn: process.env.PUBLIC_SENTRY_DSN,
});
```

`browserDsn` must be a separate browser DSN, provided explicitly — never reuse the server DSN. A browser DSN is public by design (it ships in the browser bundle); a server DSN is a secret.

Only the browser DSN and scalar options cross into the browser bundle. Without `browserDsn` no browser code is registered and `@sentry/browser` stays out of the browser bundle.

Each browser error Farm.js reports carries:

- the Farm.js error phase, as the `farm.phase` tag
- the path of the page it happened on, as `path` in the `page` context
- the route pattern, as `route` in the `page` context, when the error happened during a navigation

Farm.js reports only the errors it catches. Window errors and unhandled rejections are left to Sentry's own handlers, so they are reported once, with Sentry's mechanism.

The exception is a window error or unhandled rejection that happens while the SDK is still loading, before Sentry's handlers exist: Farm.js reports it once the SDK is ready, so it is not lost.

Install the browser SDK for browser error reporting:

```bash
pnpm add @sentry/browser
```

The browser SDK is loaded in the background: loading starts in the client `setup` hook and hydration does not wait for it — the `error` hook awaits the load instead. If a browser DSN is configured but `@sentry/browser` is not installed, Farm.js logs a clear error telling you to install it, and continues without reporting.

To pass an SDK the application already initialized instead, register the reporter from the app client entry:

```ts
// src/client.ts
import { defineClient } from "@farm.js/core/client/lifecycle";
import { sentryClient } from "@farm.js/sentry/client";
import * as Sentry from "@sentry/browser";

export default defineClient(sentryClient({ sdk: Sentry }));
```

An already-initialized SDK reports without `browserDsn`; pass `browserDsn` as well only if the SDK still needs initializing.

If a browser DSN is configured but no SDK resolves, Farm.js logs a clear error and continues without reporting. Monitoring failures must not prevent the application from starting, responding, or shutting down.
