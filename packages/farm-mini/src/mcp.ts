import type { IncomingMessage, ServerResponse } from "node:http";
import { publicFile, type PublicFile } from "./response.js";
import type { ReadableListing, Site } from "./site.js";
import { record } from "./text.js";

// A stateless, read-only MCP server with the same tools as @farm.js/core, without the SDK.
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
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

const text = { type: "string" };
const outputSchema = {
  type: "object",
  properties: {
    pages: {
      type: "array",
      items: {
        type: "object",
        properties: { path: text, title: text, url: text, description: text },
        required: ["path", "title", "url"],
      },
    },
  },
  required: ["pages"],
};

const tools = [
  {
    name: "list_pages",
    title: "List pages",
    description:
      "List this site's public pages with each page's path, title, URL and description. Pass a path to read_page to read it as Markdown.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema,
  },
  {
    name: "search_pages",
    title: "Search pages",
    description:
      "Search this site's public pages by title, description, path and text. Every word of the query must match. Returns the best match first.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: 'Words to look for, such as "getting started".',
        },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    outputSchema,
  },
  {
    name: "read_page",
    title: "Read a page",
    description: "Read one public page as Markdown.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          description: "A path from list_pages or search_pages, or the page's full URL.",
        },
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

// Lowercasing every guide costs more than searching it, so keep the copy until the page changes.
const searchable = new WeakMap<ReadableListing, { title: string; summary: string; body: string }>();

function textOf(page: ReadableListing) {
  let text = searchable.get(page);
  if (!text) {
    text = {
      title: page.title.toLowerCase(),
      summary: `${page.description ?? ""} ${page.path}`.toLowerCase(),
      body: page.markdown.content.toLowerCase(),
    };
    searchable.set(page, text);
  }
  return text;
}

function search(pages: ReadableListing[], query: string, limit: number) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return pages
    .flatMap((page) => {
      const { title, summary, body } = textOf(page);
      let score = 0;
      for (const word of words) {
        if (title.includes(word)) score += 4;
        else if (summary.includes(word)) score += 2;
        else if (body.includes(word)) score += 1;
        else return [];
      }
      return { page, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ page }) => page);
}

const failure = (id: unknown, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});
// The model sees a tool error and can correct its call.
const toolError = (text: string) => ({ content: [{ type: "text", text }], isError: true });

export function createMcp({ base, name, readable }: Site) {
  function pagesResult(pages: ReadableListing[]) {
    const structuredContent = {
      pages: pages.map(({ path, title, url, description }) => ({ path, title, url, description })),
    };
    return {
      content: [{ type: "text", text: JSON.stringify(structuredContent) }],
      structuredContent,
    };
  }

  function callTool(tool: (typeof tools)[number], args: unknown) {
    if (!record(args)) return toolError("Pass the arguments as an object.");
    const allowed = Object.keys(tool.inputSchema.properties);
    if (Object.keys(args).some((key) => !allowed.includes(key))) {
      return toolError(`${tool.name} accepts ${allowed.join(" and ") || "no arguments"}.`);
    }
    const { query, limit = 10, path } = args as Record<string, unknown>;
    if (tool.name === "list_pages") return pagesResult(readable());
    if (tool.name === "search_pages") {
      if (typeof query !== "string" || !query.trim() || query.length > 200) {
        return toolError("Set query to between 1 and 200 characters.");
      }
      if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 50) {
        return toolError("Set limit to a whole number from 1 to 50.");
      }
      return pagesResult(search(readable(), query, limit as number));
    }
    const url = typeof path === "string" && path.trim() ? URL.parse(path, base) : null;
    const wanted = url?.origin === base && url.pathname.replace(/(?<=.)\/$/, "");
    const page = readable().find((page) => page.path === wanted || page.markdown.path === wanted);
    if (!page) return toolError("No readable page has that path. Call list_pages for every path.");
    return { content: [{ type: "text", text: page.markdown.content }] };
  }

  /** One message's reply. Notifications and client responses get none. */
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
      const requested = String(input.protocolVersion);
      return reply({
        protocolVersion: VERSIONS.includes(requested) ? requested : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: serverName(new URL(base).hostname), title: name, version: VERSION },
        instructions:
          "Call list_pages or search_pages to find a page, then read_page to read it as Markdown.",
      });
    }
    if (method === "tools/list") return reply({ tools });
    if (method !== "tools/call") return failure(id, METHOD_NOT_FOUND, "Method not found.");
    const tool = tools.find(({ name }) => name === input.name);
    if (!tool) return failure(id, INVALID_PARAMS, "Call a tool from tools/list.");
    return reply(callTool(tool, input.arguments ?? {}));
  }

  return async function handle(req: IncomingMessage, res: ServerResponse) {
    function send(status: number, value?: unknown, headers?: Record<string, string>) {
      const body = value === undefined ? undefined : Buffer.from(JSON.stringify(value));
      res
        .writeHead(status, {
          "Cache-Control": "no-store",
          ...(body && { "Content-Type": "application/json", "Content-Length": body.length }),
          ...headers,
        })
        .end(body);
    }
    const refuse = (status: number, message: string, headers?: Record<string, string>) =>
      send(status, failure(null, TRANSPORT_ERROR, message), headers);

    if (req.method !== "POST") {
      return refuse(405, "Send MCP requests with POST.", { Allow: "POST" });
    }
    // A page on another host must not drive the server through a visitor's browser. Node sees
    // http behind a TLS proxy, so a different scheme alone proves nothing.
    const { origin, host } = req.headers;
    if (origin !== undefined && origin !== base && (!host || URL.parse(origin)?.host !== host)) {
      return refuse(403, "Cross-origin requests are not allowed.");
    }
    const version = req.headers["mcp-protocol-version"];
    if (version !== undefined && !VERSIONS.includes(String(version))) {
      return refuse(400, `Use MCP-Protocol-Version ${VERSIONS.join(", ")}.`);
    }
    if (!/^application\/json\s*(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      return refuse(415, "Set Content-Type to application/json.");
    }
    const body = await readBody(req);
    if (body === undefined) return refuse(413, "Send at most 64 KiB.");
    let input: unknown;
    try {
      input = JSON.parse(body);
    } catch {
      return send(400, failure(null, PARSE_ERROR, "Send valid JSON."));
    }
    const messages: unknown[] = Array.isArray(input) ? input : [input];
    if (!messages.length || messages.length > MAX_BATCH) {
      return send(400, failure(null, INVALID_REQUEST, `Send 1 to ${MAX_BATCH} messages.`));
    }
    const replies = messages.map(answer).filter((reply) => reply !== undefined);
    const [first] = replies;
    if (!first) return send(202);
    if (Array.isArray(input)) return send(200, replies);
    send("error" in first && first.error.code === INVALID_REQUEST ? 400 : 200, first);
  };
}

/** The body as text, or undefined past the limit. The rest is read and dropped. */
function readBody(req: IncomingMessage) {
  return new Promise<string | undefined>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      else resolve(undefined);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}
