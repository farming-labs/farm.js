import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    dev: "src/dev.ts",
    start: "src/start.ts",
    build: "src/build.ts",
    desktop: "src/desktop.ts",
    mobile: "src/mobile.ts",
    "add-integration": "src/add-integration.ts",
    telemetry: "src/telemetry.ts",
    "ui-registry": "src/ui-registry.ts",
    mcp: "src/mcp.ts",
  },
  format: ["cjs", "esm"],
  // DTS generation is disabled here due a rolldown dts runtime-symbol failure.
  // This package currently does not publish a `types` entry.
  dts: false,
  clean: true,
  external: ["@farm.js/core", "@farm.js/tunnel", "commander", "croner"],
  splitting: false,
  sourcemap: true,
});
