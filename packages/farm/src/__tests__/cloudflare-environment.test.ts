// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { selectFarmCloudflareEnvironment } from "../cloudflare-environment";
import { resolveConfig } from "../config";

/**
 * Nitro copies the environments of the app's Wrangler config into the one it generates, and
 * Wrangler refuses to deploy a generated config that has any.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const generated = {
  main: "index.mjs",
  assets: { binding: "ASSETS", directory: "../public", run_worker_first: ["/api/*"] },
  compatibility_date: "2026-06-01",
  compatibility_flags: ["nodejs_compat"],
  no_bundle: true,
  rules: [{ type: "ESModule", globs: ["**/*.mjs"] }],
};

function select(
  config: Record<string, unknown>,
  options: Partial<Parameters<typeof selectFarmCloudflareEnvironment>[1]> = {},
) {
  const messages: string[] = [];
  const log = (message: string) => void messages.push(message);
  const selected = selectFarmCloudflareEnvironment(config, {
    logger: { info: log, warn: log },
    ...options,
  });
  return { selected, messages };
}

describe("the Wrangler config of one environment", () => {
  it("has what the environment sets and inherits, and what the build generated", () => {
    const { selected, messages } = select(
      {
        ...generated,
        name: "shop",
        route: "shop.example.com/*",
        observability: { enabled: true },
        vars: { MODE: "production" },
        kv_namespaces: [{ binding: "CACHE", id: "production" }],
        triggers: { crons: ["0 5 * * *", "0 1 * * *"] },
        env: {
          staging: {
            main: "ignored.ts",
            routes: ["staging.example.com/*"],
            vars: { MODE: "staging" },
            compatibility_flags: ["my_flag"],
            triggers: { crons: ["0 2 * * *"] },
            assets: { directory: "ignored", not_found_handling: "404-page" },
          },
          production: {},
        },
      },
      {
        environment: "staging",
        added: { triggers: { crons: ["0 5 * * *"] }, d1_databases: [{ binding: "DB" }] },
        crons: ["0 5 * * *", "0 6 * * *"],
      },
    );

    expect(selected).toEqual({
      ...generated,
      name: "shop-staging",
      topLevelName: "shop",
      targetEnvironment: "staging",
      definedEnvironments: ["staging", "production"],
      routes: ["staging.example.com/*"],
      observability: { enabled: true },
      vars: { MODE: "staging" },
      d1_databases: [{ binding: "DB" }],
      compatibility_flags: ["my_flag", "nodejs_compat"],
      triggers: { crons: ["0 5 * * *", "0 2 * * *", "0 6 * * *"] },
      assets: { binding: "ASSETS", directory: "../public", not_found_handling: "404-page" },
    });
    expect(messages).toEqual([expect.stringContaining("sets kv_namespaces at the top level")]);
  });

  it("is the top level's without CLOUDFLARE_ENV, and says so to Wrangler", () => {
    const config = { ...generated, name: "shop", env: { staging: { name: "shop-next" } } };
    const { selected, messages } = select(config);
    expect(selected).toEqual({ ...generated, name: "shop", targetEnvironment: "top-level" });
    expect(messages).toEqual([expect.stringContaining("(staging), set CLOUDFLARE_ENV")]);
    expect(select(config, { environment: "staging" }).selected.name).toBe("shop-next");
    expect(() => select(config, { environment: "stagin" })).toThrow(/"stagin".*It has: staging/);
  });

  it("stays as it is when the app has no environments", () => {
    const config = { ...generated, name: "shop" };
    expect(select(config, { environment: "staging" })).toEqual({ selected: config, messages: [] });
  });

  it("waits for a choice on Pages, where the branch decides between two", () => {
    const pages = { name: "site", pages_build_output_dir: "..", vars: { MODE: "preview" } };
    const config = { ...pages, env: { production: { vars: { MODE: "production" } } } };
    const { selected, messages } = select(config);
    expect(selected).toBe(config);
    expect(messages).toEqual([expect.stringContaining("Set CLOUDFLARE_ENV")]);
    expect(select(config, { environment: "preview" }).selected).toEqual(pages);
    expect(select(config, { environment: "production" }).selected).toEqual({
      ...pages,
      vars: { MODE: "production" },
    });
  });
});

describe("a Workers build of an app with environments", () => {
  it("deploys with Wrangler as the environment that CLOUDFLARE_ENV names", async () => {
    const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-cloudflare-environment-"));
    cleanups.push(() =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
    const files = {
      "package.json": '{"name":"cf-environment","type":"module","private":true}',
      "wrangler.jsonc": `{
  // Production is the top level.
  "name": "shop",
  "vars": { "MODE": "production" },
  "env": { "staging": { "vars": { "MODE": "staging" } } }
}`,
      "src/app/layout.tsx":
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
      "src/app/page.tsx": `export const dynamic = "force-dynamic";
export default function Page() { return <main>{process.env.MODE}</main>; }`,
    };
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    }
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    vi.stubEnv("CLOUDFLARE_ENV", "staging");
    const config = await resolveConfig(
      { root, srcDir: "src", telemetry: false, images: { provider: "none" } } as any,
      "production",
    );
    await build(config, { root, preset: "cloudflare-module" });

    // `--dry-run` reads and bundles as a deployment does, and uploads nothing.
    const wrangler = path.join(packageRoot, "../farm-cf-agent/node_modules/wrangler");
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [path.join(wrangler, "bin/wrangler.js"), "deploy", "--dry-run", "--env", "staging"],
      { cwd: root, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" } },
    );
    expect(stripVTControlCharacters(stdout)).toMatch(/env\.MODE \("staging"\)/);
  }, 120_000);
});
