// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import type { FarmThemeConfig } from "../theme/types";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let root: string;
let server: ViteDevServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function readPageData(theme: FarmThemeConfig | undefined, cookie: string) {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-page-data-theme-"));
  await fs.mkdir(path.join(root, "node_modules"));
  for (const dependency of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", dependency)),
      path.join(root, "node_modules", dependency),
      "junction",
    );
  }
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await fs.mkdir(path.join(root, "src/app"), { recursive: true });
  await fs.writeFile(
    path.join(root, "src/app/page.tsx"),
    `import React from "react";
export default function Page() {
  return <main>home</main>;
}`,
  );
  server = await createServer({ root, images: { provider: "none" }, ...(theme ? { theme } : {}) });
  const port = await getAvailablePort();
  await server.listen(port);
  const response = await fetch(`http://localhost:${port}/__farm/page-data?path=/`, {
    headers: { cookie },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { theme?: string };
}

describe("development page-data theme", () => {
  it("names the theme the fragment was rendered with, for useTheme to hydrate with", async () => {
    expect(await readPageData({ default: "light" }, "farm-theme=dark")).toMatchObject({
      theme: "dark",
    });
  });

  it("leaves it out without the theme config", async () => {
    expect(await readPageData(undefined, "farm-theme=dark")).not.toHaveProperty("theme");
  });
});
