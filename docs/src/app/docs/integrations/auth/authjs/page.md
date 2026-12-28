---
title: "Auth.js Integration"
description: "Mount Auth.js at Farm.js's catch-all auth route and read its sessions on the server."
section: "Integrations"
---

# Auth.js Integration

Use this adapter when Auth.js should own providers, callbacks, cookies, and sessions while Farm.js mounts its `GET` and `POST` handlers.

Farm.js creates the catch-all route. It does not reimplement Auth.js or generate a separate Farm.js auth client.

## SDK ownership

Auth.js is application-owned only. Farm.js cannot safely construct it from a small credential set
because providers, adapters, callbacks, cookies, events, and session behavior are application
decisions. Create the Auth.js object in application code and pass it through `instance`; Farm.js owns
only catch-all route mounting and integration logging.

There is intentionally no Farm.js-constructed fallback for this adapter. Applications wanting a
Farm.js-owned configuration path can use [Farm.js Auth](/docs/auth) instead.

## Add Auth.js

**Terminal**

```bash
farm add integration authjs --ui
```

The command installs `@farm.js/authjs` and `@auth/core`, writes a GitHub OAuth instance to `src/lib/auth.ts`, and registers it. To set it up by hand, install both packages plus any provider packages the app uses:

```bash
pnpm add @farm.js/authjs @auth/core
```

## Create the Auth.js instance

**src/lib/auth.ts**

```ts
import { Auth } from "@auth/core";
import GitHub from "@auth/core/providers/github";

const config = {
  providers: [
    GitHub({
      clientId: process.env.AUTH_GITHUB_ID!,
      clientSecret: process.env.AUTH_GITHUB_SECRET!,
    }),
  ],
  secret: process.env.AUTH_SECRET,
  trustHost: true,
  // @farm.js/authjs serves Auth.js at /api/auth; Auth.js expects /auth otherwise.
  basePath: "/api/auth",
};

const handler = (request: Request) => Auth(request, config);

export const auth = {
  handlers: {
    GET: handler,
    POST: handler,
  },
};
```

The Farm.js adapter only requires the `handlers` property: `GET` and `POST` functions that take a `Request` and return a `Response`.

Build the instance with `@auth/core`, not the `next-auth` package. `next-auth` is the Next.js wrapper around Auth.js. Its `latest` release, v4, returns a Next.js API route handler from `NextAuth(...)`, with no `handlers` object and no `auth()` helper. `authjs(...)` throws a `TypeError` when the instance has no `handlers.GET` or `handlers.POST` function, so this mistake fails when the config loads instead of on every `/api/auth/*` request.

## Register it

**src/lib/integrations.ts**

```ts
import { authjs } from "@farm.js/authjs";
import { auth } from "./auth";

export const appIntegrations = {
  auth: authjs({
    instance: auth,
  }),
} as const;
```

Farm.js mounts:

```text
GET  /api/auth/[...nextauth]
POST /api/auth/[...nextauth]
```

Requests such as `/api/auth/session`, `/api/auth/signin`, and provider callbacks are handled by that catch-all route and delegated to Auth.js. Link to `/api/auth/signin` and `/api/auth/signout` for Auth.js's built-in sign-in and sign-out pages.

## Read the session

In the browser, call the Auth.js session endpoint:

```ts
const response = await fetch("/api/auth/session", {
  credentials: "include",
});
const session = await response.json();
```

On the server, ask Auth.js for the session of the incoming request. Add a helper next to the instance:

**src/lib/auth.ts**

```ts
import type { Session } from "@auth/core/types";

export async function getSession(request: Request): Promise<Session | null> {
  const response = await Auth(
    new Request(new URL("/api/auth/session", request.url), {
      headers: { cookie: request.headers.get("cookie") ?? "" },
    }),
    config,
  );

  return response.ok ? await response.json() : null;
}
```

`getSession(request)` returns `null` for a signed-out request.

There is no generated `api.auth.session` operation because the integration mounts a provider catch-all route without declaring a separate Farm.js caller contract.

## Protect application routes

`authjs(...)` does not accept `protectedRoutes`. Protect pages with [Farm.js middleware](/docs/middleware) that reads the session:

**src/app/dashboard/middleware.ts**

```ts
import { getSession } from "../../lib/auth";

export async function middleware(request: Request) {
  const session = await getSession(request);

  if (!session?.user) {
    return Response.redirect(new URL("/api/auth/signin", request.url));
  }
}
```

Keep authentication and authorization separate:

- Auth.js establishes the user session.
- Your app decides which users can access a project, organization, or resource.

## Handler behavior

| Request                         | Behavior                                               |
| ------------------------------- | ------------------------------------------------------ |
| `GET` under the catch-all path  | Delegated to `instance.handlers.GET`.                  |
| `POST` under the catch-all path | Delegated to `instance.handlers.POST`.                 |
| Missing matching handler        | Returns `405 Method Not Allowed`.                      |
| Provider callback               | Auth.js processes it through the same catch-all route. |
| No `GET` or `POST` function     | `authjs(...)` throws a `TypeError` at setup.           |

## Adapter options

| Option     | Required | Use                                                  |
| ---------- | -------- | ---------------------------------------------------- |
| `instance` | Yes      | Object containing Auth.js `GET` and `POST` handlers. |
| `log`      | No       | Farm.js integration lifecycle and route logger.      |

All provider credentials, callbacks, adapters, events, and session settings belong in the Auth.js configuration.

## Production checklist

- Set `AUTH_SECRET` and every provider credential required by Auth.js.
- Register provider callback URLs under `/api/auth/callback/<provider>`.
- Configure trusted hosts and proxy behavior according to the Auth.js deployment.
- Test both `GET` and `POST` actions through the Farm.js production server.
- Add explicit application authorization around tenant and resource access.
