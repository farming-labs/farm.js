// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";
import {
  bundledPackageDirectory,
  collectBundledPackages,
  isPermissiveLicense,
  renderThirdPartyLicenses,
} from "../../scripts/third-party-licenses";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  // The real path, as esbuild reports inputs relative to it (macOS's tmpdir is a symlink).
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-licenses-")));
  roots.push(root);
  return root;
}

async function writePackage(
  directory: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<string> {
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "package.json"), JSON.stringify(manifest));
  for (const [file, content] of Object.entries(files)) {
    await fs.writeFile(path.join(directory, file), content);
  }
  return directory;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("bundledPackageDirectory", () => {
  it("names the innermost package an input belongs to", () => {
    expect(
      bundledPackageDirectory(
        "../../node_modules/.pnpm/@mdx-js+mdx@3.1.1/node_modules/@mdx-js/mdx/lib/compile.js",
      ),
    ).toBe("../../node_modules/.pnpm/@mdx-js+mdx@3.1.1/node_modules/@mdx-js/mdx");
    expect(bundledPackageDirectory("node_modules/a/node_modules/acorn/dist/acorn.mjs")).toBe(
      "node_modules/a/node_modules/acorn",
    );
    expect(bundledPackageDirectory("node_modules\\vfile\\lib\\index.js")).toBe(
      "node_modules/vfile",
    );
  });

  it("returns null for the package's own source", () => {
    expect(bundledPackageDirectory("src/app-markdown-runtime.ts")).toBeNull();
    expect(bundledPackageDirectory("node_modules/@scope")).toBeNull();
  });
});

describe("isPermissiveLicense", () => {
  it("accepts licenses met by shipping the notice", () => {
    expect(isPermissiveLicense("MIT")).toBe(true);
    expect(isPermissiveLicense("(MIT OR GPL-3.0)")).toBe(true);
    expect(isPermissiveLicense("MIT AND ISC")).toBe(true);
  });

  it("rejects copyleft, combined copyleft, and undeclared licenses", () => {
    expect(isPermissiveLicense("GPL-3.0")).toBe(false);
    expect(isPermissiveLicense("MIT AND GPL-3.0")).toBe(false);
    expect(isPermissiveLicense("")).toBe(false);
  });
});

describe("renderThirdPartyLicenses", () => {
  it("lists each bundled package once with its license text, sorted by name", async () => {
    const root = await tempRoot();
    const zeta = await writePackage(
      path.join(root, "node_modules", "zeta"),
      { name: "zeta", version: "1.0.0", license: "MIT" },
      { license: "Copyright (c) Zeta\n" },
    );
    const alpha = await writePackage(
      path.join(root, "node_modules", "@scope", "alpha"),
      { name: "@scope/alpha", version: "2.0.0", license: "ISC" },
      { "LICENSE-MIT": "MIT text", "LICENSE.md": "Copyright (c) Alpha" },
    );
    const notice = await renderThirdPartyLicenses([zeta, alpha, zeta]);
    expect(notice).not.toBeNull();
    expect(notice!.match(/^## /gm)).toHaveLength(2);
    expect(notice!.indexOf("## @scope/alpha@2.0.0")).toBeLessThan(notice!.indexOf("## zeta@1.0.0"));
    expect(notice).toContain("```text\nCopyright (c) Zeta\n```");
    expect(notice).toContain("```text\nMIT text\n```");
    expect(notice).toContain("```text\nCopyright (c) Alpha\n```");
  });

  it("lists a package that publishes no license file by its license and source", async () => {
    const root = await tempRoot();
    const client = await writePackage(path.join(root, "node_modules", "@libsql", "client"), {
      name: "@libsql/client",
      version: "0.17.4",
      license: "MIT",
      repository: { type: "git", url: "git+https://github.com/tursodatabase/libsql-client-ts" },
    });
    const notice = await renderThirdPartyLicenses([client]);
    expect(notice).toContain(
      "## @libsql/client@0.17.4\n\nLicense: MIT\nSource: https://github.com/tursodatabase/libsql-client-ts\n\nThe package publishes no license file.",
    );
  });

  it("refuses to bundle a package whose license needs more than its notice", async () => {
    const root = await tempRoot();
    const copyleft = await writePackage(
      path.join(root, "node_modules", "copyleft"),
      { name: "copyleft", version: "1.0.0", license: "GPL-3.0" },
      { LICENSE: "GPL" },
    );
    await expect(renderThirdPartyLicenses([copyleft])).rejects.toThrow(
      "@farm.js/core bundles copyleft@1.0.0, whose license is `GPL-3.0`.",
    );
  });

  it("writes nothing when the build bundled no package", async () => {
    expect(await renderThirdPartyLicenses([])).toBeNull();
  });
});

describe("collectBundledPackages", () => {
  it("collects the packages a real esbuild build inlines, not first-party files", async () => {
    const root = await tempRoot();
    await writePackage(
      path.join(root, "node_modules", "inlined"),
      { name: "inlined", version: "1.0.0", license: "MIT", main: "index.js" },
      { "index.js": "export const value = 1;\n" },
    );
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(path.join(root, "src", "local.ts"), "export const local = 2;\n");
    await fs.writeFile(
      path.join(root, "src", "entry.ts"),
      'import { value } from "inlined";\nimport { local } from "./local";\nexport default value + local;\n',
    );
    const packages = new Map<string, Set<string>>();
    await build({
      absWorkingDir: root,
      entryPoints: ["src/entry.ts"],
      bundle: true,
      format: "esm",
      write: false,
      metafile: true,
      plugins: [collectBundledPackages(packages)],
    });
    expect([...(packages.get("esm") ?? [])]).toEqual([path.join(root, "node_modules", "inlined")]);
  });
});
