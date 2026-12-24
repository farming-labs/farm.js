// @vitest-environment node

import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { format } from "oxfmt";
import { APITypeGenerator } from "../type-generator";

describe("APITypeGenerator", () => {
  it("emits a route manifest that survives formatting unchanged", async () => {
    const generator = new APITypeGenerator("/tmp/app");
    for (const routes of [
      [],
      [
        {
          path: "/api/uploads/[id]",
          methods: ["GET", "HEAD", "QUERY", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
          filePath: "/tmp/app/api/uploads/[id]/route.ts",
          relativePath: "api/uploads/[id]/route.ts",
        },
      ],
    ]) {
      const source = generator.generateAPIRouter(routes);
      const manifest = source.slice(source.indexOf("export const apiRoutes"));
      const formatted = await format("api.generated.ts", manifest);
      expect(formatted.errors).toEqual([]);
      expect(formatted.code).toBe(manifest);
    }
  });

  it("quotes invalid TypeScript property keys in generated router types", () => {
    const generator = new APITypeGenerator("/tmp/app");

    const content = generator.generateAPIRouter([
      {
        path: "/api/storage-demo",
        methods: ["GET", "POST"],
        filePath: "/tmp/app/api/storage-demo/route.ts",
        relativePath: "api/storage-demo/route.ts",
      },
    ]);

    expect(content).not.toContain("Generated at:");
    expect(content).toContain('"storage-demo": {');
    expect(content).toContain("get: typeof GET_storage_demo;");
    expect(content).toContain("post: typeof POST_storage_demo;");
  });

  it("treats Object prototype names as ordinary static route segments", () => {
    const generator = new APITypeGenerator("/tmp/app");
    const names = ["constructor", "prototype", "toString", "__proto__"];
    const content = generator.generateAPIRouter(
      names.map((name) => ({
        path: `/api/${name}/details`,
        methods: ["GET"],
        filePath: `/tmp/app/api/${name}/details/route.ts`,
        relativePath: `api/${name}/details/route.ts`,
      })),
    );

    for (const name of names) {
      expect(content).toContain(`${name}: {`);
      expect(content).toContain(`get: typeof GET_${name}_details;`);
    }
  });

  it("keeps import aliases unique for routes that normalize alike", () => {
    const generator = new APITypeGenerator("/tmp/app");

    const content = generator.generateAPIRouter([
      {
        path: "/api/id",
        methods: ["GET"],
        filePath: "/tmp/app/api/id/route.ts",
        relativePath: "api/id/route.ts",
      },
      {
        path: "/api/[id]",
        methods: ["GET"],
        filePath: "/tmp/app/api/[id]/route.ts",
        relativePath: "api/[id]/route.ts",
      },
      {
        path: "/api/user-profile",
        methods: ["GET"],
        filePath: "/tmp/app/api/user-profile/route.ts",
        relativePath: "api/user-profile/route.ts",
      },
      {
        path: "/api/user_profile",
        methods: ["GET"],
        filePath: "/tmp/app/api/user_profile/route.ts",
        relativePath: "api/user_profile/route.ts",
      },
    ]);

    const aliases = [...content.matchAll(/import type \{ GET as (\w+) \}/g)].map(
      (match) => match[1],
    );
    expect(aliases).toHaveLength(4);
    expect(new Set(aliases).size).toBe(4);
  });

  it("emits literal aliases only when HTTP method path segments collide", () => {
    const generator = new APITypeGenerator("/tmp/app");

    const content = generator.generateAPIRouter([
      {
        path: "/api/users",
        methods: ["GET"],
        filePath: "/tmp/app/api/users/route.ts",
        relativePath: "api/users/route.ts",
      },
      {
        path: "/api/users/get/profile",
        methods: ["GET", "POST"],
        filePath: "/tmp/app/api/users/get/profile/route.ts",
        relativePath: "api/users/get/profile/route.ts",
      },
      {
        path: "/api/get",
        methods: ["GET"],
        filePath: "/tmp/app/api/get/route.ts",
        relativePath: "api/get/route.ts",
      },
      {
        path: "/api/users/post",
        methods: ["GET"],
        filePath: "/tmp/app/api/users/post/route.ts",
        relativePath: "api/users/post/route.ts",
      },
    ]);

    expect(content).toContain("users: {");
    expect(content).toContain("get: typeof GET_users;");
    expect(content).toContain('"/users/get/profile": {');
    expect(content).not.toContain('"/get": {');
    expect(content).not.toContain('"/users/post": {');
    expect(content).toContain("post: {");
    expect(content).not.toMatch(/get: \{\n\s+profile:/);
  });

  it("creates the output directory before writing generated API types", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "farm-api-types-"));
    const appDir = path.join(root, "src", "app");
    const routeDir = path.join(appDir, "api", "docs");
    mkdirSync(routeDir, { recursive: true });
    const outputPath = path.join(root, "src", "lib", "api.generated.ts");

    const routePath = path.join(routeDir, "route.ts");
    writeFileSync(routePath, "export const GET = async () => new Response('ok');\n");

    const generator = new APITypeGenerator(appDir);
    generator.generateAPIIndex(outputPath);

    expect(existsSync(outputPath)).toBe(true);
    expect(readFileSync(outputPath, "utf8")).toContain("Auto-generated API router types");
  });

  it("detects function-style handlers and JavaScript route files", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "farm-api-types-"));
    const appDir = path.join(root, "src", "app");
    const statusRouteDir = path.join(appDir, "api", "status");
    const profileRouteDir = path.join(appDir, "api", "profile");
    mkdirSync(statusRouteDir, { recursive: true });
    mkdirSync(profileRouteDir, { recursive: true });

    writeFileSync(
      path.join(statusRouteDir, "route.ts"),
      "export async function GET() { return Response.json({ ok: true }); }\n",
    );
    writeFileSync(
      path.join(profileRouteDir, "route.js"),
      "export function QUERY() { return Response.json({ ok: true }); }\nexport function POST() { return Response.json({ ok: true }); }\n",
    );

    const generator = new APITypeGenerator(appDir);
    const content = generator.generateAPIRouter(generator.scanAPIRoutes());

    expect(content).toContain("import type { GET as GET_status }");
    expect(content).toContain("import type { POST as POST_profile }");
    expect(content).toContain("import type { QUERY as QUERY_profile }");
    expect(content).toContain("status: {");
    expect(content).toContain("profile: {");
    expect(content).toContain("query: typeof QUERY_profile;");
  });

  it("detects handlers in route files that contain JSX", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "farm-api-types-jsx-"));
    const appDir = path.join(root, "src", "app");
    const cardRouteDir = path.join(appDir, "api", "card");
    const badgeRouteDir = path.join(appDir, "api", "badge");
    mkdirSync(cardRouteDir, { recursive: true });
    mkdirSync(badgeRouteDir, { recursive: true });

    writeFileSync(
      path.join(cardRouteDir, "route.tsx"),
      [
        'import { ImageResponse } from "@farm.js/core/og";',
        "type HEAD = () => Response;",
        "export type { HEAD };",
        "export const GET = () =>",
        '  new ImageResponse(<div style={{ display: "flex" }}>Hello</div>, { width: 1200, height: 630 });',
      ].join("\n"),
    );
    writeFileSync(
      path.join(badgeRouteDir, "route.jsx"),
      [
        'import { ImageResponse } from "@farm.js/core/og";',
        "export function POST() {",
        "  return new ImageResponse(<span>ok</span>, { width: 120, height: 20 });",
        "}",
      ].join("\n"),
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const routes = new APITypeGenerator(appDir).scanAPIRoutes();

      expect(warn).not.toHaveBeenCalled();
      expect(routes.find((route) => route.path === "/api/card")?.methods).toEqual(["GET"]);
      expect(routes.find((route) => route.path === "/api/badge")?.methods).toEqual(["POST"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("detects typed variable handlers", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "farm-api-types-"));
    const appDir = path.join(root, "src", "app");
    const routeDir = path.join(appDir, "api", "typed");
    const similarlyNamedRouteDir = path.join(appDir, "api", "similarly-named");
    mkdirSync(routeDir, { recursive: true });
    mkdirSync(similarlyNamedRouteDir, { recursive: true });

    writeFileSync(
      path.join(routeDir, "route.ts"),
      [
        "type Handler = () => Response;",
        "export const GET: Handler = () => Response.json({ ok: true });",
        "export let POST: Handler = () => Response.json({ ok: true });",
      ].join("\n"),
    );
    writeFileSync(
      path.join(similarlyNamedRouteDir, "route.ts"),
      "export const GET$ = () => Response.json({ ok: true });\n",
    );

    const generator = new APITypeGenerator(appDir);
    const routes = generator.scanAPIRoutes();

    expect(routes).toHaveLength(1);
    expect(routes[0]?.methods).toEqual(["GET", "POST"]);
  });

  it("ignores commented, string, and type-only HTTP exports", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "farm-api-types-comments-"));
    const appDir = path.join(root, "src", "app");
    const routeDir = path.join(appDir, "api", "comments");
    mkdirSync(routeDir, { recursive: true });
    writeFileSync(
      path.join(routeDir, "route.ts"),
      [
        "// export const GET = () => new Response('commented');",
        "/* export async function DELETE() { return new Response('commented'); } */",
        'const example = "export const PATCH = () => null";',
        "type OPTIONS = () => Response;",
        "export type { OPTIONS };",
        "type HEAD = () => Response;",
        "export { type /* remains type-only */ HEAD };",
        "export const POST = () => new Response(example);",
      ].join("\n"),
    );

    const routes = new APITypeGenerator(appDir).scanAPIRoutes();

    expect(routes).toHaveLength(1);
    expect(routes[0]?.methods).toEqual(["POST"]);
  });

  it("detects the HTTP names exposed by export lists", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "farm-api-types-"));
    const appDir = path.join(root, "src", "app");
    const aliasedRouteDir = path.join(appDir, "api", "aliased");
    const listedRouteDir = path.join(appDir, "api", "listed");
    const renamedRouteDir = path.join(appDir, "api", "renamed");
    mkdirSync(aliasedRouteDir, { recursive: true });
    mkdirSync(listedRouteDir, { recursive: true });
    mkdirSync(renamedRouteDir, { recursive: true });

    writeFileSync(
      path.join(aliasedRouteDir, "route.ts"),
      "const handler = async () => new Response('ok');\nexport { handler as GET };\n",
    );
    writeFileSync(
      path.join(listedRouteDir, "route.ts"),
      "const GET = async () => new Response('ok');\nconst POST = GET;\nexport { GET, POST };\n",
    );
    writeFileSync(
      path.join(renamedRouteDir, "route.ts"),
      "const GET = async () => new Response('ok');\nexport { GET as handler };\n",
    );

    const generator = new APITypeGenerator(appDir);
    const routes = generator.scanAPIRoutes();

    expect(routes.find((route) => route.path === "/api/aliased")?.methods).toEqual(["GET"]);
    expect(routes.find((route) => route.path === "/api/listed")?.methods).toEqual(["GET", "POST"]);
    expect(routes.some((route) => route.path === "/api/renamed")).toBe(false);
  });

  it("keeps non-overridden layer methods and imports each winning source", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "farm-api-types-layers-"));
    const layerAppDir = path.join(root, "layer", "src", "app");
    const projectAppDir = path.join(root, "project", "src", "app");
    const layerRoute = path.join(layerAppDir, "api", "users", "route.ts");
    const projectRoute = path.join(projectAppDir, "api", "users", "route.ts");
    mkdirSync(path.dirname(layerRoute), { recursive: true });
    mkdirSync(path.dirname(projectRoute), { recursive: true });
    writeFileSync(
      layerRoute,
      "export const GET = async () => new Response('layer');\nexport const PATCH = GET;\n",
    );
    writeFileSync(
      projectRoute,
      "export const GET = async () => new Response('project');\nexport const POST = GET;\n",
    );
    const outputPath = path.join(projectAppDir, "..", "lib", "api.generated.ts");

    const generator = new APITypeGenerator([layerAppDir, projectAppDir]);
    const routes = generator.scanAPIRoutes();
    const content = generator.generateAPIRouter(routes, { outFile: outputPath });
    const layerImport = path
      .relative(path.dirname(outputPath), layerRoute)
      .replace(/\\/g, "/")
      .replace(/\.ts$/, "");
    const projectImport = path
      .relative(path.dirname(outputPath), projectRoute)
      .replace(/\\/g, "/")
      .replace(/\.ts$/, "");

    expect(routes).toEqual([
      expect.objectContaining({ filePath: layerRoute, methods: ["PATCH"] }),
      expect.objectContaining({ filePath: projectRoute, methods: ["GET", "POST"] }),
    ]);
    expect(content).toContain(
      `import type { PATCH as PATCH_users } from ${JSON.stringify(layerImport)};`,
    );
    expect(content).toContain(
      `import type { GET as GET_users } from ${JSON.stringify(projectImport)};`,
    );
    expect(content).toContain(
      `import type { POST as POST_users } from ${JSON.stringify(projectImport)};`,
    );
    expect(content).toContain("get: typeof GET_users;");
    expect(content).toContain("post: typeof POST_users;");
    expect(content).toContain("patch: typeof PATCH_users;");
  });

  describe("Polyroute routes", () => {
    const ALL_METHODS = ["GET", "HEAD", "QUERY", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"];
    const temporaryRoots = new Set<string>();

    afterEach(() => {
      for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
      temporaryRoots.clear();
    });

    function createNativeRouteApp() {
      const root = mkdtempSync(path.join(os.tmpdir(), "farm-api-types-polyroute-"));
      temporaryRoots.add(root);
      const appDir = path.join(root, "src", "app");
      const write = (relativePath: string, content: string) => {
        const filePath = path.join(appDir, relativePath);
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(filePath, content);
        return filePath;
      };
      write("api/hello/route.ts", "export const GET = async () => new Response('ok');\n");
      write("api/primes/route.rs", "// Rust\n");
      write("api/slug/route.go", "package main\n");
      write(
        "api/slug/route.d.go.ts",
        [
          'import type { TypedEndpoint } from "@farm.js/core/api";',
          "export declare const GET: TypedEndpoint<never, { text: string }, { slug: string }>;",
          "export declare function PUT(): Promise<Response>;",
          "declare const PATCH: TypedEndpoint;",
          "export { PATCH };",
          "export const POST: TypedEndpoint<{ text: string }, never, { slug: string }>;",
          "export type DELETE = TypedEndpoint;",
          "export interface OPTIONS {}",
          "",
        ].join("\n"),
      );
      write("api/greet/route.blood", "pub fn handle() {}\n");
      write("api/greet/route.d.blood.ts", "export declare function GET(): Promise<Response>;\n");
      write("api/stats/route.py", "def POST(request): ...\n");
      write("api/stats/route.d.py.ts", "export type Stats = { count: number };\n");
      return { root, appDir };
    }

    it("leaves them out unless the app loads Polyroute", () => {
      const { appDir } = createNativeRouteApp();

      const routes = new APITypeGenerator(appDir).scanAPIRoutes();

      expect(routes.map((route) => route.path)).toEqual(["/api/hello"]);
    });

    it("types an undeclared route as every method and a declared one by its value exports", () => {
      const { appDir } = createNativeRouteApp();

      const routes = new APITypeGenerator(appDir, { polyroute: true }).scanAPIRoutes();

      expect(routes).toEqual([
        {
          path: "/api/greet",
          methods: ["GET"],
          filePath: path.join(appDir, "api", "greet", "route.blood"),
          relativePath: path.join("api", "greet", "route.blood"),
          declaration: {
            filePath: path.join(appDir, "api", "greet", "route.d.blood.ts"),
            relativePath: path.join("api", "greet", "route.d.blood.ts"),
          },
        },
        expect.objectContaining({ path: "/api/hello", methods: ["GET"] }),
        {
          path: "/api/primes",
          methods: ALL_METHODS,
          filePath: path.join(appDir, "api", "primes", "route.rs"),
          relativePath: path.join("api", "primes", "route.rs"),
        },
        {
          path: "/api/slug",
          methods: ["GET", "POST", "PUT", "PATCH"],
          filePath: path.join(appDir, "api", "slug", "route.go"),
          relativePath: path.join("api", "slug", "route.go"),
          declaration: {
            filePath: path.join(appDir, "api", "slug", "route.d.go.ts"),
            relativePath: path.join("api", "slug", "route.d.go.ts"),
          },
        },
      ]);
    });

    it("imports declared methods from the declaration and leaves the rest untyped", async () => {
      const { root, appDir } = createNativeRouteApp();
      const outputPath = path.join(root, "src", "lib", "api.generated.ts");
      const generator = new APITypeGenerator(appDir, { polyroute: true });

      const content = generator.generateAPIRouter(generator.scanAPIRoutes(), {
        outFile: outputPath,
      });

      expect(content).toContain('import type { TypedEndpoint } from "@farm.js/core/api";');
      expect(content).toContain(
        'import type { GET as GET_slug } from "../app/api/slug/route.d.go";',
      );
      expect(content).toContain(
        'import type { PATCH as PATCH_slug } from "../app/api/slug/route.d.go";',
      );
      expect(content).not.toContain("route.rs");
      expect(content).not.toContain("DELETE_slug");
      for (const method of ALL_METHODS) {
        expect(content).toContain(`${method.toLowerCase()}: TypedEndpoint<any, any>;`);
      }
      expect(content).toContain("get: typeof GET_slug;");
      expect(content).toContain(
        `path: "/api/primes",\n    methods: [${[...ALL_METHODS]
          .sort()
          .map((method) => JSON.stringify(method))
          .join(", ")}],`,
      );
      expect(content).toContain(
        'path: "/api/slug",\n    methods: ["GET", "PATCH", "POST", "PUT"],',
      );
      expect(content).not.toContain("/api/stats");
      const formatted = await format("api.generated.ts", content);
      expect(formatted.errors).toEqual([]);
    });

    it("warns about a declaration it can't parse and leaves that route out", () => {
      const { appDir } = createNativeRouteApp();
      const declarationPath = path.join(appDir, "api", "slug", "route.d.go.ts");
      writeFileSync(declarationPath, "export declare const GET: ;\n");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const routes = new APITypeGenerator(appDir, { polyroute: true }).scanAPIRoutes();

        expect(routes.map((route) => route.path)).toEqual([
          "/api/greet",
          "/api/hello",
          "/api/primes",
        ]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]![0]).toBe(`Failed to read route declaration ${declarationPath}:`);
      } finally {
        warn.mockRestore();
      }
    });

    it("shares one core API import with plugin route types", () => {
      const generator = new APITypeGenerator("/tmp/app", { polyroute: true });

      const content = generator.generateAPIRouter(
        [
          {
            path: "/api/primes",
            methods: ["GET"],
            filePath: "/tmp/app/api/primes/route.rs",
            relativePath: "api/primes/route.rs",
          },
        ],
        {
          outFile: "/tmp/app/lib/api.generated.ts",
          pluginConfigs: ["/tmp/farm.config.ts"],
          pluginRoutes: [],
        },
      );

      expect(content).toContain(
        'import type { PluginAPIRouter, TypedEndpoint } from "@farm.js/core/api";',
      );
      expect(content.match(/from "@farm\.js\/core\/api"/g)).toHaveLength(1);
    });
  });
});
