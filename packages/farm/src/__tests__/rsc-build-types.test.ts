// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config";
import { buildFarmRsc } from "../rsc-pipeline";

// `farm build` writes the app's route and API types as it builds, as `farm dev` does; an app on the
// RSC pipeline builds through `buildFarmRsc`, without Farm's own build.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const exampleModules = path.resolve(packageRoot, "../../examples/server-components/node_modules");
const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map((root) => fs.rm(root, { recursive: true, force: true, maxRetries: 10 })),
  );
  roots.clear();
});

const FILES: Record<string, string> = {
  "package.json": '{"name":"rsc-types","version":"1.0.0","type":"module","private":true}',
  "farm.config.ts": `export default { deploymentId: "fixed", serverComponents: { mode: "rsc" } };`,
  "src/app/layout.tsx": `export default function Layout({ children }) {
  return <html><body>{children}</body></html>;
}`,
  "src/app/page.tsx": `export default function Page() { return <main>home</main>; }`,
  "src/app/about/page.tsx": `export default function About() { return <main>about</main>; }`,
  "src/app/api/hello/route.ts": `export function GET() { return Response.json({ hello: "world" }); }`,
};

async function link(root: string, name: string, target: string) {
  const destination = path.join(root, "node_modules", ...name.split("/"));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.symlink(await fs.realpath(target), destination, "junction");
}

async function createApp(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-rsc-types-"));
  roots.add(root);
  await link(root, "@farm.js/core", packageRoot);
  for (const name of [
    "@farm.js/plugin",
    "@vitejs/plugin-rsc",
    "react-server-dom-webpack",
    "react",
    "react-dom",
    "vite",
  ]) {
    await link(root, name, path.join(exampleModules, ...name.split("/")));
  }
  for (const [file, source] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  return root;
}

describe("serverComponents production build", () => {
  it("writes the route and API types", async () => {
    const root = await createApp();
    // As `farm build` runs it: vitest sets NODE_ENV to "test", which builds React's development JSX.
    const nodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const userConfig = await loadConfig(root, undefined, "production");
      await buildFarmRsc(userConfig as Record<string, unknown>, {
        root,
        preset: "node-server",
        outputDir: path.join(".farm", ".output"),
      });
    } finally {
      if (nodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = nodeEnv;
    }

    const routeTypes = await fs.readFile(path.join(root, "src", "farm.d.ts"), "utf8");
    expect(routeTypes).toContain('"/about"');
    const apiClient = await fs.readFile(path.join(root, "src", "lib", "api.generated.ts"), "utf8");
    expect(apiClient).toContain("/api/hello");
  }, 180_000);
});
