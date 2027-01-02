import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createEndpoint, QUERY } from "../api/endpoint";
import { APIRouteManager } from "../api/route-manager";
import { defineRoutes } from "../routes";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("APIRouteManager", () => {
  it("discovers route.rs only when the Polyroute Vite plugin is active", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-polyroute-"));
    tempDirs.push(root);
    const dir = path.join(root, "api", "scores");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "route.rs"), "");
    const plugins: { name: string }[] = [];
    const manager = new APIRouteManager(root, {
      config: { plugins },
      environments: { ssr: { runner: { import: async () => ({ GET: () => new Response() }) } } },
    } as any);
    await manager.discoverRoutes();
    expect(manager.getRoutes().size).toBe(0);
    plugins.push({ name: "polyroute" });
    await manager.discoverRoutes();
    expect(manager.getRoutes().get("/api/scores")?.methods).toEqual(["GET"]);
    fs.unlinkSync(path.join(dir, "route.rs"));
    await manager.discoverRoutes();
    expect(manager.getRoutes().size).toBe(0);
  });

  it("discovers route.go only when the Polyroute Vite plugin is active", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-polyroute-go-"));
    tempDirs.push(root);
    const dir = path.join(root, "api", "slug");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "route.go"), "package main\n");
    // A Go route is its own module and may span several files; only route.go is the entry.
    fs.writeFileSync(path.join(dir, "go.mod"), "module example.com/slug\n");
    fs.writeFileSync(path.join(dir, "slugify.go"), "package main\n");
    const imported: string[] = [];
    const plugins: { name: string }[] = [];
    const manager = new APIRouteManager(root, {
      config: { plugins },
      environments: {
        ssr: {
          runner: {
            import: async (file: string) => {
              imported.push(path.basename(file));
              return { GET: () => new Response() };
            },
          },
        },
      },
    } as any);
    await manager.discoverRoutes();
    expect(manager.getRoutes().size).toBe(0);
    plugins.push({ name: "polyroute" });
    await manager.discoverRoutes();
    expect([...manager.getRoutes().keys()]).toEqual(["/api/slug"]);
    expect(manager.getRoutes().get("/api/slug")?.methods).toEqual(["GET"]);
    expect(imported).toEqual(["route.go"]);
    fs.unlinkSync(path.join(dir, "route.go"));
    await manager.discoverRoutes();
    expect(manager.getRoutes().size).toBe(0);
  });

  it("discovers route.py only when the Polyroute Vite plugin is active", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-polyroute-python-"));
    tempDirs.push(root);
    const dir = path.join(root, "api", "stats");
    fs.mkdirSync(path.join(dir, "__pycache__"), { recursive: true });
    fs.writeFileSync(path.join(dir, "route.py"), "def POST(request): ...\n");
    // A Python route can import modules beside it; only route.py is the entry.
    fs.writeFileSync(path.join(dir, "summary.py"), "def mean(numbers): ...\n");
    fs.writeFileSync(path.join(dir, "__pycache__", "route.cpython-314.pyc"), "");
    const imported: string[] = [];
    const plugins: { name: string }[] = [];
    const manager = new APIRouteManager(root, {
      config: { plugins },
      environments: {
        ssr: {
          runner: {
            import: async (file: string) => {
              imported.push(path.basename(file));
              return { POST: () => new Response() };
            },
          },
        },
      },
    } as any);
    await manager.discoverRoutes();
    expect(manager.getRoutes().size).toBe(0);
    plugins.push({ name: "polyroute" });
    await manager.discoverRoutes();
    expect([...manager.getRoutes().keys()]).toEqual(["/api/stats"]);
    expect(manager.getRoutes().get("/api/stats")?.methods).toEqual(["POST"]);
    expect(imported).toEqual(["route.py"]);
    fs.unlinkSync(path.join(dir, "route.py"));
    await manager.discoverRoutes();
    expect(manager.getRoutes().size).toBe(0);
  });

  it("discovers route.blood only when the Polyroute Vite plugin is active", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-polyroute-blood-"));
    tempDirs.push(root);
    const dir = path.join(root, "api", "greet");
    fs.mkdirSync(path.join(dir, ".blood"), { recursive: true });
    fs.writeFileSync(path.join(dir, "route.blood"), "pub fn handle() {}\n");
    // A Blood route is its own package and may span several files; only route.blood is the entry.
    fs.writeFileSync(path.join(dir, "package.blood"), 'Package { name: "greet" }\n');
    fs.writeFileSync(path.join(dir, "greeting.blood"), "pub fn greeting() {}\n");
    const imported: string[] = [];
    const plugins: { name: string }[] = [];
    const manager = new APIRouteManager(root, {
      config: { plugins },
      environments: {
        ssr: {
          runner: {
            import: async (file: string) => {
              imported.push(path.basename(file));
              return { GET: () => new Response() };
            },
          },
        },
      },
    } as any);
    await manager.discoverRoutes();
    expect(manager.getRoutes().size).toBe(0);
    plugins.push({ name: "polyroute" });
    await manager.discoverRoutes();
    expect([...manager.getRoutes().keys()]).toEqual(["/api/greet"]);
    expect(manager.getRoutes().get("/api/greet")?.methods).toEqual(["GET"]);
    expect(imported).toEqual(["route.blood"]);
    fs.unlinkSync(path.join(dir, "route.blood"));
    await manager.discoverRoutes();
    expect(manager.getRoutes().size).toBe(0);
  });

  it("discovers JSX route files", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "jsx");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.jsx");
    fs.writeFileSync(routeFile, "export const GET = () => new Response('jsx');\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routeFile);
              return { GET: async () => new Response("jsx") };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();

    expect(manager.getRoutes().get("/api/jsx")?.methods).toEqual(["GET"]);
  });

  it("keeps a route file's openapi export with the methods that file defines", async () => {
    const layer = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-layer-"));
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-project-"));
    tempDirs.push(layer, project);
    for (const appDir of [layer, project]) {
      fs.mkdirSync(path.join(appDir, "api", "admin"), { recursive: true });
      fs.writeFileSync(path.join(appDir, "api", "admin", "route.ts"), "export {};\n");
    }
    const handler = async () => new Response();
    const manager = new APIRouteManager([layer, project], {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) =>
              filePath.startsWith(layer)
                ? { GET: handler, POST: handler, openapi: { hidden: true } }
                : { POST: handler },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();

    // The project's POST replaces the layer's, and its OpenAPI options with it.
    expect(manager.getRoutes().get("/api/admin")?.openapi).toEqual({ GET: { hidden: true } });
  });

  it("rejects an openapi route export it does not understand", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "api", "admin"), { recursive: true });
    fs.writeFileSync(path.join(root, "api", "admin", "route.ts"), "export {};\n");
    const manager = new APIRouteManager(
      root,
      {
        environments: {
          ssr: {
            runner: {
              import: async () => ({ GET: async () => new Response(), openapi: { hide: true } }),
            },
          },
        },
      } as any,
      { throwOnLoadError: true },
    );

    await expect(manager.discoverRoutes()).rejects.toThrow(
      'API route "/api/admin" exports "openapi" with an unknown option "hide"',
    );
  });

  it("rejects dynamic API routes that match the same URL shape", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);
    const firstDir = path.join(root, "api", "users", "[id]");
    const secondDir = path.join(root, "api", "users", "[slug]");
    fs.mkdirSync(firstDir, { recursive: true });
    fs.mkdirSync(secondDir, { recursive: true });
    fs.writeFileSync(path.join(firstDir, "route.ts"), "export const GET = () => new Response();\n");
    fs.writeFileSync(
      path.join(secondDir, "route.ts"),
      "export const GET = () => new Response();\n",
    );

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: { runner: { import: async () => ({ GET: async () => new Response() }) } },
      },
    } as any);

    const error = await manager.discoverRoutes().catch((cause) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("Ambiguous API routes");
    expect(error.message).toContain("/api/users/[id]");
    expect(error.message).toContain("/api/users/[slug]");
  });

  it("fails discovery for a non-terminal API catch-all", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);
    const routeDir = path.join(root, "api", "docs", "[...slug]", "edit");
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(path.join(routeDir, "route.ts"), "export const GET = () => new Response();\n");
    const manager = new APIRouteManager(root, {
      environments: {
        ssr: { runner: { import: async () => ({ GET: async () => new Response() }) } },
      },
    } as any);

    await expect(manager.discoverRoutes()).rejects.toThrow(
      'Catch-all segment "[...slug]" must be the final segment',
    );
  });

  it("fails discovery for duplicate API parameter names", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);
    const routeDir = path.join(root, "api", "teams", "[id]", "members", "[id]");
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(path.join(routeDir, "route.ts"), "export const GET = () => new Response();\n");
    const manager = new APIRouteManager(root, {
      environments: {
        ssr: { runner: { import: async () => ({ GET: async () => new Response() }) } },
      },
    } as any);

    await expect(manager.discoverRoutes()).rejects.toThrow('Duplicate route parameter "id"');
  });

  it("fails discovery for prototype-sensitive API parameter names", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);
    const routeDir = path.join(root, "api", "users", "[__proto__]");
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(path.join(routeDir, "route.ts"), "export const GET = () => new Response();\n");
    const manager = new APIRouteManager(root, {
      environments: {
        ssr: { runner: { import: async () => ({ GET: async () => new Response() }) } },
      },
    } as any);

    await expect(manager.discoverRoutes()).rejects.toThrow('Route parameter "__proto__"');
  });

  it("ignores empty programmatic routes and preserves API-literal syntax", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);
    const srcDir = path.join(root, "src");
    const appDir = path.join(srcDir, "app");
    const routesFile = path.join(srcDir, "farm.routes.js");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(routesFile, "export {};\n");

    const handler = async () => new Response("ok");
    const manager = new APIRouteManager(appDir, {
      environments: {
        ssr: {
          runner: {
            import: async () => ({
              default: defineRoutes(({ api }) => [
                api("/api/items/[id]", {}),
                api("/api/items/[slug]", { GET: handler }),
                api("/api/literal/:id", { GET: handler }),
                api("/api/literal/[id]", { GET: handler }),
                api("/api/(group)/items", { GET: handler }),
                api("/api/items", { GET: handler }),
              ]),
            }),
          },
        },
      },
    } as any);

    await manager.discoverRoutes();

    expect(manager.getRoutes().has("/api/items/[id]")).toBe(false);
    expect(manager.getRoutes().has("/api/items/[slug]")).toBe(true);
    expect(manager.getRoutes().has("/api/literal/:id")).toBe(true);
    expect(manager.getRoutes().has("/api/literal/[id]")).toBe(true);
    expect(manager.getRoutes().has("/api/(group)/items")).toBe(true);
    expect(manager.getRoutes().has("/api/items")).toBe(true);
  });

  it("does not let an invalid route config reserve a dynamic URL shape", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);
    const idDir = path.join(root, "api", "users", "[id]");
    const slugDir = path.join(root, "api", "users", "[slug]");
    const idFile = path.join(idDir, "route.ts");
    const slugFile = path.join(slugDir, "route.ts");
    fs.mkdirSync(idDir, { recursive: true });
    fs.mkdirSync(slugDir, { recursive: true });
    fs.writeFileSync(idFile, "export {};\n");
    fs.writeFileSync(slugFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => ({
              GET: async () => new Response("ok"),
              ...(filePath === idFile ? { runtime: "invalid" } : {}),
            }),
          },
        },
      },
    } as any);

    await manager.discoverRoutes();

    expect(manager.getRoutes().has("/api/users/[id]")).toBe(false);
    expect(manager.getRoutes().has("/api/users/[slug]")).toBe(true);
  });

  it("rejects duplicate methods for the same API path in one app source", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "health");
    const routeFile = path.join(routeDir, "route.ts");
    const routesFile = path.join(root, "routes.ts");
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(routeFile, "export const GET = () => new Response('file');\n");
    fs.writeFileSync(routesFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              if (filePath === routeFile) return { GET: async () => new Response("file") };
              return {
                health: createEndpoint("/api/health", { method: "GET" }, async () => ({
                  ok: true,
                })),
              };
            },
          },
        },
      },
    } as any);

    await expect(manager.discoverRoutes()).rejects.toThrow(
      `Duplicate API route for GET /api/health: ${routeFile} conflicts with ${routesFile}`,
    );
  });

  it("combines different methods for the same API path", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "health");
    const routeFile = path.join(routeDir, "route.ts");
    const routesFile = path.join(root, "routes.ts");
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(routeFile, "export const GET = () => new Response('file');\n");
    fs.writeFileSync(routesFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              if (filePath === routeFile) return { GET: async () => new Response("file") };
              return {
                update: createEndpoint("/api/health", { method: "POST" }, async () => ({
                  ok: true,
                })),
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();

    expect(manager.getRoutes().get("/api/health")?.methods).toEqual(["GET", "POST"]);
  });

  it("keeps the last complete route registry when refresh finds a conflict", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "health");
    const routeFile = path.join(routeDir, "route.ts");
    const routesFile = path.join(root, "routes.ts");
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(routeFile, "export const GET = () => new Response('file');\n");
    fs.writeFileSync(routesFile, "export {};\n");

    let rootMethod = "POST";
    const rootEndpoint = createEndpoint("/api/health", { method: rootMethod }, async () => ({
      ok: true,
    }));
    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              if (filePath === routeFile) return { GET: async () => new Response("file") };
              rootEndpoint.__method = rootMethod;
              return { health: rootEndpoint };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    expect(manager.getRoutes().get("/api/health")?.methods.sort()).toEqual(["GET", "POST"]);

    rootMethod = "GET";
    await expect(manager.discoverRoutes()).rejects.toThrow(
      `Duplicate API route for GET /api/health: ${routeFile} conflicts with ${routesFile}`,
    );
    expect(manager.getRoutes().get("/api/health")?.methods.sort()).toEqual(["GET", "POST"]);
    expect(manager.getRoutes().get("/api/health")?.endpoints.POST).toBe(rootEndpoint);
  });

  it("combines disjoint methods from supported route files in one directory", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "health");
    const tsRouteFile = path.join(routeDir, "route.ts");
    const jsRouteFile = path.join(routeDir, "route.js");
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(tsRouteFile, "export const GET = () => new Response('get');\n");
    fs.writeFileSync(jsRouteFile, "export const POST = () => new Response('post');\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) =>
              filePath === tsRouteFile
                ? { GET: async () => new Response("get") }
                : { POST: async () => new Response("post") },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();

    expect(manager.getRoutes().get("/api/health")?.methods.sort()).toEqual(["GET", "POST"]);
  });

  it("serves canonical routes through a custom same-origin API path", async () => {
    const manager = new APIRouteManager("/tmp/farm-api-base-path-test", undefined, {
      basePath: "/v2/api",
    });
    manager.getRoutes().set("/api/users/[id]", {
      path: "/api/users/[id]",
      filePath: "/tmp/farm-api-base-path-test/users/[id]/route.ts",
      methods: ["GET"],
      endpoints: {
        GET: async (_request: Request, { params }: { params: Promise<{ id: string }> }) =>
          Response.json(await params),
      },
    });

    const response = await manager.getHandler()!(new Request("http://example.com/v2/api/users/42"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ id: "42" });
    expect(manager.matchRoute("/v2/api/users/42")?.route.path).toBe("/api/users/[id]");

    manager.getRoutes().set("/v2/api/users/[id]", {
      path: "/v2/api/users/[id]",
      filePath: "/tmp/farm-api-base-path-test/explicit/[id]/route.ts",
      methods: ["GET"],
      endpoints: { GET: async () => Response.json({ source: "explicit" }) },
    });
    expect(manager.matchRoute("/v2/api/users/42")?.route.path).toBe("/v2/api/users/[id]");
  });

  it("prefers an earlier static segment when dynamic routes overlap", () => {
    const manager = new APIRouteManager("/tmp/farm-api-specificity-test");
    manager.getRoutes().set("/api/[category]/settings", {
      path: "/api/[category]/settings",
      filePath: "/tmp/farm-api-specificity-test/[category]/settings/route.ts",
      methods: ["GET"],
      endpoints: { GET: async () => Response.json({ source: "category" }) },
    });
    manager.getRoutes().set("/api/shop/[item]", {
      path: "/api/shop/[item]",
      filePath: "/tmp/farm-api-specificity-test/shop/[item]/route.ts",
      methods: ["GET"],
      endpoints: { GET: async () => Response.json({ source: "shop" }) },
    });

    expect(manager.matchRoute("/api/shop/settings")?.route.path).toBe("/api/shop/[item]");
  });

  it("matches URL-encoded Unicode static route segments", async () => {
    const manager = new APIRouteManager("/tmp/farm-api-unicode-test");
    manager.getRoutes().set("/api/café", {
      path: "/api/café",
      filePath: "/tmp/farm-api-unicode-test/café/route.ts",
      methods: ["GET"],
      endpoints: { GET: async () => Response.json({ route: "café" }) },
    });

    const pathname = new URL("http://example.com/api/caf%C3%A9").pathname;
    expect(manager.matchRoute(pathname)?.route.path).toBe("/api/café");

    const response = await manager.getHandler()!(new Request("http://example.com/api/caf%C3%A9"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ route: "café" });
  });

  it("uses GET for HEAD requests and strips the response body", async () => {
    const manager = new APIRouteManager("/tmp/farm-api-head-test");
    let cancelled = false;
    const getHandler = async () =>
      new Response(
        new ReadableStream({
          pull() {},
          cancel() {
            cancelled = true;
          },
        }),
        {
          status: 201,
          headers: { "x-handler": "get" },
        },
      );
    manager.getRoutes().set("/api/status", {
      path: "/api/status",
      filePath: "/tmp/farm-api-head-test/status/route.ts",
      methods: ["GET"],
      endpoints: { GET: getHandler },
    });

    const response = await manager.getHandler()!(
      new Request("http://example.com/api/status", { method: "HEAD" }),
    );

    expect(response.status).toBe(201);
    expect(response.headers.get("x-handler")).toBe("get");
    expect(await response.text()).toBe("");
    expect(cancelled).toBe(true);
  });

  it("strips bodies returned by explicit HEAD handlers", async () => {
    const manager = new APIRouteManager("/tmp/farm-api-head-test");
    manager.getRoutes().set("/api/status", {
      path: "/api/status",
      filePath: "/tmp/farm-api-head-test/status/route.ts",
      methods: ["GET", "HEAD"],
      endpoints: {
        GET: async () => new Response("get"),
        HEAD: async () => new Response("head", { headers: { "x-handler": "head" } }),
      },
    });

    const response = await manager.getHandler()!(
      new Request("http://example.com/api/status", { method: "HEAD" }),
    );

    expect(response.headers.get("x-handler")).toBe("head");
    expect(await response.text()).toBe("");
  });

  it("includes implicit HEAD support in Allow headers", async () => {
    const manager = new APIRouteManager("/tmp/farm-api-head-test");
    manager.getRoutes().set("/api/status", {
      path: "/api/status",
      filePath: "/tmp/farm-api-head-test/status/route.ts",
      methods: ["GET", "POST"],
      endpoints: {
        GET: async () => new Response("get"),
        POST: async () => new Response("post"),
      },
    });

    const response = await manager.getHandler()!(
      new Request("http://example.com/api/status", { method: "DELETE" }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD, POST");
  });

  it("uses the same HEAD method helpers in the generated production runtime", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf8",
    );

    expect(source).toContain("const endpoint = resolveAPIRouteEndpoint(route, method);");
    expect(source).toContain('"Allow": getAllowedAPIRouteMethods(route).join(", ")');
    expect(source).toContain('endpoints: { ${endpoints.join(", ")} }');
    expect(source).not.toContain("const endpoint = route.handlers[method];");
  });

  it("passes through Next-style Response objects with stream bodies", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "stream");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routeFile);
              return {
                GET: async () => {
                  const encoder = new TextEncoder();
                  const stream = new ReadableStream({
                    start(controller) {
                      controller.enqueue(encoder.encode("part-one\n"));
                      controller.enqueue(encoder.encode("part-two\n"));
                      controller.close();
                    },
                  });

                  return new Response(stream, {
                    status: 202,
                    headers: { "Content-Type": "text/plain; charset=utf-8" },
                  });
                },
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler();

    expect(handler).toBeTypeOf("function");

    const response = await handler!(new Request("http://example.com/api/stream"));

    expect(response.status).toBe(202);
    expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(response.body).toBeTruthy();
    await expect(response.text()).resolves.toBe("part-one\npart-two\n");
  });

  it("can propagate endpoint errors to a framework lifecycle boundary", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "failure");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");
    const failure = new Error("API failure");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async () => ({
              GET: async () => {
                throw failure;
              },
            }),
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler({ throwOnError: true });

    await expect(handler!(new Request("http://example.com/api/failure"))).rejects.toBe(failure);
  });

  it("passes raw request bodies to Next-style route handlers", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "echo");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routeFile);
              return {
                POST: async (request: Request) =>
                  Response.json({
                    method: request.method,
                    body: await request.json(),
                  }),
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler();

    const response = await handler!(
      new Request("http://example.com/api/echo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hello" }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      method: "POST",
      body: { message: "hello" },
    });
  });

  it("passes dynamic route params as a Next-style params promise", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "users", "[id]");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routeFile);
              return {
                GET: async (_request: Request, context: { params: Promise<{ id: string }> }) => {
                  const params = await context.params;
                  return Response.json({ id: params.id });
                },
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler();

    const response = await handler!(new Request("http://example.com/api/users/alice%20smith"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ id: "alice smith" });
  });

  it("passes catch-all route params as arrays", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "docs", "[...slug]");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routeFile);
              return {
                GET: async (
                  _request: Request,
                  context: { params: Promise<{ slug: string[] }> },
                ) => {
                  const params = await context.params;
                  return Response.json({ slug: params.slug });
                },
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler();

    const response = await handler!(new Request("http://example.com/api/docs/core/routes"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ slug: ["core", "routes"] });
  });

  it("invokes createEndpoint file routes with ctx, validation, and params", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "projects", "[id]");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routeFile);
              return {
                GET: createEndpoint(
                  {
                    method: "GET",
                    query: z.object({ view: z.enum(["summary", "details"]) }),
                    middleware: [({ params }) => ({ projectId: params.id })],
                  },
                  async (ctx) => ({
                    id: ctx.params.id,
                    middlewareProjectId: ctx.context.projectId,
                    view: ctx.query.view,
                    hasRequest: ctx.request instanceof Request,
                  }),
                ),
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler();

    const response = await handler!(
      new Request("http://example.com/api/projects/farm?view=details"),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      id: "farm",
      middlewareProjectId: "farm",
      view: "details",
      hasRequest: true,
    });

    const invalidResponse = await handler!(
      new Request("http://example.com/api/projects/farm?view=unknown"),
    );

    expect(invalidResponse.status).toBe(400);
    await expect(invalidResponse.json()).resolves.toMatchObject({
      error: "Invalid query parameters",
    });
  });

  it("supports Next-style POST exports created with createEndpoint", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "chat");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routeFile);
              return {
                POST: createEndpoint(
                  {
                    method: "POST",
                    body: z.object({
                      message: z.string().min(1),
                    }),
                  },
                  async (ctx) =>
                    Response.json({
                      message: ctx.body.message,
                      path: new URL(ctx.request.url).pathname,
                    }),
                ),
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler();

    expect(handler).toBeTypeOf("function");
    expect(Array.from(manager.getRoutes().keys())).toEqual(["/api/chat"]);

    const response = await handler!(
      new Request("http://example.com/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hello" }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      message: "hello",
      path: "/api/chat",
    });

    const invalidResponse = await handler!(
      new Request("http://example.com/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "" }),
      }),
    );

    expect(invalidResponse.status).toBe(400);
    await expect(invalidResponse.json()).resolves.toMatchObject({
      error: "Invalid request body",
    });
  });

  it("discovers QUERY exports, validates their bodies, and advertises the method", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "search");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async () => ({
              QUERY: QUERY(
                {
                  body: z.object({ term: z.string().min(1), limit: z.number().int() }),
                },
                ({ body }) => ({ matches: [`${body.term}:${body.limit}`] }),
              ),
            }),
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler()!;
    const response = await handler(
      new Request("http://example.com/api/search", {
        method: "QUERY",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ term: "tractor", limit: 5 }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ matches: ["tractor:5"] });

    const missingContentType = await handler(
      new Request("http://example.com/api/search", {
        method: "QUERY",
        body: new TextEncoder().encode(JSON.stringify({ term: "tractor", limit: 5 })),
      }),
    );
    expect(missingContentType.status).toBe(400);
    await expect(missingContentType.json()).resolves.toMatchObject({
      error: "Invalid QUERY request",
    });

    const methodNotAllowed = await handler(new Request("http://example.com/api/search"));
    expect(methodNotAllowed.status).toBe(405);
    expect(methodNotAllowed.headers.get("Allow")).toBe("QUERY");
  });

  it("discovers explicit-path createEndpoint routes from root routes files", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routesFile = path.join(root, "routes.js");
    fs.writeFileSync(routesFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routesFile);
              return {
                healthCheck: createEndpoint("/api/health", { method: "GET" }, async () => ({
                  ok: true,
                })),
                echo: createEndpoint(
                  "/api/echo",
                  {
                    method: "POST",
                    body: z.object({ message: z.string().min(1) }),
                  },
                  async (ctx) => ({ echo: ctx.body.message }),
                ),
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler();

    expect(handler).toBeTypeOf("function");
    expect(Array.from(manager.getRoutes().keys()).sort()).toEqual(["/api/echo", "/api/health"]);

    const healthResponse = await handler!(new Request("http://example.com/api/health"));
    expect(healthResponse.status).toBe(200);
    await expect(healthResponse.json()).resolves.toEqual({ ok: true });

    const echoResponse = await handler!(
      new Request("http://example.com/api/echo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hello better-call" }),
      }),
    );

    expect(echoResponse.status).toBe(200);
    await expect(echoResponse.json()).resolves.toEqual({ echo: "hello better-call" });
  });

  it("discovers programmatic API routes outside the /api prefix", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const srcDir = path.join(root, "src");
    const routesFile = path.join(srcDir, "farm.routes.js");
    fs.mkdirSync(path.join(srcDir, "app"), { recursive: true });
    fs.writeFileSync(routesFile, "export {};\n");

    const manager = new APIRouteManager(path.join(srcDir, "app"), {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routesFile);
              return {
                default: defineRoutes(({ api }) => [
                  api("/rss.xml", {
                    GET: async () =>
                      new Response("<rss>farm</rss>", {
                        headers: { "Content-Type": "application/rss+xml" },
                      }),
                  }),
                  api("/api/posts/[id]", {
                    GET: async (
                      _request: Request,
                      context: { params: Promise<{ id: string }> },
                    ) => {
                      const params = await context.params;
                      return Response.json({ id: params.id });
                    },
                  }),
                  // A dynamic segment whose value carries a file extension, the shape
                  // farmjs.dev serves its shadcn registry at (`/r/button.json`).
                  api("/r/[item]", {
                    GET: async (
                      _request: Request,
                      context: { params: Promise<{ item: string }> },
                    ) => {
                      const params = await context.params;
                      return Response.json({ item: params.item });
                    },
                  }),
                ]),
              };
            },
          },
        },
      },
    } as any);

    await manager.discoverRoutes();
    const handler = manager.getHandler();

    expect(manager.isAPIRoute("/rss.xml")).toBe(true);
    expect(manager.isAPIRoute("/r/button.json")).toBe(true);
    expect(Array.from(manager.getRoutes().keys()).sort()).toEqual([
      "/api/posts/[id]",
      "/r/[item]",
      "/rss.xml",
    ]);
    expect(manager.getRoutes().get("/api/posts/[id]")?.filePath).toContain("?farm-route=api:");

    const rssResponse = await handler!(new Request("http://example.com/rss.xml"));
    expect(rssResponse.status).toBe(200);
    expect(rssResponse.headers.get("Content-Type")).toBe("application/rss+xml");
    await expect(rssResponse.text()).resolves.toBe("<rss>farm</rss>");

    const postResponse = await handler!(new Request("http://example.com/api/posts/hello"));
    expect(postResponse.status).toBe(200);
    await expect(postResponse.json()).resolves.toEqual({ id: "hello" });

    const registryResponse = await handler!(new Request("http://example.com/r/button.json"));
    expect(registryResponse.status).toBe(200);
    await expect(registryResponse.json()).resolves.toEqual({ item: "button.json" });
  });

  it("parses DELETE request bodies", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "storage-demo");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async (filePath: string) => {
              expect(filePath).toBe(routeFile);
              return {
                DELETE: createEndpoint({ method: "DELETE" }, async (ctx) => ({
                  method: "DELETE",
                  body: ctx.body ?? null,
                })),
                POST: createEndpoint({ method: "POST" }, async (ctx) => ({
                  method: "POST",
                  body: ctx.body ?? null,
                })),
              };
            },
          },
        },
      },
    } as any);
    await manager.discoverRoutes();
    const handler = manager.getHandler();

    expect(handler).toBeTypeOf("function");

    const deleteResponse = await handler!(
      new Request("http://example.com/api/storage-demo", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backend: "sqlite", clear: true }),
      }),
    );

    expect(deleteResponse.status).toBe(200);
    await expect(deleteResponse.json()).resolves.toEqual({
      method: "DELETE",
      body: { backend: "sqlite", clear: true },
    });

    const postResponse = await handler!(
      new Request("http://example.com/api/storage-demo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backend: "local", value: "hello" }),
      }),
    );

    expect(postResponse.status).toBe(200);
    await expect(postResponse.json()).resolves.toEqual({
      method: "POST",
      body: { backend: "local", value: "hello" },
    });
  });

  it("passes a Request to plain handlers regardless of the parameter name", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-api-route-"));
    tempDirs.push(root);

    const routeDir = path.join(root, "api", "native");
    fs.mkdirSync(routeDir, { recursive: true });
    const routeFile = path.join(routeDir, "route.js");
    fs.writeFileSync(routeFile, "export {};\n");

    const manager = new APIRouteManager(root, {
      environments: {
        ssr: {
          runner: {
            import: async () => ({
              GET: async (context: Request) =>
                Response.json({
                  isRequest: context instanceof Request,
                  url: context.url,
                }),
            }),
          },
        },
      },
    } as any);
    await manager.discoverRoutes();

    const response = await manager.getHandler()!(
      new Request("http://example.com/api/native?source=test"),
    );
    await expect(response.json()).resolves.toEqual({
      isRequest: true,
      url: "http://example.com/api/native?source=test",
    });
  });

  it("caches the indexed route matcher across requests and invalidates on route mutations", () => {
    const manager = new APIRouteManager("/tmp/farm-api-cache-test");
    const routes = manager.getRoutes();
    for (let index = 0; index < 50; index++) {
      const routePath = `/api/items-${index}`;
      routes.set(routePath, {
        path: routePath,
        filePath: `/tmp/farm-api-cache-test/items-${index}/route.ts`,
        methods: ["GET"],
        endpoints: { GET: async () => Response.json({ index }) },
      });
    }
    routes.set("/api/users/[id]", {
      path: "/api/users/[id]",
      filePath: "/tmp/farm-api-cache-test/users/[id]/route.ts",
      methods: ["GET"],
      endpoints: { GET: async () => Response.json({ ok: true }) },
    });

    // Warm the cached matcher once.
    expect(manager.matchRoute("/api/items-0")?.route.path).toBe("/api/items-0");

    const valuesSpy = vi.spyOn(routes, "values");
    expect(manager.matchRoute("/api/items-49")?.route.path).toBe("/api/items-49");
    expect(manager.matchRoute("/api/users/42")).toMatchObject({
      route: { path: "/api/users/[id]" },
      params: { id: "42" },
    });
    expect(manager.matchRoute("/docs/intro")).toBeNull();
    expect(manager.matchRoute("/api/missing")).toBeNull();
    expect(valuesSpy).not.toHaveBeenCalled();
    valuesSpy.mockRestore();

    // Live mutations on the returned Map immediately invalidate the cached matcher.
    routes.set("/api/added", {
      path: "/api/added",
      filePath: "/tmp/farm-api-cache-test/added/route.ts",
      methods: ["GET"],
      endpoints: { GET: async () => Response.json({ added: true }) },
    });
    expect(manager.matchRoute("/api/added")?.route.path).toBe("/api/added");

    routes.delete("/api/added");
    expect(manager.matchRoute("/api/added")).toBeNull();

    routes.clear();
    expect(manager.matchRoute("/api/items-0")).toBeNull();
  });
});
