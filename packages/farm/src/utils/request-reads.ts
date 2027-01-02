const MIDDLEWARE_READS = [
  "getFromMiddleware",
  "getMiddlewareContext",
  "getMiddlewareData",
  "getMiddlewareValue",
  "hasMiddlewareData",
];
const HEADER_READS = ["cookies", "getCspNonce", "headers"];
const THEME_READS = ["getTheme", "getThemeSnapshot"];

/**
 * The functions of Farm.js that need the request, by entry. Only the server has one: a module that
 * imports them does not load in the browser, or reads nothing there. `@farm.js/core/i18n/server` is
 * not here, since the browser gets a version that reads the page's own locale.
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

/** Whether a module with these imports (names by specifier) needs the request when it renders. */
export function importsFarmRequestReads(
  imports: ReadonlyMap<string, ReadonlySet<string> | null>,
): boolean {
  for (const [entry, names] of REQUEST_READS) {
    const imported = imports.get(entry);
    if (imported && names.some((name) => imported.has(name))) return true;
  }
  return false;
}
