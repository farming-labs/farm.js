// @vitest-environment node

import { win32 } from "node:path";
import { rolldown } from "rolldown";
import { expect, it, vi } from "vitest";
import { createFarmClientChunkGroup } from "../nitro/client-chunk-group";

// Exercise both Windows graph spellings even on a POSIX host.
vi.mock("node:path", async (original) => (await original<typeof import("node:path")>()).win32);

it.each(["\\", "/"])("groups Windows module IDs with %s separators", async (sep) => {
  const names = ["first", "second", "third"];
  const id = (name: string) => `D:${sep}app${sep}${name}.js`;
  const files = new Map<string, string>();
  for (const [i, name] of names.entries()) {
    files.set(
      id(name),
      `
      import { value as a } from "data${i}";
      import { value as b } from "data${(i + 1) % names.length}";
      export const values = [a, b];
    `,
    );
    files.set(id("data" + i), `export const value = { key: ${i} };`);
  }
  const build = await rolldown({
    input: names,
    preserveEntrySignatures: "allow-extension",
    plugins: [
      {
        name: "windows-module-ids",
        resolveId: (name) => ({ id: id(name), moduleSideEffects: false }),
        load: (key) => files.get(key),
      },
    ],
  });
  try {
    const group = createFarmClientChunkGroup({
      root: "D:\\app",
      starts: [names.map((name) => name + ".js")],
    });
    const { output } = await build.generate({
      format: "es",
      sanitizeFileName: (name) => win32.basename(name),
      codeSplitting: { groups: [group] },
    });
    const shared = output.filter((c) => c.type === "chunk").find((c) => c.name === "farm-shared-0");
    expect(shared?.moduleIds.slice().sort()).toEqual([id("data0"), id("data1"), id("data2")]);
  } finally {
    await build.close();
  }
});
