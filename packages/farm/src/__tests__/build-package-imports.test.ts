// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

// A production build rewrites named imports of an optimized package (lucide-react and the like) to
// the modules its barrel re-exports, in the browser and server builds, and inside other packages.
// Without it, the barrel loads every icon module into both builds, and tree-shaking drops them
// only after they were parsed.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ICON_COUNT = 12;

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, contents);
  }
}

/** An app shaped like the docs theme: a page and a UI package both import icons from a barrel. */
async function createFixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-build-package-imports-"));
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // Junctions need no Windows privilege; the type is ignored on POSIX.
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  const icons: Record<string, string> = {};
  for (let index = 0; index < ICON_COUNT; index++) {
    icons[`node_modules/icon-kit/dist/icons/icon-${index}.mjs`] =
      `import { createElement } from "react";
export default function Icon${index}() {
  return createElement("svg", { "data-icon": ${index} });
}
`;
  }
  await writeFiles(root, {
    "package.json": '{"private":true,"type":"module"}',
    // Records the modules each environment's builds loaded (a build can run one more than once).
    "farm.config.ts": `import fs from "node:fs";
export default {
  telemetry: false,
  images: { provider: "none" },
  experimental: { optimizePackageImports: ["icon-kit"] },
  vite: {
    plugins: [
      {
        name: "record-modules",
        buildEnd() {
          const file = \`\${this.environment.config.root}/modules-\${this.environment.name}.json\`;
          const seen = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
          fs.writeFileSync(file, JSON.stringify([...seen, ...this.getModuleIds()]));
        },
      },
    ],
  },
};
`,
    "node_modules/icon-kit/package.json": JSON.stringify({
      name: "icon-kit",
      type: "module",
      sideEffects: false,
      exports: { ".": { import: "./dist/index.mjs" } },
    }),
    "node_modules/icon-kit/dist/index.mjs": Object.keys(icons)
      .map((_, index) => `export { default as Icon${index} } from "./icons/icon-${index}.mjs";`)
      .join("\n"),
    ...icons,
    // A UI package that imports the icons itself, as fumadocs-ui imports lucide-react.
    "node_modules/ui-kit/package.json": JSON.stringify({
      name: "ui-kit",
      type: "module",
      exports: "./index.mjs",
    }),
    "node_modules/ui-kit/index.mjs": `import { createElement } from "react";
import { Icon5 } from "icon-kit";
export function Badge() {
  return createElement("span", null, createElement(Icon5));
}
`,
    "src/farm.routes.tsx": `import { createRoute, defineRoutes, redirect } from "@farm.js/core";
const Details = createRoute("/details", { component: () => <main>Product details</main> });
const Account = createRoute("/account", {
  guard() { redirect("/details"); },
  component: () => <main>Private account</main>,
});
export default defineRoutes(() => [Details, Account]);
`,
    "src/app/layout.tsx":
      "export default function RootLayout({ children }) { return <html><body>{children}</body></html>; }",
    "src/components/toolbar.tsx": `"use client";
import { useState } from "react";
import {
  Icon3,
} from "icon-kit";
import { Badge } from "ui-kit";
export function Toolbar() {
  const [open, setOpen] = useState(false);
  return <button onClick={() => setOpen(!open)}><Icon3 /><Badge />{String(open)}</button>;
}
`,
    "src/app/page.tsx": `import { Toolbar } from "../components/toolbar";
export const dynamic = (() => "force-dynamic" as const)();
export default function Page() { return <main><Toolbar /></main>; }
`,
  });
  return root;
}

describe("build package imports", () => {
  it("loads only the icons the app and its packages import, in the browser and the server", async () => {
    const root = await createFixture();
    try {
      const userConfig = await loadConfig(root, undefined, "production");
      const config = await resolveConfig({ ...userConfig, root }, "production");
      await build(config, { root, preset: "node-server" });

      for (const environment of ["client", "ssr"]) {
        const modules: string[] = JSON.parse(
          await fs.readFile(path.join(root, `modules-${environment}.json`), "utf8"),
        );
        if (environment === "ssr") {
          const coreEntry = path.join(packageRoot, "dist", "index.mjs");
          expect(modules.some((id) => path.normalize(id) === coreEntry)).toBe(false);
        }
        const iconKit = modules
          .map((id) => id.split(path.sep).join("/"))
          .filter((id) => id.includes("/node_modules/icon-kit/"))
          .map((id) => id.slice(id.indexOf("/node_modules/icon-kit/") + 1))
          .sort();
        expect(iconKit, environment).toEqual([
          "node_modules/icon-kit/dist/icons/icon-3.mjs",
          "node_modules/icon-kit/dist/icons/icon-5.mjs",
        ]);
      }

      const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const response = await fetch(`${server.origin}/`);
        expect(response.status, server.output()).toBe(200);
        const html = await response.text();
        expect(html).toContain('<svg data-icon="3">');
        expect(html).toContain('<svg data-icon="5">');

        const account = await fetch(`${server.origin}/account`, { redirect: "manual" });
        expect(account.status).toBe(307);
        expect(account.headers.get("location")).toBe("/details");
        const details = await fetch(`${server.origin}/details`);
        expect(details.status).toBe(200);
        expect(await details.text()).toContain("<main>Product details</main>");
      } finally {
        await server.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }, 180_000);
});
