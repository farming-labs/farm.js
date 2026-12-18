---
title: "Web Vitals"
description: "Report LCP, CLS, INP, and TTFB per route from the performance entries core already observes, batched and sent with navigator.sendBeacon."
section: "Plugin Ecosystem"
---

# Web Vitals

`@farm.js/web-vitals` reports web vitals (LCP / CLS / INP / TTFB) per route, batched
and sent with `navigator.sendBeacon`. Core already runs `PerformanceObserver`s for
navigation, paint, largest-contentful-paint, layout-shift, and event timing and feeds
the client plugin `performance` hook — this package consumes that hook. It creates
zero new observers and does not duplicate farm-hints (which runs its own `resource`
observer for third-party scans).

## Install

```bash
pnpm add @farm.js/web-vitals
```

## Complete example

Register the plugin once in Farm config:

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";
import { webVitals } from "@farm.js/web-vitals";

export default defineConfig({
  plugins: [webVitals({ endpoint: "/api/vitals" })],
});
```

Receive the reports in an app route. `sendBeacon` posts the JSON body as
`text/plain`, so read it with `request.text()`:

**src/app/api/vitals/route.ts**

```ts
export async function POST(request: Request) {
  let report;
  try {
    report = JSON.parse(await request.text());
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }
  console.info("[web-vitals]", report);
  return new Response(null, { status: 204 });
}
```

A batch holds one route's metrics and flushes when a navigation leaves the
route, when the page becomes hidden, and when the page closes. A
`router.refresh()` does not split the page view. Every report carries the
`pageViewId` of the page view it belongs to, and values are cumulative for
that view: a later report with the same id replaces the earlier one, so a
backend keys on `pageViewId` and keeps the latest report.

## Options

```ts
webVitals({
  endpoint: "/api/vitals",
});
```

| Option     | Default | Description                                                                                                                                   |
| ---------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint` | —       | Reports are sent with `navigator.sendBeacon` to this URL. Required: without it the plugin registers no client hooks and nothing is collected. |

## Behavior

- **LCP** — the latest `largest-contentful-paint` `startTime` on the page the
  user first loaded. Content painted after a client navigation is not the
  page's LCP.
- **CLS** — the largest 5-second session-window sum of `layout-shift` values
  with `hadRecentInput === false`. Shifts more than 1 second apart start a
  new window.
- **INP** — the longest interaction latency: per interaction the longest
  `event`-entry duration among entries with an `interactionId`, then the
  longest across interactions. Core observes `event` entries with
  `durationThreshold: 40` so interactions under 104 ms are visible.
- **TTFB** — `responseStart - startTime` of the initial navigation entry.
- Entries are attributed by when they happened (`startTime` against the
  navigation timeline), not by the URL when the observer callback runs, so a
  late entry from the previous page folds into that page view's cumulative
  values instead of opening a second batch.
- A flush never resets the values: a tab switch, a late entry, or the click
  that starts a navigation only adds to the same page view. A backend
  merges reports by `pageViewId` and keeps the latest.
- A metric is absent from a batch when no entry for it arrived before the flush.
- With no endpoint configured the plugin registers no client hooks — core
  installs no performance observers and nothing is collected.

## `onReport` callback

Callbacks cannot cross the server-plugin boundary (client plugin `public`
data must be JSON-safe), so `webVitals()` rejects `onReport`. Register the
collector from the app client entry instead, where the module is bundled with
the app:

```ts
// src/client.ts
import { defineClient } from "@farm.js/core/client/lifecycle";
import { webVitalsClient } from "@farm.js/web-vitals/client";

export default defineClient(webVitalsClient({ onReport: (report) => console.info(report) }));
```

`onReport` takes precedence over the beacon endpoint when both are given.
With neither an endpoint nor `onReport`, `webVitalsClient()` registers no
hooks.
