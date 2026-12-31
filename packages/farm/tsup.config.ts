import path from "node:path";
import { defineConfig, type Options } from "tsup";
import { buildNodeAdapter } from "./scripts/build-node-adapter";
import { restoreDynamicImportsInDirectory } from "./scripts/restore-cjs-dynamic-imports";
import { collectBundledPackages, writeThirdPartyLicenses } from "./scripts/third-party-licenses";
import { writeReactServerClientEntry } from "./scripts/write-react-server-client";

// The npm packages each format inlines. The Markdown compiler (`@mdx-js/mdx` and `remark-gfm`)
// is a devDependency, so it is bundled: as about 350 installed modules, importing it took
// ~180 ms on the first Markdown page; as a few chunks, ~15 ms.
const bundledPackages = new Map<string, Set<string>>();

const entry = {
  index: "src/index.ts",
  version: "src/version.ts",
  server: "src/server.ts",
  client: "src/client.ts",
  "renderer-client": "src/renderer-client.ts",
  "client/lifecycle": "src/client/lifecycle.ts",
  vite: "src/vite.ts",
  "server-plugins": "src/server-plugins.ts",
  "client-plugins": "src/client-plugins.ts",
  "query/index": "src/query/index.ts",
  "query/parsers": "src/query/parsers.ts",
  "query/client": "src/query/client.ts",
  "query/server": "src/query/server.ts",
  middleware: "src/middleware/index.ts",
  api: "src/api/index.ts",
  "api/client": "src/api-client.ts",
  "api/client.native": "src/api-client.native.ts",
  "api/runtime": "src/api/runtime-entry.ts",
  "api/node": "src/api/node.ts",
  "api/route-manager": "src/api/route-manager.ts",
  router: "src/router.ts",
  routes: "src/routes.ts",
  request: "src/request.ts",
  plugin: "src/plugin-entry.ts",
  integrations: "src/integrations.ts",
  "integrations/orm": "src/integration-orm.ts",
  schema: "src/schema.ts",
  storage: "src/storage/index.ts",
  cache: "src/cache.ts",
  deferred: "src/deferred.ts",
  after: "src/after.ts",
  platform: "src/platform.ts",
  desktop: "src/desktop/index.ts",
  mobile: "src/mobile/index.ts",
  native: "src/native.ts",
  "internal/desktop-guard": "src/desktop/guard.ts",
  navigation: "src/navigation.ts",
  headers: "src/headers.ts",
  "theme/index": "src/theme/index.ts",
  "theme/client": "src/theme/client.tsx",
  "theme/runtime": "src/theme/runtime.ts",
  "theme/server": "src/theme/server.ts",
  docs: "src/docs/index.ts",
  markdown: "src/markdown.ts",
  "app-markdown": "src/app-markdown.ts",
  observability: "src/observability.ts",
  instrumentation: "src/instrumentation.ts",
  workflows: "src/workflows.ts",
  cron: "src/cron.ts",
  "server-fn": "src/server-fn.ts",
  "server-fn-client": "src/server-fn-client.ts",
  "server-query": "src/server-query.ts",
  "server-query-client": "src/server-query-client.ts",
  "server-action-security": "src/server-action-security.ts",
  deployment: "src/deployment.ts",
  env: "src/env.ts",
  "env-types": "src/env-types.ts",
  environment: "src/environment.ts",
  font: "src/font.ts",
  "environment/vite": "src/environment-vite.ts",
  testing: "src/testing.ts",
  "agent-runtime": "src/agent-runtime.ts",
  "json-ld": "src/json-ld.ts",
  image: "src/image.tsx",
  "image/server": "src/image-server.ts",
  "image/sharp": "src/image-sharp.ts",
  "safe-fetch": "src/safe-fetch.ts",
  og: "src/og.ts",
  "i18n/index": "src/i18n/index.ts",
  "i18n/server": "src/i18n/server.ts",
  "i18n/client": "src/i18n/client.tsx",
  "internal/client-callers": "src/client-callers.ts",
  "internal/client-runtime": "src/client/production-runtime.ts",
  "internal/spa-router": "src/client/spa-router.ts",
  "internal/viewport-prefetch": "src/client/viewport-prefetch.ts",
  "internal/hoisted-tags": "src/client/hoisted-tags.ts",
  "internal/rendered-head": "src/client/rendered-head.ts",
  "internal/document-shell": "src/client/document-shell.ts",
  "internal/root-neutral": "src/root-neutral.ts",
  "internal/client-neutral": "src/client-neutral.ts",
  "internal/navigation-neutral": "src/navigation-neutral.ts",
  "internal/i18n-client-neutral": "src/i18n/client-neutral.ts",
  "internal/client-error-overlay": "src/client/runtime-error-overlay.ts",
  "internal/isolated-boundary": "src/client/isolated-boundary.ts",
  "internal/island-value-store": "src/client/island-value-store.ts",
  "internal/island-codec": "src/client/island-codec.ts",
  // The browser's half only: production imports it with a page's first island that got JSX. What it
  // shares with the islands runtime is a file of its own, or each page with an island loads both.
  "internal/server-tree": "src/client/server-tree.ts",
  "internal/client-reference": "src/client/client-reference.ts",
  "internal/islands-runtime": "src/client/islands-runtime.ts",
  // Its own file, so the islands runtime's import of it and the preload manifest name the same one.
  "internal/islands-action-client": "src/islands-action-client.ts",
  // Its own file too: the runtime imports it with a page's first server tree, and the preload
  // manifest names the same one.
  "internal/islands-server-tree": "src/client/islands-server-tree.ts",
  "internal/islands-boot": "src/client/islands-boot.ts",
  "internal/islands-server": "src/client/islands-server.ts",
  "internal/renderer-islands": "src/client/renderer-islands.ts",
  "internal/islx-client": "src/islx/client.ts",
  "internal/server-fn-transform": "src/server-fn-transform.ts",
  "internal/native-server-fns": "src/mobile/native-server-fns.ts",
  "internal/islx-server": "src/islx/server.ts",
  "internal/islx-actions-client": "src/islx/actions-client.ts",
  "internal/islx-actions-server": "src/islx/actions-server.ts",
  "internal/islx-react": "src/islx/react.ts",
  "internal/react-cache": "src/react-cache.ts",
  "internal/form-actions": "src/form-actions.ts",
  "internal/form-actions-client": "src/form-actions-client.ts",
  "internal/production-runtime": "src/nitro/production-runtime.ts",
  "internal/product-telemetry-runtime": "src/product-telemetry.ts",
  "internal/infra-analytics-runtime": "src/infra-analytics-runtime.ts",
  "internal/metadata-image-runtime": "src/metadata-image.ts",
  "internal/app-markdown-runtime": "src/app-markdown-runtime.ts",
  "internal/docs-precompiled-runtime": "src/docs/precompiled-runtime.ts",
  "internal/compression-runtime": "src/plugins/compression.ts",
  "internal/vercel-edge-middleware": "src/middleware/vercel-edge.ts",
  "internal/build-cache": "src/build/build-cache.ts",
  "internal/build-runtime": "src/nitro/build-runtime.ts",
  "internal/start-manifest": "src/build/start-manifest.ts",
  "internal/config-runtime": "src/config-runtime.ts",
  "internal/production-node-env": "src/build/production-node-env.ts",
  "internal/dev-server": "src/dev/dev-server-entry.ts",
  "internal/cli-runtime": "src/cli-runtime.ts",
  "internal/request-cookies": "src/request-cookies.ts",
  config: "src/config-entry.ts",
  prerender: "src/prerender.ts",
  "prerender/cache": "src/build/prerender-cache.ts",
  renderer: "src/renderer-entry.ts",
  "renderer/react/server": "src/renderer/react/server.ts",
  "renderer/react/client": "src/renderer/react/client.ts",
  "renderer/react/vite": "src/renderer/react/vite.ts",
  "renderer/none/server": "src/renderer/none/server.ts",
};

export const farmPackageBuildOptions = {
  entry,
  format: ["cjs", "esm"],
  // The bundled declarations are built from what `tsc -p tsconfig.dts.json` emits first in
  // the build and dev scripts, not from source:
  // given source entries, tsup's declaration plugin starts a TypeScript program for each run
  // of consecutive entries in one directory, and each program parses the whole import graph
  // again (34 programs here, about 11 GB). Given .d.ts entries, it starts none.
  dts: {
    entry: Object.fromEntries(
      Object.entries(entry).map(([name, source]) => [
        name,
        source.replace(/^src\//, ".tmp-dts/").replace(/\.tsx?$/, ".d.ts"),
      ]),
    ),
  },
  clean: true,
  external: [
    // Preserve the guarded import in CJS too, rather than inlining a retained
    // __esm initializer for the development-only diagnostics graph.
    "@farm.js/core/internal/client-error-overlay",
    "react",
    "react-dom",
    /^@farm\.js\/islx/,
    "@vercel/og",
    "rolldown",
    "sharp",
    "vite",
    /^@farming-labs\/orm/,
    "@farming-labs/docs",
  ],
  esbuildPlugins: [collectBundledPackages(bundledPackages)],
  sourcemap: false,
  // Share chunks between CommonJS entries as ESM does. Unsplit, every CommonJS
  // entry inlined its own copy of the modules it imports.
  splitting: true,
  treeshake: false,
  // No keepNames: its `__name(fn, "fn")` calls are side effects to an app's bundler, so every
  // core function stayed in server and browser bundles whether the app used it or not.
  esbuildOptions(options, { format }) {
    // Split CommonJS is emitted as ESM and converted afterwards, which keeps
    // import.meta. Give it the empty object esbuild substitutes in CommonJS.
    if (format === "cjs") options.define = { ...options.define, "import.meta": "{}" };
    return options;
  },
  outExtension({ format }) {
    return { js: format === "cjs" ? ".cjs" : ".mjs" };
  },
  // Splitting converts CommonJS dynamic imports to require(); restore import().
  async onSuccess() {
    await restoreDynamicImportsInDirectory(path.join(process.cwd(), "dist"));
    await writeReactServerClientEntry(path.join(process.cwd(), "dist"));
    // `farm build` in a watched package bundles its server with Nitro, as it does without this.
    const watching = process.argv.includes("--watch");
    if (!watching) bundledPackages.set("node-adapter", await buildNodeAdapter(process.cwd()));
    await writeThirdPartyLicenses(path.join(process.cwd(), "dist"), bundledPackages);
  },
} satisfies Options;

export default defineConfig(farmPackageBuildOptions);
