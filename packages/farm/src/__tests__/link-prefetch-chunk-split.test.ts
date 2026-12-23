// @vitest-environment node
import path from "node:path";
import { build as viteBuild } from "vite";
import { describe, expect, it } from "vitest";

const CLIENT_RUNTIME_SRC = path.resolve(
  import.meta.dirname,
  "..",
  "client",
  "production-runtime.ts",
);

describe("link prefetch chunk splitting", () => {
  it("keeps installFarmLinkPrefetch in the lazy router chunk when the entry only imports getFarmPrefetchHref", async () => {
    const entryId = "\0virtual:entry.js";
    const routerId = "\0virtual:router.js";

    const result = await viteBuild({
      logLevel: "silent",
      configFile: false,
      plugins: [
        {
          name: "virtual-split-prefetch",
          resolveId(id) {
            if (id === entryId || id === routerId) return id;
            if (id === "./router.js") return routerId;
            return null;
          },
          load(id) {
            if (id === entryId) {
              return [
                `import { getFarmPrefetchHref } from ${JSON.stringify(CLIENT_RUNTIME_SRC)};`,
                `globalThis.__farmCheck = (el) => getFarmPrefetchHref(el, "viewport");`,
                `globalThis.__farmLoadRouter = () => import("./router.js");`,
              ].join("\n");
            }
            if (id === routerId) {
              return [
                `import { installFarmLinkPrefetch, prefetchFarmLink } from ${JSON.stringify(CLIENT_RUNTIME_SRC)};`,
                `export function boot(router, href) { installFarmLinkPrefetch(); return prefetchFarmLink(router, href); }`,
              ].join("\n");
            }
            return null;
          },
        },
      ],
      build: {
        write: false,
        minify: true,
        rollupOptions: {
          input: entryId,
        },
      },
    });

    const outputs = Array.isArray(result) ? result : [result];
    const chunks = outputs.flatMap((output) =>
      output.output.filter((item) => item.type === "chunk"),
    );
    const entryChunk = chunks.find((chunk) => chunk.isEntry);
    const routerChunk = chunks.find((chunk) => !chunk.isEntry);

    expect(entryChunk).toBeDefined();
    expect(routerChunk).toBeDefined();
    expect(entryChunk!.code).not.toContain("MutationObserver");
    expect(routerChunk!.code).toContain("MutationObserver");
  });
});
