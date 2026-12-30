import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { get, type IncomingMessage } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import * as zlib from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { buildRscNitro, rewriteRscEntryImports } from "./nitro-build";

const delay = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

/** The response's own bytes: fetch would decode them and hide what the server sent. */
async function rawGet(url: string, headers: Record<string, string> = {}) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(url, { headers }, resolve).on("error", reject);
  });
  return {
    status: response.statusCode,
    encoding: response.headers["content-encoding"],
    vary: response.headers.vary,
    body: await buffer(response),
  };
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([once(child, "exit"), delay(2_000)]);
  // A process that a signal ended has a signalCode and keeps a null exitCode. Reading only the
  // exitCode here waited 5s for the exit event of a server that was already gone.
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    // Bounded: Windows maps both signals to TerminateProcess, and waiting forever
    // for an exit event that has already fired turns a failure into a hung run.
    await Promise.race([once(child, "exit"), delay(5_000)]);
    if (child.exitCode === null && child.signalCode === null) {
      throw new Error("Child process did not exit within 5s of SIGKILL");
    }
  }
}

describe("RSC Nitro production build", () => {
  it("rewrites Rolldown entry imports to the copied server bundles", () => {
    const outputRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-rolldown-"));

    try {
      const serverDir = path.join(outputRoot, "server");
      const serverDistDir = path.join(serverDir, "dist");
      const entryDir = path.join(serverDir, "_build");
      mkdirSync(path.join(serverDistDir, "rsc"), { recursive: true });
      mkdirSync(path.join(serverDistDir, "ssr"), { recursive: true });
      mkdirSync(entryDir, { recursive: true });

      const entryPath = path.join(entryDir, "rsc-entry.mjs");
      writeFileSync(
        entryPath,
        `import "/project/.nitro/vite/dist/rsc/farm-node-env.mjs";
import rsc from "/project/.nitro/vite/dist/rsc/index.js";
globalThis.__VITE_RSC_LOAD_SSR__ = () => import("/project/.nitro/vite/dist/ssr/index.js");`,
      );

      rewriteRscEntryImports(serverDir, serverDistDir);

      const entry = readFileSync(entryPath, "utf-8");
      expect(entry).toContain('import "../dist/rsc/farm-node-env.mjs"');
      expect(entry).toContain('from "../dist/rsc/index.js"');
      expect(entry).toContain('import("../dist/ssr/index.js")');
      expect(entry).not.toContain(".nitro/vite");
    } finally {
      rmSync(outputRoot, { recursive: true, force: true });
    }
  });

  it("rewrites entry imports that resolve when the server dir is reached through a link", () => {
    // macOS reaches its temp dir through /var, a link to /private/var: one level deeper. A prerender
    // server dir under the link path, pointed at bundles under the real path, must still resolve.
    const outputRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "farm-rsc-linked-")));

    try {
      const realRoot = path.join(outputRoot, "private", "project");
      const linkedRoot = path.join(outputRoot, "project");
      const serverDistDir = path.join(realRoot, "dist");
      const entryDir = path.join(realRoot, "server", "_build");
      mkdirSync(path.join(serverDistDir, "rsc"), { recursive: true });
      mkdirSync(path.join(serverDistDir, "ssr"), { recursive: true });
      mkdirSync(entryDir, { recursive: true });
      writeFileSync(path.join(serverDistDir, "rsc", "farm-node-env.mjs"), "");
      writeFileSync(path.join(serverDistDir, "rsc", "index.js"), "");
      writeFileSync(path.join(serverDistDir, "ssr", "index.js"), "");
      symlinkSync(realRoot, linkedRoot, "junction");

      const entryPath = path.join(entryDir, "rsc-entry.mjs");
      writeFileSync(
        entryPath,
        `import "/project/.nitro/vite/dist/rsc/farm-node-env.mjs";
import rsc from "/project/.nitro/vite/dist/rsc/index.js";
globalThis.__VITE_RSC_LOAD_SSR__ = () => import("/project/.nitro/vite/dist/ssr/index.js");`,
      );

      rewriteRscEntryImports(path.join(linkedRoot, "server"), serverDistDir);

      const specifiers = [...readFileSync(entryPath, "utf-8").matchAll(/"(\.[^"]+)"/g)].map(
        (match) => match[1]!,
      );
      expect(specifiers).toHaveLength(3);
      // Node resolves a relative import from the importing file's real location.
      for (const specifier of specifiers) {
        expect(existsSync(path.resolve(entryDir, specifier)), specifier).toBe(true);
      }
    } finally {
      rmSync(outputRoot, { recursive: true, force: true });
    }
  });

  it("precompresses node-server stylesheets and keeps small scripts and supplied copies intact", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-assets-"));
    try {
      const rscDir = path.join(root, "dist", "rsc");
      const publicDir = path.join(root, "dist", "client");
      mkdirSync(rscDir, { recursive: true });
      mkdirSync(publicDir, { recursive: true });
      const rendererPath = path.join(rscDir, "index.js");
      writeFileSync(rendererPath, "export default { fetch() { return new Response('ok'); } };");
      const css = ".card { padding: 1rem; }\n".repeat(80);
      writeFileSync(path.join(publicDir, "style.css"), css);
      writeFileSync(path.join(publicDir, "tiny.js"), "export const a = 1;");
      writeFileSync(path.join(publicDir, "vendor.js"), "export {};\n".repeat(120));
      writeFileSync(path.join(publicDir, "vendor.js.br"), "app brotli");
      writeFileSync(path.join(publicDir, "vendor.js.zst"), "app zstd");

      await buildRscNitro({ root, rendererPath, publicDir, preset: "node-server" });

      const output = path.join(root, ".output", "public");
      const brotli = readFileSync(path.join(output, "style.css.br"));
      expect(zlib.brotliDecompressSync(brotli).toString()).toBe(css);
      expect(existsSync(path.join(output, "tiny.js.br"))).toBe(false);
      expect(readFileSync(path.join(output, "vendor.js.br"), "utf8")).toBe("app brotli");
      expect(readFileSync(path.join(output, "vendor.js.zst"), "utf8")).toBe("app zstd");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("boots node-server output after the project and workspace dependencies are removed", async () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-build-"));
    const isolatedRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-output-"));
    let child: ChildProcess | undefined;

    try {
      const rscDir = path.join(fixtureRoot, "dist", "rsc");
      const ssrDir = path.join(fixtureRoot, "dist", "ssr");
      const clientDir = path.join(fixtureRoot, "dist", "client");
      mkdirSync(rscDir, { recursive: true });
      mkdirSync(ssrDir, { recursive: true });
      mkdirSync(clientDir, { recursive: true });

      writeFileSync(
        path.join(rscDir, "index.js"),
        `import colors from "picocolors";
import { render } from "@farming-labs/strata";
export default {
  async fetch(request, context) {
    const ssr = await globalThis.__VITE_RSC_LOAD_SSR__();
    const fragment = render({
      type: "document",
      children: [{ type: "element", tag: "strong", children: [{ type: "text", value: "native" }] }],
    });
    return new Response(
      colors.green(ssr.render()) + ":" + fragment.html + ":" + (context?.clientAddress ?? "missing"),
    );
  },
};`,
      );
      writeFileSync(
        path.join(ssrDir, "index.js"),
        `import * as htmlStream from "rsc-html-stream/server";
export function render() {
  return Object.keys(htmlStream).length > 0 ? "standalone-rsc" : "missing-runtime";
}`,
      );
      writeFileSync(path.join(clientDir, "asset.txt"), "production-asset");
      const clientScript = `export const rows = [${Array.from({ length: 400 }, (_, i) => i).join(", ")}];\n`;
      mkdirSync(path.join(clientDir, "assets"), { recursive: true });
      writeFileSync(path.join(clientDir, "assets", "client-h0123abcd.js"), clientScript);

      const fixtureModules = path.join(fixtureRoot, "node_modules");
      mkdirSync(fixtureModules, { recursive: true });
      for (const dependency of ["picocolors", "rsc-html-stream"]) {
        symlinkSync(
          realpathSync(path.resolve("node_modules", dependency)),
          path.join(fixtureModules, dependency),
          process.platform === "win32" ? "junction" : "dir",
        );
      }

      const outputDir = path.join(fixtureRoot, ".output");
      await buildRscNitro({
        root: fixtureRoot,
        rendererPath: path.join(rscDir, "index.js"),
        ssrPath: path.join(ssrDir, "index.js"),
        publicDir: clientDir,
        outputDir,
        preset: "node-server",
      });

      const outputPackage = JSON.parse(
        readFileSync(path.join(outputDir, "server", "package.json"), "utf-8"),
      ) as { dependencies?: Record<string, string> };
      expect(outputPackage.dependencies).toMatchObject({
        "@farming-labs/strata": expect.any(String),
        picocolors: expect.any(String),
        "rsc-html-stream": expect.any(String),
      });

      const isolatedOutput = path.join(isolatedRoot, ".output");
      cpSync(outputDir, isolatedOutput, { recursive: true });
      rmSync(fixtureRoot, { recursive: true, force: true });

      const port = await availablePort();
      let logs = "";
      child = spawn(process.execPath, [path.join(isolatedOutput, "server", "index.mjs")], {
        cwd: isolatedRoot,
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: String(port),
          NODE_ENV: "production",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout?.on("data", (chunk) => {
        logs += chunk.toString();
      });
      child.stderr?.on("data", (chunk) => {
        logs += chunk.toString();
      });

      let response: Response | undefined;
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && child.exitCode === null) {
        try {
          response = await fetch(`http://127.0.0.1:${port}/`);
          break;
        } catch {
          await delay(50);
        }
      }

      expect(response, logs).toBeDefined();
      expect(response?.status, logs).toBe(200);
      const body = await response?.text();
      // The handler rebuilds the Request, which has no socket, so it hands the
      // connection's address to the entry for middleware to key on.
      expect(body?.replace(/\u001b\[[0-9;]*m/g, "")).toMatch(
        /^standalone-rsc:<strong>native<\/strong>:(::ffff:)?127\.0\.0\.1$/,
      );

      const script = `http://127.0.0.1:${port}/assets/client-h0123abcd.js`;
      const zstd = zlib.zstdDecompressSync;
      for (const [accept, encoding, decode] of [
        ["gzip", "gzip", zlib.gunzipSync],
        ["gzip;q=0.3, zstd;q=0.5, br", "br", zlib.brotliDecompressSync],
        ["br;q=0.4, zstd", zstd ? "zstd" : "br", zstd ?? zlib.brotliDecompressSync],
      ] as const) {
        const encoded = await rawGet(script, { "accept-encoding": accept });
        expect(encoded.encoding, accept).toBe(encoding);
        expect(encoded.vary, accept).toContain("Accept-Encoding");
        expect(decode(encoded.body).toString(), accept).toBe(clientScript);
      }
      const plain = await rawGet(script);
      expect(plain.encoding).toBeUndefined();
      expect(plain.vary).toContain("Accept-Encoding");
      expect(plain.body.toString()).toBe(clientScript);
      const range = await rawGet(script, {
        "accept-encoding": "br, zstd, gzip",
        range: "bytes=3-9",
      });
      expect(range.status).toBe(206);
      expect(range.encoding).toBeUndefined();
      expect(range.body.toString()).toBe(clientScript.slice(3, 10));
    } finally {
      if (child) await stopProcess(child);
      rmSync(fixtureRoot, { recursive: true, force: true });
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  }, 60_000);
  it("prerenders the pages the server lists, with their payloads, as static files", async () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-prerender-"));
    let child: ChildProcess | undefined;

    try {
      const rscDir = path.join(fixtureRoot, "dist", "rsc");
      const ssrDir = path.join(fixtureRoot, "dist", "ssr");
      const clientDir = path.join(fixtureRoot, "dist", "client");
      mkdirSync(rscDir, { recursive: true });
      mkdirSync(ssrDir, { recursive: true });
      mkdirSync(clientDir, { recursive: true });
      // The generated RSC entry's side of the prerender protocol: a seed route that lists the
      // static pages, and pages that queue their payloads, both only during the build.
      writeFileSync(
        path.join(rscDir, "index.js"),
        `const long = "prerendered text. ".repeat(100);
export default {
  async fetch(request) {
    const url = new URL(request.url);
    const prerendering = process.env.FARM_RSC_PRERENDER === "1" && request.headers.has("x-nitro-prerender");
    if (prerendering && url.pathname === "/__farm/rsc-prerender-routes") {
      return new Response("<!doctype html>" + long, {
        headers: { "content-type": "text/html; charset=utf-8", "x-nitro-prerender": "%2Fabout,%2Fguide" },
      });
    }
    if (url.pathname === "/about.rsc") {
      return new Response("0:payload", { headers: { "content-type": "text/x-component" } });
    }
    if (url.pathname === "/guide.rsc") {
      return new Response("0:" + long, { headers: { "content-type": "text/x-component" } });
    }
    const headers = { "content-type": "text/html; charset=utf-8" };
    if (prerendering) headers["x-nitro-prerender"] = "%2F" + url.pathname.slice(1) + ".rsc";
    if (url.pathname === "/guide") return new Response("<html>" + long + "</html>", { headers });
    return new Response("<html>" + url.pathname + (prerendering ? " static" : " dynamic") + "</html>", { headers });
  },
};`,
      );
      writeFileSync(path.join(ssrDir, "index.js"), "export function renderHTML() {}");

      const outputDir = path.join(fixtureRoot, ".output");
      const written = [
        vi.spyOn(process.stdout, "write").mockReturnValue(true),
        vi.spyOn(process.stderr, "write").mockReturnValue(true),
        ...(["log", "info", "warn", "error"] as const).map((method) =>
          vi.spyOn(console, method).mockImplementation(() => {}),
        ),
      ];
      try {
        await buildRscNitro({
          root: fixtureRoot,
          rendererPath: path.join(rscDir, "index.js"),
          ssrPath: path.join(ssrDir, "index.js"),
          publicDir: clientDir,
          outputDir,
          preset: "node-server",
        });
        // The bundler's notices about Nitro's own chunk groups are nothing an app can act on.
        const output = written.flatMap((spy) => spy.mock.calls.map((call) => String(call[0])));
        expect(output.join("\n")).toContain("Building RSC server with Nitro");
        expect(output.join("\n")).not.toContain("MISSING_CODE_SPLITTING_GROUP_DEBUG_NAME");
      } finally {
        for (const spy of written) spy.mockRestore();
      }

      const publicDir = path.join(outputDir, "public");
      expect(readFileSync(path.join(publicDir, "about", "index.html"), "utf-8")).toBe(
        "<html>/about static</html>",
      );
      expect(readFileSync(path.join(publicDir, "about.rsc"), "utf-8")).toBe("0:payload");
      // The seed route leaves nothing behind.
      expect(existsSync(path.join(publicDir, "__farm"))).toBe(false);
      // Pages and payloads of 1 KB or more get compressed copies, which the server picks from.
      expect(existsSync(path.join(publicDir, "about.rsc.br"))).toBe(false);
      for (const file of [path.join("guide", "index.html"), "guide.rsc"]) {
        const source = readFileSync(path.join(publicDir, file));
        const gzip = readFileSync(path.join(publicDir, `${file}.gz`));
        const brotli = readFileSync(path.join(publicDir, `${file}.br`));
        expect(zlib.gunzipSync(gzip).equals(source), file).toBe(true);
        expect(zlib.brotliDecompressSync(brotli).equals(source), file).toBe(true);
      }

      const port = await availablePort();
      child = spawn(process.execPath, [path.join(outputDir, "server", "index.mjs")], {
        cwd: fixtureRoot,
        env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
        stdio: "ignore",
      });
      let about: Response | undefined;
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && child.exitCode === null) {
        try {
          about = await fetch(`http://127.0.0.1:${port}/about`);
          break;
        } catch {
          await delay(50);
        }
      }
      expect(await about?.text()).toBe("<html>/about static</html>");
      const payload = await fetch(`http://127.0.0.1:${port}/about.rsc`);
      expect(payload.headers.get("content-type")).toContain("text/x-component");
      expect(await payload.text()).toBe("0:payload");
      for (const pathname of ["/guide", "/guide.rsc"]) {
        const guide = await fetch(`http://127.0.0.1:${port}${pathname}`, {
          headers: { "accept-encoding": "gzip, deflate, br" },
        });
        expect(guide.headers.get("content-encoding"), pathname).toBe("br");
        expect(await guide.text()).toContain("prerendered text.");
      }
      expect(await (await fetch(`http://127.0.0.1:${port}/other`)).text()).toBe(
        "<html>/other dynamic</html>",
      );
      // Nothing outside the build can reach the seed.
      const seed = await fetch(`http://127.0.0.1:${port}/__farm/rsc-prerender-routes`, {
        headers: { "x-nitro-prerender": "/__farm/rsc-prerender-routes" },
      });
      expect(seed.headers.has("x-nitro-prerender")).toBe(false);
    } finally {
      if (child) await stopProcess(child);
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("prerenders pages that use a runtime package only the plugin depends on", async () => {
    // A strict install (pnpm) does not expose @farming-labs/strata from the app root, and the
    // prerender server runs before the runtime packages are copied next to the server output.
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-prerender-runtime-"));
    try {
      const rscDir = path.join(fixtureRoot, "dist", "rsc");
      const ssrDir = path.join(fixtureRoot, "dist", "ssr");
      const clientDir = path.join(fixtureRoot, "dist", "client");
      mkdirSync(rscDir, { recursive: true });
      mkdirSync(ssrDir, { recursive: true });
      mkdirSync(clientDir, { recursive: true });
      writeFileSync(
        path.join(rscDir, "index.js"),
        `import { render } from "@farming-labs/strata";
export default {
  async fetch(request) {
    const url = new URL(request.url);
    const prerendering = process.env.FARM_RSC_PRERENDER === "1" && request.headers.has("x-nitro-prerender");
    if (prerendering && url.pathname === "/__farm/rsc-prerender-routes") {
      return new Response("<!doctype html>", {
        headers: { "content-type": "text/html; charset=utf-8", "x-nitro-prerender": "%2Fabout" },
      });
    }
    const fragment = render({
      type: "document",
      children: [{ type: "element", tag: "strong", children: [{ type: "text", value: "native" }] }],
    });
    return new Response("<html>" + fragment.html + "</html>", {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  },
};`,
      );
      writeFileSync(path.join(ssrDir, "index.js"), "export function renderHTML() {}");

      const outputDir = path.join(fixtureRoot, ".output");
      await buildRscNitro({
        root: fixtureRoot,
        rendererPath: path.join(rscDir, "index.js"),
        ssrPath: path.join(ssrDir, "index.js"),
        publicDir: clientDir,
        outputDir,
        preset: "node-server",
      });

      expect(readFileSync(path.join(outputDir, "public", "about", "index.html"), "utf-8")).toBe(
        "<html><strong>native</strong></html>",
      );
      // The links the prerender server used are gone; the server output carries its own copy.
      expect(existsSync(path.join(fixtureRoot, "dist", "node_modules"))).toBe(false);
      expect(
        existsSync(path.join(outputDir, "server", "node_modules", "@farming-labs", "strata")),
      ).toBe(true);
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("fails the build when a listed page fails to prerender", async () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-prerender-fail-"));

    try {
      const rscDir = path.join(fixtureRoot, "dist", "rsc");
      const ssrDir = path.join(fixtureRoot, "dist", "ssr");
      const clientDir = path.join(fixtureRoot, "dist", "client");
      mkdirSync(rscDir, { recursive: true });
      mkdirSync(ssrDir, { recursive: true });
      mkdirSync(clientDir, { recursive: true });
      writeFileSync(
        path.join(rscDir, "index.js"),
        `export default {
  async fetch(request) {
    if (new URL(request.url).pathname === "/__farm/rsc-prerender-routes") {
      return new Response("<!doctype html>", {
        headers: { "content-type": "text/html", "x-nitro-prerender": "%2Fbroken" },
      });
    }
    return new Response("boom", { status: 500 });
  },
};`,
      );
      writeFileSync(path.join(ssrDir, "index.js"), "export function renderHTML() {}");

      await expect(
        buildRscNitro({
          root: fixtureRoot,
          rendererPath: path.join(rscDir, "index.js"),
          ssrPath: path.join(ssrDir, "index.js"),
          publicDir: clientDir,
          outputDir: path.join(fixtureRoot, ".output"),
          preset: "node-server",
        }),
      ).rejects.toThrow("Prerendered 0 routes. All 1 route(s) failed");
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("tells the handler once when Node sent a response or its client left", async () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-finished-"));
    let child: ChildProcess | undefined;

    try {
      const rscDir = path.join(fixtureRoot, "dist", "rsc");
      const ssrDir = path.join(fixtureRoot, "dist", "ssr");
      const clientDir = path.join(fixtureRoot, "dist", "client");
      for (const dir of [rscDir, ssrDir, clientDir]) mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(rscDir, "index.js"),
        `const events = [];
export default {
  async fetch(request, context) {
    const { pathname } = new URL(request.url);
    if (pathname === "/events") return Response.json(events);
    // The build asks for the pages to prerender.
    if (!["/sent", "/late", "/streaming"].includes(pathname)) return new Response(null, { status: 404 });
    const finished = () => events.push(pathname);
    if (pathname !== "/late") context.onResponseFinished(finished);
    if (pathname === "/sent") return new Response("sent");
    if (pathname === "/late") {
      // The client leaves while the handler runs: Node has no more events to report.
      await new Promise((resolve) => request.signal.addEventListener("abort", resolve));
      setTimeout(() => context.onResponseFinished(finished), 20);
      return new Response("late");
    }
    // A stream that never ends.
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode("first")); },
    }));
  },
};`,
      );
      writeFileSync(path.join(ssrDir, "index.js"), "export function renderHTML() {}");
      const outputDir = path.join(fixtureRoot, ".output");
      await buildRscNitro({
        root: fixtureRoot,
        rendererPath: path.join(rscDir, "index.js"),
        ssrPath: path.join(ssrDir, "index.js"),
        publicDir: clientDir,
        outputDir,
        preset: "node-server",
      });

      const port = await availablePort();
      const origin = `http://127.0.0.1:${port}`;
      child = spawn(process.execPath, [path.join(outputDir, "server", "index.mjs")], {
        cwd: fixtureRoot,
        env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
        stdio: "ignore",
      });
      const events = async () => (await fetch(`${origin}/events`)).json();
      await expect.poll(() => events().catch(() => null), { timeout: 10_000 }).toEqual([]);

      expect(await (await fetch(`${origin}/sent`)).text()).toBe("sent");
      await expect.poll(events).toEqual(["/sent"]);

      const streaming = new AbortController();
      const { body } = await fetch(`${origin}/streaming`, { signal: streaming.signal });
      await body!.getReader().read();
      expect(await events()).toEqual(["/sent"]);
      streaming.abort();
      await expect.poll(events).toEqual(["/sent", "/streaming"]);

      const late = new AbortController();
      const request = fetch(`${origin}/late`, { signal: late.signal }).catch(() => {});
      await delay(200);
      late.abort();
      await request;
      await expect.poll(events).toEqual(["/sent", "/streaming", "/late"]);
    } finally {
      if (child) await stopProcess(child);
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("starts from V8's code cache, which the build fills without running the app", async () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-code-cache-"));
    let child: ChildProcess | undefined;

    try {
      const rscDir = path.join(fixtureRoot, "dist", "rsc");
      const ssrDir = path.join(fixtureRoot, "dist", "ssr");
      const clientDir = path.join(fixtureRoot, "dist", "client");
      const loads = path.join(fixtureRoot, "loads.txt");
      for (const dir of [rscDir, ssrDir, clientDir]) mkdirSync(dir, { recursive: true });
      writeFileSync(loads, "");
      writeFileSync(
        path.join(rscDir, "index.js"),
        `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(loads)}, process.env.FARM_RSC_PRERENDER ? "prerender " : "server ");
export default {
  async fetch() {
    return new Response((await globalThis.__VITE_RSC_LOAD_SSR__()).render());
  },
};`,
      );
      writeFileSync(path.join(ssrDir, "index.js"), 'export const render = () => "rendered";');
      const outputDir = path.join(fixtureRoot, ".output");
      await buildRscNitro({
        root: fixtureRoot,
        rendererPath: path.join(rscDir, "index.js"),
        ssrPath: path.join(ssrDir, "index.js"),
        publicDir: clientDir,
        outputDir,
        preset: "node-server",
      });
      // Only the prerender pass runs the app's code during a build.
      expect(readFileSync(loads, "utf-8")).not.toContain("server");

      const port = await availablePort();
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        NODE_DEBUG_NATIVE: "COMPILE_CACHE",
      };
      delete env.NODE_COMPILE_CACHE;
      delete env.NODE_DISABLE_COMPILE_CACHE;
      // V8 flags in it can change the version Node files the cache under.
      delete env.NODE_OPTIONS;
      let logs = "";
      child = spawn(process.execPath, [path.join(outputDir, "server", "index.mjs")], {
        cwd: fixtureRoot,
        env,
        stdio: ["ignore", "ignore", "pipe"],
      });
      child.stderr?.on("data", (chunk) => (logs += chunk.toString()));
      const page = () => fetch(`http://127.0.0.1:${port}/`).then((response) => response.text());
      await expect.poll(() => page().catch(() => null), { timeout: 10_000 }).toBe("rendered");

      expect(logs).toMatch(/server\/farm-server\.mjs was accepted/);
      expect(logs).toMatch(/dist\/rsc\/index\.js was accepted/);
      expect(logs).toMatch(/dist\/ssr\/index\.js was accepted/);
    } finally {
      if (child) await stopProcess(child);
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("runs the bundles in production mode when the deployment leaves NODE_ENV unset", async () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), "farm-rsc-node-env-"));
    const children: ChildProcess[] = [];

    try {
      const rscDir = path.join(fixtureRoot, "dist", "rsc");
      const ssrDir = path.join(fixtureRoot, "dist", "ssr");
      const clientDir = path.join(fixtureRoot, "dist", "client");
      mkdirSync(rscDir, { recursive: true });
      mkdirSync(ssrDir, { recursive: true });
      mkdirSync(clientDir, { recursive: true });

      // Both bundles read NODE_ENV while they load, as React's entry files do. The SSR bundle
      // also loads React from node_modules and reports which build that picked.
      writeFileSync(
        path.join(rscDir, "index.js"),
        `const rscMode = process.env.NODE_ENV;
export default {
  async fetch() {
    const ssr = await globalThis.__VITE_RSC_LOAD_SSR__();
    return Response.json({ rsc: rscMode, ssr: ssr.mode, react: ssr.reactBuilds() });
  },
};`,
      );
      writeFileSync(
        path.join(ssrDir, "index.js"),
        `import { createRequire } from "node:module";
import "react";
export const mode = process.env.NODE_ENV;
export function reactBuilds() {
  // Node lists both builds once React's exports are scanned; only the chosen one loads.
  return Object.entries(createRequire(import.meta.url).cache)
    .filter(([, module]) => module.loaded)
    .map(([file]) => file.split(/[\\\\/]/).pop())
    .filter((file) => /^react\\.(development|production)\\.js$/.test(file));
}`,
      );

      const fixtureModules = path.join(fixtureRoot, "node_modules");
      mkdirSync(fixtureModules, { recursive: true });
      symlinkSync(
        realpathSync(path.resolve("node_modules", "react")),
        path.join(fixtureModules, "react"),
        process.platform === "win32" ? "junction" : "dir",
      );

      const outputDir = path.join(fixtureRoot, ".output");
      await buildRscNitro({
        root: fixtureRoot,
        rendererPath: path.join(rscDir, "index.js"),
        ssrPath: path.join(ssrDir, "index.js"),
        publicDir: clientDir,
        outputDir,
        preset: "node-server",
      });

      const request = async (nodeEnv: string | undefined) => {
        const env = { ...process.env, HOST: "127.0.0.1" };
        delete env.NODE_ENV;
        if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv;
        const port = await availablePort();
        const child = spawn(process.execPath, [path.join(outputDir, "server", "index.mjs")], {
          cwd: fixtureRoot,
          env: { ...env, PORT: String(port) },
          stdio: ["ignore", "pipe", "pipe"],
        });
        children.push(child);
        let logs = "";
        child.stdout?.on("data", (chunk) => {
          logs += chunk.toString();
        });
        child.stderr?.on("data", (chunk) => {
          logs += chunk.toString();
        });
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline && child.exitCode === null) {
          try {
            const response = await fetch(`http://127.0.0.1:${port}/`);
            expect(response.status, logs).toBe(200);
            return await response.json();
          } catch (error) {
            if (!(error instanceof TypeError)) throw error;
            await delay(50);
          }
        }
        throw new Error(`RSC server did not respond: ${logs}`);
      };

      await expect(request(undefined)).resolves.toEqual({
        rsc: "production",
        ssr: "production",
        react: ["react.production.js"],
      });
      // A value the deployment chose is kept.
      await expect(request("staging")).resolves.toMatchObject({ rsc: "staging", ssr: "staging" });
    } finally {
      for (const child of children) await stopProcess(child);
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
