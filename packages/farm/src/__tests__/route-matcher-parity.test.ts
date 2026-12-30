// @vitest-environment node
import { describe, expect, it } from "vitest";
import { generateRuntimePathMatcherSource } from "../nitro/universal-build";
import { compileConfigRoutePattern, resolveConfigRoutePathname } from "../plugins/route-pattern";

const prodMatch = new Function(
  `${generateRuntimePathMatcherSource()}\nreturn matchRuntimePathPattern;`,
)() as (pattern: string, pathname: string) => Record<string, string> | null;

function devMatches(pattern: string, pathname: string): boolean {
  // Mirrors the dev plugins: compile the source once, then test the resolved
  // request pathname against it (see plugins/headers.ts and rewrites.ts).
  const { regex } = compileConfigRoutePattern(pattern);
  return regex.test(resolveConfigRoutePathname(pathname).pathname);
}

function prodMatches(pattern: string, pathname: string): boolean {
  return prodMatch(pattern, pathname) !== null;
}

/**
 * A redirect, rewrite, or header rule is authored once and has to behave the
 * same in `farm dev` as in a built app. These pairs pin the two matchers to
 * one another rather than to a hand-written expectation, so a change to either
 * side has to be made deliberately on both.
 */
const cases: Array<{ pattern: string; path: string; expected: boolean; why: string }> = [
  // Zero-consume non-terminal wildcards: a `*`/`:name*` in the middle of a
  // pattern is allowed to match no segments at all and collapse the
  // surrounding separators, which is the production behavior and matches the
  // path-to-regexp convention the config syntax is modeled on.
  { pattern: "/x/*/y", path: "/x/y", expected: true, why: "bare wildcard consumes zero segments" },
  {
    pattern: "/docs/:slug*/end",
    path: "/docs/end",
    expected: true,
    why: "named catch-all consumes zero segments",
  },
  { pattern: "/x/*/y", path: "/x/a/y", expected: true, why: "wildcard consumes one segment" },
  { pattern: "/x/*/y", path: "/x/a/b/y", expected: true, why: "wildcard consumes many segments" },
  { pattern: "/x/*/y", path: "/x/a/b", expected: false, why: "suffix must still match" },
  {
    pattern: "/docs/:slug*/end",
    path: "/docs/a/b/end",
    expected: true,
    why: "named catch-all consumes many segments",
  },

  // Trailing slashes are normalized away before matching.
  { pattern: "/old", path: "/old/", expected: true, why: "trailing slash on the request" },
  { pattern: "/old/", path: "/old/", expected: true, why: "trailing slash on both" },
  { pattern: "/old/", path: "/old", expected: true, why: "trailing slash on the source" },
  { pattern: "/old/", path: "/old/a", expected: false, why: "the source's slash is no prefix" },
  { pattern: "/old/", path: "/", expected: false, why: "the source's slash is not the root" },
  { pattern: "/blog/:slug/", path: "/blog/hello/", expected: true, why: "param before the slash" },
  {
    pattern: "/blog/[slug]/",
    path: "/blog/hello",
    expected: true,
    why: "bracket before the slash",
  },
  {
    pattern: "/files/:path*/",
    path: "/files/a/b/",
    expected: true,
    why: "catch-all, then a slash",
  },
  {
    pattern: "/files/:path*/",
    path: "/files",
    expected: true,
    why: "empty catch-all, then a slash",
  },
  { pattern: "/files/[...path]/", path: "/files", expected: false, why: "required catch-all" },
  { pattern: "/old", path: "/old", expected: true, why: "exact" },
  { pattern: "/old", path: "/older", expected: false, why: "not a prefix match" },
  { pattern: "/", path: "/", expected: true, why: "root" },
  {
    pattern: "/docs/:slug",
    path: "/docs/hello%20world",
    expected: true,
    why: "encoded dynamic segment",
  },

  // Ordinary shapes that already agreed, kept so a fix cannot regress them.
  { pattern: "/blog/:slug", path: "/blog/hello", expected: true, why: "named param" },
  { pattern: "/blog/:slug", path: "/blog/a/b", expected: false, why: "param is one segment" },
  { pattern: "/files/:path*", path: "/files/a/b/c", expected: true, why: "terminal catch-all" },
  { pattern: "/files/:path*", path: "/files", expected: true, why: "terminal catch-all is empty" },
  {
    pattern: "/files/:path*.json",
    path: "/files.json",
    expected: false,
    why: "a literal suffix belongs to the catch-all segment",
  },
  {
    pattern: "/files/:path*.json",
    path: "/files/report.json.bak",
    expected: false,
    why: "the suffix must end the segment",
  },

  // Bracket and `*name` segments: the production matcher has always read them,
  // and the dev/RSC compiler used to escape them as literal characters.
  { pattern: "/old/[slug]", path: "/old/a", expected: true, why: "bracket param" },
  {
    pattern: "/old/[slug]",
    path: "/old/a/b",
    expected: false,
    why: "bracket param is one segment",
  },
  { pattern: "/d/[...p]", path: "/d/a/b", expected: true, why: "required catch-all" },
  { pattern: "/d/[...p]", path: "/d", expected: false, why: "required catch-all is not empty" },
  { pattern: "/d/[[...p]]", path: "/d/a/b", expected: true, why: "optional catch-all" },
  { pattern: "/d/[[...p]]", path: "/d", expected: true, why: "optional catch-all is empty" },
  { pattern: "/x/[...p]/end", path: "/x/a/b/end", expected: true, why: "inner catch-all" },
  { pattern: "/x/[...p]/end", path: "/x/end", expected: false, why: "inner catch-all is required" },
  { pattern: "/x/[[...p]]/end", path: "/x/end", expected: true, why: "inner optional catch-all" },
  { pattern: "/a/*tail", path: "/a/b/c", expected: true, why: "named star catch-all" },
  { pattern: "/a/*tail", path: "/a", expected: false, why: "named star catch-all is required" },
  { pattern: "/a/x[id]", path: "/a/x1", expected: false, why: "partial segment stays literal" },

  // `:name+` is the documented required catch-all: one or more segments.
  { pattern: "/api/:path+", path: "/api/users", expected: true, why: "plus catch-all, one" },
  { pattern: "/api/:path+", path: "/api/a/b", expected: true, why: "plus catch-all, many" },
  { pattern: "/api/:path+", path: "/api", expected: false, why: "plus catch-all is required" },
  { pattern: "/api/:path+", path: "/api/", expected: false, why: "plus catch-all, bare slash" },
  { pattern: "/x/:p+/end", path: "/x/a/b/end", expected: true, why: "inner plus catch-all" },
  { pattern: "/x/:p+/end", path: "/x/end", expected: false, why: "inner plus is required" },
  { pattern: "/files/:p+.json", path: "/files/a/b.json", expected: true, why: "plus suffix" },
  { pattern: "/files/:p+.json", path: "/files/a/.json", expected: true, why: "plus suffix" },
  { pattern: "/files/:p+.json", path: "/files/.json", expected: false, why: "plus needs a stem" },
  { pattern: "/files/:p+.json", path: "/files.json", expected: false, why: "plus suffix" },
  { pattern: "/files/:p+.json", path: "/files/a.json.bak", expected: false, why: "suffix ends" },
  { pattern: "/files/:p*.json", path: "/files/.json", expected: true, why: "star may be empty" },
  { pattern: "/a/x[id]", path: "/a/x[id]", expected: true, why: "partial segment literal" },
];

describe("config route matcher dev/prod parity", () => {
  for (const { pattern, path, expected, why } of cases) {
    it(`${pattern} vs ${path} (${why})`, () => {
      expect({ dev: devMatches(pattern, path), prod: prodMatches(pattern, path) }).toEqual({
        dev: expected,
        prod: expected,
      });
    });
  }

  // Agreeing on whether a rule fires is not enough: both sides also have to
  // capture the same thing, or the rule fires in both and rewrites to two
  // different destinations.
  const captureCases: Array<{ pattern: string; path: string; name: string; expected: string }> = [
    { pattern: "/x/*/y", path: "/x/a/b/y", name: "wildcard", expected: "a/b" },
    { pattern: "/x/*/y", path: "/x/y", name: "wildcard", expected: "" },
    { pattern: "/docs/:slug*/end", path: "/docs/a/b/end", name: "slug", expected: "a/b" },
    { pattern: "/docs/:slug*/end", path: "/docs/end", name: "slug", expected: "" },
    { pattern: "/files/:path*", path: "/files/a/b", name: "path", expected: "a/b" },
    { pattern: "/files/:path*", path: "/files", name: "path", expected: "" },
    { pattern: "/docs/:slug", path: "/docs/hello%20world", name: "slug", expected: "hello world" },
    { pattern: "/files/:p*.json", path: "/files/a.json", name: "p", expected: "a" },
    { pattern: "/files/:p*.json", path: "/files/a/b%2Ejson/", name: "p", expected: "a/b" },
    { pattern: "/files/:p*.tar.gz/raw", path: "/files/a/b.tar.gz/raw", name: "p", expected: "a/b" },
    { pattern: "/files/:p*.js/:id", path: "/files/a.js/b.js/id", name: "p", expected: "a.js/b" },
    // Double-encoded input must decode exactly once. Decoding twice turns a
    // literal "%2541BC" segment into "ABC" and can resolve the wrong record.
    { pattern: "/docs/:slug", path: "/docs/%2541BC", name: "slug", expected: "%41BC" },
    { pattern: "/docs/:slug", path: "/docs/a%252Fb", name: "slug", expected: "a%2Fb" },
    { pattern: "/old/[slug]", path: "/old/hello%20world", name: "slug", expected: "hello world" },
    { pattern: "/d/[...p]", path: "/d/a/b", name: "p", expected: "a/b" },
    { pattern: "/d/[[...p]]", path: "/d/a/b", name: "p", expected: "a/b" },
    { pattern: "/d/[[...p]]", path: "/d", name: "p", expected: "" },
    { pattern: "/x/[...p]/end", path: "/x/a/b/end", name: "p", expected: "a/b" },
    { pattern: "/a/*tail", path: "/a/b/c", name: "tail", expected: "b/c" },
    { pattern: "/api/:path+", path: "/api/users", name: "path", expected: "users" },
    { pattern: "/api/:path+", path: "/api/a/b", name: "path", expected: "a/b" },
    { pattern: "/x/:p+/end", path: "/x/a/b/end", name: "p", expected: "a/b" },
    { pattern: "/files/:p+.json", path: "/files/a/b.json", name: "p", expected: "a/b" },
    { pattern: "/files/:p+.json", path: "/files/a/.json", name: "p", expected: "a" },
    { pattern: "/files/:p+.js/:id", path: "/files/a.js/b.js/id", name: "p", expected: "a.js/b" },
  ];

  for (const { pattern, path, name, expected } of captureCases) {
    it(`captures the same value for ${pattern} vs ${path}`, () => {
      const compiled = compileConfigRoutePattern(pattern);
      const match = resolveConfigRoutePathname(path).pathname.match(compiled.regex);
      const token = compiled.tokens.find(
        (entry) => (entry.kind === "wildcard" ? "wildcard" : entry.name) === name,
      );
      const devCapture = match?.[token!.captureIndex] ?? "";
      const prodCapture = prodMatch(pattern, path)?.[name] ?? "";

      expect({ dev: devCapture, prod: prodCapture }).toEqual({ dev: expected, prod: expected });
    });
  }

  it("names the `:name+` production param without the modifier", () => {
    expect({ ...prodMatch("/api/:path+", "/api/a/b") }).toEqual({ path: "a/b" });
    expect({ ...prodMatch("/api/:path+", "/api/a") }).toEqual({ path: "a" });
    expect({ ...prodMatch("/files/:p+.json", "/files/a/.json") }).toEqual({ p: "a" });
  });

  // Page routes go through the same generated matcher with bracket syntax, so
  // a percent-bearing slug has to survive with a single decode there too.
  it("decodes bracket-syntax page params exactly once", () => {
    expect(prodMatch("/docs/[slug]", "/docs/%2541BC")).toMatchObject({ slug: "%41BC" });
    expect(prodMatch("/docs/[slug]", "/docs/hello%2520world")).toMatchObject({
      slug: "hello%20world",
    });
  });
});
