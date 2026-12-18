# `@farm.js/web-vitals`

Web vitals reporting (LCP / CLS / INP / TTFB) for Farm.js client navigations,
batched per route.

Core already runs `PerformanceObserver`s for navigation, paint,
largest-contentful-paint, layout-shift, and event timing and feeds the client
plugin `performance` hook — this package consumes that hook. It creates zero
new observers and does not duplicate farm-hints (which runs its own `resource`
observer for third-party scans).

```bash
pnpm add @farm.js/web-vitals
```

```ts
// farm.config.ts
import { defineConfig } from "@farm.js/core";
import { webVitals } from "@farm.js/web-vitals";

export default defineConfig({
  plugins: [webVitals({ endpoint: "/api/vitals" })],
});
```

Receive the reports in an app route. `sendBeacon` posts the JSON body as
`text/plain`, so read it with `request.text()`:

```ts
// src/app/api/vitals/route.ts
export async function POST(request: Request) {
  const report = JSON.parse(await request.text());
  console.info("[web-vitals]", report);
  return new Response(null, { status: 204 });
}
```

## Options

| Option     | Default | Description                                                                                                                                   |
| ---------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint` | —       | Reports are sent with `navigator.sendBeacon` to this URL. Required: without it the plugin registers no client hooks and nothing is collected. |

A batch holds one route's metrics and flushes when a navigation leaves the
route, when the page becomes hidden, and when the page closes. A
`router.refresh()` does not split the page view. A metric is absent from a
batch when no entry for it arrived before the flush.

- **LCP** — the latest `largest-contentful-paint` `startTime` on the page the
  user first loaded.
- **CLS** — the largest 5-second session-window sum of `layout-shift` values
  with `hadRecentInput === false`.
- **INP** — the longest interaction latency (per interaction the longest
  `event`-entry duration, then the longest across interactions).
- **TTFB** — `responseStart - startTime` of the initial navigation entry.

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
