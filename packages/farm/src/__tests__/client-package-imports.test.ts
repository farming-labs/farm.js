import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectFarmClientPackageImports,
  collectFarmServerBundledPackageInfo,
  collectFarmServerBundledPackages,
  resolveFarmClientOptimizeDeps,
} from "../utils/client-component";
import { FarmSourceSnapshotStore } from "../utils/source-snapshot";
import { farmServerOnlyEntriesPlugin } from "../vite";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "farm-client-packages-")));
  roots.push(root);
  for (const [file, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), contents);
  }
  return root;
}

describe("packages the browser loads once a page renders", () => {
  it("are a client module's packages and the client packages server modules import", () => {
    const root = project({
      "node_modules/theme-kit/package.json": '{"name":"theme-kit","main":"index.js"}',
      "node_modules/theme-kit/index.js": '"use client";\nexport function ThemeProvider() {}\n',
      "node_modules/db-driver/package.json": '{"name":"db-driver","main":"index.js"}',
      "node_modules/db-driver/index.js": "export function connect() {}\n",
      "src/app/page.tsx":
        'import { ThemeProvider } from "theme-kit";\nimport { connect } from "db-driver";\nimport "server-only";\nimport { helper } from "./helper";\nimport fs from "node:fs";\nexport default function Page() { return <ThemeProvider />; }\n',
      "src/components/chart.tsx":
        '"use client";\nimport { useQuery } from "@tanstack/react-query";\nimport type { Options } from "chart-types";\nimport "chart-kit/styles.css";\nimport { Line } from "chart-kit/line";\nexport function Chart() { return <Line />; }\n',
      "src/app/node_modules/ignored/index.ts": '"use client";\nimport "should-not-appear";\n',
    });
    expect(collectFarmClientPackageImports(path.join(root, "src"), root)).toEqual([
      "@tanstack/react-query",
      "chart-kit/line",
      "theme-kit",
    ]);
  });
});

describe("packages that re-export another package", () => {
  it("reach that package's client modules, but not through re-export text in a string", () => {
    // Shaped like motion: `motion/react-client` is `export * from "framer-motion/client"`. Farm's
    // core keeps a virtual module's source as a string, which is not a re-export.
    const root = project({
      "node_modules/client-kit/package.json": '{"name":"client-kit","main":"index.js"}',
      "node_modules/client-kit/index.js": '"use client";\nexport function Box() {}\n',
      "node_modules/reexport-kit/package.json": '{"name":"reexport-kit","main":"index.js"}',
      "node_modules/reexport-kit/index.js": 'export * from "client-kit";\n',
      "node_modules/string-kit/package.json": '{"name":"string-kit","main":"index.js"}',
      "node_modules/string-kit/index.js":
        "export const source = 'export { Box } from \"client-kit\";';\n",
      "src/app/page.tsx":
        'import { Box } from "reexport-kit";\nimport { source } from "string-kit";\nexport default () => null;\n',
    });
    expect(collectFarmClientPackageImports(path.join(root, "src"), root)).toEqual(["reexport-kit"]);
  });
});

describe("modules client code reaches", () => {
  it("reads each entry once even when another entry reaches it first", async () => {
    const { getFarmClientReachableModules, noteFarmClientReachableModuleChange } =
      await import("../utils/client-component");
    const root = project({
      "src/a.ts": '"use client";\nimport "./b";\nimport "../shared";\n',
      "src/b.ts": 'export const hydrate = true;\nexport const load = () => import("./a");\n',
      "src/empty.ts": '"use client";\n',
      "shared.ts": "export const shared = 1;\n",
      "other.ts": '"use client";\n',
    });
    const src = path.join(root, "src");
    const entries = ["a.ts", "b.ts", "empty.ts"].map((name) => path.join(src, name));
    const shared = path.join(root, "shared.ts");
    const read = vi.spyOn(fs, "readFileSync");
    try {
      const modules = getFarmClientReachableModules(src, root);
      expect(modules).toEqual(new Set([...entries, shared]));
      expect(getFarmClientReachableModules(src, root)).toBe(modules);
      for (const file of entries) {
        expect(read.mock.calls.filter(([name]) => name === file)).toHaveLength(1);
      }
      expect(getFarmClientReachableModules(root, root)).toEqual(
        new Set([...modules, path.join(root, "other.ts")]),
      );

      const a = path.join(src, "a.ts");
      fs.writeFileSync(a, '"use client";\nimport "./b";\n');
      noteFarmClientReachableModuleChange(a, "update", { appSource: true });
      expect(getFarmClientReachableModules(src, root)).toEqual(new Set(entries));
      expect(getFarmClientReachableModules(root, root)).not.toContain(shared);
    } finally {
      read.mockRestore();
    }
  });

  it("follows the imports of the same compiled module that declared the entry", async () => {
    const { getFarmClientReachableModules, noteFarmClientReachableModuleChange } =
      await import("../utils/client-component");
    const { setFarmRendererHydrationScope } = await import("../utils/renderer-hydration");
    const root = project({
      "src/card.tsx": "interactive",
      "src/label.ts": "export const label = 'Label';\n",
    });
    const src = path.join(root, "src");
    const card = path.join(src, "card.tsx");
    const compile = vi.fn((source: string) =>
      source === "interactive" ? '"use client";\nimport "./label";\n' : "export {};\n",
    );
    const dispose = setFarmRendererHydrationScope(
      [src],
      { name: "cards", componentExtensions: [".tsx"], compile },
      [],
    );
    try {
      expect(getFarmClientReachableModules(src, root)).toEqual(
        new Set([card, path.join(src, "label.ts")]),
      );
      expect(compile).toHaveBeenCalledTimes(1);
      fs.writeFileSync(card, "static");
      noteFarmClientReachableModuleChange(card, "update", { appSource: true });
      expect(getFarmClientReachableModules(src, root).size).toBe(0);
    } finally {
      dispose();
    }
  });

  it("are the use client modules and what they import, not modules only server code imports", async () => {
    const { getFarmClientReachableModules } = await import("../utils/client-component");
    const root = project({
      "src/components/button.tsx":
        '"use client";\nimport { useLabel } from "../lib/shared";\nexport function Button() { return useLabel(); }\n',
      "src/lib/shared.ts":
        'import { helper } from "./deep";\nexport const useLabel = () => helper();\n',
      "src/lib/deep.ts": "export const helper = () => 1;\n",
      "src/lib/server-data.ts": "export const read = () => 2;\n",
      "src/app/page.tsx":
        'import { read } from "../lib/server-data";\nimport { Button } from "../components/button";\nexport default () => <Button>{read()}</Button>;\n',
    });
    const reachable = getFarmClientReachableModules(path.join(root, "src"), root);
    expect([...reachable].map((file) => path.relative(root, file)).sort()).toEqual([
      path.join("src", "components", "button.tsx"),
      path.join("src", "lib", "deep.ts"),
      path.join("src", "lib", "shared.ts"),
    ]);
  });

  it("are scanned again only after a dev change that can change them", async () => {
    const { getFarmClientReachableModules } = await import("../utils/client-component");
    const { farmPlugin } = await import("../vite");
    const page =
      'import { read } from "../lib/server-data";\nimport { Button } from "../components/button";\nexport default () => <Button>{read()}</Button>;\n';
    const root = project({
      "tsconfig.json": "{}\n",
      "src/components/button.tsx":
        '"use client";\nimport { useLabel } from "../lib/shared";\nexport function Button() { return useLabel(); }\n',
      "src/lib/shared.ts": "export const useLabel = () => 1;\n",
      "src/lib/extra.ts": "export const extra = 2;\n",
      "src/lib/server-data.ts": "export const read = () => 2;\n",
      "src/app/page.tsx": page,
    });
    const src = path.join(root, "src");
    const plugin = farmPlugin({ root }) as unknown as {
      watchChange(id: string, change: { event: "create" | "update" | "delete" }): void;
    };
    const edit = (file: string, contents: string) => {
      fs.writeFileSync(path.join(root, file), contents);
      plugin.watchChange(path.join(root, file), { event: "update" });
    };
    const relative = (modules: Set<string>) =>
      [...modules].map((file) => path.relative(root, file)).sort();
    const reachable = getFarmClientReachableModules(src, root);
    expect(relative(reachable)).toEqual([
      path.join("src", "components", "button.tsx"),
      path.join("src", "lib", "shared.ts"),
    ]);

    // Edits that keep every client entry and the imports client code follows: a server module's
    // code, a page's imports, a reached module's code, and Farm's own output.
    edit("src/lib/server-data.ts", "export const read = () => 3;\n");
    edit("src/app/page.tsx", `import { extra } from "../lib/extra";\n${page}`);
    edit("src/lib/shared.ts", "export const useLabel = () => 4;\n");
    plugin.watchChange(path.join(root, ".farm", "cache", "client-boundaries.json"), {
      event: "update",
    });
    expect(getFarmClientReachableModules(src, root)).toBe(reachable);

    // A module that becomes a client entry, and a new import of a reached module, scan again.
    edit("src/lib/server-data.ts", '"use client";\nexport const read = () => 3;\n');
    expect(relative(getFarmClientReachableModules(src, root))).toContain(
      path.join("src", "lib", "server-data.ts"),
    );
    edit(
      "src/lib/shared.ts",
      'import { extra } from "./extra";\nexport const useLabel = () => extra;\n',
    );
    const imported = getFarmClientReachableModules(src, root);
    expect(relative(imported)).toContain(path.join("src", "lib", "extra.ts"));

    // So do another app file (tsconfig `paths` decide how imports resolve) and an added file.
    edit("tsconfig.json", '{ "compilerOptions": {} }\n');
    const configured = getFarmClientReachableModules(src, root);
    expect(configured).not.toBe(imported);
    fs.writeFileSync(path.join(root, "src", "lib", "added.ts"), "export const added = 1;\n");
    plugin.watchChange(path.join(root, "src", "lib", "added.ts"), { event: "create" });
    expect(getFarmClientReachableModules(src, root)).not.toBe(configured);
  });
});

describe("dev scans across Farm's own cache writes", () => {
  it("keep a package's client-only scan, which an added source file drops", async () => {
    const { farmPlugin } = await import("../vite");
    const { findFarmClientOnlyImport, invalidateFarmClientOnlyScan } =
      await import("../islands-react-server-exports");
    const code = 'import { Info } from "icons";\nexport default () => Info;\n';
    const root = project({
      "node_modules/icons/package.json": '{"name":"icons","main":"index.js"}',
      "node_modules/icons/index.js": 'export { Info } from "./info.js";\n',
      "node_modules/icons/info.js": "export const Info = 1;\n",
      "src/app/page.tsx": code,
    });
    const page = path.join(root, "src", "app", "page.tsx");
    const icons = path.join(root, "node_modules", "icons");
    const plugin = farmPlugin({ root }) as unknown as {
      watchChange(id: string, change: { event: "create" | "update" | "delete" }): void;
    };
    invalidateFarmClientOnlyScan();
    expect(findFarmClientOnlyImport(code, page)).toBeNull();
    // Whether the next check walks the package's modules again.
    const walksAgainAfter = (change: () => void) => {
      const stat = vi.spyOn(fs, "statSync");
      try {
        change();
        expect(findFarmClientOnlyImport(code, page)).toBeNull();
        return stat.mock.calls.some(([file]) => {
          const name = String(file);
          return name.startsWith(icons + path.sep) && name.endsWith(".js");
        });
      } finally {
        stat.mockRestore();
      }
    };

    const cache = path.join(root, ".farm", "cache", "client-only-scan.json");
    expect(walksAgainAfter(() => plugin.watchChange(cache, { event: "create" }))).toBe(false);
    expect(walksAgainAfter(() => plugin.watchChange(cache, { event: "update" }))).toBe(false);
    const added = path.join(root, "src", "lib", "added.ts");
    expect(walksAgainAfter(() => plugin.watchChange(added, { event: "create" }))).toBe(true);
  });
});

describe("modules client code reaches lazily or through hydrate", () => {
  it("includes a use client module's lazy import and a hydrate module's imports", async () => {
    const { getFarmClientReachableModules } = await import("../utils/client-component");
    const root = project({
      "src/components/shell.tsx":
        '"use client";\nimport { lazy } from "react";\nexport const Widget = lazy(() => import("./widget"));\n',
      "src/components/widget.tsx": "export default function Widget() { return null; }\n",
      "src/app/form/page.tsx":
        'import { Field } from "../../lib/field";\nexport const hydrate = true;\nexport default () => <Field />;\n',
      "src/lib/field.tsx": "export function Field() { return null; }\n",
      "src/lib/server-data.ts": "export const read = () => 2;\n",
    });
    const reachable = getFarmClientReachableModules(path.join(root, "src"), root);
    expect([...reachable].map((file) => path.relative(root, file)).sort()).toEqual([
      path.join("src", "app", "form", "page.tsx"),
      path.join("src", "components", "shell.tsx"),
      path.join("src", "components", "widget.tsx"),
      path.join("src", "lib", "field.tsx"),
    ]);
  });
});

describe("packages the server graph bundles", () => {
  it("are the packages the app imports that import stylesheets or ship ESM only through module", () => {
    const root = project({
      "node_modules/tweet-kit/package.json": '{"name":"tweet-kit","main":"dist/index.js"}',
      "node_modules/tweet-kit/dist/index.js": 'export * from "./icons.js";\n',
      "node_modules/tweet-kit/dist/icons.js":
        'import s from "./icons.module.css";\nexport const icon = s;\n',
      "node_modules/plain-kit/package.json": '{"name":"plain-kit","main":"index.js"}',
      "node_modules/plain-kit/index.js": "export const plain = 1;\n",
      "node_modules/unused-styles/package.json": '{"name":"unused-styles","main":"index.js"}',
      "node_modules/unused-styles/index.js": 'import "./a.css";\n',
      "node_modules/legacy-dual/package.json":
        '{"name":"legacy-dual","main":"dist/index.js","module":"dist/index.mjs"}',
      "node_modules/legacy-dual/dist/index.js": "module.exports = { default: 1 };\n",
      "node_modules/modern-dual/package.json":
        '{"name":"modern-dual","main":"dist/index.js","module":"dist/index.mjs","exports":{".":{"import":"./dist/index.mjs","require":"./dist/index.js"}}}',
      // Farm's own packages import stylesheets too, and must stay one external copy.
      "node_modules/@farm.js/core/package.json": '{"name":"@farm.js/core","main":"index.js"}',
      "node_modules/@farm.js/core/index.js": 'import "./docs.css";\nexport const page = 1;\n',
      "src/page.tsx":
        'import { icon } from "tweet-kit";\nimport { plain } from "plain-kit";\nimport legacy from "legacy-dual";\nimport modern from "modern-dual";\nimport { page } from "@farm.js/core";\n',
    });
    expect(collectFarmServerBundledPackages(root)).toEqual(["legacy-dual", "tweet-kit"]);
    // Development pre-bundles the module-entry package; the stylesheet one stays unbundled.
    expect(collectFarmServerBundledPackageInfo(root)).toEqual([
      { name: "legacy-dual", prebundle: true },
      { name: "tweet-kit", prebundle: false },
    ]);
  });

  it("include a package that defines fonts, so Farm's font compiler runs on its files", () => {
    const root = project({
      // Shaped like @farming-labs/graft: `localFont` called in the package's own module.
      "node_modules/font-kit/package.json":
        '{"name":"font-kit","type":"module","exports":{"./sans":"./farm/sans.js"}}',
      "node_modules/font-kit/farm/sans.js":
        'import { localFont } from "@farm.js/core/font";\nexport const Sans = localFont({ src: "../fonts/Sans.woff2", family: "Sans" });\n',
      "node_modules/plain-kit/package.json": '{"name":"plain-kit","main":"index.js"}',
      "node_modules/plain-kit/index.js": 'import { definePage } from "@farm.js/core";\n',
      "src/app/layout.tsx":
        'import { Sans } from "font-kit/sans";\nimport { definePage } from "plain-kit";\n',
    });
    expect(collectFarmServerBundledPackageInfo(root)).toEqual([
      { name: "font-kit", prebundle: false, fonts: true },
    ]);
  });
});

describe("test files", () => {
  it("are not scanned: their packages run under the test runner, never in the app's graphs", () => {
    const root = project({
      "node_modules/test-styles/package.json": '{"name":"test-styles","main":"index.js"}',
      "node_modules/test-styles/index.js": 'import "./a.css";\nexport const s = 1;\n',
      "node_modules/test-client/package.json": '{"name":"test-client","main":"index.js"}',
      "node_modules/test-client/index.js": '"use client";\nexport function Probe() {}\n',
      "node_modules/app-styles/package.json": '{"name":"app-styles","main":"index.js"}',
      "node_modules/app-styles/index.js": 'import "./a.css";\nexport const s = 1;\n',
      "src/page.tsx": 'import { s } from "app-styles";\nexport default () => s;\n',
      "src/page.test.tsx":
        'import { s } from "test-styles";\nimport { Probe } from "test-client";\n',
      "src/lib/util.spec.ts": 'import { s } from "test-styles";\n',
      "src/__tests__/helpers.ts": '"use client";\nimport { Probe } from "test-client";\n',
    });
    expect(collectFarmServerBundledPackages(root)).toEqual(["app-styles"]);
    expect(collectFarmClientPackageImports(path.join(root, "src"), root)).toEqual([]);
  });
});

describe("server-bundled packages development pre-bundles", () => {
  it("are module-entry packages without dependencies whose required peers the app has", () => {
    const dual = (name: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ name, main: "dist/index.js", module: "dist/index.mjs", ...extra });
    const root = project({
      "node_modules/react/package.json": '{"name":"react","main":"index.js"}',
      "node_modules/icons/package.json": dual("icons", { peerDependencies: { react: "*" } }),
      "node_modules/charts/package.json": dual("charts", { dependencies: { clsx: "^2.0.0" } }),
      "node_modules/native-lib/package.json": dual("native-lib", {
        peerDependencies: { react: "*", "react-native": "*" },
      }),
      "node_modules/optional-peer/package.json": dual("optional-peer", {
        peerDependencies: { "react-native": "*" },
        peerDependenciesMeta: { "react-native": { optional: true } },
      }),
      "src/page.tsx":
        'import "icons";\nimport "charts";\nimport "native-lib";\nimport "optional-peer";\n',
    });
    expect(collectFarmServerBundledPackageInfo(root)).toEqual([
      // Under pnpm its own dependencies resolve only from its directory, not from a bundle.
      { name: "charts", prebundle: false },
      { name: "icons", prebundle: true },
      // A required peer the app does not have.
      { name: "native-lib", prebundle: false },
      { name: "optional-peer", prebundle: true },
    ]);
  });
});

describe("client pre-bundling under React Server Components", () => {
  it("leaves out a package whose server-imported build reaches an internal use client module", () => {
    // Shaped like @tanstack/react-query: a server component renders HydrationBoundary, which the
    // RSC dev server loads from the package itself, while a client component uses the hooks.
    const root = project({
      "node_modules/rq/package.json":
        '{"name":"rq","type":"module","exports":{".":"./index.js"},"dependencies":{"rq-core":"1","ui":"1"}}',
      "node_modules/rq/index.js":
        'import { HydrationBoundary } from "./boundary.js";\nimport "ui";\nexport * from "rq-core";\nexport { HydrationBoundary };\n',
      "node_modules/rq/boundary.js": '"use client";\nexport function HydrationBoundary() {}\n',
      "node_modules/rq-core/package.json": '{"name":"rq-core","main":"index.js"}',
      "node_modules/rq-core/index.js": "export class QueryClient {}\n",
      "node_modules/ui/package.json": '{"name":"ui","type":"module","main":"index.js"}',
      "node_modules/ui/index.js": 'import { Button } from "./button.js";\nexport { Button };\n',
      "node_modules/ui/button.js": '"use client";\nexport function Button() {}\n',
      "src/app/page.tsx":
        'import { HydrationBoundary } from "rq";\nimport { Button } from "ui";\nexport default () => null;\n',
      "src/todo.tsx": '"use client";\nimport { useQuery } from "rq";\n',
    });
    // `ui` is left out too, so `rq > ui` must not pre-bundle it either.
    expect(resolveFarmClientOptimizeDeps(path.join(root, "src"), root)).toEqual({
      include: ["rq > rq-core"],
      exclude: ["rq", "ui"],
    });
    expect(fs.existsSync(path.join(root, ".farm"))).toBe(false);
  });

  it("leaves out a package that defines fonts, which only Farm's font compiler can build", () => {
    const root = project({
      "node_modules/font-kit/package.json":
        '{"name":"font-kit","type":"module","exports":{"./mono":"./farm/mono.js"}}',
      "node_modules/font-kit/farm/mono.js":
        'import { localFont } from "@farm.js/core/font";\nexport const Mono = localFont({ src: "../fonts/Mono.woff2", family: "Mono" });\n',
      "node_modules/plain-kit/package.json":
        '{"name":"plain-kit","type":"module","main":"index.js"}',
      "node_modules/plain-kit/index.js": "export const plain = 1;\n",
      "src/badge.tsx":
        '"use client";\nimport { Mono } from "font-kit/mono";\nimport { plain } from "plain-kit";\n',
    });
    expect(resolveFarmClientOptimizeDeps(path.join(root, "src"), root)).toEqual({
      include: ["plain-kit"],
      exclude: ["font-kit"],
    });
  });

  it("keeps what it learned about packages for the next start, until one of them changes", async () => {
    const root = project({
      "node_modules/ui/package.json": '{"name":"ui","type":"module","main":"index.js"}',
      "node_modules/ui/index.js": 'export { Button } from "./button.js";\n',
      "node_modules/ui/button.js": '"use client";\nexport function Button() {}\n',
      "node_modules/plain/package.json": '{"name":"plain","type":"module","main":"index.js"}',
      "node_modules/plain/index.js": "export const plain = 1;\n",
      "src/app/page.tsx":
        'import { Button } from "ui";\nimport { plain } from "plain";\nexport default () => null;\n',
      "src/app/other/page.tsx": 'import { Button } from "ui";\nexport default () => null;\n',
    });
    const cacheDir = path.join(root, ".output", "cache");
    // Each start loads the module again, so nothing it remembers in memory is left.
    const start = async () => {
      vi.resetModules();
      const { resolveFarmClientOptimizeDeps: resolve } = await import("../utils/client-component");
      const read = vi.spyOn(fs, "readFileSync");
      const result = resolve(path.join(root, "src"), root, cacheDir);
      const files = read.mock.calls.map(([file]) => String(file));
      read.mockRestore();
      return { result, files: files.filter((file) => /node_modules.+\.js$/.test(file)) };
    };
    const first = await start();
    expect(first.files.length).toBeGreaterThan(0);
    expect(first.result).toEqual({ include: [], exclude: ["ui"] });
    expect(fs.existsSync(path.join(cacheDir, "package-scans.json"))).toBe(true);
    expect(fs.existsSync(path.join(cacheDir, "client-boundaries.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".farm"))).toBe(false);

    const second = await start();
    expect(second.result).toEqual(first.result);
    // Whether a package's `react-server` build reaches a client module is still read each time.
    expect(second.files.length).toBeLessThan(first.files.length);

    // `plain` becomes a client package, as after an upgrade.
    fs.writeFileSync(
      path.join(root, "node_modules/plain/index.js"),
      '"use client";\nexport const plain = 12;\n',
    );
    expect((await start()).result).toEqual({ include: ["plain"], exclude: ["ui"] });
  });
});

describe("farmServerOnlyEntriesPlugin snapshot sharing", () => {
  it("reuses the server-bundled package scan across client and SSR configs sharing a build snapshot", () => {
    const root = project({
      "node_modules/tweet-kit/package.json": '{"name":"tweet-kit","main":"dist/index.js"}',
      "node_modules/tweet-kit/dist/index.js": 'import "./tweet.css";\nexport const Tweet = 1;\n',
      "src/app/page.tsx": 'import { Tweet } from "tweet-kit";\nexport default () => Tweet;\n',
    });
    const sourceSnapshot = new FarmSourceSnapshotStore();
    const clientPlugin = farmServerOnlyEntriesPlugin({ sourceSnapshot });
    const ssrPlugin = farmServerOnlyEntriesPlugin({ sourceSnapshot });
    const readdir = vi.spyOn(fs, "readdirSync");
    try {
      const invokeConfig = (plugin: ReturnType<typeof farmServerOnlyEntriesPlugin>) => {
        const hook = plugin.config;
        const fn = typeof hook === "function" ? hook : hook?.handler;
        return fn?.call({} as never, { root }, { command: "build", mode: "production" });
      };
      const first = invokeConfig(clientPlugin) as { ssr?: { noExternal?: string[] } };
      const firstWalkReads = readdir.mock.calls.filter(([dir]) =>
        String(dir).startsWith(root),
      ).length;
      expect(firstWalkReads).toBeGreaterThan(0);
      expect(first?.ssr?.noExternal).toContain("tweet-kit");

      readdir.mockClear();
      const second = invokeConfig(ssrPlugin) as { ssr?: { noExternal?: string[] } };
      const secondWalkReads = readdir.mock.calls.filter(([dir]) =>
        String(dir).startsWith(root),
      ).length;
      expect(secondWalkReads).toBe(0);
      expect(second?.ssr?.noExternal).toContain("tweet-kit");
    } finally {
      readdir.mockRestore();
      sourceSnapshot.clear();
    }
  });
});
