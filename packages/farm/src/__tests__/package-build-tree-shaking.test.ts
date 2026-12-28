// @vitest-environment node

import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rolldown } from "rolldown";
import { afterEach, describe, expect, it } from "vitest";
import { farmPackageBuildOptions } from "../../tsup.config";

const PACKAGE_ROOT = resolve(__dirname, "../..");

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// What esbuild's keepNames emits around every function in core's dist.
const KEEP_NAMES_HELPER = `var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
`;

async function bundleAppImport(coreSource: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "farm-core-tree-shaking-"));
  dirs.push(dir);
  await writeFile(join(dir, "core.mjs"), coreSource);
  await writeFile(
    join(dir, "app.mjs"),
    'import { used } from "./core.mjs";\nconsole.log(used());\n',
  );
  const bundle = await rolldown({ input: join(dir, "app.mjs") });
  const { output } = await bundle.generate({ format: "esm" });
  await bundle.close();
  return output.map((chunk) => ("code" in chunk ? chunk.code : "")).join("\n");
}

describe("@farm.js/core package build", () => {
  it("does not wrap functions in keepNames' __name calls", () => {
    const options: { keepNames?: boolean } = {};
    farmPackageBuildOptions.esbuildOptions?.(options as never, { format: "esm" });
    expect(options.keepNames).not.toBe(true);
  });

  it("lets an app's bundler drop core functions the app never calls", async () => {
    const core = `export function used() { return 1; }
function unusedResolver() { return "UNUSED_CORE_CODE"; }
export { unusedResolver };
`;
    expect(await bundleAppImport(core)).not.toContain("UNUSED_CORE_CODE");
    // With keepNames, the same unused function survives every app build.
    const withKeepNames = `${KEEP_NAMES_HELPER}${core}__name(unusedResolver, "unusedResolver");\n`;
    expect(await bundleAppImport(withKeepNames)).toContain("UNUSED_CORE_CODE");
  });

  it('marks @farm.js/core as "sideEffects": false in package.json', () => {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
    expect(manifest.sideEffects).toBe(false);
  });

  it("tree-shakes unused client and renderer-client barrel exports", async () => {
    const clientEntry = join(PACKAGE_ROOT, "dist", "client.mjs");
    const rendererClientEntry = join(PACKAGE_ROOT, "dist", "renderer-client.mjs");
    const imageEntry = join(PACKAGE_ROOT, "dist", "image.mjs");
    if (!existsSync(clientEntry) || !existsSync(rendererClientEntry) || !existsSync(imageEntry)) {
      return;
    }

    const bundleImport = async (code: string) => {
      const bundle = await rolldown({
        input: "virtual:entry",
        cwd: PACKAGE_ROOT,
        external: ["react", "react-dom", "react/jsx-runtime"],
        plugins: [
          {
            name: "virtual-entry",
            resolveId(id) {
              if (id === "virtual:entry") return id;
            },
            load(id) {
              if (id === "virtual:entry") return code;
            },
          },
        ],
      });
      const { output } = await bundle.generate({ format: "esm", minify: true });
      await bundle.close();
      return output.map((chunk) => ("code" in chunk ? chunk.code : "")).join("\n");
    };

    const themeCode = await bundleImport('export { useTheme } from "@farm.js/core/client";');
    expect(themeCode).not.toContain("FinalizationRegistry");
    expect(themeCode).not.toContain('displayName="Link"');

    const storeCode = await bundleImport(
      'export { createStore } from "@farm.js/core/renderer-client";',
    );
    expect(storeCode).not.toContain("IntlMessageFormat");
    expect(storeCode).not.toContain("FinalizationRegistry");
    expect(storeCode).not.toContain("farm.server-query");

    const imagePropsCode = await bundleImport(
      'export { getImageProps } from "@farm.js/core/image";',
    );
    expect(imagePropsCode).not.toContain('displayName="Image"');
  });
});
