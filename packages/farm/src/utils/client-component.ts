import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  ensureFarmInternalClientReference,
  ensureFarmPackageClientReference,
  farmPackageClientImportExports,
  FARM_CLIENT_REFERENCE_DIRECTORY,
  FARM_CLIENT_REFERENCE_PRAGMA,
  findFarmPackageClientImports,
  parseFarmResolveFrom,
} from "../islands-package-references";
import {
  farmReactServerBuildReachesClientModules,
  findFarmPackageManifest,
  findFarmPackageStylesheets,
  findFarmReactServerClientModules,
  findFarmReactServerClientNames,
  findFarmServerBundledPackage,
  persistPackageScanCache,
  usePackageScanCacheFile,
  type FarmServerBundledPackage,
} from "../islands-react-server-exports";
import { isFarmIslandStrategy, type FarmIslandStrategy } from "../island";
import {
  describeFarmIslandPlacement,
  ensureFarmIslandContainerReference,
  findFarmIslandContainers,
  getFarmChildrenPlace,
  getFarmExposedIslandBindings,
  getFarmExposedIslands,
  mergeFarmExposedIslands,
  NO_EXPOSED_ISLANDS,
  type FarmExposedIslands,
  type ResolveFarmChildrenPlace,
} from "../islands-containers";
import { isReactRenderer, type FarmRenderer } from "../renderer";
import type { FarmIsolatedClientHydrationMode } from "../types";
import { logger } from "../utils";
import {
  getPackageClientBoundaryCache,
  PackageInspectionTrace,
  runWithPackageClientBoundaryCacheFile,
} from "./package-client-boundary-cache";
import {
  describeFarmModuleComponents,
  FARM_ASYNC_SOURCE,
  findFarmAsyncChildren,
  type FarmAsyncChildren,
} from "./async-children";
import { followFarmLayoutContent, type FarmLayoutContent } from "./layout-content";
import { formatFarmHydrateExportError, readFarmHydrateExport } from "./hydrate-export";
import {
  compileFarmRendererSource,
  mayCompileFarmRendererSource,
  resolveFarmRendererModuleHydration,
} from "./renderer-hydration";
import { isFarmRequestRead } from "./request-reads";
import { getFarmProjectLayerAliases, getFarmProjectSourceDir } from "./source-dir";
import {
  farmSourceSnapshotPathKey,
  getFarmSourceStamp,
  hasActiveFarmSourceSnapshot,
  hasFarmNodeModulesDirectory,
  hasFarmPackageManifest,
  isFarmBuildSourceSnapshot,
  memoizeInFarmSourceSnapshot,
  noteFarmSourceRead,
  noteFarmSourceReads,
  readFarmDirectoryEntries,
  readFarmPackageManifest,
  withFarmSourceSnapshot,
} from "./source-snapshot";

export {
  traceFarmSourceReadGroups,
  traceFarmSourceReads,
  withFarmSourceSnapshot,
} from "./source-snapshot";

/**
 * A module's code as the plan reads it: a file in the renderer's own format is read as the module
 * its `compile()` returns.
 */
function readIfExists(filePath: string): string | null {
  const source = readSourceIfExists(filePath);
  if (source === null || !mayCompileFarmRendererSource(filePath)) return source;
  // By path and source, so an edited file compiles again.
  return memoizeInFarmSourceSnapshot("compiled-source", `${filePath}\0${source}`, () =>
    compileFarmRendererSource(source, filePath),
  );
}

/** A file's source as written. */
function readSourceIfExists(filePath: string): string | null {
  // Client references are written while a plan runs, so they are read from disk every time.
  if (filePath.replace(/\\/g, "/").includes(FARM_CLIENT_REFERENCE_DIRECTORY)) {
    return readSourceFile(filePath);
  }
  const key = farmSourceSnapshotPathKey(filePath);
  return memoizeInFarmSourceSnapshot(
    "source",
    key,
    () => readSourceFile(filePath),
    (content) => content !== null,
  );
}

const MARKDOWN_MODULE = /\.mdx?$/i;

/**
 * A module's code, as the import scanners read it. An MDX file's code is its top-level `import`
 * and `export` blocks: its frontmatter, prose and fenced examples (which often show imports) are
 * not code.
 */
function readModuleCode(filePath: string): string | null {
  const content = readIfExists(filePath);
  if (content === null || !MARKDOWN_MODULE.test(filePath)) return content;
  return memoizeInFarmSourceSnapshot("markdown-code", content, () => scanMarkdownCode(content));
}

function scanMarkdownCode(content: string): string {
  const lines = content.split(/\r?\n/);
  const code: string[] = [];
  let index = 0;
  if (/^---\s*$/.test(lines[0] ?? "")) {
    const end = lines.findIndex((line, lineIndex) => lineIndex > 0 && /^---\s*$/.test(line));
    if (end > 0) index = end + 1;
  }
  let fence: string | null = null;
  // An ESM block runs from a line that starts with `import` or `export` to a blank line.
  let inCode = false;
  for (; index < lines.length; index++) {
    const line = lines[index]!;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
        fence = null;
      }
    } else if (inCode) {
      inCode = line.trim() !== "";
      code.push(line);
    } else if (marker) {
      fence = marker;
    } else if (/^(?:import|export)(?=[\s{*])/.test(line)) {
      inCode = true;
      code.push(line);
    }
  }
  return code.join("\n");
}

function readSourceFile(filePath: string): string | null {
  const content = readSourceFileContents(filePath);
  if (content !== null) noteFarmSourceRead(filePath);
  return content;
}

function readSourceFileContents(filePath: string): string | null {
  if (!filePath) return null;
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

export function resolveModuleSourcePath(modulePath: string, root?: string): string | null {
  const candidates = new Set<string>();
  const withoutQuery = modulePath.split("?")[0];

  if (modulePath) {
    candidates.add(modulePath);
    candidates.add(withoutQuery);

    if (modulePath.startsWith("file://")) {
      try {
        candidates.add(fileURLToPath(modulePath));
      } catch {
        // ignore invalid file urls
      }
    }

    if (modulePath.startsWith("/@fs/")) {
      // Vite emits /@fs/C:/... on Windows, where the leading slash is not part of the path.
      const fsPath = withoutQuery.slice("/@fs/".length);
      candidates.add(path.normalize(/^[A-Za-z]:/.test(fsPath) ? fsPath : `/${fsPath}`));
    }
  }

  if (root && modulePath) {
    const normalized = withoutQuery.replace(/^\/+/, "");
    candidates.add(path.join(root, normalized));
    candidates.add(path.resolve(root, normalized));
  }

  if (withoutQuery?.startsWith("/src/")) {
    const normalized = withoutQuery.replace(/^\/+/, "");
    candidates.add(path.join(process.cwd(), normalized));
    candidates.add(path.resolve(process.cwd(), normalized));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

export interface ClientModuleMetadata {
  isClientComponent: boolean;
  shouldHydrate: boolean;
  islandStrategy: FarmIslandStrategy | null;
  /**
   * Set when the module would hydrate (client imports or an explicit hydrate
   * export) but its default export is an async server component, which React
   * cannot run in a client root, or it reads the request, which the browser does
   * not have, and its client components could not become isolated islands
   * either. The server-rendered HTML stays intact and those client components
   * are not interactive.
   */
  suppressedAsyncHydration?: true;
}

export interface IsolatedClientBoundaryReference {
  /** Absolute source path. Converted to a Vite URL only at the manifest edge. */
  modulePath: string;
  islandStrategy: FarmIslandStrategy;
}

export interface ClientModuleHydrationPlan extends ClientModuleMetadata {
  mode: FarmIsolatedClientHydrationMode;
  legacyShouldHydrate: boolean;
  legacyIslandStrategy: FarmIslandStrategy | null;
  estimatedIsolatedRootCount: number;
  isolatedHydrationEligible: boolean;
  hasIsolatedClientBoundaries: boolean;
  isolatedBoundaries: IsolatedClientBoundaryReference[];
  costGuardExceeded?: true;
  fallbackReason?: string;
  /**
   * The owner is an async server component whose client components hydrate
   * as isolated islands. Set regardless of the experiment mode.
   */
  asyncOwnerIslands?: true;
  /** Packages whose client components a Markdown page or async owner renders as static server HTML. */
  staticPackageBoundaries?: string[];
  /**
   * Islands mode could not turn a client component into an island. The page does not hydrate
   * route-wide instead, which would ship its server code to the browser: builds fail with this
   * message, and development renders the page without client JavaScript.
   */
  islandsError?: string;
  /**
   * The layout hydrates as one root rebuilt from its server tree. Its module stays on the server;
   * `isolatedBoundaries` are the client components the tree loads.
   */
  serverTreeLayout?: true;
  /**
   * React cannot run the layout in the browser: it is async, or it renders an async server component
   * and its tree works the same. Where another layout hydrates the page, the browser rebuilds this
   * one from its tree.
   */
  runsOnServer?: true;
}

export interface FarmClientHydrationPlanOptions {
  /**
   * Hydrate the client components of an async server page or layout as
   * isolated islands whatever the experiment mode is. React cannot run the
   * async owner in the browser, so independent roots are the only way its
   * client components become interactive. Pass false for renderers without
   * isolated roots, and when an integration provider has to wrap the whole
   * route.
   */
  asyncOwnerIslands?: boolean;
  /**
   * Islands mode (RFC 0003): every page that is not a client component is a server component, so
   * it is planned like an async owner. Its client components become islands, and under a
   * hydrating layout they hydrate inside that layout's tree from a server tree, so they read its
   * context. Requires `asyncOwnerIslands`. Pass it for pages only.
   */
  serverOwners?: boolean;
  /**
   * Islands mode, for Markdown pages: package client components render as islands through their
   * client references (`islands-package-references.ts`). Pages and layouts get it from
   * `serverOwners` and `serverTreeLayouts`.
   */
  packageReferences?: boolean;
  /**
   * The module is a layout. One that gives its pages to a client component (a provider) hydrates
   * with them as one root, so they read its context.
   */
  layout?: boolean;
  /**
   * Islands mode, for layouts: a layout whose client components need one React root (a provider
   * around the pages) renders as a server tree instead of shipping its module. The browser rebuilds
   * it from the tree and renders the page at its outlet. Requires `asyncOwnerIslands`.
   */
  serverTreeLayouts?: boolean;
}

/**
 * Async owners get islands on React, the renderer with isolated roots, unless
 * an integration provider has to wrap the whole route (an island would render
 * outside it).
 */
export function getFarmClientHydrationPlanOptions(
  renderer: Pick<FarmRenderer, "name"> | undefined,
  hasUnsupportedIntegrationProvider: boolean,
): FarmClientHydrationPlanOptions {
  return { asyncOwnerIslands: isReactRenderer(renderer) && !hasUnsupportedIntegrationProvider };
}

/** The warning for an owner that stays on the server and whose client components stay static. */
export function describeSuppressedAsyncHydration(subject: string, reason?: string): string {
  const remediation = reason
    ? "Fix the reason above, or render the interactive UI from an owner that is neither."
    : 'Move the interactive UI into an eligible "use client" boundary, or render it from an owner that is neither.';
  return (
    `${subject} is an async server component, or one that reads the request, with client-side hydration enabled. ` +
    `It cannot run in the browser, and its hydration could not be moved to isolated islands${reason ? ` (${reason})` : ""}, ` +
    `so it stays server-rendered without client-side interactivity. ${remediation}`
  );
}

/** @internal Largest measured statically bounded independent-root plan. */
export const FARM_ISOLATED_HYDRATION_MAX_BOUNDARIES = 4;

function isolatedHydrationBoundaryLimit(): number {
  const benchmarkRoot = process.env.FARM_INTERNAL_ISOLATED_HYDRATION_BENCHMARK_ROOT;
  const benchmarkLimit = Number(process.env.FARM_INTERNAL_ISOLATED_HYDRATION_BENCHMARK_LIMIT);
  const resolvedBenchmarkRoot = benchmarkRoot ? path.resolve(benchmarkRoot) : null;
  const isBenchmarkFixture =
    process.env.FARM_INTERNAL_BENCHMARK === "isolated-hydration" &&
    resolvedBenchmarkRoot !== null &&
    (process.cwd() === resolvedBenchmarkRoot ||
      process.cwd().startsWith(`${resolvedBenchmarkRoot}${path.sep}`));
  return isBenchmarkFixture &&
    Number.isSafeInteger(benchmarkLimit) &&
    benchmarkLimit > FARM_ISOLATED_HYDRATION_MAX_BOUNDARIES
    ? benchmarkLimit
    : FARM_ISOLATED_HYDRATION_MAX_BOUNDARIES;
}

interface ParsedClientModuleMetadata {
  isClientComponent: boolean;
  hasHydrateExport: boolean;
  islandStrategy: FarmIslandStrategy | null;
}

const RESOLVABLE_SOURCE_EXTENSIONS = [
  ".svelte",
  ".vue",
  ".tsx",
  ".ts",
  ".jsx",
  ".js",
  ".mts",
  ".mjs",
  ".cts",
  ".cjs",
] as const;

export function resolveFarmIsolatedClientHydrationMode(
  mode: FarmIsolatedClientHydrationMode | undefined,
  options: {
    serverComponents?: boolean;
    hasUnsupportedIntegrationProvider?: boolean;
  } = {},
): FarmIsolatedClientHydrationMode {
  if (options.serverComponents) return "off";
  if (mode === "enabled" && options.hasUnsupportedIntegrationProvider) return "off";
  return mode ?? "off";
}

export function hasUseClientDirective(content: string | null): boolean {
  if (!content) {
    return false;
  }

  // Fast path: inspect the first non-whitespace byte without copying or scanning the whole file.
  let start = 0;
  const len = content.length;
  while (start < len && isWhitespaceCode(content.charCodeAt(start))) {
    start++;
  }
  if (start === len) {
    return false;
  }
  const first = content.charCodeAt(start);
  if (
    (first === 39 && content.startsWith("'use client'", start)) ||
    (first === 34 && content.startsWith('"use client"', start))
  ) {
    return true;
  }
  // A directive prologue can only begin with a quote, comment (`/`), `;`, or skipped template literal.
  if (first !== 34 && first !== 39 && first !== 47 && first !== 59 && first !== 96) {
    return false;
  }

  // Directive-prologue semantics allow comments and other directives (e.g.
  // "use strict") before "use client". Scan the leading string-literal
  // statements with the comment-aware tokenizer.
  for (const token of scanModuleSourceTokens(content, true)) {
    if (token.kind === "string") {
      if (token.value === "use client") {
        return true;
      }
      continue;
    }
    if (token.kind === "punctuation" && token.value === ";") {
      continue;
    }
    return false;
  }
  return false;
}

/** Whether the module exports `hydrate` as the literal `true`. */
export function hasHydrateExport(content: string | null): boolean {
  return readFarmHydrateExport(content)?.value === true;
}

interface ModuleSourceToken {
  kind: "identifier" | "string" | "punctuation";
  value: string;
  line: number;
}

const REGEXP_PREFIX_PUNCTUATION = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "=",
  "!",
  "?",
  "&",
  "|",
  "+",
  "-",
  "*",
  "%",
  "^",
  "~",
  ">",
]);
const REGEXP_PREFIX_KEYWORDS = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

function canStartRegularExpression(previous: ModuleSourceToken | undefined): boolean {
  if (!previous) return true;
  return previous.kind === "identifier"
    ? REGEXP_PREFIX_KEYWORDS.has(previous.value)
    : REGEXP_PREFIX_PUNCTUATION.has(previous.value);
}

function skipRegularExpression(content: string, startIndex: number): number | null {
  const len = content.length;
  let index = startIndex + 1;
  let inCharacterClass = false;

  while (index < len) {
    const code = content.charCodeAt(index);
    if (code === 10 || code === 13) return null;
    if (code === 92) {
      index += 2;
      continue;
    }
    if (code === 91) {
      inCharacterClass = true;
      index++;
      continue;
    }
    if (code === 93 && inCharacterClass) {
      inCharacterClass = false;
      index++;
      continue;
    }
    if (code === 47 && !inCharacterClass) {
      index++;
      while (index < len) {
        const flag = content.charCodeAt(index);
        if ((flag >= 65 && flag <= 90) || (flag >= 97 && flag <= 122)) {
          index++;
        } else {
          break;
        }
      }
      return index;
    }
    index++;
  }

  return null;
}

const tokenizedModules = new Map<string, readonly ModuleSourceToken[]>();
const TOKENIZED_MODULE_CACHE_SIZE = 32;

/** The module's tokens. Several helpers inspect the same file in a row, so recent results are kept. */
function tokenizeModuleSource(content: string): readonly ModuleSourceToken[] {
  return memoizeInFarmSourceSnapshot("tokens", content, () => tokenizeRecentModuleSource(content));
}

function tokenizeRecentModuleSource(content: string): readonly ModuleSourceToken[] {
  const cached = tokenizedModules.get(content);
  if (cached) return cached;
  const tokens = scanModuleSourceTokens(content);
  if (tokenizedModules.size >= TOKENIZED_MODULE_CACHE_SIZE) {
    tokenizedModules.delete(tokenizedModules.keys().next().value!);
  }
  tokenizedModules.set(content, tokens);
  return tokens;
}

/** `/\s/`, without a regular expression per ASCII character. */
function isWhitespaceCode(code: number): boolean {
  if (code < 128) return code === 32 || (code >= 9 && code <= 13);
  return /\s/.test(String.fromCharCode(code));
}

/** `[A-Za-z_$]`. */
function isIdentifierStartCode(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || code === 95 || code === 36;
}

/** `[\w$]`. */
function isIdentifierPartCode(code: number): boolean {
  return isIdentifierStartCode(code) || (code >= 48 && code <= 57);
}

/** With `prologueOnly`, stops at the first token that cannot belong to a directive prologue. */
function scanModuleSourceTokens(content: string, prologueOnly = false): ModuleSourceToken[] {
  const tokens: ModuleSourceToken[] = [];
  const len = content.length;
  let index = 0;
  let line = 1;

  while (index < len) {
    const code = content.charCodeAt(index);
    if (code === 32 || (code >= 9 && code <= 13) || (code >= 128 && isWhitespaceCode(code))) {
      if (code === 10) line++;
      index++;
      continue;
    }

    if (code === 47) {
      const next = content.charCodeAt(index + 1);
      if (next === 47) {
        const nl = content.indexOf("\n", index + 2);
        if (nl === -1) {
          index = len;
        } else {
          line++;
          index = nl + 1;
        }
        continue;
      }
      if (next === 42) {
        const closeIndex = content.indexOf("*/", index + 2);
        const endIndex = closeIndex === -1 ? len : closeIndex;
        let nl = content.indexOf("\n", index + 2);
        while (nl !== -1 && nl < endIndex) {
          line++;
          nl = content.indexOf("\n", nl + 1);
        }
        index = closeIndex === -1 ? len : closeIndex + 2;
        continue;
      }
      if (canStartRegularExpression(tokens[tokens.length - 1])) {
        const endIndex = skipRegularExpression(content, index);
        if (endIndex !== null) {
          index = endIndex;
          continue;
        }
      }
    }

    if (code === 34 || code === 39) {
      const quote = code;
      const tokenLine = line;
      const start = ++index;
      let end = len;
      while (index < len) {
        const next = content.charCodeAt(index);
        if (next === 92) {
          index += 2;
          continue;
        }
        if (next === quote) {
          end = index;
          index++;
          break;
        }
        if (next === 10) line++;
        index++;
      }
      tokens.push({ kind: "string", value: content.slice(start, end), line: tokenLine });
      continue;
    }

    if (code === 96) {
      index++;
      while (index < len) {
        const next = content.charCodeAt(index);
        if (next === 92) {
          index += 2;
          continue;
        }
        if (next === 96) {
          index++;
          break;
        }
        if (next === 10) line++;
        index++;
      }
      continue;
    }

    if (isIdentifierStartCode(code)) {
      const start = index++;
      while (index < len && isIdentifierPartCode(content.charCodeAt(index))) index++;
      tokens.push({ kind: "identifier", value: content.slice(start, index), line });
      if (prologueOnly) return tokens;
      continue;
    }

    tokens.push({ kind: "punctuation", value: content[index], line });
    if (prologueOnly && code !== 59) return tokens;
    index++;
  }

  return tokens;
}

function isIslandExportStart(tokens: readonly ModuleSourceToken[], index: number): boolean {
  const token = tokens[index];
  const previous = tokens[index - 1];
  const startsStatement =
    !previous ||
    previous.value === ";" ||
    previous.value === "{" ||
    previous.value === "}" ||
    token.line > previous.line;
  return (
    startsStatement &&
    token.value === "export" &&
    tokens[index + 1]?.value === "const" &&
    tokens[index + 2]?.value === "island"
  );
}

export function getIslandStrategyExport(content: string | null): FarmIslandStrategy | null {
  if (!content || !content.includes("island")) return null;

  const tokens = tokenizeModuleSource(content);
  let foundIslandExport = false;
  for (let index = 0; index < tokens.length - 2; index++) {
    if (!isIslandExportStart(tokens, index)) continue;
    foundIslandExport = true;

    let valueIndex = index + 3;
    if (tokens[valueIndex]?.value === ":") {
      while (valueIndex < tokens.length && tokens[valueIndex].value !== "=") valueIndex++;
    }
    if (tokens[valueIndex]?.value !== "=") break;
    valueIndex++;

    const literal = tokens[valueIndex];
    if (!literal || literal.kind !== "string" || !isFarmIslandStrategy(literal.value)) break;

    let trailingIndex = valueIndex + 1;
    if (tokens[trailingIndex]?.value === "as" && tokens[trailingIndex + 1]?.value === "const") {
      trailingIndex += 2;
    }
    const trailing = tokens[trailingIndex];
    if (trailing && trailing.value !== ";" && trailing.line === literal.line) break;
    return literal.value;
  }

  if (foundIslandExport) {
    throw new Error(
      'Farm island configuration must be a static "load", "interaction", "visible", or "idle" string literal.',
    );
  }

  return null;
}

export function stripUseClientDirective(content: string): string {
  // Comments (and other directives) may precede "use client"; keep them and
  // blank out only the directive. Spaces and the original line breaks keep
  // every later line and column where the module's source map expects it.
  return content.replace(
    /^((?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|(?:"[^"\n]*"|'[^'\n]*')\s*;?)*)(["'])use client\2\s*;?\s*/,
    (match, prefix: string) => prefix + match.slice(prefix.length).replace(/[^\r\n]/g, " "),
  );
}

/**
 * Best-effort static detection of an async default export, e.g.
 * `export default async function Page() {}`. Covers direct async
 * function/arrow default exports and `export default X` where `X` is a local
 * `async function X` or `X = async ...` declaration. Wrapped exports such as
 * `export default withAuth(Page)` cannot be resolved statically; the client
 * runtime guards against those at hydration time.
 */
export function hasAsyncDefaultExport(content: string | null): boolean {
  if (!content || !content.includes("async") || !content.includes("default")) return false;

  const tokens = tokenizeModuleSource(content);
  for (let index = 0; index < tokens.length - 2; index++) {
    const token = tokens[index];
    if (token.kind !== "identifier" || token.value !== "export") continue;
    if (tokens[index - 1]?.value === ".") continue;
    if (tokens[index + 1]?.value !== "default") continue;

    const exported = tokens[index + 2];
    if (exported.kind === "identifier" && exported.value === "async") {
      return true;
    }
    if (
      exported.kind === "identifier" &&
      exported.value !== "function" &&
      exported.value !== "class" &&
      tokens[index + 3]?.value !== "(" &&
      isAsyncLocalDeclaration(tokens, exported.value)
    ) {
      return true;
    }
  }
  return false;
}

function isAsyncLocalDeclaration(tokens: readonly ModuleSourceToken[], name: string): boolean {
  for (let index = 0; index < tokens.length - 2; index++) {
    if (
      tokens[index].value === "async" &&
      tokens[index + 1]?.value === "function" &&
      tokens[index + 2]?.value === name
    ) {
      return true;
    }
    if (
      tokens[index].value === name &&
      tokens[index + 1]?.value === "=" &&
      tokens[index + 2]?.value === "async"
    ) {
      return true;
    }
  }
  return false;
}

/**
 * `parseClientModuleMetadata` for a module a route imports. Every route that reaches the module
 * parses the same content, a workspace package's client entry included, so it is parsed once a plan.
 */
function parseImportedModuleMetadata(content: string | null): Readonly<ParsedClientModuleMetadata> {
  if (!content) return parseClientModuleMetadata(content, false);
  return memoizeInFarmSourceSnapshot("imported-module-metadata", content, () =>
    parseClientModuleMetadata(content, false),
  );
}

/** `inspectIslandExport` is true for the route's own page or layout, at `sourcePath`. */
function parseClientModuleMetadata(
  content: string | null,
  inspectIslandExport: boolean,
  sourcePath?: string,
): ParsedClientModuleMetadata {
  if (!content) {
    return {
      isClientComponent: false,
      hasHydrateExport: false,
      islandStrategy: null,
    };
  }

  const isClientComponent = hasUseClientDirective(content);
  const hydrate = readFarmHydrateExport(content);
  // A route module's `hydrate` decides whether the route ships JavaScript. Any other module may
  // export something else by that name.
  if (inspectIslandExport && hydrate && hydrate.value === null) {
    throw new Error(formatFarmHydrateExportError(hydrate, sourcePath));
  }
  // A renderer's defaults, its route rule for the file, and its own syntax (`hydration` and
  // `routes()` on the descriptor) apply to the route's own page or layout.
  const rendererHydration =
    inspectIslandExport && sourcePath
      ? // The renderer's own syntax is read from the file as written, before its `compile()`.
        resolveFarmRendererModuleHydration(
          (mayCompileFarmRendererSource(sourcePath) && readSourceIfExists(sourcePath)) || content,
          sourcePath,
          () => ({
            hydrate: typeof hydrate?.value === "boolean" ? hydrate.value : undefined,
            strategy: getIslandStrategyExport(content),
            clientDirective: isClientComponent,
          }),
        )
      : null;
  if (rendererHydration) {
    return {
      isClientComponent,
      hasHydrateExport: rendererHydration.hydrate,
      islandStrategy: rendererHydration.strategy,
    };
  }
  const hasHydrate = hydrate?.value === true;
  return {
    isClientComponent,
    hasHydrateExport: hasHydrate,
    islandStrategy:
      inspectIslandExport || isClientComponent || hasHydrate
        ? getIslandStrategyExport(content)
        : null,
  };
}

// `export { default } from "./page"`: the module renders another module's default export.
const DEFAULT_REEXPORT = /export\s*\{\s*default(?:\s+as\s+default)?\s*\}\s*from\s*(["'])([^"']+)\1/;

/**
 * A page or layout whose default export is re-exported from a local module renders that module's
 * component, so its hydration is analyzed in that module: its async default and client imports.
 */
function resolveDefaultReexport(
  ownerPath: string,
  content: string | null,
  root?: string,
): string | null {
  const match = content ? DEFAULT_REEXPORT.exec(content) : null;
  if (!match) return null;
  const imported = resolveImportedModule(ownerPath, match[2]!, root);
  return imported.local ? imported.path : null;
}

function resolveOwnerSourcePath(resolvedPath: string | null, root?: string): string | null {
  const seen = new Set<string>();
  let current = resolvedPath;
  while (current && !seen.has(current)) {
    seen.add(current);
    const target = resolveDefaultReexport(current, readIfExists(current), root);
    if (!target) return current;
    current = target;
  }
  return current;
}

/**
 * Islands mode: the local names in a server module `code` (at `file`) that are client components,
 * or server components that expose one (`FarmExposedIslands`). Their uses inside a container
 * element grow the island to it (RFC 0006).
 */
export function getFarmClientRenderingBindings(code: string, file: string, root: string): string[] {
  const bindings: string[] = [];
  const importedExportsBySpecifier = getStaticImportedExports(code);
  for (const [specifier, locals] of getStaticImportBindings(code)) {
    const imported = resolveImportedModule(file, specifier, root);
    if (!imported.path) continue;
    const metadata = imported.local
      ? inspectClientModuleMetadata(imported.path, root, new Set([path.resolve(file)]), false)
      : inspectPackageClientBoundary(
          imported.path,
          root,
          undefined,
          importedExportsBySpecifier.get(specifier) ?? null,
        );
    const rendersClientComponents = metadata.isClientComponent || metadata.shouldHydrate;
    if (!rendersClientComponents) continue;
    const serverModule = imported.local ? imported.path : farmWorkspaceServerEntry(imported.path);
    const exposed = serverModule
      ? getExposedIslands(serverModule, root, { packageReferences: true })
      : true;
    bindings.push(...(getFarmExposedIslandBindings(code, file, specifier, exposed) ?? locals));
  }
  return bindings;
}

/**
 * What the components that the server module `file` imports put around their children. Unknown for
 * a component of an installed package.
 */
export function createFarmChildrenPlaceResolver(
  file: string,
  root: string | undefined,
  visiting: Set<string> = new Set(),
): ResolveFarmChildrenPlace {
  return (specifier, exported) => {
    const imported = resolveImportedModule(file, specifier, root);
    if (!imported.path) return undefined;
    const modulePath = imported.local ? imported.path : farmWorkspaceServerEntry(imported.path);
    if (!modulePath) return undefined;
    const key = `${farmSourceSnapshotPathKey(modulePath)}\0${exported}`;
    if (visiting.has(key)) return undefined;
    visiting.add(key);
    try {
      return memoizeInFarmSourceSnapshot(`children-place:${root ?? ""}`, key, () => {
        const content = readModuleCode(modulePath) ?? "";
        // What a client component gets as children is a part of its island.
        if (parseImportedModuleMetadata(content).isClientComponent) return "flow";
        const resolve = createFarmChildrenPlaceResolver(modulePath, root, visiting);
        return getFarmChildrenPlace(content, modulePath, exported, resolve);
      });
    } finally {
      visiting.delete(key);
    }
  };
}

/** What a local module exposes, as the plan of an async page that renders it sees it. */
function getExposedIslands(
  modulePath: string,
  root: string,
  packages: { packageReferences?: boolean; staticPackageBoundaries?: boolean },
): FarmExposedIslands {
  return collectIsolatedClientBoundaries(modulePath, root, {
    allowDynamicCardinality: true,
    allowElementProps: true,
    islandContainers: true,
    ...packages,
  }).exposed;
}

/**
 * As `getFarmClientRenderingBindings`, for the default engine's async pages and layouts, where a
 * package's client components stay static HTML.
 */
export function getFarmIslandRenderingBindings(code: string, file: string, root: string): string[] {
  const bindings: string[] = [];
  for (const [specifier, locals] of getStaticImportBindings(code)) {
    if (locals.length === 0) continue;
    const imported = resolveImportedModule(file, specifier, root);
    if (!imported.local || !imported.path) continue;
    const exposed = getExposedIslands(imported.path, root, { staticPackageBoundaries: true });
    bindings.push(...(getFarmExposedIslandBindings(code, file, specifier, exposed) ?? locals));
  }
  return bindings;
}

/**
 * The client modules a route module renders: itself when it is a client module, otherwise the
 * client components it renders (through server components it imports). Null when the analysis
 * cannot list them, such as a package's client component.
 */
export function collectFarmRenderedClientModules(
  modulePath: string,
  root?: string,
): string[] | null {
  const resolvedPath = resolveOwnerSourcePath(resolveModuleSourcePath(modulePath, root), root);
  if (!resolvedPath) return null;
  if (hasUseClientDirective(readIfExists(resolvedPath))) return [resolvedPath];
  const collected = collectIsolatedClientBoundaries(resolvedPath, root, {
    allowDynamicCardinality: true,
    allowElementProps: true,
  });
  if (collected.fallbackReason || collected.costGuardExceeded) return null;
  return collected.boundaries.map((boundary) => boundary.modulePath);
}

const SERVER_MODULE_SOURCE = /\.[cm]?[jt]sx?$/;
const STYLESHEET_SOURCE = /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)$/;
/** Components whose compilers import their `<style>` blocks as stylesheets. */
const STYLED_COMPONENT_SOURCE = /\.(?:vue|svelte)$/;
/** An attribute can hold a `>`: `generic="T extends Array<string>"`. */
const SCRIPT_BLOCK = /<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script\s*>/gi;

/** On a component file, imports only its `<style>` blocks (nitro/component-styles.ts). */
export const FARM_COMPONENT_STYLES_QUERY = "?farm-styles";

/** The scripts of a `.vue` or `.svelte` file, as one TypeScript module. */
function readComponentScript(content: string): string {
  return [...content.matchAll(SCRIPT_BLOCK)]
    .map(([, attributes, script]) => {
      const source = /\ssrc\s*=\s*["']([^"']+)["']/.exec(attributes!)?.[1];
      return source ? `import ${JSON.stringify(source)};` : script;
    })
    .join("\n");
}

/**
 * The stylesheets these server modules import, directly or through the server modules they
 * import, in import order. The client entry leaves server-only pages and layouts out (in islands
 * mode, every page and layout), so it imports these instead. A `"use client"` module's
 * stylesheets come with the module, unless one of `hydratingModules` imports it: the client loads
 * those whole. `reactServer` reads a package's `react-server` build, which islands mode renders.
 * The `<style>` blocks of a Vue or Svelte component come as one import, `Card.vue?farm-styles`.
 */
export function collectFarmServerStylesheets(
  modulePaths: readonly string[],
  root?: string,
  options: { reactServer: boolean; hydratingModules?: ReadonlySet<string> } = {
    reactServer: false,
  },
): string[] {
  const stylesheets = new Set<string>();
  const visitedByServer = new Set<string>();
  const visitedByClient = new Set<string>();
  const visit = (file: string, hydrates: boolean) => {
    const visited = hydrates ? visitedByClient : visitedByServer;
    const component = STYLED_COMPONENT_SOURCE.test(file);
    if (visited.has(file) || !(component || SERVER_MODULE_SOURCE.test(file))) return;
    visited.add(file);
    const content = readIfExists(file);
    if (!content || (!hydrates && hasUseClientDirective(content))) return;
    const script = component ? readComponentScript(content) : content;
    for (const specifier of getImportSpecifiers(script)) {
      // `?url`, `?inline` and `?raw` imports are values, not styles on the page.
      if (specifier.includes("?")) continue;
      const imported = resolveImportedModule(file, specifier, root);
      if (!imported.path) continue;
      if (STYLESHEET_SOURCE.test(imported.path)) stylesheets.add(imported.path);
      else if (imported.local || STYLED_COMPONENT_SOURCE.test(imported.path)) {
        visit(imported.path, hydrates);
      } else {
        const module = component ? `${file}.ts` : file;
        for (const stylesheet of findFarmPackageStylesheets(script, module, specifier, options)) {
          stylesheets.add(stylesheet);
        }
      }
    }
    // After what its script imports, as the compilers order them.
    if (component && /<style\b/i.test(content)) {
      stylesheets.add(`${file}${FARM_COMPONENT_STYLES_QUERY}`);
    }
  };
  for (const modulePath of modulePaths) {
    const resolved = resolveOwnerSourcePath(resolveModuleSourcePath(modulePath, root), root);
    if (resolved) visit(resolved, options.hydratingModules?.has(modulePath) === true);
  }
  return [...stylesheets];
}

export function getClientModuleMetadata(modulePath: string, root?: string): ClientModuleMetadata {
  const resolvedPath = resolveModuleSourcePath(modulePath, root);
  return inspectClientModuleMetadata(resolvedPath, root, new Set(), true, createServerModuleScan());
}

/**
 * @internal What a `getClientModuleHydrationPlan` result depends on besides the files it reads: two
 * calls with one key get the same plan while those files are unchanged.
 */
export function getClientModuleHydrationPlanKey(
  modulePath: string,
  root: string,
  mode: FarmIsolatedClientHydrationMode,
  options: FarmClientHydrationPlanOptions = {},
): string {
  return `${path.resolve(root)}\0${mode}\0${options.asyncOwnerIslands === true}\0${options.serverOwners === true}\0${options.layout === true}\0${options.serverTreeLayouts === true}\0${options.packageReferences === true}\0${path.resolve(modulePath)}`;
}

/**
 * Resolve hydration ownership without changing the legacy metadata contract.
 * The old metadata remains the conservative fallback; only an enabled and
 * completely supported graph moves ownership to leaf client modules.
 */
export function getClientModuleHydrationPlan(
  modulePath: string,
  root: string | undefined,
  mode: FarmIsolatedClientHydrationMode = "off",
  options: FarmClientHydrationPlanOptions = {},
): ClientModuleHydrationPlan {
  const scan = createServerModuleScan();
  const plan = planClientModuleHydration(modulePath, root, mode, options, scan);
  // The plan of a layout that hydrates whole, as one root.
  let hydrateWhole = (whole: ClientModuleHydrationPlan) => whole;
  const mayStayOnServer = scan.mentionsAsync || scan.readsRequest;
  if (options.layout && options.asyncOwnerIslands && mayStayOnServer && !scan.ownerHydrates) {
    const layoutPath = resolveOwnerSourcePath(resolveModuleSourcePath(modulePath, root), root);
    if (layoutPath && !plan.isClientComponent) {
      if (scan.readsRequest || hasAsyncDefaultExport(readIfExists(layoutPath))) {
        plan.runsOnServer = true;
      } else {
        const children = findAsyncChildren(layoutPath, root);
        if (children?.certain || children?.tree) plan.runsOnServer = true;
        if (children?.tree && !options.serverTreeLayouts) {
          // The layout's own code works in the browser until it renders again, for the next page:
          // React cannot run the async component then, and its <Suspense> shows the fallback for
          // good. The browser rebuilds the layout from its tree instead.
          hydrateWhole = ({ fallbackReason, ...whole }) => {
            const tree = planLayoutTree(whole, layoutPath, root, { staticPackageBoundaries: true });
            return tree.fallbackReason ? { ...whole, fallbackReason } : tree;
          };
        }
      }
    }
  }
  const rendersTree = options.serverTreeLayouts === true && options.asyncOwnerIslands === true;
  const isIsolated = options.layout === true && plan.hasIsolatedClientBoundaries;
  if (plan.isClientComponent || !(isIsolated || (rendersTree && plan.shouldHydrate))) {
    return plan.shouldHydrate ? hydrateWhole(plan) : plan;
  }
  const resolvedPath = resolveOwnerSourcePath(resolveModuleSourcePath(modulePath, root), root);
  const content =
    options.layout && resolvedPath ? followLayoutContent(resolvedPath, root, rendersTree) : null;
  if (rendersTree && content?.inHooks === true) {
    // A tree would leave the pages out. The layout's client components are islands around them.
    return isIsolated
      ? plan
      : planClientModuleHydration(modulePath, root, mode, { ...options, serverOwners: true });
  }
  if (isIsolated) {
    // Islands are roots of their own, and the pages in a provider need to be below it in its root.
    if (!content?.toClient || (rendersTree && content.inHooks)) return plan;
    if (!rendersTree && plan.asyncOwnerIslands) {
      // React cannot run such a layout in the browser, which rebuilds it from its tree instead.
      if (content.inHooks) return plan;
      const { asyncOwnerIslands: _, ...layout } = plan;
      return {
        ...layout,
        shouldHydrate: true,
        islandStrategy: sharedIslandStrategy(plan.isolatedBoundaries),
        hasIsolatedClientBoundaries: false,
        serverTreeLayout: true,
      };
    }
    if (!rendersTree) {
      return hydrateWhole({
        ...plan,
        shouldHydrate: plan.legacyShouldHydrate,
        islandStrategy: plan.legacyIslandStrategy,
        hasIsolatedClientBoundaries: false,
        isolatedBoundaries: [],
        fallbackReason: "the layout gives its pages to a client component",
      });
    }
  }
  // Islands mode: a layout that hydrates as one root renders as a server tree.
  const owner = parseClientModuleMetadata(
    readIfExists(resolvedPath ?? ""),
    true,
    resolvedPath ?? undefined,
  );
  // An owner that is a client component, or opts into hydrating whole, keeps its root.
  if (!resolvedPath || owner.isClientComponent || owner.hasHydrateExport) return plan;
  return planLayoutTree(plan, resolvedPath, root, { packageReferences: true });
}

/** The plan of a layout that hydrates as one root rebuilt from its server tree. */
function planLayoutTree(
  plan: ClientModuleHydrationPlan,
  layoutPath: string,
  root: string | undefined,
  packages: { packageReferences?: boolean; staticPackageBoundaries?: boolean },
): ClientModuleHydrationPlan {
  const layout = collectIsolatedClientBoundaries(layoutPath, root, {
    allowDynamicCardinality: true,
    allowElementProps: true,
    islandContainers: true,
    ...packages,
  });
  const routeWide = {
    ...plan,
    // An async layout has no route-wide plan of its own: the tree awaits it.
    shouldHydrate: plan.legacyShouldHydrate || plan.asyncOwnerIslands === true,
    islandStrategy: plan.asyncOwnerIslands
      ? sharedIslandStrategy(plan.isolatedBoundaries)
      : plan.legacyIslandStrategy,
    hasIsolatedClientBoundaries: false,
    isolatedBoundaries: [],
  };
  delete routeWide.asyncOwnerIslands;
  if (layout.fallbackReason) {
    return {
      ...routeWide,
      shouldHydrate: false,
      islandStrategy: null,
      fallbackReason: layout.fallbackReason,
      islandsError: layout.fallbackHint
        ? `${layout.fallbackReason}. ${layout.fallbackHint}`
        : layout.fallbackReason,
    };
  }
  const staticPackages =
    layout.staticPackages.length > 0 ? { staticPackageBoundaries: layout.staticPackages } : {};
  // Only package elements rendered as static HTML: nothing in the layout needs the browser.
  if (layout.boundaries.length === 0) {
    return { ...routeWide, shouldHydrate: false, islandStrategy: null, ...staticPackages };
  }
  return {
    ...routeWide,
    serverTreeLayout: true,
    isolatedBoundaries: layout.boundaries,
    ...staticPackages,
  };
}

/** One root follows one strategy: the one its client components share, or `load`. */
function sharedIslandStrategy(
  boundaries: readonly IsolatedClientBoundaryReference[],
): FarmIslandStrategy {
  const strategies = new Set(boundaries.map((boundary) => boundary.islandStrategy));
  return strategies.size === 1 ? [...strategies][0]! : "load";
}

function followLayoutContent(
  layoutPath: string,
  root: string | undefined,
  /** Islands mode. The browser can load a package's client components on their own. */
  packageReferences: boolean,
): FarmLayoutContent {
  const isClientModule = (file: string) =>
    parseImportedModuleMetadata(readModuleCode(file)).isClientComponent;
  return followFarmLayoutContent(layoutPath, {
    readModule: readModuleCode,
    isClientModule,
    resolve(importer, specifier) {
      const imported = resolveImportedModule(importer, specifier, root);
      if (imported.local || !imported.path) return imported.path;
      // A workspace package's own code is app code.
      return farmWorkspaceServerEntry(imported.path);
    },
    isClientPackage(importer, specifier, name) {
      if (!packageReferences) return false;
      const { path: entry } = resolveImportedModule(importer, specifier, root);
      const names = name === "*" ? null : new Set([name]);
      return (
        entry !== null && inspectPackageClientBoundary(entry, root, undefined, names).shouldHydrate
      );
    },
    describesHook: (name) =>
      ["use", "useCallback", "useDebugValue", "useId", "useMemo"].includes(name),
  });
}

function findAsyncChildren(ownerPath: string, root: string | undefined): FarmAsyncChildren | null {
  return findFarmAsyncChildren(ownerPath, {
    readServerModule(file) {
      const content = readModuleCode(file);
      return parseImportedModuleMetadata(content).isClientComponent ? null : content;
    },
    resolve(importer, specifier) {
      const imported = resolveImportedModule(importer, specifier, root);
      return imported.local ? imported.path : null;
    },
  });
}

/**
 * A synchronous page or layout that renders an async server component cannot hydrate as one root:
 * React cannot run that component in the browser. Its client components become islands, as those of
 * an async page do. Null when it renders none, or when islands would take something away.
 */
function planAsyncChildrenIslands(
  modulePath: string,
  root: string | undefined,
  mode: FarmIsolatedClientHydrationMode,
  metadata: ClientModuleMetadata,
): ClientModuleHydrationPlan | null {
  const ownerPath = resolveOwnerSourcePath(resolveModuleSourcePath(modulePath, root), root);
  if (!ownerPath) return null;
  const children = findAsyncChildren(ownerPath, root);
  // Inside <Suspense>, React leaves the async component's HTML alone and the rest of the page works.
  // So does a page whose async component is not there. Islands must keep all of it working.
  if (!children || (!children.certain && !children.plain)) return null;
  const inspection = collectIsolatedClientBoundaries(ownerPath, root, {
    allowDynamicCardinality: true,
    allowElementProps: true,
    islandContainers: true,
    staticPackageBoundaries: children.certain,
  });
  if (inspection.fallbackReason || inspection.boundaries.length === 0) return null;
  return {
    isClientComponent: false,
    shouldHydrate: false,
    islandStrategy: null,
    mode,
    // Where one root never works, nothing goes back to it.
    legacyShouldHydrate: !children.certain && metadata.shouldHydrate,
    legacyIslandStrategy: children.certain ? null : metadata.islandStrategy,
    estimatedIsolatedRootCount: inspection.estimatedBoundaryCount,
    isolatedHydrationEligible: true,
    hasIsolatedClientBoundaries: true,
    isolatedBoundaries: inspection.boundaries,
    asyncOwnerIslands: true,
    ...(inspection.staticPackages.length > 0
      ? { staticPackageBoundaries: inspection.staticPackages }
      : {}),
  };
}

function planClientModuleHydration(
  modulePath: string,
  root: string | undefined,
  mode: FarmIsolatedClientHydrationMode,
  options: FarmClientHydrationPlanOptions,
  scan = createServerModuleScan(),
): ClientModuleHydrationPlan {
  const metadata = inspectClientModuleMetadata(
    resolveModuleSourcePath(modulePath, root),
    root,
    new Set(),
    true,
    scan,
  );
  if (
    metadata.shouldHydrate &&
    !metadata.isClientComponent &&
    // Most pages render nothing async, and need no closer look.
    scan.mentionsAsync &&
    !scan.ownerHydrates &&
    options.asyncOwnerIslands === true &&
    // Islands mode ships no page or layout to the browser whole: nothing async runs there.
    options.serverOwners !== true &&
    options.serverTreeLayouts !== true
  ) {
    const plan = planAsyncChildrenIslands(modulePath, root, mode, metadata);
    if (plan) return plan;
  }
  const emptyPlan = (
    fallbackReason?: string,
    costGuardExceeded = false,
    estimatedIsolatedRootCount = 0,
  ): ClientModuleHydrationPlan => ({
    ...metadata,
    mode,
    legacyShouldHydrate: metadata.shouldHydrate,
    legacyIslandStrategy: metadata.islandStrategy,
    estimatedIsolatedRootCount,
    isolatedHydrationEligible: false,
    hasIsolatedClientBoundaries: false,
    isolatedBoundaries: [],
    ...(costGuardExceeded ? { costGuardExceeded: true as const } : {}),
    ...(fallbackReason ? { fallbackReason } : {}),
  });

  // An async owner has no route-wide root to fall back to, so its client
  // components become islands whatever the mode, and the cost guard (which
  // weighs islands against that route-wide root) does not apply.
  const asyncOwner =
    (metadata.suppressedAsyncHydration === true || options.serverOwners === true) &&
    options.asyncOwnerIslands === true;

  if (mode === "off" && !asyncOwner) return emptyPlan();

  // Legacy metadata already inspected the owner. Only reread it when isolation
  // analysis is needed, including async-owner islands with the experiment off.
  const resolvedPath = resolveOwnerSourcePath(resolveModuleSourcePath(modulePath, root), root);
  const content = readIfExists(resolvedPath ?? "");
  const parsed = parseClientModuleMetadata(content, true, resolvedPath ?? undefined);
  if (!resolvedPath) return emptyPlan("the owner source could not be resolved");
  if (parsed.isClientComponent) {
    return emptyPlan("the owner is already a client component");
  }
  if (parsed.hasHydrateExport) {
    return emptyPlan("the owner explicitly exports `hydrate = true`");
  }

  // An async owner never hydrates as a whole, so a package client component it renders (an icon
  // library, say) stays static HTML instead of keeping every local island static too.
  const inspection = collectIsolatedClientBoundaries(resolvedPath, root, {
    allowDynamicCardinality: asyncOwner,
    allowElementProps: asyncOwner,
    islandContainers: asyncOwner || options.serverTreeLayouts === true,
    staticPackageBoundaries: asyncOwner,
    staticPackageLeaves: options.serverTreeLayouts === true && options.asyncOwnerIslands === true,
    // Islands mode: pages carry `serverOwners`, layouts `serverTreeLayouts`.
    packageReferences: options.serverOwners === true || options.serverTreeLayouts === true,
  });
  if (inspection.fallbackReason && asyncOwner && options.serverOwners === true) {
    // A server page in islands mode never hydrates as a whole: that bundles the page module and
    // its server-only imports into public JavaScript.
    return {
      ...emptyPlan(inspection.fallbackReason),
      shouldHydrate: false,
      islandStrategy: null,
      islandsError: inspection.fallbackHint
        ? `${inspection.fallbackReason}. ${inspection.fallbackHint}`
        : inspection.fallbackReason,
    };
  }
  if (inspection.boundaries.length === 0) {
    return emptyPlan(inspection.fallbackReason);
  }
  if (inspection.fallbackReason) {
    return emptyPlan(
      inspection.fallbackReason,
      inspection.costGuardExceeded,
      inspection.estimatedBoundaryCount,
    );
  }
  const boundaryLimit = isolatedHydrationBoundaryLimit();
  if (!asyncOwner && inspection.estimatedBoundaryCount > boundaryLimit) {
    return emptyPlan(
      `the client graph can create ${inspection.estimatedBoundaryCount} isolated roots, above the measured limit of ${boundaryLimit}`,
      true,
      inspection.estimatedBoundaryCount,
    );
  }

  const enabled = mode === "enabled" || asyncOwner;
  const plan: ClientModuleHydrationPlan = {
    ...metadata,
    shouldHydrate: enabled ? false : metadata.shouldHydrate,
    islandStrategy: enabled ? null : metadata.islandStrategy,
    mode,
    legacyShouldHydrate: metadata.shouldHydrate,
    legacyIslandStrategy: metadata.islandStrategy,
    estimatedIsolatedRootCount: inspection.estimatedBoundaryCount,
    isolatedHydrationEligible: true,
    hasIsolatedClientBoundaries: enabled,
    isolatedBoundaries: inspection.boundaries,
  };
  if (asyncOwner) {
    delete plan.suppressedAsyncHydration;
    plan.asyncOwnerIslands = true;
  }
  if (inspection.staticPackages.length > 0)
    plan.staticPackageBoundaries = inspection.staticPackages;
  return plan;
}

/**
 * An async page's client components hydrate inside its hydrating layout's React tree from a
 * serialized server tree, so they read the layout's context: a provider the layout renders, such
 * as a theme or a sidebar's state. That holds for islands that declare a deferred strategy too:
 * as roots of their own they hydrated outside every provider, so one deferred island made each
 * client component on the page throw where it read a layout's context, and islx restored their
 * server HTML. Inside the tree they hydrate with the layout's root.
 */
export function usesFarmServerTree(
  plan: Pick<ClientModuleHydrationPlan, "asyncOwnerIslands" | "isolatedBoundaries"> | undefined,
): boolean {
  return plan?.asyncOwnerIslands === true && plan.isolatedBoundaries.length > 0;
}

/**
 * A Markdown page renders its configured MDX components into server HTML and has no route-wide
 * client root. Like an async owner, the client components those MDX components import hydrate
 * as isolated islands whatever the experiment mode is.
 */
export function getMarkdownPageHydrationPlan(
  componentsModulePath: string | undefined,
  root: string | undefined,
  mode: FarmIsolatedClientHydrationMode = "off",
  options: FarmClientHydrationPlanOptions = {},
): ClientModuleHydrationPlan {
  const plan: ClientModuleHydrationPlan = {
    isClientComponent: false,
    shouldHydrate: false,
    islandStrategy: null,
    mode,
    legacyShouldHydrate: false,
    legacyIslandStrategy: null,
    estimatedIsolatedRootCount: 0,
    isolatedHydrationEligible: false,
    hasIsolatedClientBoundaries: false,
    isolatedBoundaries: [],
  };
  if (!componentsModulePath || options.asyncOwnerIslands !== true) return plan;
  const resolvedPath = resolveModuleSourcePath(componentsModulePath, root);
  if (!resolvedPath) {
    return { ...plan, fallbackReason: "the MDX components module could not be resolved" };
  }
  const inspection = collectIsolatedClientBoundaries(resolvedPath, root, {
    allowDynamicCardinality: true,
    allowElementProps: true,
    islandContainers: true,
    staticPackageBoundaries: true,
    packageReferences: options.packageReferences === true,
  });
  if (inspection.fallbackReason) return { ...plan, fallbackReason: inspection.fallbackReason };
  if (inspection.staticPackages.length > 0)
    plan.staticPackageBoundaries = inspection.staticPackages;
  if (inspection.boundaries.length === 0) return plan;
  return {
    ...plan,
    estimatedIsolatedRootCount: inspection.estimatedBoundaryCount,
    isolatedHydrationEligible: true,
    hasIsolatedClientBoundaries: true,
    isolatedBoundaries: inspection.boundaries,
    asyncOwnerIslands: true,
  };
}

/**
 * Every Markdown page shares the configured MDX components module, so one inspection of it plans
 * all of them. Inspecting it per page walked the same import graph synchronously once per page,
 * which on a large site blocked the build long enough to time out module loads.
 */
export function createMarkdownPageHydrationPlanner(
  componentsModulePath: string | undefined,
  root: string | undefined,
  mode: FarmIsolatedClientHydrationMode = "off",
  options: FarmClientHydrationPlanOptions = {},
): () => ClientModuleHydrationPlan {
  let plan: ClientModuleHydrationPlan | undefined;
  // Each page gets its own copy: the route budget rewrites a page's plan in place.
  return () => ({
    ...(plan ??= getMarkdownPageHydrationPlan(componentsModulePath, root, mode, options)),
  });
}

interface FarmIsolatedHydrationRoutePlan {
  mode: FarmIsolatedClientHydrationMode;
  asyncOwnerIslands?: true;
  suppressedAsyncHydration?: true;
  shouldHydrate: boolean;
  islandStrategy: FarmIslandStrategy | null;
  legacyShouldHydrate: boolean;
  legacyIslandStrategy: FarmIslandStrategy | null;
  estimatedIsolatedRootCount: number;
  hasIsolatedClientBoundaries: boolean;
  isolatedBoundaries: IsolatedClientBoundaryReference[];
  costGuardExceeded?: true;
  fallbackReason?: string;
  serverTreeLayout?: true;
  runsOnServer?: true;
}

interface FarmIsolatedHydrationRouteOwner {
  pattern: string;
  depth: number;
  metadata: FarmIsolatedHydrationRoutePlan;
}

function restoreRouteWideHydration(
  metadata: FarmIsolatedHydrationRoutePlan,
  fallbackReason?: string,
): void {
  metadata.shouldHydrate = metadata.legacyShouldHydrate;
  metadata.islandStrategy = metadata.legacyIslandStrategy;
  metadata.hasIsolatedClientBoundaries = false;
  metadata.isolatedBoundaries = [];
  const asyncOwner = metadata.asyncOwnerIslands === true;
  delete metadata.asyncOwnerIslands;
  // One that renders its async components inside <Suspense> does have a route-wide root.
  if (asyncOwner && !metadata.legacyShouldHydrate) {
    // An async owner has no route-wide root: it goes back to server-only.
    metadata.suppressedAsyncHydration = true;
    metadata.fallbackReason = fallbackReason ?? "a parent layout hydrates the whole route";
    return;
  }
  if (fallbackReason) {
    metadata.costGuardExceeded = true;
    metadata.fallbackReason = fallbackReason;
  }
}

/** @internal Applies the measured root budget to each complete layout and page chain. */
export function enforceFarmIsolatedHydrationRouteBudget(
  layouts: FarmIsolatedHydrationRouteOwner[],
  routes: FarmIsolatedHydrationRouteOwner[],
  layoutAppliesToRoute: (layoutPattern: string, routePattern: string) => boolean,
  options: {
    /**
     * Islands mode: pages and layouts are server components with no route-wide root to fall back
     * to (one would ship their server code), so islands are how they hydrate, however many.
     */
    serverOwners?: boolean;
  } = {},
): void {
  const boundaryLimit = isolatedHydrationBoundaryLimit();
  const sortedLayouts = [...layouts].sort((left, right) => left.depth - right.depth);

  for (const route of options.serverOwners ? [] : routes) {
    if (route.metadata.mode !== "enabled") continue;
    const applicableLayouts = sortedLayouts.filter((layout) =>
      layoutAppliesToRoute(layout.pattern, route.pattern),
    );

    const layoutRootCount = applicableLayouts.reduce(
      (count, layout) =>
        count +
        (layout.metadata.hasIsolatedClientBoundaries
          ? layout.metadata.estimatedIsolatedRootCount
          : 0),
      0,
    );
    const routeRootCount = route.metadata.hasIsolatedClientBoundaries
      ? route.metadata.estimatedIsolatedRootCount
      : 0;
    const totalRootCount = layoutRootCount + routeRootCount;
    if (totalRootCount <= boundaryLimit) continue;

    const fallbackReason = `the matched route ${route.pattern} can create ${totalRootCount} isolated roots, above the measured limit of ${boundaryLimit}`;

    const remainingRootCount = () =>
      applicableLayouts.reduce(
        (count, layout) =>
          count +
          (layout.metadata.hasIsolatedClientBoundaries
            ? layout.metadata.estimatedIsolatedRootCount
            : 0),
        0,
      ) +
      (route.metadata.hasIsolatedClientBoundaries ? route.metadata.estimatedIsolatedRootCount : 0);

    // A fallback can expose a later overflow. Re-evaluate the complete chain
    // until its isolated roots fit instead of stopping after the first owner.
    while (remainingRootCount() > boundaryLimit) {
      let accumulatedLayoutRoots = 0;
      const overflowingLayout = applicableLayouts.find((layout) => {
        if (layout.metadata.hasIsolatedClientBoundaries) {
          accumulatedLayoutRoots += layout.metadata.estimatedIsolatedRootCount;
        }
        return accumulatedLayoutRoots > boundaryLimit;
      });

      if (overflowingLayout) {
        restoreRouteWideHydration(overflowingLayout.metadata, fallbackReason);
        continue;
      }
      if (route.metadata.hasIsolatedClientBoundaries) {
        restoreRouteWideHydration(route.metadata, fallbackReason);
        continue;
      }
      break;
    }
  }

  for (const layout of sortedLayouts) {
    if (!layout.metadata.hasIsolatedClientBoundaries) continue;
    const hasRouteWideAncestor = sortedLayouts.some(
      (ancestor) =>
        ancestor !== layout &&
        ancestor.depth < layout.depth &&
        ancestor.metadata.shouldHydrate &&
        layoutAppliesToRoute(ancestor.pattern, layout.pattern),
    );
    if (hasRouteWideAncestor) {
      if (options.serverOwners || layout.metadata.runsOnServer) {
        // The ancestor's root rebuilds this server layout from its tree, as
        // getClientModuleHydrationPlan plans a layout that hydrates as one root. Its module stays
        // on the server instead of joining the client entry of every page.
        if (layout.metadata.asyncOwnerIslands) {
          // The tree awaits an async layout, so its client components hydrate there as well. Its
          // plan has no route-wide strategy, so it takes its boundaries' (one shared, else load).
          delete layout.metadata.asyncOwnerIslands;
          layout.metadata.shouldHydrate = true;
          layout.metadata.islandStrategy = sharedIslandStrategy(layout.metadata.isolatedBoundaries);
        } else {
          layout.metadata.shouldHydrate = layout.metadata.legacyShouldHydrate;
          layout.metadata.islandStrategy = layout.metadata.legacyIslandStrategy;
        }
        layout.metadata.hasIsolatedClientBoundaries = false;
        layout.metadata.serverTreeLayout = true;
        continue;
      }
      restoreRouteWideHydration(layout.metadata);
    }
  }

  // A page's islands survive a route-wide layout: the layout keeps a page that does not hydrate
  // as server HTML, and the client starts the islands inside it (createFarmServerPageBoundary).
}

/**
 * The first compiler pass intentionally accepts only statically named React
 * component exports. A rejected module retains route-wide hydration.
 */
export function isIsolatableClientBoundarySource(content: string | null): boolean {
  if (!content || !hasUseClientDirective(content)) return false;
  // A generated client reference names exactly one client export.
  if (content.includes(FARM_CLIENT_REFERENCE_PRAGMA)) return true;
  // `export *` names its exports only in another module.
  if (/\bexport\s*\*/.test(content)) return false;
  return (
    /\bexport\s+default\s+(?!(?:type|interface)\b)/.test(content) ||
    /\bexport\s+(?:async\s+)?function\s+[A-Z][$\w]*/.test(content) ||
    /\bexport\s+(?:const|let|var|class)\s+[A-Z][$\w]*/.test(content) ||
    exportListNames(content).some((name) => name === "default" || /^[A-Z]/.test(name))
  );
}

/**
 * What a hydration plan reads from a client module: its directive, declared strategy, `hydrate`
 * export, export shape and imports. A plan stops at a client module, so nothing else in it (its
 * markup, state or handlers) can change a plan. Null for any other module, whose JSX plans read.
 */
function clientModulePlanSignature(content: string | null | undefined): string | null {
  if (!content || !hasUseClientDirective(content)) return null;
  try {
    return JSON.stringify([
      getIslandStrategyExport(content),
      hasHydrateExport(content),
      isIsolatableClientBoundarySource(content),
      getImportSpecifiers(content).sort(),
    ]);
  } catch {
    // An island export a plan rejects: replan, so the plan reports it.
    return null;
  }
}

/**
 * @internal Whether `file`, a client module whose source was `previous`, still reads the same to
 * every hydration plan, so route modules that render it can keep their plans after the edit.
 */
export function isFarmClientModulePlanUnchanged(
  file: string,
  previous: string | undefined,
): boolean {
  const signature = clientModulePlanSignature(previous);
  return (
    signature !== null && signature === clientModulePlanSignature(readSourceFileContents(file))
  );
}

const SERVER_PLAN_SIGNATURE_SOURCE = /\.[cm]?[jt]sx?$/;

/**
 * What a hydration plan reads from a server module at `file`: how it reads as a page or layout
 * (getClientModuleHydrationPlan, resolveOwnerSourcePath), as a module a route imports
 * (inspectClientModuleMetadata, collectIsolatedClientBoundaries) and as a workspace package's file
 * (traversePackageClientBoundary), and, for each module it imports, everything the walks read of
 * that import's uses. The walks read a module through these alone and only while visiting it, so
 * an edit that keeps them (markup text, attributes, logic) cannot change a plan. Keep it in step
 * with the walks. Null for a client module, whose plan reads stop at its directive, and for a file
 * a renderer compiles first.
 */
function serverModulePlanSignature(
  content: string | null | undefined,
  file: string,
): string | null {
  if (
    !content ||
    !SERVER_PLAN_SIGNATURE_SOURCE.test(file) ||
    mayCompileFarmRendererSource(file) ||
    hasUseClientDirective(content)
  ) {
    return null;
  }
  try {
    const bindings = getStaticImportBindings(content);
    const specifiers = getImportSpecifiers(content);
    return JSON.stringify([
      parseClientModuleMetadata(content, false),
      parseClientModuleMetadata(content, true, file),
      DEFAULT_REEXPORT.exec(content)?.[2] ?? null,
      hasAsyncDefaultExport(content),
      getStaticImportScan(content).readsFarmRequest,
      describeFarmModuleComponents(content, file),
      specifiers,
      getImportSpecifiers(content, { dynamic: true }),
      getImportSpecifiers(content, { reexportsOnly: true }),
      describeFarmIslandPlacement(content, file),
      [...bindings],
      [...new Set(specifiers)].map((specifier) => {
        const locals = bindings.get(specifier) ?? [];
        return [
          countStaticJsxUses(content, locals),
          findParserSensitiveJsxContainer(content, locals) ?? null,
          passesElementValuedProps(content, locals),
          hasDynamicJsxCardinality(content, locals),
          rendersOnlyLeafElements(content, locals),
          findFarmPackageClientImports(content, file, (candidate) => candidate === specifier).map(
            farmPackageClientImportExports,
          ),
          findFarmReactServerClientNames(content, file, specifier),
          findFarmReactServerClientModules(content, file, specifier),
        ];
      }),
    ]);
  } catch {
    // A module a plan rejects (a `hydrate` export it cannot read): replan, so the plan reports it.
    return null;
  }
}

/**
 * @internal Whether `file`, a server module whose source was `previous`, still reads the same to
 * every hydration plan, so route modules that render it can keep their plans after the edit. For a
 * file plans read at this path alone: the walks resolve a module's package imports from the path
 * they reach it by.
 */
export function isFarmServerModulePlanUnchanged(
  file: string,
  previous: string | undefined,
): boolean {
  const signature = serverModulePlanSignature(previous, file);
  return (
    signature !== null &&
    signature === serverModulePlanSignature(readSourceFileContents(file), file)
  );
}

/** The exported names of `export { ... }` lists, re-exports included, type-only entries excluded. */
function exportListNames(content: string): string[] {
  const names: string[] = [];
  for (const match of content.matchAll(/\bexport\s*(type\s*)?\{([^}]*)\}/g)) {
    if (match[1]) continue;
    for (const entry of match[2].split(",")) {
      const parts = entry.trim().split(/\s+/);
      if (parts[0] === "type" || !parts[0]) continue;
      names.push(parts[parts.length - 1].replace(/^["']|["']$/g, ""));
    }
  }
  return names;
}

const NO_IMPORT_BINDINGS: ReadonlyMap<string, readonly string[]> = new Map();
const NO_IMPORTED_EXPORTS: ReadonlyMap<string, ReadonlySet<string> | null> = new Map();

interface StaticImportScanResult {
  localBindings: ReadonlyMap<string, readonly string[]>;
  importedExports: ReadonlyMap<string, ReadonlySet<string> | null>;
  /** It imports or re-exports a function of Farm.js that needs the request, not just its type. */
  readsFarmRequest: boolean;
}

/**
 * The local names and imported export names of `content`'s static imports, by specifier.
 * Dynamic imports and side-effect/namespace imports mark `importedExports` as `null` so
 * callers inspect the full package boundary rather than narrowing via barrel re-exports.
 */
function getStaticImportScan(content: string | null): StaticImportScanResult {
  if (!content || (!content.includes("import") && !content.includes("export"))) {
    return {
      localBindings: NO_IMPORT_BINDINGS,
      importedExports: NO_IMPORTED_EXPORTS,
      readsFarmRequest: false,
    };
  }
  return memoizeInFarmSourceSnapshot("import-scan", content, () => scanStaticImportInfo(content));
}

/** @internal The local names `content` imports from each specifier. */
export function getStaticImportBindings(
  content: string | null,
): ReadonlyMap<string, readonly string[]> {
  return getStaticImportScan(content).localBindings;
}

function getStaticImportedExports(
  content: string | null,
): ReadonlyMap<string, ReadonlySet<string> | null> {
  return getStaticImportScan(content).importedExports;
}

/** Returns whether it re-exports a function of Farm.js that needs the request. */
function noteReexportedExports(
  tokens: readonly ModuleSourceToken[],
  index: number,
  importedExports: Map<string, Set<string> | null>,
): boolean {
  let cursor = index + 1;
  if (tokens[cursor]?.value === "type") return false;
  let names: string[] | null;
  if (tokens[cursor]?.value === "*") {
    // `export * from "s"` and `export * as ns from "s"`.
    cursor++;
    if (tokens[cursor]?.value === "as") cursor += 2;
    names = null;
  } else if (tokens[cursor]?.value === "{") {
    names = [];
    let entry: ModuleSourceToken[] = [];
    for (cursor++; cursor < tokens.length; cursor++) {
      const value = tokens[cursor].value;
      if (value === "," || value === "}") {
        // `type X` re-exports only a type; a lone `type` is a value named "type".
        const typeOnly = entry[0]?.value === "type" && entry.length > 1;
        const source = entry[0];
        if (!typeOnly && source && (source.kind === "identifier" || source.kind === "string")) {
          names.push(source.value);
        }
        entry = [];
        if (value === "}") break;
        continue;
      }
      entry.push(tokens[cursor]);
    }
    cursor++;
  } else {
    return false;
  }
  if (tokens[cursor]?.value !== "from" || tokens[cursor + 1]?.kind !== "string") return false;
  const specifier = tokens[cursor + 1].value;
  const readsFarmRequest = names?.some((name) => isFarmRequestRead(specifier, name)) ?? false;
  const current = importedExports.get(specifier);
  if (current === null) return readsFarmRequest;
  if (names === null) {
    importedExports.set(specifier, null);
    return false;
  }
  if (names.length === 0) return false;
  const set = current ?? new Set<string>();
  for (const name of names) set.add(name);
  importedExports.set(specifier, set);
  return readsFarmRequest;
}

function scanStaticImportInfo(content: string): StaticImportScanResult {
  const bindings = new Map<string, string[]>();
  const importedExports = new Map<string, Set<string> | null>();
  const tokens = tokenizeModuleSource(content);
  let readsFarmRequest = false;
  let braceDepth = 0;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.value === "{") {
      braceDepth++;
      continue;
    }
    if (token.value === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (
      token.kind === "identifier" &&
      token.value === "import" &&
      tokens[index - 1]?.value !== "." &&
      tokens[index + 1]?.value === "(" &&
      tokens[index + 2]?.kind === "string"
    ) {
      importedExports.set(tokens[index + 2].value, null);
      continue;
    }
    if (braceDepth !== 0) continue;
    if (token.value === "export" && tokens[index - 1]?.value !== ".") {
      // `export { X as Y } from "s"` and `export * from "s"` use "s" too: the module's own
      // importers reach X through it, so the package inspection must follow X (or all of "s").
      if (noteReexportedExports(tokens, index, importedExports)) readsFarmRequest = true;
      continue;
    }
    if (token.value !== "import" || tokens[index - 1]?.value === ".") continue;
    const first = tokens[index + 1];
    if (!first || first.value === "type" || first.value === "(") {
      continue;
    }
    if (first.kind === "string") {
      importedExports.set(first.value, null);
      continue;
    }

    let fromIndex = -1;
    for (let cursor = index + 1; cursor < tokens.length; cursor++) {
      if (tokens[cursor].value === ";") break;
      if (tokens[cursor].value === "from" && tokens[cursor + 1]?.kind === "string") {
        fromIndex = cursor;
        break;
      }
    }
    if (fromIndex === -1) continue;
    const specifier = tokens[fromIndex + 1].value;
    const clause = tokens.slice(index + 1, fromIndex);
    const localNames: string[] = [];
    let exportSet = importedExports.get(specifier);
    const ensureExportSet = () => {
      if (exportSet === null) return null;
      if (!exportSet) {
        exportSet = new Set<string>();
        importedExports.set(specifier, exportSet);
      }
      return exportSet;
    };

    if (clause[0]?.kind === "identifier" && clause[0].value !== "type") {
      localNames.push(clause[0].value);
      ensureExportSet()?.add("default");
    }
    const namespaceAs = clause.findIndex(
      (clauseToken, clauseIndex) =>
        clauseToken.value === "*" && clause[clauseIndex + 1]?.value === "as",
    );
    if (namespaceAs !== -1 && clause[namespaceAs + 2]?.kind === "identifier") {
      const namespace = clause[namespaceAs + 2].value;
      localNames.push(namespace);
      importedExports.set(specifier, null);
      exportSet = null;
      // `import * as farm from "@farm.js/core"` reads the request through `farm.cookies()`.
      readsFarmRequest ||= tokens.some(
        (used, at) =>
          used.value === namespace &&
          tokens[at + 1]?.value === "." &&
          isFarmRequestRead(specifier, tokens[at + 2]?.value ?? ""),
      );
    }

    const openingBrace = clause.findIndex((clauseToken) => clauseToken.value === "{");
    const closingBrace = clause.findIndex(
      (clauseToken, clauseIndex) => clauseIndex > openingBrace && clauseToken.value === "}",
    );
    if (openingBrace !== -1 && closingBrace !== -1) {
      let entryStart = openingBrace + 1;
      for (let cursor = entryStart; cursor <= closingBrace; cursor++) {
        if (cursor !== closingBrace && clause[cursor]?.value !== ",") continue;
        const clauseEntry = clause.slice(entryStart, cursor);
        const entry = clauseEntry.filter((clauseToken) => clauseToken.value !== "type");
        const asIndex = entry.findIndex((clauseToken) => clauseToken.value === "as");
        const local = asIndex === -1 ? entry[0] : entry[asIndex + 1];
        if (local?.kind === "identifier") localNames.push(local.value);
        const exported = entry[0];
        if (exported && (exported.kind === "identifier" || exported.kind === "string")) {
          ensureExportSet()?.add(exported.value);
          // `type X` imports only a type.
          const isValue = entry.length === clauseEntry.length;
          if (isValue && isFarmRequestRead(specifier, exported.value)) readsFarmRequest = true;
        } else if (entry.length > 0) {
          importedExports.set(specifier, null);
          exportSet = null;
        }
        entryStart = cursor + 1;
      }
    }

    bindings.set(
      specifier,
      Array.from(new Set([...(bindings.get(specifier) ?? []), ...localNames])),
    );
  }

  return { localBindings: bindings, importedExports, readsFarmRequest };
}

/**
 * Elements whose content model the HTML parser enforces. A boundary marker
 * emitted inside one of these is relocated or ignored before any script runs:
 * in a table the marker and its row are foster-parented out of the table, in a
 * select the options stop being direct children and the control renders empty,
 * and inside svg the marker is created in the SVG namespace as an unknown
 * element whose children never render. RFC 0001 requires these to take the
 * route-wide fallback.
 */
const PARSER_SENSITIVE_JSX_CONTAINERS = new Set([
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "select",
  "optgroup",
  "svg",
]);

/** Elements inside a parser-sensitive container whose content is ordinary flow content again. */
const PARSER_FLOW_CONTENT_ELEMENTS = new Set(["td", "th", "caption", "foreignObject"]);

const PARSER_SENSITIVE_FLOW_HINTS: Record<string, string> = {
  table: ", or render it inside a <td>, <th> or <caption>",
  thead: ", or render it inside a <td> or <th>",
  tbody: ", or render it inside a <td> or <th>",
  tfoot: ", or render it inside a <td> or <th>",
  tr: ", or render it inside a <td> or <th>",
  svg: ", or render it inside a <foreignObject>",
};

/**
 * Names a parser-sensitive element that encloses a use of one of the bindings,
 * or undefined when every use is in ordinary flow content.
 *
 * Ambiguity resolves toward reporting a container: the caller turns a hit into
 * the complete route-wide fallback, which is always correct, while a miss would
 * leave the silent DOM corruption in place.
 */
function findParserSensitiveJsxContainer(
  content: string | null,
  localBindings: readonly string[],
): string | undefined {
  if (!content || localBindings.length === 0) return undefined;
  const names = new Set(localBindings);
  const tokens = tokenizeModuleSource(content);
  // Open parser-sensitive containers and the flow-content cells inside them, innermost last.
  const open: string[] = [];

  const isSelfClosing = (openingIndex: number): boolean => {
    for (let index = openingIndex; index < tokens.length; index++) {
      if (tokens[index].value === ">") return tokens[index - 1]?.value === "/";
    }
    return false;
  };

  for (let index = 0; index < tokens.length - 1; index++) {
    if (tokens[index].value !== "<") continue;

    if (tokens[index + 1].value === "/") {
      const closing = tokens[index + 2];
      const at = closing?.kind === "identifier" ? open.lastIndexOf(closing.value) : -1;
      if (at !== -1) open.length = at;
      continue;
    }

    // A tag name is an identifier; `ComponentProps<"table">` names one as a string.
    if (tokens[index + 1].kind !== "identifier") continue;
    const tag = tokens[index + 1].value;
    if (names.has(tag)) {
      // The outermost container since the innermost cell is the one the author restructures.
      let container: string | undefined;
      for (let depth = open.length - 1; depth >= 0; depth--) {
        if (PARSER_FLOW_CONTENT_ELEMENTS.has(open[depth])) break;
        container = open[depth];
      }
      if (container) return container;
      continue;
    }
    if (
      (PARSER_SENSITIVE_JSX_CONTAINERS.has(tag) ||
        (open.length > 0 && PARSER_FLOW_CONTENT_ELEMENTS.has(tag))) &&
      !isSelfClosing(index)
    ) {
      open.push(tag);
    }
  }

  return undefined;
}

function countStaticJsxUses(content: string | null, localBindings: readonly string[]): number {
  if (!content || localBindings.length === 0) return 0;
  const names = new Set(localBindings);
  const tokens = tokenizeModuleSource(content);
  let count = 0;
  for (let index = 0; index < tokens.length - 1; index++) {
    if (tokens[index].value === "<" && names.has(tokens[index + 1].value)) count++;
  }
  return count;
}

function findMatchingToken(
  tokens: readonly ModuleSourceToken[],
  openingIndex: number,
  opening: string,
  closing: string,
): number {
  let depth = 0;
  for (let index = openingIndex; index < tokens.length; index++) {
    if (tokens[index].value === opening) depth++;
    if (tokens[index].value !== closing) continue;
    depth--;
    if (depth === 0) return index;
  }
  return tokens.length - 1;
}

function containsClientJsx(
  tokens: readonly ModuleSourceToken[],
  start: number,
  end: number,
  clientBindings: Set<string>,
): boolean {
  for (let index = start; index < end; index++) {
    if (tokens[index].value === "<" && clientBindings.has(tokens[index + 1]?.value)) return true;
  }
  return false;
}

function findStatementEnd(tokens: readonly ModuleSourceToken[], start: number): number {
  let parentheses = 0;
  let brackets = 0;
  let braces = 0;
  const statementStarters = new Set([
    "class",
    "const",
    "export",
    "function",
    "import",
    "let",
    "var",
  ]);
  for (let index = start; index < tokens.length; index++) {
    const value = tokens[index].value;
    if (
      index > start &&
      parentheses === 0 &&
      brackets === 0 &&
      braces === 0 &&
      tokens[index].line > tokens[index - 1].line &&
      statementStarters.has(value)
    ) {
      return index;
    }
    if (value === ";" && parentheses === 0 && brackets === 0 && braces === 0) return index;
    if (value === "(") parentheses++;
    if (value === ")") parentheses--;
    if (value === "[") brackets++;
    if (value === "]") brackets--;
    if (value === "{") braces++;
    if (value === "}") braces--;
  }
  return tokens.length;
}

function getClientRenderingHelpers(
  tokens: readonly ModuleSourceToken[],
  clientBindings: Set<string>,
): Set<string> {
  const helperBodies = new Map<string, [start: number, end: number]>();
  for (let index = 0; index < tokens.length; index++) {
    let helperName: string | undefined;
    let bodyStart = -1;
    let bodyEnd = -1;

    if (tokens[index].value === "function" && tokens[index + 1]?.kind === "identifier") {
      helperName = tokens[index + 1].value;
      const parametersStart = tokens.findIndex(
        (token, tokenIndex) => tokenIndex > index + 1 && token.value === "(",
      );
      const parametersEnd =
        parametersStart === -1 ? index + 1 : findMatchingToken(tokens, parametersStart, "(", ")");
      bodyStart = tokens.findIndex(
        (token, tokenIndex) => tokenIndex > parametersEnd && token.value === "{",
      );
      if (bodyStart !== -1) bodyEnd = findMatchingToken(tokens, bodyStart, "{", "}");
    } else if (
      (tokens[index].value === "const" ||
        tokens[index].value === "let" ||
        tokens[index].value === "var") &&
      tokens[index + 1]?.kind === "identifier"
    ) {
      helperName = tokens[index + 1].value;
      let assignmentIndex = -1;
      let arrowIndex = -1;
      for (let cursor = index + 2; cursor < tokens.length; cursor++) {
        if (tokens[cursor].value === ";") break;
        if (assignmentIndex === -1 && tokens[cursor].value === "=") assignmentIndex = cursor;
        if (tokens[cursor].value === "=" && tokens[cursor + 1]?.value === ">") {
          arrowIndex = cursor;
          break;
        }
      }
      if (arrowIndex !== -1) {
        bodyStart = arrowIndex + 2;
        bodyEnd =
          tokens[bodyStart]?.value === "{"
            ? findMatchingToken(tokens, bodyStart, "{", "}")
            : findStatementEnd(tokens, bodyStart);
      } else if (assignmentIndex !== -1) {
        bodyStart = assignmentIndex + 1;
        bodyEnd = findStatementEnd(tokens, bodyStart);
      }
    }

    if (helperName && bodyStart !== -1 && bodyEnd !== -1) {
      helperBodies.set(helperName, [bodyStart, bodyEnd]);
    }
  }

  const helpers = new Set<string>();
  let addedHelper = true;
  while (addedHelper) {
    addedHelper = false;
    for (const [helperName, [bodyStart, bodyEnd]] of helperBodies) {
      if (helpers.has(helperName)) continue;
      const rendersClientBoundary =
        containsClientJsx(tokens, bodyStart, bodyEnd, clientBindings) ||
        tokens.slice(bodyStart, bodyEnd).some((token) => helpers.has(token.value));
      if (!rendersClientBoundary) continue;
      helpers.add(helperName);
      addedHelper = true;
    }
  }
  return helpers;
}

/**
 * True when a boundary is handed a React element, as JSX children or as an
 * element-valued prop.
 *
 * An element crosses as a server tree, which costs the page extra code. A synchronous owner has a
 * cheaper way: it hydrates as a whole. String and number children cross as they are and are
 * deliberately not flagged.
 */
function passesElementValuedProps(
  content: string | null,
  localBindings: readonly string[],
): boolean {
  if (!content || localBindings.length === 0) return false;
  const names = new Set(localBindings);
  const tokens = tokenizeModuleSource(content);

  for (let index = 0; index < tokens.length - 1; index++) {
    if (tokens[index].value !== "<" || !names.has(tokens[index + 1].value)) continue;
    const name = tokens[index + 1].value;

    // Walk the opening tag, watching for an element inside an attribute
    // expression such as icon={<Icon />}.
    let cursor = index + 2;
    let braceDepth = 0;
    let selfClosing = false;
    for (; cursor < tokens.length; cursor++) {
      const value = tokens[cursor].value;
      if (value === "{") braceDepth++;
      else if (value === "}") braceDepth--;
      else if (value === "<" && braceDepth > 0) return true;
      else if (value === ">" && braceDepth === 0) {
        selfClosing = tokens[cursor - 1]?.value === "/";
        break;
      }
    }
    if (selfClosing || cursor >= tokens.length) continue;

    // The first tag after the opening one decides it: the boundary's own
    // closing tag means no element children, anything else is an element child.
    for (let child = cursor + 1; child < tokens.length; child++) {
      if (tokens[child].value !== "<") continue;
      const closesBoundary = tokens[child + 1]?.value === "/" && tokens[child + 2]?.value === name;
      if (!closesBoundary) return true;
      break;
    }
  }

  return false;
}

/** Whether every element of these bindings closes itself and takes no element-valued prop. */
function rendersOnlyLeafElements(
  content: string | null,
  localBindings: readonly string[],
): boolean {
  if (!content) return false;
  const names = new Set(localBindings);
  const tokens = tokenizeModuleSource(content);
  for (let index = 0; index < tokens.length - 1; index++) {
    if (tokens[index].value !== "<" || !names.has(tokens[index + 1].value)) continue;
    let braceDepth = 0;
    let cursor = index + 2;
    for (; cursor < tokens.length; cursor++) {
      const value = tokens[cursor].value;
      if (value === "{") braceDepth++;
      else if (value === "}") braceDepth--;
      else if (value === "<" && braceDepth > 0) return false;
      else if (value === ">" && braceDepth === 0) break;
    }
    if (cursor >= tokens.length || tokens[cursor - 1]?.value !== "/") return false;
  }
  return true;
}

function hasDynamicJsxCardinality(
  content: string | null,
  localBindings: readonly string[],
): boolean {
  if (!content || localBindings.length === 0) return false;
  const clientBindings = new Set(localBindings);
  const tokens = tokenizeModuleSource(content);
  const renderingHelpers = getClientRenderingHelpers(tokens, clientBindings);
  const containsDynamicRenderer = (start: number, end: number) =>
    containsClientJsx(tokens, start, end, clientBindings) ||
    tokens.slice(start, end).some((token) => renderingHelpers.has(token.value));

  for (let index = 0; index < tokens.length; index++) {
    let callStart = -1;
    if (
      tokens[index].value === "." &&
      (tokens[index + 1]?.value === "map" || tokens[index + 1]?.value === "flatMap") &&
      tokens[index + 2]?.value === "("
    ) {
      callStart = index + 2;
    } else if (
      tokens[index].value === "Array" &&
      tokens[index + 1]?.value === "." &&
      tokens[index + 2]?.value === "from" &&
      tokens[index + 3]?.value === "("
    ) {
      callStart = index + 3;
    }
    if (callStart !== -1) {
      const callEnd = findMatchingToken(tokens, callStart, "(", ")");
      if (containsDynamicRenderer(callStart + 1, callEnd)) return true;
      index = callEnd;
      continue;
    }

    if (
      (tokens[index].value === "for" || tokens[index].value === "while") &&
      tokens[index + 1]?.value === "("
    ) {
      const conditionEnd = findMatchingToken(tokens, index + 1, "(", ")");
      const bodyStart = conditionEnd + 1;
      const bodyEnd =
        tokens[bodyStart]?.value === "{"
          ? findMatchingToken(tokens, bodyStart, "{", "}")
          : tokens.findIndex((token, tokenIndex) => tokenIndex > bodyStart && token.value === ";");
      if (containsDynamicRenderer(bodyStart, bodyEnd === -1 ? tokens.length : bodyEnd)) return true;
    }
  }

  return false;
}

interface IsolatedBoundarySubtreeResult {
  estimatedBoundaryCount: number;
  boundaries: readonly IsolatedClientBoundaryReference[];
  staticPackages: readonly string[];
  costGuardExceeded: boolean;
  fallbackReason?: string;
  fallbackHint?: string;
  /** Its exports that put an island where another module uses them, with `islandContainers`. */
  exposed: FarmExposedIslands;
  hitCycle: boolean;
}

const EMPTY_ISOLATED_BOUNDARIES: readonly IsolatedClientBoundaryReference[] = [];
const EMPTY_STATIC_PACKAGES: readonly string[] = [];
const CYCLE_SUBTREE_RESULT: IsolatedBoundarySubtreeResult = {
  estimatedBoundaryCount: 0,
  boundaries: EMPTY_ISOLATED_BOUNDARIES,
  staticPackages: EMPTY_STATIC_PACKAGES,
  costGuardExceeded: false,
  exposed: NO_EXPOSED_ISLANDS,
  hitCycle: true,
};

function collectIsolatedClientBoundaries(
  ownerPath: string,
  root: string | undefined,
  options: {
    /** Accept boundaries rendered a data-dependent number of times. */
    allowDynamicCardinality?: boolean;
    /**
     * Accept boundaries that receive React elements (`children` or element props), which cross as a
     * server tree. Only for async owners: any other hydrates as a whole instead.
     */
    allowElementProps?: boolean;
    /**
     * Render package client components as static server HTML instead of rejecting the owner.
     * Only for owners with no route-wide fallback, where rejecting leaves everything static.
     */
    staticPackageBoundaries?: boolean;
    /**
     * Render a package client component as static server HTML when every element of it closes
     * itself and takes no element props, such as an icon. Islands mode's layouts: one that wraps
     * content (a provider) is still rejected, since its client children would lose its context.
     */
    staticPackageLeaves?: boolean;
    /**
     * Islands mode: a package client component becomes an island through its client reference
     * (`islands-package-references.ts`), as in React Server Components. Wins over the static options.
     */
    packageReferences?: boolean;
    /**
     * Accept boundaries in a position that cannot hold `<f-island>`, such as a row in a table: the
     * element around them becomes the island (`islands-containers.ts`). Only for async owners, as
     * `allowElementProps`.
     */
    islandContainers?: boolean;
  } = {},
): {
  boundaries: IsolatedClientBoundaryReference[];
  estimatedBoundaryCount: number;
  staticPackages: string[];
  exposed: FarmExposedIslands;
  costGuardExceeded?: boolean;
  fallbackReason?: string;
  /** How to restructure the code so the boundary can be isolated. */
  fallbackHint?: string;
} {
  const projectRoot = root ? farmSourceSnapshotPathKey(root) : undefined;
  const snapshotActive = hasActiveFarmSourceSnapshot();
  const optionsBits =
    (options.allowDynamicCardinality ? 1 : 0) |
    (options.allowElementProps ? 2 : 0) |
    (options.staticPackageBoundaries ? 4 : 0) |
    (options.staticPackageLeaves ? 8 : 0) |
    (options.packageReferences ? 16 : 0) |
    (options.islandContainers ? 32 : 0);
  const scopeKey = snapshotActive ? `isolated-boundaries:${optionsBits}:${projectRoot ?? ""}` : "";
  const localSubtrees = new Map<string, IsolatedBoundarySubtreeResult>();
  const visiting = new Set<string>();

  const computeSubtree = (moduleSourcePath: string): IsolatedBoundarySubtreeResult => {
    visiting.add(moduleSourcePath);
    try {
      const content = readModuleCode(moduleSourcePath);
      const parsed = parseImportedModuleMetadata(content);

      if (parsed.isClientComponent) {
        if (!isIsolatableClientBoundarySource(content)) {
          return {
            estimatedBoundaryCount: 0,
            boundaries: EMPTY_ISOLATED_BOUNDARIES,
            staticPackages: EMPTY_STATIC_PACKAGES,
            costGuardExceeded: false,
            fallbackReason: `client boundary ${moduleSourcePath} uses an unsupported export shape`,
            fallbackHint:
              "Export each component by name (`export function Name`, `export { Name }`, or `export default`) instead of `export *`",
            exposed: true,
            hitCycle: false,
          };
        }
        return {
          estimatedBoundaryCount: 1,
          boundaries: [
            {
              modulePath: moduleSourcePath,
              islandStrategy: parsed.islandStrategy ?? "load",
            },
          ],
          staticPackages: EMPTY_STATIC_PACKAGES,
          costGuardExceeded: false,
          exposed: true,
          hitCycle: false,
        };
      }

      if (parsed.hasHydrateExport) {
        return {
          estimatedBoundaryCount: 0,
          boundaries: EMPTY_ISOLATED_BOUNDARIES,
          staticPackages: EMPTY_STATIC_PACKAGES,
          costGuardExceeded: false,
          fallbackReason: `imported module ${moduleSourcePath} explicitly exports hydrate = true`,
          fallbackHint: "Islands mode never hydrates a whole page; remove `hydrate = true`",
          exposed: true,
          hitCycle: false,
        };
      }

      const boundaries = new Map<string, IsolatedClientBoundaryReference>();
      const staticPackages = new Set<string>();
      let hitCycle = false;
      let exposed: FarmExposedIslands = NO_EXPOSED_ISLANDS;
      let estimatedBoundaryCount = 0;

      const fail = (
        fallbackReason: string,
        fallbackHint?: string,
        costGuardExceeded = false,
      ): IsolatedBoundarySubtreeResult => ({
        estimatedBoundaryCount: 0,
        boundaries:
          boundaries.size > 0 ? Array.from(boundaries.values()) : EMPTY_ISOLATED_BOUNDARIES,
        staticPackages:
          staticPackages.size > 0 ? Array.from(staticPackages) : EMPTY_STATIC_PACKAGES,
        costGuardExceeded,
        fallbackReason,
        fallbackHint,
        exposed: true,
        hitCycle,
      });

      const mergeChild = (
        child: IsolatedBoundarySubtreeResult,
      ): IsolatedBoundarySubtreeResult | null => {
        if (child.hitCycle) hitCycle = true;
        if (child.fallbackReason) {
          return fail(child.fallbackReason, child.fallbackHint, child.costGuardExceeded);
        }
        for (let i = 0; i < child.boundaries.length; i++) {
          const boundary = child.boundaries[i]!;
          if (!boundaries.has(boundary.modulePath)) {
            boundaries.set(boundary.modulePath, boundary);
          }
        }
        for (let i = 0; i < child.staticPackages.length; i++) {
          staticPackages.add(child.staticPackages[i]!);
        }
        return null;
      };

      const staticSpecifiers = getImportSpecifiers(content);
      // A content collection loads its MDX pages with `import()`. Their client components render
      // on the page that loads them, as the components of an MDX module it imports do.
      if (content && content.includes("import") && content.includes("(")) {
        const seenSpecifiers = new Set(staticSpecifiers);
        for (const specifier of getImportSpecifiers(content, { dynamic: true })) {
          if (seenSpecifiers.has(specifier)) continue;
          const imported = resolveImportedModule(moduleSourcePath, specifier, root);
          if (!imported.local || !imported.path || !MARKDOWN_MODULE.test(imported.path)) continue;
          const child = visit(imported.path);
          const failure = mergeChild(child);
          if (failure) return failure;
          estimatedBoundaryCount += child.estimatedBoundaryCount;
        }
      }

      let staticImportScan: StaticImportScanResult | undefined;
      const getStaticImports = () => (staticImportScan ??= getStaticImportScan(content));
      const getImportedBindings = () => getStaticImports().localBindings;
      let childrenPlaceResolver: ResolveFarmChildrenPlace | undefined;
      const getChildrenPlaceResolver = () =>
        (childrenPlaceResolver ??= createFarmChildrenPlaceResolver(moduleSourcePath, root));

      for (const specifier of staticSpecifiers) {
        const imported = resolveImportedModule(moduleSourcePath, specifier, root);
        const importedPath = imported.path;
        if (!importedPath) continue;
        let importedBoundaryCount: number;
        let importedExposed: FarmExposedIslands = true;
        const workspaceEntry =
          !imported.local && options.packageReferences
            ? farmWorkspaceServerEntry(importedPath)
            : null;
        if (imported.local) {
          const child = visit(importedPath);
          const failure = mergeChild(child);
          if (failure) return failure;
          importedBoundaryCount = child.estimatedBoundaryCount;
          importedExposed = child.exposed;
        } else if (workspaceEntry) {
          // A workspace package's server code is app code, as the bundler compiles it: its
          // client components, and those of its own dependencies, render as islands.
          const child = visit(workspaceEntry);
          const failure = mergeChild(child);
          if (failure) return failure;
          importedBoundaryCount = child.estimatedBoundaryCount;
          importedExposed = child.exposed;
        } else {
          // A package with a `react-server` build: only the names that build takes from a
          // "use client" module are client components (islands-react-server-exports.ts).
          const reactServerClientNames =
            options.packageReferences && projectRoot
              ? findFarmReactServerClientNames(content ?? "", moduleSourcePath, specifier)
              : null;
          if (reactServerClientNames) {
            importedBoundaryCount = 0;
            for (const exportName of reactServerClientNames) {
              const child = visit(
                ensureFarmPackageClientReference(
                  projectRoot!,
                  specifier,
                  exportName,
                  moduleSourcePath,
                ),
              );
              const failure = mergeChild(child);
              if (failure) return failure;
              importedBoundaryCount += child.estimatedBoundaryCount;
            }
            // The `"use client"` modules that build renders itself (react-tweet's video player).
            for (const clientFile of findFarmReactServerClientModules(
              content ?? "",
              moduleSourcePath,
              specifier,
            ) ?? []) {
              const reference = ensureFarmInternalClientReference(projectRoot!, clientFile);
              if (!reference) continue;
              const child = visit(reference);
              const failure = mergeChild(child);
              if (failure) return failure;
              importedBoundaryCount += child.estimatedBoundaryCount;
            }
          } else {
            const packageMetadata = inspectPackageClientBoundary(
              importedPath,
              root,
              undefined,
              getStaticImports().importedExports.get(specifier) ?? null,
            );
            if (!packageMetadata.shouldHydrate) continue;
            const references =
              options.packageReferences && projectRoot
                ? findFarmPackageClientImports(
                    content ?? "",
                    moduleSourcePath,
                    (candidate) => candidate === specifier,
                  )
                : [];
            if (references.length > 0) {
              // Each export renders through its client reference, a local client module, so the
              // checks below apply as they do to a local import.
              importedBoundaryCount = 0;
              for (const reference of references) {
                for (const exportName of farmPackageClientImportExports(reference)) {
                  const child = visit(
                    ensureFarmPackageClientReference(
                      projectRoot!,
                      specifier,
                      exportName,
                      moduleSourcePath,
                    ),
                  );
                  const failure = mergeChild(child);
                  if (failure) return failure;
                  importedBoundaryCount += child.estimatedBoundaryCount;
                }
              }
            } else if (
              options.staticPackageBoundaries ||
              (options.staticPackageLeaves &&
                rendersOnlyLeafElements(content, getImportedBindings().get(specifier) ?? []))
            ) {
              staticPackages.add(specifier);
              continue;
            } else {
              return fail(
                `package client boundary ${specifier} cannot yet be isolated`,
                `Render it from a local "use client" module (a providers.tsx that renders the ${specifier} component)`,
              );
            }
          }
        }
        if (importedBoundaryCount === 0) continue;
        const localBindings = getImportedBindings().get(specifier) ?? [];
        const staticUses = countStaticJsxUses(content, localBindings);
        const code = content ?? "";
        // Without a container as the island, the island must not stand inside one.
        let container: string | undefined;
        if (options.islandContainers && projectRoot !== undefined) {
          const exposedBindings = getFarmExposedIslandBindings(
            code,
            moduleSourcePath,
            specifier,
            importedExposed,
          );
          if (exposedBindings === null) {
            container = findParserSensitiveJsxContainer(content, localBindings);
          } else if (
            findFarmIslandContainers(
              code,
              moduleSourcePath,
              exposedBindings,
              getChildrenPlaceResolver(),
            )?.length
          ) {
            // The element around the component becomes the island (RFC 0006).
            const child = visit(ensureFarmIslandContainerReference(projectRoot));
            const failure = mergeChild(child);
            if (failure) return failure;
          }
          exposed = MARKDOWN_MODULE.test(moduleSourcePath)
            ? true
            : mergeFarmExposedIslands(
                exposed,
                getFarmExposedIslands(
                  code,
                  moduleSourcePath,
                  specifier,
                  importedExposed,
                  getChildrenPlaceResolver(),
                ),
              );
        } else {
          container = findParserSensitiveJsxContainer(content, localBindings);
        }
        if (staticUses > 0) {
          if (container) {
            return fail(
              `the client boundary imported from ${specifier} renders inside <${container}>, where the HTML parser relocates its hydration marker`,
              `Move "use client" up to a component that renders the whole <${container}>${PARSER_SENSITIVE_FLOW_HINTS[container] ?? ""}`,
            );
          }
          if (!options.allowElementProps && passesElementValuedProps(content, localBindings)) {
            return fail(
              `the client boundary imported from ${specifier} receives React elements, which cannot cross the boundary as serialized props`,
            );
          }
        }
        if (
          staticUses > 0 &&
          !options.allowDynamicCardinality &&
          hasDynamicJsxCardinality(content, localBindings)
        ) {
          return fail(
            `the client boundary count imported from ${specifier} is data-dependent`,
            undefined,
            true,
          );
        }
        estimatedBoundaryCount += importedBoundaryCount * Math.max(1, staticUses);
      }

      return {
        estimatedBoundaryCount,
        boundaries:
          boundaries.size > 0 ? Array.from(boundaries.values()) : EMPTY_ISOLATED_BOUNDARIES,
        staticPackages:
          staticPackages.size > 0 ? Array.from(staticPackages) : EMPTY_STATIC_PACKAGES,
        costGuardExceeded: false,
        exposed,
        hitCycle,
      };
    } finally {
      visiting.delete(moduleSourcePath);
    }
  };

  const visit = (moduleSourcePath: string): IsolatedBoundarySubtreeResult => {
    if (visiting.has(moduleSourcePath)) return CYCLE_SUBTREE_RESULT;
    const localCached = localSubtrees.get(moduleSourcePath);
    if (localCached !== undefined) return localCached;
    const result = snapshotActive
      ? memoizeInFarmSourceSnapshot(
          scopeKey,
          farmSourceSnapshotPathKey(moduleSourcePath),
          () => computeSubtree(moduleSourcePath),
          () => false,
          (value) => !value.hitCycle,
        )
      : computeSubtree(moduleSourcePath);
    if (!result.hitCycle) localSubtrees.set(moduleSourcePath, result);
    return result;
  };

  const rootResult = computeSubtree(ownerPath);
  return {
    boundaries: [...rootResult.boundaries],
    estimatedBoundaryCount: rootResult.estimatedBoundaryCount,
    staticPackages: [...rootResult.staticPackages],
    exposed: rootResult.exposed,
    costGuardExceeded: rootResult.costGuardExceeded,
    fallbackReason: rootResult.fallbackReason,
    fallbackHint: rootResult.fallbackHint,
  };
}

/** What `inspectClientModuleMetadata` notes of the server modules it reads. */
interface ServerModuleScan {
  /** One may declare an async component. */
  mentionsAsync: boolean;
  /** The owner exports `hydrate = true`. */
  ownerHydrates: boolean;
  /** One needs the request when it renders, such as for `cookies()`. */
  readsRequest: boolean;
}

const createServerModuleScan = (): ServerModuleScan => ({
  mentionsAsync: false,
  ownerHydrates: false,
  readsRequest: false,
});

function inspectClientModuleMetadata(
  resolvedPath: string | null,
  root: string | undefined,
  visited: Set<string>,
  inspectIslandExport: boolean,
  scan?: ServerModuleScan,
): ClientModuleMetadata {
  if (!resolvedPath || visited.has(resolvedPath)) {
    return {
      isClientComponent: false,
      shouldHydrate: false,
      islandStrategy: null,
    };
  }

  visited.add(resolvedPath);

  const content = readIfExists(resolvedPath);
  // An owner (the page or layout itself) that re-exports another module's default is that module.
  if (inspectIslandExport) {
    const target = resolveDefaultReexport(resolvedPath, content, root);
    if (target) return inspectClientModuleMetadata(target, root, visited, true, scan);
  }
  const parsed = parseClientModuleMetadata(content, inspectIslandExport, resolvedPath);
  if (parsed.isClientComponent) {
    return {
      isClientComponent: true,
      shouldHydrate: true,
      islandStrategy: parsed.islandStrategy ?? "load",
    };
  }
  if (scan) {
    if (inspectIslandExport) scan.ownerHydrates = parsed.hasHydrateExport;
    if (content && FARM_ASYNC_SOURCE.test(content)) scan.mentionsAsync = true;
    if (getStaticImportScan(content).readsFarmRequest) scan.readsRequest = true;
  }

  let importsClientBoundary = false;
  let importsAsyncOwner = false;
  let importedIslandStrategy: FarmIslandStrategy | null = null;
  const importedExportsBySpecifier = getStaticImportedExports(content);
  for (const specifier of getImportSpecifiers(content)) {
    const imported = resolveImportedModule(resolvedPath, specifier, root);
    const importedMetadata = imported.local
      ? inspectClientModuleMetadata(imported.path, root, visited, false, scan)
      : inspectPackageClientBoundary(
          imported.path,
          root,
          visited,
          importedExportsBySpecifier.get(specifier) ?? null,
        );
    if (importedMetadata.suppressedAsyncHydration) importsAsyncOwner = true;
    if (importedMetadata.isClientComponent || importedMetadata.shouldHydrate) {
      importsClientBoundary = true;
      if (importedIslandStrategy === null) {
        importedIslandStrategy = importedMetadata.islandStrategy;
      } else if (importedIslandStrategy !== importedMetadata.islandStrategy) {
        // One route-level React root cannot honor multiple schedules safely.
        // Fall back to eager hydration when its imported boundaries disagree.
        importedIslandStrategy = "load";
      }
    }
  }

  const shouldHydrate = parsed.hasHydrateExport || importsClientBoundary;

  // React cannot run an async component in a client root: hydrating the route
  // module would throw, blank the server-rendered HTML, and re-run the page's
  // data fetching in a loop. Keep async server pages server-only even when
  // they import client components.
  // An async server component it renders (one that renders client components) cannot run in a
  // client root either, so the module's client components hydrate as islands, as an async page's do.
  // Nor can a page or layout that needs the request, itself or in a server component it imports.
  const staysOnServer =
    hasAsyncDefaultExport(content) || (inspectIslandExport && scan?.readsRequest === true);
  if ((shouldHydrate && staysOnServer) || importsAsyncOwner) {
    return {
      isClientComponent: false,
      shouldHydrate: false,
      islandStrategy: null,
      suppressedAsyncHydration: true,
    };
  }

  return {
    isClientComponent: false,
    shouldHydrate,
    islandStrategy: shouldHydrate
      ? (parsed.islandStrategy ?? importedIslandStrategy ?? "load")
      : null,
  };
}

/**
 * Within a production build or a dev-server plan, reuse an earlier inspection of the same package
 * entry graph when it would read exactly what it read before: none of its files are visited yet, and every file where
 * it stopped because an earlier inspection had visited it is visited again.
 */
/**
 * The real path of a package entry that is a workspace package's server code (linked from outside
 * `node_modules`, as pnpm links one, without a `"use client"` directive), or null.
 */
function farmWorkspaceServerEntry(entry: string): string | null {
  const real = realpathOrSelf(entry);
  if (real.split(path.sep).includes("node_modules")) return null;
  if (parseImportedModuleMetadata(readIfExists(real)).isClientComponent) return null;
  return real;
}

function realpathOrSelf(file: string): string {
  // Every route module that imports a package resolves its entry's real path again. A path that
  // does not exist yet can appear later, so a miss holds for this plan only.
  const real = memoizeInFarmSourceSnapshot(
    "realpath",
    farmSourceSnapshotPathKey(file),
    () => {
      try {
        return fs.realpathSync(file);
      } catch {
        return null;
      }
    },
    (resolved) => resolved !== null,
  );
  return real ?? file;
}

const NODE_MODULES_SEGMENT = `${path.sep}node_modules${path.sep}`;

/**
 * @internal `<...>/node_modules/<name>` or `<...>/node_modules/@scope/<name>` for a file below
 * `start`.
 */
export function getInstalledPackageDirectory(file: string, start: number): string {
  let end = file.indexOf(path.sep, start);
  if (end !== -1 && file[start] === "@") end = file.indexOf(path.sep, end + 1);
  return end === -1 ? file : file.slice(0, end);
}

/**
 * `file` under its installed package's real directory when that stays inside `node_modules`, else
 * `file`. pnpm links one installed package into each workspace package that depends on it, so the
 * app and its UI package reach the same files by two paths; inspecting by one reads them once.
 */
function installedRealPath(file: string): string {
  const segment = file.lastIndexOf(NODE_MODULES_SEGMENT);
  if (segment === -1) return file;
  const directory = getInstalledPackageDirectory(file, segment + NODE_MODULES_SEGMENT.length);
  const real = realpathOrSelf(directory);
  // A linked workspace package keeps its link path: the cache stamps and persists only files read
  // through `node_modules`.
  if (real === directory || !real.includes(NODE_MODULES_SEGMENT)) return file;
  return real + file.slice(directory.length);
}

const NO_VISITED_FILES: ReadonlySet<string> = new Set();

/** The packages `content` re-exports from: `export * from "pkg"`, `export { a } from "pkg"`. */
function getBarePackageReexports(content: string | null): string[] {
  const specifiers = new Set(
    getImportSpecifiers(content, { reexportsOnly: true }).filter((specifier) =>
      bareSpecifierPackage(specifier),
    ),
  );
  // A binding imported from another package and exported by name is part of the entry's API too
  // (`import * as Dialog from "@radix-ui/react-dialog"; export { Dialog };`, radix-ui's entry). A
  // narrowed lookup follows it, so the whole entry must, or a cached whole-entry result would
  // decide the narrowed lookups that reach it differently.
  const barrel = getPackageBarrelExports(content);
  if (barrel.pure) {
    for (const targets of barrel.named.values()) {
      for (const target of targets) {
        if (bareSpecifierPackage(target.specifier)) specifiers.add(target.specifier);
      }
    }
  }
  return [...specifiers];
}

/**
 * The client-boundary facts of the package entry `resolvedPath`. `visited` holds the files the
 * caller's inspection already visited, and gains the ones this one reads; a caller that inspects
 * one package on its own passes none.
 */
interface PackageBarrelTarget {
  specifier: string;
  exportName: string | null;
}

type PackageBarrelExports =
  | { pure: false }
  | {
      pure: true;
      named: ReadonlyMap<string, readonly PackageBarrelTarget[]>;
      stars: readonly string[];
    };

function getPackageBarrelExports(content: string | null): PackageBarrelExports {
  if (!content || !content.includes("export") || !content.includes("from")) {
    return { pure: false };
  }
  return memoizeInFarmSourceSnapshot("package-barrel", content, () =>
    scanPackageBarrelExports(content),
  );
}

function scanPackageBarrelExports(content: string): PackageBarrelExports {
  const tokens = tokenizeModuleSource(content);
  const named = new Map<string, PackageBarrelTarget[]>();
  const stars = new Set<string>();
  // `import * as icons from "./icons"; export { icons };` re-exports what `export * as icons from
  // "./icons"` does (lucide-react's entry): the bindings imports declare, by local name (null for a
  // module the narrowed inspection skips, such as `node:fs`), and the names export lists give them.
  const imported = new Map<string, PackageBarrelTarget | null>();
  const localExports: Array<[local: string, exported: string]> = [];
  let index = 0;

  while (index < tokens.length && tokens[index].kind === "string") {
    index++;
    if (tokens[index]?.value === ";") index++;
  }

  while (index < tokens.length) {
    if (tokens[index].value === ";") {
      index++;
      continue;
    }
    const keyword = tokens[index];
    if (
      keyword.kind !== "identifier" ||
      (keyword.value !== "export" && keyword.value !== "import")
    ) {
      return { pure: false };
    }
    let statementEnd = index + 1;
    let fromIndex = -1;
    let depth = 0;
    while (statementEnd < tokens.length) {
      const token = tokens[statementEnd];
      if (token.value === "{") depth++;
      else if (token.value === "}") {
        if (depth === 0) return { pure: false };
        depth--;
      } else if (depth === 0) {
        if (token.value === "from" && tokens[statementEnd + 1]?.kind === "string") {
          fromIndex = statementEnd;
          statementEnd += 2;
          if (tokens[statementEnd]?.value === ";") statementEnd++;
          break;
        }
        if (token.value === ";") break;
        if (
          token.kind === "identifier" &&
          (token.value === "export" || token.value === "import") &&
          statementEnd > index + 1
        ) {
          break;
        }
      }
      statementEnd++;
    }
    if (fromIndex === -1) {
      // `export { icons };` names bindings of this module, which only its imports may declare. A
      // side-effect import (`import "./setup"`) runs code for every export, so it is not a barrel.
      const entries =
        keyword.value === "export"
          ? readBarrelSpecifierList(tokens.slice(index + 1, statementEnd))
          : null;
      if (!entries) return { pure: false };
      localExports.push(...entries);
      index = statementEnd;
      continue;
    }

    const targetSpecifier = tokens[fromIndex + 1].value;
    const clause = tokens.slice(index + 1, fromIndex);
    index = statementEnd;

    if (clause.length === 0) return { pure: false };
    if (clause[0]?.value === "type") {
      // Pure type re-export: contributes no runtime client boundary.
      continue;
    }
    if (keyword.value === "import") {
      const target =
        !targetSpecifier || targetSpecifier.startsWith("node:") || targetSpecifier.includes("?")
          ? null
          : targetSpecifier;
      if (!readBarrelImportBindings(clause, target, imported)) return { pure: false };
      continue;
    }
    if (clause[0]?.value === "*") {
      if (clause.length === 1) {
        if (
          targetSpecifier &&
          !targetSpecifier.startsWith("node:") &&
          !targetSpecifier.includes("?")
        ) {
          stars.add(targetSpecifier);
        }
        continue;
      }
      if (clause[1]?.value === "as" && clause[2]?.kind === "identifier" && clause.length === 3) {
        if (
          targetSpecifier &&
          !targetSpecifier.startsWith("node:") &&
          !targetSpecifier.includes("?")
        ) {
          const list = named.get(clause[2].value) ?? [];
          list.push({ specifier: targetSpecifier, exportName: null });
          named.set(clause[2].value, list);
        }
        continue;
      }
      return { pure: false };
    }
    const entries = readBarrelSpecifierList(clause);
    if (!entries) return { pure: false };
    if (!targetSpecifier || targetSpecifier.startsWith("node:") || targetSpecifier.includes("?")) {
      continue;
    }
    for (const [source, exported] of entries) {
      const list = named.get(exported) ?? [];
      list.push({ specifier: targetSpecifier, exportName: source });
      named.set(exported, list);
    }
  }

  for (const [local, exported] of localExports) {
    if (!imported.has(local)) return { pure: false };
    const target = imported.get(local);
    if (!target) continue;
    const list = named.get(exported) ?? [];
    list.push(target);
    named.set(exported, list);
  }

  return { pure: true, named, stars: Array.from(stars) };
}

/**
 * The `[name, alias]` pairs of a braced specifier list (`{ a, b as c, type T }`), or null when the
 * tokens are not one. In an export list the alias is the exported name; in an import list it is
 * the local binding.
 */
function readBarrelSpecifierList(
  clause: readonly ModuleSourceToken[],
): Array<[name: string, alias: string]> | null {
  if (clause[0]?.value !== "{" || clause[clause.length - 1]?.value !== "}") return null;
  const entries: Array<[string, string]> = [];
  let entryStart = 1;
  const closing = clause.length - 1;
  for (let cursor = 1; cursor <= closing; cursor++) {
    if (cursor !== closing && clause[cursor]?.value !== ",") continue;
    const entry = clause.slice(entryStart, cursor).filter((token) => token.value !== "type");
    entryStart = cursor + 1;
    if (entry.length === 0) continue;
    const asIndex = entry.findIndex((token) => token.value === "as");
    const sourceToken = entry[0];
    const aliasToken = asIndex === -1 ? entry[0] : entry[asIndex + 1];
    if (
      !sourceToken ||
      !aliasToken ||
      (sourceToken.kind !== "identifier" && sourceToken.kind !== "string") ||
      (aliasToken.kind !== "identifier" && aliasToken.kind !== "string")
    ) {
      return null;
    }
    entries.push([sourceToken.value, aliasToken.value]);
  }
  return entries;
}

/**
 * Records the bindings an import clause declares (`D`, `* as ns`, `{ a as b }`, or a default with
 * either), each as the export of `specifier` it binds. Returns false for any other clause.
 */
function readBarrelImportBindings(
  clause: readonly ModuleSourceToken[],
  specifier: string | null,
  imported: Map<string, PackageBarrelTarget | null>,
): boolean {
  const bind = (local: string, exportName: string | null) =>
    imported.set(local, specifier === null ? null : { specifier, exportName });
  let rest = clause;
  if (rest[0]?.kind === "identifier") {
    bind(rest[0].value, "default");
    if (rest.length === 1) return true;
    if (rest[1]?.value !== ",") return false;
    rest = rest.slice(2);
  }
  if (rest[0]?.value === "*") {
    if (rest.length !== 3 || rest[1]?.value !== "as" || rest[2]?.kind !== "identifier") {
      return false;
    }
    bind(rest[2].value, null);
    return true;
  }
  const entries = readBarrelSpecifierList(rest);
  if (!entries) return false;
  for (const [source, local] of entries) bind(local, source);
  return true;
}

function resolveNarrowedPackageTargets(
  content: string | null,
  importedExports: ReadonlySet<string>,
): Map<string, Set<string> | null> | null {
  if (importedExports.size === 0) return new Map();
  const barrel = getPackageBarrelExports(content);
  if (!barrel.pure) return null;

  const targets = new Map<string, Set<string> | null>();
  const addTarget = (specifier: string, exportName: string | null) => {
    const existing = targets.get(specifier);
    if (existing === null) return;
    if (exportName === null) {
      targets.set(specifier, null);
      return;
    }
    if (!existing) {
      targets.set(specifier, new Set([exportName]));
      return;
    }
    existing.add(exportName);
  };

  for (const name of importedExports) {
    const entries = barrel.named.get(name);
    if (entries) {
      for (const entry of entries) addTarget(entry.specifier, entry.exportName);
    }
    if (barrel.stars.length > 0) {
      for (const starSpecifier of barrel.stars) addTarget(starSpecifier, name);
    }
  }
  return targets;
}

function inspectPackageClientBoundary(
  importedPath: string | null,
  root: string | undefined,
  visited?: Set<string>,
  importedExports?: ReadonlySet<string> | null,
): ClientModuleMetadata {
  const resolvedPath = importedPath && installedRealPath(importedPath);
  const cache = getPackageClientBoundaryCache();
  const baseKey = resolvedPath ? `${root ?? ""}\0${resolvedPath}` : "";
  const exportNames =
    importedExports && importedExports.size > 0 ? Array.from(importedExports).sort() : null;
  const cacheKey = exportNames ? `${baseKey}\0${exportNames.join("\0")}` : baseKey;

  if (!cache || !resolvedPath) {
    return traversePackageClientBoundary(
      resolvedPath,
      root,
      new Set<string>(),
      undefined,
      importedExports,
    );
  }
  if (exportNames) {
    const fullNonHydrating = cache.find(baseKey, NO_VISITED_FILES);
    if (fullNonHydrating && !fullNonHydrating.result.shouldHydrate) {
      noteFarmSourceReads(fullNonHydrating.files);
      return { ...fullNonHydrating.result };
    }
  } else if (visited?.has(resolvedPath)) {
    return traversePackageClientBoundary(resolvedPath, root, visited);
  }
  const activeVisited = exportNames ? NO_VISITED_FILES : (visited ?? NO_VISITED_FILES);
  const cached = cache.find(cacheKey, activeVisited);
  if (cached) {
    if (!exportNames && visited) {
      for (const file of cached.files) visited.add(file);
    }
    // The inspection read them, so a traced result depends on them as on its own reads.
    noteFarmSourceReads(cached.files);
    return { ...cached.result };
  }
  const trace = new PackageInspectionTrace();
  const traversalVisited = exportNames ? new Set<string>() : (visited ?? new Set<string>());
  const result = traversePackageClientBoundary(
    resolvedPath,
    root,
    traversalVisited,
    trace,
    importedExports,
  );
  cache.add(cacheKey, trace.toEntry(result));
  return result;
}

function traversePackageClientBoundary(
  resolvedPath: string | null,
  root: string | undefined,
  visited: Set<string>,
  trace?: PackageInspectionTrace,
  importedExports?: ReadonlySet<string> | null,
): ClientModuleMetadata {
  // A file reached again for other exports than before (`{ A }` through one re-export, `{ B }`
  // through another) can lead to other client components, so a narrowed visit is keyed by the
  // exports it asked for. A visit of the whole file covers every narrowed one.
  const narrowedKey =
    resolvedPath && importedExports && importedExports.size > 0
      ? `${resolvedPath}\0${[...importedExports].sort().join("\0")}`
      : undefined;
  if (
    !resolvedPath ||
    visited.has(resolvedPath) ||
    (narrowedKey !== undefined && visited.has(narrowedKey))
  ) {
    if (resolvedPath) trace?.stop(resolvedPath);
    return {
      isClientComponent: false,
      shouldHydrate: false,
      islandStrategy: null,
    };
  }

  visited.add(narrowedKey ?? resolvedPath);
  trace?.visit(resolvedPath);
  const content = readIfExists(resolvedPath);
  const parsed = parseImportedModuleMetadata(content);
  let importsClientBoundary = false;
  let importedIslandStrategy: FarmIslandStrategy | null = null;

  if (parsed.isClientComponent || parsed.hasHydrateExport) {
    return {
      isClientComponent: parsed.isClientComponent,
      shouldHydrate: true,
      islandStrategy: parsed.islandStrategy ?? "load",
    };
  }

  const narrowedTargets =
    importedExports && importedExports.size > 0
      ? resolveNarrowedPackageTargets(content, importedExports)
      : null;

  let edges: Array<[string, string, ReadonlySet<string> | null]>;
  if (narrowedTargets !== null) {
    edges = [];
    for (const [specifier, childExports] of narrowedTargets) {
      const isBare = !specifier.startsWith(".") && !specifier.startsWith("/");
      edges.push([specifier, isBare ? realpathOrSelf(resolvedPath) : resolvedPath, childExports]);
    }
  } else {
    // Package entry points commonly re-export their React implementation from a
    // relative file. Follow only files inside that package entry graph: scanning
    // bare dependencies here would incorrectly turn server package APIs into
    // client boundaries because of unrelated transitive imports.
    // Re-exports of another package (`export * from "framer-motion/client"`) are part of this
    // entry's API, so they are followed too.
    const hasExportFrom = Boolean(
      content && content.includes("export") && content.includes("from"),
    );
    const reexports = hasExportFrom ? getBarePackageReexports(content) : [];
    const realPath = reexports.length > 0 ? realpathOrSelf(resolvedPath) : resolvedPath;
    const hasRelativeRef = Boolean(
      content &&
      (content.includes("./") ||
        content.includes("../") ||
        content.includes('"/') ||
        content.includes("'/")),
    );
    const followed = [
      ...(hasRelativeRef
        ? getImportSpecifiers(content).filter(
            (specifier) => specifier.startsWith(".") || specifier.startsWith("/"),
          )
        : []),
      ...reexports,
    ];
    edges = followed.map((specifier) => [
      specifier,
      reexports.includes(specifier) ? realPath : resolvedPath,
      null,
    ]);
  }

  for (const [specifier, basePath, childExports] of edges) {
    const targetPath = resolveImportedModuleSourcePath(basePath, specifier, root);
    const importedMetadata = traversePackageClientBoundary(
      targetPath,
      root,
      visited,
      trace,
      childExports,
    );
    if (!importedMetadata.shouldHydrate) continue;
    importsClientBoundary = true;
    if (importedIslandStrategy === null) {
      importedIslandStrategy = importedMetadata.islandStrategy;
    } else if (importedIslandStrategy !== importedMetadata.islandStrategy) {
      importedIslandStrategy = "load";
    }
  }

  return {
    isClientComponent: false,
    shouldHydrate: importsClientBoundary,
    islandStrategy: importsClientBoundary ? (importedIslandStrategy ?? "load") : null,
  };
}

function getImportSpecifiers(
  content: string | null,
  options: { reexportsOnly?: boolean; dynamic?: boolean } = {},
): string[] {
  if (!content) return [];
  if (
    options.reexportsOnly && !options.dynamic
      ? !content.includes("export") || !content.includes("from")
      : !content.includes("import") && !content.includes("export")
  ) {
    return [];
  }
  const specifiers = memoizeInFarmSourceSnapshot(
    `specifiers:${options.reexportsOnly === true}:${options.dynamic === true}`,
    content,
    () => scanImportSpecifiers(content, options),
  );
  // Callers may change the list they get.
  return [...specifiers];
}

function scanImportSpecifiers(
  content: string,
  { reexportsOnly = false, dynamic = false }: { reexportsOnly?: boolean; dynamic?: boolean },
): string[] {
  const tokens = tokenizeModuleSource(content);
  const matches = new Set<string>();
  let braceDepth = 0;

  for (let index = 0; index < tokens.length; index++) {
    const keyword = tokens[index];
    if (keyword.value === "{") {
      braceDepth++;
      continue;
    }
    if (keyword.value === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (
      dynamic &&
      keyword.kind === "identifier" &&
      keyword.value === "import" &&
      tokens[index - 1]?.value !== "." &&
      tokens[index + 1]?.value === "(" &&
      tokens[index + 2]?.kind === "string"
    ) {
      matches.add(tokens[index + 2].value);
      continue;
    }
    if (braceDepth !== 0) continue;
    if (
      keyword.kind !== "identifier" ||
      (keyword.value !== "import" && keyword.value !== "export")
    ) {
      continue;
    }
    if (reexportsOnly && keyword.value !== "export") continue;

    const previous = tokens[index - 1];
    if (previous?.value === ".") continue;

    const first = tokens[index + 1];
    if (!first || first.value === "type" || first.value === "(" || first.value === ".") {
      continue;
    }

    let specifier: string | undefined;
    if (keyword.value === "import" && first.kind === "string") {
      specifier = first.value;
    } else {
      if (keyword.value === "export" && first.value !== "{" && first.value !== "*") {
        continue;
      }

      let fromIndex = -1;
      for (let cursor = index + 1; cursor < tokens.length; cursor++) {
        const token = tokens[cursor];
        if (token.value === ";") break;
        if (token.value === "from" && tokens[cursor + 1]?.kind === "string") {
          fromIndex = cursor;
          break;
        }
      }
      if (fromIndex === -1 || isTypeOnlyNamedClause(tokens, index + 1, fromIndex)) {
        continue;
      }
      specifier = tokens[fromIndex + 1].value;
    }

    if (!specifier || specifier.startsWith("node:") || specifier.includes("?")) {
      continue;
    }
    matches.add(specifier);
  }

  return Array.from(matches);
}

function isTypeOnlyNamedClause(
  tokens: readonly ModuleSourceToken[],
  startIndex: number,
  endIndex: number,
): boolean {
  if (tokens[startIndex]?.value !== "{") return false;

  let closingBraceIndex = -1;
  for (let index = startIndex + 1; index < endIndex; index++) {
    if (tokens[index].value !== "}") continue;
    closingBraceIndex = index;
    break;
  }
  if (closingBraceIndex === -1) return false;

  let entryStartsAt = startIndex + 1;
  for (let index = entryStartsAt; index <= closingBraceIndex; index++) {
    if (index !== closingBraceIndex && tokens[index]?.value !== ",") continue;
    if (index > entryStartsAt && tokens[entryStartsAt]!.value !== "type") return false;
    entryStartsAt = index + 1;
  }
  return true;
}

/**
 * Resolve an import for hydration analysis. `local` is true for project source
 * (relative, root-absolute, or an app alias such as `@/components/x`), which is
 * inspected like any app module; false for an npm package, whose client
 * boundaries are inspected through its own entry graph.
 */
/** Resolves an import to its source file; `local` when it is the app's own code (or an alias). */
export function resolveImportedModule(
  importerPath: string,
  specifier: string,
  root?: string,
): { path: string | null; local: boolean } {
  const resolved = memoizeInFarmSourceSnapshot(
    "resolution",
    `${root ? farmSourceSnapshotPathKey(root) : ""}\0${farmSourceSnapshotPathKey(importerPath)}\0${specifier}`,
    () => resolveImportedModuleUncached(importerPath, specifier, root),
    // A file added later may resolve an import that does not resolve now.
    (result) => result.path !== null,
  );
  // Callers may change the result they get.
  return { ...resolved };
}

function resolveImportedModuleUncached(
  importerPath: string,
  specifier: string,
  root?: string,
): { path: string | null; local: boolean } {
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    return { path: resolveImportedModuleSourcePath(importerPath, specifier, root), local: true };
  }
  // A client reference for a package the app root does not resolve to the importer's copy.
  const resolveFrom = parseFarmResolveFrom(specifier, importerPath);
  if (resolveFrom) {
    return {
      path: resolvePackageModuleSourcePath(resolveFrom.importer, resolveFrom.specifier),
      local: false,
    };
  }
  const aliased = resolveProjectAliasSourcePath(specifier, root);
  if (aliased) return { path: aliased, local: true };
  // Like TypeScript, fall back to node_modules when a matching alias has no
  // source file, e.g. `"*": ["src/*"]` or a `paths` entry that only maps types.
  const packagePath = resolvePackageModuleSourcePath(importerPath, specifier, root);
  if (!packagePath) warnUnresolvedAliasImport(importerPath, specifier, root);
  return { path: packagePath, local: false };
}

const warnedUnresolvedAliasImports = new Set<string>();
// Only shapes no npm package can have: a miss here means hydration analysis cannot
// see the module, so client components behind it would be left static.
const ALIAS_IMPORT = /^(?:@\/|~\/|#)/;

function warnUnresolvedAliasImport(importerPath: string, specifier: string, root?: string): void {
  if (!ALIAS_IMPORT.test(specifier) || warnedUnresolvedAliasImports.has(specifier)) return;
  warnedUnresolvedAliasImports.add(specifier);
  const importer = root ? path.relative(root, importerPath) : importerPath;
  logger.warn(
    `Could not resolve "${specifier}" (imported by ${importer}) while checking which pages need ` +
      `client JavaScript. If it holds client components, they will not hydrate. Map the alias ` +
      `in tsconfig.json "paths" or package.json "imports".`,
  );
}

interface ProjectImportAlias {
  prefix: string;
  suffix: string;
  wildcard: boolean;
  targets: string[];
}

const projectImportAliasCache = new Map<
  string,
  { farmAliases: string; stamps: Map<string, string>; aliases: ProjectImportAlias[] }
>();
const PROJECT_ALIAS_FILES = ["tsconfig.json", "jsconfig.json", "package.json"];

/**
 * Resolve an app alias the way the bundler does: the `#layers/<name>/` alias of
 * each layer, then tsconfig/jsconfig `paths`, then package.json `imports`, then
 * Farm's default `@/` source alias.
 * Returns undefined when no alias matches and null when an alias matches but
 * has no source file; the caller treats the specifier as a package either way.
 */
function resolveProjectAliasSourcePath(
  specifier: string,
  root?: string,
): string | null | undefined {
  if (!root) return undefined;
  const projectRoot = path.resolve(root);
  let match: { alias: ProjectImportAlias; captured: string } | undefined;
  for (const alias of getProjectImportAliases(projectRoot)) {
    const captured = matchProjectImportAlias(alias, specifier);
    if (captured === null) continue;
    // TypeScript picks the pattern with the longest matching prefix.
    if (!match || alias.prefix.length > match.alias.prefix.length) match = { alias, captured };
  }
  if (!match) return undefined;
  // Normalize so a `/`-separated capture yields the same path as a relative
  // import on Windows (`src\components\nav`, not `src\components/nav`).
  const resolved = resolveSourceCandidate(
    match.alias.targets.map((target) =>
      path.normalize(match.alias.wildcard ? target.replace("*", match.captured) : target),
    ),
  );
  // A declaration file only maps types; the bundler loads the real module.
  return resolved && /\.d\.[cm]?ts$/.test(resolved) ? null : resolved;
}

function matchProjectImportAlias(alias: ProjectImportAlias, specifier: string): string | null {
  if (!alias.wildcard) return specifier === alias.prefix ? "" : null;
  if (
    specifier.length < alias.prefix.length + alias.suffix.length ||
    !specifier.startsWith(alias.prefix) ||
    !specifier.endsWith(alias.suffix)
  ) {
    return null;
  }
  return specifier.slice(alias.prefix.length, specifier.length - alias.suffix.length);
}

function getProjectImportAliases(projectRoot: string): ProjectImportAlias[] {
  // Each bare import a plan resolves asks for the aliases; the config files' stamps are checked
  // once per plan, or once per build, whose config files cannot change while it runs.
  return memoizeInFarmSourceSnapshot(
    "project-aliases",
    farmSourceSnapshotPathKey(projectRoot),
    () => readProjectImportAliases(projectRoot),
    isFarmBuildSourceSnapshot,
  );
}

function readProjectImportAliases(projectRoot: string): ProjectImportAlias[] {
  const sourceDir = getFarmProjectSourceDir(projectRoot);
  const layerAliases = Object.entries(getFarmProjectLayerAliases(projectRoot));
  const farmAliases = JSON.stringify([sourceDir, layerAliases]);
  const cached = projectImportAliasCache.get(projectRoot);
  const dependencies = new Set(
    cached?.stamps.keys() ?? PROJECT_ALIAS_FILES.map((file) => path.join(projectRoot, file)),
  );
  const stamps = new Map<string, string>();
  for (const file of dependencies) {
    noteFarmSourceRead(file);
    stamps.set(file, getFarmSourceStamp(file));
  }
  if (
    cached?.farmAliases === farmAliases &&
    [...stamps].every(([file, stamp]) => cached.stamps.get(file) === stamp)
  )
    return cached.aliases;

  // Rebuild the dependency set when an extends chain changes, including missing parents.
  dependencies.clear();
  for (const file of PROJECT_ALIAS_FILES) dependencies.add(path.join(projectRoot, file));
  const aliases = [
    ...layerAliases.flatMap(([name, directory]) => [
      { prefix: name, suffix: "", wildcard: false, targets: [directory] },
      { prefix: `${name}/`, suffix: "", wildcard: true, targets: [path.join(directory, "*")] },
    ]),
    ...readTsconfigPathAliases(projectRoot, dependencies),
    ...readPackageImportAliases(projectRoot),
  ];
  if (!aliases.some((alias) => alias.prefix === "@/")) {
    // Farm aliases `@` to the source directory in development and builds.
    aliases.push({
      prefix: "@/",
      suffix: "",
      wildcard: true,
      targets: [path.join(projectRoot, sourceDir, "*")],
    });
  }
  stamps.clear();
  for (const file of dependencies) {
    noteFarmSourceRead(file);
    stamps.set(file, getFarmSourceStamp(file));
  }
  projectImportAliasCache.set(projectRoot, { farmAliases, stamps, aliases });
  return aliases;
}

function readTsconfigPathAliases(
  projectRoot: string,
  dependencies: Set<string>,
): ProjectImportAlias[] {
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const configPath = path.join(projectRoot, name);
    if (!fs.existsSync(configPath)) continue;
    const resolved = readTsconfigPaths(configPath, new Set(), dependencies);
    if (!resolved?.paths) return [];
    const base = resolved.baseUrl ?? resolved.pathsDirectory;
    return Object.entries(resolved.paths).flatMap(([pattern, targets]) => {
      if (!Array.isArray(targets)) return [];
      const wildcardIndex = pattern.indexOf("*");
      return [
        {
          prefix: wildcardIndex === -1 ? pattern : pattern.slice(0, wildcardIndex),
          suffix: wildcardIndex === -1 ? "" : pattern.slice(wildcardIndex + 1),
          wildcard: wildcardIndex !== -1,
          targets: targets
            .filter((target): target is string => typeof target === "string")
            .map((target) => path.resolve(base, target)),
        },
      ];
    });
  }
  return [];
}

function readTsconfigPaths(
  configPath: string,
  visited: Set<string>,
  dependencies: Set<string>,
): { paths?: Record<string, unknown>; pathsDirectory: string; baseUrl?: string } | null {
  if (visited.has(configPath)) return null;
  visited.add(configPath);
  dependencies.add(configPath);
  const config = readJsonWithComments(configPath);
  if (!config) return null;
  const directory = path.dirname(configPath);

  // Only relative `extends` can define app aliases; package configs such as
  // `@tsconfig/node22` set compiler options, not project paths.
  const parents = (Array.isArray(config.extends) ? config.extends : [config.extends]).filter(
    (parent: unknown): parent is string => typeof parent === "string" && parent.startsWith("."),
  );
  let inherited: ReturnType<typeof readTsconfigPaths> = null;
  for (const parent of parents) {
    const parentPath = path.resolve(
      directory,
      parent.endsWith(".json") ? parent : `${parent}.json`,
    );
    inherited = readTsconfigPaths(parentPath, visited, dependencies) ?? inherited;
  }

  const options = config.compilerOptions ?? {};
  const baseUrl =
    typeof options.baseUrl === "string"
      ? path.resolve(directory, options.baseUrl)
      : inherited?.baseUrl;
  if (options.paths && typeof options.paths === "object") {
    return { paths: options.paths, pathsDirectory: directory, baseUrl };
  }
  return inherited ? { ...inherited, baseUrl } : { pathsDirectory: directory, baseUrl };
}

function readPackageImportAliases(projectRoot: string): ProjectImportAlias[] {
  const imports = readFarmPackageManifest(path.join(projectRoot, "package.json"))?.imports;
  if (!imports || typeof imports !== "object") return [];
  return Object.entries(imports as Record<string, unknown>).flatMap(([pattern, value]) => {
    const target = resolveConditionalExportTarget(value);
    if (!pattern.startsWith("#") || !target?.startsWith("./")) return [];
    const wildcardIndex = pattern.indexOf("*");
    return [
      {
        prefix: wildcardIndex === -1 ? pattern : pattern.slice(0, wildcardIndex),
        suffix: wildcardIndex === -1 ? "" : pattern.slice(wildcardIndex + 1),
        wildcard: wildcardIndex !== -1,
        targets: [path.resolve(projectRoot, target)],
      },
    ];
  });
}

/** Parse tsconfig-style JSON: comments and trailing commas, outside strings. */
function readJsonWithComments(filePath: string): Record<string, any> | null {
  let source: string;
  try {
    source = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  let output = "";
  let inString = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (inString) {
      output += char;
      if (char === "\\") output += source[++index] ?? "";
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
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
  try {
    return JSON.parse(output.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return null;
  }
}

function resolveImportedModuleSourcePath(
  importerPath: string,
  specifier: string,
  root?: string,
): string | null {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) {
    return resolvePackageModuleSourcePath(importerPath, specifier, root);
  }

  const candidates = new Set<string>();
  const basePath = specifier.startsWith(".")
    ? path.resolve(path.dirname(importerPath), specifier)
    : root
      ? path.resolve(root, specifier.replace(/^\/+/, ""))
      : path.resolve(specifier);

  candidates.add(basePath);
  return resolveSourceCandidate(candidates);
}

function resolvePackageModuleSourcePath(
  importerPath: string,
  specifier: string,
  root?: string,
): string | null {
  let slash = specifier.indexOf("/");
  if (slash >= 0 && specifier.startsWith("@")) slash = specifier.indexOf("/", slash + 1);
  const packageName = slash < 0 ? specifier : specifier.slice(0, slash);
  const packageSubpath = slash < 0 ? "" : specifier.slice(slash + 1);
  const file = findPackageJson(importerPath, packageName, root);
  if (!file) return null;

  const directory = path.dirname(file);
  const manifest = readFarmPackageManifest(file);
  const candidates = new Set<string>();
  if (manifest) {
    const target = resolvePackageExport(
      manifest.exports,
      packageSubpath ? `./${packageSubpath}` : ".",
    );
    if (target && target.startsWith("./")) candidates.add(path.resolve(directory, target));
    if (!packageSubpath) {
      for (const entry of [manifest.browser, manifest.module, manifest.main]) {
        if (typeof entry === "string") candidates.add(path.resolve(directory, entry));
      }
    }
  }
  candidates.add(path.join(directory, packageSubpath || "index"));
  return resolveSourceCandidate(candidates);
}

function findPackageJson(importerPath: string, packageName: string, root?: string): string | null {
  const seen = new Set<string>();
  const search = (start: string) => {
    for (let dir = start; !seen.has(dir); dir = path.dirname(dir)) {
      seen.add(dir);
      if (!hasFarmNodeModulesDirectory(dir)) continue;
      const file = path.join(dir, "node_modules", packageName, "package.json");
      if (hasFarmPackageManifest(file)) return file;
    }
    return null;
  };
  return search(path.dirname(importerPath)) || (root ? search(path.resolve(root)) : null);
}

function resolvePackageExport(exportsField: unknown, exportKey: string): string | null {
  if (typeof exportsField === "string") {
    return exportKey === "." ? exportsField : null;
  }
  if (Array.isArray(exportsField)) {
    for (const candidate of exportsField) {
      const resolved = resolvePackageExport(candidate, exportKey);
      if (resolved) return resolved;
    }
    return null;
  }
  if (!exportsField || typeof exportsField !== "object") return null;

  const entries = Object.entries(exportsField as Record<string, unknown>);
  const subpathExports = entries.some(([key]) => key.startsWith("."));
  if (subpathExports) {
    const exact = (exportsField as Record<string, unknown>)[exportKey];
    if (exact !== undefined) return resolveConditionalExportTarget(exact);

    for (const [key, value] of entries) {
      const wildcardIndex = key.indexOf("*");
      if (wildcardIndex === -1) continue;
      const prefix = key.slice(0, wildcardIndex);
      const suffix = key.slice(wildcardIndex + 1);
      if (!exportKey.startsWith(prefix) || !exportKey.endsWith(suffix)) continue;
      const wildcard = exportKey.slice(prefix.length, exportKey.length - suffix.length);
      const target = resolveConditionalExportTarget(value);
      return target?.replace("*", wildcard) ?? null;
    }
    return null;
  }

  return exportKey === "." ? resolveConditionalExportTarget(exportsField) : null;
}

function resolveConditionalExportTarget(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const candidate of value) {
      const resolved = resolveConditionalExportTarget(candidate);
      if (resolved) return resolved;
    }
    return null;
  }
  if (!value || typeof value !== "object") return null;

  const conditions = value as Record<string, unknown>;
  // This metadata controls browser hydration, so prefer client-facing exports
  // regardless of declaration order while retaining Node-only package support.
  for (const condition of ["browser", "import", "module", "node", "default", "require"]) {
    if (conditions[condition] === undefined) continue;
    const resolved = resolveConditionalExportTarget(conditions[condition]);
    if (resolved) return resolved;
  }
  return null;
}

function resolveSourceCandidate(candidates: Iterable<string>): string | null {
  for (const candidate of candidates) {
    // Every importer of the same path probes the same extensions; a miss holds for this plan only.
    const resolved = memoizeInFarmSourceSnapshot(
      "source-candidate",
      farmSourceSnapshotPathKey(candidate),
      () => resolveSourceCandidatePath(candidate),
      (result) => result !== null,
    );
    if (resolved) return resolved;
  }
  return null;
}

function resolveSourceCandidatePath(candidate: string): string | null {
  const paths = [candidate];
  for (const extension of RESOLVABLE_SOURCE_EXTENSIONS) {
    paths.push(`${candidate}${extension}`, path.join(candidate, `index${extension}`));
  }
  for (const sourcePath of paths) {
    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(sourcePath, { throwIfNoEntry: false });
    } catch {
      // An unreadable path (permissions, a broken link) is not a source file.
      continue;
    }
    if (stat?.isFile()) return sourcePath;
    // The resolution depends on this path staying absent: a file created here (`widget.tsx`
    // beside a `widget/index.tsx`, or an earlier tsconfig `paths` target) takes over the import,
    // so a plan kept between runs must be replanned when it appears. A directory is not noted;
    // the `index` files inside it are.
    if (!stat) noteFarmSourceRead(sourcePath);
  }
  return null;
}

/**
 * Whether `specifier`, imported from `importerPath`, is a package whose module is a client boundary
 * (`"use client"`), as the islands inspection decides it.
 */
export function isFarmPackageClientBoundary(
  importerPath: string,
  specifier: string,
  root: string,
  importerContent?: string | null,
): boolean {
  const imported = resolveImportedModule(importerPath, specifier, root);
  if (imported.local || !imported.path) return false;
  const content = importerContent === undefined ? readIfExists(importerPath) : importerContent;
  const importedExports = content
    ? (getStaticImportedExports(content).get(specifier) ?? null)
    : null;
  return inspectPackageClientBoundary(imported.path, root, undefined, importedExports)
    .shouldHydrate;
}

const CLIENT_PACKAGE_SCAN_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/;
const CLIENT_PACKAGE_SCAN_SKIP = new Set([
  "node_modules",
  ".farm",
  ".git",
  "dist",
  ".output",
  "__tests__",
]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** An app source module: test files run under a test runner, never in the app's module graphs. */
function isScannedSourceFile(name: string): boolean {
  return (
    CLIENT_PACKAGE_SCAN_EXTENSIONS.test(name) && !name.endsWith(".d.ts") && !TEST_FILE.test(name)
  );
}

/** The package a bare specifier names: `@scope/name` or `name`, without a subpath. */
function bareSpecifierPackage(specifier: string): string | null {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("node:") ||
    specifier.startsWith("virtual:") ||
    specifier.includes("\0") ||
    // A package's stylesheet or asset is not a module for the optimizer.
    /\.(?:css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|json|wasm)$/.test(
      specifier,
    )
  ) {
    return null;
  }
  return specifier;
}

/**
 * Packages the browser loads only once a page renders, so Vite's optimizer finds them late,
 * optimizes again and can leave two copies of React on the page. Under `directory`: every bare
 * import of a `"use client"` module, and every package a server module imports that is a client
 * boundary (`"use client"`). Imports a server module makes of anything else stay out: they may
 * not run in a browser.
 */
export function collectFarmClientPackageImports(directory: string, root: string): string[] {
  return scanFarmPackageImports(directory, root).client;
}

/**
 * The bare imports under `directory`: `client`, as `collectFarmClientPackageImports` describes,
 * and `server`, every package a module without `"use client"` imports.
 */
function scanFarmPackageImports(
  directory: string,
  root: string,
): { client: string[]; server: Set<string> } {
  const found = new Set<string>();
  const server = new Set<string>();
  const walk = (current: string) => {
    const entries = readFarmDirectoryEntries(current);
    if (!entries) return;
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.isDirectory()) continue;
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!CLIENT_PACKAGE_SCAN_SKIP.has(entry.name)) walk(file);
        continue;
      }
      if (!isScannedSourceFile(entry.name)) continue;
      const content = readIfExists(file);
      if (!content) continue;
      const client = hasUseClientDirective(content);
      for (const specifier of getImportSpecifiers(content)) {
        const name = bareSpecifierPackage(specifier);
        if (!name) continue;
        if (!client) server.add(name);
        if (found.has(name)) continue;
        if (client || isFarmPackageClientBoundary(file, name, root, content)) found.add(name);
      }
    }
  };
  walk(directory);
  return { client: [...found].sort(), server };
}

/**
 * Packages the app under `directory` imports that Node cannot load the way a bundler does: their
 * files import stylesheets, or their ES module build is only a `module` field beside a CommonJS
 * `main`. The server graph bundles these (`ssr.noExternal`) instead of importing them natively, so
 * development renders them as the production bundle does.
 */
export function collectFarmServerBundledPackages(directory: string): string[] {
  return collectFarmServerBundledPackageInfo(directory).map(({ name }) => name);
}

/** As `collectFarmServerBundledPackages`, with why each package is bundled. */
export function collectFarmServerBundledPackageInfo(
  directory: string,
  readSource?: (file: string, read: typeof readIfExists) => string | null,
): FarmServerBundledPackage[] {
  const found = new Map<string, FarmServerBundledPackage>();
  const checked = new Set<string>();
  const walk = (current: string) => {
    const entries = readFarmDirectoryEntries(current);
    if (!entries) return;
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.isDirectory()) continue;
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!CLIENT_PACKAGE_SCAN_SKIP.has(entry.name)) walk(file);
        continue;
      }
      if (!isScannedSourceFile(entry.name)) continue;
      const content =
        readSource && !mayCompileFarmRendererSource(file)
          ? readSource(file, readIfExists)
          : readIfExists(file);
      if (!content) continue;
      for (const specifier of getImportSpecifiers(content)) {
        const name = bareSpecifierPackage(specifier);
        if (!name || checked.has(name)) continue;
        checked.add(name);
        const bundled = findFarmServerBundledPackage(file, name);
        if (bundled) found.set(bundled.name, bundled);
      }
    }
  };
  walk(directory);
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** What a client-reachability scan read from one file. */
interface ClientReachableRead {
  /** Under the scanned directory: whether the file is a client entry (`"use client"` or `hydrate`). */
  entry?: boolean;
  /** Reached by client code: the imports the scan followed from it. */
  imports?: string;
}

interface ClientReachableScan {
  modules: Set<string>;
  reads: Map<string, ClientReachableRead>;
}

const clientReachableModules = new Map<string, ClientReachableScan>();

/** Forgets the modules client code reaches (a file changed in development). */
export function invalidateFarmClientReachableModules(): void {
  clientReachableModules.clear();
}

function isClientEntrySource(content: string | null): boolean {
  return hasUseClientDirective(content) || hasHydrateExport(content);
}

function getClientReachableImports(content: string | null): string[] {
  return getImportSpecifiers(content, { dynamic: true });
}

/**
 * Forgets the modules client code reaches when a change to `file` can change them. An update
 * that keeps what a scan read from the file (whether it is a client entry, and the imports client
 * code follows from it) keeps the scan, as does an update to a file that is not the app's source
 * (`appSource: false`: a package file, Farm's own output) and no scan read. Anything else scans
 * again: a file added or removed, or another app file, such as a `tsconfig.json` that changes how
 * imports resolve.
 */
export function noteFarmClientReachableModuleChange(
  file: string,
  event: "create" | "update" | "delete",
  options: { appSource: boolean },
): void {
  if (event !== "update") {
    invalidateFarmClientReachableModules();
    return;
  }
  const resolved = path.resolve(file);
  let content: string | null | undefined;
  for (const [key, scan] of clientReachableModules) {
    const read = scan.reads.get(resolved);
    if (!read) {
      if (options.appSource) clientReachableModules.delete(key);
      continue;
    }
    if (content === undefined) content = readIfExists(resolved);
    if (
      (read.entry !== undefined && read.entry !== isClientEntrySource(content)) ||
      (read.imports !== undefined && read.imports !== getClientReachableImports(content).join("\0"))
    ) {
      clientReachableModules.delete(key);
    }
  }
}

/**
 * The application modules client code reaches: every `"use client"` or `hydrate` module under
 * `directory` and the local modules it imports, statically or lazily, transitively. React Server
 * Components keep those modules in the client graph, so their package imports resolve as client
 * code there.
 */
export function getFarmClientReachableModules(directory: string, root: string): Set<string> {
  const dir = path.resolve(directory);
  const key = `${path.resolve(root)}\0${dir}`;
  const cached = clientReachableModules.get(key);
  if (cached) return cached.modules;
  const reachable = new Set<string>();
  // An entry can be reached through another entry before its own turn in the queue.
  const reads = new Map<string, ClientReachableRead & { pending?: string[] }>();
  const nonEntry = { entry: false };
  const queue: string[] = [];
  const walk = (current: string) => {
    for (const entry of readFarmDirectoryEntries(current) || []) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !CLIENT_PACKAGE_SCAN_SKIP.has(entry.name)) walk(file);
      } else if (isScannedSourceFile(entry.name)) {
        const source = readIfExists(file);
        const client = isClientEntrySource(source);
        if (client) queue.push(file);
        reads.set(
          file,
          client ? { entry: true, pending: getClientReachableImports(source) } : nonEntry,
        );
      }
    }
  };
  walk(dir);
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (reachable.has(file)) continue;
    reachable.add(file);
    // Keep only the import signature once the entry has been visited.
    const read = reads.get(file);
    const imports = (read && read.pending) || getClientReachableImports(readIfExists(file));
    reads.set(file, { entry: read && read.entry, imports: imports.join("\0") });
    for (const specifier of imports) {
      const { local, path: target } = resolveImportedModule(file, specifier, root);
      const next = local && target && path.resolve(target);
      if (next && !reachable.has(next)) queue.push(next);
    }
  }
  clientReachableModules.set(key, { modules: reachable, reads });
  return reachable;
}

/**
 * What the React Server Components dev server should pre-bundle for the browser:
 * `collectFarmClientPackageImports`, except packages whose `react-server` build re-exports a
 * `"use client"` module. The RSC plugin loads that module straight from the package, so those
 * packages stay out of the pre-bundle (their own dependencies stay in, through `pkg > dep`) and
 * the browser gets one copy of each. A package that defines fonts stays out too, so Farm's font
 * compiler transforms it.
 *
 * With `cacheDir`, the lookup saves package scans and client boundaries for the next start.
 * An entry applies again only while every file it was read from is unchanged.
 */
export function resolveFarmClientOptimizeDeps(
  directory: string,
  root: string,
  cacheDir?: string,
): { include: string[]; exclude: string[] } {
  // One lookup reads each file and inspects each package once, however many modules import it.
  const resolve = () => withFarmSourceSnapshot(() => findClientOptimizeDeps(directory, root));
  if (!cacheDir) return resolve();
  usePackageScanCacheFile(path.join(cacheDir, "package-scans.json"));
  const boundaries = path.join(cacheDir, "client-boundaries.json");
  const result = runWithPackageClientBoundaryCacheFile(boundaries, resolve);
  persistPackageScanCache();
  return result;
}

function findClientOptimizeDeps(
  directory: string,
  root: string,
): { include: string[]; exclude: string[] } {
  const importer = path.join(path.resolve(root), "package.json");
  const include = new Set<string>();
  const exclude = new Set<string>();
  const imports = scanFarmPackageImports(directory, root);
  for (const specifier of imports.client) {
    const fonts = findFarmServerBundledPackage(importer, specifier);
    if (fonts?.fonts) {
      exclude.add(fonts.name);
      continue;
    }
    const manifest = findFarmPackageManifest(importer, specifier);
    if (
      manifest &&
      farmReactServerBuildReachesClientModules(importer, specifier, imports.server.has(specifier))
    ) {
      exclude.add(manifest.name);
      for (const dependency of manifest.dependencies) {
        include.add(`${manifest.name} > ${dependency}`);
      }
    } else {
      include.add(specifier);
    }
  }
  for (const name of exclude) {
    for (const entry of include) {
      // `react-tweet > swr` would pre-bundle swr, which the browser has to load unbundled.
      const target = entry.includes(" > ") ? entry.slice(entry.lastIndexOf(" > ") + 3) : entry;
      if (target === name || target.startsWith(`${name}/`)) include.delete(entry);
    }
  }
  return { include: [...include].sort(), exclude: [...exclude].sort() };
}
