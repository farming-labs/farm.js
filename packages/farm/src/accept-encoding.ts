// The first available encoding wins ties.
export const ENCODING_SUFFIXES = { zstd: ".zst", br: ".br", gzip: ".gz" } as const;
export type SupportedEncoding = keyof typeof ENCODING_SUFFIXES;
export const ENCODINGS = Object.keys(ENCODING_SUFFIXES) as SupportedEncoding[];

// Keep this function self-contained. Nitro embeds it in its generated static handler.
export function selectEncoding(
  header: string,
  available: readonly SupportedEncoding[],
): SupportedEncoding | undefined {
  if (!header.trim()) return undefined;
  const validQuality = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;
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
      quality = validQuality.test(value) ? Number(value) : 0;
    }

    qualities.set(encoding, Math.max(qualities.get(encoding) ?? 0, quality));
  }

  const wildcard = qualities.get("*") ?? 0;
  let best: SupportedEncoding | undefined;
  let bestQuality = 0;
  for (const encoding of available) {
    const quality = qualities.get(encoding) ?? wildcard;
    if (quality > bestQuality) {
      best = encoding;
      bestQuality = quality;
    }
  }
  return (qualities.get("identity") ?? 0) > bestQuality ? undefined : best;
}
