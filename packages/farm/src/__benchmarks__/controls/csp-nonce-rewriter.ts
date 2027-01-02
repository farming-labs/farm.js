// Exact previous nonce filter from security.ts at 7089f7dd2, which cut the rest of the page
// out again after every tag.
export function createPreviousCspNonceRewriter(nonce: string) {
  return createFarmScriptTagRewriter((tag) => keepOwnScriptNonce(tag, nonce));
}

function createFarmScriptTagRewriter(transformScriptTag: (tag: string) => string) {
  let pending = "";
  let rawTextElement: string | undefined;

  return {
    write(chunk: string, final = false): string {
      pending += chunk;
      let output = "";

      while (pending) {
        if (rawTextElement) {
          if (rawTextElement === "plaintext") {
            output += pending;
            pending = "";
            break;
          }
          const closing = `</${rawTextElement}`;
          const start = findRawTextEnd(pending, rawTextElement);
          if (start === -1) {
            if (final) {
              output += pending;
              pending = "";
            } else {
              const keep = matchingSuffixLength(pending, closing);
              output += pending.slice(0, pending.length - keep);
              pending = pending.slice(pending.length - keep);
            }
            break;
          }

          output += pending.slice(0, start);
          pending = pending.slice(start);
          const end = findHtmlTagEnd(pending);
          if (end === -1) {
            if (final) {
              output += pending;
              pending = "";
            }
            break;
          }
          output += pending.slice(0, end + 1);
          pending = pending.slice(end + 1);
          rawTextElement = undefined;
          continue;
        }

        const start = pending.indexOf("<");
        if (start === -1) {
          output += pending;
          pending = "";
          break;
        }
        output += pending.slice(0, start);
        pending = pending.slice(start);

        if (pending.startsWith("<!--")) {
          const end = pending.indexOf("-->", 4);
          if (end === -1) {
            if (final) {
              output += pending;
              pending = "";
            }
            break;
          }
          output += pending.slice(0, end + 3);
          pending = pending.slice(end + 3);
          continue;
        }
        if (!final && "<!--".startsWith(pending)) break;

        const tagNameMatch = pending.match(/^<\/?([a-z][a-z0-9:-]*)\b/i);
        if (!tagNameMatch) {
          if (!final && /^<\/?[a-z][a-z0-9:-]*$/i.test(pending)) break;
          output += pending[0];
          pending = pending.slice(1);
          continue;
        }

        const end = findHtmlTagEnd(pending);
        if (end === -1) {
          if (!final) break;
          output += pending;
          pending = "";
          break;
        }

        const tag = pending.slice(0, end + 1);
        const tagName = tagNameMatch[1]!.toLowerCase();
        const isClosing = pending.startsWith("</");
        const isSelfClosing = /\/\s*>$/.test(tag);
        output += !isClosing && tagName === "script" ? transformScriptTag(tag) : tag;
        pending = pending.slice(end + 1);
        if (!isClosing && !isSelfClosing && rawTextElements.has(tagName)) {
          rawTextElement = tagName;
        }
      }

      return output;
    },
  };
}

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

function matchingSuffixLength(input: string, token: string): number {
  const limit = Math.min(token.length - 1, input.length);
  for (let length = limit; length > 0; length--) {
    if (token.startsWith(input.slice(-length).toLowerCase())) return length;
  }
  return 0;
}

function findHtmlTagEnd(tag: string): number {
  let quote: '"' | "'" | undefined;
  for (let index = 1; index < tag.length; index++) {
    const character = tag[index];
    if (quote) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ">") {
      return index;
    }
  }
  return -1;
}
