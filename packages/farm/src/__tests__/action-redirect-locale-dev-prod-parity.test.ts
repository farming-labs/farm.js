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
 * `redirect("/done")` from a server action goes to the page's locale below the base path, as a
 * page's own redirect() does and as the RSC engine answers. Islands mode, and apps on another
 * renderer, sent `/done`, which left the visitor's language and the app's base path.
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
  basePath: "/shop",
  i18n: { locales: ["en", "fr", "de"], defaultLocale: "en" },
  experimental: { serverComponents: { mode: "islands" } },
};`,
  "src/messages/en.json": '{"done":"Done"}',
  "src/messages/fr.json": '{"done":"Fini"}',
  "src/messages/de.json": '{"done":"Fertig"}',
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/actions.ts": `"use server";
import { redirect } from "@farm.js/core/navigation";
export async function save(form: FormData) {
  redirect(String(form.get("to")));
}`,
  "src/app/form/page.tsx": `import { save } from "../../actions";
export default function Page() {
  return <main><form action={save}><input name="to" /><button>save</button></form></main>;
}`,
  "src/app/old/page.tsx": `import { redirect } from "@farm.js/core/navigation";
export default function Page() { redirect("/done?from=page"); }`,
  "src/app/german/page.tsx": `import { redirect } from "@farm.js/core/navigation";
export default function Page() { redirect("/de/german"); }`,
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
  const server = await createServer({ root: await createApp("farm-action-redirect-dev-") });
  devServers.add(server);
  await server.listen(await getAvailablePort());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing dev server address");
  await run(`http://localhost:${address.port}`);
}

async function runInProduction(run: Run): Promise<void> {
  const root = await createApp("farm-action-redirect-prod-");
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
] as const)("redirect() in a localized app in %s", (_mode, run) => {
  it("sends a server action's redirect() to the page's locale below the base path", async () => {
    await run(async (origin) => {
      const submit = async (page: string, to: string) => {
        const html = await (await fetch(`${origin}${page}`)).text();
        const actionId = /name="\$F_0:A" value="([^"]+)"/.exec(html)?.[1];
        expect(actionId).toBeTruthy();
        const form = new FormData();
        form.append("$F_REF_0", "");
        form.append("$F_0:A", actionId!);
        form.append("to", to);
        const response = await fetch(`${origin}${page}`, {
          method: "POST",
          body: form,
          headers: { origin },
          redirect: "manual",
        });
        expect(response.status).toBe(303);
        return response.headers.get("location");
      };

      expect(await submit("/shop/fr/form", "/done?id=1")).toBe("/shop/fr/done?id=1");
      expect(await submit("/shop/form", "/done")).toBe("/shop/done");
      expect(await submit("/shop/fr/form", "https://pay.example/")).toBe("https://pay.example/");

      // A named locale wins, even when the default locale has no URL prefix.
      expect(await submit("/shop/fr/form", "/de/done")).toBe("/shop/de/done");
      expect(await submit("/shop/fr/form", "/en/done?id=1#receipt")).toBe(
        "/shop/done?id=1#receipt",
      );
    });
  }, 180_000);

  it("sends a page's redirect() to the locale it names, or else to the request's", async () => {
    await run(async (origin) => {
      const locationOf = async (page: string) =>
        (await fetch(`${origin}${page}`, { redirect: "manual" })).headers.get("location");
      expect(await locationOf("/shop/fr/old")).toBe("/shop/fr/done?from=page");
      // Sending this one back to /shop/fr/german would never end.
      expect(await locationOf("/shop/fr/german")).toBe("/shop/de/german");
    });
  }, 180_000);
});
