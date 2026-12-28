/**
 * `@farm.js/core/plugin`. Plugins import this entry for `definePlugin`, and an app's production
 * server loads the plugins. So it must not load the Vite plugin, which brings the dev pipeline,
 * the docs runtime, and Vite itself, unless something calls it.
 */
import { createRequire } from "node:module";
import type { farmPlugin as FarmPlugin } from "./vite";

export * from "./plugin";

/** Farm.js's Vite plugin, which `@farm.js/core/vite` exports as well. */
export const farmPlugin: typeof FarmPlugin = (...args) => {
  // The file next to this one in `dist`, in the same format, so state isn't split over two copies.
  const [from, file] =
    typeof __filename === "string" ? [__filename, "./vite.cjs"] : [import.meta.url, "./vite.mjs"];
  return (createRequire(from)(file) as { farmPlugin: typeof FarmPlugin }).farmPlugin(...args);
};
