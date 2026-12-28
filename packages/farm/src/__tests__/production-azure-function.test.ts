// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brotliDecompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const site = "https://example.azurestaticapps.net";

const files: Record<string, string> = {
  "package.json": JSON.stringify({
    private: true,
    type: "module",
    // Nitro asks Azure for Node 18 for any range but exactly "20" or "22".
    engines: { node: ">=22.13.0" },
  }),
  "farm.config.ts": `export default ${JSON.stringify({ srcDir: "src", images: { provider: "none" }, telemetry: false })};\n`,
  "src/app/layout.tsx": `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
  "src/app/page.tsx": `export default function Page({ searchParams }) {
  return <main>{"query: " + (searchParams?.q ?? "none") + ". "}${"a page from Azure. ".repeat(80)}</main>;
}\n`,
  "src/app/about/page.tsx": `export const dynamic = "force-static";
export default function About() { return <main>a page written by the build</main>; }\n`,
  "src/app/api/echo/route.ts": `export async function GET(request) {
  return Response.json({ url: request.url, cookie: request.headers.get("cookie") });
}
export async function POST(request) {
  return new Response(JSON.stringify({ received: await request.json() }), {
    status: 201,
    headers: [
      ["content-type", "application/json"],
      ["set-cookie", "a=1; Path=/; HttpOnly"],
      ["set-cookie", "b=2; Path=/; Max-Age=60"],
    ],
  });
}\n`,
};

// The function runs in a process of its own, as it does on Azure. Its result is \`context.res\`.
const invokeSource = `
const { handle } = await import(process.argv[1]);
const context = {};
const request = JSON.parse(process.argv[2]);
if (request.rawBody) request.bufferBody = Buffer.from(request.rawBody);
await handle(context, request);
const { body, ...rest } = context.res;
const result = { ...rest, bytes: Buffer.isBuffer(body), body: Buffer.from(body ?? "").toString("base64") };
process.stdout.write(JSON.stringify(result), () => process.exit(0));
`;

interface AzureResult {
  status: number;
  bytes: boolean;
  body: string;
  headers: Record<string, string>;
  cookies: Array<Record<string, unknown>>;
}

describe("the Azure Static Web Apps function", () => {
  let root = "";

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-azure-"));
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    // Junctions need no Windows privilege; the type is ignored on POSIX.
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await build(config, { root, preset: "azure-swa" });
  }, 180_000);

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function invoke(request: {
    method?: string;
    url?: string;
    headers?: Record<string, string>;
    params?: Record<string, string>;
    rawBody?: string;
  }): Promise<AzureResult> {
    const entry = path.join(root, ".farm", ".output", "server", "functions", "index.mjs");
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--input-type=module",
      "--eval",
      invokeSource,
      pathToFileURL(entry).href,
      JSON.stringify({ method: "GET", headers: {}, params: {}, ...request }),
    ]);
    return JSON.parse(stdout) as AzureResult;
  }

  it("renders the page the visitor asked for", async () => {
    const result = await invoke({ headers: { "x-ms-original-url": `${site}/?q=farm` } });
    expect(result.status).toBe(200);
    expect(result.headers["content-type"]).toContain("text/html");
    expect(result.bytes).toBe(true);
    expect(Buffer.from(result.body, "base64").toString()).toContain("query: farm.");
  });

  it("compresses a page for a browser that accepts it", async () => {
    const result = await invoke({
      headers: { "x-ms-original-url": `${site}/`, "accept-encoding": "br" },
    });
    expect(result.headers["content-encoding"]).toBe("br");
    const page = brotliDecompressSync(Buffer.from(result.body, "base64")).toString();
    expect(page).toContain("a page from Azure.");
  });

  it("answers an unknown URL with a 404", async () => {
    const result = await invoke({ headers: { "x-ms-original-url": `${site}/missing` } });
    expect(result.status).toBe(404);
  });

  it("passes the URL, query and cookies of an API request on", async () => {
    const result = await invoke({
      url: "https://function-host.azurewebsites.net/api/echo?a=1&a=2",
      params: { url: "echo" },
      headers: { host: "example.azurestaticapps.net", cookie: "session=abc" },
    });
    expect(JSON.parse(Buffer.from(result.body, "base64").toString())).toEqual({
      url: `${site}/api/echo?a=1&a=2`,
      cookie: "session=abc",
    });
  });

  it("reads a request body and sends every cookie", async () => {
    const result = await invoke({
      method: "POST",
      url: "https://function-host.azurewebsites.net/api/echo",
      params: { url: "echo" },
      headers: { host: "example.azurestaticapps.net", "content-type": "application/json" },
      rawBody: '{"hello":"Azure"}',
    });
    expect(result.status).toBe(201);
    expect(JSON.parse(Buffer.from(result.body, "base64").toString())).toEqual({
      received: { hello: "Azure" },
    });
    expect(result.cookies).toMatchObject([
      { name: "a", value: "1", path: "/", httpOnly: true },
      { name: "b", value: "2", path: "/", maxAge: 60 },
    ]);
    expect(result.headers).not.toHaveProperty("set-cookie");
  });

  it("writes prerendered pages and asks Azure for a Node version Farm.js supports", async () => {
    const page = path.join(root, ".farm", ".output", "public", "about", "index.html");
    expect(await fs.readFile(page, "utf8")).toContain("a page written by the build");
    const config = JSON.parse(
      await fs.readFile(path.join(root, "staticwebapp.config.json"), "utf8"),
    );
    expect(config.platform.apiRuntime).toBe("node:22");
  });
});
