import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as pagefind from "pagefind";
import type { ResolvedSearchOptions } from "./config.js";

export interface SearchBuildInput {
  outputDir: string;
  publicDir?: string;
  preset: string;
  basePath: string;
  /** The part of the URL that the paths of the HTML files already have. */
  htmlBasePath?: string;
  options: ResolvedSearchOptions;
}

export interface SearchBuildResult {
  bundlePath: string;
  outputPath: string;
  indexedRoutes: string[];
  skippedRoutes: string[];
}

export async function writeSearchIndex(input: SearchBuildInput): Promise<SearchBuildResult> {
  const publicDir = path.resolve(
    input.publicDir ?? resolveSearchPublicDir(input.outputDir, input.preset),
  );
  const basePath = normalizeBasePath(input.basePath);
  const bundlePath = withBasePath(`/${input.options.output}`, basePath);
  const outputPath = resolveOutputPath(publicDir, bundlePath);
  await assertOutputPathInside(publicDir, outputPath);
  const htmlFiles = await collectHtmlFiles(publicDir, outputPath);
  const htmlBasePath = normalizeBasePath(input.htmlBasePath);
  const routes = htmlFiles
    .map((file) => ({ file, route: routeFromHtmlFile(path.relative(publicDir, file)) }))
    // A file beside the app, such as one in `public`, has no URL below the base path.
    .filter(({ route }) => withBasePath(stripBasePath(route, htmlBasePath), htmlBasePath) === route)
    .map(({ file, route }) => ({ file, logicalRoute: stripBasePath(route, htmlBasePath) }))
    .sort((left, right) => left.logicalRoute.localeCompare(right.logicalRoute));
  const selected = routes.filter(({ logicalRoute }) =>
    shouldIndexRoute(logicalRoute, input.options),
  );
  const skippedRoutes = routes
    .filter(({ logicalRoute }) => !shouldIndexRoute(logicalRoute, input.options))
    .map(({ logicalRoute }) => toResultUrl(logicalRoute, basePath));

  if (selected.length === 0) {
    throw new Error(
      "[farm:search] No static HTML pages matched the configured routes. " +
        "Mark searchable pages as static or update search include/exclude patterns.",
    );
  }

  const created = await pagefind.createIndex({
    ...(input.options.rootSelector ? { rootSelector: input.options.rootSelector } : {}),
    ...(input.options.excludeSelectors.length
      ? { excludeSelectors: input.options.excludeSelectors }
      : {}),
    ...(input.options.language ? { forceLanguage: input.options.language } : {}),
    ...(input.options.includeCharacters
      ? { includeCharacters: input.options.includeCharacters }
      : {}),
    keepIndexUrl: input.options.keepIndexUrl,
    verbose: input.options.verbose,
    writePlayground: false,
  });
  if (!created.index || created.errors.length) {
    await pagefind.close();
    throw pagefindError("could not create an index", created.errors);
  }

  const index = created.index;
  const indexedRoutes: string[] = [];
  try {
    for (const { file, logicalRoute } of selected) {
      const route = toResultUrl(logicalRoute, basePath);
      const result = await index.addHTMLFile({
        url: route,
        content: await readFile(file, "utf8"),
      });
      if (result.errors.length) {
        throw pagefindError(`could not index ${route}`, result.errors);
      }
      indexedRoutes.push(route);
    }

    // Write the files here rather than through `index.writeFiles()`: Pagefind's backend answers
    // that before its files are on disk, and closing it below then left some of them empty.
    const bundle = await index.getFiles();
    if (bundle.errors.length) throw pagefindError("could not write the index", bundle.errors);

    await assertOutputPathIsOwned(outputPath);
    await rm(outputPath, { recursive: true, force: true });
    for (const file of bundle.files) {
      const target = path.resolve(outputPath, file.path);
      const relative = path.relative(outputPath, target);
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`)) {
        throw new Error(`[farm:search] Pagefind returned a file outside the index: ${file.path}`);
      }
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.content);
    }
  } finally {
    try {
      await index.deleteIndex();
    } finally {
      await pagefind.close();
    }
  }

  return {
    bundlePath: `${bundlePath}/`,
    outputPath,
    indexedRoutes,
    skippedRoutes,
  };
}

export function resolveSearchPublicDir(outputDir: string, preset: string): string {
  return path.join(outputDir, preset === "vercel" ? "static" : "public");
}

export function normalizeBasePath(value: string | undefined): string {
  if (!value || value === "/") return "/";
  return `/${value.replace(/^\/+|\/+$/g, "")}`;
}

export function withBasePath(route: string, basePath: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  const normalizedRoute = route === "/" ? "/" : `/${route.replace(/^\/+|\/+$/g, "")}`;
  if (normalizedBase === "/") return normalizedRoute;
  return normalizedRoute === "/" ? normalizedBase : `${normalizedBase}${normalizedRoute}`;
}

export function stripBasePath(route: string, basePath: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  if (normalizedBase === "/") return route;
  if (route === normalizedBase) return "/";
  return route.startsWith(`${normalizedBase}/`) ? route.slice(normalizedBase.length) || "/" : route;
}

export function routeFromHtmlFile(file: string): string {
  const normalized = file.replace(/\\/g, "/").replace(/^\/+/, "");
  const withoutIndex = normalized.replace(/(?:^|\/)index\.html$/i, "");
  const route = withoutIndex ? withoutIndex.replace(/\.html$/i, "").replace(/^\/+|\/+$/g, "") : "";
  return route ? `/${route}` : "/";
}

function toResultUrl(route: string, basePath: string): string {
  // Routes came from decoded filesystem names. Encode each segment once, after
  // filtering and removing any explicit HTML prefix; basePath is already a URL path.
  const pathname = route
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return withBasePath(pathname, basePath);
}

export function matchesRoutePattern(route: string, pattern: string): boolean {
  const descendants = pattern.endsWith("/**");
  const parentPattern = descendants ? pattern.slice(0, -3) : pattern;
  let source = "";
  for (let index = 0; index < parentPattern.length; index++) {
    const character = parentPattern[index]!;
    if (character === "*") {
      // Collapse the whole run. Emitting one `.*` per adjacent pair turned
      // `****` into `.*.*`, and each extra pair multiplied the ways a failing
      // route could be split between them, so a pattern with a handful of
      // consecutive stars hung the build instead of matching.
      let run = 1;
      while (parentPattern[index + run] === "*") run++;
      source += run > 1 ? ".*" : "[^/]*";
      index += run - 1;
    } else if (character === "?") {
      source += "[^/]";
    } else {
      source += character.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
    }
  }
  // Compile the parent too: a terminal /** must not turn earlier wildcards into literals.
  if (descendants) source += parentPattern ? "(?:/.*)?" : "/.*";
  return new RegExp(`^${source}/?$`).test(route);
}

function shouldIndexRoute(route: string, options: ResolvedSearchOptions): boolean {
  return (
    options.include.some((pattern) => matchesRoutePattern(route, pattern)) &&
    !options.exclude.some((pattern) => matchesRoutePattern(route, pattern))
  );
}

async function collectHtmlFiles(root: string, ignoredDirectory: string): Promise<string[]> {
  const files: string[] = [];
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop()!;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (absolute !== ignoredDirectory) pending.push(absolute);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".html")) {
        files.push(absolute);
      }
    }
  }
  return files.sort();
}

function resolveOutputPath(publicDir: string, bundlePath: string): string {
  const outputPath = path.resolve(publicDir, `.${bundlePath}`);
  const relative = path.relative(publicDir, outputPath);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error("[farm:search] Search output must stay inside the public output directory");
  }
  return outputPath;
}

/**
 * Refuse to delete prerendered pages that happen to live where the index goes.
 *
 * The index directory is wiped before it is rewritten, and it comes from the
 * `output` option, so `output: "search"` on a site that also prerenders a
 * `/search` page pointed the wipe at the app's own pages. `collectHtmlFiles`
 * skips this directory, so those pages were left out of the index and then
 * deleted from the deploy output, with a success log and a zero exit.
 *
 * Only HTML is treated as the app's: a previous bundle leaves non-HTML files
 * behind, and clearing those is this function's normal job.
 */
async function assertOutputPathIsOwned(outputPath: string): Promise<void> {
  const pages = await findHtmlFile(outputPath);
  if (!pages) return;

  throw new Error(
    `The search index directory ${outputPath} contains a prerendered page (${path.relative(outputPath, pages)}), ` +
      `so it will not be replaced. Give \`search({ output })\` a directory of its own, ` +
      `or move the conflicting route, then build again.`,
  );
}

/** The first HTML file at any depth, or undefined when there is none. */
async function findHtmlFile(directory: string): Promise<string | undefined> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    // Nothing there yet is the ordinary first build.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await findHtmlFile(entryPath);
      if (nested) return nested;
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".html")) {
      return entryPath;
    }
  }

  return undefined;
}

async function assertOutputPathInside(publicDir: string, outputPath: string): Promise<void> {
  const realPublicDir = await realpath(publicDir);
  let existingAncestor = outputPath;

  while (true) {
    try {
      existingAncestor = await realpath(existingAncestor);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        await lstat(existingAncestor);
        throw new Error(
          "[farm:search] Search output must stay inside the public output directory, including through symlinks",
        );
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
      }
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) throw error;
      existingAncestor = parent;
    }
  }

  const relative = path.relative(realPublicDir, existingAncestor);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(
      "[farm:search] Search output must stay inside the public output directory, including through symlinks",
    );
  }
}

function pagefindError(action: string, errors: string[]): Error {
  const details = errors.length ? `:\n${errors.map((error) => `  - ${error}`).join("\n")}` : "";
  return new Error(`[farm:search] Pagefind ${action}${details}`);
}
