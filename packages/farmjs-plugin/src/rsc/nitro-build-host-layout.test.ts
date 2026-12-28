import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildRscNitro } from "./nitro-build";

// Hosts look for the server and the static files in folders of their own. Every preset but Vercel's
// used to get server/ and public/, so Netlify, which publishes dist/, served pages whose scripts
// and styles were missing.

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function buildFixture(preset: string, outputDir?: string): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-host-layout-"));
  roots.push(root);
  // Where `farm build` has Vite write the bundles, outside any folder a host publishes.
  const vite = path.join(root, ".nitro", "vite", "dist");
  const write = (file: string, source: string) => {
    mkdirSync(path.dirname(path.join(vite, file)), { recursive: true });
    writeFileSync(path.join(vite, file), source);
  };
  write("rsc/index.js", "export default { fetch: () => new Response('page') };");
  write("ssr/index.js", "export function renderHTML() {}");
  write("client/assets/app.js", "console.log('client')");
  writeFileSync(path.join(root, "package.json"), '{"type":"module","private":true}');
  await buildRscNitro({
    root,
    rendererPath: path.join(vite, "rsc/index.js"),
    ssrPath: path.join(vite, "ssr/index.js"),
    publicDir: path.join(vite, "client"),
    assetsDir: "assets",
    preset,
    ...(outputDir ? { outputDir: path.join(root, outputDir) } : {}),
  });
  return root;
}

describe("the folders an RSC build writes for a host", () => {
  it.each([
    {
      preset: "netlify",
      outputDir: ".netlify/functions-internal",
      server: ".netlify/functions-internal/server/server.mjs",
      statics: "dist",
    },
    {
      preset: "aws-amplify",
      outputDir: ".amplify-hosting",
      server: ".amplify-hosting/compute/default/server.js",
      statics: ".amplify-hosting/static",
    },
    {
      preset: "zeabur",
      outputDir: ".zeabur/output",
      server: ".zeabur/output/functions/__nitro.func/index.mjs",
      statics: ".zeabur/output/static",
    },
    {
      preset: "azure-swa",
      outputDir: ".farm/.output",
      server: ".farm/.output/server/functions/function.json",
      statics: ".farm/.output/public",
    },
    {
      preset: "node-server",
      outputDir: ".farm/.output",
      server: ".farm/.output/server/index.mjs",
      statics: ".farm/.output/public",
    },
  ])(
    "$preset",
    async ({ preset, outputDir, server, statics }) => {
      const root = await buildFixture(preset, outputDir);
      expect(existsSync(path.join(root, server)), server).toBe(true);
      expect(existsSync(path.join(root, statics, "assets/app.js")), statics).toBe(true);
      // The server bundles go with the server, never with the files a host publishes.
      const functionDir = path.dirname(path.join(root, server));
      expect(existsSync(path.join(functionDir, "dist/rsc/index.js"))).toBe(true);
      for (const bundle of ["rsc", "ssr", "server"]) {
        expect(existsSync(path.join(root, statics, bundle)), bundle).toBe(false);
      }
    },
    60_000,
  );

  it("are server/ and public/ when a hand-written build names no output directory", async () => {
    const root = await buildFixture("vercel");
    expect(existsSync(path.join(root, ".output/server/index.mjs"))).toBe(true);
    expect(existsSync(path.join(root, ".output/public/assets/app.js"))).toBe(true);
  }, 60_000);
});
