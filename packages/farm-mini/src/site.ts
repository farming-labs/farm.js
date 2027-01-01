import {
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
import { linkText, oneLine, withoutFrontMatter, type Markdown } from "./markdown.js";
import { describeMcp, MCP_DESCRIPTION } from "./mcp.js";
import { loadNodeWriter } from "./node-writer.js";
import { publicFile, type PublicFile } from "./response.js";

export interface PublicMetadata extends Metadata {
  robots?: { index: boolean };
  /** When the content last changed, as a Date or an ISO 8601 date. Mini never guesses it. */
  lastModified?: string | Date;
}

export type PublicPage<T = string> = RouteModule<T, Record<string, never>, PublicMetadata> & {
  /** Authored, public Markdown. Defaults to the page path plus .md, or /index.md for /. */
  markdown?: string | { path: string; content: string };
};

export type SiteOptions<T = unknown> = Omit<FarmConfig, "renderer"> & {
  /** A fixed HTTP(S) origin. Never derive this value from a request. */
  metadataBase: string;
  /** Names the site in llms.txt, Open Graph, structured data and MCP. */
  metadata?: Metadata;
  /** Serve an existing public index instead of generating one. */
  llmsTxt?: string;
  /** Replace the generated rules. They allow every crawler and link the sitemap. */
  robotsTxt?: string;
} & (
    | { renderer?: never; pages: Readonly<Record<string, PublicPage>>; notFound?: PublicPage }
    | {
        renderer: FarmRenderer | MiniRenderer<T>;
        pages: Readonly<Record<string, PublicPage<NoInfer<T>>>>;
        /** The body of every 404. It is never indexed. */
        notFound?: PublicPage<NoInfer<T>>;
      }
  );

/** A page that search engines and agents may list. */
export interface Listing {
  path: string;
  url: string;
  title: string;
  description: string | undefined;
  lastModified: string | undefined;
  markdown: Markdown | undefined;
}

export type ReadableListing = Listing & { markdown: Markdown };

interface Entry {
  file: PublicFile;
  alternate?: PublicFile | undefined;
}

interface Snapshot extends Entry {
  listing?: Listing | undefined;
}

export interface Site {
  base: string;
  name: string;
  /** The served pages and Markdown files. */
  paths(): Iterable<string>;
  find(path: string): Entry | undefined;
  missing: Entry;
  readable(): ReadableListing[];
  revalidatePath(path: string, page?: PublicPage<unknown>): Promise<void>;
}

const NOINDEX = '<meta name="robots" content="noindex">';
const DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export const GENERATED = ["/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt"];
const MCP_PATHS = [
  "/mcp",
  "/mcp/server-card",
  "/.well-known/ai-catalog.json",
  "/.well-known/ard.json",
];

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

export function isPublicPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/.test(path) &&
    !/\/\.{1,2}(?:\/|$)/.test(path)
  );
}

function readMarkdown(path: string, base: string, source: PublicPage["markdown"]) {
  if (source === undefined) return;
  const { path: target, content } =
    typeof source === "string"
      ? { path: path === "/" ? "/index.md" : path + ".md", content: source }
      : (source ?? {});
  if (!isPublicPath(target) || !target.endsWith(".md")) {
    throw new MiniError("INVALID_INPUT", "Provide a local `markdown.path` such as /docs/guide.md.");
  }
  return { path: target, url: base + target, content: text(content, "markdown.content") };
}

function readDate(value: unknown) {
  if (value === undefined) return;
  if (typeof value === "string" && DATE.test(value) && !Number.isNaN(Date.parse(value))) {
    // Date.parse rolls 2026-02-31 over to March instead of refusing it.
    const day = new Date(value.slice(0, 10)).getUTCDate();
    if (day === Number(value.slice(8, 10))) return value;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  throw new MiniError(
    "INVALID_INPUT",
    "Set `metadata.lastModified` to a Date or an ISO 8601 date such as 2026-12-31.",
  );
}

/** Render every page and derive the files that search engines and agents look for. */
export async function createSite(options: SiteOptions, mcp: boolean): Promise<Site> {
  if (!record(options) || !record(options.pages) || !Object.keys(options.pages).length) {
    throw new MiniError("INVALID_OPTIONS", "Pass a nonempty `pages` object keyed by public path.");
  }
  const { metadataBase, metadata, pages, notFound, llmsTxt, robotsTxt, ...config } = options;
  const base = origin(metadataBase);
  if (metadata !== undefined) {
    text(metadata?.title, "metadata.title", "INVALID_OPTIONS");
    if (metadata.description !== undefined)
      text(metadata.description, "metadata.description", "INVALID_OPTIONS");
  }
  if (llmsTxt !== undefined) text(llmsTxt, "llmsTxt", "INVALID_OPTIONS");
  if (robotsTxt !== undefined) text(robotsTxt, "robotsTxt", "INVALID_OPTIONS");
  const render = createDocumentRenderer<unknown, Buffer<ArrayBuffer>>(config, loadNodeWriter, true);
  const { lang = "en", shell = "" } = config;
  const name = metadata?.title ?? new URL(base).hostname;
  const heading = ["# " + oneLine(name)];
  if (metadata?.description) heading.push("> " + oneLine(metadata.description));
  const reserved = new Set(mcp ? [...GENERATED, ...MCP_PATHS] : GENERATED);

  // A tag the shell already names belongs to the app. A second one would compete with it.
  const openGraph = ["type", "site_name", "title", "description", "url"].filter(
    (property) => !shell.includes("og:" + property),
  );

  function head({ url, title, description, lastModified, markdown }: Listing) {
    const values: Record<string, string | undefined> = {
      type: "website",
      site_name: metadata?.title,
      title,
      description,
      url,
    };
    let html = '<link rel="canonical" href="' + escapeText(url) + '">';
    for (const property of openGraph) {
      const value = values[property];
      if (value) html += `<meta property="og:${property}" content="${escapeText(value)}">`;
    }
    if (markdown) {
      html += '<link rel="alternate" type="text/markdown" href="' + escapeText(markdown.url) + '">';
    }
    const schema = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: title,
      description,
      url,
      inLanguage: lang,
      dateModified: lastModified,
      isPartOf: metadata && {
        "@type": "WebSite",
        name: metadata.title,
        description: metadata.description,
        url: base + "/",
      },
    }).replaceAll("<", "\\u003c");
    return html + '<script type="application/ld+json">' + schema + "</script>";
  }

  async function prepare(path: string, page: PublicPage<unknown>): Promise<Snapshot> {
    let listing: Listing | undefined;
    const document = await render(page, {}, (title, description, meta: PublicMetadata) => {
      const { robots } = meta;
      if (robots !== undefined && (!record(robots) || typeof robots.index !== "boolean")) {
        throw new MiniError("INVALID_INPUT", "Set `metadata.robots.index` to true or false.");
      }
      if (robots?.index === false) return NOINDEX;
      listing = {
        path,
        url: base + path,
        title,
        description,
        lastModified: readDate(meta.lastModified),
        markdown: readMarkdown(path, base, page.markdown),
      };
      return head(listing);
    });
    const markdown = listing?.markdown;
    if (!markdown) return { listing, file: publicFile(document, "text/html") };
    return {
      listing,
      file: publicFile(document, "text/html", {
        Vary: "Accept",
        Link: `<${markdown.url}>; rel="alternate"; type="text/markdown"`,
      }),
      alternate: {
        ...publicFile(markdown.content, "text/markdown", {
          Vary: "Accept",
          Link: `<${base + path}>; rel="canonical"`,
        }),
        markdown,
      },
    };
  }

  const files = new Map<string, Entry>();
  const routes = new Map<string, { page: PublicPage<unknown>; snapshot: Snapshot }>();
  const listings = () => [...routes.values()].flatMap(({ snapshot }) => snapshot.listing ?? []);
  const readable = () => listings().filter((page): page is ReadableListing => !!page.markdown);

  const generated: Record<string, () => PublicFile | undefined> = {
    "/robots.txt": () =>
      publicFile(
        robotsTxt ?? `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`,
        "text/plain",
      ),
    "/sitemap.xml"() {
      const urls = listings().map(({ url, lastModified }) => {
        const date = lastModified ? `<lastmod>${lastModified}</lastmod>` : "";
        return `<url><loc>${escapeText(url)}</loc>${date}</url>`;
      });
      return publicFile(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
          urls.join("\n") +
          "\n</urlset>\n",
        "application/xml",
      );
    },
    "/llms.txt"() {
      if (llmsTxt !== undefined) return publicFile(llmsTxt, "text/plain");
      const links = listings().map(({ title, description, url, markdown }) => {
        const summary = description ? ": " + linkText(description) : "";
        return `- [${linkText(title)}](${markdown?.url ?? url})${summary}`;
      });
      const blocks = [...heading, "## Pages", links.join("\n")];
      if (mcp && readable().length) {
        blocks.push("## MCP", `- [${linkText(name)}](${base}/mcp): ${MCP_DESCRIPTION}`);
      }
      return publicFile(blocks.join("\n\n") + "\n", "text/plain");
    },
    "/llms-full.txt"() {
      const blocks = readable().map(({ title, description, markdown }) => {
        const block = ["## " + oneLine(title), "URL: " + markdown.url];
        if (description) block.push(oneLine(description));
        // The --- lines around front matter would read as a page separator.
        block.push(withoutFrontMatter(markdown.content).trim());
        return block.join("\n\n");
      });
      if (!blocks.length) return;
      return publicFile([...heading, blocks.join("\n\n---\n\n")].join("\n\n") + "\n", "text/plain");
    },
  };
  if (mcp) {
    for (const [path, create] of Object.entries(describeMcp(base, name))) {
      generated[path] = () => (readable().length ? create() : undefined);
    }
  }

  function find(path: string) {
    const ready = files.get(path);
    if (ready || !Object.hasOwn(generated, path)) return ready;
    const file = generated[path]!();
    if (!file) return;
    const entry = { file };
    files.set(path, entry);
    return entry;
  }

  function publish(path: string, page: PublicPage<unknown>, snapshot: Snapshot) {
    const previous = routes.get(path)?.snapshot.listing?.markdown?.path;
    const next = snapshot.listing?.markdown?.path;
    // Another page can claim the same alternate while the renderer is awaiting data.
    if (next && next !== previous && files.has(next)) {
      throw new MiniError("INVALID_INPUT", "Choose a unique Markdown path for " + path + ".");
    }
    if (previous && previous !== next) files.delete(previous);
    if (next) files.set(next, { file: snapshot.alternate! });
    files.set(path, snapshot);
    routes.set(path, { page, snapshot });
    // The generated files are written again when somebody asks for them.
    for (const name of Object.keys(generated)) files.delete(name);
  }

  for (const [path, page] of Object.entries(pages)) {
    if (!isPublicPath(path) || path.endsWith(".md") || reserved.has(path)) {
      throw new MiniError(
        "INVALID_INPUT",
        "Provide an unreserved public page path such as /docs/guide without a query, fragment or trailing slash.",
      );
    }
    publish(path, page, await prepare(path, page));
  }

  const pending = new Map<string, Promise<void>>();
  return {
    base,
    name,
    find,
    readable,
    paths: () => [...files.keys()],
    missing: {
      file:
        notFound === undefined
          ? publicFile("Page not found.\n", "text/plain", { Vary: "Accept" })
          : publicFile(await render(notFound, {}, () => NOINDEX), "text/html", { Vary: "Accept" }),
      alternate: publicFile(
        `# Page not found\n\nFind every page in [llms.txt](${base}/llms.txt).\n`,
        "text/markdown",
        { Vary: "Accept" },
      ),
    },
    async revalidatePath(path, replacement) {
      const route = routes.get(path);
      if (!route) {
        throw new MiniError(
          "INVALID_INPUT",
          "Pass a registered HTML path from `pages` to `revalidatePath`.",
        );
      }
      const refresh = async () => {
        const page = replacement === undefined ? routes.get(path)!.page : replacement;
        publish(path, page, await prepare(path, page));
      };
      // Each caller sees its own error. A failed edit must not block the next one.
      const update = (pending.get(path) ?? Promise.resolve()).then(refresh, refresh);
      pending.set(path, update);
      try {
        await update;
      } finally {
        if (pending.get(path) === update) pending.delete(path);
      }
    },
  };
}
