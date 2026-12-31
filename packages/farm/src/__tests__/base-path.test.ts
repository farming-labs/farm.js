import { describe, expect, it } from "vitest";
import { applyFarmBasePath, normalizeFarmConfigBasePath, stripFarmBasePath } from "../base-path";
import { FarmApp } from "../app";
import { localizeFarmPathname } from "../i18n/routing";
import { resolveConfigRedirectDestination } from "../plugins/route-pattern";
import { setFarmTrailingSlashPreference } from "../trailing-slash";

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
