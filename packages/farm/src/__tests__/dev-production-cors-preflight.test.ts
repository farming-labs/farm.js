// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import type { FarmRouteRules } from "../route-rules";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer } from "./production-server";

// The same CORS requests against a dev server and a node-server production build of one app.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const client = "https://client.example";

const routeRules: FarmRouteRules = {
  "/api/open/**": { cors: true },
  "/api/open/partner": {
    cors: { origin: client, methods: ["GET", "DELETE"], headers: ["content-type", "x-token"] },
  },
  "/api/partner/**": { cors: { origin: client, methods: "GET", headers: "x-token" } },
  "/api/partner/public": { cors: true },
  "/api/session": {
    // With credentials, browsers take "*" for a method or header of that name.
    cors: { origin: client, methods: ["DELETE"], headers: ["content-type"] },
    headers: { "Access-Control-Allow-Credentials": "true", "Access-Control-Max-Age": "600" },
  },
};

async function createFixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-dev-production-cors-"));
  const write = async (file: string, source: string) => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  };
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  await write("package.json", '{"private":true,"type":"module"}');
  await write(
    "src/app/layout.tsx",
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  );
  await write("src/app/page.tsx", "export default function Page() { return <main>home</main>; }");
  for (const route of [
    "open/any",
    "open/partner",
    "partner/private",
    "partner/public",
    "session",
  ]) {
    await write(
      `src/app/api/${route}/route.ts`,
      "export function DELETE() { return Response.json({ deleted: true }); }",
    );
  }
  return root;
}

/** What a browser learns from a preflight, `*` or a sorted list for methods and headers. */
async function preflight(origin: string, pathname: string, from = client) {
  const response = await fetch(`${origin}${pathname}`, {
    method: "OPTIONS",
    headers: {
      origin: from,
      "access-control-request-method": "DELETE",
      "access-control-request-headers": "content-type",
    },
  });
  await response.arrayBuffer();
  const list = (name: string) =>
    (response.headers.get(name) ?? "")
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .sort();
  const allowedOrigin = response.headers.get("access-control-allow-origin");
  const headers = list("access-control-allow-headers");
  return {
    status: response.status,
    allowsOrigin: allowedOrigin === "*" || allowedOrigin === from,
    methods: list("access-control-allow-methods"),
    allowsContentType: headers.includes("*") || headers.includes("content-type"),
    credentials: response.headers.get("access-control-allow-credentials"),
    maxAge: response.headers.get("access-control-max-age"),
  };
}

const allowed = { status: 204, allowsOrigin: true, credentials: null, maxAge: null };

describe.each(["development", "production"] as const)("CORS preflights in %s", (mode) => {
  let root = "";
  let origin = "";
  let stop: () => Promise<unknown> = async () => {};

  beforeAll(async () => {
    root = await createFixture();
    const config = await resolveConfig(
      { root, srcDir: "src", routeRules, images: { provider: "none" }, telemetry: false },
      mode,
    );
    if (mode === "development") {
      const port = await getAvailablePort();
      const server = await createServer(config, { port });
      stop = () => server.close();
      await server.listen(port);
      origin = `http://localhost:${port}`;
    } else {
      await build(config, { root, preset: "node-server" });
      const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      stop = () => server.stop();
      origin = server.origin;
    }
  }, 180_000);

  afterAll(async () => {
    await stop();
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("allows only what a rule names", async () => {
    expect(await preflight(origin, "/api/partner/private")).toEqual({
      ...allowed,
      methods: ["get"],
      allowsContentType: false,
    });
    const other = await preflight(origin, "/api/partner/private", "https://other.example");
    expect(other.allowsOrigin).toBe(false);
  });

  it("applies the most specific rule alone", async () => {
    expect(await preflight(origin, "/api/open/partner")).toEqual({
      ...allowed,
      methods: ["delete", "get"],
      allowsContentType: true,
    });
    const other = await preflight(origin, "/api/open/partner", "https://other.example");
    expect(other.allowsOrigin).toBe(false);

    const anywhere = { ...allowed, methods: ["*"], allowsContentType: true };
    expect(await preflight(origin, "/api/open/any", "https://other.example")).toEqual(anywhere);
    expect(await preflight(origin, "/api/partner/public", "https://other.example")).toEqual(
      anywhere,
    );
  });

  it("answers with the CORS headers a rule sets itself", async () => {
    expect(await preflight(origin, "/api/session")).toEqual({
      ...allowed,
      methods: ["delete"],
      allowsContentType: true,
      credentials: "true",
      maxAge: "600",
    });
  });
});
