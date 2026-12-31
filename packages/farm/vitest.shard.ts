import { basename } from "node:path";

// Median seconds for the files taking 10s or more in Actions run 52896745606.
// Every runner must use the same weights, even when its local timing cache differs.
// Missing or stale measurements affect scheduling only.
const seconds: Record<string, number> = {
  "production-default-mcp.test.ts": 50,
  "desktop-runtime.test.ts": 41,
  "production-prebuilt-ssr.test.ts": 40,
  "development-agent-sitemap.test.ts": 36,
  "production-prebuilt-ssr-node-output.test.ts": 31,
  "production-prebuilt-ssr-browser.test.ts": 27,
  "mobile-session-runtime.test.ts": 22,
  "docs-prerender-built-in.test.ts": 22,
  "production-prebuilt-ssr-infra.test.ts": 22,
  "development-default-mcp.test.ts": 21,
  "production-ssg.test.ts": 20,
  "production-prebuilt-ssr-docs-browser.test.ts": 20,
  "rsc-cloudflare-build.test.ts": 20,
  "rsc-server-plugins-build.test.ts": 19,
  "plugin-options.typing.test.ts": 18,
  "production-prebuilt-ssr-client-bundle.test.ts": 17,
  "plugin-schema.typing.test.ts": 17,
  "production-bun-quiet-response.test.ts": 17,
  "production-prebuilt-ssr-agents.test.ts": 17,
  "production-docs-vercel.test.ts": 16,
  "development-config-restart.test.ts": 15,
  "plugin-runtime-api-hooks.test.ts": 14,
  "production-prebuilt-ssr-targets.test.ts": 14,
  "production-prebuilt-ssr-islands-browser.test.ts": 14,
  "mobile-rsc-build.test.ts": 14,
  "entry-stylesheets.test.ts": 14,
  "production-middleware-errors.test.ts": 14,
  "production-vercel-static-not-found.test.ts": 13,
  "rsc-not-found.test.ts": 12,
  "navigation-without-react.test.ts": 12,
  "production-prerender-base-path.test.ts": 12,
  "production-prerender-workers.test.ts": 12,
  "production-ssr-public-assets.test.ts": 12,
  "production-agent-sitemap.test.ts": 11,
  "production-client-route-chunks.test.ts": 10,
  "production-islands-react-chunk.test.ts": 10,
  "routes-shared-fp-repro.test.ts": 10,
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
