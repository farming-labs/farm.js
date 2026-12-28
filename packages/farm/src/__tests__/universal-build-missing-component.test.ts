// @vitest-environment node

import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";
import { findRouteFilesWithoutComponent } from "../nitro/route-components";

it("names the route files that bundle without a default export", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "farm-missing-component-")));
  const files = {
    "declared.tsx": "export default function Page() { return null; }",
    "named.tsx": "const Page = () => null;\nexport { Page as default };",
    "re-exported.tsx": `export { default } from "./declared";`,
    "commonjs.cjs": "module.exports = function Page() { return null; };",
    "metadata-only.tsx": `export const metadata = { title: "About" };\nexport function Page() { return null; }`,
    // `export *` leaves the default export out.
    "star.tsx": `export * from "./declared";`,
    "empty.tsx": "",
  };
  const modulePaths = Object.keys(files).map((name) => path.join(root, name));

  try {
    for (const [name, source] of Object.entries(files)) {
      await writeFile(path.join(root, name), source, "utf8");
    }
    await writeFile(
      path.join(root, "entry.ts"),
      Object.keys(files)
        .map(
          (name, index) => `import * as page${index} from "./${name}";\nconsole.log(page${index});`,
        )
        .join("\n"),
      "utf8",
    );

    let missing: string[] = [];
    await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: { ssr: true, write: false, rollupOptions: { input: path.join(root, "entry.ts") } },
      plugins: [
        {
          name: "find-missing-components",
          generateBundle() {
            // The same file can serve two routes, and a file outside the bundle says nothing.
            missing = findRouteFilesWithoutComponent(
              [...modulePaths, ...modulePaths, path.join(root, "not-bundled.tsx")],
              (id) => this.getModuleInfo(id),
            );
          },
        },
      ],
    });

    expect(missing.map((file) => path.basename(file))).toEqual([
      "metadata-only.tsx",
      "star.tsx",
      "empty.tsx",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
