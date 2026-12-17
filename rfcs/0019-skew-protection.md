# Keep an open page on the release that rendered it

Status: Part 3 is implemented as [`@farming-labs/skew`](https://github.com/farming-labs/skew).
Parts 1 and 2 are proposed and land in their own pull requests.

## Problem

A page from release A keeps asking for A's scripts, page data, and server actions after release B
goes live. Farm.js detects the mismatch: a navigation reloads the page, and a stale server action
gets a `409` instead of running against B
([Rolling deployment safety](../docs/src/app/docs/deployment/page.md)). That is safe, but the user
loses the page and any unsaved input.

Vercel's Skew Protection keeps earlier deployments running and sends a page's later requests to the
deployment that rendered it. Farm.js defeated it in two ways:

- Standard and islands builds dropped the route Nitro adds to set the `__vdpl` cookie, so no page
  was ever pinned. Farm.js removed every pre-filesystem route marked `continue: true` to replace
  Nitro's asset cache rules, and the cookie route is marked that way too.
- `farm deploy` uploads with `vercel deploy --prebuilt`. Its build runs before Vercel assigns a
  deployment ID, so Nitro writes no cookie route at all.

A self-hosted app, in Farm.js or any other framework, has nothing equivalent.

## Design

### 1. Vercel: keep the cookie route

Drop only Nitro's public-asset cache routes, and put the remaining continuing routes first. A
route without `continue`, such as a `routeRules` header route or a prerendered page's cache route,
ends Vercel's routing, so a cookie route after it never reaches that page.

### 2. Vercel prebuilt deploys: `deploy.vercel.skewProtection`

Unset, a build follows the Vercel project setting through Nitro's preset. `true` without
`VERCEL_DEPLOYMENT_ID` writes a new custom deployment ID to the Build Output config and the cookie
route, in standard, islands, and RSC builds. Vercel fails a deployment whose ID the project has
already used, so the build cache never reuses such a build. `false` turns it off.

### 3. Anywhere else: one router contract

A Web `Request` to `Response` function chooses among releases the operator registers. It ships as
`@farming-labs/skew`, outside this repository, because nothing in the contract is specific to
Farm.js:

| Request                                                   | Release                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A page load (`Sec-Fetch-Dest: document`, `GET` or `HEAD`) | Current, and the response sets a cookie naming it                                     |
| Anything else                                             | The one its `x-deployment-id` header, `dpl` parameter, or cookie names, in that order |
| An unknown or retired release                             | Current                                                                               |

The names match Vercel's, so a client built for Vercel's Skew Protection works unchanged. The
cookie covers every framework with no client changes. A Farm.js app points `header` at
`x-farm-deployment-id`, which its client already sends with navigations and server actions, and
keys releases by `deploymentId`.

An unknown release falls back to current, as on Vercel, rather than failing: an asset with the same
hash in both releases still loads, and the framework's own mismatch handling decides the rest.

The operator owns retention, expiry, and the registry. A request can only choose among registered
handlers, so an ID from the client never reaches a URL.

## Costs

- Every retained release runs. On Vercel that is the platform's cost; self-hosted it is the
  operator's.
- Retained releases share the database, sessions, and caches. Changes to them must work for all of
  them, as in any rolling deployment.
- All tabs share one cookie. Once another tab loads a newer release, an older tab's script loads
  follow it. Farm.js's chunk recovery and mismatch handling still apply.

## Alternatives

- **Put `?dpl=` on every generated asset URL**, as Next.js does on Vercel, which fixes the cross-tab
  case for scripts. Prototyped and dropped. Every deploy changes every asset URL, so returning
  visitors download every script and stylesheet again even when the files did not change. Native
  ES module imports do not inherit an entry script's query, so every chunk's imports would need
  rewriting after render.
- **Define the routing ID in client code at build time.** The chunk that holds it changes on every
  deploy, and so do the hashes of every chunk that imports it, with the same cache cost.
- **Wrap `fetch` globally.** It would pin requests to other origins and change the app's own
  requests.
- **Answer an unknown release with `409` in the router.** Requests that the current release could
  serve would fail.
- **Ship the router as `@farm.js/skew` in this repository.** It would release with Farm.js, but the
  scope reads as Farm.js-only, and apps on other frameworks would depend on a Farm.js package.

## Open questions

- Should Farm.js send Vercel's `x-deployment-id` on its own requests, to keep each tab's navigations
  and server actions on their deployment? The Vercel ID would have to come from the document, not
  from client code.
- Nitro's own output (the RSC build, and Nuxt) puts `routeRules` header routes before the cookie
  route, so a page with such a rule is not pinned. That belongs upstream in Nitro.

## Verification

- Parts 1 and 2 carry their regression tests in their own pull requests.
- Part 3: the package's unit tests, and Chromium tests that run two releases behind the router with
  a control that fails without it. Two production releases of a Farm.js 0.2.11 app, installed from
  npm, ran behind the router the same way. After B went live, the old tab's `fetch` and client
  navigation stayed on A, in the same document, with A's lazy chunk. A new tab got B. Without the
  router, the same navigation reloaded onto B after 404s for A's chunks and a `409`. Once A was
  retired, the old tab's next navigation reloaded onto B. Next.js 16.5.2 and SvelteKit 3.5.3 builds
  gave the same result.
- Not verified: a live Vercel deployment with Skew Protection.
