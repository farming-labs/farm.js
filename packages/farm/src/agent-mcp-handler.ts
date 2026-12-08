/**
 * The protocol side of the default MCP server (`agent.mcp`, see `agent-mcp.ts`): stateless
 * Streamable HTTP with JSON responses, and three read-only tools over the app's public pages.
 * A small JSON-RPC implementation rather than the MCP SDK, so apps that never receive an
 * MCP request carry no SDK.
 *
 * Kept free of Node built-ins: the production server runs on edge runtimes too.
 */
import {
  FARM_DEFAULT_MCP_CACHE_TTL_MS,
  FARM_DEFAULT_MCP_DESCRIPTION,
  FARM_DEFAULT_MCP_PROTOCOL_VERSIONS,
  FARM_DEFAULT_MCP_RESOURCE_TEMPLATES,
  FARM_DEFAULT_MCP_TOOLS,
  parseFarmPageResourceUri,
  resolveFarmDefaultMCPI18n,
  toFarmPageResourceUri,
  type FarmDefaultMCPI18n,
  type FarmDefaultMCPPage,
} from "./agent-mcp";
import {
  FARM_SKILL_URI_SCHEME,
  inferFarmSkillMimeType,
  parseFarmSkillMarkdown,
  parseFarmSkillResourceUri,
  toFarmSkillResourceUri,
  type FarmStaticSkill,
} from "./agent-skills";
import { stripFarmBasePath } from "./base-path";
import { resolveFarmLocalePath, type FarmLocalePathConfig } from "./i18n/routing";
import { resolveFarmAgentOrigin } from "./llms-txt";
import {
  computeFarmMCPCatalogETag,
  FARM_MCP_CACHE_TTL_HEADER,
  FARM_MCP_CATALOG_ETAG_HEADER,
} from "./mcp-catalog";

const INSTRUCTIONS =
  "This server reads the site's public pages and skills. Call list_pages or search_pages to find a page, " +
  "then read_page (or read page:// and skill:// resources) to get Markdown content. It cannot change anything.";
// Tool arguments are a path or a short query; anything larger is not a request for this server.
const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH = 16;
const READ_TIMEOUT_MS = 30_000;
// The MCP Skills extension: skills/list and skills/get publish each skill file's digest and byte
// size, so a client such as mcpfs can verify every read.
const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
const SKILLS_PAGE_SIZE = 50;

export interface FarmDefaultMCPContext {
  server: { name: string; version: string; title?: string };
  /** The app's public pages for this request's origin. */
  listPages: () => FarmDefaultMCPPage[] | Promise<FarmDefaultMCPPage[]>;
  /** Optional Agent Skills exposed via `skill://` resources with SHA-256 digests. */
  listSkills?: () => FarmStaticSkill[] | Promise<FarmStaticSkill[]>;
  /** Reads a Markdown URL anonymously; null when the page does not answer with Markdown. */
  readMarkdown: (url: string) => Promise<string | null>;
  basePath?: string;
  /** The app's i18n routing, so a listed page's localized URL reads that page. */
  i18n?: FarmDefaultMCPI18n;
  /**
   * The root layout's `metadataBase`, which `listPages` links to, so `read_page` also takes a
   * URL on its origin. Only the path is read from it; pages are always read from this server.
   */
  metadataBase?: unknown;
  /** Recommended client resource cache TTL in milliseconds (defaults to 30000). */
  cacheTtlMs?: number;
}

type JSONRPCId = string | number | null;

interface JSONRPCError {
  code: number;
  message: string;
}

class FarmMCPRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
// Transport-level and resource failures, as the MCP specification and SDK send them.
const TRANSPORT_ERROR = -32000;
const RESOURCE_NOT_FOUND = -32002;

interface RequestMeta {
  catalogEtag?: string;
}

/**
 * Answers one request to the default MCP endpoint: stateless Streamable HTTP, JSON
 * responses, no sessions, and no server-initiated stream (GET answers 405).
 */
export async function handleFarmDefaultMCPRequest(
  request: Request,
  context: FarmDefaultMCPContext,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "POST") {
    return transportError(405, "Method not allowed. Send MCP requests with POST.", {
      Allow: "POST",
    });
  }
  // A browser page on another origin must not drive the server (MCP's DNS-rebinding rule).
  const origin = request.headers.get("origin");
  if (origin && !isSameOrigin(origin, request.url)) {
    return transportError(403, "Cross-origin requests are not allowed.");
  }
  const protocolHeader = request.headers.get("mcp-protocol-version");
  if (
    protocolHeader &&
    !(FARM_DEFAULT_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(protocolHeader.trim())
  ) {
    return transportError(
      400,
      `Unsupported MCP-Protocol-Version: ${protocolHeader.slice(0, 32)}. Supported: ${FARM_DEFAULT_MCP_PROTOCOL_VERSIONS.join(", ")}.`,
    );
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(?:;|$)/i.test(contentType.trim())) {
    return transportError(415, "Content-Type must be application/json.");
  }

  const text = await readBody(request);
  if (text === null) return transportError(413, "The request body is too large.");
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return json(400, rpcError(null, { code: PARSE_ERROR, message: "Parse error." }));
  }

  const ttlMs = resolveTtlMs(context);
  const meta: RequestMeta = {};

  if (Array.isArray(message)) {
    if (message.length === 0 || message.length > MAX_BATCH) {
      return json(
        400,
        rpcError(null, { code: INVALID_REQUEST, message: "Invalid batch of JSON-RPC messages." }),
      );
    }
    const replies = (
      await Promise.all(message.map((item) => answerMessage(item, request, context, meta)))
    ).filter((reply) => reply !== undefined);
    return replies.length
      ? json(200, replies, mcpResponseHeaders(ttlMs, meta.catalogEtag))
      : new Response(null, { status: 202 });
  }
  const reply = await answerMessage(message, request, context, meta);
  return reply === undefined
    ? new Response(null, { status: 202 })
    : json(200, reply, mcpResponseHeaders(ttlMs, meta.catalogEtag));
}

function resolveTtlMs(context: FarmDefaultMCPContext): number {
  return typeof context.cacheTtlMs === "number" &&
    Number.isFinite(context.cacheTtlMs) &&
    context.cacheTtlMs >= 0
    ? Math.floor(context.cacheTtlMs)
    : FARM_DEFAULT_MCP_CACHE_TTL_MS;
}

function mcpResponseHeaders(ttlMs: number, catalogEtag?: string): Record<string, string> {
  return {
    [FARM_MCP_CACHE_TTL_HEADER]: String(ttlMs),
    ...(catalogEtag ? { [FARM_MCP_CATALOG_ETAG_HEADER]: catalogEtag } : {}),
  };
}

/** One JSON-RPC message's reply, or undefined for a notification or a response. */
async function answerMessage(
  message: unknown,
  request: Request,
  context: FarmDefaultMCPContext,
  meta: RequestMeta,
): Promise<unknown> {
  if (!isRecord(message) || message.jsonrpc !== "2.0") {
    return rpcError(readId(message), { code: INVALID_REQUEST, message: "Invalid Request." });
  }
  const hasId = "id" in message;
  if (typeof message.method !== "string") {
    // A response to a server request this server never sends; nothing to answer.
    if (hasId && ("result" in message || "error" in message)) return undefined;
    return rpcError(readId(message), { code: INVALID_REQUEST, message: "Invalid Request." });
  }
  if (!hasId) return undefined; // Notifications, such as notifications/initialized.
  const id = readId(message);
  if (id === undefined) {
    return rpcError(null, { code: INVALID_REQUEST, message: "Invalid Request id." });
  }
  try {
    const result = await dispatch(message.method, message.params, request, context, meta);
    return { jsonrpc: "2.0", id, result };
  } catch (error) {
    if (error instanceof FarmMCPRequestError) {
      return rpcError(id, { code: error.code, message: error.message });
    }
    return rpcError(id, { code: INTERNAL_ERROR, message: "Internal error." });
  }
}

async function dispatch(
  method: string,
  params: unknown,
  request: Request,
  context: FarmDefaultMCPContext,
  meta: RequestMeta,
): Promise<unknown> {
  switch (method) {
    case "initialize": {
      const requested = isRecord(params) ? params.protocolVersion : undefined;
      const protocolVersion =
        typeof requested === "string" &&
        (FARM_DEFAULT_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : FARM_DEFAULT_MCP_PROTOCOL_VERSIONS[0];
      const skills = context.listSkills ? await context.listSkills() : [];
      return {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
          ...(skills.length > 0 ? { extensions: { [SKILLS_EXTENSION]: {} } } : {}),
        },
        serverInfo: {
          name: context.server.name,
          version: context.server.version,
          ...(context.server.title ? { title: context.server.title } : {}),
          description: FARM_DEFAULT_MCP_DESCRIPTION,
        },
        instructions: INSTRUCTIONS,
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: FARM_DEFAULT_MCP_TOOLS };
    case "tools/call":
      return callTool(params, request, context);
    case "resources/list":
      return listResources(context, meta);
    case "resources/templates/list":
      return { resourceTemplates: FARM_DEFAULT_MCP_RESOURCE_TEMPLATES };
    case "resources/read":
      return readResource(params, request, context);
    case "skills/list":
      return listSkillEntries(params, context);
    case "skills/get":
      return getSkillEntry(params, context);
    default:
      throw new FarmMCPRequestError(METHOD_NOT_FOUND, `Method not found: ${method.slice(0, 64)}`);
  }
}

async function listResources(context: FarmDefaultMCPContext, meta: RequestMeta) {
  const [pages, skills] = await Promise.all([
    context.listPages(),
    context.listSkills ? context.listSkills() : Promise.resolve<FarmStaticSkill[]>([]),
  ]);
  const resources: Array<Record<string, unknown>> = pages.map((page) => ({
    uri: toFarmPageResourceUri(page.path),
    name: page.path === "/" ? "index" : page.path.slice(1),
    title: page.title,
    ...(page.description ? { description: page.description } : {}),
    mimeType: "text/markdown",
  }));

  for (const skill of skills) {
    resources.push({
      uri: toFarmSkillResourceUri(skill.name, "SKILL.md"),
      name: `${skill.name}/SKILL.md`,
      ...(skill.title ? { title: skill.title } : { title: skill.name }),
      description: skill.description,
      mimeType: "text/markdown",
      _meta: {
        digest: skill.digest,
        skill: {
          name: skill.name,
          path: "SKILL.md",
          digest: skill.digest,
        },
      },
    });
    for (const file of skill.files ?? []) {
      resources.push({
        uri: toFarmSkillResourceUri(skill.name, file.path),
        name: `${skill.name}/${file.path}`,
        description: `Supporting file ${file.path} for skill ${skill.name}`,
        mimeType: file.mimeType ?? inferFarmSkillMimeType(file.path),
        _meta: {
          digest: file.digest,
          skill: {
            name: skill.name,
            path: file.path,
            digest: file.digest,
          },
        },
      });
    }
  }

  meta.catalogEtag = computeFarmMCPCatalogETag({
    server: { name: context.server.name, version: context.server.version },
    tools: FARM_DEFAULT_MCP_TOOLS.map((tool) => tool.name),
    pages: pages.map((page) => [page.path, page.title]),
    skills: skills.map((skill) => [
      skill.name,
      skill.digest,
      ...(skill.files ?? []).map((file) => `${file.path}:${file.digest}`),
    ]),
  });

  return { resources };
}

async function listSkillEntries(params: unknown, context: FarmDefaultMCPContext) {
  const cursor = isRecord(params) ? params.cursor : undefined;
  // The cursor is the offset of the next page; a skill's files are never split across pages.
  const start = cursor === undefined ? 0 : Number(cursor);
  if (
    cursor !== undefined &&
    (typeof cursor !== "string" || !/^[1-9]\d{0,8}$/.test(cursor) || start % SKILLS_PAGE_SIZE !== 0)
  ) {
    throw new FarmMCPRequestError(INVALID_PARAMS, "Invalid skills/list cursor.");
  }
  const skills = context.listSkills ? await context.listSkills() : [];
  const end = start + SKILLS_PAGE_SIZE;
  return {
    resultType: "complete",
    skills: skills.slice(start, end).map(toSkillEntry),
    ...(end < skills.length ? { nextCursor: String(end) } : {}),
    ttlMs: resolveTtlMs(context),
    cacheScope: "public",
  };
}

async function getSkillEntry(params: unknown, context: FarmDefaultMCPContext) {
  const uri = isRecord(params) ? params.uri : undefined;
  if (typeof uri !== "string" || !uri) {
    throw new FarmMCPRequestError(INVALID_PARAMS, "skills/get needs the uri of a SKILL.md.");
  }
  const skills = context.listSkills ? await context.listSkills() : [];
  const skill = skills.find((entry) => toFarmSkillResourceUri(entry.name, "SKILL.md") === uri);
  if (!skill) {
    throw new FarmMCPRequestError(INVALID_PARAMS, `No skill is served at ${uri.slice(0, 128)}.`);
  }
  return {
    resultType: "complete",
    skill: toSkillEntry(skill),
    ttlMs: resolveTtlMs(context),
    cacheScope: "public",
  };
}

/**
 * A skill's extension entry: its frontmatter, and every file with the digest and byte size of
 * what resources/read serves.
 */
function toSkillEntry(skill: FarmStaticSkill) {
  const uri = toFarmSkillResourceUri(skill.name, "SKILL.md");
  const frontmatter = parseFarmSkillMarkdown(skill.content);
  return {
    uri,
    frontmatter: {
      name: frontmatter.name ?? skill.name,
      description: frontmatter.description ?? skill.description,
      ...(frontmatter.title ? { title: frontmatter.title } : {}),
    },
    resources: [
      { uri, digest: skill.digest, size: byteLength(skill.content) },
      ...(skill.files ?? []).map((file) => ({
        uri: toFarmSkillResourceUri(skill.name, file.path),
        digest: file.digest,
        size: byteLength(file.content),
      })),
    ],
  };
}

function byteLength(content: string | Uint8Array): number {
  return typeof content === "string"
    ? new TextEncoder().encode(content).byteLength
    : content.byteLength;
}

async function readResource(params: unknown, request: Request, context: FarmDefaultMCPContext) {
  if (!isRecord(params) || typeof params.uri !== "string" || !params.uri.trim()) {
    throw new FarmMCPRequestError(INVALID_PARAMS, "resources/read needs a resource uri.");
  }
  const uri = params.uri.trim();

  if (uri.startsWith(FARM_SKILL_URI_SCHEME)) {
    const parsed = parseFarmSkillResourceUri(uri);
    if (!parsed) {
      throw new FarmMCPRequestError(INVALID_PARAMS, `Invalid skill URI: ${uri.slice(0, 128)}`);
    }
    const skills = context.listSkills ? await context.listSkills() : [];
    const skill = skills.find((entry) => entry.name === parsed.name);
    if (!skill) {
      throw new FarmMCPRequestError(RESOURCE_NOT_FOUND, `Resource not found: ${uri.slice(0, 128)}`);
    }
    if (parsed.path === "SKILL.md" || parsed.path === "skill.md") {
      return {
        contents: [
          {
            uri: toFarmSkillResourceUri(skill.name, "SKILL.md"),
            mimeType: "text/markdown",
            text: skill.content,
            _meta: {
              digest: skill.digest,
              skill: {
                name: skill.name,
                path: "SKILL.md",
                digest: skill.digest,
              },
            },
          },
        ],
      };
    }
    const file = skill.files?.find((entry) => entry.path === parsed.path);
    if (!file) {
      throw new FarmMCPRequestError(RESOURCE_NOT_FOUND, `Resource not found: ${uri.slice(0, 128)}`);
    }
    const mimeType = file.mimeType ?? inferFarmSkillMimeType(file.path);
    return {
      contents: [
        {
          uri: toFarmSkillResourceUri(skill.name, file.path),
          mimeType,
          ...(typeof file.content === "string"
            ? { text: file.content }
            : { blob: bytesToBase64(file.content) }),
          _meta: {
            digest: file.digest,
            skill: {
              name: skill.name,
              path: file.path,
              digest: file.digest,
            },
          },
        },
      ],
    };
  }

  const rawPagePath = parseFarmPageResourceUri(uri);
  const candidate = rawPagePath ?? uri;
  const pagePath = toPagePath(
    candidate,
    request.url,
    context.metadataBase,
    context.basePath,
    resolveFarmDefaultMCPI18n(context.i18n, context.basePath),
  );
  const pages = await context.listPages();
  const page = pagePath ? pages.find((entry) => entry.path === pagePath) : undefined;
  if (!page) {
    throw new FarmMCPRequestError(RESOURCE_NOT_FOUND, `Resource not found: ${uri.slice(0, 128)}`);
  }
  const markdown = await readWithTimeout(context.readMarkdown, page.markdownUrl);
  if (markdown === null) {
    throw new FarmMCPRequestError(
      INTERNAL_ERROR,
      `${page.path} did not answer with Markdown. Try again later.`,
    );
  }
  return {
    contents: [
      {
        uri: toFarmPageResourceUri(page.path),
        mimeType: "text/markdown",
        text: markdown,
      },
    ],
  };
}

async function callTool(
  params: unknown,
  request: Request,
  context: FarmDefaultMCPContext,
): Promise<unknown> {
  if (!isRecord(params) || typeof params.name !== "string") {
    throw new FarmMCPRequestError(INVALID_PARAMS, "tools/call needs a tool name.");
  }
  const tool = FARM_DEFAULT_MCP_TOOLS.find(({ name }) => name === params.name);
  if (!tool) {
    throw new FarmMCPRequestError(INVALID_PARAMS, `Unknown tool: ${params.name.slice(0, 64)}`);
  }
  const args = params.arguments ?? {};
  // Argument problems are tool errors, so the model sees them and can correct the call.
  if (!isRecord(args)) return toolError("Arguments must be an object.");
  const allowed = new Set(Object.keys(tool.inputSchema.properties));
  const unknown = Object.keys(args).find((key) => !allowed.has(key));
  if (unknown) return toolError(`Unknown argument: ${unknown.slice(0, 64)}.`);

  if (tool.name === "list_pages") return pagesResult(await context.listPages());

  if (tool.name === "search_pages") {
    const query = args.query;
    if (typeof query !== "string" || !query.trim() || query.length > 200) {
      return toolError("query must be a non-empty string of at most 200 characters.");
    }
    const limit = args.limit ?? 10;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      return toolError("limit must be a whole number from 1 to 50.");
    }
    return pagesResult(searchPages(await context.listPages(), query, limit));
  }

  const path = args.path;
  if (typeof path !== "string" || !path.trim() || path.length > 2048) {
    return toolError('path must be a page path such as "/about".');
  }
  const pagePath = toPagePath(
    path,
    request.url,
    context.metadataBase,
    context.basePath,
    resolveFarmDefaultMCPI18n(context.i18n, context.basePath),
  );
  const pages = await context.listPages();
  const page = pagePath ? pages.find((candidate) => candidate.path === pagePath) : undefined;
  if (!page) {
    return toolError(
      `No public page at ${JSON.stringify(path.slice(0, 200))}. Call list_pages for the pages this server can read.`,
    );
  }
  const markdown = await readWithTimeout(context.readMarkdown, page.markdownUrl);
  if (markdown === null) {
    return toolError(`${page.path} did not answer with Markdown. Try again later.`);
  }
  return { content: [{ type: "text", text: markdown }] };
}

function pagesResult(pages: FarmDefaultMCPPage[]) {
  const structured = {
    pages: pages.map(({ path, title, url, description }) => ({
      path,
      title,
      url,
      ...(description ? { description } : {}),
    })),
  };
  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

function toolError(text: string) {
  return { content: [{ type: "text", text }], isError: true };
}

function searchPages(
  pages: FarmDefaultMCPPage[],
  query: string,
  limit: number,
): FarmDefaultMCPPage[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 16);
  return pages
    .map((page) => {
      const title = page.title.toLowerCase();
      const rest = `${page.description ?? ""} ${page.path}`.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (title.includes(term)) score += 2;
        else if (rest.includes(term)) score += 1;
        else return null;
      }
      return { page, score };
    })
    .filter((match): match is { page: FarmDefaultMCPPage; score: number } => match !== null)
    .sort(
      (left, right) => right.score - left.score || left.page.path.localeCompare(right.page.path),
    )
    .slice(0, limit)
    .map(({ page }) => page);
}

/**
 * A page path from what an agent passes: a path, a `.md` mirror path, or a URL on this
 * request's origin or on the `metadataBase` origin list_pages links to. Any other origin names
 * no page. Only the path is kept: a listed page is read from this server, never from the URL's
 * origin. Pages are listed in the default locale, so another locale's URL names no listed page.
 */
function toPagePath(
  input: string,
  requestUrl: string,
  metadataBase: unknown,
  basePath?: string,
  i18n?: FarmLocalePathConfig,
): string | null {
  let url: URL;
  try {
    url = new URL(input.trim(), requestUrl);
  } catch {
    return null;
  }
  const requestOrigin = new URL(requestUrl).origin;
  if (
    url.origin !== requestOrigin &&
    url.origin !== resolveFarmAgentOrigin(metadataBase, requestOrigin)
  ) {
    return null;
  }
  let path = url.pathname;
  try {
    path = decodeURI(path);
  } catch {
    return null;
  }
  if (i18n) {
    // Strips the base path, then the locale.
    const match = resolveFarmLocalePath(path, i18n);
    if (match.explicit && match.locale !== i18n.defaultLocale) return null;
    path = match.pathname;
  } else {
    path = stripFarmBasePath(path, basePath);
  }
  if (path === "/index.md") return "/";
  if (path.toLowerCase().endsWith(".md")) path = path.slice(0, -3) || "/";
  return path.length > 1 ? path.replace(/\/+$/, "") || "/" : path;
}

async function readWithTimeout(
  read: (url: string) => Promise<string | null>,
  url: string,
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, READ_TIMEOUT_MS, null);
  });
  try {
    return await Promise.race([read(url), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** The body as text, or null past the size limit. */
async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    await request.body?.cancel().catch(() => {});
    return null;
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function isSameOrigin(origin: string, requestUrl: string): boolean {
  try {
    return new URL(origin).host === new URL(requestUrl).host;
  } catch {
    return false;
  }
}

function readId(message: unknown): JSONRPCId | undefined {
  if (!isRecord(message)) return null;
  const { id } = message;
  return typeof id === "string" || (typeof id === "number" && Number.isFinite(id)) || id === null
    ? id
    : undefined;
}

function rpcError(id: JSONRPCId | undefined, error: JSONRPCError) {
  return { jsonrpc: "2.0", id: id ?? null, error };
}

function json(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function transportError(
  status: number,
  message: string,
  headers: Record<string, string> = {},
): Response {
  const response = json(status, rpcError(null, { code: TRANSPORT_ERROR, message }));
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
