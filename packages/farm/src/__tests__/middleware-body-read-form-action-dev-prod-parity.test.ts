// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer } from "./production-server";

/**
 * Middleware that reads the request body leaves it for a page's form action. Development read the
 * body through the dev server's per-request cache, then built the page's Request over the Node
 * stream it had drained, so the action saw no form fields and the page rendered instead.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = new Set<string>();
const devServers = new Set<ViteDevServer>();

afterEach(async () => {
  await Promise.all([...devServers].map((server) => server.close()));
  devServers.clear();
  await Promise.all(
    [...temporaryRoots].map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    ),
  );
  temporaryRoots.clear();
});

const files: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "farm.config.ts": `export default {
  images: { provider: "none" },
  telemetry: false,
  experimental: { serverComponents: true },
};`,
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/middleware.ts": `import { middleware } from "@farm.js/core/middleware";
export default middleware().use(async (ctx, next) => {
  if (ctx.request.headers.get("x-read-body")) {
    ctx.headers.set("x-middleware-read", String((await ctx.request.text()).length));
  }
  await next();
});`,
  "src/app/form/middleware.ts": `export async function middleware(request: Request, ctx: { headers: Headers }) {
  if (request.headers.get("x-nested-read")) {
    ctx.headers.set("x-nested-read", String((await request.text()).length));
  }
}`,
  "src/actions.ts": `"use server";
import { redirect } from "@farm.js/core/navigation";
export async function save(form: FormData) {
  redirect("/done?title=" + encodeURIComponent(String(form.get("title"))));
}`,
  "src/app/form/page.tsx": `import { save } from "../../actions";
export default function Page() {
  return <main><form action={save}><input name="title" defaultValue="Milk" /><button>save</button></form></main>;
}`,
  "src/app/done/page.tsx": "export default function Done() { return <h1>done</h1>; }",
};

async function createApp(prefix: string): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  temporaryRoots.add(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  return root;
}

type Run = (origin: string) => Promise<void>;

async function runInDevelopment(run: Run): Promise<void> {
  const server = await createServer({ root: await createApp("farm-mw-form-action-dev-") });
  devServers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  await run(`http://localhost:${address.port}`);
}

async function runInProduction(run: Run): Promise<void> {
  const root = await createApp("farm-mw-form-action-prod-");
  const config = await resolveConfig(
    { ...(await loadConfig(root, undefined, "production")), root, srcDir: "src" },
    "production",
  );
  await build(config, { root, preset: "node-server" });
  const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
  try {
    await run(server.origin);
  } finally {
    await server.stop();
  }
}

describe.each([
  ["development", runInDevelopment],
  ["production", runInProduction],
] as const)("a form action after middleware read the body in %s", (_mode, run) => {
  it("still receives the form", async () => {
    await run(async (origin) => {
      const html = await (await fetch(`${origin}/form`)).text();
      const actionId = /name="\$F_0:A" value="([^"]+)"/.exec(html)?.[1];
      expect(actionId).toBeTruthy();

      const submit = (headers: Record<string, string>) => {
        const form = new FormData();
        form.append("$F_REF_0", "");
        form.append("$F_0:A", actionId!);
        form.append("title", "Bread");
        return fetch(`${origin}/form`, {
          method: "POST",
          body: form,
          headers: { origin, ...headers },
          redirect: "manual",
        });
      };

      const used = await submit({ "x-read-body": "1" });
      expect(Number(used.headers.get("x-middleware-read"))).toBeGreaterThan(0);
      expect(used.status).toBe(303);
      expect(used.headers.get("location")).toBe("/done?title=Bread");

      const requestFirst = await submit({ "x-nested-read": "1" });
      expect(Number(requestFirst.headers.get("x-nested-read"))).toBeGreaterThan(0);
      expect(requestFirst.status).toBe(303);
      expect(requestFirst.headers.get("location")).toBe("/done?title=Bread");

      const both = await submit({ "x-read-body": "1", "x-nested-read": "1" });
      expect(both.status).toBe(303);
      expect(both.headers.get("location")).toBe("/done?title=Bread");
    });
  }, 180_000);
});
