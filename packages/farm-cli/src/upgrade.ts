import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export type FarmUpgradeChannel = "latest" | "beta";
export type FarmPackageManager = "npm" | "pnpm" | "yarn" | "bun";
export type FarmDependencySection =
  | "dependencies"
  | "devDependencies"
  | "optionalDependencies"
  | "peerDependencies";

export interface FarmUpgradePackage {
  name: string;
  current: string;
  target: string;
  section: FarmDependencySection;
}

export interface FarmSkippedUpgradePackage {
  name: string;
  current: string;
  reason: string;
  section: FarmDependencySection;
}

export interface FarmUpgradeCommand {
  command: FarmPackageManager;
  args: string[];
  cwd: string;
  /** The package manager's environment. Default: this process's. */
  env?: NodeJS.ProcessEnv;
}

export interface FarmUpgradePlan {
  root: string;
  packageJsonPath: string;
  packageManager: FarmPackageManager;
  channel: FarmUpgradeChannel;
  packages: FarmUpgradePackage[];
  skipped: FarmSkippedUpgradePackage[];
  commands: FarmUpgradeCommand[];
  /**
   * Where the app declares `vite`. The upgrade moves it to the version the upgraded
   * `@farm.js/core` pins, once the package manager has installed that core.
   */
  vite: FarmUpgradeDeclaredVite[];
}

export interface FarmUpgradeDeclaredVite {
  section: FarmDependencySection;
  current: string;
}

export interface FarmUpgradeOptions {
  root?: string;
  channel: FarmUpgradeChannel;
  dryRun?: boolean;
  packageManager?: FarmPackageManager;
  runCommand?: FarmUpgradeCommandRunner;
}

export interface FarmUpgradeResult {
  plan: FarmUpgradePlan;
  executed: boolean;
  /** The app's `vite`, moved to the version core pins. Absent when it already matched. */
  vite?: { from: string; to: string };
}

export type FarmUpgradeCommandRunner = (command: FarmUpgradeCommand) => Promise<void>;

type ProjectPackageJson = {
  packageManager?: unknown;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
  peerDependencies?: Record<string, unknown>;
};

/** Where an app installs its own `vite`. A peer range is a library's contract, not a pin. */
const APP_SECTIONS: ReadonlySet<FarmDependencySection> = new Set([
  "dependencies",
  "devDependencies",
]);

const DEPENDENCY_SECTIONS: readonly FarmDependencySection[] = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
const LOCAL_SPECIFIER_PREFIXES = ["workspace:", "file:", "link:", "portal:", "catalog:"] as const;

export async function createFarmUpgradePlan(options: FarmUpgradeOptions): Promise<FarmUpgradePlan> {
  assertUpgradeChannel(options.channel);

  const root = path.resolve(options.root || process.cwd());
  const packageJsonPath = path.join(root, "package.json");
  let packageJson: ProjectPackageJson;

  try {
    packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as ProjectPackageJson;
  } catch (error) {
    if (!existsSync(packageJsonPath)) {
      throw new Error(`No package.json found at ${packageJsonPath}.`);
    }
    throw new Error(`Could not read ${packageJsonPath}: ${formatError(error)}`);
  }

  const packageManager =
    options.packageManager || (await detectUpgradePackageManager(root, packageJson.packageManager));
  const packages: FarmUpgradePackage[] = [];
  const skipped: FarmSkippedUpgradePackage[] = [];
  const vite: FarmUpgradeDeclaredVite[] = [];

  for (const section of DEPENDENCY_SECTIONS) {
    const dependencies = packageJson[section];
    if (!dependencies || typeof dependencies !== "object") continue;

    for (const [name, rawSpecifier] of Object.entries(dependencies)) {
      const current = typeof rawSpecifier === "string" ? rawSpecifier : String(rawSpecifier);
      if (name === "vite" && APP_SECTIONS.has(section) && !isLocalSpecifier(current)) {
        vite.push({ section, current });
      }
      if (!name.startsWith("@farm.js/")) continue;

      if (isLocalSpecifier(current)) {
        skipped.push({
          name,
          current,
          section,
          reason: "local workspace and file dependencies are not published-package upgrades",
        });
        continue;
      }

      packages.push({
        name,
        current,
        section,
        target: `${name}@${options.channel}`,
      });
    }
  }

  if (packages.length === 0) {
    const suffix =
      skipped.length > 0
        ? " The Farm packages in this project use local workspace or file references."
        : "";
    throw new Error(
      `No published @farm.js/* dependencies were found in ${packageJsonPath}.${suffix}`,
    );
  }

  packages.sort((left, right) => left.name.localeCompare(right.name));
  skipped.sort((left, right) => left.name.localeCompare(right.name));

  return {
    root,
    packageJsonPath,
    packageManager,
    channel: options.channel,
    packages,
    skipped,
    commands: createUpgradeCommands(root, packageManager, packages),
    vite: packages.some((entry) => entry.name === "@farm.js/core") ? vite : [],
  };
}

export async function upgradeFarm(options: FarmUpgradeOptions): Promise<FarmUpgradeResult> {
  const plan = await createFarmUpgradePlan(options);
  if (options.dryRun) {
    return { plan, executed: false };
  }

  const runCommand = options.runCommand || runFarmUpgradeCommand;
  await runUpgradeCommands(plan.packageJsonPath, plan.commands, plan.packages, runCommand);
  const vite = await followCoreVite(plan, runCommand);

  return { plan, executed: true, ...(vite ? { vite } : {}) };
}

async function runUpgradeCommands(
  packageJsonPath: string,
  commands: FarmUpgradeCommand[],
  packages: FarmUpgradePackage[],
  runCommand: FarmUpgradeCommandRunner,
): Promise<void> {
  const repeatedPackages = getRepeatedPackages(packages);
  for (const [index, command] of commands.entries()) {
    if (repeatedPackages.length > 0 && index === commands.length - 1) {
      await restoreRepeatedDependencySections(packageJsonPath, repeatedPackages);
    }
    await runCommand(command);
  }
}

/**
 * Core pins Vite exactly. An app that declares another version keeps its own (npm and pnpm both
 * do), installs core's copy beside it, and loads two Vites, so `vite` follows core's pin.
 */
async function followCoreVite(
  plan: FarmUpgradePlan,
  runCommand: FarmUpgradeCommandRunner,
): Promise<{ from: string; to: string } | undefined> {
  if (plan.vite.length === 0) return undefined;
  const core = await readInstalledCoreManifest(plan.root);
  if (!core) {
    throw new Error(
      `Upgraded the Farm.js packages, but could not find the installed @farm.js/core to read the Vite version it pins. Set \`vite\` in ${plan.packageJsonPath} to the \`dependencies.vite\` of @farm.js/core's package.json so the app installs one Vite.`,
    );
  }
  const pinned = core.dependencies?.vite;
  if (typeof pinned !== "string" || plan.vite.every((entry) => entry.current === pinned)) {
    return undefined;
  }

  const packages = plan.vite.map(({ section, current }) => ({
    name: "vite",
    current,
    section,
    target: `vite@${pinned}`,
  }));
  await runUpgradeCommands(
    plan.packageJsonPath,
    createUpgradeCommands(plan.root, plan.packageManager, packages, { exact: true }),
    packages,
    runCommand,
  );
  // pnpm 8 can retain a range such as ^8.4.1 even after add --save-exact vite@8.4.1.
  if (plan.packageManager === "pnpm") {
    const source = await readFile(plan.packageJsonPath, "utf8");
    const manifest = JSON.parse(source) as ProjectPackageJson;
    if (plan.vite.some(({ section }) => manifest[section]?.vite !== pinned)) {
      for (const { section } of plan.vite) (manifest[section] ??= {}).vite = pinned;
      await writeProjectManifest(plan.packageJsonPath, source, manifest);
      await runCommand({ command: "pnpm", args: ["install", "--lockfile-only"], cwd: plan.root });
    }
  }
  return { from: plan.vite[0].current, to: pinned };
}

/** The `@farm.js/core` the app resolves: the nearest node_modules above the project root. */
async function readInstalledCoreManifest(
  root: string,
): Promise<{ dependencies?: Record<string, unknown> } | undefined> {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const manifestPath = path.join(dir, "node_modules", "@farm.js", "core", "package.json");
    if (existsSync(manifestPath)) return JSON.parse(await readFile(manifestPath, "utf8"));
    if (path.dirname(dir) === dir) return undefined;
  }
}

export function formatFarmUpgradePlan(plan: FarmUpgradePlan): string {
  const release = plan.channel === "latest" ? "latest stable" : "latest beta";
  const lines = [
    `Farm upgrade: ${release}`,
    `Project: ${plan.root}`,
    `Package manager: ${plan.packageManager}`,
    "Packages:",
  ];

  for (const entry of plan.packages) {
    lines.push(`  ${entry.name} (${entry.section}): ${entry.current} -> ${plan.channel}`);
  }

  for (const entry of plan.vite) {
    lines.push(
      `  vite (${entry.section}): ${entry.current} -> the version @farm.js/core pins, after it installs`,
    );
  }

  if (plan.skipped.length > 0) {
    lines.push("Skipped local packages:");
    for (const entry of plan.skipped) {
      lines.push(`  ${entry.name} (${entry.current})`);
    }
  }

  lines.push("Commands:");
  for (const command of plan.commands) {
    lines.push(`  ${command.command} ${command.args.join(" ")}`);
  }

  return lines.join("\n");
}

export function detectFarmPackageManager(
  root: string,
  packageManagerField?: unknown,
): FarmPackageManager {
  return localPackageManager(root, packageManagerField) ?? "npm";
}

function localPackageManager(
  root: string,
  packageManagerField?: unknown,
): FarmPackageManager | undefined {
  if (typeof packageManagerField === "string") {
    const name = packageManagerField.split("@", 1)[0];
    if (isFarmPackageManager(name)) return name;
  }

  const lockfileCandidates: Array<[FarmPackageManager, string[]]> = [
    ["pnpm", ["pnpm-lock.yaml"]],
    ["yarn", ["yarn.lock"]],
    ["bun", ["bun.lock", "bun.lockb"]],
    ["npm", ["package-lock.json", "npm-shrinkwrap.json"]],
  ];

  for (const [packageManager, lockfiles] of lockfileCandidates) {
    if (lockfiles.some((lockfile) => existsSync(path.join(root, lockfile)))) {
      return packageManager;
    }
  }

  return undefined;
}

async function detectUpgradePackageManager(
  root: string,
  field: unknown,
): Promise<FarmPackageManager> {
  const local = localPackageManager(root, field);
  if (local) return local;

  // A member can share the workspace's lockfile and packageManager. Never move the command there.
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
      const file = path.join(dir, "package.json");
      const manifest = existsSync(file) ? JSON.parse(await readFile(file, "utf8")) : undefined;
      return detectFarmPackageManager(dir, manifest?.packageManager);
    }
    if (path.dirname(dir) === dir || existsSync(path.join(dir, ".git"))) return "npm";
  }
}

/** Only a pnpm install targeting the root itself needs explicit workspace approval. */
export function packageAddArgs(root: string, packageManager: FarmPackageManager): string[] {
  if (packageManager === "npm") return ["install"];
  return packageManager === "pnpm" && existsSync(path.join(root, "pnpm-workspace.yaml"))
    ? ["add", "--workspace-root"]
    : ["add"];
}

function createUpgradeCommands(
  root: string,
  packageManager: FarmPackageManager,
  packages: FarmUpgradePackage[],
  { exact = false }: { exact?: boolean } = {},
): FarmUpgradeCommand[] {
  const addArgs = packageAddArgs(root, packageManager);
  // npm saves `pkg@1.2.3` as `^1.2.3`, which a later install may resolve past the pin.
  const exactFlags = !exact
    ? []
    : packageManager === "npm" || packageManager === "pnpm"
      ? ["--save-exact"]
      : ["--exact"];

  const commands = DEPENDENCY_SECTIONS.flatMap((section) => {
    const targets = packages
      .filter((entry) => entry.section === section)
      .map((entry) => entry.target);
    if (targets.length === 0) return [];

    return [
      {
        command: packageManager,
        args: [
          ...addArgs,
          ...getDependencySectionFlags(packageManager, section),
          ...exactFlags,
          ...targets,
        ],
        cwd: root,
      },
    ];
  });

  if (getRepeatedPackages(packages).length > 0) {
    commands.push({ command: packageManager, args: ["install"], cwd: root });
  }
  return commands;
}

function getRepeatedPackages(packages: FarmUpgradePackage[]): FarmUpgradePackage[][] {
  const byName = new Map<string, FarmUpgradePackage[]>();
  for (const entry of packages) {
    const entries = byName.get(entry.name) ?? [];
    entries.push(entry);
    byName.set(entry.name, entries);
  }
  return [...byName.values()].filter((entries) => entries.length > 1);
}

async function restoreRepeatedDependencySections(
  packageJsonPath: string,
  repeatedPackages: FarmUpgradePackage[][],
): Promise<void> {
  const source = await readFile(packageJsonPath, "utf8");
  const packageJson = JSON.parse(source) as ProjectPackageJson;

  for (const entries of repeatedPackages) {
    const installedSpecifier =
      entries
        .map((entry) => packageJson[entry.section]?.[entry.name])
        .find(
          (value, index): value is string =>
            typeof value === "string" && value !== entries[index].current,
        ) ??
      [...entries]
        .reverse()
        .map((entry) => packageJson[entry.section]?.[entry.name])
        .find((value): value is string => typeof value === "string");
    if (!installedSpecifier) {
      throw new Error(
        `Package manager removed ${entries[0].name} while upgrading repeated dependency sections.`,
      );
    }
    for (const entry of entries) {
      const section = (packageJson[entry.section] ??= {});
      section[entry.name] = installedSpecifier;
    }
  }

  await writeProjectManifest(packageJsonPath, source, packageJson);
}

async function writeProjectManifest(
  packageJsonPath: string,
  source: string,
  packageJson: ProjectPackageJson,
): Promise<void> {
  const indentation = /^([\t ]+)"/m.exec(source)?.[1] ?? "  ";
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, indentation)}\n`, "utf8");
}

function getDependencySectionFlags(
  packageManager: FarmPackageManager,
  section: FarmDependencySection,
): string[] {
  if (section === "dependencies") return [];

  if (packageManager === "yarn" || packageManager === "bun") {
    if (section === "devDependencies") return ["--dev"];
    if (section === "optionalDependencies") return ["--optional"];
    return ["--peer"];
  }

  if (section === "devDependencies") return ["--save-dev"];
  if (section === "optionalDependencies") return ["--save-optional"];
  return ["--save-peer"];
}

export function runFarmUpgradeCommand(command: FarmUpgradeCommand): Promise<void> {
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === "win32";
    // Node rejects spawning .cmd/.bat files without a shell since the fix for
    // CVE-2024-27980 (EINVAL), so Windows runs through cmd.exe, which resolves
    // the bare name with PATHEXT: npm/pnpm/yarn are .cmd shims but bun usually
    // ships as bun.exe. Safe here: the command is one of npm|pnpm|yarn|bun and
    // the arguments are literal flags plus name@channel package specs.
    const child = spawn(command.command, command.args, {
      cwd: command.cwd,
      env: command.env ?? process.env,
      stdio: "inherit",
      shell: isWindows,
    });

    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      const termination = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
      reject(new Error(`${command.command} ${command.args.join(" ")} failed with ${termination}.`));
    });
  });
}

function isLocalSpecifier(specifier: string): boolean {
  return LOCAL_SPECIFIER_PREFIXES.some((prefix) => specifier.startsWith(prefix));
}

function isFarmPackageManager(value: string): value is FarmPackageManager {
  return value === "npm" || value === "pnpm" || value === "yarn" || value === "bun";
}

function assertUpgradeChannel(channel: FarmUpgradeChannel): void {
  if (channel !== "latest" && channel !== "beta") {
    throw new Error('Farm upgrade channel must be "latest" or "beta".');
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
