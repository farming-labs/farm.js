import {
  createDocumentRenderer,
  type FarmConfig,
  type FarmRenderer,
  type Metadata,
  type MiniRenderer,
  type RouteModule,
  type SiteMetadata,
} from "./app.js";
import type { createRoutes } from "./dynamic.js";
import { linkText, oneLine, withoutFrontMatter, type Markdown } from "./markdown.js";
import { describeMcp, MCP_DESCRIPTION } from "./mcp.js";
import {
  list,
  nest,
  readDate,
  readOrigin,
  readRobots,
  readTitle,
  type Placement,
} from "./metadata.js";
import { loadNodeWriter } from "./node-writer.js";
import { publicFile, type PublicFile } from "./response.js";
import { escapeText, MiniError, record, text } from "./text.js";

interface PublicMetadata extends Metadata {
  /** When the content last changed, as a Date or an ISO 8601 date. Mini never guesses it. */
  lastModified?: string | Date;
}

type Param<S> = S extends `[[...${infer Name}]]` | `[...${infer Name}]`
  ? Name
  : S extends `[${infer Name}]`
    ? Name
    : never;
type Names<Path> = Path extends `${infer First}/${infer Rest}`
  ? Param<First> | Names<Rest>
  : Param<Path>;

/** Decoded route parameters. Catch-alls join their segments with a slash. */
export type PageProps<Path extends string = string> = {
  params: Record<string extends Path ? string : Names<Path>, string>;
};

type StaticParams = readonly Record<string, string | readonly string[]>[];

export type PublicPage<T = string, Props extends object = Record<string, never>> = RouteModule<
  T,
  Props,
  PublicMetadata
> & {
  /** Authored, public Markdown. Defaults to the page path plus .md, or /index.md for /. */
  markdown?: string | { path: string; content: string };
  /** Render a literal path on each request and leave it out of static exports. */
  dynamic?: "force-dynamic";
  /** The public instances of a parameterized page to include in renderFiles. */
  generateStaticParams?: () => StaticParams | Promise<StaticParams>;
};
type SitePage<T> = PublicPage<T> | PublicPage<T, PageProps>;

/** The body of every 404. Mini never indexes it and answers Markdown requests itself. */
type NotFoundPage<T = string> = RouteModule<
  T,
  Record<string, never>,
  Metadata & { robots?: never; lastModified?: never }
> & { markdown?: never };

/** A public path map, or a directory of page modules relative to `root` or given as a file URL. */
type Pages<T, Paths extends string> =
  | string
  | URL
  | {
      readonly [Path in Paths]: string extends Path
        ? SitePage<T>
        : Path extends `${string}[${string}]${string}`
          ? PublicPage<T, PageProps<Path>>
          : PublicPage<T>;
    };

export type SiteOptions<T = unknown, Paths extends string = string> = Omit<
  FarmConfig,
  "metadata" | "renderer"
> & {
  /**
   * The site's metadata with its `url`. Every page's own goes over it. Its name and description
   * also open llms.txt, structured data and MCP.
   */
  metadata: SiteMetadata;
  /** Serve an existing public index instead of generating one. */
  llmsTxt?: string;
  /** Replace the generated rules. They allow every crawler and link the sitemap. */
  robotsTxt?: string;
} & (
    | { renderer?: never; pages: Pages<string, Paths>; notFound?: NotFoundPage }
    | {
        renderer: FarmRenderer | MiniRenderer<T>;
        pages: Pages<NoInfer<T>, Paths>;
        notFound?: NotFoundPage<NoInfer<T>>;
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

export interface Entry {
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
  match?: ((path: string) => (() => Promise<Entry | undefined>) | undefined) | undefined;
  missing: Entry;
  hasNotFound: boolean;
  readable(): ReadableListing[];
  revalidatePath(path: string, page?: PublicPage<unknown>): Promise<void>;
}

export const GENERATED = ["/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt"];
const MCP_PATHS = [
  "/mcp",
  "/mcp/server-card",
  "/.well-known/ai-catalog.json",
  "/.well-known/ard.json",
];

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
  if (typeof source !== "string" && (!isPublicPath(target) || !target.endsWith(".md"))) {
    throw new MiniError("INVALID_INPUT", "Provide a local `markdown.path` such as /docs/guide.md.");
  }
  return { path: target, url: base + target, content: text(content, "markdown.content") };
}

/** Whether a page asks crawlers to leave it out, by the same rule as @farm.js/core. */
function isHidden(robots: unknown) {
  return readRobots(robots)
    .split(",")
    .some((rule) => /^\s*(?:noindex|none)\s*$/i.test(rule));
}

/** A site has many pages, so an error about one says where to look. */
async function named<T>(source: string, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof MiniError)) throw error;
    throw new MiniError(error.code, `${error.message} Check ${source}.`, { cause: error });
  }
}

/** Prepare public snapshots and, for a running handler, register request-time pages. */
export async function createSite(
  options: SiteOptions,
  { mcp = false, exporting = false }: { mcp?: boolean; exporting?: boolean },
): Promise<Site> {
  const { pages: source, notFound: fallback, llmsTxt, robotsTxt, ...config } = options ?? {};
  const directory = typeof source === "string" || source instanceof URL;
  if (!directory && (!record(source) || !Object.keys(source).length)) {
    throw new MiniError(
      "INVALID_OPTIONS",
      "Pass a directory or a nonempty map of public paths as `pages`.",
    );
  }
  const { metadata, lang = "en" } = config;
  const base = readOrigin(metadata ?? {});
  if (llmsTxt !== undefined) text(llmsTxt, "llmsTxt", "INVALID_OPTIONS");
  if (robotsTxt !== undefined) text(robotsTxt, "robotsTxt", "INVALID_OPTIONS");
  const render = createDocumentRenderer<unknown, Buffer<ArrayBuffer>>(config, loadNodeWriter);
  const siteName = metadata.openGraph?.siteName ?? readTitle(metadata.title);
  const name = siteName ?? new URL(base).hostname;
  const heading = ["# " + oneLine(name)];
  if (metadata.description) heading.push("> " + oneLine(metadata.description));
  const reserved = new Set(mcp ? [...GENERATED, ...MCP_PATHS] : GENERATED);

  function checkPath(path: string) {
    if (!isPublicPath(path) || path.endsWith(".md") || reserved.has(path)) {
      throw new MiniError(
        "INVALID_INPUT",
        `Provide an unreserved public page path such as /docs/guide without a query, fragment or trailing slash. Check ${JSON.stringify(path)}.`,
      );
    }
  }
  let patterns: ReturnType<typeof createRoutes> | undefined;
  async function checkPaths(paths: string[]) {
    if (paths.some((path) => path.includes("["))) {
      patterns = (await import("./dynamic.js")).createRoutes(paths, checkPath);
    } else {
      for (const path of paths) checkPath(path);
    }
  }
  const { pages, notFound } = directory
    ? await (await import("./directory.js")).loadPages(source, config.root, fallback, checkPaths)
    : { pages: source, notFound: fallback };
  if (!directory) await checkPaths(Object.keys(pages));

  /** Structured data for a page, in front of any the app adds. */
  function webPage({ title, description, lastModified }: Listing, url: string) {
    return {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: title,
      description,
      url,
      inLanguage: lang,
      dateModified: lastModified,
      isPartOf: siteName && {
        "@type": "WebSite",
        name: siteName,
        description: metadata.description,
        url: base + "/",
      },
    };
  }

  async function prepare(
    path: string,
    page: SitePage<unknown>,
    params?: Record<string, string>,
  ): Promise<Snapshot> {
    const url = base + path;
    let canonical = url;
    let listing: Listing | undefined;
    const complete: Placement["complete"] = (merged, own, pageUrl) => {
      const lastModified = readDate(own.lastModified, "metadata.lastModified");
      const markdown = readMarkdown(path, base, page.markdown);
      const openGraph = nest({ siteName }, merged.openGraph);
      if (isHidden(merged.robots)) return { ...merged, openGraph };

      const alternates = nest({}, merged.alternates);
      if (record(alternates)) {
        canonical = pageUrl(alternates.canonical ?? url, "alternates.canonical") || url;
        alternates.canonical = canonical;
        if (markdown) alternates.types = nest({ "text/markdown": markdown.url }, alternates.types);
      }
      const title = readTitle(own.title) ?? readTitle(metadata.title) ?? "";
      const description = own.description as string | undefined;
      listing = { path, url, title, description, lastModified, markdown };
      return {
        ...merged,
        openGraph: nest({ url: canonical }, openGraph),
        alternates,
        jsonLd: [webPage(listing, canonical), ...list(merged.jsonLd)],
      };
    };
    const document = params
      ? await render(page as PublicPage<unknown, PageProps>, { params }, { path, complete })
      : await render(page as PublicPage<unknown>, {}, { path, complete });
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
          Link: `<${canonical}>; rel="canonical"`,
        }),
        markdown,
      },
    };
  }

  function renderNotFound(page: PublicPage<unknown>) {
    const complete: Placement["complete"] = (merged, own) => {
      const ignored = Object.entries({
        markdown: page.markdown,
        "metadata.robots": own.robots,
        "metadata.lastModified": own.lastModified,
      }).find(([, value]) => value !== undefined);
      if (ignored) {
        throw new MiniError(
          "INVALID_INPUT",
          `Remove \`${ignored[0]}\`. A 404 is never indexed, dated or served as Markdown.`,
        );
      }
      text(readTitle(own.title), "metadata.title");
      const openGraph = nest({ siteName }, merged.openGraph);
      return { ...merged, openGraph, alternates: undefined, robots: "noindex" };
    };
    return render(page, {}, { complete });
  }

  const files = new Map<string, Entry>();
  const routes = new Map<string, { page: SitePage<unknown>; snapshot: Snapshot }>();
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

  function publish(path: string, page: SitePage<unknown>, snapshot: Snapshot) {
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

  const live = new Map<string, SitePage<unknown>>();
  for (const [path, page] of Object.entries(pages)) {
    const pattern = path.includes("[");
    if (page?.dynamic !== undefined && (pattern || page.dynamic !== "force-dynamic")) {
      throw new MiniError(
        "INVALID_INPUT",
        `Use \`dynamic = "force-dynamic"\` only on literal paths. Check ${path}.`,
      );
    }
    if (
      page?.generateStaticParams !== undefined &&
      (!pattern || typeof page.generateStaticParams !== "function")
    ) {
      throw new MiniError(
        "INVALID_INPUT",
        `Use a \`generateStaticParams\` function only on parameterized pages. Check ${path}.`,
      );
    }
    if (!pattern && !page?.dynamic) {
      publish(path, page, await named(JSON.stringify(path), prepare(path, page)));
      continue;
    }
    if (
      typeof page?.default !== "function" ||
      (page.generateMetadata !== undefined &&
        (page.metadata !== undefined || typeof page.generateMetadata !== "function"))
    ) {
      throw new MiniError(
        "INVALID_INPUT",
        `Export a default page function and either \`metadata\` or \`generateMetadata\` for ${path}.`,
      );
    }
    if (page.markdown !== undefined) text(page.markdown, `markdown for ${path}`);
    if (!exporting) {
      live.set(path, page);
    } else if (pattern) {
      if (!page.generateStaticParams) {
        throw new MiniError(
          "INVALID_INPUT",
          `Export \`generateStaticParams\` from ${path} to list the paths to write.`,
        );
      }
      for (const item of patterns!.expand(path, await page.generateStaticParams())) {
        publish(
          item.path,
          page,
          await named(JSON.stringify(item.path), prepare(item.path, page, item.params)),
        );
      }
    }
  }

  function match(request: string) {
    const markdown = request.endsWith(".md");
    const raw = markdown ? (request === "/index.md" ? "/" : request.slice(0, -3)) : request;
    const found = patterns?.match(raw);
    if (patterns && !found) return;
    const path = found?.path ?? raw;
    if (reserved.has(path)) return;
    const page = live.get(found?.pattern ?? raw);
    if (!page || (markdown && page.markdown === undefined)) return;
    return async () => {
      const snapshot = await prepare(path, page, found?.params ?? {});
      if (!markdown) return snapshot;
      if (snapshot.alternate) return { file: snapshot.alternate };
    };
  }

  const pending = new Map<string, Promise<void>>();
  return {
    base,
    name,
    find,
    match: live.size ? match : undefined,
    readable,
    paths: () => [...files.keys()],
    hasNotFound: notFound !== undefined,
    missing: {
      file:
        notFound === undefined
          ? publicFile("Page not found.\n", "text/plain", { Vary: "Accept" })
          : publicFile(await named("`notFound`", renderNotFound(notFound)), "text/html", {
              Vary: "Accept",
            }),
      alternate: publicFile(
        `# Page not found\n\nFind every page in [llms.txt](${base}/llms.txt).\n`,
        "text/markdown",
        { Vary: "Accept" },
      ),
    },
    async revalidatePath(path, replacement) {
      const route = routes.get(path);
      if (
        !route ||
        replacement?.dynamic !== undefined ||
        replacement?.generateStaticParams !== undefined
      ) {
        throw new MiniError(
          "INVALID_INPUT",
          "Pass a registered static HTML path and a static page to `revalidatePath`.",
        );
      }
      const refresh = async () => {
        const page = replacement === undefined ? routes.get(path)!.page : replacement;
        publish(path, page, await named(JSON.stringify(path), prepare(path, page)));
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
