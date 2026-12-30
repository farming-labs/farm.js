# Farm Hints demo

This page intentionally contains a few problems so the `@farm.js/hints` development overlay has
real findings to explain.

```bash
pnpm --filter farm-hints-demo dev
```

Open the issue rows to inspect the matching element. The package removes itself during production
configuration, so `pnpm --filter farm-hints-demo build` does not include the scanner or overlay.

The same app includes `@farm.js/devtools`. Open **DevTools** in the lower-left corner to browse
its routes and `/api/status` metadata. In **Inspect**, select `src/app/counter.tsx` to compare
the interactive counter's TSX source with Vite's served JavaScript. Both plugins are absent
from production.

The demo enables `observability.tracing.classifyTraffic`. To try **Traffic**, send these requests to
the development server (use the port printed by `farm dev`), then select **Refresh**.

```bash
curl -A "ChatGPT-User/1.0" http://localhost:3000/api/status
curl -A "GPTBot/1.2" http://localhost:3000/api/status
curl -A "OAI-SearchBot/1.0" http://localhost:3000/api/status
```

Choose **Crawler pages** and select `/api/status`. GPTBot and OAI-SearchBot appear
separately. Select a count to inspect one crawler's requests to that path.

For the user-triggered fetch, switch to **All traffic**. Choose **Agent** under
**Purpose**, then **ChatGPT-User** under **Named clients**. Open the request to inspect its
path, status and duration. Select **Clear filters** to see all recent requests.

This history belongs to the development server. Production spans go to your configured
OpenTelemetry exporter. [Farm.js Infra analytics](https://farmjs.dev/docs/infra-analytics#explore-production-traffic)
provides a separate production dashboard.

Run the browser regression suite from the repository root:

```bash
pnpm test:e2e:devtools
```
