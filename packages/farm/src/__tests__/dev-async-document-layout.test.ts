// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";

/**
 * Development cannot call an async layout to see whether it returns `<html>`, so it learned that
 * from the first render of each route, after Farm's own shell had gone out: the first request for
 * every page nested the app's document in that shell, and lost what it sets on `<html>` and
 * `<body>`.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let server: ViteDevServer | undefined;
let root: string | undefined;

afterEach(async () => {
  await server?.close();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  server = root = undefined;
});

describe("an async layout that renders the document", () => {
  it.each([
    { name: "the root layout", layout: "layout.tsx", about: "about" },
    {
      name: "a layout under a dynamic segment",
      layout: "[lang]/layout.tsx",
      about: "[lang]/about",
    },
  ])(
    "$name owns the first response of each page",
    async ({ layout, about }) => {
      root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-dev-async-document-"));
      await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
      await fs.symlink(
        packageRoot,
        path.join(root, "node_modules", "@farm.js", "core"),
        "junction",
      );
      for (const name of ["react", "react-dom"]) {
        await fs.symlink(
          await fs.realpath(path.join(packageRoot, "node_modules", name)),
          path.join(root, "node_modules", name),
          "junction",
        );
      }
      const files: Record<string, string> = {
        "package.json": '{"type":"module","private":true}',
        [`src/app/${layout}`]: `export default async function Layout({ children }) {
  await Promise.resolve();
  return <html lang="fr"><body className="app"><nav>Menu</nav>{children}</body></html>;
}`,
        [`src/app/${path.posix.dirname(about)}/page.tsx`]:
          "export default function Home() { return <h1>Home</h1>; }",
        [`src/app/${about}/page.tsx`]: "export default function About() { return <h1>About</h1>; }",
      };
      for (const [relativePath, source] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
        await fs.writeFile(path.join(root, relativePath), source);
      }
      server = await createServer({ root, images: { provider: "none" }, telemetry: false });
      await server.listen(await getAvailablePort());
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") throw new Error("Missing dev server address");
      const base = `http://localhost:${address.port}${layout.startsWith("[") ? "/fr" : ""}`;

      for (const [url, heading] of [
        [base, "Home"],
        [`${base}/about`, "About"],
      ]) {
        const first = await (await fetch(url!)).text();
        expect(first.match(/<html\b[^>]*>/g)).toHaveLength(1);
        expect(first).toMatch(/<html\b[^>]* lang="fr"/);
        expect(first).toContain('<body class="app">');
        expect(first).toContain(`<h1>${heading}</h1>`);
        // A later request, which knows the route, gets the same document.
        expect(await (await fetch(url!)).text()).toBe(first);
      }
    },
    60_000,
  );
});
