import { crc32, deflateSync, inflateSync } from "node:zlib";

/**
 * Just enough PNG for app icons: read the chunks and the pixels of a non-interlaced 8- or 16-bit
 * image, and write one. Used to give iOS an icon without an alpha channel.
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG color types. */
export const PNG_GRAY = 0;
export const PNG_RGB = 2;
export const PNG_PALETTE = 3;
export const PNG_GRAY_ALPHA = 4;
export const PNG_RGBA = 6;

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export interface PngChunk {
  type: string;
  data: Buffer;
}

export interface PngHeader {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
}

/** The chunks of a PNG file, in order. Throws when it is not one. */
export function readPngChunks(bytes: Uint8Array): PngChunk[] {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (png.length < 8 || !png.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error("not a PNG file");
  }
  const chunks: PngChunk[] = [];
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > png.length) throw new Error("a truncated PNG file");
    const type = png.toString("latin1", offset + 4, offset + 8);
    chunks.push({ type, data: png.subarray(offset + 8, offset + 8 + length) });
    offset = end;
    if (type === "IEND") break;
  }
  if (chunks[0]?.type !== "IHDR" || chunks.at(-1)?.type !== "IEND") {
    throw new Error("a PNG file without its IHDR or IEND chunk");
  }
  return chunks;
}

export function readPngHeader(chunks: readonly PngChunk[]): PngHeader {
  const ihdr = chunks[0]!.data;
  return {
    width: ihdr.readUInt32BE(0),
    height: ihdr.readUInt32BE(4),
    bitDepth: ihdr[8]!,
    colorType: ihdr[9]!,
    interlace: ihdr[12]!,
  };
}

/** Bytes per pixel of a non-interlaced 8- or 16-bit image. */
function pixelBytes(header: PngHeader): number {
  return (CHANNELS[header.colorType]! * header.bitDepth) / 8;
}

/**
 * The image's rows without their filter bytes, one buffer per row. Only non-interlaced 8- and
 * 16-bit images, the ones `encodePng` writes and design tools export.
 */
export function decodePngRows(chunks: readonly PngChunk[]): Buffer[] {
  const header = readPngHeader(chunks);
  if (header.interlace !== 0 || (header.bitDepth !== 8 && header.bitDepth !== 16)) {
    throw new Error("an interlaced or less than 8-bit PNG file");
  }
  const bpp = pixelBytes(header);
  const stride = header.width * bpp;
  const data = inflateSync(
    Buffer.concat(chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data)),
  );
  if (data.length < header.height * (stride + 1)) throw new Error("a truncated PNG image");
  const rows: Buffer[] = [];
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < header.height; y += 1) {
    const start = y * (stride + 1);
    const filter = data[start]!;
    const row = Buffer.from(data.subarray(start + 1, start + 1 + stride));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? row[x - bpp]! : 0;
      const up = previous[x]!;
      const upLeft = x >= bpp ? previous[x - bpp]! : 0;
      let predicted: number;
      if (filter === 0) predicted = 0;
      else if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else throw new Error(`a PNG row with unknown filter ${filter}`);
      row[x] = (row[x]! + predicted) & 0xff;
    }
    rows.push(row);
    previous = row;
  }
  return rows;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * A non-interlaced PNG of `rows` (without filter bytes), each row unfiltered and the whole
 * deflated at level 9. `extra` chunks go between IHDR and IDAT, in order.
 */
export function encodePng(
  header: Pick<PngHeader, "width" | "height" | "bitDepth" | "colorType">,
  rows: readonly Buffer[],
  extra: readonly PngChunk[] = [],
): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(header.width, 0);
  ihdr.writeUInt32BE(header.height, 4);
  ihdr[8] = header.bitDepth;
  ihdr[9] = header.colorType;
  const raw = Buffer.concat(rows.flatMap((row) => [Buffer.from([0]), row]));
  return new Uint8Array(
    Buffer.concat([
      SIGNATURE,
      chunk("IHDR", ihdr),
      ...extra.map((entry) => chunk(entry.type, entry.data)),
      chunk("IDAT", deflateSync(raw, { level: 9 })),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

/** Why an icon cannot be made opaque without changing how it looks. */
export class PngTransparencyError extends Error {}

/**
 * The icon without an alpha channel, for iOS, which rejects app icons that have one: unchanged
 * when it has none, the same pixels as RGB (or gray) when every pixel is opaque. Throws a
 * {@link PngTransparencyError} when a pixel is not opaque, since dropping its alpha would change
 * the icon. Color profiles and other ancillary chunks are kept.
 */
export function removeOpaqueAlpha(bytes: Uint8Array): Uint8Array {
  const chunks = readPngChunks(bytes);
  const header = readPngHeader(chunks);
  const trns = chunks.find((entry) => entry.type === "tRNS");
  if (trns) {
    // A palette's alpha per entry; every entry opaque changes nothing when dropped.
    if (header.colorType === PNG_PALETTE && trns.data.every((alpha) => alpha === 0xff)) {
      return encodeChunks(chunks.filter((entry) => entry !== trns));
    }
    throw new PngTransparencyError("it has transparent pixels (a tRNS chunk)");
  }
  if (header.colorType !== PNG_GRAY_ALPHA && header.colorType !== PNG_RGBA) return bytes;
  if (header.interlace !== 0) {
    throw new PngTransparencyError(
      "it has an alpha channel and is interlaced, so its pixels were not checked; export it " +
        "without interlacing",
    );
  }
  const rows = decodePngRows(chunks);
  const bytesPerSample = header.bitDepth / 8;
  const channels = CHANNELS[header.colorType]!;
  const pixel = channels * bytesPerSample;
  const color = pixel - bytesPerSample;
  const opaque = header.bitDepth === 8 ? 0xff : 0xffff;
  let transparent = 0;
  const stripped = rows.map((row) => {
    const out = Buffer.alloc(header.width * color);
    for (let x = 0; x < header.width; x += 1) {
      const at = x * pixel;
      const alpha = bytesPerSample === 1 ? row[at + color]! : row.readUInt16BE(at + color);
      if (alpha !== opaque) transparent += 1;
      row.copy(out, x * color, at, at + color);
    }
    return out;
  });
  if (transparent > 0) {
    throw new PngTransparencyError(
      `${transparent} of its ${header.width * header.height} pixels are not opaque`,
    );
  }
  const first = chunks.findIndex((entry) => entry.type === "IDAT");
  // sBIT has one entry per channel, so it no longer fits; everything else still describes the image.
  const extra = chunks
    .slice(1, first)
    .concat(chunks.slice(first).filter((entry) => !["IDAT", "IEND"].includes(entry.type)))
    .filter((entry) => entry.type !== "sBIT");
  return encodePng(
    { ...header, colorType: header.colorType === PNG_RGBA ? PNG_RGB : PNG_GRAY },
    stripped,
    extra,
  );
}

function encodeChunks(chunks: readonly PngChunk[]): Uint8Array {
  return new Uint8Array(
    Buffer.concat([SIGNATURE, ...chunks.map((entry) => chunk(entry.type, entry.data))]),
  );
}
