import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { explainFarmRoute, formatFarmRouteExplanation } = require("../dist/index.js");
const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");

test("explains a dynamic page and its inherited route behavior", async () => {
  const root = await createExplainProject();

  try {
    const explanation = await explainFarmRoute("/products/42?ref=home", { root });

    assert.equal(explanation.pathname, "/products/42");
    assert.equal(explanation.pattern, "/products/[id]");
    assert.deepEqual(explanation.params, { id: "42" });
    assert.equal(explanation.filePath, "src/app/products/[id]/page.tsx");
    assert.deepEqual(explanation.layouts, ["src/app/layout.tsx", "src/app/products/layout.tsx"]);
    assert.deepEqual(explanation.middleware, [
      { source: "file", filePath: "src/middleware.ts" },
      { source: "file", filePath: "src/app/products/middleware.ts" },
    ]);
    assert.equal(explanation.runtime.runtime, "edge");
    assert.deepEqual(explanation.runtime.regions, ["iad1"]);
    assert.equal(explanation.rendering.mode, "partial");
    assert.equal(explanation.rendering.ppr, true);
    assert.equal(explanation.cache.revalidate, 60);
    assert.deepEqual(explanation.cache.rules, ["/products/**", "/products/[id]"]);
    assert.deepEqual(explanation.metadata.dynamic, ["src/app/products/layout.tsx"]);
    assert.equal(explanation.metadata.openGraphImage, "src/app/products/opengraph-image.tsx");
    assert.equal(explanation.deployment.target, "vercel");
    assert.equal(explanation.deployment.compatible, false);

    const formatted = formatFarmRouteExplanation(explanation, { color: false });
    assert.match(formatted, /FARM \/ EXPLAIN/);
    assert.match(formatted, /\/products\/\[id\]/);
    assert.match(formatted, /incompatible/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a page PPR declaration as ignored when experimental.ppr is disabled", async () => {
  const root = await createExplainProject();

  try {
    await writeFile(
      path.join(root, "farm.config.mjs"),
      [
        "export default {",
        "  deploy: { target: 'vercel', preset: 'vercel' },",
        "  routeRules: {",
        "    '/products/**': { swr: 30, runtime: 'node' },",
        "    '/products/[id]': { runtime: 'edge', regions: ['iad1'] },",
        "  },",
        "};",
        "",
      ].join("\n"),
    );

    const explanation = await explainFarmRoute("/products/42", { root });

    assert.equal(explanation.rendering.mode, "dynamic");
    assert.equal(explanation.rendering.ppr, false);
    assert.equal(
      explanation.rendering.reason,
      "page PPR declaration ignored (experimental.ppr disabled)",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps malformed percent-encoded route parameters raw", async () => {
  const root = await createExplainProject();

  try {
    const explanation = await explainFarmRoute("/products/%ZZ", { root });

    assert.equal(explanation.pattern, "/products/[id]");
    assert.deepEqual(explanation.params, { id: "%ZZ" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prints route explanations as JSON through the CLI", async () => {
  const root = await createExplainProject();

  try {
    const result = await execFileAsync(
      process.execPath,
      [cliBin, "explain", "/products/42", "--root", root, "--json"],
      { env: process.env },
    );
    const explanation = JSON.parse(result.stdout);
    assert.equal(explanation.pattern, "/products/[id]");
    assert.deepEqual(explanation.params, { id: "42" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("discovers pages declared through the programmatic router", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-explain-programmatic-"));

  try {
    await mkdir(path.join(root, "src/lib"), { recursive: true });
    await writeFile(path.join(root, "farm.config.mjs"), "export default {};\n");
    await writeFile(
      path.join(root, "src/farm.routes.ts"),
      [
        'import { defineRoutes, page } from "@farm.js/core";',
        "const Product = () => null;",
        'export default defineRoutes([page("/catalog/[id]", { component: Product })]);',
        "",
      ].join("\n"),
    );
    await writeFile(
      path.join(root, "src/lib/unregistered.ts"),
      [
        'import { page } from "@farm.js/core";',
        'page("/not-registered", { component: () => null });',
        "",
      ].join("\n"),
    );

    const explanation = await explainFarmRoute("/catalog/42", { root });

    assert.equal(explanation.pattern, "/catalog/[id]");
    assert.deepEqual(explanation.params, { id: "42" });
    assert.equal(explanation.filePath, "src/farm.routes.ts");
    await assert.rejects(
      () => explainFarmRoute("/not-registered", { root }),
      /No Farm page route matches/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("uses the virtual route graph when a project overrides layer boundaries", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-explain-layers-"));
  const layerRoot = path.join(root, "base");

  try {
    await mkdir(path.join(layerRoot, "src/app/products/[id]"), { recursive: true });
    await mkdir(path.join(root, "src/app/products"), { recursive: true });
    await writeFile(
      path.join(root, "farm.config.mjs"),
      "export default { extends: ['./base'] };\n",
    );
    await writeFile(path.join(layerRoot, "farm.config.mjs"), "export default {};\n");
    await writeFile(
      path.join(layerRoot, "src/app/products/[id]/page.tsx"),
      "export default () => null;\n",
    );
    await writeFile(path.join(layerRoot, "src/app/layout.tsx"), "export const runtime = 'node';\n");
    await writeFile(
      path.join(layerRoot, "src/app/products/layout.tsx"),
      "export const metadata = {};\n",
    );
    await writeFile(path.join(root, "src/app/layout.tsx"), "export const metadata = {};\n");
    await writeFile(
      path.join(root, "src/app/products/layout.tsx"),
      "export const runtime = 'edge';\nexport async function generateMetadata() { return {}; }\n",
    );

    const explanation = await explainFarmRoute("/products/42", { root });

    assert.equal(explanation.filePath, "base/src/app/products/[id]/page.tsx");
    assert.deepEqual(explanation.layouts, ["src/app/layout.tsx", "src/app/products/layout.tsx"]);
    assert.equal(explanation.runtime.runtime, "edge");
    assert.deepEqual(explanation.metadata.static, ["src/app/layout.tsx"]);
    assert.deepEqual(explanation.metadata.dynamic, ["src/app/products/layout.tsx"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("does not select a route-slot page as the canonical URL", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-explain-slot-"));

  try {
    await mkdir(path.join(root, "src/app/photo/[id]"), { recursive: true });
    await mkdir(path.join(root, "src/app/feed/@modal/(.)photo/[id]"), { recursive: true });
    await writeFile(path.join(root, "farm.config.mjs"), "export default {};\n");
    await writeFile(path.join(root, "src/app/photo/[id]/page.tsx"), "export default () => null;\n");
    await writeFile(
      path.join(root, "src/app/feed/@modal/(.)photo/[id]/page.tsx"),
      "export default () => null;\n",
    );

    const explanation = await explainFarmRoute("/photo/42", { root });

    assert.equal(explanation.filePath, "src/app/photo/[id]/page.tsx");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("finds pages and layouts with the renderer's component extensions", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-explain-leaf-"));

  try {
    await mkdir(path.join(root, "src/app/about"), { recursive: true });
    await writeFile(
      path.join(root, "farm.config.mjs"),
      [
        "export default {",
        "  renderer: {",
        "    name: 'leaf',",
        "    vite: 'farm-leaf/vite',",
        "    server: 'farm-leaf/server',",
        "    client: 'farm-leaf/client',",
        "    componentExtensions: ['.leaf'],",
        "  },",
        "};",
        "",
      ].join("\n"),
    );
    await writeFile(path.join(root, "src/app/layout.leaf"), "<slot />\n");
    await writeFile(path.join(root, "src/app/about/page.leaf"), "<h1>About</h1>\n");

    const explanation = await explainFarmRoute("/about", { root });

    assert.equal(explanation.pattern, "/about");
    assert.equal(explanation.filePath, "src/app/about/page.leaf");
    assert.deepEqual(explanation.layouts, ["src/app/layout.leaf"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports how docs pages render", async () => {
  const adapterConfig = (docsPath) =>
    JSON.stringify({
      basePath: "/console",
      docs: {
        enabled: true,
        prerender: true,
        adapter: {
          id: "@farming-labs/farmjs",
          protocol: 1,
          server: "@farming-labs/farmjs/server",
          react: "@farming-labs/farmjs/react",
        },
        config: { entry: "docs", docsPath },
      },
    });
  const cases = [
    ["{ docs: { enabled: true, prerender: true } }", "static", "docs.prerender"],
    ["{ docs: { enabled: true } }", "dynamic", "docs pages render on request"],
    [
      "{ docs: { enabled: true, prerender: true }, preset: 'cloudflare-module' }",
      "dynamic",
      "docs.prerender writes no files on an edge target",
    ],
    [
      "{ docs: { enabled: true, prerender: true }, routeRules: { '/docs': { prerender: false } } }",
      "dynamic",
      "routeRules /docs",
    ],
    [
      "{ basePath: '/console', docs: { enabled: true, prerender: true } }",
      "static",
      "docs.prerender",
    ],
    [adapterConfig("/console/docs"), "static", "docs.prerender", "/console/docs"],
    [adapterConfig("/docs"), "dynamic", "default server rendering", "/console/docs"],
    // The docs live at another URL, so this Markdown file is an ordinary page.
    [
      "{ docs: { enabled: true, prerender: true, entry: '/guide' } }",
      "dynamic",
      "default server rendering",
    ],
  ];

  for (const [config, mode, reason, pathname = "/docs"] of cases) {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-explain-docs-"));
    try {
      await mkdir(path.join(root, "src/app/docs"), { recursive: true });
      await writeFile(path.join(root, "farm.config.mjs"), `export default ${config};\n`);
      await writeFile(path.join(root, "src/app/docs/page.md"), "# Docs\n");
      const { rendering } = await explainFarmRoute(pathname, { root });
      assert.deepEqual(rendering, { mode, reason, ppr: false }, config);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("explains routes from --root even when farm.config sets another root", async () => {
  const root = await createExplainProject();
  const elsewhere = await mkdtemp(path.join(os.tmpdir(), "farm-cli-explain-elsewhere-"));

  try {
    await writeFile(
      path.join(root, "farm.config.mjs"),
      `export default { root: ${JSON.stringify(elsewhere)} };\n`,
    );
    const explanation = await explainFarmRoute("/products/42", { root });
    assert.equal(explanation.pattern, "/products/[id]");
    assert.equal(explanation.filePath, "src/app/products/[id]/page.tsx");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(elsewhere, { recursive: true, force: true });
  }
});

async function createExplainProject() {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-explain-"));
  const productDirectory = path.join(root, "src/app/products/[id]");
  await mkdir(productDirectory, { recursive: true });
  await writeFile(
    path.join(root, "farm.config.mjs"),
    [
      "export default {",
      "  experimental: { ppr: true },",
      "  deploy: { target: 'vercel', preset: 'vercel' },",
      "  routeRules: {",
      "    '/products/**': { swr: 30, runtime: 'node' },",
      "    '/products/[id]': { runtime: 'edge', regions: ['iad1'] },",
      "  },",
      "};",
      "",
    ].join("\n"),
  );
  await writeFile(path.join(root, "src/app/layout.tsx"), "export const metadata = {};\n");
  await writeFile(
    path.join(root, "src/app/products/layout.tsx"),
    "export async function generateMetadata() { return {}; }\n",
  );
  await writeFile(
    path.join(root, "src/app/products/[id]/page.tsx"),
    "export const revalidate = 60;\nexport const ppr = true;\nexport default () => null;\n",
  );
  await writeFile(path.join(root, "src/middleware.ts"), "export default () => {};\n");
  await writeFile(path.join(root, "src/app/products/middleware.ts"), "export default () => {};\n");
  await writeFile(
    path.join(root, "src/app/products/opengraph-image.tsx"),
    "export default () => null;\n",
  );
  return root;
}
