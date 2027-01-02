// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer, type ProductionServer } from "./production-server";

// React pages render with renderToString once a streaming render of the route
// finished without suspending. Output must match the streaming render, a
// suspending page must stream and render once, and a route that starts
// suspending later must still send its complete content.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const files: Record<string, string> = {
  "package.json": JSON.stringify({
    private: true,
    type: "module",
    dependencies: { "@farm.js/core": "workspace:*" },
  }),
  "src/app/globals.css": "",
  "src/app/layout.tsx": `export default function Layout({ children }) { return <html lang="en"><body>{children}</body></html>; }`,
  "src/app/page.tsx": `
import { useId } from "react";
export const dynamic = "force-dynamic";
function Field() { const id = useId(); return <label htmlFor={id}>name {id}</label>; }
export default function Page() {
  return (
    <main>
      <title>sync page</title>
      <p>café ☕ {1} {"<b>"}</p>
      <Field />
      <ul>{Array.from({ length: 20 }, (_, i) => <li key={i}>item {i}</li>)}</ul>
    </main>
  );
}
`,
  "src/app/stream/page.tsx": `
import { Suspense } from "react";
export const dynamic = "force-dynamic";
// A thrown promise suspends on React 18 and 19; a fresh one per request.
function createResource() {
  const resource = { done: false, promise: undefined };
  resource.promise = new Promise((resolve) =>
    setTimeout(() => {
      resource.done = true;
      resolve();
    }, 20),
  );
  return resource;
}
function Late({ resource }) {
  if (!resource.done) throw resource.promise;
  return <p>late content</p>;
}
export default function Page() {
  globalThis.__farmStreamRenders = (globalThis.__farmStreamRenders ?? 0) + 1;
  return <main><Suspense fallback={<p>loading</p>}><Late resource={createResource()} /></Suspense></main>;
}
`,
  "src/app/flip/page.tsx": `
import { Suspense } from "react";
export const dynamic = "force-dynamic";
// A thrown promise suspends on React 18 and 19; a fresh one per request.
function createResource() {
  const resource = { done: false, promise: undefined };
  resource.promise = new Promise((resolve) =>
    setTimeout(() => {
      resource.done = true;
      resolve();
    }, 20),
  );
  return resource;
}
function Late({ resource }) {
  if (!resource.done) throw resource.promise;
  return <p>late content</p>;
}
export default function Page() {
  if (!globalThis.__farmFlipSuspends) return <main><p>sync content</p></main>;
  return <main><Suspense fallback={<p>loading</p>}><Late resource={createResource()} /></Suspense></main>;
}
`,
  "src/app/api/flip/route.ts": `
export async function GET(request) {
  globalThis.__farmFlipSuspends = new URL(request.url).searchParams.get("on") === "1";
  return Response.json({ ok: true });
}
`,
  // Which of the two renderers a request got, and a script of Farm.js and one of React.
  "src/app/renderer/page.tsx": `
export const dynamic = "force-dynamic";
Error.stackTraceLimit = 100;
export default function Page() {
  return <main>{new Error().stack.includes("renderFarmElementSync") ? "sync" : "streamed"}</main>;
}
`,
  "src/app/form/page.tsx": `
export const dynamic = "force-dynamic";
export default function Page() {
  return <form action={() => {}}><button>Save</button></form>;
}
`,
  "src/app/api/state/route.ts": `
export async function GET() {
  return Response.json({ streamRenders: globalThis.__farmStreamRenders ?? 0 });
}
`,
};

// React 19's streaming renderer adds a doctype before an <html> root and React
// 18's does not; both must send the same document on every request.
const reactVersions = [
  { label: "React 19", modules: path.join(packageRoot, "node_modules") },
  {
    label: "React 18",
    modules: path.resolve(packageRoot, "../../examples/simple-demo/node_modules"),
  },
];
const apps = [
  ...reactVersions.map((version) => ({ ...version, nonce: false })),
  { ...reactVersions[0]!, label: "React 19 with a nonce policy", nonce: true },
];

describe.each(apps)("React sync rendering ($label)", ({ modules, nonce }) => {
  let root = "";
  let base = "";
  let server: ProductionServer | undefined;

  const page = async (pathname: string) => {
    const response = await fetch(`${base}${pathname}`, {
      headers: { "accept-encoding": "identity" },
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    if (!nonce) return html;
    // Each response has its own nonce; compare the rest.
    const own = response.headers.get("content-security-policy")?.match(/'nonce-([^']+)'/)?.[1];
    expect(own).toBeTruthy();
    expect(html).toContain(`<script nonce="${own}">`);
    return html.replaceAll(`nonce="${own}"`, 'nonce="of-response"');
  };

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-sync-render-"));
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const name of ["react", "react-dom"]) {
      await fs.symlink(
        await fs.realpath(path.join(modules, name)),
        path.join(root, "node_modules", name),
        "junction",
      );
    }
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }

    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        images: { provider: "none" },
        generateBuildId: () => "sync-render-test",
        ...(nonce ? { security: { csp: { policy: "script-src 'self'", nonce: true } } } : {}),
      },
      "production",
    );
    await build(config, { root, preset: "node-server" });

    server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    base = server.origin;
  }, 180_000);

  afterAll(async () => {
    // Windows keeps the server directory locked until the process has exited.
    await server?.stop();
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("sends the same document on the first (streamed) and later (sync) requests", async () => {
    const first = await page("/");
    expect(first.trimStart().startsWith("<!DOCTYPE html>")).toBe(true);
    expect(first.match(/<!DOCTYPE html>/gi)).toHaveLength(1);
    expect(first).toContain("café ☕");
    expect(first).toContain("&lt;b&gt;");
    expect(first).toContain("<title>sync page</title>");
    for (let request = 0; request < 3; request++) {
      expect(await page("/")).toBe(first);
    }
  });

  it("renders a route with the synchronous renderer after its first request", async () => {
    expect(await page("/renderer")).toContain("<main>streamed</main>");
    expect(await page("/renderer")).toContain("<main>sync</main>");
    expect(await page("/renderer")).toContain("<main>sync</main>");
  });

  it.runIf(nonce)("sends the scripts React adds with the nonce on every request", async () => {
    for (let request = 0; request < 3; request++) {
      const html = await page("/form");
      expect(html).toContain('<script nonce="of-response">addEventListener("submit"');
      expect(html).not.toMatch(/<script(?: id="[^"]*")?>/);
    }
  });

  it("streams a page that suspends and renders it once per request", async () => {
    const before = (await (await fetch(`${base}/api/state`)).json()).streamRenders;
    for (let request = 0; request < 3; request++) {
      const html = await page("/stream");
      expect(html).toContain("late content");
    }
    const after = (await (await fetch(`${base}/api/state`)).json()).streamRenders;
    expect(after - before).toBe(3);
  });

  it("still sends complete content when a route starts suspending later", async () => {
    await fetch(`${base}/api/flip?on=0`);
    expect(await page("/flip")).toContain("sync content");
    expect(await page("/flip")).toContain("sync content");

    await fetch(`${base}/api/flip?on=1`);
    for (let request = 0; request < 2; request++) {
      const html = await page("/flip");
      expect(html).toContain("late content");
      expect(html).not.toContain("<!--$!-->");
    }

    await fetch(`${base}/api/flip?on=0`);
    expect(await page("/flip")).toContain("sync content");
  });
});
