// @vitest-environment node

import fs from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { defineIntegration } from "../integrations";
import { definePlugin } from "../plugin";
import {
  createProductionFixture,
  legacyFarmInfraSignature,
  readAllClientJavaScript,
  readJavaScriptOutput,
  runProductionRequest,
} from "./production-prebuilt-ssr-fixture";

describe("production prebuilt SSR output", () => {
  it("finishes error reporting after another reporter fails in built Node output", async () => {
    const root = await createProductionFixture();
    const markerPath = path.join(root, "reported.json");
    try {
      await fs.writeFile(
        path.join(root, "farm.config.ts"),
        `import { writeFile } from "node:fs/promises";
export default { plugins: [
  {
    name: "failing-reporter",
    runtime: { before({ request }) {
      if (new URL(request.url).pathname === "/failure") throw new Error("original request failure");
    } },
    onError() { throw new Error("reporter failure"); },
  },
  {
    name: "remaining-reporter",
    async onError({ error, phase }) {
      await writeFile(${JSON.stringify(markerPath)}, JSON.stringify({ message: error.message, phase }));
    },
  },
] };`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "error-reporter-isolation-test",
          plugins: [
            definePlugin({ name: "failing-reporter", runtime: { before() {} }, onError() {} }),
            definePlugin({ name: "remaining-reporter", onError() {} }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(500);
          await response.text();
          expect(JSON.parse(await fs.readFile(markerPath, "utf8"))).toEqual({
            message: "original request failure",
            phase: "runtime",
          });
          const healthy = await fetch(new URL("/", response.url));
          expect(healthy.status).toBe(200);
          expect(await healthy.text()).toContain("prebuilt SSR output");
        },
        "/failure",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("bundles automatic production-site discovery on the server only", async () => {
    const root = await createProductionFixture();

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          generateBuildId: () => "production-site-telemetry-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      const serverDir = path.join(root, ".farm", ".output", "server");
      const serverPackage = JSON.parse(
        await fs.readFile(path.join(serverDir, "package.json"), "utf8"),
      );
      const mappedEntry = serverPackage.imports?.["#farm-ssr-entry"];
      expect(mappedEntry).toMatch(/^\.\/farm-ssr\//);
      const serverJavaScript = await fs.readFile(
        path.join(serverDir, mappedEntry.slice("./".length)),
        "utf8",
      );
      const clientJavaScript = await readAllClientJavaScript(root);
      expect(serverJavaScript).toContain("production_site_active");
      expect(clientJavaScript).not.toContain("production_site_active");

      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          expect(response.headers.get("cache-control")).toBe("no-store");
          expect(await response.json()).toEqual({
            schemaVersion: 1,
            eventType: "production_site_attestation",
            packageName: "@farm.js/core",
            packageVersion: expect.any(String),
            renderer: "react",
            deployTarget: "node",
          });
        },
        "/.well-known/farm-telemetry",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("omits production-site discovery when product telemetry is disabled", async () => {
    const root = await createProductionFixture();

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-site-telemetry-disabled-test",
        },
        "production",
      );

      await build(config, { root, preset: "node-server" });

      const serverDir = path.join(root, ".farm", ".output", "server");
      const serverPackage = JSON.parse(
        await fs.readFile(path.join(serverDir, "package.json"), "utf8"),
      );
      const mappedEntry = serverPackage.imports?.["#farm-ssr-entry"];
      expect(mappedEntry).toMatch(/^\.\/farm-ssr\//);
      const serverJavaScript = await fs.readFile(
        path.join(serverDir, mappedEntry.slice("./".length)),
        "utf8",
      );
      expect(serverJavaScript).not.toContain("production_site_active");
      expect(serverJavaScript).not.toContain("production_site_attestation");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([
    { label: "without a plugin runtime", withPlugin: false },
    { label: "alongside a runtime plugin", withPlugin: true },
  ])(
    "sends Farm Infra analytics only when the environment sets a key, $label",
    async ({ withPlugin }) => {
      const root = await createProductionFixture();
      const received: { headers: Record<string, string | string[] | undefined>; body: string }[] =
        [];
      const receiver = createHttpServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          received.push({ headers: request.headers, body });
          response.writeHead(202).end();
        });
      });
      await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
      const receiverPort = (receiver.address() as { port: number }).port;
      const key = `fti_${"t".repeat(43)}`;

      try {
        await fs.mkdir(path.join(root, "src", "app", "users", "[id]"), { recursive: true });
        await fs.writeFile(
          path.join(root, "src", "app", "users", "[id]", "page.tsx"),
          `export default function User({ params }) { return <main data-user={params.id}>user</main>; }`,
        );
        // The same plugin in the built config and in the runtime config module.
        const pluginSource = `{
  name: "fixture-runtime",
  runtime: {
    after({ response }) {
      const headers = new Headers(response.headers);
      headers.set("x-fixture-plugin", "ran");
      return new Response(response.body, { status: response.status, headers });
    },
  },
}`;
        const fixturePlugin = definePlugin({
          name: "fixture-runtime",
          runtime: { after: ({ response }) => response },
        });
        if (withPlugin) {
          await fs.writeFile(
            path.join(root, "farm.config.ts"),
            `export default { plugins: [${pluginSource}] };`,
          );
        }
        // No Infra variables at build time: the server reads them when it starts.
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            telemetry: false,
            ...(withPlugin ? { plugins: [fixturePlugin] } : {}),
            generateBuildId: () => "infra-analytics-test",
          },
          "production",
        );
        await build(config, { root, preset: "node-server" });
        const serverDir = path.join(root, ".farm", ".output", "server");
        const pathname = "/users/private-customer?secret=private-query";

        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            await expect(response.text()).resolves.toContain('data-user="private-customer"');
          },
          pathname,
        );
        // The server flushes on shutdown, so an unlinked app has had every chance to send.
        expect(received).toEqual([]);

        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            expect(response.headers.get("x-fixture-plugin")).toBe(withPlugin ? "ran" : null);
            await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5_000 });
          },
          pathname,
          { headers: { "user-agent": "Claude-User/1.0", cookie: "session=private-cookie" } },
          { FARMJS_API_KEY: key, FARMJS_API_URL: `http://127.0.0.1:${receiverPort}` },
        );
        expect(received[0]!.headers.authorization).toBe(`Bearer ${key}`);
        // The path, never its query string or the request's cookies.
        expect(received[0]!.body).not.toContain("private-query");
        expect(received[0]!.body).not.toContain("private-cookie");
        expect(JSON.parse(received[0]!.body)).toEqual({
          schemaVersion: 1,
          events: [
            {
              id: expect.any(String),
              requestId: expect.any(String),
              timestamp: expect.any(String),
              kind: "request",
              route: "/users/[id]",
              path: "/users/private-customer",
              method: "GET",
              status: 200,
              durationMs: expect.any(Number),
              agent: {
                family: "anthropic",
                category: "agent",
                identity: "self-reported",
                name: "Claude-User",
              },
            },
          ],
        });

        // An API key scoped to one project needs nothing else: Farm Infra resolves the project.
        const apiKey = `farmjs_${"s".repeat(32)}`;
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            await vi.waitFor(() => expect(received).toHaveLength(2), { timeout: 5_000 });
          },
          pathname,
          undefined,
          {
            FARMJS_API_KEY: apiKey,
            FARMJS_API_URL: `http://127.0.0.1:${receiverPort}`,
            NODE_ENV: "production",
          },
        );
        expect(received[1]!.headers.authorization).toBe(`Bearer ${apiKey}`);
        expect(received[1]!.headers["x-farm-environment"]).toBe("production");
        expect(received[1]!.headers).not.toHaveProperty("x-farm-project");
        expect(JSON.parse(received[1]!.body).events).toMatchObject([
          { kind: "request", route: "/users/[id]", method: "GET", status: 200 },
        ]);
      } finally {
        await new Promise((resolve) => receiver.close(resolve));
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("records MCP tool calls in an app whose plugins only add routes", async () => {
    const root = await createProductionFixture();
    const received: string[] = [];
    const receiver = createHttpServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        received.push(body);
        response.writeHead(202).end();
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const receiverPort = (receiver.address() as { port: number }).port;
    const events = () => received.flatMap((body) => JSON.parse(body).events);

    try {
      // Like @farm.js/mcp without OAuth: a route and no runtime hooks, so the server has no
      // plugin runtime. The route reports its tool calls the way @farm.js/mcp does, after an
      // await, as a tool callback would.
      await fs.writeFile(
        path.join(root, "farm.config.ts"),
        `import { definePlugin } from "@farm.js/core";
import { emitFarmEvent } from "@farm.js/core/observability";
const call = (tool, outcome) =>
  emitFarmEvent({ type: "mcp.tool.complete", route: "/api/mcp", server: "fixture", tool, outcome, durationMs: 3 });
export default {
  plugins: [definePlugin({
    name: "fixture-mcp",
    routes: ({ route }) => [
      route.post("/api/mcp", {
        handler: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          call("list_users", "success");
          call("remove_user", "error");
          return { ok: true };
        },
      }),
    ],
  })],
};
`,
      );
      const userConfig = await loadConfig(root, undefined, "production");
      const config = await resolveConfig(
        {
          ...userConfig,
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "infra-tool-calls-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          await vi.waitFor(() => expect(events()).toHaveLength(3), { timeout: 5_000 });
        },
        "/api/mcp",
        {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "Claude-User/1.0" },
          body: "{}",
        },
        {
          FARMJS_API_KEY: `fti_${"r".repeat(43)}`,
          FARMJS_API_URL: `http://127.0.0.1:${receiverPort}`,
        },
      );
      const request = events().find(({ kind }) => kind === "request");
      expect(request).toMatchObject({ method: "POST", status: 200 });
      // Each call is tied to the request that carried it.
      expect(
        events()
          .filter(({ kind }) => kind === "mcp.tool")
          .map(({ tool, outcome, requestId, route, agent }) => ({
            tool,
            outcome,
            requestId,
            route,
            agent,
          })),
      ).toEqual(
        ["list_users:success", "remove_user:error"].map((call) => ({
          tool: call.split(":")[0],
          outcome: call.split(":")[1],
          requestId: request.requestId,
          route: request.route,
          agent: request.agent,
        })),
      );
    } finally {
      await new Promise((resolve) => receiver.close(resolve));
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("reports built-in endpoints and Markdown mirrors by a route template, and docs pages by their path", async () => {
    const root = await createProductionFixture();
    const received: string[] = [];
    const receiver = createHttpServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        received.push(body);
        response.writeHead(202).end();
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const receiverPort = (receiver.address() as { port: number }).port;
    const requests = () =>
      received
        .flatMap((body) => JSON.parse(body).events)
        .filter(({ kind }) => kind === "request")
        .map(({ method, route, status }) => `${method} ${route} ${status}`);

    try {
      await fs.mkdir(path.join(root, "src", "app", "blog", "[slug]"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "blog", "[slug]", "page.tsx"),
        `export default function Post({ params }) { return <main>post {params.slug}</main>; }`,
      );
      await fs.mkdir(path.join(root, "src", "app", "about"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "about", "page.tsx"),
        `export default function About() { return <main>about</main>; }`,
      );
      await fs.mkdir(path.join(root, "src", "app", "docs", "routing"), { recursive: true });
      await fs.writeFile(path.join(root, "src", "app", "docs", "page.md"), "# Docs\n\nHome.");
      await fs.writeFile(
        path.join(root, "src", "app", "docs", "routing", "page.md"),
        "# Routing\n\nFile routes.",
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          docs: { entry: "/docs", search: false },
          agent: { mcp: true, llmsTxt: { enabled: true, full: false } },
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "infra-route-labels-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const origin = new URL(response.url).origin;
          const status = async (pathname: string, init?: RequestInit) => {
            const answer = await fetch(origin + pathname, init);
            await answer.arrayBuffer();
            return answer.status;
          };
          const initialize = JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "fixture", version: "1.0.0" },
            },
          });
          expect(
            await status("/mcp", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
              },
              body: initialize,
            }),
          ).toBe(200);
          expect(await status("/mcp")).toBe(405);
          expect(await status("/llms.txt")).toBe(200);
          expect(await status("/blog/private-post.md")).toBe(200);
          expect(await status("/about.md")).toBe(200);
          expect(await status("/.well-known/farmjs.json")).toBe(200);
          expect(await status("/docs/routing")).toBe(200);
          expect(await status("/docs/routing.md")).toBe(200);
          expect(await status("/docs/private-missing")).toBe(404);
          expect(await status("/blog/private-post?secret=private-query")).toBe(200);
          expect(await status("/private-missing")).toBe(404);
          await vi.waitFor(
            () =>
              expect(requests()).toEqual(
                expect.arrayContaining([
                  "GET / 200",
                  "POST /mcp 200",
                  "GET /mcp 405",
                  "GET /llms.txt 200",
                  "GET /blog/[slug].md 200",
                  "GET /about.md 200",
                  "GET /.well-known/farmjs.json 200",
                  "GET /docs/routing 200",
                  "GET /docs/routing.md 200",
                  "GET /docs/[...slug] 404",
                  "GET /blog/[slug] 200",
                  "GET /[unmatched] 404",
                ]),
              ),
            { timeout: 5_000 },
          );
        },
        "/",
        undefined,
        {
          FARMJS_API_KEY: `fti_${"l".repeat(43)}`,
          FARMJS_API_URL: `http://127.0.0.1:${receiverPort}`,
        },
      );
      // Only the request nothing answered is unmatched, and no label carries the path.
      expect(requests().filter((line) => line.includes("/[unmatched]"))).toEqual([
        "GET /[unmatched] 404",
      ]);
      // Templates never carry the request's own segments; each path is what was asked for.
      const events = received.flatMap((body) => JSON.parse(body).events);
      expect(events.map(({ route }) => route).join(" ")).not.toContain("private");
      expect(events.filter(({ kind }) => kind === "request").map(({ path }) => path)).toEqual(
        expect.arrayContaining([
          "/blog/private-post.md",
          "/docs/private-missing",
          "/blog/private-post",
          "/private-missing",
          "/mcp",
        ]),
      );
      expect(received.join("")).not.toContain("private-query");
    } finally {
      await new Promise((resolve) => receiver.close(resolve));
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("serves the same public /.well-known/farmjs.json to anyone, signed by Farm Infra or not", async () => {
    const root = await createProductionFixture();
    const key = `fti_${"m".repeat(43)}`;
    // What @farm.js/mcp does when it mounts its endpoint: publish the tools and their schemas.
    // "fixture" is public; "admin" requires authorize.
    const publish = `_publishFarmMCPCatalog(
      { name: "fixture", version: "1.0.0", path: "/api/mcp" },
      [
        { name: "list_users", title: "List users", kind: "standalone", readOnlyHint: true },
        { name: "remove_user", kind: "endpoint", method: "DELETE", path: "/api/users/[id]", destructiveHint: true },
      ],
      {
        public: true,
        schemas: { list_users: { input: { type: "object", properties: { q: { type: "string" } } } } },
        resources: [{ name: "handbook", uri: "docs://handbook" }],
        prompts: [],
      },
    );
    _publishFarmMCPCatalog(
      { name: "admin", version: "1.0.0", path: "/api/admin/mcp" },
      [{ name: "ban_user", kind: "standalone" }],
      { public: false, resources: [{ name: "audit", uri: "admin://audit" }] },
    );`;

    const infra = await startInfraStub();
    try {
      await fs.writeFile(
        path.join(root, "farm.config.ts"),
        `import { _publishFarmMCPCatalog } from "@farm.js/core/api/runtime";
import { defineIntegration } from "@farm.js/core";
export default {
  integrations: { errors: defineIntegration({ category: "monitoring", type: "fixture-errors", instance: {} }) },
  plugins: [{ name: "farm:webmcp" }, {
    name: "fixture-mcp",
    routes: ({ route }) => {
      ${publish}
      return [route.post("/api/mcp", { handler: () => Response.json({ ok: true }) })];
    },
  }],
};`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          deploymentId: "manifest-test",
          integrations: {
            errors: defineIntegration({
              category: "monitoring",
              type: "fixture-errors",
              instance: {},
            }),
          },
          plugins: [
            // The webmcp plugin's name turns on reading WebMCP tools from the source.
            definePlugin({ name: "farm:webmcp" }),
            definePlugin({
              name: "fixture-mcp",
              routes: ({ route }) => [
                route.post("/api/mcp", { handler: () => Response.json({ ok: true }) }),
              ],
            }),
          ],
        },
        "production",
      );
      // A browser tool in the app's source, read at build time; nothing imports it.
      await fs.writeFile(
        path.join(root, "src", "lib", "browser-tools.ts"),
        `import { defineWebMCPTool } from "@farm.js/webmcp/client";
export const listTodos = defineWebMCPTool({
  name: "list_todos",
  description: "List the current todos.",
  inputSchema: { type: "object", additionalProperties: false },
  annotations: { readOnlyHint: true },
  execute: async () => ({ todos: [] }),
});`,
      );
      await build(config, { root, preset: "node-server" });
      const serverDir = path.join(root, ".farm", ".output", "server");
      // Reading WebMCP tools is build work: the server never loads the parser's native binary.
      await expect(fs.stat(path.join(serverDir, "node_modules", "rolldown"))).rejects.toThrow();
      const linked = { FARMJS_API_KEY: key, FARMJS_API_URL: infra.origin };
      const bodies = new Set<string>();

      // Anyone, linked to Farm Infra or not, signed or not: the one public document.
      for (const [env, init] of [
        [undefined, undefined],
        [linked, undefined],
        [linked, { headers: { "farmjs-infra-signature": legacyFarmInfraSignature(key) } }],
      ] as const) {
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
            expect(response.headers.get("cache-control")).toBe(
              "public, max-age=0, must-revalidate",
            );
            expect(response.headers.get("access-control-allow-origin")).toBe("*");
            const manifest = await response.json();
            expect(manifest).toMatchObject({
              schemaVersion: 1,
              app: { basePath: "/", build: "manifest-test" },
              integrations: [{ key: "errors", category: "monitoring", type: "fixture-errors" }],
            });
            expect(manifest.mcp.servers).toEqual([
              expect.objectContaining({
                name: "fixture",
                authorization: "none",
                resources: [{ name: "handbook", uri: "docs://handbook" }],
                tools: [
                  expect.objectContaining({ name: "list_users", source: "defineTool" }),
                  { name: "remove_user", source: "endpoint", destructiveHint: true },
                ],
              }),
              {
                name: "admin",
                version: "1.0.0",
                path: "/api/admin/mcp",
                authorization: "required",
                resources: [],
                prompts: [],
                tools: [],
              },
            ]);
            expect(manifest.webmcp).toEqual({
              enabled: true,
              tools: [
                {
                  name: "list_todos",
                  description: "List the current todos.",
                  readOnlyHint: true,
                  inputSchema: { type: "object", additionalProperties: false },
                  inputSchemaSource: "literal",
                },
              ],
            });
            expect(manifest.plugins).toEqual(
              expect.arrayContaining(["farm:webmcp", "fixture-mcp"]),
            );
            const body = JSON.stringify(manifest);
            for (const hidden of [key, "/api/users/[id]", "ban_user", "admin://audit"]) {
              expect(body).not.toContain(hidden);
            }
            bodies.add(body);
          },
          "/.well-known/farmjs.json",
          init,
          env,
        );
      }
      expect(bodies.size).toBe(1);

      // Farm 0.1.34 served it at /.well-known/farmjs: that path still answers.
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({ schemaVersion: 1 });
        },
        "/.well-known/farmjs",
      );
    } finally {
      infra.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("serves the agent.manifest sections the app chose, from the embedded config", async () => {
    const root = await createProductionFixture();
    const publish = `_publishFarmMCPCatalog(
      { name: "fixture", version: "1.0.0", path: "/api/mcp" },
      [
        { name: "list_users", kind: "standalone", readOnlyHint: true },
        { name: "remove_user", kind: "standalone", destructiveHint: true },
      ],
      { public: true, schemas: { list_users: { input: { type: "object" } } } },
    );
    _publishFarmMCPCatalog({ name: "internal", version: "1.0.0", path: "/api/internal/mcp" }, [
      { name: "ping", kind: "standalone" },
    ], { public: true });`;
    try {
      // The fixture links @farm.js/core; listing it makes it an installed package.
      await fs.writeFile(
        path.join(root, "package.json"),
        JSON.stringify({ private: true, type: "module", dependencies: { "@farm.js/core": "*" } }),
      );
      await fs.writeFile(
        path.join(root, "farm.config.ts"),
        `import { _publishFarmMCPCatalog } from "@farm.js/core/api/runtime";
export default {
  plugins: [{
    name: "fixture-mcp",
    routes: ({ route }) => {
      ${publish}
      return [route.post("/api/mcp", { handler: () => Response.json({ ok: true }) })];
    },
  }],
};`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          deploymentId: "sections-test",
          agent: {
            manifest: {
              app: { build: false },
              packages: "names",
              mcp: { schemas: false, hide: ["internal", "fixture/remove_user"] },
              integrations: false,
              plugins: false,
            },
          },
          plugins: [
            definePlugin({
              name: "fixture-mcp",
              routes: ({ route }) => [
                route.post("/api/mcp", { handler: () => Response.json({ ok: true }) }),
              ],
            }),
          ],
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const serverDir = path.join(root, ".farm", ".output", "server");
      await runProductionRequest(
        serverDir,
        async (response) => {
          expect(response.status).toBe(200);
          const manifest = await response.json();
          expect(manifest.app).toEqual({
            farm: expect.any(String),
            renderer: "react",
            basePath: "/",
          });
          expect(manifest.packages).toEqual({ "@farm.js/core": null });
          expect(manifest.mcp.servers).toEqual([
            {
              name: "fixture",
              version: "1.0.0",
              path: "/api/mcp",
              authorization: "none",
              resources: [],
              prompts: [],
              tools: [{ name: "list_users", source: "defineTool", readOnlyHint: true }],
            },
          ]);
          expect(manifest).toMatchObject({ integrations: null, plugins: null });
          expect(manifest.agent).not.toBeNull();
          expect(JSON.stringify(manifest)).not.toContain("sections-test");
        },
        "/.well-known/farmjs.json",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("serves no /.well-known/farmjs.json at either path with agent.manifest: false", async () => {
    const root = await createProductionFixture();
    const key = `fti_${"o".repeat(43)}`;
    const infra = await startInfraStub();
    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          agent: { manifest: false },
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const serverDir = path.join(root, ".farm", ".output", "server");
      for (const pathname of ["/.well-known/farmjs.json", "/.well-known/farmjs"]) {
        await runProductionRequest(
          serverDir,
          async (response) => {
            expect(response.status).toBe(404);
            expect(response.headers.get("content-type") ?? "").not.toContain("application/json");
          },
          pathname,
          { headers: { "farmjs-infra-signature": legacyFarmInfraSignature(key) } },
          { FARMJS_API_KEY: key, FARMJS_API_URL: infra.origin },
        );
      }
    } finally {
      infra.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("marks Nitro's prerender worker so built-in analytics ignores build requests", async () => {
    const root = await createProductionFixture();

    try {
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `export const ssg = true;
export default function Page() {
  return <main data-prerender-marker={String(process.env.FARM_PRERENDER)}>static</main>;
}`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "infra-analytics-prerender-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      // createFarmInfraAnalyticsPlugin returns null whenever this marker is set.
      await expect(
        fs.readFile(path.join(root, ".farm", ".output", "public", "index.html"), "utf8"),
      ).resolves.toContain('data-prerender-marker="1"');
      expect(process.env.FARM_PRERENDER).toBeUndefined();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("leaves Farm Infra analytics out of the server when analytics is false", async () => {
    const root = await createProductionFixture();

    try {
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          analytics: false,
          generateBuildId: () => "infra-analytics-disabled-test",
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const serverJavaScript = await readJavaScriptOutput(
        path.join(root, ".farm", ".output", "server"),
      );
      expect(serverJavaScript).not.toContain("farm:infra-analytics");
      expect(serverJavaScript).not.toContain("FARMJS_PROJECT_ID");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});

/**
 * Farm Infra for a test that does not look at what the app sends it. It accepts everything: an app
 * that stops retries what it could not deliver for up to 5 seconds, so an unreachable address made
 * every linked server take that long to stop.
 */
async function startInfraStub() {
  const server = createHttpServer((request, response) => {
    request.resume().on("end", () => response.writeHead(202).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { origin: `http://127.0.0.1:${port}`, close: () => void server.close() };
}
