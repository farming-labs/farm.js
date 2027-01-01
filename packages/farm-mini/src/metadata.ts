import { escapeText, MiniError, record, text } from "./text.js";

type Code = "INVALID_INPUT" | "INVALID_OPTIONS";
type Many<T> = T | T[];
type Alternates = Record<string, string | URL | { url: string | URL; title?: string }[]>;

interface Image {
  url: string | URL;
  width?: number | string;
  height?: number | string;
  alt?: string;
  type?: string;
}

interface Video {
  url: string | URL;
  secureUrl?: string | URL;
  width?: number | string;
  height?: number | string;
  type?: string;
}

interface Icon {
  url: string | URL;
  /** For a plain list and for `icons.other`. Defaults to "icon". */
  rel?: string;
  sizes?: string;
  type?: string;
  media?: string;
  /** For `rel: "mask-icon"`. */
  color?: string;
}

interface Robots {
  index?: boolean;
  follow?: boolean;
  noarchive?: boolean;
  nosnippet?: boolean;
  noimageindex?: boolean;
  "max-snippet"?: number;
  "max-image-preview"?: "none" | "standard" | "large";
  "max-video-preview"?: number;
  unavailable_after?: string;
}

/** The same fields as `metadata` in @farm.js/core. A page's replace the site's. */
export interface Metadata {
  /** The site's `template`, such as "%s | Example", wraps a page's title unless it is `absolute`. */
  title?: string | { default?: string; template?: string; absolute?: string };
  description?: string;
  keywords?: Many<string>;
  author?: string;
  authors?: Many<{ name?: string; url?: string | URL }>;
  creator?: string;
  publisher?: string;
  robots?: string | (Robots & { googleBot?: string | Robots });
  openGraph?: {
    title?: string;
    description?: string;
    url?: string | URL;
    siteName?: string;
    type?: string;
    locale?: string;
    images?: Many<string | URL | Image>;
    image?: string;
    videos?: Many<string | URL | Video>;
    /** This and the fields below need `type: "article"`. */
    publishedTime?: string | Date;
    modifiedTime?: string | Date;
    authors?: Many<string>;
    section?: string;
    tags?: Many<string>;
  };
  twitter?: {
    card?: "summary" | "summary_large_image" | "app" | "player";
    site?: string;
    creator?: string;
    title?: string;
    description?: string;
    images?: Many<string | URL | Image>;
    players?: Many<{ playerUrl: string; streamUrl?: string; width: number; height: number }>;
  };
  alternates?: {
    /** Defaults to the page's own URL. A URL that starts with ./ is relative to the page. */
    canonical?: string | URL;
    languages?: Alternates;
    types?: Alternates;
  };
  icons?:
    | string
    | URL
    | (string | URL | Icon)[]
    | {
        icon?: Many<string | URL | Icon>;
        shortcut?: Many<string | URL | Icon>;
        apple?: Many<string | URL | Icon>;
        other?: Many<Icon>;
      };
  manifest?: string | URL;
  verification?: {
    google?: Many<string>;
    bing?: Many<string>;
    yandex?: Many<string>;
    other?: Record<string, Many<string>>;
  };
  /** Extra `<meta name content>` tags, keyed by name. */
  other?: Record<string, Many<string | number>>;
  /** schema.org objects. The site's come before the page's. */
  jsonLd?: Many<object>;
}

/** The site's metadata, with the address that every page shares. */
export interface SiteMetadata extends Metadata {
  /** The public HTTP(S) origin, such as https://example.org. Never derive it from a request. */
  url?: string | URL;
  /** The name of `url` in @farm.js/core, so a root layout's `metadata` works here unchanged. */
  metadataBase?: string | URL;
}

/** Metadata before its values are checked. */
export type Fields = { [Key in keyof SiteMetadata | "lastModified"]?: unknown };

/** What the public docs know about a page that its module does not say. */
export interface Placement {
  path?: string;
  /** Fill in the page's metadata, which already goes over the site's. */
  complete(metadata: Fields, own: Fields, pageUrl: ReadUrl): Fields;
}

type ReadUrl = (value: unknown, key: string) => string;

const NESTED = ["openGraph", "twitter", "alternates", "icons", "verification", "other"] as const;
const SHARED_FIELDS = [
  ..."title description keywords author authors creator publisher".split(" "),
  ..."robots manifest jsonLd".split(" "),
  ...NESTED,
];
const SITE_FIELDS = ["url", "metadataBase", ...SHARED_FIELDS];
const PAGE_FIELDS = [...SHARED_FIELDS, "lastModified"];
const OPEN_GRAPH = (
  "title description url siteName type locale images image videos " +
  "publishedTime modifiedTime authors section tags"
).split(" ");
const TWITTER = "card site creator title description images players".split(" ");
const ROBOTS = (
  "index follow noarchive nosnippet noimageindex " +
  "max-snippet max-image-preview max-video-preview unavailable_after"
).split(" ");
const ICON = ["rel", "sizes", "type", "media", "color"];

// Each field with the end of its tag name. Without one, the field gets no tag.
const IMAGE = { url: "", width: ":width", height: ":height", alt: ":alt", type: ":type" };
const CARD_IMAGE = { ...IMAGE, width: null, height: null, type: null };
const SIZE = { width: ":width", height: ":height" };
const VIDEO = { url: "", secureUrl: ":secure_url", type: ":type", ...SIZE };
const PLAYER = { playerUrl: "", streamUrl: ":stream", ...SIZE };

const DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export function list(value: unknown): unknown[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

/** Put one object over another, one level deep. Anything else replaces what was there. */
export function nest(base: unknown, next: unknown): unknown {
  if (next === undefined) return base;
  return record(base) && record(next) ? { ...base, ...next } : next;
}

function fields(value: unknown, key: string, code: Code, names?: readonly string[]) {
  if (!record(value)) throw new MiniError(code, `Pass an object for \`${key}\`.`);
  const unknown = names ? Object.keys(value).filter((name) => !names.includes(name)) : [];
  if (!unknown.length) return value;
  const paths = unknown.map((name) => `\`${key}.${name}\``).join(", ");
  throw new MiniError(code, `Correct or remove unknown fields: ${paths}.`);
}

/** The site's origin, from `url` or from the name it has in @farm.js/core. */
export function readOrigin({ url, metadataBase }: Fields): string {
  const code = "INVALID_OPTIONS";
  if (url !== undefined && metadataBase !== undefined) {
    throw new MiniError(code, "Set `metadata.url` or `metadata.metadataBase`, not both.");
  }
  const value = url ?? metadataBase;
  const source = value instanceof URL ? value.href : value;
  if (typeof source === "string" && /^https?:\/\/[^\s/?#@\\]+\/?$/i.test(source)) {
    const parsed = URL.parse(source);
    if (parsed && /^[a-z0-9.[\]:-]+$/i.test(parsed.hostname) && !/\p{Cc}/u.test(source))
      return parsed.origin;
  }
  const key = metadataBase === undefined ? "url" : "metadataBase";
  throw new MiniError(
    code,
    `Set \`metadata.${key}\` to an HTTP(S) origin without a path, such as https://example.org.`,
  );
}

export function readDate(value: unknown, key: string, code: Code = "INVALID_INPUT") {
  if (value === undefined) return;
  if (typeof value === "string" && DATE.test(value) && !Number.isNaN(Date.parse(value))) {
    // Date.parse rolls 2026-02-31 over to March instead of refusing it.
    const day = new Date(value.slice(0, 10)).getUTCDate();
    if (day === Number(value.slice(8, 10))) return value;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  throw new MiniError(code, `Set \`${key}\` to a Date or an ISO 8601 date such as 2026-12-31.`);
}

/** A full URL. One that starts with ./ is relative to the page, as in @farm.js/core. */
function readUrl(value: unknown, key: string, code: Code, base?: string, path?: string) {
  const source = value instanceof URL ? value.href : text(value, "metadata." + key, code);
  if (!source) return "";
  const nearby = path !== undefined && source.startsWith("./");
  const url = URL.parse(source, nearby ? base + path.replace(/\/*$/, "/") : base);
  if (!url) {
    const need = base ? "a URL" : "a full URL, or set `metadata.url` for the site";
    throw new MiniError(code, `Set \`metadata.${key}\` to ${need}.`);
  }
  if (nearby) url.pathname = url.pathname.replace(/(.)\/+$/, "$1");
  return url.href;
}

/** The title that a page or site gives itself, before any template. */
export function readTitle(title: unknown, code: Code = "INVALID_INPUT") {
  if (title === undefined) return;
  if (!record(title)) return text(title, "metadata.title", code);
  fields(title, "metadata.title", code, ["absolute", "default", "template"]);
  const name = title.absolute === undefined ? "default" : "absolute";
  return title[name] === undefined ? undefined : text(title[name], "metadata.title." + name, code);
}

/** The content of a robots tag. */
export function readRobots(robots: unknown, key = "metadata.robots", code: Code = "INVALID_INPUT") {
  if (robots === undefined) return "";
  if (!record(robots)) return text(robots, key, code);
  fields(robots, key, code, key === "metadata.robots" ? [...ROBOTS, "googleBot"] : ROBOTS);
  return ROBOTS.flatMap((name) => {
    const rule = robots[name];
    if (rule === undefined) return [];
    if (/[-_]/.test(name)) {
      return `${name}:${typeof rule === "number" ? rule : text(rule, `${key}.${name}`, code)}`;
    }
    if (typeof rule !== "boolean") {
      throw new MiniError(code, `Set \`${key}.${name}\` to true or false.`);
    }
    return rule ? name : name.startsWith("no") ? [] : "no" + name;
  }).join(", ");
}

function metaTag(name: string, content: string, attribute = "name") {
  return `<meta ${attribute}="${escapeText(name)}" content="${escapeText(content)}">`;
}

interface Context {
  /** Names that already have a meta tag in the document. */
  taken: ReadonlySet<string>;
  code: Code;
  siteUrl: ReadUrl;
  pageUrl: ReadUrl;
}

/**
 * Write the tags that @farm.js/core writes for the same metadata, except the ones that repeat the
 * page's title and description.
 */
function renderTags(metadata: Fields, { taken, code, siteUrl, pageUrl }: Context): string {
  let html = "";

  function meta(name: string, value: unknown, key = name, attribute?: string) {
    for (const item of list(value)) {
      const content = text(item, "metadata." + key, code);
      if (content && !taken.has(name)) html += metaTag(name, content, attribute);
    }
  }

  /** Each item is a URL or an object that describes one. */
  function items(value: unknown, key: string, names: readonly string[], main = "url") {
    return list(value).map((item) => {
      if (!record(item)) return { [main]: item };
      if (item[main] !== undefined) return fields(item, "metadata." + key, code, [main, ...names]);
      throw new MiniError(code, `Add \`${main}\` to \`metadata.${key}\`.`);
    });
  }

  function links(
    rel: string | undefined,
    value: unknown,
    key: string,
    names: readonly string[] = [],
    fixed: Record<string, string> = {},
    resolve = siteUrl,
  ) {
    for (const { url, rel: own = "icon", ...attributes } of items(value, key, names)) {
      const href = resolve(url, key);
      if (!href) continue;
      const kind = rel ?? text(own, `metadata.${key}.rel`, code);
      html += `<link rel="${escapeText(kind)}" href="${escapeText(href)}"`;
      for (const [name, part = ""] of Object.entries({ ...fixed, ...attributes })) {
        const content = text(part, `metadata.${key}.${name}`, code);
        if (content) html += ` ${name}="${escapeText(content)}"`;
      }
      html += ">";
    }
  }

  function size(value: unknown, key: string) {
    const pixels = typeof value === "string" ? Number(value) : value;
    if (typeof pixels === "number" && pixels > 0 && pixels < Infinity) return String(pixels);
    throw new MiniError(code, `Set \`metadata.${key}\` to a number of pixels such as 1200.`);
  }

  /** One tag for each part of an image, a video or a player. */
  function media(
    name: string,
    value: unknown,
    key: string,
    parts: Record<string, string | null>,
    attribute?: string,
  ) {
    const [main, ...names] = Object.keys(parts);
    if (taken.has(name)) return;
    for (const item of items(value, key, names, main)) {
      for (const [part, suffix] of Object.entries(parts)) {
        let content = item[part];
        if (content === undefined || suffix === null) continue;
        const where = part === "url" ? key : `${key}.${part}`;
        if (/url$/i.test(part)) content = siteUrl(content, where);
        else if (part in SIZE) content = size(content, where);
        meta(name + suffix, content, where, attribute);
      }
    }
  }

  /** Values under names that the app chooses. */
  function entries(value: unknown, key: string) {
    if (value === undefined) return [];
    const input = fields(value, "metadata." + key, code);
    for (const name of Object.keys(input)) text(name, "metadata." + key, code);
    return Object.entries(input);
  }

  function custom(value: unknown, key: string) {
    for (const [name, content] of entries(value, key)) {
      const values = list(content).map((item) => (typeof item === "number" ? String(item) : item));
      meta(name, values, `${key}.${name}`);
    }
  }

  const { robots, alternates = {}, icons, openGraph, twitter, verification = {} } = metadata;
  const words = list(metadata.keywords).map((word) => text(word, "metadata.keywords", code));
  meta("keywords", words.filter(Boolean).join(", "));
  meta("author", metadata.author);
  for (const author of list(metadata.authors)) {
    const { name, url } = fields(author, "metadata.authors", code, ["name", "url"]);
    meta("author", name, "authors.name");
    links("author", url, "authors.url");
  }
  meta("creator", metadata.creator);
  meta("publisher", metadata.publisher);

  const bot = record(robots) ? robots.googleBot : undefined;
  const rules = readRobots(robots, "metadata.robots", code);
  const botRules = readRobots(bot, "metadata.robots.googleBot", code);
  // A crawler follows the strictest tag, so these never compete with the shell's.
  if (rules) html += metaTag("robots", rules);
  if (botRules) html += metaTag("googlebot", botRules);

  const { canonical, languages, types } = fields(alternates, "metadata.alternates", code, [
    "canonical",
    "languages",
    "types",
  ]);
  links("canonical", canonical, "alternates.canonical", [], {}, pageUrl);
  for (const [hreflang, value] of entries(languages, "alternates.languages")) {
    links("alternate", value, "alternates.languages", ["title"], { hreflang }, pageUrl);
  }
  for (const [type, value] of entries(types, "alternates.types")) {
    links("alternate", value, "alternates.types", ["title"], { type });
  }

  if (record(icons)) {
    fields(icons, "metadata.icons", code, ["icon", "shortcut", "apple", "other"]);
    links("icon", icons.icon, "icons.icon", ICON);
    links("shortcut icon", icons.shortcut, "icons.shortcut", ICON);
    links("apple-touch-icon", icons.apple, "icons.apple", ICON);
    links(undefined, icons.other, "icons.other", ICON);
  } else links(undefined, icons, "icons", ICON);
  links("manifest", metadata.manifest, "manifest");
  custom(metadata.other, "other");

  if (openGraph !== undefined) {
    const graph = fields(openGraph, "metadata.openGraph", code, OPEN_GRAPH);
    const property = (name: string, value: unknown, key: string) =>
      meta(name, value, "openGraph." + key, "property");
    const { url = "", publishedTime, modifiedTime } = graph;
    property("og:title", graph.title, "title");
    property("og:description", graph.description, "description");
    property("og:url", siteUrl(url, "openGraph.url"), "url");
    property("og:site_name", graph.siteName, "siteName");
    property("og:type", graph.type ?? "website", "type");
    property("og:locale", graph.locale, "locale");
    media("og:image", graph.images ?? graph.image, "openGraph.images", IMAGE, "property");
    media("og:video", graph.videos, "openGraph.videos", VIDEO, "property");
    if (graph.type === "article") {
      const date = (value: unknown, key: string) =>
        readDate(value, "metadata.openGraph." + key, code);
      property("article:published_time", date(publishedTime, "publishedTime"), "publishedTime");
      property("article:modified_time", date(modifiedTime, "modifiedTime"), "modifiedTime");
      property("article:author", graph.authors, "authors");
      property("article:section", graph.section, "section");
      property("article:tag", graph.tags, "tags");
    }
  }

  if (twitter !== undefined) {
    const { images, players, ...card } = fields(twitter, "metadata.twitter", code, TWITTER);
    if (list(players).length) card.card ??= "player";
    for (const [name, value] of Object.entries(card)) {
      meta("twitter:" + name, value, "twitter." + name);
    }
    media("twitter:image", images, "twitter.images", CARD_IMAGE);
    media("twitter:player", players, "twitter.players", PLAYER);
  }

  const { google, bing, yandex, other } = fields(verification, "metadata.verification", code, [
    "google",
    "bing",
    "yandex",
    "other",
  ]);
  meta("google-site-verification", google, "verification.google");
  meta("msvalidate.01", bing, "verification.bing");
  meta("yandex-verification", yandex, "verification.yandex");
  custom(other, "verification.other");

  for (const schema of list(metadata.jsonLd)) {
    const json = JSON.stringify(fields(schema, "metadata.jsonLd", code));
    html += `<script type="application/ld+json">${json.replaceAll("<", "\\u003c")}</script>`;
  }
  return html;
}

/** Live pages usually set only a title and description, so the other tags never change. */
function isPlain(metadata: unknown): metadata is { title: string; description?: unknown } {
  if (!record(metadata) || typeof metadata.title !== "string") return false;
  for (const name in metadata) if (name !== "title" && name !== "description") return false;
  return true;
}

/** The names of the meta tags in an app's own shell. */
export function readMetaNames(shell: string): Set<string> {
  const tags = shell.matchAll(/<meta\s[^>]*?\b(?:name|property)\s*=\s*["']?([^\s"'>]+)/gi);
  return new Set(Array.from(tags, ([, name]) => name!));
}

/**
 * Check the site's metadata and write its tags once, then describe one page at a time. Page fields
 * go over the site's as a page goes over its layout in @farm.js/core. Names in `taken` get no
 * second meta tag.
 */
export function createHead(input: unknown, taken: ReadonlySet<string>) {
  const site: Fields = {};
  let base: string | undefined;
  let template: string | undefined;
  let siteTags = "";
  if (input !== undefined) {
    const code = "INVALID_OPTIONS";
    Object.assign(site, fields(input, "metadata", code, SITE_FIELDS));
    const { url, metadataBase, title, description } = site;
    if (url !== undefined || metadataBase !== undefined) base = readOrigin(site);
    if (description !== undefined) text(description, "metadata.description", code);
    readTitle(title, code);
    if (record(title) && title.template !== undefined) {
      template = text(title.template, "metadata.title.template", code);
      if (!template.includes("%s")) {
        throw new MiniError(code, "Mark the page's title with %s in `metadata.title.template`.");
      }
    }
    // Like @farm.js/core, describe every page in Open Graph tags even if nobody sets openGraph.
    site.openGraph = nest({}, site.openGraph);
    const siteUrl: ReadUrl = (value, key) => readUrl(value, key, code, base);
    siteTags = renderTags(site, { taken, code, siteUrl, pageUrl: siteUrl });
  }

  const wrap = (title: string) => (template ? template.split("%s").join(title) : title);

  /** Put the tags that repeat a page's title and description before the others. */
  function summarize(title: string, { description, openGraph }: Fields, others: string) {
    const summary =
      description === undefined ? undefined : text(description, "metadata.description");
    const graph = record(openGraph) ? openGraph : { title: null, description: null };
    const repeat = (name: string, content?: string, attribute?: string) =>
      content && !taken.has(name) ? metaTag(name, content, attribute) : "";
    let tags = repeat("description", summary);
    if (graph.title === undefined) tags += repeat("og:title", title, "property");
    if (graph.description === undefined) tags += repeat("og:description", summary, "property");
    return { title, description: summary, tags: tags + others };
  }

  return function describe(input: unknown, placement?: Placement) {
    if (!placement && isPlain(input)) {
      const title = wrap(text(input.title, "metadata.title"));
      const { description } = "description" in input ? input : site;
      return summarize(title, { description, openGraph: site.openGraph }, siteTags);
    }
    const code = "INVALID_INPUT";
    const own: Fields = input === undefined ? {} : fields(input, "metadata", code, PAGE_FIELDS);
    const exact = record(own.title) && own.title.absolute !== undefined;
    let title = readTitle(own.title);
    if (title === undefined) title = text(readTitle(site.title), "metadata.title");
    else if (!exact) title = wrap(title);

    const jsonLd = [...list(site.jsonLd), ...list(own.jsonLd)];
    let metadata: Fields = { ...site, ...own, jsonLd };
    for (const key of NESTED) metadata[key] = nest(site[key], own[key]);
    const siteUrl: ReadUrl = (value, key) => readUrl(value, key, code, base);
    const pageUrl: ReadUrl = (value, key) => readUrl(value, key, code, base, placement?.path);
    if (placement) metadata = placement.complete(metadata, own, pageUrl);
    return summarize(title, metadata, renderTags(metadata, { taken, code, siteUrl, pageUrl }));
  };
}
