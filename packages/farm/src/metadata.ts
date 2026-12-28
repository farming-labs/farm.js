import type { Metadata, Viewport } from "./types";
import type { FarmAgentJsonLd } from "./agent-config";
import { renderFarmAgentJsonLd, serializeJsonLd } from "./agent-json-ld";

export type MetadataImageKind = "opengraph" | "twitter";

export interface FarmMetadataImageReference {
  kind: MetadataImageKind;
  href: string;
  alt?: string;
  width?: number;
  height?: number;
  contentType?: string;
}

export interface RenderedMetadataHead {
  title: string;
  tags: string;
  hasFavicon: boolean;
  /** False when the title is the framework fallback rather than configured. */
  hasExplicitTitle: boolean;
  /** The viewport tag, then any theme-color and color-scheme tags. */
  viewport: string;
}

/**
 * Marks head tags rendered from app-defined metadata that no fixed selector can
 * match, so client navigation can find and replace them.
 */
export const FARM_METADATA_ATTRIBUTE = "data-farm-metadata";

type MetadataRecord = Metadata & Record<string, any>;

/** The 404 page's title when its module doesn't name one; a layout title template still wraps it. */
export const FARM_NOT_FOUND_TITLE = "404 - Page Not Found";

/**
 * Metadata for the not-found page, shared by the development renderer and the production
 * server: the layouts' metadata (so a title template, description or icons carry over),
 * then the not-found module's own `metadata` and `generateMetadata()`, titled
 * FARM_NOT_FOUND_TITLE when the module doesn't name itself.
 */
export async function resolveFarmNotFoundMetadata(
  layoutModules: ReadonlyArray<Record<string, any> | null | undefined>,
  notFoundModule: Record<string, any> | null | undefined,
): Promise<MetadataRecord> {
  let metadata: MetadataRecord = {};
  for (const layout of layoutModules) {
    if (!layout) continue;
    metadata = mergeMetadata(metadata, layout.metadata);
    if (typeof layout.generateMetadata === "function") {
      metadata = mergeMetadata(metadata, await layout.generateMetadata({ params: {} }));
    }
    metadata = await mergeModuleViewport(metadata, layout, { params: {} });
  }
  // The page's own metadata is merged onto the layouts in one step, so a layout title
  // template wraps whichever title applies: the page's, or the 404 default.
  let own: MetadataRecord = {};
  let latestTitle: Metadata["title"] | undefined;
  if (notFoundModule) {
    own = mergeMetadata(own, notFoundModule.metadata);
    latestTitle = notFoundModule.metadata?.title;
    if (typeof notFoundModule.generateMetadata === "function") {
      const generated = await notFoundModule.generateMetadata({ params: {}, searchParams: {} });
      own = mergeMetadata(own, generated);
      if (generated?.title !== undefined) latestTitle = generated.title;
    }
    own = await mergeModuleViewport(own, notFoundModule, { params: {}, searchParams: {} });
  }
  // Combining into `own` turns `{ absolute }` into `{ default }`, which the layouts' template
  // would then wrap, so an absolute title goes on as written.
  const title =
    isRecord(latestTitle) && normalizeContent(latestTitle.absolute) ? latestTitle : own.title;
  return mergeMetadata(metadata, { ...own, title: title ?? FARM_NOT_FOUND_TITLE });
}

export function mergeMetadata(
  base: MetadataRecord | undefined,
  next: MetadataRecord | undefined,
): MetadataRecord {
  if (!base) return next ? { ...next } : {};
  if (!next) return { ...base };

  return {
    ...base,
    ...next,
    jsonLd: mergeMetadataJsonLd(base.jsonLd, next.jsonLd),
    title: mergeMetadataTitle(base.title, next.title),
    other: mergeNestedMetadata(base.other, next.other),
    openGraph: mergeNestedMetadata(base.openGraph, next.openGraph),
    twitter: mergeNestedMetadata(base.twitter, next.twitter),
    alternates: mergeNestedMetadata((base as any).alternates, (next as any).alternates),
    icons: mergeNestedMetadata((base as any).icons, (next as any).icons),
    verification: mergeNestedMetadata(base.verification, next.verification),
    viewport: mergeNestedMetadata(base.viewport, next.viewport),
  };
}

/**
 * Merge a layout's or page's `viewport` export and `generateViewport()` result onto the metadata
 * collected so far, as Next.js does: each module overrides the keys it sets.
 */
export async function mergeModuleViewport(
  metadata: MetadataRecord,
  module: Record<string, any> | null | undefined,
  props: unknown,
): Promise<MetadataRecord> {
  let merged = metadata;
  if (isRecord(module?.viewport)) {
    merged = mergeMetadata(merged, { viewport: module.viewport });
  }
  if (typeof module?.generateViewport === "function") {
    const generated = await module.generateViewport(props);
    if (isRecord(generated)) merged = mergeMetadata(merged, { viewport: generated });
  }
  return merged;
}

const DEFAULT_VIEWPORT: Viewport = { width: "device-width", initialScale: 1 };
const VIEWPORT_CONTENT_KEYS = [
  ["width", "width"],
  ["height", "height"],
  ["initialScale", "initial-scale"],
  ["minimumScale", "minimum-scale"],
  ["maximumScale", "maximum-scale"],
  ["userScalable", "user-scalable"],
  ["viewportFit", "viewport-fit"],
  ["interactiveWidget", "interactive-widget"],
] as const;

/**
 * The viewport tag Next.js renders: the default `width=device-width, initial-scale=1` with the
 * merged `viewport` exports over it, plus `theme-color` and `color-scheme` tags when set. The tags
 * carry FARM_METADATA_ATTRIBUTE, so client navigation replaces them but never a viewport tag the
 * app wrote into its own document.
 */
const DEFAULT_VIEWPORT_HEAD = `<meta name="viewport" content="width=device-width, initial-scale=1" ${FARM_METADATA_ATTRIBUTE}>`;

export function renderViewportHead(viewport: unknown): string {
  if (viewport === undefined || viewport === null) {
    return DEFAULT_VIEWPORT_HEAD;
  }
  const marker = ` ${FARM_METADATA_ATTRIBUTE}`;
  if (typeof viewport === "string") {
    return `<meta name="viewport" content="${escapeAttribute(viewport)}"${marker}>`;
  }
  if (isRecord(viewport) && Object.keys(viewport).length === 0) {
    return DEFAULT_VIEWPORT_HEAD;
  }
  const resolved: Record<string, unknown> = {
    ...DEFAULT_VIEWPORT,
    ...(isRecord(viewport) ? viewport : {}),
  };
  const content = VIEWPORT_CONTENT_KEYS.flatMap(([key, name]) => {
    const value = resolved[key];
    if (value === undefined || value === null || value === "") return [];
    if (typeof value === "boolean") return [`${name}=${value ? "yes" : "no"}`];
    return [`${name}=${String(value)}`];
  }).join(", ");
  const tags = content
    ? [`<meta name="viewport" content="${escapeAttribute(content)}"${marker}>`]
    : [];

  const themeColors = Array.isArray(resolved.themeColor)
    ? resolved.themeColor
    : resolved.themeColor === undefined
      ? []
      : [resolved.themeColor];
  for (const entry of themeColors) {
    const color = typeof entry === "string" ? entry : isRecord(entry) ? entry.color : undefined;
    const content = normalizeContent(color);
    if (!content) continue;
    const media = isRecord(entry) ? normalizeContent(entry.media) : undefined;
    tags.push(
      `<meta name="theme-color" content="${escapeAttribute(content)}"${
        media ? ` media="${escapeAttribute(media)}"` : ""
      }${marker}>`,
    );
  }
  const colorScheme = normalizeContent(resolved.colorScheme);
  if (colorScheme) {
    tags.push(`<meta name="color-scheme" content="${escapeAttribute(colorScheme)}"${marker}>`);
  }
  return tags.join("\n  ");
}

function mergeMetadataTitle(base: Metadata["title"], next: Metadata["title"]): Metadata["title"] {
  if (next === undefined) return base;

  const parentTemplate = isRecord(base) ? normalizeContent(base.template) : undefined;
  if (typeof next === "string") {
    return parentTemplate ? applyTitleTemplate(parentTemplate, next) : next;
  }

  if (!isRecord(next)) return next;

  const absoluteTitle = normalizeContent(next.absolute);
  if (absoluteTitle) {
    const { absolute: _absolute, ...rest } = next;
    return { ...rest, default: absoluteTitle };
  }

  const defaultTitle = normalizeContent(next.default) ?? resolveMetadataTitle(base);
  return {
    ...next,
    default:
      defaultTitle && parentTemplate
        ? applyTitleTemplate(parentTemplate, defaultTitle)
        : defaultTitle,
  };
}

function applyTitleTemplate(template: string, title: string): string {
  return template.split("%s").join(title);
}

/** Layout and page JSON-LD accumulate instead of replacing each other. */
function mergeMetadataJsonLd(base: Metadata["jsonLd"], next: Metadata["jsonLd"]) {
  if (base === undefined) return next;
  if (next === undefined) return base;
  return [...normalizeArray(base), ...normalizeArray(next)] as NonNullable<Metadata["jsonLd"]>;
}

export function addMetadataImageReference(
  metadata: MetadataRecord,
  reference: FarmMetadataImageReference,
): MetadataRecord {
  if (reference.kind === "opengraph") {
    const openGraph = { ...metadata.openGraph };
    if (!hasMetadataImages(openGraph.images) && !hasMetadataImages((openGraph as any).image)) {
      openGraph.images = [
        {
          url: reference.href,
          width: reference.width,
          height: reference.height,
          alt: reference.alt,
          type: reference.contentType,
        },
      ];
    }

    return {
      ...metadata,
      openGraph,
    };
  }

  const twitter = { ...metadata.twitter };
  if (!hasMetadataImages(twitter.images)) {
    twitter.images = [reference.href];
    // A Player Card's type comes from its players in appendTwitter.
    if (resolveTwitterPlayers(metadata, resolveMetadataBase(metadata)).length === 0) {
      twitter.card = twitter.card || "summary_large_image";
    }
  }

  return {
    ...metadata,
    twitter,
  };
}

const MARKDOWN_MIME_TYPE = "text/markdown";

/**
 * Advertise a page's Markdown mirror as `alternates.types["text/markdown"]`
 * unless the page already declares one. `href` comes from the request path, so
 * it is kept same-origin the same way the default canonical is.
 */
export function addMetadataMarkdownAlternate(
  metadata: MetadataRecord,
  href: string | null | undefined,
): MetadataRecord {
  if (!href) return metadata;

  const alternates = isRecord(metadata.alternates) ? metadata.alternates : {};
  const types = isRecord(alternates.types) ? alternates.types : {};
  if (Object.keys(types).some((type) => type.toLowerCase() === MARKDOWN_MIME_TYPE)) {
    return metadata;
  }

  return {
    ...metadata,
    alternates: {
      ...alternates,
      types: { ...types, [MARKDOWN_MIME_TYPE]: sanitizeSelfCanonicalPathname(href) },
    },
  };
}

export interface RenderMetadataHeadOptions {
  /**
   * Current request pathname. Used to emit a default `<link rel="canonical">`
   * when the route does not set one, so agents and crawlers can resolve the
   * page's identity. Combined with `metadataBase` into an absolute URL when a
   * base is configured; otherwise emitted as a self-referential path.
   */
  pathname?: string;
  /**
   * Agent JSON-LD config. When truthy, a schema.org JSON-LD script is emitted in
   * the head, built from this config and the page/site metadata. `true` uses the
   * defaults; `false`/omitted (the default) emits nothing.
   */
  jsonLd?: FarmAgentJsonLd | boolean;
}

export function renderMetadataHead(
  metadata: MetadataRecord | undefined,
  options: RenderMetadataHeadOptions = {},
): RenderedMetadataHead {
  const resolvedMetadata = metadata || {};
  const metadataBase = resolveMetadataBase(resolvedMetadata);
  const explicitTitle = resolveMetadataTitle(resolvedMetadata.title);
  const title = explicitTitle || "Farm.js App";
  const tags: string[] = [];

  appendMetaName(tags, "description", resolvedMetadata.description);
  appendMetaName(tags, "keywords", normalizeKeywords(resolvedMetadata.keywords));
  appendMetaName(tags, "author", (resolvedMetadata as any).author);

  for (const author of normalizeArray(resolvedMetadata.authors)) {
    if (!isRecord(author)) continue;
    appendMetaName(tags, "author", author.name);
    appendLink(tags, "author", resolveMetadataUrl(author.url, metadataBase));
  }

  appendMetaName(tags, "creator", resolvedMetadata.creator);
  appendMetaName(tags, "publisher", resolvedMetadata.publisher);
  appendMetaName(tags, "robots", normalizeRobots(resolvedMetadata.robots));
  if (isRecord(resolvedMetadata.robots)) {
    appendMetaName(tags, "googlebot", normalizeRobots(resolvedMetadata.robots.googleBot));
  }

  const alternates = (resolvedMetadata as any).alternates;
  const explicitCanonical = isRecord(alternates) ? alternates.canonical : undefined;
  // Default the canonical link to the current path when the route does not set
  // one. This is a self-referential canonical (absolute when `metadataBase` is
  // configured), which is safe for every page and gives agents/crawlers a
  // stable identity for the URL.
  const canonicalHref =
    explicitCanonical != null
      ? resolveMetadataUrl(
          resolvePageRelativeUrl(explicitCanonical, options.pathname),
          metadataBase,
        )
      : options.pathname
        ? resolveMetadataUrl(sanitizeSelfCanonicalPathname(options.pathname), metadataBase)
        : undefined;
  if (canonicalHref) {
    appendLink(tags, "canonical", canonicalHref);
  }

  if (isRecord(alternates) && isRecord(alternates.languages)) {
    for (const [language, value] of Object.entries(alternates.languages)) {
      for (const entry of normalizeArray(value)) {
        const link = isRecord(entry) ? entry : { url: entry };
        appendLink(
          tags,
          "alternate",
          resolveMetadataUrl(resolvePageRelativeUrl(link.url, options.pathname), metadataBase),
          { hreflang: language, title: link.title },
        );
      }
    }
  }

  if (isRecord(alternates) && isRecord(alternates.types)) {
    for (const [type, value] of Object.entries(alternates.types)) {
      for (const entry of normalizeArray(value)) {
        const link = isRecord(entry) ? entry : { url: entry };
        appendLink(tags, "alternate", resolveMetadataUrl(link.url, metadataBase), {
          type,
          title: link.title,
        });
      }
    }
  }

  const hasFavicon = appendIcons(tags, (resolvedMetadata as any).icons, metadataBase);

  if ((resolvedMetadata as any).manifest) {
    appendLink(
      tags,
      "manifest",
      resolveMetadataUrl((resolvedMetadata as any).manifest, metadataBase),
    );
  }

  appendNamedMetaRecord(tags, resolvedMetadata.other);
  appendOpenGraph(tags, resolvedMetadata.openGraph, metadataBase, {
    title: explicitTitle,
    description: resolvedMetadata.description,
  });
  appendTwitter(tags, resolvedMetadata, metadataBase);
  appendVerification(tags, resolvedMetadata.verification);

  if (options.jsonLd) {
    const jsonLdConfig = options.jsonLd === true ? {} : options.jsonLd;
    const jsonLdScript = renderFarmAgentJsonLd(jsonLdConfig, {
      metadataBase,
      siteName: isRecord(resolvedMetadata.openGraph)
        ? normalizeContent(resolvedMetadata.openGraph.siteName)
        : undefined,
      title: explicitTitle,
      description: normalizeContent(resolvedMetadata.description),
    });
    if (jsonLdScript) tags.push(jsonLdScript);
  }

  // Page and layout JSON-LD is marked so client navigation swaps it, while the
  // unmarked site-level script above stays put.
  for (const entry of normalizeArray(resolvedMetadata.jsonLd)) {
    if (!isRecord(entry)) continue;
    tags.push(
      `<script type="application/ld+json" ${FARM_METADATA_ATTRIBUTE}>${serializeJsonLd(entry)}</script>`,
    );
  }

  return {
    title: escapeText(title),
    tags: tags.length > 0 ? `\n  ${tags.join("\n  ")}` : "",
    hasFavicon,
    hasExplicitTitle: Boolean(explicitTitle),
    viewport: renderViewportHead(resolvedMetadata.viewport),
  };
}

function mergeNestedMetadata(base: unknown, next: unknown): any {
  if (isRecord(base) && isRecord(next)) {
    return {
      ...base,
      ...next,
    };
  }

  return next ?? base;
}

/**
 * Open Graph tags. A page without Open Graph data still gets og:title and og:description
 * from its own title and description, as social cards and agents citing the page look for
 * them there.
 */
function appendOpenGraph(
  tags: string[],
  input: Metadata["openGraph"],
  metadataBase: string | undefined,
  page: { title?: string; description?: unknown },
) {
  const description = typeof page.description === "string" ? page.description : undefined;
  if (!isRecord(input) && !page.title && !description) return;
  const openGraph = (isRecord(input) ? input : {}) as NonNullable<Metadata["openGraph"]>;

  appendMetaProperty(tags, "og:title", openGraph.title ?? page.title);
  appendMetaProperty(tags, "og:description", openGraph.description ?? description);
  appendMetaProperty(tags, "og:url", resolveMetadataUrl(openGraph.url, metadataBase));
  appendMetaProperty(tags, "og:site_name", openGraph.siteName);
  // Default og:type so a route that sets Open Graph data without a type still
  // emits a valid entity type for agents and social crawlers.
  appendMetaProperty(tags, "og:type", openGraph.type ?? "website");
  appendMetaProperty(tags, "og:locale", (openGraph as any).locale);

  const images = normalizeMetadataImages(
    openGraph.images ?? (openGraph as any).image,
    metadataBase,
  );
  for (const image of images) {
    appendMetaProperty(tags, "og:image", image.url);
    appendMetaProperty(tags, "og:image:width", image.width);
    appendMetaProperty(tags, "og:image:height", image.height);
    appendMetaProperty(tags, "og:image:alt", image.alt);
    appendMetaProperty(tags, "og:image:type", image.type);
  }

  for (const video of normalizeMetadataVideos(openGraph.videos, metadataBase)) {
    appendMetaProperty(tags, "og:video", video.url);
    appendMetaProperty(tags, "og:video:secure_url", video.secureUrl);
    appendMetaProperty(tags, "og:video:type", video.type);
    appendMetaProperty(tags, "og:video:width", video.width);
    appendMetaProperty(tags, "og:video:height", video.height);
  }

  if (openGraph.type === "article") {
    appendMetaProperty(tags, "article:published_time", normalizeDate(openGraph.publishedTime));
    appendMetaProperty(tags, "article:modified_time", normalizeDate(openGraph.modifiedTime));
    for (const author of normalizeArray(openGraph.authors)) {
      appendMetaProperty(tags, "article:author", author);
    }
    appendMetaProperty(tags, "article:section", openGraph.section);
    for (const tag of normalizeArray(openGraph.tags)) {
      appendMetaProperty(tags, "article:tag", tag);
    }
  }
}

function appendTwitter(tags: string[], metadata: MetadataRecord, metadataBase?: string) {
  const players = resolveTwitterPlayers(metadata, metadataBase);
  if (!isRecord(metadata.twitter) && players.length === 0) return;
  const twitter = (isRecord(metadata.twitter) ? metadata.twitter : {}) as NonNullable<
    Metadata["twitter"]
  >;

  appendMetaName(tags, "twitter:card", twitter.card ?? (players.length > 0 ? "player" : undefined));
  appendMetaName(tags, "twitter:site", twitter.site);
  appendMetaName(tags, "twitter:creator", twitter.creator);
  appendMetaName(tags, "twitter:title", twitter.title);
  appendMetaName(tags, "twitter:description", twitter.description);

  for (const image of normalizeMetadataImages(twitter.images, metadataBase)) {
    appendMetaName(tags, "twitter:image", image.url);
    appendMetaName(tags, "twitter:image:alt", image.alt);
  }

  for (const player of players) {
    appendMetaName(tags, "twitter:player", player.playerUrl);
    appendMetaName(tags, "twitter:player:stream", player.streamUrl);
    appendMetaName(tags, "twitter:player:width", player.width);
    appendMetaName(tags, "twitter:player:height", player.height);
  }
}

/**
 * Meta tags named by the app. No fixed selector matches them, so they carry the
 * marker client navigation sweeps by; tags with names Farm knows do not.
 */
function appendNamedMetaRecord(tags: string[], record: unknown) {
  if (!isRecord(record)) return;

  for (const [name, value] of Object.entries(record)) {
    for (const content of normalizeArray(value)) {
      appendMetaName(tags, name, content, true);
    }
  }
}

function appendIcons(tags: string[], icons: unknown, metadataBase?: string): boolean {
  // Icons that are not grouped by kind name their own `rel`, like those in `other`.
  const groups = isRecord(icons) ? icons : { other: icons };
  const favicons = [
    appendIconList(tags, "icon", groups.icon, metadataBase),
    appendIconList(tags, "shortcut icon", groups.shortcut, metadataBase),
    appendIconList(tags, "apple-touch-icon", groups.apple, metadataBase),
    appendIconList(tags, undefined, groups.other, metadataBase),
  ];
  return favicons.includes(true);
}

/** Without a `rel`, each icon names its own. Returns whether one of the links is a favicon. */
function appendIconList(
  tags: string[],
  rel: string | undefined,
  value: unknown,
  metadataBase?: string,
): boolean {
  let hasFavicon = false;
  for (const entry of normalizeArray(value)) {
    const icon = isRecord(entry) ? entry : { url: entry };
    const href = resolveMetadataUrl(icon.url, metadataBase);
    if (!href) continue;
    const iconRel = rel ?? normalizeContent(icon.rel) ?? "icon";
    hasFavicon ||= iconRel === "icon" || iconRel === "shortcut icon";
    appendLink(tags, iconRel, href, {
      sizes: icon.sizes,
      type: icon.type,
      media: icon.media,
      color: icon.color,
    });
  }
  return hasFavicon;
}

function appendMetaName(tags: string[], name: string, content: unknown, marked = false) {
  const normalized = normalizeContent(content);
  if (!normalized || !name) return;
  const marker = marked ? ` ${FARM_METADATA_ATTRIBUTE}` : "";
  tags.push(
    `<meta name="${escapeAttribute(name)}" content="${escapeAttribute(normalized)}"${marker}>`,
  );
}

function appendMetaProperty(tags: string[], property: string, content: unknown) {
  const normalized = normalizeContent(content);
  if (!normalized) return;
  tags.push(
    `<meta property="${escapeAttribute(property)}" content="${escapeAttribute(normalized)}">`,
  );
}

const VERIFICATION_META_NAMES = [
  ["google", "google-site-verification"],
  ["bing", "msvalidate.01"],
  ["yandex", "yandex-verification"],
] as const;

function appendVerification(tags: string[], verification: Metadata["verification"]) {
  if (!isRecord(verification)) return;

  for (const [key, name] of VERIFICATION_META_NAMES) {
    for (const token of normalizeArray(verification[key])) {
      appendMetaName(tags, name, token);
    }
  }
  appendNamedMetaRecord(tags, verification.other);
}

function appendLink(
  tags: string[],
  rel: string,
  href: unknown,
  attrs: Record<string, unknown> = {},
) {
  const normalizedHref = normalizeContent(href);
  if (!normalizedHref) return;

  const attrText = Object.entries(attrs)
    .map(([key, value]) => {
      const normalized = normalizeContent(value);
      return normalized ? ` ${key}="${escapeAttribute(normalized)}"` : "";
    })
    .join("");

  tags.push(
    `<link rel="${escapeAttribute(rel)}" href="${escapeAttribute(normalizedHref)}"${attrText}>`,
  );
}

function normalizeMetadataImages(
  value: unknown,
  metadataBase?: string,
): Array<{
  url: string;
  width?: number;
  height?: number;
  alt?: string;
  type?: string;
}> {
  return normalizeArray(value)
    .map((item) => {
      if (typeof item === "string" || item instanceof URL) {
        return { url: resolveMetadataUrl(item, metadataBase) || String(item) };
      }

      if (!isRecord(item)) return null;
      const rawUrl = item.url || item.src;
      const url = resolveMetadataUrl(rawUrl, metadataBase);
      if (!url) return null;

      return {
        url,
        width: normalizeNumber(item.width),
        height: normalizeNumber(item.height),
        alt: typeof item.alt === "string" ? item.alt : undefined,
        type: typeof item.type === "string" ? item.type : undefined,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

function normalizeMetadataVideos(
  value: unknown,
  metadataBase?: string,
): Array<{
  url: string;
  secureUrl?: string;
  width?: number;
  height?: number;
  type?: string;
}> {
  return normalizeArray(value)
    .map((item) => {
      if (typeof item === "string" || item instanceof URL) {
        return { url: resolveMetadataUrl(item, metadataBase) || String(item) };
      }

      if (!isRecord(item)) return null;
      const url = resolveMetadataUrl(item.url, metadataBase);
      if (!url) return null;

      return {
        url,
        secureUrl: resolveMetadataUrl(item.secureUrl, metadataBase) || undefined,
        width: normalizeNumber(item.width),
        height: normalizeNumber(item.height),
        type: typeof item.type === "string" ? item.type : undefined,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

/**
 * Path of the player page Farm ships when a renderer is enabled. Static files are served
 * from the origin root, so a `basePath` does not prefix it.
 */
export const FARM_VIDEO_PLAYER_PATH = "/_farm/video-player.html";

const DEFAULT_TWITTER_PLAYER_SIZE = { width: 1200, height: 630 };

/**
 * The page's X Player Card entries: `twitter.players` when set, otherwise one that
 * plays the first `openGraph.videos` file in Farm's player page, since X ignores
 * og:video. Another card type or `players: []` opts out. Only same-origin videos
 * qualify, so the player page never plays a URL the app did not serve. A same-origin
 * `openGraph.url` becomes the page the player links back to.
 */
function resolveTwitterPlayers(metadata: MetadataRecord, metadataBase?: string) {
  const twitter = isRecord(metadata.twitter) ? metadata.twitter : {};
  if (twitter.players !== undefined) return normalizeTwitterPlayers(twitter.players, metadataBase);
  if (twitter.card !== undefined && twitter.card !== "player") return [];
  if (!isRecord(metadata.openGraph)) return [];

  const video = normalizeMetadataVideos(metadata.openGraph.videos, metadataBase).find(
    (entry) => !entry.type || entry.type.startsWith("video/"),
  );
  const src = video && toSameOriginPath(video.secureUrl ?? video.url, metadataBase);
  if (!video || !src) return [];

  const query = new URLSearchParams({ src });
  const image = normalizeMetadataImages(
    metadata.openGraph.images ?? (metadata.openGraph as any).image,
    metadataBase,
  )[0];
  const poster = image && toSameOriginPath(image.url, metadataBase);
  if (poster) query.set("poster", poster);
  const pageUrl = normalizeContent(metadata.openGraph.url);
  const page = pageUrl && toSameOriginPath(pageUrl, metadataBase);
  if (page) query.set("page", page);
  const size =
    video.width && video.height
      ? { width: video.width, height: video.height }
      : DEFAULT_TWITTER_PLAYER_SIZE;
  const playerPath = `${FARM_VIDEO_PLAYER_PATH}?${query}`;

  return [
    {
      playerUrl: metadataBase ? new URL(playerPath, metadataBase).href : playerPath,
      ...size,
    },
  ];
}

/** The path and query of `url` when it is on the page's origin, else `undefined`. */
function toSameOriginPath(url: string, metadataBase?: string): string | undefined {
  // Without a metadataBase, only a root-relative URL is known to be the page's own.
  if (!metadataBase && !url.startsWith("/")) return undefined;
  try {
    const base = new URL(metadataBase ?? "http://farm.local");
    const resolved = new URL(url, base);
    return resolved.origin === base.origin ? `${resolved.pathname}${resolved.search}` : undefined;
  } catch {
    return undefined;
  }
}

function normalizeTwitterPlayers(
  value: unknown,
  metadataBase?: string,
): Array<{ playerUrl: string; streamUrl?: string; width?: number; height?: number }> {
  return normalizeArray(value)
    .map((item) => {
      if (!isRecord(item)) return null;
      const playerUrl = resolveMetadataUrl(item.playerUrl, metadataBase);
      if (!playerUrl) return null;

      return {
        playerUrl,
        streamUrl: resolveMetadataUrl(item.streamUrl, metadataBase),
        width: normalizeNumber(item.width),
        height: normalizeNumber(item.height),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

function normalizeArray(value: unknown): unknown[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function hasMetadataImages(value: unknown): boolean {
  return normalizeMetadataImages(value).length > 0;
}

/**
 * Resolve a metadata title into displayable text. Exported so client-side
 * navigation resolves the object form the same way SSR does instead of
 * stringifying it into "[object Object]".
 */
export function resolveMetadataTitle(title: Metadata["title"]): string | undefined {
  if (typeof title === "string") return title;
  if (isRecord(title)) {
    return normalizeContent(title.absolute) ?? normalizeContent(title.default);
  }
  return undefined;
}

function normalizeKeywords(keywords: Metadata["keywords"]): string | undefined {
  if (Array.isArray(keywords)) return keywords.filter(Boolean).join(", ");
  return keywords;
}

const ROBOTS_FLAGS = ["noarchive", "nosnippet", "noimageindex"] as const;
const ROBOTS_VALUES = [
  "max-snippet",
  "max-image-preview",
  "max-video-preview",
  "unavailable_after",
] as const;

/** Serialize `robots` or `robots.googleBot` into a robots meta `content` value. */
function normalizeRobots(robots: unknown): string | undefined {
  if (typeof robots === "string") return robots;
  if (!isRecord(robots)) return undefined;

  const values: string[] = [];
  if (typeof robots.index === "boolean") values.push(robots.index ? "index" : "noindex");
  if (typeof robots.follow === "boolean") values.push(robots.follow ? "follow" : "nofollow");
  for (const flag of ROBOTS_FLAGS) {
    if (robots[flag] === true) values.push(flag);
  }
  for (const directive of ROBOTS_VALUES) {
    const value = normalizeContent(robots[directive]);
    if (value) values.push(`${directive}:${value}`);
  }
  return values.join(", ") || undefined;
}

function resolveMetadataBase(metadata: MetadataRecord): string | undefined {
  const base = metadata.metadataBase;
  if (!base) return undefined;
  return String(base);
}

/**
 * Keep the defaulted self-canonical on this origin. The pathname comes straight
 * from the request URL, and forms like `//evil.com` or `/\evil.com` resolve to a
 * cross-origin URL through `new URL()` (and browsers treat `\` as `/`), which
 * would advertise an attacker's domain as the page's canonical identity. Any
 * request path introducing an authority is collapsed to a single leading slash
 * so the canonical stays same-origin. Developer-supplied `alternates.canonical`
 * is trusted and does not pass through here.
 */
function sanitizeSelfCanonicalPathname(pathname: string): string {
  if (typeof pathname !== "string" || pathname.length === 0) return "/";
  const collapsed = pathname.replace(/^[/\\]+/, "/");
  return collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
}

/**
 * Resolve an `alternates` URL that starts with `./` against the current page, as Next.js does:
 * a layout's `canonical: "./"` names each page below it, not the site root. Same-origin by
 * construction, and the request path is sanitized as for the default canonical.
 */
function resolvePageRelativeUrl(value: unknown, pathname: string | undefined): unknown {
  if (typeof value !== "string" || !value.startsWith("./") || !pathname) return value;
  const base = sanitizeSelfCanonicalPathname(pathname).replace(/\/*$/, "/");
  const resolved = new URL(value, `http://farm.invalid${base}`);
  const resolvedPath =
    resolved.pathname.length > 1 ? resolved.pathname.replace(/\/+$/, "") : resolved.pathname;
  return resolvedPath + resolved.search + resolved.hash;
}

function resolveMetadataUrl(value: unknown, metadataBase?: string): string | undefined {
  const normalized = normalizeContent(value);
  if (!normalized) return undefined;
  if (!metadataBase) return normalized;

  try {
    return new URL(normalized, metadataBase).toString();
  } catch {
    return normalized;
  }
}

function normalizeNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function normalizeDate(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  return normalizeContent(value);
}

function normalizeContent(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof URL) return value.toString();
  return undefined;
}

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof URL);
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}
