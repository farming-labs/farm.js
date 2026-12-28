import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRscNitro } from "./nitro-build";

// Nitro's Azure entry makes a request from a path alone, which Node rejects, so an RSC app
// answered nothing on Azure Static Web Apps. The build writes Farm.js's entry instead.

const site = "https://example.azurestaticapps.net";

// Lists one static page to the prerender pass, and otherwise echoes the request.
const RENDERER = `
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (process.env.FARM_RSC_PRERENDER === "1") {
      return url.pathname === "/__farm/rsc-prerender-routes"
        ? new Response("<!doctype html>", {
            headers: { "content-type": "text/html", "x-nitro-prerender": "%2Fabout" },
          })
        : new Response("<html>static " + url.pathname + "</html>", {
            headers: { "content-type": "text/html" },
          });
    }
    return Response.json(
      { url: request.url, cookie: request.headers.get("cookie"), body: await request.text() },
      { headers: [["set-cookie", "a=1; Path=/"], ["set-cookie", "b=2; Path=/"]] },
    );
  },
};`;

// The function runs in a process of its own, as it does on Azure. Its result is `context.res`.
const INVOKE = `
const { handle } = await import(process.argv[1]);
const context = {};
await handle(context, JSON.parse(process.argv[2]));
const { body, ...rest } = context.res;
process.stdout.write(JSON.stringify({ ...rest, body: Buffer.from(body ?? "").toString() }), () => process.exit(0));
`;

describe("an RSC build for Azure Static Web Apps", () => {
  let root = "";
  const output = (...parts: string[]) => path.join(root, ".farm", ".output", ...parts);

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), "farm-rsc-azure-"));
    const vite = path.join(root, ".nitro", "vite", "dist");
    for (const [file, source] of [
      ["rsc/index.js", RENDERER],
      ["ssr/index.js", "export function renderHTML() {}"],
      ["client/assets/app.js", "console.log('client')"],
    ]) {
      mkdirSync(path.dirname(path.join(vite, file)), { recursive: true });
      writeFileSync(path.join(vite, file), source);
    }
    // Nitro asks Azure for Node 18 for any range but exactly "20" or "22".
    writeFileSync(
      path.join(root, "package.json"),
      '{"type":"module","private":true,"engines":{"node":">=22.13.0"}}',
    );
    // The client build records what tells that a page can post a server action.
    mkdirSync(path.join(root, ".farm"));
    writeFileSync(
      path.join(root, ".farm", "client-action-callers.json"),
      '{"everyPage":false,"markers":["static /about"]}',
    );
    await buildRscNitro({
      root,
      rendererPath: path.join(vite, "rsc/index.js"),
      ssrPath: path.join(vite, "ssr/index.js"),
      publicDir: path.join(vite, "client"),
      assetsDir: "assets",
      preset: "azure-swa",
      outputDir: output(),
    });
  }, 60_000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  async function invoke(request: Record<string, unknown>) {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--input-type=module",
      "--eval",
      INVOKE,
      pathToFileURL(output("server", "functions", "index.mjs")).href,
      JSON.stringify({ method: "GET", headers: {}, params: {}, ...request }),
    ]);
    const result = JSON.parse(stdout);
    return { ...result, body: JSON.parse(result.body) };
  }

  it("answers the URL the visitor asked for, with their cookies", async () => {
    const page = await invoke({
      headers: { "x-ms-original-url": `${site}/account?tab=1`, cookie: "session=abc" },
    });
    expect(page.status).toBe(200);
    expect(page.body).toEqual({ url: `${site}/account?tab=1`, cookie: "session=abc", body: "" });
    expect(page.cookies).toMatchObject([
      { name: "a", value: "1" },
      { name: "b", value: "2" },
    ]);
  });

  it("passes an API request's body on", async () => {
    const api = await invoke({
      method: "POST",
      url: "https://function-host.azurewebsites.net/api/echo?a=1",
      params: { url: "echo" },
      headers: { host: "example.azurestaticapps.net", "content-type": "text/plain" },
      rawBody: "hello Azure",
    });
    expect(api.body).toMatchObject({ url: `${site}/api/echo?a=1`, body: "hello Azure" });
  });

  it("prerenders static pages and asks for a Node version Farm.js supports", () => {
    expect(readFileSync(output("public", "about", "index.html"), "utf-8")).toBe(
      "<html>static /about</html>",
    );
    expect(existsSync(output("public", "assets", "app.js"))).toBe(true);
    const config = JSON.parse(readFileSync(path.join(root, "staticwebapp.config.json"), "utf-8"));
    expect(config.platform.apiRuntime).toBe("node:22");
  });

  it("sends the actions a prerendered page posts to the function, not to its file", () => {
    const { routes } = JSON.parse(
      readFileSync(path.join(root, "staticwebapp.config.json"), "utf-8"),
    );
    expect(routes.filter(({ route }: { route: string }) => route === "/about")).toEqual([
      { route: "/about", methods: ["POST"], rewrite: "/api/server" },
      { route: "/about", rewrite: "/about/index.html" },
    ]);
  });
});
