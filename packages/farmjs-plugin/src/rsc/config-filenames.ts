/**
 * The Farm.js config file names, in the order `@farm.js/core` picks them. The plugin keeps its
 * own copy instead of importing `FARM_CONFIG_FILENAMES` from core, because its peer range
 * accepts cores that do not export that value. A test keeps the two lists equal.
 */
export const FARM_CONFIG_FILENAMES = [
  "farm.config.ts",
  "farm.config.mts",
  "farm.config.js",
  "farm.config.mjs",
  "config.ts",
  "config.mts",
  "config.js",
  "config.mjs",
  "farm.config.tsx",
  "farm.config.cts",
  "farm.config.jsx",
  "farm.config.cjs",
  "config.tsx",
  "config.cts",
  "config.jsx",
  "config.cjs",
] as const;
