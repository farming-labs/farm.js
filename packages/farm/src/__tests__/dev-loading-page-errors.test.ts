// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../server/create-server";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";

/**
 * `farm dev` streams a page below its loading.tsx. One that threw kept the loading state on screen
 * for good, with the error in the terminal only, while production answers with error.tsx.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const servers = new Set<ViteDevServer>();

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...servers].map((server) => server.close()));
  servers.clear();
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

const later = "await new Promise((resolve) => setTimeout(resolve, 50));";
const files: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <div id='layout'>{children}</div>; }",
  "src/app/page.tsx": "export default function Page() { return <main>home</main>; }",
  "src/app/loading.tsx": "export default function Loading() { return <p>loading</p>; }",
  "src/app/shop/error.tsx": `export default function ErrorPage({ error, path }) {
  return <h1>{\`\${path}: \${error.message}\`}</h1>;
}`,
  "src/app/shop/now/page.tsx":
    'export default function Page() { throw new Error("failed at once"); }',
  "src/app/shop/later/page.tsx": `export default async function Page() { ${later} throw new Error("failed later"); }`,
  "src/app/shop/child/page.tsx": `async function Child() { ${later} throw new Error("child failed"); }
export default function Page() { return <main>around the child <Child /></main>; }`,
  "src/app/shop/own/page.tsx": `import { Suspense } from "react";
async function Child() { ${later} throw new Error("child failed"); }
export default function Page() {
  return <main>kept <Suspense fallback={<i>own fallback</i>}><Child /></Suspense></main>;
}`,
  "src/app/plain/page.tsx": `export default async function Page() { ${later} throw new Error("failed later"); }`,
};

async function startApp(serverComponents: boolean) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-loading-errors-"));
  temporaryRoots.add(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  const server = await createServer({
    root,
    images: { provider: "none" },
    telemetry: false,
    ...(serverComponents ? { serverComponents: true } : {}),
  });
  servers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  return async (pathname: string) => {
    const response = await fetch(`http://localhost:${address.port}${pathname}`);
    return { status: response.status, html: await response.text() };
  };
}

describe("a page that throws below loading.tsx in farm dev", () => {
  for (const [name, serverComponents] of [
    ["the default engine", false],
    ["islands mode", true],
  ] as const) {
    it(`shows the error page in ${name}`, async () => {
      vi.spyOn(logger, "error").mockImplementation(() => {});
      const get = await startApp(serverComponents);

      // Nothing was sent yet: the answer is production's.
      const now = await get("/shop/now");
      expect(now.status).toBe(500);
      expect(now.html).toContain("<h1>/shop/now: failed at once</h1>");
      expect(now.html).not.toContain("loading</p>");

      // The loading state was sent, so the error page replaces it in the document.
      for (const [pathname, message] of [
        ["/shop/later", "failed later"],
        ["/shop/child", "child failed"],
      ]) {
        const late = await get(pathname);
        expect(late.status, pathname).toBe(200);
        expect(late.html, pathname).toContain(
          `<template id="__farm_late_not_found__"><h1>${pathname}: ${message}</h1></template>`,
        );
      }

      // Without an error.tsx, Farm.js's own error page.
      expect((await get("/plain")).html).toMatch(
        /<template id="__farm_late_not_found__">[^]*Internal Server Error[^]*<\/template>/,
      );

      // A page's own <Suspense> keeps the page around what failed.
      const own = await get("/shop/own");
      expect(own.status).toBe(200);
      expect(own.html).toContain("own fallback");
      expect(own.html).not.toContain("__farm_late_not_found__");
    }, 60_000);
  }
});
