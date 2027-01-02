/**
 * Cache key serialization, kept free of server imports: browser code such as
 * the client data cache builds the same keys, and importing `./cache` would
 * pull observability and OpenTelemetry into client bundles.
 */

export type RouteDataCacheKey = string | readonly unknown[];

export function createRouteDataCacheKey(key: RouteDataCacheKey): string {
  return createFarmCacheKey(Array.isArray(key) ? key : [key]);
}

export function createFarmCacheKey(parts: readonly unknown[]): string {
  return stableSerialize(parts);
}

export function getFunctionCacheIdentity(fn: Function): string {
  // The name alone collides across modules — two different functions both
  // named getUser would share cache entries. Include a hash of the source so
  // only genuinely identical functions share, and the identity stays stable
  // across processes and restarts.
  const name = fn.name || "anonymous";
  return `${name}:${hashFunctionSource(String(fn))}`;
}

function hashFunctionSource(source: string): string {
  // FNV-1a, 32-bit.
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function compareCodepoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function serializeBinaryBytes(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function serializeCanonicalStringEntries(
  entries: Iterable<readonly [string, string]>,
  seen: WeakSet<object>,
): string {
  const valuesByKey = new Map<string, string[]>();
  for (const [key, item] of entries) {
    const values = valuesByKey.get(key);
    if (values) values.push(item);
    else valuesByKey.set(key, [item]);
  }

  return Array.from(valuesByKey.keys())
    .sort(compareCodepoint)
    .flatMap((key) =>
      valuesByKey
        .get(key)!
        .map((item) => `[${stableSerialize(key, seen)},${stableSerialize(item, seen)}]`),
    )
    .join(",");
}

function isPlainCacheKeyObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  if (prototype === null) return true;

  const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
  return (
    Object.getPrototypeOf(prototype) === null &&
    typeof constructor === "function" &&
    constructor.name === "Object"
  );
}

function getCacheKeyValueType(value: object): string {
  const prototype = Object.getPrototypeOf(value);
  const constructor = prototype
    ? Object.getOwnPropertyDescriptor(prototype, "constructor")?.value
    : undefined;
  if (typeof constructor === "function" && constructor.name) {
    return constructor.name;
  }

  return Object.prototype.toString.call(value).slice(8, -1) || "object";
}

/**
 * Plain route keys are short arrays of strings, and every server query builds
 * one. The walker below allocates a WeakSet and runs JSON.stringify per string.
 * Values this helper accepts serialize to the same text; anything else,
 * including holes, -0, and non-finite numbers, falls through to that walker.
 */
function fastSerializeString(value: string): string | null {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    // JSON.stringify escapes `"`, `\`, and code units below 0x20. A slash is
    // left as-is. Unpaired surrogates are escaped as `\uXXXX`, so they cannot
    // take this path; a real pair (an emoji) is copied through unchanged.
    if (code === 0x22 || code === 0x5c || code < 0x20) return null;
    if (code < 0xd800 || code > 0xdfff) continue;
    if (code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        index++;
        continue;
      }
    }
    return null;
  }
  return `"${value}"`;
}

function fastSerializePrimitive(value: unknown): string | null {
  if (typeof value === "string") return fastSerializeString(value);
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "number") {
    // Slow path format is `number:${String(value)}`. String(-0) is "0", but -0
    // stays on the slow path. NaN and infinities are not finite; String() there
    // produces "NaN" / "Infinity" / "-Infinity".
    if (!Number.isFinite(value) || Object.is(value, -0)) return null;
    return `number:${value}`;
  }
  if (typeof value === "boolean") return `boolean:${value}`;
  return null;
}

function fastSerializeArray(value: readonly unknown[], ancestors?: WeakSet<object>): string | null {
  if (ancestors !== undefined && ancestors.has(value)) return null;
  // A subclass or a prototype that carries index keys would disagree with the
  // own-property walk. Null-prototype arrays have no index keys to inherit.
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Array.prototype && prototype !== null) return null;

  const parts: string[] = [];
  let nestedAncestors: WeakSet<object> | undefined;

  for (let index = 0; index < value.length; index++) {
    const item = value[index];
    // A hole reads as undefined. Explicit undefined is a present element;
    // a missing index must stay `[Hole]` for the whole array, via the slow path.
    if (item === undefined && !Object.prototype.hasOwnProperty.call(value, index)) {
      return null;
    }

    if (Array.isArray(item)) {
      if (nestedAncestors === undefined) {
        nestedAncestors = ancestors ?? new WeakSet();
        nestedAncestors.add(value);
      }
      const serialized = fastSerializeArray(item, nestedAncestors);
      if (serialized === null) return null;
      parts.push(serialized);
      continue;
    }

    const serialized = fastSerializePrimitive(item);
    if (serialized === null) return null;
    parts.push(serialized);
  }

  nestedAncestors?.delete(value);
  return `[${parts.join(",")}]`;
}

function fastSerialize(value: unknown): string | null {
  if (typeof value === "string") return fastSerializeString(value);
  if (!Array.isArray(value)) return fastSerializePrimitive(value);

  // ["route-data", routeKey] — no parts array and no own-property checks.
  if (value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string") {
    const first = fastSerializeString(value[0]);
    if (first === null) return null;
    const second = fastSerializeString(value[1]);
    if (second === null) return null;
    return `[${first},${second}]`;
  }
  return fastSerializeArray(value);
}

function stableSerialize(value: unknown, seen?: WeakSet<object>): string {
  if (seen !== undefined && typeof value === "object" && value !== null && seen.has(value)) {
    return stableSerializeSlow(value, seen);
  }
  const fast = fastSerialize(value);
  if (fast !== null) return fast;
  return stableSerializeSlow(value, seen ?? new WeakSet());
}

function stableSerializeSlow(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";

  const valueType = typeof value;
  if (valueType === "string") return JSON.stringify(value);
  if (valueType === "number" || valueType === "boolean" || valueType === "bigint") {
    return `${valueType}:${String(value)}`;
  }
  if (valueType === "symbol") {
    return `symbol:${String(value)}`;
  }
  if (valueType === "function") {
    return `function:${getFunctionCacheIdentity(value as Function)}`;
  }

  if (value instanceof Date) {
    // toISOString throws on an Invalid Date. Key building must not throw on a
    // supported type, so all invalid dates share one stable marker and the
    // caller's own validation decides what to do with the input.
    return Number.isNaN(value.getTime()) ? "date:invalid" : `date:${value.toISOString()}`;
  }
  if (value instanceof URL) {
    return `url:${value.toString()}`;
  }
  if (value instanceof RegExp) {
    return `regexp:${value.toString()}`;
  }
  if (value instanceof ArrayBuffer) {
    return `arraybuffer:${serializeBinaryBytes(new Uint8Array(value))}`;
  }
  if (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer) {
    return `sharedarraybuffer:${serializeBinaryBytes(new Uint8Array(value))}`;
  }
  if (ArrayBuffer.isView(value)) {
    const viewType = Object.prototype.toString.call(value).slice(8, -1);
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return `binary:${viewType}:${serializeBinaryBytes(bytes)}`;
  }

  if (value && typeof value === "object") {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);

    if (Array.isArray(value)) {
      const items: string[] = [];
      for (let index = 0; index < value.length; index++) {
        items.push(
          Object.prototype.hasOwnProperty.call(value, index)
            ? stableSerialize(value[index], seen)
            : "[Hole]",
        );
      }
      seen.delete(value);
      return `[${items.join(",")}]`;
    }

    // Set and Map keep their contents internally, so Object.entries is empty
    // for both. Serialize the contents and sort them by codepoint so equal
    // contents give the same key regardless of insertion order.
    if (value instanceof Set) {
      const items = Array.from(value, (item) => stableSerialize(item, seen)).sort(compareCodepoint);
      seen.delete(value);
      return `set:[${items.join(",")}]`;
    }
    if (value instanceof Map) {
      const items = Array.from(
        value,
        ([key, item]) => `[${stableSerialize(key, seen)},${stableSerialize(item, seen)}]`,
      ).sort(compareCodepoint);
      seen.delete(value);
      return `map:[${items.join(",")}]`;
    }
    // URLSearchParams and Headers keep their contents internally, so
    // Object.entries is empty for both (same rationale as Set/Map above).
    // Canonicalize key order while preserving the order of repeated values for
    // each key. URLSearchParams treats `a=1&a=2` and `a=2&a=1` as observably
    // different inputs, while `b=2&a=1` and `a=1&b=2` should still share a key.
    if (value instanceof URLSearchParams) {
      const serialized = serializeCanonicalStringEntries(value, seen);
      seen.delete(value);
      return `urlsearchparams:[${serialized}]`;
    }
    if (value instanceof Headers) {
      const serialized = serializeCanonicalStringEntries(value, seen);
      seen.delete(value);
      return `headers:[${serialized}]`;
    }

    if (!isPlainCacheKeyObject(value)) {
      throw new TypeError(
        `Cache keys do not support ${getCacheKeyValueType(value)} values. Convert the value to an explicit stable string or structured key before caching.`,
      );
    }

    // Codepoint comparison, not localeCompare: the host locale must not
    // change how a "stable" key serializes, or invalidations computed on one
    // server can miss entries written by another.
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      compareCodepoint(a, b),
    );
    const serialized = entries
      .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item, seen)}`)
      .join(",");

    seen.delete(value);
    return `{${serialized}}`;
  }

  return String(value);
}
