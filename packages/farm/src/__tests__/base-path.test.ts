import { describe, expect, it } from "vitest";
import {
  applyFarmBasePath,
  canonicalizeAppRelativeHref,
  normalizeFarmConfigBasePath,
  stripFarmBasePath,
} from "../base-path";
import { FarmApp } from "../app";
import { localizeFarmPathname } from "../i18n/routing";
import { resolveConfigRedirectDestination } from "../plugins/route-pattern";
import { setFarmTrailingSlashPreference } from "../trailing-slash";

const FARM_HREF_ORIGIN = "http://farm.local";

/** The previous `new URL` result: pathname + search + hash, or the origin error. */
function expectSameCanonicalHref(href: string): void {
  let expected: string | undefined;
  let failure: unknown;
  try {
    const resolved = new URL(href, FARM_HREF_ORIGIN);
    if (resolved.origin !== FARM_HREF_ORIGIN) {
      throw new Error("Farm app-relative href cannot change the URL origin.");
    }
    expected = `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch (error) {
    failure = error;
  }
  if (failure) {
    expect(() => canonicalizeAppRelativeHref(href)).toThrow(
      failure instanceof Error ? failure.message : String(failure),
    );
    return;
  }
  expect(canonicalizeAppRelativeHref(href)).toBe(expected);
}

describe("Farm base paths", () => {
  it("applies the base path only to app-relative hrefs", () => {
    expect(applyFarmBasePath("/reports", "/console")).toBe("/console/reports");
    expect(applyFarmBasePath("/console/reports", "/console")).toBe("/console/reports");
    expect(applyFarmBasePath("//cdn.example/reports", "/console")).toBe("//cdn.example/reports");
  });

  it("links the app root to the base path the server answers without a redirect", () => {
    expect(applyFarmBasePath("/", "/console", false)).toBe("/console");
    expect(applyFarmBasePath("/?a=1", "/console", false)).toBe("/console?a=1");
    expect(applyFarmBasePath("/#top", "/console", false)).toBe("/console#top");
    expect(applyFarmBasePath("/", "/console", true)).toBe("/console/");
    expect(applyFarmBasePath("/?a=1", "/console", true)).toBe("/console/?a=1");
    expect(applyFarmBasePath("/reports/", "/console", false)).toBe("/console/reports/");
    expect(applyFarmBasePath("/", "/")).toBe("/");
  });

  it("follows the app trailing-slash preference for the root by default", () => {
    try {
      setFarmTrailingSlashPreference(false);
      expect(applyFarmBasePath("/", "/console")).toBe("/console");
      setFarmTrailingSlashPreference(true);
      expect(applyFarmBasePath("/", "/console")).toBe("/console/");
    } finally {
      setFarmTrailingSlashPreference(false);
    }
  });

  it("redirects a configured root destination to the base path the app answers", () => {
    try {
      setFarmTrailingSlashPreference(false);
      expect(resolveConfigRedirectDestination("/", undefined, undefined, "/console")).toBe(
        "/console",
      );
      setFarmTrailingSlashPreference(true);
      expect(resolveConfigRedirectDestination("/", undefined, undefined, "/console")).toBe(
        "/console/",
      );
    } finally {
      setFarmTrailingSlashPreference(false);
    }
  });

  it("canonicalizes app-relative hrefs before applying the base path", () => {
    expect(applyFarmBasePath("/%2e%2e/admin?mode=edit#settings", "/console")).toBe(
      "/console/admin?mode=edit#settings",
    );
    expect(applyFarmBasePath("/reports/../admin", "/console")).toBe("/console/admin");
    expect(applyFarmBasePath("/console/%2e%2e/admin", "/console")).toBe("/console/admin");
  });

  it("rejects app-relative hrefs that browsers interpret as another origin", () => {
    expect(() => applyFarmBasePath("/\\evil.example/path", "/console")).toThrow(
      /cannot change the URL origin/,
    );
  });

  it("matches URL canonicalization and skips the parser for a clean app href", () => {
    const hrefs = [
      "/a/../b",
      "/./a",
      "/%2e%2e/secret",
      "/a?b=1#c",
      "https://evil.example/a",
      "//cdn.example/a",
      "/a\\b",
      "/docs/guide?x=1#top",
      "/docs/a?x=1#h",
      "/",
      "/docs/guide/",
      "/foo//bar",
      "/foo/.bar",
      "/foo/..bar",
      "/foo/...",
      "/.",
      "/..",
      "/foo/.",
      "/foo/..",
      "/foo/./bar",
      "/foo/bar/..?x=1#h",
      "/a/..?",
      "/a/..#",
      "/?",
      "/#",
      "/a?",
      "/a#",
      "/a?#b",
      "/a?b#",
      "/search?q=a'b#x",
      "/a b",
      "/\\evil.example/path",
      "",
      "docs",
    ];
    for (const href of hrefs) expectSameCanonicalHref(href);

    const OriginalURL = globalThis.URL;
    let urlConstructions = 0;
    function SpyURL() {
      urlConstructions += 1;
      throw new Error("URL parser should not run");
    }
    globalThis.URL = SpyURL as unknown as typeof URL;
    let clean: string | undefined;
    let slowError: unknown;
    try {
      clean = canonicalizeAppRelativeHref("/docs/guide?x=1#top");
      canonicalizeAppRelativeHref("/a/../b");
    } catch (error) {
      slowError = error;
    } finally {
      globalThis.URL = OriginalURL;
    }
    expect(clean).toBe("/docs/guide?x=1#top");
    expect(urlConstructions).toBe(1);
    expect(slowError).toBeInstanceOf(Error);
    expect((slowError as Error).message).toBe("URL parser should not run");
  });

  it("strips the base path without changing paths outside it", () => {
    expect(stripFarmBasePath("/console/reports", "/console")).toBe("/reports");
    expect(stripFarmBasePath("/console", "/console")).toBe("/");
    expect(stripFarmBasePath("/reports", "/console")).toBe("/reports");
  });

  it("percent-encodes a base path the way parsed request URLs spell it", () => {
    expect(normalizeFarmConfigBasePath("/my docs")).toBe("/my%20docs");
    expect(normalizeFarmConfigBasePath("/文档")).toBe("/%E6%96%87%E6%A1%A3");
    expect(normalizeFarmConfigBasePath("/my%20docs")).toBe("/my%20docs");
    expect(normalizeFarmConfigBasePath(" my docs//guides/ ")).toBe("/my%20docs/guides");

    expect(applyFarmBasePath("/my docs/x", "/my docs", false)).toBe("/my%20docs/x");
    expect(applyFarmBasePath("/x", "/文档", false)).toBe("/%E6%96%87%E6%A1%A3/x");
    expect(stripFarmBasePath("/my%20docs/x", "/my docs")).toBe("/x");
    expect(stripFarmBasePath("/%E6%96%87%E6%A1%A3/x", "/文档")).toBe("/x");
    expect(stripFarmBasePath(new URL("http://a/my docs/x").pathname, "/my docs")).toBe("/x");
  });

  it("uses the canonical base path for direct FarmApp theme cookies", () => {
    const config = new FarmApp({ basePath: " docs//guides/ ", theme: {} }).getConfig();

    expect(config.basePath).toBe("/docs/guides");
    expect(config.theme.cookiePath).toBe("/docs/guides");
  });

  it("spells the root with a FarmApp's trailingSlash before any page renders", () => {
    try {
      setFarmTrailingSlashPreference(false);
      const config = new FarmApp({
        basePath: "/console",
        trailingSlash: true,
        i18n: { locales: ["en", "fr"], defaultLocale: "en" },
      }).getConfig();

      // What a dev config redirect or a build-time docs page writes, before any render.
      expect(applyFarmBasePath("/", config.basePath)).toBe("/console/");
      // The default locale's home, from the i18n config the app resolved itself.
      expect(config.i18n.trailingSlash).toBe(true);
      expect(localizeFarmPathname("/", "en", config.i18n)).toBe("/console/");
    } finally {
      setFarmTrailingSlashPreference(false);
    }
  });
});
