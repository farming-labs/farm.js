import { hash } from "node:crypto";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import type { Markdown } from "./markdown.js";
import { utf8 } from "./node-writer.js";

export const CACHE_CONTROL = "public, max-age=0, must-revalidate";

const encodings = [
  {
    name: "br",
    // Skip an encoding the client refuses with q=0.
    accepted: /(?:^|,)\s*br\s*(?:;\s*q=(?!0(?:\.0*)?\s*(?:,|$))[\d.]+\s*)?(?:,|$)/i,
    // Level 5 takes under a millisecond for a page. Level 11 is about 11% smaller and takes 30 ms.
    compress: (body: Buffer) =>
      brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
  },
  {
    name: "gzip",
    accepted: /(?:^|,)\s*gzip\s*(?:;\s*q=(?!0(?:\.0*)?\s*(?:,|$))[\d.]+\s*)?(?:,|$)/i,
    compress: (body: Buffer) => gzipSync(body),
  },
] as const;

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

/** Pick the copy a client accepts. Each encoding is compressed once, on its first request. */
export function encode(file: PublicFile, accept: string | undefined): PublicFile {
  if (!accept || file.body.length < 1024) return file;
  for (const { name, accepted, compress } of encodings) {
    if (!accepted.test(accept)) continue;
    const ready = file[name];
    if (ready) return ready;
    const body = compress(file.body);
    const tag = file.tag.slice(0, -1) + "-" + name + '"';
    const headers = { ...file.headers, "Content-Encoding": name, "Content-Length": body.length };
    return (file[name] = { body, tag, headers: { ...headers, ETag: tag } });
  }
  return file;
}

export function matches(value: string, tag: string) {
  return value === "*" || value.split(",").some((item) => item.trim().replace(/^W\//, "") === tag);
}

// Match an explicit Markdown preference. A browser wildcard alone means HTML.
export function prefersMarkdown(accept?: string) {
  if (accept === "text/markdown") return true;
  if (!accept || accept === "text/html" || !/text\/markdown/i.test(accept)) return false;
  let markdown = 0;
  let html = -1;
  let text = -1;
  let any = 0;
  for (const range of accept.toLowerCase().split(",")) {
    const [type, ...params] = range.split(";").map((part) => part.trim());
    const weight = params.find((part) => part.startsWith("q="))?.slice(2);
    const q =
      weight === undefined
        ? 1
        : /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(weight)
          ? Number(weight)
          : 0;
    if (type === "text/markdown") markdown = Math.max(markdown, q);
    if (type === "text/html") html = Math.max(html, q);
    if (type === "text/*") text = Math.max(text, q);
    if (type === "*/*") any = Math.max(any, q);
  }
  return markdown > 0 && markdown >= (html >= 0 ? html : text >= 0 ? text : any);
}
