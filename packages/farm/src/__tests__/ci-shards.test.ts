// @vitest-environment node
import { join } from "node:path";
import { expect, it } from "vitest";
import { selectShard } from "../../../../vitest.shard";

it.each([3, 4, 5])("distributes slow builds across %i shards without losing new tests", (count) => {
  const slow = [
    "production-default-mcp",
    "development-agent-sitemap",
    "production-prebuilt-ssr-node-output",
    "production-prebuilt-ssr",
    "desktop-runtime",
  ].map((name) => ({ moduleId: join(__dirname, `${name}.test.ts`) }));
  const files = [
    ...slow,
    ...Array.from({ length: 120 }, (_, i) => ({ moduleId: join(__dirname, `new-${i}.test.ts`) })),
  ];
  const shards = Array.from({ length: count }, (_, index) => selectShard(files, index + 1, count));
  for (const [index, shard] of shards.entries()) {
    expect(shard[0]).toBe(slow[index]);
    expect(selectShard([...files].reverse(), index + 1, count)).toEqual(shard);
  }
  expect(shards.flat()).toHaveLength(files.length);
  expect(new Set(shards.flat())).toEqual(new Set(files));
});

it.each([3, 4, 5])(
  "runs the cross-renderer fixture once on the full build of %i shards",
  (count) => {
    const renderer = { moduleId: join(__dirname, "production-renderer-default-not-found.test.ts") };
    const shards = Array.from({ length: count }, (_, i) => selectShard([renderer], i + 1, count));
    expect(shards[2]).toEqual([renderer]);
    expect(shards.flat()).toEqual([renderer]);
  },
);

it.each([4, 5])("separates the filter and three slice variants across %i shards", (count) => {
  const slow = [
    "filter-hints",
    "slice-hints-filter-hinted",
    "slice-hints-filter-only",
    "slice-hints-complete",
  ].map((name) => ({
    moduleId: join(__dirname, `compiler-runtime-keyed-array-${name}.test.tsx`),
  }));
  const files = [
    ...slow,
    ...Array.from({ length: count - 1 }, (_, i) => ({
      moduleId: join(__dirname, `compiler-runtime-keyed-array-map-${i}.test.tsx`),
    })),
  ];
  const shards = Array.from({ length: count }, (_, i) => selectShard(files, i + 1, count));
  expect(shards.filter((shard) => shard.some((file) => slow.includes(file)))).toHaveLength(4);
  expect(shards.flat()).toHaveLength(files.length);
  expect(new Set(shards.flat())).toEqual(new Set(files));
});
