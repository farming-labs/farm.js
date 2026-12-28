import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import viteRsc from "@vitejs/plugin-rsc";
import { createBuilder } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const files = {
  "package.json": '{"name":"actions-off","type":"module","private":true}',
  "src/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/save.ts": '"use server";\nexport async function save() {}',
  "src/page.tsx": `import { save } from "./save";
export default function Page() {
  async function remove() { "use server"; }
  return <main><form action={save} /><form action={remove} /></main>;
}`,
};

/** Builds an app with two server actions, and returns what the build says about them. */
async function buildApp(experimental: object): Promise<string[]> {
  const root = mkdtempSync(path.join(tmpdir(), "farm-actions-off-"));
  roots.push(root);
  linkRscFixtureDependencies(root);
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), source);
  }
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const plugins = farmRsc({ routesDir: "" }).filter(
    (plugin) => plugin.name !== "@farm.js/plugin/rsc:nitro-build",
  );
  const entries = {
    rsc: "./.farm/rsc-entries/entry.rsc.tsx",
    ssr: "./.farm/rsc-entries/entry.ssr.tsx",
    client: "./.farm/rsc-entries/entry.browser.tsx",
  };
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: "silent",
    srcDir: "src",
    outDir: "dist",
    esbuild: { jsxDev: false },
    experimental: { serverComponents: true, ...experimental },
    plugins: [...plugins, ...viteRsc({ serverHandler: false, entries })],
  } as never);
  await builder.buildApp();
  return warn.mock.calls
    .map(([message]) => String(message))
    .filter((m) => m.includes("use server"));
}

// Without the actions runtime a click throws "__viteRscCallServer is not a function" in the
// browser, and a form posted without JavaScript only renders the page again.
describe("an app with server actions", () => {
  it("is told to turn them on, once per file", async () => {
    const messages = await buildApp({});
    expect(messages.map((message) => message.split(" functions")[0]).sort()).toEqual([
      '[FARM] src/page.tsx has "use server"',
      '[FARM] src/save.ts has "use server"',
    ]);
    expect(messages[0]).toContain("experimental.serverActions: true");
  }, 120_000);

  it("hears nothing once they are on", async () => {
    expect(await buildApp({ serverActions: true })).toEqual([]);
  }, 120_000);
});
