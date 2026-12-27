// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config";
import { buildFarmRsc } from "../rsc-pipeline";

// A production build on the RSC pipeline for Cloudflare Pages, run in workerd (Miniflare) with the
// compatibility date and flags the build wrote, as `wrangler pages deploy` runs it.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const exampleModules = path.resolve(packageRoot, "../../examples/server-components/node_modules");
const roots = new Set<string>();
const disposers = new Set<() => Promise<void>>();

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dispose of disposers) await dispose();
  disposers.clear();
  await Promise.all(
    [...roots].map((root) => fs.rm(root, { recursive: true, force: true, maxRetries: 10 })),
  );
  roots.clear();
});

const FILES: Record<string, string> = {
  "package.json": '{"name":"worker-app","version":"1.0.0","type":"module","private":true}',
  "farm.config.ts": `export default {
  deploymentId: "fixed",
  experimental: { serverComponents: { mode: "rsc" } },
};`,
  "src/app/layout.tsx": `export default function Layout({ children }) {
  return <html><body>{children}</body></html>;
}`,
  "src/app/page.tsx": `import { Counter } from "./counter";
import { ReactBuild } from "./react-build";
export const dynamic = "force-dynamic";
export default function Page() {
  return <main>home <Counter /><ReactBuild /></main>;
}`,
  // React's development build exports captureOwnerStack; its production build for SSR doesn't.
  "src/app/react-build.tsx": `"use client";
import * as React from "react";
export function ReactBuild() {
  const build = typeof React.captureOwnerStack === "function" ? "development" : "production";
  return <p>{"react " + build}</p>;
}`,
  "src/app/counter.tsx": `"use client";
import { useState } from "react";
export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>count {count}</button>;
}`,
  // Workers had none of these modules in full at the compatibility date the build writes: importing
  // a missing one stopped the worker, and node:process had no cwd(), which react-markdown calls.
  "src/app/node/page.tsx": `import { existsSync } from "node:fs";
import http from "node:http";
import process from "node:process";
import { Client } from "legacy-client";
export const dynamic = "force-dynamic";
export default function Page() {
  return <main>{"cwd " + process.cwd() + ", missing file " + existsSync("/missing") +
    ", http " + typeof http.request + ", client " + typeof new Client().on}</main>;
}`,
  // CommonJS, as ws is: its `require` runs in the worker, which can only import node:process.
  "node_modules/legacy-client/package.json": '{"name":"legacy-client","version":"1.0.0"}',
  "node_modules/legacy-client/index.js": `const EventEmitter = require("events");
const { nextTick } = require("process");
exports.Client = class Client extends EventEmitter { ready = nextTick(() => {}); };`,
  "src/app/api/secret/route.ts": `export function GET() {
  return Response.json({ secret: process.env.FARM_TEST_SECRET ?? null });
}`,
};

async function link(root: string, name: string, target: string) {
  const destination = path.join(root, "node_modules", ...name.split("/"));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.symlink(await fs.realpath(target), destination, "junction");
}

async function createApp(files: Record<string, string> = FILES): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-rsc-cloudflare-"));
  roots.add(root);
  await link(root, "@farm.js/core", packageRoot);
  for (const name of [
    "@farm.js/plugin",
    "@vitejs/plugin-rsc",
    "react-server-dom-webpack",
    "react",
    "react-dom",
    "vite",
  ]) {
    await link(root, name, path.join(exampleModules, ...name.split("/")));
  }
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  return root;
}

const OUTPUT = path.join(".farm", ".output");

async function buildApp(root: string, preset = "cloudflare-pages") {
  // As `farm build` runs it: vitest sets NODE_ENV to "test", which builds React's development JSX.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const userConfig = await loadConfig(root, undefined, "production");
    await buildFarmRsc(userConfig as Record<string, unknown>, {
      root,
      preset,
      outputDir: OUTPUT,
    });
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
}

/** Runs the Pages output's worker in workerd, configured from the Wrangler config the build wrote. */
async function startWorker(root: string) {
  const { Miniflare } = await import("miniflare");
  const output = path.join(root, OUTPUT);
  const workerDirectory = path.join(output, "_worker.js");
  const wrangler = JSON.parse(
    await fs.readFile(path.join(workerDirectory, "wrangler.json"), "utf8"),
  );
  const worker = new Miniflare({
    compatibilityDate: wrangler.compatibility_date,
    compatibilityFlags: wrangler.compatibility_flags,
    modules: true,
    modulesRoot: workerDirectory,
    scriptPath: path.join(workerDirectory, "index.js"),
    // Pages loads every .js and .mjs file in `_worker.js/` as an ES module.
    modulesRules: [{ type: "ESModule", include: ["**/*.js", "**/*.mjs"] }],
    // Stands in for wrangler's NODE_ENV, which picks React's build when it is left to the runtime:
    // `wrangler pages dev` sets "development", and so does a deploy from a shell that sets it.
    bindings: { FARM_TEST_SECRET: "from the worker env", NODE_ENV: "development" },
    assets: { directory: output, routerConfig: { has_user_worker: true } },
  });
  disposers.add(() => worker.dispose());
  await worker.ready;
  return (pathname: string) =>
    worker.dispatchFetch(`http://localhost${pathname}`, {
      headers: { "accept-encoding": "identity" },
    });
}

describe("an RSC build for Cloudflare Pages", () => {
  it("runs in workerd: it server-renders pages with React's production build and reads the worker's env", async () => {
    const root = await createApp();
    await buildApp(root);

    // Workers have no node_modules: the bundles include their packages.
    await expect(
      fs.access(path.join(root, OUTPUT, "_worker.js", "node_modules")),
    ).rejects.toThrow();

    const fetchWorker = await startWorker(root);
    const page = await fetchWorker("/");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("home");
    // React separates adjacent text with a comment.
    expect(html).toContain("<button>count <!-- -->0</button>");
    expect(html).toContain("<p>react production</p>");

    const node = await fetchWorker("/node");
    expect(await node.text()).toMatch(
      /cwd \/[^,]*, missing file false, http function, client function/,
    );
    expect(node.status).toBe(200);

    const secret = await fetchWorker("/api/secret");
    expect(secret.status).toBe(200);
    expect(await secret.json()).toEqual({ secret: "from the worker env" });
  }, 300_000);

  // The browser posts an action to its page's URL, and Cloudflare refuses a POST to a page it
  // answers from its file.
  it("sends a prerendered page to the worker when the page can post a server action", async () => {
    const page = (body: string, imports = "") =>
      `${imports}\nexport const dynamic = "force-static";
export default function Page() { return <main>${body}</main>; }`;
    const root = await createApp({
      ...FILES,
      "farm.config.ts": FILES["farm.config.ts"]!.replace(
        "experimental: {",
        "experimental: { serverActions: true,",
      ),
      "src/actions.ts": '"use server";\nexport async function save() { return "saved"; }',
      "src/save.tsx": `"use client";
import { save } from "./actions";
export function Save() { return <button onClick={() => save()}>Save</button>; }`,
      "src/run.tsx": `"use client";
export function Run({ action }) { return <button onClick={() => action()}>Run</button>; }`,
      "src/app/counter/page.tsx": page("<Counter />", 'import { Counter } from "../counter";'),
      "src/app/call/page.tsx": page("<Save />", 'import { Save } from "../../save";'),
      "src/app/prop/page.tsx": page(
        "<Run action={save} />",
        'import { Run } from "../../run";\nimport { save } from "../../actions";',
      ),
      "src/app/form/page.tsx": page(
        "<form action={save}><button>Save</button></form>",
        'import { save } from "../../actions";',
      ),
    });
    await buildApp(root);

    const pages = ["/counter", "/call", "/prop", "/form"];
    const { exclude } = JSON.parse(
      await fs.readFile(path.join(root, OUTPUT, "_routes.json"), "utf8"),
    );
    for (const pathname of pages) await fs.access(path.join(root, OUTPUT, `${pathname}.html`));
    expect(pages.filter((pathname) => exclude.includes(pathname))).toEqual(["/counter"]);
    // A payload is only read, so Cloudflare still sends it.
    expect(exclude).toEqual(expect.arrayContaining(pages.map((pathname) => `${pathname}.rsc`)));

    // Workers has no such file: its Wrangler config names the pages that skip their files.
    await buildApp(root, "cloudflare-module");
    const { assets } = JSON.parse(
      await fs.readFile(path.join(root, OUTPUT, "server", "wrangler.json"), "utf8"),
    );
    expect([...assets.run_worker_first].sort()).toEqual(["/call", "/form", "/prop"]);
  }, 300_000);

  // pg requires pg-pool, and json-bigint requires bignumber.js: both have a build for each.
  it("give a package that requires another one its CommonJS build", async () => {
    const root = await createApp({
      ...FILES,
      "node_modules/dual/package.json": `{"name":"dual","version":"1.0.0",
        "exports":{"import":"./index.mjs","require":"./index.cjs"}}`,
      "node_modules/dual/index.mjs":
        'export default class Dual { build = "dual as an ES module"; }',
      "node_modules/dual/index.cjs": 'module.exports = class Dual { build = "dual as CommonJS"; };',
      "node_modules/legacy/package.json": '{"name":"legacy","version":"1.0.0"}',
      "node_modules/legacy/index.js":
        'const Dual = require("dual");\nexports.build = () => new Dual().build;',
      "src/app/page.tsx": `import { build } from "legacy";
import { Client } from "./client";
export const dynamic = "force-dynamic";
export default function Page() { return <main><p>{"server: " + build()}</p><Client /></main>; }`,
      "src/app/client.tsx": `"use client";
import { build } from "legacy";
export function Client() { return <p>{"client: " + build()}</p>; }`,
    });
    await buildApp(root);

    const html = await (await (await startWorker(root))("/")).text();
    expect(html).toContain("<p>server: dual as CommonJS</p>");
    expect(html).toContain("<p>client: dual as CommonJS</p>");

    const output = path.join(root, OUTPUT);
    const scripts = (await fs.readdir(output, { recursive: true })).filter(
      (file) => file.endsWith(".js") && !file.startsWith("_worker.js"),
    );
    const browser = await Promise.all(
      scripts.map((file) => fs.readFile(path.join(output, file), "utf8")),
    );
    expect(browser.join("\n")).toContain("dual as CommonJS");
    expect(browser.join("\n")).not.toContain("dual as an ES module");
  }, 240_000);

  // postgres connects with cloudflare:sockets. Node.js, which prerenders the pages, has no such module.
  it("imports the modules only a Worker has, and still prerenders the static pages", async () => {
    const root = await createApp({
      "package.json": FILES["package.json"],
      "farm.config.ts": FILES["farm.config.ts"],
      "src/app/layout.tsx": FILES["src/app/layout.tsx"],
      "node_modules/driver/package.json": `{"name":"driver","version":"1.0.0","type":"module",
        "exports":{"workerd":"./worker.js","default":"./node.js"}}`,
      "node_modules/driver/worker.js": `import { connect } from "cloudflare:sockets";
export const open = () => typeof connect({ hostname: "127.0.0.1", port: 1 }).startTls;`,
      "node_modules/driver/node.js": 'export const open = () => "the build for Node.js";',
      "src/app/api/open/route.ts": `import { env } from "cloudflare:workers";
import { open } from "driver";
export function GET() { return Response.json({ startTls: open(), env: env.FARM_TEST_SECRET }); }`,
      "src/app/page.tsx": `import { RpcTarget } from "cloudflare:workers";
class Target extends RpcTarget {}
export const dynamic = "force-static";
export default function Page() { return <main>{"home " + Target.name}</main>; }`,
    });
    await buildApp(root);

    expect(await fs.readFile(path.join(root, OUTPUT, "index.html"), "utf8")).toContain("home");
    const response = await (await startWorker(root))("/api/open");
    expect(await response.json()).toEqual({ startTls: "function", env: "from the worker env" });
  }, 240_000);

  it("writes the Wrangler config of the environment that CLOUDFLARE_ENV names", async () => {
    const root = await createApp({
      "package.json": FILES["package.json"],
      "farm.config.ts": FILES["farm.config.ts"],
      "src/app/layout.tsx": FILES["src/app/layout.tsx"],
      "src/app/page.tsx": "export default function Page() { return <main>home</main>; }",
      "wrangler.jsonc": `{ "name": "shop", "env": { "staging": { "vars": { "MODE": "staging" } } } }`,
    });
    vi.stubEnv("CLOUDFLARE_ENV", "staging");
    await buildApp(root, "cloudflare-module");

    const file = path.join(root, OUTPUT, "server", "wrangler.json");
    const wrangler = JSON.parse(await fs.readFile(file, "utf8"));
    expect(wrangler).toMatchObject({ name: "shop-staging", vars: { MODE: "staging" } });
    expect(wrangler).not.toHaveProperty("env");
  }, 240_000);
});
