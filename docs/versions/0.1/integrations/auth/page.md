---
title: "Auth Integrations"
description: "Choose and configure Better Auth, Auth.js, Clerk, Auth0, WorkOS, or Supabase in a Farm.js app."
section: "Integrations"
---

# Auth Integrations

For the simplest email/password application, start with [Farm.js's built-in Authentication](/docs/0.1/auth):

```ts
export default defineConfig({
  auth: true,
});
```

This is a top-level framework feature, not an `integrations.auth` provider. It supplies a Farm.js-owned server API and React hook without a provider instance in application config.

The integration path remains fully supported when an application needs provider-specific behavior or wants to own a lower-level auth engine. For example, `integrations.auth: betterAuth({ instance })` lets the application control the complete Better Auth configuration. The two paths are alternatives: configure either top-level `auth` or `integrations.auth`, never both.

## Start from the matching starter

| Authentication owner                                             | Complete starter                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Farm.js owns the default email/password flow through `auth: true`   | [Farm.js Auth Starter](https://github.com/farming-labs/farmjs-auth-starter)               |
| Your app owns a Better Auth instance through `integrations.auth` | [Farm.js Better Auth Starter](https://github.com/farming-labs/farmjs-better-auth-starter) |

Farm.js supports two auth integration styles:

- **Farm.js-owned auth flows** create login, callback, logout, and session or profile routes. Auth0, WorkOS, and Supabase use this model.
- **Provider-owned auth flows** mount a provider handler or app wrapper. Better Auth, Auth.js, and Clerk use this model.

That distinction determines whether you call auth through Farm.js's generated `api` clients or through the provider's native SDK.

SDK construction is a separate choice. WorkOS, Supabase, and Clerk can construct their SDK client from integration options or documented environment variables when `instance` is omitted; pass `instance` when the application should construct and own that client instead. An injected instance always wins over constructor options. Auth.js and Better Auth require an application-owned instance because their providers, adapters, callbacks, and plugins are application-specific. Auth0's optional `instance` is a middleware adapter for mounting an existing auth implementation, not an Auth0 SDK client.

## Choose by ownership

| Provider                                           | Farm.js owns                                                                                                   | Your app or provider owns                                                   |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Auth0](/docs/0.1/integrations/auth/auth0)             | OAuth routes, PKCE/state validation, local session cookie, profile route, protected-route redirects         | Auth0 tenant, connections, actions, and user records                        |
| [WorkOS](/docs/0.1/integrations/auth/workos)           | AuthKit redirects, callback, sealed session cookie, session route, protected-route redirects                | WorkOS organizations, SSO configuration, and user management                |
| [Supabase](/docs/0.1/integrations/auth/supabase)       | Email/password and OAuth routes, SSR cookies, optional auth pages, session route, protected-route redirects | Supabase project, providers, policies, and user data                        |
| [Clerk](/docs/0.1/integrations/auth/clerk)             | `ClerkProvider` registration and optional request middleware                                                | Clerk UI, hooks, sessions, organizations, and account flows                 |
| [Auth.js](/docs/0.1/integrations/auth/authjs)          | The `/api/auth/[...nextauth]` catch-all route                                                               | Auth.js providers, callbacks, session strategy, and native helpers          |
| [Better Auth](/docs/0.1/integrations/auth/better-auth) | The `/api/auth/[...auth]` catch-all route                                                                   | Better Auth database adapter, plugins, methods, sessions, and native client |

## Register a provider

Keep the integration object in a shared server module so `farm.config.ts` and typed callers can refer to the same shape.

**src/lib/integrations.ts**

```ts
import { supabase } from "@farm.js/supabase";

export const appIntegrations = {
  auth: supabase({
    appBaseUrl: process.env.APP_BASE_URL,
    callbackPath: "/auth/callback",
    protectedRoutes: ["/dashboard(.*)"],
  }),
} as const;

export type AppIntegrations = typeof appIntegrations;
```

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";
import { appIntegrations } from "./src/lib/integrations";

export default defineConfig({
  integrations: appIntegrations,
});
```

Provider credentials can be passed directly, but every built-in provider also resolves its documented environment variables.

## Farm.js-owned callers

Auth0, WorkOS, and Supabase expose typed operations for their Farm.js-owned routes.

**src/lib/api.ts**

```ts
import { createIntegrations } from "@farm.js/core/client";
import type { AppIntegrations } from "./integrations";

export const { api, apiClient } = createIntegrations<AppIntegrations>();
```

Use `api` in server code and `apiClient` in client components:

```ts
const serverSession = await api.auth.session.get();
const browserSession = await apiClient.auth.session.get();
```

The available operation names depend on the provider:

| Provider | Main operations                                                        |
| -------- | ---------------------------------------------------------------------- |
| Auth0    | `login.get`, `signup.get`, `logout.get`, `profile.get`                 |
| WorkOS   | `login.get`, `signup.get`, `logout.post`, `session.get`                |
| Supabase | `login.post`, `signup.post`, `oauth.get`, `logout.post`, `session.get` |

Auth.js, Better Auth, and Clerk do not create this Farm.js auth caller tree. Use their native helpers and clients instead. The top-level Farm.js Auth feature uses `@farm.js/auth/server` and `@farm.js/auth/client`.

## Protected routes

Auth0, WorkOS, Supabase, and Clerk accept `protectedRoutes`:

```ts
auth0({
  protectedRoutes: ["/dashboard(.*)", "/settings(.*)"],
});
```

When a signed-out request matches, the provider integration redirects it to the configured sign-in route and keeps the current path as a return target. A session or profile endpoint can still return `401` when called directly.

`protectedRoutes` uses the same [matcher syntax](/docs/0.1/middleware#matcher-syntax) as Farm.js middleware and is compared against the pathname the router resolves the request to, so an encoded spelling such as `/%64ashboard`, a locale prefix such as `/fr/dashboard`, and a
`basePath` prefix are gated exactly like `/dashboard`.

Auth.js and Better Auth only mount their provider handlers. Protect application pages with the provider's server helper or with your own [Farm.js middleware](/docs/0.1/middleware).

## Callback and return URLs

- Auth0 and Supabase accept an absolute `callbackUrl` or a root-relative `callbackPath`.
- WorkOS accepts `callbackPath` and builds the absolute callback from the request origin.
- Set `APP_BASE_URL` for Auth0 or Supabase when the public production origin cannot be inferred from the incoming request.
- Register the same absolute callback URL in the provider dashboard.
- `returnTo` values are intentionally limited to root-relative app paths. External URLs are ignored.

## Mobile apps

In a [mobile app](/docs/0.1/mobile), native screens sign in with device tokens issued from the web
session. That needs the integration to read sessions: `@farm.js/better-auth` and Farm.js's built-in
`auth` do; Auth0, Auth.js, WorkOS, Supabase, and Clerk do not yet, so their native screens stay
signed out while web screens work as usual. A custom integration opts in with a
`session(request)` reader that returns `{ id, userId?, expiresAt? }` or `null`. See
[Authentication on mobile](/docs/0.1/auth#mobile-apps).

## Production checklist

- Keep client secrets, cookie passwords, and provider secret keys in server-only environment variables.
- Use a strong Auth0 `AUTH0_SECRET` or WorkOS `WORKOS_COOKIE_PASSWORD`.
- Confirm callback, logout, sign-in, and sign-up URLs in both Farm.js and the provider dashboard.
- Test expired sessions and direct access to every protected page.
- Decide which provider fields are copied into your application database and when they are synchronized.
