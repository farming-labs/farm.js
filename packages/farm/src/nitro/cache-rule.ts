import { existsSync } from "node:fs";
import path from "node:path";

/** The module Nitro's compiled route rules import their `cache` handler from. */
export const NITRO_CACHE_RULE_ID = "#nitro/runtime/route-rule-handlers";

/** Nitro's own `cache` rule handler, in the installed package. */
export function resolveNitroCacheRule(nitroRuntimeEntry: string): string {
  const handlers = path.join(
    path.dirname(nitroRuntimeEntry),
    "internal",
    "route-rule-handlers.mjs",
  );
  if (!existsSync(handlers)) {
    throw new Error(
      `[Farm.js] Could not find Nitro's cache rule at ${handlers}. A swr or cache route rule ` +
        "needs it to leave guarded paths out; reinstall dependencies or report the installed " +
        "Nitro version.",
    );
  }
  return handlers.split(path.sep).join("/");
}

/**
 * Generate the `cache` rule handler a build uses in place of Nitro's: the same handler, except
 * that a request a guard meets passes it by (see `guardFarmCacheRule` in the Nitro entry).
 */
export function createFarmCacheRule(options: {
  nitroCacheRule: string;
  nitroEntryFile: string;
}): string {
  return `
import { cache as nitroCache } from ${JSON.stringify(options.nitroCacheRule)};
import { guardFarmCacheRule } from ${JSON.stringify(`./${options.nitroEntryFile}`)};

export const cache = {
  ...nitroCache,
  handler: (rule) => guardFarmCacheRule(nitroCache.handler(rule)),
};
`.trim();
}
