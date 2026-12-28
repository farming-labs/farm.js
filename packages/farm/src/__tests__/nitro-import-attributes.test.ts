// @vitest-environment node

import path from "node:path";
import { rolldown } from "rolldown";
import { describe, expect, it, vi } from "vitest";
import { skipImportAttributesParse } from "../nitro/import-attributes";

const bundleDir = path.resolve("/app/.farm/ssr");
const inBundle = path.join(bundleDir, "assets/chunk.js");

/** Nitro's plugin, as Farm.js finds it in the bundler config, and the files it is left to parse. */
function nitroPlugin() {
  const parse = vi.fn((_code: string, _id: string) => ({ code: "compiled" }));
  const filter = { code: /text|bytes/ };
  const plugin = {
    name: "nitro:import-attributes",
    transform: { order: "pre", filter, handler: parse },
  };
  skipImportAttributesParse([null, [{ name: "other" }, plugin]], bundleDir);
  return { parse, filter, transform: plugin.transform };
}

/** `source` as Rolldown prints it in the SSR bundle. */
async function print(source: string, minify: boolean): Promise<string> {
  const build = await rolldown({
    input: "entry",
    external: /^ext/,
    plugins: [
      {
        name: "entry",
        resolveId: (id) => (id === "entry" ? id : null),
        load: (id) => (id === "entry" ? source : null),
      },
    ],
  });
  try {
    return (await build.generate({ format: "esm", minify })).output[0].code;
  } finally {
    await build.close();
  }
}

describe("Nitro's import attributes in the SSR bundle", () => {
  it.each([
    'import a from "ext" with { type: "text" }; console.log(a);',
    `import a from "ext" with /* c */ { "type": 'bytes', other: "x" }; console.log(a);`,
    'export { a } from "ext" with { type: "text" };',
    'export * from "ext" with { type: "bytes" };',
    'export const a = () => import("ext", { with: { type: "text" } });',
    'export const a = () => import("ext", { "with": { "type": "bytes" } });',
  ])("leaves %s to Nitro", async (source) => {
    for (const minify of [false, true]) {
      const { parse, transform } = nitroPlugin();
      const code = await print(source, minify);
      expect(transform.handler(code, inBundle)).toEqual({ code: "compiled" });
      expect(parse).toHaveBeenCalledWith(code, inBundle);
    }
  });

  it("doesn't parse a bundle that only has the words", async () => {
    const source = `
      export const field = { type: "text", name: "q" };
      export const schema = { with: { email: true }, content: { type: "text" } };
      export const help = 'Import it with { type: "json" }, or send { type: "text" }';
    `;
    for (const minify of [false, true]) {
      const { parse, transform } = nitroPlugin();
      expect(transform.handler(await print(source, minify), inBundle)).toBeUndefined();
      expect(parse).not.toHaveBeenCalled();
    }
  });

  it("leaves every file outside the bundle to Nitro", () => {
    const { parse, filter, transform } = nitroPlugin();
    const code = 'export const field = { type: "text" };';
    for (const id of ["/app/server/routes/a.ts", "/app/.farm/ssr-other/a.js"]) {
      transform.handler(code, path.resolve(id));
    }
    expect(parse).toHaveBeenCalledTimes(2);
    expect(transform).toMatchObject({ order: "pre", filter });
  });
});
