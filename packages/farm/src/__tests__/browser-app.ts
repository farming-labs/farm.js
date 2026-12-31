import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { afterAll, afterEach } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import type { FarmConfig } from "../types";
import { getAvailablePort } from "./dev-server-port";
import {
  createProductionFixture,
  resolveInstalledChromiumExecutable,
} from "./production-prebuilt-ssr-fixture";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const closers: (() => Promise<unknown>)[] = [];

let keepsApps = false;

async function closeApps() {
  for (const close of closers.splice(0).reverse()) await close();
}

afterEach(() => (keepsApps ? undefined : closeApps()));

/** Called in a `describe` whose tests share the app that its `beforeAll` starts. */
export function keepBrowserApps(): void {
  keepsApps = true;
  afterAll(closeApps);
}

async function serve(
  root: string,
  mode: "development" | "production",
  serverComponents?: true,
  config: FarmConfig = {},
) {
  const options = {
    ...config,
    root,
    images: { provider: "none" as const },
    telemetry: false,
    serverComponents,
  };
  if (mode === "development") {
    const server = await createServer(options);
    closers.push(() => server.close());
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    return `http://localhost:${address.port}`;
  }
  const resolved = await resolveConfig({ ...options, srcDir: "src" }, "production");
  await build(resolved, { root, preset: "node-server" });
  const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
  closers.push(() => server.stop());
  return server.origin;
}

/**
 * Serves an app of these files and opens a browser tab for it. Null when there is no browser to test
 * with. It all closes after the test, or after a `describe` that called `keepBrowserApps`.
 */
export async function startBrowserApp(
  files: Record<string, string>,
  mode: "development" | "production",
  serverComponents?: true,
  config?: FarmConfig,
) {
  const executablePath = await resolveInstalledChromiumExecutable();
  if (!executablePath) return null;
  const root = await createProductionFixture("browser-app");
  closers.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  // One React for the app and the dev server.
  for (const name of ["react", "react-dom"]) {
    const target = await fs.realpath(path.join(packageRoot, "node_modules", name));
    await fs.symlink(target, path.join(root, "node_modules", name), "junction");
  }
  const origin = await serve(root, mode, serverComponents, config);
  const browser = await chromium.launch({ headless: true, executablePath });
  closers.push(() => browser.close());
  const tab = await browser.newPage();
  const documents: string[] = [];
  tab.on("request", (request) => {
    if (request.isNavigationRequest()) documents.push(request.url());
  });
  return { tab, origin, documents };
}
