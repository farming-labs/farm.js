// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFarmDocsAPIHandler, createFarmDocsHandler } from "../docs";
import { compileFarmDocsManifest, FARM_DOCS_COMPILED_ORIGIN } from "../docs/compiler";
import { serializeFarmDocsManifest } from "../nitro/docs-manifest";
import { createFarmDocsPrecompiledRuntime } from "../docs/precompiled-runtime";
import type { FarmDocsResolvedConfig } from "../docs/types";
import { applyFarmCspNonceToResponse, resolveFarmSecurityConfig } from "../security";
import { _runWithFarmCspNonce } from "../server/request";

const roots: string[] = [];

async function createFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-docs-edge-"));
  roots.push(root);
  const contentDir = path.join(root, "src", "app", "docs");
  await fs.mkdir(path.join(contentDir, "guide"), { recursive: true });
  await fs.writeFile(
    path.join(contentDir, "page.md"),
    "---\ntitle: Home\ndescription: Edge docs\n---\n\n# Home\n\nWelcome to Farm Docs.\n",
  );
  await fs.writeFile(
    path.join(contentDir, "guide", "page.md"),
    "---\ntitle: Guide\nsection: Start\n---\n\n# Guide\n\nUse `farm dev` to start.\n",
  );

  const docs: FarmDocsResolvedConfig = {
    enabled: true,
    entry: "/docs",
    contentDir,
    configPath: path.join(root, "docs.config.ts"),
    config: {
      entry: "docs",
      docsPath: "/docs",
      contentDir,
      nav: { title: "Farm Edge Docs" },
      search: true,
    },
  };
  return { root, docs };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("precompiled docs runtime", () => {
  it("matches filesystem-backed pages and discovery responses without build paths", async () => {
    const { root, docs } = await createFixture();
    const manifest = await compileFarmDocsManifest(docs, {
      root,
      srcDir: "src",
      clientEntry: "/farm-client.js",
      fontAssets: [],
      fontStylesheetHref: "/farm-fonts.css",
      globalStylesheetHref: "/assets/globals.css",
    });
    const source = serializeFarmDocsManifest(manifest);
    const restored = await import(
      /* @vite-ignore */ `data:text/javascript,${encodeURIComponent("export default " + source)}`
    );
    expect(restored.default).toEqual(JSON.parse(JSON.stringify(manifest)));
    expect(source.length).toBeLessThan(JSON.stringify(manifest).length);
    const compiled = createFarmDocsPrecompiledRuntime(restored.default);
    const filesystem = createFarmDocsHandler(docs, {
      root,
      srcDir: "src",
      clientEntry: "/farm-client.js",
      fontAssets: [],
      fontStylesheetHref: "/farm-fonts.css",
      globalStylesheetHref: "/assets/globals.css",
    });

    expect(JSON.stringify(manifest)).not.toContain(root);
    expect(JSON.stringify(manifest)).not.toContain(docs.contentDir);

    for (const pathname of [
      "/docs",
      "/docs/guide",
      "/docs/guide.md",
      "/llms.txt",
      "/AGENTS.md",
      "/.well-known/agent.json",
      "/docs/sitemap.md",
    ]) {
      const request = new Request(`https://edge.example${pathname}`);
      const [expected, actual] = await Promise.all([
        filesystem(request.clone()),
        compiled.handleDocsRequest(request),
      ]);
      expect(actual?.status, pathname).toBe(expected?.status);
      expect(actual?.headers.get("content-type"), pathname).toBe(
        expected?.headers.get("content-type"),
      );
      await expect(actual?.text(), pathname).resolves.toBe(await expected?.text());
    }
  });

  it("serves the PNG social image bytes unchanged", async () => {
    const fixture = await createFixture();
    const { root } = fixture;
    const docs = {
      ...fixture.docs,
      config: { ...fixture.docs.config, socialImage: { baseUrl: "https://edge.test" } },
    };
    const options = {
      root,
      srcDir: "src",
      clientEntry: "/farm-client.js",
      fontAssets: [],
      fontStylesheetHref: "/farm-fonts.css",
      globalStylesheetHref: "/assets/globals.css",
    };
    const manifest = await compileFarmDocsManifest(docs, options);
    const compiled = createFarmDocsPrecompiledRuntime(manifest);
    const filesystem = createFarmDocsHandler(docs, options);

    const html = await (await compiled.handleDocsRequest(
      new Request("https://edge.test/docs/guide"),
    ))!.text();
    const imageUrl = html.match(/property="og:image" content="([^"]+)"/)?.[1];
    expect(imageUrl).toMatch(
      /^https:\/\/edge\.test\/docs\/_social\/guide\/opengraph-image\.png\?v=/,
    );

    const image = await compiled.handleDocsRequest(new Request(imageUrl!));
    const expected = await filesystem(new Request(imageUrl!));
    expect(image?.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await image!.arrayBuffer())).toEqual(
      new Uint8Array(await expected!.arrayBuffer()),
    );
    const head = await compiled.handleDocsRequest(new Request(imageUrl!, { method: "HEAD" }));
    expect(head?.headers.get("content-type")).toBe("image/png");
    expect(await head?.text()).toBe("");

    // Without a configured baseUrl the build origin is a placeholder, which the
    // rasterized image must not draw.
    const placeholderSvg = await createFarmDocsHandler(
      fixture.docs,
      options,
    )(new Request(`${FARM_DOCS_COMPILED_ORIGIN}/docs/_social/guide/opengraph-image.svg`));
    const svg = await placeholderSvg!.text();
    expect(svg).toContain(">/docs/guide</text>");
    expect(svg).not.toMatch(/<text[^>]*>[^<]*\.invalid/);
  });

  it("serves markdown and search through the precompiled API", async () => {
    const { root, docs } = await createFixture();
    const manifest = await compileFarmDocsManifest(docs, {
      root,
      srcDir: "src",
      clientEntry: "/farm-client.js",
      fontAssets: [],
    });
    const compiled = createFarmDocsPrecompiledRuntime(manifest);
    const filesystem = createFarmDocsAPIHandler({ rootDir: root, srcDir: "src", docs });

    for (const target of [
      "/api/docs?query=guide",
      "/api/docs?format=markdown&path=guide",
      "/api/docs/guide.md",
      "/api/docs/agent/spec",
      "/api/docs/sitemap.md",
    ]) {
      const request = new Request(`https://edge.example${target}`);
      const [expected, actual] = await Promise.all([
        filesystem(request.clone()),
        compiled.handleAPIRequest(request),
      ]);
      expect(actual?.status, target).toBe(expected?.status);
      expect(actual?.headers.get("content-type"), target).toBe(
        expected?.headers.get("content-type"),
      );
      const actualBody = await actual?.text();
      const expectedBody = await expected?.text();
      if (target === "/api/docs?query=guide") {
        const omitFilesystemSourceIds = (body: string) =>
          JSON.parse(body).map((result: { trust?: { sources?: Array<{ id?: string }> } }) => ({
            ...result,
            trust: result.trust
              ? {
                  ...result.trust,
                  sources: result.trust.sources?.map(({ id: _id, ...source }) => source),
                }
              : undefined,
          }));
        expect(omitFilesystemSourceIds(actualBody || "[]"), target).toEqual(
          omitFilesystemSourceIds(expectedBody || "[]"),
        );
        expect(actualBody, target).not.toContain(root);
      } else if (target === "/api/docs/agent/spec") {
        expect(JSON.parse(actualBody || "null")).toMatchObject({
          name: "Farm Edge Docs",
          routes: { search: "https://edge.example/api/docs?query=<term>" },
        });
      } else {
        expect(actualBody, target).toBe(expectedBody);
      }
    }
  });

  it("serves pages under basePath and links every page below it", async () => {
    const { root, docs } = await createFixture();
    const manifest = await compileFarmDocsManifest(docs, {
      root,
      srcDir: "src",
      clientEntry: "/farm-client.js",
      fontAssets: [],
      basePath: "/console",
    });
    const compiled = createFarmDocsPrecompiledRuntime(manifest);
    const get = (pathname: string) =>
      compiled.handleDocsRequest(new Request(`https://edge.example${pathname}`));

    const page = await get("/console/docs/guide");
    expect(page?.status).toBe(200);
    const html = (await page?.text()) || "";
    expect(html).toContain('href="/console/docs/guide"');
    expect(html).toContain('const docsEntry="/console/docs"');
    expect(html).not.toMatch(/href="\/(docs|llms\.txt)/);
    // The page's social image answers at the URL the page gives it. sharp is
    // installed here, so the image is the PNG.
    const image = html.match(/property="og:image" content="([^"]+)"/)?.[1] || "";
    expect(new URL(image).pathname).toBe("/console/docs/_social/guide/opengraph-image.png");
    const imageResponse = await get(new URL(image).pathname);
    expect(imageResponse?.status).toBe(200);
    expect(imageResponse?.headers.get("content-type")).toBe("image/png");

    expect(await (await get("/console/docs/guide.md"))?.text()).toContain(
      "URL: /console/docs/guide",
    );
    expect(await (await get("/console/llms.txt"))?.text()).toContain(
      "(https://edge.example/console/docs/guide.md)",
    );
    // Pages answer at the origin root too, and so do the docs.
    expect((await get("/docs/guide"))?.status).toBe(200);

    const results = await compiled.handleAPIRequest(
      new Request("https://edge.example/api/docs?query=guide"),
    );
    const urls = ((await results!.json()) as Array<{ url: string }>).map((result) => result.url);
    expect(urls).toContain("/console/docs/guide");
  });

  it("precompiles config without provider credentials and never precompiles diagnostics", async () => {
    const { root, docs } = await createFixture();
    docs.config = {
      ...docs.config,
      search: {
        provider: "algolia",
        appId: "APP",
        indexName: "docs",
        searchApiKey: "ALGOLIA_SEARCH_KEY",
        adminApiKey: "ALGOLIA_ADMIN_SECRET",
      },
      ai: { enabled: true, apiKey: "OPENAI_SECRET" },
    } as FarmDocsResolvedConfig["config"];
    const manifest = await compileFarmDocsManifest(docs, {
      root,
      srcDir: "src",
      clientEntry: "/farm-client.js",
      fontAssets: [],
    });
    const compiled = createFarmDocsPrecompiledRuntime(manifest);

    const config = await compiled.handleAPIRequest(
      new Request("https://edge.example/api/docs?format=config"),
    );
    expect(config?.status).toBe(200);
    const configBody = await config!.text();
    for (const secret of ["ALGOLIA_SEARCH_KEY", "ALGOLIA_ADMIN_SECRET", "OPENAI_SECRET"]) {
      expect(configBody).not.toContain(secret);
    }
    expect(JSON.parse(configBody)).toMatchObject({
      config: { search: { provider: "algolia", adminApiKey: "[redacted]" } },
    });

    const diagnostics = await compiled.handleAPIRequest(
      new Request("https://edge.example/api/docs?format=diagnostics"),
    );
    expect(diagnostics?.status).toBe(404);
    expect(await diagnostics!.text()).not.toContain("OPENAI_SECRET");
  });

  it("serves adapter navigation payloads and a custom API route", async () => {
    const { root, docs } = await createFixture();
    const manifest = await compileFarmDocsManifest(docs, {
      root,
      srcDir: "src",
      clientEntry: "/farm-client.js",
      fontAssets: [],
    });
    manifest.apiPath = "/internal/docs";
    manifest.navigation = {
      "/docs": {
        status: 200,
        statusText: "OK",
        headers: [["content-type", "application/json"]],
        body: JSON.stringify({ data: { title: "Home", url: "/docs" } }),
      },
    };
    const compiled = createFarmDocsPrecompiledRuntime(manifest);

    const navigation = await compiled.handleDocsRequest(
      new Request("https://edge.example/docs", {
        headers: { "x-farm-docs-navigation": "1" },
      }),
    );
    await expect(navigation?.json()).resolves.toEqual({
      data: { title: "Home", url: "/docs" },
    });

    await expect(
      compiled.handleAPIRequest(new Request("https://edge.example/api/docs?query=guide")),
    ).resolves.toBeNull();
    const search = await compiled.handleAPIRequest(
      new Request("https://edge.example/internal/docs?query=guide"),
    );
    expect(search?.status).toBe(200);
    await expect(search?.json()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ title: "Guide" })]),
    );

    const markdown = await compiled.handleAPIRequest(
      new Request("https://edge.example/internal/docs/guide.md"),
    );
    expect(markdown?.status).toBe(200);
    await expect(markdown?.text()).resolves.toContain("# Guide");
  });

  it("rejects function-backed custom search adapters instead of silently changing providers", async () => {
    const { root, docs } = await createFixture();
    docs.config.search = {
      provider: "custom",
      adapter: {
        name: "fixture",
        async search() {
          return [];
        },
      },
    };

    await expect(
      compileFarmDocsManifest(docs, {
        root,
        srcDir: "src",
        clientEntry: "/farm-client.js",
        fontAssets: [],
      }),
    ).rejects.toThrow("cannot serialize a custom docs search adapter");
  });

  it("gives every response its own nonce on Farm's scripts in precompiled pages", async () => {
    const { root, docs } = await createFixture();
    await fs.appendFile(
      path.join(docs.contentDir!, "guide", "page.md"),
      '\n<script nonce="guess">window.pwned = true</script>\n',
    );
    // As the build compiles edge docs in nonce mode: under a marker nonce.
    const marker = "0123456789abcdef0123456789abcdef";
    const manifest = await _runWithFarmCspNonce(marker, () =>
      compileFarmDocsManifest(docs, {
        root,
        srcDir: "src",
        clientEntry: "/farm-client.js",
        fontAssets: [],
        fontStylesheetHref: "/farm-fonts.css",
        globalStylesheetHref: "/assets/globals.css",
      }),
    );
    manifest.cspNonceMarker = marker;
    const compiled = createFarmDocsPrecompiledRuntime(manifest);
    const security = resolveFarmSecurityConfig({
      csp: { policy: "script-src 'self'", nonce: true },
    });

    for (const nonce of ["firstresponse", "secondresponse"]) {
      const html = await _runWithFarmCspNonce(nonce, async () => {
        const response = await compiled.handleDocsRequest(
          new Request("https://docs.example/docs/guide", { headers: { accept: "text/html" } }),
        );
        return applyFarmCspNonceToResponse(response!, security, nonce).text();
      });
      const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
      const farmScripts = scripts.filter((tag) => !/application\/(?:ld\+)?json/.test(tag));
      expect(html).not.toContain(marker);
      expect(farmScripts.length).toBeGreaterThan(1);
      const injected = html.match(/<script\b[^>]*>window\.pwned/);
      expect(injected).not.toBeNull();
      for (const tag of farmScripts) {
        if (injected && injected[0].startsWith(tag)) {
          expect(tag).not.toMatch(/\bnonce\s*=/);
        } else {
          expect(tag).toContain(`nonce="${nonce}"`);
        }
      }
    }
  });
});
