// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst } from "rolldown/parseAst";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { stripPlatformConfigSource } from "../build/strip-platform-config";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function strip(code: string, lang: "js" | "ts" = "ts"): string | null {
  const stripped = stripPlatformConfigSource(code, (source) => parseAst(source, { lang }));
  return stripped && stripped.replace(/^\s*\n/gm, "");
}

describe("the config a server build imports", () => {
  it("drops the vite entry with the import only it reads", () => {
    const code = `import tailwindcss from "@tailwindcss/vite";
import { auth } from "./src/auth";
export default defineConfig({ plugins: [auth()], vite: { plugins: [tailwindcss()] } });`;
    const expected = `import { auth } from "./src/auth";
export default defineConfig({ plugins: [auth()] });`;
    expect(strip(code)).toBe(expected);
    expect(strip(code, "js")).toBe(expected);
  });

  it("drops the declarations only the vite entry reads, and in turn their imports", () => {
    expect(
      strip(`import type { UserConfig } from "vite";
import svgr from "vite-plugin-svgr";
import path from "node:path";
import "./env";
const plugins = [svgr()];
const src = path.resolve("src");
function viteConfig(): UserConfig { return { plugins, resolve: { alias: { "~": src } } }; }
export default { srcDir: src, plugins: [], vite: () => viteConfig() } satisfies FarmUserConfig;`),
    ).toBe(`import path from "node:path";
import "./env";
const src = path.resolve("src");
export default { srcDir: src, plugins: [] } satisfies FarmUserConfig;`);
  });

  it("reads a config kept in a constant that nothing else uses", () => {
    expect(
      strip(`import svgr from "vite-plugin-svgr";
const config: FarmUserConfig = { vite: { plugins: [svgr()] }, srcDir: "src" };
export default config;`),
    ).toBe(`const config: FarmUserConfig = { srcDir: "src" };
export default config;`);
    expect(
      strip(`const config = { vite: { plugins: [] } };
config.vite.plugins.push(svgr());
export default defineConfig(config);`),
    ).toBeNull();
  });

  it("keeps what another part of the config reads or exports", () => {
    expect(
      strip(`import { a, b } from "tools";
import svgr from "vite-plugin-svgr";
export const shared = [svgr()];
export default { middleware: a, vite: { plugins: [b(), shared] } };`),
    ).toBe(`import { a, b } from "tools";
import svgr from "vite-plugin-svgr";
export const shared = [svgr()];
export default { middleware: a };`);
    expect(strip(`export default { theme: { vite: 1 } };`)).toBeNull();
  });
});

// The server bundles farm.config again to run its middleware. A Vite plugin the config imported
// came along, with packages the output does not hold, and stopped a deployed server from starting.
it("starts a built app whose config has middleware and a Vite plugin", async () => {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-config-vite-"));
  let production: Awaited<ReturnType<typeof startProductionServer>> | undefined;
  let outputDir: string | undefined;

  try {
    const files = {
      "package.json": JSON.stringify({ private: true, type: "module" }),
      "node_modules/vite-plugin-fixture/package.json": JSON.stringify({
        name: "vite-plugin-fixture",
        type: "module",
        main: "index.js",
      }),
      "node_modules/vite-plugin-fixture/index.js": `import { transformWithOxc } from "vite";
export default () => ({
  name: "fixture-build-plugin",
  transform: (code, id) =>
    id.endsWith("/title.ts") ? code.replace("PLACEHOLDER", typeof transformWithOxc) : null,
});
`,
      "farm.config.ts": `
import fixture from "vite-plugin-fixture";

export default {
  srcDir: "src",
  images: { provider: "none" },
  vite: { plugins: [fixture()] },
  middleware: [
    {
      matcher: ["/"],
      async handler(ctx: any, next: () => Promise<void>) {
        ctx.headers.set("x-config-middleware", "ran");
        await next();
      },
    },
  ],
};
`,
      "src/title.ts": 'export const title = "plugin: PLACEHOLDER";\n',
      "src/app/globals.css": "",
      "src/app/layout.tsx":
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n",
      "src/app/page.tsx":
        'import { title } from "../title";\nexport default function Page() { return <main>{title}</main>; }\n',
    };
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), content);
    }
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    // Junctions need no Windows privilege; the type is ignored on POSIX.
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");

    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await build(config, { root, preset: "node-server" });

    // Run the output from outside the repository, as a deployment does: no node_modules above it
    // can supply a package the bundle left external.
    outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-production-config-vite-"));
    await fs.cp(path.join(root, ".farm", ".output"), outputDir, { recursive: true });
    production = await startProductionServer(path.join(outputDir, "server"));
    const response = await fetch(production.origin);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-config-middleware")).toBe("ran");
    expect(await response.text()).toContain("plugin: function");
  } finally {
    await production?.stop();
    await fs.rm(root, { recursive: true, force: true });
    if (outputDir) await fs.rm(outputDir, { recursive: true, force: true });
  }
}, 180_000);
