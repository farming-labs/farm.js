// @vitest-environment node

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import {
  FARM_NODE_ADAPTER_DIR,
  findFarmNodeAdapter,
  hasOwnNitroConfiguration,
} from "../nitro/node-adapter";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporary: string[] = [];

function createTemporaryDir(parent = os.tmpdir()): string {
  const dir = mkdtempSync(path.join(parent, ".tmp-node-adapter-"));
  temporary.push(dir);
  return dir;
}

async function writeFiles(root: string, files: Record<string, string | Uint8Array>) {
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, contents);
  }
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the shipped Node adapter", () => {
  it("leaves an app with its own Nitro configuration to Nitro", async () => {
    for (const file of ["nitro.config.ts", ".config/nitro.json", ".nitrorc"]) {
      const root = createTemporaryDir();
      expect(hasOwnNitroConfiguration(root, {})).toBe(false);
      await writeFiles(root, { [file]: "" });
      expect(hasOwnNitroConfiguration(root, {}), file).toBe(true);
    }
    const root = createTemporaryDir();
    for (const name of ["NITRO_APP_BASE_URL", "SERVER_PRESET", "COMPATIBILITY_DATE"]) {
      expect(hasOwnNitroConfiguration(root, { [name]: "x" }), name).toBe(true);
    }
  });

  it("is used only with exactly the package files that are bundled in it", async () => {
    const digest = (version: string, file: string, contents: string) =>
      createHash("sha256")
        .update(JSON.stringify([version, "./x.mjs", undefined, undefined, undefined]))
        .update(`\0${file}\0`)
        .update(contents)
        .digest("hex");
    const manifestOf = (name: string, version: string) =>
      JSON.stringify({ name, version, exports: "./x.mjs" });
    const installed = {
      "node_modules/nitro/package.json": manifestOf("nitro", "3.0.0"),
      "node_modules/nitro/x.mjs": "nitro",
      "node_modules/h3/package.json": manifestOf("h3", "2.0.8"),
      "node_modules/h3/x.mjs": "h3",
      "node_modules/h3/node_modules/srvx/package.json": manifestOf("srvx", "1.0.8"),
      "node_modules/h3/node_modules/srvx/x.mjs": "srvx for h3",
      "node_modules/srvx/package.json": manifestOf("srvx", "1.0.11"),
      "node_modules/srvx/x.mjs": "srvx",
    };
    const files = ["x.mjs"];
    const packages = [
      { name: "nitro", files, digest: digest("3.0.0", "x.mjs", "nitro"), dependencies: [1, 3] },
      { name: "h3", files, digest: digest("2.0.8", "x.mjs", "h3"), dependencies: [2] },
      { name: "srvx", files, digest: digest("1.0.8", "x.mjs", "srvx for h3"), dependencies: [] },
      { name: "srvx", files, digest: digest("1.0.11", "x.mjs", "srvx"), dependencies: [] },
    ];
    const find = async (changed: Record<string, string> = {}, signature = "known", pruned = "") => {
      const root = createTemporaryDir();
      await writeFiles(root, {
        ...installed,
        ...changed,
        [`core/dist/${FARM_NODE_ADAPTER_DIR}/manifest.json`]: JSON.stringify({
          adapters: { known: { files: ["index.mjs"], packages } },
        }),
        [`core/dist/${FARM_NODE_ADAPTER_DIR}/compiler.mjs`]: "",
        [`core/dist/${FARM_NODE_ADAPTER_DIR}/known/index.mjs`]: "",
      });
      const coreRoot = path.join(root, "core");
      if (pruned) await fs.rm(path.join(coreRoot, `dist/${FARM_NODE_ADAPTER_DIR}`, pruned));
      const nitroEntry = path.join(root, "node_modules/nitro/x.mjs");
      const found = findFarmNodeAdapter({ coreRoot, signature, nitroEntry });
      return found?.sources.map((file) => path.relative(root, file).split(path.sep).join("/"));
    };

    // The build cache watches these, so that a later change to one builds the app again.
    expect((await find())?.sort()).toEqual([
      "node_modules/h3/node_modules/srvx/x.mjs",
      "node_modules/h3/x.mjs",
      "node_modules/nitro/x.mjs",
      "node_modules/srvx/x.mjs",
    ]);
    expect(await find({}, "unknown")).toBeUndefined();
    // A tool that prunes node_modules must not fail the build.
    expect(await find({}, "known", "known/index.mjs")).toBeUndefined();
    // A fix in any of them, nested copies included, has to reach the app's server: by another
    // version, and by a patch that keeps the version.
    for (const name of ["nitro", "h3", "srvx", "h3/node_modules/srvx"]) {
      const newer = manifestOf(path.posix.basename(name), "9.9.9");
      expect(await find({ [`node_modules/${name}/package.json`]: newer }), name).toBeUndefined();
      expect(await find({ [`node_modules/${name}/x.mjs`]: "patched" }), name).toBeUndefined();
    }
  });

  // Installing @farm.js/core has to install what it bundled, or every app is left to Nitro. An
  // exact dependency does that with npm, pnpm and Bun, also after a newer version is published.
  it("bundles the package versions that core installs", () => {
    const read = (file: string) => JSON.parse(readFileSync(path.join(packageRoot, file), "utf8"));
    const { dependencies } = read("package.json");
    const { adapters } = read(`dist/${FARM_NODE_ADAPTER_DIR}/manifest.json`);
    expect(Object.keys(adapters)).toHaveLength(3);
    for (const { packages } of Object.values<any>(adapters)) {
      for (const { name, version } of packages)
        expect([name, dependencies[name]]).toEqual([name, version]);
    }
  });

  // A build copies sharp from the app, and on Windows fails if the adapter already has a copy.
  it("ships no package that a build copies from the app", () => {
    const manifest = path.join(packageRoot, `dist/${FARM_NODE_ADAPTER_DIR}/manifest.json`);
    const { adapters } = JSON.parse(readFileSync(manifest, "utf8"));
    const files = Object.values<any>(adapters).flatMap((adapter) => adapter.files);
    expect(files).toContain("index.mjs");
    expect(files.filter((file) => file.includes("node_modules"))).toEqual([]);
  });

  // The guard against drift: whatever Nitro's own build of this app answers, the adapter answers.
  it("answers as the server that Nitro bundles", async () => {
    const root = createTemporaryDir(packageRoot);
    await fs.mkdir(path.join(root, "node_modules/@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules/@farm.js/core"), "junction");
    await writeFiles(root, {
      "package.json": '{ "private": true, "type": "module" }',
      "farm.config.ts": 'export default { srcDir: "src", deploymentId: "fixed" };',
      "src/app/globals.css": "body { color: green; }",
      "src/app/page.tsx": "export default function Home() { return <main>home</main>; }",
      "src/app/api/echo/route.ts":
        "export const POST = async (request: Request) => new Response(await request.text());",
      "public/big.txt": "farm ".repeat(1000),
      "public/clip.mp4": Uint8Array.from({ length: 4096 }, (_, index) => index % 251),
      "public/docs/index.html": "<h1>docs</h1>",
      "public/empty.css": "",
      "public/noext": "x",
      "public/with space.svg": "<svg/>",
      "public/ünï.json": "{}",
      "public/.well-known/thing.json": "{}",
      "public/assets/plain.txt": "x",
    });

    const answers = async (nitro: boolean) => {
      if (nitro) process.env.NITRO_BUILT_BY_NITRO = "1";
      try {
        const userConfig = await loadConfig(root, undefined, "production");
        const config = await resolveConfig({ ...userConfig, root }, "production");
        await build(config, { root, preset: "node-server" });
      } finally {
        delete process.env.NITRO_BUILT_BY_NITRO;
      }
      const output = path.join(root, ".farm/.output");
      const usesAdapter = await fs.stat(path.join(output, "server/farm-node-data.mjs")).then(
        () => true,
        () => false,
      );
      const hashed = (await fs.readdir(path.join(output, "public"))).filter((file) =>
        /^farm-client-h\w+\.js$/.test(file),
      );
      const server = await startProductionServer(path.join(output, "server"));
      const results: Record<string, unknown> = {};
      try {
        const paths = [
          "/",
          "/missing",
          "/assets/missing.js",
          "/assets/plain.txt",
          "/big.txt",
          "/clip.mp4",
          "/docs",
          "/docs/",
          "/empty.css",
          "/noext",
          "/with%20space.svg",
          "/%C3%BCn%C3%AF.json",
          "/.well-known/thing.json",
          "/api/echo",
          `/${hashed[0]}`,
        ];
        const requests: Record<string, RequestInit> = {
          get: {},
          head: { method: "HEAD" },
          post: { method: "POST", body: "hello" },
          gzip: { headers: { "accept-encoding": "gzip" } },
          brotli: { headers: { "accept-encoding": "br, gzip;q=0.5" } },
          range: { headers: { range: "bytes=1-3" } },
          unsatisfiable: { headers: { range: "bytes=99999-" } },
          cached: { headers: { "if-none-match": "*" } },
          changed: { headers: { "if-match": '"other"' } },
        };
        for (const pathname of paths) {
          for (const [name, init] of Object.entries(requests)) {
            const response = await fetch(server.origin + pathname, init);
            const headers = Object.fromEntries(response.headers);
            delete headers.date;
            delete headers["last-modified"];
            const body = Buffer.from(await response.arrayBuffer()).toString("latin1");
            results[`${name} ${pathname}`] = { status: response.status, headers, body };
          }
        }
      } finally {
        await server.stop();
      }
      return { usesAdapter, results };
    };

    const fromNitro = await answers(true);
    const fromAdapter = await answers(false);
    expect([fromNitro.usesAdapter, fromAdapter.usesAdapter]).toEqual([false, true]);
    expect(fromAdapter.results).toEqual(fromNitro.results);
  }, 120_000);
});
