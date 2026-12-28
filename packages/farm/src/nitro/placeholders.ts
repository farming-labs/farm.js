/**
 * Returns a function that fills in every placeholder in `values` in one pass over the code. A value
 * is asked for only when the code has its placeholder.
 */
export function createPlaceholderReplacer(
  values: Record<string, () => string | null>,
): (code: string) => string {
  // Placeholders are letters, underscores and slashes, so none needs escaping.
  const pattern = new RegExp(Object.keys(values).join("|"), "g");
  return (code) => code.replace(pattern, (placeholder) => String(values[placeholder]!()));
}
