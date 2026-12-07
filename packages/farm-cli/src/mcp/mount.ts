import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { readMcpResourceLive, type McpRequestOptions } from "./client";
import { formatToolHelp } from "./schema-cli";
import {
  FarmMcpError,
  type FarmMcpCatalogSnapshot,
  type FarmMcpMountManifest,
  type FarmMcpProfile,
} from "./types";

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function assertSafeSegment(segment: string, label: string): void {
  if (
    !SAFE_SEGMENT_RE.test(segment) ||
    segment === "." ||
    segment === ".." ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.includes("\0")
  ) {
    throw new FarmMcpError(
      "MCP_UNSAFE_PATH",
      `Refusing to project ${label} "${segment}": name contains unsafe path characters.`,
    );
  }
}

function resolveContainedPath(rootDir: string, relativePosixPath: string): string {
  const normalized = relativePosixPath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.includes("\0")) {
    throw new FarmMcpError(
      "MCP_UNSAFE_PATH",
      `Refusing to project unsafe path "${relativePosixPath}".`,
    );
  }
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new FarmMcpError(
        "MCP_UNSAFE_PATH",
        `Refusing to project unsafe relative path "${relativePosixPath}".`,
      );
    }
  }
  const resolvedRoot = path.resolve(rootDir);
  const full = path.resolve(resolvedRoot, ...segments);
  const rel = path.relative(resolvedRoot, full);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new FarmMcpError(
      "MCP_UNSAFE_PATH",
      `Projected path "${relativePosixPath}" escapes mount directory.`,
    );
  }
  return full;
}

// Everything `farm mcp mount` writes at the top of a mount directory. `unmount` removes
// only these, so files a user adds next to them survive.
const MOUNT_LAYOUT_ENTRIES = [
  "tools",
  "resources",
  "skills",
  "prompts",
  "search",
  "search.cmd",
  "read",
  "read.cmd",
  "status",
  "status.cmd",
  "README.md",
];
const MOUNT_MANIFEST_FILE = ".mcpfs.json";

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

// A symlink inside the mount directory would redirect a write outside it, so every
// existing path component below the mount root must be a real file or directory.
async function assertNoSymlinkBelow(rootDir: string, targetPath: string): Promise<void> {
  let current = rootDir;
  for (const segment of path.relative(rootDir, targetPath).split(path.sep)) {
    current = path.join(current, segment);
    let stats;
    try {
      stats = await lstat(current);
    } catch (error) {
      if (isMissingPathError(error)) return;
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw new FarmMcpError(
        "MCP_UNSAFE_PATH",
        `Refusing to write through the symlink "${current}" inside the mount directory. Remove it or mount into a new directory.`,
      );
    }
  }
}

async function makeMountDir(rootDir: string, dirPath: string): Promise<void> {
  await assertNoSymlinkBelow(rootDir, dirPath);
  await mkdir(dirPath, { recursive: true });
}

async function writeMountFile(
  rootDir: string,
  filePath: string,
  data: string | Buffer,
  mode?: number,
): Promise<void> {
  await assertNoSymlinkBelow(rootDir, filePath);
  await writeFile(filePath, data);
  if (mode !== undefined) await chmod(filePath, mode);
}

async function readMountManifest(
  mountDir: string,
): Promise<{ ok: true; manifest: Partial<FarmMcpMountManifest> } | { ok: false; reason: string }> {
  let raw: string;
  try {
    raw = await readFile(path.join(mountDir, MOUNT_MANIFEST_FILE), "utf8");
  } catch (error) {
    if (isMissingPathError(error)) {
      return { ok: false, reason: `no ${MOUNT_MANIFEST_FILE} marker found` };
    }
    throw error;
  }
  let parsed: Partial<FarmMcpMountManifest>;
  try {
    parsed = JSON.parse(raw) as Partial<FarmMcpMountManifest>;
  } catch {
    return { ok: false, reason: `${MOUNT_MANIFEST_FILE} is not valid JSON` };
  }
  if (parsed?.managedBy !== "farm-mcp" || parsed.schemaVersion !== 1) {
    return { ok: false, reason: "directory is not managed by farm-mcp" };
  }
  return { ok: true, manifest: parsed };
}

async function assertMountTarget(mountDir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(mountDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw error;
  }
  if (entries.length === 0) return;
  const marker = await readMountManifest(mountDir);
  if (marker.ok) return;
  throw new FarmMcpError(
    "MCP_MOUNT_DIR_NOT_EMPTY",
    `Refusing to mount into "${mountDir}": the directory is not empty and was not created by \`farm mcp mount\` (${marker.reason}). Pass a new or empty directory.`,
  );
}

function escapePosixSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function escapeCmdDoubleQuoted(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

// The help text comes from the MCP server, so a fixed heredoc terminator would let a
// tool description end the heredoc early and run its own shell commands. A terminator
// derived from the text's own hash cannot appear in that text.
function heredocTerminatorFor(text: string): string {
  const terminator = `__FARM_MCP_HELP_${createHash("sha256").update(text).digest("hex").slice(0, 32)}__`;
  if (text.includes(terminator)) {
    throw new FarmMcpError(
      "MCP_UNSAFE_HELP_TEXT",
      "Refusing to project a tool whose help text contains its own heredoc terminator.",
    );
  }
  return terminator;
}

function buildToolShimPosix(options: {
  farmBin: string;
  profileName: string;
  toolName: string;
  helpText: string;
  stateDir?: string;
}): string {
  const envPrefix = options.stateDir
    ? `FARM_MCP_HOME=${escapePosixSingleQuoted(options.stateDir)} `
    : "";
  const execCmd = `${envPrefix}${escapePosixSingleQuoted(process.execPath)} ${escapePosixSingleQuoted(options.farmBin)} mcp call --profile ${escapePosixSingleQuoted(options.profileName)} ${escapePosixSingleQuoted(options.toolName)} "$@"`;
  const terminator = heredocTerminatorFor(options.helpText);
  return [
    "#!/usr/bin/env sh",
    'for arg in "$@"; do',
    '  if [ "$arg" = "--help" ] || [ "$arg" = "-h" ]; then',
    `    cat <<'${terminator}'`,
    options.helpText,
    terminator,
    "    exit 0",
    "  fi",
    "done",
    `exec ${execCmd}`,
    "",
  ].join("\n");
}

function buildToolShimCmd(options: {
  farmBin: string;
  profileName: string;
  toolName: string;
  stateDir?: string;
}): string {
  const lines = ["@echo off", "setlocal"];
  if (options.stateDir) {
    lines.push(`set "FARM_MCP_HOME=${options.stateDir}"`);
  }
  lines.push(
    `${escapeCmdDoubleQuoted(process.execPath)} ${escapeCmdDoubleQuoted(options.farmBin)} mcp call --profile ${escapeCmdDoubleQuoted(options.profileName)} ${escapeCmdDoubleQuoted(options.toolName)} %*`,
  );
  return `${lines.join("\r\n")}\r\n`;
}

function buildHelperShimPosix(options: {
  farmBin: string;
  profileName: string;
  subcommand: "search" | "read" | "status";
  stateDir?: string;
}): string {
  const envPrefix = options.stateDir
    ? `FARM_MCP_HOME=${escapePosixSingleQuoted(options.stateDir)} `
    : "";
  return [
    "#!/usr/bin/env sh",
    `exec ${envPrefix}${escapePosixSingleQuoted(process.execPath)} ${escapePosixSingleQuoted(options.farmBin)} mcp ${options.subcommand} --profile ${escapePosixSingleQuoted(options.profileName)} "$@"`,
    "",
  ].join("\n");
}

function buildHelperShimCmd(options: {
  farmBin: string;
  profileName: string;
  subcommand: "search" | "read" | "status";
  stateDir?: string;
}): string {
  const lines = ["@echo off", "setlocal"];
  if (options.stateDir) {
    lines.push(`set "FARM_MCP_HOME=${options.stateDir}"`);
  }
  lines.push(
    `${escapeCmdDoubleQuoted(process.execPath)} ${escapeCmdDoubleQuoted(options.farmBin)} mcp ${options.subcommand} --profile ${escapeCmdDoubleQuoted(options.profileName)} %*`,
  );
  return `${lines.join("\r\n")}\r\n`;
}

export interface NativeMcpfsCommandPlan {
  mode: "fuse" | "virtiofs";
  binary: "mcpfs-fusefs" | "mcpfs-virtiofs";
  args: string[];
  env: Record<string, string>;
  commandLine: string;
}

export function buildNativeMcpfsCommand(options: {
  mode: "fuse" | "virtiofs";
  mountDir: string;
  profile: FarmMcpProfile;
}): NativeMcpfsCommandPlan {
  const binary = options.mode === "virtiofs" ? "mcpfs-virtiofs" : "mcpfs-fusefs";
  const serverSpec = `${options.profile.name}=${options.profile.endpoint}`;
  const args = ["--mountpoint", path.resolve(options.mountDir), "--server", serverSpec];
  const env: Record<string, string> = {};
  if (options.profile.bearerTokenEnv) {
    args.push("--bearer-token-env", `${options.profile.name}=${options.profile.bearerTokenEnv}`);
    if (process.env[options.profile.bearerTokenEnv]) {
      env[options.profile.bearerTokenEnv] = process.env[options.profile.bearerTokenEnv]!;
    }
  }
  const commandLine = [binary, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(" ");
  return { mode: options.mode, binary, args, env, commandLine };
}

export async function runNativeMcpfsMount(
  plan: NativeMcpfsCommandPlan,
  options: { dryRun?: boolean; platform?: NodeJS.Platform } = {},
): Promise<{ dryRun: boolean; plan: NativeMcpfsCommandPlan }> {
  if (options.dryRun) {
    return { dryRun: true, plan };
  }
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") {
    throw new FarmMcpError(
      "MCP_NATIVE_MOUNT_LINUX_ONLY",
      `--${plan.mode} requires Linux with ${plan.binary} installed (current OS: ${platform}). Omit --${plan.mode} to use Farm.js's cross-platform filesystem projection.`,
    );
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(plan.binary, plan.args, {
      stdio: "inherit",
      env: { ...process.env, ...plan.env },
    });
    child.on("error", (err) => {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        reject(
          new FarmMcpError(
            "MCP_NATIVE_BINARY_MISSING",
            `${plan.binary} was not found on PATH. Install OpenAI's mcpfs (${plan.binary}) or run \`farm mcp mount\` without --${plan.mode} for cross-platform projection.`,
          ),
        );
        return;
      }
      reject(new FarmMcpError("MCP_NATIVE_MOUNT_FAILED", err.message));
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new FarmMcpError(
            "MCP_NATIVE_MOUNT_FAILED",
            `${plan.binary} exited with code ${code ?? "unknown"}.`,
          ),
        );
    });
  });
  return { dryRun: false, plan };
}

export interface ProjectMountOptions extends McpRequestOptions {
  mountDir: string;
  profile: FarmMcpProfile;
  catalog: FarmMcpCatalogSnapshot;
  farmBin: string;
  stateDir?: string;
  windowsWrappers?: boolean;
}

export interface ProjectMountResult {
  mountDir: string;
  manifest: FarmMcpMountManifest;
  tools: string[];
  skills: string[];
  prompts: string[];
  resourcesCount: number;
  resourceTemplatesCount: number;
}

export async function projectFarmMcpDirectory(
  options: ProjectMountOptions,
): Promise<ProjectMountResult> {
  const mountDir = path.resolve(options.mountDir);
  const manifestPath = path.join(mountDir, MOUNT_MANIFEST_FILE);
  const emitWindows = options.windowsWrappers ?? process.platform === "win32";

  // Refresh a directory this command created before; refuse any other non-empty one.
  await assertMountTarget(mountDir);
  await mkdir(mountDir, { recursive: true });
  for (const dir of ["tools", "resources", "skills", "prompts"]) {
    await makeMountDir(mountDir, path.join(mountDir, dir));
  }

  // Top-level helper shims: ./search, ./read, ./status
  for (const subcommand of ["search", "read", "status"] as const) {
    const posixPath = path.join(mountDir, subcommand);
    await writeMountFile(
      mountDir,
      posixPath,
      buildHelperShimPosix({
        farmBin: options.farmBin,
        profileName: options.profile.name,
        subcommand,
        stateDir: options.stateDir,
      }),
      0o755,
    );
    if (emitWindows) {
      await writeMountFile(
        mountDir,
        `${posixPath}.cmd`,
        buildHelperShimCmd({
          farmBin: options.farmBin,
          profileName: options.profile.name,
          subcommand,
          stateDir: options.stateDir,
        }),
      );
    }
  }

  // Project executable tool shims with embedded 0-RTT --help
  const projectedTools: string[] = [];
  for (const tool of options.catalog.tools) {
    assertSafeSegment(tool.name, "tool");
    const toolPath = resolveContainedPath(mountDir, `tools/${tool.name}`);
    const helpText = formatToolHelp(tool, { invocationPrefix: `./tools/${tool.name}` });
    await writeMountFile(
      mountDir,
      toolPath,
      buildToolShimPosix({
        farmBin: options.farmBin,
        profileName: options.profile.name,
        toolName: tool.name,
        helpText,
        stateDir: options.stateDir,
      }),
      0o755,
    );
    if (emitWindows) {
      await writeMountFile(
        mountDir,
        `${toolPath}.cmd`,
        buildToolShimCmd({
          farmBin: options.farmBin,
          profileName: options.profile.name,
          toolName: tool.name,
          stateDir: options.stateDir,
        }),
      );
    }
    projectedTools.push(tool.name);
  }

  // Project resources index (lazy read on demand via ./read <uri>)
  const resourcesIndex = {
    endpoint: options.catalog.endpoint,
    cacheTtlMs: options.catalog.cacheTtlMs,
    catalogEtag: options.catalog.catalogEtag,
    resources: options.catalog.resources,
    resourceTemplates: options.catalog.resourceTemplates,
  };
  await writeMountFile(
    mountDir,
    path.join(mountDir, "resources", "INDEX.json"),
    `${JSON.stringify(resourcesIndex, null, 2)}\n`,
  );
  const resourceLines = [
    `# Resources (${options.catalog.serverName})`,
    "",
    "Resources are fetched lazily with TTL caching (invalidated automatically after tool calls).",
    "Read any resource with `./read <uri>` or `farm mcp read <uri>`.",
    "",
  ];
  if (options.catalog.resources.length > 0) {
    resourceLines.push("## Fixed resources");
    for (const r of options.catalog.resources) {
      resourceLines.push(`- \`${r.uri}\`${r.description ? ` — ${r.description}` : ""}`);
    }
    resourceLines.push("");
  }
  if (options.catalog.resourceTemplates.length > 0) {
    resourceLines.push("## URI templates");
    for (const t of options.catalog.resourceTemplates) {
      resourceLines.push(`- \`${t.uriTemplate}\`${t.description ? ` — ${t.description}` : ""}`);
    }
    resourceLines.push("");
  }
  await writeMountFile(
    mountDir,
    path.join(mountDir, "resources", "README.md"),
    resourceLines.join("\n"),
  );

  // Materialize and SHA-256 verify all skills under skills/<name>/...
  const projectedSkills: string[] = [];
  for (const skill of options.catalog.skills) {
    assertSafeSegment(skill.name, "skill");
    const files =
      skill.files.length > 0
        ? skill.files
        : [
            {
              path: "SKILL.md",
              uri: skill.uri,
              digest: skill.digest,
              httpUrl: skill.httpUrl,
            },
          ];
    for (const file of files) {
      const destPath = resolveContainedPath(mountDir, `skills/${skill.name}/${file.path}`);
      const readRes = await readMcpResourceLive(options.catalog.endpoint, file.uri, {
        bearerToken: options.bearerToken,
        bearerTokenEnv: options.bearerTokenEnv ?? options.profile.bearerTokenEnv,
        fetch: options.fetch,
        expectedDigest: file.digest,
        httpFallbackUrl: file.httpUrl,
      });
      const first = readRes.contents[0];
      if (!first) continue;
      await makeMountDir(mountDir, path.dirname(destPath));
      if (typeof first.text === "string") {
        await writeMountFile(mountDir, destPath, first.text);
      } else if (typeof first.blob === "string") {
        await writeMountFile(mountDir, destPath, Buffer.from(first.blob, "base64"));
      }
    }
    projectedSkills.push(skill.name);
  }

  // Project prompts metadata
  const projectedPrompts: string[] = [];
  for (const prompt of options.catalog.prompts) {
    assertSafeSegment(prompt.name, "prompt");
    const promptPath = resolveContainedPath(mountDir, `prompts/${prompt.name}.md`);
    const lines = [
      `# ${prompt.name}`,
      "",
      ...(prompt.description ? [prompt.description, ""] : []),
      "## Arguments",
      ...(prompt.arguments && prompt.arguments.length > 0
        ? prompt.arguments.map(
            (arg) =>
              `- \`${arg.name}\`${arg.required ? " (required)" : ""}${arg.description ? ` — ${arg.description}` : ""}`,
          )
        : ["- None"]),
      "",
    ];
    await writeMountFile(mountDir, promptPath, lines.join("\n"));
    projectedPrompts.push(prompt.name);
  }

  // Top-level README.md
  const readme = [
    `# ${options.catalog.serverName} (v${options.catalog.serverVersion})`,
    "",
    `- Endpoint: \`${options.catalog.endpoint}\``,
    `- Profile: \`${options.profile.name}\``,
    ...(options.catalog.catalogEtag ? [`- Catalog ETag: \`${options.catalog.catalogEtag}\``] : []),
    `- Resource Cache TTL: ${options.catalog.cacheTtlMs}ms`,
    "",
    "## Layout",
    "",
    "- `./search <query>` — 0-RTT local search across tools, resources, prompts, and skills (`--deep` for live search)",
    "- `./tools/<name> --help` — 0-RTT local tool documentation (zero network calls)",
    "- `./tools/<name> --flag value` — invoke tool live over Streamable HTTP MCP",
    "- `./read <uri>` — lazy-fetch and cache a resource URI",
    "- `skills/<name>/SKILL.md` — SHA-256 verified Agent Skills",
    "- `resources/INDEX.json` — available resources and URI templates",
    "- `prompts/<name>.md` — prompt templates",
    "",
  ].join("\n");
  await writeMountFile(mountDir, path.join(mountDir, "README.md"), readme);

  const manifest: FarmMcpMountManifest = {
    schemaVersion: 1,
    managedBy: "farm-mcp",
    profile: options.profile.name,
    endpoint: options.catalog.endpoint,
    catalogEtag: options.catalog.catalogEtag,
    mountedAt: new Date().toISOString(),
    mode: "projection",
  };
  await writeMountFile(mountDir, manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    mountDir,
    manifest,
    tools: projectedTools,
    skills: projectedSkills,
    prompts: projectedPrompts,
    resourcesCount: options.catalog.resources.length,
    resourceTemplatesCount: options.catalog.resourceTemplates.length,
  };
}

export async function unmountFarmMcpDirectory(mountDir: string): Promise<{
  mountDir: string;
  profile: string;
}> {
  const resolved = path.resolve(mountDir);
  const marker = await readMountManifest(resolved);
  if (!marker.ok) {
    throw new FarmMcpError(
      "MCP_NOT_A_MOUNT",
      `Refusing to unmount "${resolved}": ${marker.reason}. Only directories created by \`farm mcp mount\` can be unmounted.`,
    );
  }

  // Remove only what mount writes, and the marker last so a failed unmount can be retried.
  // rm() removes a symlink itself, never what it points to.
  for (const entry of MOUNT_LAYOUT_ENTRIES) {
    await rm(path.join(resolved, entry), { recursive: true, force: true });
  }
  await rm(path.join(resolved, MOUNT_MANIFEST_FILE), { force: true });
  try {
    await rmdir(resolved);
  } catch (error) {
    // Files the user added next to the mount stay, and so does the directory.
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
  }
  return { mountDir: resolved, profile: marker.manifest.profile ?? "unknown" };
}
