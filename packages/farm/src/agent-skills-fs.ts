/**
 * Node filesystem discovery for public Agent Skills under `public/.well-known/agent-skills/`.
 *
 * Kept separate from `agent-skills.ts` so edge runtimes never import `node:fs` or `node:path`.
 */
import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  computeFarmSha256Digest,
  inferFarmSkillMimeType,
  parseFarmSkillMarkdown,
  validateFarmSkillFilePath,
  validateFarmSkillName,
  type FarmStaticSkill,
  type FarmStaticSkillFile,
} from "./agent-skills";

const MAX_SKILL_FILE_BYTES = 1024 * 1024;
const MAX_SKILL_FILES = 64;

/**
 * Loads static Agent Skills from `<root>/public/.well-known/agent-skills/` (or a custom directory)
 * for bridging into MCP `skill://` resources with SHA-256 digests.
 */
export async function loadFarmAgentSkillsDirectory(dir: string): Promise<FarmStaticSkill[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  // Optional index.json metadata overrides (e.g. description).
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
    // Directory without index.json is still valid.
  }

  const skills: FarmStaticSkill[] = [];
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of sorted) {
    if (!entry.isDirectory()) continue;
    let skillName: string;
    try {
      skillName = validateFarmSkillName(entry.name);
    } catch {
      continue;
    }
    const skillDir = path.join(dir, skillName);
    const skillMdPath = await resolveSkillMarkdownFile(skillDir);
    if (!skillMdPath) continue;

    const stat = await fs.stat(skillMdPath).catch(() => null);
    if (!stat || !stat.isFile() || stat.size > MAX_SKILL_FILE_BYTES) continue;

    const content = await fs.readFile(skillMdPath, "utf8");
    const parsed = parseFarmSkillMarkdown(content);
    const digest = await computeFarmSha256Digest(content);
    const description =
      parsed.description ||
      indexDescriptions.get(skillName) ||
      `Agent skill ${parsed.title ?? skillName}`;

    const files = await collectSupportingSkillFiles(skillDir, path.basename(skillMdPath));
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

/** Loads publicly served Agent Skills from `<root>/public/.well-known/agent-skills`. */
export async function loadFarmPublicAgentSkills(root: string): Promise<FarmStaticSkill[]> {
  return loadFarmAgentSkillsDirectory(path.join(root, "public", ".well-known", "agent-skills"));
}

async function resolveSkillMarkdownFile(skillDir: string): Promise<string | null> {
  for (const filename of ["SKILL.md", "skill.md"]) {
    const candidate = path.join(skillDir, filename);
    const stat = await fs.stat(candidate).catch(() => null);
    if (stat?.isFile()) return candidate;
  }
  return null;
}

async function collectSupportingSkillFiles(
  skillDir: string,
  primaryFilename: string,
): Promise<FarmStaticSkillFile[]> {
  const files: FarmStaticSkillFile[] = [];

  async function walk(currentDir: string, prefix: string): Promise<void> {
    if (files.length >= MAX_SKILL_FILES) return;
    const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      if (files.length >= MAX_SKILL_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const relPosix = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!prefix && (entry.name === primaryFilename || entry.name.toLowerCase() === "skill.md")) {
        continue;
      }
      const absPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath, relPosix);
        continue;
      }
      if (!entry.isFile()) continue;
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
      const content = isText ? new TextDecoder().decode(bytes) : bytes;
      const digest = await computeFarmSha256Digest(bytes);
      files.push({ path: validPath, content, mimeType, digest });
    }
  }

  await walk(skillDir, "");
  return files;
}

function sha256Sync(content: string | Uint8Array): string {
  return `sha256:${crypto.createHash("sha256").update(content).digest("hex")}`;
}

/**
 * Synchronous variant of {@link loadFarmPublicAgentSkills} used during production bundle codegen.
 * Only embeds UTF-8 text skill files so the result is directly JSON-serializable.
 */
export function loadFarmPublicAgentSkillsSync(root: string): FarmStaticSkill[] {
  const dir = path.join(root, "public", ".well-known", "agent-skills");
  let entries;
  try {
    entries = fsSync.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const indexDescriptions = new Map<string, string>();
  try {
    const rawIndex = fsSync.readFileSync(path.join(dir, "index.json"), "utf8");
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
    // Optional index.json
  }

  const skills: FarmStaticSkill[] = [];
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of sorted) {
    if (!entry.isDirectory()) continue;
    let skillName: string;
    try {
      skillName = validateFarmSkillName(entry.name);
    } catch {
      continue;
    }
    const skillDir = path.join(dir, skillName);
    let skillMdPath: string | null = null;
    for (const filename of ["SKILL.md", "skill.md"]) {
      const candidate = path.join(skillDir, filename);
      try {
        if (fsSync.statSync(candidate).isFile()) {
          skillMdPath = candidate;
          break;
        }
      } catch {
        // try next
      }
    }
    if (!skillMdPath) continue;
    let stat: fsSync.Stats;
    try {
      stat = fsSync.statSync(skillMdPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_SKILL_FILE_BYTES) continue;

    const content = fsSync.readFileSync(skillMdPath, "utf8");
    const parsed = parseFarmSkillMarkdown(content);
    const digest = sha256Sync(content);
    const description =
      parsed.description ||
      indexDescriptions.get(skillName) ||
      `Agent skill ${parsed.title ?? skillName}`;

    const files: FarmStaticSkillFile[] = [];
    const primaryFilename = path.basename(skillMdPath);
    const walkSync = (currentDir: string, prefix: string): void => {
      if (files.length >= MAX_SKILL_FILES) return;
      let children;
      try {
        children = fsSync.readdirSync(currentDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const child of [...children].sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= MAX_SKILL_FILES) return;
        if (child.name.startsWith(".")) continue;
        const relPosix = prefix ? `${prefix}/${child.name}` : child.name;
        if (
          !prefix &&
          (child.name === primaryFilename || child.name.toLowerCase() === "skill.md")
        ) {
          continue;
        }
        const absPath = path.join(currentDir, child.name);
        if (child.isDirectory()) {
          walkSync(absPath, relPosix);
          continue;
        }
        if (!child.isFile()) continue;
        let validPath: string;
        try {
          validPath = validateFarmSkillFilePath(relPosix);
        } catch {
          continue;
        }
        try {
          const childStat = fsSync.statSync(absPath);
          if (childStat.size > MAX_SKILL_FILE_BYTES) continue;
          const mimeType = inferFarmSkillMimeType(validPath);
          const isText =
            mimeType.startsWith("text/") ||
            mimeType === "application/json" ||
            mimeType === "application/yaml";
          if (!isText) continue;
          const fileContent = fsSync.readFileSync(absPath, "utf8");
          files.push({
            path: validPath,
            content: fileContent,
            mimeType,
            digest: sha256Sync(fileContent),
          });
        } catch {
          continue;
        }
      }
    };
    walkSync(skillDir, "");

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
