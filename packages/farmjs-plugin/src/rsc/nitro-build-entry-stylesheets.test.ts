import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRscNitro, RSC_ASSETS_DIR } from "./nitro-build";

const SSR_FIXTURE = [
  `const CLIENT_ENTRY_STYLESHEETS = "__FARM_CLIENT_ENTRY_STYLESHEETS__";`,
  `export const stylesheets = Array.isArray(CLIENT_ENTRY_STYLESHEETS) ? CLIENT_ENTRY_STYLESHEETS : [];`,
].join("\n");

describe("buildRscNitro stylesheets of the browser entry", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "farm-rsc-entry-stylesheets-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** Builds an app whose @vitejs/plugin-rsc manifest is `manifest`; the patched SSR entry. */
  async function buildSsr(manifest: Record<string, unknown> | undefined): Promise<string> {
    const rscDir = path.join(root, "dist", "rsc");
    const ssrDir = path.join(root, "dist", "ssr");
    const clientDir = path.join(root, "dist", "client");
    const assetsDir = path.join(clientDir, RSC_ASSETS_DIR);
    for (const dir of [rscDir, ssrDir, assetsDir]) mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(rscDir, "index.js"),
      "export default { async fetch() { return new Response('ok'); } };",
    );
    if (manifest) {
      writeFileSync(
        path.join(rscDir, "__vite_rsc_assets_manifest.js"),
        `export default ${JSON.stringify(manifest, null, 2)}`,
      );
    }
    writeFileSync(path.join(ssrDir, "index.js"), SSR_FIXTURE);
    // Sorts first, as the stylesheet of a component loaded with lazy() can.
    writeFileSync(path.join(assetsDir, "Chart-a1b2c3d4.css"), ".chart { color: red; }");
    await buildRscNitro({
      root,
      rendererPath: path.join(rscDir, "index.js"),
      ssrPath: path.join(ssrDir, "index.js"),
      publicDir: clientDir,
      preset: "node-server",
    });
    return readFileSync(path.join(root, ".output", "server", "dist", "ssr", "index.js"), "utf-8");
  }

  it("links the ones the build recorded for the entry", async () => {
    const entryCss = `/base/${RSC_ASSETS_DIR}/index-C1d2E3f4.css`;
    const ssr = await buildSsr({
      clientEntryUrl: `/base/${RSC_ASSETS_DIR}/index-C1d2E3f4.js`,
      clientEntryDeps: { js: [], css: [entryCss] },
      clientReferenceDeps: { a: { js: [], css: [`/base/${RSC_ASSETS_DIR}/Chart-a1b2c3d4.css`] } },
      serverResources: { "src/app/layout.tsx": { js: [], css: ["/base/server.css"] } },
    });
    expect(ssr).toContain(`CLIENT_ENTRY_STYLESHEETS = ["${entryCss}"]`);
  }, 60_000);

  it("links no other stylesheet of the build in their place", async () => {
    expect(await buildSsr({ clientEntryDeps: { js: [], css: [] } })).toContain(
      "CLIENT_ENTRY_STYLESHEETS = []",
    );
    expect(await buildSsr(undefined)).toContain("CLIENT_ENTRY_STYLESHEETS = []");
  }, 60_000);
});
