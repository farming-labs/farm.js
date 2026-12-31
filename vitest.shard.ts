import { basename } from "node:path";

// Median seconds for files taking at least 6s across the package jobs in
// Actions runs 52932018358, 52934328356 and 52936135284. All shards need
// the same weights, including on a clean checkout without a Vitest cache.
const seconds: Record<string, number> = {
  // Core tests.
  "production-default-mcp.test.ts": 65,
  "development-agent-sitemap.test.ts": 55,
  "production-prebuilt-ssr-node-output.test.ts": 51,
  "production-prebuilt-ssr.test.ts": 49,
  "production-prebuilt-ssr-browser.test.ts": 42,
  "desktop-runtime.test.ts": 39,
  "mobile-session-runtime.test.ts": 36,
  "development-default-mcp.test.ts": 35,
  "production-prebuilt-ssr-docs-browser.test.ts": 35,
  "rsc-server-plugins-build.test.ts": 35,
  "docs-prerender-built-in.test.ts": 34,
  "production-prebuilt-ssr-client-bundle.test.ts": 30,
  "rsc-cloudflare-build.test.ts": 30,
  "production-prebuilt-ssr-infra.test.ts": 29,
  "production-ssg.test.ts": 29,
  "production-prebuilt-ssr-agents.test.ts": 28,
  "production-prebuilt-ssr-targets.test.ts": 26,
  "development-config-restart.test.ts": 25,
  "plugin-runtime-api-hooks.test.ts": 22,
  "production-docs-vercel.test.ts": 22,
  "entry-stylesheets.test.ts": 18,
  "production-prerender-workers.test.ts": 18,
  "production-vercel-static-not-found.test.ts": 18,
  "rsc-not-found.test.ts": 18,
  "mobile-rsc-build.test.ts": 17,
  "navigation-without-react.test.ts": 17,
  "production-bun-quiet-response.test.ts": 17,
  "production-islands-react-chunk.test.ts": 16,
  "production-ssr-public-assets.test.ts": 16,
  "mobile-native-tree-server.test.ts": 15,
  "production-client-route-chunks.test.ts": 15,
  "production-prebuilt-ssr-islands-browser.test.ts": 15,
  "mcp-endpoint-middleware.test.ts": 14,
  "routes-shared-fp-repro.test.ts": 14,
  "trust-proxy-request-url-dev-prod-parity.test.ts": 14,
  "mcp-production.test.ts": 13,
  "production-middleware-errors.test.ts": 13,
  "production-prerender-base-path.test.ts": 13,
  "plugin-render-hook-requests.test.ts": 12,
  "production-build-plan-reads.test.ts": 12,
  "endpoint-schema-input.typing.test.ts": 11,
  "linked-typescript-sources.test.ts": 11,
  "mobile-client-build.test.ts": 11,
  "plugin-routes-production.test.ts": 11,
  "production-agent-sitemap.test.ts": 11,
  "production-guarded-cache-rules.test.ts": 11,
  "rsc-navigation-error-log.test.ts": 11,
  "config-routes-dev-prod-parity.test.ts": 10,
  "development-module-copies.test.ts": 10,
  "docs-guarded-pages.test.ts": 10,
  "generate-route-types.test.ts": 10,
  "guarded-response-cache.test.ts": 10,
  "link-search-preserve.test.ts": 10,
  "client-published-exports.typing.test.ts": 9,
  "cloudflare-workers-module.test.ts": 9,
  "docs-prerender-page-data.test.ts": 9,
  "production-markdown-prerendered-pages.test.ts": 9,
  "production-prerender-trailing-slash.test.ts": 9,
  "programmatic-routes-client.test.ts": 9,
  "renderer-third-party-programmatic-routes.test.ts": 9,
  "rsc-ssr-disconnect.test.ts": 9,
  "use-server-client-boundary.test.ts": 9,
  "build-configure-hook.test.ts": 8,
  "cloudflare-action-pages.test.ts": 8,
  "development-api-typed-endpoint-errors.test.ts": 8,
  "development-markdown-middleware.test.ts": 8,
  "development-openapi-spec.test.ts": 8,
  "docs-adapter-markdown-pages.test.ts": 8,
  "docs-prerender-adapter-dates.test.ts": 8,
  "fetcher-input-error.typing.test.ts": 8,
  "middleware-page-rewrite-to-api-dev-prod-parity.test.ts": 8,
  "openapi-route-visibility.test.ts": 8,
  "production-immutable-assets.test.ts": 8,
  "production-middleware.test.ts": 8,
  "production-ppr-shell-deployment.test.ts": 8,
  "production-renderer-default-not-found.test.ts": 8,
  "production-static-pages-query.test.ts": 8,
  "production-static-pages.test.ts": 8,
  "renderer-third-party-streaming.test.ts": 8,
  "action-redirect-locale-dev-prod-parity.test.ts": 7,
  "cloudflare-page-limits.test.ts": 7,
  "development-page-abort-signal.test.ts": 7,
  "development-programmatic-route-imports.test.ts": 7,
  "docs-precompiled-runtime.test.ts": 7,
  "middleware-control-flow-headers-dev-prod-parity.test.ts": 7,
  "plugin-runtime-endpoint-shadows.test.ts": 7,
  "production-client-chunks.test.ts": 7,
  "production-deployment-skew.test.ts": 7,
  "production-markdown-reentry.test.ts": 7,
  "production-ssg-redirect.test.ts": 7,
  "router-parity.test.ts": 7,
  "rsc-build-types.test.ts": 7,
  "api-mounted-router.test.ts": 6,
  "cloudflare-prerender-file-names.test.ts": 6,
  "dev-route-error-boundary.test.ts": 6,
  "development-restart-lifecycle.test.ts": 6,
  "plugin-guard-rewrites.test.ts": 6,
  "plugin-routes-declarations.test.ts": 6,
  "plugin-runtime-rewrite-route.test.ts": 6,
  "production-server-layout-client-entry.test.ts": 6,
  // React unit tests.
  "compiler-runtime-keyed-array-filter-hints.test.tsx": 36,
  "compiler-runtime-keyed-array-slice-hints-filter-hinted.test.tsx": 21,
  "compiler-runtime-keyed-array-slice-hints-complete.test.tsx": 19,
  "compiler-runtime-keyed-array-slice-hints-filter-only.test.tsx": 19,
  "compiler-runtime-recursive-keyed-scopes.test.tsx": 15,
  "compiler-runtime-keyed-array-window-replace-hints.test.tsx": 14,
  "compiler-runtime-keyed-array-sort-hints.test.tsx": 13,
  "compiler-dashboard-controls.test.ts": 9,
  "compiler-runtime-keyed-array-append-hints.test.tsx": 9,
  "compiler-runtime-keyed-array-position-hints.test.tsx": 9,
  "compiler-runtime-keyed-array-prepend-hints.test.tsx": 9,
  "compiler-runtime-nested-keyed-rows.test.tsx": 6,
};

type File = { moduleId: string };

export function weight(file: File) {
  return seconds[basename(file.moduleId)] ?? 1;
}

export function selectShard<T extends File>(files: T[], index: number, count: number): T[] {
  const shards = Array.from({ length: count }, () => ({ load: 0, files: [] as T[] }));
  const sorted = [...files].sort(
    (a, b) => weight(b) - weight(a) || (a.moduleId < b.moduleId ? -1 : 1),
  );
  for (const file of sorted) {
    // This fixture loads three renderers by path. Shard 3 already builds all of them.
    const target =
      count >= 3 && basename(file.moduleId) === "production-renderer-default-not-found.test.ts"
        ? shards[2]
        : shards.reduce((least, shard) => (shard.load < least.load ? shard : least));
    target.load += weight(file);
    target.files.push(file);
  }
  return shards[index - 1].files;
}
