// @vitest-environment node

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { definePlugin } from "../plugin";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer } from "./production-server";
import {
  containsFileWithContent,
  createProductionFixture,
  expectNitroFallback,
  readClientBundle,
  readJavaScriptOutput,
  runProductionRequest,
} from "./production-prebuilt-ssr-fixture";

const isWindows = process.platform === "win32";
// Bun is optional: the bun preset's shutdown runs only where it is installed.
const hasBun = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0;

describe("production prebuilt SSR output", () => {
  const STANDALONE_DEPLOYMENT_COOKIE =
    "__farm_deployment=standalone-node-test; Path=/; HttpOnly; SameSite=Lax";

  it("boots standalone Node output through the package import mapping", async () => {
    const root = await createProductionFixture();
    const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-standalone-prebuilt-"));

    try {
      const staticPageDir = path.join(root, "src", "app", "static-page");
      const dynamicPageDir = path.join(root, "src", "app", "[slug]");
      const exactPageDir = path.join(root, "src", "app", "about");
      const optionalCatchAllDir = path.join(root, "src", "app", "docs", "[[...parts]]");
      await Promise.all(
        [staticPageDir, dynamicPageDir, exactPageDir, optionalCatchAllDir].map((dir) =>
          fs.mkdir(dir, { recursive: true }),
        ),
      );
      await fs.writeFile(
        path.join(staticPageDir, "page.tsx"),
        `
"use client";

import { useState } from "react";

export const ssg = true;

export default function StaticPage() {
  const [count] = useState(0);
  return <main>static production page {count}</main>;
}
`.trim(),
      );
      await Promise.all([
        fs.writeFile(
          path.join(dynamicPageDir, "page.tsx"),
          `
export default function DynamicPage({ params }) {
  return <main>dynamic production route {params.slug}</main>;
}
`.trim(),
        ),
        fs.writeFile(
          path.join(exactPageDir, "page.tsx"),
          `export default function AboutPage() { return <main>exact production route</main>; }`,
        ),
        fs.writeFile(
          path.join(optionalCatchAllDir, "page.tsx"),
          `export default function DocsPage() { return <main>optional catch-all production route</main>; }`,
        ),
      ]);
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          deploymentId: "standalone-node-test",
          redirects: () => [
            {
              source: "/legacy-home",
              destination: "/",
              permanent: true,
            },
          ],
          headers: () => [
            {
              source: "/:path*",
              headers: [{ key: "X-Production-Header", value: "standalone" }],
            },
            {
              source: "/:slug",
              headers: [
                { key: "X-Header-Order", value: "dynamic" },
                { key: "Set-Cookie", value: "shared=1; Path=/" },
              ],
            },
            {
              source: "/about",
              headers: [
                { key: "X-Header-Order", value: "exact" },
                { key: "Set-Cookie", value: "shared=1; Path=/" },
                { key: "set-cookie", value: "about=1; Path=/" },
              ],
            },
            {
              source: "/docs/:parts*",
              headers: [{ key: "X-Header-Order", value: "catch-all" }],
            },
          ],
          generateBuildId: () => "prebuilt-ssr-test",
        },
        "production",
      );
      const nodeEnvBeforeBuild = process.env.NODE_ENV;
      await build(config, { root, preset: "node-server" });
      expect(process.env.NODE_ENV).toBe(nodeEnvBeforeBuild);
      const nitroEntry = await fs.readFile(
        path.join(root, ".farm", "ssr", "nitro-entry.mjs"),
        "utf8",
      );
      expect(nitroEntry).toContain("registerFarmCloseHook()");
      expect(nitroEntry).toContain("from '#nitro/runtime/app'");
      expect(nitroEntry).not.toContain("from 'nitro/app'");
      expect(nitroEntry).not.toContain("from 'nitro/runtime'");

      const clientBundle = await readClientBundle(root);
      expect(clientBundle).toContain("Minified React error");
      expect(clientBundle).not.toContain("Download the React DevTools");

      const isolatedOutput = path.join(isolatedRoot, "output");
      await fs.cp(path.join(root, ".farm", ".output"), isolatedOutput, {
        recursive: true,
      });
      const serverDir = path.join(isolatedOutput, "server");
      const serverPackage = JSON.parse(
        await fs.readFile(path.join(serverDir, "package.json"), "utf8"),
      );
      const mappedEntry = serverPackage.imports?.["#farm-ssr-entry"];
      expect(mappedEntry).toMatch(/^\.\/farm-ssr\//);
      await expect(
        containsFileWithContent(path.join(serverDir, "farm-ssr"), "copied SSR asset"),
      ).resolves.toBe(true);
      await expect(readJavaScriptOutput(serverDir)).resolves.toContain("mergeVaryHeaders");

      await fs.rm(path.join(root, ".farm", "ssr"), {
        recursive: true,
        force: true,
      });
      await runProductionRequest(serverDir, async (response) => {
        expect(response.status).toBe(200);
        expect(response.headers.get("x-production-header")).toBe("standalone");
        expect(response.headers.has("x-header-order")).toBe(false);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        const html = await response.text();
        expect(html).toContain("prebuilt SSR output");
        expect(html).toContain("src alias resolved");

        const staticUrl = new URL("/static-page", response.url);
        const staticResponse = await fetch(staticUrl);
        expect(staticResponse.status).toBe(200);
        expect(staticResponse.headers.get("content-type")).toContain("text/html");
        expect(staticResponse.headers.get("cache-control")).toBe(
          "public, max-age=0, must-revalidate",
        );
        expect(staticResponse.headers.get("x-production-header")).toBe("standalone");
        const staticHtml = await staticResponse.text();
        expect(staticHtml).toContain("static production page");

        const authenticatedStaticResponse = await fetch(staticUrl, {
          headers: { Authorization: "Bearer production-test" },
        });
        expect(authenticatedStaticResponse.status).toBe(200);
        expect(authenticatedStaticResponse.headers.get("cache-control")).toBe(
          "public, max-age=0, must-revalidate",
        );
        expect(authenticatedStaticResponse.headers.get("x-production-header")).toBe("standalone");
        await expect(authenticatedStaticResponse.text()).resolves.toBe(staticHtml);

        for (const pathname of ["/about", "/about/"]) {
          const exactResponse = await fetch(new URL(pathname, response.url));
          expect(exactResponse.status).toBe(200);
          expect(exactResponse.headers.get("x-header-order")).toBe("exact");
          expect(exactResponse.headers.getSetCookie()).toEqual([
            "shared=1; Path=/",
            "about=1; Path=/",
            STANDALONE_DEPLOYMENT_COOKIE,
          ]);
          await expect(exactResponse.text()).resolves.toContain("exact production route");
        }

        const dynamicResponse = await fetch(new URL("/contact", response.url));
        expect(dynamicResponse.status).toBe(200);
        expect(dynamicResponse.headers.get("x-header-order")).toBe("dynamic");
        expect(dynamicResponse.headers.getSetCookie()).toEqual([
          "shared=1; Path=/",
          STANDALONE_DEPLOYMENT_COOKIE,
        ]);
        const dynamicHtml = await dynamicResponse.text();
        expect(dynamicHtml).toContain("dynamic production route");
        expect(dynamicHtml).toContain("contact");

        for (const pathname of ["/docs", "/docs/routing/production"]) {
          const catchAllResponse = await fetch(new URL(pathname, response.url));
          expect(catchAllResponse.status).toBe(200);
          expect(catchAllResponse.headers.get("x-header-order")).toBe("catch-all");
          await expect(catchAllResponse.text()).resolves.toContain(
            "optional catch-all production route",
          );
        }
      });
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(308);
          expect(response.headers.get("location")).toBe("/");
          expect(response.headers.get("x-production-header")).toBe("standalone");
        },
        "/legacy-home",
        { redirect: "manual" },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(isolatedRoot, { recursive: true, force: true });
    }
  }, 120_000);

  // Windows has no POSIX signals: child.kill("SIGTERM") maps to TerminateProcess,
  // so graceful shutdown never runs and its effects cannot be observed.
  // it.for, not it.each: only it.for hands the test context to the callback, so
  // ctx.skip() works where bun is missing or the platform is Windows.
  it.for([
    { preset: "node-server", command: process.execPath },
    { preset: "bun", command: "bun" },
  ])(
    "drains in-flight requests and closes production resources on SIGTERM ($preset)",
    async ({ preset, command }, ctx) => {
      if (isWindows) ctx.skip();
      if (preset === "bun" && !hasBun) ctx.skip();
      const root = await createProductionFixture();
      const markerPath = path.join(root, "production-lifecycle.log");
      const apiDir = path.join(root, "src", "app", "api", "slow");
      const serverConfig = {
        gracefulShutdownTimeout: "3s" as const,
        health: {
          livenessPath: "/health/live",
          readinessPath: "/health/ready",
        },
      };

      try {
        await fs.mkdir(apiDir, { recursive: true });
        await fs.writeFile(
          path.join(apiDir, "route.ts"),
          `
import { appendFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export async function GET() {
  await appendFile(${JSON.stringify(markerPath)}, "request:start\\n");
  await delay(300);
  await appendFile(${JSON.stringify(markerPath)}, "request:finish\\n");
  return new Response("drained response");
}
`.trim(),
        );
        await fs.writeFile(
          path.join(root, "farm.config.ts"),
          `
import { appendFile } from "node:fs/promises";
import { defineConfig, definePlugin } from "@farm.js/core";

const lifecyclePlugin = definePlugin({
  name: "test:production-lifecycle",
  setup(context) {
    context.lifecycle.onShutdown(async () => {
      await appendFile(${JSON.stringify(markerPath)}, "resource:closed\\n");
    });
  },
  runtime: {
    async start() {
      await appendFile(${JSON.stringify(markerPath)}, "runtime:ready\\n");
    },
    async close({ reason }) {
      await appendFile(${JSON.stringify(markerPath)}, \`runtime:closed:\${reason}\\n\`);
    },
  },
});

export default defineConfig({
  images: { provider: "none" },
  server: ${JSON.stringify(serverConfig)},
  plugins: [lifecyclePlugin],
});
`.trim(),
        );

        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            server: serverConfig,
            plugins: [
              definePlugin({
                name: "test:production-lifecycle-build-marker",
                runtime: {
                  start() {},
                  close() {},
                },
              }),
            ],
          },
          "production",
        );
        await build(config, { root, preset });

        const serverDir = path.join(root, ".farm", ".output", "server");
        const production = await startProductionServer(serverDir, { command });
        const productionServer = production.process;

        try {
          const healthResponse = await fetch(`${production.origin}/health/ready`);
          expect(healthResponse.status).toBe(200);
          await expect(healthResponse.json()).resolves.toMatchObject({ status: "ok" });

          const request = fetch(`${production.origin}/api/slow`);
          for (let attempt = 0; attempt < 100; attempt++) {
            const marker = await fs.readFile(markerPath, "utf8").catch(() => "");
            if (marker.includes("request:start")) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          expect(await fs.readFile(markerPath, "utf8")).toContain("request:start");

          // Listen before signalling: the server can drain and exit while the
          // response body is still being read, and a late listener misses "exit".
          const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
            (resolve) => {
              productionServer.once("exit", (code, signal) => resolve({ code, signal }));
            },
          );
          productionServer.kill("SIGTERM");
          const response = await request;
          expect(response.status).toBe(200);
          await expect(response.text()).resolves.toBe("drained response");

          let shutdownTimeout: NodeJS.Timeout | undefined;
          const exit = await Promise.race([
            exited,
            new Promise<never>((_, reject) => {
              shutdownTimeout = setTimeout(() => {
                productionServer.kill("SIGKILL");
                reject(new Error(`Production server did not shut down:\n${production.output()}`));
              }, 5_000);
            }),
          ]).finally(() => clearTimeout(shutdownTimeout));
          expect(exit).toEqual({ code: 0, signal: null });
          expect((await fs.readFile(markerPath, "utf8")).trim().split("\n")).toEqual([
            "runtime:ready",
            "request:start",
            "request:finish",
            "runtime:closed:production-server-closed",
            "resource:closed",
          ]);
        } finally {
          if (productionServer.exitCode === null) productionServer.kill("SIGKILL");
        }

        // An idle server exits right away, still running the shutdown hooks.
        await fs.rm(markerPath);
        const idle = await startProductionServer(serverDir, { command });
        const idleServer = idle.process;
        try {
          const ready = await fetch(`${idle.origin}/health/ready`);
          await ready.arrayBuffer();
          const exited = new Promise<number | null>((resolve) => idleServer.once("exit", resolve));
          const signalledAt = performance.now();
          idleServer.kill("SIGTERM");
          expect(await exited).toBe(0);
          expect(performance.now() - signalledAt).toBeLessThan(500);
          expect((await fs.readFile(markerPath, "utf8")).trim().split("\n")).toEqual([
            "runtime:ready",
            "runtime:closed:production-server-closed",
            "resource:closed",
          ]);
        } finally {
          if (idleServer.exitCode === null) idleServer.kill("SIGKILL");
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  // Windows has no POSIX signals: child.kill("SIGTERM") maps to TerminateProcess,
  // so graceful shutdown never runs and its effects cannot be observed.
  it("shuts down when SIGTERM interrupts runtime startup", async (ctx) => {
    if (isWindows) ctx.skip();
    const root = await createProductionFixture();
    const markerPath = path.join(root, "production-startup-signal.log");
    const serverConfig = { gracefulShutdownTimeout: "500ms" as const };

    try {
      await fs.writeFile(
        path.join(root, "farm.config.ts"),
        `
import { appendFile } from "node:fs/promises";
import { defineConfig, definePlugin } from "@farm.js/core";

const lifecyclePlugin = definePlugin({
  name: "test:startup-signal",
  setup({ lifecycle }) {
    lifecycle.onShutdown(async () => {
      await appendFile(${JSON.stringify(markerPath)}, "resource:closed\\n");
    });
  },
  runtime: {
    async start() {
      await appendFile(${JSON.stringify(markerPath)}, "runtime:starting\\n");
      await new Promise(() => setInterval(() => {}, 1_000));
    },
    async close({ reason }) {
      await appendFile(${JSON.stringify(markerPath)}, \`runtime:closed:\${reason}\\n\`);
    },
  },
});

export default defineConfig({
  images: { provider: "none" },
  server: ${JSON.stringify(serverConfig)},
  plugins: [lifecyclePlugin],
});
`.trim(),
      );

      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          server: serverConfig,
          plugins: [
            definePlugin({
              name: "test:startup-signal-build-marker",
              runtime: {
                start() {},
                close() {},
              },
            }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const serverDir = path.join(root, ".farm", ".output", "server");
      const output: string[] = [];
      const productionServer = spawn(process.execPath, [path.join(serverDir, "index.mjs")], {
        cwd: serverDir,
        env: { ...process.env, HOST: "127.0.0.1", PORT: String(await getAvailablePort()) },
        stdio: ["ignore", "pipe", "pipe"],
      });
      productionServer.stdout.on("data", (chunk) => output.push(String(chunk)));
      productionServer.stderr.on("data", (chunk) => output.push(String(chunk)));

      try {
        for (let attempt = 0; attempt < 100; attempt++) {
          const marker = await fs.readFile(markerPath, "utf8").catch(() => "");
          if (marker.includes("runtime:starting")) break;
          if (productionServer.exitCode !== null) {
            throw new Error(`Production server exited during startup:\n${output.join("")}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(await fs.readFile(markerPath, "utf8")).toContain("runtime:starting");

        const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolve) => {
            productionServer.once("exit", (code, signal) => resolve({ code, signal }));
          },
        );
        productionServer.kill("SIGTERM");
        const exit = await Promise.race([
          exitPromise,
          new Promise<never>((_resolve, reject) =>
            setTimeout(
              () => reject(new Error(`Production startup did not stop:\n${output.join("")}`)),
              2_000,
            ),
          ),
        ]);

        expect(exit).toEqual({ code: 0, signal: null });
        expect((await fs.readFile(markerPath, "utf8")).trim().split("\n")).toEqual([
          "runtime:starting",
          "runtime:closed:SIGTERM",
          "resource:closed",
        ]);
      } finally {
        if (productionServer.exitCode === null) productionServer.kill("SIGKILL");
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps standalone production API failures generic", async () => {
    const root = await createProductionFixture();

    try {
      const failureApiDir = path.join(root, "src", "app", "api", "failure");
      const afterApiDir = path.join(root, "src", "app", "api", "after-response");
      const queryApiDir = path.join(root, "src", "app", "api", "structured-search");
      const afterMarkerPath = path.join(root, "after-response.txt");
      await fs.mkdir(failureApiDir, { recursive: true });
      await fs.mkdir(afterApiDir, { recursive: true });
      await fs.mkdir(queryApiDir, { recursive: true });
      await fs.writeFile(
        path.join(failureApiDir, "route.ts"),
        `
export async function GET() {
  throw new Error("database-password-sentinel");
}
`.trim(),
      );
      await fs.writeFile(
        path.join(afterApiDir, "route.ts"),
        `
import { writeFile } from "node:fs/promises";
import { after } from "@farm.js/core";

export async function GET() {
  after(() => writeFile(${JSON.stringify(afterMarkerPath)}, "finished"));
  return Response.json({ accepted: true }, { status: 202 });
}
`.trim(),
      );
      await fs.writeFile(
        path.join(queryApiDir, "route.ts"),
        `
export async function QUERY(request: Request) {
  return Response.json({
    method: request.method,
    body: await request.json(),
  });
}
export const POST = QUERY;
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "production-api-failure-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(500);
          const body = await response.text();
          expect(body).toContain("Internal Server Error");
          expect(body).not.toContain("database-password-sentinel");
        },
        "/api/failure",
      );
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(202);
          await expect(response.json()).resolves.toEqual({ accepted: true });

          let marker = "";
          for (let attempt = 0; attempt < 100 && marker !== "finished"; attempt++) {
            try {
              marker = await fs.readFile(afterMarkerPath, "utf8");
            } catch {
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          }
          expect(marker).toBe("finished");
        },
        "/api/after-response",
      );
      for (const method of ["POST", "QUERY"])
        await runProductionRequest(
          path.join(root, ".farm", ".output", "server"),
          async (response) => {
            expect(response.status).toBe(200);
            await expect(response.json()).resolves.toEqual({
              method,
              body: { filters: ["tools", "seeds"] },
            });
          },
          "/api/structured-search",
          {
            method,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ filters: ["tools", "seeds"] }),
          },
        );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("boots an isolated Node output when runtime routes import the package root", async () => {
    const root = await createProductionFixture();
    const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), "farm-standalone-root-api-"));

    try {
      const apiDir = path.join(root, "src", "app", "api", "runtime");
      await fs.mkdir(apiDir, { recursive: true });
      await fs.writeFile(
        path.join(apiDir, "route.ts"),
        `
import { createEndpoint } from "@farm.js/core";

export const GET = createEndpoint(
  "/api/runtime",
  { method: "GET" },
  () => ({ ok: true, source: "package-root" }),
);
`.trim(),
      );

      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          cron: {
            runtimeProbe: {
              schedule: "0 2 * * *",
              path: "/api/runtime",
            },
          },
          generateBuildId: () => "isolated-root-api-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const isolatedOutput = path.join(isolatedRoot, "output");
      await fs.cp(path.join(root, ".farm", ".output"), isolatedOutput, {
        recursive: true,
      });
      await fs.rm(root, { recursive: true, force: true });

      await runProductionRequest(
        path.join(isolatedOutput, "server"),
        async (response) => {
          expect(response.status).toBe(200);
          await expect(response.json()).resolves.toEqual({
            ok: true,
            source: "package-root",
          });
        },
        "/api/runtime",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(isolatedRoot, { recursive: true, force: true });
    }
  }, 120_000);

  it("supports an explicitly configured Rolldown adapter build", async () => {
    const root = await createProductionFixture();

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "explicit-rolldown-test",
          plugins: [
            definePlugin({
              name: "explicit-rolldown-test",
              build: {
                configure(nitroConfig) {
                  return { ...nitroConfig, builder: "rolldown" };
                },
              },
            }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const serverPackage = JSON.parse(
        await fs.readFile(path.join(root, ".farm", ".output", "server", "package.json"), "utf8"),
      );
      expect(serverPackage.imports?.["#farm-ssr-entry"]).toMatch(/^\.\/farm-ssr\//);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("asks Nitro to list the Node server output without gzipping every file", async () => {
    const root = await createProductionFixture();
    let logging: unknown;

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "server-listing-test",
          plugins: [
            definePlugin({
              name: "server-listing-test",
              build: {
                configure(nitroConfig) {
                  logging = nitroConfig.logging;
                },
              },
            }),
          ],
        },
        "production",
      );
      // Nitro prints the listing only outside test runs, so the option it reads is the seam.
      await build(config, { root, preset: "node-server" });

      expect(logging).toEqual({ compressedSizes: false });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([false, true])(
    "keeps plugin-replaced requests current during production rendering (headers: %s)",
    async (withHeaders) => {
      const root = await createProductionFixture();
      const runtimePlugin = `
{
  name: "production-runtime-request-context",
  runtime: {
    before({ request }) {
      const headers = new Headers(request.headers);
      headers.set("x-plugin-request", "transformed");
      const url = new URL(request.url);
      url.pathname = "/base/target";
      return new Request(new Request(url, request), { headers });
    },
  },
}`;

      try {
        await fs.writeFile(
          path.join(root, "farm.config.mjs"),
          `export default { plugins: [${runtimePlugin}] };`,
        );
        await fs.mkdir(path.join(root, "src", "app", "target"));
        await fs.writeFile(
          path.join(root, "src", "app", "target", "page.tsx"),
          `
import { getCurrentRequest } from "@farm.js/core/request";

export default function Page() {
  return <main data-plugin-request={getCurrentRequest().headers.get("x-plugin-request")} data-plugin-url={getCurrentRequest().url}>
    <link rel="preload" as="image" href="/first.webp" />
    <link rel="preload" as="image" href="/second.webp" />
    plugin request context
  </main>;
}
`.trim(),
        );
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            basePath: "/base",
            images: { provider: "none" },
            telemetry: false,
            headers: () =>
              withHeaders
                ? [
                    { source: "/incoming", headers: [{ key: "x-response-path", value: "stale" }] },
                    {
                      source: "/target",
                      headers: [
                        { key: "x-response-path", value: "current" },
                        { key: "Set-Cookie", value: "first=1; Path=/" },
                        { key: "Set-Cookie", value: "second=2; Path=/" },
                      ],
                    },
                  ]
                : [],
            generateBuildId: () => "production-runtime-request-context-test",
            plugins: [
              definePlugin({
                name: "production-runtime-request-context",
                runtime: {
                  before({ request }) {
                    const headers = new Headers(request.headers);
                    headers.set("x-plugin-request", "transformed");
                    const url = new URL(request.url);
                    url.pathname = "/base/target";
                    return new Request(new Request(url, request), { headers });
                  },
                },
              }),
            ],
          },
          "production",
        );
        await build(config, { root, preset: "node-server" });

        await runProductionRequest(
          path.join(root, ".farm", ".output", "server"),
          async (response) => {
            expect(response.status).toBe(200);
            const html = await response.text();
            expect(html.match(/<main[^>]*>/)?.[0]).toContain('data-plugin-request="transformed"');
            expect(html.match(/<main[^>]*>/)?.[0]).toContain("/base/target?q=one&amp;q=two");
            expect(html).toContain('href="/first.webp"');
            expect(html).not.toContain('href="/second.webp"');
            expect(response.headers.get("x-response-path")).toBe(withHeaders ? "current" : null);
            if (withHeaders)
              expect(response.headers.getSetCookie()).toEqual([
                "first=1; Path=/",
                "second=2; Path=/",
                "__farm_deployment=production-runtime-request-context-test; Path=/base; HttpOnly; SameSite=Lax",
              ]);
          },
          "/base/incoming?q=one&q=two",
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("honors NITRO_BUILDER=rollup", async () => {
    const root = await createProductionFixture();
    const previousBuilder = process.env.NITRO_BUILDER;
    const info = vi.spyOn(logger, "info");
    process.env.NITRO_BUILDER = "rollup";

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "nitro-builder-rollup-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const serverPackage = JSON.parse(
        await fs.readFile(path.join(root, ".farm", ".output", "server", "package.json"), "utf8"),
      );
      expect(serverPackage.imports?.["#farm-ssr-entry"]).toMatch(/^\.\/farm-ssr\//);
      expect(info).not.toHaveBeenCalledWith("⚡ Built the Node adapter with Rolldown");
    } finally {
      if (previousBuilder === undefined) delete process.env.NITRO_BUILDER;
      else process.env.NITRO_BUILDER = previousBuilder;
      info.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("preserves an explicit minify false build hook", async () => {
    const root = await createProductionFixture();
    let configureCalls = 0;

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "prebuilt-ssr-test",
          plugins: [
            definePlugin({
              name: "unminified-prebuilt-ssr-test",
              build: {
                configure(nitroConfig) {
                  configureCalls++;
                  return { ...nitroConfig, minify: false };
                },
              },
            }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      const serverDir = path.join(root, ".farm", ".output", "server");
      const serverPackage = JSON.parse(
        await fs.readFile(path.join(serverDir, "package.json"), "utf8"),
      );
      const mappedEntry = serverPackage.imports?.["#farm-ssr-entry"];
      expect(configureCalls).toBe(1);
      expect(mappedEntry).toMatch(/^\.\/farm-ssr\//);
      const copiedEntry = path.join(serverDir, mappedEntry);
      const sourceEntry = path.join(root, ".farm", "ssr", mappedEntry.slice("./farm-ssr/".length));
      await expect(fs.readFile(copiedEntry, "utf8")).resolves.toBe(
        await fs.readFile(sourceEntry, "utf8"),
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("retains Nitro's bundle path when a build plugin customizes Rollup", async () => {
    const root = await createProductionFixture();
    let configureCalls = 0;
    let rollupBuildStarts = 0;

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "prebuilt-ssr-test",
          plugins: [
            definePlugin({
              name: "custom-rollup-fallback-test",
              build: {
                configure(nitroConfig) {
                  configureCalls++;
                  return {
                    ...nitroConfig,
                    rollupConfig: {
                      ...nitroConfig.rollupConfig,
                      plugins: [
                        {
                          name: "custom-rollup-fallback-test",
                          buildStart() {
                            rollupBuildStarts++;
                          },
                        },
                      ],
                    },
                  };
                },
              },
            }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      expect(configureCalls).toBe(1);
      expect(rollupBuildStarts).toBeGreaterThan(0);
      await expectNitroFallback(root);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("retains Nitro's bundle path when a build plugin replaces externalization", async () => {
    const root = await createProductionFixture();
    let externalCalls = 0;

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "prebuilt-ssr-test",
          plugins: [
            definePlugin({
              name: "custom-external-fallback-test",
              build: {
                configure(nitroConfig) {
                  const defaultExternal = nitroConfig.rollupConfig.external;
                  if (typeof defaultExternal !== "function") {
                    throw new TypeError("Expected Nitro's default external predicate");
                  }
                  return {
                    ...nitroConfig,
                    rollupConfig: {
                      ...nitroConfig.rollupConfig,
                      external(id: string, importer: string | undefined, isResolved: boolean) {
                        externalCalls++;
                        return defaultExternal(id, importer, isResolved);
                      },
                    },
                  };
                },
              },
            }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      expect(externalCalls).toBeGreaterThan(0);
      await expectNitroFallback(root);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("retains Nitro's bundle path when a build plugin configures replacements", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
export default function Page() {
  return <main data-prebuilt-ssr="ready">{process.env.FARM_NITRO_REPLACE_TEST}</main>;
}
`.trim(),
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "prebuilt-ssr-test",
          plugins: [
            definePlugin({
              name: "custom-replace-fallback-test",
              build: {
                configure(nitroConfig) {
                  return {
                    ...nitroConfig,
                    replace: {
                      ...nitroConfig.replace,
                      "process.env.FARM_NITRO_REPLACE_TEST": JSON.stringify("nitro-replaced"),
                    },
                  };
                },
              },
            }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      await expectNitroFallback(root);
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          await expect(response.text()).resolves.toContain("nitro-replaced");
        },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("retains Nitro's bundle path when a late Nitro build hook is configured", async () => {
    const root = await createProductionFixture();
    let rollupHookCalls = 0;

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "prebuilt-ssr-test",
          plugins: [
            definePlugin({
              name: "late-nitro-hook-fallback-test",
              build: {
                configure(nitroConfig) {
                  return {
                    ...nitroConfig,
                    hooks: {
                      ...nitroConfig.hooks,
                      "rollup:before"(_nitro: unknown, rollupConfig: { plugins: unknown[] }) {
                        rollupHookCalls++;
                        rollupConfig.plugins.push({
                          name: "late-rollup-hook-test",
                        });
                      },
                    },
                  };
                },
              },
            }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      expect(rollupHookCalls).toBe(1);
      await expectNitroFallback(root);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([{ docs: false }, { docs: true }])(
    "keeps the dev pipeline out of a runtime plugin app's server output (%j)",
    async ({ docs }) => {
      const root = await createProductionFixture();

      try {
        // The app's own config imports the plugin API, as a real app does. The
        // server bundles it, so whatever shares a chunk with definePlugin and
        // PluginManager ships too.
        await fs.writeFile(
          path.join(root, "farm.config.ts"),
          `import { definePlugin } from "@farm.js/core/plugin";

export default {
  plugins: [
    definePlugin({
      name: "test:stamp",
      runtime: {
        after({ response }) {
          const headers = new Headers(response.headers);
          headers.set("x-test-plugin", "ran");
          return new Response(response.body, { status: response.status, headers });
        },
      },
    }),
  ],
};
`,
        );
        if (docs) {
          await fs.mkdir(path.join(root, "src", "app", "docs"), { recursive: true });
          await fs.writeFile(
            path.join(root, "src", "app", "docs", "page.mdx"),
            `# Plugin app docs\n\nServer-rendered documentation content.`,
          );
        }
        const userConfig = await loadConfig(root, undefined, "production");
        const config = await resolveConfig(
          {
            ...userConfig,
            root,
            srcDir: "src",
            images: { provider: "none" },
            ...(docs ? { docs: { entry: "/docs", search: false } } : {}),
            generateBuildId: () => `plugin-server-output-${docs}-test`,
          },
          "production",
        );

        await build(config, { root, preset: "node-server" });

        const serverDir = path.join(root, ".farm", ".output", "server");
        let serverCode = "";
        for (const file of await fs.readdir(serverDir, { recursive: true })) {
          if (/\.m?js$/.test(file))
            serverCode += await fs.readFile(path.join(serverDir, file), "utf8");
        }
        // The Vite plugin and dev pipeline never run in a built server.
        expect(serverCode).not.toContain("farm:server-only-entries");
        expect(serverCode).not.toContain("@tailwindcss/vite");
        // The MDX compiler ships only with the docs runtime that uses it.
        if (docs) expect(serverCode).toContain("mdxjsEsm");
        else expect(serverCode).not.toContain("mdxjsEsm");

        await runProductionRequest(serverDir, async (response) => {
          expect(response.status).toBe(200);
          expect(response.headers.get("x-test-plugin")).toBe("ran");
          expect(await response.text()).toContain("prebuilt SSR output");

          // Markdown mirrors are on by default and still work.
          const markdown = await fetch(new URL("/index.md", response.url));
          expect(markdown.status).toBe(200);
          expect(markdown.headers.get("content-type")).toContain("text/markdown");
          expect(await markdown.text()).toContain("prebuilt SSR output");

          if (docs) {
            const page = await fetch(new URL("/docs", response.url));
            expect(page.status).toBe(200);
            expect(page.headers.get("x-test-plugin")).toBe("ran");
            expect(await page.text()).toContain("Plugin app docs");
          }
        });
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    180_000,
  );
});
