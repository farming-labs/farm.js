import { readSection } from "./markdown.js";
import { publicFile, type Answer, type PublicFile } from "./response.js";
import { createSearch } from "./search.js";
import type { ReadableListing, Site } from "./site.js";
import { record } from "./text.js";

// A stateless, read-only MCP server with the same tools as @farm.js/core, without the SDK.
// Since 2026-07-28 every request names its version. Older clients open with `initialize`.
const CURRENT = "2026-07-28";
const HANDSHAKE = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSIONS = [CURRENT, ...HANDSHAKE];
const META = "io.modelcontextprotocol/";
const VERSION = "1.0.0";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH = 16;
const CARD_TYPE = "application/mcp-server-card+json";
export const MCP_DESCRIPTION =
  "Read-only access to this site's public pages: list, search and read them as Markdown.";

const TRANSPORT_ERROR = -32000;
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;
// The tools change only with a new version of Mini, so any client or cache can keep the list.
const CACHEABLE = { ttlMs: 60 * 60 * 1000, cacheScope: "public" };

const text = { type: "string" };
const describePages = (more: Record<string, object> = {}) => ({
  type: "object",
  properties: {
    pages: {
      type: "array",
      items: {
        type: "object",
        properties: { path: text, title: text, url: text, description: text, ...more },
        required: ["path", "title", "url"],
      },
    },
  },
  required: ["pages"],
});

const tools = [
  {
    name: "list_pages",
    title: "List pages",
    description:
      "List this site's public pages with each page's path, title, URL and description. Pass a path to read_page to read it as Markdown.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: describePages(),
  },
  {
    name: "search_pages",
    title: "Search pages",
    description:
      "Search this site's public pages with keywords or a question. Returns the best match first. The first ten can have an excerpt and the section to pass to read_page.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: 'Such as "getting started" or "How do I deploy?".',
        },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    outputSchema: describePages({ section: text, excerpt: text }),
  },
  {
    name: "read_page",
    title: "Read a page",
    description:
      "Read one public page as Markdown. For a long page, set outline to list its sections and their sizes, then section to read one.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          description: "A path from list_pages or search_pages, or the page's full URL.",
        },
        section: {
          type: "string",
          minLength: 1,
          description: "Read only this section: an id from search_pages or the outline.",
        },
        outline: { type: "boolean", description: "List the sections instead of the text." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
].map((tool) => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } }));

/** The reverse-DNS name that server cards require. An IP address has no domain to reverse. */
function serverName(host: string) {
  return (/:|^[\d.]+$/.test(host) ? "local" : host.split(".").reverse().join(".")) + "/docs";
}

/** The documents that let an agent find the endpoint from the origin alone. */
export function describeMcp(base: string, title: string): Record<string, () => PublicFile> {
  const host = new URL(base).hostname;
  const details = { description: MCP_DESCRIPTION, version: VERSION };
  const card = {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: serverName(host),
    title,
    ...details,
    websiteUrl: base + "/",
    remotes: [{ type: "streamable-http", url: base + "/mcp", supportedProtocolVersions: VERSIONS }],
  };
  const entry = {
    identifier: `urn:air:${encodeURIComponent(host)}:mcp:docs`,
    type: CARD_TYPE,
    url: base + "/mcp/server-card",
    displayName: title,
    ...details,
  };
  const catalog = { specVersion: "1.0", entries: [entry] };
  const serve = (value: unknown, type: string) => () =>
    publicFile(JSON.stringify(value), type, { "Access-Control-Allow-Origin": "*" });
  return {
    "/mcp/server-card": serve(card, CARD_TYPE),
    "/.well-known/ai-catalog.json": serve(catalog, "application/ai-catalog+json"),
    // Crawlers for Agentic Resource Discovery read the same entries here.
    "/.well-known/ard.json": serve(catalog, "application/json"),
  };
}

const failure = (id: unknown, code: number, message: string, data?: object) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message, ...(data && { data }) },
});
// The model sees a tool error and can correct its call.
const toolError = (text: string) => ({ content: [{ type: "text", text }], isError: true });

/** What the endpoint needs from a request, in Node.js or on the Web platform. */
export interface McpRequest {
  method: string | undefined;
  host: string | undefined;
  header(name: string): string | undefined;
  /** The body as text, or undefined past the limit. */
  read(limit: number): Promise<string | undefined>;
}

/** A header can carry a name that isn't plain ASCII as Base64. */
function decodeName(value: string | undefined) {
  const encoded = value && /^=\?base64\?(.*)\?=$/.exec(value)?.[1];
  return encoded === undefined || encoded === ""
    ? value
    : Buffer.from(encoded, "base64").toString();
}

export function createMcp({ base, name, readable }: Site) {
  const search = createSearch(readable);
  const server = { name: serverName(new URL(base).hostname), title: name, version: VERSION };
  const about = {
    capabilities: { tools: {} },
    instructions:
      "Call search_pages with a question to find a page, then read_page with its path and section. Call list_pages for every page.",
  };

  function pagesResult(pages: Pick<ReadableListing, "path" | "title" | "url" | "description">[]) {
    const structuredContent = { pages };
    return {
      content: [{ type: "text", text: JSON.stringify(structuredContent) }],
      structuredContent,
    };
  }

  const summarize = ({ path, title, url, description }: ReadableListing) => ({
    path,
    title,
    url,
    description,
  });

  function callTool(tool: (typeof tools)[number], args: unknown) {
    if (!record(args)) return toolError("Pass the arguments as an object.");
    const allowed = Object.keys(tool.inputSchema.properties);
    if (Object.keys(args).some((key) => !allowed.includes(key))) {
      return toolError(`${tool.name} accepts ${allowed.join(", ") || "no arguments"}.`);
    }
    const { query, limit = 10, path, section, outline } = args as Record<string, unknown>;
    if (tool.name === "list_pages") return pagesResult(readable().map(summarize));
    if (tool.name === "search_pages") {
      if (typeof query !== "string" || !query.trim() || query.length > 200) {
        return toolError("Set query to between 1 and 200 characters.");
      }
      if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 50) {
        return toolError("Set limit to a whole number from 1 to 50.");
      }
      return pagesResult(
        search(query, limit as number).map(({ page, section, excerpt }) => ({
          ...summarize(page),
          section,
          excerpt,
        })),
      );
    }
    const url = typeof path === "string" && path.trim() ? URL.parse(path, base) : null;
    const wanted = url?.origin === base && url.pathname.replace(/(?<=.)\/$/, "");
    const page = readable().find((page) => page.path === wanted || page.markdown.path === wanted);
    if (!page) return toolError("No readable page has that path. Call list_pages for every path.");
    if (section !== undefined && (typeof section !== "string" || !section.trim())) {
      return toolError("Set section to an id from search_pages or the outline.");
    }
    if (outline !== undefined && typeof outline !== "boolean") {
      return toolError("Set outline to true or false.");
    }
    if (section === undefined && !outline) {
      return { content: [{ type: "text", text: page.markdown.content }] };
    }
    const part = readSection(page.markdown, outline ? null : (section as string));
    return part.status === 200
      ? { content: [{ type: "text", text: part.text }] }
      : toolError(part.text);
  }

  /** The reply to a client that opened with `initialize`. Notifications and responses get none. */
  function answer(message: unknown) {
    if (!record(message)) return failure(null, INVALID_REQUEST, "Send a JSON-RPC 2.0 request.");
    const { jsonrpc, id, method, params } = message as Record<string, unknown>;
    if (jsonrpc === "2.0" && method === undefined && ("result" in message || "error" in message)) {
      return;
    }
    if (jsonrpc === "2.0" && typeof method === "string" && id === undefined) return;
    if (
      jsonrpc !== "2.0" ||
      typeof method !== "string" ||
      (typeof id !== "string" && !Number.isFinite(id))
    ) {
      return failure(null, INVALID_REQUEST, "Send a JSON-RPC 2.0 request.");
    }
    const input = (record(params) ? params : {}) as Record<string, unknown>;
    const reply = (result: object) => ({ jsonrpc, id, result });
    if (method === "ping") return reply({});
    if (method === "initialize") {
      const requested = HANDSHAKE.find((version) => version === input.protocolVersion);
      return reply({ protocolVersion: requested ?? HANDSHAKE[0], serverInfo: server, ...about });
    }
    if (method === "tools/list") return reply({ tools });
    if (method !== "tools/call") return failure(id, METHOD_NOT_FOUND, "Method not found.");
    const tool = tools.find(({ name }) => name === input.name);
    if (!tool) return failure(id, INVALID_PARAMS, "Call a tool from tools/list.");
    return reply(callTool(tool, input.arguments ?? {}));
  }

  /** The reply to a request that names its own version, with its HTTP status. */
  function answerCurrent(
    message: Record<string, unknown>,
    meta: Record<string, unknown>,
    header: McpRequest["header"],
  ): [status: number, value?: object] {
    const { jsonrpc, id, method, params } = message;
    if (jsonrpc !== "2.0" || typeof method !== "string") {
      return [400, failure(null, INVALID_REQUEST, "Send a JSON-RPC 2.0 request.")];
    }
    if (id === undefined) return [202];
    if (typeof id !== "string" && !Number.isFinite(id)) {
      return [400, failure(null, INVALID_REQUEST, "Send a JSON-RPC 2.0 request.")];
    }
    for (const key of ["protocolVersion", "clientCapabilities"]) {
      if (meta[META + key] === undefined) {
        return [400, failure(id, INVALID_PARAMS, `Add ${META + key} to params._meta.`)];
      }
    }
    const input = (record(params) ? params : {}) as Record<string, unknown>;
    const mirrored = {
      "Mcp-Method": method,
      ...(method === "tools/call" && { "Mcp-Name": input.name }),
    };
    for (const [key, value] of Object.entries(mirrored)) {
      const sent = header(key.toLowerCase());
      if (value !== undefined && (key === "Mcp-Name" ? decodeName(sent) : sent) !== value) {
        return [400, failure(id, HEADER_MISMATCH, `Set ${key} to the same value as the body.`)];
      }
    }
    const reply = (result: object): [number, object] => [
      200,
      {
        jsonrpc,
        id,
        result: { resultType: "complete", ...result, _meta: { [META + "serverInfo"]: server } },
      },
    ];
    if (method === "server/discover") {
      return reply({ supportedVersions: VERSIONS, ...about, ...CACHEABLE });
    }
    if (method === "tools/list") return reply({ tools, ...CACHEABLE });
    if (method !== "tools/call") {
      return [404, failure(id, METHOD_NOT_FOUND, "Method not found.")];
    }
    const tool = tools.find(({ name }) => name === input.name);
    if (!tool) return [200, failure(id, INVALID_PARAMS, "Call a tool from tools/list.")];
    return reply(callTool(tool, input.arguments ?? {}));
  }

  return async function handle({ method, host, header, read }: McpRequest): Promise<Answer> {
    function send(status: number, value?: unknown, headers?: Record<string, string>): Answer {
      const body = value === undefined ? undefined : Buffer.from(JSON.stringify(value));
      return {
        status,
        headers: {
          "Cache-Control": "no-store",
          ...(body && { "Content-Type": "application/json", "Content-Length": body.length }),
          ...headers,
        },
        body,
      };
    }
    const refuse = (status: number, message: string, headers?: Record<string, string>) =>
      send(status, failure(null, TRANSPORT_ERROR, message), headers);

    if (method !== "POST") {
      return refuse(405, "Send MCP requests with POST.", { Allow: "POST" });
    }
    // A page on another host must not drive the server through a visitor's browser. Node sees
    // http behind a TLS proxy, so a different scheme alone proves nothing.
    const origin = header("origin");
    if (origin !== undefined && origin !== base && (!host || URL.parse(origin)?.host !== host)) {
      return refuse(403, "Cross-origin requests are not allowed.");
    }
    if (!/^application\/json\s*(?:;|$)/i.test(header("content-type") ?? "")) {
      return refuse(415, "Set Content-Type to application/json.");
    }
    const body = await read(MAX_BODY_BYTES);
    if (body === undefined) return refuse(413, "Send at most 64 KiB.");
    let input: unknown;
    try {
      input = JSON.parse(body);
    } catch {
      return send(400, failure(null, PARSE_ERROR, "Send valid JSON."));
    }

    const version = header("mcp-protocol-version");
    const message = record(input) ? input : {};
    const id = typeof message.id === "string" || Number.isFinite(message.id) ? message.id : null;
    const params = record(message.params) ? message.params : {};
    const meta = record(params._meta) ? params._meta : {};
    const claimed = meta[META + "protocolVersion"];
    if (claimed !== undefined && claimed !== version) {
      const wanted = "Set MCP-Protocol-Version to the same value as the body.";
      return send(400, failure(id, HEADER_MISMATCH, wanted));
    }
    if (version !== undefined && !VERSIONS.includes(version)) {
      const data = { supported: VERSIONS, requested: version };
      const wanted = `Use MCP-Protocol-Version ${VERSIONS.join(", ")}.`;
      return send(400, failure(id, UNSUPPORTED_VERSION, wanted, data));
    }
    if (version === CURRENT) {
      if (!record(input)) {
        return send(400, failure(null, INVALID_REQUEST, "Send one JSON-RPC 2.0 request."));
      }
      return send(...answerCurrent(input, meta, header));
    }

    const messages: unknown[] = Array.isArray(input) ? input : [input];
    if (!messages.length || messages.length > MAX_BATCH) {
      return send(400, failure(null, INVALID_REQUEST, `Send 1 to ${MAX_BATCH} messages.`));
    }
    const replies = messages.map(answer).filter((reply) => reply !== undefined);
    const [first] = replies;
    if (!first) return send(202);
    if (Array.isArray(input)) return send(200, replies);
    return send("error" in first && first.error.code === INVALID_REQUEST ? 400 : 200, first);
  };
}
