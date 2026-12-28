export type FarmPreloadMode = "warn" | "enforce";

export interface FarmPreloadUserConfig {
  /** Report excess hints or remove the lower-priority hints. @default "enforce" */
  mode?: FarmPreloadMode;
  /** Maximum image preload hints per document. @default 1 */
  maxImages?: number;
  /** Maximum font preload hints per document. @default 2 */
  maxFonts?: number;
}

export interface ResolvedFarmPreloadConfig {
  mode: FarmPreloadMode;
  maxImages: number;
  maxFonts: number;
}

export interface FarmPerformanceConfig {
  preload?: FarmPreloadUserConfig;
}

export interface ResolvedFarmPerformanceConfig {
  preload: ResolvedFarmPreloadConfig;
}

export type FarmPreloadKind = "image" | "font";

export interface FarmPreloadBudgetWarning {
  kind: FarmPreloadKind;
  count: number;
  budget: number;
  removed: number;
}

export interface FarmManagedPreloads {
  value: string;
  warnings: FarmPreloadBudgetWarning[];
}

export interface FarmManagedDocumentPreloads {
  html: string;
  linkHeader: string;
  warnings: FarmPreloadBudgetWarning[];
}

const DEFAULT_PRELOAD_CONFIG: ResolvedFarmPreloadConfig = {
  mode: "enforce",
  maxImages: 1,
  maxFonts: 2,
};

const reportedWarnings = new Map<string, number>();
let nextWarningExpiry = Infinity;
const PRELOAD_WARNING_TTL_MS = 60_000;
const MAX_REPORTED_PRELOAD_WARNINGS = 256;

export function resolveFarmPerformanceConfig(
  config: FarmPerformanceConfig | undefined,
): ResolvedFarmPerformanceConfig {
  return {
    preload: {
      mode: config?.preload?.mode === "warn" ? "warn" : "enforce",
      maxImages: normalizeBudget(config?.preload?.maxImages, DEFAULT_PRELOAD_CONFIG.maxImages),
      maxFonts: normalizeBudget(config?.preload?.maxFonts, DEFAULT_PRELOAD_CONFIG.maxFonts),
    },
  };
}

/**
 * Apply image and font budgets to HTML preload elements. High-priority image
 * hints are retained before ordinary hints, making an explicitly preloaded LCP
 * image the winner when a document contains too many React-generated hints.
 */
export function manageFarmHtmlPreloads(
  html: string,
  config: ResolvedFarmPreloadConfig,
): FarmManagedPreloads {
  const { elements, candidates } = scanHtmlPreloads(html);
  const budget = selectPreloadsWithinBudget(candidates, config);
  if (config.mode === "warn" || budget.removed.size === 0) {
    return { value: html, warnings: budget.warnings };
  }

  return {
    value: removeHtmlLinkElements(html, elements, budget.removed),
    warnings: budget.warnings,
  };
}

/** Apply the same budgets to HTTP Link preload hints, including Farm fonts. */
export function manageFarmLinkHeaderPreloads(
  value: string,
  config: ResolvedFarmPreloadConfig,
): FarmManagedPreloads {
  if (!value) return { value, warnings: [] };

  const links = splitLinkHeader(value);
  const candidates = links.flatMap((link, index) => {
    const kind = getLinkHeaderPreloadKind(link);
    return kind
      ? [
          {
            index,
            kind,
            href: getLinkHeaderTarget(link),
            highPriority: getLinkHeaderParameter(link, "fetchpriority")?.toLowerCase() === "high",
          },
        ]
      : [];
  });
  const budget = selectPreloadsWithinBudget(candidates, config);

  return {
    value:
      config.mode === "enforce"
        ? links.filter((_, index) => !budget.removed.has(index)).join(", ")
        : value,
    warnings: budget.warnings,
  };
}

function scanHtmlPreloads(html: string) {
  const elements = findHtmlLinkElements(html);
  const candidates: PreloadCandidate[] = [];
  for (const [index, element] of elements.entries()) {
    const kind = getHtmlPreloadKind(element.value);
    if (!kind) continue;
    candidates.push({
      index,
      kind,
      href: readHtmlAttribute(element.value, "href"),
      highPriority: readHtmlAttribute(element.value, "fetchpriority")?.toLowerCase() === "high",
    });
  }
  return { html, elements, candidates };
}

// A new shell after revalidation gets its own scan. Eviction also releases the scan.
const shellPreloads = new WeakMap<object, ReturnType<typeof scanHtmlPreloads>>();

function getShellPreloads(html: string, shell: object) {
  const cached = shellPreloads.get(shell);
  if (cached?.html === html) return cached;
  const scan = scanHtmlPreloads(html);
  shellPreloads.set(shell, scan);
  return scan;
}

/** Apply a single document budget across HTML and HTTP Link header hints. */
export function manageFarmDocumentPreloads(
  html: string,
  linkHeader: string,
  config: ResolvedFarmPreloadConfig,
  shell?: object,
): FarmManagedDocumentPreloads {
  const scan = shell ? getShellPreloads(html, shell) : scanHtmlPreloads(html);
  const elements = scan.elements;
  const links = linkHeader ? splitLinkHeader(linkHeader) : [];
  const headerOffset = elements.length;
  // Header candidates belong only to this response.
  const candidates = shell && links.length ? scan.candidates.slice() : scan.candidates;
  for (const [index, link] of links.entries()) {
    const kind = getLinkHeaderPreloadKind(link);
    if (!kind) continue;
    candidates.push({
      index: headerOffset + index,
      kind,
      href: getLinkHeaderTarget(link),
      highPriority: getLinkHeaderParameter(link, "fetchpriority")?.toLowerCase() === "high",
    });
  }

  const budget = selectPreloadsWithinBudget(candidates, config);
  if (config.mode === "warn" || budget.removed.size === 0) {
    return { html, linkHeader, warnings: budget.warnings };
  }

  return {
    html: removeHtmlLinkElements(html, elements, budget.removed),
    linkHeader: links.filter((_, index) => !budget.removed.has(headerOffset + index)).join(", "),
    warnings: budget.warnings,
  };
}

/** Rate-limit identical route-and-budget warnings within a server process. */
export function reportFarmPreloadWarnings(
  warnings: FarmPreloadBudgetWarning[],
  context = "the rendered document",
): void {
  if (warnings.length === 0 && reportedWarnings.size === 0) return;
  const now = Date.now();
  // Most responses arrive before any entry can expire. Keep empty-call cleanup
  // and wall-clock rollback semantics without scanning live history each time.
  if (now >= nextWarningExpiry) {
    nextWarningExpiry = Infinity;
    for (const [key, reportedAt] of reportedWarnings) {
      const expiresAt = reportedAt + PRELOAD_WARNING_TTL_MS;
      if (now >= expiresAt) reportedWarnings.delete(key);
      else nextWarningExpiry = Math.min(nextWarningExpiry, expiresAt);
    }
  }

  for (const warning of warnings) {
    const key = `${context}:${warning.kind}:${warning.count}:${warning.budget}:${warning.removed}`;
    const reportedAt = reportedWarnings.get(key);
    if (reportedAt !== undefined && now - reportedAt < PRELOAD_WARNING_TTL_MS) continue;
    reportedWarnings.set(key, now);
    nextWarningExpiry = Math.min(nextWarningExpiry, now + PRELOAD_WARNING_TTL_MS);
    while (reportedWarnings.size > MAX_REPORTED_PRELOAD_WARNINGS) {
      const oldest = reportedWarnings.keys().next().value;
      if (oldest === undefined) break;
      reportedWarnings.delete(oldest);
    }

    const action = warning.removed > 0 ? ` Removed ${warning.removed} lower-priority hint(s).` : "";
    const recommendation =
      warning.kind === "image"
        ? ' Mark only the LCP image with `preload` or `fetchPriority="high"`.'
        : " Set `preload: false` on fonts that are not required above the fold.";
    console.warn(
      `[Farm.js] ${context} emitted ${warning.count} ${warning.kind} preload hints ` +
        `(budget: ${warning.budget}).${action}${recommendation}`,
    );
  }
}

export function clearReportedFarmPreloadWarnings(): void {
  reportedWarnings.clear();
  nextWarningExpiry = Infinity;
}

interface PreloadCandidate {
  index: number;
  kind: FarmPreloadKind;
  /** The hinted URL, when the hint names one. */
  href?: string;
  highPriority: boolean;
}

function selectPreloadsWithinBudget(
  candidates: PreloadCandidate[],
  config: ResolvedFarmPreloadConfig,
): { removed: Set<number>; warnings: FarmPreloadBudgetWarning[] } {
  const removed = new Set<number>();
  const warnings: FarmPreloadBudgetWarning[] = [];

  for (const kind of ["image", "font"] as const) {
    // The budget is per resource: a URL hinted in both the HTML and the Link header
    // (as a document renderer may do for its fonts) is one download, so it counts once
    // and all of its hints stay or go together.
    const resources = new Map<string, PreloadCandidate[]>();
    for (const candidate of candidates) {
      if (candidate.kind !== kind) continue;
      const key = candidate.href ?? `#${candidate.index}`;
      const hints = resources.get(key);
      if (hints) hints.push(candidate);
      else resources.set(key, [candidate]);
    }
    const limit = kind === "image" ? config.maxImages : config.maxFonts;
    if (resources.size <= limit) continue;

    const ranked = [...resources.values()]
      .map((hints) => ({
        hints,
        index: hints[0].index,
        highPriority: hints.some((hint) => hint.highPriority),
      }))
      .sort(
        (left, right) =>
          Number(right.highPriority) - Number(left.highPriority) || left.index - right.index,
      );

    if (config.mode === "enforce") {
      for (const resource of ranked.slice(limit)) {
        for (const hint of resource.hints) removed.add(hint.index);
      }
    }

    warnings.push({
      kind,
      count: resources.size,
      budget: limit,
      removed: config.mode === "enforce" ? resources.size - limit : 0,
    });
  }

  return { removed, warnings };
}

function getHtmlPreloadKind(link: string): FarmPreloadKind | undefined {
  const rel = readHtmlAttribute(link, "rel")?.toLowerCase().split(/\s+/) || [];
  if (!rel.includes("preload")) return undefined;
  return normalizePreloadKind(readHtmlAttribute(link, "as"));
}

function getLinkHeaderPreloadKind(link: string): FarmPreloadKind | undefined {
  const relations = getLinkHeaderParameter(link, "rel")?.toLowerCase().split(/\s+/) ?? [];
  if (!relations.includes("preload")) return undefined;
  return normalizePreloadKind(getLinkHeaderParameter(link, "as"));
}

function getLinkHeaderTarget(link: string): string | undefined {
  const start = link.indexOf("<");
  const end = link.indexOf(">", start + 1);
  return start === -1 || end === -1 ? undefined : link.slice(start + 1, end).trim();
}

function getLinkHeaderParameter(link: string, name: string): string | undefined {
  const uriEnd = link.indexOf(">");
  if (uriEnd === -1) return undefined;

  for (const parameter of splitLinkParameters(link.slice(uriEnd + 1))) {
    const separator = parameter.indexOf("=");
    const parameterName = (separator === -1 ? parameter : parameter.slice(0, separator))
      .trim()
      .toLowerCase();
    if (parameterName !== name.toLowerCase() || separator === -1) continue;
    const rawValue = parameter.slice(separator + 1).trim();
    if (rawValue.startsWith('"') && rawValue.endsWith('"')) {
      return rawValue.slice(1, -1).replace(/\\([\\"])/g, "$1");
    }
    return rawValue;
  }
  return undefined;
}

function splitLinkParameters(value: string): string[] {
  const parameters: string[] = [];
  let start = 0;
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === '"' && !isEscaped(value, index)) quoted = !quoted;
    else if (character === ";" && !quoted) {
      const parameter = value.slice(start, index).trim();
      if (parameter) parameters.push(parameter);
      start = index + 1;
    }
  }
  const parameter = value.slice(start).trim();
  if (parameter) parameters.push(parameter);
  return parameters;
}

function normalizePreloadKind(value: string | undefined): FarmPreloadKind | undefined {
  const normalized = value?.toLowerCase();
  return normalized === "image" || normalized === "font" ? normalized : undefined;
}

function readHtmlAttribute(element: string, name: string): string | undefined {
  const match = element.match(
    new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
  );
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

interface HtmlLinkElement {
  start: number;
  end: number;
  value: string;
}

function findHtmlLinkElements(html: string): HtmlLinkElement[] {
  // Only image and font hints affect the budget. A page can have hundreds of
  // script preloads and no matching `as` attribute. Keep readHtmlAttribute as
  // the authority for possible matches, including quoted and unquoted values.
  if (typeof html === "string" && !/\sas\s*=\s*["']?(?:image|font)/i.test(html)) return [];

  // getHtmlPreloadKind needs a literal `preload` relation token inside the link
  // tag, so no link that starts after the last token can be a candidate. Stop
  // the scan there (font preloads usually sit in <head>), and skip it entirely,
  // including modulepreload-only pages, when there is no token. Possible matches
  // still use the full parser below, even in inert text. Other runtime input
  // types retain the existing full scan and its errors.
  const lastToken = typeof html === "string" ? findLastPreloadToken(html) : Infinity;
  if (lastToken === -1) return [];

  const elements: HtmlLinkElement[] = [];
  // Fold only the prefix the scan can reach. A raw-text element that opens
  // before the last token but closes after it folds the rest on demand.
  let lowerHtml = foldHtmlTagCase(
    lastToken === Infinity ? html : html.slice(0, lastToken + RAW_TEXT_TAG_LOOKAHEAD),
  );
  // Sticky matches stay anchored at this tag without slicing the rest of the
  // document. Keep their cursors local to this synchronous scan.
  const rawTextTag = /<(script|style|template|textarea|title|noscript|svg)(?=[\s/>])/y;
  const linkTag = /<link(?=[\s/>])/iy;
  const ordinaryTag = /<\/?[A-Za-z][\w:-]*(?=[\s/>])/y;
  let cursor = 0;

  while (cursor < html.length) {
    const start = html.indexOf("<", cursor);
    if (start === -1 || start > lastToken) break;

    if (html.startsWith("<!--", start)) {
      const commentEnd = html.indexOf("-->", start + 4);
      cursor = commentEnd === -1 ? html.length : commentEnd + 3;
      continue;
    }

    rawTextTag.lastIndex = start;
    const rawText = rawTextTag.exec(lowerHtml);
    if (rawText?.[1]) {
      const openingEnd = findHtmlTagEnd(html, start);
      if (openingEnd === -1) break;
      if (rawText[1] === "svg" && html[openingEnd - 2] === "/") {
        cursor = openingEnd;
        continue;
      }
      let closingStart = findHtmlClosingTag(lowerHtml, rawText[1], openingEnd);
      if (closingStart === -1 && lowerHtml.length < html.length) {
        lowerHtml = foldHtmlTagCase(html);
        closingStart = findHtmlClosingTag(lowerHtml, rawText[1], openingEnd);
      }
      if (closingStart === -1) {
        cursor = html.length;
        continue;
      }
      const closingEnd = findHtmlTagEnd(html, closingStart);
      cursor = closingEnd === -1 ? html.length : closingEnd;
      continue;
    }

    linkTag.lastIndex = start;
    if (linkTag.test(html)) {
      const end = findHtmlTagEnd(html, start);
      if (end === -1) break;
      elements.push({ start, end, value: html.slice(start, end) });
      cursor = end;
      continue;
    }

    ordinaryTag.lastIndex = start;
    if (ordinaryTag.test(html)) {
      const end = findHtmlTagEnd(html, start);
      cursor = end === -1 ? html.length : end;
      continue;
    }

    cursor = start + 1;
  }

  return elements;
}

// Longest raw-text opener the scan matches at a tag start ("<template", "<textarea",
// "<noscript") plus its boundary character, with margin.
const RAW_TEXT_TAG_LOOKAHEAD = 16;
// `preload` where it can be a whole token of a `rel` value, which getHtmlPreloadKind splits on
// whitespace: after a quote, `=` or whitespace, and before a quote, whitespace, `>` or the end.
// Attribute names such as the islands boot script's `data-farm-preload` never match, so a document
// whose only `preload` is one of those skips the scan.
const PRELOAD_TOKEN_SOURCE = String.raw`[\s"'=]preload(?=[\s"'>]|$)`;
const PRELOAD_TOKEN = new RegExp(PRELOAD_TOKEN_SOURCE, "gi");
const ANY_PRELOAD_TOKEN = new RegExp(PRELOAD_TOKEN_SOURCE, "i");

/** @internal Whether `html` can hold a preload link the budget counts. */
export function hasFarmHtmlPreloadToken(html: string): boolean {
  return ANY_PRELOAD_TOKEN.test(html);
}

function findLastPreloadToken(html: string): number {
  let last = -1;
  PRELOAD_TOKEN.lastIndex = 0;
  for (let match = PRELOAD_TOKEN.exec(html); match; match = PRELOAD_TOKEN.exec(html)) {
    // The match consumes the leading separator, leaving the next token's separator intact.
    last = match.index + 1;
  }
  return last;
}

function foldHtmlTagCase(html: string): string {
  const lowerHtml = html.toLowerCase();
  // Unicode lowercasing can expand UTF-16 offsets (for example, İ -> i̇).
  // Tag names only need ASCII folding; preserve source offsets for the scan.
  return lowerHtml.length === html.length
    ? lowerHtml
    : html.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function findHtmlClosingTag(html: string, tagName: string, start: number): number {
  const prefix = `</${tagName}`;
  let candidate = html.indexOf(prefix, start);
  while (candidate !== -1) {
    const boundary = html[candidate + prefix.length];
    if (boundary === ">" || boundary === "/" || /\s/.test(boundary ?? "")) return candidate;
    candidate = html.indexOf(prefix, candidate + prefix.length);
  }
  return -1;
}

function findHtmlTagEnd(html: string, start: number): number {
  let quote: '"' | "'" | undefined;
  for (let index = start + 1; index < html.length; index += 1) {
    const character = html[index];
    if (quote) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ">") {
      return index + 1;
    }
  }
  return -1;
}

function removeHtmlLinkElements(
  html: string,
  elements: HtmlLinkElement[],
  removed: ReadonlySet<number>,
): string {
  let cursor = 0;
  let output = "";
  for (const [index, element] of elements.entries()) {
    if (!removed.has(index)) continue;
    output += html.slice(cursor, element.start);
    cursor = element.end;
  }
  return output + html.slice(cursor);
}

function splitLinkHeader(value: string): string[] {
  const links: string[] = [];
  let start = 0;
  let insideAngleBrackets = false;
  let quoted = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quoted) {
      if (character === '"' && !isEscaped(value, index)) quoted = false;
      continue;
    }
    if (character === '"') {
      quoted = true;
    } else if (character === "<") {
      insideAngleBrackets = true;
    } else if (character === ">") {
      insideAngleBrackets = false;
    } else if (character === "," && !insideAngleBrackets) {
      links.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }

  links.push(value.slice(start).trim());
  return links.filter(Boolean);
}

function isEscaped(value: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function normalizeBudget(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}
