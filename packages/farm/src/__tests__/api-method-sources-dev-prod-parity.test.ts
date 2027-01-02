// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { createProductionFixture } from "./production-prebuilt-ssr-fixture";
import { startProductionServer } from "./production-server";

const answer = (from: string) => `() => Response.json({ from: ${JSON.stringify(from)} })`;
const endpoint = (route: string, method: string, from: string) =>
  `createEndpoint(${JSON.stringify(route)}, { method: "${method}" }, async () => ({ from: ${JSON.stringify(from)} }))`;
const define = (methods: string) => `
  import { defineRoutes } from "@farm.js/core/routes";
  export default defineRoutes(({ api }) => [api("/api/defined", { ${methods} })]);
`;

const FILES = {
  "layers/base/src/app/api/stock/route.ts": `
    export const GET = ${answer("layer")};
    export const DELETE = ${answer("layer")};
  `,
  "layers/base/src/farm.routes.ts": define(`GET: ${answer("layer")}`),
  "src/app/api/stock/route.ts": `
    export const POST = ${answer("app")};
    export const DELETE = ${answer("app")};
  `,
  "src/farm.routes.ts": define(`POST: ${answer("app")}`),
  "src/app/api/mixed/route.ts": `export const GET = ${answer("route file")};`,
  "src/routes.ts": `
    import { createEndpoint } from "@farm.js/core/api";
    export const addMixed = ${endpoint("/api/mixed", "POST", "routes file")};
    export const readHealth = ${endpoint("/api/health", "GET", "routes file")};
    export const readStatus = ${endpoint("/status", "GET", "routes file")};
  `,
  "src/app/page.tsx": "export default function Page() { return <h1>Home</h1>; }",
};

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function serve(mode: "development" | "production"): Promise<string> {
  const root = await createProductionFixture("api-method-sources");
  closers.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  for (const [file, source] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  const options = { root, srcDir: "src", telemetry: false, extends: ["./layers/base"] };
  if (mode === "development") {
    const server = await createServer(options);
    closers.push(() => server.close());
    const port = await getAvailablePort();
    await server.listen(port);
    return `http://localhost:${port}`;
  }
  await build(await resolveConfig(options, "production"), { root, preset: "node-server" });
  const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
  closers.push(() => server.stop());
  return server.origin;
}

describe.each(["development", "production"] as const)("API methods in %s", (mode) => {
  it("come from each layer, route file and routes file that adds one", async () => {
    const origin = await serve(mode);
    const load = async (method: string, route: string) => {
      const response = await fetch(origin + route, { method });
      return response.ok ? (await response.json()).from : response.status;
    };

    expect((await fetch(`${origin}/api/stock`, { method: "HEAD" })).status).toBe(200);
    expect({
      "GET /api/stock": await load("GET", "/api/stock"),
      "POST /api/stock": await load("POST", "/api/stock"),
      "DELETE /api/stock": await load("DELETE", "/api/stock"),
      "PUT /api/stock": await load("PUT", "/api/stock"),
      "GET /api/defined": await load("GET", "/api/defined"),
      "POST /api/defined": await load("POST", "/api/defined"),
      "GET /api/mixed": await load("GET", "/api/mixed"),
      "POST /api/mixed": await load("POST", "/api/mixed"),
      "GET /api/health": await load("GET", "/api/health"),
      "GET /status": await load("GET", "/status"),
    }).toEqual({
      "GET /api/stock": "layer",
      "POST /api/stock": "app",
      "DELETE /api/stock": "app",
      "PUT /api/stock": 405,
      "GET /api/defined": "layer",
      "POST /api/defined": "app",
      "GET /api/mixed": "route file",
      "POST /api/mixed": "routes file",
      "GET /api/health": "routes file",
      "GET /status": "routes file",
    });
  });
});
