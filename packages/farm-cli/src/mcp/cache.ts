import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  FarmMcpCatalogSnapshot,
  FarmMcpProfile,
  FarmMcpProfilesStore,
  FarmMcpResourceCacheEntry,
} from "./types";
import { FarmMcpError } from "./types";

export const DEFAULT_MCP_CACHE_TTL_MS = 30_000;

export function resolveFarmMcpStateDir(override?: string): string {
  if (override && override.trim()) return path.resolve(override);
  if (process.env.FARM_MCP_HOME && process.env.FARM_MCP_HOME.trim()) {
    return path.resolve(process.env.FARM_MCP_HOME);
  }
  return path.join(os.homedir(), ".farm", "mcp");
}

function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function profilesFilePath(stateDir: string): string {
  return path.join(stateDir, "profiles.json");
}

function catalogFilePath(stateDir: string, profileName: string): string {
  return path.join(stateDir, "catalogs", `${hashKey(profileName)}.json`);
}

function resourceCacheDir(stateDir: string, profileName: string): string {
  return path.join(stateDir, "resources", hashKey(profileName));
}

function resourceCacheFilePath(stateDir: string, profileName: string, uri: string): string {
  return path.join(resourceCacheDir(stateDir, profileName), `${hashKey(uri)}.json`);
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
}

async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
}

export async function loadProfilesStore(stateDir?: string): Promise<FarmMcpProfilesStore> {
  const dir = resolveFarmMcpStateDir(stateDir);
  const existing = await readJsonFile<FarmMcpProfilesStore>(profilesFilePath(dir));
  if (existing && existing.schemaVersion === 1 && typeof existing.profiles === "object") {
    return existing;
  }
  return { schemaVersion: 1, profiles: {} };
}

export async function saveProfile(
  profile: FarmMcpProfile,
  catalog: FarmMcpCatalogSnapshot,
  options: { stateDir?: string; setActive?: boolean } = {},
): Promise<void> {
  const dir = resolveFarmMcpStateDir(options.stateDir);
  const store = await loadProfilesStore(dir);
  store.profiles[profile.name] = profile;
  if (options.setActive !== false || !store.activeProfile) {
    store.activeProfile = profile.name;
  }
  await writeJsonFile(profilesFilePath(dir), store);
  await writeJsonFile(catalogFilePath(dir, profile.name), catalog);
}

export async function resolveProfile(options: {
  profile?: string;
  stateDir?: string;
}): Promise<{ profile: FarmMcpProfile; catalog: FarmMcpCatalogSnapshot }> {
  const dir = resolveFarmMcpStateDir(options.stateDir);
  const store = await loadProfilesStore(dir);
  const name = options.profile || store.activeProfile;
  if (!name) {
    throw new FarmMcpError(
      "MCP_NOT_CONNECTED",
      "No active MCP connection found. Run `farm mcp connect [url]` first.",
    );
  }
  const profile = store.profiles[name];
  if (!profile) {
    const available = Object.keys(store.profiles);
    const hint =
      available.length > 0
        ? ` Available profiles: ${available.join(", ")}.`
        : " Run `farm mcp connect [url]` first.";
    throw new FarmMcpError("MCP_PROFILE_NOT_FOUND", `MCP profile "${name}" was not found.${hint}`);
  }
  const catalog = await readJsonFile<FarmMcpCatalogSnapshot>(catalogFilePath(dir, profile.name));
  if (!catalog) {
    throw new FarmMcpError(
      "MCP_CATALOG_MISSING",
      `Cached catalog for profile "${profile.name}" is missing. Run \`farm mcp connect ${profile.endpoint} --profile ${profile.name}\` to refresh.`,
    );
  }
  return { profile, catalog };
}

export async function readCachedResource(
  profileName: string,
  uri: string,
  options: { stateDir?: string; now?: number } = {},
): Promise<FarmMcpResourceCacheEntry | null> {
  const dir = resolveFarmMcpStateDir(options.stateDir);
  const entry = await readJsonFile<FarmMcpResourceCacheEntry>(
    resourceCacheFilePath(dir, profileName, uri),
  );
  if (!entry || entry.schemaVersion !== 1 || entry.uri !== uri) return null;
  const now = options.now ?? Date.now();
  if (entry.ttlMs <= 0 || now - entry.fetchedAt > entry.ttlMs) {
    return null;
  }
  return entry;
}

export async function writeCachedResource(
  profileName: string,
  entry: FarmMcpResourceCacheEntry,
  options: { stateDir?: string } = {},
): Promise<void> {
  if (entry.ttlMs <= 0) return;
  const dir = resolveFarmMcpStateDir(options.stateDir);
  await writeJsonFile(resourceCacheFilePath(dir, profileName, entry.uri), entry);
}

export async function invalidateResourceCache(
  profileName: string,
  options: { stateDir?: string } = {},
): Promise<number> {
  const dir = resolveFarmMcpStateDir(options.stateDir);
  const cacheDir = resourceCacheDir(dir, profileName);
  try {
    const entries = await readdir(cacheDir);
    await rm(cacheDir, { recursive: true, force: true });
    return entries.length;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return 0;
    throw error;
  }
}

export function deriveProfileName(endpoint: string, serverName?: string): string {
  if (serverName && /^[a-zA-Z0-9._-]+$/.test(serverName)) {
    return serverName;
  }
  try {
    const parsed = new URL(endpoint);
    const hostPart = parsed.hostname.replace(/[^a-zA-Z0-9._-]/g, "-");
    const portPart = parsed.port ? `-${parsed.port}` : "";
    const pathPart = parsed.pathname.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9._-]+/g, "-");
    return [hostPart + portPart, pathPart].filter(Boolean).join("-") || "default";
  } catch {
    return "default";
  }
}
