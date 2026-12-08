// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("the request a production node-server hands to app code", () => {
  it("is a real Request that middleware can copy", async () => {
    const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-middleware-native-request-"));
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
      // The chained form hands middleware `ctx.request`; the named form, `request`.
      await write(
        "src/app/copy/middleware.ts",
        [
          'import { middleware } from "@farm.js/core/middleware";',
          "export default middleware().use(async (ctx) => {",
          '  const copy = new Request(ctx.request, { headers: { "x-copy": "1" } });',
          '  return new Response(`${copy.headers.get("x-copy")} ${ctx.request instanceof Request}`);',
          "});",
        ].join("\n"),
      );
      await write(
        "src/app/named/middleware.ts",
        [
          "export function middleware(request) {",
          '  const copy = new Request(request, { headers: { "x-copy": "1" } });',
          '  return new Response(`${copy.headers.get("x-copy")} ${request instanceof Request}`);',
          "}",
        ].join("\n"),
      );
      await write("src/app/named/page.tsx", "export default function Named() { return null; }");
      await write("src/app/copy/page.tsx", "export default function Copy() { return null; }");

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

      for (const pathname of ["/copy", "/named", "/c%6Fpy"]) {
        // A percent-encoded path takes the Nitro handler instead of the direct one.
        const response = await fetch(`${production.origin}${pathname}`);
        expect(await response.text(), pathname).toBe("1 true");
        expect(response.status, pathname).toBe(200);
      }
    } finally {
      await production?.stop();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 180_000);
});
