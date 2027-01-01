// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { FARM_DEPLOYMENT_ID_HEADER } from "../deployment";
import { FARM_FORM_ACTION_HEADER } from "../form-actions";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { startProductionServer } from "./production-server";

/**
 * The not-found page answers URLs of no route. Its forms and client components post to that URL, as
 * do those of the root layout around it, such as a newsletter form in the footer. Islands mode took
 * server actions at a route's URL only, so there they answered 404 and the action never ran.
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
  experimental: { serverComponents: { mode: "islands" } },
};`,
  "src/actions/subscribe.ts": `"use server";
export async function subscribe(form) { return "subscribed " + form.get("email"); }`,
  "src/actions/report.ts": `"use server";
export async function report(form) { return "reported " + form.get("url"); }`,
  "src/app/layout.tsx": `import { subscribe } from "../actions/subscribe";
export default function Layout({ children }) {
  return <html><body>{children}<footer><form action={subscribe}><input name="email" /></form></footer></body></html>;
}`,
  "src/app/page.tsx": "export default function Page() { return <h1>Home</h1>; }",
  "src/app/not-found.tsx": `import { report } from "../actions/report";
export default function NotFound() {
  return <main><h1>Nothing here</h1><form action={report}><input name="url" /></form></main>;
}`,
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
  const server = await createServer({ root: await createApp("farm-not-found-action-dev-") });
  devServers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  await run(`http://localhost:${address.port}`);
}

async function runInProduction(run: Run): Promise<void> {
  const root = await createApp("farm-not-found-action-prod-");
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
] as const)("the not-found page in %s", (_mode, run) => {
  it("runs the server actions of its forms and client components", async () => {
    await run(async (origin) => {
      const url = `${origin}/no/such/page?from=mail`;
      const page = await fetch(url);
      expect(page.status).toBe(404);
      const html = await page.text();
      expect(html).toContain("Nothing here");
      const post = (body: FormData, headers: Record<string, string> = {}) =>
        fetch(url, { method: "POST", body, headers: { origin, ...headers }, redirect: "manual" });
      for (const [field, value, result] of [
        ["url", "/old", "reported /old"],
        ["email", "ada@example.com", "subscribed ada@example.com"],
      ]) {
        const form = new RegExp(`<form[^>]*>(?:(?!</form>).)*name="${field}"`, "s").exec(html)![0];
        const [, name, id] = /name="\$F_(\w+):A" value="([^"]+)"/.exec(
          form.slice(form.lastIndexOf("<form")),
        )!;
        const fields = new FormData();
        fields.append(field!, value!);

        // The request of a call from a client component.
        const called = await post(fields, { [FARM_FORM_ACTION_HEADER]: id! });
        expect(called.status).toBe(200);
        expect(await called.text()).toContain(result);
        expect(called.headers.get(FARM_DEPLOYMENT_ID_HEADER)).toBeTruthy();

        // From a page another deployment rendered, it is refused before the action runs.
        const outdated = await post(fields, {
          [FARM_FORM_ACTION_HEADER]: id!,
          [FARM_DEPLOYMENT_ID_HEADER]: "another-deployment",
        });
        expect(outdated.status).toBe(409);
        expect(await outdated.text()).not.toContain(result);

        // Posted without JavaScript: the browser loads the page again.
        fields.append(`$F_REF_${name}`, "");
        fields.append(`$F_${name}:A`, id!);
        const posted = await post(fields);
        expect(posted.status).toBe(303);
        expect(posted.headers.get("location")).toBe("/no/such/page?from=mail");

        const foreign = await post(fields, { origin: "https://other.example" });
        expect(foreign.status).toBe(403);
      }
      // Any other post to a URL of no route is a miss, as before.
      const other = new FormData();
      other.append("email", "ada@example.com");
      const missed = await post(other);
      expect(missed.status).toBe(404);
      expect(await missed.text()).toContain("Nothing here");
    });
  }, 180_000);
});
