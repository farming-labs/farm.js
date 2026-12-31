import { describe, expect, it } from "vitest";
import { resolveFarmI18nConfig } from "../i18n/config";
import {
  applyConfigResponseHeaders,
  createConfigHeadersMatcher,
  createConfigRedirectMatcher,
  createConfigRewriteMatcher,
} from "../plugins/config-routes";
import { compileConfigRoutePattern, isConfigRedirectToSamePath } from "../plugins/route-pattern";

/**
 * The config route matchers servers that answer with Web Responses use (the RSC pipeline): the
 * same rules as the dev plugins, which are built on them.
 */
describe("config route matchers", () => {
  const options = { basePath: "/console" };

  it("redirect below the basePath, keeping the query and encoded slashes", () => {
    const match = createConfigRedirectMatcher(
      [
        { source: "/old", destination: "/new", permanent: true },
        { source: "/cfg/:slug", destination: "/:slug" },
      ],
      options,
    );
    expect(match(new URL("https://farm.test/console/old/?q=1"))).toEqual({
      destination: "/console/new?q=1",
      statusCode: 308,
    });
    expect(match(new URL("https://farm.test/console/cfg/%2F%2Fexample.com"))).toEqual({
      destination: "/console/%2F%2Fexample.com",
      statusCode: 307,
    });
    expect(match(new URL("https://farm.test/console/other"))).toBeNull();
    expect(() =>
      createConfigRedirectMatcher([{ source: "/a", destination: "/b", statusCode: 200 as 307 }]),
    ).toThrow(RangeError);
    expect(() => createConfigRedirectMatcher([{ source: "a", destination: "/b" }])).toThrow(
      'must start with "/"',
    );
  });

  it("match bracket sources and fill bracket destinations as production does", () => {
    const redirect = createConfigRedirectMatcher([
      { source: "/redirect-param/[value]", destination: "/target/[value]" },
      { source: "/docs/[...path]", destination: "/guides/[...path]" },
      { source: "/g/[[...path]]", destination: "/groups/[[...path]]" },
      { source: "/k/[id]", destination: "/keep/[other]" },
    ]);
    // The Location production-ssg.test.ts expects from the built server.
    expect(
      redirect(new URL("https://farm.test/redirect-param/question%3Fhash%23slash%2Fvalue")),
    ).toEqual({ destination: "/target/question%3Fhash%23slash%2Fvalue", statusCode: 307 });
    expect(redirect(new URL("https://farm.test/docs/a/b c"))?.destination).toBe("/guides/a/b%20c");
    expect(redirect(new URL("https://farm.test/docs"))).toBeNull();
    expect(redirect(new URL("https://farm.test/g"))?.destination).toBe("/groups/");
    expect(redirect(new URL("https://farm.test/k/1"))?.destination).toBe("/keep/[other]");

    const rewrite = createConfigRewriteMatcher([
      { source: "/alias/[...parts]", destination: "/posts/[...parts]" },
    ]);
    expect(rewrite(new URL("https://farm.test/alias/a/b?q=1"))?.href).toBe(
      "https://farm.test/posts/a/b?q=1",
    );

    const headers = createConfigHeadersMatcher([
      { source: "/blog/[slug]", headers: [{ key: "x-blog", value: "on" }] },
    ]);
    expect(headers(new URL("https://farm.test/blog/hello"))).toHaveLength(1);
    expect(headers(new URL("https://farm.test/blog/a/b"))).toHaveLength(0);
  });

  it("match a source written with a trailing slash, as production does", () => {
    const url = (pathname: string) => new URL(`https://farm.test/console${pathname}`);
    const redirect = createConfigRedirectMatcher(
      [
        { source: "/old/", destination: "/new" },
        { source: "/blog/:slug/", destination: "/posts/:slug/" },
        { source: "/docs/:path*/", destination: "/guides/:path*" },
      ],
      options,
    );
    const rewrite = createConfigRewriteMatcher(
      [{ source: "/app/", destination: "/home" }],
      options,
    );
    const headers = createConfigHeadersMatcher(
      [{ source: "/app/", headers: [{ key: "x-app", value: "on" }] }],
      options,
    );
    for (const slash of ["", "/"]) {
      expect(redirect(url(`/old${slash}`))?.destination).toBe("/console/new");
      expect(redirect(url(`/blog/hello${slash}`))?.destination).toBe("/console/posts/hello/");
      expect(redirect(url(`/docs/a/b${slash}`))?.destination).toBe("/console/guides/a/b");
      expect(rewrite(url(`/app${slash}`))?.pathname).toBe("/home");
      expect(headers(url(`/app${slash}`))).toHaveLength(1);
    }
    expect(redirect(url("/older/"))).toBeNull();
    expect(redirect(url("/old/more"))).toBeNull();
  });

  it("skip a redirect that only adds or removes a trailing slash", () => {
    const strip = createConfigRedirectMatcher([
      { source: "/:path*/", destination: "/:path*", permanent: true },
      { source: "/old", destination: "/new" },
    ]);
    expect(strip(new URL("https://farm.test/about"))).toBeNull();
    expect(strip(new URL("https://farm.test/about/?q=1"))).toBeNull();
    // The rules after it still apply.
    expect(strip(new URL("https://farm.test/old/"))?.destination).toBe("/new");
    for (const [source, destination, samePath] of [
      ["/about/", "/about", true],
      ["/about", "/about/?from=slash#top", true],
      ["/about/", "/console/about", true],
      ["/blog/:slug/", "/blog/$1", true],
      ["/blog/[slug]", "/blog/:slug/", true],
      ["/files/*/", "/files/*", true],
      ["/", "/", true],
      ["/:a/:b/", "/:b/:a", false],
      ["/docs/:path*/", "/docs", false],
      ["/about/", "/about-us", false],
      ["/about/", "https://farm.test/about", false],
      ["/about/", "//farm.test/about", false],
    ] as const) {
      expect(
        isConfigRedirectToSamePath({ source, destination }, "/console"),
        `${source} to ${destination}`,
      ).toBe(samePath);
    }
  });

  it("keep `**` a zero-or-more glob next to star catch-all sources", () => {
    const glob = compileConfigRoutePattern("/api/cors/closed/**");
    expect(glob.regex.test("/api/cors/closed")).toBe(true);
    expect(glob.regex.test("/api/cors/closed/a/b")).toBe(true);

    const required = compileConfigRoutePattern("/files/*path");
    expect(required.regex.test("/files")).toBe(false);
    expect(required.regex.test("/files/a/b")).toBe(true);
  });

  it("match `:name+` sources as a required catch-all and fill `:name+` destinations", () => {
    const redirect = createConfigRedirectMatcher([
      { source: "/old/:path+", destination: "/new/:path+" },
      { source: "/files/:p+.json", destination: "/data/:p+.json" },
    ]);
    expect(redirect(new URL("https://farm.test/old/a/b"))?.destination).toBe("/new/a/b");
    expect(redirect(new URL("https://farm.test/old/a%2Fb/c"))?.destination).toBe("/new/a%2Fb/c");
    expect(redirect(new URL("https://farm.test/old"))).toBeNull();
    expect(redirect(new URL("https://farm.test/files/a/.json"))?.destination).toBe("/data/a.json");
    expect(redirect(new URL("https://farm.test/files/.json"))).toBeNull();

    const rewrite = createConfigRewriteMatcher([{ source: "/api/:path+", destination: "/v2/$1" }]);
    expect(rewrite(new URL("https://farm.test/api/users"))?.pathname).toBe("/v2/users");
    expect(rewrite(new URL("https://farm.test/api"))).toBeNull();

    const headers = createConfigHeadersMatcher([
      { source: "/api/:path+", headers: [{ key: "x-api", value: "on" }] },
    ]);
    expect(headers(new URL("https://farm.test/api/a/b"))).toHaveLength(1);
    expect(headers(new URL("https://farm.test/api"))).toHaveLength(0);
  });

  it("rewrite to a destination URL in the request's locale", () => {
    const i18n = resolveFarmI18nConfig(
      { locales: ["en", "fr"], defaultLocale: "en" },
      { basePath: "/console" },
    );
    const match = createConfigRewriteMatcher(
      [
        { source: "/alias/:slug", destination: "/posts/:slug" },
        { source: "/away", destination: "https://example.com/x?from=farm" },
      ],
      { i18n, basePath: "/console" },
    );
    expect(match(new URL("https://farm.test/console/fr/alias/a?q=1"))?.href).toBe(
      "https://farm.test/console/fr/posts/a?q=1",
    );
    expect(match(new URL("https://farm.test/console/away?q=1"))?.href).toBe(
      "https://example.com/x?from=farm",
    );
    expect(match(new URL("https://farm.test/console/fr/other"))).toBeNull();
  });

  it("apply headers as the production entry does", () => {
    const match = createConfigHeadersMatcher(
      [
        { source: "/:path*", headers: [{ key: "Link", value: "</a.css>; rel=preload" }] },
        {
          source: "/about",
          headers: [
            { key: "x-config", value: "on" },
            { key: "Set-Cookie", value: "a=1" },
          ],
        },
      ],
      options,
    );
    const matched = match(new URL("https://farm.test/console/about"));
    expect(matched).toHaveLength(2);

    const response = new Response("ok", {
      status: 201,
      headers: { link: "</b.js>; rel=modulepreload", "set-cookie": "a=1", "x-config": "off" },
    });
    const applied = applyConfigResponseHeaders(response, matched);
    expect(applied.status).toBe(201);
    expect(applied.headers.get("link")).toBe("</b.js>; rel=modulepreload, </a.css>; rel=preload");
    expect(applied.headers.getSetCookie()).toEqual(["a=1"]);
    expect(applied.headers.get("x-config")).toBe("on");

    // Nothing to change: the same response, even when its headers are immutable.
    expect(applyConfigResponseHeaders(applied, matched)).toBe(applied);
    const immutable = Response.redirect("https://farm.test/console/x", 307);
    expect(applyConfigResponseHeaders(immutable, matched).headers.get("x-config")).toBe("on");
  });
});
