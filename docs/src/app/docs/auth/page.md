---
title: "Built-in Authentication"
description: "Enable Farm.js's built-in email/password authentication with one config key, server helpers, and a React hook."
section: "Core"
---

# Built-in Authentication

Farm.js Auth is a built-in Farm.js framework feature for applications that need ordinary
email/password authentication without configuring a provider instance. It is enabled through the
top-level `auth` framework config—not through `integrations.auth`.

The implementation lives in the first-party `@farm.js/auth` runtime package so database drivers and
the authentication engine do not bloat `@farm.js/core`. Farm.js loads that package only when
built-in auth is enabled.

Install the optional runtime:

```bash
pnpm add @farm.js/auth
```

Then enable the built-in feature:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  auth: true,
});
```

That one key:

- enables email/password sign-up and sign-in;
- mounts `GET` and `POST` auth actions below `/api/auth`;
- creates and refreshes database-backed sessions;
- exposes Farm.js server helpers and React APIs;
- uses `.farm/auth.sqlite` in local development;
- uses a Postgres `DATABASE_URL` in production.

`auth: { enabled: true }` is also accepted when keeping feature switches in object form.
`auth: true` is the canonical shorthand.

## Start from a complete app

The [Farm.js Auth Starter](https://github.com/farming-labs/farmjs-auth-starter) demonstrates the
complete built-in path: email/password forms, server helpers, the React hook, protected middleware,
local SQLite, and production Postgres configuration.

```bash
git clone https://github.com/farming-labs/farmjs-auth-starter.git
cd farmjs-auth-starter
pnpm install
pnpm dev
```

## Server helpers

Read the current session or user from a Server Component, server function, middleware, or route
handler:

```ts
import { auth } from "@farm.js/auth/server";

const session = await auth.session();
const user = await auth.user();
```

Both return `null` for an anonymous request. Use the same methods with `required: true` when the
request must be authenticated:

```ts
const user = await auth.user({ required: true });
```

An anonymous request throws a `401` response with the stable code `FARM_AUTH_REQUIRED`. There is no
separate `requireUser` API to learn.

The server helpers read the session without extending it, because extending it sends a new cookie
and a helper has no response to put it on. Sessions are extended by the auth route: once per
`session.updateAge`, the client's next session read (`useAuth` or `getSession`) moves the expiry
forward and refreshes the cookie with it.

Farm.js Auth does not configure or inspect pages. Authentication answers who made the current
request; each page, server function, or API route decides what that user may do.

## React hook

Use `useAuth` in a Client Component:

```tsx
"use client";

import { useAuth } from "@farm.js/auth/client";

export function AccountMenu() {
  const { user, isPending, signOut } = useAuth();

  if (isPending) return <span>Loading…</span>;
  if (!user) return <a href="/sign-in">Sign in</a>;

  return <button onClick={() => signOut()}>Sign out {user.email}</button>;
}
```

The client entry also exports `signIn`, `signUp`, `signOut`, and `getSession` for forms that do not
need the hook:

```ts
import { signIn, signUp } from "@farm.js/auth/client";

await signUp({
  name: "Ada Lovelace",
  email: "ada@example.com",
  password: "correct-horse-battery-staple",
});

await signIn({
  email: "ada@example.com",
  password: "correct-horse-battery-staple",
});
```

The next page the visitor opens is fetched with the new session, also when a link had fetched it
before. The page on screen stays as it is: call `router.refresh()` to render it again, or navigate.

## Configuration

The default is intentionally useful. Add options only when application policy differs:

```ts
export default defineConfig({
  auth: {
    enabled: true,
    appName: "Acme",
    emailAndPassword: {
      minPasswordLength: 12,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
  },
});
```

| Option                          | Default             | Purpose                                           |
| ------------------------------- | ------------------- | ------------------------------------------------- |
| `enabled`                       | `true`              | Temporarily disable configured auth.              |
| `appName`                       | `"Farm app"`        | Name used in auth metadata and messages.          |
| `basePath`                      | `"/api/auth"`       | Route prefix for auth actions.                    |
| `emailAndPassword`              | enabled             | Password length policy, or `false` to disable.    |
| `session`                       | 7 days              | Session lifetime and refresh interval in seconds. |
| `database.url`                  | `DATABASE_URL`      | Explicit Postgres connection string.              |
| `database.path`                 | `.farm/auth.sqlite` | Local SQLite path.                                |
| `database.migrateInDevelopment` | `true`              | Update the local schema lazily on first auth use. |

This interface stays at application-policy level. It does not expose a Better Auth instance or
require Better Auth imports in application code.

Farm.js Auth sends no email, so it cannot require verified email addresses:
`emailAndPassword.requireEmailVerification: true` is a configuration error rather than a setting
that refuses every sign-in. To verify addresses, use the
[Better Auth integration](/docs/integrations/auth/better-auth) and configure Better Auth's
`emailVerification.sendVerificationEmail`.

`basePath` accepts a stable application pathname, with or without its leading slash. URLs, query
strings, fragments, dot segments, backslashes, control characters, and encoded path separators are
rejected.

If `basePath` is customized, create matching client helpers once:

```ts
import { createFarmAuthClient } from "@farm.js/auth/client";

export const { useAuth, signIn, signUp, signOut } = createFarmAuthClient({
  basePath: "/account/auth",
});
```

## Database and deployment

Local schema creation happens lazily when auth is first used. Loading `farm.config.ts` and running
`farm build` never connect to the database and never run migrations.

For production, set:

```bash
DATABASE_URL=postgres://...
FARM_AUTH_SECRET=...
FARM_AUTH_URL=https://example.com
```

### Production schema

Apply the production schema before serving traffic:

```bash
farm auth migrate
```

The migration command needs `DATABASE_URL`, but it does not require the runtime secret.

To read the statements before they touch the database, ask for them instead of applying:

```bash
farm auth migrate --dry-run
farm auth migrate --write auth-schema.sql
```

Both print or save exactly what `farm auth migrate` would run and change nothing. Better Auth owns
this schema, so the statements come from its migrator rather than from the table declarations a
plugin makes to `farm <plugin> migrate`.

### Database URL

Farm.js Auth uses `DATABASE_URL` only when it is a `postgres://` or `postgresql://` URL. Other tools
share the variable, so another scheme, such as Prisma's `file:./dev.db` or a `mysql://` URL, is
handled by mode:

- **In development** it is ignored with a log line, and auth keeps the local SQLite file.
- **In production** it is an error that names the scheme.

To give auth a Postgres database of its own, set `auth.database.url`.

### Auth secret

`AUTH_SECRET` and `BETTER_AUTH_SECRET` remain accepted as secret aliases. Without one, development
generates a random secret once per app in `.farm/auth-secret` (gitignored) and reuses it across
restarts.

### Auth URL and trusted origins

The auth routes reject any origin that is neither the base URL nor a trusted host.

**On Vercel**, the auth URL is inferred when `FARM_AUTH_URL` is absent:

- A production deployment uses `VERCEL_PROJECT_PRODUCTION_URL`, the project's canonical domain.
- A preview uses its own `VERCEL_URL`.

The deployment and branch hostnames stay trusted alongside it, so a deployment URL still works for
testing. Set `FARM_AUTH_URL` explicitly when the app is served from a domain Vercel does not
report, such as a proxy in front of the deployment.

**In `farm dev`** without `FARM_AUTH_URL`, the auth routes also trust the origin the dev server is
serving the request on. Any dev port, the Android emulator's `http://10.0.2.2:<port>`, and a LAN
address under `farm dev --host` can therefore sign in.

- Only `localhost`, `*.localhost`, and IP addresses qualify, the hosts Vite accepts without
  `server.allowedHosts`.
- A custom dev hostname still needs `FARM_AUTH_URL`.
- A page on another origin is still rejected.

**In production**, Farm.js Auth trusts only `FARM_AUTH_URL` and the Vercel hostnames above.

### Sign-in rate limit

Better Auth's sign-in rate limit keys on the client address Farm.js resolves for the request: the
server's peer address, or the last `X-Forwarded-For` hop (the one your proxy appended) only when
[`server.trustProxy`](/docs/configuration) is on.

A client-sent forwarding header never picks the bucket on its own. Behind a proxy, enable
`trustProxy` so visitors are not all counted as the proxy's address.

## Mobile apps

In a [mobile app](/docs/mobile), users sign in once and stay signed in on every screen. There is
nothing to configure.

- **Web screens** sign in exactly as in a browser, with the session cookie in the WebView.
- **Native screens** send no cookies, so after a sign-in the app trades that session for a
  **device token**. It is kept in the Keychain on iOS and encrypted with an Android Keystore key on
  Android.

Requests from native screens carry the token as `Authorization: Bearer`, and on the server they run
as the same session: `auth.user()`, protected routes, API routes, and server functions all see the
signed-in user.

### React Native screens

React Native screens (`page.native.tsx`) use the same import as the web:

```tsx
// src/app/account/page.native.tsx
import { Button, Text } from "react-native";
import { useAuth } from "@farm.js/auth/client";

export default function Account() {
  const { user, isPending, signIn, signOut } = useAuth();
  if (isPending) return <Text>Loading</Text>;
  if (user) return <Button title={`Sign out ${user.email}`} onPress={() => void signOut()} />;
  return (
    <Button
      title="Sign in"
      onPress={() => void signIn({ email: "ada@example.com", password: "correct-horse" })}
    />
  );
}
```

`signIn`, `signUp`, `getSession`, `useAuth` and `signOut` return what they return on the web. A
sign-in on either kind of screen signs both in, and `signOut()` ends the session and forgets the
device. Metro resolves the package's React Native build; web bundles do not change.

### Device tokens

- **Production storage.** Device tokens are stored with Farm.js storage under `farm-mobile`. Mount
  persistent storage there (`storage.mounts`); the in-memory default forgets every device when the
  server restarts.
- **Browsers cannot use tokens.** The token endpoints and bearer requests refuse anything a browser
  sends (`Origin` or `Sec-Fetch-*` headers), so no web page can mint, refresh, or use a token, and
  browser CSRF protection is unchanged.
- **Tokens follow the session.** Access tokens last 15 minutes and refresh for up to 30 days. Each
  refresh checks the database that the session behind the device still exists, even with Better
  Auth's `session.cookieCache` on. A web sign-out, a revoked or expired session, or a reused
  refresh token ends the device.
- **A token refresh does not extend the session.** A web or native screen reading it through the
  auth route (`useAuth`, `getSession`) does.

### Auth support on native screens

| Auth                             | Signed-in native screens                                          |
| -------------------------------- | ----------------------------------------------------------------- |
| `auth: true` (this page)         | Supported                                                         |
| `@farm.js/better-auth`           | Supported                                                         |
| Auth0, Auth.js, WorkOS, Supabase | Not yet                                                           |
| Clerk                            | Not yet: Clerk refreshes its session cookie from a browser script |
| A custom integration             | Add a `session(request)` reader to it                             |

Not yet supported:

- social and OAuth sign-in from native screens (they need a browser session; sign in on a web
  screen instead);
- apps on the RSC pipeline (they cannot use `auth` yet);
- proof that a request comes from your own app binary (App Attest and Play Integrity are planned).

## Extend with Better Auth

The built-in path is intentionally opinionated, but it does not replace the existing Better Auth
integration. Both approaches are supported:

| Need                                                                 | Configuration owner                            |
| -------------------------------------------------------------------- | ---------------------------------------------- |
| Email/password auth with Farm.js defaults, helpers, and hooks        | Top-level `auth: true`                         |
| Better Auth plugins, adapters, providers, callbacks, or instance API | `integrations.auth` with an app-owned instance |

Choose the integration path when the application should own the complete Better Auth
configuration:

```ts
import { defineConfig } from "@farm.js/core";
import { betterAuth } from "@farm.js/better-auth";
import { auth } from "./src/lib/auth";

export default defineConfig({
  integrations: {
    auth: betterAuth({
      instance: auth,
    }),
  },
});
```

This keeps working as the advanced extension path. Farm.js mounts the app-owned instance, while the
application continues to use Better Auth's native server APIs and client. See the
[Better Auth integration guide](/docs/integrations/auth/better-auth) for the complete setup.

Do not configure top-level `auth` and `integrations.auth` together. Each path owns the auth
catch-all route, so Farm.js reports a configuration error instead of choosing one implicitly.

For a provider-owned UI, enterprise SSO, or another provider-specific API, choose one of the other
[auth integrations](/docs/integrations/auth).
