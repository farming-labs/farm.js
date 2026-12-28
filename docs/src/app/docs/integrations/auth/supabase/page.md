---
title: "Supabase Integration"
description: "Use Supabase email/password auth, OAuth, SSR sessions, custom pages, and protected Farm.js routes."
section: "Integrations"
---

# Supabase Integration

The Supabase adapter creates a complete server-side auth surface: email/password sign-in and signup, OAuth redirects, callback exchange, SSR cookie updates, logout, session reads, and protected-route redirects.

It uses the Supabase anonymous or publishable key. A service-role key is neither accepted nor needed for these user auth flows.

## Add Supabase

**Terminal**

```bash
farm add integration supabase --ui
```

## Configure

**src/lib/integrations.ts**

```ts
import { supabase } from "@farm.js/supabase";

export const appIntegrations = {
  auth: supabase({
    url: process.env.SUPABASE_URL,
    anonKey: process.env.SUPABASE_ANON_KEY,
    appBaseUrl: process.env.APP_BASE_URL,
    callbackPath: "/auth/callback",
    providers: ["github", "google"],
    protectedRoutes: ["/dashboard(.*)"],
    pages: {
      signIn: "/sign-in",
      signUp: "/sign-up",
    },
  }),
} as const;

export type AppIntegrations = typeof appIntegrations;
```

Omit `pages` to use Farm.js's built-in server-rendered sign-in and sign-up forms. When custom page paths are configured, `GET /auth/login` and `GET /auth/signup` redirect to those pages unless an OAuth provider is being started.

## Environment variables

Farm.js accepts the standard Supabase URL plus any of these anonymous or publishable key names:

| Value                 | Accepted variables                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Project URL           | `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`                                                                                                                               |
| Browser-safe auth key | `SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY` |
| Public app origin     | `APP_BASE_URL`                                                                                                                                                           |

Keep service-role credentials in separate server code that performs administrative operations. Do not expose them to auth pages or pass them to `supabase(...)`.

## Choose client ownership

### Let Farm.js construct Supabase

The configuration above is the default path. When `instance` is omitted, Farm.js creates a fresh
Supabase SSR client for every request from `url` and `anonKey`, using its cookie adapter. Both values
may be supplied directly or through environment variables.

### Provide an application-owned factory

Supabase SSR clients contain request cookie handlers, so a single shared client is unsafe. The
`instance` option is therefore a factory. Farm.js calls it for every request and supplies its
cookie-aware `options`; keep those options when adding custom fetch, headers, or other SDK settings.

```ts
import { supabase } from "@farm.js/supabase";

export const auth = supabase({
  instance: ({ createClient, options }) =>
    createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      ...options,
      global: {
        ...options.global,
        headers: {
          ...options.global?.headers,
          "x-application-name": "farm-dashboard",
        },
      },
    }),
  protectedRoutes: ["/dashboard(.*)"],
});
```

The factory can also use the provided `url` and `anonKey` values when those are configured on the
integration. The factory wins when supplied, while routes, pages, OAuth providers, and protection
remain Farm.js integration options. Do not create the client outside the factory or cache its return
value.

## Routes and methods

| Method        | Default route    | Purpose                                                           |
| ------------- | ---------------- | ----------------------------------------------------------------- |
| `GET`         | `/auth/login`    | Renders or redirects to sign-in, or starts OAuth with `provider`. |
| `POST`        | `/auth/login`    | Signs in with email and password.                                 |
| `GET`         | `/auth/signup`   | Renders or redirects to sign-up.                                  |
| `POST`        | `/auth/signup`   | Creates an email/password account.                                |
| `GET`         | `/auth/callback` | Exchanges a Supabase authorization code for a session.            |
| `GET`, `POST` | `/auth/logout`   | Signs out, updates cookies, and redirects.                        |
| `GET`         | `/auth/session`  | Returns the authenticated user or `401`.                          |

Paths can be changed with `loginPath`, `signupPath`, `callbackPath`, `logoutPath`, and `sessionPath`.

## Email and password

```ts
const result = await apiClient.auth.login.post({
  body: {
    email: "ada@example.com",
    password: "correct-horse-battery-staple",
    returnTo: "/dashboard",
  },
});

if (result.data) {
  window.location.assign(result.data.redirectTo);
}
```

Signup uses the same credential shape:

```ts
const result = await apiClient.auth.signup.post({
  body: {
    email: "ada@example.com",
    password: "correct-horse-battery-staple",
    returnTo: "/dashboard",
  },
});
```

When email confirmation is required, the result includes `emailConfirmationRequired`, `email`, and a user-facing `message`, then points back to the sign-in page.

## OAuth

Enable each provider in Supabase and register the Farm.js callback URL. Include it in `providers` when the built-in form should render a button for it.

```ts
const result = await apiClient.auth.oauth.get({
  query: {
    provider: "github",
    returnTo: "/dashboard",
  },
});

if (result.data) {
  window.location.assign(result.data.redirectTo);
}
```

`defaultProvider` can start one provider when `/auth/login` is opened without a `provider` query.

When the provider or Supabase Auth reports an error, for example because the visitor cancelled consent or the code or email link expired, `/auth/callback` redirects to the sign-in page with the reason in `error` and the original `returnTo`. The built-in page shows the message. With the built-in page and `defaultProvider`, the callback answers `400` with the reason instead, because opening that page would start the provider again.

## Session and logout

```ts
const session = await api.auth.session.get();

if (session.data?.authenticated) {
  console.log(session.data.user);
}

const logout = await apiClient.auth.logout.post({
  body: {
    returnTo: "/",
  },
});
```

Every auth request forwards Supabase's updated `Set-Cookie` headers, allowing token refreshes from the server client to reach the browser.

Logout always clears the browser's Supabase session cookies and redirects to `returnTo`. If Supabase Auth cannot revoke the session, for example because it is unreachable or the session's refresh token was already revoked, the response still signs this browser out. A refresh token Supabase did not revoke stays valid there until it expires.

## Protect app routes

```ts
supabase({
  protectedRoutes: ["/dashboard(.*)", "/settings(.*)"],
  pages: {
    signIn: "/sign-in",
    signUp: "/sign-up",
  },
});
```

The middleware checks the current Supabase cookie session. Signed-out requests redirect to the configured sign-in page with a root-relative `returnTo`.

A session cookie Supabase cannot decode, such as a truncated or edited `sb-<ref>-auth-token`, counts as signed out on every route, including sign-out, and the response expires it.

## Options

| Option            | Default                       | Use                                            |
| ----------------- | ----------------------------- | ---------------------------------------------- |
| `instance`        | None                          | Request-scoped Supabase client factory.        |
| `url`             | Supabase URL env              | Project URL.                                   |
| `anonKey`         | Anonymous/publishable key env | Browser-safe project key.                      |
| `appBaseUrl`      | `APP_BASE_URL`                | Public app origin.                             |
| `callbackUrl`     | None                          | Absolute callback URL.                         |
| `callbackPath`    | `/auth/callback`              | Callback route when `callbackUrl` is absent.   |
| `providers`       | `[]`                          | OAuth providers shown by the built-in form.    |
| `defaultProvider` | None                          | Provider started by a plain login request.     |
| `pages.signIn`    | Built-in form                 | Custom sign-in page path.                      |
| `pages.signUp`    | Built-in form                 | Custom sign-up page path.                      |
| `protectedRoutes` | None                          | One matcher or a list of matchers.             |
| `allowedOrigins`  | App origin only               | Extra origins allowed to post the auth routes. |

## Cookie names

A sibling subdomain can set a cookie for the parent domain with a longer `Path`, and browsers send
it first, so it would pick the session the app reads. A `__Host-` name cannot be set from another
host. Supabase names its cookies after `cookieOptions.name`, so set it in the factory, and the same
name on any browser client:

```ts
export const auth = supabase({
  instance: ({ createClient, options }) =>
    createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      ...options,
      cookieOptions: { name: "__Host-sb-auth" },
    }),
});

// Browser client: the prefix also needs Secure and Path=/ there.
createBrowserClient(url, anonKey, {
  cookieOptions: { name: "__Host-sb-auth", secure: true, path: "/" },
});
```

Farm.js adds the `Secure`, `Path=/`, and no-`Domain` attributes on the server. Browsers accept them over
https and from `http://localhost`. Renaming the cookie signs existing users out once.

## Cross-site request protection

`POST /auth/login`, `POST /auth/signup`, and `/auth/logout` only accept requests
that come from the app's own origin. A cross-site post is answered with `403`
before any credential is read, so another site cannot sign a visitor into an
account it controls or force a sign-out.

When a different trusted origin submits these routes, list it explicitly. The
pattern syntax matches `serverActions.allowedOrigins`:

```ts
supabase({
  allowedOrigins: ["https://portal.example.com", "*.example.com"],
});
```

A `GET /auth/logout` opened as a plain link or bookmark keeps working; only an
explicitly cross-site navigation is rejected.

## Production checklist

- Register the exact callback URL in Supabase.
- Use the publishable or anonymous key, never the service-role key.
- Set `APP_BASE_URL` behind proxies or custom domains.
- Test projects with and without email confirmation.
- Test OAuth callback errors, refreshed cookies, logout return paths, and protected routes.
