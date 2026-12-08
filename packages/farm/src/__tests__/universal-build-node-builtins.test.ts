import { builtinModules } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rolldown } from "rolldown";
import { afterEach, describe, expect, it } from "vitest";
import { prefixNodeBuiltinImports, runsOnDeno } from "../nitro/universal-build";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Bundles the way Nitro's Rolldown builder does: every builtin external, bare or `node:`. */
async function bundle(prepare: (config: Record<string, any>) => void): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "farm-node-builtins-"));
  dirs.push(dir);
  // The bare imports tsup leaves in Farm.js's published files, next to one already prefixed.
  await writeFile(
    join(dir, "entry.mjs"),
    [
      'import { gzip } from "zlib";',
      'import { AsyncLocalStorage } from "async_hooks";',
      'import { readFile } from "fs/promises";',
      'import { join } from "node:path";',
      'import { helper } from "./helper.mjs";',
      "export const run = () => [gzip, AsyncLocalStorage, readFile, join, helper];",
      'export const lazy = () => import("stream");',
      "",
    ].join("\n"),
  );
  await writeFile(join(dir, "helper.mjs"), "export const helper = 1;\n");
  const config: Record<string, any> = {
    input: join(dir, "entry.mjs"),
    external: [...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
    output: { dir: join(dir, "out"), format: "esm", entryFileNames: "index.mjs" },
  };
  prepare(config);
  const build = await rolldown(config);
  await build.write(config.output);
  await build.close();
  return readFile(join(dir, "out", "index.mjs"), "utf8");
}

function specifiers(code: string): string[] {
  return [...code.matchAll(/(?:from\s*|import\s*\(\s*)["']([^"']+)["']/g)]
    .map((match) => match[1]!)
    .sort();
}

describe("prefixNodeBuiltinImports", () => {
  it("writes the server's builtin imports as node: specifiers, which Deno before 2.9 requires", async () => {
    expect(specifiers(await bundle(() => {}))).toEqual([
      "async_hooks",
      "fs/promises",
      "node:path",
      "stream",
      "zlib",
    ]);
    expect(specifiers(await bundle(prefixNodeBuiltinImports))).toEqual([
      "node:async_hooks",
      "node:fs/promises",
      "node:path",
      "node:stream",
      "node:zlib",
    ]);
  });

  it("keeps configured paths and leaves other externals alone", () => {
    const fromFunction = { output: { paths: (id: string) => (id === "pkg" ? "./pkg.mjs" : id) } };
    prefixNodeBuiltinImports(fromFunction);
    const paths = fromFunction.output.paths;
    expect([paths("pkg"), paths("react"), paths("util"), paths("node:util")]).toEqual([
      "./pkg.mjs",
      "react",
      "node:util",
      "node:util",
    ]);

    const fromRecord = { output: [{ paths: { alias: "events" } as any }] };
    prefixNodeBuiltinImports(fromRecord);
    expect(fromRecord.output[0]!.paths("alias")).toBe("node:events");

    expect(() => prefixNodeBuiltinImports({})).not.toThrow();
    expect(() => prefixNodeBuiltinImports(undefined)).not.toThrow();
  });
});

describe("runsOnDeno", () => {
  it("names the Nitro presets whose server runs on Deno", () => {
    expect(["deno", "deno-server", "deno-deploy", "netlify-edge"].every(runsOnDeno)).toBe(true);
    expect(["node-server", "bun", "vercel", "netlify", "cloudflare-module"].some(runsOnDeno)).toBe(
      false,
    );
  });
});
