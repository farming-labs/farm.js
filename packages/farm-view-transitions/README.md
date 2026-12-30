# `@farm.js/view-transitions`

**Animate client navigations with the View Transitions API.**

The plugin starts a view transition on `navigation.loaded` — once the route data is fetched
but before the router commits — and waits there until the browser calls the transition's
update callback, so the old page is captured before the new one renders. It completes the
transition on `navigation.resolved`, once the new page is in place. The browser captures both
snapshots and animates between them with the default cross-fade, or with any
`::view-transition` CSS you define.

Starting in `navigation.loaded` (rather than `navigation.before`) matters: the browser
suppresses rendering until the update callback settles, so starting before the fetch would
freeze the page for the whole route-data fetch — progress bars and `useNavigation()` UI could
not paint, Chromium aborts after about 4 seconds, and on cache hits the router could swap
the DOM before the browser captures the old page, so nothing animates.

## Install

```bash
pnpm add @farm.js/view-transitions
```

```ts
// farm.config.ts
import { defineConfig } from "@farm.js/core";
import { viewTransitions } from "@farm.js/view-transitions";

export default defineConfig({
  plugins: [viewTransitions()],
});
```

## Options

| Option    | Default | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exclude` | `[]`    | Route patterns that never animate, in Farm.js's file-route syntax: literals, `[param]` for one segment, `[...rest]` for the rest of the path, `[[...rest]]` for an optional rest — plus the legacy `:param` and trailing `*` shapes. A `*` in the middle of a pattern is exactly one segment, so `"/users/*/edit"` matches `/users/1/edit` but not `/users/1/settings`. Patterns match the app-relative path, in development and production: the base path and locale prefix are NOT part of the match. `"/users/admin"` excludes only that page, not every `/users/[id]` page. |

## Behavior

- Every client navigation is wrapped: the transition starts on `navigation.loaded` and its
  update callback stays pending until `navigation.resolved`, so the new snapshot is the page
  the router actually rendered — streamed and islands navigations included, because the
  update completes on the same `resolved` signal they settle on. The page is frozen only
  during the commit, never during the fetch.
- Browsers without `document.startViewTransition` navigate exactly as before. The plugin is a
  progressive enhancement and never gates a navigation on the API.
- `prefers-reduced-motion` disables the animation; the navigation still happens.
- A route listed in `exclude` opts out per route, e.g. `viewTransitions({ exclude: ["/checkout", "/users/[id]", "/docs/[...slug]"] })`.
- A navigation that starts while a transition is still pending releases the pending update
  callback — the browser skips the superseded transition — so a callback can never hang.
  A failed navigation (`navigation.error`) and a cancelled one (its `signal` aborting, e.g. a
  hash link clicked mid-navigation) release it the same way.
- Refreshes never animate: `router.refresh()` and the refresh after a server action re-render
  the page on screen, which would otherwise cross-fade into itself.
- Skipped transitions reject their promises; the runtime handles every rejection, and every
  browser call is wrapped, so a transition can never break a navigation.

## Working with core's `viewTransition` option

Core's `Link` and `navigateTo` already take a per-navigation `viewTransition` option, which
wraps that navigation's commit in `document.startViewTransition` itself. With both on, a
navigation would start two transitions. The plugin therefore stands aside whenever the
navigation carries that option — core owns the transition, the plugin starts none:

```tsx
import { Link } from "@farm.js/core/client";

// Animates via core's option; the plugin does not start a second transition.
<Link href="/gallery" viewTransition>
  Gallery
</Link>;
```

The same applies to a plain anchor with `data-view-transition="true"`, and to
`navigateTo("/gallery", { viewTransition: true })`. Use the plugin for the app-wide default
and the option for one-off navigations; never both on the same navigation expecting two
animations.

## What it does not do

- It ships no CSS. The browser's default cross-fade applies unless the app defines
  `::view-transition-old` / `::view-transition-new` animations or `view-transition-name`
  values of its own.
- It does not animate the first page load or full document reloads — only client navigations
  that run the client plugin hooks.
