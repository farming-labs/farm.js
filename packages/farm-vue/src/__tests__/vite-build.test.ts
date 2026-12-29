// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build, createServer, type Plugin, type Rolldown } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFarmRendererPlugin } from "../vite";

// `farm build` loads the app's modules through a development server while it bundles them. Both
// compile the same .vue files in one process, so either can read a file at any moment.
describe("a bundle beside a development server", () => {
  let root: string;
  let page: string;

  beforeEach(async () => {
    // Inside the package, so the page resolves `vue`.
    root = await fs.mkdtemp(path.join(import.meta.dirname, ".tmp-vite-"));
    page = path.join(root, "page.vue");
    await fs.writeFile(
      page,
      `<script setup lang="ts">
const name: string = "Page";
</script>

<template>
  <h1 class="title">{{ name }}</h1>
</template>

<style scoped>
.title {
  color: red;
}
</style>
`,
    );
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  for (const target of ["server", "browser"] as const) {
    it(`compiles each part of a file for the ${target} bundle`, async () => {
      const options = {
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [createFarmRendererPlugin()],
      } as const;
      const server = await createServer({
        ...options,
        appType: "custom",
        mode: "development",
        optimizeDeps: { noDiscovery: true },
        server: { middlewareMode: true, ws: false, watch: null },
      });
      // The server reads the file after the bundle did, just before the bundle asks for a part.
      const parts: string[] = [];
      const readFirst: Plugin = {
        name: "read-first",
        enforce: "pre",
        async load(id) {
          const part = /[?&]vue&type=(\w+)/.exec(id)?.[1];
          if (!part) return;
          parts.push(part);
          server.moduleGraph.invalidateAll();
          await server.transformRequest("/page.vue", { ssr: target === "server" });
        },
      };
      const bundle = async (plugins: Plugin[]) => {
        const result = (await build({
          ...options,
          plugins: [...plugins, createFarmRendererPlugin()],
          build: {
            write: false,
            ssr: target === "server",
            minify: false,
            lib: { entry: page, formats: ["es"], fileName: "page" },
            rolldownOptions: { external: ["vue", "vue/server-renderer"] },
          },
        })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
        return [result]
          .flat()
          .flatMap(({ output }) => output)
          .map((file) => (file.type === "chunk" ? file.code : String(file.source)));
      };

      try {
        const alone = await bundle([]);
        expect(alone.join("\n")).toContain("Page");
        expect(await bundle([readFirst])).toEqual(alone);
        expect(parts).toContain("script");
      } finally {
        await server.close();
      }
    });
  }
});
