import { describe, expect, it } from "vitest";
import { createFarmCacheKey } from "../cache";

describe("createFarmCacheKey plain keys", () => {
  it("matches the slow path byte for byte for route-data string keys", () => {
    const key = createFarmCacheKey(["route-data", "user"]);
    const slowPath = `[${JSON.stringify("route-data")},${JSON.stringify("user")}]`;
    expect(key).toBe('["route-data","user"]');
    expect(key).toBe(slowPath);
  });

  it("matches JSON.stringify for a quote, a newline, and a slash", () => {
    const raw = 'say "hi"\n/users\\id';
    const key = createFarmCacheKey(["route-data", raw]);
    expect(key).toBe(`[${JSON.stringify("route-data")},${JSON.stringify(raw)}]`);
    expect(key).toBe('["route-data","say \\"hi\\"\\n/users\\\\id"]');
    expect(createFarmCacheKey(["a/b"])).toBe(`[${JSON.stringify("a/b")}]`);
  });

  it("matches JSON.stringify for every code unit, including escapes and surrogates", () => {
    for (let code = 0; code <= 0xffff; code++) {
      const value = String.fromCharCode(code);
      expect(createFarmCacheKey(["route-data", value])).toBe(
        `[${JSON.stringify("route-data")},${JSON.stringify(value)}]`,
      );
    }
    for (const value of ["a\uD800b", "\uD800\uDC00", "\uDC00\uD800", "😀/path"]) {
      expect(createFarmCacheKey([value])).toBe(`[${JSON.stringify(value)}]`);
    }
  });

  it("matches the slow path for nested plain values and every number form", () => {
    expect(createFarmCacheKey(["route-data", ["user", 1, true, false, null, undefined]])).toBe(
      '["route-data",["user",number:1,boolean:true,boolean:false,null,undefined]]',
    );
    for (const value of [
      0,
      -0,
      1,
      -1,
      1.5,
      1e21,
      1e-7,
      -1e21,
      Number.MIN_VALUE,
      Number.MAX_VALUE,
      Number.MAX_SAFE_INTEGER,
      Number.MIN_SAFE_INTEGER,
      NaN,
      Infinity,
      -Infinity,
    ]) {
      expect(createFarmCacheKey(["route-data", value])).toBe(
        `["route-data",number:${String(value)}]`,
      );
    }
  });
});
