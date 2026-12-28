import path from "node:path";
import { FARM_PRERENDERED_PAGES_MODULE_FILE } from "./prerendered-pages";

/** Cloudflare applies this many rules of a `_headers` file and skips the rest of the file. */
export const FARM_CLOUDFLARE_HEADER_RULE_LIMIT = 100;

/** Cloudflare reads this many rules of `run_worker_first`, each of this length at most. */
const WORKER_FIRST_RULE_LIMIT = 100;
const WORKER_FIRST_RULE_LENGTH = 100;

/**
 * The first handler of a Cloudflare worker.
 *
 * Nitro's Workers entry exposes the worker's bindings on `globalThis.__env__` for each request;
 * its Pages entry does not. Farm's env reader and unstorage's Cloudflare drivers look for them
 * there, so it is set before any route runs.
 *
 * It also answers prerendered pages from their files. Cloudflare serves a file without the worker
 * only when `_routes.json` names its URL, and that file holds 100 rules. Any other page would
 * render on each request, which fails when it reads files of the build machine. Nitro adds the
 * headers of the page's route rule to the response. Workers serves every file without the worker,
 * except the pages that `run_worker_first` names.
 */
export const FARM_CLOUDFLARE_PAGES_HANDLER_SOURCE = `import { farmPrerenderedPages } from "./${FARM_PRERENDERED_PAGES_MODULE_FILE}"

export default async function farmCloudflarePages(event) {
  const env = event.req.runtime?.cloudflare?.env
  if (env) globalThis.__env__ = env
  if (!env?.ASSETS || !farmPrerenderedPages.has(event.url.pathname)) return
  if (event.req.method !== "GET" && event.req.method !== "HEAD") return
  const response = await env.ASSETS.fetch(event.req)
  if (response.status !== 404) return response
}
`;

interface HeaderRule {
  path: string;
  lines: string[];
}

/** The rules of a `_headers` file, each with its own lines, and the lines before the first. */
function parseHeaderRules(source: string): { preamble: string[]; rules: HeaderRule[] } {
  const preamble: string[] = [];
  const rules: HeaderRule[] = [];
  for (const line of source.split("\n")) {
    const text = line.trim();
    if (/^(?:\/|[^\s:]+:\/\/)/.test(text)) rules.push({ path: text, lines: [line] });
    else (rules.at(-1)?.lines ?? preamble).push(line);
  }
  return { preamble, rules };
}

/**
 * Fits a `_headers` file into Cloudflare's limit. Every prerendered page has a rule and Nitro
 * writes deeper paths first, so past 100 pages the rules that were skipped were those of `/` and
 * of the hashed scripts.
 *
 * Every rule that is not a page's stays. The pages Cloudflare serves without the worker
 * (`isStatic`) take what is left first: the worker sends the others with their headers. Returns
 * null for a file within the limit, and in `unlisted` the static pages that found no room.
 */
export function fitFarmCloudflareHeaderRules(
  source: string,
  pages: ReadonlySet<string>,
  isStatic: (page: string) => boolean,
): { source: string; unlisted: string[]; otherRules: number } | null {
  const { preamble, rules } = parseHeaderRules(source);
  if (rules.length <= FARM_CLOUDFLARE_HEADER_RULE_LIMIT) return null;
  // Nitro's rules follow those of the app's own `public/_headers`, which can name a page too.
  const pageRules = new Map<string, HeaderRule>();
  for (const rule of rules) if (pages.has(rule.path)) pageRules.set(rule.path, rule);
  const otherRules = rules.length - pageRules.size;
  const staticPages = [...pageRules.keys()].filter(isStatic);
  const listed = new Set(
    [...new Set([...staticPages, ...pageRules.keys()])].slice(
      0,
      Math.max(0, FARM_CLOUDFLARE_HEADER_RULE_LIMIT - otherRules),
    ),
  );
  const kept = rules.filter((rule) => pageRules.get(rule.path) !== rule || listed.has(rule.path));
  return {
    source: [...preamble, ...kept.flatMap((rule) => rule.lines)].join("\n"),
    unlisted: staticPages.filter((page) => !listed.has(page)),
    otherRules,
  };
}

/** Whether a rule of `_routes.json` covers a page, as Cloudflare matches them. */
function isExcludedFromWorker(page: string, rule: string): boolean {
  const trim = (pathname: string) => pathname.replace(/(.)\/$/, "$1");
  if (!rule.endsWith("*")) return trim(rule) === trim(page);
  const prefix = rule.slice(0, -1);
  return page.startsWith(prefix) || page === trim(prefix);
}

/**
 * Adds rules for `pages` to a Wrangler config's `assets.run_worker_first`, which Cloudflare refuses
 * past its limits, or with a rule that another one covers. Without room for each page, the rules
 * name the pages' top directories, and then every URL: the worker sends the files under them too.
 */
export function addFarmWorkerFirstRules(
  existing: readonly string[],
  pages: readonly string[],
): string[] {
  const covers = (rule: string, other: string) =>
    rule === other || (rule.endsWith("*") && other.startsWith(rule.slice(0, -1)));
  const fitLength = (rule: string) =>
    rule.length > WORKER_FIRST_RULE_LENGTH
      ? `${rule.slice(0, WORKER_FIRST_RULE_LENGTH - 1)}*`
      : rule;
  const topDirectory = (page: string) => {
    const end = page.indexOf("/", 1);
    return end < 0 ? page : `${page.slice(0, end + 1)}*`;
  };
  let rules: string[] = [];
  for (const toRule of [(page: string) => page, topDirectory, () => "/*"]) {
    rules = [...existing];
    for (const rule of new Set(pages.map((page) => fitLength(toRule(page))))) {
      if (rules.some((other) => covers(other, rule))) continue;
      rules = [...rules.filter((other) => !covers(rule, other)), rule];
    }
    if (rules.length <= WORKER_FIRST_RULE_LIMIT) break;
  }
  return rules;
}

/**
 * Applies `fitFarmCloudflareHeaderRules` to the output of a Cloudflare preset. On Pages, a page
 * whose rule found no room also leaves `_routes.json`, so the worker serves it with its headers.
 *
 * The worker also gets the pages that post server actions, which the browser posts to the page's
 * URL: Cloudflare refuses a POST to a file (405). `_routes.json` stops excluding them on Pages, and
 * the Wrangler config names them on Workers.
 */
export async function fitFarmCloudflareOutput(options: {
  /** Where the preset wrote `_headers`, and `_routes.json` on Pages. */
  outputDir: string;
  /** Where the preset wrote `wrangler.json`. */
  serverDir: string;
  pages: readonly string[];
  /** Whether a prerendered page can post a server action (`createFarmActionPageTest`). */
  postsActions?: (page: string) => Promise<boolean>;
  fs: typeof import("fs/promises");
  warn: (message: string) => void;
}): Promise<void> {
  const { outputDir, serverDir, pages, postsActions, fs, warn } = options;
  const read = (name: string, directory = outputDir) =>
    fs.readFile(path.join(directory, name), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  const routesSource = await read("_routes.json");
  const routes = routesSource && (JSON.parse(routesSource) as { exclude?: string[] });
  // Workers has no such file: it looks for an asset before it runs the worker.
  let excluded = routes ? (routes.exclude ?? []) : ["/*"];
  const isStatic = (page: string) => excluded.some((rule) => isExcludedFromWorker(page, rule));
  const sendToWorker = async (workerPages: readonly string[]) => {
    if (!routes || workerPages.length === 0) return;
    // A wildcard is the app's own, or a directory of assets.
    excluded = excluded.filter(
      (rule) => rule.endsWith("*") || !workerPages.some((page) => isExcludedFromWorker(page, rule)),
    );
    await fs.writeFile(
      path.join(outputDir, "_routes.json"),
      JSON.stringify({ ...routes, exclude: excluded }, null, 2),
    );
  };

  const runWorkerFirst = async (workerPages: readonly string[]) => {
    // `cloudflare.deployConfig: false` writes no Wrangler config.
    const source = workerPages.length > 0 && (await read("wrangler.json", serverDir));
    if (!source) return;
    const wrangler = JSON.parse(source) as { assets?: { run_worker_first?: boolean | string[] } };
    const existing = wrangler.assets?.run_worker_first;
    if (!wrangler.assets || existing === true) return;
    wrangler.assets.run_worker_first = addFarmWorkerFirstRules(existing || [], workerPages);
    await fs.writeFile(path.join(serverDir, "wrangler.json"), JSON.stringify(wrangler, null, 2));
  };

  if (postsActions) {
    const actionPages: string[] = [];
    for (const page of pages) {
      if (isStatic(page) && (await postsActions(page))) actionPages.push(page);
    }
    await (routes ? sendToWorker : runWorkerFirst)(actionPages);
  }

  const headers = await read("_headers");
  if (headers === null) return;
  const fitted = fitFarmCloudflareHeaderRules(headers, new Set(pages), isStatic);
  if (!fitted) return;
  await fs.writeFile(path.join(outputDir, "_headers"), fitted.source);
  if (fitted.otherRules > FARM_CLOUDFLARE_HEADER_RULE_LIMIT) {
    warn(
      `⚠️  This build has ${fitted.otherRules} header rules that belong to no prerendered page. ` +
        `Cloudflare applies the first ${FARM_CLOUDFLARE_HEADER_RULE_LIMIT} of _headers and skips the rest.`,
    );
  }
  await sendToWorker(fitted.unlisted);
  const withoutHeaders = fitted.unlisted.filter(isStatic).length;
  if (withoutHeaders > 0) {
    warn(
      `⚠️  Cloudflare serves ${withoutHeaders} prerendered page(s) without the headers Farm.js ` +
        `sets for them: it applies at most ${FARM_CLOUDFLARE_HEADER_RULE_LIMIT} header rules.`,
    );
  }
}
