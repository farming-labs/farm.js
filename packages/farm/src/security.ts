import { _markFarmOwnedResponse, _withFarmResponseHeaders } from "./owned-response";
import { _resolveCurrentCspNonce } from "./server/request-bridge";

export type FarmCspDirectiveValue = string | readonly string[] | boolean | null | undefined;

export type FarmCspDirectives = Readonly<Record<string, FarmCspDirectiveValue>>;

export interface FarmCspOptions {
  /** A pre-serialized CSP value. Cannot be combined with directives. */
  policy?: string;
  /** CSP directives using camelCase or kebab-case names. */
  directives?: FarmCspDirectives;
  /** Emit Content-Security-Policy-Report-Only instead of enforcing the policy. */
  reportOnly?: boolean;
  /**
   * Generate a fresh nonce for every dynamic HTML response and per-page
   * script hashes for prerendered HTML. Farm adds the matching sources to the
   * governing script directive. Only Farm's own scripts, the renderer's
   * streaming scripts, and scripts the app gives `getCspNonce()` carry the
   * nonce (or get a hash); every other script element loses its nonce.
   */
  nonce?: boolean;
}

export type FarmCspConfig = string | FarmCspOptions;

export interface FarmSecurityConfig {
  /** App-wide CSP for dynamic responses and prerendered output. */
  csp?: FarmCspConfig | false;
  /** @deprecated Use csp. */
  contentSecurityPolicy?: never;
}

export interface ResolvedFarmCspConfig {
  value: string;
  reportOnly: boolean;
  nonce: boolean;
}

export interface ResolvedFarmSecurityConfig {
  csp: ResolvedFarmCspConfig | false;
}

export function resolveFarmSecurityConfig(
  input: FarmSecurityConfig | ResolvedFarmSecurityConfig | undefined,
): ResolvedFarmSecurityConfig {
  if (input === undefined) return { csp: false };
  if (!isPlainRecord(input)) {
    throw new TypeError("security must be an object containing the csp option.");
  }
  if (Object.prototype.hasOwnProperty.call(input, "contentSecurityPolicy")) {
    throw new TypeError(
      "security.contentSecurityPolicy is not supported. Use security.csp instead.",
    );
  }

  const csp = input.csp;
  if (csp === undefined || csp === false) return { csp: false };

  if (typeof csp === "string") {
    return {
      csp: {
        value: validateSerializedCsp(csp),
        reportOnly: false,
        nonce: false,
      },
    };
  }

  if (!isPlainRecord(csp)) {
    throw new TypeError("security.csp must be a policy string, false, or an options object.");
  }

  const reportOnly = validateReportOnly(csp.reportOnly);
  const nonce = validateNonce(csp.nonce);
  if (Object.prototype.hasOwnProperty.call(csp, "value")) {
    if (
      Object.prototype.hasOwnProperty.call(csp, "policy") ||
      Object.prototype.hasOwnProperty.call(csp, "directives")
    ) {
      throw new TypeError(
        "Resolved security.csp values cannot include policy or directives options.",
      );
    }
    return {
      csp: {
        value: validateSerializedCsp(csp.value),
        reportOnly,
        nonce,
      },
    };
  }

  const { policy, directives } = csp;
  if (policy !== undefined && directives !== undefined) {
    throw new TypeError("security.csp accepts either policy or directives, not both.");
  }
  if (policy === undefined && directives === undefined) {
    throw new TypeError("security.csp requires a policy string or directives object.");
  }

  return {
    csp: {
      value:
        policy !== undefined
          ? validateSerializedCsp(policy)
          : serializeFarmCspDirectives(directives as FarmCspDirectives),
      reportOnly,
      nonce,
    },
  };
}

export function serializeFarmCspDirectives(directives: FarmCspDirectives): string {
  if (!isPlainRecord(directives)) {
    throw new TypeError("security.csp.directives must be an object.");
  }
  const serialized: string[] = [];
  const normalizedNames = new Set<string>();

  for (const [configuredName, configuredValue] of Object.entries(directives)) {
    if (configuredValue === false || configuredValue === null || configuredValue === undefined) {
      continue;
    }

    const name = normalizeDirectiveName(configuredName);
    if (normalizedNames.has(name)) {
      throw new TypeError(`security.csp contains the duplicate directive ${JSON.stringify(name)}.`);
    }
    normalizedNames.add(name);

    const values =
      configuredValue === true
        ? []
        : (Array.isArray(configuredValue) ? configuredValue : [configuredValue]).map(
            validateDirectiveValue,
          );
    serialized.push(values.length > 0 ? `${name} ${values.join(" ")}` : name);
  }

  if (serialized.length === 0) {
    throw new TypeError("security.csp.directives must contain at least one enabled directive.");
  }
  return serialized.join("; ");
}

export function getFarmSecurityHeader(
  security: ResolvedFarmSecurityConfig,
  nonce?: string,
): { key: string; value: string } | undefined {
  if (!security.csp) return undefined;
  if (security.csp.nonce && !nonce) return undefined;
  return {
    key: security.csp.reportOnly
      ? "Content-Security-Policy-Report-Only"
      : "Content-Security-Policy",
    value: nonce ? applyFarmCspNonceToPolicy(security.csp.value, nonce) : security.csp.value,
  };
}

export function createFarmCspNonce(security: ResolvedFarmSecurityConfig): string | undefined {
  if (!security.csp || !security.csp.nonce) return undefined;
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export function applyFarmCspNonceToPolicy(policy: string, nonce: string): string {
  validateCspNonce(nonce);
  return applyFarmCspScriptSourcesToPolicy(policy, [`'nonce-${nonce}'`]);
}

export function applyFarmCspHashesToPolicy(policy: string, hashes: readonly string[]): string {
  const sources = hashes.map((hash) => {
    if (!/^sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}$/.test(hash)) {
      throw new TypeError(`Invalid CSP script hash: ${JSON.stringify(hash)}.`);
    }
    return `'${hash}'`;
  });
  return applyFarmCspScriptSourcesToPolicy(policy, sources);
}

function applyFarmCspScriptSourcesToPolicy(policy: string, sources: readonly string[]): string {
  const uniqueSources = [...new Set(sources)];
  if (uniqueSources.length === 0) return policy;
  const segments = policy
    .split(";")
    .map((segment) => segment.trim())
    .filter(Boolean);
  const names = segments.map((segment) => segment.split(/\s+/, 1)[0]!.toLowerCase());
  const governingName = names.includes("script-src-elem")
    ? "script-src-elem"
    : names.includes("script-src")
      ? "script-src"
      : names.includes("default-src")
        ? "default-src"
        : undefined;

  if (!governingName) return `${policy}; script-src ${uniqueSources.join(" ")}`;
  return segments
    .map((segment, index) => {
      if (names[index] !== governingName) return segment;
      const existing = new Set(segment.split(/\s+/));
      const missing = uniqueSources.filter((source) => !existing.has(source));
      return missing.length > 0 ? `${segment} ${missing.join(" ")}` : segment;
    })
    .join("; ");
}

/**
 * Stamp `nonce` on every script element in `html`. Only for markup Farm
 * generates itself: app and renderer output must never pass through here,
 * or an injected script would receive the nonce.
 */
export function addFarmCspNonceToScriptTags(html: string, nonce: string): string {
  validateCspNonce(nonce);
  return createFarmScriptTagRewriter((tag) => stampScriptTag(tag, nonce)).write(html, true);
}

/**
 * Stamp the nonce of the response being rendered on Farm-generated `html`.
 * Returns `html` unchanged outside nonce mode.
 */
export function stampFarmCspNonce(
  html: string,
  nonce: string | undefined = _resolveCurrentCspNonce(),
): string {
  return nonce && html ? addFarmCspNonceToScriptTags(html, nonce) : html;
}

/**
 * Swap a build-time `marker` nonce for the nonce of the response being sent.
 * Farm renders HTML it stores and serves again (precompiled docs) with a
 * secret marker in place of a nonce; only script elements carrying exactly
 * that marker get the response nonce, and every other nonce is left for the
 * response filter to strip.
 */
export function replaceFarmCspNonceMarker(
  html: string,
  marker: string,
  nonce: string | undefined = _resolveCurrentCspNonce(),
): string {
  validateCspNonce(marker);
  if (nonce) validateCspNonce(nonce);
  return createFarmScriptTagRewriter((tag) => {
    const range = findScriptTagAttributeRange(tag, "nonce");
    if (!range || readAttributeValue(tag.slice(range.start, range.end)) !== marker) return tag;
    return nonce ? stampScriptTag(tag, nonce) : stripScriptNonceAttribute(tag);
  }).write(html, true);
}

/** Keep `nonce` only on script elements that already carry it; strip every other nonce. */
export function filterFarmCspNonces(html: string, nonce: string): string {
  return createFarmCspNonceRewriter(nonce).write(html, true);
}

export function removeFarmCspNoncesFromScriptTags(html: string): string {
  return createFarmScriptTagRewriter(stripScriptNonceAttribute).write(html, true);
}

/**
 * Hashes of the inline scripts in `html` that carry a nonce attribute: the
 * scripts the response nonce filter kept, which are Farm's own and the ones
 * the app opted in with `getCspNonce()`.
 */
export async function createFarmCspScriptHashes(html: string): Promise<string[]> {
  const hashes: string[] = [];
  const seen = new Set<string>();
  for (const content of collectFarmInlineScriptContents(html)) {
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(content),
    );
    let binary = "";
    for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
    const hash = `sha256-${globalThis.btoa(binary)}`;
    if (!seen.has(hash)) {
      seen.add(hash);
      hashes.push(hash);
    }
  }
  return hashes;
}

export async function applyFarmCspHashesToHtml(
  html: string,
  security: ResolvedFarmSecurityConfig,
): Promise<{ html: string; header: { key: string; value: string } } | undefined> {
  if (!security.csp || !security.csp.nonce) return undefined;
  const hashes = await createFarmCspScriptHashes(html);
  const staticHtml = removeFarmCspNoncesFromScriptTags(html);
  return {
    html: staticHtml,
    header: {
      key: security.csp.reportOnly
        ? "Content-Security-Policy-Report-Only"
        : "Content-Security-Policy",
      value: applyFarmCspHashesToPolicy(security.csp.value, hashes),
    },
  };
}

/**
 * Send `response` with the nonce policy. `nonce` is the one the response was
 * rendered with: script elements that carry it keep it, and every other
 * script element loses its nonce attribute, so markup injected into the page
 * can never run under the policy.
 */
export function applyFarmCspNonceToResponse(
  response: Response,
  security: ResolvedFarmSecurityConfig,
  nonce: string | undefined = createFarmCspNonce(security),
): Response {
  if (!security.csp || !security.csp.nonce || !nonce) return response;
  if (!response.headers.get("content-type")?.toLowerCase().includes("text/html")) return response;

  const securityHeader = getFarmSecurityHeader(security, nonce)!;

  if (!response.body) {
    return _withFarmResponseHeaders(response, (headers) => {
      headers.set(securityHeader.key, securityHeader.value);
      headers.delete("content-length");
    });
  }

  const headers = new Headers(response.headers);
  headers.set(securityHeader.key, securityHeader.value);
  headers.delete("content-length");

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const rewriter = createFarmCspNonceRewriter(nonce);
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const output = rewriter.write(decoder.decode(chunk, { stream: true }));
        if (output) controller.enqueue(encoder.encode(output));
      },
      flush(controller) {
        const output = rewriter.write(decoder.decode(), true);
        if (output) controller.enqueue(encoder.encode(output));
      },
    }),
  );

  // The nonce rewrite replaces the body, so this is a new Response Farm owns.
  return _markFarmOwnedResponse(
    new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
  );
}

/**
 * Whether a resolved CSP would block the inline scripts the framework injects
 * into SSR documents (theme bootstrap, hydration bootstraps).
 *
 * Without nonce mode, those scripts carry no nonce and their content varies
 * per page, so a static hash cannot allow them either. They run only when the
 * governing directive (`script-src-elem`, then `script-src`, then
 * `default-src`) allows `'unsafe-inline'` and lists no nonce, hash, or
 * `'strict-dynamic'` source: browsers ignore `'unsafe-inline'` as soon as any
 * of those is present. A policy with no script-governing directive does not
 * restrict inline scripts, so it is not flagged. Nonce mode handles this at
 * response time and therefore never reports the static policy as blocking.
 */
export function farmCspBlocksFrameworkInlineScripts(security: ResolvedFarmSecurityConfig): boolean {
  if (!security.csp) return false;
  if (security.csp.nonce) return false;

  const directives = parseCspDirectives(security.csp.value);
  const governing =
    directives.get("script-src-elem") ??
    directives.get("script-src") ??
    directives.get("default-src");
  if (!governing) return false;

  const sources = governing.map((source) => source.toLowerCase());
  const disablesUnsafeInline = sources.some(
    (value) =>
      value === "'strict-dynamic'" ||
      value.startsWith("'nonce-") ||
      value.startsWith("'sha256-") ||
      value.startsWith("'sha384-") ||
      value.startsWith("'sha512-"),
  );
  return !sources.includes("'unsafe-inline'") || disablesUnsafeInline;
}

function parseCspDirectives(value: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const segment of value.split(";")) {
    const parts = segment.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const name = parts[0]!.toLowerCase();
    if (!directives.has(name)) directives.set(name, parts.slice(1));
  }
  return directives;
}

function normalizeDirectiveName(value: string): string {
  const name = value
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new TypeError(`Invalid security.csp directive name: ${JSON.stringify(value)}.`);
  }
  return name;
}

function validateDirectiveValue(value: string): string {
  if (typeof value !== "string") {
    throw new TypeError("security.csp directive values must be strings or booleans.");
  }
  const normalized = value.trim();
  if (!normalized || /[;\r\n]/.test(normalized) || normalized.includes("\0")) {
    throw new TypeError(`Invalid security.csp directive value: ${JSON.stringify(value)}.`);
  }
  return normalized;
}

function validateSerializedCsp(value: unknown): string {
  if (typeof value !== "string") {
    throw new TypeError("security.csp policy must be a non-empty single-line string.");
  }
  const normalized = value.trim().replace(/;+$/g, "").trim();
  if (!normalized || /[\r\n]/.test(normalized) || normalized.includes("\0")) {
    throw new TypeError("security.csp policy must be a non-empty single-line string.");
  }
  return normalized;
}

function validateReportOnly(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new TypeError("security.csp.reportOnly must be a boolean.");
  }
  return value;
}

function validateNonce(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new TypeError("security.csp.nonce must be a boolean.");
  }
  return value;
}

function validateCspNonce(value: string): void {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    throw new TypeError("A CSP nonce must be a base64 or base64url value.");
  }
}

/**
 * A streaming rewriter for a response rendered with `nonce`. A script element
 * keeps the nonce only when its own (first) nonce attribute is exactly
 * `nonce`; every other nonce attribute is removed. It never adds a nonce.
 */
export function createFarmCspNonceRewriter(nonce: string) {
  validateCspNonce(nonce);
  return createFarmScriptTagRewriter((tag) => keepOwnScriptNonce(tag, nonce));
}

/**
 * Passes `html` through and hands each opening script tag to `transformScriptTag`. It runs for
 * every page with a nonce policy, and nearly all tags of a page are of no interest here, so it
 * steps over them in place and copies the text between two script tags in one piece.
 */
function createFarmScriptTagRewriter(transformScriptTag: (tag: string) => string) {
  let pending = "";
  let rawTextElement: string | undefined;

  return {
    write(chunk: string, final = false): string {
      const html = pending + chunk;
      let output = "";
      /** Everything before this is in `output`. */
      let copied = 0;
      /** Everything before this is done. The rest waits for the next chunk. */
      let offset = 0;

      while (offset < html.length) {
        if (rawTextElement) {
          const closing =
            rawTextElement === "plaintext" ? -1 : findRawTextEnd(html, rawTextElement, offset);
          if (closing === -1) {
            const unfinished =
              final || rawTextElement === "plaintext"
                ? 0
                : matchingSuffixLength(html, `</${rawTextElement}`, offset);
            offset = html.length - unfinished;
            break;
          }
          const end = findHtmlTagEnd(html, closing);
          if (end === -1) {
            offset = final ? html.length : closing;
            break;
          }
          offset = end + 1;
          rawTextElement = undefined;
          continue;
        }

        offset = html.indexOf("<", offset);
        if (offset === -1) {
          offset = html.length;
          break;
        }

        if (html.startsWith("<!--", offset)) {
          const end = html.indexOf("-->", offset + 4);
          if (end === -1) {
            if (final) offset = html.length;
            break;
          }
          offset = end + 3;
          continue;
        }
        if (!final && html.length - offset < 4 && "<!--".startsWith(html.slice(offset))) break;

        // A name that the end of the chunk cut off, such as `<my-`, is found up to its last letter.
        // Its tag has no end yet, so it waits below for the next chunk.
        const nameEnd = findHtmlTagNameEnd(html, offset);
        if (nameEnd === -1) {
          offset++;
          continue;
        }

        const end = findHtmlTagEnd(html, offset);
        if (end === -1) {
          if (final) offset = html.length;
          break;
        }

        const tagStart = offset;
        offset = end + 1;
        if (html.charCodeAt(tagStart + 1) === slashCode) continue;
        const nameLength = nameEnd - tagStart - 1;
        if (nameLength < shortestRawTextName || nameLength > longestRawTextName) continue;
        const tagName = html.slice(tagStart + 1, nameEnd).toLowerCase();
        if (!rawTextElements.has(tagName)) continue;

        const tag = html.slice(tagStart, offset);
        if (tagName === "script") {
          output += html.slice(copied, tagStart) + transformScriptTag(tag);
          copied = offset;
        }
        if (!/\/\s*>$/.test(tag)) rawTextElement = tagName;
      }

      pending = html.slice(offset);
      return output + html.slice(copied, offset);
    },
  };
}

const slashCode = 47;
const shortestRawTextName = "xmp".length;
const longestRawTextName = "plaintext".length;

const rawTextElements = new Map<string, RegExp | null>([
  ["iframe", /<\/iframe(?=[\s/>]|$)/gi],
  ["noembed", /<\/noembed(?=[\s/>]|$)/gi],
  ["noframes", /<\/noframes(?=[\s/>]|$)/gi],
  ["plaintext", null],
  ["script", /<\/script(?=[\s/>]|$)/gi],
  ["style", /<\/style(?=[\s/>]|$)/gi],
  ["textarea", /<\/textarea(?=[\s/>]|$)/gi],
  ["title", /<\/title(?=[\s/>]|$)/gi],
  ["xmp", /<\/xmp(?=[\s/>]|$)/gi],
]);

function stampScriptTag(tag: string, nonce: string): string {
  const opening = tag.match(/^<script\b/i)?.[0];
  if (!opening) return tag;
  const attributes = stripScriptNonceAttribute(tag).slice(opening.length, -1);
  return `<script nonce="${nonce}"${attributes}>`;
}

function keepOwnScriptNonce(tag: string, nonce: string): string {
  const opening = tag.match(/^<script\b/i)?.[0];
  if (!opening) return tag;
  const range = findScriptTagAttributeRange(tag, "nonce");
  if (!range) return tag;
  const stripped = stripScriptNonceAttribute(tag);
  const attributes = stripped.slice(opening.length, -1);
  // Browsers refuse a nonce on an element whose attributes contain "<script"
  // or "<style" (dangling markup that swallowed a real script tag).
  if (/<(?:script|style)/i.test(attributes)) return stripped;
  if (readAttributeValue(tag.slice(range.start, range.end)) !== nonce) return stripped;
  return `<script nonce="${nonce}"${attributes}>`;
}

function readAttributeValue(attribute: string): string | undefined {
  const equals = attribute.indexOf("=");
  if (equals === -1) return undefined;
  const value = attribute.slice(equals + 1).trim();
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    return value.length > 1 && value.endsWith(quote) ? value.slice(1, -1) : undefined;
  }
  return value;
}

function stripScriptNonceAttribute(tag: string): string {
  let normalized = tag;
  let range = findScriptTagAttributeRange(normalized, "nonce");
  while (range) {
    normalized = normalized.slice(0, range.start) + normalized.slice(range.end);
    range = findScriptTagAttributeRange(normalized, "nonce");
  }
  return normalized;
}

function collectFarmInlineScriptContents(html: string): string[] {
  const contents: string[] = [];
  let offset = 0;

  while (offset < html.length) {
    const start = html.indexOf("<", offset);
    if (start === -1) break;
    if (html.startsWith("<!--", start)) {
      const commentEnd = html.indexOf("-->", start + 4);
      offset = commentEnd === -1 ? html.length : commentEnd + 3;
      continue;
    }

    const remaining = html.slice(start);
    const tagNameMatch = remaining.match(/^<\/?([a-z][a-z0-9:-]*)\b/i);
    if (!tagNameMatch) {
      offset = start + 1;
      continue;
    }
    const tagEnd = findHtmlTagEnd(remaining);
    if (tagEnd === -1) break;
    const tag = remaining.slice(0, tagEnd + 1);
    const tagName = tagNameMatch[1]!.toLowerCase();
    const isClosing = remaining.startsWith("</");
    const isSelfClosing = /\/\s*>$/.test(tag);
    offset = start + tagEnd + 1;
    if (isClosing || isSelfClosing || !rawTextElements.has(tagName)) continue;

    if (tagName === "plaintext") break;
    const closingStart = findRawTextEnd(html, tagName, offset);
    const contentEnd = closingStart === -1 ? html.length : closingStart;
    if (
      tagName === "script" &&
      findScriptTagAttributeRange(tag, "nonce") &&
      !findScriptTagAttributeRange(tag, "src")
    ) {
      contents.push(html.slice(offset, contentEnd));
    }
    if (closingStart === -1) break;
    const closingEnd = findHtmlTagEnd(html.slice(contentEnd));
    if (closingEnd === -1) break;
    offset = contentEnd + closingEnd + 1;
  }

  return contents;
}

function findScriptTagAttributeRange(
  tag: string,
  expectedName: string,
): { start: number; end: number } | undefined {
  const opening = tag.match(/^<script\b/i)?.[0];
  if (!opening) return undefined;
  let offset = opening.length;

  while (offset < tag.length - 1) {
    const whitespaceStart = offset;
    while (/\s/.test(tag[offset] || "")) offset++;
    if (tag[offset] === "/" || tag[offset] === ">" || offset >= tag.length - 1) break;

    const nameStart = offset;
    while (offset < tag.length && !/[\s=/>]/.test(tag[offset]!)) offset++;
    const name = tag.slice(nameStart, offset).toLowerCase();
    while (/\s/.test(tag[offset] || "")) offset++;
    if (tag[offset] === "=") {
      offset++;
      while (/\s/.test(tag[offset] || "")) offset++;
      const quote = tag[offset] === '"' || tag[offset] === "'" ? tag[offset++] : undefined;
      if (quote) {
        while (offset < tag.length && tag[offset] !== quote) offset++;
        if (tag[offset] === quote) offset++;
      } else {
        while (offset < tag.length && !/[\s>]/.test(tag[offset]!)) offset++;
      }
    }
    if (name === expectedName) return { start: whitespaceStart, end: offset };
  }

  return undefined;
}

function findRawTextEnd(input: string, tagName: string, offset = 0): number {
  // Search the original string with ASCII case-insensitive closing tags:
  // lowercasing entire HTML can expand Unicode (İ → i̇) and invalidate offsets.
  const closing = rawTextElements.get(tagName)!;
  // Each synchronous search resets the cursor; separate streamed responses
  // must not inherit another response's match position.
  closing.lastIndex = offset;
  return closing.exec(input)?.index ?? -1;
}

function matchingSuffixLength(input: string, token: string, offset: number): number {
  const limit = Math.min(token.length - 1, input.length - offset);
  for (let length = limit; length > 0; length--) {
    if (token.startsWith(input.slice(-length).toLowerCase())) return length;
  }
  return 0;
}

/** The index after the name of the tag at `offset`, or -1 when `<` starts no tag there. */
function findHtmlTagNameEnd(html: string, offset: number): number {
  const nameStart = html.charCodeAt(offset + 1) === slashCode ? offset + 2 : offset + 1;
  let index = nameStart;
  for (; index < html.length; index++) {
    const code = html.charCodeAt(index);
    const isLetter = (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
    if (isLetter || (index > nameStart && code >= 48 && code <= 57)) continue;
    // A plain name, as nearly every tag has: a space, a slash or the end of the tag follows.
    if (index > nameStart && (code === 32 || code === 62 || code === slashCode)) return index;
    break;
  }
  htmlTagName.lastIndex = offset;
  return htmlTagName.test(html) ? htmlTagName.lastIndex : -1;
}

const htmlTagName = /<\/?[a-z][a-z0-9:-]*\b/iy;

/** The index of the `>` that ends the tag at `offset`, or -1. */
function findHtmlTagEnd(html: string, offset = 0): number {
  let quote = 0;
  for (let index = offset + 1; index < html.length; index++) {
    const code = html.charCodeAt(index);
    if (quote) {
      if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return index;
    }
  }
  return -1;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
