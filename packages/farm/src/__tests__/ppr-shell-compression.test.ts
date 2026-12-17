// @vitest-environment node
import { brotliCompress, brotliDecompressSync, gunzipSync, gzip } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { compressFarmResponse } from "../plugins/compression";

vi.mock("node:zlib", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:zlib")>();
  return {
    ...actual,
    // Vitest throws on missing mock exports even when probing for optional Node APIs.
    zstdCompress: actual.zstdCompress,
    createZstdCompress: actual.createZstdCompress,
    brotliCompress: vi.fn(actual.brotliCompress),
    gzip: vi.fn(actual.gzip),
  };
});

const text = "<p>cached shell</p>".repeat(256);
function serve(shell: { html: string }, encoding = "br", body = shell.html, policy = "public") {
  const request = new Request("https://farm.test/docs", {
    headers: { "accept-encoding": encoding },
  });
  const response = new Response(null, {
    headers: { "content-type": "text/html", "cache-control": policy },
  });
  return compressFarmResponse(request, response, body, true, shell);
}

describe("compression of a stored PPR shell", () => {
  beforeEach(() => vi.clearAllMocks());

  it("compresses concurrent hits once per shell and encoding, with fresh headers and bytes", async () => {
    const shell = { html: text };
    const [first, second, gz] = await Promise.all([
      serve(shell),
      serve(shell, "br", text, "private, no-store"),
      serve(shell, "gzip"),
    ]);
    const chunk = await first.body!.getReader().read();
    expect(brotliDecompressSync(chunk.value!).toString()).toBe(text);
    chunk.value!.fill(0);
    expect(brotliDecompressSync(Buffer.from(await second.arrayBuffer())).toString()).toBe(text);
    expect(gunzipSync(Buffer.from(await gz.arrayBuffer())).toString()).toBe(text);
    expect(
      gunzipSync(Buffer.from(await (await serve(shell, "gzip")).arrayBuffer())).toString(),
    ).toBe(text);
    expect(first.headers.get("cache-control")).toBe("public");
    expect(second.headers.get("cache-control")).toBe("private, no-store");
    expect(second.headers.get("vary")).toBe("Accept-Encoding");
    expect(brotliCompress).toHaveBeenCalledTimes(1);
    expect(gzip).toHaveBeenCalledTimes(1);
  });

  it("retries a failed encoding and keeps a cancelled reader from cancelling another hit", async () => {
    const shell = { html: text };
    vi.mocked(brotliCompress).mockImplementationOnce(() => {
      throw new Error("encoding failed");
    });
    await expect(serve(shell)).rejects.toThrow("encoding failed");
    const [cancelled, active] = await Promise.all([serve(shell), serve(shell)]);
    await cancelled.body!.cancel();
    expect(brotliDecompressSync(Buffer.from(await active.arrayBuffer())).toString()).toBe(text);
    expect(brotliCompress).toHaveBeenCalledTimes(2);
  });

  it("recompresses replacement shells and bypasses reuse for changed response bodies", async () => {
    const shell = { html: text };
    const replacement = { html: text + "new" };
    const decode = async (response: Response | Promise<Response>) =>
      brotliDecompressSync(Buffer.from(await (await response).arrayBuffer())).toString();
    expect(await decode(serve(shell))).toBe(text);
    expect(await decode(serve(replacement))).toBe(replacement.html);
    const rewritten = "<p>rewritten</p>".repeat(128);
    expect(await decode(serve(shell, "br", rewritten))).toBe(rewritten);
    expect(await decode(serve(shell))).toBe(text);
    expect(brotliCompress).toHaveBeenCalledTimes(3);
  });
});
