// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { readFarmClientModulePreloads } from "../nitro/client-module-preloads";
import { startProductionServer } from "./production-server";

/**
 * Automatic chunking gave each set of pages that share a module a chunk of its own, so an app whose
 * pages share small components in different combinations made each page load several tiny script
 * files, one request each.
 */

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PAGES = { a: ["ab", "ac"], b: ["ab", "bc"], c: ["ac", "bc"] } as const;
const MARKER = "FARM_SHARED_MODULE";

async function createFixture(config = ""): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-client-chunks-"));
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // Junctions need no Windows privilege; the type is ignored on POSIX.
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  const write = async (file: string, contents: string) => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), contents.trim() + "\n");
  };
  await write("package.json", JSON.stringify({ private: true, type: "module" }));
  await write("src/app/globals.css", "");
  await write("farm.config.ts", `export default { images: { provider: "none" }${config} };`);
  await write(
    "src/app/layout.tsx",
    `export default function Layout({ children }) { return <div>{children}</div>; }`,
  );
  // Each shared module is used by a different pair of pages.
  for (const shared of ["ab", "ac", "bc"]) {
    await write(
      `src/lib/${shared}.ts`,
      `export const ${shared} = "${MARKER}_${shared}" + Math.random();`,
    );
  }
  for (const [page, shared] of Object.entries(PAGES)) {
    await write(
      `src/app/${page}/counter.tsx`,
      `
"use client";
import { useState } from "react";
${shared.map((name) => `import { ${name} } from "../../lib/${name}";`).join("\n")}

export function Counter() {
  const [count, setCount] = useState(0);
  return <button data-value={${shared.join(" + ")}} onClick={() => setCount(count + 1)}>{count}</button>;
}
`,
    );
    await write(
      `src/app/${page}/page.tsx`,
      `
import { Counter } from "./counter";

export default function Page() {
  return <main>${page}<Counter /></main>;
}
`,
    );
  }
  return root;
}

/** Builds the fixture and returns each page's preloaded client files and the public files. */
async function buildPages(config?: string) {
  const root = await createFixture(config);
  try {
    const userConfig = await loadConfig(root, undefined, "production");
    const resolved = await resolveConfig({ ...userConfig, root }, "production");
    await build(resolved, { root, preset: "node-server" });
    const publicDir = path.join(root, ".farm", ".output", "public");
    const manifest = (await readFarmClientModulePreloads(path.join(root, ".farm")))!;
    const pages: Record<string, string[]> = {};
    for (const page of Object.keys(PAGES)) {
      pages[page] = manifest.modules[`/src/app/${page}/page.tsx`]!.map(
        (index) => manifest.files[index]!,
      );
    }
    const files = (await fs.readdir(publicDir, { recursive: true }))
      .map((file) => String(file).replace(/\\/g, "/"))
      .filter((file) => file.endsWith(".js"));
    const sharedFiles: string[] = [];
    for (const file of files) {
      const code = await fs.readFile(path.join(publicDir, file), "utf8");
      if (code.includes(MARKER)) sharedFiles.push(file);
    }
    for (const file of manifest.files) expect(files).toContain(file);
    const entryCode = (manifest.entryCode ?? []).map((index) => manifest.files[index]!);
    // The page's modulepreload links, and whether each loads at low priority.
    const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    let preloads: { file: string; low: boolean }[];
    try {
      const html = await (await fetch(`${production.origin}/a`)).text();
      preloads = [
        ...html.matchAll(/<link rel="modulepreload" href="\/([^"]+)"( fetchpriority="low")?>/g),
      ].map(([, file, low]) => ({ file: file!, low: Boolean(low) }));
    } finally {
      await production.stop();
    }
    const clientManifest = await fs.readFile(
      path.join(publicDir, "farm-client-manifest.json"),
      "utf8",
    );
    return { pages, sharedFiles, entryCode, preloads, clientManifest };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

describe("production client chunks", () => {
  it("preloads one shared file for three islands that start together", async () => {
    const counters = Object.keys(PAGES).map((name) => `src/app/${name}/counter.tsx`);
    const root = await createFixture(`, serverComponents: {mode:"islands"},
      experimental:{clientChunkGroups: [${JSON.stringify(counters)}]},
      vite:{build:{rolldownOptions:{output:{codeSplitting:true}}}}`);
    try {
      await fs.writeFile(path.join(root, "src/lib/package.json"), '{"sideEffects":false}');
      for (const pair of ["ab", "ac", "bc"]) {
        await fs.writeFile(
          path.join(root, "src/lib", pair + ".ts"),
          `export const ${pair} = ["${MARKER}_${pair}"].join("");`,
        );
      }
      // All three islands appear on every page. Each pair shares a different data module.
      for (const page of Object.keys(PAGES)) {
        await fs.writeFile(
          path.join(root, "src/app", page, "page.tsx"),
          `
          import { Counter as A } from "../a/counter";
          import { Counter as B } from "../b/counter";
          import { Counter as C } from "../c/counter";
          export default function Page() { return <main><A/><B/><C/></main>; }
        `,
        );
      }
      const userConfig = await loadConfig(root, undefined, "production");
      const resolved = await resolveConfig({ ...userConfig, root }, "production");
      await build(resolved, { root, preset: "node-server" });
      const output = path.join(root, ".farm", ".output");
      const manifest = (await readFarmClientModulePreloads(path.join(root, ".farm")))!;
      const shared = manifest.files.filter((file) => file.includes("farm-shared-"));
      expect(shared).toHaveLength(1);
      const code = await fs.readFile(path.join(output, "public", shared[0]!), "utf8");
      for (const pair of ["ab", "ac", "bc"]) expect(code).toContain(`${MARKER}_${pair}`);
      const server = await startProductionServer(path.join(output, "server"));
      try {
        const response = await fetch(`${server.origin}/a`);
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html.split(`rel="modulepreload" href="/${shared[0]}"`)).toHaveLength(2);
      } finally {
        await server.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("loads each page's small shared modules with its own chunk", async () => {
    const { pages, sharedFiles } = await buildPages();

    // One file per page beyond what every page loads, holding its copies of the shared modules.
    for (const [page, files] of Object.entries(pages)) {
      expect(files, page).toHaveLength(1);
    }
    expect(sharedFiles.sort()).toEqual(Object.values(pages).flat().sort());
  }, 120_000);

  it("preloads the runtime an entry imports at the entry's priority", async () => {
    const { pages, entryCode, preloads } = await buildPages();

    // Strict execution order, which copying chunks turns on, puts Rolldown's runtime in a chunk the
    // entry imports. The entry's own code is copied into it, so the runtime is all the entry runs
    // first; it loads at the entry script's priority, and the page's own chunk stays low.
    expect(entryCode).toEqual([expect.stringMatching(/^chunks\/rolldown-runtime-h[0-9a-f]+\.js$/)]);
    expect(preloads.filter((preload) => !preload.low).map((preload) => preload.file)).toEqual(
      entryCode,
    );
    expect(preloads).toContainEqual({ file: pages.a![0], low: true });
  }, 120_000);

  it("preloads the code a stub entry runs at the entry's priority", async () => {
    // A copy limit under the size of the entry's code leaves the entry a stub.
    const { pages, entryCode, preloads } = await buildPages(
      `, vite: { build: { rolldownOptions: { output: { strictExecutionOrder: true, codeSplitting: { experimentalInlineCommonChunks: { maxSize: 1024 } } } } } }`,
    );

    // The stub runs the chunk holding the entry's code, beside Rolldown's runtime. Both load at the
    // entry script's priority, and the page's own chunk stays low.
    expect(entryCode).toEqual([
      expect.stringMatching(/^chunks\/farm-client-entry-h[0-9a-f]+\.js$/),
      expect.stringMatching(/^chunks\/rolldown-runtime-h[0-9a-f]+\.js$/),
    ]);
    expect(preloads.filter((preload) => !preload.low).map((preload) => preload.file)).toEqual(
      entryCode,
    );
    expect(preloads).toContainEqual({ file: pages.a![0], low: true });
  }, 120_000);

  it("keeps the client build's manifests when the SSR build writes its own", async () => {
    const root = await createFixture(`, vite: { build: { manifest: true } }`);
    try {
      const userConfig = await loadConfig(root, undefined, "production");
      const resolved = await resolveConfig({ ...userConfig, root }, "production");
      await build(resolved, { root, preset: "node-server" });
      const clientDir = path.join(root, ".farm", "client");
      const readManifest = (file: string) => fs.readFile(path.join(clientDir, file), "utf8");

      // Every script the client build wrote is in its Vite manifest, which names no server entry.
      const viteManifest = JSON.parse(await readManifest(".vite/manifest.json")) as Record<
        string,
        { file?: string }
      >;
      const listed = new Set(Object.values(viteManifest).map((entry) => entry.file));
      const scripts = (await fs.readdir(clientDir, { recursive: true }))
        .map((file) => String(file).replace(/\\/g, "/"))
        .filter((file) => /^(?:chunks\/)?[^/]+-h[0-9a-f]+\.js$/.test(file));
      expect(scripts.length).toBeGreaterThan(0);
      expect(scripts.filter((file) => !listed.has(file))).toEqual([]);
      expect(Object.keys(viteManifest).join("\n")).not.toContain("farm-ssr-entry");

      const file = "farm-client-manifest.json";
      const client = await readManifest(file);
      const chunks = Object.keys(JSON.parse(client));
      expect(chunks.join("\n")).not.toContain("farm-ssr-entry");
      expect(chunks).toEqual(expect.arrayContaining(scripts));

      // Removing indentation here would take the manifest below Nitro's 1 KiB gzip cutoff.
      const published = path.join(root, ".farm", ".output", "public", file);
      expect(await fs.readFile(published, "utf8")).toBe(client);
      expect(gunzipSync(await fs.readFile(published + ".gz")).toString()).toBe(client);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps the bundler's chunks for an app that sets codeSplitting", async () => {
    const { pages, clientManifest } = await buildPages(
      `, vite: { build: { rolldownOptions: { output: { codeSplitting: true } } } }`,
    );

    // With split chunks the manifest stays large enough for compression without indentation.
    expect(clientManifest).toBe(JSON.stringify(JSON.parse(clientManifest)));

    // The page's chunk, a chunk for each of its two shared modules, and the JSX runtime the
    // pages share.
    for (const [page, files] of Object.entries(pages)) {
      const shared = files.filter((file) => /^chunks\/(?:ab|ac|bc)-h[0-9a-f]+\.js$/.test(file));
      expect(shared, page).toHaveLength(2);
      expect(files, page).toHaveLength(4);
    }
  }, 120_000);
});
