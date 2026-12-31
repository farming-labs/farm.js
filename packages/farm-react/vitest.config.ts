import path from "node:path";
import { defineConfig } from "vitest/config";
import { KeyedArraySequencer } from "./vitest.sequencer";

export default defineConfig({
  root: path.resolve(__dirname),
  css: {
    postcss: {
      plugins: [],
    },
  },
  resolve: {
    // @farm.js/core's store hooks import React from its own package. Resolve React from this
    // package so the workspace core and the renderer under test share one React instance.
    dedupe: ["react", "react-dom"],
  },
  test: {
    environment: "jsdom",
    globals: true,
    ...(process.env.GITHUB_ACTIONS === "true" ? { maxWorkers: "100%" } : {}),
    sequence: { sequencer: KeyedArraySequencer },
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
