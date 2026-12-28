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

The demo enables `observability.tracing.classifyTraffic`. To try **Traffic**, send a request to
the development server (use the port printed by `farm dev`), then select **Refresh**.

```bash
curl -A "ChatGPT-User/1.0" http://localhost:3000/api/status
```

Filter by **Agent** to find the request. This history belongs to the development server.
In production, the labels are available on request spans if you configure an OpenTelemetry exporter.

Run the browser regression suite from the repository root:

```bash
pnpm test:e2e:devtools
```
