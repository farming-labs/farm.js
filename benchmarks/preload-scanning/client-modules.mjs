import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const file = "packages/farm/src/nitro/universal-build.ts";
const git = (...args) =>
  execFileSync("git", args, {
    cwd: fileURLToPath(root),
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
const revision = process.argv[2] ?? "806f00570e74d381710907be223784cb031c8f80";
const base = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").trim();
const before = git("show", base + ":" + file);
const after = readFileSync(new URL(file, root), "utf8");
const files = Array.from({ length: 26 }, (_, i) => "chunks/" + i + ".js");
const shared = Array.from({ length: 16 }, (_, i) => i + 2);
const cards = Array.from({ length: 8 }, (_, i) => "/card-" + i + ".tsx");
const modules = Object.fromEntries(cards.map((id, i) => [id, [...shared, 18 + i]]));
const manifest = { files, entry: [0], entryCode: [0], renderer: [1], modules };

// Exercise the generated handler, including its real escaping and per-build caches.
function load(source) {
  const escape = source.indexOf("function escapeFarmHtmlAttribute(value)");
  const start = source.search(/^const farmClient(?:Module|Entry)PreloadTags = /m);
  const end = source.indexOf("function renderFarmClientBootPreloads(", start);
  assert(escape >= 0 && start > escape && end > start, "Expected the production preload helpers.");
  const body =
    source.slice(escape, source.indexOf("\n}", escape) + 2) + "\n" + source.slice(start, end);
  return new Function(
    "farmClientModulePreloads",
    "farmSecurityConfig",
    "FARM_DEFERRED_ISLAND_STRATEGY",
    body.replace(/\\([\\`$])/g, "$1") + "\nreturn renderFarmClientModulePreloads;",
  )(manifest, {}, /\sstrategy="(?:interaction|visible|idle)"/);
}

const tree = (count) =>
  '<script type="f/tree">' +
  JSON.stringify(Array.from({ length: count }, (_, i) => ({ r: cards[i % cards.length] }))) +
  "</script>";
const article = "<p>Some text</p>".repeat(2048);
const workloads = [
  ["plain", article, 2],
  ["single", '<f-island src="/card-0.tsx"></f-island>', 19],
  ["deferred", '<f-island src="/card-0.tsx" strategy="visible"></f-island>', 2],
  ["distinct", article + tree(8), 26],
  ["repeated", article + tree(256), 26],
];
const variants = [load(before), load(after), load(before)];
const orders = [
  [0, 1, 2],
  [2, 1, 0],
  [1, 2, 0],
  [0, 2, 1],
  [2, 0, 1],
  [1, 0, 2],
];
const warmups = 60,
  rounds = 30,
  batch = 100;
const report = {
  base,
  node: process.version,
  cpu: os.cpus()[0].model,
  platform: process.platform,
  arch: process.arch,
  release: os.release(),
  load: os.loadavg(),
  warmups,
  rounds,
  batch,
  hashes: [before, after].map((s) => createHash("sha256").update(s).digest("hex")),
  workloads: {},
};
function summarize(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  return {
    median: (sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2,
    p95: sorted[Math.ceil(rounds * 0.95) - 1],
    samples,
  };
}

for (const [name, html, links] of workloads) {
  const expected = variants[0](html, undefined, false, false);
  assert.deepEqual(
    [...expected.matchAll(/href="\/([^"]+)"/g)].map((match) => match[1]),
    files.slice(0, links),
  );
  for (const render of variants) {
    for (const navigation of [false, true]) {
      for (const page of [undefined, cards[0]]) {
        assert.equal(
          render(html, page, navigation, false),
          variants[0](html, page, navigation, false),
        );
      }
    }
    for (let i = 0; i < warmups; i++) assert.equal(render(html, undefined, false, false), expected);
  }
  const samples = variants.map(() => []);
  let length = 0;
  for (let round = 0; round < rounds; round++) {
    for (const index of orders[round % orders.length]) {
      const render = variants[index];
      const start = performance.now();
      for (let j = 0; j < batch; j++) length += render(html, undefined, false, false).length;
      samples[index].push(((performance.now() - start) * 1000) / batch);
    }
  }
  assert.equal(length, expected.length * rounds * batch * variants.length);
  const [baseline, candidate, control] = samples.map(summarize);
  report.workloads[name] = {
    bytes: Buffer.byteLength(html),
    links,
    wallUs: { baseline, candidate, control },
  };
}
console.log(JSON.stringify(report, null, 2));
