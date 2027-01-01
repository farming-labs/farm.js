import type { RequestListener } from "node:http";
import { appFactory, MiniError, record, type FarmRenderer, type MiniRenderer } from "./app.js";
import { readPart } from "./markdown.js";
import { createMcp } from "./mcp.js";
import { loadNodeWriter } from "./node-writer.js";
import { CACHE_CONTROL, encode, matches, prefersMarkdown, publicFile } from "./response.js";
import {
  createSite,
  GENERATED,
  isPublicPath,
  type PublicPage,
  type Site,
  type SiteOptions,
} from "./site.js";

export { defineConfig, escapeHtml, MiniError } from "./app.js";
export type {
  FarmApp,
  FarmConfig,
  FarmRenderer,
  Metadata,
  MiniRenderer,
  RouteModule,
} from "./app.js";
export type { PublicPage, SiteOptions } from "./site.js";

export const createApp = appFactory(loadNodeWriter);

export type HandlerOptions<T = unknown> = SiteOptions<T> & {
  /** Paths that moved for good, each with the path this handler serves instead. */
  redirects?: Readonly<Record<string, string>>;
  /** Serve a read-only MCP server at /mcp for pages with Markdown. Defaults to true. */
  mcp?: boolean;
};

export interface PublicHandler<T = string> extends RequestListener {
  /** Refresh one registered HTML path. A successful replacement becomes its new page module. */
  revalidatePath(path: string, page?: PublicPage<T>): Promise<void>;
}

function readRedirects(redirects: unknown, { find }: Site) {
  if (!record(redirects)) {
    throw new MiniError("INVALID_OPTIONS", "Pass `redirects` as an object keyed by the old path.");
  }
  for (const [from, to] of Object.entries(redirects)) {
    if (!isPublicPath(from) || find(from) || typeof to !== "string" || !find(to)) {
      throw new MiniError(
        "INVALID_OPTIONS",
        `Point \`redirects\` from an unused path to a served path. Check ${JSON.stringify(from)}.`,
      );
    }
  }
  return new Map<string, string>(Object.entries(redirects));
}

/** Prepare public pages for node:http. Refresh a path from trusted server code. */
export function createHandler(
  options: HandlerOptions & { renderer?: never },
): Promise<PublicHandler>;
export function createHandler<T>(options: HandlerOptions<T>): Promise<PublicHandler<T>>;
export async function createHandler(options: HandlerOptions): Promise<PublicHandler<unknown>> {
  const { redirects = {}, mcp = true, ...siteOptions } = options ?? {};
  if (typeof mcp !== "boolean") {
    throw new MiniError("INVALID_OPTIONS", "Set `mcp` to true or false.");
  }
  const site = await createSite(siteOptions as SiteOptions, mcp);
  const { find, missing, readable, revalidatePath } = site;
  const moved = readRedirects(redirects, site);
  const answerMcp = createMcp(site);

  const handler: RequestListener = (req, res) => {
    const { method, headers } = req;
    const target = req.url ?? "";
    const query = target.indexOf("?");
    const path = query === -1 ? target : target.slice(0, query);
    if (mcp && path === "/mcp" && readable().length) {
      answerMcp(req, res).catch(() => res.destroy());
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const entry = find(path);
    if (!entry) {
      const bare = path.endsWith("/") ? path.slice(0, -1) : "";
      const location = moved.get(path) ?? (find(bare) ? bare : undefined);
      if (location) {
        const search = query === -1 ? "" : target.slice(query);
        res.writeHead(301, { Location: location + search, "Cache-Control": CACHE_CONTROL }).end();
        return;
      }
    }
    const { file, alternate } = entry ?? missing;
    const markdown =
      alternate && (prefersMarkdown(headers.accept) || (!entry && path.endsWith(".md")));
    const whole = markdown ? alternate : file;
    const part =
      query === -1 || !whole.markdown ? undefined : readPart(whole.markdown, target.slice(query));
    const selected = part
      ? publicFile(part.text, "text/markdown", { Vary: "Accept", Link: String(whole.headers.Link) })
      : encode(whole, headers["accept-encoding"]);
    const status = entry ? (part?.status ?? 200) : 404;
    const condition = headers["if-none-match"];
    if (status === 200 && condition && matches(condition, selected.tag)) {
      res.writeHead(304, selected.headers).end();
      return;
    }
    res.writeHead(status, selected.headers).end(method === "HEAD" ? undefined : selected.body);
  };
  return Object.assign(handler, { revalidatePath });
}

/**
 * Render the same public files for a static host, keyed by file name. Write them wherever the
 * host looks. It needs its own redirects, and nothing there can answer MCP or negotiate Markdown.
 */
export async function renderFiles<T>(options: SiteOptions<T>): Promise<Map<string, Buffer>> {
  const site = await createSite(options as SiteOptions, false);
  const files = new Map<string, Buffer>();
  function add(name: string, body: Buffer) {
    if (files.has(name)) {
      throw new MiniError("INVALID_INPUT", `Two pages would be written to ${name}. Rename one.`);
    }
    files.set(name, body);
  }
  for (const path of [...site.paths(), ...GENERATED]) {
    const body = site.find(path)?.file.body;
    if (!body) continue;
    if (GENERATED.includes(path) || /\.(?:html|md)$/.test(path)) add(path.slice(1), body);
    else add((path.slice(1) || "index") + ".html", body);
  }
  if (options.notFound) add("404.html", site.missing.file.body);
  return files;
}
