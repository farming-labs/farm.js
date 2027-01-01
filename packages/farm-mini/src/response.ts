import { hash } from "node:crypto";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import type { Markdown } from "./markdown.js";
import { utf8 } from "./node-writer.js";

export const CACHE_CONTROL = "public, max-age=0, must-revalidate";

const compress = {
  // Level 5 takes under a millisecond for a page. Level 11 is about 11% smaller and takes 30 ms.
  br: (body: Buffer) =>
    brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
  gzip: (body: Buffer) => gzipSync(body),
};

/** A whole response, for node:http or as a Web Response. */
export interface Answer {
  status: number;
  headers: Record<string, string | number>;
  body?: Buffer | undefined;
}

/** A finished body with the headers that describe it. */
export interface PublicFile {
  body: Buffer;
  headers: Record<string, string | number>;
  tag: string;
  /** The source of a Markdown body, for partial reads. */
  markdown?: Markdown;
  br?: PublicFile;
  gzip?: PublicFile;
}

export function publicFile(
  content: string | Buffer,
  mime: string,
  { Vary, ...headers }: { Vary?: string; [name: string]: string } = {},
): PublicFile {
  const body = typeof content === "string" ? utf8(content) : content;
  const tag = '"' + hash("sha256", body, "base64url") + '"';
  return {
    body,
    tag,
    headers: {
      "Content-Type": mime + "; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
      ETag: tag,
      Vary: Vary ? Vary + ", Accept-Encoding" : "Accept-Encoding",
      ...headers,
    },
  };
}

/** The weight of each name in an Accept header. An invalid weight refuses the name. */
function readWeights(accept: string) {
  const weights = new Map<string, number>();
  for (const range of accept.toLowerCase().split(",")) {
    const [name, ...params] = range.split(";").map((part) => part.trim());
    const q = params.find((part) => part.startsWith("q="))?.slice(2) ?? "1";
    const weight = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(q) ? Number(q) : 0;
    weights.set(name!, Math.max(weights.get(name!) ?? 0, weight));
  }
  return weights;
}

function preferredEncoding(accept: string) {
  // Browsers send no weights, so most requests need no parsing.
  if (!accept.includes(";")) {
    return /\bbr\b/i.test(accept) ? "br" : /\bgzip\b/i.test(accept) ? "gzip" : undefined;
  }
  const weights = readWeights(accept);
  const br = weights.get("br") ?? 0;
  const gzip = weights.get("gzip") ?? 0;
  const best = Math.max(br, gzip);
  if (!best || best < (weights.get("identity") ?? 0)) return;
  return br === best ? "br" : "gzip";
}

/** Pick the copy a client prefers. Each encoding is compressed once, on its first request. */
export function encode(file: PublicFile, accept: string | undefined): PublicFile {
  const name = accept && file.body.length >= 1024 && preferredEncoding(accept);
  if (!name) return file;
  const ready = file[name];
  if (ready) return ready;
  const body = compress[name](file.body);
  const tag = file.tag.slice(0, -1) + "-" + name + '"';
  const headers = { ...file.headers, "Content-Encoding": name, "Content-Length": body.length };
  return (file[name] = { body, tag, headers: { ...headers, ETag: tag } });
}

export function matches(value: string, tag: string) {
  return value === "*" || value.split(",").some((item) => item.trim().replace(/^W\//, "") === tag);
}

// Match an explicit Markdown preference. A browser wildcard alone means HTML.
export function prefersMarkdown(accept?: string) {
  if (accept === "text/markdown") return true;
  if (!accept || accept === "text/html" || !/text\/markdown/i.test(accept)) return false;
  const weights = readWeights(accept);
  const markdown = weights.get("text/markdown") ?? 0;
  const html = weights.get("text/html") ?? weights.get("text/*") ?? weights.get("*/*") ?? 0;
  return markdown > 0 && markdown >= html;
}
