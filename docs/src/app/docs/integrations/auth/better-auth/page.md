---
title: "Better Auth Integration"
description: "Mount a Better Auth instance in Farm.js and use its native client, database adapter, methods, and plugins."
section: "Integrations"
---

# Better Auth Integration

Most applications should begin with [Farm.js Auth](/docs/auth), which reduces email/password auth to `auth: true` and supplies Farm.js-owned server helpers and React APIs.

This lower-level integration remains the supported extension path when the app needs raw Better Auth plugins, adapters, providers, callbacks, or instance APIs. It is not deprecated by built-in auth. Farm.js mounts the handler, while the application owns the Better Auth configuration and Better Auth remains the source of truth for the auth API.

Use either top-level `auth` or `integrations.auth`, not both. They are alternative owners of the same auth catch-all route.

For a complete application-owned example, use the [Farm.js Better Auth Starter](https://github.com/farming-labs/farmjs-better-auth-starter). It keeps the Better Auth instance, database adapter, native client, and extension points explicit.

## SDK ownership

Better Auth is application-owned only. Farm.js cannot construct it from a small credential set because
the database, adapters, providers, plugins, callbacks, migrations, and cookie behavior are part of
the application's auth design. Create the Better Auth object in application code and pass it through
`instance`; Farm.js owns only catch-all route mounting and integration logging.

For a Farm.js-constructed alternative, use top-level [Farm.js Auth](/docs/auth). Do not configure both
ownership models in the same application.

## Add Better Auth

**Terminal**

```bash
farm add integration better-auth --ui
```

The command adds `better-auth` and its SQLite driver, creates a local SQLite-backed server instance, writes
`.env.example`, and, with `--ui`, adds a working sign-up, sign-in, session, and sign-out screen at
`/integrations/better-auth`.

pnpm runs a dependency's install script only when it's allowed, and the SQLite driver needs its own.
New starters allow it. In other pnpm apps, add it and run `pnpm install` again; without it, the
app stops with "Could not locate the bindings file".

```yaml title="pnpm-workspace.yaml"
allowBuilds:
  better-sqlite3: true
```

## Create the server instance

**src/lib/auth.ts**

```ts
import { betterAuth } from "better-auth";
import Database from "better-sqlite3";
import { getMigrations } from "better-auth/db/migration";

export const auth = betterAuth({
  database: new Database(process.env.BETTER_AUTH_DATABASE_PATH || "better-auth.sqlite"),
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  emailAndPassword: {
    enabled: true,
  },
});

const migrations = await getMigrations(auth.options);
await migrations.runMigrations();
```

The generated SQLite setup is designed to work immediately in local development. Configure a
persistent production database, managed migrations, social providers, plugins, and callbacks
before deploying. These settings remain in Better Auth rather than being duplicated in Farm.js
config.

## Register it

**src/lib/integrations.ts**

```ts
import { betterAuth } from "@farm.js/better-auth";
import { auth } from "./auth";

export const appIntegrations = {
  auth: betterAuth({
    instance: auth,
  }),
} as const;
```

The direct `@farm.js/better-auth` package import is what `farm add integration better-auth` writes.
The `@farm.js/integrations/better-auth` compatibility export remains supported for existing apps.

Farm.js mounts the instance handler for both methods:

```text
GET  /api/auth/[...auth]
POST /api/auth/[...auth]
```

There is no app-local `src/app/api/auth/[...auth]/route.ts` file to maintain.

Register `appIntegrations` through `integrations` in `farm.config.ts`. Do not also add the top-level `auth` key:

```ts
import { defineConfig } from "@farm.js/core";
import { appIntegrations } from "./src/lib/integrations";

export default defineConfig({
  integrations: appIntegrations,
});
```

## Create the browser client

**src/lib/auth-client.ts**

```ts
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  baseURL: "",
});
```

An empty `baseURL` keeps browser calls on the current Farm.js origin.

## Use Better Auth

```ts
const result = await authClient.signIn.email({
  email: "ada@example.com",
  password: "correct-horse-battery-staple",
});
```

```ts
const session = await authClient.getSession();
await authClient.signOut();
```

Farm.js does not see these calls. After one that signs the visitor in or out, call `router.refresh()`
from [`useRouter()`](/docs/routing): it renders the page again and drops the pages that links fetched
with the old session.

The available methods and response types come from Better Auth and its plugins. Farm.js does not generate a parallel `api.auth` caller tree for the catch-all handler.

## Protect application routes

`betterAuth(...)` does not accept `protectedRoutes`. Read the session with Better Auth in server code or call the instance from [Farm.js middleware](/docs/middleware), then apply your app's authorization rules.

For client-only guards, wait for `authClient.getSession()` before rendering private data, but keep sensitive authorization on the server.

## What Farm.js owns

| Farm.js                                           | Better Auth                                                  |
| ------------------------------------------------- | ------------------------------------------------------------ |
| Registers the integration in `farm.config.ts`.    | Defines users, accounts, sessions, and verification records. |
| Mounts `GET` and `POST` on `/api/auth/[...auth]`. | Routes each auth action inside the catch-all handler.        |
| Adds integration logging around mounted requests. | Owns adapters, providers, plugins, callbacks, and cookies.   |
| Removes the need for a manual route module.       | Supplies the React client and server APIs.                   |

## Better Auth running in Convex

When Better Auth runs inside Convex as the `@convex-dev/better-auth` component, Convex owns auth
and this integration is not used. `convex()` from `@farm.js/convex` detects the component instead. It forwards `/api/auth/*` to your Convex deployment, so sign-in stays on
your domain and server-rendered pages can read the session. See
[Convex: auth with Better Auth](/docs/integrations/convex#auth-with-better-auth-running-in-convex).

## Adapter options

| Option     | Required | Use                                                    |
| ---------- | -------- | ------------------------------------------------------ |
| `instance` | Yes      | Better Auth instance with a `handler(request)` method. |
| `log`      | No       | Farm.js integration lifecycle and route logger.        |

## Production checklist

- Set a strong `BETTER_AUTH_SECRET` and the public `BETTER_AUTH_URL`.
- Configure a persistent production database and run Better Auth migrations.
- Keep database and OAuth credentials server-only.
- Verify trusted origins, cookies, and proxy headers on the deployed origin.
- Test sign-up, sign-in, session reads, sign-out, provider callbacks, and every enabled plugin.

When upgrading an existing installation to Better Auth 1.7, review the generated schema before
deploying. Run `compileFarmAuthMigration()` (or the Better Auth migration command) against a copy
of the production database, resolve duplicate account keys and any provider or plugin-specific
data steps, then apply the reviewed migration before starting the new application version.
