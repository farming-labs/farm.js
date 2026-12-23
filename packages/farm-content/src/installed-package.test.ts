import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { collection, content, files } from "./index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An app with the package in its node_modules. In this repository it is a link, which Vite serves. */
async function createInstalledApp(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "farm-content-installed-")));
  roots.push(root);
  const runtime = path.resolve(import.meta.dirname, "runtime.ts").replaceAll("\\", "/");
  for (const [file, source] of Object.entries({
    "content/hello.md": "---\ntitle: Hello\n---\nHello\n",
    "page.js":
      'import { getCollection } from "@farm.js/content/server";\nexport const load = () => getCollection("posts");\n',
    "node_modules/@farm.js/content/package.json": JSON.stringify({
      name: "@farm.js/content",
      type: "module",
      exports: { "./server": "./server.js", "./internal/runtime": "./runtime.js" },
    }),
    "node_modules/@farm.js/content/server.js":
      'export const getCollection = () => { throw new Error("the package\'s placeholder ran"); };\n',
    "node_modules/@farm.js/content/runtime.js": `export * from ${JSON.stringify(runtime)};\n`,
  })) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), source);
  }
  return root;
}

describe("content() with the package installed from npm", () => {
  it("gives server code the generated content in development", async () => {
    const root = await createInstalledApp();
    const plugin = content({
      collections: {
        posts: collection({
          source: files("content/*.md"),
          schema: { parse: (value: unknown) => value as { title: string } },
        }),
      },
    });
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {} as never);
    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, watch: null, ws: false },
      plugins: (configured as any).vite.plugins,
    });
    try {
      const { load } = await server.ssrLoadModule("/page.js");
      expect(await load()).toMatchObject([{ id: "hello", data: { title: "Hello" } }]);
    } finally {
      await server.close();
    }
  });
});
