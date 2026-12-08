import { IncomingMessage } from "node:http";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { middleware, type MiddlewareContext } from "@farm.js/core/middleware";
import { afterEach, describe, expect, it, vi } from "vitest";
import farmApi from "../api/index.js";
import farmMiddleware, { type FarmMiddlewareOptions } from "./index.js";

/**
 * `ctx.request` is a Web Request in this plugin, as in `farm dev` and production, and reading its
 * body leaves the body for later middleware files and the API route. The plugin used to pass the
 * Node request, so `headers.get()` threw and a body read left the route waiting on an ended stream.
 */
const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup(options: FarmMiddlewareOptions = {}) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const root = mkdtempSync(path.join(tmpdir(), "farm-plugin-mw-web-request-"));
  roots.push(root);
  const routeFile = path.join(root, "src", "api", "echo", "route.ts");
  mkdirSync(path.dirname(routeFile), { recursive: true });
  writeFileSync(routeFile, "export const POST = () => new Response('ok');");

  const route = vi.fn(async (request: Request) => new Response(`echo: ${await request.text()}`));
  const handlers: Array<(req: any, res: any, next: (error?: unknown) => void) => unknown> = [];
  const server = {
    config: { root, publicDir: path.join(root, "public"), base: "/" },
    hot: undefined,
    middlewares: { use: (handler: (typeof handlers)[number]) => handlers.push(handler) },
    environments: {
      ssr: {
        runner: {
          import: vi.fn(async (filePath: string) =>
            filePath === routeFile ? { POST: route } : {},
          ),
        },
      },
    },
    moduleGraph: { invalidateModule: vi.fn() },
  } as any;

  (farmMiddleware(options).configureServer as any)(server)();
  (farmApi({ srcDir: "src" }).configureServer as any)(server)();
  await server.__farmMiddleware__.waitForDiscovery();
  await server.__farmApi__.waitForDiscovery();

  const use = (routePath: string, handler: (ctx: MiddlewareContext) => Promise<void>) =>
    server.__farmMiddleware__.getCache().set(routePath, {
      path: routePath,
      filePath: `<${routePath}>`,
      module: middleware().use(async (ctx, next) => {
        await handler(ctx);
        await next();
      }),
    });

  const post = async (body: string, headers: Record<string, string> = {}) => {
    const socket = new Socket();
    Object.defineProperty(socket, "remoteAddress", { value: "203.0.113.7" });
    const req = new IncomingMessage(socket);
    req.url = "/api/echo";
    req.method = "POST";
    req.headers = { host: "farm.test", "content-type": "text/plain", ...headers };
    req.push(body);
    req.push(null);

    const chunks: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      setHeader: vi.fn(),
      getHeader: vi.fn(),
      write: vi.fn((chunk: unknown) => {
        chunks.push(Buffer.from(chunk as Uint8Array).toString());
        return true;
      }),
      end: vi.fn((chunk?: unknown) => {
        if (chunk) chunks.push(Buffer.from(chunk as Uint8Array).toString());
        res.writableEnded = true;
      }),
    });
    for (const handler of handlers) {
      let passed = false;
      await handler(req, res, () => {
        passed = true;
      });
      if (!passed) break;
    }
    return { status: res.statusCode, body: chunks.join("") };
  };

  return { use, post, route };
}

describe("farmMiddleware ctx.request", () => {
  it("is a Web Request whose body the route still receives", async () => {
    const app = await setup();
    const seen: Record<string, unknown> = {};
    app.use("/", async (ctx) => {
      seen.isRequest = ctx.request instanceof Request;
      seen.url = ctx.request.url;
      seen.cookie = ctx.request.headers.get("cookie");
      seen.address = ctx.request.socket.remoteAddress;
      seen.body = await ctx.request.text();
    });

    expect(await app.post("hello", { cookie: "session=abc" })).toEqual({
      status: 200,
      body: "echo: hello",
    });
    expect(seen).toEqual({
      isRequest: true,
      url: "http://farm.test/api/echo",
      cookie: "session=abc",
      address: "203.0.113.7",
      body: "hello",
    });
  });

  it("lets a later middleware file read the body again", async () => {
    const app = await setup();
    const reads: string[] = [];
    app.use("/", async (ctx) => {
      reads.push(await ctx.request.text());
    });
    app.use("/api", async (ctx) => {
      reads.push(await ctx.request.text());
    });

    expect(await app.post("hello")).toEqual({ status: 200, body: "echo: hello" });
    expect(reads).toEqual(["hello", "hello"]);
  });

  it("answers 413 for a body over bodySizeLimit", async () => {
    const app = await setup({ bodySizeLimit: 4 });
    app.use("/", async (ctx) => {
      await ctx.request.text();
    });

    expect((await app.post("hello")).status).toBe(413);
    expect(app.route).not.toHaveBeenCalled();
  });
});
