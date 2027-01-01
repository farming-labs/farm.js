/** A rejected configuration, page or writer. Renderer exceptions pass through. */
export class MiniError extends TypeError {
  constructor(
    readonly code: "INVALID_OPTIONS" | "INVALID_INPUT" | "INVALID_OUTPUT" | "WRITER_UNAVAILABLE",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MiniError";
  }
}

export function text(
  value: unknown,
  key: string,
  code: "INVALID_INPUT" | "INVALID_OUTPUT" | "INVALID_OPTIONS" = "INVALID_INPUT",
): string {
  if (typeof value !== "string") throw new MiniError(code, `Pass a string for \`${key}\`.`);
  if (value.includes("\0") || !value.isWellFormed()) {
    throw new MiniError(code, `Remove NUL and unpaired surrogates from \`${key}\`.`);
  }
  return value;
}

/** Escape text or a quoted HTML attribute value. URL, script and style contexts need their own policies. */
export function escapeHtml(value: string): string {
  return escapeText(text(value, "value"));
}

export function escapeText(value: string): string {
  if (!/[&<>"']/.test(value)) return value;
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof URL);
}
