// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { imageSize } from "image-size";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { defineIntegration } from "../integrations";
import { definePlugin } from "../plugin";
import {
  createProductionFixture,
  readJavaScriptOutput,
  runProductionRequest,
} from "./production-prebuilt-ssr-fixture";

describe("production prebuilt SSR output", () => {
  it("builds a Vercel function from the prebuilt SSR bundle and prerenders outside it", async () => {
    const root = await createProductionFixture();
    const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-vercel-prebuilt-ssr-"));

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `export const ssg = true;
export default function Page() {
  return <main data-prerendered="vercel">static</main>;
}`,
      );
      await fs.mkdir(path.join(root, "src", "app", "live"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "live", "page.tsx"),
        `export default function Page() {
  return <main data-function="vercel">rendered by the function</main>;
}`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          deploy: { target: "vercel" },
          generateBuildId: () => "vercel-prerender-prebuilt-ssr-test",
        },
        "production",
      );
      await build(config, { root, preset: "vercel" });

      const output = path.resolve(root, config.deploy.outputDir);
      await expect(
        fs.readFile(path.join(output, "static", "index.html"), "utf8"),
      ).resolves.toContain('data-prerendered="vercel"');
      // Nitro's temporary prerender server imported Farm's SSR bundle instead of bundling the
      // SSR graph a second time, and was built in Nitro's prerender directory.
      const prerenderServer = path.join(root, ".farm", ".nitro", "prerender");
      const prerenderPackage = JSON.parse(
        await fs.readFile(path.join(prerenderServer, "package.json"), "utf8"),
      );
      expect(prerenderPackage.imports?.["#farm-ssr-entry"]).toMatch(/^\.\/farm-ssr\//);
      await expect(fs.stat(path.join(prerenderServer, "farm-ssr"))).resolves.toBeTruthy();
      // The function imports the same bundle rather than a second Nitro bundle of the SSR graph.
      const functionDir = path.join(output, "functions", "__nitro.func");
      const functionPackage = JSON.parse(
        await fs.readFile(path.join(functionDir, "package.json"), "utf8"),
      );
      expect(functionPackage.imports?.["#farm-ssr-entry"]).toMatch(/^\.\/farm-ssr\//);
      await expect(fs.stat(path.join(functionDir, "farm-ssr"))).resolves.toBeTruthy();
      await expect(
        fs.stat(path.join(functionDir, "_virtual_farm-ssr-entry.mjs")),
      ).rejects.toThrow();

      // Run the function from outside the checkout, in its own process with its folder as the
      // working directory and no NODE_PATH, as Vercel does, so a module it fails to ship cannot
      // resolve from the workspace's node_modules.
      const isolatedFunction = path.join(isolatedRoot, "function");
      await fs.cp(functionDir, isolatedFunction, { recursive: true, dereference: true });
      const vcConfig = JSON.parse(
        await fs.readFile(path.join(isolatedFunction, ".vc-config.json"), "utf8"),
      );
      const handlerUrl = pathToFileURL(path.join(isolatedFunction, vcConfig.handler)).href;
      const run = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `const { default: handler } = await import(${JSON.stringify(handlerUrl)});
const response = await handler.fetch(new Request("https://farm.test/live"));
const result = JSON.stringify({ status: response.status, body: await response.text() });
process.stdout.write(result, () => process.exit(0));`,
        ],
        {
          cwd: isolatedFunction,
          env: { ...process.env, NODE_ENV: "production", NODE_PATH: "" },
          encoding: "utf8",
          timeout: 60_000,
        },
      );
      expect(run.status, run.stderr).toBe(0);
      const response = JSON.parse(run.stdout) as { status: number; body: string };
      expect(response.status).toBe(200);
      expect(response.body).toContain('data-function="vercel"');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(isolatedRoot, { recursive: true, force: true });
    }
  }, 120_000);

  it("packages the Sharp runtime for standalone Node image optimization", async () => {
    const root = await createProductionFixture();
    const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-standalone-sharp-"));
    const { default: sharp } = await import("sharp");
    const png = await sharp({
      create: {
        width: 2,
        height: 1,
        channels: 4,
        background: { r: 20, g: 100, b: 220, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    try {
      await fs.mkdir(path.join(root, "public"), { recursive: true });
      await fs.writeFile(path.join(root, "public", "product.png"), png);
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "node", formats: ["image/webp"] },
          generateBuildId: () => "prebuilt-ssr-sharp-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const isolatedOutput = path.join(isolatedRoot, "output");
      await fs.cp(path.join(root, ".farm", ".output"), isolatedOutput, {
        recursive: true,
      });
      await fs.rm(root, { recursive: true, force: true });

      const serverDir = path.join(isolatedOutput, "server");
      const serverPackage = JSON.parse(
        await fs.readFile(path.join(serverDir, "package.json"), "utf8"),
      );
      expect(serverPackage.dependencies?.sharp).toBeTruthy();
      await expect(
        fs.access(path.join(serverDir, "node_modules", "sharp", "package.json")),
      ).resolves.toBeUndefined();

      const query = new URLSearchParams({
        url: "/product.png",
        w: "16",
        q: "75",
      });
      await runProductionRequest(
        serverDir,
        async (response) => {
          if (!response.ok) {
            throw new Error(
              `Image optimizer returned ${response.status}: ${await response.text()}`,
            );
          }
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("image/webp");
          expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
        },
        `/_farm/image?${query}`,
        { headers: { accept: "image/webp" } },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(isolatedRoot, { recursive: true, force: true });
    }
  }, 120_000);

  it("omits Sharp runtime and reuses prebuilt SSR when no Image optimization is used", async () => {
    const root = await createProductionFixture();
    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          generateBuildId: () => "prebuilt-ssr-no-sharp-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const serverDir = path.join(root, ".farm", ".output", "server");
      const serverPackage = JSON.parse(
        await fs.readFile(path.join(serverDir, "package.json"), "utf8"),
      ) as { dependencies?: Record<string, string> };
      expect(serverPackage.dependencies?.sharp).toBeUndefined();
      await expect(
        fs.access(path.join(serverDir, "node_modules", "sharp", "package.json")),
      ).rejects.toThrow();
      await expect(
        fs.access(path.join(serverDir, "farm-ssr", "_virtual_farm-ssr-entry.js")),
      ).resolves.toBeUndefined();

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
        },
        "/",
      );
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(404);
        },
        "/_farm/image?url=/logo.png&w=64&q=75",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps platform-owned integration config out of Cloudflare runtime output", async () => {
    const root = await createProductionFixture();
    const runtimeMarker = "platform-owned-config-must-not-enter-worker";

    try {
      await fs.writeFile(
        path.join(root, "farm.config.ts"),
        `
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  runtimeMarker: ${JSON.stringify(runtimeMarker)},
});
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "platform-owned-cloudflare-test",
          integrations: {
            agent: defineIntegration({
              category: "agent",
              type: "platform-owned",
              instance: {},
              serverRuntime: false,
            }),
          },
          deploy: {
            target: "cloudflare",
            preset: "cloudflare-module",
          },
        },
        "production",
      );
      await build(config, { root, preset: "cloudflare-module" });

      const serverOutput = await readJavaScriptOutput(
        path.join(root, config.deploy.outputDir, "server"),
      );
      expect(serverOutput).not.toContain(runtimeMarker);
      expect(serverOutput).not.toContain("buildNitroUniversal");
      expect(serverOutput).not.toContain('from"lightningcss"');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("bundles generated metadata images for the Cloudflare worker runtime", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "opengraph-image.tsx"),
        `
export const alt = "Cloudflare metadata image";

function Label({ children }) {
  return <span className="text-4xl text-white">{children}</span>;
}

export default function OpenGraphImage() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[#09090b]">
      <Label>Farm.js on Cloudflare</Label>
    </div>
  );
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "metadata-image-cloudflare-test",
          deploy: {
            target: "cloudflare",
            preset: "cloudflare-module",
          },
        },
        "production",
      );

      await build(config, { root, preset: "cloudflare-module" });

      const serverOutput = await readJavaScriptOutput(
        path.join(root, config.deploy.outputDir, "server"),
      );
      expect(serverOutput).not.toContain(".wasm?module");
      expect(serverOutput).toContain("Cloudflare metadata image");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("bundles React DOM's edge server build for the Cloudflare Pages worker", async () => {
    const root = await createProductionFixture();

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "react-edge-server-build-test",
          deploy: { target: "cloudflare" },
        },
        "production",
      );

      await build(config, { root, preset: "cloudflare-pages" });

      const workerOutput = await readJavaScriptOutput(
        path.join(root, config.deploy.outputDir, "_worker.js"),
        [".js", ".mjs"],
      );
      expect(workerOutput).toContain("renderToReadableStream");
      // Only React DOM's Node server build exports these.
      expect(workerOutput).not.toContain("prerenderToNodeStream");
      expect(workerOutput).not.toContain("resumeToPipeableStream");
      // React 19's browser server build creates a MessageChannel at module
      // load, which fails in Workers on older compatibility dates. The edge
      // build does not.
      expect(workerOutput).not.toContain("MessageChannel");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("bundles React into the Cloudflare module worker", async () => {
    const root = await createProductionFixture();

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "react-cloudflare-module-test",
          deploy: { target: "cloudflare", preset: "cloudflare-module" },
        },
        "production",
      );

      await build(config, { root, preset: "cloudflare-module" });

      // A Worker has no node_modules, so a bare React import fails at startup
      // with `No such module "react"`.
      const serverOutput = await readJavaScriptOutput(
        path.join(root, config.deploy.outputDir, "server"),
      );
      expect(serverOutput).toContain("renderToReadableStream");
      expect(serverOutput).not.toMatch(/\bfrom\s*["']react(?:-dom(?:\/server)?)?["']/);
      expect(serverOutput).not.toMatch(/\bimport\s*\(?\s*["']react(?:-dom(?:\/server)?)?["']/);
      // React picks its development or production build from NODE_ENV at
      // runtime unless the bundler replaces the check; the worker ships only
      // production. This warning exists only in React's development builds.
      expect(serverOutput).not.toContain("Each child in a list should have a unique");
      expect(serverOutput).not.toMatch(/process\.env\.NODE_ENV|\.env\.NODE_ENV\s*===/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("rejects @farm.js/core/og in a client component at build time", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "share-button.tsx"),
        `
"use client";

import { ImageResponse } from "@farm.js/core/og";

export default function ShareButton() {
  return <button onClick={() => new ImageResponse(<div />)}>share</button>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
import ShareButton from "./share-button";

export default function Page() {
  return <main><ShareButton /></main>;
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "og-image-response-client-test",
        },
        "production",
      );

      await expect(build(config, { root, preset: "node-server" })).rejects.toThrow(
        "@farm.js/core/og is server-only and cannot be imported into client code",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("serves a React.lazy opengraph-image as a PNG from a built universal node-server", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "lib", "lazy-og-target.tsx"),
        `
export default function LazyLabel() {
  return <span className="text-4xl text-white">Lazy OG</span>;
}
`.trim(),
      );
      await fs.writeFile(
        path.join(root, "src", "app", "opengraph-image.tsx"),
        `
import { lazy } from "react";

const LazyLabel = lazy(() => import("../lib/lazy-og-target"));

export const alt = "Lazy universal metadata image";

export default function OpenGraphImage() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-black text-white">
      <LazyLabel />
    </div>
  );
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "metadata-image-lazy-universal-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });
      await expect(
        fs.stat(
          path.join(
            root,
            ".farm",
            ".output",
            "server",
            "node_modules",
            "@vercel",
            "og",
            "package.json",
          ),
        ),
      ).resolves.toBeTruthy();

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (homeResponse) => {
          expect(homeResponse.status).toBe(200);
          const og = await fetch(`${new URL(homeResponse.url).origin}/opengraph-image`);
          expect(og.status).toBe(200);
          expect(og.headers.get("content-type")).toBe("image/png");
          const bytes = Buffer.from(await og.arrayBuffer());
          expect(bytes.subarray(0, 8)).toEqual(
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          );
          expect(bytes.length).toBeGreaterThan(0);
        },
        "/",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it.each(["node-server", "bun"])(
    "leaves @vercel/og out of %s output when the app renders no metadata image",
    async (preset) => {
      const root = await createProductionFixture();

      try {
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            // A runtime plugin pulls in core's shared server runtime, which
            // holds the lazy @vercel/og import for JSX metadata images.
            plugins: [definePlugin({ name: "test:runtime-before", runtime: { before() {} } })],
            generateBuildId: () => `no-metadata-image-${preset}-test`,
          },
          "production",
        );

        await build(config, { root, preset });

        const serverDir = path.join(root, ".farm", ".output", "server");
        await expect(
          fs.stat(path.join(serverDir, "node_modules", "@vercel", "og")),
        ).rejects.toThrow(/ENOENT/);
        const serverFiles = await fs.readdir(serverDir, { recursive: true });
        for (const file of serverFiles) {
          if (!/\.m?js$/.test(file)) continue;
          expect(await fs.readFile(path.join(serverDir, file), "utf8"), file).not.toMatch(
            /["']@vercel\/og["']/,
          );
        }
        if (preset === "node-server") {
          await runProductionRequest(serverDir, async (response) => {
            expect(response.status).toBe(200);
            expect(await response.text()).toContain("prebuilt SSR output");
          });
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it("serves a @vercel/og ImageResponse from an API route on a built node-server", async () => {
    const root = await createProductionFixture();

    try {
      // No metadata image route: the API route alone must pull in the image runtime.
      await fs.mkdir(path.join(root, "src", "app", "api", "card"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "api", "card", "route.tsx"),
        `
import { ImageResponse } from "@vercel/og";

export function GET(request) {
  const title = new URL(request.url).searchParams.get("title") ?? "Farm.js";
  return new ImageResponse(
    <div style={{ display: "flex", width: "100%", height: "100%", alignItems: "center", justifyContent: "center", background: "#09090b", color: "white", fontSize: 48 }}>
      {title}
    </div>,
    { width: 600, height: 315, headers: { "cache-control": "public, max-age=60" } },
  );
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "vercel-og-api-route-node-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("image/png");
          expect(response.headers.get("cache-control")).toBe("public, max-age=60");
          const bytes = Buffer.from(await response.arrayBuffer());
          expect(imageSize(bytes)).toMatchObject({ width: 600, height: 315, type: "png" });
        },
        "/api/card?title=Shared",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("serves an @farm.js/core/og ImageResponse from an API route on a built node-server", async () => {
    const root = await createProductionFixture();

    try {
      // The import reaches @vercel/og through core's bundled og entry, not the app.
      await fs.mkdir(path.join(root, "src", "app", "api", "card"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "api", "card", "route.tsx"),
        `
import { ImageResponse } from "@farm.js/core/og";

export function GET() {
  return new ImageResponse(<div style={{ display: "flex" }}>core og route</div>, {
    width: 600,
    height: 315,
  });
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "core-og-api-route-node-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("image/png");
          const bytes = Buffer.from(await response.arrayBuffer());
          expect(imageSize(bytes)).toMatchObject({ width: 600, height: 315, type: "png" });
        },
        "/api/card",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("keeps a @vercel/og API route import bundled in Cloudflare worker output", async () => {
    const root = await createProductionFixture();

    try {
      // Node presets keep @vercel/og external; a Worker has no node_modules to load it from.
      await fs.mkdir(path.join(root, "src", "app", "api", "card"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "api", "card", "route.tsx"),
        `
import { ImageResponse } from "@vercel/og";

export function GET() {
  return new ImageResponse(<div style={{ display: "flex" }}>Cloudflare og route</div>, {
    width: 600,
    height: 315,
  });
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "vercel-og-api-route-cloudflare-test",
          deploy: { target: "cloudflare", preset: "cloudflare-module" },
        },
        "production",
      );

      await build(config, { root, preset: "cloudflare-module" });

      const serverOutput = await readJavaScriptOutput(
        path.join(root, config.deploy.outputDir, "server"),
      );
      expect(serverOutput).toContain("Cloudflare og route");
      expect(serverOutput).not.toContain(".wasm?module");
      expect(serverOutput).not.toMatch(/\bfrom\s*["']@vercel\/og["']/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
