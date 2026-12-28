import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureFarmInternalClientReference } from "../islands-package-references";
import {
  findFarmClientOnlyImport,
  findFarmPackageManifest,
  invalidateFarmClientOnlyScan,
  findFarmReactServerClientModules,
  isFarmClientExport,
  resolveFarmReactServerExport,
  rewriteFarmReactServerClientModuleImports,
  rewriteFarmReactServerImports,
} from "../islands-react-server-exports";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-react-server-")));
  roots.push(root);
  for (const [file, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), contents);
  }
  return root;
}

// A package written for React Server Components: a server build under `react-server` that renders
// a server component, keeps a server-only helper, and re-exports a "use client" provider.
const kit = {
  "node_modules/rsc-kit/package.json": JSON.stringify({
    name: "rsc-kit",
    exports: {
      ".": { types: "./index.d.ts", "react-server": "./server.js", default: "./client.js" },
      "./same": { "react-server": "./same.js", default: "./same.js" },
      "./parts/*": { "react-server": "./server-parts/*.js", default: "./parts/*.js" },
    },
  }),
  "node_modules/rsc-kit/server.js":
    'export { Quote } from "./quote.js";\nexport * from "./provider-index.js";\nexport function greeting() { return "hi"; }\n',
  "node_modules/rsc-kit/quote.js": "export async function Quote() { return null; }\n",
  "node_modules/rsc-kit/provider-index.js": 'export { KitProvider } from "./provider.js";\n',
  "node_modules/rsc-kit/provider.js":
    '"use client";\nexport function KitProvider({ children }) { return children; }\n',
  "node_modules/rsc-kit/client.js": '"use client";\nexport function Quote() { return null; }\n',
  "node_modules/rsc-kit/same.js": "export const same = 1;\n",
  "node_modules/rsc-kit/server-parts/card.js": "export const Card = 1;\n",
  "node_modules/rsc-kit/parts/card.js": "export const Card = 2;\n",
  "node_modules/react/package.json": JSON.stringify({
    name: "react",
    exports: { ".": { "react-server": "./react.react-server.js", default: "./index.js" } },
  }),
  "node_modules/react/react.react-server.js": "",
  "node_modules/react/index.js": "",
  "node_modules/@farm.js/core/package.json": JSON.stringify({
    name: "@farm.js/core",
    exports: { "./client": { "react-server": "./client.rsc.js", default: "./client.js" } },
  }),
  "node_modules/@farm.js/core/client.rsc.js": "",
  "node_modules/@farm.js/core/client.js": "",
  "src/page.tsx": "",
};

describe("react-server builds in islands mode", () => {
  it("resolve a server module's import to the package's react-server build when it differs", () => {
    const root = project(kit);
    const page = path.join(root, "src/page.tsx");
    expect(resolveFarmReactServerExport(page, "rsc-kit")).toBe(
      path.join(root, "node_modules/rsc-kit/server.js"),
    );
    expect(resolveFarmReactServerExport(page, "rsc-kit/parts/card")).toBe(
      path.join(root, "node_modules/rsc-kit/server-parts/card.js"),
    );
    // One build for both, React itself, and a package that is not installed stay as they are.
    expect(resolveFarmReactServerExport(page, "rsc-kit/same")).toBeNull();
    expect(resolveFarmReactServerExport(page, "react")).toBeNull();
    // Farm's own packages: their react-server builds are for Farm's RSC engine.
    expect(resolveFarmReactServerExport(page, "@farm.js/core/client")).toBeNull();
    expect(resolveFarmReactServerExport(page, "missing-kit")).toBeNull();
  });

  it("give a server module client-only's react-server build, which rejects it as RSC does", () => {
    // The contract example depends on the real package.
    const page = path.resolve(__dirname, "../../../../examples/server-components/src/app/page.tsx");
    const file = resolveFarmReactServerExport(page, "client-only");
    expect(file && path.basename(file)).toBe("error.js");
    expect(fs.readFileSync(file!, "utf8")).toContain("cannot be imported from a Server Component");
  });

  it("trace a name through re-exports to a use client module", () => {
    const root = project(kit);
    const server = path.join(root, "node_modules/rsc-kit/server.js");
    expect(isFarmClientExport(server, "KitProvider")).toBe(true);
    expect(isFarmClientExport(server, "Quote")).toBe(false);
    expect(isFarmClientExport(server, "greeting")).toBe(false);
  });

  it("trace a name past a star export of a use client module that does not export it", () => {
    const root = project({
      "node_modules/star-kit/index.js":
        'export * from "./client.js";\nexport * from "./server.js";\n',
      "node_modules/star-kit/client.js": '"use client";\nexport function Widget() {}\n',
      "node_modules/star-kit/server.js": "export function Card() {}\n",
      "node_modules/star-kit/cjs.js": '"use client";\nexports.Old = 1;\n',
    });
    const entry = path.join(root, "node_modules/star-kit/index.js");
    expect(isFarmClientExport(entry, "Widget")).toBe(true);
    expect(isFarmClientExport(entry, "Card")).toBe(false);
    expect(isFarmClientExport(entry, "Missing")).toBe(false);
    expect(isFarmClientExport(path.join(root, "node_modules/star-kit/cjs.js"), "Old")).toBe(true);
  });

  it("trace names through a re-export barrel without building the barrel's program", () => {
    const icons = Array.from({ length: 40 }, (_, index) => `Icon${index}`);
    const files: Record<string, string> = {
      "node_modules/icon-kit/index.mjs": [
        ...icons.map(
          (name, index) =>
            `export { default as ${name}, default as ${name}Icon } from "./icons/icon-${index}.mjs";`,
        ),
        'import { Helper as LocalHelper } from "./helper.mjs";',
        "export { LocalHelper as Helper };",
        'export * as all from "./icons/icon-0.mjs";',
        "export const version = 1;",
        'export * from "./extra.mjs";',
      ].join("\n"),
      "node_modules/icon-kit/helper.mjs": "export function Helper() {}\n",
      "node_modules/icon-kit/extra.mjs": '"use client";\nexport function Extra() {}\n',
    };
    icons.forEach((name, index) => {
      files[`node_modules/icon-kit/icons/icon-${index}.mjs`] =
        index % 2 === 0
          ? `"use client";\nexport default function ${name}() {}\n`
          : `export default function ${name}() {}\n`;
    });
    const root = project(files);
    const barrel = path.join(root, "node_modules/icon-kit/index.mjs");
    const parse = JSON.parse;
    const parsedSources: string[] = [];
    const spy = vi.spyOn(JSON, "parse").mockImplementation(function (text, reviver) {
      if (typeof text === "string" && text.includes("./icons/icon-1.mjs")) parsedSources.push(text);
      return parse(text, reviver);
    });
    try {
      expect(isFarmClientExport(barrel, "Icon0")).toBe(true);
      expect(isFarmClientExport(barrel, "Icon1Icon")).toBe(false);
      expect(isFarmClientExport(barrel, "Extra")).toBe(true);
      expect(isFarmClientExport(barrel, "Missing")).toBe(false);
      expect(parsedSources).toEqual([]);
      // Names the barrel exports in other ways are read from its program, as before.
      expect(isFarmClientExport(barrel, "Helper")).toBe(false);
      expect(isFarmClientExport(barrel, "version")).toBe(false);
      expect(isFarmClientExport(barrel, "all")).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("find the use client modules a react-server build renders for the names imported", () => {
    const root = project({
      "node_modules/card-kit/package.json": JSON.stringify({
        name: "card-kit",
        exports: { ".": { "react-server": "./server.js", default: "./client.js" } },
      }),
      "node_modules/card-kit/server.js":
        'export * from "./hooks.js";\nexport * from "./card.js";\nexport * from "./other.js";\n',
      "node_modules/card-kit/client.js": '"use client";\nexport function Card() {}\n',
      "node_modules/card-kit/hooks.js": '"use client";\nexport function useTheme() {}\n',
      "node_modules/card-kit/card.js":
        'import { Copy } from "./copy.js";\nimport { Media } from "./parts.js";\nexport function Card() { return [Copy, Media]; }\n',
      "node_modules/card-kit/parts.js": 'export { Media } from "./media.js";\n',
      "node_modules/card-kit/copy.js": '"use client";\nexport function Copy() {}\n',
      "node_modules/card-kit/media.js": '"use client";\nexport function Media() {}\n',
      "node_modules/card-kit/other.js":
        'import { Extra } from "./extra.js";\nexport function Other() { return Extra; }\n',
      "node_modules/card-kit/extra.js": '"use client";\nexport function Extra() {}\n',
      "src/page.tsx": 'import { Card } from "card-kit";\nexport default () => <Card />;\n',
    });
    const page = path.join(root, "src/page.tsx");
    const kitDir = path.join(root, "node_modules/card-kit");
    expect(isFarmClientExport(path.join(kitDir, "server.js"), "Card")).toBe(false);
    expect(
      findFarmReactServerClientModules(fs.readFileSync(page, "utf8"), page, "card-kit"),
    ).toEqual([path.join(kitDir, "copy.js"), path.join(kitDir, "media.js")]);
    expect(findFarmReactServerClientModules("", page, "react")).toBeNull();

    const reference = ensureFarmInternalClientReference(root, path.join(kitDir, "copy.js"))!;
    expect(reference.startsWith(path.join(root, ".farm", "client-references", "card-kit"))).toBe(
      true,
    );
    const source = fs.readFileSync(reference, "utf8");
    expect(source).toContain('"use client";');
    expect(source).toContain(
      `import { Copy as __farm_reference_0__ } from ${JSON.stringify(path.join(kitDir, "copy.js"))};`,
    );
    expect(source).toContain("export { __farm_reference_0__ as Copy };");

    const card = path.join(kitDir, "card.js");
    const rewritten = rewriteFarmReactServerClientModuleImports({
      code: fs.readFileSync(card, "utf8"),
      file: card,
      reference: (file) => (file.endsWith("copy.js") ? "/refs/copy.tsx" : null),
    });
    expect(rewritten).toContain('import { Copy } from "/refs/copy.tsx";');
    expect(rewritten).toContain('import { Media } from "./parts.js";');
    const barrel = path.join(kitDir, "parts.js");
    expect(
      rewriteFarmReactServerClientModuleImports({
        code: fs.readFileSync(barrel, "utf8"),
        file: barrel,
        reference: () => "/refs/media.tsx",
      }),
    ).toContain('export { Media } from "/refs/media.tsx";');
    const server = path.join(kitDir, "server.js");
    expect(
      rewriteFarmReactServerClientModuleImports({
        code: fs.readFileSync(server, "utf8"),
        file: server,
        reference: () => "/refs/hooks.tsx",
      }),
    ).toBeNull();
  });

  it("point server names at the react-server build and client names at their references", () => {
    const root = project(kit);
    const page = path.join(root, "src/page.tsx");
    const server = JSON.stringify(path.join(root, "node_modules/rsc-kit/server.js"));
    const serverFiles: string[] = [];
    const output = rewriteFarmReactServerImports({
      code: [
        'import "rsc-kit";',
        'import { Quote, KitProvider as Provider, greeting } from "rsc-kit";',
        'import * as Kit from "rsc-kit";',
        'import { useState } from "react";',
        "export default () => <Provider><Quote /><Kit.Quote />{greeting()}</Provider>;",
      ].join("\n"),
      file: page,
      reference: (specifier, name) => `/refs/${specifier}/${name}.tsx`,
      onServerFile: (file) => serverFiles.push(file),
    })!;
    expect(output).toContain(`import ${server};`);
    expect(output).toContain(`import { Quote as Quote } from ${server};`);
    expect(output).toContain(
      'import { KitProvider as Provider } from "/refs/rsc-kit/KitProvider.tsx";',
    );
    expect(output).toContain(`import { greeting as greeting } from ${server};`);
    expect(output).toMatch(/const Kit = Object\.freeze\(\{ Quote: __farm_react_server_0__ \}\);/);
    expect(output).toContain('import { useState } from "react";');
    expect(new Set(serverFiles)).toEqual(
      new Set([path.join(root, "node_modules/rsc-kit/server.js")]),
    );
  });

  it("list the dependency subpaths a package's own files import, for pre-bundling", () => {
    const root = project({
      "node_modules/kit/package.json": JSON.stringify({
        name: "kit",
        dependencies: { "use-sync-external-store": "1", dequal: "2" },
        peerDependencies: { react: "19" },
      }),
      "node_modules/kit/dist/index.mjs":
        'import { useSyncExternalStore } from "use-sync-external-store/shim";\nimport React from "react";\nimport "./local.mjs";\nexport const lazy = () => import("dequal/lite");\n',
      "node_modules/kit/node_modules/nested/index.js": 'import "use-sync-external-store/other";\n',
      "src/page.tsx": "",
    });
    expect(findFarmPackageManifest(path.join(root, "src/page.tsx"), "kit/sub")).toEqual({
      name: "kit",
      dependencies: ["dequal/lite", "use-sync-external-store/shim"],
    });
  });

  it("leave a module without such packages alone", () => {
    const root = project(kit);
    expect(
      rewriteFarmReactServerImports({
        code: 'import { useState } from "react";\nimport { same } from "rsc-kit/same";\n',
        file: path.join(root, "src/page.tsx"),
        reference: () => "",
      }),
    ).toBeNull();
  });

  describe("a package that reaches client-only", () => {
    const packages = {
      // Shaped like React Aria Components: the entry imports client-only without "use client".
      "node_modules/entry-kit/package.json": '{"name":"entry-kit","exports":"./index.js"}',
      "node_modules/entry-kit/index.js": 'import "client-only";\nexport const Button = 1;\n',
      "node_modules/deep-kit/package.json": '{"name":"deep-kit","exports":"./index.js"}',
      "node_modules/deep-kit/index.js": 'export { a } from "./a.js";\n',
      "node_modules/deep-kit/a.js": 'import "entry-kit";\nexport const a = 1;\n',
      "node_modules/boundary-kit/package.json": '{"name":"boundary-kit","exports":"./index.js"}',
      "node_modules/boundary-kit/index.js": 'export { b } from "./b.js";\n',
      "node_modules/boundary-kit/b.js":
        '"use client";\nimport "client-only";\nexport const b = 1;\n',
      // The build server components get has no client-only; only the browser's does.
      "node_modules/split-kit/package.json": JSON.stringify({
        name: "split-kit",
        exports: { ".": { "react-server": "./server.js", default: "./client.js" } },
      }),
      "node_modules/split-kit/server.js": "export const s = 1;\n",
      "node_modules/split-kit/client.js": 'import "client-only";\nexport const s = 1;\n',
      "node_modules/browser-kit/package.json": JSON.stringify({
        name: "browser-kit",
        exports: { ".": { browser: "./browser.js", default: "./node.js" } },
      }),
      "node_modules/browser-kit/browser.js": 'import "client-only";\nexport const n = 1;\n',
      "node_modules/browser-kit/node.js": "export const n = 1;\n",
    };

    it("names the import and the files between it and client-only", () => {
      const root = project(packages);
      const page = path.join(root, "src/page.tsx");
      expect(findFarmClientOnlyImport('import { Button } from "entry-kit";\n', page)).toEqual({
        specifier: "entry-kit",
        chain: [path.join(root, "node_modules/entry-kit/index.js")],
      });
      expect(findFarmClientOnlyImport('import { a } from "deep-kit";\n', page)).toEqual({
        specifier: "deep-kit",
        chain: [
          path.join(root, "node_modules/deep-kit/index.js"),
          path.join(root, "node_modules/deep-kit/a.js"),
          path.join(root, "node_modules/entry-kit/index.js"),
        ],
      });
    });

    it("ignores use client boundaries, the builds server code skips and type imports", () => {
      const root = project(packages);
      const page = path.join(root, "src/page.tsx");
      for (const code of [
        'import { b } from "boundary-kit";\n',
        'import { s } from "split-kit";\n',
        'import { n } from "browser-kit";\n',
        'import type { Button } from "entry-kit";\n',
      ]) {
        expect(findFarmClientOnlyImport(code, page)).toBeNull();
      }
    });

    it("follows every statement that loads a module, in source order", () => {
      const root = project({
        ...packages,
        // Each reaches entry-kit through a different statement form.
        "node_modules/hidden-kit/package.json": '{"name":"hidden-kit","exports":"./index.js"}',
        "node_modules/hidden-kit/index.js":
          'import { a } from "./a.js";\nexport { a };\nexport {} from "./empty.js";\n',
        "node_modules/hidden-kit/a.js": "export const a = 1;\n",
        "node_modules/hidden-kit/empty.js": 'export * from "entry-kit";\n',
        "node_modules/typed-kit/package.json": '{"name":"typed-kit","exports":"./index.ts"}',
        "node_modules/typed-kit/index.ts":
          'import type { Button } from "entry-kit";\nexport type * from "entry-kit";\nexport { type a } from "./a.ts";\n',
        "node_modules/typed-kit/a.ts":
          'import { type Button } from "entry-kit";\nexport type a = 1;\n',
        "node_modules/prologue-kit/package.json": '{"name":"prologue-kit","exports":"./index.js"}',
        "node_modules/prologue-kit/index.js":
          '// not "use client": a comment\n"use strict";\nimport "entry-kit";\n',
        "node_modules/directive-kit/package.json":
          '{"name":"directive-kit","exports":"./index.js"}',
        "node_modules/directive-kit/index.js":
          '"use strict";\n/* note */ \'use client\';\nimport "entry-kit";\n',
      });
      const page = path.join(root, "src/page.tsx");
      const kitFile = (file: string) => path.join(root, "node_modules", file);
      expect(findFarmClientOnlyImport('import "hidden-kit";\n', page)).toEqual({
        specifier: "hidden-kit",
        chain: [
          kitFile("hidden-kit/index.js"),
          kitFile("hidden-kit/empty.js"),
          kitFile("entry-kit/index.js"),
        ],
      });
      // `import { type a }` still loads the module; `import type` and `export type` do not.
      expect(findFarmClientOnlyImport('export * from "typed-kit";\n', page)).toEqual({
        specifier: "typed-kit",
        chain: [
          kitFile("typed-kit/index.ts"),
          kitFile("typed-kit/a.ts"),
          kitFile("entry-kit/index.js"),
        ],
      });
      expect(findFarmClientOnlyImport('import "prologue-kit";\n', page)).toEqual({
        specifier: "prologue-kit",
        chain: [kitFile("prologue-kit/index.js"), kitFile("entry-kit/index.js")],
      });
      expect(findFarmClientOnlyImport('import "directive-kit";\n', page)).toBeNull();
      // The first statement that reaches it names it, whatever its form.
      expect(
        findFarmClientOnlyImport(
          'import { b } from "boundary-kit";\nexport { Button } from "entry-kit";\nimport "deep-kit";\n',
          page,
        ),
      ).toEqual({ specifier: "entry-kit", chain: [kitFile("entry-kit/index.js")] });
      expect(
        findFarmClientOnlyImport('import { Button as B } from "entry-kit";\nexport { B };\n', page),
      ).toEqual({ specifier: "entry-kit", chain: [kitFile("entry-kit/index.js")] });
      expect(findFarmClientOnlyImport('export {} from "entry-kit";\n', page)).toEqual({
        specifier: "entry-kit",
        chain: [kitFile("entry-kit/index.js")],
      });
      // A module that does not parse is not checked, as before.
      expect(findFarmClientOnlyImport('import { from "entry-kit";\n', page)).toBeNull();
    });

    it("finds a package again after an earlier import walked part of it clean", () => {
      const root = project(packages);
      const page = path.join(root, "src/page.tsx");
      expect(findFarmClientOnlyImport('import { b } from "boundary-kit";\n', page)).toBeNull();
      expect(findFarmClientOnlyImport('import { a } from "deep-kit";\n', page)).not.toBeNull();
    });

    describe("after a file changes", () => {
      const clean = {
        "node_modules/clean-kit/package.json": '{"name":"clean-kit","exports":"./index.js"}',
        "node_modules/clean-kit/index.js": 'export { a } from "./a.js";\n',
        "node_modules/clean-kit/a.js": "export const a = 1;\n",
      };

      // How many times a check reads `file` again (a walked file is read once per walk).
      function readsDuring(file: string, check: () => unknown): number {
        const stat = vi.spyOn(fs, "statSync");
        try {
          check();
          return stat.mock.calls.filter(([target]) => String(target) === file).length;
        } finally {
          stat.mockRestore();
        }
      }

      it("keeps the walked files when the change cannot alter what they reach", () => {
        const root = project({
          ...clean,
          "src/page.tsx": "export default function Page() {}\n",
          "src/styles.css": "body {}\n",
          ".farm/client-references/x.tsx": '"use client";\n',
        });
        const leaf = path.join(root, "node_modules/clean-kit/a.js");
        const check = () =>
          findFarmClientOnlyImport(
            'import { a } from "clean-kit";\n',
            path.join(root, "src/page.tsx"),
          );
        expect(check()).toBeNull();
        expect(readsDuring(leaf, check)).toBe(0);

        // A page, a stylesheet and Farm's generated output are not files a walk reads.
        for (const file of ["src/page.tsx", "src/styles.css", ".farm/client-references/x.tsx"]) {
          invalidateFarmClientOnlyScan(path.join(root, file), "update");
        }
        expect(readsDuring(leaf, check)).toBe(0);

        for (const [file, event] of [
          ["node_modules/clean-kit/a.js", "update"],
          ["node_modules/clean-kit/package.json", "update"],
          ["src/new.tsx", "create"],
          ["src/old.tsx", "delete"],
        ] as const) {
          invalidateFarmClientOnlyScan(path.join(root, file), event);
          expect(readsDuring(leaf, check), `${event} ${file}`).toBeGreaterThan(0);
        }
        invalidateFarmClientOnlyScan();
        expect(readsDuring(leaf, check)).toBeGreaterThan(0);
      });

      it("finds client-only once a walked file imports it", () => {
        const root = project(clean);
        const page = path.join(root, "src/page.tsx");
        const leaf = path.join(root, "node_modules/clean-kit/a.js");
        expect(findFarmClientOnlyImport('import { a } from "clean-kit";\n', page)).toBeNull();

        fs.writeFileSync(leaf, 'import "client-only";\nexport const a = 1;\n');
        invalidateFarmClientOnlyScan(leaf, "update");
        expect(findFarmClientOnlyImport('import { a } from "clean-kit";\n', page)).toEqual({
          specifier: "clean-kit",
          chain: [path.join(root, "node_modules/clean-kit/index.js"), leaf],
        });
      });

      it("knows a linked workspace package's file by either path", () => {
        const root = project({
          "packages/ui/package.json": '{"name":"ui","exports":"./index.js"}',
          "packages/ui/index.js": 'export { a } from "./a.js";\n',
          "packages/ui/a.js": "export const a = 1;\n",
        });
        fs.mkdirSync(path.join(root, "app/node_modules"), { recursive: true });
        // Linked the way pnpm links a workspace package.
        fs.symlinkSync(
          path.join(root, "packages/ui"),
          path.join(root, "app/node_modules/ui"),
          "junction",
        );
        const leaf = path.join(root, "packages/ui/a.js");
        const check = () =>
          findFarmClientOnlyImport('import { a } from "ui";\n', path.join(root, "app/page.tsx"));
        expect(check()).toBeNull();

        for (const file of [leaf, path.join(root, "app/node_modules/ui/a.js")]) {
          expect(readsDuring(leaf, check)).toBe(0);
          invalidateFarmClientOnlyScan(file, "update");
          expect(readsDuring(leaf, check), file).toBeGreaterThan(0);
        }
      });

      it("skips node_modules lookups for @/ path aliases and caches unresolved bare specifiers", () => {
        const root = project({
          "src/page.tsx": "export default function Page() {}\n",
        });
        const page = path.join(root, "src/page.tsx");
        invalidateFarmClientOnlyScan();
        const exists = vi.spyOn(fs, "existsSync");
        try {
          expect(
            findFarmClientOnlyImport('import { Card } from "@/components/Card";\n', page),
          ).toBeNull();
          expect(
            exists.mock.calls.some(([target]) => String(target).includes("node_modules")),
          ).toBe(false);

          exists.mockClear();
          expect(findFarmClientOnlyImport('import { util } from "~/lib/util";\n', page)).toBeNull();
          const firstProbeCount = exists.mock.calls.length;
          expect(firstProbeCount).toBeGreaterThan(0);

          exists.mockClear();
          expect(findFarmClientOnlyImport('import { util } from "~/lib/util";\n', page)).toBeNull();
          expect(exists.mock.calls.length).toBe(0);

          invalidateFarmClientOnlyScan();
          expect(findFarmClientOnlyImport('import { util } from "~/lib/util";\n', page)).toBeNull();
          expect(exists.mock.calls.length).toBeGreaterThan(0);
        } finally {
          exists.mockRestore();
        }
      });
    });
  });
});
