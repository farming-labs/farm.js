---
title: "Preact Renderer"
description: "Use Preact components, hooks, SSR, streaming, hydration, and typed Farm.js server calls through the @farm.js/preact adapter."
section: "Core"
---

# Preact Renderer

`@farm.js/preact` connects Preact JSX compilation, server rendering and streaming, browser
hydration, and Prefresh to the Farm.js renderer contract. React remains the default unless the
application selects Preact.

## Create an app

```bash
pnpm create @farm.js/app my-preact-app --template basic --renderer preact
```

For an existing Basic app, install the adapter and Preact:

```bash
pnpm add @farm.js/preact preact
```

```ts
import { defineConfig } from "@farm.js/core";
import { preact } from "@farm.js/preact";

export default defineConfig({
  renderer: preact(),
});
```

## Pages and layouts

Preact routes use `.tsx` or `.jsx`. Layout children use Preact's `ComponentChildren` type:

```tsx
import type { Metadata } from "@farm.js/core";
import type { ComponentChildren } from "preact";
import "./globals.css";

export const metadata: Metadata = {
  title: "Farm.js with Preact",
};

export default function RootLayout({ children }: { children?: ComponentChildren }) {
  return <>{children}</>;
}
```

## Hydrate interactive routes

Mark an interactive component with `"use client"`, then use Preact hooks normally:

```tsx
"use client";

import { useState } from "preact/hooks";

export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount((value) => value + 1)}>Count: {count}</button>;
}
```

Farm.js renders route HTML with `preact-render-to-string`, uses its Node or Web streaming runtime
when the deployment supports streaming, and calls Preact's `hydrate()` to claim the existing DOM.
See Preact's [API reference](https://preactjs.com/guide/v10/api-reference/) and
[server-rendering guide](https://preactjs.com/guide/v10/server-side-rendering/) for runtime-specific
behavior.

A component that waits outside every `<Suspense>`, for its `lazy()` code or for data it throws a
promise for, holds the whole page until it is ready. Put a `<Suspense>` or a `loading.tsx` around slow
content to send the rest of the page first.

## Call Farm.js server code

API routes, endpoint schemas, server functions, middleware, cache, storage, and observability are
renderer-neutral. Call them from Preact UI with `apiClient`, created once in `src/lib/api.ts` as shown in [API Client](/docs/api-client#create-both-callers-once):

```tsx
"use client";

import { useState } from "preact/hooks";
import { apiClient } from "../lib/api";

export function Greeting() {
  const [message, setMessage] = useState("Ready");

  const callServer = async () => {
    const result = await apiClient.greeting.post({ body: { name: "Preact" } });
    if (result.data) setMessage(result.data.message);
  };

  return <button onClick={callServer}>{message}</button>;
}
```

The endpoint can call a validated `createServerFn`; its handler, database access, and secrets stay
in the server bundle. With `experimental.serverActions`, browser code can also import the server function and call it
directly; see [callable actions](/docs/renderers#native-client-bindings).

## React compatibility

The renderer uses the official `@preact/preset-vite`, which aliases React and React DOM imports to
`preact/compat`. This lets many existing Farm.js client components and hooks run without shipping a
second UI runtime.

On the server, Farm.js's own modules, `@farm.js/preact`, and your app's modules use `preact/compat`
too. Pages that call `notFound()` or `redirect()` or use hooks from `@farm.js/preact/bindings`
therefore build and render without React installed.

Third-party React code still depends on React or on the provider:

- **Packages.** A third-party package that imports `react` still loads React on the server.
- **Integration providers.** Compatibility for third-party React integration providers still
  depends on each provider, so verify provider UI before relying on it in production. Treat
  integration UI providers as compatibility surfaces until their Preact paths are covered by
  dedicated tests.

React Server Components remain React-only. These work with Preact:

- **Docs pages.** `withDocs()` from `@farming-labs/farmjs` builds docs pages with Preact; see
  [Docs adapters on any renderer](/docs/docs-engine#docs-adapters-on-any-renderer).
- **Content and programmatic routes.** Markdown and MDX pages and
  [programmatic UI routes](/docs/routing#programmatic-routes) render with Preact.
- **Metadata images.** [Generated metadata images](/docs/routing#generated-metadata-images) render
  with Preact too.

## Experimental AOT compiler

`preact({ compiler })` runs Farm.js's [AOT compiler](/docs/renderers/react#aot-compiler) on
Preact. The compiler is stable on React; running it on Preact is experimental. Eligible components
compile to direct DOM updates, as they do with `react({ compiler })`, and run on `preact/compat`
instead of React DOM. Components the compiler cannot prove safe keep the normal rendering path.

Install `@farm.js/react` next to `@farm.js/preact`: it provides the compiler and its runtime.

```ts
import { defineConfig } from "@farm.js/core";
import { preact } from "@farm.js/preact";

export default defineConfig({
  renderer: preact({ compiler: true }),
});
```

The option takes the same values as `react({ compiler })`. Write compiled components with React's
API, such as `useState` from `react`: with this renderer those imports resolve to `preact/compat`
in both the browser and the server build. The compiler is off by default.

The Better Auth starter includes native Preact routes and forms:

```bash
pnpm create @farm.js/app my-auth-app --template better-auth --renderer preact
```

Other integration starter templates currently target React, so add their renderer-neutral provider
code to a native Basic starter.

Run the complete example:

```bash
pnpm --filter farm-preact-renderer-example dev
```

See the [Preact renderer example](https://github.com/farming-labs/farm.js/tree/main/examples/preact-renderer)
and the [renderer support matrix](/docs/renderers).

Preact applications can import Farm.js client hooks from `@farm.js/preact/bindings`. The adapter
routes those React-shaped hooks through its existing `preact/compat` aliases.
