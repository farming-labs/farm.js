// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const servers = new Set<ViteDevServer>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.close()));
  servers.clear();
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

async function writeModule(root: string, relativePath: string, source: string): Promise<string> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, source);
  return filePath;
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("condition was not met in time");
}

async function startProject(pageSource: string) {
  // The real path: macOS links the temp directory, and Vite's module ids use the target.
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-async-island-hmr-")),
  );
  temporaryRoots.add(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // Island boundaries import Farm's isolated-boundary runtime.
  await fs.symlink(
    await fs.realpath(packageRoot),
    path.join(root, "node_modules", "@farm.js", "core"),
    "junction",
  );
  for (const pkg of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
      path.join(root, "node_modules", pkg),
      "junction",
    );
  }
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await writeModule(
    root,
    "src/app/layout.tsx",
    `import React from "react";
export default function Layout({ children }) { return <>{children}</>; }`,
  );
  await writeModule(
    root,
    "src/app/counter.tsx",
    `"use client";
import React from "react";
export function Counter({ start, children }) { return <button>{start}{children}</button>; }`,
  );
  // A server component between the page and the client boundary. `hydrate = true` below the page
  // keeps the boundary from becoming an island.
  const wrapper = await writeModule(
    root,
    "src/app/wrapper.tsx",
    `import React from "react";
import { Counter } from "./counter";
export const hydrate = true;
export function Wrapper() { return <Counter start={1} />; }`,
  );
  const page = await writeModule(root, "src/app/page.tsx", pageSource);

  const server = await createServer({ root, images: { provider: "none" } });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  const origin = `http://localhost:${address.port}`;
  const hasIsland = async () => (await (await fetch(origin)).text()).includes("<f-island");
  return { server, wrapper, page, hasIsland };
}

const asyncPage = `import React from "react";
import { Wrapper } from "./wrapper";
export default async function Page() { await Promise.resolve(); return <main><Wrapper /></main>; }`;

describe("development async-owner islands across edits", () => {
  it("picks up a client boundary that another file makes eligible", async () => {
    const { server, wrapper, hasIsland } = await startProject(asyncPage);
    expect(await hasIsland()).toBe(false);

    // Neither the page nor the client component changes, but the boundary
    // is an island now and must be re-transformed.
    await fs.writeFile(
      wrapper,
      `import React from "react";
import { Counter } from "./counter";
export function Wrapper() { return <Counter start={1} />; }`,
    );
    server.watcher.emit("change", wrapper);
    await waitFor(hasIsland);
  }, 60_000);

  it("makes a table the island once its row becomes a client component", async () => {
    const { server, wrapper, page, hasIsland } = await startProject(asyncPage);
    const save = async (file: string, source: string) => {
      await fs.writeFile(file, source);
      server.watcher.emit("change", file);
    };
    const row = (directive: string) => `${directive}import React from "react";
export function Wrapper() { return <tr><td>row</td></tr>; }`;
    await save(wrapper, row(""));
    await save(
      page,
      `import React from "react";
import { Wrapper } from "./wrapper";
export default async function Page() { return <table><tbody><Wrapper /></tbody></table>; }`,
    );
    const address = server.httpServer!.address() as { port: number };
    const html = async () => (await fetch(`http://localhost:${address.port}`)).text();
    await waitFor(async () => (await html()).includes("<table><tbody><tr><td>row"));
    expect(await hasIsland()).toBe(false);

    // The page, whose source stays the same, must be transformed again.
    await save(wrapper, row('"use client";\n'));
    await waitFor(async () => /<f-island[^>]*><table><tbody><tr>/.test(await html()));
  }, 60_000);

  it("makes a list the island once a server component puts its children or its client component there", async () => {
    const { server, wrapper, page } = await startProject(asyncPage);
    const save = async (file: string, source: string) => {
      await fs.writeFile(file, source);
      server.watcher.emit("change", file);
    };
    const address = server.httpServer!.address() as { port: number };
    const html = async () => (await fetch(`http://localhost:${address.port}`)).text();
    const parts = (list: string, item: string) => `import React from "react";
import { Counter } from "./counter";
export const List = ({ children }) => <${list}>{children}</${list}>;
export const Item = () => <${item}><Counter start={2} /></${item}>;`;
    await save(wrapper, parts("section", "li"));
    await fs.writeFile(path.join(path.dirname(page), "ui.ts"), 'export * from "./wrapper";\n');
    await save(
      page,
      `import React from "react";
import { Counter } from "./counter";
import { Item, List } from "./ui";
export default async function Page() {
  return <><List><Counter start={1} /></List><ol><Item /></ol></>;
}`,
    );
    await waitFor(async () => /<section><f-island[^>]*><button>1/.test(await html()));
    expect(await html()).toMatch(/<ol><li><f-island[^>]*><button>2/);

    // The page, whose source stays the same, must be transformed again after each edit.
    await save(wrapper, parts("ul", "li"));
    await waitFor(async () => /<f-island[^>]*><ul><button>1/.test(await html()));
    await save(wrapper, parts("ul", "a"));
    await waitFor(async () => /<f-island[^>]*><ol><a><button>2/.test(await html()));
    await save(wrapper, parts("section", "li"));
    await waitFor(async () => /<section><f-island[^>]*><button>1/.test(await html()));
  }, 90_000);
});
