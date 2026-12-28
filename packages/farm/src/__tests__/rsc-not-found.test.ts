// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config";
import { buildFarmRsc } from "../rsc-pipeline";
import { startProductionServer, type ProductionServer } from "./production-server";

// src/app/not-found.tsx on the RSC pipeline: a URL no route answers, and notFound() in a page, in
// middleware or in a form's action, answer 404 with it inside the root layout, as in core's servers.
// A notFound() after the page's shell streamed answers 200; the browser then asks for the not-found
// page as a payload.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const exampleModules = path.resolve(packageRoot, "../../examples/server-components/node_modules");
const roots = new Set<string>();
const servers = new Set<ProductionServer>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  servers.clear();
  await Promise.all(
    [...roots].map((root) => fs.rm(root, { recursive: true, force: true, maxRetries: 10 })),
  );
  roots.clear();
});

const FILES: Record<string, string> = {
  "package.json": '{"name":"rsc-not-found","version":"1.0.0","type":"module","private":true}',
  "farm.config.ts": `export default {
  deploymentId: "fixed",
  serverComponents: { mode: "rsc" },
  experimental: { serverActions: true },
};`,
  "src/app/layout.tsx": `export const metadata = { title: { template: "%s | Acme", default: "Acme" } };
export default function Layout({ children }) {
  return <html><body><nav>site nav</nav>{children}</body></html>;
}`,
  "src/app/not-found.tsx": `export const metadata = { title: "Page not found" };
export default function NotFound({ pathname }) {
  return <main><h1>custom not found</h1><p>{"missing " + pathname}</p></main>;
}`,
  "src/app/page.tsx": `export default function Page() {
  return <main>home</main>;
}`,
  "src/app/about/page.tsx": `export const dynamic = "force-static";
export default function Page() {
  return <main>about</main>;
}`,
  "src/app/about/error.tsx": `export default function AboutError() {
  return <main>about failed</main>;
}`,
  "src/app/gone/page.tsx": `import { notFound } from "@farm.js/core/navigation";
export default async function Page() {
  notFound();
}`,
  "src/app/private/page.tsx": `export default function Page() {
  return <main>private</main>;
}`,
  "src/app/lookup/actions.ts": `"use server";
import { notFound } from "@farm.js/core/navigation";
export async function lookUp() {
  notFound();
}`,
  "src/app/lookup/page.tsx": `import { lookUp } from "./actions";
export const dynamic = "force-dynamic";
export default function Page() {
  return <form action={lookUp}><button type="submit">Look up</button></form>;
}`,
  "src/app/late/page.tsx": `import { Suspense } from "react";
import { notFound } from "@farm.js/core/navigation";
export const dynamic = "force-dynamic";
async function Missing() {
  await new Promise((resolve) => setTimeout(resolve, 50));
  notFound();
}
export default function Page() {
  return <main><h1>late shell</h1><Suspense fallback={<p>loading</p>}><Missing /></Suspense></main>;
}`,
  "src/app/private/middleware.ts": `import { notFound } from "@farm.js/core/navigation";
export default function guard(ctx) {
  ctx.headers.set("x-guard", "private");
  notFound();
}`,
};

async function link(root: string, name: string, target: string) {
  const destination = path.join(root, "node_modules", ...name.split("/"));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.symlink(await fs.realpath(target), destination, "junction");
}

async function createApp(files: Record<string, string> = FILES): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-rsc-not-found-"));
  roots.add(root);
  await link(root, "@farm.js/core", packageRoot);
  for (const name of [
    "@farm.js/plugin",
    "@vitejs/plugin-rsc",
    "react-server-dom-webpack",
    "react",
    "react-dom",
    "vite",
  ]) {
    await link(root, name, path.join(exampleModules, ...name.split("/")));
  }
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  return root;
}

const OUTPUT = path.join(".farm", ".output");

function decodeHtml(text: string): string {
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

async function buildApp(root: string) {
  // As `farm build` runs it: vitest sets NODE_ENV to "test", which builds React's development JSX.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const userConfig = await loadConfig(root, undefined, "production");
    await buildFarmRsc(userConfig as Record<string, unknown>, {
      root,
      preset: "node-server",
      outputDir: OUTPUT,
    });
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
}

describe("a production server on the RSC pipeline", () => {
  it("answers a 404 with the app's not-found page inside the root layout", async () => {
    const root = await createApp();
    await buildApp(root);
    // srvx prints the listen line the helper waits for only while TEST is unset; vitest sets it.
    const server = await startProductionServer(path.join(root, OUTPUT, "server"), {
      env: { NODE_ENV: "production", TEST: "" },
    });
    servers.add(server);

    const unmatched = await fetch(`${server.origin}/nowhere`);
    expect(unmatched.status).toBe(404);
    expect(unmatched.headers.get("content-type")).toContain("text/html");
    const html = await unmatched.text();
    expect(html).toContain("custom not found");
    expect(html).toContain("missing /nowhere");
    expect(html).toContain("site nav");
    // The root layout's title template wraps the not-found page's own title.
    expect(html).toContain("<title>Page not found | Acme</title>");

    const gone = await fetch(`${server.origin}/gone`);
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("missing /gone");

    const guarded = await fetch(`${server.origin}/private`);
    expect(guarded.status).toBe(404);
    expect(guarded.headers.get("x-guard")).toBe("private");
    expect(await guarded.text()).toContain("missing /private");

    // A form posted without JavaScript: the browser shows the response the action's notFound() gets.
    const form = await (await fetch(`${server.origin}/lookup`)).text();
    const fields = new FormData();
    for (const [, name, value] of form.matchAll(
      /<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g,
    )) {
      fields.append(decodeHtml(name), decodeHtml(value ?? ""));
    }
    expect([...fields.keys()].length).toBeGreaterThan(0);
    const posted = await fetch(`${server.origin}/lookup`, {
      method: "POST",
      body: fields,
      headers: { origin: server.origin },
    });
    expect(posted.status).toBe(404);
    expect(await posted.text()).toContain("missing /lookup");

    // A client navigation gets the not-found page as a payload, which the browser renders in
    // place, so it keeps its history and loads no document.
    for (const pathname of ["/nowhere", "/gone", "/private"]) {
      const navigation = await fetch(`${server.origin}${pathname}.rsc`, {
        headers: { accept: "text/x-component" },
      });
      expect(navigation.status).toBe(404);
      expect(navigation.headers.get("content-type")).toContain("text/x-component");
      expect(navigation.headers.get("cache-control")).toBe("no-store");
      const payload = await navigation.text();
      expect(payload).toContain(`missing ${pathname}`);
      expect(payload).toContain("site nav");
      if (pathname === "/private") expect(navigation.headers.get("x-guard")).toBe("private");
    }

    // notFound() after the shell streamed: the document is already a 200.
    const late = await fetch(`${server.origin}/late`);
    expect(late.status).toBe(200);
    expect(await late.text()).toContain("late shell");
    // The browser asks for the not-found page's payload for the URL, marked noindex.
    const latePayload = await fetchLateNotFoundPayload(server.origin, "/late");
    expect(latePayload.status).toBe(404);
    expect(latePayload.headers.get("content-type")).toContain("text/x-component");
    expect(latePayload.headers.get("cache-control")).toBe("no-store");
    const flight = await latePayload.text();
    expect(flight).toContain("missing /late");
    expect(flight).toContain("site nav");
    expect(flight).toContain("<title>Page not found | Acme</title>");
    expect(flight).toContain('<meta name=\\"robots\\" content=\\"noindex\\">');
    expect(flight).not.toContain("late shell");
    // The URL of a prerendered page is a file: it answers with the page.
    expect((await fetch(`${server.origin}/about.rsc`)).status).toBe(200);
    const prerendered = await fetchLateNotFoundPayload(server.origin, "/about");
    expect(prerendered.status).toBe(404);
    expect(await prerendered.text()).toContain("missing /about");
    // As does the error page of one that failed in the browser.
    const failed = await fetch(`${server.origin}/about/__farm_error.rsc`);
    expect(failed.status).toBe(500);
    expect(await failed.text()).toContain("about failed");
    // Middleware runs for it as for the page.
    const guardedPayload = await fetchLateNotFoundPayload(server.origin, "/private");
    expect(guardedPayload.status).toBe(404);
    expect(guardedPayload.headers.get("x-guard")).toBe("private");
  }, 300_000);

  it("answers a late notFound() with Farm.js's not-found page when the app has none", async () => {
    const files = Object.fromEntries(
      Object.entries(FILES).filter(([file]) => file !== "src/app/not-found.tsx"),
    );
    const root = await createApp(files);
    await buildApp(root);
    const server = await startProductionServer(path.join(root, OUTPUT, "server"), {
      env: { NODE_ENV: "production", TEST: "" },
    });
    servers.add(server);

    // A browser gets the page inside the root layout; a client that shows no page, the plain text.
    const document = await fetch(`${server.origin}/nowhere`, { headers: { accept: "text/html" } });
    expect(document.status).toBe(404);
    expect(document.headers.get("content-type")).toContain("text/html");
    const html = await document.text();
    expect(html).toContain("farm-default-not-found");
    expect(html).toContain("site nav");
    const plain = await fetch(`${server.origin}/nowhere`);
    expect(plain.status).toBe(404);
    expect(await plain.text()).toBe("Not Found");
    // A client navigation gets it as a payload, as an app's own not-found page.
    const navigation = await fetch(`${server.origin}/nowhere.rsc`, {
      headers: { accept: "text/x-component" },
    });
    expect(navigation.status).toBe(404);
    expect(navigation.headers.get("content-type")).toContain("text/x-component");
    const payload = await navigation.text();
    expect(payload).toContain("farm-default-not-found");
    expect(payload).toContain("site nav");

    const latePayload = await fetchLateNotFoundPayload(server.origin, "/late");
    expect(latePayload.status).toBe(404);
    expect(latePayload.headers.get("content-type")).toContain("text/x-component");
    const flight = await latePayload.text();
    expect(flight).toContain("Not found");
    expect(flight).toContain("site nav");
    expect(flight).toContain('<meta name=\\"robots\\" content=\\"noindex\\">');
  }, 300_000);
});

/** The request the browser makes when its page called notFound() after the shell streamed. */
function fetchLateNotFoundPayload(origin: string, pathname: string) {
  return fetch(`${origin}${pathname}/__farm_not_found.rsc`, {
    headers: { accept: "text/x-component" },
  });
}
