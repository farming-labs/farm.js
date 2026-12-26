// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The server bundles farm.config again to run its middleware. It is an ES module, where a config
// that reads `__dirname` used to stop it from starting, after a build that passed.
it("starts a built app whose config and a module it imports read __dirname", async () => {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-config-dirname-"));
  let production: Awaited<ReturnType<typeof startProductionServer>> | undefined;
  let outputDir: string | undefined;

  try {
    const files = {
      "package.json": JSON.stringify({ private: true, type: "module" }),
      "farm.config.ts": `
import path from "node:path";
import { lib } from "./src/lib/paths";

export default {
  srcDir: "src",
  images: { provider: "none" },
  vite: { resolve: { alias: { "~": path.resolve(__dirname, "src") } } },
  middleware: [
    {
      matcher: ["/"],
      async handler(ctx: any, next: () => Promise<void>) {
        ctx.headers.set("x-config-paths", [__dirname, lib].map((dir) => path.basename(dir)).join());
        await next();
      },
    },
  ],
};
`,
      "src/lib/paths.ts": "export const lib: string = __dirname;\n",
      "src/lib/title.ts": 'export const title = "from the alias";\n',
      "src/app/globals.css": "",
      "src/app/layout.tsx":
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n",
      "src/app/page.tsx":
        'import { title } from "~/lib/title";\nexport default function Page() { return <main>{title}</main>; }\n',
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

    outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-production-config-dirname-"));
    await fs.cp(path.join(root, ".farm", ".output"), outputDir, { recursive: true });
    production = await startProductionServer(path.join(outputDir, "server"));
    const response = await fetch(production.origin);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("from the alias");
    expect(response.headers.get("x-config-paths")).toBe(`${path.basename(root)},lib`);
  } finally {
    await production?.stop();
    await fs.rm(root, { recursive: true, force: true });
    if (outputDir) await fs.rm(outputDir, { recursive: true, force: true });
  }
}, 180_000);
