import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * The server entries of `@farm.js/core` that load no React, or load it only to render a file of
 * their own. `farm dev` leaves them to Node, as it does in an app without React Server Components.
 *
 * @vitejs/plugin-rsc has Vite load every package that depends on React, so React resolves to its
 * `react-server` build. These entries don't need that, and were most of the modules that the first
 * page of an app waited for. Every server environment gets the same instance of them, too.
 *
 * Left out: the entries that share React state or a client cache with browser code.
 */
export const FARM_CORE_NATIVE_IMPORTS: readonly string[] = [
  "after",
  "agent-runtime",
  "api",
  "api/node",
  "api/route-manager",
  "api/runtime",
  "cache",
  "cron",
  "deployment",
  "env",
  "environment",
  "headers",
  "i18n/server",
  "image/server",
  "image/sharp",
  "instrumentation",
  "integrations",
  "integrations/orm",
  "internal/app-markdown-runtime",
  "internal/compression-runtime",
  "internal/metadata-image-runtime",
  "internal/production-runtime",
  "markdown",
  "middleware",
  "observability",
  "plugin",
  "plugin/server",
  "query/server",
  "request",
  "routes",
  "schema",
  "server-action-security",
  "server-fn",
  "server-query",
  "storage",
  "theme/server",
  "workflows",
].map((subpath) => `@farm.js/core/${subpath}`);

/** Whether Node, asked from the app's root, finds the `@farm.js/core` that this plugin runs with. */
export function appResolvesFarmCore(root: string, corePath: string): boolean {
  try {
    const entry = createRequire(path.join(root, "package.json")).resolve("@farm.js/core");
    return realpathSync(path.join(path.dirname(entry), "..")) === realpathSync(corePath);
  } catch {
    return false;
  }
}
