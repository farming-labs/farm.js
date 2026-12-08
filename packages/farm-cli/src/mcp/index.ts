import path from "node:path";
import {
  DEFAULT_MCP_CACHE_TTL_MS,
  deriveProfileName,
  invalidateResourceCache,
  loadProfilesStore,
  readCachedResource,
  resolveFarmMcpStateDir,
  resolveProfile,
  saveProfile,
  writeCachedResource,
} from "./cache";
import {
  callMcpToolLive,
  discoverFarmMcpEndpoint,
  fetchFarmMcpCatalog,
  readMcpResourceLive,
  type McpRequestOptions,
  type ToolCallResponse,
} from "./client";
import {
  buildNativeMcpfsCommand,
  projectFarmMcpDirectory,
  runNativeMcpfsMount,
  unmountFarmMcpDirectory,
  type NativeMcpfsCommandPlan,
  type ProjectMountResult,
} from "./mount";
import {
  formatToolHelp,
  formatToolSafetyBadge,
  isToolDestructive,
  isToolParameterless,
  isToolReadOnly,
  parseToolCliArgs,
  toTerminalText,
} from "./schema-cli";
import { runDeepSearch, searchCatalogLocally, type FarmMcpSearchKind } from "./search";
import {
  FarmMcpError,
  type FarmMcpCatalogSnapshot,
  type FarmMcpProfile,
  type FarmMcpReadContent,
  type FarmMcpSearchMatch,
} from "./types";

export * from "./types";
export {
  DEFAULT_MCP_CACHE_TTL_MS,
  deriveProfileName,
  invalidateResourceCache,
  loadProfilesStore,
  resolveFarmMcpStateDir,
  resolveProfile,
} from "./cache";
export {
  callMcpToolLive,
  discoverFarmMcpEndpoint,
  fetchFarmMcpCatalog,
  readMcpResourceLive,
  resolveBearerToken,
  sendMcpJsonRpc,
} from "./client";
export {
  buildNativeMcpfsCommand,
  projectFarmMcpDirectory,
  runNativeMcpfsMount,
  unmountFarmMcpDirectory,
  type NativeMcpfsCommandPlan,
  type ProjectMountResult,
} from "./mount";
export {
  extractToolFlagSpecs,
  formatToolHelp,
  formatToolSafetyBadge,
  isToolDestructive,
  isToolReadOnly,
  parseToolCliArgs,
  toTerminalText,
} from "./schema-cli";
export {
  findDeepSearchTool,
  runDeepSearch,
  searchCatalogLocally,
  type FarmMcpSearchKind,
} from "./search";

export interface ConnectFarmMcpOptions extends McpRequestOptions {
  profile?: string;
  server?: string;
  stateDir?: string;
  setActive?: boolean;
}

export interface ConnectFarmMcpResult {
  profile: FarmMcpProfile;
  catalog: FarmMcpCatalogSnapshot;
  discoveredVia: "direct" | "ai-catalog" | "probe";
}

export async function connectFarmMcp(
  target?: string,
  options: ConnectFarmMcpOptions = {},
): Promise<ConnectFarmMcpResult> {
  const discovered = await discoverFarmMcpEndpoint(target, options);
  const catalog = await fetchFarmMcpCatalog(discovered.endpoint, discovered.origin, options);
  if (!catalog.catalogEtag && discovered.catalogEtag) {
    catalog.catalogEtag = discovered.catalogEtag;
  }
  const explicitName = options.profile?.trim();
  const profileName = explicitName || deriveProfileName(discovered.endpoint, catalog.serverName);
  if (!explicitName) {
    // The derived name is usually the server's own serverInfo.name, which any server can claim
    // and every @farm.js/mcp app on its default reports as "farm-api". Saving over a profile
    // for another endpoint would move its name, token variable, and active slot to this server.
    const existing = (await loadProfilesStore(options.stateDir)).profiles[profileName];
    if (existing && existing.endpoint !== discovered.endpoint) {
      throw new FarmMcpError(
        "MCP_PROFILE_CONFLICT",
        `Profile "${profileName}" already connects to ${existing.endpoint}, and ${discovered.endpoint} reports the same name. Pass \`--profile <name>\` to save it under another name, or \`--profile ${profileName}\` to replace the saved profile.`,
      );
    }
  }
  const profile: FarmMcpProfile = {
    name: profileName,
    endpoint: discovered.endpoint,
    origin: discovered.origin,
    serverName: catalog.serverName,
    serverVersion: catalog.serverVersion,
    ...(options.bearerTokenEnv ? { bearerTokenEnv: options.bearerTokenEnv } : {}),
    ...(catalog.catalogEtag ? { catalogEtag: catalog.catalogEtag } : {}),
    cacheTtlMs: catalog.cacheTtlMs ?? DEFAULT_MCP_CACHE_TTL_MS,
    connectedAt: catalog.fetchedAt,
  };
  await saveProfile(profile, catalog, {
    stateDir: options.stateDir,
    setActive: options.setActive,
  });
  await invalidateResourceCache(profile.name, { stateDir: options.stateDir });
  return {
    profile,
    catalog,
    discoveredVia: discovered.discoveredVia,
  };
}

export interface FarmMcpStatusResult {
  activeProfile?: string;
  profiles: FarmMcpProfile[];
  current?: {
    profile: FarmMcpProfile;
    toolsCount: number;
    resourcesCount: number;
    resourceTemplatesCount: number;
    promptsCount: number;
    skillsCount: number;
    fetchedAt: string;
    stale?: boolean;
    liveCatalogEtag?: string;
  };
}

export async function getFarmMcpStatus(
  options: McpRequestOptions & { profile?: string; stateDir?: string; checkStale?: boolean } = {},
): Promise<FarmMcpStatusResult> {
  const store = await loadProfilesStore(options.stateDir);
  const profiles = Object.values(store.profiles);
  const selectedName = options.profile || store.activeProfile;
  if (!selectedName || !store.profiles[selectedName]) {
    return {
      activeProfile: store.activeProfile,
      profiles,
    };
  }
  const { profile, catalog } = await resolveProfile({
    profile: selectedName,
    stateDir: options.stateDir,
  });

  let stale: boolean | undefined;
  let liveCatalogEtag: string | undefined;
  if (options.checkStale) {
    try {
      const refreshed = await fetchFarmMcpCatalog(profile.endpoint, profile.origin, {
        ...options,
        bearerTokenEnv: options.bearerTokenEnv ?? profile.bearerTokenEnv,
      });
      liveCatalogEtag = refreshed.catalogEtag;
      stale = Boolean(
        catalog.catalogEtag && liveCatalogEtag && catalog.catalogEtag !== liveCatalogEtag,
      );
    } catch {
      stale = undefined;
    }
  }

  return {
    activeProfile: store.activeProfile,
    profiles,
    current: {
      profile,
      toolsCount: catalog.tools.length,
      resourcesCount: catalog.resources.length,
      resourceTemplatesCount: catalog.resourceTemplates.length,
      promptsCount: catalog.prompts.length,
      skillsCount: catalog.skills.length,
      fetchedAt: catalog.fetchedAt,
      ...(stale !== undefined ? { stale } : {}),
      ...(liveCatalogEtag ? { liveCatalogEtag } : {}),
    },
  };
}

export interface SearchFarmMcpOptions extends McpRequestOptions {
  profile?: string;
  stateDir?: string;
  kind?: FarmMcpSearchKind;
  readOnly?: boolean;
  limit?: number;
  deep?: boolean;
}

export interface SearchFarmMcpResult {
  profile: FarmMcpProfile;
  query: string;
  matches: FarmMcpSearchMatch[];
  deep?: {
    toolName: string;
    response: ToolCallResponse;
  } | null;
}

export async function searchFarmMcp(
  query = "",
  options: SearchFarmMcpOptions = {},
): Promise<SearchFarmMcpResult> {
  const { profile, catalog } = await resolveProfile({
    profile: options.profile,
    stateDir: options.stateDir,
  });
  const matches = searchCatalogLocally(catalog, query, {
    kind: options.kind,
    readOnly: options.readOnly,
    limit: options.limit,
  });

  let deep: { toolName: string; response: ToolCallResponse } | null | undefined;
  if (options.deep && query.trim()) {
    deep = await runDeepSearch(catalog, query, {
      ...options,
      bearerTokenEnv: options.bearerTokenEnv ?? profile.bearerTokenEnv,
    });
  }

  return {
    profile,
    query,
    matches,
    ...(deep !== undefined ? { deep } : {}),
  };
}

export async function helpFarmMcpTool(
  toolName: string,
  options: { profile?: string; stateDir?: string; json?: boolean; invocationPrefix?: string } = {},
): Promise<{ profile: FarmMcpProfile; text: string }> {
  const { profile, catalog } = await resolveProfile({
    profile: options.profile,
    stateDir: options.stateDir,
  });
  const tool = catalog.tools.find((t) => t.name === toolName);
  if (!tool) {
    throw new FarmMcpError(
      "MCP_TOOL_NOT_FOUND",
      `Tool "${toolName}" was not found in profile "${profile.name}". Run \`farm mcp search\` to list available tools.`,
    );
  }
  return {
    profile,
    text: formatToolHelp(tool, {
      json: options.json,
      invocationPrefix: options.invocationPrefix,
    }),
  };
}

export interface CallFarmMcpToolOptions extends McpRequestOptions {
  profile?: string;
  stateDir?: string;
  /** JSON arguments object used as the base input, as if it had been read from stdin. */
  stdinJson?: string;
  /**
   * Reads the JSON arguments object from stdin. Called only when the arguments include `-`
   * (`explicit: true`), or carry no tool input for a tool that declares parameters, so an open
   * stdin pipe never blocks a call that already has its input.
   */
  readStdin?: (request: { explicit: boolean }) => Promise<string | undefined>;
  readOnly?: boolean;
  yes?: boolean;
  json?: boolean;
}

export interface CallFarmMcpToolResult {
  mode: "help" | "call";
  profile: FarmMcpProfile;
  toolName: string;
  helpText?: string;
  response?: ToolCallResponse;
  outputText?: string;
  invalidatedCacheEntries?: number;
  catalogEtagChanged?: boolean;
}

export function formatToolCallOutput(response: ToolCallResponse, json = false): string {
  if (json) {
    return JSON.stringify(response, null, 2);
  }
  if (response.structuredContent !== undefined) {
    const sc = response.structuredContent as Record<string, unknown>;
    if (
      sc &&
      typeof sc === "object" &&
      !Array.isArray(sc) &&
      Object.keys(sc).length === 1 &&
      "result" in sc
    ) {
      return typeof sc.result === "string" ? sc.result : JSON.stringify(sc.result, null, 2);
    }
    return JSON.stringify(sc, null, 2);
  }
  const textParts = (response.content ?? [])
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text!);
  if (textParts.length > 0) {
    return textParts.join("\n");
  }
  return JSON.stringify(response, null, 2);
}

export async function callFarmMcpTool(
  toolName: string,
  rawArgs: string[] = [],
  options: CallFarmMcpToolOptions = {},
): Promise<CallFarmMcpToolResult> {
  // Quick scan for --profile in rawArgs before resolving profile
  let profileOpt = options.profile;
  for (let i = 0; i < rawArgs.length; i++) {
    const tok = rawArgs[i]!;
    if (tok === "--profile" && rawArgs[i + 1]) {
      profileOpt = rawArgs[i + 1];
      break;
    }
    if (tok.startsWith("--profile=")) {
      profileOpt = tok.slice("--profile=".length);
      break;
    }
  }

  const { profile, catalog } = await resolveProfile({
    profile: profileOpt,
    stateDir: options.stateDir,
  });
  const tool = catalog.tools.find((t) => t.name === toolName);
  if (!tool) {
    throw new FarmMcpError(
      "MCP_TOOL_NOT_FOUND",
      `Tool "${toolName}" was not found in profile "${profile.name}". Run \`farm mcp search\` to list available tools.`,
    );
  }

  let stdinJson = options.stdinJson;
  let parsed = parseToolCliArgs(tool, rawArgs, { stdinJson });
  const readsStdin = parsed.stdin || (!parsed.hasToolInput && !isToolParameterless(tool));
  if (!parsed.help && readsStdin && stdinJson === undefined && options.readStdin) {
    stdinJson = await options.readStdin({ explicit: parsed.stdin });
    parsed = parseToolCliArgs(tool, rawArgs, { stdinJson });
  }
  if (!parsed.help && parsed.stdin && !stdinJson?.trim()) {
    throw new FarmMcpError(
      "MCP_INVALID_INPUT",
      "`-` reads a JSON object from stdin, but stdin was empty. Pipe a JSON object, or pass the input as --<param> <value> or --input '<json>'.",
    );
  }
  const wantJson = options.json || parsed.json;

  if (parsed.help) {
    return {
      mode: "help",
      profile,
      toolName,
      helpText: formatToolHelp(tool, { json: wantJson }),
    };
  }

  const enforceReadOnly = options.readOnly || parsed.readOnly;
  if (enforceReadOnly && !isToolReadOnly(tool)) {
    throw new FarmMcpError(
      "MCP_READ_ONLY_BLOCKED",
      `Refusing to call "${tool.name}" in --read-only mode (tool is marked ${formatToolSafetyBadge(tool)}).`,
    );
  }

  const confirmed = options.yes || parsed.yes;
  if (isToolDestructive(tool) && !confirmed) {
    throw new FarmMcpError(
      "MCP_DESTRUCTIVE_CONFIRMATION_REQUIRED",
      `Tool "${tool.name}" is marked destructiveHint=true. Re-run with --yes to confirm execution.`,
    );
  }

  const live = await callMcpToolLive(profile.endpoint, tool.name, parsed.args, {
    bearerToken: options.bearerToken,
    bearerTokenEnv: parsed.bearerTokenEnv ?? options.bearerTokenEnv ?? profile.bearerTokenEnv,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
  });

  // Invalidate cached resource reads on tool calls so subsequent reads reflect fresh state.
  const invalidatedCacheEntries = await invalidateResourceCache(profile.name, {
    stateDir: options.stateDir,
  });
  const catalogEtagChanged = Boolean(
    live.catalogEtag && catalog.catalogEtag && live.catalogEtag !== catalog.catalogEtag,
  );

  return {
    mode: "call",
    profile,
    toolName: tool.name,
    response: live.result,
    outputText: formatToolCallOutput(live.result, wantJson),
    invalidatedCacheEntries,
    catalogEtagChanged,
  };
}

export interface ReadFarmMcpResourceOptions extends McpRequestOptions {
  profile?: string;
  stateDir?: string;
  noCache?: boolean;
  ttlMs?: number;
  json?: boolean;
}

export interface ReadFarmMcpResourceResult {
  profile: FarmMcpProfile;
  uri: string;
  fromCache: boolean;
  contents: FarmMcpReadContent[];
  outputText: string;
}

export function formatResourceReadOutput(contents: FarmMcpReadContent[], json = false): string {
  if (json) {
    return JSON.stringify({ contents }, null, 2);
  }
  return contents
    .map((item) => {
      if (typeof item.text === "string") return item.text;
      if (typeof item.blob === "string") return Buffer.from(item.blob, "base64").toString("utf8");
      return "";
    })
    .join("\n");
}

function findExpectedSkillRef(
  catalog: FarmMcpCatalogSnapshot,
  uri: string,
): { digest?: string; httpUrl?: string } {
  for (const skill of catalog.skills) {
    if (skill.uri === uri) {
      return { digest: skill.digest, httpUrl: skill.httpUrl };
    }
    const file = skill.files.find((f) => f.uri === uri);
    if (file) {
      return { digest: file.digest, httpUrl: file.httpUrl };
    }
  }
  return {};
}

export async function readFarmMcpResource(
  uri: string,
  options: ReadFarmMcpResourceOptions = {},
): Promise<ReadFarmMcpResourceResult> {
  const { profile, catalog } = await resolveProfile({
    profile: options.profile,
    stateDir: options.stateDir,
  });

  if (!options.noCache) {
    const cached = await readCachedResource(profile.name, uri, { stateDir: options.stateDir });
    if (cached) {
      return {
        profile,
        uri,
        fromCache: true,
        contents: cached.contents,
        outputText: formatResourceReadOutput(cached.contents, options.json),
      };
    }
  }

  const skillRef = uri.startsWith("skill://") ? findExpectedSkillRef(catalog, uri) : {};
  const live = await readMcpResourceLive(profile.endpoint, uri, {
    bearerToken: options.bearerToken,
    bearerTokenEnv: options.bearerTokenEnv ?? profile.bearerTokenEnv,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
    expectedDigest: skillRef.digest,
    httpFallbackUrl: skillRef.httpUrl,
  });

  const ttlMs = options.ttlMs ?? live.cacheTtlMs ?? catalog.cacheTtlMs ?? DEFAULT_MCP_CACHE_TTL_MS;
  await writeCachedResource(
    profile.name,
    {
      schemaVersion: 1,
      uri,
      fetchedAt: Date.now(),
      ttlMs,
      catalogEtag: live.catalogEtag ?? catalog.catalogEtag,
      contents: live.contents,
    },
    { stateDir: options.stateDir },
  );

  return {
    profile,
    uri,
    fromCache: false,
    contents: live.contents,
    outputText: formatResourceReadOutput(live.contents, options.json),
  };
}

export interface MountFarmMcpOptions extends McpRequestOptions {
  profile?: string;
  server?: string;
  stateDir?: string;
  farmBin?: string;
  fuse?: boolean;
  virtiofs?: boolean;
  dryRun?: boolean;
  windowsWrappers?: boolean;
  platform?: NodeJS.Platform;
}

export type MountFarmMcpResult =
  | ({ mode: "projection" } & ProjectMountResult & { profile: FarmMcpProfile })
  | {
      mode: "fuse" | "virtiofs";
      dryRun: boolean;
      plan: NativeMcpfsCommandPlan;
      profile: FarmMcpProfile;
    };

function looksLikeUrlOrHost(value: string): boolean {
  return (
    /^https?:\/\//i.test(value) ||
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(value) ||
    value.includes(".") ||
    value.includes(":") ||
    value.includes("/")
  );
}

export async function mountFarmMcp(
  targetOrDir: string,
  maybeDir?: string,
  options: MountFarmMcpOptions = {},
): Promise<MountFarmMcpResult> {
  if (options.fuse && options.virtiofs) {
    throw new FarmMcpError("MCP_INVALID_OPTION", "Choose either --fuse or --virtiofs, not both.");
  }

  let target: string | undefined;
  let mountDir: string;
  if (maybeDir) {
    target = targetOrDir;
    mountDir = maybeDir;
  } else {
    mountDir = targetOrDir;
  }

  let profile: FarmMcpProfile;
  let catalog: FarmMcpCatalogSnapshot;

  if (target) {
    const store = await loadProfilesStore(options.stateDir);
    if (!looksLikeUrlOrHost(target) && store.profiles[target]) {
      const resolved = await resolveProfile({ profile: target, stateDir: options.stateDir });
      profile = resolved.profile;
      catalog = resolved.catalog;
    } else {
      const connected = await connectFarmMcp(target, {
        profile: options.profile,
        server: options.server,
        stateDir: options.stateDir,
        bearerToken: options.bearerToken,
        bearerTokenEnv: options.bearerTokenEnv,
        fetch: options.fetch,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
      });
      profile = connected.profile;
      catalog = connected.catalog;
    }
  } else {
    const resolved = await resolveProfile({
      profile: options.profile,
      stateDir: options.stateDir,
    });
    profile = resolved.profile;
    catalog = resolved.catalog;
  }

  if (options.fuse || options.virtiofs) {
    const mode = options.virtiofs ? "virtiofs" : "fuse";
    const plan = buildNativeMcpfsCommand({ mode, mountDir, profile });
    const result = await runNativeMcpfsMount(plan, {
      dryRun: options.dryRun,
      platform: options.platform,
    });
    return {
      mode,
      dryRun: result.dryRun,
      plan: result.plan,
      profile,
    };
  }

  const farmBin = options.farmBin ?? path.resolve(__dirname, "..", "bin", "farm.js");
  const projected = await projectFarmMcpDirectory({
    mountDir,
    profile,
    catalog,
    farmBin,
    stateDir: options.stateDir ? resolveFarmMcpStateDir(options.stateDir) : undefined,
    bearerToken: options.bearerToken,
    bearerTokenEnv: options.bearerTokenEnv ?? profile.bearerTokenEnv,
    fetch: options.fetch,
    windowsWrappers: options.windowsWrappers,
  });
  return {
    mode: "projection",
    profile,
    ...projected,
  };
}

export async function unmountFarmMcp(mountDir: string): Promise<{
  mountDir: string;
  profile: string;
}> {
  return unmountFarmMcpDirectory(mountDir);
}

export function formatSearchMatches(result: SearchFarmMcpResult, json = false): string {
  if (json) {
    return JSON.stringify(
      {
        profile: result.profile.name,
        endpoint: result.profile.endpoint,
        query: result.query,
        matches: result.matches,
        ...(result.deep !== undefined ? { deep: result.deep } : {}),
      },
      null,
      2,
    );
  }
  const lines: string[] = [];
  if (result.matches.length === 0) {
    lines.push(
      result.query
        ? `No catalog matches for "${result.query}" in profile "${result.profile.name}".`
        : `Catalog for profile "${result.profile.name}" is empty.`,
    );
  } else {
    for (const match of result.matches) {
      const badge =
        match.kind === "tool"
          ? match.readOnly
            ? "[tool:read-only]"
            : match.destructive
              ? "[tool:destructive]"
              : "[tool]"
          : `[${match.kind}]`;
      const target =
        match.uri && match.kind !== "skill" ? `${match.name} (${match.uri})` : match.name;
      lines.push(`${badge} ${target}${match.description ? ` — ${match.description}` : ""}`);
    }
  }
  if (result.deep) {
    lines.push("");
    lines.push(`Live search (${result.deep.toolName}):`);
    lines.push(formatToolCallOutput(result.deep.response, false));
  }
  return toTerminalText(lines.join("\n"));
}
