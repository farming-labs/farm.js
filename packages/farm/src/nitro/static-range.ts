import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Rollup } from "vite";
import { ENCODING_SUFFIXES, selectEncoding } from "../accept-encoding";
import { FARM_NATIVE_TREE_CONTENT_TYPE } from "../mobile/native-tree-type";

/**
 * Nitro's public file handler (`nitro/dist/runtime/internal/static.mjs` in the pinned release)
 * with single byte-range requests (RFC 9110 14). The pinned handler answers `Range` with the
 * whole file and no `Accept-Ranges`, so Safari, iOS Messages and other players that probe a
 * video with `Range: bytes=0-1` play nothing from a self-hosted server.
 *
 * The range code follows nitrojs/nitro#5065. When upgrading Nitro, check both range
 * handling and precompressed asset negotiation before dropping this override.
 */
export const FARM_NITRO_STATIC_HANDLER_SOURCE = `import { HTTPError, defineHandler } from "h3";
import { decodePath, joinURL, withLeadingSlash, withoutTrailingSlash } from "ufo";
import { getAsset, isPublicAssetURL, readAsset } from "#nitro/virtual/public-assets";
const METHODS = new Set(["HEAD", "GET"]);
const suffixes = ${JSON.stringify(ENCODING_SUFFIXES)};
const encodings = Object.keys(suffixes);
const selectEncoding = ${selectEncoding.toString()};
const RANGE_RE = /^bytes=(\\d*)-(\\d*)$/i;
export default defineHandler((event) => {
	if (event.req.method && !METHODS.has(event.req.method)) {
		return;
	}
	const pathname = decodePath(withLeadingSlash(withoutTrailingSlash(event.url.pathname)));
	let id = pathname;
	let asset;
	for (const file of [pathname, joinURL(pathname, "index.html")]) {
		const original = getAsset(file);
		const available = original?.encoding ? [] : encodings.filter((name) => getAsset(file + suffixes[name]));
		const encoding = available.length && !(original && event.req.headers.has("range"))
			? selectEncoding(event.req.headers.get("accept-encoding") || "", available)
			: undefined;
		if (!encoding && !original) continue;
		if (available.length) event.res.headers.append("Vary", "Accept-Encoding");
		id = encoding ? file + suffixes[encoding] : file;
		asset = encoding ? getAsset(id) : original;
		break;
	}
	if (!asset) {
		if (isPublicAssetURL(id)) {
			event.res.headers.delete("Cache-Control");
			throw new HTTPError({ status: 404 });
		}
		return;
	}
	const mtimeDate = new Date(asset.mtime);
	// RFC 9110 13.2.2 steps 1-2, ahead of any 304 or range: a failed If-Match (strong comparison),
	// or without it an If-Unmodified-Since older than the file, is 412. An invalid date is ignored.
	const ifMatch = event.req.headers.get("if-match");
	const ifUnmodifiedSince = event.req.headers.get("if-unmodified-since");
	const preconditionFailed = ifMatch !== null
		? !etagListMatches(ifMatch, asset.etag, true)
		: Boolean(ifUnmodifiedSince && asset.mtime && Math.floor(mtimeDate.getTime() / 1000) > Math.floor(new Date(ifUnmodifiedSince).getTime() / 1000));
	if (preconditionFailed) {
		event.res.headers.delete("Cache-Control");
		throw new HTTPError({ status: 412 });
	}
	// RFC 9110 13.2.2: If-None-Match (weak comparison) wins; If-Modified-Since only applies without it.
	const ifNoneMatch = event.req.headers.get("if-none-match");
	const ifModifiedSince = event.req.headers.get("if-modified-since");
	const notModified = ifNoneMatch !== null
		? etagListMatches(ifNoneMatch, asset.etag)
		: Boolean(ifModifiedSince && asset.mtime && Math.floor(mtimeDate.getTime() / 1000) <= Math.floor(new Date(ifModifiedSince).getTime() / 1000));
	if (notModified) {
		if (asset.etag) {
			event.res.headers.set("ETag", asset.etag);
		}
		if (asset.mtime) {
			event.res.headers.set("Last-Modified", mtimeDate.toUTCString());
		}
		event.res.status = 304;
		event.res.statusText = "Not Modified";
		return "";
	}
	if (asset.type) {
		event.res.headers.set("Content-Type", asset.type);
	}
	if (asset.etag && !event.res.headers.has("ETag")) {
		event.res.headers.set("ETag", asset.etag);
	}
	if (asset.mtime && !event.res.headers.has("Last-Modified")) {
		event.res.headers.set("Last-Modified", mtimeDate.toUTCString());
	}
	if (asset.encoding && !event.res.headers.has("Content-Encoding")) {
		event.res.headers.set("Content-Encoding", asset.encoding);
	}
	let range;
	if (!asset.encoding && asset.size > 0) {
		event.res.headers.set("Accept-Ranges", "bytes");
		// If-Range needs a strong validator match (RFC 9110 13.1.5).
		const ifRange = event.req.headers.get("if-range");
		if (event.req.method === "GET" && (!ifRange || (ifRange === asset.etag && !ifRange.startsWith("W/")))) {
			range = parseRange(event.req.headers.get("range") || "", asset.size);
		}
	}
	if (range === "unsatisfiable") {
		event.res.headers.delete("Cache-Control");
		throw new HTTPError({ status: 416, headers: { "Content-Range": \`bytes */\${asset.size}\` } });
	}
	if (asset.size > 0 && !event.res.headers.has("Content-Length")) {
		event.res.headers.set("Content-Length", asset.size.toString());
	}
	if (!range) {
		return readAsset(id);
	}
	return Promise.resolve(readAsset(id)).then((data) => {
		if (!(data instanceof Uint8Array)) {
			return data;
		}
		event.res.status = 206;
		event.res.headers.set("Content-Range", \`bytes \${range.start}-\${range.end}/\${asset.size}\`);
		event.res.headers.set("Content-Length", String(range.end - range.start + 1));
		return data.subarray(range.start, range.end + 1);
	});
});
function etagListMatches(header, etag, strong = false) {
	const tags = header.split(",").map((tag) => tag.trim());
	if (tags.includes("*")) {
		return true;
	}
	if (!etag) {
		return false;
	}
	// Strong comparison (If-Match): a weak tag never matches, on either side.
	if (strong) {
		return !etag.startsWith("W/") && tags.includes(etag);
	}
	const opaque = etag.replace(/^W\\//, "");
	return tags.some((tag) => tag.replace(/^W\\//, "") === opaque);
}
// One "bytes=" range; anything else (several ranges, other units) gets the whole file.
function parseRange(header, size) {
	const match = RANGE_RE.exec(header);
	if (!match) {
		return;
	}
	const [, startStr, endStr] = match;
	if (!startStr) {
		if (!endStr) {
			return;
		}
		const suffix = Number(endStr);
		if (suffix === 0) {
			return "unsatisfiable";
		}
		return { start: Math.max(size - suffix, 0), end: size - 1 };
	}
	const start = Number(startStr);
	if (endStr && Number(endStr) < start) {
		return;
	}
	if (start >= size) {
		return "unsatisfiable";
	}
	return { start, end: endStr ? Math.min(Number(endStr), size - 1) : size - 1 };
}
`;

/**
 * Serves {@link FARM_NITRO_STATIC_HANDLER_SOURCE} in place of Nitro's static handler, under the
 * same module id, so its `h3`, `ufo` and `#nitro/virtual/*` imports resolve as Nitro's own do.
 * Only presets that serve public files from the server (`serveStatic`) import that handler.
 *
 * With `canonicalPages`, the prerendered pages, the handler first answers each page's other slash
 * spelling with a 308 to the canonical URL, keeping the query. It compares the exact request
 * pathname, so the canonical URL itself is always served. A request at a page's URL that asks for
 * Markdown (`Accept` names `text/markdown` or `text/plain`, as on Vercel) skips the file, so the
 * server negotiates it as it would for a page that renders on request. The file's HTML is sent
 * with `Vary: Accept`, since that URL now answers either. With `nativeScreens`, a mobile app that
 * asks for the page's native views skips the file too.
 */
export function createNitroStaticRangePlugin(
  nitroPackageEntry: string,
  canonicalPages: readonly string[] = [],
  { nativeScreens = false }: { nativeScreens?: boolean } = {},
): Rollup.Plugin {
  const pages = [...new Set(canonicalPages.filter((url) => !url.startsWith("//")))];
  const redirects = pages
    .filter((url) => url !== "/")
    .map((url) => [url.endsWith("/") ? url.slice(0, -1) : url + "/", url]);
  const original = "?farm-static-handler";
  const handlerFile = path.join(path.dirname(nitroPackageEntry), "internal", "static.mjs");
  const handlerIds = new Set([toPosix(handlerFile)]);
  try {
    handlerIds.add(toPosix(realpathSync(handlerFile)));
  } catch {
    // Nitro without this file has another static handler; the hook then never matches.
  }
  return {
    name: "farm:nitro-static-range",
    resolveId(id) {
      if (id.endsWith(original) && handlerIds.has(id.slice(0, -original.length))) return id;
      return null;
    },
    load: {
      filter: { id: /[\\/]internal[\\/]static\.mjs(?:\?.*)?$/ },
      handler(id) {
        const file = id.split("?", 1)[0];
        if (!handlerIds.has(toPosix(file))) return null;
        if (pages.length && !id.endsWith(original)) {
          // Nitro matches route rules without the trailing slash. Match the actual URL before
          // its file handler tries both the directory and its index.
          return `import serve from ${JSON.stringify(toPosix(file) + original)};
const redirects = new Map(${JSON.stringify(redirects)});
const pages = new Set(${JSON.stringify(pages)});
const MARKDOWN_ACCEPT = /text\\/(?:markdown|plain)/i;${
            nativeScreens
              ? `
const NATIVE_ACCEPT = ${JSON.stringify(FARM_NATIVE_TREE_CONTENT_TYPE)};`
              : ""
          }
export default function(event) {
  const url = new URL(event.req.url);
  const target = redirects.get(url.pathname);
  if (target !== undefined) return new Response(null, { status: 308, headers: { Location: target + url.search } });
  if (pages.has(url.pathname)) {
    const accept = event.req.headers.get("accept") || "";
    if (MARKDOWN_ACCEPT.test(accept)${nativeScreens ? " || accept.includes(NATIVE_ACCEPT)" : ""}) return;
    event.res.headers.append("Vary", "Accept");
  }
  return serve(event);
}`;
        }
        // A Nitro that answers ranges itself keeps its own handler.
        const source = readFileSync(file, "utf8");
        if (source.includes("Accept-Ranges")) return adaptNitroStaticHandler(source);
        return FARM_NITRO_STATIC_HANDLER_SOURCE;
      },
    },
  };
}

/**
 * Farm's changes to a handler of Nitro's that answers ranges itself:
 * - Nitro breaks a tie between encodings by the order of its table, Brotli first. Farm's order
 *   gives a browser that accepts both the zstd copy the build wrote.
 * - Nitro answers a range for a file with compressed copies with a whole compressed copy. Farm
 *   answers it from the original file.
 * - Nitro streams a range, and Bun drops `Content-Length` from a streamed response. A short range
 *   is read whole, so the `bytes=0-1` a player probes a video with keeps its length.
 */
function adaptNitroStaticHandler(source: string): string {
  const changes: Array<[string | RegExp, string]> = [
    [
      /const Encodings = \{[^}]*\};/,
      `const Encodings = ${JSON.stringify({ ...ENCODING_SUFFIXES, identity: "" })};`,
    ],
    [
      'getEncodings(event.req.headers.get("accept-encoding") || "")',
      'event.req.headers.has("range") ? [""] : getEncodings(event.req.headers.get("accept-encoding") || "")',
    ],
    [
      "range ? readAsset(id, range) : readAsset(id)",
      `!range ? readAsset(id) : range.end - range.start >= ${1024 * 1024} ? readAsset(id, range) : Promise.resolve(readAsset(id, range)).then((data) => data instanceof ReadableStream ? new Response(data).bytes() : data)`,
    ],
  ];
  return changes.reduce((code, [from, to]) => {
    const next = code.replace(from, () => to);
    if (next === code) {
      throw new Error(
        `[Farm.js] Nitro's static file handler changed (${from}). Report the installed Nitro version.`,
      );
    }
    return next;
  }, source);
}

function toPosix(file: string): string {
  return file.split(path.sep).join("/");
}
