import { createHash, createHmac } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import { expect } from "vitest";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export async function createProductionFixture(name = "production-prebuilt-ssr"): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, `.tmp-${name}-`));

  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), {
    recursive: true,
  });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
  await fs.mkdir(path.join(root, "src", "lib"), { recursive: true });
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ private: true, type: "module" }, null, 2),
  );
  await fs.writeFile(path.join(root, "src", "app", "globals.css"), "");
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    `
export default function RootLayout({ children }) {
  return <html><body>{children}</body></html>;
}
`.trim(),
  );
  await fs.writeFile(path.join(root, "src", "app", "prebuilt-ssr-marker.txt"), "copied SSR asset");
  await fs.writeFile(
    path.join(root, "src", "lib", "alias-marker.ts"),
    `export const aliasMarker = "src alias resolved";`,
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    `
import markerAsset from "./prebuilt-ssr-marker.txt?url";
import { aliasMarker } from "@/lib/alias-marker";

export default function Page() {
  return <main data-prebuilt-ssr="ready" data-marker-asset={markerAsset}>prebuilt SSR output: {aliasMarker}</main>;
}
`.trim(),
  );

  return root;
}

export function isolatedParityCounterSource(version: string): string {
  return `
"use client";

import { useState } from "react";

export default function LiveCounter({ name }) {
  const [count, setCount] = useState(0);
  return (
    <button data-live-counter={name} onClick={() => setCount((value) => value + 1)}>
      ${version}:{name}:{count}
    </button>
  );
}
`.trim();
}

export async function createIsolatedParityFixture(
  options: { ssg?: boolean } = {},
): Promise<string> {
  const root = await createProductionFixture();
  await fs.writeFile(
    path.join(root, "src", "lib", "server-sentinel.ts"),
    `export const serverSentinel = "SERVER_LAYOUT_SENTINEL_ISOLATED_PARITY";`,
  );
  await fs.mkdir(path.join(root, "src", "components"), { recursive: true });
  await fs.writeFile(
    path.join(root, "src", "components", "live-counter.tsx"),
    isolatedParityCounterSource("before"),
  );
  await fs.writeFile(
    path.join(root, "src", "components", "stable-counter.tsx"),
    `
"use client";

import { useState } from "react";

export default function StableCounter() {
  const [count, setCount] = useState(0);
  return <button data-stable-counter onClick={() => setCount((value) => value + 1)}>stable:{count}</button>;
}
`.trim(),
  );
  // `export *` keeps this boundary route-wide: its export names live in another module.
  await fs.writeFile(
    path.join(root, "src", "components", "fallback-counter.tsx"),
    `
"use client";

export * from "./fallback-counter-implementation";
`.trim(),
  );
  await fs.writeFile(
    path.join(root, "src", "components", "fallback-counter-implementation.tsx"),
    `
"use client";

import { useState } from "react";

export function FallbackCounter() {
  const [count, setCount] = useState(0);
  return <button data-fallback-counter onClick={() => setCount((value) => value + 1)}>fallback:{count}</button>;
}
`.trim(),
  );
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    `
import LiveCounter from "../components/live-counter";
import StableCounter from "../components/stable-counter";
import { serverSentinel } from "../lib/server-sentinel";

export default function RootLayout({ children }) {
  return (
    <section data-parity-layout data-server-sentinel={serverSentinel}>
      <LiveCounter name="first" />
      <LiveCounter name="second" />
      <StableCounter />
      {children}
    </section>
  );
}
`.trim(),
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    `${options.ssg ? "export const ssg = true;\n\n" : ""}export default function Page() { return <main data-parity-page>Parity page <a href="/fallback" data-nav-fallback>Fallback</a></main>; }`,
  );
  await fs.mkdir(path.join(root, "src", "app", "fallback"), { recursive: true });
  await fs.writeFile(
    path.join(root, "src", "app", "fallback", "page.tsx"),
    `
import { FallbackCounter } from "../../components/fallback-counter";

${options.ssg ? "export const ssg = true;" : ""}
export const island = "interaction";

export default function FallbackPage() {
  return <main data-fallback-page><FallbackCounter /><a href="/" data-nav-home>Home</a></main>;
}
`.trim(),
  );
  return root;
}

type IsolatedBoundaryMetadata = {
  reference: string;
  exportName: string;
  strategy: string;
};

export function readIsolatedBoundaryMetadata(html: string): IsolatedBoundaryMetadata[] {
  const readAttribute = (attributes: string, name: string) =>
    attributes.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
  return Array.from(html.matchAll(/<f-island\b([^>]*)>/g), ([, attributes]) => ({
    reference: readAttribute(attributes, "src"),
    exportName: readAttribute(attributes, "export"),
    strategy: readAttribute(attributes, "strategy"),
  }));
}

export const isolatedParityMetadata: IsolatedBoundaryMetadata[] = [
  {
    reference: "/src/components/live-counter.tsx",
    exportName: "default",
    strategy: "load",
  },
  {
    reference: "/src/components/live-counter.tsx",
    exportName: "default",
    strategy: "load",
  },
  {
    reference: "/src/components/stable-counter.tsx",
    exportName: "default",
    strategy: "load",
  },
];

export async function linkReact18(root: string): Promise<void> {
  const fixtureModules = path.resolve(packageRoot, "../../examples/simple-demo/node_modules");
  let reactPath: string;
  let reactDOMPath: string;

  try {
    [reactPath, reactDOMPath] = await Promise.all([
      fs.realpath(path.join(fixtureModules, "react")),
      fs.realpath(path.join(fixtureModules, "react-dom")),
    ]);
  } catch {
    throw new Error("React 18 compatibility fixture dependencies are missing");
  }

  await fs.symlink(reactPath, path.join(root, "node_modules", "react"), "junction");
  await fs.symlink(reactDOMPath, path.join(root, "node_modules", "react-dom"), "junction");
}

/** The client entry and the chunks it imports statically, which run before it. */
export async function readClientBundle(root: string): Promise<string> {
  const clientDir = path.join(root, ".farm", "client");
  const entries = await fs.readdir(clientDir);
  const fingerprinted = entries.find((name) => /^farm-client-h[0-9a-f]+\.js$/.test(name));
  const manifest = JSON.parse(
    await fs.readFile(path.join(root, ".farm", "client-module-preloads.json"), "utf8"),
  ) as { files: string[]; entry: number[] } | null;
  const files = [
    fingerprinted ?? "farm-client.js",
    ...(manifest?.entry ?? []).map((index) => manifest!.files[index]!),
  ];
  const contents = await Promise.all(
    files.map((file) => fs.readFile(path.join(clientDir, file), "utf8")),
  );
  return contents.join("\n");
}

/** The client route table chunk, which the entry imports on the first navigation. */
export async function readClientRouteTableChunk(root: string): Promise<string> {
  const chunksDir = path.join(root, ".farm", "client", "chunks");
  const table = (await fs.readdir(chunksDir)).find((name) =>
    /^farm-client-routes-h[0-9a-f]+\.js$/.test(name),
  );
  if (!table) throw new Error("the client build wrote no route table chunk");
  return fs.readFile(path.join(chunksDir, table), "utf8");
}

export async function readAllClientJavaScript(root: string): Promise<string> {
  const readDirectory = async (clientDir: string): Promise<string> => {
    const entries = await fs.readdir(clientDir, { withFileTypes: true });
    const contents = await Promise.all(
      entries.map(async (entry) => {
        const entryPath = path.join(clientDir, entry.name);
        if (entry.isDirectory()) return readDirectory(entryPath);
        return entry.name.endsWith(".js") ? fs.readFile(entryPath, "utf8") : "";
      }),
    );
    return contents.join("\n");
  };
  return readDirectory(path.join(root, ".farm", "client"));
}

/**
 * The browser halves of these tests run only where Chromium is installed. CI
 * sets FARM_REQUIRE_TEST_BROWSER=1 in the job that installs it, so a missing
 * browser fails there instead of skipping those assertions unnoticed.
 */
export async function resolveInstalledChromiumExecutable(): Promise<string | null> {
  const configured = process.env.FARM_TEST_CHROMIUM_EXECUTABLE_PATH;
  if (configured) return configured;

  try {
    const executablePath = chromium.executablePath();
    await fs.access(executablePath);
    return executablePath;
  } catch (error) {
    if (process.env.FARM_REQUIRE_TEST_BROWSER === "1") {
      throw Object.assign(
        new Error(
          "Chromium is required when FARM_REQUIRE_TEST_BROWSER=1. Install it with `pnpm exec playwright install chromium` or set FARM_TEST_CHROMIUM_EXECUTABLE_PATH.",
        ),
        { cause: error },
      );
    }
    return null;
  }
}

/**
 * The hydration mismatches React reports on a page: in production, minified errors #418 to #425,
 * after which React throws the server's HTML away and renders the tree on the client.
 */
export function collectHydrationErrors(page: Page): string[] {
  const errors: string[] = [];
  const record = (message: string) => {
    if (/hydrat|react error #4(1[89]|2[0-5])\b/i.test(message)) errors.push(message);
  };
  page.on("pageerror", (error) => record(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") record(message.text());
  });
  return errors;
}

/** The header Farm Infra signed manifest requests with, which once unlocked a full view. */
export function legacyFarmInfraSignature(key: string) {
  const timestamp = Math.floor(Date.now() / 1000);
  const secret = createHash("sha256").update(key).digest("hex");
  const hmac = createHmac("sha256", secret).update(`farmjs-manifest-v1\n${timestamp}`);
  return `t=${timestamp}, v1=${hmac.digest("hex")}`;
}

export async function runProductionRequest(
  serverDir: string,
  assertion: (response: Response) => Promise<void>,
  pathname = "/",
  requestInit?: RequestInit,
  env: Record<string, string | undefined> = {},
): Promise<void> {
  const production = await startProductionServer(serverDir, { env });
  try {
    const response = await fetch(`${production.origin}${pathname}`, requestInit);
    try {
      await assertion(response);
    } catch (error) {
      throw new Error(`${String(error)}\nProduction output:\n${production.output()}`);
    }
  } finally {
    await production.stop();
  }
}

export async function readJavaScriptOutput(dir: string, extensions = [".mjs"]): Promise<string> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const contents = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) return readJavaScriptOutput(entryPath, extensions);
      return extensions.some((extension) => entry.name.endsWith(extension))
        ? fs.readFile(entryPath, "utf8")
        : "";
    }),
  );
  return contents.join("\n");
}

export async function containsFileWithContent(dir: string, expected: string): Promise<boolean> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await containsFileWithContent(entryPath, expected)) return true;
    } else if ((await fs.readFile(entryPath, "utf8")) === expected) {
      return true;
    }
  }
  return false;
}

export async function expectNitroFallback(root: string): Promise<void> {
  const serverDir = path.join(root, ".farm", ".output", "server");
  const serverPackage = await fs
    .readFile(path.join(serverDir, "package.json"), "utf8")
    .then((contents) => JSON.parse(contents))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return {};
      throw error;
    });
  expect(serverPackage.imports?.["#farm-ssr-entry"]).toBeUndefined();
  await expect(fs.access(path.join(serverDir, "farm-ssr"))).rejects.toThrow();
  await expect(fs.readFile(path.join(serverDir, "index.mjs"), "utf8")).resolves.not.toContain(
    "#farm-ssr-entry",
  );
}
