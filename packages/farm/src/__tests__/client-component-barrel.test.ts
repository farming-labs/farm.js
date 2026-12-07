// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getClientModuleHydrationPlan,
  getFarmClientRenderingBindings,
} from "../utils/client-component";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("package barrel client boundary inspection", () => {
  it("inspects only imported barrel targets so massive server icon barrels stay server-only and partial client barrels stay accurate", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-barrel-"));
    tempDirs.push(root);

    const pkgDir = path.join(root, "node_modules", "mixed-icons");
    fs.mkdirSync(path.join(pkgDir, "icons"), { recursive: true });
    fs.mkdirSync(path.join(root, "src", "app", "server-only"), { recursive: true });
    fs.mkdirSync(path.join(root, "src", "app", "client-widget"), { recursive: true });
    fs.mkdirSync(path.join(root, "src", "app", "namespace-import"), { recursive: true });

    fs.writeFileSync(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "mixed-icons", type: "module", exports: { ".": "./index.mjs" } }),
    );
    fs.writeFileSync(
      path.join(pkgDir, "icons", "server-icon.mjs"),
      'export default function ServerIcon() { return "svg"; }\n',
    );
    fs.writeFileSync(
      path.join(pkgDir, "icons", "client-widget.mjs"),
      '"use client";\nexport default function ClientWidget() { return "widget"; }\n',
    );
    fs.writeFileSync(
      path.join(pkgDir, "index.mjs"),
      [
        'export { default as ServerIcon } from "./icons/server-icon.mjs";',
        'export { default as ClientWidget } from "./icons/client-widget.mjs";',
      ].join("\n"),
    );

    const serverPage = path.join(root, "src", "app", "server-only", "page.tsx");
    const serverCode =
      'import { ServerIcon } from "mixed-icons";\nexport default function Page() { return <ServerIcon />; }\n';
    fs.writeFileSync(serverPage, serverCode);

    const clientPage = path.join(root, "src", "app", "client-widget", "page.tsx");
    const clientCode =
      'import { ClientWidget } from "mixed-icons";\nexport default function Page() { return <ClientWidget />; }\n';
    fs.writeFileSync(clientPage, clientCode);

    const namespacePage = path.join(root, "src", "app", "namespace-import", "page.tsx");
    const namespaceCode =
      'import * as Icons from "mixed-icons";\nexport default function Page() { return <Icons.ServerIcon />; }\n';
    fs.writeFileSync(namespacePage, namespaceCode);

    expect(getFarmClientRenderingBindings(serverCode, serverPage, root)).toEqual([]);
    expect(getFarmClientRenderingBindings(clientCode, clientPage, root)).toEqual(["ClientWidget"]);
    expect(getFarmClientRenderingBindings(namespaceCode, namespacePage, root)).toEqual(["Icons"]);

    expect(getClientModuleHydrationPlan(serverPage, root, "off").shouldHydrate).toBe(false);
    expect(getClientModuleHydrationPlan(clientPage, root, "off").shouldHydrate).toBe(true);
    expect(getClientModuleHydrationPlan(namespacePage, root, "off").shouldHydrate).toBe(true);
  });

  it("reads only the imported icon module from a multi-export pure barrel", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-barrel-reads-"));
    tempDirs.push(root);

    const pkgDir = path.join(root, "node_modules", "big-icons");
    fs.mkdirSync(path.join(pkgDir, "icons"), { recursive: true });
    fs.mkdirSync(path.join(root, "src", "app"), { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "big-icons", type: "module", main: "./index.mjs" }),
    );

    const exportsLines: string[] = [];
    for (let i = 0; i < 40; i++) {
      exportsLines.push(`export { default as Icon${i} } from "./icons/icon-${i}.mjs";`);
      // Unreferenced icon leaves do not even exist or would fail if needed; delete unused below?
      // Better: track readFileSync calls.
      fs.writeFileSync(
        path.join(pkgDir, "icons", `icon-${i}.mjs`),
        `export default function Icon${i}() { return null; }\n`,
      );
    }
    fs.writeFileSync(path.join(pkgDir, "index.mjs"), exportsLines.join("\n"));

    const pagePath = path.join(root, "src", "app", "page.tsx");
    fs.writeFileSync(
      pagePath,
      'import { Icon7 } from "big-icons";\nexport default function Page() { return <Icon7 />; }\n',
    );

    const originalReadFileSync = fs.readFileSync.bind(fs);
    const readPaths: string[] = [];
    const spy = (...args: Parameters<typeof fs.readFileSync>) => {
      readPaths.push(String(args[0]));
      return originalReadFileSync(...args);
    };
    fs.readFileSync = spy as typeof fs.readFileSync;
    try {
      const plan = getClientModuleHydrationPlan(pagePath, root, "off");
      expect(plan.shouldHydrate).toBe(false);
    } finally {
      fs.readFileSync = originalReadFileSync;
    }

    const iconReads = readPaths.filter((entry) =>
      entry.includes(`${path.sep}icons${path.sep}icon-`),
    );
    expect(iconReads).toHaveLength(1);
    expect(iconReads[0]).toContain("icon-7.mjs");
  });
  it("finds a client component a barrel file re-exports when an earlier import reached it for other exports", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-barrel-revisit-"));
    tempDirs.push(root);
    const pkgDir = path.join(root, "node_modules", "ui");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "ui", type: "module", exports: { ".": "./index.mjs" } }),
    );
    // index re-exports A through mid.mjs and B directly, both from leaf.mjs.
    fs.writeFileSync(
      path.join(pkgDir, "index.mjs"),
      'export { A } from "./mid.mjs";\nexport { B } from "./leaf.mjs";\n',
    );
    fs.writeFileSync(path.join(pkgDir, "mid.mjs"), 'export { A } from "./leaf.mjs";\n');
    fs.writeFileSync(
      path.join(pkgDir, "leaf.mjs"),
      'export { A } from "./a.mjs";\nexport { B } from "./b.mjs";\n',
    );
    fs.writeFileSync(path.join(pkgDir, "a.mjs"), "export function A() { return null; }\n");
    fs.writeFileSync(
      path.join(pkgDir, "b.mjs"),
      '"use client";\nexport function B() { return null; }\n',
    );
    fs.mkdirSync(path.join(root, "src", "app"), { recursive: true });

    for (const names of ["A, B", "B, A"]) {
      const pagePath = path.join(root, "src", "app", `page-${names.replace(", ", "")}.tsx`);
      const code = `import { ${names} } from "ui";\nexport default function Page() { return <><A /><B /></>; }\n`;
      fs.writeFileSync(pagePath, code);
      expect(getFarmClientRenderingBindings(code, pagePath, root), names).toEqual(
        names.split(", "),
      );
      expect(getClientModuleHydrationPlan(pagePath, root, "off").shouldHydrate, names).toBe(true);
    }
  });

  it("follows the exports a module re-exports from a package it also imports from", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-barrel-reexport-"));
    tempDirs.push(root);
    const pkgDir = path.join(root, "node_modules", "ui");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "ui", type: "module", exports: { ".": "./index.mjs" } }),
    );
    fs.writeFileSync(
      path.join(pkgDir, "index.mjs"),
      'export { cn } from "./cn.mjs";\nexport { Button } from "./button.mjs";\n',
    );
    fs.writeFileSync(path.join(pkgDir, "cn.mjs"), "export function cn() { return ''; }\n");
    fs.writeFileSync(
      path.join(pkgDir, "button.mjs"),
      '"use client";\nexport function Button() { return null; }\n',
    );
    fs.mkdirSync(path.join(root, "src", "components"), { recursive: true });
    fs.mkdirSync(path.join(root, "src", "app"), { recursive: true });
    const components = path.join(root, "src", "components", "index.ts");
    const componentsCode =
      'import { cn } from "ui";\nexport const klass = cn();\nexport { Button } from "ui";\n';
    fs.writeFileSync(components, componentsCode);
    const pagePath = path.join(root, "src", "app", "page.tsx");
    const pageCode =
      'import { Button } from "../components/index";\nexport default function Page() { return <Button />; }\n';
    fs.writeFileSync(pagePath, pageCode);

    expect(getFarmClientRenderingBindings(pageCode, pagePath, root)).toEqual(["Button"]);
    expect(getClientModuleHydrationPlan(pagePath, root, "off").shouldHydrate).toBe(true);
    expect(getClientModuleHydrationPlan(components, root, "off").shouldHydrate).toBe(true);

    // `export * from "ui"` re-exports every name, Button included.
    const starred = path.join(root, "src", "components", "all.ts");
    fs.writeFileSync(
      starred,
      'import { cn } from "ui";\nexport const klass = cn();\nexport * from "ui";\n',
    );
    expect(getClientModuleHydrationPlan(starred, root, "off").shouldHydrate).toBe(true);
  });
});
