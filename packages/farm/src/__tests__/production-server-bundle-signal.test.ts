import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";

// StyleX (@farm.js/stylex) puts the styles of server components into the client's stylesheet, so
// its client build waits here for the server's modules.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

/** Builds a one-page app whose client build writes its files once the server bundle has settled. */
async function buildApp(page: string): Promise<string[]> {
  const root = mkdtempSync(path.join(packageRoot, ".tmp-server-bundle-signal-"));
  roots.push(root);
  mkdirSync(path.join(root, "src/app"), { recursive: true });
  mkdirSync(path.join(root, "node_modules/@farm.js"), { recursive: true });
  symlinkSync(packageRoot, path.join(root, "node_modules/@farm.js/core"), "junction");
  writeFileSync(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  writeFileSync(path.join(root, "src/app/page.tsx"), page);

  const events: string[] = [];
  const observer: Plugin = {
    name: "observer",
    enforce: "pre",
    async load(id) {
      // Longer than the client build takes.
      if (id.endsWith("page.tsx") && this.environment.name === "ssr") {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    },
    buildEnd() {
      if (this.environment.name === "ssr") events.push("server modules");
    },
    async writeBundle() {
      if (this.environment.name !== "client") return;
      const { plugins } = this.environment.config;
      const serverBundle = plugins.find((plugin) => plugin.name === "farm:server-bundle");
      await (serverBundle!.api as { settled: Promise<void> }).settled;
      events.push("client files");
    },
  };
  const config = await resolveConfig(
    {
      root,
      images: { provider: "none" },
      telemetry: false,
      deploy: { target: "node-server" },
      vite: { plugins: [observer] },
    },
    "production",
  );
  try {
    await build(config, { root, preset: "node-server" });
  } catch (error) {
    events.push(`failed: ${(error as Error).message}`);
  }
  return events;
}

describe("farm:server-bundle", () => {
  it("lets a plugin of the client build wait for the server's modules", async () => {
    expect(await buildApp("export default () => <main>page</main>;\n")).toEqual([
      "server modules",
      "client files",
    ]);
  }, 60_000);

  it("settles when the server build fails, so that the build reports why", async () => {
    const events = await buildApp('import "./missing";\nexport default () => <main>page</main>;\n');
    expect(events.at(-1)).toMatch(/^failed: [\s\S]*\.\/missing/);
  }, 60_000);
});
