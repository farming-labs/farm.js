import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  css: {
    postcss: {
      plugins: [],
    },
  },
  resolve: {
    alias: {
      // The plugin's inline client hooks dynamically import the published
      // subpath; resolve it to source so the hooks run without a build,
      // the way @farm.js/prefetch aliases its client entry in tests.
      "@farm.js/sentry/client": fileURLToPath(new URL("./src/client.ts", import.meta.url)),
      "@farm.js/core/client-plugin-build": fileURLToPath(
        new URL("../farm/src/client-plugin-build.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
