// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import { createServer } from "../server/create-server";
import { setFarmTrailingSlashPreference } from "../trailing-slash";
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

async function writeModule(root: string, relativePath: string, source: string): Promise<void> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, source);
}

async function startApp(
  config = `{ basePath: "/app", images: { provider: "none" } }`,
): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-development-base-path-"));
  temporaryRoots.add(root);

  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  for (const pkg of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
      path.join(root, "node_modules", pkg),
      "junction",
    );
  }
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await fs.writeFile(path.join(root, "farm.config.ts"), `export default ${config};`);
  await writeModule(
    root,
    "src/app/layout.tsx",
    `import React from "react";
export default function Layout({ children }) { return <>{children}</>; }`,
  );
  await writeModule(
    root,
    "src/app/page.tsx",
    `import React from "react";
export default function Page() { return <main>home page</main>; }`,
  );
  await writeModule(
    root,
    "src/app/about/page.tsx",
    `import React from "react";
export default function Page() { return <main>about page</main>; }`,
  );
  await writeModule(
    root,
    "src/app/broken/page.tsx",
    `export default function Page() { throw new Error("broken page"); }`,
  );

  const server = await createServer({ root });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return `http://localhost:${address.port}`;
}

describe("development basePath routing", () => {
  it("returns home from the error page below the configured basePath", async () => {
    const origin = await startApp();
    const response = await fetch(`${origin}/app/broken`, { headers: { accept: "text/html" } });
    expect(response.status).toBe(500);
    expect(await response.text()).toContain('href="/app" data-farm-error-home');
  });

  it("renders pages and page data under the configured basePath", async () => {
    const origin = await startApp();

    for (const [pathname, text] of [
      ["/app", "home page"],
      ["/app/about", "about page"],
    ]) {
      const response = await fetch(`${origin}${pathname}`, { redirect: "manual" });
      expect(response.status, pathname).toBe(200);
      expect(await response.text(), pathname).toContain(text);
    }

    const trailingSlash = await fetch(`${origin}/app/`, { redirect: "manual" });
    expect(trailingSlash.status).toBe(308);
    expect(trailingSlash.headers.get("location")).toBe("/app");

    // The default not-found page links home; that link must be the URL the server answers.
    const notFound = await fetch(`${origin}/app/missing`, { redirect: "manual" });
    expect(notFound.status).toBe(404);
    const homeHref = /<a[^>]*href="([^"]+)"/.exec(await notFound.text())?.[1];
    expect(homeHref).toBe("/app");
    const home = await fetch(`${origin}${homeHref}`, { redirect: "manual" });
    expect(home.status).toBe(200);

    const pageData = await fetch(
      `${origin}/__farm/page-data?path=${encodeURIComponent("/app/about")}`,
      { headers: { Accept: "application/json", "X-Farm-SPA": "1" } },
    );
    expect(pageData.status).toBe(200);
    expect(await pageData.text()).toContain("about page");
  }, 30_000);

  it("redirects to the trailing-slash root before any page has rendered", async () => {
    // A fresh dev server has rendered nothing, so nothing has published the app's trailingSlash
    // the way a page render does.
    setFarmTrailingSlashPreference(false);
    const origin = await startApp(
      `{ basePath: "/app", trailingSlash: true, images: { provider: "none" }, redirects: [{ source: "/old", destination: "/", permanent: false }] }`,
    );

    // The first request: a config redirect to the app root lands on the URL the app answers,
    // not on "/app", which would 308 to "/app/".
    const redirect = await fetch(`${origin}/app/old/`, { redirect: "manual" });
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get("location")).toBe("/app/");
    const home = await fetch(`${origin}/app/`, { redirect: "manual" });
    expect(home.status).toBe(200);
  }, 30_000);
});
