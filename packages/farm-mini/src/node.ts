import { hash } from "node:crypto";
import type { RequestListener } from "node:http";
import {
  appFactory,
  createDocumentRenderer,
  escapeText,
  MiniError,
  record,
  text,
  type FarmConfig,
  type FarmRenderer,
  type Metadata,
  type MiniRenderer,
  type RouteModule,
} from "./app.js";
import { loadNodeWriter, utf8 } from "./node-writer.js";

export { defineConfig, escapeHtml, MiniError } from "./app.js";
export type {
  FarmApp,
  FarmConfig,
  FarmRenderer,
  Metadata,
  MiniRenderer,
  RouteModule,
} from "./app.js";

export const createApp = appFactory(loadNodeWriter);

interface PublicMetadata extends Metadata {
  robots?: { index: boolean };
}

export type PublicPage<T = string> = RouteModule<T, Record<string, never>, PublicMetadata> & {
  /** Authored, public Markdown. Defaults to the page path plus .md, or /index.md for /. */
  markdown?: string | { path: string; content: string };
};

export type HandlerOptions<T = unknown> = Omit<FarmConfig, "renderer"> & {
  /** A fixed HTTP(S) origin. Never derive this value from a request. */
  metadataBase: string;
  /** Serve an existing public index instead of generating one. */
  llmsTxt?: string;
} & (
    | { renderer?: never; pages: Readonly<Record<string, PublicPage>> }
    | {
        renderer: FarmRenderer | MiniRenderer<T>;
        pages: Readonly<Record<string, PublicPage<NoInfer<T>>>>;
      }
  );

function origin(value: string) {
  text(value, "metadataBase", "INVALID_OPTIONS");
  if (/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(value)) {
    const url = URL.parse(value);
    if (url && /^[a-z0-9.[\]:-]+$/i.test(url.hostname) && !/\p{Cc}/u.test(value)) return url.origin;
  }
  throw new MiniError(
    "INVALID_OPTIONS",
    "Set `metadataBase` to an HTTP(S) origin such as https://example.org.",
  );
}

function validatePath(path: string, markdown: boolean) {
  if (
    typeof path !== "string" ||
    !/^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/.test(path) ||
    /\/\.{1,2}(?:\/|$)/.test(path) ||
    ["/llms.txt", "/sitemap.xml", "/robots.txt"].includes(path) ||
    path.endsWith(".md") !== markdown
  ) {
    throw new MiniError(
      "INVALID_INPUT",
      markdown
        ? "Provide a local `markdown.path` such as /docs/guide.md."
        : "Provide an unreserved public page path such as /docs/guide without a query, fragment or trailing slash.",
    );
  }
}

function markdownLabel(value: string) {
  return value.replace(/\s+/g, " ").replace(/[\\[\]()<>*_~`]/g, "\\$&");
}

// Match an explicit Markdown preference. A browser wildcard alone means HTML.
function prefersMarkdown(accept?: string) {
  if (accept === "text/markdown") return true;
  if (!accept || accept === "text/html" || !/text\/markdown/i.test(accept)) return false;
  let markdown = 0;
  let html = -1;
  let text = -1;
  let any = 0;
  for (const range of accept.toLowerCase().split(",")) {
    const [type, ...params] = range.split(";").map((part) => part.trim());
    const weight = params.find((part) => part.startsWith("q="))?.slice(2);
    const q =
      weight === undefined
        ? 1
        : /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(weight)
          ? Number(weight)
          : 0;
    if (type === "text/markdown") markdown = Math.max(markdown, q);
    if (type === "text/html") html = Math.max(html, q);
    if (type === "text/*") text = Math.max(text, q);
    if (type === "*/*") any = Math.max(any, q);
  }
  return markdown > 0 && markdown >= (html >= 0 ? html : text >= 0 ? text : any);
}

function response(content: string | Buffer, mime: string, link?: string, vary = false) {
  const body = typeof content === "string" ? utf8(content) : content;
  const tag = '"' + hash("sha256", body, "base64url") + '"';
  const headers = {
    "Content-Type": mime + "; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "public, max-age=0, must-revalidate",
    "X-Content-Type-Options": "nosniff",
    ETag: tag,
    ...(link && { Link: link }),
    ...(vary && { Vary: "Accept" }),
  };
  return { body, headers, tag };
}

type File = ReturnType<typeof response>;

export interface PublicHandler<T = string> extends RequestListener {
  /** Refresh one registered HTML path. A successful replacement becomes its new page module. */
  revalidatePath(path: string, page?: PublicPage<T>): Promise<void>;
}

function matches(value: string, tag: string) {
  return value === "*" || value.split(",").some((item) => item.trim().replace(/^W\//, "") === tag);
}

/** Prepare public pages for node:http. Refresh a path from trusted server code. */
export function createHandler(
  options: HandlerOptions & { renderer?: never },
): Promise<PublicHandler>;
export function createHandler<T>(options: HandlerOptions<T>): Promise<PublicHandler<T>>;
export async function createHandler(options: HandlerOptions): Promise<PublicHandler<unknown>> {
  if (!record(options) || !record(options.pages) || !Object.keys(options.pages).length) {
    throw new MiniError("INVALID_OPTIONS", "Pass a nonempty `pages` object keyed by public path.");
  }
  const { metadataBase, pages, llmsTxt, ...config } = options;
  const base = origin(metadataBase);
  const render = createDocumentRenderer<unknown, Buffer<ArrayBuffer>>(config, loadNodeWriter, true);
  const files = new Map<string, { file: File; alternate?: File | undefined }>();
  type Snapshot = Awaited<ReturnType<typeof prepare>>;
  const routes = new Map<
    string,
    {
      page: PublicPage<unknown>;
      snapshot: Snapshot;
      pending?: Promise<void>;
    }
  >();

  async function prepare(path: string, page: PublicPage<unknown>) {
    const url = base + path;
    let alternate: File | undefined;
    let markdownPath: string | undefined;
    let location: string | undefined;
    let label: string | undefined;
    let link: string | undefined;
    const document = await render(page, {}, (title, description, { robots }: PublicMetadata) => {
      if (robots !== undefined && (!record(robots) || typeof robots.index !== "boolean")) {
        throw new MiniError("INVALID_INPUT", "Set `metadata.robots.index` to true or false.");
      }
      if (robots?.index === false) return '<meta name="robots" content="noindex">';
      const escapedUrl = escapeText(url);
      let head = '<link rel="canonical" href="' + escapedUrl + '">';
      let target = url;
      const { markdown } = page;
      if (markdown !== undefined) {
        const source =
          typeof markdown === "string"
            ? { path: path === "/" ? "/index.md" : path + ".md", content: markdown }
            : markdown;
        markdownPath = source?.path;
        validatePath(markdownPath, true);
        target = base + markdownPath;
        link = "<" + target + '>; rel="alternate"; type="text/markdown"';
        head += '<link rel="alternate" type="text/markdown" href="' + escapeText(target) + '">';
        alternate = response(
          text(source.content, "markdown.content"),
          "text/markdown",
          "<" + url + '>; rel="canonical"',
          true,
        );
      }
      location = "<url><loc>" + escapedUrl + "</loc></url>";
      if (llmsTxt === undefined) {
        const summary = description ? ": " + markdownLabel(description) : "";
        label = `- [${markdownLabel(title)}](${target})${summary}`;
      }
      const schema = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "WebPage",
        name: title,
        description,
        url,
        inLanguage: config.lang ?? "en",
      }).replaceAll("<", "\\u003c");
      return head + '<script type="application/ld+json">' + schema + "</script>";
    });
    const file = response(document, "text/html", link, !!alternate);
    return { file, alternate, markdownPath, location, label };
  }

  function updateIndexes(change?: { previous: Snapshot; next: Snapshot }) {
    const urls: string[] | undefined =
      !change || change.previous.location !== change.next.location ? [] : undefined;
    const links =
      llmsTxt === undefined && (!change || change.previous.label !== change.next.label)
        ? ["# " + new URL(base).hostname, "", "## Pages", ""]
        : undefined;
    if (!urls && !links) return;
    for (const { snapshot } of routes.values()) {
      const entry = snapshot === change?.previous ? change.next : snapshot;
      if (entry.location) urls?.push(entry.location);
      if (entry.label) links?.push(entry.label);
    }
    const sitemap =
      urls &&
      response(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
          urls.join("\n") +
          "\n</urlset>\n",
        "application/xml",
      );
    const index = links && response(links.join("\n") + "\n", "text/plain");
    if (sitemap) files.set("/sitemap.xml", { file: sitemap });
    if (index) files.set("/llms.txt", { file: index });
  }

  function publish(path: string, next: Snapshot, previous?: Snapshot) {
    // Another page can claim the same alternate while the renderer is awaiting data.
    const oldPath = previous?.markdownPath;
    if (next.markdownPath && next.markdownPath !== oldPath && files.has(next.markdownPath)) {
      throw new MiniError("INVALID_INPUT", "Choose a unique Markdown path for " + path + ".");
    }
    if (previous) updateIndexes({ previous, next });
    if (oldPath && oldPath !== next.markdownPath) files.delete(oldPath);
    if (next.markdownPath && next.alternate) files.set(next.markdownPath, { file: next.alternate });
    files.set(path, next);
  }

  if (llmsTxt !== undefined) {
    files.set("/llms.txt", {
      file: response(text(llmsTxt, "llmsTxt", "INVALID_OPTIONS"), "text/plain"),
    });
  }
  for (const [path, page] of Object.entries(pages)) {
    validatePath(path, false);
    const snapshot = await prepare(path, page);
    publish(path, snapshot);
    routes.set(path, { page, snapshot });
  }
  updateIndexes();

  async function revalidatePath(path: string, replacement?: PublicPage<unknown>) {
    const route = routes.get(path);
    if (!route) {
      throw new MiniError(
        "INVALID_INPUT",
        "Pass a registered HTML path from `pages` to `revalidatePath`.",
      );
    }
    const refresh = async () => {
      const page = replacement === undefined ? route.page : replacement;
      const next = await prepare(path, page);
      publish(path, next, route.snapshot);
      route.snapshot = next;
      route.page = page;
    };
    // Each caller sees its own error. A failed edit must not block the next one.
    const pending = (route.pending ?? Promise.resolve()).then(refresh, refresh);
    route.pending = pending;
    try {
      await pending;
    } finally {
      if (route.pending === pending) delete route.pending;
    }
  }

  const handler: RequestListener = (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const target = req.url ?? "";
    const query = target.indexOf("?");
    const entry = files.get(query === -1 ? target : target.slice(0, query));
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    const file =
      entry.alternate && prefersMarkdown(req.headers.accept) ? entry.alternate : entry.file;
    const condition = req.headers["if-none-match"];
    if (condition && matches(condition, file.tag)) {
      res.writeHead(304, file.headers).end();
      return;
    }
    res.writeHead(200, file.headers).end(req.method === "HEAD" ? undefined : file.body);
  };
  return Object.assign(handler, { revalidatePath });
}
