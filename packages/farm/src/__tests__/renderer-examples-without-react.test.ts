import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repo = path.resolve(import.meta.dirname, "../../../..");
/** Entries that import React, which an app on another renderer doesn't install. */
const REACT_ENTRIES = new Set([
  "@farm.js/core",
  "@farm.js/core/client",
  "@farm.js/core/image",
  "@farm.js/core/i18n/client",
  "@farm.js/core/query/client",
  "@farm.js/core/server-fn/client",
  "@farm.js/core/server-query/client",
  "@farm.js/core/theme/client",
]);
const renderers = ["preact", "solid", "svelte", "vue"];

/** The files under `directory` that import a value from one of `REACT_ENTRIES`. */
function reactImports(directory: string): string[] {
  return readdirSync(path.join(repo, directory), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(?:ts|tsx|vue|svelte)$/.test(file) && !/node_modules|\.farm/.test(file))
    .flatMap((file) => {
      const source = readFileSync(path.join(repo, directory, file), "utf8");
      return [...source.matchAll(/^\s*import (?!type\b)[^;]*?from "(@farm\.js\/core[^"]*)"/gm)]
        .filter((match) => REACT_ENTRIES.has(match[1]))
        .map((match) => `${file}: ${match[1]}`);
    });
}

describe("apps on another renderer import nothing that needs React", () => {
  it.each(renderers)("examples/%s-renderer", (renderer) => {
    expect(reactImports(`examples/${renderer}-renderer`)).toEqual([]);
  });

  it.each(renderers)("the generator's %s overlay", (renderer) => {
    expect(reactImports(`packages/create-farm-app/templates/_renderers/${renderer}`)).toEqual([]);
  });
});
