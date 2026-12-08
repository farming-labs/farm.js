import {
  FARM_MCP_CACHE_TTL_HEADER,
  FARM_MCP_CATALOG_ETAG_HEADER,
  parseFarmSkillResourceUri,
  verifyFarmSha256Digest,
} from "@farm.js/core/api/runtime";
import { DEFAULT_MCP_CACHE_TTL_MS } from "./cache";
import {
  FarmMcpError,
  type FarmMcpCatalogSnapshot,
  type FarmMcpPromptEntry,
  type FarmMcpReadContent,
  type FarmMcpResourceEntry,
  type FarmMcpResourceTemplateEntry,
  type FarmMcpSkillEntry,
  type FarmMcpToolEntry,
} from "./types";

const MCP_PROTOCOL_VERSION = "2025-11-25";
const DEFAULT_MCP_TIMEOUT_MS = 15_000;
// mcpfs limits each JSON body and SSE event to 16 MiB. This client buffers a whole SSE body
// before parsing it, so the same limit applies to that whole body.
const DEFAULT_MCP_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MCP_CANCEL_TIMEOUT_MS = 1_000;

export interface McpRequestOptions {
  bearerToken?: string;
  bearerTokenEnv?: string;
  fetch?: typeof fetch;
  /**
   * Time allowed for the whole request, including reading the response body. On timeout the
   * request fails with `MCP_TIMEOUT` and the server is sent `notifications/cancelled`.
   * @default 15000
   */
  timeoutMs?: number;
  /**
   * Largest response body to read, in bytes. A larger JSON body or SSE stream fails with
   * `MCP_RESPONSE_TOO_LARGE`.
   * @default 16777216 (16 MiB)
   */
  maxResponseBytes?: number;
  sessionId?: string;
}

export function resolveBearerToken(options: {
  bearerToken?: string;
  bearerTokenEnv?: string;
}): string | undefined {
  if (options.bearerToken) return options.bearerToken;
  if (options.bearerTokenEnv) {
    const value = process.env[options.bearerTokenEnv];
    if (!value) {
      throw new FarmMcpError(
        "MCP_AUTH_ENV_MISSING",
        `Environment variable "${options.bearerTokenEnv}" is not set. Export it before running this command.`,
      );
    }
    return value;
  }
  return undefined;
}

function unauthorizedHint(endpoint: string, sentToken: boolean, bearerTokenEnv?: string): string {
  if (sentToken) {
    return bearerTokenEnv ? `Check the token in "${bearerTokenEnv}".` : "Check the Bearer token.";
  }
  if (process.env.FARM_MCP_TOKEN) {
    return `FARM_MCP_TOKEN is set, but it is only sent to servers that name it. Run \`farm mcp connect ${endpoint} --bearer-token-env FARM_MCP_TOKEN\` to save it on this server's profile.`;
  }
  return "Pass `--bearer-token-env <ENV_VAR>` with the variable that holds the token. `farm mcp connect` saves the name on the profile.";
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id?: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface RpcCallResult<T = unknown> {
  result: T;
  catalogEtag?: string;
  cacheTtlMs?: number;
  sessionId?: string;
}

function parseSseJsonRpc(body: string): JsonRpcResponse {
  const lines = body.split(/\r?\n/);
  const dataChunks: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith("data:")) {
      current.push(line.slice(5).trimStart());
    } else if (line.trim() === "" && current.length > 0) {
      dataChunks.push(current.join("\n"));
      current = [];
    }
  }
  if (current.length > 0) dataChunks.push(current.join("\n"));
  for (let i = dataChunks.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(dataChunks[i]!) as JsonRpcResponse;
      if (parsed && parsed.jsonrpc === "2.0" && ("result" in parsed || "error" in parsed)) {
        return parsed;
      }
    } catch {
      // Ignore non-JSON SSE events (keepalive/comments).
    }
  }
  throw new FarmMcpError(
    "MCP_INVALID_RESPONSE",
    "Server returned an empty or unreadable SSE stream.",
  );
}

function parsePositiveIntHeader(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

async function readResponseText(
  response: Response,
  maxBytes: number,
  tooLarge: () => FarmMcpError,
): Promise<string> {
  const declaredBytes = parsePositiveIntHeader(response.headers.get("content-length"));
  if (declaredBytes !== undefined && declaredBytes > maxBytes) {
    response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let receivedBytes = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    receivedBytes += value.byteLength;
    if (receivedBytes > maxBytes) {
      reader.cancel().catch(() => {});
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
}

function resolveMaxResponseBytes(options: McpRequestOptions): number {
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MCP_MAX_RESPONSE_BYTES;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes <= 0) {
    throw new FarmMcpError(
      "MCP_INVALID_OPTION",
      `\`maxResponseBytes\` must be a positive whole number of bytes, but received ${String(maxResponseBytes)}.`,
    );
  }
  return maxResponseBytes;
}

/**
 * GET a discovery document or skill file under the same `timeoutMs` and `maxResponseBytes`
 * limits as an MCP request, so a server that stalls or floods it cannot hang the command or
 * exhaust memory. The body of a non-2xx response is not read.
 */
async function fetchBoundedText(
  url: string,
  options: McpRequestOptions,
  init: RequestInit = {},
): Promise<{ response: Response; text: string }> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const maxResponseBytes = resolveMaxResponseBytes(options);
  const timeoutMs = options.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();

  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      return { response, text: "" };
    }
    const text = await readResponseText(
      response,
      maxResponseBytes,
      () =>
        new FarmMcpError(
          "MCP_RESPONSE_TOO_LARGE",
          `Response from ${url} exceeded the limit of ${maxResponseBytes} bytes and was discarded.`,
        ),
    );
    return { response, text };
  } catch (error) {
    if (timedOut) {
      throw new FarmMcpError(
        "MCP_TIMEOUT",
        `GET ${url} did not complete within ${timeoutMs}ms. Check that the server is responding, then retry.`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function sendMcpCancellation(
  fetchImpl: typeof fetch,
  endpoint: string,
  headers: Record<string, string>,
  requestId: number,
  reason: string,
): Promise<void> {
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId, reason },
      }),
      signal: AbortSignal.timeout(MCP_CANCEL_TIMEOUT_MS),
    });
    await response.body?.cancel();
  } catch {
    // Cancellation is best effort. The caller still gets the timeout error.
  }
}

let rpcIdCounter = 1;

export async function sendMcpJsonRpc<T = unknown>(
  endpoint: string,
  method: string,
  params?: Record<string, unknown>,
  options: McpRequestOptions = {},
): Promise<RpcCallResult<T>> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const token = resolveBearerToken(options);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": MCP_PROTOCOL_VERSION,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.sessionId) headers["mcp-session-id"] = options.sessionId;

  const maxResponseBytes = resolveMaxResponseBytes(options);

  const id = rpcIdCounter++;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();

  const timeoutError = async (): Promise<FarmMcpError> => {
    // MCP clients must not cancel `initialize`.
    if (method !== "initialize") {
      await sendMcpCancellation(
        fetchImpl,
        endpoint,
        headers,
        id,
        `The client timed out after ${timeoutMs}ms.`,
      );
    }
    return new FarmMcpError(
      "MCP_TIMEOUT",
      `MCP request "${method}" to ${endpoint} did not complete within ${timeoutMs}ms and was cancelled. The server may have partly completed it, so check its state before retrying.`,
    );
  };

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    if (timedOut) throw await timeoutError();
    throw new FarmMcpError(
      "MCP_NETWORK_ERROR",
      `Could not reach MCP endpoint ${endpoint}: ${(error as Error).message}`,
    );
  }

  const catalogEtag = response.headers.get(FARM_MCP_CATALOG_ETAG_HEADER) ?? undefined;
  const cacheTtlMs = parsePositiveIntHeader(response.headers.get(FARM_MCP_CACHE_TTL_HEADER));
  const sessionId = response.headers.get("mcp-session-id") ?? options.sessionId;

  if (response.status === 401 || response.status === 403) {
    clearTimeout(timer);
    throw new FarmMcpError(
      "MCP_UNAUTHORIZED",
      `MCP endpoint ${endpoint} rejected authentication (HTTP ${response.status}). ${unauthorizedHint(endpoint, Boolean(token), options.bearerToken ? undefined : options.bearerTokenEnv)}`,
    );
  }

  let text: string;
  try {
    text = await readResponseText(
      response,
      maxResponseBytes,
      () =>
        new FarmMcpError(
          "MCP_RESPONSE_TOO_LARGE",
          `MCP response to "${method}" from ${endpoint} exceeded the limit of ${maxResponseBytes} bytes and was discarded. Request less data (for example, a narrower query or a smaller page) or raise \`maxResponseBytes\`.`,
        ),
    );
  } catch (error) {
    if (timedOut) throw await timeoutError();
    throw error;
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    let detail = text.slice(0, 240);
    try {
      const errJson = JSON.parse(text) as { error?: { message?: string } | string };
      if (typeof errJson.error === "string") detail = errJson.error;
      else if (errJson.error?.message) detail = errJson.error.message;
    } catch {
      // keep raw snippet
    }
    throw new FarmMcpError(
      "MCP_HTTP_ERROR",
      `MCP request "${method}" to ${endpoint} failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
    );
  }

  const contentType = response.headers.get("content-type") ?? "";
  let rpc: JsonRpcResponse;
  if (contentType.includes("text/event-stream")) {
    rpc = parseSseJsonRpc(text);
  } else {
    try {
      rpc = JSON.parse(text) as JsonRpcResponse;
    } catch {
      throw new FarmMcpError(
        "MCP_INVALID_RESPONSE",
        `MCP endpoint ${endpoint} did not return valid JSON-RPC for "${method}".`,
      );
    }
  }

  if (rpc.error) {
    throw new FarmMcpError(
      `MCP_RPC_${rpc.error.code}`,
      `MCP "${method}" error (${rpc.error.code}): ${rpc.error.message}`,
    );
  }

  return {
    result: rpc.result as T,
    catalogEtag,
    cacheTtlMs,
    sessionId,
  };
}

export interface DiscoveredEndpoint {
  endpoint: string;
  origin: string;
  serverCardUrl?: string;
  catalogEtag?: string;
  discoveredVia: "direct" | "ai-catalog" | "probe";
}

function normalizeTargetUrl(rawTarget?: string): URL {
  if (!rawTarget || !rawTarget.trim()) {
    const port = process.env.PORT || "3000";
    return new URL(`http://127.0.0.1:${port}`);
  }
  const trimmed = rawTarget.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return new URL(trimmed);
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(trimmed)) {
    return new URL(`http://${trimmed}`);
  }
  return new URL(`https://${trimmed}`);
}

async function fetchJsonSafe<T>(
  url: string,
  options: McpRequestOptions,
): Promise<{ data: T; headers: Headers } | null> {
  let fetched: { response: Response; text: string };
  try {
    fetched = await fetchBoundedText(url, options, {
      headers: {
        accept: "application/json, application/ai-catalog+json, application/mcp-server-card+json",
      },
    });
  } catch (error) {
    // A missing or unreachable document only means discovery tries the next place. One that
    // stalls or is too large fails the command with its URL instead of hanging it.
    if (error instanceof FarmMcpError) throw error;
    return null;
  }
  if (!fetched.response.ok) return null;
  try {
    return { data: JSON.parse(fetched.text) as T, headers: fetched.response.headers };
  } catch {
    return null;
  }
}

interface AiCatalogDocument {
  entries?: Array<{
    identifier?: string;
    type?: string;
    url?: string;
    displayName?: string;
    description?: string;
  }>;
}

interface ServerCardDocument {
  name?: string;
  version?: string;
  remotes?: Array<{ type?: string; url?: string }>;
}

async function probeEndpoint(endpoint: string, options: McpRequestOptions): Promise<boolean> {
  try {
    await sendMcpJsonRpc(
      endpoint,
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "farm-cli", version: "0.2.5" },
      },
      { ...options, timeoutMs: options.timeoutMs ?? 5_000 },
    );
    return true;
  } catch (error) {
    if (error instanceof FarmMcpError && error.code === "MCP_UNAUTHORIZED") {
      // Endpoint exists and speaks MCP, just requires auth.
      return true;
    }
    return false;
  }
}

export async function discoverFarmMcpEndpoint(
  target?: string,
  options: McpRequestOptions & { server?: string } = {},
): Promise<DiscoveredEndpoint> {
  const url = normalizeTargetUrl(target);
  const origin = url.origin;
  const pathname = url.pathname.replace(/\/+$/, "");

  // If user passed an explicit non-root path like /api/mcp or /mcp, use it directly.
  if (pathname && pathname !== "/") {
    return {
      endpoint: url.toString().replace(/\/+$/, ""),
      origin,
      discoveredVia: "direct",
    };
  }

  // 1. Try /.well-known/ai-catalog.json
  const catalogRes = await fetchJsonSafe<AiCatalogDocument>(
    `${origin}/.well-known/ai-catalog.json`,
    options,
  );
  const entries = catalogRes?.data?.entries?.filter((e) => e.url) ?? [];
  if (entries.length > 0) {
    let chosen = entries[0]!;
    if (options.server) {
      const needle = options.server.toLowerCase();
      const matched = entries.find(
        (e) =>
          e.displayName?.toLowerCase() === needle ||
          e.identifier?.toLowerCase().endsWith(`:${needle}`) ||
          e.url?.toLowerCase().includes(needle),
      );
      if (matched) chosen = matched;
    } else {
      // Prefer /api/mcp over default /mcp when both exist.
      const apiEntry = entries.find((e) => e.url?.includes("/api/mcp"));
      if (apiEntry) chosen = apiEntry;
    }
    const cardUrl = new URL(chosen.url!, origin).toString();
    const cardRes = await fetchJsonSafe<ServerCardDocument>(cardUrl, options);
    const remoteUrl = cardRes?.data?.remotes?.find(
      (r) => r.type === "streamable-http" && typeof r.url === "string",
    )?.url;
    if (remoteUrl) {
      return {
        endpoint: new URL(remoteUrl, origin).toString(),
        origin,
        serverCardUrl: cardUrl,
        catalogEtag: cardRes?.headers.get(FARM_MCP_CATALOG_ETAG_HEADER) ?? undefined,
        discoveredVia: "ai-catalog",
      };
    }
  }

  // 2. Probe standard Farm.js endpoints: /api/mcp then /mcp
  for (const candidatePath of ["/api/mcp", "/mcp"]) {
    const candidate = `${origin}${candidatePath}`;
    if (await probeEndpoint(candidate, options)) {
      return {
        endpoint: candidate,
        origin,
        discoveredVia: "probe",
      };
    }
  }

  throw new FarmMcpError(
    "MCP_DISCOVERY_FAILED",
    `No MCP server found at ${origin} (checked /.well-known/ai-catalog.json, /api/mcp, and /mcp). Pass the exact endpoint URL if it is mounted at a custom path.`,
  );
}

interface AgentSkillsIndexDocument {
  skills?: Array<{
    name?: string;
    type?: string;
    description?: string;
    url?: string;
    digest?: string;
  }>;
}

async function discoverWellKnownSkills(
  origin: string,
  options: McpRequestOptions,
): Promise<FarmMcpSkillEntry[]> {
  const res = await fetchJsonSafe<AgentSkillsIndexDocument>(
    `${origin}/.well-known/agent-skills/index.json`,
    options,
  );
  const rawSkills = res?.data?.skills;
  if (!Array.isArray(rawSkills)) return [];
  const skills: FarmMcpSkillEntry[] = [];
  for (const item of rawSkills) {
    if (!item || typeof item.name !== "string" || !item.name.trim()) continue;
    const httpUrl = item.url ? new URL(item.url, origin).toString() : undefined;
    const uri = `skill://${item.name}/SKILL.md`;
    skills.push({
      name: item.name,
      description: item.description,
      uri,
      digest: item.digest,
      httpUrl,
      files: [
        {
          path: "SKILL.md",
          uri,
          mimeType: "text/markdown",
          digest: item.digest,
          httpUrl,
        },
      ],
    });
  }
  return skills;
}

function partitionResourcesAndSkills(rawResources: FarmMcpResourceEntry[]): {
  resources: FarmMcpResourceEntry[];
  skills: FarmMcpSkillEntry[];
} {
  const resources: FarmMcpResourceEntry[] = [];
  const skillMap = new Map<string, FarmMcpSkillEntry>();

  for (const resource of rawResources) {
    const parsedSkill = parseFarmSkillResourceUri(resource.uri);
    if (!parsedSkill) {
      resources.push(resource);
      continue;
    }
    const digest = typeof resource._meta?.digest === "string" ? resource._meta.digest : undefined;
    let skill = skillMap.get(parsedSkill.name);
    if (!skill) {
      skill = {
        name: parsedSkill.name,
        title: parsedSkill.path === "SKILL.md" ? resource.title : undefined,
        description: parsedSkill.path === "SKILL.md" ? resource.description : undefined,
        uri: `skill://${parsedSkill.name}/SKILL.md`,
        digest: parsedSkill.path === "SKILL.md" ? digest : undefined,
        files: [],
      };
      skillMap.set(parsedSkill.name, skill);
    }
    if (parsedSkill.path === "SKILL.md") {
      if (resource.title) skill.title = resource.title;
      if (resource.description) skill.description = resource.description;
      if (digest) skill.digest = digest;
    }
    skill.files.push({
      path: parsedSkill.path,
      uri: resource.uri,
      mimeType: resource.mimeType,
      digest,
    });
  }

  return {
    resources,
    skills: [...skillMap.values()],
  };
}

function isUnsupportedRpcMethod(error: unknown): boolean {
  return (
    error instanceof FarmMcpError &&
    (error.code === "MCP_RPC_-32601" || /method not found/i.test(error.message))
  );
}

const MAX_MCP_LIST_ENTRIES = 100_000;
const MAX_MCP_LIST_PAGES = 4_096;

// Follows `nextCursor` until the server stops sending one, so the cached catalog is never a
// silent first page. The caps match openai/mcpfs and refuse a catalog instead of truncating it.
async function listAllMcpPages<T>(
  endpoint: string,
  method: string,
  field: string,
  options: McpRequestOptions,
  onResponse: (res: RpcCallResult<unknown>) => void,
): Promise<T[]> {
  const entries: T[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 1; ; page++) {
    let res: RpcCallResult<Record<string, unknown> | undefined>;
    try {
      res = await sendMcpJsonRpc<Record<string, unknown> | undefined>(
        endpoint,
        method,
        cursor === undefined ? {} : { cursor },
        options,
      );
    } catch (error) {
      // A server without this list answers "method not found" before any page.
      if (page === 1 && isUnsupportedRpcMethod(error)) return entries;
      throw error;
    }
    onResponse(res);
    const batch = res.result?.[field];
    if (Array.isArray(batch)) {
      if (entries.length + batch.length > MAX_MCP_LIST_ENTRIES) {
        throw new FarmMcpError(
          "MCP_CATALOG_TOO_LARGE",
          `MCP "${method}" returned more than 100,000 entries. Farm.js does not cache a partial catalog, so list fewer entries from the server or connect to a narrower endpoint.`,
        );
      }
      for (const entry of batch) entries.push(entry as T);
    }
    const next = res.result?.nextCursor;
    if (typeof next !== "string") return entries;
    if (seenCursors.has(next)) {
      throw new FarmMcpError(
        "MCP_INVALID_PAGINATION",
        `MCP "${method}" returned a \`nextCursor\` it had already sent, so its pagination never ends. Fix the server's cursor handling, then connect again.`,
      );
    }
    if (page >= MAX_MCP_LIST_PAGES) {
      throw new FarmMcpError(
        "MCP_CATALOG_TOO_LARGE",
        `MCP "${method}" still returned a \`nextCursor\` after 4,096 pages. Farm.js does not cache a partial catalog, so return larger pages from the server or list fewer entries.`,
      );
    }
    seenCursors.add(next);
    cursor = next;
  }
}

export async function fetchFarmMcpCatalog(
  endpoint: string,
  origin: string,
  options: McpRequestOptions = {},
): Promise<FarmMcpCatalogSnapshot> {
  const initRes = await sendMcpJsonRpc<{
    protocolVersion?: string;
    serverInfo?: { name?: string; version?: string };
    capabilities?: Record<string, unknown>;
  }>(
    endpoint,
    "initialize",
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "farm-cli", version: "0.2.5" },
    },
    options,
  );

  const reqOpts: McpRequestOptions = { ...options, sessionId: initRes.sessionId };
  let catalogEtag = initRes.catalogEtag;
  let cacheTtlMs = initRes.cacheTtlMs;

  const updateHeaders = (res: RpcCallResult<unknown>) => {
    if (res.catalogEtag) catalogEtag = res.catalogEtag;
    if (res.cacheTtlMs !== undefined) cacheTtlMs = res.cacheTtlMs;
  };

  const tools = await listAllMcpPages<FarmMcpToolEntry>(
    endpoint,
    "tools/list",
    "tools",
    reqOpts,
    updateHeaders,
  );
  const rawResources = await listAllMcpPages<FarmMcpResourceEntry>(
    endpoint,
    "resources/list",
    "resources",
    reqOpts,
    updateHeaders,
  );
  const resourceTemplates = await listAllMcpPages<FarmMcpResourceTemplateEntry>(
    endpoint,
    "resources/templates/list",
    "resourceTemplates",
    reqOpts,
    updateHeaders,
  );
  const prompts = await listAllMcpPages<FarmMcpPromptEntry>(
    endpoint,
    "prompts/list",
    "prompts",
    reqOpts,
    updateHeaders,
  );

  const partitioned = partitionResourcesAndSkills(rawResources);
  let skills = partitioned.skills;

  // Fallback: bridge /.well-known/agent-skills/index.json when server didn't expose skill:// via MCP.
  if (skills.length === 0) {
    skills = await discoverWellKnownSkills(origin, options);
  }

  return {
    schemaVersion: 1,
    endpoint,
    origin,
    serverName: initRes.result?.serverInfo?.name || "mcp-server",
    serverVersion: initRes.result?.serverInfo?.version || "0.0.0",
    protocolVersion: initRes.result?.protocolVersion || MCP_PROTOCOL_VERSION,
    catalogEtag,
    cacheTtlMs: cacheTtlMs ?? DEFAULT_MCP_CACHE_TTL_MS,
    fetchedAt: new Date().toISOString(),
    tools,
    resources: partitioned.resources,
    resourceTemplates,
    prompts,
    skills,
  };
}

export interface ToolCallResponse {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export async function callMcpToolLive(
  endpoint: string,
  name: string,
  args: Record<string, unknown>,
  options: McpRequestOptions = {},
): Promise<RpcCallResult<ToolCallResponse>> {
  return sendMcpJsonRpc<ToolCallResponse>(
    endpoint,
    "tools/call",
    { name, arguments: args },
    options,
  );
}

export async function readMcpResourceLive(
  endpoint: string,
  uri: string,
  options: McpRequestOptions & {
    expectedDigest?: string;
    httpFallbackUrl?: string;
  } = {},
): Promise<{
  contents: FarmMcpReadContent[];
  catalogEtag?: string;
  cacheTtlMs?: number;
}> {
  let contents: FarmMcpReadContent[];
  let catalogEtag: string | undefined;
  let cacheTtlMs: number | undefined;

  if (options.httpFallbackUrl) {
    const { response, text } = await fetchBoundedText(options.httpFallbackUrl, options);
    if (!response.ok) {
      throw new FarmMcpError(
        "MCP_HTTP_ERROR",
        `Failed to fetch skill from ${options.httpFallbackUrl} (HTTP ${response.status}).`,
      );
    }
    const headerDigest = response.headers.get("x-skill-digest") ?? undefined;
    contents = [
      {
        uri,
        mimeType: response.headers.get("content-type")?.split(";")[0] ?? "text/markdown",
        text,
        ...(headerDigest ? { _meta: { digest: headerDigest } } : {}),
      },
    ];
  } else {
    const res = await sendMcpJsonRpc<{ contents?: FarmMcpReadContent[] }>(
      endpoint,
      "resources/read",
      { uri },
      options,
    );
    catalogEtag = res.catalogEtag;
    cacheTtlMs = res.cacheTtlMs;
    contents = Array.isArray(res.result?.contents) ? res.result.contents : [];
  }

  // Enforce SHA-256 integrity on skill:// resources whenever a digest is advertised or expected.
  if (uri.startsWith("skill://")) {
    for (const item of contents) {
      const contentDigest = typeof item._meta?.digest === "string" ? item._meta.digest : undefined;
      const expected = options.expectedDigest ?? contentDigest;
      if (expected) {
        const payload =
          typeof item.text === "string"
            ? item.text
            : typeof item.blob === "string"
              ? Buffer.from(item.blob, "base64")
              : "";
        const valid = await verifyFarmSha256Digest(payload, expected);
        if (!valid) {
          throw new FarmMcpError(
            "MCP_SKILL_DIGEST_MISMATCH",
            `SHA-256 digest verification failed for skill resource "${uri}" (expected ${expected}).`,
          );
        }
        if (options.expectedDigest && contentDigest && options.expectedDigest !== contentDigest) {
          throw new FarmMcpError(
            "MCP_SKILL_DIGEST_MISMATCH",
            `Skill resource "${uri}" reported digest ${contentDigest}, which does not match catalog digest ${options.expectedDigest}.`,
          );
        }
      }
    }
  }

  return { contents, catalogEtag, cacheTtlMs };
}
