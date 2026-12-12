/** A Standard Schema issue path segment: a key, or an object carrying one. */
export type StandardSchemaIssuePathSegment = PropertyKey | { readonly key: PropertyKey };

/** Join a Standard Schema issue path with dots, or return "" when it has none. */
export function formatIssuePath(
  path: ReadonlyArray<StandardSchemaIssuePathSegment> | undefined,
): string {
  if (!path?.length) return "";
  return path
    .map((segment) => {
      const key = typeof segment === "object" && segment !== null ? segment.key : segment;
      return typeof key === "symbol" ? key.toString() : String(key);
    })
    .join(".");
}

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}
