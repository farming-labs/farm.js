import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ServerOptions, UserConfig } from "vite";
import { afterEach, expect, it, vi } from "vitest";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function watchOptions(command: "serve" | "build", watch?: ServerOptions["watch"]) {
  const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-polling-"));
  try {
    linkRscFixtureDependencies(root);
    const configure = farmRsc().find((plugin) => plugin.name === "@farm.js/plugin/rsc:config")!
      .config as (config: object, env: object) => Promise<UserConfig>;
    const config = await configure(
      { root, experimental: { serverComponents: true }, server: { watch } },
      { command, mode: command === "serve" ? "development" : "production" },
    );
    return config.server?.watch;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each(["1", "true", "TRUE"])("asks Vite to poll RSC files for %s", async (value) => {
  vi.stubEnv("CHOKIDAR_USEPOLLING", value);
  expect(await watchOptions("serve")).toEqual({ usePolling: true });
  expect(await watchOptions("serve", { interval: 250 })).toEqual({ usePolling: true });
});

it("leaves explicit watcher choices and builds alone", async () => {
  vi.stubEnv("CHOKIDAR_USEPOLLING", "1");
  expect(await watchOptions("serve", null)).toBeUndefined();
  expect(await watchOptions("serve", { usePolling: false })).toBeUndefined();
  expect(await watchOptions("serve", { usePolling: true })).toBeUndefined();
  expect(await watchOptions("build")).toBeUndefined();
});

it.each([undefined, "0", "false"])("leaves the default watcher for %s", async (value) => {
  vi.stubEnv("CHOKIDAR_USEPOLLING", value);
  expect(await watchOptions("serve")).toBeUndefined();
});
