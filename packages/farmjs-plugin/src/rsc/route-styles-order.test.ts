import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import viteRsc from "@vitejs/plugin-rsc";
import { afterEach, expect, it } from "vitest";
import { createBuilder } from "vite";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const layout = `import "./styles.css";
export default function Layout({ children }) { return <div>{children}</div>; }`;
const page = `import "./styles.css";
export default function Page() { return <main>Page</main>; }`;

// By name, the page comes first here and the root layout last.
const routes: Record<string, string> = {
  "blog/archive/page.tsx": page,
  "blog/layout.tsx": layout,
  "blog/posts/drafts/layout.tsx": layout,
  "blog/posts/drafts/page.tsx": page,
  "layout.tsx": layout,
  "page.tsx": page,
};

it("puts the styles of route files into the server stylesheet from the root layout to pages", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "farm-route-styles-order-"));
  roots.push(root);
  linkRscFixtureDependencies(root);
  const write = (file: string, source: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), source);
  };
  write("package.json", '{"name":"app","type":"module"}');
  write("src/app/globals.css", ".from-globals { color: red; }");
  for (const [file, source] of Object.entries(routes)) {
    // A layout and a page of one folder have their own stylesheet each.
    const name = file.replace(/\.tsx$/, "").replaceAll("/", "-");
    write(`src/app/${file}`, source.replace("./styles.css", `./${name}.css`));
    write(`src/app/${path.posix.dirname(file)}/${name}.css`, `.from-${name} { color: red; }`);
  }

  const plugins = farmRsc().filter((plugin) => plugin.name !== "@farm.js/plugin/rsc:nitro-build");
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
    experimental: { serverComponents: true },
    plugins: [...plugins, ...viteRsc({ serverHandler: false, entries })],
  } as never);
  await builder.buildApp();

  const clientDir = path.join(root, "dist/client");
  const stylesheets = (readdirSync(clientDir, { recursive: true }) as string[]).filter((file) =>
    file.endsWith(".css"),
  );
  expect(stylesheets).toHaveLength(1);
  const css = readFileSync(path.join(clientDir, stylesheets[0]!), "utf8");
  expect([...css.matchAll(/\.from-([\w-]+)/g)].map((match) => match[1])).toEqual([
    "globals",
    "layout",
    "blog-layout",
    "blog-posts-drafts-layout",
    "blog-archive-page",
    "blog-posts-drafts-page",
    "page",
  ]);
}, 120_000);
