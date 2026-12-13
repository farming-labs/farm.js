import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The Reference page is the map of @farm.js/core subpaths. Every public subpath must appear there,
// either as a row linking to its guide or on the tooling and renderer-author line, so a new export
// cannot ship without a pointer. `./internal/*` subpaths are not public and are not listed.
const repoRoot = path.resolve(__dirname, "../../../..");
const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");

const publicSubpaths = Object.keys(
  (JSON.parse(read("packages/farm/package.json")) as { exports: Record<string, unknown> }).exports,
)
  .filter((key) => key !== "." && !key.startsWith("./internal/"))
  .map((key) => `@farm.js/core/${key.slice(2)}`);

describe("reference page exports", () => {
  const reference = read("docs/src/app/docs/reference/page.md");

  it("finds the public subpaths in package.json", () => {
    expect(publicSubpaths.length).toBeGreaterThan(60);
  });

  it.each(publicSubpaths)("lists %s", (specifier) => {
    // Match the whole specifier so `@farm.js/core/api/client` does not count for `@farm.js/core/api`.
    const escaped = specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    expect(reference).toMatch(new RegExp(`${escaped}(?![\\w/-])`));
  });

  it("no longer calls storage.client the current beta name", () => {
    for (const file of [
      "docs/src/app/docs/reference/page.md",
      "docs/src/app/docs/storage/page.md",
    ]) {
      expect(read(file), file).not.toMatch(/current beta[^.\n]*`?storage/);
    }
  });
});
