// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assert, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { readFarmClientModulePreloads } from "../nitro/client-module-preloads";
import { FARM_EAGER_COMPILE_HINT } from "../nitro/islands-react-chunk";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const VENDOR_CHUNKS = `{ manualChunks: (id) => (id.includes("node_modules") ? "vendor" : undefined) }`;

/** Where an islands app's farm.config.ts splits the client's chunks, if anywhere. */
type Chunking = "none" | "config" | "plugin" | "banner" | "shared-root";

/** An islands app around one client component, with its chunking set where `chunking` says. */
async function createFixture(chunking: Chunking): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-islands-react-chunk-"));
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // Junctions need no Windows privilege; the type is ignored on POSIX.
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
  await fs.mkdir(path.join(root, "src", "components"), { recursive: true });
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ private: true, type: "module" }, null, 2),
  );
  const vite = {
    none: "{}",
    banner: '{ build: { rollupOptions: { output: { postBanner: "/* app banner */" } } } }',
    config: `{ build: { rollupOptions: { output: ${VENDOR_CHUNKS} } } }`,
    "shared-root": `{ build: { rolldownOptions: { output: { codeSplitting: {
      groups: [{
        name: "shared-root",
        includeDependenciesRecursively: false,
        test: id => id.endsWith("/farm-client-root.tsx") || id.endsWith("/eager/page.tsx"),
      }],
    } } } } }`,
    plugin: `{
    plugins: [
      {
        name: "app:vendor-chunks",
        config: () => ({ build: { rollupOptions: { output: ${VENDOR_CHUNKS} } } }),
      },
    ],
  }`,
  }[chunking];
  await fs.writeFile(
    path.join(root, "farm.config.ts"),
    `export default {
  srcDir: "src",
  images: { provider: "none" },
  experimental: { serverComponents: { mode: "islands" } },
  vite: ${vite},
};
`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  );
  await fs.writeFile(
    path.join(root, "src", "components", "counter.tsx"),
    `"use client";
import { useState } from "react";
export function Counter() {
  const [count, setCount] = useState(0);
  return <button type="button" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    `import { Counter } from "../components/counter";
export default function HomePage() { return <main><Counter /></main>; }`,
  );
  return root;
}

/** The client build's chunks by name, as `chunks/<name>-h<hash>.js` names them. */
async function buildChunks(chunking: Chunking): Promise<Map<string, string>> {
  const root = await createFixture(chunking);
  try {
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await build(config, { root, preset: "node-server" });
    const dir = path.join(root, ".farm", ".output", "public", "chunks");
    const chunks = new Map<string, string>();
    for (const file of await fs.readdir(dir)) {
      const name = /^(.+)-h[0-9a-f]+\.js$/.exec(file)?.[1];
      if (name) chunks.set(name, await fs.readFile(path.join(dir, file), "utf8"));
    }
    return chunks;
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

describe("islands mode's React chunk in a production build", () => {
  it("preloads a chunk shared by the root and an eager client page once", async () => {
    const root = await createFixture("shared-root");
    let server: Awaited<ReturnType<typeof startProductionServer>> | undefined;
    try {
      const page = path.join(root, "src/app/eager");
      await fs.mkdir(page);
      await fs.writeFile(
        path.join(page, "page.tsx"),
        `"use client";
import { useState } from "react";
export const island = "load";
export default function Page() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}`,
      );
      const userConfig = await loadConfig(root, undefined, "production");
      const config = await resolveConfig({ ...userConfig, root, telemetry: false }, "production");
      await build(config, { root, preset: "node-server" });
      const dir = path.join(root, ".farm");
      const manifest = await readFarmClientModulePreloads(dir);
      assert(manifest?.renderer && manifest.root);
      const imports = manifest.modules["/src/app/eager/page.tsx"];
      assert(imports);
      expect(manifest.root.some((index) => imports.includes(index))).toBe(true);
      const expected = new Set([
        ...manifest.entry,
        ...manifest.renderer,
        ...manifest.root,
        ...imports,
      ]);
      server = await startProductionServer(path.join(dir, ".output/server"));
      const response = await fetch(server.origin + "/eager");
      expect(response.status).toBe(200);
      const html = await response.text();
      const links = [...html.matchAll(/<link rel="modulepreload" href="\/([^"]+)"/g)];
      expect(links.map((match) => match[1])).toEqual([...expected].map((i) => manifest.files[i]));
    } finally {
      await server?.stop();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("preloads the renderer according to the rendered document, even on the same route", async () => {
    const root = await createFixture("none");
    let server: Awaited<ReturnType<typeof startProductionServer>> | undefined;
    try {
      // An app client entry runs even on pages that have nothing to hydrate.
      await fs.writeFile(path.join(root, "src/client.ts"), "export default { setup() {} };");
      const app = path.join(root, "src/app");
      await fs.writeFile(
        path.join(app, "page.tsx"),
        `import { Counter } from "../components/counter";
export default async function Page({ searchParams }) {
  return <main>{(await searchParams).live ? <Counter /> : "No counter"}</main>;
}`,
      );
      const pages = {
        "shell/page.tsx":
          "export const experimental_ppr = true; export default function Page() { return <main>Shell</main>; }",
        "stream/page.tsx": `import { Suspense } from "react";
import { preload } from "react-dom";
import { Counter } from "../../components/counter";
async function Late() {
  await new Promise(resolve => setImmediate(resolve));
  return <Counter />;
}
export default function Page() {
  for (let i = 0; i < 150; i++) preload("/chunk-" + i + ".js", { as: "script" });
  return <Suspense fallback={<p>Waiting</p>}><Late /></Suspense>;
}`,
        "feed/layout.tsx":
          "export default function Layout({ children, sidebar }) { return <div>{children}{sidebar}</div>; }",
        "feed/page.tsx": "export default function Feed() { return <main>Feed</main>; }",
        "feed/@sidebar/default.tsx":
          "export default function Sidebar() { return <aside>Sidebar</aside>; }",
        "not-found.tsx": "export default function Missing() { return <main>Missing page</main>; }",
      };
      for (const [file, source] of Object.entries(pages)) {
        await fs.mkdir(path.dirname(path.join(app, file)), { recursive: true });
        await fs.writeFile(path.join(app, file), source);
      }
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          serverComponents: true,
          experimental: { ppr: true },
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const dir = path.join(root, ".farm");
      const manifest = await readFarmClientModulePreloads(dir);
      assert(manifest?.renderer);
      const entry = manifest.entry.map((index) => manifest.files[index]);
      const renderer = manifest.renderer.map((index) => manifest.files[index]);
      expect(entry.length).toBeGreaterThan(0);
      expect(renderer.length).toBeGreaterThan(0);
      server = await startProductionServer(path.join(dir, ".output/server"));
      const { origin } = server;
      const read = async (url: string, headers?: Record<string, string>, status = 200) => {
        const res = await fetch(origin + url, { headers });
        expect(res.status, url).toBe(status);
        const html = await res.text();
        expect(html, url).toMatch(/<script type="module"(?: async)? src="\/farm-client-h/);
        const files = [...html.matchAll(/<link rel="modulepreload" href="\/([^"]+)"/g)].map(
          ([, file]) => file,
        );
        return { html, files, cache: res.headers.get("x-farm-ppr") };
      };

      const live = await read("/?live=1");
      expect(live.html).toMatch(/<f-island [^>]*strategy="interaction"/);
      expect(live.html).not.toContain("data-farm-renderer=");
      expect(live.html).toContain("__FARM_PREHYDRATION_CLICK_QUEUE__");
      expect(live.files).toEqual([...entry, ...renderer]);
      const plain = await read("/");
      expect(plain.html).toContain("No counter");
      expect(plain.html).not.toContain("__FARM_PREHYDRATION_CLICK_QUEUE__");
      expect(plain.files).toEqual(entry);
      expect(plain.html).toContain(`data-farm-renderer="${renderer.join(" ")}"`);
      const navigation = await read("/?live=1", { "f-stream": "flush" });
      expect(navigation.files).toEqual(entry);
      expect(navigation.html).not.toContain("data-farm-renderer=");
      expect(navigation.html).not.toContain("__FARM_PREHYDRATION_CLICK_QUEUE__");
      expect((await read("/?live=1")).files).toEqual(live.files);
      const stream = await read("/stream");
      // React writes more than a chunk of preloads before the layout's own document.
      expect(stream.html.match(/<html[\s>]/gi)).toHaveLength(1);
      const [head, body] = stream.html.split("</head>");
      expect(head.match(/href="\/chunk-\d+\.js"/g)).toHaveLength(150);
      expect(body).not.toContain('href="/chunk-');
      expect(stream.html).toContain("__FARM_PREHYDRATION_CLICK_QUEUE__");
      expect(stream.html).toMatch(
        /<script type="module" async [^>]+>[\s\S]*Waiting[\s\S]*<f-island /,
      );
      // A streaming layout also preloads the async entry script itself.
      expect(stream.files).toEqual([
        ...live.files,
        expect.stringMatching(/^farm-client-h[0-9a-f]+\.js$/),
      ]);
      const slot = await read("/feed");
      expect(slot.html).toContain("Sidebar");
      expect(slot.files).toEqual(live.files);
      const missing = await read("/missing", undefined, 404);
      expect(missing.html).toContain("Missing page");
      expect(missing.files).toEqual(live.files);
      for (const cache of ["miss", "hit"]) {
        const shell = await read("/shell");
        expect(shell.cache).toBe(cache);
        expect(shell.files).toEqual([...entry, ...renderer]);
      }
    } finally {
      await server?.stop();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("preloads an island that streams in after the head, outside the markup it hydrates", async () => {
    const root = await createFixture("none");
    let server: Awaited<ReturnType<typeof startProductionServer>> | undefined;
    try {
      await fs.writeFile(
        path.join(root, "src/components/clock.tsx"),
        `"use client";
import { useState } from "react";
export const island = "load";
export function Clock() {
  const [time] = useState("12:00");
  return <time>{time}</time>;
}`,
      );
      await fs.writeFile(
        path.join(root, "src/app/page.tsx"),
        `import { Suspense } from "react";
import { Clock } from "../components/clock";
async function Late() {
  await new Promise(resolve => setTimeout(resolve, 50));
  return <Clock />;
}
export default function Page() {
  return <main><Suspense fallback={<p>Waiting</p>}><Late /></Suspense></main>;
}`,
      );
      const userConfig = await loadConfig(root, undefined, "production");
      const config = await resolveConfig({ ...userConfig, root, telemetry: false }, "production");
      await build(config, { root, preset: "node-server" });
      const dir = path.join(root, ".farm");
      const manifest = await readFarmClientModulePreloads(dir);
      const clock = manifest?.modules["/src/components/clock.tsx"];
      assert(manifest && clock);
      const listed = new Set([...manifest.entry, ...(manifest.renderer ?? [])]);
      const files = clock.filter((index) => !listed.has(index)).map((i) => manifest.files[i]);
      expect(files.length).toBeGreaterThan(0);

      server = await startProductionServer(path.join(dir, ".output/server"));
      const response = await fetch(server.origin + "/");
      expect(response.status).toBe(200);
      const html = await response.text();
      const [head, body] = html.split("</head>");
      const island = body.indexOf('<f-island src="/src/components/clock.tsx"');
      expect(island).toBeGreaterThan(body.indexOf("Waiting"));
      // The head went out before the island rendered. Its chunks come once, after the segment that
      // holds it and before the script that moves that segment into place.
      const links = (markup: string) =>
        [...markup.matchAll(/<link rel="modulepreload" href="\/([^"]+)"/g)].map(([, file]) => file);
      const segment = body.lastIndexOf('<div hidden id="S:', island);
      const segmentEnd = body.indexOf("</div>", island);
      const move = body.indexOf("<script>$R", island);
      expect(segment).toBeGreaterThan(-1);
      expect(move).toBeGreaterThan(segmentEnd);
      expect(links(head)).not.toEqual(expect.arrayContaining(files));
      expect(links(body.slice(0, segmentEnd))).toEqual([]);
      expect(links(body.slice(segmentEnd, move))).toEqual(files);
      expect(links(body.slice(move))).toEqual([]);
    } finally {
      await server?.stop();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("puts React and React DOM in one chunk, compiled as it streams in", async () => {
    const chunks = await buildChunks("none");
    expect(chunks.get("react")?.startsWith(`${FARM_EAGER_COMPILE_HINT}\n`)).toBe(true);
    expect(chunks.has("vendor")).toBe(false);
  }, 180_000);

  it("keeps the app's postBanner when Farm groups React", async () => {
    const chunks = await buildChunks("banner");
    expect(chunks.get("react")).toContain("/* app banner */");
    for (const code of chunks.values()) expect(code).toContain("/* app banner */");
  }, 180_000);

  it.each(["config", "plugin"] as const)(
    "leaves chunks to the app when its Vite %s splits them",
    async (chunking) => {
      const chunks = await buildChunks(chunking);
      expect(chunks.has("vendor")).toBe(true);
      expect(chunks.has("react")).toBe(false);
      for (const code of chunks.values()) expect(code).not.toContain(FARM_EAGER_COMPILE_HINT);
    },
    180_000,
  );
});
