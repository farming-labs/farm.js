# Static pages for routes that read no request state

Status: Implemented as `experimental.staticPages` (#3259), off by default.

## Problem

Farm renders a page on every request unless the page asks for something else (`force-static`,
`ssg`, `revalidate` or a rendering directive). The response says `Cache-Control: private,
no-store`, so no CDN keeps it. On Vercel every visit runs the function. On Node every visit is a
render.

Next.js does the opposite. It renders a route at build unless the render uses a request API such
as `cookies()`, `headers()` or `searchParams`, or opts out of caching. Port an app from Next.js to
Farm unchanged and its static pages become a function call per view.

Measured on farmjs.dev before #3254 (2026-11-29):

- **17 site pages ran the function on every visit.** That's the home page, `/agents`, the blog
  index, 9 posts, and `/about`, `/contact`, `/design`, `/privacy` and `/terms`. Each answered
  `private, no-store`.
- **Farm's own check passes all 17.** That's `analyzeStaticRouteCandidate`, the check behind the
  build's "routes appear eligible for static rendering" hint, run on the 17 files at 4f6465e01.
  #3254 marked them `force-static` and all 17 prerendered. The prerendered home page matched the
  live HTML except for the deployment id.
- **New apps start here too.** None of the 34 page files in `create-farm-app`'s templates sets a
  rendering mode. #3256 (open) marks the basic starter's home page and docs.

The hint prints on every build, and farmjs.dev, maintained by the framework's own authors,
never acted on it.

## Why the hint can't simply become the default

The check reads the page file only. It doesn't follow imports, layouts or middleware. On the
starters at 655a0fdec it passes 33 of 34 pages, and one of them must not be static:

- `templates/auth/src/app/page.tsx` calls `auth.session()` from `@farm.js/auth/server`. It never
  names `cookies()` or `headers()`, so the check passes it. A build-time render has no cookies, so
  a prerendered copy would show "Get started" to visitors who are signed in.
- The `auth` and `better-auth` dashboards also pass, but route middleware guards them. The
  build's bypass list (below) already keeps those on the server.

So the proof that a page is static has to come from rendering it, not from reading its source.

## What Farm already has

1. **Prerendering runs through the built server.** Nitro requests each prerender route from
   the production handler with an `x-nitro-prerender` header. Farm's `prerender:generate` hook in
   `universal-build.ts` already sets `route.skip = true` for a page that answers without HTML. It
   then restores that route's server rules ("Keeping SSG route … server-handled (it does not
   render HTML)").
2. **The server counts request reads during a render.**
   - `headers()`, `cookies()` and `getCurrentRequest()` count a request read
     (`_getRequestReadCount`).
   - Auth helpers, the server `api` client, integration clients and the theme count a cookie read
     through the current-request resolver (`_getRequestCookieReadCount`).
   - The production handler compares both counts before and after a render, wherever the read
     happens: the page, a layout, metadata or an imported helper. Today that keeps per-visitor
     HTML out of PPR shells and route-rule caches.
3. **The build knows which paths a file can't serve.** `getPhysicalPrerenderBypassReason` keeps
   a route server-handled when any of these apply:
   - i18n is enabled.
   - A redirect or rewrite matches the path.
   - App or configured middleware may run for it.
   - The app has a custom route context.
   - A server runtime plugin may handle the path.
   - The route runtime manifest asks for dynamic rendering or a non-default runtime.

## Proposal

Add `experimental.staticPages: "off" | "analyze" | "enabled"`. It defaults to `"off"`.

A page is **eligible** when all of these hold:

- It sets no rendering mode: no `ssg`, `revalidate`, `experimental_ppr` or directive, and no
  `dynamic` other than `"auto"`. Farm already accepts `dynamic = "auto"`, and today it renders per
  request like no export at all. Under this option it means "let Farm decide", as in Next.js.
- A dynamic segment lists its params, as `force-static` requires today.
- `analyzeStaticRouteCandidate` passes it. That's a cheap filter that skips rendering pages that
  name a request API.
- `getPhysicalPrerenderBypassReason` returns nothing for its path.

With `"enabled"`, eligible pages join the prerender list, and their build-time render decides:

- Answering a prerender request for an eligible page, the server checks what `force-static` pages
  never check:
  - Did the render change the request-read or cookie-read count?
  - Did it end with an error status, middleware data or route context?

  The handler already computes each of these: the two counts for PPR shells, the rest for
  `hasRequestScopedRender`.

- **If any did**, the page stays server-handled. The `prerender:generate` hook skips the file and
  restores the server rules, as it does for pages without HTML. The build prints `↪ Keeping
/pricing server-handled (the render read cookies)`.
- **If none did**, the file is written and served like any `force-static` page. That includes
  Markdown negotiation on Vercel (#2985) and Node (#3255).

The hook sees the body and content type, not the response headers. To get the verdict from the
server to the hook, the server answers a request-scoped eligible page under `x-nitro-prerender`
with an internal content type. The existing non-HTML skip then handles it with no new channel.
The marker is only ever sent to the prerenderer. The alternative is a build-scoped file that the
prerender worker writes and the hook reads. It works, but adds an artifact that needs an owner and
cleanup.

`"analyze"` runs the same renders and writes no new files. It prints the verdicts: which pages
would become static, and which read the request and through what (a request API, or a helper that
reads cookies). That shows an app what `"enabled"` would change before anything changes.

## What changes for an app

- **Pages that read no request state go out as files.** On Node that's Farm's prerender headers
  (`public, max-age=0, must-revalidate`). On Vercel, Netlify and Cloudflare the platform serves
  the file without running the function.
- **Data fetched during the render is fixed until the next deploy.** That's the real semantic
  change, and the reason this starts opt-in. A page that queries a database without reading the
  request goes stale. Next.js prerenders that page too. The fix is the existing exports:
  `revalidate = 60` for ISR or `dynamic = "force-dynamic"`. The build lists every page that became
  static, so the change is visible in the log.
- **A build-time failure doesn't fail the build.** An eligible page whose prerender throws (say,
  its database isn't reachable from CI) stays server-handled. The build prints a warning with the
  error and the two ways out: fix the page, or set `dynamic = "force-dynamic"`. The page asked for
  nothing, so a build that passed before keeps passing. `force-static` pages keep failing the
  build as they do now.
- **Development doesn't change.** `farm dev` keeps rendering every page per request.

## Costs

- **Build time.** Each eligible page renders once per build. farmjs.dev prerendered its 247
  routes in 5.2 s locally with #3254. A larger app hasn't been measured.
- **Markdown on Netlify and Cloudflare.** Both serve a prerendered page's HTML to
  `Accept: text/markdown`, and only the `.md` URL still answers Markdown. Under this option that
  limit reaches pages that negotiate today. It needs a fix or a documented limit before the
  default flips.
- **Less visible in source.** Someone reading a page can no longer tell from its exports how it
  renders. The build log and `"analyze"` tell them, which is weaker than an export in the file.

## Alternatives

1. **A louder hint.** It already prints on every build, and farmjs.dev ignored it.
2. **Templates mark their pages (#3256).** That covers a new app's first pages, not the pages
   people add after.
3. **Follow imports in the source check.** It can't see into packages (`auth.session()` lives in a
   dependency) or code that picks what to call at runtime. The render counters already exist and
   are exact for what they count.
4. **Cache at request time.** A page whose render read nothing could answer `public, s-maxage=N`
   instead of `private, no-store`. That still runs the function on the first visit per region per
   deploy, and needs a freshness window nobody chose. It may suit pages that can't render at build,
   so it complements this proposal rather than replacing it.

## Open questions

1. **The name.** `experimental.staticPages`, or an app-wide default for the existing `dynamic`
   value?
2. **Streaming pages.** A page with a Suspense boundary answers `private, no-store` at runtime.
   Should an eligible one prerender in full, as `force-static` does?
3. **Data visibility.** Should the build flag eligible pages whose render called `fetch` or a
   server query, so stale data is easier to notice?
4. **Metadata routes and the Markdown mirror.** `robots.ts` and the HTML-to-Markdown mirror also
   ran per request on farmjs.dev. Should the same rule cover them, in this RFC or a separate one?
5. **When the default flips.** No earlier than the minor after the option ships, with a release
   note and `"off"` kept as the way out.

As implemented in #3259: the name is `experimental.staticPages`. A streamed page prerenders in full,
as `force-static` does. The build doesn't flag renders that fetched data. Metadata routes and the
Markdown mirror aren't covered. The default hasn't flipped.

## Verification plan

- **Eligibility unit tests.** A table that combines the source check with each bypass reason.
- **Production builds** (`node-server` and `vercel`) of a fixture app, asserting on the output
  files and the built server's `Cache-Control`:
  - A plain page is written as a file.
  - A page that calls `cookies()` stays server-handled.
  - A page that imports a helper calling `headers()` stays server-handled. The source check passes
    this one.
  - A page that calls an auth-style helper through the current-request resolver stays
    server-handled.
  - A page under a middleware matcher stays server-handled.
  - A page that throws at build stays server-handled, with the warning.
  - `force-dynamic` and `force-static` pages behave as they do today.
- **`"analyze"`** writes no new files and prints the verdicts that `"enabled"` applies.
- **Starters** built with `"enabled"`:
  - Basic and react-compiler home pages become static.
  - The `auth` home page stays server-handled through its cookie read.
  - Both dashboards stay server-handled through middleware.
- **farmjs.dev** built with `"enabled"` and #3254's exports removed should prerender the same 17
  pages.
- **Renderers.** Preact, Solid, Vue and Svelte coverage in `@farm.js/renderer-tests`, plus
  Windows CI.
