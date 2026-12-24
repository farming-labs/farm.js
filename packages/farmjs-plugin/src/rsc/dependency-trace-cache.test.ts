import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildRscNitro } from "./nitro-build";

// The files each trace after Nitro's was given an analysis of before it started.
const { analyzed } = vi.hoisted(() => ({ analyzed: [] as string[][] }));
vi.mock("nf3", async (original) => {
  const actual = await original<typeof import("nf3")>();
  return {
    ...actual,
    traceNodeModules(...args: Parameters<typeof actual.traceNodeModules>) {
      const cache = args[1]?.nft?.cache as { analysisCache?: Map<string, unknown> } | undefined;
      analyzed.push([...(cache?.analysisCache?.keys() ?? [])]);
      return actual.traceNodeModules(...args);
    },
  };
});

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), source);
  }
}

it("parses each bundle once and still traces each one with its own conditions", async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "farm-rsc-trace-")));
  const conditional = JSON.stringify({
    ".": { nitro: "./nitro.js", "react-server": "./server.js", default: "./client.js" },
  });
  write({
    "package.json": '{"type":"module"}',
    // Give Nitro its own condition so it cannot satisfy the SSR assertion with its first trace.
    // This fixture has no static pages and needs no listening prerender worker.
    "nitro.config.mjs": `export default {
      exportConditions: ["nitro"],
      hooks: { "prerender:routes": (routes) => routes.clear() },
    };`,
    "dist/client/asset.txt": "asset",
    "dist/rsc/index.js":
      'import "imported"; import "locator"; import "alias"; import "plain"; export default { fetch: () => new Response("ok") };',
    "dist/ssr/index.js":
      'import "imported"; import "locator"; import "alias"; import "plain"; export const render = () => "ok";',
    "node_modules/imported/package.json": `{"name":"imported","version":"1.0.0","type":"module","exports":${conditional}}`,
    "node_modules/imported/nitro.js": "export {};",
    "node_modules/imported/server.js": "export {};",
    "node_modules/imported/client.js": "export {};",
    "node_modules/locator/package.json": '{"name":"locator","version":"1.0.0","main":"index.js"}',
    "node_modules/locator/index.js": 'module.exports = () => require.resolve("resolved");',
    // `require` under another name.
    "node_modules/alias/package.json": '{"name":"alias","version":"1.0.0","main":"index.js"}',
    "node_modules/alias/index.js":
      'var load = require; module.exports = () => load.resolve("resolved");',
    "node_modules/plain/package.json": '{"name":"plain","version":"1.0.0","main":"index.js"}',
    "node_modules/plain/index.js":
      'require("node:path"); module.exports = () => Promise.resolve();',
    "node_modules/resolved/package.json": `{"name":"resolved","version":"1.0.0","exports":${conditional}}`,
    "node_modules/resolved/nitro.js": "module.exports = 1;",
    "node_modules/resolved/server.js": "module.exports = 1;",
    "node_modules/resolved/client.js": "module.exports = 1;",
  });

  const outputDir = path.join(root, ".output");
  await buildRscNitro({
    root,
    rendererPath: path.join(root, "dist/rsc/index.js"),
    ssrPath: path.join(root, "dist/ssr/index.js"),
    publicDir: path.join(root, "dist/client"),
    outputDir,
    preset: "node-server",
  });

  const [rsc, ssr] = analyzed.slice(-2);
  expect(rsc).toContain(path.join(root, "dist/rsc/index.js"));
  expect(ssr).toContain(path.join(root, "dist/ssr/index.js"));
  // CommonJS is analyzed again only for `require.resolve()`, which can depend on the conditions.
  for (const known of [rsc, ssr]) {
    expect(known).not.toContain(path.join(root, "node_modules/locator/index.js"));
    expect(known).not.toContain(path.join(root, "node_modules/alias/index.js"));
    expect(known).toContain(path.join(root, "node_modules/plain/index.js"));
  }

  const modules = path.join(outputDir, "server/node_modules");
  for (const file of ["imported", "resolved"].flatMap((name) => [
    `${name}/nitro.js`,
    `${name}/server.js`,
    `${name}/client.js`,
  ])) {
    expect(existsSync(path.join(modules, file)), file).toBe(true);
  }
}, 60_000);
