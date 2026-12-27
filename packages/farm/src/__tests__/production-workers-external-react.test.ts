// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";

/**
 * Packages that `require` what a Worker only imports.
 *
 * A Workers build leaves React to the Worker's bundler and bundles a package whose ES module build
 * is only a `module` field, as recharts' is. With pnpm that brings in the package's own CommonJS
 * dependencies, and a `require("react")` left in one of them stopped the Worker as it started:
 * `No such module "react"`. `require("process")`, as mongodb and mysql2 have it, throws the same for
 * "node:process", in the packages this build bundles and in those Nitro does.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const chart = "node_modules/chart-kit";
const FILES: Record<string, string> = {
  "package.json":
    '{"name":"worker-react","type":"module","private":true,"dependencies":{"chart-kit":"1.0.0","legacy-driver":"1.0.0"}}',
  [`${chart}/package.json`]: `{"name":"chart-kit","version":"1.0.0","main":"lib/index.js",
    "module":"es/index.mjs","dependencies":{"use-legacy-store":"1.0.0"}}`,
  [`${chart}/lib/index.js`]: 'throw new Error("the CommonJS build");',
  [`${chart}/es/index.mjs`]: `"use client";
import { createElement } from "react";
import { useLegacyStore } from "use-legacy-store";
export function Chart() { return createElement("p", null, useLegacyStore("chart from its store")); }`,
  // Where pnpm puts it: only chart-kit can resolve it.
  [`${chart}/node_modules/use-legacy-store/package.json`]:
    '{"name":"use-legacy-store","version":"1.0.0","main":"index.js"}',
  [`${chart}/node_modules/use-legacy-store/index.js`]: `var React = require("react");
var ReactDOM = require("react-dom");
var process = require("process");
exports.useLegacyStore = function (value) {
  return React.useState(value)[0] + (typeof ReactDOM.flushSync === "function" ? "" : " without react-dom") +
    (typeof process.env === "object" ? "" : " without process");
};`,
  "node_modules/legacy-driver/package.json":
    '{"name":"legacy-driver","version":"1.0.0","main":"index.js"}',
  "node_modules/legacy-driver/index.js": `const process_1 = require("process");
exports.platform = () => typeof process_1.nextTick;`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/api/driver/route.ts": `import { platform } from "legacy-driver";
export function GET() { return Response.json({ nextTick: platform() }); }`,
  "src/app/page.tsx": `import { Chart } from "chart-kit";
export const dynamic = "force-dynamic";
export default function Page() { return <main><Chart /></main>; }`,
};

describe("a Workers build with packages that require React and process", () => {
  it("starts, and gives them the app's React and the worker's process", async () => {
    const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-workers-react-"));
    cleanups.push(() =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
    for (const [file, source] of Object.entries(FILES)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    }
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    const config = await resolveConfig(
      { root, srcDir: "src", telemetry: false, images: { provider: "none" } } as any,
      "production",
    );
    await build(config, { root, preset: "cloudflare-module" });

    const { Miniflare } = await import("miniflare");
    const serverDir = path.join(root, ".farm", ".output", "server");
    const wrangler = JSON.parse(await fs.readFile(path.join(serverDir, "wrangler.json"), "utf8"));
    const worker = new Miniflare({
      compatibilityDate: wrangler.compatibility_date,
      compatibilityFlags: wrangler.compatibility_flags,
      modules: true,
      modulesRoot: serverDir,
      scriptPath: path.join(serverDir, wrangler.main),
      modulesRules: [{ type: "ESModule", include: ["**/*.js", "**/*.mjs"] }],
    });
    cleanups.push(() => worker.dispose().catch(() => {}));
    await worker.ready;
    const response = await worker.dispatchFetch("http://localhost/");
    expect(await response.text()).toContain("<p>chart from its store</p>");
    expect(response.status).toBe(200);
    const driver = await worker.dispatchFetch("http://localhost/api/driver");
    expect(await driver.json()).toEqual({ nextTick: "function" });
  }, 240_000);
});
