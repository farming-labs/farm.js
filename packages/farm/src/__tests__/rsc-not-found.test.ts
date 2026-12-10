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

async function createApp(): Promise<string> {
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
  for (const [file, source] of Object.entries(FILES)) {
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

    // A client navigation falls back to loading the URL as a document on a 404, which renders
    // the page above, so its payload request gets the plain 404.
    const navigation = await fetch(`${server.origin}/nowhere`, {
      headers: { accept: "text/x-component" },
    });
    expect(navigation.status).toBe(404);
    expect(await navigation.text()).toBe("Not Found");
  }, 300_000);
});
