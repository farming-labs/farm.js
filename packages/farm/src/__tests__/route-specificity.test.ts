// @vitest-environment node

import path from "node:path";
import { rolldown } from "rolldown";
import { describe, expect, it } from "vitest";
import {
  compareRoutePatternSpecificity,
  compareRouteSpecificity,
  getRouteSpecificityKey,
  type RouteSegmentSpecificity,
} from "../routing/specificity";

function mostSpecificFirst(patterns: readonly string[]): string[] {
  return [...patterns].sort((left, right) => compareRoutePatternSpecificity(left, right));
}

describe("route pattern specificity ordering", () => {
  it("prefers an exact dynamic parent over its optional catch-all", () => {
    // /shoes must render /[category], not the empty case of the catch-all.
    expect(mostSpecificFirst(["/[category]/[[...rest]]", "/[category]"])).toEqual([
      "/[category]",
      "/[category]/[[...rest]]",
    ]);
  });

  it("prefers a static prefix over a longer all-dynamic route", () => {
    // An additive per-segment score ranked /[org]/[repo]/[ref] first purely
    // because it has more segments, so the production table disagreed with the
    // client matcher for /settings/a/b.
    expect(mostSpecificFirst(["/[org]/[repo]/[ref]", "/settings/[...path]"])).toEqual([
      "/settings/[...path]",
      "/[org]/[repo]/[ref]",
    ]);
  });

  it("orders static above dynamic above catch-all at the same position", () => {
    expect(mostSpecificFirst(["/blog/[...rest]", "/blog/[slug]", "/blog/new"])).toEqual([
      "/blog/new",
      "/blog/[slug]",
      "/blog/[...rest]",
    ]);
  });

  it("is a stable total order regardless of input order", () => {
    const patterns = ["/[category]/[[...rest]]", "/settings/[...path]", "/blog/new", "/[a]/[b]"];
    const forward = mostSpecificFirst(patterns);
    const reversed = mostSpecificFirst([...patterns].reverse());
    expect(reversed).toEqual(forward);
  });

  it("keeps specificity keys aligned with compareRouteSpecificity and tree-shakes unused key tables", async () => {
    // Every sequence up to three segments, so each hand-written key is compared with every
    // other key and with the route end at every position.
    const segments: RouteSegmentSpecificity[] = [
      "static",
      "dynamic",
      "catch-all",
      "optional-catch-all",
    ];
    const sequences: RouteSegmentSpecificity[][] = [[]];
    for (let start = 0; start < sequences.length; start++) {
      const prefix = sequences[start]!;
      if (prefix.length === 3) continue;
      for (const segment of segments) sequences.push([...prefix, segment]);
    }

    for (const left of sequences) {
      for (const right of sequences) {
        const cmp = Math.sign(compareRouteSpecificity(left, right));
        const leftKey = getRouteSpecificityKey(left);
        const rightKey = getRouteSpecificityKey(right);
        // The router compares keys by code unit, not by locale.
        const keyCmp = leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
        expect(keyCmp, `${left.join("/")} vs ${right.join("/")}`).toBe(cmp);
      }
    }

    const specificityEntry = path.resolve(process.cwd(), "src/routing/specificity.ts");
    const bundle = await rolldown({
      input: "\0entry",
      plugins: [
        {
          name: "virtual-entry",
          resolveId: (id) => (id === "\0entry" ? id : null),
          load: (id) =>
            id === "\0entry"
              ? `import { assertUniqueRouteParameter } from ${JSON.stringify(specificityEntry)}; console.log(assertUniqueRouteParameter);`
              : null,
        },
      ],
    });
    try {
      const { output } = await bundle.generate({ format: "es", minify: true });
      const code = output[0]?.code ?? "";
      expect(code).not.toContain("Object.fromEntries");
      expect(code).not.toContain("fromCharCode");
    } finally {
      await bundle.close();
    }
  });
});
