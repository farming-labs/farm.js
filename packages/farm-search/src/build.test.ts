import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  matchesRoutePattern,
  resolveSearchPublicDir,
  routeFromHtmlFile,
  writeSearchIndex,
} from "./build";
import { resolveSearchOptions } from "./config";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("writeSearchIndex", { concurrent: false }, () => {
  it("creates a real Pagefind bundle from selected static pages", async () => {
    const { outputDir, publicDir } = await createOutput();
    await mkdir(path.join(publicDir, "docs"), { recursive: true });
    await mkdir(path.join(publicDir, "account"), { recursive: true });
    await writeFile(path.join(publicDir, "index.html"), page("Home", "Farm home"));
    await writeFile(
      path.join(publicDir, "docs", "index.html"),
      page("Server functions", "Typed server functions and authorization"),
    );
    await writeFile(
      path.join(publicDir, "account", "index.html"),
      page("Account", "Private billing settings"),
    );
    const stalePath = path.join(publicDir, "app", "_farm", "search", "stale.txt");
    await mkdir(path.dirname(stalePath), { recursive: true });
    await writeFile(stalePath, "stale");

    const result = await writeSearchIndex({
      outputDir,
      publicDir,
      preset: "node-server",
      basePath: "/app",
      options: resolveSearchOptions({
        include: ["/", "/docs/**"],
        exclude: ["/account/**"],
      }),
    });

    expect(result.indexedRoutes).toEqual(["/app", "/app/docs"]);
    expect(result.skippedRoutes).toEqual(["/app/account"]);
    expect(result.bundlePath).toBe("/app/_farm/search/");
    expect(result.outputPath).toBe(path.join(publicDir, "app", "_farm", "search"));
    await expect(access(path.join(result.outputPath, "pagefind.js"))).resolves.toBeUndefined();
    await expect(access(stalePath)).rejects.toThrow();
    expect(await readFile(path.join(result.outputPath, "pagefind.js"), "utf8")).toContain(
      "Pagefind",
    );
  }, 30_000);

  it("fails clearly when no emitted page matches", async () => {
    const { outputDir, publicDir } = await createOutput();
    await writeFile(path.join(publicDir, "index.html"), page("Home", "Farm home"));

    await expect(
      writeSearchIndex({
        outputDir,
        publicDir,
        preset: "node-server",
        basePath: "/",
        options: resolveSearchOptions({ include: ["/docs/**"] }),
      }),
    ).rejects.toThrow("No static HTML pages matched");
  });

  it.each(["/", "/app"])(
    "encodes emitted filename segments with HTML prefix %s",
    async (htmlBasePath) => {
      const { outputDir, publicDir } = await createOutput();
      const routes = [
        "guide#intro",
        "100%done",
        "already%23encoded",
        "café/space name",
        "private#draft",
      ];
      if (process.platform !== "win32") routes.push("guide?intro");
      for (const route of routes) {
        await mkdir(path.join(publicDir, htmlBasePath.slice(1), route), { recursive: true });
        await writeFile(
          path.join(publicDir, htmlBasePath.slice(1), route, "index.html"),
          page(route, "Searchable guide"),
        );
      }
      const result = await writeSearchIndex({
        outputDir,
        publicDir,
        preset: "node-server",
        basePath: "/app",
        htmlBasePath,
        options: resolveSearchOptions({ exclude: ["/private#draft"] }),
      });
      const expected = routes
        .filter((route) => !route.startsWith("private"))
        .map((route) => "/app/" + route.split("/").map(encodeURIComponent).join("/"));
      expect(result.indexedRoutes.sort()).toEqual(expected.sort());
      expect(result.skippedRoutes).toEqual(["/app/private%23draft"]);
      const fragments = await readdir(path.join(result.outputPath, "fragment"));
      const emittedUrls = await Promise.all(
        fragments.map(async (file) => {
          const fragment = gunzipSync(
            await readFile(path.join(result.outputPath, "fragment", file)),
          ).toString("utf8");
          return JSON.parse(fragment.slice("pagefind_dcd".length)).url;
        }),
      );
      expect(emittedUrls.sort()).toEqual(expected.sort());
      for (const route of result.indexedRoutes) {
        const url = new URL(route, "https://example.test");
        expect(url.search).toBe("");
        expect(url.hash).toBe("");
      }
    },
  );

  it("applies wildcard prefixes to includes and excludes in a real Pagefind build", async () => {
    const { outputDir, publicDir } = await createOutput();
    for (const route of [
      "docs",
      "docs/en",
      "docs/en/start",
      "docs/fr/start",
      "docs/en/internal",
      "docs/fr/internal/secrets",
      "blog/en",
    ]) {
      await mkdir(path.join(publicDir, route), { recursive: true });
      await writeFile(path.join(publicDir, route, "index.html"), page(route, "Searchable content"));
    }
    const result = await writeSearchIndex({
      outputDir,
      publicDir,
      preset: "node-server",
      basePath: "/app",
      options: resolveSearchOptions({
        include: ["/docs/*/**"],
        exclude: ["/docs/*/internal/**"],
      }),
    });
    expect(result.indexedRoutes).toEqual([
      "/app/docs/en",
      "/app/docs/en/start",
      "/app/docs/fr/start",
    ]);
    expect(result.skippedRoutes).toEqual([
      "/app/blog/en",
      "/app/docs",
      "/app/docs/en/internal",
      "/app/docs/fr/internal/secrets",
    ]);
    await expect(access(path.join(result.outputPath, "pagefind.js"))).resolves.toBeUndefined();
  }, 30_000);

  it("keeps application routes that repeat basePath distinct and filters before prefixing", async () => {
    const { outputDir, publicDir } = await createOutput();
    for (const route of ["", "app", "app/app", "app/private"]) {
      await mkdir(path.join(publicDir, route), { recursive: true });
      await writeFile(
        path.join(publicDir, route, "index.html"),
        page(route || "Home", "Searchable content"),
      );
    }
    const input = { outputDir, publicDir, preset: "node-server", basePath: "/app" };
    const result = await writeSearchIndex({
      ...input,
      options: resolveSearchOptions({ exclude: ["/app/private"] }),
    });
    expect(result.indexedRoutes).toEqual(["/app", "/app/app", "/app/app/app"]);
    expect(result.skippedRoutes).toEqual(["/app/app/private"]);

    const rootOnly = await writeSearchIndex({
      ...input,
      options: resolveSearchOptions({ include: ["/"] }),
    });
    expect(rootOnly.indexedRoutes).toEqual(["/app"]);
    expect(rootOnly.skippedRoutes).toEqual(["/app/app", "/app/app/app", "/app/app/private"]);
  }, 30_000);

  it("does not guess the HTML path prefix from a matching directory without a home page", async () => {
    const { outputDir, publicDir } = await createOutput();
    await mkdir(path.join(publicDir, "app"), { recursive: true });
    await writeFile(path.join(publicDir, "app", "index.html"), page("App", "Searchable app"));
    const result = await writeSearchIndex({
      outputDir,
      publicDir,
      preset: "node-server",
      basePath: "/app",
      options: resolveSearchOptions({ include: ["/app"] }),
    });
    expect(result.indexedRoutes).toEqual(["/app/app"]);
  }, 30_000);

  it("strips only the explicit HTML base path for already-prefixed output", async () => {
    const { outputDir, publicDir } = await createOutput();
    for (const route of ["app", "app/app", "app/app/private"]) {
      await mkdir(path.join(publicDir, route), { recursive: true });
      await writeFile(path.join(publicDir, route, "index.html"), page(route, "Searchable content"));
    }
    const result = await writeSearchIndex({
      outputDir,
      publicDir,
      preset: "vercel",
      basePath: "/app",
      htmlBasePath: "/app",
      options: resolveSearchOptions({ exclude: ["/app/private"] }),
    });
    expect(result.indexedRoutes).toEqual(["/app", "/app/app"]);
    expect(result.skippedRoutes).toEqual(["/app/app/private"]);
  }, 30_000);

  // Farm.js copies `public` to the root of the output, beside the pages below the base path.
  it("leaves out HTML files that are not below the base path", async () => {
    const { outputDir, publicDir } = await createOutput();
    await mkdir(path.join(publicDir, "app"), { recursive: true });
    await writeFile(path.join(publicDir, "app", "help.html"), page("Help", "Searchable help"));
    await writeFile(path.join(publicDir, "player.html"), page("Player", "Not a page of the app"));
    const result = await writeSearchIndex({
      outputDir,
      publicDir,
      preset: "node-server",
      basePath: "/app",
      htmlBasePath: "/app",
      options: resolveSearchOptions(),
    });
    expect(result.indexedRoutes).toEqual(["/app/help"]);
    expect(result.skippedRoutes).toEqual([]);
  }, 30_000);

  it("mounts a custom bundle directory beneath basePath even when its name repeats it", async () => {
    const { outputDir, publicDir } = await createOutput();
    await writeFile(path.join(publicDir, "index.html"), page("Home", "Searchable home"));
    const result = await writeSearchIndex({
      outputDir,
      publicDir,
      preset: "node-server",
      basePath: "/app",
      options: resolveSearchOptions({ output: "app/search" }),
    });
    expect(result.bundlePath).toBe("/app/app/search/");
    await expect(
      access(path.join(publicDir, "app", "app", "search", "pagefind.js")),
    ).resolves.toBeUndefined();
  }, 30_000);

  it("does not delete or write outside publicDir through a symlinked output parent", async () => {
    const { root, outputDir, publicDir } = await createOutput();
    const externalDir = path.join(root, "external");
    const externalSearchDir = path.join(externalDir, "_farm", "search");
    const sentinelPath = path.join(externalSearchDir, "sentinel.txt");
    await mkdir(externalSearchDir, { recursive: true });
    await writeFile(sentinelPath, "keep me");
    await writeFile(path.join(publicDir, "index.html"), page("Home", "Farm home"));
    await symlink(externalDir, path.join(publicDir, "app"), "junction");

    await expect(
      writeSearchIndex({
        outputDir,
        publicDir,
        preset: "node-server",
        basePath: "/app",
        options: resolveSearchOptions(),
      }),
    ).rejects.toThrow("including through symlinks");

    await expect(readFile(sentinelPath, "utf8")).resolves.toBe("keep me");
    await expect(access(path.join(externalSearchDir, "pagefind.js"))).rejects.toThrow();
  });

  it("rejects a dangling symlink in the output path", async () => {
    const { root, outputDir, publicDir } = await createOutput();
    const externalDir = path.join(root, "missing-external");
    await writeFile(path.join(publicDir, "index.html"), page("Home", "Farm home"));
    await symlink(externalDir, path.join(publicDir, "app"), "junction");

    await expect(
      writeSearchIndex({
        outputDir,
        publicDir,
        preset: "node-server",
        basePath: "/app",
        options: resolveSearchOptions(),
      }),
    ).rejects.toThrow("including through symlinks");

    await expect(access(externalDir)).rejects.toThrow();
  });

  it("refuses to replace an index directory holding prerendered pages", async () => {
    const { outputDir, publicDir } = await createOutput();
    await writeFile(path.join(publicDir, "index.html"), page("Home", "Farm home"));

    // `output: "search"` on a site that also prerenders /search pointed the
    // wipe at the app's own pages: the crawler skipped them and the wipe then
    // deleted them from the deploy output, with a success log and exit 0.
    const collision = path.join(publicDir, "search");
    await mkdir(path.join(collision, "help"), { recursive: true });
    await writeFile(path.join(collision, "index.html"), page("Search", "Search this site"));
    await writeFile(path.join(collision, "help", "index.html"), page("Help", "How to search"));

    await expect(
      writeSearchIndex({
        outputDir,
        publicDir,
        preset: "node-server",
        basePath: "/",
        options: resolveSearchOptions({ output: "search" }),
      }),
    ).rejects.toThrow(/contains a prerendered page/);

    // The pages survive, which is the whole point.
    await expect(access(path.join(collision, "index.html"))).resolves.toBeUndefined();
    await expect(access(path.join(collision, "help", "index.html"))).resolves.toBeUndefined();
  });

  it("still clears non-page leftovers from a previous bundle", async () => {
    const { outputDir, publicDir } = await createOutput();
    await writeFile(path.join(publicDir, "index.html"), page("Home", "Farm home"));

    // A previous bundle leaves non-HTML files behind, and clearing those is the
    // normal job of the wipe this guard sits in front of.
    const bundle = path.join(publicDir, "_farm", "search");
    await mkdir(bundle, { recursive: true });
    await writeFile(path.join(bundle, "stale.txt"), "stale");

    const result = await writeSearchIndex({
      outputDir,
      publicDir,
      preset: "node-server",
      basePath: "/",
      options: resolveSearchOptions({}),
    });

    expect(result.indexedRoutes).toContain("/");
    await expect(access(path.join(bundle, "stale.txt"))).rejects.toThrow();
  });

  it("has every index file on disk when it resolves", async () => {
    const { outputDir, publicDir } = await createOutput();
    await writeFile(path.join(publicDir, "index.html"), page("Home", "Farm home"));
    await mkdir(path.join(publicDir, "docs"), { recursive: true });
    await writeFile(path.join(publicDir, "docs", "index.html"), page("Docs", "Server functions"));

    // Pagefind's backend answered a write before its files were on disk, and closing it then
    // left most builds with empty files. One build could get lucky, so build a few times.
    for (let build = 0; build < 5; build++) {
      const result = await writeSearchIndex({
        outputDir,
        publicDir,
        preset: "node-server",
        basePath: "/",
        options: resolveSearchOptions({}),
      });

      const files = await listFiles(result.outputPath);
      expect(files).toContain("pagefind-entry.json");
      const empty: string[] = [];
      for (const file of files) {
        if ((await stat(path.join(result.outputPath, file))).size === 0) empty.push(file);
      }
      expect(empty).toEqual([]);
      const entry = JSON.parse(
        await readFile(path.join(result.outputPath, "pagefind-entry.json"), "utf8"),
      );
      expect(entry.languages.en.page_count).toBe(2);
    }
  }, 60_000);
});

async function listFiles(directory: string, base = directory): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(entryPath, base)));
    else files.push(path.relative(base, entryPath));
  }
  return files;
}

describe("search route matching", () => {
  it.each([
    ["/docs/en", "/docs/*/**", true],
    ["/docs/en/", "/docs/*/**", true],
    ["/docs/en/start/deep", "/docs/*/**", true],
    ["/docs", "/docs/*/**", false],
    ["/docs-old/en", "/docs/*/**", false],
    ["/v1/docs", "/v?/docs/**", true],
    ["/v2/docs/start", "/v?/docs/**", true],
    ["/v12/docs/start", "/v?/docs/**", false],
    ["/docs/en/api/guide/start", "/docs/**/guide/**", true],
    ["/docs/v1.0+/en", "/docs/v1.0+/*/**", true],
    ["/docs/v1000/en", "/docs/v1.0+/*/**", false],
    ["/", "/**", true],
    ["/docs/start", "/**", true],
    ["/docs-old", "/docs/**", false],
  ])("matches %s against %s as %s", (route, pattern, expected) => {
    expect(matchesRoutePattern(route, pattern)).toBe(expected);
  });

  it("maps static output files to clean routes", () => {
    expect(routeFromHtmlFile("index.html")).toBe("/");
    expect(routeFromHtmlFile("docs/index.html")).toBe("/docs");
    expect(routeFromHtmlFile("legal.html")).toBe("/legal");
    expect(routeFromHtmlFile("docs\\api\\index.html")).toBe("/docs/api");
  });

  it("matches parent routes, descendants, segments, and single characters", () => {
    expect(matchesRoutePattern("/docs", "/docs/**")).toBe(true);
    expect(matchesRoutePattern("/docs/api/routes", "/docs/**")).toBe(true);
    expect(matchesRoutePattern("/blog/post", "/blog/*")).toBe(true);
    expect(matchesRoutePattern("/blog/2026/post", "/blog/*")).toBe(false);
    expect(matchesRoutePattern("/v1", "/v?")).toBe(true);
  });

  it("uses Vercel's static directory after deployment post-processing", () => {
    expect(resolveSearchPublicDir("/output", "vercel")).toBe(path.join("/output", "static"));
    expect(resolveSearchPublicDir("/output", "node-server")).toBe(path.join("/output", "public"));
  });
});

async function createOutput() {
  const root = await mkdtemp(path.join(tmpdir(), "farm-search-"));
  temporaryDirectories.push(root);
  const outputDir = path.join(root, ".farm", ".output");
  const publicDir = path.join(outputDir, "public");
  await mkdir(publicDir, { recursive: true });
  return { root, outputDir, publicDir };
}

function page(title: string, content: string): string {
  return `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${content}</p></main></body></html>`;
}

describe("route pattern wildcard runs", () => {
  it("compiles a run of wildcards without catastrophic backtracking", () => {
    // Each adjacent pair used to emit its own `.*`, so the ways a failing
    // route could be split between them multiplied and a config with a
    // handful of consecutive stars hung `farm build` instead of matching.
    const pattern = `/docs/${"*".repeat(12)}/edit`;
    const route = `/docs/${"a".repeat(48)}`;

    const started = Date.now();
    expect(matchesRoutePattern(route, pattern)).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("keeps wildcard semantics: a run crosses separators, a single star does not", () => {
    expect(matchesRoutePattern("/docs/a/b/edit", "/docs/***/edit")).toBe(true);
    expect(matchesRoutePattern("/docs/a/b/edit", "/docs/**/edit")).toBe(true);
    expect(matchesRoutePattern("/docs/a/b/edit", "/docs/*/edit")).toBe(false);
    expect(matchesRoutePattern("/docs/a/edit", "/docs/*/edit")).toBe(true);
    expect(matchesRoutePattern("/docs/guide", "/docs/**")).toBe(true);
  });
});
