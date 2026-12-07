export class FarmMcpError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FarmMcpError";
    this.code = code;
  }
}

export interface FarmMcpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface FarmMcpToolEntry {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: FarmMcpToolAnnotations;
}

export interface FarmMcpResourceEntry {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
  _meta?: Record<string, unknown>;
}

export interface FarmMcpResourceTemplateEntry {
  uriTemplate: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
  _meta?: Record<string, unknown>;
}

export interface FarmMcpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface FarmMcpPromptEntry {
  name: string;
  title?: string;
  description?: string;
  arguments?: FarmMcpPromptArgument[];
}

export interface FarmMcpSkillFileRef {
  path: string;
  uri: string;
  mimeType?: string;
  digest?: string;
  httpUrl?: string;
}

export interface FarmMcpSkillEntry {
  name: string;
  title?: string;
  description?: string;
  uri: string;
  digest?: string;
  httpUrl?: string;
  files: FarmMcpSkillFileRef[];
}

export interface FarmMcpCatalogSnapshot {
  schemaVersion: 1;
  endpoint: string;
  origin: string;
  serverName: string;
  serverVersion: string;
  protocolVersion: string;
  catalogEtag?: string;
  cacheTtlMs: number;
  fetchedAt: string;
  tools: FarmMcpToolEntry[];
  resources: FarmMcpResourceEntry[];
  resourceTemplates: FarmMcpResourceTemplateEntry[];
  prompts: FarmMcpPromptEntry[];
  skills: FarmMcpSkillEntry[];
}

export interface FarmMcpProfile {
  name: string;
  endpoint: string;
  origin: string;
  serverName: string;
  serverVersion: string;
  /**
   * Name of the environment variable holding the Bearer token.
   * Raw tokens are never written to disk.
   */
  bearerTokenEnv?: string;
  catalogEtag?: string;
  cacheTtlMs: number;
  connectedAt: string;
}

export interface FarmMcpProfilesStore {
  schemaVersion: 1;
  activeProfile?: string;
  profiles: Record<string, FarmMcpProfile>;
}

export interface FarmMcpReadContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
  _meta?: Record<string, unknown>;
}

export interface FarmMcpResourceCacheEntry {
  schemaVersion: 1;
  uri: string;
  fetchedAt: number;
  ttlMs: number;
  catalogEtag?: string;
  contents: FarmMcpReadContent[];
}

export interface FarmMcpMountManifest {
  schemaVersion: 1;
  managedBy: "farm-mcp";
  profile: string;
  endpoint: string;
  catalogEtag?: string;
  mountedAt: string;
  mode: "projection" | "fuse" | "virtiofs";
}

export interface FarmMcpSearchMatch {
  kind: "tool" | "resource" | "resourceTemplate" | "prompt" | "skill";
  name: string;
  title?: string;
  description?: string;
  uri?: string;
  score: number;
  readOnly?: boolean;
  destructive?: boolean;
}
