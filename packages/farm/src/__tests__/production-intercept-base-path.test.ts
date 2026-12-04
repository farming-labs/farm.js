// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

const files: Record<string, string> = {
  "package.json": '{"private":true,"type":"module"}',
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/feed/layout.tsx":
    "export default function FeedLayout({ children, modal }) { return <div>{children}{modal}</div>; }",
  "src/app/feed/page.tsx": "export default function Feed() { return <main>feed-page</main>; }",
  "src/app/feed/@modal/default.tsx": "export default function NoModal() { return null; }",
  "src/app/feed/@modal/(..)login/page.tsx":
    "export default function LoginModal() { return <dialog open>login</dialog>; }",
  "src/app/login/page.tsx": "export default function Login() { return <main>login-page</main>; }",
};

it("intercepts a route under the app's base path, as development does", async () => {
  // Inside the package so the pages resolve React through the workspace.
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-intercept-base-path-"));
  temporaryRoots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      basePath: "/console",
      images: { provider: "none" },
      telemetry: false,
      deploy: { target: "node-server" },
    },
    "production",
  );
  await build(config, { root, preset: config.deploy.preset });

  const server = await startProductionServer(
    path.join(path.resolve(root, config.deploy.outputDir), "server"),
  );
  try {
    // The response carries the slot the browser renders over the page it navigates from.
    const interceptions = async (headers: Record<string, string> = {}) => {
      const html = await (await fetch(`${server.origin}/console/login`, { headers })).text();
      const slots = /<script id="__farm_route_slots_data__"[^>]*>([^<]*)<\/script>/.exec(html);
      const payload = JSON.parse(slots?.[1] ?? "[]") as Array<{
        name: string;
        ownerPattern: string;
        pattern: string;
        interception: boolean;
      }>;
      return payload
        .filter((slot) => slot.interception)
        .map(({ name, ownerPattern, pattern }) => ({ name, ownerPattern, pattern }));
    };

    // The browser names the page it navigates from by its URL, base path included.
    expect(await interceptions({ "X-Farm-Intercept-From": "/console/feed" })).toEqual([
      { name: "modal", ownerPattern: "/feed", pattern: "/login" },
    ]);
    expect(await interceptions()).toEqual([]);
    // A page outside the slot's owner opens nothing.
    expect(await interceptions({ "X-Farm-Intercept-From": "/console/login" })).toEqual([]);
  } finally {
    // Windows refuses to remove the output while the server still holds it as its cwd.
    await server.stop();
  }
}, 120_000);
