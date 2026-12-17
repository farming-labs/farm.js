// Run with the path to a second checkout after building @farm.js/core in both.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const base = process.argv[2];
if (!base) throw new Error("Pass the baseline checkout to route-types.mjs.");
const load = async (repo) => {
  const entry = path.resolve(repo, "packages/farm/dist/internal/cli-runtime.mjs");
  return (await import(pathToFileURL(entry).href)).generateFarmTypeArtifacts;
};
const before = await load(base);
const after = await load(path.resolve(import.meta.dirname, "../.."));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-route-types-"));
const helpers = path.join(root, "src/library");
const page = path.join(root, "src/app/added/page.tsx");
const output = path.join(root, "src/farm.d.ts");
const options = { root, api: false, env: false, images: false, i18n: false };
const warmups = 10;
const samples = 80;

function edit(add) {
  if (add) fs.writeFileSync(page, "export default function Page() { return null; }");
  else fs.unlinkSync(page);
}

function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = sorted.length / 2;
  return {
    medianMs: (sorted[mid - 1] + sorted[mid]) / 2,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

async function measure(candidate, expected) {
  const programmaticRoutes = new Map();
  const arms = [
    () => before(options),
    candidate ? () => after({ ...options, programmaticRoutes }) : () => before(options),
  ];
  const times = [[], []];
  for (let round = 0; round < warmups + samples; round++) {
    const add = round % 2 === 0;
    // Reverse order for both additions and removals. Each arm starts with the same declarations.
    for (const arm of round % 4 < 2 ? [0, 1] : [1, 0]) {
      edit(add);
      programmaticRoutes.delete(page);
      const start = performance.now();
      await arms[arm]();
      const ms = performance.now() - start;
      assert.equal(fs.readFileSync(output, "utf8"), expected[Number(add)]);
      if (round >= warmups) times[arm].push(ms);
      edit(!add);
      fs.writeFileSync(output, expected[Number(!add)]);
    }
    edit(add);
    fs.writeFileSync(output, expected[Number(add)]);
  }
  return times.map(stats);
}

try {
  fs.mkdirSync(helpers, { recursive: true });
  fs.mkdirSync(path.dirname(page), { recursive: true });
  for (let i = 0; i < 256; i++) {
    fs.writeFileSync(
      path.join(helpers, `part-${i}.ts`),
      `export const label = "${"a".repeat(16384)}";\n`,
    );
  }
  fs.writeFileSync(path.join(helpers, "pages.ts"), 'page("/always", {});');
  await before(options);
  const without = fs.readFileSync(output, "utf8");
  assert(without.includes('"/always"') && !without.includes('"/added"'));
  edit(true);
  await before(options);
  const withPage = fs.readFileSync(output, "utf8");
  assert(withPage.includes('"/always"') && withPage.includes('"/added"'));
  edit(false);
  fs.writeFileSync(output, without);
  const control = await measure(false, [without, withPage]);
  const comparison = await measure(true, [without, withPage]);
  console.log(
    JSON.stringify({ node: process.version, warmups, samples, control, comparison }, null, 2),
  );
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
