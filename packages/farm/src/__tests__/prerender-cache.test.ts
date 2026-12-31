// @vitest-environment node
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cachePrerenderData, type PrerenderDataReader } from "../build/prerender-cache";

describe("cachePrerenderData", () => {
  let root: string;
  let cacheDir: string;
  let source: string;

  beforeEach(() => {
    vi.stubEnv("FARM_BUILD_CACHE", undefined);
    root = mkdtempSync(join(tmpdir(), "farm-prerender-"));
    cacheDir = join(root, "cache");
    source = join(root, "a.md");
    writeFileSync(source, "one");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function fixture() {
    const inputs = () =>
      readdirSync(root)
        .filter((name) => name.endsWith(".md"))
        .sort()
        .map((name) => join(root, name));
    const build = vi.fn(async () => inputs().map((file) => readFileSync(file, "utf8")));
    return { cacheDir, key: "v1", inputs, build };
  }

  it("shares the fingerprint read with the compiler and still checks current bytes before saving", async () => {
    const meta = join(root, "meta");
    writeFileSync(meta, "🌱");
    const compile = vi.fn(({ readFile }: PrerenderDataReader) => {
      expect(readFile(join(root, ".", "meta"), "utf8")).toBe("🌱");
      const first = readFile(source);
      first.fill(0);
      expect(readFile(source)).toEqual(Buffer.from("one"));
      expect(() => readFile(join(root, "unknown"))).toThrow(/inputs/);
      return readFile(source, "utf8");
    });
    const options = { cacheDir, key: "v1", inputs: () => [source, meta], build: compile };
    expect(await cachePrerenderData(options)).toBe("one");
    expect(await cachePrerenderData(options)).toBe("one");
    expect(compile).toHaveBeenCalledTimes(1);
    const previous = compile.mock.calls[0][0];
    expect(() => previous.readFile(source)).toThrow(/during/);
  });

  it("keeps the first read stable during a compile, then rejects a same-size edit", async () => {
    const originalTime = new Date(10_000);
    utimesSync(source, originalTime, originalTime);
    const options = fixture();
    await expect(
      cachePrerenderData({
        ...options,
        build({ readFile }) {
          writeFileSync(source, "two");
          utimesSync(source, originalTime, originalTime);
          expect(readFile(source, "utf8")).toBe("one");
          return "one";
        },
      }),
    ).rejects.toThrow(/changed during compilation/);
    expect(existsSync(cacheDir)).toBe(false);
    expect(await cachePrerenderData(options)).toEqual(["two"]);
  });

  it("reads inputs that exceed the memory budget and clears retained bytes on failure", async () => {
    const asset = join(root, "large.bin");
    const bytes = Buffer.alloc(8 * 1024 * 1024 + 1, 42);
    writeFileSync(asset, bytes);
    let previous: PrerenderDataReader | undefined;
    const options = {
      cacheDir,
      key: "large",
      inputs: () => [asset, source],
      build(reader: PrerenderDataReader) {
        previous = reader;
        expect(reader.readFile(asset).equals(bytes)).toBe(true);
        expect(reader.readFile(source, "utf8")).toBe("one");
        throw new Error("cancelled");
      },
    };
    await expect(cachePrerenderData(options)).rejects.toThrow("cancelled");
    expect(() => previous!.readFile(source)).toThrow(/during/);
    expect(existsSync(cacheDir)).toBe(false);
  });

  it("reads current bytes directly if caching is disabled", async () => {
    vi.stubEnv("FARM_BUILD_CACHE", "0");
    const options = fixture();
    const inputs = vi.fn(() => [source]);
    const data = await cachePrerenderData({
      ...options,
      inputs,
      build: ({ readFile }) => readFile(source, "utf8"),
    });
    expect(data).toEqual("one");
    expect(inputs).not.toHaveBeenCalled();
    expect(existsSync(cacheDir)).toBe(false);
  });

  it("reuses data across calls and returns a fresh copy including binary assets", async () => {
    const build = vi.fn(() => new Map([["asset", new Uint8Array([42])]]));
    const options = { ...fixture(), build };
    const result = await cachePrerenderData(options);
    result.clear();
    expect(await cachePrerenderData(options)).toEqual(new Map([["asset", new Uint8Array([42])]]));
    expect(build).toHaveBeenCalledTimes(1);
    expect(readdirSync(cacheDir)).toHaveLength(1);
  });

  it("tracks bytes even with unchanged length and mtime, file names, additions, removals and compiler inputs", async () => {
    const options = fixture();
    const stamp = new Date(10_000);
    utimesSync(source, stamp, stamp);
    expect(await cachePrerenderData(options)).toEqual(["one"]);
    writeFileSync(source, "two");
    utimesSync(source, stamp, stamp);
    expect(await cachePrerenderData(options)).toEqual(["two"]);
    const other = join(root, "b.md");
    writeFileSync(other, "two");
    expect(await cachePrerenderData(options)).toEqual(["two", "two"]);
    rmSync(source);
    expect(await cachePrerenderData(options)).toEqual(["two"]);
    writeFileSync(source, "two");
    rmSync(other);
    await cachePrerenderData(options);
    await cachePrerenderData({ ...options, key: "v2" });
    expect(options.build).toHaveBeenCalledTimes(6);
    expect(readdirSync(cacheDir)).toHaveLength(1);
  });

  it("recompiles damaged data and propagates compiler failures", async () => {
    const options = fixture();
    await cachePrerenderData(options);
    const file = join(cacheDir, readdirSync(cacheDir)[0]);
    const bytes = readFileSync(file);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(file, bytes);
    await cachePrerenderData(options);
    writeFileSync(file, "partial");
    options.build.mockRejectedValueOnce(new Error("broken link"));
    await expect(cachePrerenderData(options)).rejects.toThrow("broken link");
    expect(await cachePrerenderData(options)).toEqual(["one"]);
    expect(options.build).toHaveBeenCalledTimes(4);
  });

  it("never saves a result when sources change while compiling", async () => {
    const options = fixture();
    await expect(
      cachePrerenderData({
        ...options,
        build: () => {
          writeFileSync(source, "two");
          return ["one"];
        },
      }),
    ).rejects.toThrow(/changed/);
    expect(await cachePrerenderData(options)).toEqual(["two"]);
  });

  it("does not hide missing inputs or cache invalidation keys", async () => {
    const options = fixture();
    await expect(
      cachePrerenderData({ ...options, inputs: () => [join(root, "missing")] }),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(cachePrerenderData({ ...options, key: "" })).rejects.toThrow(/key/);
    await expect(cachePrerenderData({ ...options, inputs: () => [] })).rejects.toThrow(/inputs/);
    expect(options.build).not.toHaveBeenCalled();
  });

  it("honors FARM_BUILD_CACHE=0 without reading or writing an artifact", async () => {
    const options = fixture();
    vi.stubEnv("FARM_BUILD_CACHE", "0");
    await cachePrerenderData(options);
    await cachePrerenderData(options);
    expect(options.build).toHaveBeenCalledTimes(2);
    expect(existsSync(cacheDir)).toBe(false);
    vi.stubEnv("FARM_BUILD_CACHE", "off");
    await expect(cachePrerenderData(options)).rejects.toThrow(/FARM_BUILD_CACHE/);
  });

  it("isolates concurrent compilers sharing one directory", async () => {
    const options = fixture();
    const other = { ...options, key: "different", build: () => ["other"] };
    expect(await Promise.all([cachePrerenderData(options), cachePrerenderData(other)])).toEqual([
      ["one"],
      ["other"],
    ]);
    expect(await cachePrerenderData(options)).toEqual(["one"]);
    expect(await cachePrerenderData(other)).toEqual(["other"]);
    expect(readdirSync(cacheDir)).toHaveLength(1);
  });
});
