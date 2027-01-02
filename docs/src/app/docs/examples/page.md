---
title: "Examples"
description: "Explore runnable Farm.js examples for React Server Components, islands, mobile apps, renderers, agents, and integrations."
section: "Reference"
---

# Examples

Choose an app to see how a Farm.js feature works, from its configuration to a route you can run.

## Example apps

### Server components and islands

| Example                                                                                                      | Shows                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| [examples/rsc-demo](https://github.com/farming-labs/farm.js/tree/main/examples/rsc-demo)                     | React Server Components (RSC), a form that calls a server action, and Nitro output for Vercel.                     |
| [examples/server-components](https://github.com/farming-labs/farm.js/tree/main/examples/server-components)   | The same routes and client components built with React Flight (`build:rsc`) and Farm.js islands (`build:islands`). |
| [examples/isolated-hydration](https://github.com/farming-labs/farm.js/tree/main/examples/isolated-hydration) | Client islands that hydrate when the browser is idle or when they scroll into view.                                |

### Routing and deployment

| Example                                                                                                                                                      | Shows                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| [examples/basic](https://github.com/farming-labs/farm.js/tree/main/examples/basic)                                                                           | Core routing, layouts, deployment config, markdown mirrors, PPR, and framework Cron.                  |
| [examples/stackblitz](https://stackblitz.com/github/farming-labs/farm.js/tree/main/examples/stackblitz?file=src%2Fapp%2Fpage.tsx&title=Farm.js%20Playground) | Open the StackBlitz playground to try server rendering, a counter island, and a typed guestbook form. |
| [examples/ssr-ssg-demo](https://github.com/farming-labs/farm.js/tree/main/examples/ssr-ssg-demo)                                                             | SSR, SSG, ISR, API routes, middleware.                                                                |
| [examples/i18n](https://github.com/farming-labs/farm.js/tree/main/examples/i18n)                                                                             | Typed ICU messages, locale routing, detection, client switching, API context, and RTL.                |
| [examples/api-server](https://github.com/farming-labs/farm.js/tree/main/examples/api-server)                                                                 | A backend-only todo API with `renderer: false`, typed errors, middleware, and OpenAPI.                |
| [examples/deployment-presets](https://github.com/farming-labs/farm.js/tree/main/examples/deployment-presets)                                                 | Vercel, Cloudflare Pages, Netlify, self-hosted Node, and direct Nitro preset deployment output.       |
| [examples/preview-gateway](https://github.com/farming-labs/farm.js/tree/main/examples/preview-gateway)                                                       | A self-hosted Vercel gateway that forwards public requests to a local app running `farm preview`.     |

### Renderers and the React compiler

| Example                                                                                                                  | Shows                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| [examples/custom-renderer](https://github.com/farming-labs/farm.js/tree/main/examples/custom-renderer)                   | A renderer adapter for the example’s `leaf` UI library, with streaming HTML and browser hydration. |
| [examples/mini](/docs/server-rendering#standalone-html-responses-local-experiment)                                       | Public docs on `@farm.js/mini` with MCP, `llms.txt`, a static export and live React rendering.     |
| [examples/preact-renderer](https://github.com/farming-labs/farm.js/tree/main/examples/preact-renderer)                   | Preact TSX routes, streaming SSR, hydration, hooks, and a typed Farm.js server call.               |
| [examples/solid-renderer](https://github.com/farming-labs/farm.js/tree/main/examples/solid-renderer)                     | Solid TSX routes, SSR, hydration, signals, and a typed Farm.js server call.                        |
| [examples/vue-renderer](https://github.com/farming-labs/farm.js/tree/main/examples/vue-renderer)                         | Vue SFC routes, SSR, hydration, refs, and a typed Farm.js server call.                             |
| [examples/svelte-renderer](https://github.com/farming-labs/farm.js/tree/main/examples/svelte-renderer)                   | Svelte 5 routes, SSR, hydration, runes, and a typed Farm.js server call.                           |
| [examples/react-compiler](https://github.com/farming-labs/farm.js/tree/main/examples/react-compiler)                     | Side-by-side React AOT and normal reconciliation paths with visible render counts.                 |
| [examples/react-compiler-dashboard](https://github.com/farming-labs/farm.js/tree/main/examples/react-compiler-dashboard) | A dashboard and keyed table for comparing compiled updates with ordinary React updates.            |

### Mobile, desktop, and offline apps

| Example                                                                                                      | Shows                                                                                                        |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| [examples/mobile](https://github.com/farming-labs/farm.js/tree/main/examples/mobile)                         | A field notes app with native tabs, modal navigation, web screens, and React Native screens.                 |
| [examples/mobile-minimal](https://github.com/farming-labs/farm.js/tree/main/examples/mobile-minimal)         | A trail guide that turns portable `@farm.js/ui` pages into native screens and keeps an SVG chart on the web. |
| [examples/desktop-electrobun](https://github.com/farming-labs/farm.js/tree/main/examples/desktop-electrobun) | A desktop notes app configured with `farm dev --desktop` and `farm build --desktop`.                         |
| [examples/local-first](https://github.com/farming-labs/farm.js/tree/main/examples/local-first)               | A task list with optimistic updates, offline writes, and sync on reconnect.                                  |
| [examples/pwa-demo](https://github.com/farming-labs/farm.js/tree/main/examples/pwa-demo)                     | A web app manifest, a service worker with an offline page, and a prompt when an update is ready.             |

### Content, search, and browser tooling

| Example                                                                                                  | Shows                                                                                                          |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [examples/content-demo](https://github.com/farming-labs/farm.js/tree/main/examples/content-demo)         | An editorial site with typed content collections, schema validation, and statically generated article routes.  |
| [examples/docs-integration](https://github.com/farming-labs/farm.js/tree/main/examples/docs-integration) | Docs runtime and /api/docs machine routes.                                                                     |
| [examples/search-demo](https://github.com/farming-labs/farm.js/tree/main/examples/search-demo)           | Static Pagefind indexing, route selection, and a headless React search interface.                              |
| [examples/federation-demo](https://github.com/farming-labs/farm.js/tree/main/examples/federation-demo)   | Separate producer and host builds with a federated browser component.                                          |
| [examples/hints-demo](https://github.com/farming-labs/farm.js/tree/main/examples/hints-demo)             | Inspect page issues with the Hints overlay and compare a component’s source and served JavaScript in DevTools. |
| [examples/msw-demo](https://github.com/farming-labs/farm.js/tree/main/examples/msw-demo)                 | The same Mock Service Worker handlers for development SSR and browser requests.                                |
| [examples/partytown-demo](https://github.com/farming-labs/farm.js/tree/main/examples/partytown-demo)     | An analytics script runs in a web worker and sends a tracked event to an API route.                            |
| [examples/scripts-demo](https://github.com/farming-labs/farm.js/tree/main/examples/scripts-demo)         | Load analytics after consent and load a support chat SDK when the visitor opens chat.                          |
| [examples/stylex-demo](https://github.com/farming-labs/farm.js/tree/main/examples/stylex-demo)           | StyleX styles with CSS hot updates during development and CSS extraction at build time.                        |
| [examples/wasm-demo](https://github.com/farming-labs/farm.js/tree/main/examples/wasm-demo)               | Run one WebAssembly module on the main thread and in a worker, then recover from a Wasm trap.                  |

### Agents, AI, and MCP

| Example                                                                                                  | Shows                                                                                       |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [examples/agent](https://github.com/farming-labs/farm.js/tree/main/examples/agent)                       | A checkout agent waits for a payment event and a refund agent waits for approval.           |
| [examples/eve-agent](https://github.com/farming-labs/farm.js/tree/main/examples/eve-agent)               | Eve instructions, same-origin chat UI, managed development, and Vercel composition.         |
| [examples/cf-agent](https://github.com/farming-labs/farm.js/tree/main/examples/cf-agent)                 | Cloudflare Agent state, callable RPC, Wrangler development, and combined Worker deployment. |
| [examples/tanstack-ai-chat](https://github.com/farming-labs/farm.js/tree/main/examples/tanstack-ai-chat) | TanStack AI streaming chat on an API route, with server and browser tools and a mock model. |
| [examples/api-mcp](https://github.com/farming-labs/farm.js/tree/main/examples/api-mcp)                   | Authenticated MCP tools declared directly on opted-in typed API routes.                     |
| [examples/webmcp-demo](https://github.com/farming-labs/farm.js/tree/main/examples/webmcp-demo)           | Register browser tools for the active route with `@farm.js/webmcp`.                         |

### Authentication and data

| Example                                                                                                          | Shows                                                                                     |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [examples/farm-auth](https://github.com/farming-labs/farm.js/tree/main/examples/farm-auth)                       | Built-in Farm.js Auth config, client APIs, sessions, and local SQLite.                    |
| [examples/auth0-integration](https://github.com/farming-labs/farm.js/tree/main/examples/auth0-integration)       | Auth0 sign-in, callback handling, and a protected dashboard.                              |
| [examples/authjs-integration](https://github.com/farming-labs/farm.js/tree/main/examples/authjs-integration)     | Mount Auth.js handlers at `/api/auth/[...nextauth]` using `@farm.js/authjs`.              |
| [examples/clerk-integration](https://github.com/farming-labs/farm.js/tree/main/examples/clerk-integration)       | Clerk sign-in and session-aware pages with the integration’s `ClerkProvider`.             |
| [examples/workos-integration](https://github.com/farming-labs/farm.js/tree/main/examples/workos-integration)     | WorkOS AuthKit sign-in, callbacks, and cookie-backed access to a dashboard.               |
| [examples/supabase-integration](https://github.com/farming-labs/farm.js/tree/main/examples/supabase-integration) | Supabase authentication with a callback route and a protected dashboard.                  |
| [examples/convex-integration](https://github.com/farming-labs/farm.js/tree/main/examples/convex-integration)     | Preload live messages on the server, sign in with Better Auth, and store notes in Convex. |
| [examples/bot-demo](https://github.com/farming-labs/farm.js/tree/main/examples/bot-demo)                         | Verify bot challenges on the server before accepting a signup form.                       |

### Billing, email, and jobs

| Example                                                                                                          | Shows                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [examples/stripe-integration](https://github.com/farming-labs/farm.js/tree/main/examples/stripe-integration)     | Stripe checkout, portal, session, webhooks.                                                              |
| [examples/stripe-integrations](https://github.com/farming-labs/farm.js/tree/main/examples/stripe-integrations)   | Stripe billing with Prisma, Drizzle, or SQLite, including an organization billing app.                   |
| [examples/polar-integration](https://github.com/farming-labs/farm.js/tree/main/examples/polar-integration)       | Polar checkout, customer portals, and usage meters for Better Auth organizations.                        |
| [examples/autumn-integration](https://github.com/farming-labs/farm.js/tree/main/examples/autumn-integration)     | Autumn plans, metered usage, and signed billing webhooks for Better Auth organizations.                  |
| [examples/email-integrations](https://github.com/farming-labs/farm.js/tree/main/examples/email-integrations)     | Preview, send, and schedule typed React Email templates with Resend.                                     |
| [examples/jobs-integration](https://github.com/farming-labs/farm.js/tree/main/examples/jobs-integration)         | Run the same jobs locally, on Trigger.dev, or on Inngest by setting `JOBS_RUNTIME`.                      |
| [examples/jobs-trigger](https://github.com/farming-labs/farm.js/tree/main/examples/jobs-trigger)                 | Trigger.dev jobs runtime.                                                                                |
| [examples/jobs-inngest](https://github.com/farming-labs/farm.js/tree/main/examples/jobs-inngest)                 | Inngest jobs runtime.                                                                                    |
| [examples/webhooks-integration](https://github.com/farming-labs/farm.js/tree/main/examples/webhooks-integration) | Send Standard Webhooks-signed events with retries, endpoint management, and deduplicated GitHub receive. |

## Run one example

**Terminal**

```bash
pnpm --filter @farm.js/core build
pnpm --dir examples/basic install
pnpm --dir examples/basic dev
```

## What to verify

- **RSC demo.** Open `/form` in `rsc-demo`, enter a name and message, and submit. Check that the form clears and the saved message names the sender.
- **RSC and islands.** In `examples/server-components`, run `pnpm build:rsc` and `node .farm/.output-rsc/server/index.mjs`. Open `/` and click the counter to change it from 5 to 6. Stop the server and repeat with `pnpm build:islands` and `node .farm/.output-islands/server/index.mjs`.
- **Mobile screen selection.** Run `pnpm --dir examples/mobile-minimal report` from the repository root. Check that `/` and `/trails/[id]` are server screens and that the report names the inline SVG as the reason `/about` uses a web screen.
- **Mobile navigation.** With an Android emulator running, start `pnpm --dir examples/mobile dev:mobile`. Open **New note** from the Notes tab, enter a title, and save. The modal should close and the tab should show the new note.

| Example type         | Things to click/test                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Basic routing        | Navigation, route params, layouts, and route config exports.                                                     |
| Renderer adapters    | Server HTML, hydration, native client state, and the typed greeting server call.                                 |
| API routes           | Typed callers, validation errors, success responses, and generated types.                                        |
| Docs integration     | `/docs`, markdown mirrors, docs API routes, page actions, and search.                                            |
| Browser federation   | Producer manifest, cross-origin loading, shared renderer, failure state, retry, and host callback.               |
| Static search        | Production indexing, typed browser queries, result navigation, and excluded routes.                              |
| Stripe               | Products, checkout redirect, portal redirect, session/status reads, and webhook handling.                        |
| Farm.js Auth         | Sign-up, sign-in, session read, logout, and authenticated server requests.                                       |
| Jobs                 | Trigger, batch trigger, schedule, status, and cancel calls.                                                      |
| Eve agent            | Farm.js page rendering, `/eve/v1/health`, streaming messages, and Vercel output.                                 |
| Cloudflare agent     | Farm.js page rendering, WebSocket connection, synchronized state, callable RPC, and Wrangler dry-run deployment. |
| Desktop app          | Native window, notes saved to app data across relaunches, and 403 for requests from outside the window.          |
| Cron                 | A schedule in `farm.config.ts` mapped to a protected API route.                                                  |
| Internationalization | Locale URLs, browser and cookie detection, translated server/client content, RTL, and generated message types.   |
| Markdown             | `.md` mirrors for public pages and cache headers.                                                                |

## Example-driven development

When adding a new framework feature, add or update an example that proves the whole flow works:

1. Config in `farm.config.ts`.
2. Route/page files under `src/app`.
3. Client interaction when the feature has UI.
4. Build or dev-server validation.
5. Docs content that explains the same shape.

Add each new public example to the matching table above and run `pnpm docs:check-navigation`.

Examples should be small but complete enough that a user can copy the pattern into a real app.
