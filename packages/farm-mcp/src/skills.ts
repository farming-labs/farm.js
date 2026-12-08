import {
  ProtocolError,
  ProtocolErrorCode,
  type CacheHint,
  type McpServer,
  type ReadResourceResult,
} from "@modelcontextprotocol/server";
import type {
  FarmMCPAuthorization,
  FarmMCPExecuteContext,
  FarmMCPSkill,
  FarmMCPSkillFile,
} from "@farm.js/core";
import {
  computeFarmSha256DigestSync,
  inferFarmSkillMimeType,
  parseFarmSkillMarkdown,
  toFarmSkillResourceUri,
  validateFarmSha256Digest,
  validateFarmSkillFilePath,
  validateFarmSkillName,
  type FarmStaticSkill,
  type FarmStaticSkillFile,
} from "@farm.js/core/api/runtime";
import { z } from "zod";

const MAX_SKILL_FILE_BYTES = 1024 * 1024;
const MAX_SKILL_FILES = 64;

/**
 * The MCP Skills extension: skills/list and skills/get publish each skill file's digest and byte
 * size, so a client such as mcpfs can verify every read.
 */
export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
const SKILLS_PAGE_SIZE = 50;
const skillsListParams = z.looseObject({ cursor: z.string().optional() });
const skillsGetParams = z.looseObject({ uri: z.string() });

interface SkillEntry {
  uri: string;
  frontmatter: { name: string; description: string; title?: string };
  resources: Array<{ uri: string; digest: string; size: number }> | "dynamic";
}

export interface BoundSkillFile {
  definition: FarmMCPSkillFile;
  path: string;
  uri: string;
  mimeType: string;
  digest?: string;
  staticContent?: string | Uint8Array;
}

export interface BoundSkill {
  definition: FarmMCPSkill;
  name: string;
  title?: string;
  description: string;
  uri: string;
  digest?: string;
  staticContent?: string;
  files: readonly BoundSkillFile[];
  /** The skill's MCP Skills extension entry, computed once from its static content. */
  entry: SkillEntry;
}

/** Validates Agent Skill definitions and computes/verifies static SHA-256 digests once. */
export function validateSkills(skills: readonly FarmMCPSkill[] | undefined): BoundSkill[] {
  if (skills === undefined) return [];
  if (!Array.isArray(skills)) {
    throw new TypeError("apiMcp skills must be an array of defineSkill() definitions.");
  }
  const names = new Set<string>();
  return skills.map((definition) => {
    if (!definition || typeof definition !== "object") {
      throw new TypeError("apiMcp skills must be valid skill objects.");
    }
    const name = validateFarmSkillName(definition.name);
    if (names.has(name)) {
      throw new TypeError(`apiMcp skill name "${name}" is duplicated.`);
    }
    names.add(name);
    if (typeof definition.description !== "string" || !definition.description.trim()) {
      throw new TypeError(`apiMcp skill "${name}" needs a non-empty description.`);
    }
    const description = definition.description.trim();
    const title =
      typeof definition.title === "string" && definition.title.trim()
        ? definition.title.trim()
        : undefined;

    let digest: string | undefined;
    let staticContent: string | undefined;
    if (typeof definition.content === "string") {
      staticContent = definition.content;
      const computed = computeFarmSha256DigestSync(definition.content);
      if (definition.digest !== undefined) {
        const expected = validateFarmSha256Digest(definition.digest);
        if (expected !== computed) {
          throw new TypeError(
            `apiMcp skill "${name}" digest mismatch: expected ${expected}, got ${computed}.`,
          );
        }
      }
      digest = computed;
    } else if (typeof definition.content === "function") {
      if (definition.digest !== undefined) {
        digest = validateFarmSha256Digest(definition.digest);
      }
    } else {
      throw new TypeError(
        `apiMcp skill "${name}" content must be a markdown string or a loader function.`,
      );
    }

    const filePaths = new Set<string>();
    const files: BoundSkillFile[] = [];
    if (definition.files !== undefined) {
      if (!Array.isArray(definition.files)) {
        throw new TypeError(`apiMcp skill "${name}" files must be an array.`);
      }
      for (const file of definition.files) {
        if (!file || typeof file !== "object") {
          throw new TypeError(`apiMcp skill "${name}" contains an invalid supporting file.`);
        }
        const filePath = validateFarmSkillFilePath(file.path);
        const lower = filePath.toLowerCase();
        if (lower === "skill.md") {
          throw new TypeError(
            `apiMcp skill "${name}" cannot define "${filePath}" in files; use content for SKILL.md.`,
          );
        }
        if (filePaths.has(filePath)) {
          throw new TypeError(`apiMcp skill "${name}" file "${filePath}" is duplicated.`);
        }
        filePaths.add(filePath);

        const mimeType = file.mimeType ?? inferFarmSkillMimeType(filePath);
        let fileDigest: string | undefined;
        let fileStaticContent: string | Uint8Array | undefined;
        if (typeof file.content === "string" || file.content instanceof Uint8Array) {
          fileStaticContent = file.content;
          const computed = computeFarmSha256DigestSync(file.content);
          if (file.digest !== undefined) {
            const expected = validateFarmSha256Digest(file.digest);
            if (expected !== computed) {
              throw new TypeError(
                `apiMcp skill "${name}" file "${filePath}" digest mismatch: expected ${expected}, got ${computed}.`,
              );
            }
          }
          fileDigest = computed;
        } else if (typeof file.content === "function") {
          if (file.digest !== undefined) {
            fileDigest = validateFarmSha256Digest(file.digest);
          }
        } else {
          throw new TypeError(
            `apiMcp skill "${name}" file "${filePath}" content must be a string, Uint8Array, or loader function.`,
          );
        }

        files.push({
          definition: file,
          path: filePath,
          uri: toFarmSkillResourceUri(name, filePath),
          mimeType,
          ...(fileDigest ? { digest: fileDigest } : {}),
          ...(fileStaticContent !== undefined ? { staticContent: fileStaticContent } : {}),
        });
      }
    }

    const uri = toFarmSkillResourceUri(name, "SKILL.md");
    const frontmatter =
      staticContent === undefined ? undefined : parseFarmSkillMarkdown(staticContent);
    return {
      definition,
      name,
      ...(title ? { title } : {}),
      description,
      uri,
      ...(digest ? { digest } : {}),
      ...(staticContent !== undefined ? { staticContent } : {}),
      files,
      entry: {
        uri,
        frontmatter: {
          name: frontmatter?.name ?? name,
          description: frontmatter?.description ?? description,
          ...(frontmatter?.title ? { title: frontmatter.title } : {}),
        },
        resources: toSkillManifest(uri, staticContent, digest, files),
      },
    };
  });
}

/**
 * Every file of a skill with the digest and byte size of what resources/read serves, or
 * "dynamic" when a loader supplies any file: its bytes are known only once it runs.
 */
function toSkillManifest(
  uri: string,
  content: string | undefined,
  digest: string | undefined,
  files: readonly BoundSkillFile[],
): SkillEntry["resources"] {
  if (content === undefined || digest === undefined) return "dynamic";
  const manifest = [{ uri, digest, size: byteLength(content) }];
  for (const file of files) {
    if (file.staticContent === undefined || file.digest === undefined) return "dynamic";
    manifest.push({ uri: file.uri, digest: file.digest, size: byteLength(file.staticContent) });
  }
  return manifest;
}

function byteLength(content: string | Uint8Array): number {
  return typeof content === "string"
    ? new TextEncoder().encode(content).byteLength
    : content.byteLength;
}

/** Extracts static skills suitable for serving at `/.well-known/agent-skills/index.json`. */
export function toStaticSkills(skills: readonly BoundSkill[]): FarmStaticSkill[] {
  const result: FarmStaticSkill[] = [];
  for (const skill of skills) {
    if (skill.staticContent === undefined || !skill.digest) continue;
    const staticFiles: FarmStaticSkillFile[] = [];
    for (const file of skill.files) {
      if (file.staticContent === undefined || !file.digest) continue;
      staticFiles.push({
        path: file.path,
        content: file.staticContent,
        mimeType: file.mimeType,
        digest: file.digest,
      });
    }
    result.push({
      name: skill.name,
      ...(skill.title ? { title: skill.title } : {}),
      description: skill.description,
      content: skill.staticContent,
      digest: skill.digest,
      ...(staticFiles.length > 0 ? { files: staticFiles } : {}),
    });
  }
  return result;
}

interface RegisterSkillsContext {
  request: Request | undefined;
  authorization: FarmMCPAuthorization | undefined;
  allowedSkills?: ReadonlySet<string>;
  defaultCacheHint?: CacheHint;
}

/**
 * Registers allowed skills as `skill://<name>/SKILL.md` and `skill://<name>/<file>` MCP resources,
 * and answers the MCP Skills extension's skills/list and skills/get with the same skills.
 */
export function registerSkills(
  server: McpServer,
  skills: readonly BoundSkill[],
  context: RegisterSkillsContext,
): void {
  const executeContext = (signal: AbortSignal): FarmMCPExecuteContext | undefined =>
    context.request && context.authorization
      ? {
          request: context.request,
          authorization: context.authorization,
          signal: AbortSignal.any([context.request.signal, signal]),
        }
      : undefined;

  const allowed = context.allowedSkills;
  const visible = allowed ? skills.filter((skill) => allowed.has(skill.name)) : skills;
  for (const skill of visible) {
    const mainMeta: Record<string, unknown> = {
      ...(skill.digest ? { digest: skill.digest } : {}),
      skill: {
        name: skill.name,
        path: "SKILL.md",
        ...(skill.digest ? { digest: skill.digest } : {}),
      },
    };

    server.registerResource(
      `${skill.name}/SKILL.md`,
      skill.uri,
      {
        title: skill.title ?? skill.name,
        description: skill.description,
        mimeType: "text/markdown",
        _meta: mainMeta,
        ...(context.defaultCacheHint ? { cacheHint: context.defaultCacheHint } : {}),
      },
      async (uri, extra): Promise<ReadResourceResult> => {
        if (skill.staticContent !== undefined && skill.digest) {
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: "text/markdown",
                text: skill.staticContent,
                _meta: mainMeta,
              },
            ],
          };
        }
        const execute = executeContext(extra.mcpReq.signal);
        if (!execute) throw new Error("Missing MCP authorization context.");
        let text: string;
        try {
          const loader = skill.definition.content as (
            ctx: FarmMCPExecuteContext,
          ) => string | Promise<string>;
          const loaded = await loader(execute);
          if (typeof loaded !== "string") {
            throw new TypeError("Skill loader must return a markdown string.");
          }
          text = loaded;
        } catch (error) {
          console.error(`[Farm.js] MCP skill "${skill.name}" failed:`, error);
          throw new Error("Farm MCP skill read failed.");
        }
        const actualDigest = computeFarmSha256DigestSync(text);
        if (skill.digest && actualDigest !== skill.digest) {
          console.error(
            `[Farm.js] MCP skill "${skill.name}" digest mismatch: expected ${skill.digest}, got ${actualDigest}.`,
          );
          throw new Error("Farm MCP skill integrity check failed.");
        }
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "text/markdown",
              text,
              _meta: {
                digest: actualDigest,
                skill: { name: skill.name, path: "SKILL.md", digest: actualDigest },
              },
            },
          ],
        };
      },
    );

    for (const file of skill.files) {
      const fileMeta: Record<string, unknown> = {
        ...(file.digest ? { digest: file.digest } : {}),
        skill: {
          name: skill.name,
          path: file.path,
          ...(file.digest ? { digest: file.digest } : {}),
        },
      };
      server.registerResource(
        `${skill.name}/${file.path}`,
        file.uri,
        {
          description: `Supporting file ${file.path} for skill ${skill.name}`,
          mimeType: file.mimeType,
          _meta: fileMeta,
          ...(context.defaultCacheHint ? { cacheHint: context.defaultCacheHint } : {}),
        },
        async (uri, extra): Promise<ReadResourceResult> => {
          let content: string | Uint8Array;
          if (file.staticContent !== undefined) {
            content = file.staticContent;
          } else {
            const execute = executeContext(extra.mcpReq.signal);
            if (!execute) throw new Error("Missing MCP authorization context.");
            try {
              const loader = file.definition.content as (
                ctx: FarmMCPExecuteContext,
              ) => string | Uint8Array | Promise<string | Uint8Array>;
              const loaded = await loader(execute);
              if (typeof loaded !== "string" && !(loaded instanceof Uint8Array)) {
                throw new TypeError("Skill file loader must return a string or Uint8Array.");
              }
              content = loaded;
            } catch (error) {
              console.error(
                `[Farm.js] MCP skill "${skill.name}" file "${file.path}" failed:`,
                error,
              );
              throw new Error("Farm MCP skill file read failed.");
            }
          }
          const actualDigest =
            file.digest && file.staticContent !== undefined
              ? file.digest
              : computeFarmSha256DigestSync(content);
          if (file.digest && actualDigest !== file.digest) {
            console.error(
              `[Farm.js] MCP skill "${skill.name}" file "${file.path}" digest mismatch.`,
            );
            throw new Error("Farm MCP skill integrity check failed.");
          }
          const meta = {
            digest: actualDigest,
            skill: { name: skill.name, path: file.path, digest: actualDigest },
          };
          return {
            contents: [
              typeof content === "string"
                ? { uri: uri.href, mimeType: file.mimeType, text: content, _meta: meta }
                : { uri: uri.href, mimeType: file.mimeType, blob: toBase64(content), _meta: meta },
            ],
          };
        },
      );
    }
  }

  if (skills.length === 0) return;
  const cache = {
    ttlMs: context.defaultCacheHint?.ttlMs ?? 0,
    cacheScope: context.defaultCacheHint?.cacheScope ?? "private",
  };
  server.server.setRequestHandler("skills/list", { params: skillsListParams }, ({ cursor }) => {
    // The cursor is the offset of the next page; a skill's files are never split across pages.
    const start = cursor === undefined ? 0 : Number(cursor);
    if (
      cursor !== undefined &&
      (!/^[1-9]\d{0,8}$/.test(cursor) || start % SKILLS_PAGE_SIZE !== 0)
    ) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid skills/list cursor.");
    }
    const end = start + SKILLS_PAGE_SIZE;
    return {
      resultType: "complete",
      skills: visible.slice(start, end).map(({ entry }) => entry),
      ...(end < visible.length ? { nextCursor: String(end) } : {}),
      ...cache,
    };
  });
  server.server.setRequestHandler("skills/get", { params: skillsGetParams }, ({ uri }) => {
    const skill = visible.find((candidate) => candidate.uri === uri);
    if (!skill) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `No skill is served at ${uri.slice(0, 128)}.`,
      );
    }
    return { resultType: "complete", skill: skill.entry, ...cache };
  });
}

/**
 * Loads Agent Skills from a local directory containing `<skill-name>/SKILL.md` subdirectories
 * (such as `./skills` or `./public/.well-known/agent-skills`) for passing into `mcp.skills`.
 */
export async function loadSkillsFromDirectory(dir: string): Promise<FarmMCPSkill[]> {
  const [fs, path] = await Promise.all([import("node:fs/promises"), import("node:path")]);
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const indexDescriptions = new Map<string, string>();
  try {
    const rawIndex = await fs.readFile(path.join(dir, "index.json"), "utf8");
    const parsed = JSON.parse(rawIndex) as {
      skills?: Array<{ name?: unknown; description?: unknown }>;
    };
    if (Array.isArray(parsed.skills)) {
      for (const entry of parsed.skills) {
        if (typeof entry?.name === "string" && typeof entry?.description === "string") {
          indexDescriptions.set(entry.name, entry.description.trim());
        }
      }
    }
  } catch {
    // index.json is optional
  }

  const skills: FarmMCPSkill[] = [];
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    let skillName: string;
    try {
      skillName = validateFarmSkillName(entry.name);
    } catch {
      continue;
    }
    const skillDir = path.join(dir, skillName);
    let skillMdPath: string | null = null;
    for (const candidate of ["SKILL.md", "skill.md"]) {
      const full = path.join(skillDir, candidate);
      const stat = await fs.stat(full).catch(() => null);
      if (stat?.isFile() && stat.size <= MAX_SKILL_FILE_BYTES) {
        skillMdPath = full;
        break;
      }
    }
    if (!skillMdPath) continue;
    const content = await fs.readFile(skillMdPath, "utf8");
    const parsed = parseFarmSkillMarkdown(content);
    const digest = computeFarmSha256DigestSync(content);
    const description =
      parsed.description ||
      indexDescriptions.get(skillName) ||
      `Agent skill ${parsed.title ?? skillName}`;

    const files: FarmMCPSkillFile[] = [];
    const primaryName = path.basename(skillMdPath);
    const walk = async (currentDir: string, prefix: string): Promise<void> => {
      if (files.length >= MAX_SKILL_FILES) return;
      const children = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
      for (const child of [...children].sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= MAX_SKILL_FILES) return;
        if (child.name.startsWith(".")) continue;
        const relPosix = prefix ? `${prefix}/${child.name}` : child.name;
        if (!prefix && (child.name === primaryName || child.name.toLowerCase() === "skill.md")) {
          continue;
        }
        const absPath = path.join(currentDir, child.name);
        if (child.isDirectory()) {
          await walk(absPath, relPosix);
          continue;
        }
        if (!child.isFile()) continue;
        let validPath: string;
        try {
          validPath = validateFarmSkillFilePath(relPosix);
        } catch {
          continue;
        }
        const stat = await fs.stat(absPath).catch(() => null);
        if (!stat || stat.size > MAX_SKILL_FILE_BYTES) continue;
        const bytes = new Uint8Array(await fs.readFile(absPath));
        const mimeType = inferFarmSkillMimeType(validPath);
        const isText =
          mimeType.startsWith("text/") ||
          mimeType === "application/json" ||
          mimeType === "application/yaml";
        files.push({
          path: validPath,
          mimeType,
          content: isText ? new TextDecoder().decode(bytes) : bytes,
          digest: computeFarmSha256DigestSync(bytes),
        });
      }
    };
    await walk(skillDir, "");

    skills.push({
      name: skillName,
      ...(parsed.title ? { title: parsed.title } : {}),
      description,
      content,
      digest,
      ...(files.length > 0 ? { files } : {}),
    });
  }
  return skills;
}

/**
 * Fetches an Agent Skills discovery index (`/.well-known/agent-skills/index.json`),
 * downloads each skill's Markdown document, verifies its SHA-256 digest, and returns
 * `FarmMCPSkill[]` ready to expose through `@farm.js/mcp`.
 */
export async function loadSkillsFromIndex(
  indexUrl: string,
  options: { fetch?: typeof globalThis.fetch; verifyDigests?: boolean } = {},
): Promise<FarmMCPSkill[]> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const verify = options.verifyDigests !== false;
  const response = await fetcher(indexUrl, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(
      `Failed to fetch Agent Skills index from ${indexUrl}: HTTP ${response.status}.`,
    );
  }
  const index = (await response.json()) as {
    skills?: Array<{
      name?: unknown;
      type?: unknown;
      description?: unknown;
      url?: unknown;
      digest?: unknown;
    }>;
  };
  if (!index || !Array.isArray(index.skills)) {
    throw new TypeError(`Invalid Agent Skills index at ${indexUrl}: expected a skills array.`);
  }

  const skills: FarmMCPSkill[] = [];
  for (const entry of index.skills) {
    const name = validateFarmSkillName(String(entry.name ?? ""));
    if (typeof entry.url !== "string" || !entry.url.trim()) {
      throw new TypeError(`Agent Skill "${name}" in ${indexUrl} is missing a url.`);
    }
    const resolvedUrl = new URL(entry.url, indexUrl).toString();
    const skillResponse = await fetcher(resolvedUrl, {
      headers: { accept: "text/markdown, text/plain" },
    });
    if (!skillResponse.ok) {
      throw new Error(
        `Failed to fetch Agent Skill "${name}" from ${resolvedUrl}: HTTP ${skillResponse.status}.`,
      );
    }
    const content = await skillResponse.text();
    const actualDigest = computeFarmSha256DigestSync(content);
    let expectedDigest: string | undefined;
    if (entry.digest !== undefined) {
      expectedDigest = validateFarmSha256Digest(String(entry.digest));
      if (verify && actualDigest !== expectedDigest) {
        throw new Error(
          `Agent Skill "${name}" digest mismatch from ${resolvedUrl}: expected ${expectedDigest}, got ${actualDigest}.`,
        );
      }
    }
    const parsed = parseFarmSkillMarkdown(content);
    const description =
      (typeof entry.description === "string" && entry.description.trim()) ||
      parsed.description ||
      `Agent skill ${parsed.title ?? name}`;

    skills.push({
      name,
      ...(parsed.title ? { title: parsed.title } : {}),
      description,
      content,
      digest: expectedDigest ?? actualDigest,
    });
  }
  return skills;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
