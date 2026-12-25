import { createHash } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

/** The generated module that reads prerendered pages, beside the server entry that imports it. */
export const FARM_PRERENDERED_PAGES_MODULE_FILE = "farm-prerendered-pages.mjs";

/** Where a function keeps its copies of the prerendered pages, beside its entry. */
const FARM_PRERENDERED_PAGES_DIR = "farm-prerendered-pages";

/**
 * What the copies may add to a function. Platforms refuse a function that is too large: Netlify at
 * 50 MB zipped, and Vercel at 250 MB.
 */
export const FARM_PRERENDERED_PAGE_COPIES_LIMIT = 25 * 1024 * 1024;

const COPIES_AT_ONCE = 16;

/** A page the build wrote as HTML, at its public URL. */
export interface FarmPrerenderedPage {
  pathname: string;
  /** The page's file in the public output, such as `/about/index.html`. */
  fileName: string;
}

/**
 * Whether the platform answers a preset's prerendered pages from its CDN, out of reach of the
 * server function, so that the function needs its own copies.
 */
export function needsFarmPrerenderedPageCopies(preset: string): boolean {
  return preset === "vercel" || preset === "netlify";
}

/**
 * The module whose `readFarmPrerenderedPage(pathname)` resolves to the HTML visitors get at the URL
 * of a prerendered page, or to null. The server converts it for the page's Markdown instead of
 * rendering the page again, which fails when the page reads files of the build machine.
 *
 * Servers that send their static files read the page from them, Cloudflare's workers ask their
 * asset server, and functions read the copies `writeFarmPrerenderedPageCopies` makes.
 */
export function createFarmPrerenderedPagesModule(
  preset: string,
  pages: readonly FarmPrerenderedPage[],
): string {
  if (preset.startsWith("cloudflare")) {
    // Pages answers a missing file with the page at "/", so the worker asks for these URLs only.
    return `export const farmPrerenderedPages = new Set(${JSON.stringify(pages.map(({ pathname }) => pathname))})

export async function readFarmPrerenderedPage(pathname) {
  const assets = globalThis.__env__?.ASSETS
  if (!assets || !farmPrerenderedPages.has(pathname)) return null
  const response = await assets.fetch(new Request(new URL(pathname, "https://assets.local")))
  return response.status === 200 ? response.text() : null
}
`;
  }
  if (needsFarmPrerenderedPageCopies(preset)) {
    return `import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { gunzip } from "node:zlib"

const unzip = promisify(gunzip)

export async function readFarmPrerenderedPage(pathname) {
  const name = createHash("sha256").update(pathname).digest("hex")
  const directory = path.dirname(fileURLToPath(globalThis.__nitro_main__))
  try {
    return await unzip(await readFile(path.join(directory, ${JSON.stringify(FARM_PRERENDERED_PAGES_DIR)}, name + ".gz")))
  } catch {
    return null
  }
}
`;
  }
  return `import { getAsset, readAsset } from "#nitro/virtual/public-assets"

// A public index.html alone cannot establish that the page was prerendered.
const files = new Map(${JSON.stringify(pages.map(({ pathname, fileName }) => [pathname, fileName]))})

export async function readFarmPrerenderedPage(pathname) {
  const fileName = files.get(pathname)
  if (!fileName) return null
  try {
    const file = decodeURIComponent(fileName)
    return getAsset(file) ? await readAsset(file) : null
  } catch {
    return null
  }
}
`;
}

/**
 * Writes the copies a function reads, named by a hash of the URL a request gives, and returns how
 * many pages found no room within `maxBytes`. The server renders the Markdown of those on request.
 */
export async function writeFarmPrerenderedPageCopies(options: {
  pages: readonly FarmPrerenderedPage[];
  publicDir: string;
  functionDir: string;
  fs: typeof import("fs/promises");
  maxBytes?: number;
}): Promise<number> {
  const {
    pages,
    publicDir,
    functionDir,
    fs,
    maxBytes = FARM_PRERENDERED_PAGE_COPIES_LIMIT,
  } = options;
  if (pages.length === 0) return 0;
  const directory = path.join(functionDir, FARM_PRERENDERED_PAGES_DIR);
  await fs.mkdir(directory, { recursive: true });
  const compress = promisify(gzip);
  let bytes = 0;
  let written = 0;
  // In the build's order, so that every build of a site copies the same pages.
  for (let start = 0; start < pages.length; start += COPIES_AT_ONCE) {
    const copies = await Promise.all(
      pages.slice(start, start + COPIES_AT_ONCE).map(async ({ pathname, fileName }) => ({
        name: `${createHash("sha256").update(pathname).digest("hex")}.gz`,
        html: await compress(await fs.readFile(path.join(publicDir, fileName))),
      })),
    );
    const fitting = copies.filter(({ html }) => (bytes += html.byteLength) <= maxBytes);
    await Promise.all(
      fitting.map(({ name, html }) => fs.writeFile(path.join(directory, name), html)),
    );
    written += fitting.length;
    if (fitting.length < copies.length) break;
  }
  return pages.length - written;
}
