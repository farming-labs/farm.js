import { pathToFileURL } from "node:url";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../config";
import { getFarmServerTreeLayoutPatterns } from "../routing/layout-selector";
import { logger } from "../utils";
import {
  describeSuppressedAsyncHydration,
  enforceFarmIsolatedHydrationRouteBudget,
  getClientModuleHydrationPlan,
  createMarkdownPageHydrationPlanner,
  getMarkdownPageHydrationPlan,
  getClientModuleMetadata,
  getFarmClientHydrationPlanOptions,
  getIslandStrategyExport,
  hasAsyncDefaultExport,
  hasHydrateExport,
  hasUseClientDirective,
  resolveFarmIsolatedClientHydrationMode,
  resolveModuleSourcePath,
  stripUseClientDirective,
  usesFarmServerTree,
} from "../utils/client-component";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("client component path resolution", () => {
  it("keeps RSC and providers that own route context on route-wide hydration", () => {
    expect(resolveFarmIsolatedClientHydrationMode("enabled", { serverComponents: true })).toBe(
      "off",
    );
    expect(
      resolveFarmIsolatedClientHydrationMode("enabled", {
        hasUnsupportedIntegrationProvider: true,
      }),
    ).toBe("off");
    expect(
      resolveFarmIsolatedClientHydrationMode("analyze", {
        hasUnsupportedIntegrationProvider: true,
      }),
    ).toBe("analyze");
    expect(resolveFarmIsolatedClientHydrationMode("enabled")).toBe("enabled");
  });

  it("detects and strips top-level client directives", () => {
    const source = '"use client";\n\nexport default function Page() { return null; }\n';

    expect(hasUseClientDirective(source)).toBe(true);
    expect(stripUseClientDirective(source)).toBe(
      "             \n\nexport default function Page() { return null; }\n",
    );
  });

  it("keeps the lines and columns of code after a stripped directive", () => {
    const source =
      '"use client";\n\nimport { useState } from "react";\n  const value = useState(0);\n';
    const stripped = stripUseClientDirective(source);

    expect(hasUseClientDirective(stripped)).toBe(false);
    expect(stripped.split("\n")).toHaveLength(source.split("\n").length);
    expect(stripped.split("\n").slice(2)).toEqual(source.split("\n").slice(2));
    expect(stripped.indexOf("useState(0)")).toBe(source.indexOf("useState(0)"));
  });

  it("detects a directive after a byte order mark or other Unicode whitespace", () => {
    const body = "export default function Counter() { return null; }\n";
    expect(hasUseClientDirective(`﻿"use client";\n${body}`)).toBe(true);
    expect(hasUseClientDirective(`  "use client";　${body}`)).toBe(true);
    expect(hasUseClientDirective(`é"use client";\n${body}`)).toBe(false);
  });

  it("detects directives preceded by comments or other directives", () => {
    const afterBlockComment =
      '/* Copyright 2026 Acme */\n"use client";\nexport default function Counter() { return null; }\n';
    const afterLineComment =
      '// @generated\n"use client";\nexport default function Counter() { return null; }\n';
    const afterUseStrict =
      '"use strict";\n"use client";\nexport default function Counter() { return null; }\n';

    expect(hasUseClientDirective(afterBlockComment)).toBe(true);
    expect(hasUseClientDirective(afterLineComment)).toBe(true);
    expect(hasUseClientDirective(afterUseStrict)).toBe(true);
    expect(hasUseClientDirective('"use strict";;\n;"use client"\nconst copy = "use client";')).toBe(
      true,
    );

    expect(stripUseClientDirective(afterBlockComment)).toBe(
      "/* Copyright 2026 Acme */\n             \nexport default function Counter() { return null; }\n",
    );
    expect(stripUseClientDirective(afterLineComment)).toBe(
      "// @generated\n             \nexport default function Counter() { return null; }\n",
    );
    // Detection and stripping must agree: a preceding "use strict" directive is
    // kept, and the "use client" directive is removed.
    expect(stripUseClientDirective(afterUseStrict)).toBe(
      '"use strict";\n             \nexport default function Counter() { return null; }\n',
    );
  });

  it("ignores use client strings that are not part of the directive prologue", () => {
    expect(hasUseClientDirective('const directive = "use client";\n')).toBe(false);
    expect(hasUseClientDirective('export default function Page() { return "use client"; }\n')).toBe(
      false,
    );
    expect(hasUseClientDirective('// just a comment mentioning "use client"\nconst x = 1;\n')).toBe(
      false,
    );
  });

  it("detects explicit hydrate exports", () => {
    expect(
      hasHydrateExport("export const hydrate = true;\nexport default function Page() {}"),
    ).toBe(true);
    expect(hasHydrateExport("const hydrate = true;\nexport default function Page() {}")).toBe(
      false,
    );
  });

  it("detects hydrate inside multi-name export lists and renames", () => {
    expect(hasHydrateExport("const hydrate = true;\nexport { hydrate, Widget };")).toBe(true);
    expect(hasHydrateExport("const hydrate = true;\nexport { Widget, hydrate };")).toBe(true);
    expect(hasHydrateExport("const flag = true;\nexport { flag as hydrate };")).toBe(true);
    // The exported name is what matters: hydrate renamed away is not an opt-in.
    expect(hasHydrateExport("const hydrate = true;\nexport { hydrate as flag };")).toBe(false);
    expect(hasHydrateExport("export { Widget };")).toBe(false);
  });

  it("reads every literal way of writing the hydrate export", () => {
    for (const source of [
      "export const hydrate: boolean = true;",
      "export let hydrate = true;",
      "export var hydrate = true",
      "export const hydrate = true as const;",
      "export const hydrate = true satisfies boolean;",
      "export const hydrate =\n  true;",
      "export const hydrate = true; // ships the counter",
    ]) {
      expect(hasHydrateExport(source), source).toBe(true);
    }
  });

  it("reads the value an export list points at, not just its name", () => {
    expect(hasHydrateExport("const hydrate = false;\nexport { hydrate };")).toBe(false);
    expect(hasHydrateExport("const flag: boolean = false;\nexport { flag as hydrate };")).toBe(
      false,
    );
    expect(hasHydrateExport("export const hydrate = false;")).toBe(false);
    // A commented-out opt-in is not an opt-in.
    expect(hasHydrateExport("// export const hydrate = true;\nexport default 1;")).toBe(false);
    // `hydrate` as some other kind of export in a component module is not the route opt-in.
    expect(hasHydrateExport("function hydrate() {}\nexport { hydrate };")).toBe(false);
    expect(hasHydrateExport("export const hydrate = (root) => root;")).toBe(false);
  });

  it("refuses a page whose hydrate export it cannot read from the file", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-unreadable-hydrate-"));
    tempDirs.push(root);
    const pageFile = path.join(root, "src", "app", "page.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    const component = "export default function Page() { return null; }\n";

    for (const [declaration, found] of [
      ["export const hydrate = !0;", "`!0`"],
      ['export const hydrate = process.env.HYDRATE === "1";', '`process.env.HYDRATE === "1"`'],
      ['export { hydrate } from "./config";', 'a re-export from "./config"'],
      ['import { hydrate } from "./config";\nexport { hydrate };', "`hydrate`, which"],
      ["export function hydrate() { return true; }", "a function declaration"],
    ]) {
      fs.writeFileSync(pageFile, `${declaration}\n${component}`);
      expect(() => getClientModuleMetadata(pageFile, root), declaration).toThrow(found);
      expect(() => getClientModuleMetadata(pageFile, root), declaration).toThrow(pageFile);
    }

    // The same exports in a module the page imports are that module's business.
    const helperFile = path.join(root, "src", "app", "helper.ts");
    fs.writeFileSync(helperFile, "export const hydrate = (root) => root;\n");
    fs.writeFileSync(pageFile, `import { hydrate } from "./helper";\n${component}`);
    expect(getClientModuleMetadata(pageFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: false,
      islandStrategy: null,
    });
  });

  it("never reads its own source as a module that opts into hydration", () => {
    // The hydration planner reads the modules a page imports as text, and core's bundle includes
    // this reader: an error message or comment spelling an opt-in would make pages hydrate.
    for (const file of ["client-component.ts", "hydrate-export.ts"]) {
      const source = fs.readFileSync(path.resolve(__dirname, "../utils", file), "utf8");
      expect(hasHydrateExport(source), file).toBe(false);
    }
  });

  it("resolves project-relative /src module paths", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-path-"));
    tempDirs.push(root);

    const sourceFile = path.join(root, "src", "app", "demo", "page.tsx");
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(
      sourceFile,
      "'use client';\nexport default function Page() { return null; }\n",
    );

    expect(resolveModuleSourcePath("/src/app/demo/page.tsx", root)).toBe(sourceFile);
  });

  it("supports absolute module paths directly", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-abs-"));
    tempDirs.push(root);

    const sourceFile = path.join(root, "page.tsx");
    fs.writeFileSync(
      sourceFile,
      "'use client';\nexport default function Page() { return null; }\n",
    );

    expect(resolveModuleSourcePath(sourceFile, root)).toBe(sourceFile);
  });

  it("supports file urls and Vite /@fs/ module ids", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-virtual-"));
    tempDirs.push(root);

    const sourceFile = path.join(root, "src", "app", "demo", "page.tsx");
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(
      sourceFile,
      "'use client';\nexport default function Page() { return null; }\n",
    );

    const fileUrl = pathToFileURL(sourceFile).href;
    const fsId = `/@fs/${sourceFile.split(path.sep).join("/").replace(/^\/+/, "")}`;

    expect(resolveModuleSourcePath(fileUrl, root)).toBe(sourceFile);
    expect(resolveModuleSourcePath(fsId, root)).toBe(sourceFile);
  });

  it("supports hydratable server pages through export const hydrate = true", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-hydrate-"));
    tempDirs.push(root);

    const sourceFile = path.join(root, "src", "app", "demo", "page.tsx");
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(
      sourceFile,
      "export const hydrate = true;\nexport default function Page() { return null; }\n",
    );

    expect(getClientModuleMetadata(sourceFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: true,
      islandStrategy: "load",
    });
  });

  it("detects hydrate exports in Svelte route modules", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-svelte-hydrate-"));
    tempDirs.push(root);

    const sourceFile = path.join(root, "src", "app", "page.svelte");
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(
      sourceFile,
      '<script module lang="ts">\n  export const hydrate = true;\n</script>\n<h1>Svelte</h1>\n',
    );

    expect(resolveModuleSourcePath("/src/app/page.svelte", root)).toBe(sourceFile);
    expect(getClientModuleMetadata(sourceFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: true,
      islandStrategy: "load",
    });
  });

  it("hydrates a server page automatically when it imports a client component", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-import-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
    const clientFile = path.join(root, "src", "app", "demo", "home-client.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(clientFile, '"use client";\nexport function HomeClient() { return null; }\n');
    fs.writeFileSync(
      pageFile,
      'import { HomeClient } from "./home-client";\nexport default function Page() { return <HomeClient />; }\n',
    );

    expect(getClientModuleMetadata(pageFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: true,
      islandStrategy: "load",
    });
  });

  describe("client components imported through app aliases", () => {
    const writeAliasFixture = (files: Record<string, string>) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-alias-"));
      tempDirs.push(root);
      for (const [relativePath, source] of Object.entries(files)) {
        const filePath = path.join(root, relativePath);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, source);
      }
      return root;
    };
    const clientNav = '"use client";\nexport function Nav() { return null; }\n';
    const hydrated = { isClientComponent: false, shouldHydrate: true, islandStrategy: "load" };

    it("follows Farm's default @/ alias to the source directory", () => {
      const root = writeAliasFixture({
        "src/components/nav.tsx": clientNav,
        "src/app/layout.tsx":
          'import { Nav } from "@/components/nav";\nexport default function Layout({ children }) { return <html><body><Nav />{children}</body></html>; }\n',
      });

      expect(getClientModuleMetadata(path.join(root, "src/app/layout.tsx"), root)).toEqual(
        hydrated,
      );
    });

    it("follows the default @/ alias to a configured srcDir", async () => {
      const root = writeAliasFixture({
        "components/nav.tsx": clientNav,
        "app/layout.tsx":
          'import { Nav } from "@/components/nav";\nexport default function Layout({ children }) { return <html><body><Nav />{children}</body></html>; }\n',
      });
      await resolveConfig({ root, srcDir: "." });

      expect(getClientModuleMetadata(path.join(root, "app/layout.tsx"), root)).toEqual(hydrated);
    });

    it("follows the alias of each layer, before tsconfig paths", async () => {
      const root = writeAliasFixture({
        "tsconfig.json": '{ "compilerOptions": { "paths": { "#layers/*": ["./src/*"] } } }',
        "layers/commerce/src/index.ts": 'export { Nav } from "./components/nav";\n',
        "layers/commerce/src/components/nav.tsx": clientNav,
        "node_modules/@company/admin/package.json": '{ "name": "@company/admin" }',
        "node_modules/@company/admin/src/components/nav.tsx": clientNav,
        "src/commerce/components/nav.tsx": "export function Nav() { return null; }\n",
        "src/app/page.tsx":
          'import { Nav } from "#layers/commerce/components/nav";\nexport default function Page() { return <Nav />; }\n',
        "src/app/about/page.tsx":
          'import { Nav } from "#layers/admin/components/nav";\nexport default function About() { return <Nav />; }\n',
        "src/app/index/page.tsx":
          'import { Nav } from "#layers/commerce";\nexport default function Index() { return <Nav />; }\n',
      });
      const page = path.join(root, "src/app/page.tsx");
      await resolveConfig({ root, extends: ["./layers/commerce", "@company/admin"] });
      expect(getClientModuleMetadata(page, root)).toEqual(hydrated);
      for (const route of ["about", "index"]) {
        expect(
          getClientModuleMetadata(path.join(root, "src/app", route, "page.tsx"), root),
        ).toEqual(hydrated);
      }

      // Without the layer, the import means what tsconfig.json says.
      await resolveConfig({ root });
      expect(getClientModuleMetadata(page, root).shouldHydrate).toBe(false);
    });

    it("follows tsconfig paths, including comments and trailing commas", () => {
      const root = writeAliasFixture({
        "tsconfig.json": `{
  // Next.js projects keep components at the root.
  "compilerOptions": {
    /* "@/*" points at the project root, not src */
    "paths": { "@/*": ["./*"], "~ui/*": ["./packages/ui/*",], },
  },
}`,
        "components/nav.tsx": clientNav,
        "packages/ui/button.tsx": '"use client";\nexport function Button() { return null; }\n',
        "src/app/page.tsx":
          'import { Nav } from "@/components/nav";\nexport default function Page() { return <Nav />; }\n',
        "src/app/about/page.tsx":
          'import { Button } from "~ui/button";\nexport default function About() { return <Button />; }\n',
      });

      expect(getClientModuleMetadata(path.join(root, "src/app/page.tsx"), root)).toEqual(hydrated);
      expect(getClientModuleMetadata(path.join(root, "src/app/about/page.tsx"), root)).toEqual(
        hydrated,
      );
    });

    it("follows paths inherited through a relative tsconfig extends", () => {
      const root = writeAliasFixture({
        "tsconfig.base.json":
          '{ "compilerOptions": { "baseUrl": "src", "paths": { "@app/*": ["*"] } } }',
        "tsconfig.json": '{ "extends": "./tsconfig.base", "compilerOptions": { "strict": true } }',
        "src/components/nav.tsx": clientNav,
        "src/app/page.tsx":
          'import { Nav } from "@app/components/nav";\nexport default function Page() { return <Nav />; }\n',
      });

      expect(getClientModuleMetadata(path.join(root, "src/app/page.tsx"), root)).toEqual(hydrated);
    });

    it("follows package.json subpath imports", () => {
      const root = writeAliasFixture({
        "package.json": '{ "type": "module", "imports": { "#/*": "./src/*" } }',
        "src/components/nav.tsx": clientNav,
        "src/app/page.tsx":
          'import { Nav } from "#/components/nav";\nexport default function Page() { return <Nav />; }\n',
      });

      expect(getClientModuleMetadata(path.join(root, "src/app/page.tsx"), root)).toEqual(hydrated);
    });

    it("isolates a client leaf imported through @/", () => {
      const root = writeAliasFixture({
        "src/components/counter.tsx":
          "'use client';\nexport default function Counter() { return <button>1</button>; }\n",
        "src/app/layout.tsx":
          'import Counter from "@/components/counter";\nexport default function Layout({ children }) { return <main><Counter />{children}</main>; }\n',
      });

      expect(
        getClientModuleHydrationPlan(path.join(root, "src/app/layout.tsx"), root, "analyze")
          .isolatedBoundaries,
      ).toEqual([
        { modulePath: path.join(root, "src/components/counter.tsx"), islandStrategy: "load" },
      ]);
    });

    it("warns once when an alias-shaped import resolves nowhere", () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      const root = writeAliasFixture({
        "src/app/page.tsx":
          'import { Nav } from "@/vite-only-alias/nav";\nimport { x } from "not-installed-package";\nexport default function Page() { return <Nav />; }\n',
      });

      getClientModuleMetadata(path.join(root, "src/app/page.tsx"), root);
      getClientModuleMetadata(path.join(root, "src/app/page.tsx"), root);

      const messages = warn.mock.calls.map(([message]) => String(message));
      expect(
        messages.filter((message) => message.includes('"@/vite-only-alias/nav"')),
      ).toHaveLength(1);
      expect(messages.some((message) => message.includes("not-installed-package"))).toBe(false);
      warn.mockRestore();
    });

    it("keeps a server-only page server-only when its @/ imports have no client code", () => {
      const root = writeAliasFixture({
        "src/lib/greeting.ts": 'export const greeting = "hello";\n',
        "src/app/page.tsx":
          'import { greeting } from "@/lib/greeting";\nexport default function Page() { return <h1>{greeting}</h1>; }\n',
      });

      expect(getClientModuleMetadata(path.join(root, "src/app/page.tsx"), root)).toEqual({
        isClientComponent: false,
        shouldHydrate: false,
        islandStrategy: null,
      });
    });

    it.each([
      ["a catch-all pattern with no matching file", { "*": ["src/*"] }, {}],
      [
        "a pattern that only maps the package's types",
        { "ui-kit": ["./src/types/ui-kit.d.ts"] },
        { "src/types/ui-kit.d.ts": "export declare function Button(): null;\n" },
      ],
    ])("falls back to the package when tsconfig paths has %s", (_name, paths, files) => {
      const root = writeAliasFixture({
        "tsconfig.json": JSON.stringify({ compilerOptions: { paths } }),
        "node_modules/ui-kit/package.json": JSON.stringify({
          name: "ui-kit",
          exports: "./dist/index.js",
        }),
        "node_modules/ui-kit/dist/index.js":
          '"use client";\nexport function Button() { return null; }\n',
        "src/app/page.tsx":
          'import { Button } from "ui-kit";\nexport default function Page() { return <Button />; }\n',
        ...files,
      });

      expect(getClientModuleMetadata(path.join(root, "src/app/page.tsx"), root).shouldHydrate).toBe(
        true,
      );
    });
  });

  it.each([
    ["page.tsx", "export default function Page() { return null; }"],
    ["client.tsx", '"use client"; export default function Client() { return null; }'],
    ["hydrate.tsx", "export const hydrate = true; export default function Page() { return null; }"],
    ["page.svelte", "<script module>export const hydrate = true;</script><h1>Page</h1>"],
  ])("does not reread %s for disabled isolation analysis", (filename, source) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-disabled-analysis-"));
    tempDirs.push(root);
    const sourceFile = path.join(root, filename);
    fs.writeFileSync(sourceFile, source);
    const metadata = getClientModuleMetadata(sourceFile, root);
    const read = vi.spyOn(fs, "readFileSync");

    try {
      expect(
        getClientModuleHydrationPlan(sourceFile, root, "off", { asyncOwnerIslands: true }),
      ).toEqual({
        ...metadata,
        mode: "off",
        legacyShouldHydrate: metadata.shouldHydrate,
        legacyIslandStrategy: metadata.islandStrategy,
        estimatedIsolatedRootCount: 0,
        isolatedHydrationEligible: false,
        hasIsolatedClientBoundaries: false,
        isolatedBoundaries: [],
      });
      expect(read.mock.calls.filter(([file]) => file === sourceFile)).toHaveLength(1);
    } finally {
      read.mockRestore();
    }
  });

  it("refreshes disabled-mode hydration metadata after a source edit", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-disabled-refresh-"));
    tempDirs.push(root);
    const sourceFile = path.join(root, "page.tsx");
    fs.writeFileSync(sourceFile, "export default function Page() { return null; }");
    expect(getClientModuleHydrationPlan(sourceFile, root).shouldHydrate).toBe(false);

    fs.writeFileSync(sourceFile, '"use client"; export default function Page() { return null; }');
    expect(getClientModuleHydrationPlan(sourceFile, root).shouldHydrate).toBe(true);
  });

  it("isolates a supported client leaf only in enabled mode", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-isolated-client-plan-"));
    tempDirs.push(root);
    const layoutFile = path.join(root, "src", "app", "layout.tsx");
    const counterFile = path.join(root, "src", "components", "counter.tsx");
    fs.mkdirSync(path.dirname(layoutFile), { recursive: true });
    fs.mkdirSync(path.dirname(counterFile), { recursive: true });
    fs.writeFileSync(
      counterFile,
      `'use client';\nexport default function Counter() { return <button>1</button>; }\n`,
    );
    fs.writeFileSync(
      layoutFile,
      `import Counter from "../components/counter";\nexport default function Layout({ children }) { return <main><Counter />{children}</main>; }\n`,
    );

    const analyzed = getClientModuleHydrationPlan(layoutFile, root, "analyze");
    expect(analyzed).toMatchObject({
      shouldHydrate: true,
      isolatedHydrationEligible: true,
      hasIsolatedClientBoundaries: false,
    });
    expect(analyzed.isolatedBoundaries).toEqual([
      { modulePath: counterFile, islandStrategy: "load" },
    ]);

    const enabled = getClientModuleHydrationPlan(layoutFile, root, "enabled");
    expect(enabled).toMatchObject({
      shouldHydrate: false,
      legacyShouldHydrate: true,
      isolatedHydrationEligible: true,
      hasIsolatedClientBoundaries: true,
    });
  });

  it("keeps boundaries inside parser-sensitive containers route-wide", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-isolated-parser-context-"));
    tempDirs.push(root);
    const pageFile = path.join(root, "src", "app", "page.tsx");
    const componentsDirectory = path.join(root, "src", "components");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.mkdirSync(componentsDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(componentsDirectory, "widget.tsx"),
      `'use client';\nexport default function Widget() { return <button>go</button>; }\n`,
    );

    const writePage = (body: string) => {
      fs.writeFileSync(
        pageFile,
        `import Widget from "../components/widget";\nexport default function Page() { return ${body}; }\n`,
      );
    };

    // Each of these renders the marker where the parser would relocate or drop it.
    // The outermost enclosing container is reported, which is the one the
    // author needs to restructure.
    for (const [container, body] of [
      ["table", "<table><tbody><Widget /></tbody></table>"],
      ["table", "<table><tbody><tr><Widget /></tr></tbody></table>"],
      ["tbody", "<tbody><Widget /></tbody>"],
      ["select", "<select><Widget /></select>"],
      ["svg", '<svg viewBox="0 0 10 10"><Widget /></svg>'],
    ] as const) {
      writePage(body);
      expect(getClientModuleHydrationPlan(pageFile, root, "enabled")).toMatchObject({
        shouldHydrate: true,
        hasIsolatedClientBoundaries: false,
        isolatedBoundaries: [],
        fallbackReason: `the client boundary imported from ../components/widget renders inside <${container}>, where the HTML parser relocates its hydration marker`,
      });
    }

    // Ordinary flow content still isolates, including after a closed container
    // and after a self-closing icon, which must not leave the scan armed.
    for (const body of [
      "<div><Widget /></div>",
      "<><table><tbody><tr><td>cell</td></tr></tbody></table><Widget /></>",
      '<><svg viewBox="0 0 10 10" /><Widget /></>',
    ]) {
      writePage(body);
      expect(getClientModuleHydrationPlan(pageFile, root, "enabled")).toMatchObject({
        shouldHydrate: false,
        hasIsolatedClientBoundaries: true,
      });
    }

    // A type argument names an element as a string, not as a tag, so a module
    // typed with ComponentProps<"table"> still isolates what it renders later.
    fs.writeFileSync(
      pageFile,
      [
        `import type { ComponentProps, ComponentPropsWithoutRef } from "react";`,
        `import Widget from "../components/widget";`,
        `const Table = (props: ComponentProps<"table">) => <table {...props} />;`,
        `const Select = (props: ComponentPropsWithoutRef<'select'>) => <select {...props} />;`,
        `export default function Page() { return <div><Table /><Select /><Widget /></div>; }`,
        ``,
      ].join("\n"),
    );
    expect(getClientModuleHydrationPlan(pageFile, root, "enabled")).toMatchObject({
      shouldHydrate: false,
      hasIsolatedClientBoundaries: true,
    });
  });

  it("keeps boundaries handed React elements route-wide", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-isolated-element-props-"));
    tempDirs.push(root);
    const pageFile = path.join(root, "src", "app", "page.tsx");
    const componentsDirectory = path.join(root, "src", "components");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.mkdirSync(componentsDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(componentsDirectory, "shell.tsx"),
      `'use client';\nexport default function Shell({ children }) { return <section>{children}</section>; }\n`,
    );

    const writePage = (body: string) => {
      fs.writeFileSync(
        pageFile,
        `import Shell from "../components/shell";\nexport default function Page() { return ${body}; }\n`,
      );
    };

    const reason =
      "the client boundary imported from ../components/shell receives React elements, which cannot cross the boundary as serialized props";

    // An element reaches the boundary as children or through a prop expression.
    for (const body of [
      "<Shell><p>server content</p></Shell>",
      "<Shell>{<span>expression child</span>}</Shell>",
      "<Shell icon={<svg />} />",
      "<Shell><Shell><em>nested</em></Shell></Shell>",
    ]) {
      writePage(body);
      expect(getClientModuleHydrationPlan(pageFile, root, "enabled")).toMatchObject({
        shouldHydrate: true,
        hasIsolatedClientBoundaries: false,
        isolatedBoundaries: [],
        fallbackReason: reason,
      });
    }

    // Serializable props and children still isolate: only elements are a problem.
    for (const body of [
      "<Shell />",
      "<Shell></Shell>",
      '<Shell title="hello" count={3} items={["a"]} />',
      "<Shell>plain text</Shell>",
    ]) {
      writePage(body);
      expect(getClientModuleHydrationPlan(pageFile, root, "enabled")).toMatchObject({
        shouldHydrate: false,
        hasIsolatedClientBoundaries: true,
      });
    }
  });

  it("keeps data-dependent island counts route-wide however the list is built", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-isolated-cardinality-"));
    tempDirs.push(root);
    const pageFile = path.join(root, "src", "app", "page.tsx");
    const componentsDirectory = path.join(root, "src", "components");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.mkdirSync(componentsDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(componentsDirectory, "row.tsx"),
      `'use client';\nexport default function Row({ name }) { return <li>{name}</li>; }\n`,
    );

    const reason = "the client boundary count imported from ../components/row is data-dependent";
    const writePage = (body: string) => {
      fs.writeFileSync(pageFile, `import Row from "../components/row";\n${body}\n`);
    };

    // A bare map, and a for loop inside a helper behind filter(), which is the
    // same data dependence one indirection removed.
    for (const body of [
      `export default function Page() { return <ul>{rows.map((row) => <Row key={row} name={row} />)}</ul>; }`,
      `function renderRows(names) {
  const nodes = [];
  for (const name of names) { nodes.push(<Row key={name} name={name} />); }
  return nodes;
}
export default function Page() { return <ul>{renderRows(rows.filter(Boolean))}</ul>; }`,
    ]) {
      writePage(body);
      expect(getClientModuleHydrationPlan(pageFile, root, "enabled")).toMatchObject({
        shouldHydrate: true,
        hasIsolatedClientBoundaries: false,
        costGuardExceeded: true,
        fallbackReason: reason,
      });
    }
  });

  it("keeps client graphs above the measured isolated-root limit route-wide", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-isolated-client-cost-"));
    tempDirs.push(root);
    const layoutFile = path.join(root, "src", "app", "layout.tsx");
    const componentsDirectory = path.join(root, "src", "components");
    fs.mkdirSync(path.dirname(layoutFile), { recursive: true });
    fs.mkdirSync(componentsDirectory, { recursive: true });
    for (let index = 0; index < 5; index++) {
      fs.writeFileSync(
        path.join(componentsDirectory, `counter-${index}.tsx`),
        `'use client';\nexport default function Counter${index}() { return <button>${index}</button>; }\n`,
      );
    }
    const writeLayout = (boundaryCount: number) => {
      const imports = Array.from(
        { length: boundaryCount },
        (_, index) => `import Counter${index} from "../components/counter-${index}";`,
      ).join("\n");
      const children = Array.from(
        { length: boundaryCount },
        (_, index) => `<Counter${index} />`,
      ).join("");
      fs.writeFileSync(
        layoutFile,
        `${imports}\nexport default function Layout() { return <>${children}</>; }\n`,
      );
    };

    writeLayout(4);
    expect(getClientModuleHydrationPlan(layoutFile, root, "enabled")).toMatchObject({
      shouldHydrate: false,
      hasIsolatedClientBoundaries: true,
      isolatedBoundaries: expect.arrayContaining([
        expect.objectContaining({ modulePath: path.join(componentsDirectory, "counter-3.tsx") }),
      ]),
    });

    writeLayout(5);
    expect(getClientModuleHydrationPlan(layoutFile, root, "enabled")).toMatchObject({
      shouldHydrate: true,
      hasIsolatedClientBoundaries: false,
      isolatedBoundaries: [],
      costGuardExceeded: true,
      fallbackReason: "the client graph can create 5 isolated roots, above the measured limit of 4",
    });

    fs.writeFileSync(
      layoutFile,
      `import Counter from "../components/counter-0";\nexport default function Layout() { return <><Counter /><Counter /><Counter /><Counter /><Counter /></>; }\n`,
    );
    expect(getClientModuleHydrationPlan(layoutFile, root, "enabled")).toMatchObject({
      shouldHydrate: true,
      hasIsolatedClientBoundaries: false,
      costGuardExceeded: true,
      fallbackReason: "the client graph can create 5 isolated roots, above the measured limit of 4",
    });

    fs.writeFileSync(
      layoutFile,
      `import First from "../components/counter-0";
import Second from "../components/counter-0";
export default function Layout() { return <><First /><First /><First /><Second /><Second /></>; }
`,
    );
    expect(getClientModuleHydrationPlan(layoutFile, root, "enabled")).toMatchObject({
      shouldHydrate: true,
      hasIsolatedClientBoundaries: false,
      costGuardExceeded: true,
      fallbackReason: "the client graph can create 5 isolated roots, above the measured limit of 4",
    });

    fs.writeFileSync(
      layoutFile,
      `import Counter from "../components/counter-0";\nexport default function Layout() { return <>{[0, 1, 2, 3, 4].map((item) => <Counter key={item} />)}</>; }\n`,
    );
    expect(getClientModuleHydrationPlan(layoutFile, root, "enabled")).toMatchObject({
      shouldHydrate: true,
      hasIsolatedClientBoundaries: false,
      costGuardExceeded: true,
      fallbackReason:
        "the client boundary count imported from ../components/counter-0 is data-dependent",
    });

    fs.writeFileSync(
      layoutFile,
      `import Counter from "../components/counter-0";
const counter = <Counter />;
export default function Layout({ items }) { return <>{items.map(() => counter)}</>; }
`,
    );
    expect(getClientModuleHydrationPlan(layoutFile, root, "enabled")).toMatchObject({
      shouldHydrate: true,
      hasIsolatedClientBoundaries: false,
      costGuardExceeded: true,
      fallbackReason:
        "the client boundary count imported from ../components/counter-0 is data-dependent",
    });

    fs.writeFileSync(
      layoutFile,
      `import Counter from "../components/counter-0";
const renderCounter = (item) => <Counter key={item} />;
export default function Layout({ items }) { return <>{items.map(renderCounter)}</>; }
`,
    );
    expect(getClientModuleHydrationPlan(layoutFile, root, "enabled")).toMatchObject({
      shouldHydrate: true,
      hasIsolatedClientBoundaries: false,
      costGuardExceeded: true,
      fallbackReason:
        "the client boundary count imported from ../components/counter-0 is data-dependent",
    });

    fs.writeFileSync(
      layoutFile,
      `import Counter from "../components/counter-0";
const formatLabel = (label) => label.toUpperCase()
const labels = ["one", "two"].map(formatLabel)
export default function Layout() { return <><Counter />{labels.join(",")}</>; }
`,
    );
    expect(getClientModuleHydrationPlan(layoutFile, root, "enabled")).toMatchObject({
      shouldHydrate: false,
      hasIsolatedClientBoundaries: true,
      isolatedBoundaries: [
        { modulePath: path.join(componentsDirectory, "counter-0.tsx"), islandStrategy: "load" },
      ],
    });
  });

  it("keeps unsupported client export graphs on route-wide hydration", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-isolated-client-fallback-"));
    tempDirs.push(root);
    const pageFile = path.join(root, "src", "app", "page.tsx");
    const clientFile = path.join(root, "src", "client.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(clientFile, `'use client';\nexport * from "./counter-implementation";\n`);
    fs.writeFileSync(
      pageFile,
      `import { Counter } from "../client";\nexport default function Page() { return <Counter />; }\n`,
    );

    expect(getClientModuleHydrationPlan(pageFile, root, "enabled")).toMatchObject({
      shouldHydrate: true,
      isolatedHydrationEligible: false,
      hasIsolatedClientBoundaries: false,
      fallbackReason: expect.stringContaining("unsupported export shape"),
    });
  });

  it("detects client boundaries exposed by package export maps", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-package-import-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "layout.tsx");
    const packageRoot = path.join(root, "node_modules", "@acme", "analytics");
    fs.mkdirSync(path.join(packageRoot, "dist", "react"), { recursive: true });
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "@acme/analytics",
        type: "module",
        exports: {
          "./react": {
            types: "./dist/react/index.d.ts",
            import: "./dist/react/index.mjs",
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(packageRoot, "dist", "react", "index.mjs"),
      `'use client';\nexport function Analytics() { return null; }\n`,
    );
    fs.writeFileSync(
      pageFile,
      `import { Analytics } from "@acme/analytics/react";\nexport default function Layout({ children }) { return <><Analytics />{children}</>; }\n`,
    );

    expect(getClientModuleMetadata(pageFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: true,
      islandStrategy: "load",
    });
  });

  it("follows package-relative re-exports to a client boundary", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-package-reexport-"));
    tempDirs.push(root);

    const layoutFile = path.join(root, "src", "app", "layout.tsx");
    const packageRoot = path.join(root, "node_modules", "analytics-react");
    fs.mkdirSync(path.join(packageRoot, "dist"), { recursive: true });
    fs.mkdirSync(path.dirname(layoutFile), { recursive: true });
    fs.writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ name: "analytics-react", exports: "./dist/index.js" }),
    );
    fs.writeFileSync(
      path.join(packageRoot, "dist", "index.js"),
      'export { Analytics } from "./client.js";\n',
    );
    fs.writeFileSync(
      path.join(packageRoot, "dist", "client.js"),
      '"use client";\nexport function Analytics() { return null; }\n',
    );
    fs.writeFileSync(
      layoutFile,
      'import { Analytics } from "analytics-react";\nexport default function Layout() { return <Analytics />; }\n',
    );

    expect(getClientModuleMetadata(layoutFile, root).shouldHydrate).toBe(true);
  });

  it("follows extensionless package directory re-exports to a client boundary", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-package-directory-"));
    tempDirs.push(root);

    const layoutFile = path.join(root, "src", "app", "layout.tsx");
    const packageRoot = path.join(root, "node_modules", "directory-client");
    fs.mkdirSync(path.join(packageRoot, "dist", "client"), { recursive: true });
    fs.mkdirSync(path.dirname(layoutFile), { recursive: true });
    fs.writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ name: "directory-client", exports: "./dist/index.js" }),
    );
    fs.writeFileSync(
      path.join(packageRoot, "dist", "index.js"),
      'export { DirectoryClient } from "./client";\n',
    );
    fs.writeFileSync(
      path.join(packageRoot, "dist", "client", "index.js"),
      '"use client";\nexport function DirectoryClient() { return null; }\n',
    );
    fs.writeFileSync(
      layoutFile,
      'import { DirectoryClient } from "directory-client";\nexport default function Layout() { return <DirectoryClient />; }\n',
    );

    expect(getClientModuleMetadata(layoutFile, root).shouldHydrate).toBe(true);
  });

  it("resolves package entries selected by the node export condition", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-package-node-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "page.tsx");
    const packageRoot = path.join(root, "node_modules", "node-conditioned-client");
    fs.mkdirSync(path.join(packageRoot, "dist"), { recursive: true });
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "node-conditioned-client",
        exports: { node: "./dist/node.js", default: "./dist/default.js" },
      }),
    );
    fs.writeFileSync(
      path.join(packageRoot, "dist", "node.js"),
      '"use client";\nexport function NodeClient() { return null; }\n',
    );
    fs.writeFileSync(path.join(packageRoot, "dist", "default.js"), "export {};\n");
    fs.writeFileSync(
      pageFile,
      'import { NodeClient } from "node-conditioned-client";\nexport default function Page() { return <NodeClient />; }\n',
    );

    expect(getClientModuleMetadata(pageFile, root).shouldHydrate).toBe(true);
  });

  it("prefers browser package exports even when node is declared first", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-package-browser-"));
    tempDirs.push(root);

    const layoutFile = path.join(root, "src", "app", "layout.tsx");
    const packageRoot = path.join(root, "node_modules", "conditional-client");
    fs.mkdirSync(path.join(packageRoot, "dist"), { recursive: true });
    fs.mkdirSync(path.dirname(layoutFile), { recursive: true });
    fs.writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "conditional-client",
        exports: {
          node: "./dist/node.js",
          browser: "./dist/browser.js",
        },
      }),
    );
    fs.writeFileSync(path.join(packageRoot, "dist", "node.js"), "export {};\n");
    fs.writeFileSync(
      path.join(packageRoot, "dist", "browser.js"),
      '"use client";\nexport function BrowserClient() { return null; }\n',
    );
    fs.writeFileSync(
      layoutFile,
      'import { BrowserClient } from "conditional-client";\nexport default function Layout() { return <BrowserClient />; }\n',
    );

    expect(getClientModuleMetadata(layoutFile, root).shouldHydrate).toBe(true);
  });

  it("ignores type-only and non-code package import examples", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-package-types-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "page.tsx");
    const packageRoot = path.join(root, "node_modules", "client-types");
    fs.mkdirSync(packageRoot, { recursive: true });
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ name: "client-types", exports: "./index.js" }),
    );
    fs.writeFileSync(
      path.join(packageRoot, "index.js"),
      '"use client";\nexport function ClientWidget() { return null; }\n',
    );
    fs.writeFileSync(
      pageFile,
      [
        'import type { ClientWidget } from "client-types";',
        'import { type ClientWidget as NamedClientWidget, } from "client-types";',
        'export type { ClientWidget as ExportedWidget } from "client-types";',
        '// import { ClientWidget } from "client-types";',
        "const quoted = 'import { ClientWidget } from \"client-types\";';",
        'const example = `import { ClientWidget } from "client-types";`;',
        'const pattern = /import { ClientWidget } from "client-types"/;',
        'function Example() { return <p>import { ClientWidget } from "client-types"</p>; }',
        "export default function Page() { return quoted + example + String(pattern) + String(Example); }",
      ].join("\n"),
    );

    expect(getClientModuleMetadata(pageFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: false,
      islandStrategy: null,
    });
  });

  it("keeps an async server page server-only when it imports a client component", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-async-import-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
    const clientFile = path.join(root, "src", "app", "demo", "star-button.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(clientFile, '"use client";\nexport function StarButton() { return null; }\n');
    fs.writeFileSync(
      pageFile,
      'import { StarButton } from "./star-button";\nexport default async function Page() { const data = await fetch("/api/repo"); return <StarButton data={data} />; }\n',
    );

    expect(getClientModuleMetadata(pageFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: false,
      islandStrategy: null,
      suppressedAsyncHydration: true,
    });
  });

  it("suppresses an explicit hydrate export on async server pages", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-async-hydrate-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(
      pageFile,
      "export const hydrate = true;\nexport default async function Page() { return null; }\n",
    );

    expect(getClientModuleMetadata(pageFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: false,
      islandStrategy: null,
      suppressedAsyncHydration: true,
    });
  });

  it("hydrates the client components of an async server component a page renders as islands", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-async-section-"));
    tempDirs.push(root);

    const appDir = path.join(root, "src", "app");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, "star-button.tsx"),
      '"use client";\nexport function StarButton() { return null; }\n',
    );
    fs.writeFileSync(
      path.join(appDir, "repo-section.tsx"),
      'import { StarButton } from "./star-button";\nexport default async function RepoSection() { return <StarButton />; }\n',
    );
    // Neither page is async itself: the async component it renders cannot run in a client root.
    const page = path.join(appDir, "page.tsx");
    fs.writeFileSync(
      page,
      'import RepoSection from "./repo-section";\nexport default function Page() { return <main><RepoSection /></main>; }\n',
    );

    expect(getClientModuleMetadata(page, root)).toMatchObject({
      shouldHydrate: false,
      suppressedAsyncHydration: true,
    });
    const plan = getClientModuleHydrationPlan(page, root, "off", { asyncOwnerIslands: true });
    expect(plan.asyncOwnerIslands).toBe(true);
    expect(plan.isolatedBoundaries.map((boundary) => boundary.modulePath)).toEqual([
      path.join(appDir, "star-button.tsx"),
    ]);
  });

  it("keeps a page that needs the request on the server, with islands for its client components", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-request-read-"));
    tempDirs.push(root);
    const appDir = path.join(root, "src", "app");
    fs.mkdirSync(appDir, { recursive: true });
    const button = path.join(appDir, "star-button.tsx");
    fs.writeFileSync(
      button,
      '"use client";\nexport function StarButton() { return <button>Star</button>; }\n',
    );
    fs.writeFileSync(
      path.join(appDir, "session.ts"),
      'import { cookies as read } from "@farm.js/core/headers";\nexport const session = () => read().get("session");\n',
    );
    const planPage = (imports: string, layout = false) => {
      const page = path.join(appDir, "page.tsx");
      fs.writeFileSync(
        page,
        `${imports}\nimport { StarButton } from "./star-button";\nexport default function Page() { return <StarButton />; }\n`,
      );
      return getClientModuleHydrationPlan(page, root, "off", { asyncOwnerIslands: true, layout });
    };

    for (const imports of [
      'import { getCurrentRequest } from "@farm.js/core";',
      'import { getTheme } from "@farm.js/core/theme/server";',
      'import { getMiddlewareContext } from "@farm.js/core/middleware";',
      'import { session } from "./session";',
      'import { unwrapMiddleware } from "@farm.js/core";',
      'import * as farm from "@farm.js/core";\nconst session = () => farm.cookies().get("session");',
      'export { getTheme } from "@farm.js/core/theme/server";',
    ]) {
      const plan = planPage(imports);
      expect(plan, imports).toMatchObject({ shouldHydrate: false, asyncOwnerIslands: true });
      expect(plan.isolatedBoundaries.map((boundary) => boundary.modulePath)).toEqual([button]);
      expect(planPage(imports, true), imports).toMatchObject({ runsOnServer: true });
    }
    // The browser has its own version of these, or no code of them at all.
    for (const imports of [
      'import { Link, notFound } from "@farm.js/core";',
      'import { getLocale } from "@farm.js/core/i18n/server";',
      'import type { cookies } from "@farm.js/core";',
      'import { type cookies, Link } from "@farm.js/core";',
      'import * as farm from "@farm.js/core";\nconst Home = () => <farm.Link href="/">Home</farm.Link>;',
    ]) {
      expect(planPage(imports), imports).toMatchObject({ shouldHydrate: true });
    }
  });

  it("renders an async page through the server tree when an island defers its hydration", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-async-deferred-"));
    tempDirs.push(root);
    const appDir = path.join(root, "src", "app");
    fs.mkdirSync(appDir, { recursive: true });
    // Both read the layout's provider; one waits until it is visible.
    fs.writeFileSync(
      path.join(appDir, "badge.tsx"),
      '"use client";\nimport { usePlatform } from "./platform";\nexport function Badge() { return <span>{usePlatform()}</span>; }\n',
    );
    fs.writeFileSync(
      path.join(appDir, "chart.tsx"),
      '"use client";\nimport { usePlatform } from "./platform";\nexport const island = "visible";\nexport function Chart() { return <figure>{usePlatform()}</figure>; }\n',
    );
    const page = path.join(appDir, "page.tsx");
    fs.writeFileSync(
      page,
      'import { Badge } from "./badge";\nimport { Chart } from "./chart";\nexport default async function Page() { return <><Badge /><Chart /></>; }\n',
    );

    const plan = getClientModuleHydrationPlan(page, root, "off", { asyncOwnerIslands: true });
    expect(plan.isolatedBoundaries.map((boundary) => boundary.islandStrategy)).toEqual([
      "load",
      "visible",
    ]);
    // As roots of their own, both hydrated outside the layout's provider and threw.
    expect(usesFarmServerTree(plan)).toBe(true);
  });

  it("keeps an async page's client boundaries that receive React elements", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-async-elements-"));
    tempDirs.push(root);

    const appDir = path.join(root, "src", "app");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, "shell.tsx"),
      '"use client";\nexport function Shell(props) { return props.children; }\n',
    );
    const asyncPage = path.join(appDir, "page.tsx");
    fs.writeFileSync(
      asyncPage,
      'import { Shell } from "./shell";\nexport default async function Page() { return <Shell toc={<nav />}><article /></Shell>; }\n',
    );

    // Below a hydrating layout the server tree carries the elements; elsewhere the boundary keeps
    // its server HTML at runtime. Either way the analysis keeps the island.
    const plan = getClientModuleHydrationPlan(asyncPage, root, "off", { asyncOwnerIslands: true });
    expect(plan.fallbackReason).toBeUndefined();
    expect(plan.isolatedBoundaries.map((boundary) => boundary.modulePath)).toEqual([
      path.join(appDir, "shell.tsx"),
    ]);
    expect(usesFarmServerTree(plan)).toBe(true);

    // A synchronous page keeps rejecting them: it hydrates as a whole instead.
    const syncPage = path.join(appDir, "sync", "page.tsx");
    fs.mkdirSync(path.dirname(syncPage), { recursive: true });
    fs.writeFileSync(
      syncPage,
      'import { Shell } from "../shell";\nexport default function Page() { return <Shell toc={<nav />}><article /></Shell>; }\n',
    );
    expect(getClientModuleHydrationPlan(syncPage, root, "enabled").fallbackReason).toMatch(
      /receives React elements/,
    );
  });

  it("analyzes a page that re-exports another module's default as that module", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-reexport-"));
    tempDirs.push(root);

    const siteDir = path.join(root, "src", "site");
    const appDir = path.join(root, "src", "app");
    fs.mkdirSync(siteDir, { recursive: true });
    fs.mkdirSync(path.join(appDir, "sync"), { recursive: true });
    fs.writeFileSync(
      path.join(siteDir, "star-button.tsx"),
      '"use client";\nexport function StarButton() { return null; }\n',
    );
    fs.writeFileSync(
      path.join(siteDir, "home.tsx"),
      'import { StarButton } from "./star-button";\nexport default async function Home() { return <StarButton />; }\n',
    );
    fs.writeFileSync(
      path.join(siteDir, "sync.tsx"),
      'import { StarButton } from "./star-button";\nexport default function Sync() { return <StarButton />; }\n',
    );
    const asyncPage = path.join(appDir, "page.tsx");
    fs.writeFileSync(asyncPage, '"use ssg; 3600";\nexport { default } from "../site/home";\n');
    const syncPage = path.join(appDir, "sync", "page.tsx");
    fs.writeFileSync(syncPage, 'export { default } from "../../site/sync";\n');

    expect(getClientModuleMetadata(asyncPage, root)).toMatchObject({
      shouldHydrate: false,
      suppressedAsyncHydration: true,
    });
    const plan = getClientModuleHydrationPlan(asyncPage, root, "off", { asyncOwnerIslands: true });
    expect(plan).toMatchObject({ asyncOwnerIslands: true, hasIsolatedClientBoundaries: true });
    expect(plan.isolatedBoundaries.map((boundary) => boundary.modulePath)).toEqual([
      path.join(siteDir, "star-button.tsx"),
    ]);
    // Under a hydrating layout, the re-exported async page renders through the server tree.
    expect(usesFarmServerTree(plan)).toBe(true);

    expect(getClientModuleMetadata(syncPage, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: true,
      islandStrategy: "load",
    });
  });

  describe("Markdown pages", () => {
    function markdownProject(componentsSource: string) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-markdown-"));
      tempDirs.push(root);
      fs.mkdirSync(path.join(root, "src", "components"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "src", "components", "copy-button.tsx"),
        '"use client";\nexport function CopyButton({ text }) { return <button>{text}</button>; }\n',
      );
      const componentsFile = path.join(root, "src", "markdown-components.tsx");
      fs.writeFileSync(componentsFile, componentsSource);
      return { root, componentsFile };
    }

    it("hydrates the client components the MDX components module imports, in every mode", () => {
      const { root, componentsFile } = markdownProject(
        'import { CopyButton } from "./components/copy-button";\nexport const components = { CopyButton };\n',
      );
      for (const mode of ["off", "enabled"] as const) {
        expect(
          getMarkdownPageHydrationPlan(componentsFile, root, mode, { asyncOwnerIslands: true }),
        ).toMatchObject({
          shouldHydrate: false,
          hasIsolatedClientBoundaries: true,
          asyncOwnerIslands: true,
          isolatedBoundaries: [
            { modulePath: path.join(root, "src", "components", "copy-button.tsx") },
          ],
        });
      }
    });

    it("hydrates them when a component of the module passes JSX to one", () => {
      const { root, componentsFile } = markdownProject(
        'import { CopyButton } from "./components/copy-button";\nexport const components = { Note: ({ children }) => <CopyButton icon={<b>!</b>}>{children}</CopyButton> };\n',
      );
      for (const packageReferences of [false, true]) {
        const plan = getMarkdownPageHydrationPlan(componentsFile, root, "off", {
          asyncOwnerIslands: true,
          packageReferences,
        });
        expect(plan.fallbackReason).toBeUndefined();
        expect(plan.hasIsolatedClientBoundaries).toBe(true);
      }
    });

    it("inspects the MDX components module once and gives every page its own plan", () => {
      const { root, componentsFile } = markdownProject(
        'import { CopyButton } from "./components/copy-button";\nexport const components = { CopyButton };\n',
      );
      const planPage = createMarkdownPageHydrationPlanner(componentsFile, root, "enabled", {
        asyncOwnerIslands: true,
      });
      const first = planPage();
      // Later pages reuse the first inspection instead of walking the module graph again.
      fs.rmSync(componentsFile);
      const second = planPage();
      expect(second).toEqual(first);
      expect(second.hasIsolatedClientBoundaries).toBe(true);

      // The route budget rewrites one page's plan in place; the others must keep theirs.
      first.hasIsolatedClientBoundaries = false;
      first.isolatedBoundaries = [];
      expect(planPage().isolatedBoundaries).toHaveLength(1);
      expect(second.isolatedBoundaries).toHaveLength(1);
    });

    it("plans Markdown pages from one inspection in the build and route manager", () => {
      for (const file of [
        ["nitro", "universal-build.ts"],
        ["routing", "route-manager.ts"],
      ]) {
        const source = fs.readFileSync(path.join(process.cwd(), "src", ...file), "utf-8");
        expect(source).toContain("createMarkdownPageHydrationPlanner(");
        expect(source).not.toContain("getMarkdownPageHydrationPlan(");
      }
    });

    it("keeps local islands and renders package client components as static HTML", () => {
      const { root, componentsFile } = markdownProject(
        'import { Icon } from "icon-kit";\nimport { CopyButton } from "./components/copy-button";\nexport const components = { Icon, CopyButton };\n',
      );
      const packageRoot = path.join(root, "node_modules", "icon-kit");
      fs.mkdirSync(packageRoot, { recursive: true });
      fs.writeFileSync(
        path.join(packageRoot, "package.json"),
        JSON.stringify({ name: "icon-kit", exports: "./index.js" }),
      );
      fs.writeFileSync(
        path.join(packageRoot, "index.js"),
        '"use client";\nexport function Icon() { return null; }\n',
      );

      const plan = getMarkdownPageHydrationPlan(componentsFile, root, "off", {
        asyncOwnerIslands: true,
      });
      expect(plan).toMatchObject({
        hasIsolatedClientBoundaries: true,
        staticPackageBoundaries: ["icon-kit"],
      });
      expect(plan.fallbackReason).toBeUndefined();
      // A page that can fall back to route-wide hydration still rejects the package.
      const page = path.join(root, "src", "page.tsx");
      fs.writeFileSync(
        page,
        'import { Icon } from "icon-kit";\nimport { CopyButton } from "./components/copy-button";\nexport default function Page() { return <><Icon /><CopyButton text="x" /></>; }\n',
      );
      expect(
        getClientModuleHydrationPlan(page, root, "enabled", { asyncOwnerIslands: true })
          .fallbackReason,
      ).toBe("package client boundary icon-kit cannot yet be isolated");
    });

    it("renders package client components through their client references in islands mode", () => {
      const { root, componentsFile } = markdownProject(
        'import { Icon } from "icon-kit";\nimport { CopyButton } from "./components/copy-button";\nexport const components = { Icon, CopyButton };\n',
      );
      const packageRoot = path.join(root, "node_modules", "icon-kit");
      fs.mkdirSync(packageRoot, { recursive: true });
      fs.writeFileSync(
        path.join(packageRoot, "package.json"),
        JSON.stringify({ name: "icon-kit", exports: "./index.js" }),
      );
      fs.writeFileSync(
        path.join(packageRoot, "index.js"),
        '"use client";\nexport function Icon() { return null; }\n',
      );

      const plan = getMarkdownPageHydrationPlan(componentsFile, root, "off", {
        asyncOwnerIslands: true,
        packageReferences: true,
      });
      expect(plan.fallbackReason).toBeUndefined();
      expect(plan.staticPackageBoundaries).toBeUndefined();
      expect(plan.isolatedBoundaries.map((boundary) => boundary.modulePath).sort()).toEqual(
        [
          path.join(root, ".farm", "client-references", "icon-kit", "Icon.tsx"),
          path.join(root, "src", "components", "copy-button.tsx"),
        ].sort(),
      );
    });

    it("keeps an async page's islands beside package client components it renders statically", () => {
      const { root } = markdownProject("export const components = {};\n");
      const packageRoot = path.join(root, "node_modules", "icon-kit");
      fs.mkdirSync(packageRoot, { recursive: true });
      fs.writeFileSync(
        path.join(packageRoot, "package.json"),
        JSON.stringify({ name: "icon-kit", exports: "./index.js" }),
      );
      fs.writeFileSync(
        path.join(packageRoot, "index.js"),
        '"use client";\nexport function Icon() { return null; }\n',
      );
      // An async page never hydrates as a whole, so rejecting the package would leave the copy
      // button static too.
      const asyncPage = path.join(root, "src", "report.tsx");
      fs.writeFileSync(
        asyncPage,
        'import { Icon } from "icon-kit";\nimport { CopyButton } from "./components/copy-button";\nexport default async function Report() { return <><Icon /><CopyButton text="x" /></>; }\n',
      );
      const plan = getClientModuleHydrationPlan(asyncPage, root, "off", {
        asyncOwnerIslands: true,
      });
      expect(plan).toMatchObject({
        shouldHydrate: false,
        hasIsolatedClientBoundaries: true,
        asyncOwnerIslands: true,
        staticPackageBoundaries: ["icon-kit"],
        isolatedBoundaries: [
          { modulePath: path.join(root, "src", "components", "copy-button.tsx") },
        ],
      });
      expect(plan.fallbackReason).toBeUndefined();
    });

    it("has no islands without a components module or without island support", () => {
      const { root, componentsFile } = markdownProject(
        'import { CopyButton } from "./components/copy-button";\nexport const components = { CopyButton };\n',
      );
      expect(
        getMarkdownPageHydrationPlan(undefined, root, "off", { asyncOwnerIslands: true })
          .hasIsolatedClientBoundaries,
      ).toBe(false);
      expect(
        getMarkdownPageHydrationPlan(componentsFile, root, "off", { asyncOwnerIslands: false })
          .hasIsolatedClientBoundaries,
      ).toBe(false);
    });
  });

  describe("async server owners", () => {
    function asyncPage(body: string, clientSource?: string) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-async-island-"));
      tempDirs.push(root);
      const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
      fs.mkdirSync(path.dirname(pageFile), { recursive: true });
      fs.writeFileSync(
        path.join(root, "src", "app", "demo", "star-button.tsx"),
        clientSource ??
          '"use client";\nexport function StarButton({ count }) { return <button>{count}</button>; }\n',
      );
      fs.writeFileSync(
        pageFile,
        `import { StarButton } from "./star-button";\nexport default async function Page() { const stars = await load(); return ${body}; }\n`,
      );
      return {
        root,
        pageFile,
        clientFile: path.join(root, "src", "app", "demo", "star-button.tsx"),
      };
    }

    const islands = { asyncOwnerIslands: true };

    it("hydrates the client components of an async page as islands without the experiment", () => {
      const { root, pageFile, clientFile } = asyncPage("<main><StarButton count={stars} /></main>");

      for (const mode of ["off", "analyze", "enabled"] as const) {
        const plan = getClientModuleHydrationPlan(pageFile, root, mode, islands);
        expect(plan).toMatchObject({
          shouldHydrate: false,
          hasIsolatedClientBoundaries: true,
          asyncOwnerIslands: true,
          isolatedBoundaries: [{ modulePath: clientFile, islandStrategy: "load" }],
        });
        expect(plan.suppressedAsyncHydration).toBeUndefined();
      }
    });

    it("keeps an async page server-only where islands are unavailable", () => {
      const { root, pageFile } = asyncPage("<StarButton count={stars} />");

      for (const options of [{}, getFarmClientHydrationPlanOptions({ name: "preact" }, false)]) {
        expect(getClientModuleHydrationPlan(pageFile, root, "off", options)).toMatchObject({
          suppressedAsyncHydration: true,
          hasIsolatedClientBoundaries: false,
        });
      }
      expect(getFarmClientHydrationPlanOptions(undefined, true)).toEqual({
        asyncOwnerIslands: false,
      });
      expect(getFarmClientHydrationPlanOptions({ name: "react" }, false)).toEqual({
        asyncOwnerIslands: true,
      });
    });

    it("does not apply the island cost guard, since there is no route-wide root to fall back to", () => {
      for (const body of [
        "<ul>{items.map((item) => <li key={item}><StarButton count={item} /></li>)}</ul>",
        "<div><StarButton count={1} /><StarButton count={2} /><StarButton count={3} /><StarButton count={4} /><StarButton count={5} /></div>",
      ]) {
        const { root, pageFile } = asyncPage(body);
        expect(getClientModuleHydrationPlan(pageFile, root, "off", islands)).toMatchObject({
          hasIsolatedClientBoundaries: true,
          asyncOwnerIslands: true,
        });
        // The same graph without async-owner islands still trips the guard.
        expect(getClientModuleHydrationPlan(pageFile, root, "enabled")).toMatchObject({
          hasIsolatedClientBoundaries: false,
          costGuardExceeded: true,
        });
      }
    });

    it("hydrates workspace client components outside the app root as islands", () => {
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-workspace-island-"));
      tempDirs.push(workspace);
      const root = path.join(workspace, "apps", "web");
      const shared = path.join(workspace, "packages", "ui", "src");
      const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
      fs.mkdirSync(path.dirname(pageFile), { recursive: true });
      fs.mkdirSync(shared, { recursive: true });
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { paths: { "@ui/*": ["../../packages/ui/src/*"] } } }),
      );
      const aliased = path.join(shared, "star-button.tsx");
      const relative = path.join(shared, "badge.tsx");
      fs.writeFileSync(
        aliased,
        '"use client";\nexport function StarButton({ count }) { return <button>{count}</button>; }\n',
      );
      fs.writeFileSync(
        relative,
        '"use client";\nexport function Badge({ label }) { return <button>{label}</button>; }\n',
      );
      fs.writeFileSync(
        pageFile,
        'import { StarButton } from "@ui/star-button";\nimport { Badge } from "../../../../../packages/ui/src/badge";\nexport default async function Page() { const stars = await load(); return <main><StarButton count={stars} /><Badge label="new" /></main>; }\n',
      );

      const plan = getClientModuleHydrationPlan(pageFile, root, "off", islands);
      expect(plan.fallbackReason).toBeUndefined();
      expect(plan).toMatchObject({ hasIsolatedClientBoundaries: true, asyncOwnerIslands: true });
      expect(plan.isolatedBoundaries.map((boundary) => boundary.modulePath).sort()).toEqual(
        [aliased, relative].sort(),
      );
    });

    it("keeps correctness fallbacks and reports why", () => {
      // Element children no longer reject an async page's islands: below a hydrating layout the
      // server tree carries them, and elsewhere that one boundary keeps its server HTML.
      const { root, pageFile } = asyncPage("<StarButton><p>server child</p></StarButton>");
      expect(getClientModuleHydrationPlan(pageFile, root, "off", islands)).toMatchObject({
        hasIsolatedClientBoundaries: true,
        asyncOwnerIslands: true,
      });

      const reexport = asyncPage(
        "<StarButton count={stars} />",
        '"use client";\nexport * from "./star-button-implementation";\n',
      );
      expect(
        getClientModuleHydrationPlan(reexport.pageFile, reexport.root, "off", islands),
      ).toMatchObject({ suppressedAsyncHydration: true, hasIsolatedClientBoundaries: false });
    });

    it("keeps an async page's islands when a parent layout hydrates the whole route", () => {
      const { root, pageFile } = asyncPage("<StarButton count={stars} />");
      const page = getClientModuleHydrationPlan(pageFile, root, "off", islands);
      const layout = { ...page, shouldHydrate: true, hasIsolatedClientBoundaries: false };
      delete layout.asyncOwnerIslands;

      enforceFarmIsolatedHydrationRouteBudget(
        [{ pattern: "/", depth: 0, metadata: layout }],
        [{ pattern: "/demo", depth: 1, metadata: page }],
        () => true,
      );

      // The layout keeps the page as server HTML and the client starts its islands there.
      expect(page).toMatchObject({ hasIsolatedClientBoundaries: true, asyncOwnerIslands: true });
      expect(page.isolatedBoundaries.length).toBeGreaterThan(0);
      expect(page.suppressedAsyncHydration).toBeUndefined();
    });

    it("renders a nested server layout from its tree below a layout that hydrates as one root", () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-tree-layout-"));
      tempDirs.push(root);
      const appDir = path.join(root, "src", "app");
      fs.mkdirSync(path.join(appDir, "(catalog)"), { recursive: true });
      fs.writeFileSync(
        path.join(appDir, "shell.tsx"),
        '"use client";\nexport function Shell({ nav, children }) { return <div>{nav}{children}</div>; }\n',
      );
      fs.writeFileSync(
        path.join(appDir, "star-button.tsx"),
        '"use client";\nexport function StarButton({ count }) { return <button>{count}</button>; }\n',
      );
      fs.writeFileSync(
        path.join(appDir, "layout.tsx"),
        'import { Shell } from "./shell";\nexport default function RootLayout({ children }) { return <Shell nav={<nav />}>{children}</Shell>; }\n',
      );
      fs.writeFileSync(
        path.join(appDir, "(catalog)", "layout.tsx"),
        'import { StarButton } from "../star-button";\nexport default function CatalogLayout({ children }) { return <section><StarButton count={1} />{children}</section>; }\n',
      );
      const options = { asyncOwnerIslands: true, serverTreeLayouts: true };
      const plan = (file: string) =>
        getClientModuleHydrationPlan(path.join(appDir, file), root, "enabled", options);
      const owners = () => [
        { pattern: "/", depth: 0, metadata: plan("layout.tsx") },
        { pattern: "/(catalog)", depth: 1, metadata: plan("(catalog)/layout.tsx") },
      ];

      const islands = owners();
      expect(islands[0]!.metadata).toMatchObject({ shouldHydrate: true, serverTreeLayout: true });
      expect(islands[1]!.metadata.hasIsolatedClientBoundaries).toBe(true);
      const applies = vi.fn(() => true);
      const clientLayout = { pattern: "/account", depth: 1, metadata: plan("shell.tsx") };
      enforceFarmIsolatedHydrationRouteBudget([...islands, clientLayout], [], applies, {
        serverOwners: true,
      });
      // Only the layout with isolated boundaries needs an ancestor check.
      expect(applies.mock.calls).toEqual([["/", "/(catalog)"]]);
      expect(clientLayout.metadata.shouldHydrate).toBe(true);
      // The root's React root rebuilds the nested layout, so the client entry never imports it.
      expect(islands[1]!.metadata).toMatchObject({
        shouldHydrate: true,
        serverTreeLayout: true,
        hasIsolatedClientBoundaries: false,
      });
      expect(
        islands[1]!.metadata.isolatedBoundaries.map((boundary) => boundary.modulePath),
      ).toEqual([path.join(appDir, "star-button.tsx")]);
      expect(
        getFarmServerTreeLayoutPatterns(
          islands.map(({ pattern, metadata }) => ({ pattern, ...metadata })),
        ),
      ).toEqual(new Set(["/", "/(catalog)"]));

      // Without server owners the nested layout still joins the root route-wide.
      const routeWide = owners();
      enforceFarmIsolatedHydrationRouteBudget(routeWide, [], () => true);
      expect(routeWide[1]!.metadata).toMatchObject({
        shouldHydrate: true,
        hasIsolatedClientBoundaries: false,
        isolatedBoundaries: [],
      });
      expect(routeWide[1]!.metadata.serverTreeLayout).toBeUndefined();
    });

    it("renders a nested async server layout from its tree below a layout that hydrates as one root", () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-async-tree-layout-"));
      tempDirs.push(root);
      const appDir = path.join(root, "src", "app");
      fs.mkdirSync(path.join(appDir, "(catalog)", "[section]"), { recursive: true });
      fs.writeFileSync(
        path.join(appDir, "shell.tsx"),
        '"use client";\nexport function Shell({ nav, children }) { return <div>{nav}{children}</div>; }\n',
      );
      fs.writeFileSync(
        path.join(appDir, "star-button.tsx"),
        '"use client";\nexport function StarButton({ count }) { return <button>{count}</button>; }\n',
      );
      fs.writeFileSync(
        path.join(appDir, "filter-menu.tsx"),
        '"use client";\nexport function FilterMenu({ label }) { return <button>{label}</button>; }\n',
      );
      fs.writeFileSync(
        path.join(appDir, "layout.tsx"),
        'import { Shell } from "./shell";\nexport default function RootLayout({ children }) { return <Shell nav={<nav />}>{children}</Shell>; }\n',
      );
      fs.writeFileSync(
        path.join(appDir, "(catalog)", "layout.tsx"),
        'import { StarButton } from "../star-button";\nexport default async function CatalogLayout({ children }) { const count = await Promise.resolve(1); return <section><StarButton count={count} />{children}</section>; }\n',
      );
      fs.writeFileSync(
        path.join(appDir, "(catalog)", "[section]", "layout.tsx"),
        'import { FilterMenu } from "../../filter-menu";\nasync function SectionLayout({ children }) { const label = await Promise.resolve("Filters"); return <div><FilterMenu label={label} />{children}</div>; }\nexport default SectionLayout;\n',
      );
      const options = { asyncOwnerIslands: true, serverTreeLayouts: true };
      const plan = (file: string) =>
        getClientModuleHydrationPlan(path.join(appDir, file), root, "enabled", options);
      const layouts = [
        { pattern: "/", depth: 0, metadata: plan("layout.tsx") },
        { pattern: "/(catalog)", depth: 1, metadata: plan("(catalog)/layout.tsx") },
        {
          pattern: "/(catalog)/[section]",
          depth: 2,
          metadata: plan("(catalog)/[section]/layout.tsx"),
        },
      ];
      expect(layouts[1]!.metadata).toMatchObject({ asyncOwnerIslands: true, shouldHydrate: false });

      enforceFarmIsolatedHydrationRouteBudget(layouts, [], () => true, { serverOwners: true });

      // The root's tree awaits an async layout, so its client components hydrate there too.
      for (const [index, boundary] of [
        [1, "star-button.tsx"],
        [2, "filter-menu.tsx"],
      ] as const) {
        const metadata = layouts[index]!.metadata;
        expect(metadata).toMatchObject({
          shouldHydrate: true,
          islandStrategy: "load",
          serverTreeLayout: true,
          hasIsolatedClientBoundaries: false,
        });
        expect(metadata.suppressedAsyncHydration).toBeUndefined();
        expect(metadata.asyncOwnerIslands).toBeUndefined();
        expect(metadata.isolatedBoundaries.map((entry) => entry.modulePath)).toEqual([
          path.join(appDir, boundary),
        ]);
      }
      expect(
        getFarmServerTreeLayoutPatterns(
          layouts.map(({ pattern, metadata }) => ({ pattern, ...metadata })),
        ),
      ).toEqual(new Set(["/", "/(catalog)", "/(catalog)/[section]"]));
    });

    it("suppresses an overflowing async layout before keeping a route island", () => {
      const { root, pageFile } = asyncPage(
        "<div><StarButton count={1} /><StarButton count={2} /><StarButton count={3} /><StarButton count={4} /><StarButton count={5} /></div>",
      );
      const asyncLayout = getClientModuleHydrationPlan(pageFile, root, "enabled", islands);
      const route = {
        ...asyncLayout,
        legacyShouldHydrate: true,
        legacyIslandStrategy: "load" as const,
        estimatedIsolatedRootCount: 1,
        isolatedBoundaries: asyncLayout.isolatedBoundaries.slice(0, 1),
      };
      delete route.asyncOwnerIslands;
      delete route.suppressedAsyncHydration;

      enforceFarmIsolatedHydrationRouteBudget(
        [{ pattern: "/", depth: 0, metadata: asyncLayout }],
        [{ pattern: "/demo", depth: 1, metadata: route }],
        () => true,
      );

      expect(asyncLayout).toMatchObject({
        shouldHydrate: false,
        hasIsolatedClientBoundaries: false,
        isolatedBoundaries: [],
        suppressedAsyncHydration: true,
        fallbackReason:
          "the matched route /demo can create 6 isolated roots, above the measured limit of 4",
      });
      expect(asyncLayout.asyncOwnerIslands).toBeUndefined();
      expect(route).toMatchObject({
        shouldHydrate: false,
        hasIsolatedClientBoundaries: true,
      });
    });

    it("rechecks the full owner chain after an async layout fallback", () => {
      const makeOwner = (estimatedIsolatedRootCount: number) => {
        const { root, pageFile } = asyncPage("<StarButton count={1} />");
        return {
          ...getClientModuleHydrationPlan(pageFile, root, "enabled", islands),
          estimatedIsolatedRootCount,
        };
      };
      const rootLayout = makeOwner(2);
      const middleLayout = makeOwner(3);
      const leafLayout = makeOwner(2);
      const route = makeOwner(1);

      enforceFarmIsolatedHydrationRouteBudget(
        [
          { pattern: "/", depth: 0, metadata: rootLayout },
          { pattern: "/demo", depth: 1, metadata: middleLayout },
          { pattern: "/demo/leaf", depth: 2, metadata: leafLayout },
        ],
        [{ pattern: "/demo/leaf/page", depth: 3, metadata: route }],
        (layoutPattern, routePattern) =>
          layoutPattern === "/" ||
          routePattern === layoutPattern ||
          routePattern.startsWith(`${layoutPattern}/`),
      );

      expect(rootLayout.hasIsolatedClientBoundaries).toBe(true);
      expect(middleLayout).toMatchObject({
        hasIsolatedClientBoundaries: false,
        suppressedAsyncHydration: true,
      });
      expect(leafLayout.hasIsolatedClientBoundaries).toBe(true);
      expect(route).toMatchObject({
        hasIsolatedClientBoundaries: false,
        suppressedAsyncHydration: true,
      });
      expect(
        [rootLayout, middleLayout, leafLayout, route].reduce(
          (count, owner) =>
            count + (owner.hasIsolatedClientBoundaries ? owner.estimatedIsolatedRootCount : 0),
          0,
        ),
      ).toBe(4);
    });
  });

  it("describes suppressed async hydration with and without a concrete reason", () => {
    const generic = describeSuppressedAsyncHydration("/demo");
    expect(generic).toContain("with client-side hydration enabled");
    expect(generic).toContain('Move the interactive UI into an eligible "use client" boundary');
    expect(generic).not.toContain("imports client components");
    expect(generic).not.toContain("reason above");

    const explained = describeSuppressedAsyncHydration(
      "/demo",
      "the owner explicitly exports `hydrate = true`",
    );
    expect(explained).toContain("(the owner explicitly exports `hydrate = true`)");
    expect(explained).toContain("Fix the reason above");
  });

  it("still hydrates synchronous pages whose imports include client components", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-sync-import-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
    const clientFile = path.join(root, "src", "app", "demo", "widget.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(clientFile, '"use client";\nexport function Widget() { return null; }\n');
    fs.writeFileSync(
      pageFile,
      'import { Widget } from "./widget";\nasync function loadData() { return fetch("/api"); }\nexport default function Page() { return <Widget loader={loadData} />; }\n',
    );

    expect(getClientModuleMetadata(pageFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: true,
      islandStrategy: "load",
    });
  });

  it("reads a static island strategy from client modules", () => {
    expect(
      getIslandStrategyExport(
        '"use client";\nexport const island = "interaction";\nexport function Copy() {}',
      ),
    ).toBe("interaction");
    expect(
      getIslandStrategyExport(`
// export const island = chooseStrategy();
const example = 'export const island = "idle"';
export const island = "visible" as const // hydrate near the viewport
export function Chart() {}
`),
    ).toBe("visible");
    expect(() => getIslandStrategyExport("export const island = getStrategy();")).toThrow(
      /must be a static/,
    );
  });

  it("distinguishes an absent island declaration from a malformed first declaration", () => {
    expect(getIslandStrategyExport("export const islands = 1;")).toBeNull();
    expect(getIslandStrategyExport("export const")).toBeNull();
    expect(getIslandStrategyExport('export const island: Strategy = "idle" as const;')).toBe(
      "idle",
    );
    for (const source of [
      "export const island",
      "export const island: Strategy",
      'export const island = "visible" + suffix;',
      'export const island = choose(); export const island = "load";',
    ]) {
      expect(() => getIslandStrategyExport(source), source).toThrow(/must be a static/);
    }
  });

  it("ignores unrelated island exports in imported server modules", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-shared-island-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(
      path.join(path.dirname(pageFile), "shared.ts"),
      "export const island = getDomainIsland();\nexport const value = 1;\n",
    );
    fs.writeFileSync(
      path.join(path.dirname(pageFile), "button.tsx"),
      '"use client";\nexport const island = "interaction";\nexport function Button() {}\n',
    );
    fs.writeFileSync(
      pageFile,
      'import { value } from "./shared";\nimport { Button } from "./button";\nexport default function Page() { return <Button data-value={value} />; }\n',
    );

    expect(getClientModuleMetadata(pageFile, root).islandStrategy).toBe("interaction");
  });

  it("propagates an imported client boundary island strategy to its route", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-island-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
    const clientFile = path.join(root, "src", "app", "demo", "copy-button.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(
      clientFile,
      '"use client";\nexport const island = "interaction";\nexport function CopyButton() { return null; }\n',
    );
    fs.writeFileSync(
      pageFile,
      'import { CopyButton } from "./copy-button";\nexport default function Page() { return <CopyButton />; }\n',
    );

    expect(getClientModuleMetadata(pageFile, root)).toEqual({
      isClientComponent: false,
      shouldHydrate: true,
      islandStrategy: "interaction",
    });
  });

  it("falls back to eager hydration when imported island strategies disagree", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-islands-mixed-"));
    tempDirs.push(root);

    const pageFile = path.join(root, "src", "app", "demo", "page.tsx");
    fs.mkdirSync(path.dirname(pageFile), { recursive: true });
    fs.writeFileSync(
      path.join(path.dirname(pageFile), "copy.tsx"),
      '"use client";\nexport const island = "interaction";\nexport function Copy() { return null; }\n',
    );
    fs.writeFileSync(
      path.join(path.dirname(pageFile), "chart.tsx"),
      '"use client";\nexport const island = "visible";\nexport function Chart() { return null; }\n',
    );
    fs.writeFileSync(
      pageFile,
      'import { Copy } from "./copy";\nimport { Chart } from "./chart";\nexport default function Page() { return <><Copy /><Chart /></>; }\n',
    );

    expect(getClientModuleMetadata(pageFile, root).islandStrategy).toBe("load");
  });

  it("preserves request-scoped server props when building ordinary hydration props", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");

    expect(source).toMatch(
      /return \{\s+\.\.\.\(existingProps \|\| \{\}\),\s+params: parsedParams,/,
    );
  });

  it("reports a layout that fails to load, rather than dropping it quietly", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");

    // Skipping a layout makes the client tree differ from the server's, so React
    // discards the server rendered markup for that branch. A warning is too quiet
    // for something that deletes visible UI.
    expect(source).not.toContain("console.warn('[Farm.js] Could not load layout:");
    expect(source).toContain("[Farm.js] Layout failed to load and was skipped: ");
    expect(source).toContain("server rendered markup for this route");

    // The same applies to a loading boundary that cannot be loaded.
    expect(source).not.toContain("console.warn('[Farm.js] Could not load loading boundary");
    expect(source).toContain("[Farm.js] Loading boundary failed to load and was skipped: ");
  });

  it("imports modules by absolute URL in development, so Vite's ?import does not make a second copy", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");
    const start = source.indexOf("function farmModuleUrl(reference) {");
    const end = source.indexOf("\n}\n", start);
    expect(start).toBeGreaterThan(-1);
    // The helper as the generated client has it: evaluate the template literal's text.
    const emitted = new Function(`return \`${source.slice(start, end + 2)}\`;`)() as string;
    const farmModuleUrl = new Function("location", `${emitted}\nreturn farmModuleUrl;`)({
      origin: "http://localhost:3000",
    }) as (reference: unknown) => unknown;

    // A layout imports theme.tsx statically; the server tree loads it by reference. Both must
    // resolve to one module, or the page reads a different React context than the layout provides.
    expect(farmModuleUrl("/src/components/theme.tsx")).toBe(
      "http://localhost:3000/src/components/theme.tsx",
    );
    expect(farmModuleUrl("/node_modules/.vite/deps/x.js?v=1")).toBe(
      "http://localhost:3000/node_modules/.vite/deps/x.js?v=1",
    );
    expect(farmModuleUrl("/src/app/page.vue")).toBe("http://localhost:3000/src/app/page.vue");
    // Vite serves other files as JavaScript only with ?import, so they keep its rewrite.
    expect(farmModuleUrl("/src/app/docs/page.md")).toBe("/src/app/docs/page.md");
    expect(farmModuleUrl("//cdn.example.com/x.js")).toBe("//cdn.example.com/x.js");
    expect(farmModuleUrl("https://cdn.example.com/x.js")).toBe("https://cdn.example.com/x.js");
    expect(source).not.toMatch(
      /import\(\/\* @vite-ignore \*\/ (?!farmModuleUrl\()[a-zA-Z.]+\)\.then|load: \(reference\) => import\(\/\* @vite-ignore \*\/ reference\)/,
    );
  });

  it("reports the failing loading module without masking the original error", async () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");
    const start = source.indexOf("async function buildClientHydrationElement(");
    const end = source.indexOf("\n\nasync function loadLayoutComponents", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const emittedFunction = source.slice(start, end);
    const testableFunction = emittedFunction.replace(
      "import(/* @vite-ignore */ farmModuleUrl(loadingModulePath))",
      "loadModule(loadingModulePath)",
    );
    expect(testableFunction).not.toBe(emittedFunction);

    const loadFailure = new Error("loading module failed");
    const React = {
      createElement(type: unknown, props: unknown, ...children: unknown[]) {
        return { type, props, children };
      },
      Suspense: Symbol("Suspense"),
    };
    const buildClientHydrationElement = new Function(
      "React",
      "loadModule",
      `return (${testableFunction});`,
    )(React, async () => {
      throw loadFailure;
    }) as (
      component: () => null,
      props: Record<string, unknown>,
      loadingModulePath: string,
    ) => Promise<{ type: unknown }>;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const Page = () => null;

    try {
      const element = await buildClientHydrationElement(Page, {}, "/src/app/loading.tsx");

      expect(element.type).toBe(Page);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          "Loading boundary failed to load and was skipped: /src/app/loading.tsx",
        ),
        loadFailure,
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("keeps the emitted diagnostics free of escapes the template literal would consume", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");
    const start = source.indexOf("Layout failed to load and was skipped");
    expect(start).toBeGreaterThan(-1);

    // A backslash-n inside the surrounding template literal becomes a real
    // newline in the emitted client runtime, which breaks the JS string literal.
    const message = source.slice(start, start + 400);
    expect(message.includes(String.fromCharCode(92) + "n")).toBe(false);
  });

  it("composes every applicable layout in the development hydration runtime", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");

    expect(source).toContain("const layoutComponentCache = new Map();");
    expect(source).toContain(
      "async function loadLayoutComponents(layouts = [], params = {}, source, rest)",
    );
    expect(source).toContain("for (const layout of layouts)");
    expect(source).toContain(
      "function wrapWithLoadedLayouts(element, loadedLayouts, params, errorPages, layoutSlots)",
    );
    expect(source).toContain("for (let index = loadedLayouts.length - 1; index >= 0; index--)");
    expect(source).toContain("const layouts = Array.isArray(window.__FARM_LAYOUTS__)");
    expect(source).toContain("? window.__FARM_LAYOUTS__");
    expect(source).toContain(": findLayouts(window.location.pathname);");
    expect(source).toContain("import { isFarmRouteActive } from '@farm.js/core/router'");
    expect(source).toContain(
      "if (urlPattern !== '/' && !isFarmRouteActive(urlPattern, pathname, { exact: false })) continue;",
    );
    expect(source).not.toContain("map(decodeRouteSegment).join('/')");
    expect(source).toContain("return urlSegment === routeSegment.segment ? {} : null;");
    expect(source).toMatch(
      /tryHydrateImportedPage\(\s+pageContainer,[\s\S]*?layouts,[\s\S]*?layoutShouldHydrate,/,
    );
    expect(source).not.toContain("layouts.find((layout) => layout.pattern === '/')");
    expect(source).not.toContain("'/src/app/layout.tsx'");
    expect(source).not.toContain("Could not preload layout:");
  });

  it("imports hydrating layouts before the page so their CSS keeps its server order", () => {
    // Vite injects a module's CSS when the module runs. Importing the page first put a root
    // layout's global stylesheet after the page's, so global rules overrode page rules of
    // equal specificity in development only.
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");
    const start = source.indexOf("async function tryHydrateImportedPage(");
    const end = source.indexOf("\n}\n", start);
    expect(start).toBeGreaterThan(-1);
    const emittedFunction = source.slice(start, end);

    const layoutsLoaded = emittedFunction.indexOf(
      "await loadLayoutComponents(layouts, params, hydrationOptions.layoutSource, hydrationOptions.rest)",
    );
    const pageImported = emittedFunction.indexOf(
      "import(/* @vite-ignore */ farmModuleUrl(modulePath))",
    );
    expect(layoutsLoaded).toBeGreaterThan(-1);
    expect(pageImported).toBeGreaterThan(-1);
    expect(layoutsLoaded).toBeLessThan(pageImported);
    expect(emittedFunction.match(/loadLayoutComponents\(/g)).toHaveLength(1);
  });

  it("does not report hydration that a navigation cancelled as a failure", () => {
    // Client navigation aborts a route that is still hydrating. Reporting that abort sent it to
    // every client error hook, so the development overlay showed a 500 for a normal click.
    for (const file of [["vite.ts"], ["nitro", "universal-build.ts"]]) {
      const source = fs.readFileSync(path.join(process.cwd(), "src", ...file), "utf-8");
      expect(source).not.toContain("Route hydration was cancelled");
      const reports = source.match(/farmClientRuntime\.failHydration\([^)]*\)/g) ?? [];
      expect(reports).toEqual(["farmClientRuntime.failHydration(hydrationSession, error)"]);
    }
  });

  it("gives the hydrated page boundary every attribute the server renders on it", () => {
    // A missing attribute is a hydration mismatch React reports in development.
    const serverAttributes = [
      "id",
      "data-farm-segment",
      "data-farm-client",
      "data-farm-layout-client",
      "data-farm-island",
      "data-farm-island-strategy",
    ];
    for (const file of [
      path.join("src", "vite.ts"),
      path.join("src", "nitro", "universal-build.ts"),
    ]) {
      const source = fs.readFileSync(path.join(process.cwd(), file), "utf-8");
      const start = source.indexOf("function createLayoutPageBoundary(");
      const body = source.slice(start, source.indexOf("if (typeof serverHtml", start));
      expect(start, file).toBeGreaterThan(-1);
      for (const attribute of serverAttributes) {
        expect(body, `${file} ${attribute}`).toMatch(new RegExp(`['"]?${attribute}['"]?:`));
      }
    }
  });

  it("lets renderer-owned roots apply shared-layout route updates in development and production", () => {
    const sources = [
      fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8"),
      fs.readFileSync(path.join(process.cwd(), "src", "nitro", "universal-build.ts"), "utf-8"),
    ];

    for (const source of sources) {
      expect(source).toContain("function hydrateFarmRoute(container, route)");
      expect(source).toContain("function renderFarmRoute(root, route)");
      expect(source).toMatch(/typeof root\.renderRoute === ["']function["']/);
      expect(source).toContain("hydrateRoot(container, route.element, route)");
      expect(source).toMatch(/layouts(?:,|:\s*loadedLayouts)/);
      expect(source).toMatch(/page(?:,|:\s*pageElement)/);
      expect(source).toContain("params,");
      expect(source).toMatch(/wrap(?:,|:\s*wrapFarmClientRouteGraph)/);
    }

    expect(sources[0]).toContain("function wrapFarmClientRouteGraph(element)");
    expect(sources[0]).toContain("return wrapFarmIsolatedClientGraph(React, wrapped);");
  });

  it("propagates isolated layouts into production's synthetic docs routes", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf-8",
    );
    const docsRoutesStart = source.indexOf("if (syntheticDocsEntry)");
    const docsRoutesEnd = source.indexOf("\n\n    const clientRouteSlots", docsRoutesStart);
    expect(docsRoutesStart).toBeGreaterThan(-1);
    expect(docsRoutesEnd).toBeGreaterThan(docsRoutesStart);

    const docsRoutes = source.slice(docsRoutesStart, docsRoutesEnd);
    expect(docsRoutes).toContain("layout.shouldHydrate || layout.hasIsolatedClientBoundaries");
    expect(docsRoutes).toContain("hasIsolatedClientBoundaries: applicableClientLayouts.some(");
    expect(docsRoutes).toContain(".flatMap((layout) => layout.isolatedBoundaries)");
    const budgetStart = source.indexOf("\n    enforceFarmIsolatedHydrationRouteBudget(");
    const budgetEnd = source.indexOf("\n    );", budgetStart);
    expect(budgetStart).toBeGreaterThan(-1);
    expect(budgetEnd).toBeGreaterThan(budgetStart);
    expect(source.slice(budgetStart, budgetEnd)).toContain(
      "...syntheticDocsPatterns.map((pattern) => ({",
    );
  });

  it("scopes isolated root disposal and hydration to SPA navigation subtrees", () => {
    const developmentSource = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");
    const productionSource = fs.readFileSync(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf-8",
    );

    for (const source of [developmentSource, productionSource]) {
      const disposeTarget = source.indexOf("disposeFarmIsolatedClientBoundaries(currentTarget);");
      const replaceTarget = source.indexOf("currentTarget.replaceWith(nextTarget);");
      expect(disposeTarget).toBeGreaterThan(-1);
      expect(replaceTarget).toBeGreaterThan(disposeTarget);
      expect(source).toContain("isolatedHydrationScope");
      // Without a cancellation signal, as on the first load (below).
      expect(source).toContain(
        "await hydrateFarmIsolatedClientBoundaries(isolatedHydrationScope);",
      );
    }

    expect(productionSource).toContain("disposeFarmIsolatedClientBoundaries(document);");
    expect(developmentSource).toContain("if (hydrationController.signal.aborted) return;");
    expect(developmentSource).toContain("Boolean(rootContainer.querySelector('f-island[src]'))");
    const isolatedBootstrap = developmentSource.indexOf(
      "if (hasIsolatedClientBoundaries && !pageShouldHydrate && !layoutShouldHydrate)",
    );
    const missingModuleGuard = developmentSource.indexOf(
      "if (!modulePath && (pageShouldHydrate || !layoutShouldHydrate))",
      isolatedBootstrap,
    );
    expect(isolatedBootstrap).toBeGreaterThan(-1);
    expect(missingModuleGuard).toBeGreaterThan(isolatedBootstrap);
    // An islands-only page releases the pre-hydration hold once its islands are scheduled,
    // or clicks and submits outside every island stay held forever. It must not replay held
    // targets into server HTML that no client code owns.
    const isolatedBranch = developmentSource.slice(
      isolatedBootstrap,
      developmentSource.indexOf("if (!shouldHydrate)", isolatedBootstrap),
    );
    // React's islands hydrate as they stream into the document; other renderers' in #root.
    // The first pass takes no cancellation signal: a navigation disposes the islands it removes
    // with their DOM, and one in a layout it keeps still waits for its trigger.
    const isolatedHydrate = isolatedBranch.indexOf(
      'await hydrateFarmIsolatedClientBoundaries(${startsEarly ? "document" : "rootContainer"});',
    );
    const release = isolatedBranch.indexOf("markFarmHydrated();");
    expect(isolatedHydrate).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(isolatedHydrate);
    expect(isolatedBranch.indexOf("return;", release)).toBeGreaterThan(release);
    expect(isolatedBranch).not.toContain("replayPreHydrationClicks(");
    // Client plugins see an islands-only page hydrate, as they see any other page.
    const begin = isolatedBranch.indexOf("farmClientRuntime.beginHydration(");
    const complete = isolatedBranch.indexOf("farmClientRuntime.completeHydration(");
    expect(begin).toBeGreaterThan(-1);
    expect(begin).toBeLessThan(isolatedHydrate);
    expect(complete).toBeGreaterThan(isolatedHydrate);
    expect(productionSource).toContain("await hydrateFarmIsolatedClientBoundaries(document);");
  });

  it("uses a document swap when generated SPA navigation leaves the app root", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf-8",
    );

    expect(source).toContain("if (!this.swapContent(html))");
    expect(source).toContain("window.location.href = href;");
    expect(
      source.match(
        /if \(options\.replace \|\| options\.action === "replace"\) window\.location\.replace\(href\);/g,
      ),
    ).toHaveLength(4);
    expect(source).toContain("if (!newRoot || !currentRoot) return this.swapDocument(doc);");
    expect(source).toContain("swapDocument: function(doc)");
    expect(source).toContain("document.body.replaceChildren(...doc.body.childNodes);");
    // A swap moves the parsed nodes in: markup taken back out of them is parsed a second time.
    expect(source).not.toContain("innerHTML = newRoot.innerHTML");
    expect(
      source.match(/currentRoot\.replaceChildren\(\.\.\.newRoot\.childNodes\);/g),
    ).toHaveLength(2);
    expect(source).toContain("delete window.__farmDocsRuntime;");
    expect(source).toContain("script.replaceWith(createFarmNavigationScript(script));");
    expect(source).toContain('document.documentElement.dataset.farmDocsRuntime === "true"');
    expect(source).toContain("let swapped = await this.swapContent(");
    expect(source).toContain(
      "const targetUrl = new URL(targetPath || window.location.href, window.location.origin);",
    );
    expect(source).toContain("resetReactRoot();");
    expect(source.match(/reconcileFarmDocumentHead\(doc\);/g)).toHaveLength(2);
    expect(source).toContain(
      "renderRouteInterception(selectedSlot, registration, interceptFrom, doc)",
    );
    expect(source).toContain("reconcileFarmDocumentHead(nextDocument);");
    expect(source).not.toContain('const newMetas = doc.querySelectorAll("meta[name]")');
  });

  it("guards generated production HTML requests against stale deployments", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf-8",
    );

    expect(source).toContain("async function fetchFarmNavigationDocument(");
    // The request, and a click's request the boot script sent first, carry the deployment id.
    expect(source).toContain(
      "const requestHeaders = createFarmDeploymentRequestHeaders(deploymentId, headers);",
    );
    expect(source).toContain("takeFarmEarlyNavigation(url, requestHeaders, signal)");
    expect(source).toContain("headers: requestHeaders,");
    expect(source).toContain("isFarmDeploymentMismatchResponse(response, deploymentId)");
    expect(source).toContain(
      'window.dispatchEvent(new CustomEvent("farm:deployment-mismatch", { detail: error }))',
    );
    expect(source).toContain('if (error?.name === "FarmDeploymentMismatchError") return;');
    expect(source).toContain("this.fetchPage(pathname, false, false)");
    // Prefetch warms the bare navigation key with a plain request; the
    // intercept identity would both miss every real navigation and send the
    // shared-cache bypass header.
    expect(source).toContain("this.fetchPage(pathname, undefined, false, false)");
  });

  it("hands an islands dev navigation that redirects to page data, which follows it", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");
    const start = source.indexOf("async function fetchFarmNavigationDocument(");
    const body = source.slice(start, source.indexOf("\nasync function ", start + 1));
    expect(start).toBeGreaterThan(-1);
    // fetch's manual redirect hides the target; returning null routes the navigation through
    // page data, whose redirect signal keeps the document and the history entry.
    expect(body).toContain("redirect: 'manual'");
    const opaque = body.indexOf("if (response.type === 'opaqueredirect') return null;");
    expect(opaque).toBeGreaterThan(-1);
    expect(opaque).toBeLessThan(body.indexOf("throw new Error('Failed to fetch the page: '"));
    expect(body).toContain("if (!result) return null;");
  });

  it("refreshes hydratable production routes from uncached server HTML", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf-8",
    );

    expect(source.match(/refresh: function\(options = \{\}\)/g)).toHaveLength(2);
    expect(source).toMatch(
      /!options\.refresh && matched\?\.route\.navigation === "client-render" \? await loadFarmRoot\(\) : null;\s*if \(farmRoot && farmRoot\.farmTreeLayoutsReady\(/,
    );
    // A refresh renders the entry on screen as it was opened, a modal or a page, from uncached HTML.
    expect(source).toContain(
      "const restoredFrom = options.refresh ? this.currentHistoryState : options.popState;",
    );
    expect(source).toMatch(/this\.fetchPage\(\s*to,\s*interceptFrom,\s*options\.refresh === true,/);
    expect(source).toContain("fetchPage: async function(url, interceptFrom, fresh = false");
    expect(source).toContain("if (fresh) this.clearPrefetchedPath(url)");
    expect(source).toContain("options.refresh === true,");
  });

  it("keeps the generated production router compatible with client navigation hooks", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
      "utf-8",
    );

    expect(source).toContain("getNavigationState: function()");
    expect(source).toContain("subscribeNavigation: function(listener)");
    expect(source).toContain("addBlocker: function(blocker, shouldBlockUnload)");
    expect(source).toContain("registerScrollElement: function(key, element)");
    expect(source).toContain("stripFarmBasePath(pathname)");
    expect(source).toContain("writePageState: function(action, state, href)");
    expect(source).toContain("runViewTransition: async function(enabled, callback)");
    expect(source.match(/scrollToFarmHash\(url\.hash\)/g)).toHaveLength(3);
    expect(source.match(/scrollToFarmHash\([^()]*, true\)/g)).toHaveLength(2);
    expect(source).not.toContain("document.querySelector(url.hash)");
    expect(
      source.match(/isFarmExternalNavigationURL\(url, window\.location\.origin\)/g),
    ).toHaveLength(4);
    expect(source.match(/if \(isFarmDocsPath\(url\.pathname\)\) return;/g)).toHaveLength(2);
    expect(
      source.match(/const href = getFarmRoutedHref\(anchor\);\s+if \(!href\) return;/g),
    ).toHaveLength(2);
    expect(source).toContain("if (getFarmPrefetchHref(element, trigger))");
    expect(
      source.match(
        /import \{[^}]*\bgetFarmRoutedHref\b[^}]*\} from "@farm\.js\/core\/internal\/client-runtime"/g,
      ),
    ).toHaveLength(2);
    expect(source).toContain("this.viewportPrefetch ??= createFarmViewportPrefetch(");
    expect(source).toContain("this.viewportPrefetch.observe(element);");
    expect(source).toContain("this.viewportPrefetch?.unobserve(element);");
    expect(source).toContain("createHistoryState(");
    expect(source).toContain("revertBlockedPopState: function(from)");
    expect(source).toContain('if (action === "pop") this.revertBlockedPopState(from)');
    expect(source.match(/spaRouter\.initializeHistory\(\);/g)).toHaveLength(2);
    expect(source.match(/void spaRouter\.handlePopState\(event\);/g)).toHaveLength(2);
    expect(source).toContain("currentPath: window.location.pathname + window.location.search");
    expect(source).toContain(
      'if (!options.refresh && action !== "pop" && to === this.currentPath)',
    );
    expect(source).toContain("this.currentPath = to;");
    expect(source).toContain("scheduleFarmIslandHydration");
    expect(source).toContain("pendingPageHydrationController?.abort()");
    expect(source.match(/const navigation = this\.startNavigation/g)).toHaveLength(2);
    expect(source).toContain(
      "if (!this.isCurrentNavigation(navigation, clientNavigation)) return;",
    );
    expect(source).toContain("navigation.controller.signal");
    expect(source).toContain("navigation.clientNavigation = clientNavigation;");
    expect(source).toContain("farmClientRuntime.cancelNavigation(");
    expect(source).toContain(
      "swapContent: async function(html, targetPath, navigation, clientNavigation, scroll, stream)",
    );
    expect(source).toContain("if (!isNavigationCurrent()) return false;");
    expect(source).toContain("reactRootContainer !== container");
    expect(source).toContain('document.getElementById("__farm_page__") || currentRoot');
    expect(source).toContain("Navigation itself signals intent");
    expect(source).toContain("pageShouldHydrate:");
    expect(source).toContain("page.pageShouldHydrate");
    // Each hydrating page loads with a dynamic import, attached to its table entry.
    expect(source).toContain("load: load || null");
    expect(source).not.toContain("imports.push(`import Page${index}");
  });

  it("uses manifest fragments for dev navigation and leaves docs navigation isolated", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src", "vite.ts"), "utf-8");
    const routerSource = fs.readFileSync(
      path.join(process.cwd(), "src", "client", "spa-router.ts"),
      "utf-8",
    );

    expect(source).toContain("MANIFEST-DRIVEN HTML-FRAGMENT NAVIGATION");
    expect(source).toContain("pageData.fragment?.html");
    expect(source).toContain("replaceNavigationBoundary(");
    expect(source).toContain("activeLayoutKeys");
    expect(source).not.toContain("async function moduleLooksClient(");
    expect(source).toContain(
      "if (document.documentElement.dataset.farmDocsRuntime === 'true') return;",
    );
    expect(source).toContain(
      "async handlePopState(event) {\n    if (document.documentElement.dataset.farmDocsRuntime === 'true') return;",
    );
    expect(source).toContain("The scheduler owns queue draining and exactly-once click replay");
    expect(source).toContain("pendingPageHydrationController?.abort()");
    expect(routerSource).not.toContain("pageData.isClientComponent === false");
    expect(routerSource).toContain(
      'if (document.documentElement.dataset.farmDocsRuntime === "true") return;',
    );
  });

  it("fast-paths hasUseClientDirective without trimStart or full-file scanning on ordinary modules", () => {
    const ordinary = `import React from "react";\nexport default function Page() { return "use client"; }\n`;
    const trimSpy = vi.spyOn(String.prototype, "trimStart");
    const includesSpy = vi.spyOn(String.prototype, "includes");
    try {
      expect(hasUseClientDirective(ordinary)).toBe(false);
      expect(hasUseClientDirective(`\uFEFF  "use client";\nexport default function A() {}`)).toBe(
        true,
      );
      expect(hasUseClientDirective(`// leading comment\n'use client'\nexport const x = 1;`)).toBe(
        true,
      );
      expect(
        hasUseClientDirective(
          `/* multi\nline */\n"use strict";\n"use client";\nexport const x = 1;`,
        ),
      ).toBe(true);
      expect(hasUseClientDirective("/* unterminated comment")).toBe(false);
      expect(trimSpy).not.toHaveBeenCalled();
      expect(includesSpy).not.toHaveBeenCalled();
    } finally {
      trimSpy.mockRestore();
      includesSpy.mockRestore();
    }
  });

  it("preserves island strategy and async default detection across comments, escapes, and regexes", () => {
    const plain = `import { x } from "./x";\nexport default function Plain() { return "hello"; }\n`;
    expect(getIslandStrategyExport(plain)).toBeNull();
    expect(hasAsyncDefaultExport(plain)).toBe(false);

    const escaped = [
      "/* line 1",
      " * line 2 */",
      "const pattern = /[a/b]+/gi;",
      'const quote = "escaped \\" quote \\\\";',
      "// single-line comment",
      'export const island = "visible" as const;',
      "const Page = async () => null;",
      "export default Page;",
    ].join("\n");
    expect(getIslandStrategyExport(escaped)).toBe("visible");
    expect(hasAsyncDefaultExport(escaped)).toBe(true);

    expect(() =>
      getIslandStrategyExport(`/* header */\nexport const island = getStrategy();\n`),
    ).toThrow(/Farm island configuration must be a static/);
  });
});
