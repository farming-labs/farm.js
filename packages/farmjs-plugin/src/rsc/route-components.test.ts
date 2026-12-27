import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import viteRsc from "@vitejs/plugin-rsc";
import { createBuilder } from "vite";
import { afterEach, expect, it, vi } from "vitest";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const files = {
  "package.json": '{"name":"route-components","type":"module","private":true}',
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/page.tsx": "export default function Page() { return <main>home</main>; }",
  "src/app/about/page.tsx":
    'export const metadata = { title: "About" };\nexport function Page() { return <main>about</main>; }',
  "src/app/team/layout.tsx": "export function Layout({ children }) { return children; }",
  "src/app/team/page.tsx":
    '"use client";\nconst Page = () => <main>team</main>;\nexport { Page as default };',
};

// The visitor got "Cannot read properties of undefined (reading 'constructor')", and the build
// said nothing.
it("names the pages and layouts that have no default export", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "farm-route-components-"));
  roots.push(root);
  linkRscFixtureDependencies(root);
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), source);
  }
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const plugins = farmRsc().filter((plugin) => plugin.name !== "@farm.js/plugin/rsc:nitro-build");
  const entries = {
    rsc: "./.farm/rsc-entries/entry.rsc.tsx",
    ssr: "./.farm/rsc-entries/entry.ssr.tsx",
    client: "./.farm/rsc-entries/entry.browser.tsx",
  };
  const builder = await createBuilder({
    root,
    configFile: false,
    srcDir: "src",
    outDir: "dist",
    esbuild: { jsxDev: false },
    experimental: { serverComponents: true },
    plugins: [...plugins, ...viteRsc({ serverHandler: false, entries })],
  } as never);
  await builder.buildApp();

  const messages = warn.mock.calls
    .map(([message]) => String(message))
    .filter((message) => message.includes("no default export"));
  expect(messages).toHaveLength(1);
  expect(messages[0]!.split("\n").slice(1)).toEqual([
    `  ${path.join("src", "app", "about", "page.tsx")}`,
    `  ${path.join("src", "app", "team", "layout.tsx")}`,
  ]);

  const { default: server } = await import(
    pathToFileURL(path.join(root, "dist/rsc/index.js")).href
  );
  // Nitro normally connects the two built entries for HTML requests.
  vi.stubGlobal(
    "__VITE_RSC_LOAD_SSR__",
    () => import(pathToFileURL(path.join(root, "dist/ssr/index.js")).href),
  );

  // A layout without a default export should only warn. Its page still renders.
  const team = await server.fetch(new Request("http://localhost/team"));
  expect(team.status).toBe(200);
  expect(await team.text()).toContain("<main>team</main>");

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await server.fetch(new Request("http://localhost/about"));
  expect(response.status).toBe(500);
  expect(log.mock.calls.flat().map(String)).toContain(
    "Error: Route module /about/page.tsx does not export a default component",
  );
}, 120_000);
