import { _withFarmResponseHeaders } from "../owned-response";
import type { FarmPlugin, FarmPluginContext } from "../plugin";
import type { FarmRequest, FarmResponse } from "../types";
import { pipeline, Readable, type Transform } from "node:stream";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { brotliCompress, constants, createBrotliCompress, createGzip, gzip } from "node:zlib";

type SupportedEncoding = "zstd" | "br" | "gzip";

type ZstdCompressFn = (
  buf: zlib.InputType,
  options: { params?: Record<number, number> },
  callback: (error: Error | null, result: Buffer) => void,
) => void;
type CreateZstdCompressFn = (options?: {
  flush?: number;
  params?: Record<number, number>;
}) => Transform;

const zlibRecord = zlib as unknown as {
  zstdCompress?: ZstdCompressFn;
  createZstdCompress?: CreateZstdCompressFn;
};
const zstdConstants = constants as unknown as Record<string, number | undefined>;
const nativeZstdSupported =
  typeof zlibRecord.zstdCompress === "function" &&
  typeof zlibRecord.createZstdCompress === "function" &&
  typeof zstdConstants.ZSTD_e_flush === "number" &&
  typeof zstdConstants.ZSTD_c_compressionLevel === "number";

let zstdSupportOverrideForTests: boolean | undefined;

/** Whether the current Node runtime exposes built-in zstd compression APIs. */
export function isZstdCompressionSupported(): boolean {
  return zstdSupportOverrideForTests ?? nativeZstdSupported;
}

/** @internal Override zstd feature detection in tests. */
export function _setZstdCompressionSupportedForTests(value: boolean | undefined): void {
  zstdSupportOverrideForTests = value;
}

const Q_VALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

function parseEncodingQuality(header: string): Map<string, number> {
  const qualities = new Map<string, number>();

  for (const item of header.split(",")) {
    const [rawEncoding, ...parameters] = item.trim().split(";");
    const encoding = rawEncoding?.trim().toLowerCase();
    if (!encoding) continue;

    let quality = 1;
    for (const parameter of parameters) {
      const [rawName, rawValue] = parameter.split("=", 2);
      if (rawName?.trim().toLowerCase() !== "q") continue;
      const value = rawValue?.trim() ?? "";
      quality = Q_VALUE.test(value) ? Number(value) : 0;
    }

    qualities.set(encoding, Math.max(qualities.get(encoding) ?? 0, quality));
  }

  return qualities;
}

function selectEncoding(header: string): SupportedEncoding | undefined {
  if (!header.trim()) return undefined;

  const qualities = parseEncodingQuality(header);
  const wildcard = qualities.get("*") ?? 0;
  const quality = (encoding: SupportedEncoding) => qualities.get(encoding) ?? wildcard;
  const zstd = isZstdCompressionSupported() ? quality("zstd") : 0;
  const brotli = quality("br");
  const gzip = quality("gzip");

  if (zstd <= 0 && brotli <= 0 && gzip <= 0) return undefined;
  if (zstd >= brotli && zstd >= gzip && zstd > 0) return "zstd";
  return brotli >= gzip ? "br" : "gzip";
}

// Media types worth a compressor pass, listed the way nginx and CDN configs do
// it: an allowlist. A denylist fails open, so a png, mp4, zip, xlsx or woff2
// response was piped through brotli for a byte count it cannot improve, and any
// newly minted binary type would keep doing that until someone remembered to
// deny it. Everything here is either plain text or a container of uncompressed
// bytes.
const COMPRESSIBLE_MEDIA_TYPES = new Set([
  "application/javascript",
  "application/json",
  "application/ndjson",
  "application/wasm",
  "application/x-ndjson",
  "application/xml",
  // Font formats that store raw glyph tables. `font/woff` and `font/woff2` are
  // deliberately absent: their payloads are already deflate and brotli streams.
  "application/vnd.ms-fontobject",
  "font/otf",
  "font/ttf",
]);

// Structured syntax suffixes (RFC 6839), so `image/svg+xml`,
// `application/atom+xml`, `application/manifest+json`,
// `application/problem+json` and friends compress without being enumerated.
const COMPRESSIBLE_MEDIA_TYPE_SUFFIXES = ["+json", "+xml"];

function isCompressibleMediaType(mediaType: string | undefined): boolean {
  // A missing or empty content-type says nothing about the bytes, and an
  // undeclared body is as likely to be an opaque download as it is to be text,
  // so it stays untouched: guessing wrong spends a whole compressor pass on
  // bytes that are already compressed. A route that wants its body compressed
  // only has to declare what it returns.
  if (!mediaType) return false;

  // Kept as an explicit skip even though the allowlist already excludes it: an
  // event stream is a long-lived pipe whose delivery unit is the event, not the
  // chunk, so putting a compressor in front of it makes timely delivery depend
  // on flush behavior for no size win. Leaving it out of the pipeline entirely
  // is the honest contract, and naming it here keeps that reasoning attached to
  // the decision if the allowlist ever grows a `text/*` exception.
  if (mediaType === "text/event-stream") return false;

  // text/html, text/css, text/plain, text/javascript, text/x-component, and the
  // rest of text/* are all worth compressing.
  if (mediaType.startsWith("text/")) return true;
  if (COMPRESSIBLE_MEDIA_TYPES.has(mediaType)) return true;
  return COMPRESSIBLE_MEDIA_TYPE_SUFFIXES.some((suffix) => mediaType.endsWith(suffix));
}

function isCompressionEligible(
  request: Request,
  response: Response,
  bufferedText: string | undefined,
): boolean {
  if (
    // Known buffered text proves a body without reading response.body, which
    // would create a lazy response's Web stream.
    (request.method !== "HEAD" && bufferedText === undefined && !response.body) ||
    response.status === 204 ||
    response.status === 205 ||
    response.status === 304 ||
    response.headers.has("content-encoding") ||
    response.headers.has("content-range") ||
    response.headers.get("cache-control")?.toLowerCase().includes("no-transform")
  ) {
    return false;
  }

  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  return isCompressibleMediaType(mediaType);
}

function appendVary(headers: Headers, value: string): void {
  const current = headers.get("vary");
  const values = current
    ? current
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
  if (values.includes("*")) return;
  if (!values.some((item) => item.toLowerCase() === value.toLowerCase())) {
    values.push(value);
  }
  headers.set("vary", values.join(", "));
}

// Dynamic responses need bounded compression work. Node defaults to quality
// 11 for Brotli, spending substantially more CPU for a small size gain; zstd
// level 3 matches its fast default tier.
const BROTLI_QUALITY = 5;
const ZSTD_LEVEL = 3;

// Below this size the encoder costs more than it saves: a health check or a
// small JSON answer took twice the CPU when compressed, and came out no smaller.
// `compression`, the middleware Express and `next start` use, draws the same line.
const MIN_COMPRESSED_BYTES = 1024;

// A complete body up to this size is read before choosing how to send it. A
// larger one, or one that is still open, keeps the streaming path.
const MAX_SETTLED_BODY_BYTES = 1024 * 1024;

// A proxied response (`return fetch(upstream)`, an external rewrite) carries the
// upstream's `Transfer-Encoding`. These answers are re-framed here, and a
// Content-Length beside it is a response Node's HTTP clients refuse.
function dropUpstreamFraming(headers: Headers): void {
  headers.delete("transfer-encoding");
}

function compressedHeaders(response: Response, encoding: SupportedEncoding): Headers {
  const headers = new Headers(response.headers);

  headers.set("content-encoding", encoding);
  headers.delete("content-length");
  dropUpstreamFraming(headers);
  appendVary(headers, "Accept-Encoding");

  const etag = headers.get("etag");
  if (etag && !etag.startsWith("W/")) {
    headers.set("etag", `W/${etag}`);
  }
  return headers;
}

type StoredShell = { readonly html: string };
type ShellEncodings = { html: string } & Partial<Record<SupportedEncoding, Promise<Buffer>>>;

const compressedShells = new WeakMap<StoredShell, ShellEncodings>();
const brotli = promisify(brotliCompress);
const gzipBuffer = promisify(gzip);
const zstdBuffer = nativeZstdSupported ? promisify(zlibRecord.zstdCompress!) : undefined;

function encodeText(text: string | Uint8Array, encoding: SupportedEncoding): Promise<Buffer> {
  const input = typeof text === "string" ? Buffer.from(text) : text;
  if (encoding === "zstd" && zstdBuffer) {
    return zstdBuffer(input, {
      params: { [zstdConstants.ZSTD_c_compressionLevel!]: ZSTD_LEVEL },
    });
  }
  return encoding === "br"
    ? brotli(input, { params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } })
    : gzipBuffer(input);
}

function getEncodedShell(shell: StoredShell, encoding: SupportedEncoding): Promise<Buffer> {
  let entry = compressedShells.get(shell);
  if (entry?.html !== shell.html) {
    entry = { html: shell.html };
    compressedShells.set(shell, entry);
  }
  const variants = entry;
  return (variants[encoding] ??= encodeText(shell.html, encoding).catch((error) => {
    delete variants[encoding];
    throw error;
  }));
}

// The caller proved the body is exactly this complete string or byte array, so
// there is nothing to flush early. Compressing it in one call skips the web/Node
// stream bridge and per-chunk flushes, which cost more than the compression
// itself for typical pages.
async function compressBufferedResponse(
  response: Response,
  text: string | Uint8Array,
  encoding: SupportedEncoding,
  ResponseClass: typeof Response,
  shell?: StoredShell,
): Promise<Response> {
  const headers = compressedHeaders(response, encoding);
  const reuse = shell && shell.html === text;
  const output = await (reuse ? getEncodedShell(shell, encoding) : encodeText(text, encoding));
  // A response reader can mutate its chunk. Keep the cached bytes private.
  // zlib allocates its output in a plain ArrayBuffer.
  const body = reuse
    ? new Uint8Array(output)
    : new Uint8Array(output.buffer as ArrayBuffer, output.byteOffset, output.byteLength);
  return new ResponseClass(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const TURN_ENDED = Symbol("turn ended");

type SettledBody =
  | { readonly complete: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | {
      readonly complete: false;
      readonly head: unknown[];
      readonly reader: ReadableStreamDefaultReader<unknown>;
      readonly next: Promise<ReadableStreamReadResult<unknown>> | undefined;
    };

// Reads what the body already holds without waiting on its producer. A string,
// JSON, or byte body is complete within the current turn of the event loop; a
// streaming render is still open when the turn ends and goes on unchanged.
async function readSettledBody(body: ReadableStream<unknown>): Promise<SettledBody> {
  const reader = body.getReader();
  const head: unknown[] = [];
  let size = 0;
  const turn = new Promise<typeof TURN_ENDED>((resolve) => setImmediate(resolve, TURN_ENDED));

  while (size <= MAX_SETTLED_BODY_BYTES) {
    const next = reader.read();
    let result: ReadableStreamReadResult<unknown> | typeof TURN_ENDED;
    try {
      result = await Promise.race([next, turn]);
    } catch {
      // The streaming path reports the source failure on the response body.
      return { complete: false, head, reader, next };
    }
    if (result === TURN_ENDED) return { complete: false, head, reader, next };
    if (result.done) {
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of head as Uint8Array[]) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { complete: true, bytes };
    }
    const chunk = result.value;
    // Anything but bytes is left to the streaming compressor, which accepts it.
    if (!ArrayBuffer.isView(chunk)) {
      head.push(chunk);
      break;
    }
    head.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    size += chunk.byteLength;
  }
  return { complete: false, head, reader, next: undefined };
}

// Replays the chunks read so far, then continues from the same reader.
function resumeBody(settled: Extract<SettledBody, { complete: false }>): ReadableStream<unknown> {
  let head = settled.head;
  let next = settled.next;
  const { reader } = settled;
  return new ReadableStream({
    async pull(controller) {
      if (head.length > 0) {
        for (const chunk of head) controller.enqueue(chunk);
        head = [];
        return;
      }
      const result = await (next ?? reader.read());
      next = undefined;
      if (result.done) controller.close();
      else controller.enqueue(result.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

async function compressUnbufferedResponse(
  response: Response,
  encoding: SupportedEncoding,
  ResponseClass: typeof Response,
): Promise<Response> {
  const settled = await readSettledBody(response.body!);
  if (!settled.complete) return compressResponse(response, encoding, resumeBody(settled));
  if (settled.bytes.byteLength >= MIN_COMPRESSED_BYTES) {
    return compressBufferedResponse(response, settled.bytes, encoding, ResponseClass);
  }

  const headers = new Headers(response.headers);
  dropUpstreamFraming(headers);
  headers.set("content-length", String(settled.bytes.byteLength));
  appendVary(headers, "Accept-Encoding");
  return new ResponseClass(settled.bytes, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function compressResponse(
  response: Response,
  encoding: SupportedEncoding,
  body: ReadableStream<unknown>,
): Response {
  // Both compressors must flush per chunk. Without an explicit flush mode brotli
  // buffers until its 4 MB window fills or the source ends, so a streaming SSR,
  // RSC, or NDJSON response delivers nothing to the client until it completes -
  // and `selectEncoding` prefers brotli on every tie, so that is the default
  // path for an ordinary browser.
  const compressor =
    encoding === "zstd" && zlibRecord.createZstdCompress
      ? zlibRecord.createZstdCompress({
          flush: zstdConstants.ZSTD_e_flush,
          params: { [zstdConstants.ZSTD_c_compressionLevel!]: ZSTD_LEVEL },
        })
      : encoding === "br"
        ? createBrotliCompress({
            flush: constants.BROTLI_OPERATION_FLUSH,
            params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
          })
        : createGzip({ flush: constants.Z_SYNC_FLUSH });
  const input = Readable.fromWeb(body as any);
  const output = pipeline(input, compressor, () => {
    // pipeline forwards source failures to the compressed body and destroys
    // the source when the response consumer cancels it. The web stream owns
    // observing the resulting destination error.
  });
  const headers = compressedHeaders(response, encoding);

  return new Response(Readable.toWeb(output) as ReadableStream<Uint8Array>, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function varyIdentityResponse(response: Response): Response {
  return _withFarmResponseHeaders(response, (headers) => appendVary(headers, "Accept-Encoding"));
}

/**
 * @internal Applies Farm's production response compression contract.
 * `bufferedText` is the complete body when the caller can prove it, as Farm can
 * for documents it buffered itself; streamed bodies keep per-chunk flushing.
 * `lazyBody` says the response has not created its Web body yet (a Node
 * FastResponse page), so there is no stream to cancel. Any other body is read
 * for as long as it is already complete: under 1 KB it is sent as it is, and a
 * larger complete body is compressed in one call. Either way the answer holds
 * the bytes and is built with `ResponseClass`: node-server passes srvx's
 * FastResponse, which writes them in one call with their Content-Length instead
 * of reading them back from a Web stream.
 */
export function compressFarmResponse(
  request: Request,
  response: Response,
  bufferedText?: string,
  lazyBody = false,
  shell?: StoredShell,
  ResponseClass: typeof Response = Response,
): Response | Promise<Response> {
  if (!isCompressionEligible(request, response, bufferedText)) return response;
  if (request.method === "HEAD") return varyIdentityResponse(response);

  const encoding = selectEncoding(request.headers.get("accept-encoding") ?? "");
  if (!encoding) return varyIdentityResponse(response);
  if (bufferedText === undefined) {
    return compressUnbufferedResponse(response, encoding, ResponseClass);
  }
  if (
    bufferedText.length < MIN_COMPRESSED_BYTES &&
    Buffer.byteLength(bufferedText) < MIN_COMPRESSED_BYTES
  ) {
    return varyIdentityResponse(response);
  }
  if (!lazyBody) response.body?.cancel().catch(() => {});
  return compressBufferedResponse(response, bufferedText, encoding, ResponseClass, shell);
}

export function createCompressionPlugin({
  beforeRequest: overrideBeforeRequest,
  afterResponse: overrideAfterResponse,
}: {
  /**
   * Registers the flat `beforeRequest` hook, which only `farm dev` calls; production never runs
   * it. Use `runtime.before` in a plugin of your own for work that must also run in production.
   */
  beforeRequest?: (
    req: FarmRequest,
    res: FarmResponse,
    context: FarmPluginContext,
  ) => void | Promise<void>;
  /**
   * Registers the flat `afterResponse` hook, which only `farm dev` calls; production never runs
   * it. Use `runtime.after` in a plugin of your own for work that must also run in production.
   */
  afterResponse?: (
    req: FarmRequest,
    res: FarmResponse,
    context: FarmPluginContext,
  ) => void | Promise<void>;
} = {}): FarmPlugin {
  return {
    name: "farm:compression",
    enforce: "post",

    runtime: {
      after({ request, response, isProd }) {
        if (!isProd) return;
        return compressFarmResponse(request, response);
      },
    },

    async beforeRequest(req, res, context) {
      if (overrideBeforeRequest) {
        await overrideBeforeRequest(req, res, context);
      }
    },

    async afterResponse(req, res, context) {
      if (overrideAfterResponse) {
        await overrideAfterResponse(req, res, context);
      }
    },
  };
}
