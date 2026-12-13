// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FARM_MALFORMED_REQUEST_BODY } from "../dev-static";
import { RouteManager } from "../routing/route-manager";
import { createServer } from "../server/create-server";
import { withFarmRequestTracing } from "../vite";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tempDirs = new Set<string>();
const devServers = new Set<ViteDevServer>();

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...devServers].map((server) => server.close()));
  devServers.clear();
  await Promise.all(
    [...tempDirs].map((dir) =>
      fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  tempDirs.clear();
});

describe("dev middleware fast path", () => {
  it("skips resolveTraceUrl in withFarmRequestTracing when no tracing events are active", async () => {
    const resolveTraceUrl = vi.fn(() => new URL("http://localhost/@vite/client"));
    const inner = vi.fn((_req, _res, next) => next());
    const middleware = withFarmRequestTracing(inner, undefined, resolveTraceUrl);
    const next = vi.fn();

    await middleware(
      { url: "/@vite/client", method: "GET", headers: { host: "localhost" } } as any,
      { statusCode: 200, on() {}, once() {}, emit() {} } as any,
      next,
    );

    expect(inner).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
    expect(resolveTraceUrl).not.toHaveBeenCalled();
  });

  it("short-circuits Vite internal and module requests without invoking route matching while preserving 400 validation and HTML/Markdown routes", async () => {
    const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-dev-fast-path-"));
    tempDirs.add(root);
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const pkg of ["react", "react-dom"]) {
      await fs.symlink(
        await fs.realpath(path.join(packageRoot, "node_modules", pkg)),
        path.join(root, "node_modules", pkg),
        "junction",
      );
    }
    await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
    await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      `export default {
  images: { provider: "none" },
  md: true,
};\n`,
    );
    await fs.writeFile(
      path.join(root, "src", "app", "layout.tsx"),
      `import React from "react";
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html><body>{children}</body></html>;
}\n`,
    );
    await fs.writeFile(
      path.join(root, "src", "app", "page.tsx"),
      `import React from "react";
export default function HomePage() {
  return <main>Home</main>;
}\n`,
    );

    const server = await createServer({ root });
    devServers.add(server);
    await server.listen(await getAvailablePort());
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing dev server address");
    const baseUrl = `http://localhost:${address.port}`;

    const matchRedirectSpy = vi.spyOn(RouteManager.prototype, "matchRedirect");
    const matchRouteSpy = vi.spyOn(RouteManager.prototype, "matchRoute");

    // 1. Internal Vite endpoints and /node_modules/* must bypass route/redirect matching.
    const viteClientRes = await fetch(`${baseUrl}/@vite/client`);
    expect(viteClientRes.status).toBe(200);
    await viteClientRes.body?.cancel();

    const nodeModulesRes = await fetch(`${baseUrl}/node_modules/.vite/deps/__missing__.js`);
    await nodeModulesRes.body?.cancel();

    const encodedFsRes = await fetch(`${baseUrl}/@fs/nonexistent%20dir/file.ts`);
    await encodedFsRes.body?.cancel();

    expect(matchRedirectSpy).not.toHaveBeenCalled();
    expect(matchRouteSpy).not.toHaveBeenCalled();

    // 2. Malformed percent-encoding under /@ must still be rejected with 400.
    const malformedRes = await fetch(`${baseUrl}/@foo/%ZZ`);
    expect(malformedRes.status).toBe(400);
    expect(await malformedRes.text()).toBe(FARM_MALFORMED_REQUEST_BODY);

    // 3. Vite module requests under /src/ must skip matchRedirect and markdown Link matchRoute.
    const moduleRes = await fetch(`${baseUrl}/src/app/page.tsx`, {
      headers: { "sec-fetch-dest": "script" },
    });
    expect(moduleRes.status).toBe(200);
    await moduleRes.body?.cancel();
    expect(matchRedirectSpy).not.toHaveBeenCalled();
    expect(matchRouteSpy).not.toHaveBeenCalled();

    // 4. Ordinary page and Markdown mirror requests continue to work.
    const pageRes = await fetch(`${baseUrl}/`, { headers: { accept: "text/html" } });
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get("link")).toContain('rel="alternate"; type="text/markdown"');
    expect(await pageRes.text()).toContain("Home");

    const mdRes = await fetch(`${baseUrl}/index.md`);
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("content-type")).toContain("text/markdown");
    expect(await mdRes.text()).toContain("Home");
  });
});
