// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createFarmMetadataRouteResponse, type MetadataRouteContext } from "../metadata-route";
import { applyProductionMiddlewareHeaders } from "../middleware/production-runtime";
import { generateRuntimePathMatcherSource } from "../nitro/universal-build";
import { getRequestContext, setRequestContext } from "../request-context";
import { cloneFarmRequestWithContext, matchesFarmIfNoneMatch } from "../server-http";

const source = fs.readFileSync(path.join(process.cwd(), "src/nitro/universal-build.ts"), "utf8");

function section(start: string, end: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
}

// Expand the production build guards and run only metadata dispatch, so URL reads and
// clones from other parts of the request pipeline cannot affect the counts.
function runtime(images: boolean, application: boolean) {
  const image = {
    kind: "opengraph",
    pattern: "/users/[id]",
    sourceType: "static",
    staticInfo: { hash: "test", contentType: "image/png", byteLength: 1 },
    data: "YQ==",
  };
  function sitemap({ request, searchParams }: MetadataRouteContext) {
    searchParams.delete("q");
    return new Response(getRequestContext<string>(request, "trace"));
  }
  const metadata = {
    kind: "sitemap",
    pattern: "/users/[id]",
    outputName: "sitemap.xml",
    module: { default: sitemap },
  };
  const imageRoutes = images ? [image] : [];
  const appRoutes = application ? [metadata] : [];
  const template = [
    section("function matchMetadataImageRequest(", "function getMatchingApplicationMetadataRoute("),
    section("${\n  hasApplicationMetadataRoutes", "${generateRedirectInterpolationSource()}"),
    "return async (request, routePathname, url, middlewareHeaders) => {",
    section("${\n    metadataImageRoutes.length > 0", "${\n    config.agent?.manifest"),
    "return null; };",
  ].join("\n");
  const emitted = new Function(
    "metadataImageRoutes",
    "applicationMetadataRoutes",
    "hasApplicationMetadataRoutes",
    "hasGeneratedMetadataImages",
    "hasI18nRuntime",
    `return \`${template}\`;`,
  )(imageRoutes, appRoutes, application, false, false);
  const clone = vi.fn(cloneFarmRequestWithContext);
  const parse = vi.fn();
  const run = new Function(
    "metadataImageRoutes",
    "applicationMetadataRoutes",
    "cloneFarmRequestWithContext",
    "URL",
    "matchesFarmIfNoneMatch",
    "createFarmMetadataRouteResponse",
    "applyProductionMiddlewareHeaders",
    generateRuntimePathMatcherSource() + "\n" + emitted,
  )(
    imageRoutes,
    appRoutes,
    clone,
    new Proxy(URL, {
      construct(target, args) {
        parse(...args);
        return Reflect.construct(target, args);
      },
    }),
    matchesFarmIfNoneMatch,
    createFarmMetadataRouteResponse,
    applyProductionMiddlewareHeaders,
  ) as (request: Request, pathname: string, url: URL) => Promise<Response | null>;
  return { run, clone, parse };
}

describe.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])("production metadata dispatch (images=%s, application=%s)", (images, application) => {
  it.each(["GET", "POST"])(
    "leaves %s page and unmatched metadata requests alone",
    async (method) => {
      const { run, clone, parse } = runtime(images, application);
      for (const pathname of ["/users/42", "/other/opengraph-image", "/other/sitemap.xml"]) {
        const request = new Request(
          "https://farm.test" + pathname,
          method === "POST" ? { method: "POST", body: "payload" } : undefined,
        );
        const body = request.body;
        expect(await run(request, pathname, new URL(request.url))).toBeNull();
        expect(clone).not.toHaveBeenCalled();
        expect(parse).not.toHaveBeenCalled();
        expect(request.body).toBe(body);
        expect(await request.text()).toBe(method === "POST" ? "payload" : "");
      }
    },
  );

  it("clones and parses once for the matching family only", async () => {
    for (const [file, enabled] of [
      ["opengraph-image", images],
      ["sitemap.xml", application],
    ] as const) {
      const { run, clone, parse } = runtime(images, application);
      const pathname = "/users/42/" + file;
      const request = new Request("https://farm.test/base/fr" + pathname + "?q=a&q=b");
      setRequestContext(request, "trace", "abc");
      const url = new URL(request.url);
      const response = await run(request, pathname, url);
      expect(clone).toHaveBeenCalledTimes(enabled ? 1 : 0);
      expect(parse).toHaveBeenCalledTimes(enabled ? 1 : 0);
      if (!enabled) {
        expect(response).toBeNull();
        continue;
      }
      expect(response?.status).toBe(200);
      expect(await response?.text()).toBe(file === "sitemap.xml" ? "abc" : "a");
      expect(url.search).toBe("?q=a&q=b");
    }
  });
});
