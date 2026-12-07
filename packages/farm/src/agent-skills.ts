/**
 * Agent Skills helpers and MCP Skills extension (`skill://`) primitives.
 *
 * Kept free of Node built-ins: the production server and default `/mcp` handler
 * run on edge runtimes too. Uses Web Crypto for SHA-256 digest computation.
 */
import { applyFarmBasePath } from "./base-path";
import { createFarmWeakETag, matchesFarmIfNoneMatch } from "./server-http";

export const FARM_AGENT_SKILLS_INDEX_PATH = "/.well-known/agent-skills/index.json";
export const FARM_AGENT_SKILLS_SCHEMA =
  "https://schemas.agentskills.io/discovery/0.2.0/schema.json";
export const FARM_SKILL_URI_SCHEME = "skill://";

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

export interface FarmAgentSkillIndexEntry {
  name: string;
  type: "skill-md";
  description: string;
  url: string;
  digest: string;
}

export interface FarmAgentSkillsIndex {
  $schema: string;
  skills: FarmAgentSkillIndexEntry[];
}

export interface FarmStaticSkillFile {
  path: string;
  content: string | Uint8Array;
  mimeType?: string;
  digest: string;
}

export interface FarmStaticSkill {
  name: string;
  title?: string;
  description: string;
  content: string;
  digest: string;
  files?: readonly FarmStaticSkillFile[];
}

/** Validates a skill name (lowercase letters, digits, hyphens, underscores). */
export function validateFarmSkillName(name: string): string {
  if (typeof name !== "string" || !SKILL_NAME_RE.test(name)) {
    throw new TypeError(
      `Skill name "${String(name)}" must match ^[a-z0-9][a-z0-9_-]{0,63}$ (lowercase alphanumeric, hyphen, or underscore).`,
    );
  }
  return name;
}

/** Validates a relative POSIX file path inside a skill directory, rejecting traversal. */
export function validateFarmSkillFilePath(filePath: string): string {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new TypeError("Skill file path must be a non-empty relative path.");
  }
  if (
    filePath.startsWith("/") ||
    filePath.includes("\\") ||
    filePath.includes("\0") ||
    filePath.includes("?") ||
    filePath.includes("#")
  ) {
    throw new TypeError(`Skill file path "${filePath}" must be a clean relative POSIX path.`);
  }
  const segments = filePath.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new TypeError(
      `Skill file path "${filePath}" cannot contain empty, ".", or ".." segments.`,
    );
  }
  return filePath;
}

/** Validates a `sha256:<64-lowercase-hex>` digest string. */
export function validateFarmSha256Digest(digest: string): string {
  if (typeof digest !== "string" || !SHA256_DIGEST_RE.test(digest)) {
    throw new TypeError(
      `Skill digest "${String(digest)}" must be formatted as "sha256:<64 lowercase hex characters>".`,
    );
  }
  return digest;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Synchronously computes a `sha256:<hex>` digest over UTF-8 text or raw bytes (edge-safe, zero Node built-ins). */
export function computeFarmSha256DigestSync(content: string | Uint8Array): string {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const len = bytes.length;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
        ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
        (w[i - 15]! >>> 3);
      const s1 =
        ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
        ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
        (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const hex = [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
  return `sha256:${hex}`;
}

/**
 * Computes a `sha256:<hex>` digest over UTF-8 text or raw bytes using Web Crypto,
 * falling back to {@link computeFarmSha256DigestSync} when `crypto.subtle.digest`
 * is unavailable or rejects cross-realm ArrayBuffers (e.g. jsdom on Node 22).
 */
export async function computeFarmSha256Digest(content: string | Uint8Array): Promise<string> {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const subtle = typeof crypto !== "undefined" ? crypto.subtle : undefined;
  if (subtle && typeof subtle.digest === "function") {
    try {
      // Copy into a plain ArrayBuffer so crypto.subtle accepts any Uint8Array view.
      const buffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buffer).set(bytes);
      const hashBuffer = await subtle.digest("SHA-256", buffer);
      const hashBytes = new Uint8Array(hashBuffer);
      let hex = "";
      for (let i = 0; i < hashBytes.length; i++) {
        hex += hashBytes[i]!.toString(16).padStart(2, "0");
      }
      return `sha256:${hex}`;
    } catch {
      // Fall back to pure-JS SHA-256 when subtle.digest rejects cross-realm buffers.
    }
  }
  return computeFarmSha256DigestSync(bytes);
}

/** Verifies content against an expected `sha256:<hex>` digest. */
export async function verifyFarmSha256Digest(
  content: string | Uint8Array,
  expectedDigest: string,
): Promise<boolean> {
  if (!SHA256_DIGEST_RE.test(expectedDigest)) return false;
  const actual = await computeFarmSha256Digest(content);
  return actual === expectedDigest;
}

/** Builds a canonical `skill://<name>/<path>` MCP resource URI. */
export function toFarmSkillResourceUri(name: string, filePath = "SKILL.md"): string {
  const validName = validateFarmSkillName(name);
  const validPath = validateFarmSkillFilePath(filePath);
  const encodedPath = validPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${FARM_SKILL_URI_SCHEME}${validName}/${encodedPath}`;
}

/** Parses a `skill://<name>/<path>` URI back into validated name and relative path, or null. */
export function parseFarmSkillResourceUri(uri: string): { name: string; path: string } | null {
  if (typeof uri !== "string" || !uri.startsWith(FARM_SKILL_URI_SCHEME)) return null;
  const remainder = uri.slice(FARM_SKILL_URI_SCHEME.length);
  const slashIndex = remainder.indexOf("/");
  if (slashIndex <= 0) return null;
  const name = remainder.slice(0, slashIndex);
  const rawPath = remainder.slice(slashIndex + 1);
  if (!SKILL_NAME_RE.test(name)) return null;
  let decodedPath: string;
  try {
    decodedPath = rawPath
      .split("/")
      .map((segment) => decodeURIComponent(segment))
      .join("/");
  } catch {
    return null;
  }
  try {
    return { name, path: validateFarmSkillFilePath(decodedPath) };
  } catch {
    return null;
  }
}

/** Extracts optional YAML frontmatter metadata (`name`, `title`, `description`) from a SKILL.md string. */
export function parseFarmSkillMarkdown(markdown: string): {
  name?: string;
  title?: string;
  description?: string;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown);
  if (!match) return { body: markdown };
  const frontmatter = match[1]!;
  const body = match[2] ?? "";
  const fields: Record<string, string> = {};
  for (const line of frontmatter.split(/\r?\n/)) {
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.+?)\s*$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    let value = kv[2]!;
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return {
    ...(fields.name ? { name: fields.name } : {}),
    ...(fields.title ? { title: fields.title } : {}),
    ...(fields.description ? { description: fields.description } : {}),
    body,
  };
}

/** Infers a MIME type for common skill supporting files. */
export function inferFarmSkillMimeType(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "application/yaml";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "text/typescript";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return "text/javascript";
  }
  if (lower.endsWith(".sh") || lower.endsWith(".bash")) return "text/x-shellscript";
  if (lower.endsWith(".txt")) return "text/plain";
  return "text/plain";
}

/** Builds a `/.well-known/agent-skills/index.json` document from static skills. */
export function buildFarmAgentSkillsIndex(
  skills: readonly FarmStaticSkill[],
  origin: string,
  basePath?: string,
): FarmAgentSkillsIndex {
  return {
    $schema: FARM_AGENT_SKILLS_SCHEMA,
    skills: skills.map((skill) => ({
      name: skill.name,
      type: "skill-md",
      description: skill.description,
      url: `${origin}${applyFarmBasePath(`/.well-known/agent-skills/${skill.name}/SKILL.md`, basePath)}`,
      digest: skill.digest,
    })),
  };
}

const SKILLS_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "If-None-Match",
  "Access-Control-Expose-Headers": "ETag",
};

/**
 * Answers `/.well-known/agent-skills/index.json` and `/.well-known/agent-skills/<name>/<file>`
 * for publicly served skills, or returns `null` when the request targets another path.
 */
export function createFarmAgentSkillsResponse(
  request: Request,
  skills: readonly FarmStaticSkill[],
  options: { basePath?: string } = {},
  requestUrl?: URL,
): Response | null {
  if (skills.length === 0) return null;
  let url: URL;
  try {
    url = requestUrl ?? new URL(request.url);
  } catch {
    return null;
  }
  const indexPath = applyFarmBasePath(FARM_AGENT_SKILLS_INDEX_PATH, options.basePath);
  const prefix = applyFarmBasePath("/.well-known/agent-skills/", options.basePath);
  const isIndex = url.pathname === indexPath;
  if (!isIndex && !url.pathname.startsWith(prefix)) return null;

  const method = request.method.toUpperCase();
  if (method === "OPTIONS")
    return new Response(null, { status: 204, headers: SKILLS_CORS_HEADERS });
  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: {
        ...SKILLS_CORS_HEADERS,
        Allow: "GET, HEAD, OPTIONS",
        "Content-Type": "text/plain",
      },
    });
  }

  if (isIndex) {
    const body = JSON.stringify(buildFarmAgentSkillsIndex(skills, url.origin, options.basePath));
    const etag = createFarmWeakETag(body);
    const headers = {
      ...SKILLS_CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    };
    if (matchesFarmIfNoneMatch(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(method === "HEAD" ? null : body, { status: 200, headers });
  }

  const relative = url.pathname.slice(prefix.length);
  const slashIndex = relative.indexOf("/");
  if (slashIndex <= 0) return null;
  const skillName = relative.slice(0, slashIndex);
  const rawFilePath = relative.slice(slashIndex + 1);
  const skill = skills.find((entry) => entry.name === skillName);
  if (!skill) return null;

  let decodedPath: string;
  try {
    decodedPath = rawFilePath
      .split("/")
      .map((segment) => decodeURIComponent(segment))
      .join("/");
    validateFarmSkillFilePath(decodedPath);
  } catch {
    return null;
  }

  let bodyContent: string | Uint8Array | undefined;
  let mimeType = "text/markdown";
  let digest = skill.digest;
  if (decodedPath === "SKILL.md" || decodedPath === "skill.md") {
    bodyContent = skill.content;
    mimeType = "text/markdown";
    digest = skill.digest;
  } else {
    const file = skill.files?.find((entry) => entry.path === decodedPath);
    if (!file) return null;
    bodyContent = file.content;
    mimeType = file.mimeType ?? inferFarmSkillMimeType(file.path);
    digest = file.digest;
  }

  const etag = `"${digest}"`;
  const headers = {
    ...SKILLS_CORS_HEADERS,
    "Content-Type": mimeType.startsWith("text/") ? `${mimeType}; charset=utf-8` : mimeType,
    "Cache-Control": "public, max-age=0, must-revalidate",
    ETag: etag,
    "X-Skill-Digest": digest,
    "X-Content-Type-Options": "nosniff",
  };
  if (matchesFarmIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  const responseBody =
    method === "HEAD"
      ? null
      : typeof bodyContent === "string"
        ? bodyContent
        : new Uint8Array(bodyContent);
  return new Response(responseBody, { status: 200, headers });
}
