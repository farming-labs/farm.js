// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import {
  createFarmActionCallersPlugin,
  createFarmActionPageTest,
  findFarmActionCallers,
  readFarmActionCallers,
} from "../nitro/action-pages";
import { addFarmWorkerFirstRules, fitFarmCloudflareOutput } from "../nitro/cloudflare-pages";

/**
 * The browser posts a server action to the URL of its page. Cloudflare Pages answers a page that
 * `_routes.json` excludes from its file, and Workers every page that has one, and a file refuses a
 * POST (405). Every action called from a prerendered page failed there.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function createDir(parent: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(parent, ".tmp-cloudflare-actions-"));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  return root;
}

/** A client build's module graph: each module's static and dynamic imports. */
function createGraph(imports: Record<string, { static?: string[]; dynamic?: string[] }>) {
  const importersOf = (id: string, kind: "static" | "dynamic") =>
    Object.keys(imports).filter((importer) => imports[importer]![kind]?.includes(id));
  return {
    getModuleIds: () => Object.keys(imports),
    getModuleInfo: (id: string) => ({
      importers: importersOf(id, "static"),
      dynamicImporters: importersOf(id, "dynamic"),
      meta: id.endsWith("/actions.ts") ? { farmServerActions: true } : {},
    }),
  };
}

describe("the modules that can call a server action", () => {
  const loaderOf = (importer: string, dynamic: boolean) =>
    importer === "/entry.ts" ? (dynamic ? ("page" as const) : ("entry" as const)) : undefined;

  it("are found through static and dynamic imports, up to what the entry loads by name", () => {
    const graph = createGraph({
      "/entry.ts": { dynamic: ["/form.tsx", "/lazy.tsx", "/plain.tsx"] },
      "/form.tsx": { static: ["/button.tsx"] },
      // Modules that import each other end the walk too.
      "/button.tsx": { static: ["/actions.ts", "/form.tsx"] },
      "/lazy.tsx": { dynamic: ["/dialog.tsx"] },
      "/dialog.tsx": { static: ["/actions.ts"] },
      "/plain.tsx": {},
      "/actions.ts": {},
    });
    const { modules, everyPage } = findFarmActionCallers(graph, ["/actions.ts"], loaderOf);
    expect([...modules].sort()).toEqual(["/form.tsx", "/lazy.tsx"]);
    expect(everyPage).toBe(false);
  });

  it("are on every page when an entry reaches the action itself", () => {
    const actions = ["/actions.ts"];
    const known = createGraph({ "/entry.ts": { static: actions }, "/actions.ts": {} });
    expect(findFarmActionCallers(known, actions, loaderOf).everyPage).toBe(true);
    const other = createGraph({ "/other-entry.ts": { static: actions }, "/actions.ts": {} });
    expect(findFarmActionCallers(other, actions, loaderOf).everyPage).toBe(true);
  });

  it("count for every page when a page can show modules its HTML does not name", async () => {
    const root = await createDir(os.tmpdir());
    const buildDir = path.join(root, ".farm");
    const entryDir = path.join(buildDir, "tmp", "entry");
    // The bundler names modules with forward slashes, on Windows too.
    const moduleId = (dir: string, file: string) => path.join(dir, file).replace(/\\/g, "/");
    const island = moduleId(root, "src/island.tsx");
    const actions = moduleId(root, "src/actions.ts");
    const graph = createGraph({
      [moduleId(entryDir, "entry.tsx")]: { dynamic: [island] },
      [island]: { static: [actions] },
      [actions]: {},
    });
    const record = async (unnamedModules: boolean) => {
      await createFarmActionCallersPlugin({
        root,
        buildDir,
        entryDir,
        unnamedModules,
      }).generateBundle.call(graph, undefined, {
        "chunks/island-h1.js": { type: "chunk", facadeModuleId: island, moduleIds: [island] },
      });
      return readFarmActionCallers(buildDir);
    };
    const callers = await record(false);
    expect(callers?.everyPage).toBe(false);
    expect(callers?.markers).toEqual(
      expect.arrayContaining(['"/src/island.tsx"', "chunks/island-h1.js"]),
    );
    expect((await record(true))?.everyPage).toBe(true);
  });
});

describe("the pages a Worker answers ahead of their files", () => {
  it("are added to the app's own rules, without a rule that another one covers", () => {
    expect(
      addFarmWorkerFirstRules(["/api/*", "!/docs/raw/*", "/blog/a"], ["/", "/api/x", "/blog/a"]),
    ).toEqual(["/api/*", "!/docs/raw/*", "/blog/a", "/"]);
  });

  it("stay within Cloudflare's limits: 100 rules of 100 characters", () => {
    const long = `/${"a".repeat(150)}`;
    expect(addFarmWorkerFirstRules([], [long, "/b"])).toEqual([`${long.slice(0, 99)}*`, "/b"]);

    const posts = Array.from({ length: 120 }, (_, index) => `/blog/p${index}`);
    expect(addFarmWorkerFirstRules(["/blog/p1", "!/raw/*"], [...posts, "/contact"])).toEqual([
      "!/raw/*",
      "/blog/*",
      "/contact",
    ]);
    const roots = posts.map((page) => page.slice("/blog".length));
    expect(addFarmWorkerFirstRules(["/api/*", "!/raw/*"], roots)).toEqual(["!/raw/*", "/*"]);
  });

  it("leave a config alone that has no assets or runs the worker first for all of them", async () => {
    const directory = await createDir(os.tmpdir());
    const file = path.join(directory, "wrangler.json");
    for (const wrangler of [{ name: "a" }, { assets: { run_worker_first: true } }]) {
      await fs.writeFile(file, JSON.stringify(wrangler));
      await fitFarmCloudflareOutput({
        outputDir: directory,
        serverDir: directory,
        pages: ["/contact"],
        postsActions: async () => true,
        fs,
        warn: () => {},
      });
      expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(wrangler);
    }
  });
});

describe("a Cloudflare build whose prerendered pages post actions", () => {
  it("excludes a page from the worker only when it posts none", async () => {
    const outputDir = await createDir(os.tmpdir());
    const routesFile = path.join(outputDir, "_routes.json");
    const pages = ["/", "/contact", "/docs/a", "/shown-by-worker"];
    const exclude = ["/assets/*", "/docs/*", "/", "/contact"];
    await fs.writeFile(routesFile, JSON.stringify({ version: 1, include: ["/*"], exclude }));
    const asked: string[] = [];
    await fitFarmCloudflareOutput({
      outputDir,
      serverDir: outputDir,
      pages,
      postsActions: async (page) => asked.push(page) > 0 && page !== "/",
      fs,
      warn: () => {},
    });
    // An app that excludes a directory itself keeps its rule.
    expect(JSON.parse(await fs.readFile(routesFile, "utf8"))).toEqual({
      version: 1,
      include: ["/*"],
      exclude: ["/assets/*", "/docs/*", "/"],
    });
    expect(asked).toEqual(["/", "/contact", "/docs/a"]);
  });

  it.each(["cloudflare-pages", "cloudflare-module"])(
    "finds each way a page can post one (%s)",
    async (preset) => {
      const root = await createDir(packageRoot);
      await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
      await fs.symlink(
        packageRoot,
        path.join(root, "node_modules", "@farm.js", "core"),
        "junction",
      );
      const page = (body: string, imports = "") =>
        `${imports}\nexport const dynamic = "force-static";
export default function Page() { return <main>${body}</main>; }`;
      const files: Record<string, string> = {
        "package.json": '{"name":"cf-actions","type":"module","private":true}',
        "src/app/layout.tsx":
          "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
        "src/actions.ts": '"use server";\nexport async function save() { return "saved"; }',
        "src/counter.tsx": `"use client";
import { useState } from "react";
export function Counter() { const [n, set] = useState(0); return <button onClick={() => set(n + 1)}>{n}</button>; }`,
        "src/save.tsx": `"use client";
import { save } from "./actions";
export function Save() { return <button onClick={() => save()}>Save</button>; }`,
        "src/lazy-save.tsx": `"use client";
export function LazySave() { return <button onClick={async () => (await import("./save-later")).run()}>Save</button>; }`,
        "src/save-later.ts": 'import { save } from "./actions";\nexport const run = () => save();',
        "src/run.tsx": `"use client";
export function Run({ action }) { return <button onClick={() => action()}>Run</button>; }`,
        "src/app/page.tsx": page("home"),
        "src/app/counter/page.tsx": page("<Counter />", 'import { Counter } from "../../counter";'),
        "src/app/call/page.tsx": page("<Save />", 'import { Save } from "../../save";'),
        "src/app/lazy/page.tsx": page(
          "<LazySave />",
          'import { LazySave } from "../../lazy-save";',
        ),
        "src/app/prop/page.tsx": page(
          "<Run action={save} />",
          'import { Run } from "../../run";\nimport { save } from "../../actions";',
        ),
        "src/app/form/page.tsx": page(
          "<form action={save}><button>Save</button></form>",
          'import { save } from "../../actions";',
        ),
        "src/app/client/page.tsx": `"use client";
import { save } from "../../actions";
export const dynamic = "force-static";
export default function Page() { return <button onClick={() => save()}>Save</button>; }`,
        "src/app/inner/layout.tsx": `"use client";
import { save } from "../../actions";
export default function Layout({ children }) { return <div><button onClick={() => save()}>Save</button>{children}</div>; }`,
        "src/app/inner/page.tsx": page("inner"),
      };
      for (const [file, source] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await fs.writeFile(path.join(root, file), source);
      }
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          telemetry: false,
          images: { provider: "none" },
          serverComponents: { mode: "islands" },
          deploy: { preset },
        } as any,
        "production",
      );
      await build(config, { root, preset });

      const workers = preset === "cloudflare-module";
      const output = path.join(root, ".farm", ".output", workers ? "public" : "");
      const readJson = async (file: string) =>
        JSON.parse(await fs.readFile(path.join(root, ".farm", ".output", file), "utf8"));
      const pages = ["/", "/counter", "/call", "/lazy", "/prop", "/form", "/client", "/inner"];
      for (const pathname of pages) {
        await fs.access(path.join(output, pathname === "/" ? "index.html" : `${pathname}.html`));
      }
      const posting = pages.slice(2);
      if (workers) {
        const { assets } = await readJson("server/wrangler.json");
        expect(assets).toMatchObject({ binding: "ASSETS" });
        expect([...assets.run_worker_first].sort()).toEqual([...posting].sort());
      } else {
        const { exclude } = await readJson("_routes.json");
        expect(pages.filter((pathname) => !exclude.includes(pathname))).toEqual(posting);
      }

      // Without what the client build wrote, no page counts as one that posts actions.
      const test = createFarmActionPageTest({
        callers: await readFarmActionCallers(path.join(root, "missing")),
        publicDir: output,
        filesOf: () => ["call.html"],
      });
      expect(await test("/call")).toBe(false);
    },
    240_000,
  );
});
