// @vitest-environment node

import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { rolldown, type CodeSplittingGroup, type OutputChunk } from "rolldown";
import { afterEach, describe, expect, it } from "vitest";
import { createFarmClientChunkGroup } from "../nitro/client-chunk-group";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const keys = [0, 1, 2, 3];

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "farm-starts-")));
  dirs.push(root);
  const file = (name: string) => path.join(root, name);
  const write = (name: string, code: string) => writeFile(file(name), code);
  await write("package.json", JSON.stringify({ type: "module", sideEffects: ["./action*.js"] }));
  await write(
    "entry.js",
    `
    export const open = () => Promise.all([import("./page.js"), import("./toolbar.js")]);
    export const plain = () => import("./plain.js");
  `,
  );
  await write("plain.js", 'export default "plain"');
  for (const i of keys) {
    await write(`leaf${i}.js`, `export const value = { key: ${i}, calls: 0 };`);
    await write(
      `action${i}.js`,
      `
      import { value } from "./leaf${i}.js";
      value.calls++;
      export default value;
    `,
    );
  }
  await write(
    "page.js",
    `
    ${keys.map((i) => `import { value as v${i} } from "./leaf${i}.js";`).join("\n")}
    export const values = [${keys.map((i) => "v" + i)}];
  `,
  );
  await write(
    "toolbar.js",
    `
    export const actions = [${keys.map((i) => `() => import("./action${i}.js")`)}];
  `,
  );
  const starts = [[file("page.js"), file("toolbar.js")]];
  const bundle = async (name: string, groups: CodeSplittingGroup[] = []) => {
    const dir = file(name);
    const build = await rolldown({
      cwd: root,
      input: "./entry.js",
      platform: "browser",
      preserveEntrySignatures: "allow-extension",
    });
    try {
      const { output } = await build.write({
        dir,
        format: "es",
        strictExecutionOrder: true,
        minify: true,
        codeSplitting: { groups },
      });
      const chunks = output.filter((c): c is OutputChunk => c.type === "chunk");
      const files = (...names: string[]) => {
        const seen = new Set<OutputChunk>();
        const visit = (chunk: OutputChunk) => {
          if (seen.has(chunk)) return;
          seen.add(chunk);
          for (const id of chunk.imports) visit(chunks.find((c) => c.fileName === id)!);
        };
        for (const name of names)
          visit(
            chunks.find(
              (c) => c.facadeModuleId === file(name) || c.moduleIds.includes(file(name)),
            )!,
          );
        return [...seen];
      };
      const modules = (...names: string[]) =>
        files(...names)
          .flatMap((c) => c.moduleIds)
          .sort();
      return { dir, files, modules, chunks };
    } finally {
      await build.close();
    }
  };
  return { file, write, starts, bundle };
}

describe("client startup groups", () => {
  it("joins the shared leaves while lazy actions retain identity and evaluate only once", async () => {
    const { bundle, starts } = await fixture();
    const normal = await bundle("normal");
    const grouped = await bundle("grouped", [
      createFarmClientChunkGroup({ root: process.cwd(), starts }),
    ]);
    const first = ["entry.js", "page.js", "toolbar.js"];
    expect(grouped.modules(...first)).toEqual(normal.modules(...first));
    expect(grouped.modules("plain.js")).toEqual(normal.modules("plain.js"));
    expect(grouped.files(...first)).toHaveLength(normal.files(...first).length - keys.length + 1);
    const entry = await import(pathToFileURL(path.join(grouped.dir, "entry.js")).href);
    const [page, toolbar] = await entry.open();
    expect(page.values.map((v: { calls: number }) => v.calls)).toEqual(keys.map(() => 0));
    for (const i of [...keys].reverse()) {
      expect((await toolbar.actions[i]()).default).toBe(page.values[i]);
      expect((await toolbar.actions[i]()).default.calls).toBe(1);
    }
    expect((await entry.plain()).default).toBe("plain");
  });

  it("groups overlapping pairs only while all three entries start together", async () => {
    const { file, write, bundle } = await fixture();
    const entries = ["page.js", "toolbar.js", "panel.js"];
    await write(
      "entry.js",
      'export const open = () => Promise.all([import("./page.js"), import("./toolbar.js"), import("./panel.js")]);',
    );
    for (const [i, name] of entries.entries()) {
      await write(
        name,
        `
        import { value as a } from "./leaf${i}.js";
        import { value as b } from "./leaf${(i + 1) % 3}.js";
        export const pair = [a,b];
      `,
      );
    }
    const all = entries.map(file);
    const normal = await bundle("normal");
    const together = await bundle("together", [
      createFarmClientChunkGroup({ root: process.cwd(), starts: [all] }),
    ]);
    expect(together.modules(...entries)).toEqual(normal.modules(...entries));
    expect(together.files(...entries)).toHaveLength(normal.files(...entries).length - 2);
    const separate = await bundle("separate", [
      createFarmClientChunkGroup({ root: process.cwd(), starts: [all, [file("panel.js")]] }),
    ]);
    expect(separate.modules("panel.js")).toEqual(normal.modules("panel.js"));
  });

  it("does not split a page from its own lazy dependencies", async () => {
    const { file, write, bundle } = await fixture();
    await write(
      "page.js",
      `
      ${keys.map((i) => `import { value as v${i} } from "./leaf${i}.js";`).join("\n")}
      export const values = [${keys.map((i) => "v" + i)}];
      export const actions = [${keys.map((i) => `() => import("./action${i}.js")`)}];
    `,
    );
    await write("entry.js", 'export const open = () => import("./page.js");');
    const normal = await bundle("normal");
    const result = await bundle("own", [
      createFarmClientChunkGroup({ root: process.cwd(), starts: [[file("page.js")]] }),
    ]);
    expect(result.files("page.js")).toHaveLength(normal.files("page.js").length);
  });

  it("keeps actions separate when the toolbar also starts alone", async () => {
    const { file, starts, bundle } = await fixture();
    const result = await bundle("alone", [
      createFarmClientChunkGroup({
        root: process.cwd(),
        starts: [...starts, [file("toolbar.js")]],
      }),
    ]);
    for (const i of keys) {
      expect(result.modules(`action${i}.js`).filter((id) => id.includes("leaf"))).toEqual([
        file(`leaf${i}.js`),
      ]);
    }
  });

  it("checks the current graph on every build, including unlisted importers", async () => {
    const { file, starts, bundle, write } = await fixture();
    const group = createFarmClientChunkGroup({ root: process.cwd(), starts });
    const first = await bundle("first", [group]);
    expect(first.modules("action0.js")).toContain(file("leaf1.js"));
    await write("plain.js", 'export const run = () => import("./action0.js");');
    const second = await bundle("second", [group]);
    expect(second.modules("action0.js")).not.toContain(file("leaf1.js"));
    expect(second.modules("action1.js")).not.toContain(file("leaf0.js"));
    await write("plain.js", 'export const open = () => import("./toolbar.js");');
    const third = await bundle("third", [group]);
    expect(third.modules("action0.js")).not.toContain(file("leaf1.js"));
  });

  it("leaves tree-shaken imports, effects, dependencies and lazy boundaries out", async () => {
    const { file, starts, bundle, write } = await fixture();
    await write("package.json", JSON.stringify({ type: "module", sideEffects: ["./leaf1.js"] }));
    await write("leaf1.js", "globalThis.effect = 1; export const value={};");
    await write("leaf2.js", 'import {value} from "./other.js"; export {value};');
    await write("other.js", "export const value={};");
    await write("leaf3.js", 'export const value={load:()=>import("./other.js")};');
    await write(
      "page.js",
      `
      import { value as unused } from "./leaf0.js";
      import { value as a } from "./leaf1.js";
      import { value as b } from "./leaf2.js";
      import { value as c } from "./leaf3.js";
      export const values = [a,b,c];
    `,
    );
    const result = await bundle("excluded", [
      createFarmClientChunkGroup({ root: process.cwd(), starts }),
    ]);
    expect(result.modules("page.js")).not.toContain(file("leaf0.js"));
    expect(result.chunks.map((c) => c.name)).not.toContain("farm-shared-0");
  });

  it("respects the app's existing groups", async () => {
    const { starts, bundle, file } = await fixture();
    const result = await bundle("manual", [
      { name: "manual", test: /leaf0\.js$/ },
      createFarmClientChunkGroup({ root: process.cwd(), starts }),
    ]);
    expect(result.chunks.find((c) => c.name === "manual")?.moduleIds).toContain(file("leaf0.js"));
    expect(result.modules("action1.js")).not.toContain(file("leaf0.js"));
  });

  it.each([{ starts: [] }, { starts: [[]] }, { starts: [["./module.js?raw"]] }])(
    "rejects incomplete configuration %j",
    (options) => {
      expect(() => createFarmClientChunkGroup({ root: process.cwd(), ...options })).toThrow(
        /clientChunkGroups/,
      );
    },
  );
});
