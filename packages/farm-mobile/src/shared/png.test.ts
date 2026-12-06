import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  decodePngRows,
  encodePng,
  PNG_GRAY,
  PNG_GRAY_ALPHA,
  PNG_PALETTE,
  PNG_RGB,
  PNG_RGBA,
  readPngChunks,
  readPngHeader,
  removeOpaqueAlpha,
} from "./png";

/** Rows of `width` pixels, each pixel from `pixel(x, y)`. */
function rows(width: number, height: number, pixel: (x: number, y: number) => number[]): Buffer[] {
  return Array.from({ length: height }, (_, y) =>
    Buffer.from(Array.from({ length: width }, (_, x) => pixel(x, y)).flat()),
  );
}

const chunk = (type: string, data: number[]) => ({ type, data: Buffer.from(data) });

function decode(bytes: Uint8Array) {
  const chunks = readPngChunks(bytes);
  return { header: readPngHeader(chunks), chunks, rows: decodePngRows(chunks) };
}

describe("PNG icons", () => {
  it("reads back what it writes, through every row filter", () => {
    const image = rows(5, 3, (x, y) => [x * 40, y * 80, (x + y) * 20, 0xff]);
    const png = encodePng({ width: 5, height: 3, bitDepth: 8, colorType: PNG_RGBA }, image);
    expect(decode(png).rows).toEqual(image);

    // Design tools filter rows; decode each filter type (None, Sub, Up, Average, Paeth).
    const width = 4;
    const bpp = 3;
    const raw = rows(width, 5, (x, y) => [x * 50 + y, 200 - x * 30, (x * y * 17) % 256]);
    const filtered = raw.map((row, y) => {
      const previous = y > 0 ? raw[y - 1]! : Buffer.alloc(row.length);
      const out = Buffer.alloc(row.length + 1);
      out[0] = y;
      for (let i = 0; i < row.length; i += 1) {
        const left = i >= bpp ? row[i - bpp]! : 0;
        const up = previous[i]!;
        const upLeft = i >= bpp ? previous[i - bpp]! : 0;
        const p = left + up - upLeft;
        const paeth =
          Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - upLeft)
            ? left
            : Math.abs(p - up) <= Math.abs(p - upLeft)
              ? up
              : upLeft;
        const predicted = [0, left, up, (left + up) >> 1, paeth][y]!;
        out[i + 1] = (row[i]! - predicted) & 0xff;
      }
      return out;
    });
    const plain = readPngChunks(
      encodePng({ width, height: 5, bitDepth: 8, colorType: PNG_RGB }, raw),
    ).map((entry) =>
      entry.type === "IDAT" ? { type: "IDAT", data: deflateSync(Buffer.concat(filtered)) } : entry,
    );
    expect(decodePngRows(plain)).toEqual(raw);
  });

  it("leaves an icon without alpha as it is", () => {
    const rgb = encodePng(
      { width: 2, height: 2, bitDepth: 8, colorType: PNG_RGB },
      rows(2, 2, () => [1, 2, 3]),
    );
    expect(removeOpaqueAlpha(rgb)).toBe(rgb);
  });

  it("drops an alpha channel whose pixels are all opaque, keeping the colors and profile", () => {
    const pixels = rows(3, 2, (x, y) => [x * 90, y * 120, 77]);
    const rgba = encodePng(
      { width: 3, height: 2, bitDepth: 8, colorType: PNG_RGBA },
      pixels.map((row) =>
        Buffer.from([...row].flatMap((value, i) => (i % 3 === 2 ? [value, 0xff] : [value]))),
      ),
      // A gamma chunk still describes the image; sBIT counts channels, so it goes.
      [chunk("gAMA", [0, 0, 0xb1, 0x8f]), chunk("sBIT", [8, 8, 8, 8])],
    );
    const opaque = decode(removeOpaqueAlpha(rgba));
    expect(opaque.header).toMatchObject({ width: 3, height: 2, bitDepth: 8, colorType: PNG_RGB });
    expect(opaque.rows).toEqual(pixels);
    expect(opaque.chunks.map((entry) => entry.type)).toEqual(["IHDR", "gAMA", "IDAT", "IEND"]);

    // 16-bit samples, and gray with alpha.
    const deep = encodePng({ width: 2, height: 1, bitDepth: 16, colorType: PNG_RGBA }, [
      Buffer.from([0x12, 0x34, 0, 1, 0xab, 0xcd, 0xff, 0xff, 0, 0, 0xff, 0xfe, 1, 2, 0xff, 0xff]),
    ]);
    const deepOpaque = decode(removeOpaqueAlpha(deep));
    expect(deepOpaque.header).toMatchObject({ bitDepth: 16, colorType: PNG_RGB });
    expect(deepOpaque.rows).toEqual([
      Buffer.from([0x12, 0x34, 0, 1, 0xab, 0xcd, 0, 0, 0xff, 0xfe, 1, 2]),
    ]);
    const gray = encodePng({ width: 2, height: 1, bitDepth: 8, colorType: PNG_GRAY_ALPHA }, [
      Buffer.from([10, 0xff, 200, 0xff]),
    ]);
    expect(decode(removeOpaqueAlpha(gray))).toMatchObject({
      header: { colorType: PNG_GRAY },
      rows: [Buffer.from([10, 200])],
    });
  });

  it("refuses to drop alpha from pixels that are not opaque", () => {
    const rgba = encodePng(
      { width: 4, height: 2, bitDepth: 8, colorType: PNG_RGBA },
      rows(4, 2, (x, y) => [0, 0, 0, x === 3 && y === 1 ? 0x80 : x === 0 ? 0 : 0xff]),
    );
    expect(() => removeOpaqueAlpha(rgba)).toThrow("3 of its 8 pixels are not opaque");
    const deep = encodePng({ width: 1, height: 1, bitDepth: 16, colorType: PNG_RGBA }, [
      Buffer.from([0, 0, 0, 0, 0, 0, 0xff, 0xfe]),
    ]);
    expect(() => removeOpaqueAlpha(deep)).toThrow("1 of its 1 pixels are not opaque");
  });

  it("handles palette transparency, and refuses alpha it cannot check", () => {
    const palette = (alpha: number[]) =>
      encodePng(
        { width: 2, height: 1, bitDepth: 8, colorType: PNG_PALETTE },
        [Buffer.from([0, 1])],
        [chunk("PLTE", [255, 0, 0, 0, 0, 255]), chunk("tRNS", alpha)],
      );
    const opaque = readPngChunks(removeOpaqueAlpha(palette([0xff, 0xff])));
    expect(opaque.map((entry) => entry.type)).toEqual(["IHDR", "PLTE", "IDAT", "IEND"]);
    expect(() => removeOpaqueAlpha(palette([0xff, 0]))).toThrow(
      "it has transparent pixels (a tRNS chunk)",
    );

    const interlaced = Buffer.from(
      encodePng({ width: 1, height: 1, bitDepth: 8, colorType: PNG_RGBA }, [
        Buffer.from([0, 0, 0, 0xff]),
      ]),
    );
    // IHDR's interlace byte; the CRC is not checked.
    interlaced[8 + 8 + 12] = 1;
    expect(() => removeOpaqueAlpha(interlaced)).toThrow(
      "it has an alpha channel and is interlaced, so its pixels were not checked",
    );
    expect(() => removeOpaqueAlpha(new TextEncoder().encode("GIF89a"))).toThrow("not a PNG file");
  });
});
