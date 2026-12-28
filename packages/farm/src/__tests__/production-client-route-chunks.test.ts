// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { readFarmClientModulePreloads } from "../nitro/client-module-preloads";
import { startProductionServer } from "./production-server";

/**
 * In islands mode each island is an entry of its own, so automatic chunking gave each set of
 * islands that share a module a chunk of its own, even for islands that always render together:
 * a page loaded one small file per combination.
 */

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MARKER = "FARM_ROUTE_SHARED";

// A, B and C render together on /one and /two; D renders alone on /other and shares `ab`.
const ISLANDS = { A: ["ab", "ac"], B: ["ab", "bc"], C: ["ac", "bc"], D: ["ab"] } as const;
const PAGES = { one: ["A", "B", "C"], two: ["A", "B", "C"], other: ["D"] } as const;

type Pages = Record<string, readonly string[]>;

async function createFixture(
  vite = "{}",
  pages: Pages = PAGES,
  strategies: Record<string, string> = {},
  layoutIslands: readonly string[] = [],
): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-client-route-chunks-"));
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // Junctions need no Windows privilege; the type is ignored on POSIX.
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  const write = async (file: string, contents: string) => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), contents.trim() + "\n");
  };
  await write("package.json", JSON.stringify({ private: true, type: "module" }));
  await write(
    "farm.config.ts",
    `export default {
  images: { provider: "none" },
  serverComponents: { mode: "islands" },
  vite: ${vite},
};`,
  );
  await write(
    "src/app/layout.tsx",
    `
${layoutIslands.map((island) => `import { ${island} } from "../components/${island}";`).join("\n")}

export default function Layout({ children }) {
  return <html><body>${layoutIslands.map((island) => `<${island} />`).join("")}{children}</body></html>;
}
`,
  );
  for (const shared of ["ab", "ac", "bc"]) {
    await write(
      `src/lib/${shared}.ts`,
      `export const ${shared} = "${MARKER}_${shared}" + Math.random();`,
    );
  }
  for (const [island, shared] of Object.entries(ISLANDS)) {
    await write(
      `src/components/${island}.tsx`,
      `
"use client";
import { useState } from "react";
${strategies[island] ? `export const island = "${strategies[island]}";` : ""}
${shared.map((name) => `import { ${name} } from "../lib/${name}";`).join("\n")}

export function ${island}() {
  const [count, setCount] = useState(0);
  return <button data-value={${shared.join(" + ")}} onClick={() => setCount(count + 1)}>{count}</button>;
}
`,
    );
  }
  for (const [page, islands] of Object.entries(pages)) {
    const up = "../".repeat(page.split("/").length + 1);
    await write(
      `src/app/${page}/page.tsx`,
      `
${islands.map((island) => `import { ${island} } from "${up}components/${island}";`).join("\n")}

export default function Page() {
  return <main>${page}${islands.map((island) => `<${island} />`).join("")}</main>;
}
`,
    );
  }
  return root;
}

/** Builds the fixture: each shared module's files, and each page's preloaded files. */
async function buildPages(
  vite?: string,
  pages: Pages = PAGES,
  strategies: Record<string, string> = {},
  layoutIslands: readonly string[] = [],
) {
  const root = await createFixture(vite, pages, strategies, layoutIslands);
  try {
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root, telemetry: false }, "production");
    await build(config, { root, preset: "node-server" });
    const publicDir = path.join(root, ".farm", ".output", "public");
    const manifest = (await readFarmClientModulePreloads(path.join(root, ".farm")))!;
    // What a page loads for its islands, beside the entry and the renderer every islands page loads.
    const islandFiles = (island: string) =>
      manifest.modules[`/src/components/${island}.tsx`]!.map((index) => manifest.files[index]!);
    const loads = Object.fromEntries(
      Object.entries(pages).map(([page, islands]) => [
        page,
        new Set(islands.flatMap((island) => islandFiles(island))),
      ]),
    );
    const sharedFiles: Record<string, string[]> = { ab: [], ac: [], bc: [] };
    for (const file of await fs.readdir(publicDir, { recursive: true })) {
      const name = String(file).replace(/\\/g, "/");
      if (!name.endsWith(".js")) continue;
      const code = await fs.readFile(path.join(publicDir, name), "utf8");
      for (const shared of Object.keys(sharedFiles)) {
        if (code.includes(`${MARKER}_${shared}`)) sharedFiles[shared]!.push(name);
      }
    }
    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    let preloads: string[];
    try {
      const html = await (await fetch(`${server.origin}/one`)).text();
      preloads = [...html.matchAll(/<link rel="modulepreload" href="\/([^"]+)"/g)].map(
        ([, file]) => file!,
      );
    } finally {
      await server.stop();
    }
    return { loads, sharedFiles, preloads, islandFile: (island: string) => islandFiles(island)[0] };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

describe("islands mode's route chunks in a production build", () => {
  it("loads the code islands share on the routes they render on from one file", async () => {
    const { loads, sharedFiles, preloads } = await buildPages();

    // `ac` and `bc` load on the same routes, from one file that /one preloads once.
    expect(sharedFiles.ac).toHaveLength(1);
    expect(sharedFiles.bc).toEqual(sharedFiles.ac);
    const merged = sharedFiles.ac![0]!;
    expect(merged).toMatch(/^chunks\/routes-[0-9a-f]{8}-h[0-9a-f]+\.js$/);
    expect(loads.one!.has(merged)).toBe(true);
    expect(loads.two!.has(merged)).toBe(true);
    expect(preloads.filter((file) => file === merged)).toHaveLength(1);

    // /other renders only D, which reaches `ab`: it loads `ab` and nothing the other islands share.
    expect([...loads.other!].some((file) => sharedFiles.ab!.includes(file))).toBe(true);
    expect(loads.other!.has(merged)).toBe(false);
    for (const page of ["one", "two"]) {
      expect([...loads[page]!].some((file) => sharedFiles.ab!.includes(file))).toBe(true);
    }
  }, 120_000);

  it("loads islands that hydrate together on the same routes from one file", async () => {
    // A, B and C render on /one and /two; C waits for an interaction, D renders on /other.
    const { islandFile, preloads } = await buildPages(undefined, PAGES, { C: "interaction" });

    expect(islandFile("A")).toMatch(/^chunks\/islands-[0-9a-f]{8}-h[0-9a-f]+\.js$/);
    expect(islandFile("B")).toBe(islandFile("A"));
    expect(islandFile("C")).not.toBe(islandFile("A"));
    expect(islandFile("D")).not.toBe(islandFile("A"));
    expect(preloads.filter((file) => file === islandFile("A"))).toHaveLength(1);
  }, 120_000);

  it("merges no code of the islands a dynamic route's page reaches", async () => {
    // Which of them render differs by URL: one route pattern says nothing about which render together.
    const { sharedFiles } = await buildPages(undefined, {
      "posts/[slug]": ["A", "B", "C"],
      other: ["D"],
    });

    for (const shared of ["ab", "ac", "bc"]) {
      expect(sharedFiles[shared]!.length).toBeGreaterThan(0);
      expect(sharedFiles[shared]!.filter((file) => file.includes("/routes-"))).toEqual([]);
    }
  }, 120_000);

  it("loads the code a dynamic route's page islands share with its layout's from one file", async () => {
    // The layout renders A and B on every URL, so each URL loads `ab`, `ac` and `bc` whichever of
    // the page's islands it renders.
    const { sharedFiles } = await buildPages(undefined, { "posts/[slug]": ["C"], other: [] }, {}, [
      "A",
      "B",
    ]);

    expect(sharedFiles.ab).toHaveLength(1);
    expect(sharedFiles.ab![0]).toMatch(/^chunks\/routes-[0-9a-f]{8}-h[0-9a-f]+\.js$/);
    expect(sharedFiles.ac).toEqual(sharedFiles.ab);
    expect(sharedFiles.bc).toEqual(sharedFiles.ab);
  }, 120_000);

  it("keeps the bundler's chunks for an app that sets codeSplitting", async () => {
    const { sharedFiles } = await buildPages(
      `{ build: { rolldownOptions: { output: { codeSplitting: true } } } }`,
    );

    // A chunk for each set of islands that share a module.
    expect(sharedFiles.ac).toHaveLength(1);
    expect(sharedFiles.bc).toHaveLength(1);
    expect(sharedFiles.ac).not.toEqual(sharedFiles.bc);
  }, 120_000);
});
