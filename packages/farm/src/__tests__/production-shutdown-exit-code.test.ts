// @vitest-environment node

import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Windows has no SIGTERM handler to run: the signal ends the process at once.
describe.skipIf(process.platform === "win32")("production node-server shutdown", () => {
  it("exits non-zero when the app's shutdown fails", async () => {
    const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-shutdown-exit-code-"));
    let production: Awaited<ReturnType<typeof startProductionServer>> | undefined;
    const write = async (relativePath: string, source: string) => {
      await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
      await fs.writeFile(path.join(root, relativePath), source);
    };

    try {
      await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
      await fs.symlink(
        packageRoot,
        path.join(root, "node_modules", "@farm.js", "core"),
        "junction",
      );
      await write("package.json", '{"type":"module","private":true}');
      await write(
        "src/app/layout.tsx",
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
      );
      await write(
        "src/app/page.tsx",
        "export default function Page() { return <main>home</main>; }",
      );
      await write(
        "src/instrumentation.ts",
        'export async function shutdown() { throw new Error("flush failed"); }\n',
      );

      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          telemetry: false,
          images: { provider: "none" },
          deploy: { target: "node-server" },
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      expect((await fetch(production.origin)).status).toBe(200);

      const exited = once(production.process, "exit");
      production.process.kill("SIGTERM");
      const [code] = await exited;
      expect(production.output()).toContain("flush failed");
      expect(code).toBe(1);
    } finally {
      await production?.stop();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 180_000);
});
