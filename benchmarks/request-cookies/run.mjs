// Node 22.13+: request Cookie header parsing, measured apart from rendering and I/O.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import os from "node:os";
import { performance } from "node:perf_hooks";

const root = new URL("../../", import.meta.url);
const file = "packages/farm/src/request-cookies.ts";
const base = execFileSync(
  "git",
  ["rev-parse", "--verify", "--end-of-options", (process.argv[2] ?? "9a62f4594") + "^{commit}"],
  { cwd: root, encoding: "utf8" },
).trim();

function load(source) {
  return new Function(
    stripTypeScriptTypes(source).replace(/^export /gm, "") + "\nreturn parseRequestCookieHeader;",
  )();
}

const previous = execFileSync("git", ["show", `${base}:${file}`], { cwd: root, encoding: "utf8" });
// Index 0 and 2 are two copies of the baseline, so their gap is the noise floor.
const parsers = [load(previous), load(readFileSync(new URL(file, root), "utf8")), load(previous)];

const headers = {
  // A session cookie plus the analytics and consent cookies a typical site carries.
  "plain, 12 cookies": [
    "__Host-farm.session=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl",
    "_ga=GA1.1.1234567890.1734480000",
    "_ga_ABCDEF1234=GS1.1.1734480000.1.1.1734480100.0.0.0",
    "_gid=GA1.2.987654321.1734480000",
    "_fbp=fb.1.1734480000000.1234567890",
    "ph_phc_project_posthog=abcdef0123456789",
    "theme=dark",
    "locale=en-US",
    "consent=necessary.analytics",
    "csrf=Zm9vYmFyYmF6cXV4",
    "sidebar=collapsed",
    "ab_test=variant-b",
  ].join("; "),
  "encoded, 4 cookies": "prefs=%7B%22a%22%3A1%7D; my%20cookie=a%20b; __Host-sid=v%3D1; x=%E0%A4%A",
  "plain, 1 cookie": "theme=dark",
};

for (const header of Object.values(headers)) {
  assert.deepEqual(parsers[1](header), parsers[0](header));
}
for (const edge of [
  "",
  " ",
  ";;",
  "a",
  "=b",
  " a = b ; c",
  "%3D=x",
  "__Host%2Dsid=1; __Host-sid=2",
]) {
  assert.deepEqual(parsers[1](edge), parsers[0](edge), edge);
}

const rounds = 20;
const iterations = 20_000;
let sink = 0;
const results = [];
for (const [name, header] of Object.entries(headers)) {
  for (const parse of parsers) for (let i = 0; i < iterations; i++) sink += parse(header).length;
  const samples = parsers.map(() => []);
  for (let r = 0; r < rounds; r++) {
    for (const n of r % 2 ? [2, 1, 0] : [0, 1, 2]) {
      const start = performance.now();
      for (let i = 0; i < iterations; i++) sink += parsers[n](header).length;
      samples[n].push(((performance.now() - start) * 1e6) / iterations);
    }
  }
  const [baseline, current, baselineCopy] = samples.map((values) => {
    const sorted = values.toSorted((a, b) => a - b);
    return {
      median: (sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2,
      p95: sorted[Math.ceil(rounds * 0.95) - 1],
    };
  });
  results.push({ name, baseline, current, baselineCopy });
}
assert.ok(sink > 0);

const ns = (value) => value.toFixed(0).padStart(5);
console.log(
  `base ${base.slice(0, 9)}, Node ${process.version}, ${os.cpus()[0]?.model}, ${os.platform()} ${os.arch()}`,
);
console.log(
  `${rounds} interleaved rounds of ${iterations} parses after one warmup batch; ns per parse`,
);
console.log("scenario               baseline med/p95   current med/p95   baseline copy med/p95");
for (const { name, baseline, current, baselineCopy } of results) {
  console.log(
    `${name.padEnd(22)} ${ns(baseline.median)} / ${ns(baseline.p95)}     ${ns(current.median)} / ${ns(current.p95)}     ${ns(baselineCopy.median)} / ${ns(baselineCopy.p95)}`,
  );
}
