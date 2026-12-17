// @vitest-environment node

import { describe, expect, it } from "vitest";
import { getDevStaticContentType, resolvePrecompressedPublicAsset } from "../dev-static";

describe("dev precompressed static asset negotiation", () => {
  const publicFiles = new Set([
    "/app.js",
    "/app.js.zst",
    "/app.js.br",
    "/app.js.gz",
    "/style.css",
    "/style.css.br",
    "/style.css.gz",
    "/plain.txt",
  ]);

  it("prefers zstd > br > gzip on ties when variants exist", () => {
    expect(
      resolvePrecompressedPublicAsset("/app.js", publicFiles, "gzip, deflate, br, zstd"),
    ).toEqual({
      file: "/app.js.zst",
      encoding: "zstd",
      hasVariants: true,
    });

    expect(resolvePrecompressedPublicAsset("/app.js", publicFiles, "gzip, deflate, br")).toEqual({
      file: "/app.js.br",
      encoding: "br",
      hasVariants: true,
    });

    expect(resolvePrecompressedPublicAsset("/app.js", publicFiles, "gzip")).toEqual({
      file: "/app.js.gz",
      encoding: "gzip",
      hasVariants: true,
    });
  });

  it("honors q-values and explicit q=0 exclusions", () => {
    expect(
      resolvePrecompressedPublicAsset("/app.js", publicFiles, "zstd;q=0.5, br;q=0.9, gzip;q=0.8"),
    ).toEqual({
      file: "/app.js.br",
      encoding: "br",
      hasVariants: true,
    });

    expect(
      resolvePrecompressedPublicAsset("/app.js", publicFiles, "zstd;q=0, br;q=0, gzip;q=0.5"),
    ).toEqual({
      file: "/app.js.gz",
      encoding: "gzip",
      hasVariants: true,
    });

    expect(
      resolvePrecompressedPublicAsset("/app.js", publicFiles, "zstd;q=0, br;q=0, gzip;q=0"),
    ).toEqual({
      file: "/app.js",
      hasVariants: true,
    });
  });

  it("marks identity responses as varying when variants exist and skips files without variants", () => {
    expect(resolvePrecompressedPublicAsset("/app.js", publicFiles, undefined)).toEqual({
      file: "/app.js",
      hasVariants: true,
    });

    expect(resolvePrecompressedPublicAsset("/plain.txt", publicFiles, "br, zstd")).toEqual({
      file: "/plain.txt",
      hasVariants: false,
    });

    // Requesting a compressed sidecar directly never double-negotiates.
    expect(resolvePrecompressedPublicAsset("/app.js.br", publicFiles, "zstd")).toEqual({
      file: "/app.js.br",
      hasVariants: false,
    });
  });

  it("maps static extensions to Content-Type headers", () => {
    expect(getDevStaticContentType("/app.js")).toBe("application/javascript; charset=utf-8");
    expect(getDevStaticContentType("/style.css")).toBe("text/css; charset=utf-8");
    expect(getDevStaticContentType("/data.json")).toBe("application/json; charset=utf-8");
    expect(getDevStaticContentType("/unknown.bin")).toBe("application/octet-stream");
  });
});
