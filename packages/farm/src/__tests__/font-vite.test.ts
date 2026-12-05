// @vitest-environment node

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer, type Plugin, type Rollup } from "vite";
import { describe, expect, it, vi } from "vitest";
import {
  farmFontImportsPlugin,
  isFarmLayoutModule,
  mergeFarmFontCss,
  renderFarmFontDevHead,
  transformFarmFontCalls,
} from "../font-vite";
import { appendFarmLinkHeader } from "../nitro/production-runtime";
import { farmPlugin } from "../vite";

function fontRuntimeStub(): Plugin {
  return {
    name: "font-runtime-stub",
    enforce: "pre",
    resolveId(id) {
      return id === "@farm.js/core/font" ? "\0font-runtime-stub" : null;
    },
    load(id) {
      if (id !== "\0font-runtime-stub") return null;
      return "export function localFont(){}; export function remoteFont(){};";
    },
  };
}

async function buildFixture(root: string): Promise<Rollup.RollupOutput> {
  const result = await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [fontRuntimeStub(), farmPlugin({ root })],
    build: {
      write: false,
      assetsInlineLimit: 0,
      rollupOptions: {
        input: path.join(root, "entry.ts"),
        output: { entryFileNames: "entry.js" },
      },
    },
  });
  if (Array.isArray(result)) throw new Error("Expected one Vite build output");
  return result;
}

describe("Farm font compiler", () => {
  it("keeps an empty preload header out of a guarded Link after Rolldown bundles it", async () => {
    // The header is only known after bundling. A placeholder Rolldown can
    // evaluate as truthy lets it drop the guard, so an app without fonts sent
    // an empty Link header.
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-empty-")));
    try {
      const input = path.join(root, "entry.js");
      await fs.writeFile(
        input,
        `import { farmFontPreloadHeader } from "virtual:farm-font-runtime";
export const headers = {
  "Content-Type": "text/html",
  ...(farmFontPreloadHeader ? { Link: farmFontPreloadHeader } : {}),
};`,
      );
      const { rolldown } = await import("rolldown");
      const bundle = await rolldown({
        input,
        logLevel: "silent",
        plugins: [farmFontImportsPlugin({ root }) as never],
      });
      const { output } = await bundle.generate({ format: "esm" });
      await bundle.close();
      const module = await import("data:text/javascript," + encodeURIComponent(output[0].code));

      expect(module.headers).toEqual({ "Content-Type": "text/html" });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("serves generated CSS and font bytes during development", async () => {
    const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-dev-"));
    const root = await fs.realpath(temporaryRoot);
    await fs.writeFile(path.join(root, "demo.woff2"), Buffer.from("development-font"));
    await fs.writeFile(
      path.join(root, "entry.ts"),
      `import { localFont } from "@farm.js/core/font";
export const demo = localFont({ src: "./demo.woff2", family: "Dev Demo" });`,
    );
    const vite = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [fontRuntimeStub(), farmFontImportsPlugin({ root, basePath: "/docs" })],
      server: { middlewareMode: true },
    });
    const http = createHttpServer(vite.middlewares);

    try {
      const transformed = await vite.transformRequest("/entry.ts");
      expect(transformed?.code).toContain("farm-font-");
      expect(transformed?.code).not.toContain("font-runtime-stub");
      expect(transformed?.code).not.toContain("@farm.js/core/font");
      expect(transformed?.code).toContain("font-css");
      const head = renderFarmFontDevHead(root);
      expect(head).toContain('<link rel="preload"');
      expect(head).toContain('href="/docs/@farm/font/');
      expect(head).toContain('<link rel="stylesheet" href="/@farm/fonts.css">');

      await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
      const address = http.address();
      if (!address || typeof address === "string") throw new Error("Missing test server address");
      const origin = `http://127.0.0.1:${address.port}`;
      const css = await fetch(`${origin}/@farm/fonts.css`).then((response) => response.text());
      const fontPath = css.match(/url\("([^"]+)"\)/)?.[1];

      expect(css).toContain('font-family: "Dev Demo"');
      expect(fontPath).toMatch(/^\/docs\/@farm\/font\/[a-f0-9]{12}\.woff2$/);
      const bytes = await fetch(`${origin}${fontPath}`).then((response) => response.text());
      expect(bytes).toBe("development-font");
    } finally {
      if (http.listening) {
        await new Promise<void>((resolve, reject) =>
          http.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await vite.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("serves publicDir fonts from their Vite URL in base-path development", async () => {
    const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-public-dev-"));
    const root = await fs.realpath(temporaryRoot);
    await fs.mkdir(path.join(root, "public", "fonts"), { recursive: true });
    await fs.writeFile(
      path.join(root, "public", "fonts", "public.woff2"),
      Buffer.from("public-development-font"),
    );
    await fs.writeFile(
      path.join(root, "entry.ts"),
      `import { localFont } from "@farm.js/core/font";
export const demo = localFont({ src: "/fonts/public.woff2", family: "Public Dev" });`,
    );
    const vite = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [fontRuntimeStub(), farmFontImportsPlugin({ root, basePath: "/docs" })],
      server: { middlewareMode: true },
    });
    const http = createHttpServer(vite.middlewares);

    try {
      await vite.transformRequest("/entry.ts");
      const head = renderFarmFontDevHead(root);
      expect(head).toContain('href="/fonts/public.woff2"');
      expect(head).not.toContain('href="/docs/fonts/public.woff2"');

      await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
      const address = http.address();
      if (!address || typeof address === "string") throw new Error("Missing test server address");
      const origin = `http://127.0.0.1:${address.port}`;
      const css = await fetch(`${origin}/@farm/fonts.css`).then((response) => response.text());

      expect(css).toContain('url("/fonts/public.woff2")');
      await expect(
        fetch(`${origin}/fonts/public.woff2`).then((response) => response.text()),
      ).resolves.toBe("public-development-font");
    } finally {
      if (http.listening) {
        await new Promise<void>((resolve, reject) =>
          http.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await vite.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("turns a local font call into static metadata, CSS, and a hashed asset", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-vite-"));
    try {
      const packageRoot = path.join(root, "node_modules", "demo-font");
      await fs.mkdir(path.join(packageRoot, "dist"), { recursive: true });
      await fs.writeFile(
        path.join(packageRoot, "package.json"),
        JSON.stringify({ name: "demo-font", exports: { ".": "./index.js" } }),
      );
      await fs.writeFile(path.join(packageRoot, "index.js"), "export default {};\n");
      await fs.writeFile(
        path.join(packageRoot, "dist", "demo.woff2"),
        Buffer.from("test-font-binary"),
      );
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { localFont } from "@farm.js/core/font";
import { farmFontPreloadHeader } from "virtual:farm-font-runtime";
export const demo = localFont({
  src: "demo-font/dist/demo.woff2",
  family: "Demo Sans",
  weight: "100 900",
  variable: "--font-demo",
  fallback: ["system-ui", "sans-serif"],
});
console.log(demo, farmFontPreloadHeader);`,
      );

      const result = await buildFixture(root);
      const entry = result.output.find(
        (output): output is Rollup.OutputChunk => output.type === "chunk" && output.isEntry,
      );
      const css = result.output
        .filter((output): output is Rollup.OutputAsset => output.type === "asset")
        .filter((output) => output.fileName.endsWith(".css"))
        .map((output) => String(output.source))
        .join("\n");
      const fontAsset = result.output.find(
        (output): output is Rollup.OutputAsset =>
          output.type === "asset" && output.fileName.startsWith("assets/fonts/"),
      );

      expect(entry?.code).toMatch(/className:\s*["'`]farm-font-/);
      expect(entry?.code).toMatch(/variable:\s*["'`]farm-font-variable-/);
      expect(entry?.code).toMatch(/preloads:\s*\[\{\s*href:\s*["'`]\/assets\/fonts\/demo-/);
      expect(entry?.code).not.toContain("localFont({");
      expect(entry?.code).not.toContain("__FARM_FONT_PRELOAD_HEADER__");
      expect(entry?.code).toContain("%3C%2Fassets%2Ffonts%2Fdemo-");
      expect(css).toContain("@font-face");
      expect(css).toContain('font-family: "Demo Sans"');
      expect(css).toContain("font-display: swap");
      expect(css).toContain("--font-demo:");
      expect(fontAsset?.fileName).toMatch(/^assets\/fonts\/demo-h[a-f0-9]{12}\.woff2$/);
      expect(Buffer.from(fontAsset?.source || []).toString()).toBe("test-font-binary");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("preloads only the sources a split font marks for preloading", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-split-"));
    try {
      await fs.writeFile(path.join(root, "latin.woff2"), Buffer.from("latin-font"));
      await fs.writeFile(path.join(root, "extended.woff2"), Buffer.from("extended-font"));
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { localFont } from "@farm.js/core/font";
import { farmFontPreloadHeader } from "virtual:farm-font-runtime";
export const demo = localFont({
  src: [
    { path: "./latin.woff2", unicodeRange: "U+0000-00FF" },
    { path: "./extended.woff2", unicodeRange: "U+0100-024F", preload: false },
  ],
  family: "Split Sans",
});
console.log(demo, farmFontPreloadHeader);`,
      );

      const result = await buildFixture(root);
      const entry = result.output.find(
        (output): output is Rollup.OutputChunk => output.type === "chunk" && output.isEntry,
      );
      const css = result.output
        .filter((output): output is Rollup.OutputAsset => output.type === "asset")
        .filter((output) => output.fileName.endsWith(".css"))
        .map((output) => String(output.source))
        .join("\n");

      // Both faces stay declared, so a page that renders an extended character still gets it.
      expect(css).toMatch(/url\("\/assets\/fonts\/latin-h[a-f0-9]{12}\.woff2"\)/);
      expect(css).toMatch(/url\("\/assets\/fonts\/extended-h[a-f0-9]{12}\.woff2"\)/);
      expect(css).toContain("unicode-range: U+0100-024F");
      expect(entry?.code).toMatch(/preloads:\s*\[\{\s*href:\s*["'`]\/assets\/fonts\/latin-/);
      expect(entry?.code).not.toMatch(/href:\s*["'`]\/assets\/fonts\/extended-/);
      expect(entry?.code).toContain("%3C%2Fassets%2Ffonts%2Flatin-");
      expect(entry?.code).not.toContain("%2Fassets%2Ffonts%2Fextended-");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a source preload option that is not a boolean", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-split-invalid-"));
    try {
      await fs.writeFile(path.join(root, "latin.woff2"), Buffer.from("latin-font"));
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { localFont } from "@farm.js/core/font";
export const demo = localFont({
  src: [{ path: "./latin.woff2", preload: "no" }],
  family: "Split Sans",
});
console.log(demo);`,
      );

      await expect(buildFixture(root)).rejects.toThrow("src[0].preload must be a boolean");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects loader bindings that would remain after their import is compiled away", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-binding-"));
    try {
      await fs.writeFile(path.join(root, "demo.woff2"), Buffer.from("binding-font"));
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { localFont } from "@farm.js/core/font";
export const demo = localFont({ src: "./demo.woff2", family: "Binding Demo" });
console.log(localFont, demo);`,
      );

      await expect(buildFixture(root)).rejects.toThrow(
        "localFont can only be referenced by statically compiled font declarations",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("uses a font from publicDir without emitting a duplicate asset", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-public-"));
    try {
      await fs.mkdir(path.join(root, "static", "fonts"), { recursive: true });
      await fs.writeFile(
        path.join(root, "static", "fonts", "public.woff2"),
        Buffer.from("public-font-binary"),
      );
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { localFont } from "@farm.js/core/font";
import { farmFontPreloadHeader } from "virtual:farm-font-runtime";
export const demo = localFont({ src: "/fonts/public.woff2", family: "Public Sans" });
console.log(demo, farmFontPreloadHeader);`,
      );

      const result = await build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [fontRuntimeStub(), farmPlugin({ root, basePath: "/docs", publicDir: "static" })],
        build: {
          write: false,
          rollupOptions: {
            input: path.join(root, "entry.ts"),
            output: { entryFileNames: "entry.js" },
          },
        },
      });
      if (Array.isArray(result)) throw new Error("Expected one Vite build output");
      const entry = result.output.find(
        (output): output is Rollup.OutputChunk => output.type === "chunk" && output.isEntry,
      );
      const assets = result.output.filter(
        (output): output is Rollup.OutputAsset => output.type === "asset",
      );
      const css = assets
        .filter((output) => output.fileName.endsWith(".css"))
        .map((output) => String(output.source))
        .join("\n");

      expect(css).toContain('url("/fonts/public.woff2")');
      expect(css).not.toContain("/docs/fonts/");
      expect(entry?.code).toContain("%3C%2Ffonts%2Fpublic.woff2%3E");
      expect(assets.some((output) => output.fileName.startsWith("assets/fonts/"))).toBe(false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("mints root-relative production font URLs when basePath is set", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-base-path-"));
    try {
      await fs.writeFile(path.join(root, "demo.woff2"), Buffer.from("base-path-font"));
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { localFont } from "@farm.js/core/font";
import { farmFontPreloadHeader } from "virtual:farm-font-runtime";
export const demo = localFont({ src: "./demo.woff2", family: "Base Path Demo" });
console.log(demo, farmFontPreloadHeader);`,
      );

      const result = await build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [fontRuntimeStub(), farmPlugin({ root, basePath: "/docs" })],
        build: {
          write: false,
          assetsInlineLimit: 0,
          rollupOptions: {
            input: path.join(root, "entry.ts"),
            output: { entryFileNames: "entry.js" },
          },
        },
      });
      if (Array.isArray(result)) throw new Error("Expected one Vite build output");
      const entry = result.output.find(
        (output): output is Rollup.OutputChunk => output.type === "chunk" && output.isEntry,
      );
      const css = result.output
        .filter((output): output is Rollup.OutputAsset => output.type === "asset")
        .filter((output) => output.fileName.endsWith(".css"))
        .map((output) => String(output.source))
        .join("\n");

      // The hashed asset is emitted at assets/fonts/... in the client output,
      // which production serves at the root — the CSS src, runtime preload
      // metadata, and encoded Link header must not carry basePath.
      expect(css).toMatch(/url\("\/assets\/fonts\/demo-h[a-f0-9]{12}\.woff2"\)/);
      expect(css).not.toContain("/docs/assets/fonts/");
      expect(entry?.code).toMatch(/preloads:\s*\[\{\s*href:\s*["'`]\/assets\/fonts\/demo-/);
      expect(entry?.code).toContain("%3C%2Fassets%2Ffonts%2Fdemo-");
      expect(entry?.code).not.toContain("%2Fdocs%2Fassets");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("keeps an explicitly external remote font URL without downloading it", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-remote-"));
    try {
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { remoteFont } from "@farm.js/core/font";
export const demo = remoteFont({
  src: "https://cdn.example.com/fonts/demo.woff2",
  family: "Remote Demo",
  strategy: "external",
  preload: false,
});
console.log(demo);`,
      );

      const result = await buildFixture(root);
      const entry = result.output.find(
        (output): output is Rollup.OutputChunk => output.type === "chunk" && output.isEntry,
      );
      const assets = result.output.filter(
        (output): output is Rollup.OutputAsset => output.type === "asset",
      );
      const css = assets
        .filter((output) => output.fileName.endsWith(".css"))
        .map((output) => String(output.source))
        .join("\n");

      expect(css).toContain("https://cdn.example.com/fonts/demo.woff2");
      expect(entry?.code).toMatch(/preloads:\s*\[\]/);
      expect(assets.some((output) => output.fileName.startsWith("assets/fonts/"))).toBe(false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("downloads and verifies a remote font for self-hosting", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-self-hosted-"));
    const fontBytes = Buffer.from("self-hosted-font");
    const integrity = `sha384-${createHash("sha384").update(fontBytes).digest("base64")}`;
    const fetchMock = vi.fn(async () =>
      Promise.resolve(
        new Response(fontBytes, {
          status: 200,
          headers: { "Content-Type": "font/woff2" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { remoteFont } from "@farm.js/core/font";
export const demo = remoteFont({
  src: "https://fonts.example.test/self-hosted.woff2",
  family: "Self Hosted",
  integrity: ${JSON.stringify(integrity)},
});
console.log(demo);`,
      );

      const result = await buildFixture(root);
      const fontAsset = result.output.find(
        (output): output is Rollup.OutputAsset =>
          output.type === "asset" && output.fileName.startsWith("assets/fonts/"),
      );

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fontAsset?.fileName).toMatch(/^assets\/fonts\/self-hosted-h[a-f0-9]{12}\.woff2$/);
      expect(Buffer.from(fontAsset?.source || []).toString()).toBe("self-hosted-font");
    } finally {
      vi.unstubAllGlobals();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("refetches remote fonts across builds and emits only the current asset", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-remote-rebuild-"));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(Buffer.from("remote-font-v1"), { status: 200 }))
      .mockResolvedValueOnce(new Response(Buffer.from("remote-font-v2"), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { remoteFont } from "@farm.js/core/font";
export const demo = remoteFont({
  src: "https://fonts.example.test/rebuild.woff2",
  family: "Remote Rebuild",
});
console.log(demo);`,
      );

      await buildFixture(root);
      const secondResult = await buildFixture(root);
      const fontAssets = secondResult.output.filter(
        (output): output is Rollup.OutputAsset =>
          output.type === "asset" && output.fileName.startsWith("assets/fonts/"),
      );

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fontAssets).toHaveLength(1);
      expect(Buffer.from(fontAssets[0].source).toString()).toBe("remote-font-v2");
    } finally {
      vi.unstubAllGlobals();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("stops reading a remote font as soon as it exceeds 20 MB", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-remote-limit-"));
    const cancel = vi.fn();
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
        if (pulls === 25) controller.close();
      },
      cancel,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stream, { status: 200 })),
    );

    try {
      await fs.writeFile(
        path.join(root, "entry.ts"),
        `import { remoteFont } from "@farm.js/core/font";
export const demo = remoteFont({
  src: "https://fonts.example.test/too-large.woff2",
  family: "Too Large",
});
console.log(demo);`,
      );

      await expect(buildFixture(root)).rejects.toThrow("font exceeds the 20 MB limit");
      expect(pulls).toBeLessThan(25);
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("appends configured Link values without replacing generated preloads", () => {
    const headers = new Headers({
      Link: "</assets/fonts/demo.woff2>; rel=preload; as=font",
    });

    appendFarmLinkHeader(headers, "</api>; rel=preconnect");
    appendFarmLinkHeader(headers, "</api>; rel=preconnect");

    expect(headers.get("Link")).toBe(
      "</assets/fonts/demo.woff2>; rel=preload; as=font, </api>; rel=preconnect",
    );
  });

  it("keeps font preload headers on generated PPR cache-hit responses", async () => {
    const source = await fs.readFile(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf8",
    );

    expect(source).toMatch(
      /farmFontPreloadHeader \? \{ "Link": farmFontPreloadHeader \} : \{\}\),\s+\.\.\.getPPRHeaders\("hit", pprConfig\)/,
    );
    expect(source).toContain("manageFarmDocumentPreloads(");
    expect(source).toContain("manageFarmLinkHeaderPreloads(");
    expect(source).toContain(
      "isStreaming || !isBuffered || (!isLazyPage && response.body === null)",
    );
    expect(source).toContain("appendFarmLinkHeader(headers, header.value);");
    expect(source).toContain("const routePathname = getFarmRoutePathname(pathname);");
    expect(source).toContain("applyConfiguredResponseHeaders(response, routePathname)");
    expect(source).toContain("await copyFarmDocsFontAssetsToClient(root, clientOutputDir);");
    expect(source).toContain("resolveFarmDocsFontAssets(root).map");
    expect(source).toContain("fontAssets: ${JSON.stringify(farmDocsFontAssets)},");
    expect(source).toContain(
      "getApplicableLayouts(getFarmRoutePathname(pathname)).map((layout) => layout.module)",
    );
    expect(source).toContain('fontStylesheetHref: "/farm-fonts.css"');
    expect(source).toContain("await fs.writeFile(fontCssPath, normalizedFontCss)");
  });

  it("serves the same fingerprinted docs fonts in development", async () => {
    const source = await fs.readFile(path.join(process.cwd(), "src", "vite.ts"), "utf8");

    expect(source).toContain("resolveFarmDocsFontAssets(farmConfig.root)");
    expect(source).toContain("fontAssets: toFarmDocsPublicFontAssets(farmDocsFontAssetList)");
    expect(source).toContain("resolveFarmLayoutFonts(layoutModules)");
    expect(source).toContain('fontStylesheetHref: "/@farm/fonts.css"');
    expect(source).toContain('res.setHeader("Content-Type", "font/woff2")');
    expect(source).toContain(
      'res.setHeader("Cache-Control", "public, max-age=31536000, immutable")',
    );
    expect(source).toContain('requestMethod === "HEAD"');
  });

  it("replaces an earlier generated font section when client and SSR CSS are combined", () => {
    const clientCss = `.app { color: green; }
/* farm-fonts:start */
.old-font {}
/* farm-fonts:end */`;
    const serverCss = `/* farm-fonts:start */
.current-font {}
/* farm-fonts:end */\n`;

    const merged = mergeFarmFontCss(clientCss, serverCss);
    expect(merged).toContain(".app { color: green; }");
    expect(merged).toContain(".current-font {}");
    expect(merged).not.toContain(".old-font {}");
  });
});

describe("font call detection", () => {
  it("gives a server layout the fonts it applies and leaves the browser module alone", async () => {
    const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-layout-"));
    const root = await fs.realpath(temporaryRoot);
    await fs.mkdir(path.join(root, "app", "declared"), { recursive: true });
    await fs.writeFile(path.join(root, "sans.woff2"), Buffer.from("sans"));
    await fs.writeFile(path.join(root, "mono.woff2"), Buffer.from("mono"));
    // A font package's module: the layout only imports its fonts, as with geist on Next.js.
    await fs.writeFile(
      path.join(root, "fonts.ts"),
      `import { localFont } from "@farm.js/core/font";
export const Sans = localFont({ src: "./sans.woff2", family: "Sans" });
export const Mono = localFont({ src: "./mono.woff2", family: "Mono", fallback: ["monospace"] });`,
    );
    await fs.writeFile(
      path.join(root, "app", "layout.ts"),
      `import { Mono, Sans } from "../fonts";
export default function Layout() {
  return \`\${Sans.variable} \${Mono.variable} \${Sans.className}\`;
}`,
    );
    await fs.writeFile(
      path.join(root, "app", "declared", "layout.ts"),
      `import { Sans } from "../../fonts";
export const fonts = { body: Sans };
export default function Layout() {
  return Sans.className;
}`,
    );
    const fontModule = fileURLToPath(new URL("../font.ts", import.meta.url));
    const vite = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [
        {
          name: "font-module",
          enforce: "pre",
          resolveId: (id) => (id === "@farm.js/core/font" ? fontModule : null),
        },
        farmFontImportsPlugin({ root, isLayoutModule: (id) => id.endsWith("/layout.ts") }),
      ],
      server: { middlewareMode: true },
    });

    try {
      const layout = await vite.ssrLoadModule("/app/layout.ts");
      expect(layout.__farmLayoutFonts.body.style.fontFamily).toBe('"Sans"');
      expect(layout.__farmLayoutFonts.code.style.fontFamily).toBe('"Mono", monospace');

      const declared = await vite.ssrLoadModule("/app/declared/layout.ts");
      expect(declared.__farmLayoutFonts).toBeUndefined();

      const browser = await vite.environments.client.transformRequest("/app/layout.ts");
      expect(browser?.code).not.toContain("__farmLayoutFonts");
    } finally {
      await vite.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("gives a layout its fonts in a production server build, which never starts the app", async () => {
    const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-font-layout-build-"));
    const root = await fs.realpath(temporaryRoot);
    await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "sans.woff2"), Buffer.from("sans"));
    await fs.writeFile(
      path.join(root, "src", "fonts.ts"),
      `import { localFont } from "@farm.js/core/font";
export const Sans = localFont({ src: "./sans.woff2", family: "Sans" });`,
    );
    await fs.writeFile(
      path.join(root, "src", "app", "layout.ts"),
      `import { Sans } from "../fonts";
export default function Layout() {
  return Sans.className;
}`,
    );
    const fontModule = fileURLToPath(new URL("../font.ts", import.meta.url));

    try {
      const result = await build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [
          {
            name: "font-module",
            enforce: "pre",
            resolveId: (id) => (id === "@farm.js/core/font" ? fontModule : null),
          },
          farmPlugin({ root }),
        ],
        build: {
          ssr: path.join(root, "src", "app", "layout.ts"),
          write: false,
          rollupOptions: { output: { entryFileNames: "layout.js" } },
        },
      });
      if (Array.isArray(result)) throw new Error("Expected one Vite build output");
      const layout = (result as Rollup.RollupOutput).output.find(
        (chunk) => chunk.type === "chunk" && chunk.fileName === "layout.js",
      ) as Rollup.OutputChunk | undefined;
      expect(layout?.exports).toContain("__farmLayoutFonts");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("matches layout modules inside an app directory only", () => {
    const appDirs = ["/app/src/app", "C:\\site\\src\\app"];
    expect(isFarmLayoutModule("/app/src/app/layout.tsx", appDirs)).toBe(true);
    expect(isFarmLayoutModule("/app/src/app/docs/layout.js", appDirs)).toBe(true);
    expect(isFarmLayoutModule("C:/site/src/app/layout.tsx", appDirs)).toBe(true);
    expect(isFarmLayoutModule("/app/src/app/page.tsx", appDirs)).toBe(false);
    expect(isFarmLayoutModule("/app/src/components/layout.tsx", appDirs)).toBe(false);
    expect(isFarmLayoutModule("/app/src/app/layout.css", appDirs)).toBe(false);
  });

  it("parses only modules that import from a font module", async () => {
    const parse = vi.fn(() => {
      throw new Error("parsed");
    });
    const register = vi.fn();
    // A page that only mentions the loaders, as a docs page about fonts does.
    const result = await transformFarmFontCalls({
      code: 'export const prose = "Self-host a font with localFont() or remoteFont().";',
      id: "/app/src/app/docs/fonts/page.js",
      root: "/app",
      production: false,
      parse,
      register,
    });
    expect(result).toBe(null);
    expect(parse).not.toHaveBeenCalled();
  });

  it("skips the modules of the running Farm build, which define the loaders", async () => {
    const parse = vi.fn(() => {
      throw new Error("parsed");
    });
    // Shaped like a chunk of @farm.js/core/dist that the development SSR runner transforms: it
    // generates code that imports a loader, which only text-matching sees as an import.
    const result = await transformFarmFontCalls({
      code:
        'import { overlay } from "@farm.js/core/internal/client-error-overlay";\n' +
        "const runtime = 'export { localFont, remoteFont } from \"@farm.js/core/font\";';\n" +
        "export function localFont(options) { return overlay(options); }\n" +
        "export function remoteFont(options) { return overlay(options); }\n",
      // A module beside the one under test, as a chunk of the running core build is.
      id: fileURLToPath(new URL("../chunk-fonts.mjs", import.meta.url)),
      root: "/app",
      production: false,
      parse,
      register: vi.fn(),
    });
    expect(result).toBe(null);
    expect(parse).not.toHaveBeenCalled();
  });

  it("parses every import form of a loader", async () => {
    for (const code of [
      'import {\n  localFont,\n} from "@farm.js/core/font";\nexport const a = localFont({});',
      "import * as fonts from '@farm.js/core';\nexport const a = fonts.remoteFont({});",
      'import{localFont as l}from"@farm.js/core";export const a=l({});',
    ]) {
      const parse = vi.fn(() => ({ type: "Program", body: [] }));
      await transformFarmFontCalls({
        code,
        id: "/app/src/fonts.ts",
        root: "/app",
        production: false,
        parse,
        register: vi.fn(),
      });
      expect(parse, code).toHaveBeenCalledTimes(1);
    }
  });
});
