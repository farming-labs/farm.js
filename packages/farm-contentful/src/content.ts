import type { ContentRemoteDocument, ContentRemoteSource } from "@farm.js/content";
import { createClient, type ContentfulClientApi } from "contentful";

/** The slice of a Contentful entry the source reads; structural on purpose. */
interface ContentfulEntryLike {
  sys: { id: string };
  fields: Record<string, unknown>;
}

interface ContentfulQueryResult {
  items: ContentfulEntryLike[];
  total: number;
}

export interface ContentfulSourceOptions {
  /** Contentful content type ID to load, e.g. "post". */
  contentType: string;
  /**
   * Extra `getEntries` parameters: `order`, `include`, field filters. `skip`
   * and `content_type` are owned by the source; `limit` caps the total entries.
   */
  query?: Record<string, unknown>;
  /** Existing Contentful client. When provided, Farm does not construct its own. */
  client?: ContentfulClientApi<undefined>;
  /** Defaults to `CONTENTFUL_SPACE_ID`. */
  space?: string;
  /** Defaults to `CONTENTFUL_ACCESS_TOKEN` (`CONTENTFUL_PREVIEW_TOKEN` for the preview host). */
  accessToken?: string;
  /** Defaults to `CONTENTFUL_ENVIRONMENT`, then "master". */
  environment?: string;
  /** Set "preview.contentful.com" with a preview token to load drafts. */
  host?: string;
  /** Names the source in error messages. Defaults to `contentful:<contentType>`. */
  name?: string;
  /**
   * Entry identifier per document. Defaults to a string `fields.slug` when
   * present, falling back to `sys.id`.
   */
  id?: (entry: { sys: { id: string }; fields: Record<string, unknown> }) => string;
  /** Optional Markdown body per document, for `entry.body` and word counts. */
  body?: (fields: Record<string, unknown>) => string | undefined;
  /** Development re-fetch cadence in milliseconds. */
  refreshInterval?: number;
}

/** Contentful caps a single page at 1000 entries, and at 7 MB. */
const PAGE_SIZE = 1000;

/**
 * A `@farm.js/content` source that loads entries from Contentful, so a CMS
 * collection gets the same schema validation, transforms, and generated
 * server types as local files. Content is a build-time snapshot; point a
 * Contentful webhook at a deploy hook to rebuild on publish.
 */
export function contentfulSource(options: ContentfulSourceOptions): ContentRemoteSource {
  if (typeof options?.contentType !== "string" || !options.contentType.trim()) {
    throw new TypeError("contentfulSource() requires a `contentType`");
  }

  const name = options.name ?? `contentful:${options.contentType}`;
  const resolveId = options.id ?? defaultEntryId;

  // Resolved lazily so importing farm.config.ts without the env set only
  // fails when the collection actually loads, with an actionable message.
  let client: ContentfulClientApi<undefined> | undefined = options.client;
  const resolveClient = (): ContentfulClientApi<undefined> => {
    if (client) return client;
    const preview = options.host?.includes("preview") ?? false;
    const space = options.space ?? process.env.CONTENTFUL_SPACE_ID;
    const accessToken =
      options.accessToken ??
      (preview ? process.env.CONTENTFUL_PREVIEW_TOKEN : undefined) ??
      process.env.CONTENTFUL_ACCESS_TOKEN;
    if (!space || !accessToken) {
      throw new Error(
        `contentfulSource(${JSON.stringify(name)}) requires a space and access token. Set ` +
          "CONTENTFUL_SPACE_ID and CONTENTFUL_ACCESS_TOKEN, pass them to contentfulSource(), " +
          "or supply an existing client through `client`.",
      );
    }
    client = createClient({
      space,
      accessToken,
      environment: options.environment ?? process.env.CONTENTFUL_ENVIRONMENT ?? "master",
      ...(options.host ? { host: options.host } : {}),
    });
    return client;
  };

  return {
    kind: "remote",
    name,
    ...(options.refreshInterval !== undefined ? { refreshInterval: options.refreshInterval } : {}),
    async fetch(): Promise<readonly ContentRemoteDocument[]> {
      const resolved = resolveClient();
      const requestedLimit = options.query?.limit;
      const maximumEntries =
        typeof requestedLimit === "number" && Number.isFinite(requestedLimit)
          ? Math.max(Math.floor(requestedLimit), 0)
          : Infinity;
      if (maximumEntries === 0) return [];
      let pageSize = Math.min(maximumEntries, PAGE_SIZE);
      const entries: ContentfulEntryLike[] = [];

      // getEntries pages at most 1000 entries per call. `limit` caps the
      // TOTAL entries loaded - Contentful's own semantics for one call - and
      // the loop is bounded by `total` and by page progress, so a
      // misbehaving provider that repeats a page cannot spin config loading
      // forever.
      let skip = 0;
      for (;;) {
        const limit = Math.min(pageSize, maximumEntries - entries.length);
        let page: ContentfulQueryResult;
        try {
          page = (await resolved.getEntries({
            ...options.query,
            content_type: options.contentType,
            limit,
            skip,
          })) as unknown as ContentfulQueryResult;
        } catch (error) {
          // Long entries, or entries that link to others, fill a page before it has 1000.
          if (limit === 1 || !isResponseTooBig(error)) throw error;
          pageSize = Math.ceil(limit / 2);
          continue;
        }
        if (!page || !Array.isArray(page.items)) {
          throw new Error(
            `contentfulSource(${JSON.stringify(name)}) received a response without items`,
          );
        }
        entries.push(...page.items);
        if (entries.length >= maximumEntries) {
          entries.length = Math.min(entries.length, maximumEntries);
          break;
        }
        if (entries.length >= page.total || page.items.length === 0) break;
        skip += limit;
        if (skip >= page.total) break;
      }

      return entries.map((entry, index) => {
        if (!entry?.sys?.id || !entry.fields || typeof entry.fields !== "object") {
          throw new Error(
            `contentfulSource(${JSON.stringify(name)}) entry at index ${index} is missing sys.id or fields`,
          );
        }
        const id = resolveId(entry);
        if (typeof id !== "string" || !id) {
          throw new Error(
            `contentfulSource(${JSON.stringify(name)}) could not derive an id for entry ` +
              `${JSON.stringify(entry.sys.id)}; give entries a slug field or pass an \`id\` function`,
          );
        }
        const body = options.body?.(entry.fields);
        return {
          id,
          data: entry.fields,
          ...(typeof body === "string" ? { body } : {}),
        };
      });
    },
  };
}

/** The client puts the answer of Contentful, which has no error code of its own, into the message. */
function isResponseTooBig(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Response size too big");
}

function defaultEntryId(entry: { sys: { id: string }; fields: Record<string, unknown> }): string {
  const slug = entry.fields.slug;
  return typeof slug === "string" && slug ? slug : entry.sys.id;
}
