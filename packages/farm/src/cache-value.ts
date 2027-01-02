import {
  decodeFarmTagged,
  encodeFarmLeaf,
  farmTagged,
  needsFarmObjectTag,
  NOT_A_FARM_MARKER,
} from "./client/island-codec";

/**
 * Values in a shared cache. Adapters store text, and JSON turns a `Date` into a string, empties a
 * `Map`, and refuses a `BigInt`. A value that has any of these is stored with the tags of
 * `island-codec.ts`, inside an object with this one key. Any other value is stored as it is, so
 * entries from before this encoding have no such key.
 */
const ENCODED_VALUE = "$farm.value";

class CircularValueError extends Error {}

/** Whether the parser makes objects of this kind: no class instance. */
function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/**
 * `value` with `change` applied to its entries: a copy, or `value` itself when none changes. Most
 * values have none, and a cached list can have thousands of rows.
 */
function changeEntries<T extends unknown[] | Record<string, unknown>>(
  value: T,
  change: (entry: unknown) => unknown,
): T {
  const source = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(source)) {
    const entry = source[key];
    // JSON leaves such a property out, and it reads as `undefined`.
    if (entry === undefined) continue;
    const next = change(entry);
    if (next === entry) continue;
    copy ??= (Array.isArray(value) ? value.slice() : { ...source }) as Record<string, unknown>;
    copy[key] = next;
  }
  return (copy as T | undefined) ?? value;
}

/** Returns `value` itself when JSON keeps all of it. */
function encodeValue(value: unknown, parents: Set<object>): unknown {
  if (typeof value === "string" || typeof value === "boolean" || value === null) return value;
  const leaf = encodeFarmLeaf(value);
  if (leaf) return leaf;
  if (typeof value !== "object") return value;
  const isList = Array.isArray(value);
  const isCollection = value instanceof Map || value instanceof Set;
  // JSON calls `toJSON`, which class instances often have: a decimal number of a database client,
  // for example. It has to find the values that the object came with.
  if (!isList && !isCollection && (!isPlainObject(value) || typeof value.toJSON === "function")) {
    return value;
  }
  if (parents.has(value)) throw new CircularValueError();
  parents.add(value);
  const encode = (entry: unknown) => encodeValue(entry, parents);
  let encoded: unknown;
  if (value instanceof Map) {
    encoded = farmTagged(
      "M",
      Array.from(value, ([key, entry]) => [encode(key), encode(entry)]),
    );
  } else if (value instanceof Set) {
    encoded = farmTagged("S", Array.from(value, encode));
  } else if (isList) {
    // In a list, `undefined` and a hole have a place.
    encoded = value.includes(undefined) ? Array.from(value, encode) : changeEntries(value, encode);
  } else {
    encoded = changeEntries(value as Record<string, unknown>, encode);
    if (needsFarmObjectTag(value)) encoded = farmTagged("o", encoded);
  }
  parents.delete(value);
  return encoded;
}

function decodeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return changeEntries(value, decodeValue);
  if (!isPlainObject(value)) return value;
  if (!needsFarmObjectTag(value)) return changeEntries(value, decodeValue);
  const decoded = decodeFarmTagged(value, decodeValue);
  return decoded === NOT_A_FARM_MARKER ? value : decoded;
}

/** What an adapter gets to store for `value`. */
export function encodeCacheValue(value: unknown): unknown {
  if (value === undefined) return value;
  let encoded: unknown;
  try {
    encoded = encodeValue(value, new Set());
  } catch (error) {
    // The adapter says that it cannot store this one, and for which key.
    if (error instanceof CircularValueError) return value;
    throw error;
  }
  const looksEncoded = typeof value === "object" && value !== null && ENCODED_VALUE in value;
  return Object.is(encoded, value) && !looksEncoded ? value : { [ENCODED_VALUE]: encoded };
}

/** The value of an entry that an adapter returned. */
export function decodeCacheValue<T>(stored: T): T {
  if (stored === null || typeof stored !== "object") return stored;
  if (!Object.prototype.hasOwnProperty.call(stored, ENCODED_VALUE)) return stored;
  return decodeValue((stored as Record<string, unknown>)[ENCODED_VALUE]) as T;
}
