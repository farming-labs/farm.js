export interface ParsedRequestCookie {
  name: string;
  value: string;
}

/** Parse request cookies in wire order without collapsing duplicate names. */
export function parseRequestCookieHeader(header: string | null | undefined): ParsedRequestCookie[] {
  if (!header) return [];

  const cookies: ParsedRequestCookie[] = [];
  for (const rawPart of header.split(";")) {
    const part = rawPart.trim();
    if (!part) continue;
    const separatorIndex = part.indexOf("=");
    const name = decodeCookieName(
      separatorIndex === -1 ? part : part.slice(0, separatorIndex).trim(),
    );
    if (!name) continue;
    cookies.push({
      name,
      value: separatorIndex === -1 ? "" : decodeCookiePart(part.slice(separatorIndex + 1).trim()),
    });
  }
  return cookies;
}

const RESERVED_PREFIX = /^__(host|secure)-/i;

/**
 * A cookie name as Farm wrote it: names are percent-encoded when set, so they are decoded when read.
 * A browser enforces the `__Host-` / `__Secure-` prefixes on the raw name only, so an encoded name
 * like `__Host%2Dsid` reaches the server without the guarantees. Decoded, it would read as the
 * protected `__Host-sid`: a sibling subdomain could set it with a longer Path, which browsers send
 * first, and shadow the real one. A name keeps its raw form when decoding would add the prefix.
 */
export function decodeCookieName(raw: string): string {
  // Without a `%`, decoding is the identity, so the raw name is already the answer.
  if (!raw.includes("%")) return raw;
  const decoded = decodeCookiePart(raw);
  return RESERVED_PREFIX.test(decoded) && !RESERVED_PREFIX.test(raw) ? raw : decoded;
}

function decodeCookiePart(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
