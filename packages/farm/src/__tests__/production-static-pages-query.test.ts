// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { logger } from "../utils";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const files: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  // Reads nothing: written as a file.
  "src/app/plain/page.tsx": "export default function Plain() { return <main>plain</main>; }",
  // Hands the props on without reading the query: still a file.
  "src/components/frame.tsx":
    "export default function Frame({ children }) { return <div>{children}</div>; }",
  "src/app/passes/page.tsx": `import Frame from "../../components/frame";
export default function Passes(props) { return <Frame {...props}><main>passes</main></Frame>; }`,
  // Each reads the query a static file would ignore.
  "src/app/q-search/page.tsx":
    'export default function QSearch({ search }) { return <main>q={String(search?.q ?? "none")}</main>; }',
  // The source check rejects a page whose own source reads searchParams; these read it elsewhere.
  "src/components/await-view.tsx": `export default async function AwaitView({ searchParams }) {
  const { q } = await searchParams;
  return <main>q={String(q ?? "none")}</main>;
}`,
  "src/app/q-await/page.tsx": `import AwaitView from "../../components/await-view";
export default function QAwait(props) { return <AwaitView {...props} />; }`,
  "src/components/view.tsx":
    'export default function View({ searchParams }) { return <main>q={String(searchParams?.q ?? "none")}</main>; }',
  "src/app/q-reexport/page.tsx": 'export { default } from "../../components/view";',
  "src/app/q-meta/page.tsx": `export function generateMetadata({ searchParams }) {
  return { title: "q=" + String(searchParams?.q ?? "none") };
}
export default function QMeta() { return <main>meta</main>; }`,
  // Hooks that read the query from the request, in a component the page imports.
  "src/components/query-hook.tsx": `import { useSearchParams } from "@farm.js/core/navigation";
export default function QueryHook() { return <main>q={useSearchParams().get("q") ?? "none"}</main>; }`,
  "src/app/q-hook/page.tsx": `import QueryHook from "../../components/query-hook";
export default function QHook() { return <QueryHook />; }`,
  "src/components/query-state.tsx": `import { asString, useQueryState } from "@farm.js/core/query/client";
export default function QueryState() {
  const [q] = useQueryState("q", asString);
  return <main>q={q ?? "none"}</main>;
}`,
  "src/app/q-state/page.tsx": `import QueryState from "../../components/query-state";
export default function QState() { return <QueryState />; }`,
  // A Farm.js link to a route that preserves q carries it over from the URL.
  "src/routes.tsx": `import { defineRoutes } from "@farm.js/core";
export default defineRoutes(({ page }) => [
  page("/products/[id]", {
    search: { preserve: ["q"] },
    component: ({ params }) => <main>product {params.id}</main>,
  }),
]);`,
  "src/app/q-link/page.tsx": `import { Link } from "@farm.js/core/client";
export default function QLink() { return <main><Link href="/products/2">next</Link></main>; }`,
  // Reads the path, which the file's URL fixes: still a file.
  "src/components/path-hook.tsx": `import { usePathname } from "@farm.js/core/navigation";
export default function PathHook() { return <main>path={usePathname()}</main>; }`,
  "src/app/path-hook/page.tsx": `import PathHook from "../../components/path-hook";
export default function PathHookPage() { return <PathHook />; }`,
};

const queryReaders = [
  "/q-search",
  "/q-await",
  "/q-reexport",
  "/q-meta",
  "/q-hook",
  "/q-state",
  "/q-link",
];

it("keeps a page whose render reads the query string on the server", async () => {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-static-pages-query-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  const info = vi.spyOn(logger, "info");
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      images: { provider: "none" },
      deploy: { target: "node-server" },
      experimental: { staticPages: "enabled" },
    },
    "production",
  );
  await build(config, { root, preset: config.deploy.preset });
  const outputDir = path.resolve(root, config.deploy.outputDir);
  const written = async (pathname: string) =>
    (
      await Promise.all(
        [`${pathname}/index.html`, `${pathname}.html`].map((file) =>
          fs.access(path.join(outputDir, "public", file)).then(
            () => true,
            () => false,
          ),
        ),
      )
    ).some(Boolean);

  const messages = info.mock.calls.map(([message]) => String(message));
  for (const pathname of queryReaders) {
    expect(messages, pathname).toContain(
      `↪ Keeping ${pathname} server-handled (the render read the query string, which a file ignores)`,
    );
    expect(await written(pathname), pathname).toBe(false);
  }
  expect(await written("/plain")).toBe(true);
  expect(await written("/passes")).toBe(true);
  expect(await written("/path-hook")).toBe(true);

  const server = await startProductionServer(path.join(outputDir, "server"));
  try {
    const get = async (pathname: string) => (await fetch(`${server.origin}${pathname}`)).text();
    for (const pathname of ["/q-search", "/q-await", "/q-reexport", "/q-hook", "/q-state"]) {
      expect(await get(`${pathname}?q=shoes`), pathname).toContain("q=<!-- -->shoes");
      expect(await get(`${pathname}?q=hats`), pathname).toContain("q=<!-- -->hats");
    }
    expect(await get("/q-meta?q=shoes")).toContain("<title>q=shoes</title>");
    expect(await get("/q-link?q=shoes")).toContain('href="/products/2?q=shoes"');
  } finally {
    await server.stop();
  }
}, 120_000);
