// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { AZURE_CONFIG_SIZE_LIMIT, routeFarmAzureActions } from "../nitro/azure-routes";

/**
 * The browser posts a server action to the URL of its page. Azure Static Web Apps answers a
 * prerendered page from its file, which refuses a POST (405), so every action called from one
 * failed there.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function createDir(parent: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(parent, ".tmp-azure-actions-"));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  return root;
}

const readConfig = async (root: string) =>
  JSON.parse(await fs.readFile(path.join(root, "staticwebapp.config.json"), "utf8"));

/** Runs the step on a config with a rule for each page, after `rules` of the app's own. */
async function route(pages: string[], posting: string[], rules: object[] = []) {
  const rootDir = await createDir(os.tmpdir());
  const files = new Map(pages.map((page) => [page, `${page}.html`]));
  const written = {
    routes: [...rules, ...pages.map((page) => ({ route: page, rewrite: `${page}.html` }))],
    navigationFallback: { rewrite: "/api/server" },
  };
  await fs.writeFile(path.join(rootDir, "staticwebapp.config.json"), JSON.stringify(written));
  const warnings: string[] = [];
  await routeFarmAzureActions({
    rootDir,
    files,
    postsActions: async (page) => posting.includes(page),
    fs,
    warn: (message) => warnings.push(message),
  });
  return { written, config: await readConfig(rootDir), warnings };
}

describe("the actions that prerendered pages post on Azure", () => {
  it("go to the server ahead of the page's file, and after the app's own rules", async () => {
    const own = { route: "/contact", methods: ["DELETE"], allowedRoles: ["admin"] };
    const { config, warnings } = await route(["/contact", "/about"], ["/contact"], [own]);
    expect(config).toEqual({
      routes: [
        own,
        { route: "/contact", methods: ["POST"], rewrite: "/api/server" },
        { route: "/contact", rewrite: "/contact.html" },
        { route: "/about", rewrite: "/about.html" },
      ],
      navigationFallback: { rewrite: "/api/server" },
    });
    expect(warnings).toEqual([]);
  });

  it("leave the config alone past the size that Azure takes", async () => {
    const pages = Array.from({ length: 200 }, (_, index) => `/posts/post-${index}`);
    const { config, written, warnings } = await route(pages, pages);
    expect(JSON.stringify(written).length).toBeLessThan(AZURE_CONFIG_SIZE_LIMIT);
    expect(config).toEqual(written);
    expect(warnings).toEqual([expect.stringContaining("20 KB")]);
  });

  it("are found by the build", async () => {
    const root = await createDir(packageRoot);
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    const files: Record<string, string> = {
      "package.json": '{"name":"azure-actions","type":"module","private":true}',
      "src/app/layout.tsx":
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
      "src/actions.ts": '"use server";\nexport async function save() { return "saved"; }',
      "src/save.tsx": `"use client";
import { save } from "./actions";
export function Save() { return <button onClick={() => save()}>Save</button>; }`,
      "src/app/page.tsx": `export const dynamic = "force-static";
export default function Page() { return <main>home</main>; }`,
      "src/app/call/page.tsx": `import { Save } from "../../save";
export const dynamic = "force-static";
export default function Page() { return <main><Save /></main>; }`,
    };
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    }
    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        telemetry: false,
        images: { provider: "none" },
        serverComponents: { mode: "islands" },
      } as any,
      "production",
    );
    await build(config, { root, preset: "azure-swa" });

    const { routes } = await readConfig(root);
    expect(routes.filter((rule: { methods?: string[] }) => rule.methods)).toEqual([
      { route: "/call", methods: ["POST"], rewrite: "/api/server" },
    ]);
    expect(
      routes.find(
        (rule: { route: string; methods?: string[] }) => rule.route === "/call" && !rule.methods,
      ).rewrite,
    ).toMatch(/^\/call(\/index)?\.html$/);
  }, 240_000);
});
