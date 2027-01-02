import { appFactory, type FarmRenderer, type MiniRenderer } from "./app.js";
import type { HandlerOptions, PublicHandler } from "./handler.js";
import { loadNodeWriter } from "./node-writer.js";
import type { SiteOptions } from "./site.js";

export { defineConfig, escapeHtml, MiniError } from "./app.js";
export type {
  FarmApp,
  FarmConfig,
  FarmRenderer,
  Metadata,
  MiniRenderer,
  RouteModule,
  SiteMetadata,
} from "./app.js";
export type { HandlerOptions, PublicHandler } from "./handler.js";
export type { PageProps, PublicPage, SiteOptions } from "./site.js";

export const createApp = appFactory(loadNodeWriter);

// Load this on first use. A host that only calls createApp never needs it.
const publicDocs = () => import("./handler.js");

/** Prepare public pages for node:http. Refresh a path from trusted server code. */
export function createHandler<const Paths extends string>(
  options: HandlerOptions<unknown, Paths> & { renderer?: never },
): Promise<PublicHandler>;
export function createHandler<T, const Paths extends string = string>(
  options: HandlerOptions<T, Paths> & { renderer: FarmRenderer | MiniRenderer<T> },
): Promise<PublicHandler<T>>;
export async function createHandler(options: HandlerOptions): Promise<PublicHandler<unknown>> {
  return (await publicDocs()).createHandler(options);
}

/**
 * Render the same public files for a static host, keyed by file name. Write them wherever the
 * host looks. It needs its own redirects, and nothing there can answer MCP or negotiate Markdown.
 */
export async function renderFiles<T, const Paths extends string = string>(
  options: SiteOptions<T, Paths>,
): Promise<Map<string, Buffer>> {
  return (await publicDocs()).renderFiles(options as SiteOptions);
}
