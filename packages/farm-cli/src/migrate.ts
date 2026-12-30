import { loadConfig, logger } from "@farm.js/core/internal/cli-runtime";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

type FarmMigrationCommand =
  | string
  | {
      command: string;
      name?: string;
      cwd?: string;
      env?: Record<string, string | undefined>;
      skip?: boolean;
    };

type FarmMigrationsUserConfig = { commands?: FarmMigrationCommand[] } | FarmMigrationCommand[];

export interface MigrateFarmOptions {
  root?: string;
  configPath?: string;
  commands?: string[];
  dryRun?: boolean;
  source?: FarmFrameworkMigrationSource | "inspect";
  write?: boolean;
  force?: boolean;
}

interface ResolvedMigrationCommand {
  command: string;
  name: string;
  cwd: string;
  env?: Record<string, string | undefined>;
}

export type FarmFrameworkMigrationSource = "next" | "tanstack";

type MigrationOperationKind = "write-file" | "copy-file" | "update-package";

export interface FrameworkDetection {
  source: FarmFrameworkMigrationSource;
  confidence: number;
  evidence: string[];
}

export interface FrameworkMigrationOperation {
  kind: MigrationOperationKind;
  path: string;
  description: string;
  content?: string;
  /** The file that a `copy-file` operation copies byte for byte. */
  source?: string;
  skipped?: boolean;
  reason?: string;
  changes?: string[];
}

export interface FrameworkMigrationPlan {
  source: FarmFrameworkMigrationSource;
  root: string;
  confidence: number;
  evidence: string[];
  operations: FrameworkMigrationOperation[];
  warnings: string[];
  manual: string[];
}

export async function migrateFarm(options: MigrateFarmOptions = {}) {
  const root = path.resolve(options.root || process.cwd());

  if (options.source) {
    if (options.source === "inspect") {
      const detections = await inspectFrameworkMigrations(root);
      printFrameworkInspection(root, detections);
      return detections;
    }

    if (!isFrameworkMigrationSource(options.source)) {
      throw new Error(
        `Unsupported migration source "${options.source}". Use "inspect", "next", or "tanstack".`,
      );
    }

    const plan = await createFrameworkMigrationPlan(root, options.source, {
      force: options.force,
    });
    printFrameworkMigrationPlan(plan, Boolean(options.write && !options.dryRun));

    if (!options.write || options.dryRun) {
      logger.info(`Dry run only. Re-run with "farm migrate ${options.source} --write" to apply.`);
      return plan;
    }

    await applyFrameworkMigrationPlan(plan);
    logger.success(
      `Applied ${formatOperationCount(plan.operations.filter((operation) => !operation.skipped).length)}.`,
    );
    return plan;
  }

  const cliCommands = options.commands?.filter(Boolean) || [];
  const userConfig = await loadConfig(root, options.configPath, "development");
  const configuredCommands = getConfiguredCommands(userConfig?.migrations);
  const commandEntries = cliCommands.length ? cliCommands : configuredCommands;
  const commands = commandEntries
    .map((entry, index) => resolveMigrationCommand(root, entry, index))
    .filter((entry): entry is ResolvedMigrationCommand => !!entry);

  if (!commands.length) {
    throw new Error(
      "No migrations configured. Add migrations.commands to farm.config.ts or pass --command.",
    );
  }

  if (options.dryRun) {
    logger.info(`Found ${formatCount(commands.length)} to run:`);
    for (const command of commands) {
      logger.info(`  ${command.name}: ${command.command}`);
    }
    return;
  }

  for (const command of commands) {
    logger.info(`Running ${command.name}: ${command.command}`);
    await runMigrationCommand(command);
  }

  logger.success(`Ran ${formatCount(commands.length)} successfully.`);
}

function getConfiguredCommands(migrations: FarmMigrationsUserConfig | undefined) {
  if (!migrations) return [];
  if (Array.isArray(migrations)) return migrations;
  return migrations.commands || [];
}

function resolveMigrationCommand(
  root: string,
  entry: FarmMigrationCommand,
  index: number,
): ResolvedMigrationCommand | null {
  if (typeof entry === "string") {
    const command = entry.trim();
    if (!command) {
      throw new Error(`Migration command ${index + 1} is empty.`);
    }

    return {
      command,
      name: `migration ${index + 1}`,
      cwd: root,
    };
  }

  if (entry.skip) return null;
  const command = entry.command.trim();
  if (!command) {
    throw new Error(`Migration command ${index + 1} is empty.`);
  }

  return {
    command,
    name: entry.name || `migration ${index + 1}`,
    cwd: entry.cwd ? path.resolve(root, entry.cwd) : root,
    env: entry.env,
  };
}

function runMigrationCommand(command: ResolvedMigrationCommand) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command.command, {
      cwd: command.cwd,
      env: {
        ...process.env,
        ...command.env,
      },
      shell: true,
      stdio: "inherit",
    });

    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      const reason = signal ? `signal ${signal}` : `exit code ${code}`;
      reject(new Error(`${command.name} failed with ${reason}.`));
    });
  });
}

function formatCount(count: number) {
  return `${count} migration command${count === 1 ? "" : "s"}`;
}

function formatOperationCount(count: number) {
  return `${count} migration operation${count === 1 ? "" : "s"}`;
}

function isFrameworkMigrationSource(value: string): value is FarmFrameworkMigrationSource {
  return value === "next" || value === "tanstack";
}

export async function inspectFrameworkMigrations(root: string): Promise<FrameworkDetection[]> {
  const packageJson = await readPackageJson(root);
  const detections = [detectNext(root, packageJson), detectTanStack(root, packageJson)]
    .filter((entry): entry is FrameworkDetection => entry.confidence > 0)
    .sort((a, b) => b.confidence - a.confidence);

  return detections;
}

export async function createFrameworkMigrationPlan(
  root: string,
  source: FarmFrameworkMigrationSource,
  options: { force?: boolean } = {},
): Promise<FrameworkMigrationPlan> {
  const detections = await inspectFrameworkMigrations(root);
  const detection =
    detections.find((entry) => entry.source === source) ||
    ({
      source,
      confidence: 0,
      evidence: [`No ${source} markers detected.`],
    } satisfies FrameworkDetection);

  const packageJson = await readPackageJson(root);
  const plan: FrameworkMigrationPlan = {
    source,
    root,
    confidence: detection.confidence,
    evidence: detection.evidence,
    operations: [],
    warnings: [],
    manual: [],
  };

  let serverActionFile: string | undefined;
  if (source === "next") {
    serverActionFile = await planNextMigration(root, packageJson, plan, options);
  } else {
    await planTanStackMigration(root, packageJson, plan, options);
  }

  addSharedFarmFiles(root, packageJson, plan, { ...options, serverActionFile });
  return plan;
}

/** Plans the migration of a Next.js app and returns the first file with a server action, if any. */
async function planNextMigration(
  root: string,
  packageJson: any,
  plan: FrameworkMigrationPlan,
  options: { force?: boolean },
): Promise<string | undefined> {
  const rootAppDir = path.join(root, "app");
  const srcAppDir = path.join(root, "src", "app");
  const sourceAppDir = existsSync(rootAppDir)
    ? rootAppDir
    : existsSync(srcAppDir)
      ? srcAppDir
      : null;

  if (!sourceAppDir) {
    plan.warnings.push("No Next App Router directory found at app/ or src/app/.");
    if (existsSync(path.join(root, "pages"))) {
      plan.manual.push(
        "Pages Router files in pages/ need manual conversion to src/app/**/page.tsx.",
      );
    }
    return;
  }

  const allFiles = await collectFiles(sourceAppDir);
  const publicFiles = allFiles.filter(
    (file) => path.dirname(file) === sourceAppDir && isNextRootStaticFile(file),
  );
  const files = allFiles.filter(
    (file) => isMigratableTextFile(file) && !publicFiles.includes(file),
  );
  const moved = { from: sourceAppDir, to: srcAppDir, aliases: readTsconfigPaths(root).aliases };
  planNextPublicFiles(root, publicFiles, plan, options);
  for (const file of allFiles) {
    const name = path.basename(file);
    if (isMigratableTextFile(file) || publicFiles.includes(file) || name.startsWith(".")) continue;
    if (/^(?:(?:apple-)?icon\d?\.|favicon\.ico$|sitemap\.xml$)/.test(name)) {
      plan.manual.push(
        `Review ${toPosix(path.relative(root, file))}; Farm.js does not read this file name in a route folder. Move it to public/${name.startsWith("sitemap") ? "" : " and name it in that route's metadata"}.`,
      );
    }
    // Images and fonts that the code imports, and opengraph-image.png, keep their place.
    if (sourceAppDir === srcAppDir) continue;
    addCopyFileOperation(plan, {
      root,
      source: file,
      target: path.join(srcAppDir, path.relative(sourceAppDir, file)),
      force: options.force,
    });
  }

  const jsxFiles: string[] = [];
  let serverActionFile: string | undefined;
  for (const file of files) {
    const relative = path.relative(sourceAppDir, file);
    let target = path.join(srcAppDir, relative);
    const content = await readFile(file, "utf8");
    if (hasUseServerDirective(file, content)) {
      serverActionFile ??= toPosix(path.relative(root, target));
    }
    if (hasJsxInJsFile(file, content)) {
      if (sourceAppDir === srcAppDir) jsxFiles.push(file);
      else target = `${target}x`;
    }
    const transformed = relocateRelativePaths(transformNextContent(content), file, target, moved);

    collectNextManualNotes(relative, transformed, plan);
    await addWriteFileOperation(plan, {
      root,
      source: file,
      target,
      content: transformed,
      description:
        sourceAppDir === srcAppDir
          ? `Update Next-compatible app file ${toPosix(path.join("src/app", relative))}`
          : `Copy Next App Router file to ${toPosix(path.relative(root, target))}`,
      force: options.force,
      allowExisting: sourceAppDir === srcAppDir,
    });
  }

  // Code outside the App Router (components/, lib/, hooks/, ...) imports next/link and
  // friends too. Rewrite the supported imports in place, or the routes keep loading Next.js
  // through the modules they import.
  for (const file of await collectSharedSourceFiles(root, sourceAppDir)) {
    const content = await readFile(file, "utf8");
    if (hasUseServerDirective(file, content)) {
      serverActionFile ??= toPosix(path.relative(root, file));
    }
    if (hasJsxInJsFile(file, content)) jsxFiles.push(file);
    const transformed = relocateRelativePaths(transformNextContent(content), file, file, moved);
    const relative = path.relative(root, file);
    if (
      sourceAppDir !== srcAppDir &&
      /^tailwind\.config\.[cm]?[jt]s$/.test(relative) &&
      /["'`](?:\.\/)?app\//.test(content)
    ) {
      plan.manual.push(
        `Add ./src/app/** to content in ${relative}; it lists the old app folder, so classes used only in the copied files get no CSS once you delete that folder.`,
      );
    }
    // next.config.* has a review note of its own.
    if (!/^next\.config\.[cm]?[jt]s$/.test(relative)) {
      collectNextManualNotes(relative, transformed, plan);
    }
    if (transformed === content) continue;
    await addWriteFileOperation(plan, {
      root,
      source: file,
      target: file,
      content: transformed,
      description: `Update Next imports in ${toPosix(relative)}`,
      force: options.force,
    });
  }

  if (jsxFiles.length > 0) {
    const renames = jsxFiles
      .map((file) => toPosix(path.relative(root, file)))
      .map((file) => `git mv "${file}" "${file}x"`);
    plan.manual.push(
      `Rename the .js files that contain JSX to .jsx, which Farm.js needs to compile it: ${renames.join(" && ")}`,
    );
  }

  await planShadcnConfig(root, sourceAppDir, srcAppDir, plan);
  await planNextMiddleware(root, sourceAppDir, srcAppDir, plan, options);

  if (
    [
      "next.config.js",
      "next.config.mjs",
      "next.config.cjs",
      "next.config.ts",
      "next.config.mts",
    ].some((file) => existsSync(path.join(root, file)))
  ) {
    plan.manual.push(
      "Review next.config.* and move equivalent settings into farm.config.ts or Vite config.",
    );
  }

  if (packageJson) {
    const migratedPackage = createMigratedPackageJson(packageJson, "next");
    addPackageOperation(root, plan, migratedPackage);
  }
  return serverActionFile;
}

/** The static files of the app folder that Next.js serves at the root of the site. */
function isNextRootStaticFile(file: string) {
  return /^(?:favicon\.ico|icon\d?\.(?:ico|jpe?g|png|svg)|apple-icon\d?\.(?:jpe?g|png)|manifest\.(?:json|webmanifest)|robots\.txt|sitemap\.xml)$/.test(
    path.basename(file),
  );
}

/**
 * Farm.js serves these files from public/, at the URLs they had. It links public/favicon.ico by
 * itself; the metadata of the root layout names the other icons and the manifest.
 */
function planNextPublicFiles(
  root: string,
  files: string[],
  plan: FrameworkMigrationPlan,
  options: { force?: boolean },
) {
  for (const file of files) {
    addCopyFileOperation(plan, {
      root,
      source: file,
      target: path.join(root, "public", path.basename(file)),
      force: options.force,
    });
  }

  const urls = (pattern: RegExp) =>
    files.map((file) => `/${path.basename(file)}`).filter((url) => pattern.test(url));
  const value = (list: string[]) => JSON.stringify(list.length > 1 ? list : list[0]);
  const icons = urls(/^\/icon/);
  const appleIcons = urls(/^\/apple-icon/);
  const [manifest] = urls(/^\/manifest/);
  const iconFields = [
    // Metadata icons replace the favicon.ico link, so name it with them.
    icons.length > 0 && `icon: ${value([...urls(/^\/favicon/), ...icons])}`,
    appleIcons.length > 0 && `apple: ${value(appleIcons)}`,
  ].filter(Boolean);
  const fields = [
    iconFields.length > 0 && `icons: { ${iconFields.join(", ")} }`,
    manifest && `manifest: ${value([manifest])}`,
  ].filter(Boolean);
  if (fields.length > 0) {
    plan.manual.push(
      `Add ${fields.join(" and ")} to the metadata in src/app/layout; Farm.js serves these files from public/ but does not link them by itself.`,
    );
  }
}

/**
 * components.json tells `shadcn add` which stylesheet to update. Left at app/globals.css, new
 * theme colors go to the old file, which the migrated app no longer loads.
 */
async function planShadcnConfig(
  root: string,
  sourceAppDir: string,
  srcAppDir: string,
  plan: FrameworkMigrationPlan,
) {
  const file = path.join(root, "components.json");
  if (sourceAppDir === srcAppDir || !existsSync(file)) return;
  const content = await readFile(file, "utf8");
  const updated = content.replace(
    /("css"\s*:\s*")((?:\.\/)?app\/)/,
    (_match, key) => `${key}src/app/`,
  );
  if (updated === content) return;
  await addWriteFileOperation(plan, {
    root,
    source: file,
    target: file,
    content: updated,
    description: "Point shadcn/ui at the stylesheet in src/app in components.json",
  });
}

const MIDDLEWARE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];

function findNextMiddlewareFiles(dir: string): string[] {
  // Next 16 renamed middleware.ts to proxy.ts; both still load.
  return ["proxy", "middleware"].flatMap((name) =>
    MIDDLEWARE_EXTENSIONS.map((extension) => path.join(dir, `${name}${extension}`)).filter((file) =>
      existsSync(file),
    ),
  );
}

/**
 * Next loads middleware.ts / proxy.ts from the folder that holds the app directory (the
 * project root, or src/). Farm only discovers middleware inside the app directory, so a
 * file left at either place never runs and the pages it guarded are served unchecked.
 */
async function planNextMiddleware(
  root: string,
  sourceAppDir: string,
  srcAppDir: string,
  plan: FrameworkMigrationPlan,
  options: { force?: boolean },
) {
  const nextDir = path.dirname(sourceAppDir);
  const otherDir = nextDir === root ? path.join(root, "src") : root;
  const [source, ...shadowed] = findNextMiddlewareFiles(nextDir);
  const relative = (file: string) => toPosix(path.relative(root, file));

  for (const file of shadowed) {
    plan.warnings.push(
      `${relative(file)} was not migrated; only ${relative(source)} moved to src/app/middleware.*. Merge any checks it adds there.`,
    );
  }
  for (const file of findNextMiddlewareFiles(otherDir)) {
    plan.warnings.push(
      source
        ? `${relative(file)} was not migrated: Next runs ${relative(source)} for this app, not this file.`
        : `${relative(file)} was not migrated: Next only loads middleware next to ${relative(sourceAppDir)}/, so it did not run. Move it to src/app/middleware.* if it should guard the app.`,
    );
  }
  if (!source) return;

  const extension = path.extname(source);
  const targetRelative = toPosix(path.join("src/app", `middleware${extension}`));
  const isProxy = path.basename(source, extension) === "proxy";
  const original = await readFile(source, "utf8");
  const content = toFarmMiddlewareExports(original, isProxy);
  if (!content) {
    plan.warnings.push(
      `${relative(source)} has no ${isProxy ? "proxy" : "middleware"} or default export Farm can call; add \`export function middleware(request)\` to ${targetRelative} or it will not run.`,
    );
  }
  const target = path.join(srcAppDir, `middleware${extension}`);
  await addWriteFileOperation(plan, {
    root,
    source,
    target,
    content: relocateRelativePaths(content ?? original, source, target, {
      from: sourceAppDir,
      to: srcAppDir,
      aliases: readTsconfigPaths(root).aliases,
    }),
    description: `Copy ${relative(source)} to ${targetRelative}`,
    force: options.force,
  });
  for (const matcher of findUnsupportedMatcherStrings(original)) {
    plan.warnings.push(
      `${targetRelative} uses matcher "${matcher}", which uses regular-expression syntax or an inline param that Farm string matchers do not support. Farm will not run this middleware until the matcher is a supported string or a RegExp, for example /^\\/(?!api|_next).*/.`,
    );
  }
  plan.manual.push(
    "Review migrated middleware for next/server APIs; Farm middleware uses @farm.js/core/middleware.",
  );
}

/**
 * Farm calls a named `middleware(request, context)` export the way Next does, but treats a
 * default export as Farm `(ctx, next)` middleware. Expose the Next handler as `middleware`.
 * Returns null when no handler export was found.
 */
function toFarmMiddlewareExports(content: string, isProxy: boolean): string | null {
  const named = isProxy ? "proxy" : "middleware";
  if (
    /\bexport\s+(?:async\s+)?function\s+middleware\b|\bexport\s+(?:const|let|var)\s+middleware\b/.test(
      content,
    )
  ) {
    return content;
  }
  if (
    isProxy &&
    /\bexport\s+(?:async\s+)?function\s+proxy\b|\bexport\s+(?:const|let|var)\s+proxy\b/.test(
      content,
    )
  ) {
    return `${content.trimEnd()}\n\nexport { proxy as middleware };\n`;
  }

  // `export { handler as proxy }`, `export { proxy }`, `export { handler as default }`.
  const exportList = new RegExp(`\\bexport\\s*\\{([^}]*\\b(?:${named}|default)\\b[^}]*)\\}`);
  const list = content.match(exportList);
  if (list) {
    const specifiers = list[1]
      .split(",")
      .map((specifier) => {
        const [local, exported = local] = specifier.trim().split(/\s+as\s+/);
        if (exported !== named && exported !== "default") return specifier.trim();
        return local === "middleware" ? local : `${local} as middleware`;
      })
      .filter(Boolean);
    return content.replace(list[0], `export { ${specifiers.join(", ")} }`);
  }

  const defaultExport = content.match(
    /\bexport\s+default\s+(?:(async\s+)?function\b\s*([A-Za-z_$][\w$]*)?|([A-Za-z_$][\w$]*)\s*;?\s*$)/m,
  );
  if (defaultExport) {
    const [statement, isAsync = "", functionName, identifier] = defaultExport;
    if (identifier) {
      return content.replace(
        statement,
        identifier === "middleware"
          ? "export { middleware };"
          : `export { ${identifier} as middleware };`,
      );
    }
    if (statement.includes("function")) {
      if (!functionName || functionName === "middleware") {
        return content.replace(statement, `export ${isAsync}function middleware`);
      }
      return `${content.replace(statement, `export ${isAsync}function ${functionName}`).trimEnd()}\n\nexport { ${functionName} as middleware };\n`;
    }
  }
  // `export default clerkMiddleware(...)`, `export default auth((req) => ...)`.
  if (/\bexport\s+default\s+/.test(content)) {
    return content.replace(/\bexport\s+default\s+/, "export const middleware = ");
  }
  return null;
}

/** Matcher strings in a Next `config` export that Farm cannot compile (see core's matcher). */
function findUnsupportedMatcherStrings(content: string): string[] {
  const start = content.match(/\bmatcher\s*:\s*/);
  if (!start) return [];
  const strings: string[] = [];
  let index = start.index! + start[0].length;
  const inArray = content[index] === "[";
  if (inArray) index++;
  while (index < content.length) {
    const char = content[index];
    if (char === '"' || char === "'" || char === "`") {
      let value = "";
      for (index++; index < content.length && content[index] !== char; index++) {
        value += content[index] === "\\" ? content[++index] : content[index];
      }
      strings.push(value);
      if (!inArray) break;
    } else if (!inArray || char === "]") {
      break;
    }
    index++;
  }
  return strings.filter((matcher) => !isSupportedFarmMatcherString(matcher));
}

function isSupportedFarmMatcherString(pattern: string): boolean {
  if (pattern === "*" || pattern === "/(.*)") return true;
  // Mirrors MATCHER_UNSUPPORTED_LITERAL in core's middleware/matcher.ts.
  const unsupportedLiteral = /[()[\]|\\{}^$?:]|\.[*+]/;
  const paramName = /^[\p{L}\p{N}_$-]+$/u;
  const subtree = pattern.endsWith("(.*)");
  const segments = (subtree ? pattern.slice(0, -4) : pattern).split("/").filter(Boolean);
  return segments.every((segment) => {
    if (subtree) {
      return !unsupportedLiteral.test(segment) && !segment.includes("*");
    }
    if (segment === "*" || segment === "**") return true;
    if (segment.startsWith(":")) return paramName.test(segment.slice(1).replace(/[*+?]$/, ""));
    const bracket = /^\[\[\.\.\.(.+)\]\]$|^\[\.\.\.(.+)\]$|^\[(.+)\]$/.exec(segment);
    if (bracket) return paramName.test(bracket[1] ?? bracket[2] ?? bracket[3]);
    return !unsupportedLiteral.test(segment);
  });
}

async function planTanStackMigration(
  root: string,
  packageJson: any,
  plan: FrameworkMigrationPlan,
  options: { force?: boolean },
) {
  const routesDir = [path.join(root, "src", "routes"), path.join(root, "routes")].find((dir) =>
    existsSync(dir),
  );

  if (!routesDir) {
    plan.warnings.push("No TanStack Router file-route directory found at src/routes/ or routes/.");
    return;
  }

  const appDir = path.join(root, "src", "app");
  const files = (await collectFiles(routesDir)).filter((file) => {
    const basename = path.basename(file);
    // TanStack ignores files and folders that start with "-".
    if (/(^|\/)-/.test(toPosix(path.relative(routesDir, file)))) return false;
    return (
      /\.(tsx|ts|jsx|js)$/.test(file) &&
      basename !== "routeTree.gen.ts" &&
      basename !== "routeTree.gen.tsx"
    );
  });

  const claimed = new Map<string, string>();
  for (const file of files) {
    const relative = toPosix(path.relative(root, file));
    const target = getTanStackTargetPath(routesDir, file, appDir);
    if (!target) {
      plan.manual.push(
        `Review ${relative}; root routes and route trees are not copied automatically.`,
      );
      continue;
    }

    const original = await readFile(file, "utf8");
    const targetRelative = toPosix(path.relative(root, target));
    if (isTanStackServerRoute(original)) {
      const inApi = targetRelative.startsWith("src/app/api/");
      plan.manual.push(
        `Review ${relative}; it is a server route. ${
          inApi
            ? `Export its handlers from ${targetRelative.replace(/page\.tsx$/, "route.ts")}.`
            : "Register its handlers with defineRoutes in src/farm.routes.ts, because route.ts files work only under src/app/api."
        }`,
      );
      continue;
    }
    const layout = getTanStackLayoutPath(routesDir, file, files, original);
    if (layout) {
      plan.manual.push(
        `Review ${relative}; it is the layout of the routes under it. Move its component to src/app/${layout.path} and render {children} where it has <Outlet />.${
          layout.pathless
            ? " Move the pages it wraps into that folder too; its name is not part of their URLs."
            : ""
        }`,
      );
      continue;
    }
    if (isTanStackPathlessRoute(routesDir, file)) {
      plan.manual.push(
        `Review ${relative}; it has no URL and no layout of its own. Move its beforeLoad or loader to middleware or to the pages under it.`,
      );
      continue;
    }
    const other = claimed.get(target);
    if (other) {
      plan.manual.push(`Review ${relative}; ${other} already became ${targetRelative}.`);
      continue;
    }
    claimed.set(target, relative);

    collectTanStackImportNotes(relative, original, plan);
    const transformed = relocateRelativePaths(
      transformTanStackContent(original, relative, plan),
      file,
      target,
    );
    await addWriteFileOperation(plan, {
      root,
      source: file,
      target,
      content: transformed,
      description: `Convert TanStack route to ${toPosix(path.relative(root, target))}`,
      force: options.force,
    });
  }

  await warnTanStackPathlessGuards(root, routesDir, files, appDir, plan);

  // Pages load components from outside the route files, and those use TanStack's router too.
  const colocated = (await collectFiles(routesDir)).filter((file) => !files.includes(file));
  for (const file of [...(await collectSharedSourceFiles(root, routesDir)), ...colocated]) {
    collectTanStackImportNotes(
      toPosix(path.relative(root, file)),
      await readFile(file, "utf8"),
      plan,
    );
  }

  plan.manual.push(
    "Review loaders, beforeLoad hooks, search params, and Route.use* calls; Farm page modules should move that logic into props, API routes, or server helpers.",
  );

  if (packageJson) {
    const migratedPackage = createMigratedPackageJson(packageJson, "tanstack");
    addPackageOperation(root, plan, migratedPackage);
  }
}

/** A route file's name as TanStack splits it: on "/" and ".", but not on an escaped "[.]". */
function getTanStackRouteSegments(routesDir: string, file: string): string[] {
  return toPosix(path.relative(routesDir, file))
    .replace(/\.(tsx|ts|jsx|js)$/, "")
    .split(/\/|(?<!\[)\.(?!\])/)
    .filter(Boolean);
}

/** The same without the words that add nothing to the route: posts.lazy and posts/route are posts. */
function getTanStackRoutePath(routesDir: string, file: string): string[] {
  const segments = getTanStackRouteSegments(routesDir, file);
  if (segments.length > 1 && segments[segments.length - 1] === "lazy") segments.pop();
  if (segments.length > 1 && segments[segments.length - 1] === "route") segments.pop();
  return segments;
}

function isTanStackPathlessRoute(routesDir: string, file: string): boolean {
  return getTanStackRoutePath(routesDir, file).pop()?.startsWith("_") === true;
}

/** Where the component of a layout route goes, relative to src/app. Null for a page. */
function getTanStackLayoutPath(
  routesDir: string,
  file: string,
  files: string[],
  content: string,
): { path: string; pathless: boolean } | null {
  if (!/<Outlet\b/.test(content)) return null;
  const segments = getTanStackRoutePath(routesDir, file);
  const pathless = isTanStackPathlessRoute(routesDir, file);
  const wrapsRoutes = files.some((other) => {
    const child = getTanStackRoutePath(routesDir, other);
    return child.length > segments.length && segments.every((name, index) => child[index] === name);
  });
  if (!pathless && !wrapsRoutes) return null;
  // A pathless layout becomes a route group, which is not part of the URL either.
  const folders = segments.map((segment) =>
    segment.startsWith("_") ? `(${segment.slice(1)})` : convertTanStackSegment(segment),
  );
  return { path: [...folders, "layout.tsx"].join("/"), pathless };
}

/** A route that answers requests itself and renders nothing. */
function isTanStackServerRoute(content: string): boolean {
  if (/\bcreate(?:Server|API)FileRoute\s*\(/.test(content)) return true;
  return (
    /\bserver\s*:\s*\{/.test(content) &&
    /\bhandlers\b/.test(content) &&
    !/\bcomponent\s*[:,]/.test(content)
  );
}

/**
 * A pathless `_layout` route (or `__root`) whose `beforeLoad` gates its children is an
 * access check. The migration flattens the `_` segment away and copies no layout code, so
 * the children land in src/app with nothing in front of them.
 */
async function warnTanStackPathlessGuards(
  root: string,
  routesDir: string,
  files: string[],
  appDir: string,
  plan: FrameworkMigrationPlan,
) {
  for (const file of files) {
    const segments = getTanStackRouteSegments(routesDir, file);
    if (segments[segments.length - 1] === "route") segments.pop();
    const last = segments[segments.length - 1];
    if (!last?.startsWith("_")) continue;
    if (!/\bbeforeLoad\b/.test(await readFile(file, "utf8"))) continue;

    const isRoot = segments.length === 1 && last === "__root";
    const guarded = files
      .filter((child) => {
        if (child === file) return false;
        const childSegments = getTanStackRouteSegments(routesDir, child);
        return (
          isRoot ||
          (childSegments.length > segments.length &&
            segments.every((segment, index) => childSegments[index] === segment))
        );
      })
      .map((child) => getTanStackTargetPath(routesDir, child, appDir))
      .filter((target): target is string => Boolean(target))
      .map((target) => toPosix(path.relative(root, target)));
    if (!guarded.length) continue;

    plan.warnings.push(
      `${toPosix(path.relative(root, file))} guards its child routes with beforeLoad, but Farm does not run it after the ${last} layout is flattened. The access check is not active for ${unique(guarded).join(", ")}; move it into a src/app middleware.ts (with a matcher for those paths) before deploying.`,
    );
  }
}

function addSharedFarmFiles(
  root: string,
  packageJson: any,
  plan: FrameworkMigrationPlan,
  options: { force?: boolean; serverActionFile?: string },
) {
  const farmConfigPath = ["farm.config.ts", "farm.config.mts", "farm.config.js", "farm.config.mjs"]
    .map((file) => path.join(root, file))
    .find((file) => existsSync(file));

  const pathsConfig = readTsconfigPaths(root);
  const viteResolve = createViteResolveOptions(root, pathsConfig);
  if (!farmConfigPath) {
    const usesPath = viteResolve.some((line) => line.includes("path.resolve("));
    const settings = [
      ...(options.serverActionFile
        ? ["  // Runs the app's server actions.", "  serverComponents: true,"]
        : []),
      ...(viteResolve.length > 0
        ? [
            "  vite: {",
            "    resolve: {",
            ...viteResolve.map((line) => `      ${line}`),
            "    },",
            "  },",
          ]
        : []),
    ];
    const output = `${usesPath ? 'import path from "node:path";\n' : ""}import { defineConfig } from "@farm.js/core";

export default defineConfig({${settings.length > 0 ? `\n${settings.join("\n")}\n` : ""}});
`;
    const reasons = [
      ...(options.serverActionFile ? ["serverComponents, which its server actions need"] : []),
      ...(viteResolve.length > 0 ? [`the import paths from ${pathsConfig.file}`] : []),
    ];

    plan.operations.push({
      kind: "write-file",
      path: path.join(root, "farm.config.ts"),
      description: `Create farm.config.ts${reasons.length > 0 ? ` with ${reasons.join(" and ")}` : ""}`,
      content: output,
      skipped: false,
    });
  }
  if (
    farmConfigPath &&
    options.serverActionFile &&
    !/\bserverComponents\b/.test(readFileSync(farmConfigPath, "utf8"))
  ) {
    plan.manual.push(
      `Set serverComponents: true in ${path.basename(farmConfigPath)}; ${options.serverActionFile} has a "use server" function, and Farm.js runs server actions only with server components on.`,
    );
  }
  if (farmConfigPath && viteResolve.length > 0) {
    plan.manual.push(
      `${pathsConfig.file} maps imports that Farm.js does not resolve by itself. Add this to vite.resolve in ${path.basename(farmConfigPath)}: ${viteResolve.map((line) => line.trim()).join(" ")}`,
    );
  }

  const appDir = path.join(root, "src", "app");
  const layoutPath = path.join(appDir, "layout.tsx");
  const layoutPaths = [".tsx", ".ts", ".jsx", ".js"].map((extension) =>
    path.join(appDir, `layout${extension}`),
  );
  // Only scaffold a stub layout when nothing produces one. A Next app with a
  // root app/layout.tsx already queued a copy to this exact path; the file does
  // not exist at plan time, so an existsSync check alone adds the stub too, and
  // since operations run in order the stub overwrites the user's copied layout.
  const hasLayout = layoutPaths.some(
    (file) => existsSync(file) || plan.operations.some((operation) => operation.path === file),
  );
  if (!hasLayout) {
    plan.operations.push({
      kind: "write-file",
      path: layoutPath,
      description: "Create a minimal root layout",
      content: `import type { LayoutProps } from "@farm.js/core";

export default function Layout({ children }: LayoutProps) {
  return <>{children}</>;
}
`,
      skipped: false,
    });
  }

  if (!packageJson) {
    plan.warnings.push("No package.json found; add @farm.js/core and @farm.js/cli manually.");
  }
}

interface MovedFolder {
  from: string;
  to: string;
  aliases?: PathAlias[];
}

/**
 * Point the relative paths of a file that moves from `source` to `target` at the files they meant.
 * Files under `moved.from` are copied to `moved.to`, so paths to them follow the copy, whether they
 * are relative or start with an alias.
 */
function relocateRelativePaths(
  content: string,
  source: string,
  target: string,
  moved?: MovedFolder,
): string {
  const follow = (file: string) =>
    moved && isInside(moved.from, file)
      ? path.join(moved.to, path.relative(moved.from, file))
      : file;
  const relocate = (specifier: string) => {
    const [, file, suffix] = specifier.match(/^([^?#]*)(.*)$/)!;
    const alias = moved?.aliases?.find(({ prefix }) => file.startsWith(prefix));
    let destination: string;
    if (alias) {
      const meant = path.join(alias.directory, file.slice(alias.prefix.length));
      destination = follow(meant);
      if (destination === meant) return specifier;
      if (isInside(alias.directory, destination)) {
        return `${alias.prefix}${toPosix(path.relative(alias.directory, destination))}${suffix}`;
      }
    } else if (/^\.\.?(\/|$)/.test(file)) {
      destination = follow(path.resolve(path.dirname(source), file));
      if (path.resolve(path.dirname(target), file) === destination) return specifier;
    } else {
      return specifier;
    }
    const relative = toPosix(path.relative(path.dirname(target), destination)) || ".";
    return `${/^\.\.?(\/|$)/.test(relative) ? "" : "./"}${relative}${
      file.endsWith("/") ? "/" : ""
    }${suffix}`;
  };
  const replace = (text: string, pattern: RegExp) =>
    text.replace(
      pattern,
      (_match, before, quote, specifier) => `${before}${quote}${relocate(specifier)}${quote}`,
    );

  if (source.endsWith(".css")) {
    return replace(
      replace(
        content,
        /(@(?:import|config|plugin|reference|source)\s+(?:not\s+)?)(["'])([^"'\n]+)\2/g,
      ),
      /(\burl\(\s*)(["']?)(\.\.?\/[^"')\s]+)\2(?=\s*\))/g,
    );
  }
  if (!/\.([cm]?[jt]sx?|mdx)$/.test(source)) return content;
  if (/["']@farm\.js\/core\/font["']/.test(content)) {
    content = replace(
      content,
      /(\b(?:src|path)\s*:\s*)(["'`])(\.\.?\/[^"'`\n]+\.(?:woff2?|ttf|otf))\2/g,
    );
  }
  // The code that an MDX page shows stays as written.
  return content
    .split(source.endsWith(".mdx") ? /(^```[\s\S]*?^```)/m : /(?!)/)
    .map((text) =>
      text.startsWith("```")
        ? text
        : replace(
            replace(text, /(\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)(["'])([^"'\n]+)\2/g),
            /(\bnew\s+URL\(\s*)(["'])(\.\.?\/[^"'\n]*)\2(?=\s*,\s*import\.meta\.url)/g,
          ),
    )
    .join("");
}

async function addWriteFileOperation(
  plan: FrameworkMigrationPlan,
  options: {
    root: string;
    source?: string;
    target: string;
    content: string;
    description: string;
    force?: boolean;
    allowExisting?: boolean;
  },
) {
  const exists = existsSync(options.target);
  const sameFile = options.source && path.resolve(options.source) === path.resolve(options.target);
  const skipped = exists && !sameFile && !options.allowExisting && !options.force;

  plan.operations.push({
    kind: "write-file",
    path: options.target,
    description: options.description,
    content: options.content,
    skipped,
    reason: skipped
      ? `${toPosix(path.relative(options.root, options.target))} already exists; pass --force to overwrite.`
      : undefined,
  });
}

function addCopyFileOperation(
  plan: FrameworkMigrationPlan,
  options: { root: string; source: string; target: string; force?: boolean },
) {
  const relative = (file: string) => toPosix(path.relative(options.root, file));
  const skipped = existsSync(options.target) && !options.force;

  plan.operations.push({
    kind: "copy-file",
    path: options.target,
    source: options.source,
    description: `Copy ${relative(options.source)} to ${relative(options.target)}`,
    skipped,
    reason: skipped
      ? `${relative(options.target)} already exists; pass --force to overwrite.`
      : undefined,
  });
}

function addPackageOperation(
  root: string,
  plan: FrameworkMigrationPlan,
  migrated: { packageJson: any; changes: string[] },
) {
  if (!migrated.changes.length) return;

  plan.operations.push({
    kind: "update-package",
    path: path.join(root, "package.json"),
    description: "Update package.json scripts and Farm dependencies",
    content: `${JSON.stringify(migrated.packageJson, null, 2)}\n`,
    changes: migrated.changes,
  });
}

async function applyFrameworkMigrationPlan(plan: FrameworkMigrationPlan) {
  for (const operation of plan.operations) {
    if (operation.skipped) {
      logger.warn(
        `Skipped ${toPosix(path.relative(plan.root, operation.path))}: ${operation.reason}`,
      );
      continue;
    }

    await mkdir(path.dirname(operation.path), { recursive: true });
    if (operation.kind === "copy-file") {
      if (operation.source) await copyFile(operation.source, operation.path);
    } else {
      await writeFile(operation.path, operation.content || "", "utf8");
    }
  }
}

function printFrameworkInspection(root: string, detections: FrameworkDetection[]) {
  logger.info(`Migration inspection for ${root}`);

  if (!detections.length) {
    logger.warn("No supported framework detected yet. Supported sources: next, tanstack.");
    return;
  }

  for (const detection of detections) {
    logger.info(`${detection.source}: ${detection.confidence}% confidence`);
    for (const evidence of detection.evidence) {
      logger.info(`  - ${evidence}`);
    }
  }
}

function printFrameworkMigrationPlan(plan: FrameworkMigrationPlan, willWrite: boolean) {
  logger.info(
    `${willWrite ? "Applying" : "Prepared"} ${plan.source} migration plan (${plan.confidence}% confidence):`,
  );

  for (const evidence of plan.evidence) {
    logger.info(`  evidence: ${evidence}`);
  }

  if (!plan.operations.length) {
    logger.warn("No file operations were planned.");
  } else {
    logger.info("Operations:");
    for (const operation of plan.operations) {
      const marker = operation.skipped ? "skip" : willWrite ? "write" : "plan";
      logger.info(`  [${marker}] ${operation.description}`);
      if (operation.changes?.length) {
        for (const change of operation.changes) {
          logger.info(`        - ${change}`);
        }
      }
      if (operation.reason) {
        logger.info(`        ${operation.reason}`);
      }
    }
  }

  if (plan.warnings.length) {
    logger.warn("Warnings:");
    for (const warning of unique(plan.warnings)) {
      logger.warn(`  - ${warning}`);
    }
  }

  if (plan.manual.length) {
    logger.info("Manual review:");
    for (const note of unique(plan.manual)) {
      logger.info(`  - ${note}`);
    }
  }
}

function detectNext(root: string, packageJson: any): FrameworkDetection {
  const evidence: string[] = [];
  let confidence = 0;

  if (hasPackage(packageJson, "next")) {
    confidence += 55;
    evidence.push("package.json depends on next");
  }
  if (existsSync(path.join(root, "app"))) {
    confidence += 30;
    evidence.push("app/ directory exists");
  }
  if (existsSync(path.join(root, "src", "app"))) {
    confidence += 25;
    evidence.push("src/app/ directory exists");
  }
  if (
    existsSync(path.join(root, "next.config.js")) ||
    existsSync(path.join(root, "next.config.mjs"))
  ) {
    confidence += 15;
    evidence.push("next.config.* exists");
  }
  if (existsSync(path.join(root, "pages"))) {
    confidence += 10;
    evidence.push("pages/ directory exists");
  }

  return { source: "next", confidence: Math.min(confidence, 100), evidence };
}

function detectTanStack(root: string, packageJson: any): FrameworkDetection {
  const evidence: string[] = [];
  let confidence = 0;

  if (hasPackage(packageJson, "@tanstack/react-router")) {
    confidence += 60;
    evidence.push("package.json depends on @tanstack/react-router");
  }
  if (existsSync(path.join(root, "src", "routes"))) {
    confidence += 35;
    evidence.push("src/routes/ directory exists");
  }
  if (existsSync(path.join(root, "routes"))) {
    confidence += 25;
    evidence.push("routes/ directory exists");
  }
  if (existsSync(path.join(root, "src", "routeTree.gen.ts"))) {
    confidence += 15;
    evidence.push("src/routeTree.gen.ts exists");
  }

  return { source: "tanstack", confidence: Math.min(confidence, 100), evidence };
}

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir);
  const files: string[] = [];

  for (const entry of entries) {
    if (entry === "node_modules" || entry === ".next" || entry === ".output") continue;
    const fullPath = path.join(dir, entry);
    const info = await stat(fullPath);

    if (info.isDirectory()) {
      files.push(...(await collectFiles(fullPath)));
    } else if (info.isFile()) {
      files.push(fullPath);
    }
  }

  return files.sort();
}

// Build output, static assets, and the Pages Router live at the project root (pages/ also
// under src/). Deeper folders with these names, such as lib/build/, are ordinary source.
const SHARED_SOURCE_ROOT_SKIP = ["dist", "build", "out", "coverage", "public", "pages"];

/** Code files outside the App Router, for import rewrites. Content files are left alone. */
async function collectSharedSourceFiles(root: string, appDir: string): Promise<string[]> {
  const skipped = new Set([
    path.resolve(appDir),
    path.resolve(root, "src", "app"),
    path.resolve(root, "src", "pages"),
    ...SHARED_SOURCE_ROOT_SKIP.map((name) => path.resolve(root, name)),
  ]);
  const files: string[] = [];
  const visit = async (dir: string) => {
    for (const entry of await readdir(dir)) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      const fullPath = path.join(dir, entry);
      if (skipped.has(path.resolve(fullPath))) continue;
      // lstat: a symlink can loop back to a parent (ELOOP) or point outside the project,
      // where the migration must not write. Files it links to inside the root are visited
      // at their real path.
      const info = await lstat(fullPath);
      if (info.isDirectory()) await visit(fullPath);
      else if (info.isFile() && /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(entry)) {
        files.push(fullPath);
      }
    }
  };
  await visit(root);
  return files.sort();
}

function isInside(folder: string, file: string): boolean {
  const relative = path.relative(folder, file);
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..";
}

interface PathAlias {
  /** What an import starts with, such as `@/`. */
  prefix: string;
  directory: string;
}

interface TsconfigPaths {
  file: string;
  /** The `<prefix>/*` entries of `paths`, the longest prefix first. */
  aliases: PathAlias[];
  /** Whether it also maps imports that do not start with `@/`. */
  mapsOtherImports: boolean;
}

/** The imports that tsconfig.json, or jsconfig.json, points at project folders. */
function readTsconfigPaths(root: string): TsconfigPaths {
  const file = ["tsconfig.json", "jsconfig.json"].find((name) => existsSync(path.join(root, name)));
  const none = { file: file ?? "tsconfig.json", aliases: [], mapsOtherImports: false };
  if (!file) return none;
  try {
    const source = stripJsonComments(readFileSync(path.join(root, file), "utf8"));
    const { baseUrl, paths } = JSON.parse(source.replace(/,(\s*[}\]])/g, "$1")).compilerOptions;
    // `paths` resolve against `baseUrl` when it is set, as TypeScript does.
    const base = path.resolve(root, typeof baseUrl === "string" ? baseUrl : ".");
    const entries = Object.entries<string[]>(paths ?? {});
    return {
      file,
      aliases: entries
        .flatMap(([pattern, [target]]) =>
          pattern.endsWith("/*") && /(?:^|\/)\*$/.test(target)
            ? [{ prefix: pattern.slice(0, -1), directory: path.resolve(base, target.slice(0, -1)) }]
            : [],
        )
        .sort((left, right) => right.prefix.length - left.prefix.length),
      mapsOtherImports:
        typeof baseUrl === "string" || entries.some(([pattern]) => !pattern.startsWith("@/")),
    };
  } catch {
    return none;
  }
}

/**
 * The lines of `vite.resolve` that keep the project's import paths working. Farm.js itself maps
 * `@/` to src/, ahead of tsconfig.json, so another target for `@/` has to be an alias. So does
 * every entry of jsconfig.json, which Vite does not read.
 */
function createViteResolveOptions(
  root: string,
  { file, aliases, mapsOtherImports }: TsconfigPaths,
): string[] {
  const readByVite = file === "tsconfig.json";
  const own = aliases.filter(({ prefix }) => !readByVite || prefix.startsWith("@/"));
  const src = path.join(root, "src");
  const lines: string[] = [];
  if (own.some(({ prefix, directory }) => prefix !== "@/" || directory !== src)) {
    lines.push("alias: {");
    for (const { prefix, directory } of own) {
      const relative = toPosix(path.relative(root, directory));
      const target = relative
        ? `path.resolve(import.meta.dirname, ${JSON.stringify(relative)})`
        : "import.meta.dirname";
      lines.push(`  ${JSON.stringify(prefix.slice(0, -1))}: ${target},`);
    }
    lines.push("},");
  }
  if (readByVite && mapsOtherImports) lines.push("tsconfigPaths: true,");
  return lines;
}

/**
 * Drop `//` and block comments outside string literals. A regex would treat the
 * "@/*" alias and a later "include" glob as one block comment and corrupt the JSON.
 */
function stripJsonComments(source: string): string {
  let output = "";
  let inString = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (inString) {
      output += char;
      if (char === "\\") output += source[++index] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      output += char;
    } else if (char === "/" && source[index + 1] === "/") {
      while (index < source.length && source[index] !== "\n") index++;
      output += "\n";
    } else if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 1;
    } else {
      output += char;
    }
  }
  return output;
}

// The names (values and types) that a Next module and its Farm.js counterpart share. An import is
// rewritten only when every name it takes is here. The CLI tests check them against core: the
// next/navigation and next/headers lists hold everything the counterpart exports.
const FARM_NEXT_MODULE_EXPORTS: Record<string, { target: string; names: ReadonlySet<string> }> = {
  next: {
    target: "@farm.js/core",
    names: new Set(["Metadata", "MetadataRoute", "Viewport"]),
  },
  "next/cache": {
    target: "@farm.js/core/cache",
    names: new Set(["revalidatePath", "revalidateTag", "unstable_cache", "updateTag"]),
  },
  "next/image": {
    target: "@farm.js/core/image",
    names: new Set(["ImageProps", "StaticImageData", "default", "getImageProps"]),
  },
  "next/navigation": {
    target: "@farm.js/core/navigation",
    names: new Set([
      "FarmRedirectSignal",
      "FarmRedirectStatus",
      "getFarmRedirectError",
      "isFarmNotFoundError",
      "isFarmRedirectError",
      "notFound",
      "permanentRedirect",
      "redirect",
      "usePathname",
      "useRouter",
      "useSearchParams",
    ]),
  },
  "next/headers": {
    target: "@farm.js/core/headers",
    names: new Set([
      "ReadonlyHeaders",
      "ReadonlyRequestCookies",
      "RequestCookie",
      "cookies",
      "getCspNonce",
      "headers",
    ]),
  },
};

const NEXT_COMPAT_STATEMENT =
  /\b(import|export)(\s+type)?(\s+[\w$\s,{}*]*?)\s*from\s*["'](next(?:\/(?:cache|headers|image|navigation))?)["']/g;

/** Names an import/export clause takes from `moduleId` that Farm's counterpart lacks. */
function unsupportedNextNames(moduleId: string, clause: string): string[] {
  const supported = FARM_NEXT_MODULE_EXPORTS[moduleId].names;
  const named = clause.match(/\{([^}]*)\}/);
  const outside = clause.replace(/\{[^}]*\}/, "").trim();
  const unsupported: string[] = [];
  // `* as nav` or `export *` can reach any name, so none is verifiable.
  if (outside.includes("*")) unsupported.push("*");
  else if (outside.replace(/,/g, "").trim() && !supported.has("default")) {
    unsupported.push("default");
  }
  for (const specifier of named?.[1].split(",") ?? []) {
    const name = specifier
      .trim()
      .replace(/^type\s+/, "")
      .split(/\s+as\s+/)[0]
      .trim();
    if (name && !supported.has(name)) unsupported.push(name);
  }
  return unsupported;
}

function transformNextContent(content: string) {
  return transformNextLocalFonts(content)
    .replace(/import\s+([A-Za-z_$][\w$]*)\s+from\s+["']next\/link["'];?/g, (_match, localName) =>
      localName === "Link"
        ? `import { Link } from "@farm.js/core/client";`
        : `import { Link as ${localName} } from "@farm.js/core/client";`,
    )
    .replace(NEXT_COMPAT_STATEMENT, (statement, keyword, typeOnly, clause, moduleId) =>
      unsupportedNextNames(moduleId, clause).length
        ? statement
        : `${keyword}${typeOnly ?? ""}${clause} from "${FARM_NEXT_MODULE_EXPORTS[moduleId].target}"`,
    );
}

/**
 * Rewrite next/font/local to the localFont() of Farm.js. Both take the same options, but Farm.js
 * needs a `family`, which Next.js names after the variable, and reads a `src` without a leading
 * dot as a package. A file with an option that Farm.js lacks stays as it is.
 */
function transformNextLocalFonts(content: string) {
  const statement = content.match(
    /\bimport\s+([A-Za-z_$][\w$]*)\s+from\s*["']next\/font\/local["']/,
  );
  if (!statement) return content;

  const loader = statement[1].replace(/\$/g, "\\$");
  const calls = [...content.matchAll(new RegExp(`(?<![\\w$.])${loader}\\s*\\(`, "g"))];
  const declaration = new RegExp(
    `(\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)[^=;]*=\\s*${loader}\\s*\\(\\s*\\{)(\\s*)([^(]*?)(\\}\\s*\\))`,
    "g",
  );
  let supported = 0;
  const rewritten = content.replace(
    declaration,
    (call, open, name, space, options: string, close) => {
      const kept = options.replace(
        /,\s*adjustFontFallback\s*:\s*false(?=\s*,?\s*$)|\badjustFontFallback\s*:\s*false\s*,\s*/,
        "",
      );
      if (
        /\b(?:adjustFontFallback|declarations)\s*:|\bweight\s*:\s*["'`][a-z]|\.eot["'`]/.test(kept)
      ) {
        return call;
      }
      supported += 1;
      const sources = kept.replace(/(\b(?:src|path)\s*:\s*["'`])(?=[^."'`])/g, "$1./");
      return `${open}${space}family: ${JSON.stringify(name)},${space || " "}${sources}${close}`;
    },
  );
  if (supported !== calls.length) return content;

  const imported = statement[1] === "localFont" ? "localFont" : `localFont as ${statement[1]}`;
  return rewritten.replace(statement[0], () => `import { ${imported} } from "@farm.js/core/font"`);
}

function collectNextManualNotes(relative: string, content: string, plan: FrameworkMigrationPlan) {
  const file = toPosix(relative);
  const unsupportedByStatement = new Map<number, string[]>();
  for (const match of content.matchAll(NEXT_COMPAT_STATEMENT)) {
    unsupportedByStatement.set(
      match.index! + match[0].length,
      unsupportedNextNames(match[4], match[3]),
    );
  }
  for (const match of content.matchAll(/from\s*["'](next(?:\/[^"']+)?)["']/g)) {
    const importId = match[1];
    const unsupported = unsupportedByStatement.get(match.index! + match[0].length);
    if (!unsupported?.length) {
      plan.manual.push(`Review ${file}; it still imports ${importId}.`);
      continue;
    }
    const names = unsupported.map((name) =>
      name === "*" ? "every name (*)" : name === "default" ? "a default export" : name,
    );
    plan.manual.push(
      `Review ${file}; it still imports ${importId} because ${FARM_NEXT_MODULE_EXPORTS[importId].target} does not export ${names.join(", ")}.`,
    );
  }
  for (const match of content.matchAll(
    /\b(import|require)\s*\(\s*["'](next(?:\/[^"']+)?)["']\s*\)/g,
  )) {
    plan.manual.push(
      `Review ${file}; it loads ${match[2]} with ${match[1]}(), which the migration does not rewrite.`,
    );
  }

  // Props and arguments that a rewritten import keeps, and Farm.js ignores.
  const imageName = content.match(
    /\bimport\s+([A-Za-z_$][\w$]*)[^;"']*\bfrom\s*["']@farm\.js\/core\/image["']/,
  )?.[1];
  if (imageName && usesJsxProp(content, imageName, "priority")) {
    plan.manual.push(
      `Review ${file}; rename the priority prop of <${imageName}> to preload, its name in Farm.js.`,
    );
  }
  if (
    content.includes("@farm.js/core/cache") &&
    /\brevalidatePath\(\s*(?:(["'`])[^"'`]*\[|[^()]+,\s*["'](?:layout|page)["'])/.test(content)
  ) {
    plan.manual.push(
      `Review ${file}; revalidatePath() in Farm.js takes one exact path, so a pattern such as /blog/[slug] or a "layout" type does not reach the pages under it. Tag their data and call revalidateTag() instead.`,
    );
  }

  if (writesRequestCookies(content)) {
    plan.manual.push(
      `Review ${file}; it sets or deletes a cookie, and cookies() in Farm.js only reads. Return a Set-Cookie header from an API route, or call context.cookies.set() in middleware.`,
    );
  }

  if (/getServerSideProps|getStaticProps|getInitialProps/.test(content)) {
    plan.manual.push(
      `Review ${toPosix(relative)}; Pages Router data functions need manual App Router/Farm conversion.`,
    );
  }
}

/** Whether `content` calls set() or delete() on cookies(), directly or through a variable. */
function writesRequestCookies(content: string): boolean {
  const names = content.match(
    /\bimport\s*\{([^}]*)\}\s*from\s*["'](?:@farm\.js\/core|next)\/headers["']/,
  )?.[1];
  const imported = names?.match(/(?:^|,)\s*cookies(?:\s+as\s+([\w$]+))?\s*(?=,|$)/);
  if (!imported) return false;

  const call = `${(imported[1] ?? "cookies").replace(/\$/g, "\\$")}\\s*\\(\\s*\\)`;
  const stores = [
    ...content.matchAll(
      new RegExp(
        `\\b(?:const|let|var)\\s+([\\w$]+)[^=;]*=\\s*(?:await\\s+)?${call}(?!\\s*[.?])`,
        "g",
      ),
    ),
  ].map((match) => match[1].replace(/\$/g, "\\$"));
  return new RegExp(
    `(?<![\\w$.])(?:${[call, ...stores].join("|")})\\s*\\)?\\s*\\.\\s*(?:set|delete)\\s*\\(`,
  ).test(content);
}

/** Whether a `<tag ...>` in `content` sets `prop`, not counting text in quotes. */
function usesJsxProp(content: string, tag: string, prop: string): boolean {
  const escapedTag = tag.replace(/\$/g, "\\$");
  return new RegExp(
    `<${escapedTag}(?=\\s)(?:"[^"]*"|'[^']*'|(?!/>)[^"'<])*?\\s${prop}(?=[\\s/>=])`,
  ).test(content);
}

function isMigratableTextFile(file: string) {
  return /\.(ts|tsx|js|jsx|mjs|cjs|md|mdx|css|json|txt)$/.test(file);
}

/** Whether a module, or a function in it, has the `"use server"` directive. */
function hasUseServerDirective(file: string, content: string) {
  return /\.[jt]sx?$/.test(file) && /(?:^|[{;])\s*(["'])use server\1\s*(?:;|$)/m.test(content);
}

/** Next.js compiles JSX in .js files. Vite, and so Farm.js, does it only in .jsx and .tsx files. */
function hasJsxInJsFile(file: string, content: string) {
  return file.endsWith(".js") && /<(?:>|[A-Za-z][^<]*?>)/.test(content) && /<\/|\/>/.test(content);
}

/** The page a route file becomes. Null for the root route and the generated route tree. */
function getTanStackTargetPath(routesDir: string, file: string, appDir: string) {
  const name = toPosix(path.relative(routesDir, file)).replace(/\.(tsx|ts|jsx|js)$/, "");
  if (name === "__root" || name === "routeTree.gen") return null;

  const segments = getTanStackRoutePath(routesDir, file);
  if (segments[segments.length - 1] === "index") segments.pop();
  const folders = segments
    .filter((segment) => !segment.startsWith("_"))
    .map((segment) => convertTanStackSegment(segment));
  return path.join(appDir, ...folders, "page.tsx");
}

function convertTanStackSegment(segment: string) {
  if (segment === "$") return "[...splat]";
  // posts_ opts its children out of the posts layout, and [.] is a plain dot.
  const name = segment.replace(/_$/, "").replace(/\[([^\]]+)\]/g, "$1");
  if (name.startsWith("$")) return `[${name.slice(1)}]`;
  return name;
}

// These only describe a route, so a page that keeps them still renders.
const TANSTACK_ROUTE_FACTORIES = new Set([
  "createFileRoute",
  "createLazyFileRoute",
  "createRootRoute",
  "createRootRouteWithContext",
  "createRoute",
  "createRouter",
]);

/** Name what a file takes from TanStack Router or Start that does not work in a Farm.js page. */
function collectTanStackImportNotes(file: string, content: string, plan: FrameworkMigrationPlan) {
  const names = { router: new Set<string>(), start: new Set<string>() };
  for (const [, clause, packageName] of content.matchAll(
    /\bimport\s+(?!type\b)([\w$\s,{}*]+?)\s*from\s*["']@tanstack\/react-(router|start)(?:\/[^"']*)?["']/g,
  )) {
    const named = clause.match(/\{([^}]*)\}/)?.[1].split(",") ?? [clause];
    for (const specifier of named) {
      const name = specifier.trim().split(/\s+as\s+/)[0];
      if (!name || name.startsWith("type ") || TANSTACK_ROUTE_FACTORIES.has(name)) continue;
      names[packageName as keyof typeof names].add(name === "*" ? "every name (*)" : name);
    }
  }
  if (names.router.size) {
    plan.manual.push(
      `Review ${file}; it uses ${[...names.router].join(", ")} from @tanstack/react-router, which works only inside TanStack's router. Farm.js has Link in @farm.js/core/client, and useRouter, redirect, and notFound in @farm.js/core/navigation.`,
    );
  }
  if (names.start.size) {
    plan.manual.push(
      `Review ${file}; it uses ${[...names.start].join(", ")} from @tanstack/react-start, which needs TanStack Start's build. Move server functions to API routes or server actions.`,
    );
  }
}

function transformTanStackContent(
  content: string,
  relativeFile: string,
  plan: FrameworkMigrationPlan,
) {
  if (/Route\.use[A-Z]/.test(content) || /useLoaderData|beforeLoad|loader:/.test(content)) {
    plan.manual.push(`Review ${toPosix(relativeFile)}; it uses TanStack route runtime APIs.`);
  }

  if (/export\s+default\s+/.test(content)) return content;

  const componentName = content.match(/component\s*:\s*([A-Za-z_$][\w$]*)/)?.[1];
  if (!componentName) {
    plan.manual.push(
      `Add a default export to ${toPosix(relativeFile)}; no component: Identifier was found.`,
    );
    return content;
  }

  return `${content.trimEnd()}

export default ${componentName};
`;
}

function createMigratedPackageJson(packageJson: any, source: FarmFrameworkMigrationSource) {
  const nextPackageJson = cloneJson(packageJson);
  const changes: string[] = [];
  nextPackageJson.scripts = nextPackageJson.scripts || {};

  // `farm build` writes the server to .farm/.output with the farm.config.ts this migration
  // creates, the same start command new Farm projects use.
  const startScript = "node .farm/.output/server/index.mjs";
  const scriptReplacements =
    source === "next"
      ? [
          ["dev", "farm dev", /(^|\s)next\s+dev(\s|$)/],
          ["build", "farm build", /(^|\s)next\s+build(\s|$)/],
          ["start", startScript, /(^|\s)next\s+start(\s|$)/],
        ]
      : [
          ["dev", "farm dev", /(^|\s)vite(\s|$)|(^|\s)vinxi\s+dev(\s|$)/],
          ["build", "farm build", /(^|\s)vite\s+build(\s|$)|(^|\s)vinxi\s+build(\s|$)/],
          [
            "start",
            startScript,
            /(^|\s)vinxi\s+start(\s|$)|(^|\s)node\s+\.?\/?\.output\/server\/index\.mjs(\s|$)/,
          ],
        ];

  for (const [name, value, matcher] of scriptReplacements as [string, string, RegExp][]) {
    const existing = nextPackageJson.scripts[name];
    if (!existing || matcher.test(existing)) {
      if (existing !== value) {
        nextPackageJson.scripts[name] = value;
        changes.push(`scripts.${name} -> ${value}`);
      }
    }
  }

  nextPackageJson.dependencies = nextPackageJson.dependencies || {};
  if (!nextPackageJson.dependencies["@farm.js/core"]) {
    nextPackageJson.dependencies["@farm.js/core"] = "latest";
    changes.push("dependencies.@farm.js/core -> latest");
  }

  nextPackageJson.devDependencies = nextPackageJson.devDependencies || {};
  if (!nextPackageJson.devDependencies["@farm.js/cli"]) {
    nextPackageJson.devDependencies["@farm.js/cli"] = "latest";
    changes.push("devDependencies.@farm.js/cli -> latest");
  }

  // Farm.js compiles Tailwind CSS 4 with its Vite plugin. Next.js apps have the PostCSS plugin,
  // which works too, or the Turbopack one, which only Next.js can load.
  const tailwind = findDependencyVersion(nextPackageJson, "tailwindcss");
  if (
    tailwind &&
    /^(?:[~^]?4(?:\.\S*)?|latest)$/.test(tailwind) &&
    !hasPackage(nextPackageJson, "@tailwindcss/vite") &&
    !hasPackage(nextPackageJson, "@tailwindcss/postcss")
  ) {
    nextPackageJson.devDependencies["@tailwindcss/vite"] = tailwind;
    changes.push(`devDependencies.@tailwindcss/vite -> ${tailwind}`);
  }

  return { packageJson: nextPackageJson, changes };
}

async function readPackageJson(root: string) {
  const packagePath = path.join(root, "package.json");
  if (!existsSync(packagePath)) return null;
  return JSON.parse(await readFile(packagePath, "utf8"));
}

function hasPackage(packageJson: any, packageName: string) {
  return findDependencyVersion(packageJson, packageName) !== undefined;
}

function findDependencyVersion(packageJson: any, packageName: string): string | undefined {
  return (
    packageJson?.dependencies?.[packageName] ||
    packageJson?.devDependencies?.[packageName] ||
    packageJson?.peerDependencies?.[packageName] ||
    undefined
  );
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function unique(values: string[]) {
  return [...new Set(values)];
}

function toPosix(value: string) {
  return value.split(path.sep).join("/");
}
