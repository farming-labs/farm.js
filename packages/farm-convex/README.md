# @farm.js/convex

[Convex](https://convex.dev) integration for Farm.js. It wraps the app in a Convex provider, gives
server-rendered pages a per-request Convex client, starts `convex dev` with `farm dev`, forwards
Better Auth running in Convex through your own domain, and backs Farm.js's rate-limit and KV storage
slots with Convex.

This package is stable as of 0.2.0 and is versioned independently from `@farm.js/core`. See
[Stability and Support](https://farmjs.dev/docs/stability).

## Install

```bash
pnpm add @farm.js/convex convex
```

## Configure

```ts
import { defineConfig } from "@farm.js/core";
import { convex } from "@farm.js/convex";

export default defineConfig({
  integrations: {
    convex: convex(),
  },
});
```

`convex()` reads `CONVEX_URL` (or `VITE_CONVEX_URL`), which `npx convex dev` writes to
`.env.local`, and works out `CONVEX_SITE_URL` from it.

## Load data on the server

```tsx
import { preloadQuery } from "@farm.js/convex/server";
import { api } from "../../convex/_generated/api";
import { Messages } from "./messages";

export default async function HomePage() {
  const messages = await preloadQuery(api.messages.list);
  return <Messages preloaded={messages} />;
}
```

Pages that preload Convex data are kept out of Farm.js's shared page cache.

## Auth, billing and other services in Convex

`convex()` reads `convex/convex.config.ts` and wires the components it knows: Better Auth
(`/api/auth/*` on your domain and the visitor's token), Polar, Stripe, Autumn, Resend and WorkOS
AuthKit. `@farm.js/convex` knows them as data and depends on none of them. `farm build` records
the components it found, so the built server runs without the `convex/` folder. List a component
with `component()` to change what Farm.js does for it:

```ts
import { component, convex } from "@farm.js/convex";

convex({
  use: [
    component("@convex-dev/stripe", { webhooks: true }), // /api/webhooks/stripe on your domain
    component("@acme/convex-sms", { routes: { "/api/webhooks/sms": "/sms/inbound" } }),
  ],
});
```

See the [Convex integration docs](https://farmjs.dev/docs/integrations/convex) for writing your own
extension, the `home` option, and the rate-limit and KV adapters.
