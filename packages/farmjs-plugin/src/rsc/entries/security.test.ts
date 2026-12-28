import { registerAPIRouteShape } from "@farm.js/core/api/runtime";
import { describe, expect, it, vi } from "vitest";
import { createApiClients } from "@farm.js/core/client";
import {
  _runWithAPIRequestRuntime,
  _runWithCurrentRequest,
  _runWithAfterRequest,
  applyProductionMiddlewareHeaders,
  cloneFarmRequestWithContext,
  mergeMetadata,
  mergeModuleViewport,
  resolveMetadataTitle,
} from "@farm.js/core/internal/production-runtime";
import { transformWithEsbuild } from "vite";
import {
  getAllowedAPIRouteMethods,
  invokeAPIRouteEndpoint,
  matchAPIRouteAtBasePath,
} from "@farm.js/core/api/runtime";
import type { EntryContext } from "../types.js";
import { generateClientEntry } from "./client.js";
import { generateRscEntry } from "./rsc.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  routesDir: "app",
  globalCssPath: "/src/app/globals.css",
  actionsEnabled: true,
  serverActions: {
    allowedOrigins: ["https://proxy.example.com"],
    bodySizeLimit: 500_000,
  },
  deploymentId: "release-2",
  debug: false,
};

describe("generated server action security", () => {
  it("imports an existing global stylesheet into the development browser graph", () => {
    const development = { ...context, development: true };
    const entry = generateClientEntry(development);

    expect(entry).toContain(
      'const farmGlobalStylesheets = import.meta.glob("/src/app/globals.css", {',
    );
    expect(entry).toContain("eager: true");
    expect(entry).toContain("import: 'default'");
    expect(entry).toContain("query: '?url'");
    expect(entry).toContain("export const farmGlobalStylesheet");
    expect(generateClientEntry({ ...development, globalCssPath: undefined })).not.toContain(
      "globals.css",
    );
  });

  it("hands matched API routes a clone that preserves the request context and body", () => {
    const entry = generateRscEntry(context);

    // Collecting a plain clone can cancel the original's unread body on Node 22.13 to 22.20.
    expect(entry).toContain(
      "await handleAPIRequest(cloneFarmRequestWithContext(request), apiMatch)",
    );
    expect(entry).toMatch(
      /import \{[^}]*\bcloneFarmRequestWithContext\b[^}]*\} from '@farm\.js\/core\/internal\/production-runtime'/,
    );
    expect(entry).not.toContain("request.clone()");
  });

  it("validates and bounds requests before decoding or executing actions", () => {
    const entry = generateRscEntry(context);

    expect(entry).toContain("from '@farm.js/core/server-action-security'");
    expect(entry).toContain(
      'const serverActionSecurity = {"allowedOrigins":["https://proxy.example.com"],"bodySizeLimit":500000};',
    );
    expect(entry).toContain("await prepareServerActionRequest(");
    expect(entry.indexOf("validateServerActionRequest(request")).toBeLessThan(
      entry.indexOf("const middlewareResult = await executeMiddleware(request"),
    );
    expect(entry.indexOf("await prepareServerActionRequest(")).toBeLessThan(
      entry.indexOf("await decodeReply("),
    );
    expect(entry).toContain("await runWithServerActionRequest(request");
    expect(entry).toContain("sanitizeServerActionError(e)");
    expect(entry).toContain("headers.set('cache-control', 'no-store')");
    const outerCatch = entry.lastIndexOf("} catch (err) {");
    const sanitizedPostFailure = entry.indexOf(
      "return new Response('Server function failed'",
      outerCatch,
    );
    expect(outerCatch).toBeGreaterThan(-1);
    expect(sanitizedPostFailure).toBeGreaterThan(outerCatch);
    expect(entry.slice(outerCatch, sanitizedPostFailure)).toContain(
      "if (request.method === 'POST')",
    );
    expect(entry).not.toContain("returnValue = { ok: false, data: e }");
  });

  it("checks an action's origin against a trusted proxy's forwarded origin under trustProxy", () => {
    const untrusted = generateRscEntry(context);
    expect(untrusted).toContain("const serverActionRequestOptions = { trustProxy: false };");

    const trusted = generateRscEntry({ ...context, server: { trustProxy: true } });
    expect(trusted).toContain("const serverActionRequestOptions = { trustProxy: true };");
    expect(trusted).toContain(
      "validateServerActionRequest(request, serverActionSecurity, serverActionRequestOptions);",
    );
    expect(trusted).toMatch(
      /prepareServerActionRequest\(\s*request,\s*serverActionSecurity,[^;]*actionId,\s*serverActionRequestOptions,\s*\)/,
    );
  });

  it("keeps browser action requests same-origin and turns failures into Errors", () => {
    const entry = generateClientEntry(context);

    expect(entry).toContain("credentials: 'same-origin'");
    expect(entry).toContain("redirect: 'error'");
    expect(entry).toContain("cache: 'no-store'");
    expect(entry).toContain("function createFarmServerFnTransportError(value)");
    expect(entry).toContain("Symbol.for('farm.server-fn.failure')");
    expect(entry).toContain("throw createFarmServerFnTransportError(p.returnValue?.data)");
    expect(entry).not.toContain("throw p.returnValue?.data");
    expect(entry).toContain("shouldApplyFarmServerQueryActionResult(serverQueryInvocation)");
    expect(entry.indexOf("if (shouldApplyFarmServerQueryActionResult")).toBeLessThan(
      entry.indexOf("setPayloadRef.current?.(p)"),
    );
  });

  it("emits the resolved global stylesheet URL for every routes directory shape", () => {
    const development = { ...context, development: true };
    const defaultEntry = generateClientEntry(development);
    const customEntry = generateClientEntry({
      ...development,
      globalCssPath: "/src/routes/globals.css",
      routesDir: " routes ",
    });
    const rootEntry = generateClientEntry({
      ...development,
      globalCssPath: "/src/globals.css",
      routesDir: "",
    });

    expect(defaultEntry).toContain(
      'const farmGlobalStylesheets = import.meta.glob("/src/app/globals.css", {',
    );
    expect(customEntry).toContain('import.meta.glob("/src/routes/globals.css", {');
    expect(rootEntry).toContain('import.meta.glob("/src/globals.css", {');
  });

  it("uses the shared middleware runtime and server context during RSC rendering", () => {
    const entry = generateRscEntry(context);

    expect(entry).toContain("createProductionMiddlewareRunner");
    expect(entry).toContain("path: middlewarePathToRoute(filePath)");
    expect(entry).toContain("const middlewareContext = middlewareResult.context");
    expect(entry).toContain("_runWithMiddlewareData(middlewareResult.data");
    expect(entry).toContain("_runWithMiddlewareContext(middlewareContext");
    expect(entry).toContain("middlewareHeaders.set('cache-control', 'private, no-store')");
  });

  it("binds paired local callers to the RSC request's route runtime", async () => {
    const entry = generateRscEntry(context);
    const start = entry.indexOf("async function handleFarmPageOrMarkdown(request, context)");
    const end = entry.indexOf("export default", start);
    const { api } = createApiClients<{
      hello: {
        get: { __types: { body: never; query: never; response: { cookie: string | null } } };
      };
    }>();
    const dispatch = vi.fn(async (request: Request) => {
      expect(new URL(request.url).pathname).toBe("/backend/hello");
      return Response.json({ cookie: request.headers.get("cookie") });
    });
    const handle = new Function(
      "_runWithAPIRequestRuntime",
      "_runWithCurrentRequest",
      "_runWithAfterRequest",
      "matchAPIRouteAtBasePath",
      "apiRouteMap",
      "handleAPIRequest",
      "handleFarmRequest",
      "farmApiBasePath",
      "farmMarkdownConfig",
      "withFarmDeploymentCookie",
      `${entry.slice(start, end)}; return handler;`,
    )(
      _runWithAPIRequestRuntime,
      _runWithCurrentRequest,
      _runWithAfterRequest,
      matchAPIRouteAtBasePath,
      new Map([["/api/hello", { path: "/api/hello" }]]),
      dispatch,
      async () => Response.json(await api.hello.get()),
      "/backend",
      { enabled: false },
      (_request: Request, response: Response) => response,
    );
    const response = await handle(
      new Request("https://farm.test/page", { headers: { cookie: "session=rsc" } }),
    );
    expect((await response.json()).data).toEqual({ cookie: "session=rsc" });
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it("bundles production API routes and dispatches them outside the server-action pipeline", () => {
    const entry = generateRscEntry(context);

    expect(entry).toContain(
      'import.meta.glob("/src/app/api/**/route.{tsx,jsx,ts,js}", { eager: true })',
    );
    expect(entry).toContain("getProgrammaticApiRoutes(routeModule)");
    expect(entry).toContain("from '@farm.js/core/api/runtime'");
    expect(entry).toContain("'GET', 'HEAD', 'QUERY', 'POST'");
    expect(entry).toContain("method === 'HEAD' ? match.route.handlers.GET : undefined");
    expect(entry).toContain("getAllowedAPIRouteMethods(match.route).join(', ')");
    expect(entry).toContain("invokeAPIRouteEndpoint(endpoint, request, match.params)");
    expect(entry).toContain("error: 'Internal Server Error'");
    expect(entry).not.toContain("error?.message || 'Internal Server Error'");
    expect(entry).toContain("if (request.method === 'POST' && !isInitialApiRequest)");
    expect(entry).toContain("applyProductionMiddlewareHeaders(apiResponse, middlewareHeaders)");

    const apiClassification = entry.indexOf("const initialApiMatch = matchAPIRouteAtBasePath(");
    const actionValidation = entry.indexOf("validateServerActionRequest(request");
    const middleware = entry.indexOf("const middlewareResult = await executeMiddleware(request");
    const apiDispatch = entry.indexOf(
      "const apiResponse = await handleAPIRequest(cloneFarmRequestWithContext(request), apiMatch)",
    );
    const actionDecode = entry.indexOf("await prepareServerActionRequest(");
    expect(apiClassification).toBeGreaterThan(-1);
    expect(apiClassification).toBeLessThan(actionValidation);
    expect(actionValidation).toBeLessThan(middleware);
    expect(middleware).toBeLessThan(apiDispatch);
    expect(apiDispatch).toBeLessThan(actionDecode);
  });

  it("clones only API hits and keeps QUERY and implicit HEAD behavior in the generated runtime", async () => {
    const entry = generateRscEntry(context);
    const registryStart = entry.indexOf("const apiRouteMethods =");
    const registryEnd = entry.indexOf("\n\nregisterApiRouteSources(apiRouteModules", registryStart);
    const { apiRouteMap, registerApiRouteSources } = new Function(
      "registerAPIRouteShape",
      `${entry.slice(registryStart, registryEnd)}; return { apiRouteMap, registerApiRouteSources };`,
    )(registerAPIRouteShape) as {
      apiRouteMap: Map<
        string,
        { path: string; methods: string[]; handlers: Record<string, Function> }
      >;
      registerApiRouteSources: (
        fileModules: Array<{
          sourceIndex: number;
          filePath: string;
          relativePath: string;
          module: Record<string, Function>;
        }>,
        definitionModules: unknown[],
        sourceCount: number,
      ) => void;
    };
    const get = () => new Response("get", { headers: { "x-handler": "get" } });
    const query = async (request: Request) => Response.json({ query: await request.json() });
    registerApiRouteSources(
      [
        {
          sourceIndex: 0,
          filePath: "/src/app/api/items/route.ts",
          relativePath: "/api/items/route.ts",
          module: { GET: get, QUERY: query },
        },
        {
          sourceIndex: 0,
          filePath: "/src/app/api/explicit/route.ts",
          relativePath: "/api/explicit/route.ts",
          module: {
            GET: get,
            HEAD: () => new Response("head", { headers: { "x-handler": "head" } }),
          },
        },
      ],
      [],
      1,
    );

    expect(apiRouteMap.get("/api/items")?.handlers.QUERY).toBe(query);

    const handlerStart = entry.indexOf("async function handleAPIRequest(");
    const handlerEnd = entry.indexOf("\nconst farmMiddlewareRunner", handlerStart);
    const initialStart = entry.indexOf("const initialPathname =");
    const initialEnd = entry.indexOf("isInitialApiRequest =", initialStart);
    const dispatchStart = entry.indexOf("if (farmImageHandler && url.pathname");
    const dispatchEnd = entry.indexOf("if (isFarmAPIPathname(url.pathname", dispatchStart);
    const clone = vi.fn(cloneFarmRequestWithContext);
    const match = vi.fn(matchAPIRouteAtBasePath);
    const createHandler = new Function(
      "apiRouteMap",
      "matchAPIRouteAtBasePath",
      "getAllowedAPIRouteMethods",
      "invokeAPIRouteEndpoint",
      "farmApiBasePath",
      "cloneFarmRequestWithContext",
      "applyProductionMiddlewareHeaders",
      `${entry.slice(handlerStart, handlerEnd)}
      return async (request, originalUrl = request.url) => {
        let url = new URL(originalUrl, request.url);
        ${entry.slice(initialStart, initialEnd)}
        url = new URL(request.url);
        const farmImageHandler = null;
        const middlewareHeaders = new Headers();
        ${entry.slice(dispatchStart, dispatchEnd)}
      };`,
    );
    const handleAPIRequest = createHandler(
      apiRouteMap,
      match,
      getAllowedAPIRouteMethods,
      invokeAPIRouteEndpoint,
      "/api",
      clone,
      applyProductionMiddlewareHeaders,
    ) as (request: Request, originalUrl?: string) => Promise<Response | undefined>;

    const action = new Request("https://farm.test/page", {
      method: "POST",
      body: new URLSearchParams({ title: "farm" }),
    });
    expect(await handleAPIRequest(new Request(action.url))).toBeUndefined();
    expect(await handleAPIRequest(action)).toBeUndefined();
    expect(clone).not.toHaveBeenCalled();
    expect(match).toHaveBeenCalledTimes(2);
    expect(await action.text()).toBe("title=farm");

    const items = new Request("https://farm.test/api/items");
    const hit = await handleAPIRequest(items);
    expect(await hit?.text()).toBe("get");
    expect(clone).toHaveBeenCalledOnce();
    expect(match).toHaveBeenCalledTimes(3);

    // Middleware can rewrite both into and out of an API route.
    expect(await handleAPIRequest(new Request(action.url), "/api/items")).toBeUndefined();
    expect(clone).toHaveBeenCalledOnce();
    const rewritten = await handleAPIRequest(items, "/alias");
    expect(await rewritten?.text()).toBe("get");
    expect(clone).toHaveBeenCalledTimes(2);

    const headResponse = await handleAPIRequest(
      new Request("https://farm.test/api/items", { method: "HEAD" }),
    );
    expect(headResponse?.status).toBe(200);
    expect(headResponse?.headers.get("x-handler")).toBe("get");
    expect(await headResponse?.text()).toBe("");

    const explicitHead = await handleAPIRequest(
      new Request("https://farm.test/api/explicit", { method: "HEAD" }),
    );
    expect(explicitHead?.headers.get("x-handler")).toBe("head");
    expect(await explicitHead?.text()).toBe("");
    const queryResponse = await handleAPIRequest(
      new Request("https://farm.test/api/items", {
        method: "QUERY",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ term: "farm" }),
      }),
    );
    expect(queryResponse?.status).toBe(200);
    expect(await queryResponse?.json()).toEqual({ query: { term: "farm" } });

    const rejected = await handleAPIRequest(
      new Request("https://farm.test/api/items", { method: "POST" }),
    );
    expect(rejected?.status).toBe(405);
    expect(rejected?.headers.get("allow")).toBe("GET, HEAD, QUERY");
  });

  it("merges layout/page metadata and clears stale document metadata during navigation", async () => {
    const serverEntry = generateRscEntry(context);
    const clientEntry = generateClientEntry(context);

    const rootToNestedLayouts = serverEntry.indexOf(
      "for (let depth = 0; depth <= parts.length; depth++)",
    );
    expect(rootToNestedLayouts).toBeGreaterThan(-1);

    const resolveStart = serverEntry.indexOf("async function resolveFarmRouteMetadata(");
    const resolveEnd = serverEntry.indexOf("\n}\n", resolveStart) + 2;
    expect(resolveStart).toBeGreaterThan(-1);
    const resolveFarmRouteMetadata = new Function(
      "mergeMetadata",
      "mergeModuleViewport",
      `${serverEntry.slice(resolveStart, resolveEnd)}; return resolveFarmRouteMetadata;`,
    )(mergeMetadata, mergeModuleViewport) as (
      layouts: Array<Record<string, unknown>>,
      page: Record<string, unknown> | undefined,
      props: { params: Record<string, string>; searchParams: Record<string, string> },
    ) => Promise<Record<string, any>>;
    // Layouts root to leaf, then the page; generateMetadata() results merge like static
    // metadata, and a layout's title template wraps the titles below it.
    const metadata = await resolveFarmRouteMetadata(
      [
        { metadata: { title: { template: "%s · Site", default: "Site" }, description: "Root" } },
        { generateMetadata: async () => ({ title: "Nested" }) },
      ],
      {
        generateMetadata: async ({ params }: { params: { id: string } }) => ({
          description: `Page ${params.id}`,
        }),
      },
      { params: { id: "1" }, searchParams: {} },
    );
    expect(resolveMetadataTitle(metadata.title)).toBe("Nested · Site");
    expect(metadata.description).toBe("Page 1");
    expect(
      await resolveFarmRouteMetadata([], undefined, { params: {}, searchParams: {} }),
    ).not.toHaveProperty("title");

    const layoutsStart = serverEntry.indexOf("function getRouteModules(");
    const layoutsEnd = serverEntry.indexOf("\n}\n\n/**\n * Main request handler", layoutsStart) + 2;
    const applicableLayouts = new Function(`
      const root = { default() {}, metadata: { title: 'Root' } };
      const nested = { default() {}, metadata: { description: 'Nested description' } };
      const nearest = { default() {}, metadata: { title: 'Nearest' } };
      const layouts = {
        '/layout.tsx': root,
        '/team/layout.tsx': nested,
        '/team/settings/layout.tsx': nearest,
      };
      ${serverEntry.slice(layoutsStart, layoutsEnd)};
      return getLayoutModules('/team/settings/page.tsx');
    `)() as Array<{ metadata: { title?: string; description?: string } }>;
    expect(applicableLayouts.map(({ metadata }) => metadata)).toEqual([
      { title: "Root" },
      { description: "Nested description" },
      { title: "Nearest" },
    ]);

    expect(serverEntry).toContain("metadata: { title: metadataTitle },");
    expect(serverEntry).toContain("    metadataHead,\n");
    expect(clientEntry).toContain(
      "document.title = typeof payload.metadata?.title === 'string' ? payload.metadata.title : '';",
    );
    expect(clientEntry).toContain("applyMetadataHead(payload.metadataHead ?? '');");
  });

  it("rejects stale actions before decoding and only reloads safe navigation", () => {
    const serverEntry = generateRscEntry(context);
    const clientEntry = generateClientEntry(context);

    expect(serverEntry).toContain('const farmDeploymentId = "release-2"');
    expect(serverEntry).toContain("_withFarmDeploymentCookie(request, response, farmDeploymentId");
    expect(serverEntry.indexOf("getFarmDeploymentMismatch(request")).toBeLessThan(
      serverEntry.indexOf("validateServerActionRequest(request"),
    );

    expect(clientEntry).toContain("createFarmDeploymentRequestHeaders(farmDeploymentId");
    expect(clientEntry).toContain("throw reportDeploymentMismatch(res)");
    expect(clientEntry).toContain("location.assign(url)");

    const actionStart = clientEntry.indexOf("setServerCallback(async");
    const actionEnd = clientEntry.indexOf("// Debug logging helper");
    const actionClient = clientEntry.slice(actionStart, actionEnd);
    expect(actionClient).not.toContain("location.assign(");
    expect(actionClient).not.toContain("location.reload(");
  });

  it("merges layer route roots before project routes", async () => {
    const entry = generateRscEntry({
      ...context,
      routeRoots: [
        {
          name: "admin-layer",
          base: "../../layers/admin/src/app",
          glob: "../../layers/admin/src/app",
        },
        {
          name: "project",
          base: "../../src/app",
          glob: "../../src/app",
        },
      ],
    });

    expect(entry).toContain(
      'import.meta.glob("../../layers/admin/src/app/**/page.{tsx,jsx,ts,js}"',
    );
    expect(entry).toContain('import.meta.glob("../../src/app/**/page.{tsx,jsx,ts,js}"');
    expect(entry.indexOf("modules: pages0")).toBeLessThan(entry.indexOf("modules: pages1"));
    expect(entry).toContain("merged[relative] = module");
    expect(entry).toContain(
      'name: "admin-layer", base: "../../layers/admin/src", modules: routeDefinitionModules0',
    );
    expect(entry).toContain('name: "project", base: "../../src", modules: routeDefinitionModules1');
    await expect(
      transformWithEsbuild(entry, "layered-entry.rsc.tsx", { loader: "tsx" }),
    ).resolves.toMatchObject({ code: expect.any(String) });
  });

  it("keeps distinct layer/project root APIs and overrides only matching route methods", () => {
    const entry = generateRscEntry({
      ...context,
      routeRoots: [
        {
          name: "base-layer",
          base: "../../layers/base/src/app",
          glob: "../../layers/base/src/app",
        },
        {
          name: "project",
          base: "../../src/app",
          glob: "../../src/app",
        },
      ],
    });

    const collectStart = entry.indexOf("function collectRouteModuleEntries(sources)");
    const collectEnd = entry.indexOf("\n}\n\nconst pages", collectStart) + 2;
    const collectRouteModuleEntries = new Function(
      `${entry.slice(collectStart, collectEnd)}; return collectRouteModuleEntries;`,
    )() as (
      sources: Array<{
        name: string;
        base: string;
        modules: Record<string, unknown>;
      }>,
    ) => Array<{
      sourceIndex: number;
      sourceName: string;
      filePath: string;
      relativePath: string;
      module: Record<string, any>;
    }>;

    const layerOnly = Object.assign(() => "layer", {
      __path: "/api/layer-only",
      __method: "GET",
    });
    const layerShared = Object.assign(() => "layer-shared", {
      __path: "/api/shared",
      __method: "GET",
    });
    const projectOnly = Object.assign(() => "project", {
      __path: "/api/project-only",
      __method: "GET",
    });
    const projectShared = Object.assign(() => "project-shared", {
      __path: "/api/shared",
      __method: "GET",
    });
    const projectSharedPost = Object.assign(() => "project-post", {
      __path: "/api/shared",
      __method: "POST",
    });

    const modules = collectRouteModuleEntries([
      {
        name: "base-layer",
        base: "../../layers/base/src",
        modules: {
          "../../layers/base/src/routes.ts": { layerOnly, layerShared },
        },
      },
      {
        name: "project",
        base: "../../src",
        modules: {
          "../../src/routes.ts": {
            projectOnly,
            projectShared,
            projectSharedPost,
          },
        },
      },
    ]);

    expect(modules.map(({ sourceIndex, sourceName }) => [sourceIndex, sourceName])).toEqual([
      [0, "base-layer"],
      [1, "project"],
    ]);

    const registryStart = entry.indexOf("const apiRouteMethods =");
    const registryEnd = entry.indexOf("\n\nregisterApiRouteSources(apiRouteModules", registryStart);
    const { apiRouteMap, registerApiRouteSources } = new Function(
      "registerAPIRouteShape",
      `${entry.slice(registryStart, registryEnd)}; return { apiRouteMap, registerApiRouteSources };`,
    )(registerAPIRouteShape) as {
      apiRouteMap: Map<string, { handlers: Record<string, Function> }>;
      registerApiRouteSources: (
        fileModules: unknown[],
        definitionModules: typeof modules,
        sourceCount: number,
      ) => void;
    };

    registerApiRouteSources([], modules, 2);

    expect(apiRouteMap.get("/api/layer-only")?.handlers.GET).toBe(layerOnly);
    expect(apiRouteMap.get("/api/project-only")?.handlers.GET).toBe(projectOnly);
    expect(apiRouteMap.get("/api/shared")?.handlers.GET).toBe(projectShared);
    expect(apiRouteMap.get("/api/shared")?.handlers.POST).toBe(projectSharedPost);
  });

  it("rejects duplicate API methods within one route source", () => {
    const entry = generateRscEntry(context);
    const registryStart = entry.indexOf("const apiRouteMethods =");
    const registryEnd = entry.indexOf("\n\nregisterApiRouteSources(apiRouteModules", registryStart);
    const { registerApiRouteSources } = new Function(
      "registerAPIRouteShape",
      `${entry.slice(registryStart, registryEnd)}; return { registerApiRouteSources };`,
    )(registerAPIRouteShape) as {
      registerApiRouteSources: (
        fileModules: unknown[],
        definitionModules: Array<{
          sourceIndex: number;
          filePath: string;
          module: Record<string, Function>;
        }>,
        sourceCount: number,
      ) => void;
    };
    const first = Object.assign(() => "first", {
      __path: "/api/shared",
      __method: "GET",
    });
    const second = Object.assign(() => "second", {
      __path: "/api/shared",
      __method: "GET",
    });

    expect(() =>
      registerApiRouteSources(
        [],
        [
          { sourceIndex: 0, filePath: "/src/routes-a.ts", module: { first } },
          { sourceIndex: 0, filePath: "/src/routes-b.ts", module: { second } },
        ],
        1,
      ),
    ).toThrow(
      "Duplicate API route for GET /api/shared: /src/routes-a.ts conflicts with /src/routes-b.ts",
    );
  });

  it("keeps project precedence when layer and project APIs use different discovery styles", () => {
    const entry = generateRscEntry({
      ...context,
      routeRoots: [
        {
          name: "base-layer",
          base: "../../layers/base/src/app",
          glob: "../../layers/base/src/app",
        },
        {
          name: "project",
          base: "../../src/app",
          glob: "../../src/app",
        },
      ],
    });

    const registryStart = entry.indexOf("const apiRouteMethods =");
    const registryEnd = entry.indexOf("\n\nregisterApiRouteSources(apiRouteModules", registryStart);
    const { apiRouteMap, registerApiRouteSources } = new Function(
      "registerAPIRouteShape",
      `${entry.slice(registryStart, registryEnd)}; return { apiRouteMap, registerApiRouteSources };`,
    )(registerAPIRouteShape) as {
      apiRouteMap: Map<string, { handlers: Record<string, Function> }>;
      registerApiRouteSources: (
        fileModules: Array<{
          sourceIndex: number;
          filePath: string;
          relativePath: string;
          module: Record<string, Function>;
        }>,
        definitionModules: Array<{
          sourceIndex: number;
          filePath: string;
          module: Record<string, Function>;
        }>,
        sourceCount: number,
      ) => void;
    };

    const layerProgrammatic = Object.assign(() => "layer-programmatic", {
      __path: "/api/project-file-wins",
      __method: "GET",
    });
    const projectFile = () => "project-file";
    const layerFile = () => "layer-file";
    const projectProgrammatic = Object.assign(() => "project-programmatic", {
      __path: "/api/project-programmatic-wins",
      __method: "GET",
    });

    registerApiRouteSources(
      [
        {
          sourceIndex: 0,
          filePath: "../../layers/base/src/app/api/project-programmatic-wins/route.ts",
          relativePath: "/api/project-programmatic-wins/route.ts",
          module: { GET: layerFile },
        },
        {
          sourceIndex: 1,
          filePath: "../../src/app/api/project-file-wins/route.ts",
          relativePath: "/api/project-file-wins/route.ts",
          module: { GET: projectFile },
        },
      ],
      [
        {
          sourceIndex: 0,
          filePath: "../../layers/base/src/routes.ts",
          module: { layerProgrammatic },
        },
        {
          sourceIndex: 1,
          filePath: "../../src/routes.ts",
          module: { projectProgrammatic },
        },
      ],
      2,
    );

    expect(apiRouteMap.get("/api/project-file-wins")?.handlers.GET).toBe(projectFile);
    expect(apiRouteMap.get("/api/project-programmatic-wins")?.handlers.GET).toBe(
      projectProgrammatic,
    );
  });

  it("emits syntactically valid RSC and browser entries", async () => {
    await expect(
      transformWithEsbuild(generateRscEntry(context), "entry.rsc.tsx", {
        loader: "tsx",
      }),
    ).resolves.toMatchObject({ code: expect.any(String) });
    await expect(
      transformWithEsbuild(generateClientEntry(context), "entry.browser.tsx", {
        loader: "tsx",
      }),
    ).resolves.toMatchObject({ code: expect.any(String) });
  });
});

describe("RSC client link interceptor respects modified and non-primary clicks", () => {
  function extractHandleClickFactory(entry: string) {
    const start = entry.indexOf("const handleClick = (e) => {");
    const end = entry.indexOf("document.addEventListener('click', handleClick);", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const slice = entry.slice(start, end);
    return new Function("location", "history", "navigate", `${slice} return handleClick;`) as (
      location: any,
      history: any,
      nav: any,
    ) => (e: any) => void;
  }

  const origin = "https://farm.test";

  function makeLink(overrides: Record<string, any> = {}) {
    return {
      href: `${origin}/page`,
      origin,
      protocol: "https:",
      download: false,
      target: "",
      ownerDocument: { querySelector: () => null },
      hasAttribute: () => false,
      ...overrides,
    };
  }

  function makeEvent(link: any, overrides: Record<string, any> = {}) {
    return {
      target: { closest: () => link },
      preventDefault: vi.fn(),
      metaKey: false,
      altKey: false,
      ctrlKey: false,
      shiftKey: false,
      button: 0,
      ...overrides,
    };
  }

  function harness() {
    const history = { pushState: vi.fn() };
    const nav = vi.fn();
    const location = { origin };
    const handleClick = extractHandleClickFactory(generateClientEntry(context))(
      location,
      history,
      nav,
    );
    return { history, nav, location, handleClick };
  }

  it("performs SPA navigation for a plain left-click on a same-origin link", () => {
    const { handleClick, history, nav } = harness();
    const e = makeEvent(makeLink());
    handleClick(e);
    expect(e.preventDefault).toHaveBeenCalledOnce();
    // The router's navigate() offers it to delegates, then writes history.
    expect(nav).toHaveBeenCalledExactlyOnceWith(`${origin}/page`, "push", { scroll: true });
    expect(history.pushState).not.toHaveBeenCalled();
  });

  it.each([
    ["metaKey", { metaKey: true }],
    ["ctrlKey", { ctrlKey: true }],
    ["shiftKey", { shiftKey: true }],
    ["altKey", { altKey: true }],
  ])("skips SPA navigation on %s-click so the browser opens a new tab", (_label, mods) => {
    const { handleClick, history, nav } = harness();
    const e = makeEvent(makeLink(), mods);
    handleClick(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(history.pushState).not.toHaveBeenCalled();
    expect(nav).not.toHaveBeenCalled();
  });

  it.each([
    ["middle-click", { button: 1 }],
    ["right-click", { button: 2 }],
  ])("skips SPA navigation on %s", (_label, mods) => {
    const { handleClick, history, nav } = harness();
    const e = makeEvent(makeLink(), mods);
    handleClick(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(history.pushState).not.toHaveBeenCalled();
    expect(nav).not.toHaveBeenCalled();
  });
});
