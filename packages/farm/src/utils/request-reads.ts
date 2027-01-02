const MIDDLEWARE_READS = [
  "getFromMiddleware",
  "getMiddlewareContext",
  "getMiddlewareData",
  "getMiddlewareValue",
  "hasMiddlewareData",
  "unwrapMiddleware",
];
const HEADER_READS = ["cookies", "getCspNonce", "headers"];
const THEME_READS = ["getTheme", "getThemeSnapshot"];

/**
 * The functions of Farm.js that need the request, by entry. Only the server has one: a module that
 * imports them does not load in the browser, or reads nothing there. That includes the helpers that
 * take `props.middleware`, which the browser's Farm.js does not export. `@farm.js/core/i18n/server`
 * is not here, since the browser gets a version that reads the page's own locale.
 */
const REQUEST_READS: ReadonlyMap<string, readonly string[]> = new Map([
  ["@farm.js/core", ["after", "getCurrentRequest", ...HEADER_READS, ...MIDDLEWARE_READS]],
  ["@farm.js/core/after", ["after"]],
  ["@farm.js/core/headers", HEADER_READS],
  ["@farm.js/core/middleware", MIDDLEWARE_READS],
  ["@farm.js/core/request", ["getCurrentRequest"]],
  ["@farm.js/core/server", ["after", "getCurrentRequest", ...THEME_READS]],
  ["@farm.js/core/theme/server", THEME_READS],
]);

/** Whether `name`, imported from `specifier`, is one of them. */
export function isFarmRequestRead(specifier: string, name: string): boolean {
  return REQUEST_READS.get(specifier)?.includes(name) ?? false;
}
